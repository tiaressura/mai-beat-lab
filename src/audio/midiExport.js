/* ==========================================================================
   MIDI export — pure data, no audio. Same Beat → same notes as the WAVs:
   swing and humanize timing included, so it grooves the same in your DAW.
     Drums  → channel 10 (General MIDI drum map, works with any drum plugin)
     Bass   → channel 1, Chords → channel 2, Melody → channel 3
   Section names (Verse, Chorus…) are written as markers.
   ========================================================================== */

import { swingStep } from './theory.js';
import { GenreRules } from './genreRules.js';

const PPQ = 480;                 // ticks per quarter note
const TICKS_PER_STEP = PPQ / 4;  // one 1/16 step

/** General MIDI drum notes. Metal kits use a china for the "open hat" voice. */
export function drumNoteMap(genre) {
  const china = /china/i.test(GenreRules[genre]?.drums?.kit ?? '');
  return { kick: 36, snare: 38, hat: 42, openHat: china ? 52 : 46 };
}

const STEM_CHANNEL = { drums: 9, bass: 0, chords: 1, melody: 2 };
const STEM_TITLE = { drums: 'Drums', bass: 'Bass', chords: 'Chords', melody: 'Melody' };

/* ---- tiny SMF writer ---------------------------------------------------- */

const vlq = (n) => {
  const bytes = [n & 0x7f];
  while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
};
const str = (s) => [...new TextEncoder().encode(s)];
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** events: [{tick, bytes:number[], order}] → MTrk chunk bytes */
function trackChunk(events) {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body = [];
  let last = 0;
  for (const e of events) {
    body.push(...vlq(Math.max(0, e.tick - last)), ...e.bytes);
    last = Math.max(last, e.tick);
  }
  body.push(0, 0xff, 0x2f, 0);  // end of track
  return [...str('MTrk'), ...u32(body.length), ...body];
}

const meta = (tick, type, data) => ({ tick, order: 0, bytes: [0xff, type, ...vlq(data.length), ...data] });

/* ---- beat → note events ------------------------------------------------- */

function stemNotes(beat, stem, offsetTicks) {
  const msToTicks = (ms) => (ms / 1000) * (beat.bpm / 60) * PPQ;
  const map = drumNoteMap(beat.genre);
  const out = [];
  const ch = STEM_CHANNEL[stem];
  const totalTicks = beat.totalBars * 16 * TICKS_PER_STEP;
  const add = (startTick, durTicks, note, vel) => {
    const t0 = Math.max(0, Math.round(offsetTicks + startTick));
    const t1 = Math.max(t0 + 1, Math.round(Math.min(offsetTicks + totalTicks, offsetTicks + startTick + durTicks)));
    const v = Math.max(1, Math.min(127, Math.round(vel * 127)));
    if (note < 0 || note > 127) return;
    out.push({ tick: t0, order: 2, bytes: [0x90 | ch, note, v] });
    out.push({ tick: t1, order: 1, bytes: [0x80 | ch, note, 0] });   // note-offs before note-ons on the same tick
  };

  beat.bars.forEach((bar, k) => {
    const barTick = k * 16 * TICKS_PER_STEP;
    const at = (e) => barTick + swingStep(e.step, beat.swing) * TICKS_PER_STEP + msToTicks(e.offMs || 0);
    for (const e of bar.events[stem] ?? []) {
      if (stem === 'drums') add(at(e), TICKS_PER_STEP / 2, map[e.voice] ?? 42, e.vel);
      else if (stem === 'chords') {
        if (e.tied) continue;   // a tied chord is the previous chord still ringing
        e.notes.forEach((m, i) => add(at(e) + msToTicks(i * (e.strumMs || 0)), e.dur * TICKS_PER_STEP, m, e.vel));
      } else add(at(e), e.dur * TICKS_PER_STEP, e.midi, e.vel);
    }
  });
  return out;
}

function header(numTracks) {
  return [...str('MThd'), ...u32(6), 0, 1, 0, numTracks, (PPQ >> 8) & 255, PPQ & 255];
}

function conductorTrack(beat, offsetTicks, name) {
  const usPerQuarter = Math.round(60_000_000 / beat.bpm);
  const ev = [
    meta(0, 0x03, str(name)),
    meta(0, 0x51, [(usPerQuarter >> 16) & 255, (usPerQuarter >> 8) & 255, usPerQuarter & 255]),
    meta(0, 0x58, [4, 2, 24, 8]),   // 4/4
  ];
  for (const s of beat.sections) ev.push(meta(offsetTicks + s.startBar * 16 * TICKS_PER_STEP, 0x06, str(s.name)));
  return trackChunk(ev);
}

function instrumentTrack(beat, stem, offsetTicks) {
  const ev = [meta(0, 0x03, str(STEM_TITLE[stem])), ...stemNotes(beat, stem, offsetTicks)];
  return trackChunk(ev);
}

/**
 * @param {object} beat
 * @param {object} [opts]
 * @param {string[]} [opts.stems]     which parts (default all four)
 * @param {number} [opts.offsetSec]   silence before bar 1 (lines up with your song)
 * @param {string} [opts.name]
 * @returns {Uint8Array} a Type-1 Standard MIDI File
 */
export function beatToMidi(beat, { stems = ['drums', 'bass', 'chords', 'melody'], offsetSec = 0, name = 'Mai Beat Lab' } = {}) {
  const offsetTicks = Math.round(offsetSec * (beat.bpm / 60) * PPQ);
  const chunks = [conductorTrack(beat, offsetTicks, name), ...stems.map((st) => instrumentTrack(beat, st, offsetTicks))];
  return new Uint8Array([...header(chunks.length), ...chunks.flat()]);
}

/** Everything for "Download MIDI": one file with all parts + one file per part. */
export function midiFiles(beat, { offsetSec = 0, folder = 'MIDI/' } = {}) {
  const files = [{ fileName: `${folder}Beat - all parts.mid`, data: beatToMidi(beat, { offsetSec }).buffer }];
  for (const st of ['drums', 'bass', 'chords', 'melody']) {
    if (!beat.bars.some((b) => b.events[st].length)) continue;
    files.push({ fileName: `${folder}${STEM_TITLE[st]}.mid`, data: beatToMidi(beat, { stems: [st], offsetSec, name: STEM_TITLE[st] }).buffer });
  }
  return files;
}
