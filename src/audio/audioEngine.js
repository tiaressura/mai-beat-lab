/* ==========================================================================
   audioEngine.js — Bard Skill's Tone.js engine (renderer process).

   Responsibilities
   1. Build the synth "rig" for a genre (drums / bass / chords / melody).
   2. Live playback: whole song, a section, or ONE BAR (tap-a-bar preview),
      optionally looped, with a playhead the UI can follow.
   3. Mixer: per-stem volume / mute / solo + level meters.
   4. Offline rendering of each stem → WAV ArrayBuffer (sent to Electron
      main via IPC in Step 4).

   Everything is synthesised — no samples, no network — so the app runs
   fully offline. The same scheduling code is used live and offline, so a
   bar preview sounds exactly like the exported stem.

   Re-exports the generator so the UI only needs to import this file:
     import { engine, generateBeat, GenreRules, ... } from './audio/audioEngine.js';
   ========================================================================== */
import * as Tone from 'tone';
import { GenreRules, GENRES, STEMS, ARRANGEMENT, TagModifiers } from './genreRules.js';
import { generateBeat, generateBeatFromSong, describeBar } from './arranger.js';
import { midiToHz, swingStep } from './theory.js';
import { encodeWav } from './wav.js';
import { midiFiles } from './midiExport.js';
import { soundFor } from './soundVariants.js';

export { GenreRules, GENRES, STEMS, ARRANGEMENT, TagModifiers, generateBeat, generateBeatFromSong, describeBar, encodeWav };

/* ------------------------------------------------------------------------ */
/*  Timing helpers                                                          */
/* ------------------------------------------------------------------------ */

/** Seconds per 4/4 bar. */
export const barSeconds = (bpm) => 240 / bpm;
/** Seconds per 1/16 step. */
export const stepSeconds = (bpm) => 15 / bpm;

export { swingStep };   // lives in theory.js so MIDI export can share it

/* ------------------------------------------------------------------------ */
/*  Rig: the instruments + per-stem FX chain for one genre                  */
/* ------------------------------------------------------------------------ */

/**
 * Build instruments for a genre. Used by both live playback and offline render.
 * Must be called while the target Tone context is active (Tone.Offline does that).
 * @param {string} genre
 * @param {number} bpm
 * @param {Record<string, Tone.InputNode|null>} outputs  where each stem connects; null = don't build
 * @param {number} [variation=0]  0 = the genre's own sound; "New variation" picks other kit flavours
 */
