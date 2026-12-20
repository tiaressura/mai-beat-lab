/* ==========================================================================
   arranger.js — turns (genre, bpm, tags, seed) into a complete Beat object.
   Pure data, no audio: the same Beat drives live preview, the UI's
   "raw values" Detail Cards, and offline WAV rendering, so what you hear
   in a bar preview is exactly what gets exported.

   Time unit inside a bar is the STEP (1/16 note, 0–15.99). Fractional steps
   are used for 1/32 and triplet hat rolls. Seconds are only computed at
   scheduling time (audioEngine.js), so BPM changes never break a beat.
   ========================================================================== */
import { kitSoundName } from './soundVariants.js';
import { GenreRules, ARRANGEMENT, TagModifiers, STEMS } from './genreRules.js';
import {
  SCALES, NOTE_NAMES, CHORD_TYPES, createRng, parsePattern, buildChord, voiceChord,
  scaleNotes, pcAtOrAbove, midiToName, pcOf,
} from './theory.js';

/**
 * Generate a full beat.
 * @param {object} opts
 * @param {string} opts.genre   one of GENRES
 * @param {number} [opts.bpm]   defaults to the genre's default BPM
 * @param {string} [opts.tags]  free text, e.g. "dark, rainy, sparse"
 * @param {number} [opts.seed]  same seed + same inputs → identical beat
 * @returns {Beat}
 */
