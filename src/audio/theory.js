/* ==========================================================================
   theory.js — pure music-theory helpers (no Tone.js, no DOM).
   Everything here is deterministic so a beat can be rebuilt from its seed.
   ========================================================================== */

/** Note names. Flats read better for the minor keys these genres live in. */
export const NOTE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

/** MIDI note → "Eb3" style name. */
export const midiToName = (m) => `${NOTE_NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;

/** MIDI note → frequency in Hz (A4 = 440). Tone.js accepts Hz numbers directly. */
export const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

/** Pitch class name → semitone (0–11). */
export const pcOf = (name) => NOTE_NAMES.indexOf(name);

/** Scales as semitone offsets from the root. */
export const SCALES = {
  minor:          [0, 2, 3, 5, 7, 8, 10],
  dorian:         [0, 2, 3, 5, 7, 9, 10],
  phrygian:       [0, 1, 3, 5, 7, 8, 10],
  harmonicMinor:  [0, 2, 3, 5, 7, 8, 11],
  minorPent:      [0, 3, 5, 7, 10],
  major:          [0, 2, 4, 5, 7, 9, 11],
};

/**
 * Chord qualities: intervals above the chord root + the display suffix.
 * Extended (7th/9th) types are what give Lo-Fi and Boom Bap their jazz colour.
 */
export const CHORD_TYPES = {
  maj:   { iv: [0, 4, 7],          sfx: '' },
  '5':   { iv: [0, 7, 12],         sfx: '5' },        // power chord (root + 5th + octave) — metal guitars
  min:   { iv: [0, 3, 7],          sfx: 'm' },
  dim:   { iv: [0, 3, 6],          sfx: 'dim' },
  sus2:  { iv: [0, 2, 7],          sfx: 'sus2' },
  sus4:  { iv: [0, 5, 7],          sfx: 'sus4' },
  add9:  { iv: [0, 4, 7, 14],      sfx: 'add9' },
  madd9: { iv: [0, 3, 7, 14],      sfx: 'm(add9)' },
  maj7:  { iv: [0, 4, 7, 11],      sfx: 'maj7' },
  min7:  { iv: [0, 3, 7, 10],      sfx: 'm7' },
  dom7:  { iv: [0, 4, 7, 10],      sfx: '7' },
  m7b5:  { iv: [0, 3, 6, 10],      sfx: 'm7b5' },
  maj9:  { iv: [0, 4, 7, 11, 14],  sfx: 'maj9' },
  min9:  { iv: [0, 3, 7, 10, 14],  sfx: 'm9' },
  dom9:  { iv: [0, 4, 7, 10, 14],  sfx: '9' },
  min11: { iv: [0, 3, 7, 10, 14, 17], sfx: 'm11' },
};

/**
 * Build a chord from a progression step.
 * @param {number} keyPc   key root pitch class (0 = C)
 * @param {[number,string]} step  [semitones above key root, quality]
 * @returns {{name:string, rootPc:number, quality:string, intervals:number[]}}
 */
export function buildChord(keyPc, [offset, quality]) {
  const type = CHORD_TYPES[quality];
  if (!type) throw new Error(`Unknown chord quality "${quality}"`);
  const rootPc = (keyPc + offset) % 12;
  return { name: NOTE_NAMES[rootPc] + type.sfx, rootPc, quality, intervals: type.iv };
}

/**
 * Voice a chord close to the previous voicing (smooth voice-leading).
 * Tries each inversion in a register window and keeps the one whose notes
 * move the least from `prev`. Extensions (9ths) are kept on top.
 * @param {object} chord   from buildChord
 * @param {number[]|null} prev  previous voicing (MIDI notes)
 * @param {{low:number, high:number}} range  allowed MIDI range
 * @returns {number[]} MIDI notes, ascending
 */
export function voiceChord(chord, prev, { low = 52, high = 76 } = {}) {
  const base = chord.intervals;
  const n = base.length;
  const candidates = [];
  // root position + each inversion, each in a few octave placements
  for (let inv = 0; inv < Math.min(n, 4); inv++) {
    const ivs = base.map((iv, i) => (i < inv ? iv + 12 : iv)).sort((a, b) => a - b);
    for (let oct = 2; oct <= 6; oct++) {
      const rootMidi = 12 * (oct + 1) + chord.rootPc;
      const notes = ivs.map((iv) => rootMidi + iv);
      if (notes[0] >= low && notes[notes.length - 1] <= high) candidates.push(notes);
    }
  }
  if (!candidates.length) {
    // Range too tight for this chord: fall back to root position around `low`.
    const rootMidi = low + ((chord.rootPc - low) % 12 + 12) % 12;
    return base.map((iv) => rootMidi + iv);
  }
  if (!prev) {
    // No history: pick the candidate whose centre is closest to the range centre.
    const mid = (low + high) / 2;
    return candidates.sort((a, b) => Math.abs(avg(a) - mid) - Math.abs(avg(b) - mid))[0];
  }
  const cost = (notes) => notes.reduce((s, m) => s + Math.min(...prev.map((p) => Math.abs(p - m))), 0);
  return candidates.sort((a, b) => cost(a) - cost(b))[0];
}

const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;

/** All MIDI notes of a scale inside [low, high]. */
export function scaleNotes(keyPc, scale, low, high) {
  const out = [];
  for (let m = low; m <= high; m++) if (scale.includes(((m - keyPc) % 12 + 12) % 12)) out.push(m);
  return out;
}

/** Lowest MIDI note with pitch class `pc` that is >= `floor`. */
export const pcAtOrAbove = (pc, floor) => floor + (((pc - floor) % 12) + 12) % 12;

/* ---------------------------- Seeded RNG ---------------------------------- */

/** mulberry32: tiny, fast, good-enough PRNG. Same seed → same beat. */
export function createRng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    chance: (p) => next() < p,
    range: (lo, hi) => lo + next() * (hi - lo),
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), // inclusive
    pick: (arr) => arr[Math.floor(next() * arr.length)],
  };
}

/** Parse a 16-step pattern string ("x...x..." / "X" = accent) into steps. */
export function parsePattern(str) {
  const steps = [];
  [...str.replace(/\s|\|/g, '')].forEach((ch, i) => {
    if (ch === 'x') steps.push({ step: i, vel: 0.8 });
    else if (ch === 'X') steps.push({ step: i, vel: 1.0 });
    else if (ch === 'o') steps.push({ step: i, vel: 0.45 }); // ghost note
  });
  return steps;
}

/**
 * Swing warp. Offbeat 8ths are pushed late; everything between is stretched
 * linearly so 1/16s and rolls swing along. swing 0 = straight, 1 = triplet feel.
 */
export function swingStep(step, swing) {
  if (!swing) return step;
  const beat = Math.floor(step / 4);
  const p = step - beat * 4;                 // 0–4 within the beat
  const s8 = 2 + swing * (2 / 3);            // where the offbeat 8th lands
  const wp = p <= 2 ? (p * s8) / 2 : s8 + ((p - 2) * (4 - s8)) / 2;
  return beat * 4 + wp;
}