export function buildRig(genre, bpm, outputs, variation = 0) {
  const s = soundFor(genre, variation);
  const nodes = [];                                   // everything we create, for dispose()
  const track = (n) => (nodes.push(n), n);
  const rig = { genre, bpm, stems: {} };

  /* Each stem ends in a Gain set to the genre's balance (dB), so the user's
     mixer faders start at 0 dB and mean "relative to the genre default". */
  const stemOut = (stem) => track(new Tone.Gain(Tone.dbToGain(s.volumes[stem]))).connect(outputs[stem]);

  // ---------------- DRUMS ----------------
  if (outputs.drums) {
    const out = stemOut('drums');
    const filter = track(new Tone.Filter({ type: 'lowpass', frequency: s.drumBus.lowpass, rolloff: -24, Q: 0.7 }));
    if (s.drumBus.drive) filter.chain(track(new Tone.Distortion(s.drumBus.drive)), out); // dusty saturation
    else filter.connect(out);
    const bus = track(new Tone.Gain(1)).connect(filter);

    const kick = track(new Tone.MembraneSynth({
      pitchDecay: s.kick.pitchDecay, octaves: s.kick.octaves,
      oscillator: { type: 'sine' },
      envelope: { attack: 0.001, decay: s.kick.decay, sustain: 0, release: 0.05 },
      volume: s.kick.volume,
    })).connect(bus);

    const snareFilter = track(new Tone.Filter({ type: s.snare.filterType, frequency: s.snare.filterFreq, Q: 0.8 })).connect(bus);
    const snare = track(new Tone.NoiseSynth({
      noise: { type: s.snare.noise },
      envelope: { attack: 0.001, decay: s.snare.decay, sustain: 0, release: 0.02 },
      volume: s.snare.volume,
    })).connect(snareFilter);

    const hatFilter = track(new Tone.Filter({ type: 'highpass', frequency: s.hat.filterFreq, Q: 0.5 })).connect(bus);
    const hat = track(new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: s.hat.decay, sustain: 0, release: 0.01 },
      volume: s.hat.volume,
    })).connect(hatFilter);
    const openHat = track(new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.002, decay: s.hat.openDecay, sustain: 0, release: 0.05 },
      volume: s.hat.volume + 1,
    })).connect(hatFilter);

    rig.stems.drums = { kick, snare, hat, openHat, filter, lowpass: s.drumBus.lowpass, filteredFreq: s.drumBus.filteredFreq };
  }

  // ---------------- BASS ----------------
  if (outputs.bass) {
    const out = stemOut('bass');
    const synth = track(new Tone.MonoSynth({
      oscillator: { type: s.bass.type },
      envelope: { attack: s.bass.attack, decay: s.bass.decay, sustain: s.bass.sustain, release: s.bass.release },
      filter: { type: 'lowpass', rolloff: -24, Q: 1 },
      filterEnvelope: { attack: 0.005, decay: 0.25, sustain: 0.5, release: 0.2, baseFrequency: s.bass.filterFreq, octaves: 1.2 },
      portamento: 0, // slides are drawn by hand per note (see scheduleBar)
    }));
    if (s.bass.drive) synth.chain(track(new Tone.Distortion(s.bass.drive)), out);
    else synth.connect(out);
    rig.stems.bass = { synth };
  }

  // ---------------- CHORDS ----------------
  if (outputs.chords) {
    const out = stemOut('chords');
    const c = s.chords;
    const synth = track(c.engine === 'fm'
      ? new Tone.PolySynth(Tone.FMSynth, {
          harmonicity: c.harmonicity, modulationIndex: c.modulationIndex,
          envelope: { attack: c.attack, decay: 1.4, sustain: 0.35, release: c.release },
          modulationEnvelope: { attack: 0.002, decay: 0.6, sustain: 0.2, release: 0.5 },
        })
      : new Tone.PolySynth(Tone.Synth, {
          oscillator: c.type === 'fatsawtooth' ? { type: 'fatsawtooth', count: 3, spread: 24 } : { type: c.type },
          envelope: { attack: c.attack, decay: 0.4, sustain: 0.75, release: c.release },
        }));
    synth.maxPolyphony = 24;
    synth.volume.value = -6; // headroom for 4–6 note voicings
    const chain = [track(new Tone.Filter({ type: 'lowpass', frequency: c.filterFreq, rolloff: -12 }))];
    if (c.drive) chain.unshift(track(new Tone.Distortion(c.drive)));   // metal: distorted guitar stand-in
    if (c.chorus) chain.push(track(new Tone.Chorus({ frequency: 1.2, delayTime: 3.5, depth: 0.6, wet: 0.5 }).start()));
    if (c.reverb) chain.push(track(new Tone.Freeverb({ roomSize: 0.82, dampening: 3200, wet: c.reverb })));
    synth.chain(...chain, out);
    rig.stems.chords = { synth };
  }

  // ---------------- MELODY ----------------
  if (outputs.melody) {
    const out = stemOut('melody');
    const m = s.melody;
    const synth = track(m.engine === 'fm'
      ? new Tone.FMSynth({
          harmonicity: m.harmonicity, modulationIndex: m.modulationIndex,
          envelope: { attack: m.attack, decay: 0.5, sustain: 0.05, release: m.release },
          modulationEnvelope: { attack: 0.002, decay: 0.3, sustain: 0, release: 0.2 },
        })
      : new Tone.Synth({
          oscillator: { type: m.type },
          envelope: { attack: m.attack, decay: 0.25, sustain: 0.5, release: m.release },
        }));
    synth.volume.value = -4;
    const chain = [];
    // Delay time synced to the beat in seconds (dotted 1/8 = 0.75 beat)
    if (m.delay) chain.push(track(new Tone.FeedbackDelay({ delayTime: 0.75 * (60 / bpm), feedback: 0.32, wet: m.delay })));
    if (m.reverb) chain.push(track(new Tone.Freeverb({ roomSize: 0.78, dampening: 3500, wet: m.reverb })));
    synth.chain(...chain, out);
    rig.stems.melody = { synth };
  }

  rig.dispose = () => { nodes.forEach((n) => { try { n.dispose(); } catch { /* already gone */ } }); };
  return rig;
}