export function generateBeat({ genre, bpm, tags = '', seed, variation = 0 } = {}) {
  const rules = GenreRules[genre];
  if (!rules) throw new Error(`Unknown genre "${genre}"`);
  seed = (seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0;
  bpm = Math.round(bpm ?? rules.bpm.default);
  const rng = createRng(seed);

  // ---- Tags → generation modifiers ---------------------------------------
  const mods = readTagModifiers(tags);
  const density = mods.density;
  const swing = Math.min(0.85, rules.swing + mods.swingAdd);

  // ---- Key, scale, progressions -----------------------------------------
  const key = rng.pick(rules.keys);
  const keyPc = pcOf(key);
  const progMain = pickProgression(rules.progressions.main, mods.mood, rng);
  const progBridge = pickProgression(rules.progressions.bridge, mods.mood, rng);
  const melodyScale = SCALES[rules.melodyScale];
  const melodyPool = scaleNotes(keyPc, melodyScale, rules.melody.range.low, rules.melody.range.high);

  // ---- Walk the arrangement bar by bar ----------------------------------
  const sections = [];
  const bars = [];
  let prevVoicing = null;
  let lastMelodyNote = null;
  const counters = { rolls: 0, slides: 0, ghosts: 0, fills: 0 };
  const arrangement = rules.arrangement ?? ARRANGEMENT;   // newer genres add pre-chorus + breakdown

  arrangement.forEach((sec, sectionIndex) => {
    const prog = sec.progression === 'bridge' ? progBridge : progMain;
    const chords = prog.chords.map((step) => buildChord(keyPc, step));
    const startBar = bars.length;

    // Per-section choices (kept constant within the section so it grooves)
    const groove = sec.stems.drums === 'breakdown' && rules.drums.breakdown?.style === 'heavy'
      ? heavyGroove(rules.drums.breakdown, null)
      : pickGroove(rules.drums, sec.stems.drums, rng);
    const chordRhythm = rng.pick(rules.chords.rhythms);
    const motif = makeMotif(rules.melody, density, rng);

    sections.push({
      index: sectionIndex, name: sec.name, ...(sec.type ? { type: sec.type } : {}), startBar, bars: sec.bars, energy: sec.energy,
      stems: { ...sec.stems },
      chordNames: chords.map((c) => c.name),
      progressionText: chords.map((c) => c.name).join(' – '),
      drumGroove: groove ? { ...groove.src } : null,
    });

    for (let b = 0; b < sec.bars; b++) {
      const globalIndex = bars.length;
      const chordIdx = Math.floor(b / rules.barsPerChord) % chords.length;
      const chord = chords[chordIdx];
      const nextChord = chords[(Math.floor((b + 1) / rules.barsPerChord)) % chords.length];
      const isChordStart = b % rules.barsPerChord === 0;
      const isLastBar = b === sec.bars - 1;
      const isSongEnd = sectionIndex === arrangement.length - 1 && isLastBar;

      if (isChordStart || !prevVoicing) prevVoicing = voiceChord(chord, prevVoicing, rules.chords.voicing);
      const voicing = prevVoicing;

      // ---------- DRUMS ----------
      const drumMode = sec.stems.drums;
      let drums = [];
      let drumState = 'off';
      if (drumMode === 'dropThenFill') {
        if (b < 3) drumState = 'off';
        else if (b === 3) { drumState = 'fillOnly'; drums = makeFill(rules.drums.fill, 8, rng); counters.fills++; }
        else { drumState = 'full'; drums = grooveEvents(groove, rules.drums, density, rng, counters, true); }
      } else if (SPECIAL_DRUM_MODES.has(drumMode)) {
        // only the newer genres' arrangement reaches this branch
        const r = specialDrumBar(drumMode, { groove, rules, density, rng, counters, b, bars: sec.bars, isLastBar, isSongEnd });
        drums = r.drums; drumState = r.state;
      } else {
        drumState = drumMode;
        drums = grooveEvents(groove, rules.drums, density, rng, counters, drumMode === 'full');
        if (isLastBar && !isSongEnd) {
          // Section-ending fill on the last beat
          drums = drums.filter((e) => e.step < 12).concat(makeFill(rules.drums.fill, 12, rng));
          counters.fills++;
        }
      }
      drums = drums.map((e) => ({ ...e, vel: clamp01(e.vel * rules.drums.velocityScale) }));

      // ---------- BASS ----------
      let bass = [];
      if (sec.stems.bass) {
        const kickSteps = (groove ?? pickGroove(rules.drums, 'simple', rng)).kick.map((h) => h.step);
        const bassRules = drumMode === 'breakdown' && rules.bass.breakdownStyle ? { ...rules.bass, style: rules.bass.breakdownStyle } : rules.bass;
        bass = makeBass(bassRules, chord, nextChord, kickSteps, density, rng, counters);
      }

      // ---------- CHORDS ----------
      let chordEvents = [];
      if (sec.stems.chords) {
        if (rules.chords.sustainAcross && rules.barsPerChord > 1) {
          chordEvents = [{
            step: 0,
            dur: isChordStart ? 16 * rules.barsPerChord - 0.5 : 15.5,
            notes: voicing, vel: rules.chords.velocity, strumMs: rules.chords.strumMs,
            tied: !isChordStart, // played only when this bar is previewed on its own
          }];
        } else {
          chordEvents = chordRhythm.map(([step, dur]) => ({
            step, dur, notes: voicing, vel: rules.chords.velocity * (step === 0 ? 1 : 0.85), strumMs: rules.chords.strumMs,
          }));
        }
      }

      // ---------- MELODY ----------
      let melody = [];
      const melMode = sec.stems.melody;
      const melodyOn = melMode === 'full' || melMode === 'sparse' || (melMode === 'lateSparse' && b >= sec.bars / 2);
      if (melodyOn) {
        const res = realizeMotif(motif, b, chord, melodyPool, lastMelodyNote, rules.melody, melMode !== 'full', rng);
        melody = res.events;
        if (res.last != null) lastMelodyNote = res.last;
      }

      // ---------- Humanize (precomputed so preview == export) ----------
      const hz = rules.humanizeMs, lb = rules.laidBackMs;
      const human = (e, late) => ({ ...e, offMs: Math.round((rng.range(-hz, hz) + (late ? lb : 0)) * 10) / 10 });
      drums = drums.map((e) => human(e, e.voice === 'hat' || e.voice === 'openHat'));
      bass = bass.map((e) => human(e, true));
      chordEvents = chordEvents.map((e) => human(e, true));
      melody = melody.map((e) => human(e, true));

      bars.push({
        index: globalIndex,
        sectionIndex, sectionName: sec.name, barInSection: b,
        chord: { name: chord.name, notes: voicing, noteNames: voicing.map(midiToName), quality: chord.quality },
        drumState,
        filtered: drumMode === 'filtered' || drumState === 'filtered',
        events: { drums, bass, chords: chordEvents, melody },
        energy: 0, // filled below
      });
    }
  });

  // ---- Bar energy (drives timeline column height, like Frost Take's heatmap)
  const raw = bars.map((bar) => {
    const s = arrangement[bar.sectionIndex].energy;
    const n = STEMS.reduce((acc, st) => acc + bar.events[st].filter((e) => !e.tied).length * WEIGHT[st], 0);
    return n * (0.5 + s);
  });
  const maxRaw = Math.max(...raw, 1);
  bars.forEach((bar, i) => { bar.energy = round2(0.12 + 0.88 * (raw[i] / maxRaw)); });

  const beat = {
    version: 1,
    seed, genre, bpm, tags,
    key, keyPc, scale: rules.scale, keyLabel: `${key} ${prettyScale(rules.scale)}`,
    swing, totalBars: bars.length,
    sections, bars,
    progressions: { main: progMain, bridge: progBridge },
  };
  beat.metrics = computeMetrics(beat, rules, mods, counters);
  beat.stemInfo = describeStems(beat, rules, counters, melodyPool);
  if (variation > 0) {
    beat.variation = variation;
    beat.stemInfo.drums.rows.unshift(['Kit sound', `${kitSoundName(variation)} (variation ${variation})`]);
  }
  return beat;
}

/* ======================================================================== */
/*  Beat FROM YOUR SONG                                                     */
/* ======================================================================== */

/** How each section type of your song is played by the beat. */
const SONG_SECTION_STEMS = {
  intro:  { drums: 'filtered', bass: false, chords: true, melody: false },
  verse:  { drums: 'simple',   bass: true,  chords: true, melody: false },
  chorus: { drums: 'full',     bass: true,  chords: true, melody: 'sparse' },
  prechorus: { drums: 'build',    bass: true,  chords: true, melody: false },
  bridge: { drums: 'dropThenFill', bass: true, chords: true, melody: false },
  breakdown: { drums: 'breakdown', bass: false, chords: true, melody: false },
  outro:  { drums: 'filtered', bass: true,  chords: true, melody: false },
};
/**
 * "How much groove" a part of your song gets. Your parts often leave room for
 * drums, so the analyser can't always tell — pick it per section.
 *   auto   — from the section type (table above)
 *   none   — no drums
 *   light  — kick + soft hats only (no snare)
 *   medium — the genre's simple groove
 *   full   — the genre's full groove
 *   heavy  — half-time breakdown (metal genres: chugs + china; others: big full groove)
 */
export const GROOVE_LEVELS = ['auto', 'none', 'light', 'medium', 'full', 'heavy'];
const GROOVE_TO_DRUMS = { none: 'off', light: 'light', medium: 'simple', full: 'full' };

const LABEL = { intro: 'Intro', verse: 'Verse', prechorus: 'Pre-Chorus', chorus: 'Chorus', bridge: 'Bridge', breakdown: 'Breakdown', outro: 'Outro' };

/**
 * Generate a beat that fits a song you uploaded (see song/songAnalyzer.js).
 * Takes from the SONG: BPM, swing, push, key, chord per bar, sections and
 * where the kick should land. Takes from the GENRE: drum sounds, snare/hat
 * style, fills, bass style. Bass/chords/melody stems are generated so they
 * match your chords, but start muted (your song already has them).
 * @param {object} opts
 * @param {SongAnalysis} opts.song
 * @param {string} opts.genre
 * @param {number} [opts.seed]
 * @param {string} [opts.tags]
 */
export function generateBeatFromSong({ song, genre, seed, tags = '', variation = 0 }) {
  const rules = GenreRules[genre];
  if (!rules) throw new Error(`Unknown genre "${genre}"`);
  seed = (seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0;
  const rng = createRng(seed);
  const mods = readTagModifiers(tags);
  const density = mods.density;
  const bpm = Math.round(song.bpm * 100) / 100;
  const swing = song.swing;
  const keyPc = song.key.tonicPc;
  const scaleName = song.key.mode === 'major' ? 'major' : 'minor';
  const melodyPool = scaleNotes(keyPc, SCALES[song.key.mode === 'major' ? 'major' : 'minorPent'], rules.melody.range.low, rules.melody.range.high);
  const pushMs = Math.max(-25, Math.min(25, song.pushMs || 0));

  // chord per bar from the song (missing → previous → tonic)
  const tonic = { name: NOTE_NAMES[keyPc] + (scaleName === 'major' ? '' : 'm'), rootPc: keyPc, quality: scaleName === 'major' ? 'maj' : 'min' };
  let prevC = tonic;
  const barChords = song.bars.map((b) => {
    const c = b.chord ? { name: b.chord.name, rootPc: b.chord.rootPc, quality: b.chord.shape } : prevC;
    prevC = c;
    return { ...c, intervals: CHORD_TYPES[c.quality].iv };
  });

  // groove for a section: genre snare/hat style + the kick from YOUR low end + YOUR hat grid
  // Variations (New variation) change the drum idea too. Variation 0 = exactly as before.
  const vr = variation > 0 ? createRng((seed ^ (variation * 0x9e3779b1)) >>> 0) : null;
  const kickMode = vr ? vr.pick(['song', 'blend', 'blend', 'genre']) : 'song';
  const hatMode = vr ? vr.pick(['song', 'eighths', 'sixteenths', 'openOffbeats', 'genre']) : 'song';
  // your kick + the genre's kick on the 8th-note spots where yours is silent
  const blendKick = (songK, genreK) => songK.split('')
    .map((c, i) => (c !== '.' ? c : genreK[i] !== '.' && i % 2 === 0 ? 'x' : '.')).join('');
  const songGroove = (type, mode) => {
    const big = mode === 'full' || mode === 'dropThenFill';
    const g = pickGroove(rules.drums, big ? 'full' : 'simple', rng);
    if (!g) return null;
    const songK = song.grooves[type]?.pattern;
    const kick = kickMode === 'genre' ? g.src.kick
      : !songK ? null
      : kickMode === 'blend' ? blendKick(songK, g.src.kick) : songK;
    if (kick) g.kick = parsePattern(kick);
    let hatStr = big ? (song.hatGrid === 16 ? 'xoxoxoxoxoxoxoxo' : 'x.x.x.x.x.x.x.x.')
      : mode === 'build' ? 'x.x.x.x.x.x.x.x.'          // pre-chorus: steady 8ths drive it forward
      : 'x...x...x...x...';
    if (mode !== 'build' && hatMode !== 'song') {
      if (hatMode === 'eighths') hatStr = 'x.x.x.x.x.x.x.x.';
      else if (hatMode === 'sixteenths') hatStr = big ? 'xoxoxoxoxoxoxoxo' : 'x.x.x.x.x.x.x.x.';
      else if (hatMode === 'openOffbeats') {
        hatStr = 'x...x...x...x...';
        const oh = big ? '..x...x...x...x.' : '......x.......x.';
        g.openHat = parsePattern(oh);
        g.src = { ...g.src, openHat: oh };
      } else if (hatMode === 'genre') hatStr = g.src.hat;
    }
    g.hat = parsePattern(hatStr);
    g.src = { ...g.src, kick: kick ?? g.src.kick, hat: hatStr };
    return g;
  };

  const sections = [];
  const bars = [];
  let prevVoicing = null;
  let lastMelodyNote = null;
  const counters = { rolls: 0, slides: 0, ghosts: 0, fills: 0 };

  song.sections.forEach((ss, sectionIndex) => {
    const stems = { ...(SONG_SECTION_STEMS[ss.type] ?? SONG_SECTION_STEMS.verse) };
    if (stems.drums === 'dropThenFill' && ss.bars < 6) stems.drums = 'simple';
    const level = ss.groove && ss.groove !== 'auto' ? ss.groove : null;
    if (level === 'heavy') stems.drums = rules.drums.breakdown?.style === 'heavy' ? 'heavy' : 'full';
    else if (level) stems.drums = GROOVE_TO_DRUMS[level];
    const heavy = rules.drums.breakdown?.style === 'heavy'
      && (stems.drums === 'heavy' || stems.drums === 'breakdown');
    if (heavy) { stems.drums = 'heavy'; stems.bass = true; }
    const groove = stems.drums === 'off' ? null
      : heavy ? heavyGroove(rules.drums.breakdown, song.grooves[ss.type]?.pattern)
      : songGroove(ss.type, stems.drums);
    const chordRhythm = rng.pick(rules.chords.rhythms);
    const motif = makeMotif(rules.melody, density, rng);
    const startBar = bars.length;
    sections.push({
      index: sectionIndex, name: LABEL[ss.type] ?? 'Verse', type: ss.type, startBar, bars: ss.bars, energy: ss.energy ?? 0.6,
      stems, progressionText: ss.progressionText ?? '—',
      chordNames: [...new Set(barChords.slice(ss.startBar, ss.startBar + ss.bars).map((c) => c.name))],
      drumGroove: groove ? { ...groove.src } : null,
      ...(level ? { groove: level } : {}),
    });

    for (let b = 0; b < ss.bars; b++) {
      const gi = ss.startBar + b;
      if (gi >= barChords.length) break;
      const chord = barChords[gi];
      const nextChord = barChords[Math.min(barChords.length - 1, gi + 1)];
      const isLastBar = b === ss.bars - 1;
      const isSongEnd = sectionIndex === song.sections.length - 1 && isLastBar;
      if (!prevVoicing || chord.name !== barChords[gi - 1]?.name) prevVoicing = voiceChord(chord, prevVoicing, rules.chords.voicing);
      const voicing = prevVoicing;

      // drums
      let drums = [];
      let drumState = stems.drums;
      let filtered = stems.drums === 'filtered';
      const half = Math.floor(ss.bars / 2);
      if (stems.drums === 'dropThenFill') {
        if (b < 3) drumState = 'off';
        else if (b === 3) { drumState = 'fillOnly'; drums = makeFill(rules.drums.fill, 8, rng); counters.fills++; }
        else { drumState = 'full'; drums = grooveEvents(groove, rules.drums, density, rng, counters, true); }
      } else if (stems.drums === 'off') {
        drumState = 'off';
      } else if (stems.drums === 'heavy' || stems.drums === 'light') {
        const r = specialDrumBar(stems.drums, { groove, rules, density, rng, counters, b, bars: ss.bars, isLastBar, isSongEnd });
        drums = r.drums; drumState = r.state;
      } else if (stems.drums === 'build') {
        // PRE-CHORUS: groove with driving hats; last bar drops the kick and rolls into the chorus
        drums = grooveEvents(groove, rules.drums, density, rng, counters, false);
        if (isLastBar) {
          drums = drums.filter((e) => e.step < 8 && (e.voice !== 'kick' || e.step === 0)).concat(makeFill(rules.drums.fill, 8, rng));
          counters.fills++;
          drumState = 'build → fill';
        }
      } else if (stems.drums === 'breakdown') {
        // BREAKDOWN: first half no drums; second half filtered kick-on-1 + hats; short fill back in
        if (b < half) drumState = 'off';
        else {
          drumState = 'filtered';
          filtered = true;
          drums = grooveEvents(groove, rules.drums, density, rng, counters, false)
            .filter((e) => e.voice === 'hat' || (e.voice === 'kick' && e.step === 0));
          if (isLastBar && !isSongEnd) { drums = drums.filter((e) => e.step < 12).concat(makeFill(rules.drums.fill, 12, rng)); counters.fills++; }
        }
      } else {
        drums = grooveEvents(groove, rules.drums, density, rng, counters, stems.drums === 'full');
        if (isLastBar && !isSongEnd && ss.bars >= 4) {
          drums = drums.filter((e) => e.step < 12).concat(makeFill(rules.drums.fill, 12, rng));
          counters.fills++;
        }
      }
      drums = drums.map((e) => ({ ...e, vel: clamp01(e.vel * rules.drums.velocityScale) }));

      // bass follows the song kick (which follows your low end)
      let bass = [];
      if (stems.bass) {
        const bassRules = heavy && rules.bass.breakdownStyle ? { ...rules.bass, style: rules.bass.breakdownStyle } : rules.bass;
        bass = makeBass(bassRules, chord, nextChord, (groove ?? songGroove('verse', 'simple')).kick.map((h) => h.step), density, rng, counters);
      }

      // chords
      let chordEvents = [];
      if (stems.chords) {
        chordEvents = chordRhythm.map(([step, dur]) => ({
          step, dur: Math.min(dur, 16 - step), notes: voicing, vel: rules.chords.velocity * (step === 0 ? 1 : 0.85), strumMs: rules.chords.strumMs,
        }));
      }

      // melody (sparse, choruses only)
      let melody = [];
      if (stems.melody) {
        const res = realizeMotif(motif, b, chord, melodyPool, lastMelodyNote, rules.melody, true, rng);
        melody = res.events;
        if (res.last != null) lastMelodyNote = res.last;
      }

      // humanize + YOUR push / lay-back (kick stays on the grid as the anchor)
      const hz = rules.humanizeMs * 0.6;
      const human = (e, shift) => ({ ...e, offMs: Math.round((rng.range(-hz, hz) + shift) * 10) / 10 });
      drums = drums.map((e) => human(e, e.voice === 'kick' ? 0 : pushMs));
      bass = bass.map((e) => human(e, pushMs));
      chordEvents = chordEvents.map((e) => human(e, pushMs));
      melody = melody.map((e) => human(e, pushMs));

      bars.push({
        index: bars.length,
        sectionIndex, sectionName: LABEL[ss.type] ?? 'Verse', barInSection: b,
        chord: { name: chord.name, notes: voicing, noteNames: voicing.map(midiToName), quality: chord.quality },
        drumState,
        filtered,
        events: { drums, bass, chords: chordEvents, melody },
        energy: 0,
        songTime: song.bars[gi]?.start ?? null,
      });
    }
  });

  // bar energy: what plays × how loud that part of YOUR song is
  const raw = bars.map((bar) => {
    const s = sections[bar.sectionIndex].energy;
    const n = STEMS.reduce((acc, st) => acc + bar.events[st].filter((e) => !e.tied).length * WEIGHT[st], 0);
    return n * (0.5 + s);
  });
  const maxRaw = Math.max(...raw, 1);
  bars.forEach((bar, i) => { bar.energy = round2(0.12 + 0.88 * (raw[i] / maxRaw)); });

  const qualities = [...new Set(barChords.map((c) => c.quality))];
  const beat = {
    version: 1,
    seed, genre, bpm, tags,
    key: NOTE_NAMES[keyPc], keyPc, scale: scaleName, keyLabel: song.key.name,
    swing, totalBars: bars.length,
    sections, bars,
    progressions: {
      main: { mood: 'from your song', chords: qualities.map((q) => [0, q]) },
      bridge: { mood: 'from your song', chords: qualities.map((q) => [0, q]) },
    },
    fromSong: { bar1: song.bar1, bpm: song.bpm, duration: song.duration },
    defaultMuted: ['bass', 'chords', 'melody'],   // your song already has these parts
  };
  beat.metrics = computeMetrics(beat, rules, mods, counters);
  beat.metrics.genreMatch = song.genreRanking.find((g) => g.genre === genre)?.score ?? beat.metrics.genreMatch;
  beat.stemInfo = describeStems(beat, rules, counters, melodyPool);
  beat.stemInfo.drums.rows.unshift(['Kick from', kickMode === 'song' ? 'your low end (bass/guitar hits)'
    : kickMode === 'blend' ? `your low end + ${genre} kick` : `${genre} groove (not your low end)`]);
  if (variation > 0) {
    beat.variation = variation;
    beat.stemInfo.drums.rows.unshift(['Kit sound', `${kitSoundName(variation)} (variation ${variation})`]);
    if (hatMode !== 'song') beat.stemInfo.drums.rows.unshift(['Hats', { eighths: '8ths', sixteenths: '16ths', openOffbeats: 'open hats on the off-beats', genre: `${genre} pattern` }[hatMode]]);
  }
  beat.stemInfo.drums.rows.unshift(['Feel', `swing ${Math.round(swing * 100)}% · ${pushMs < 0 ? `${-pushMs} ms ahead` : pushMs > 0 ? `${pushMs} ms laid back` : 'on the grid'}`]);
  return beat;
}

/* ======================================================================== */
/*  Drums                                                                   */
/* ======================================================================== */

const WEIGHT = { drums: 1, bass: 1.2, chords: 1.5, melody: 1 };

/** Pick a groove variant for a drum mode and pre-parse its pattern strings. */
function pickGroove(drumRules, mode, rng) {
  if (mode === 'off') return null;
  const pool = mode === 'simple' ? drumRules.simple : drumRules.full;
  const src = rng.pick(pool);
  return {
    src,
    kick: parsePattern(src.kick), snare: parsePattern(src.snare),
    hat: parsePattern(src.hat), openHat: parsePattern(src.openHat || ''),
  };
}

/** Half-time metal breakdown groove: chug kick (yours if the song has one), snare on 3, china on quarters. */
function heavyGroove(bd, songKick) {
  const kick = songKick ?? bd.kick;
  return {
    src: { kick, snare: bd.snare, hat: '................', openHat: bd.openHat, style: 'half-time breakdown' },
    kick: parsePattern(kick), snare: parsePattern(bd.snare),
    hat: parsePattern(''), openHat: parsePattern(bd.openHat),
  };
}

const SPECIAL_DRUM_MODES = new Set(['build', 'breakdown', 'heavy', 'light']);

/**
 * Drum bar for the modes the four original genres never use:
 *   build     — groove; last bar keeps only the first half (kick on 1) then rolls in
 *   breakdown — heavy groove for metal genres, else half silence → filtered kick + hats
 *   heavy     — half-time chug groove, fill out of it
 *   light     — kick + soft hats, no snare
 */
function specialDrumBar(mode, { groove, rules, density, rng, counters, b, bars, isLastBar, isSongEnd }) {
  const fillOut = (drums, from = 12) => {
    if (!isLastBar || isSongEnd) return drums;
    counters.fills++;
    return drums.filter((e) => e.step < from).concat(makeFill(rules.drums.fill, from, rng));
  };
  if (mode === 'build') {
    let drums = grooveEvents(groove, rules.drums, density, rng, counters, false);
    if (isLastBar && !isSongEnd) {
      counters.fills++;
      return { state: 'build → fill', drums: drums.filter((e) => e.step < 8 && (e.voice !== 'kick' || e.step === 0)).concat(makeFill(rules.drums.fill, 8, rng)) };
    }
    return { state: 'build', drums };
  }
  if (mode === 'heavy' || (mode === 'breakdown' && rules.drums.breakdown?.style === 'heavy')) {
    return { state: 'heavy', drums: fillOut(grooveEvents(groove, rules.drums, density, rng, counters, false)) };
  }
  if (mode === 'breakdown') {
    if (b < Math.floor(bars / 2)) return { state: 'off', drums: [] };
    const drums = grooveEvents(groove, rules.drums, density, rng, counters, false)
      .filter((e) => e.voice === 'hat' || (e.voice === 'kick' && e.step === 0));
    return { state: 'filtered', filtered: true, drums: fillOut(drums) };
  }
  // light
  const drums = grooveEvents(groove, rules.drums, density, rng, counters, false)
    .filter((e) => e.voice === 'kick' || e.voice === 'hat')
    .map((e) => (e.voice === 'hat' ? { ...e, vel: e.vel * 0.7 } : e));
  return { state: 'light', drums: bars >= 4 ? fillOut(drums) : drums };
}

/** Expand a parsed groove into events, adding hat rolls / ghost thinning. */
function grooveEvents(groove, drumRules, density, rng, counters, allowRolls) {
  if (!groove) return [];
  const out = [];
  groove.kick.forEach((h) => out.push({ voice: 'kick', step: h.step, vel: h.vel }));
  groove.snare.forEach((h) => {
    if (h.vel < 0.5) { // ghost note: keep depending on density
      if (!rng.chance(0.75 * density)) return;
      counters.ghosts++;
    }
    out.push({ voice: 'snare', step: h.step, vel: h.vel });
  });
  groove.openHat.forEach((h) => out.push({ voice: 'openHat', step: h.step, vel: h.vel * 0.8 }));

  // Hats, with optional Trap-style rolls replacing a beat's worth of hats
  const rollBeats = new Set();
  const rolls = drumRules.hatRolls;
  if (rolls && allowRolls) {
    for (let beat = 0; beat < 4; beat++) {
      if (rng.chance(rolls.chancePerBeat * density)) rollBeats.add(beat);
    }
  }
  groove.hat.forEach((h) => {
    const beat = Math.floor(h.step / 4);
    if (rollBeats.has(beat)) return;
    if (groove.openHat.some((o) => o.step === h.step)) return; // open hat wins
    out.push({ voice: 'hat', step: h.step, vel: h.vel * rng.range(0.85, 1) });
  });
  rollBeats.forEach((beat) => {
    const div = rng.pick(rolls.divisions);          // 2 → 1/32, 3 → 1/16 triplets of 1/16
    const startStep = beat * 4 + (rng.chance(0.5) ? 2 : 0);
    const endStep = beat * 4 + 4;
    const n = Math.round((endStep - startStep) * div);
    for (let i = 0; i < n; i++) {
      const t = i / Math.max(1, n - 1);
      out.push({ voice: 'hat', step: round3(startStep + i / div), vel: rolls.ramp ? 0.45 + 0.5 * t : 0.7, roll: true });
    }
    counters.rolls++;
  });
  return out.sort((a, b) => a.step - b.step);
}

/**
 * Fills. `from` = first step of the fill (12 = last beat, 8 = last two beats).
 *   snare16   — 1/16 snare run with a crescendo
 *   snare32   — 1/32 snare + hat roll (Trap)
 *   breakChop — chopped kick/snare break (Boom Bap)
 */
function makeFill(kind, from, rng) {
  const out = [];
  const len = 16 - from;
  if (kind === 'snare32') {
    for (let i = 0; i < len * 2; i++) {
      const t = i / (len * 2 - 1);
      out.push({ voice: 'snare', step: from + i / 2, vel: 0.4 + 0.6 * t, fill: true });
    }
    out.push({ voice: 'kick', step: from, vel: 0.9, fill: true });
  } else if (kind === 'breakChop') {
    for (let s = from; s < 16; s += 4) {
      out.push({ voice: 'snare', step: s, vel: 0.95, fill: true });
      out.push({ voice: 'kick', step: s + 1, vel: 0.8, fill: true });
      out.push({ voice: 'snare', step: s + 2, vel: 0.6, fill: true });
      out.push({ voice: 'snare', step: s + 3, vel: rng.range(0.7, 1), fill: true });
    }
  } else { // snare16
    for (let s = from; s < 16; s++) {
      const t = (s - from) / Math.max(1, len - 1);
      out.push({ voice: 'snare', step: s, vel: 0.45 + 0.55 * t, fill: true });
    }
    out.push({ voice: 'kick', step: from, vel: 0.9, fill: true });
  }
  return out.sort((a, b) => a.step - b.step);
}

/* ======================================================================== */
/*  Bass                                                                    */
/* ======================================================================== */

function makeBass(bassRules, chord, nextChord, kickSteps, density, rng, counters) {
  const root = pcAtOrAbove(chord.rootPc, bassRules.low);
  const nextRoot = pcAtOrAbove(nextChord.rootPc, bassRules.low);
  const third = root + chord.intervals[1];
  const fifth = root + chord.intervals[2];
  const out = [];

  switch (bassRules.style) {
    case 'sparse': { // Lo-Fi: root on 1, optional 5th/octave, chromatic approach
      out.push({ step: 0, dur: 7, midi: root, vel: 0.9 });
      if (rng.chance(0.6 * density)) out.push({ step: 10, dur: 3.5, midi: rng.chance(0.5) ? fifth : root + 12, vel: 0.7 });
      if (nextRoot !== root && rng.chance(0.4)) out.push({ step: 14, dur: 1.8, midi: nextRoot + (rng.chance(0.5) ? -1 : 1), vel: 0.6 });
      break;
    }
    case 'driving8': { // Synthwave: straight 1/8s, octave pops
      const shape = rng.pick([[0, 0, 12, 0, 0, 0, 12, 0], [0, 0, 0, 0, 0, 0, 12, 12], [0, 12, 0, 12, 0, 12, 0, 12]]);
      shape.forEach((oct, i) => out.push({ step: i * 2, dur: 1.6, midi: root + oct, vel: i % 2 === 0 ? 0.9 : 0.7 }));
      break;
    }
    case 'slide808': { // Trap: hits with the kick, sustains to the next, glides
      const steps = kickSteps.length ? kickSteps : [0, 10];
      steps.forEach((s, i) => {
        const end = i < steps.length - 1 ? steps[i + 1] : 16;
        const ev = { step: s, dur: Math.max(1.5, end - s - 0.2), midi: root, vel: i === 0 ? 1 : 0.85 };
        if (i === steps.length - 1 && rng.chance(bassRules.slideChance * density)) {
          ev.slideTo = rng.pick([root + 12, root + 7, nextRoot, nextRoot + 12]);
          counters.slides++;
        } else if (i > 0 && rng.chance(0.25 * density)) {
          ev.midi = rng.pick([root + 12, fifth]);
        }
        out.push(ev);
      });
      break;
    }
    case 'chug': { // metal breakdown: palm-muted 1/16 chugs on every kick, root only
      const steps = kickSteps.length ? kickSteps : [0, 2, 3, 6, 8, 10, 11, 14];
      steps.forEach((s) => out.push({ step: s, dur: 0.8, midi: root, vel: s % 4 === 0 ? 1 : 0.85 }));
      break;
    }
    case 'driving16': { // Industrial: 1/16 root pulse, octave on the off-beats
      for (let i = 0; i < 16; i++) {
        if (i % 4 === 3 && rng.chance(0.3 * density)) continue;
        out.push({ step: i, dur: 0.7, midi: i % 4 === 2 ? root + 12 : root, vel: i % 4 === 0 ? 0.95 : 0.7 });
      }
      break;
    }
    case 'kickLocked': // Boom Bap: on the kick, with passing tones and a walk-up
    default: {
      const steps = kickSteps.length ? kickSteps : [0, 10];
      const colours = [root, root, fifth, root + 10, root + 12, third];
      steps.forEach((s, i) => out.push({ step: s, dur: 2.5, midi: i === 0 ? root : rng.pick(colours), vel: i === 0 ? 0.95 : 0.75 }));
      if (!steps.includes(14) && nextRoot !== root && rng.chance(0.5)) {
        out.push({ step: 14, dur: 1.5, midi: nextRoot - 1, vel: 0.65 });
      }
    }
  }
  return out.sort((a, b) => a.step - b.step);
}

/* ======================================================================== */
/*  Melody                                                                  */
/* ======================================================================== */

/**
 * A motif = rhythm + contour (scale-step movement), not fixed pitches.
 * Realizing it over each chord keeps it recognisable while following harmony.
 */
function makeMotif(melRules, density, rng) {
  const len = 16 * melRules.motifBars;
  const onsets = [];
  for (let s = 0; s < len; s += melRules.grid) {
    const strength = s % 8 === 0 ? 1.5 : s % 4 === 0 ? 1.1 : 0.75;
    if (s === 0 ? rng.chance(0.75) : rng.chance(melRules.density * density * strength)) onsets.push(s);
  }
  while (onsets.length < 3) { // never leave a motif empty
    const s = rng.int(0, len / melRules.grid - 1) * melRules.grid;
    if (!onsets.includes(s)) onsets.push(s);
    onsets.sort((a, b) => a - b);
  }
  return onsets.map((s, i) => {
    const next = i < onsets.length - 1 ? onsets[i + 1] : len;
    return {
      step: s,
      dur: Math.max(melRules.grid * 0.8, Math.min(melRules.maxDur, next - s) - 0.25),
      move: rng.pick([-2, -1, -1, 0, 1, 1, 2, 3, -3]),
      strong: s % 8 === 0,
    };
  });
}

function realizeMotif(motif, barInSection, chord, pool, prevNote, melRules, sparse, rng) {
  const motifBar = barInSection % melRules.motifBars;
  const notes = motif.filter((n) => Math.floor(n.step / 16) === motifBar);
  const chordPcs = chord.intervals.map((iv) => (chord.rootPc + iv) % 12);
  const chordTones = pool.filter((m) => chordPcs.includes(m % 12));
  const breath = barInSection % 4 === 3; // phrase ending: leave space
  let cur = prevNote ?? pool[Math.floor(pool.length / 2)];
  const events = [];

  notes.forEach((n, i) => {
    const step = n.step - motifBar * 16;
    if (breath && step >= 10) return;
    if (sparse && !n.strong && i % 2 === 1) return;
    if (n.strong || !pool.includes(cur)) {
      // strong beats land on the nearest chord tone
      cur = nearest(chordTones.length ? chordTones : pool, cur);
    } else {
      let idx = pool.indexOf(cur) + n.move;
      if (idx < 0) idx = -idx;                                   // reflect at range edges
      if (idx >= pool.length) idx = 2 * (pool.length - 1) - idx;
      cur = pool[Math.max(0, Math.min(pool.length - 1, idx))];
    }
    events.push({ step, dur: Math.min(n.dur, 16 - step), midi: cur, vel: (n.strong ? 0.8 : 0.62) * rng.range(0.9, 1.05) });
  });
  return { events, last: events.length ? cur : null };
}

const nearest = (arr, x) => arr.reduce((best, m) => (Math.abs(m - x) < Math.abs(best - x) ? m : best), arr[0]);

/* ======================================================================== */
/*  Tags, metrics, descriptions                                             */
/* ======================================================================== */

function hasWord(text, word) {
  const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, 'i').test(text);
}

function readTagModifiers(tags) {
  const text = (tags || '').toLowerCase();
  const out = { density: 1, mood: null, swingAdd: 0, applied: [] };
  for (const [word, m] of Object.entries(TagModifiers)) {
    if (!hasWord(text, word)) continue;
    out.applied.push(word);
    if (m.density) out.density *= m.density;
    if (m.mood) out.mood = m.mood;
    if (m.swingAdd) out.swingAdd += m.swingAdd;
  }
  out.density = Math.max(0.4, Math.min(1.6, out.density));
  return out;
}

function pickProgression(list, mood, rng) {
  const pool = mood ? list.filter((p) => p.mood === mood) : list;
  return rng.pick(pool.length ? pool : list);
}

/**
 * Summary metrics shown on the dashboard.
 *  complexity  — harmony richness + note density + syncopation + ornaments (rolls/slides/swing)
 *  energy      — average bar energy across the arrangement
 *  genreMatch  — how well tags and BPM fit the chosen genre
 */
function computeMetrics(beat, rules, mods, counters) {
  const uniqueChords = new Map();
  beat.sections.forEach((s) => s.chordNames.forEach((n) => uniqueChords.set(n, true)));
  const allChordSizes = [...beat.progressions.main.chords, ...beat.progressions.bridge.chords]
    .map(([, q]) => buildChord(0, [0, q]).intervals.length);
  const harmony = clamp01(avgOf(allChordSizes.map((n) => (n - 3) / 3)));

  let onsets = 0, offbeat = 0, total = 0;
  beat.bars.forEach((bar) => {
    for (const st of STEMS) {
      const evs = bar.events[st].filter((e) => !e.tied);
      total += evs.length;
      if (st === 'chords') continue;
      evs.forEach((e) => {
        if (st === 'drums' && e.voice === 'hat') return; // hats would swamp the count
        onsets++;
        if (e.step % 4 !== 0) offbeat++;
      });
    }
  });
  const density = clamp01(total / beat.bars.length / 40);
  const sync = onsets ? offbeat / onsets : 0;
  const ornaments = clamp01(counters.rolls * 0.03 + counters.slides * 0.04 + counters.ghosts * 0.004 + beat.swing * 0.6);
  const complexity = Math.round(100 * (0.3 * harmony + 0.25 * density + 0.25 * sync + 0.2 * ornaments));

  const energy = Math.round(100 * avgOf(beat.bars.map((b) => b.energy)));

  // Genre match: tags that belong to this genre vs. to other genres, minus BPM drift.
  const text = (beat.tags || '').toLowerCase();
  const matched = rules.tagWords.filter((w) => hasWord(text, w));
  const conflicting = [];
  for (const [g, r] of Object.entries(GenreRules)) {
    if (g === beat.genre) continue;
    r.tagWords.forEach((w) => { if (hasWord(text, w) && !matched.includes(w)) conflicting.push(`${w} (${g})`); });
  }
  let genreMatch = matched.length + conflicting.length === 0 ? 100 : 40 + 60 * (matched.length / (matched.length + conflicting.length));
  const bpmDrift = beat.bpm < rules.bpm.min ? rules.bpm.min - beat.bpm : beat.bpm > rules.bpm.max ? beat.bpm - rules.bpm.max : 0;
  genreMatch = Math.max(0, Math.round(genreMatch - Math.min(35, bpmDrift * 1.5)));

  return {
    complexity, energy, genreMatch,
    genreMatchDetail: { matchedTags: matched, conflictingTags: conflicting, bpmDrift, bpmRange: [rules.bpm.min, rules.bpm.max] },
    complexityParts: { harmony: round2(harmony), density: round2(density), syncopation: round2(sync), ornaments: round2(ornaments) },
    tagEffects: { applied: mods.applied, density: round2(mods.density), mood: mods.mood, swingAdd: round2(mods.swingAdd) },
    counts: { ...counters },
  };
}

/** "Raw values" for the Detail Cards, per stem. */
function describeStems(beat, rules, counters, melodyPool) {
  const main = beat.sections.find((s) => s.name === 'Chorus');
  const bridge = beat.sections.find((s) => s.name === 'Bridge');
  const groove = main?.drumGroove;
  const swingPct = Math.round(beat.swing * 100);
  const bassNotes = beat.bars.flatMap((b) => b.events.bass.map((e) => e.midi));
  const melNotes = beat.bars.flatMap((b) => b.events.melody.map((e) => e.midi));
  const range = (arr) => (arr.length ? `${midiToName(Math.min(...arr))}–${midiToName(Math.max(...arr))}` : '—');

  return {
    drums: {
      title: 'Drums',
      summary: `${rules.drums.kit}, ${rules.drums.text}`,
      rows: [
        ['Kit', rules.drums.kit],
        ['Swing', swingPct ? `${swingPct}%` : 'straight'],
        ['Kick', groove?.kick ?? '—'],
        ['Snare', groove?.snare ?? '—'],
        ['Hat', groove?.hat ?? '—'],
        ['Hat rolls', rules.drums.hatRolls ? `${counters.rolls} (1/32 + triplets)` : 'none'],
        ['Ghost notes', String(counters.ghosts)],
        ['Fills', `${counters.fills} (${rules.drums.fill})`],
      ],
    },
    bass: {
      title: 'Bass',
      summary: rules.bass.text,
      rows: [
        ['Style', rules.bass.style],
        ['Key', beat.keyLabel],
        ['Range', range(bassNotes)],
        ['Slides', rules.bass.style === 'slide808' ? String(counters.slides) : 'none'],
        ['Tone', `${rules.sound.bass.type} → low-pass ${rules.sound.bass.filterFreq} Hz`],
      ],
    },
    chords: {
      title: 'Chords',
      summary: rules.chords.text,
      rows: [
        ['Main', main?.progressionText ?? '—'],
        ['Bridge', bridge?.progressionText ?? '—'],
        ['Bars / chord', String(rules.barsPerChord)],
        ['Voicing', `${midiToName(rules.chords.voicing.low)}–${midiToName(rules.chords.voicing.high)}, voice-led`],
        ['Mood', beat.progressions.main.mood],
      ],
    },
    melody: {
      title: 'Melody',
      summary: rules.melody.text,
      rows: [
        ['Scale', `${NOTE_NAMES[beat.keyPc]} ${prettyScale(rules.melodyScale)}`],
        ['Range', range(melNotes)],
        ['Motif', `${rules.melody.motifBars} bar${rules.melody.motifBars > 1 ? 's' : ''}, ${rules.melody.grid === 1 ? '1/16' : '1/8'} grid`],
        ['Notes', String(melNotes.length)],
        ['Pool', `${melodyPool.length} scale notes`],
      ],
    },
  };
}

/** Raw values for a single bar (Detail Card when a bar is clicked). */
export function describeBar(beat, barIndex) {
  const bar = beat.bars[barIndex];
  if (!bar) return null;
  const names = (evs) => evs.map((e) => midiToName(e.midi)).join(' ');
  const count = (v) => bar.events.drums.filter((e) => e.voice === v).length;
  return {
    title: `${bar.sectionName} · bar ${bar.barInSection + 1}`,
    rows: [
      ['Chord', `${bar.chord.name} (${bar.chord.noteNames.join(' ')})`],
      ['Drums', bar.drumState === 'off' ? 'off' : `${bar.drumState}${bar.filtered ? ' (low-pass)' : ''} · K${count('kick')} S${count('snare')} H${count('hat') + count('openHat')}`],
      ['Bass', bar.events.bass.length ? names(bar.events.bass) + (bar.events.bass.some((e) => e.slideTo) ? ' ↗ slide' : '') : '—'],
      ['Melody', bar.events.melody.length ? names(bar.events.melody) : '—'],
      ['Energy', `${Math.round(bar.energy * 100)}%`],
    ],
  };
}

/* ------------------------------ utils ----------------------------------- */
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const round2 = (x) => Math.round(x * 100) / 100;
const round3 = (x) => Math.round(x * 1000) / 1000;
const avgOf = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const prettyScale = (s) => ({ minor: 'minor', dorian: 'Dorian', phrygian: 'Phrygian', harmonicMinor: 'harmonic minor', minorPent: 'minor pentatonic', major: 'major' }[s] ?? s);

/**
 * @typedef {object} Beat
 * @property {number} seed
 * @property {string} genre
 * @property {number} bpm
 * @property {string} keyLabel     e.g. "F Dorian"
 * @property {number} swing        0–0.85
 * @property {number} totalBars    40 (8 + 16 + 8 + 8)
 * @property {object[]} sections   Intro/Verse/Chorus/Bridge with startBar, bars, progressionText
 * @property {object[]} bars       per-bar events {drums,bass,chords,melody}, chord, energy
 * @property {object} metrics      complexity, energy, genreMatch (+ breakdowns)
 * @property {object} stemInfo     Detail Card rows per stem
 */