/* ------------------------------------------------------------------------ */
/*  Scheduling (shared by live + offline)                                   */
/* ------------------------------------------------------------------------ */

/** Never let one bad note kill the transport loop. */
const safe = (fn) => { try { fn(); } catch (err) { console.warn('[audioEngine] skipped note:', err.message); } };

/**
 * Put bars [start, end) onto a Transport timeline, starting at transport time 0.
 * @param {Tone.Transport} transport
 * @param {object} rig       from buildRig
 * @param {object} beat      from generateBeat
 * @param {number} start     first bar (inclusive)
 * @param {number} end       last bar (exclusive)
 * @param {object} [opts]
 * @param {string[]} [opts.stems]   only these stems (default: all present in rig)
 * @param {(barIndex:number, time:number)=>void} [opts.onBar]  fires at each bar start (audio time)
 * @returns {number} length in seconds
 */
export function scheduleRange(transport, rig, beat, start, end, opts = {}) {
  const stems = (opts.stems ?? STEMS).filter((st) => rig.stems[st]);
  const barSec = barSeconds(beat.bpm);
  const stepSec = stepSeconds(beat.bpm);
  const swing = beat.swing;

  for (let k = start; k < end; k++) {
    const bar = beat.bars[k];
    const barStart = (opts.offset || 0) + (k - start) * barSec;   // offset: silence before bar 1 (export lined up with your song)
    const isFirst = k === start;
    const stepsLeftInRange = (end - k) * 16;
    const at = (e) => Math.max(0, barStart + swingStep(e.step, swing) * stepSec + (e.offMs || 0) / 1000);

    // Bar-start hook: drum filter automation + UI callback
    transport.schedule((time) => {
      const d = rig.stems.drums;
      if (d) d.filter.frequency.setValueAtTime(bar.filtered ? d.filteredFreq : d.lowpass, time);
      opts.onBar?.(k, time);
    }, barStart);

    // ---- drums
    if (stems.includes('drums')) {
      const d = rig.stems.drums;
      bar.events.drums.forEach((e) => {
        if (opts.drumVoices && !opts.drumVoices.includes(e.voice)) return;   // drum-piece stems (kick / snare / hats)
        transport.schedule((time) => safe(() => {
          if (e.voice === 'kick') d.kick.triggerAttackRelease(45, 0.3, time, e.vel);
          else if (e.voice === 'snare') d.snare.triggerAttackRelease(0.2, time, e.vel);
          else if (e.voice === 'openHat') d.openHat.triggerAttackRelease(0.25, time, e.vel);
          else d.hat.triggerAttackRelease(0.05, time, e.vel);
        }), at(e));
      });
    }

    // ---- bass (with hand-drawn 808 slides)
    if (stems.includes('bass')) {
      const b = rig.stems.bass.synth;
      bar.events.bass.forEach((e) => {
        const dur = Math.min(e.dur, stepsLeftInRange - e.step) * stepSec;
        transport.schedule((time) => safe(() => {
          const hz = midiToHz(e.midi);
          b.triggerAttackRelease(hz, dur, time, e.vel);
          if (e.slideTo != null) {
            b.frequency.setValueAtTime(hz, time + dur * 0.55);
            b.frequency.exponentialRampToValueAtTime(midiToHz(e.slideTo), time + dur * 0.92);
          }
        }), at(e));
      });
    }

    // ---- chords (strummed; "tied" continuation chords only sound when previewing from this bar)
    if (stems.includes('chords')) {
      const c = rig.stems.chords.synth;
      bar.events.chords.forEach((e) => {
        if (e.tied && !isFirst) return;
        const dur = Math.min(e.dur, stepsLeftInRange - e.step) * stepSec;
        transport.schedule((time) => safe(() => {
          e.notes.forEach((m, i) => c.triggerAttackRelease(midiToHz(m), dur, time + (i * (e.strumMs || 0)) / 1000, e.vel));
        }), at(e));
      });
    }

    // ---- melody
    if (stems.includes('melody')) {
      const m = rig.stems.melody.synth;
      bar.events.melody.forEach((e) => {
        const dur = e.dur * stepSec;
        transport.schedule((time) => safe(() => m.triggerAttackRelease(midiToHz(e.midi), dur, time, e.vel)), at(e));
      });
    }
  }
  return (end - start) * barSec;
}

/* ------------------------------------------------------------------------ */
/*  Live engine                                                             */
/* ------------------------------------------------------------------------ */

class BeatEngine {
  constructor() {
    this.beat = null;
    this.rig = null;
    this.ready = false;
    this.exporting = false;
    this.playing = null;          // { start, end, loop, mode }
    this._listeners = {};
    this.mixer = Object.fromEntries(STEMS.map((s) => [s, { volume: 0, mute: false, solo: false }]));
    // Play-along: your uploaded song, on its own channel (never exported with the stems)
    this.songMix = { volume: 0, mute: false, solo: false };
    this.songPlayer = null;
    this.songBar1 = 0;
  }

  /* ---- events: 'bar' {barIndex}, 'state' {playing}, 'export' {stem, i, n} ---- */
  on(evt, fn) {
    (this._listeners[evt] ??= new Set()).add(fn);
    return () => this._listeners[evt].delete(fn);
  }
  _emit(evt, payload) { this._listeners[evt]?.forEach((fn) => fn(payload)); }

  /** Must be called from a user gesture (click) — browsers require it to start audio. */
  async init() {
    if (this.ready) return;
    await Tone.start();
    Tone.getContext().lookAhead = 0.05;   // snappier response to bar clicks
    this.master = new Tone.Limiter(-1).toDestination();
    this.channels = {};
    this.meters = {};
    for (const st of STEMS) {
      this.meters[st] = new Tone.Meter({ smoothing: 0.75 });
      const m = this.mixer[st]; // apply anything the UI set before audio started
      this.channels[st] = new Tone.Channel({ volume: m.volume, mute: m.mute, solo: m.solo }).connect(this.master);
      this.channels[st].connect(this.meters[st]);
    }
    this.songChannel = new Tone.Channel({ volume: this.songMix.volume, mute: this.songMix.mute, solo: this.songMix.solo }).connect(this.master);
    this.songMeter = new Tone.Meter({ smoothing: 0.75 });
    this.songChannel.connect(this.songMeter);
    this.ready = true;
  }

  /** Load a beat (from generateBeat). Rebuilds the rig if genre, BPM or kit sound (variation) changed. */
  async load(beat) {
    await this.init();
    this.stop();
    const variation = beat.variation ?? 0;
    const needsRig = !this.rig || this.rig.genre !== beat.genre || this.rig.bpm !== beat.bpm || this.rig.variation !== variation;
    this.beat = beat;
    if (needsRig) {
      this.rig?.dispose();
      this.rig = buildRig(beat.genre, beat.bpm, this.channels, variation);
      this.rig.variation = variation;
    }
    Tone.getTransport().bpm.value = beat.bpm;
  }

  /* ---------------------------- your song ---------------------------- */

  /**
   * Load your song for play-along. It starts in sync with whatever bars you play:
   * bar k of the beat = your file at  bar1 + k × bar length.
   * @param {AudioBuffer} audioBuffer  full-quality decode of your file
   * @param {number} bar1              time of bar 1 in your file (seconds)
   */
  async setSong(audioBuffer, bar1 = 0) {
    await this.init();
    this.stop();
    this.songPlayer?.dispose();
    this.songPlayer = new Tone.Player(new Tone.ToneAudioBuffer(audioBuffer)).connect(this.songChannel);
    this.songBar1 = bar1;
  }
  /** Move bar 1 (after you nudge it in the UI). */
  setSongBar1(t) { this.songBar1 = t; }
  clearSong() { this.stop(); this.songPlayer?.dispose(); this.songPlayer = null; }
  setSongVolume(db) { this.songMix.volume = db; if (this.ready) this.songChannel.volume.rampTo(db, 0.03); }
  setSongMute(on) { this.songMix.mute = on; if (this.ready) this.songChannel.mute = on; }
  setSongSolo(on) { this.songMix.solo = on; if (this.ready) this.songChannel.solo = on; }

  /* ---------------------------- playback ----------------------------- */

  /** Tap-a-bar: play just this bar (loop=true keeps cycling it). */
  playBar(barIndex, opts = {}) { return this._play(barIndex, barIndex + 1, { ...opts, mode: 'bar' }); }

  /** Play one section (0 = Intro … 3 = Bridge). */
  playSection(sectionIndex, opts = {}) {
    const s = this.beat.sections[sectionIndex];
    return this._play(s.startBar, s.startBar + s.bars, { ...opts, mode: 'section' });
  }

  /** Play the whole arrangement, optionally from a given bar. */
  playAll(opts = {}) { return this._play(opts.fromBar ?? 0, this.beat.totalBars, { ...opts, mode: 'song' }); }

  /** Scrub: jump to a bar while playing (keeps mode/loop), or just play from there. */
  seek(barIndex) {
    if (!this.playing || this.playing.mode === 'bar') return this.playBar(barIndex);
    return this._play(barIndex, this.playing.mode === 'section' ? this.playing.end : this.beat.totalBars,
      { loop: this.playing.loop, mode: this.playing.mode, stems: this.playing.stems });
  }

  async _play(start, end, { loop = false, mode, stems } = {}) {
    if (!this.beat) throw new Error('No beat loaded — call engine.load(beat) first.');
    if (this.exporting) return;
    await this.init();
    this.stop(true);

    const transport = Tone.getTransport();
    const draw = Tone.getDraw();
    const length = scheduleRange(transport, this.rig, this.beat, start, end, {
      stems,
      onBar: (barIndex, time) => draw.schedule(() => this._emit('bar', { barIndex }), time),
    });

    // Play-along: start your song at the matching spot, for exactly this range.
    // (Scheduled on the transport, so it is sample-accurate and repeats on every loop.)
    if (this.songPlayer && this.beat.fromSong) {
      const offset = this.songBar1 + start * barSeconds(this.beat.bpm);
      const player = this.songPlayer;
      if (offset < player.buffer.duration) {
        transport.schedule((time) => safe(() => player.start(time, Math.max(0, offset), length)), 0);
      }
    }

    transport.loop = loop;
    transport.loopStart = 0;
    transport.loopEnd = length;
    if (!loop) {
      transport.scheduleOnce((time) => draw.schedule(() => this.stop(), time), length + 0.05);
    }
    this.playing = { start, end, loop, mode, stems, length };
    // start slightly ahead so freshly scheduled notes never land "in the past"
    transport.start(Tone.now() + 0.06, 0);
    this._emit('state', { playing: true, ...this.playing });
  }

  /** Stop playback and silence ringing notes. */
  stop(silent = false) {
    const transport = Tone.getTransport();
    transport.stop();
    transport.cancel(0);
    transport.loop = false;
    Tone.getDraw().cancel(0); // drop pending UI callbacks from the previous play
    safe(() => { if (this.songPlayer?.state === 'started') this.songPlayer.stop(); });
    if (this.rig) {
      const now = Tone.now();
      safe(() => this.rig.stems.chords?.synth.releaseAll(now));
      safe(() => this.rig.stems.bass?.synth.triggerRelease(now));
      safe(() => this.rig.stems.melody?.synth.triggerRelease(now));
    }
    const was = this.playing;
    this.playing = null;
    if (was && !silent) this._emit('state', { playing: false });
  }

  /**
   * Playhead for the UI (call from requestAnimationFrame).
   * @returns {{barIndex:number, fraction:number, progress:number}|null}
   */
  getPlayhead() {
    if (!this.playing) return null;
    const secs = Math.max(0, Tone.getTransport().seconds);
    const bars = secs / barSeconds(this.beat.bpm);
    const barIndex = Math.min(this.playing.end - 1, this.playing.start + Math.floor(bars));
    return { barIndex, fraction: bars - Math.floor(bars), progress: secs / this.playing.length };
  }

  /* ----------------------------- mixer ------------------------------- */
  setVolume(stem, db) { this.mixer[stem].volume = db; if (this.ready) this.channels[stem].volume.rampTo(db, 0.03); }
  setMute(stem, on)   { this.mixer[stem].mute = on;   if (this.ready) this.channels[stem].mute = on; }
  setSolo(stem, on)   { this.mixer[stem].solo = on;   if (this.ready) this.channels[stem].solo = on; }
  /** Current level per stem in dB (−Infinity when silent) for channel-strip meters. */
  getLevels() {
    if (!this.ready) return null;
    return { ...Object.fromEntries(STEMS.map((st) => [st, this.meters[st].getValue()])), song: this.songMeter.getValue() };
  }

  /* ----------------------------- export ------------------------------ */

  /**
   * Everything for "Download beat":
   *   01 Full beat — the parts you can hear, mixed
   *   02 Drums, then every drum sound on its own (Kick, Snare, Hi-hat, Open hat / China),
   *   then Bass, Chords, Melody — every stem, on or off, so you can rebalance in your DAW
   *   Drum one-shots/ — a single hit of each drum sound (for your own sampler)
   *   MIDI/           — all parts in one .mid + one .mid per part (optional)
   * Mixer volumes are applied; mute/solo only affect the full beat.
   * @param {object} opts
   * @param {string[]} opts.stems           parts in the full beat (usually the ones you can hear)
   * @param {boolean} [opts.alignToSong]    start with silence up to your song's bar 1
   * @param {boolean} [opts.midi=true]      also write MIDI files
   * @param {16|24} [opts.bitDepth=24]
   * @param {(file:{fileName:string, data:ArrayBuffer}) => Promise<void>} [opts.onFile]
   *        save each file as soon as it's rendered (keeps memory low; nothing is collected)
   * @returns {Promise<{fileName:string, data:ArrayBuffer}[]>}  (names only, data null, when onFile is given)
   */
  async exportBeat({ stems, alignToSong = false, midi = true, bitDepth = 24, onFile = null }) {
    if (!this.beat) throw new Error('Nothing to export yet — generate a beat first.');
    this.stop();
    this.exporting = true;
    const beat = this.beat;
    const offsetSec = alignToSong && beat.fromSong ? Math.max(0, this.songBar1) : 0;
    const faders = Object.fromEntries(STEMS.map((st) => [st, this.mixer[st].volume]));
    const voices = DRUM_VOICES(beat.genre);
    const used = (v) => beat.bars.some((b) => b.events.drums.some((e) => e.voice === v));
    const jobs = [
      ...(stems.length ? [{ name: 'Full beat', stems }] : []),
      { name: 'Drums', stems: ['drums'] },
      ...voices.filter((v) => used(v.voice)).map((v) => ({ name: v.name, stems: ['drums'], drumVoices: [v.voice] })),
      { name: 'Bass', stems: ['bass'] },
      { name: 'Chords', stems: ['chords'] },
      { name: 'Melody', stems: ['melody'] },
    ];
    const total = jobs.length + voices.length;
    const out = [];
    const emit = async (file) => {
      if (onFile) { await onFile(file); out.push({ fileName: file.fileName, data: null }); }
      else out.push(file);
    };
    try {
      for (let i = 0; i < jobs.length; i++) {
        const j = jobs[i];
        this._emit('export', { stem: j.name, index: i, total, done: false });
        const buffer = await renderStems(beat, j.stems, { faders, offsetSec, drumVoices: j.drumVoices ?? null });
        await emit({ fileName: `${String(i + 1).padStart(2, '0')} ${j.name}.wav`, data: encodeWav(buffer, bitDepth) });
        this._emit('export', { stem: j.name, index: i, total, done: true });
      }
      for (let i = 0; i < voices.length; i++) {
        const v = voices[i];
        this._emit('export', { stem: `${v.name} one-shot`, index: jobs.length + i, total, done: false });
        const buffer = await renderOneShot(beat.genre, v.voice, { faderDb: faders.drums, variation: beat.variation ?? 0 });
        await emit({ fileName: `Drum one-shots/${v.name}.wav`, data: encodeWav(buffer, bitDepth) });
      }
      if (midi) for (const f of midiFiles(beat, { offsetSec })) await emit(f);
    } finally {
      this.exporting = false;
    }
    return out;
  }

  /**
   * Render each stem offline and encode as WAV.
   * Live playback is stopped while rendering (Tone swaps the global context).
   * @param {object} [opts]
   * @param {string[]} [opts.stems=STEMS]
   * @param {16|24} [opts.bitDepth=24]
   * @param {number} [opts.sampleRate=44100]
   * @param {boolean} [opts.applyFaders=true]  bake mixer fader levels into the files
   * @returns {Promise<{stem:string, fileName:string, data:ArrayBuffer, seconds:number}[]>}
   */
  async exportStems(opts = {}) {
    if (!this.beat) throw new Error('Nothing to export yet — generate a beat first.');
    this.stop();
    this.exporting = true;
    const stems = opts.stems ?? STEMS;
    const results = [];
    try {
      for (let i = 0; i < stems.length; i++) {
        const stem = stems[i];
        this._emit('export', { stem, index: i, total: stems.length, done: false });
        const faderDb = opts.applyFaders === false ? 0 : this.mixer[stem].volume;
        const buffer = await renderStem(this.beat, stem, { ...opts, faderDb });
        results.push({
          stem,
          fileName: stemFileName(this.beat, stem),
          data: encodeWav(buffer, opts.bitDepth ?? 24),
          seconds: buffer.duration,
        });
        this._emit('export', { stem, index: i, total: stems.length, done: true });
      }
    } finally {
      this.exporting = false;
    }
    return results;
  }
}

/** One shared engine for the whole app. */
export const engine = new BeatEngine();

/* ------------------------------------------------------------------------ */
/*  Offline rendering + WAV encoding                                        */
/* ------------------------------------------------------------------------ */

/**
 * Render a single stem of a beat faster than real time.
 * @returns {Promise<AudioBuffer>}
 */
export async function renderStem(beat, stem, opts = {}) {
  return renderStems(beat, [stem], { ...opts, faders: { [stem]: opts.faderDb ?? 0 } });
}

/**
 * Render one or more stems into ONE buffer (one stem = a stem file, all = the full-beat mix).
 * @param {object} [opts]
 * @param {Record<string, number>} [opts.faders]  dB per stem (mixer volumes)
 * @param {number} [opts.offsetSec=0]  silence before bar 1 — set it to your song's bar-1 time
 *                                     and the WAV lines up with your song at 0:00 in a DAW
 */
export async function renderStems(beat, stems, { sampleRate = 44100, tailSec = 3, faders = {}, offsetSec = 0, drumVoices = null } = {}) {
  const duration = offsetSec + beat.totalBars * barSeconds(beat.bpm) + tailSec;
  const toneBuffer = await Tone.Offline(({ transport, destination }) => {
    // Everything created in here belongs to the offline context.
    const outputs = { drums: null, bass: null, chords: null, melody: null };
    stems.forEach((st) => { outputs[st] = new Tone.Gain(Tone.dbToGain(faders[st] ?? 0)).connect(destination); });
    const rig = buildRig(beat.genre, beat.bpm, outputs, beat.variation ?? 0);
    transport.bpm.value = beat.bpm;
    scheduleRange(transport, rig, beat, 0, beat.totalBars, { stems, offset: offsetSec, drumVoices });
    transport.start(0);
  }, duration, 2, sampleRate);
  return toneBuffer.get();
}

/** Drum sounds as named in exports. Metal kits call the open hat a china. */
export function DRUM_VOICES(genre) {
  const china = /china/i.test(GenreRules[genre]?.drums?.kit ?? '');
  return [
    { voice: 'kick', name: 'Kick' },
    { voice: 'snare', name: 'Snare' },
    { voice: 'hat', name: 'Hi-hat' },
    { voice: 'openHat', name: china ? 'China' : 'Open hat' },
  ];
}

/** One hit of a drum sound through the genre's drum bus (unfiltered), trimmed to its ring-out. */
export async function renderOneShot(genre, voice, { sampleRate = 44100, faderDb = 0, variation = 0 } = {}) {
  const len = voice === 'openHat' ? 1.5 : voice === 'kick' ? 1 : 0.8;
  const toneBuffer = await Tone.Offline(({ destination }) => {
    const out = new Tone.Gain(Tone.dbToGain(faderDb)).connect(destination);
    const rig = buildRig(genre, 120, { drums: out, bass: null, chords: null, melody: null }, variation);
    const d = rig.stems.drums;
    const t = 0.005;
    if (voice === 'kick') d.kick.triggerAttackRelease(45, 0.3, t, 1);
    else if (voice === 'snare') d.snare.triggerAttackRelease(0.2, t, 1);
    else if (voice === 'openHat') d.openHat.triggerAttackRelease(0.25, t, 1);
    else d.hat.triggerAttackRelease(0.05, t, 1);
  }, len, 2, sampleRate);
  return toneBuffer.get();
}

/** "Lo-Fi_82bpm_G-Dorian_seed123_drums.wav" */
export function stemFileName(beat, stem) {
  const clean = (s) => String(s).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
  return `${clean(beat.genre)}_${beat.bpm}bpm_${clean(beat.keyLabel)}_seed${beat.seed}_${stem}.wav`;
}
