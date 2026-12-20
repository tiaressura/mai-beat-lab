/* ==========================================================================
   keyChords.js — key detection + chord suggestions (pure maths, instant).

   Input: pitch frames from pitchCore.js for the vocal (and, in piano mode,
   for the separated piano).

   KEY   Pitch-class profile (sung notes weighted by length and loudness;
         in piano mode also the piano's chroma) correlated with the
         Krumhansl–Kessler profiles for all 24 major/minor keys.
   CHORDS
         • vocal-only take → SUGGESTED chords: per bar-sized segment, the
           diatonic chord that contains the most sung notes, nudged toward
           common functions (I, IV, V, vi …) and against needless changes.
         • piano mode → DETECTED chords: the piano's chroma per segment is
           matched against 60 chord templates (maj, min, 7, maj7, m7).
   ========================================================================== */
import { NOTE_NAMES } from '../audio/theory.js';

// Krumhansl–Kessler key profiles (index 0 = tonic)
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11];
const MINOR_STEPS = [0, 2, 3, 5, 7, 8, 10];

const CHORD_SHAPES = {
  maj: { iv: [0, 4, 7], sfx: '' },
  min: { iv: [0, 3, 7], sfx: 'm' },
  dim: { iv: [0, 3, 6], sfx: 'dim' },
  dom7: { iv: [0, 4, 7, 10], sfx: '7' },
  maj7: { iv: [0, 4, 7, 11], sfx: 'maj7' },
  min7: { iv: [0, 3, 7, 10], sfx: 'm7' },
};

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

/* ------------------------------------------------------------------------ */
/*  Key                                                                     */
/* ------------------------------------------------------------------------ */

/** Pitch-class weights from sung notes (frames that are loud and clearly pitched). */
export function melodyProfile(frames, from = 0, to = Infinity) {
  const { melody, salience, rmsDb, hopSec } = frames;
  const f0 = Math.max(0, Math.floor(from / hopSec));
  const f1 = Math.min(frames.frames, Math.ceil(to / hopSec));
  let peak = -120;
  for (let f = 0; f < frames.frames; f++) if (rmsDb[f] > peak) peak = rmsDb[f];
  const gate = peak - 35;
  const w = new Array(12).fill(0);
  for (let f = f0; f < f1; f++) {
    if (melody[f] < 0 || rmsDb[f] < gate || salience[f] < 0.25) continue;
    w[melody[f] % 12] += salience[f] * Math.min(1, (rmsDb[f] - gate) / 20);
  }
  return w;
}

/** Summed chroma (piano) over a time range. */
export function chromaProfile(frames, from = 0, to = Infinity) {
  const { chroma, rmsDb, hopSec } = frames;
  const f0 = Math.max(0, Math.floor(from / hopSec));
  const f1 = Math.min(frames.frames, Math.ceil(to / hopSec));
  let peak = -120;
  for (let f = 0; f < frames.frames; f++) if (rmsDb[f] > peak) peak = rmsDb[f];
  const gate = peak - 40;
  const w = new Array(12).fill(0);
  for (let f = f0; f < f1; f++) {
    if (rmsDb[f] < gate) continue;
    const loud = Math.min(1, (rmsDb[f] - gate) / 20);
    for (let p = 0; p < 12; p++) w[p] += chroma[f * 12 + p] * loud;
  }
  return w;
}

const normalize = (w) => { const s = w.reduce((a, b) => a + b, 0) || 1; return w.map((x) => x / s); };

function pearson(a, b) {
  const ma = a.reduce((s, x) => s + x, 0) / a.length;
  const mb = b.reduce((s, x) => s + x, 0) / b.length;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/**
 * Detect the key from a pitch-class profile.
 * @returns {{tonicPc:number, mode:'major'|'minor', name:string, confidence:number, ranking:{name:string, score:number}[]}}
 */
export function detectKey(profile) {
  const scores = [];
  for (let t = 0; t < 12; t++) {
    const rot = profile.map((_, i) => profile[(i + t) % 12]);
    scores.push({ tonicPc: t, mode: 'major', score: pearson(rot, KK_MAJOR) });
    scores.push({ tonicPc: t, mode: 'minor', score: pearson(rot, KK_MINOR) });
  }
  scores.sort((a, b) => b.score - a.score);
  const [best, second] = scores;
  const named = (s) => `${NOTE_NAMES[s.tonicPc]} ${s.mode}`;
  // confidence: how far the winner is ahead of the runner-up (relative keys
  // are naturally close, so a 0.1 lead already counts as clear)
  const confidence = Math.max(0, Math.min(1, (best.score - second.score) / 0.1)) * Math.max(0, best.score);
  return {
    tonicPc: best.tonicPc, mode: best.mode, name: named(best),
    confidence: Math.round(confidence * 100) / 100,
    ranking: scores.slice(0, 4).map((s) => ({ name: named(s), score: Math.round(s.score * 100) / 100 })),
  };
}

export function scaleOf(key) {
  const steps = key.mode === 'major' ? MAJOR_STEPS : MINOR_STEPS;
  return steps.map((s) => NOTE_NAMES[(key.tonicPc + s) % 12]);
}

/* ------------------------------------------------------------------------ */
/*  Chords                                                                  */
/* ------------------------------------------------------------------------ */

const chordName = (rootPc, shape) => NOTE_NAMES[rootPc] + CHORD_SHAPES[shape].sfx;

/** Roman numeral of a chord inside a key (upper = major, lower = minor). */
function roman(key, rootPc, shape) {
  const steps = key.mode === 'major' ? MAJOR_STEPS : MINOR_STEPS;
  const rel = (rootPc - key.tonicPc + 12) % 12;
  let deg = steps.indexOf(rel);
  let prefix = '';
  if (deg < 0) { deg = steps.findIndex((s) => s > rel); prefix = '♭'; if (deg < 0) deg = 0; }
  let r = ROMAN[deg];
  const minorish = shape === 'min' || shape === 'min7' || shape === 'dim';
  if (minorish) r = r.toLowerCase();
  if (shape === 'dim') r += '°';
  if (shape === 'dom7' || shape === 'min7') r += '7';
  if (shape === 'maj7') r += 'maj7';
  return prefix + r;
}

/** The diatonic chords of a key (+ the major V that minor keys borrow). */
function diatonicChords(key) {
  const steps = key.mode === 'major' ? MAJOR_STEPS : MINOR_STEPS;
  const shapes = key.mode === 'major'
    ? ['maj', 'min', 'min', 'maj', 'maj', 'min', 'dim']
    : ['min', 'dim', 'maj', 'min', 'min', 'maj', 'maj'];
  // how common each degree is in pop/hip-hop/lo-fi writing (small nudge only)
  const prior = key.mode === 'major'
    ? [0.16, 0.06, 0.04, 0.12, 0.12, 0.1, 0]
    : [0.16, 0, 0.08, 0.1, 0.05, 0.12, 0.1];
  const list = steps.map((s, i) => ({ rootPc: (key.tonicPc + s) % 12, shape: shapes[i], prior: prior[i] }));
  if (key.mode === 'minor') list.push({ rootPc: (key.tonicPc + 7) % 12, shape: 'maj', prior: 0.06 }); // harmonic-minor V
  return list;
}

/**
 * Suggest chords for a sung melody (vocal-only takes).
 * @param {number[][]} segWeights  pitch-class weights per segment
 */
function suggestFromMelody(key, segWeights) {
  const pool = diatonicChords(key);
  let prev = null;
  return segWeights.map((w) => {
    const total = w.reduce((a, b) => a + b, 0);
    if (total <= 0) {                       // no singing here: hold the previous chord
      return prev ? { ...prev, held: true } : null;
    }
    const nw = w.map((x) => x / total);
    const scored = pool.map((c) => {
      const iv = CHORD_SHAPES[c.shape].iv.map((i) => (c.rootPc + i) % 12);
      let s = 0;
      for (let p = 0; p < 12; p++) s += nw[p] * (iv.includes(p) ? 1 : -0.35);
      s += c.prior;
      if (prev && prev.rootPc === c.rootPc && prev.shape === c.shape) s += 0.08; // avoid flicker
      // add a 7th if the melody leans on it (V gets a dominant 7th, other majors maj7)
      let shape = c.shape;
      if (c.shape === 'maj' || c.shape === 'min') {
        const isV = (c.rootPc - key.tonicPc + 12) % 12 === 7;
        const sevIv = c.shape === 'min' || isV ? 10 : 11;
        if (nw[(c.rootPc + sevIv) % 12] > 0.18) shape = c.shape === 'min' ? 'min7' : isV ? 'dom7' : 'maj7';
      }
      return { rootPc: c.rootPc, shape, score: s };
    }).sort((a, b) => b.score - a.score);
    const best = scored[0];
    const alt = scored.find((c) => c.rootPc !== best.rootPc);
    prev = best;
    return { ...best, alt };
  });
}

/** Detect the chord the piano is playing in each segment (piano mode). */
function detectFromChroma(key, segWeights) {
  const templates = [];
  for (let r = 0; r < 12; r++) {
    for (const shape of ['maj', 'min', 'dom7', 'maj7', 'min7']) {
      const v = new Array(12).fill(0);
      CHORD_SHAPES[shape].iv.forEach((i, n) => { v[(r + i) % 12] = n === 0 ? 1.2 : 1; });
      const inKey = diatonicChords(key).some((c) => c.rootPc === r);
      templates.push({ rootPc: r, shape, v, bias: (inKey ? 0.03 : 0) - (shape.length > 3 ? 0.04 : 0) });
    }
  }
  const cos = (a, b) => {
    let d = 0, na = 0, nb = 0;
    for (let i = 0; i < 12; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return na && nb ? d / Math.sqrt(na * nb) : 0;
  };
  return segWeights.map((w) => {
    if (w.reduce((a, b) => a + b, 0) <= 0) return null;
    const scored = templates.map((t) => ({ rootPc: t.rootPc, shape: t.shape, score: cos(w, t.v) + t.bias }))
      .sort((a, b) => b.score - a.score);
    if (scored[0].score < 0.55) return null;  // no clear chord
    return { ...scored[0], alt: scored.find((c) => c.rootPc !== scored[0].rootPc) };
  });
}

/**
 * Full analysis.
 * @param {object} args
 * @param {object} args.vocal          pitch frames of the vocal
 * @param {object} [args.piano]        pitch frames of the separated piano (piano mode)
 * @param {{id:string|null, type:string|null, start:number, end:number, beatSec?:number}[]} args.sections
 *        tagged regions (or one whole-take section); beatSec from the region's tempo
 * @returns {KeyChordResult}
 */
export function analyzeKeyAndChords({ vocal, piano = null, sections }) {
  // ---- key: whole take (vocal melody + piano chroma when available)
  const vProf = normalize(melodyProfile(vocal));
  const profile = piano
    ? normalize(vProf.map((x, i) => 0.4 * x + 0.6 * normalize(chromaProfile(piano))[i]))
    : vProf;
  let key = detectKey(profile);
  let out = chordsForSections(key, vocal, piano, sections);

  // ---- relative major/minor tie-break (A minor and C major share every note).
  // Profiles alone can't tell them apart well, so look at which tonic chord
  // the music actually starts/ends phrases on.
  const relPc = key.mode === 'major' ? (key.tonicPc + 9) % 12 : (key.tonicPc + 3) % 12;
  const relMode = key.mode === 'major' ? 'minor' : 'major';
  const relName = `${NOTE_NAMES[relPc]} ${relMode}`;
  const relScore = key.ranking.find((r) => r.name === relName)?.score ?? -1;
  const bestScore = key.ranking[0].score;
  key.relative = relName;
  if (relScore > bestScore - 0.2) {
    const home = (pc, mode) => chordName(pc, mode === 'major' ? 'maj' : 'min');
    const vote = (name) => out.reduce((sum, sec) => {
      const segs = sec.segments.filter((x) => x.chord !== '—');
      return sum + segs.reduce((acc, x, i) => acc + (x.chord.replace(/7|maj7/g, '') === name
        ? (i === 0 ? 2 : i === segs.length - 1 ? 1.5 : 1) : 0), 0);
    }, 0);
    const mine = vote(home(key.tonicPc, key.mode));
    const theirs = vote(home(relPc, relMode));
    if (theirs > mine) {
      key = { ...key, tonicPc: relPc, mode: relMode, name: relName, relative: key.name,
        decidedBy: `phrases start/end on ${home(relPc, relMode)}` };
      out = chordsForSections(key, vocal, piano, sections);
    } else if (mine > 0) {
      key.decidedBy = `phrases start/end on ${home(key.tonicPc, key.mode)}`;
    }
  }

  return { key, scale: scaleOf(key), source: piano ? 'piano' : 'melody', sections: out };
}

/** Chords per section, one segment per bar (4 beats, 1.5–4 s). */
function chordsForSections(key, vocal, piano, sections) {
  return sections.map((sec) => {
    // beat folded into 70–150 BPM so half/double-time tempo guesses give sensible bars
    let beat = sec.beatSec || 0.625;
    while (beat < 0.4) beat *= 2;
    while (beat > 0.86) beat /= 2;
    const barSec = Math.min(4, Math.max(1.5, 4 * beat));
    // bar grid starts on the first strong syllable (anchor), not on the region edge
    const anchor = sec.anchor != null && sec.anchor >= sec.start ? sec.anchor : sec.start;
    let t = anchor - Math.ceil((anchor - sec.start) / barSec) * barSec;
    const segs = [];
    for (; t < sec.end - 0.25; t += barSec) {
      const a = Math.max(sec.start, t), b = Math.min(sec.end, t + barSec);
      if (b - a >= 0.3 * barSec) segs.push([a, b]);
    }
    const weights = segs.map(([a, b]) => (piano ? chromaProfile(piano, a, b) : melodyProfile(vocal, a, b)));
    const chords = piano ? detectFromChroma(key, weights) : suggestFromMelody(key, weights);
    const segments = segs.map(([a, b], i) => {
      const c = chords[i];
      return {
        start: a, end: b,
        chord: c ? chordName(c.rootPc, c.shape) : '—',
        roman: c ? roman(key, c.rootPc, c.shape) : '',
        alt: c?.alt ? chordName(c.alt.rootPc, c.alt.shape) : null,
        held: !!c?.held,
        notes: weights[i].map((w, p) => [w, p]).filter(([w]) => w > 0).sort((x, y) => y[0] - x[0]).slice(0, 3).map(([, p]) => NOTE_NAMES[p]),
      };
    });
    // compact progression: merge repeats ("Am – Am – F" → "Am – F")
    const prog = segments.map((x) => x.chord).filter((c, i, arr) => c !== '—' && c !== arr[i - 1]);
    return { ...sec, barSec, segments, progressionText: prog.join(' – ') || '—' };
  });
}

/**
 * @typedef {object} KeyChordResult
 * @property {{name:string, confidence:number, ranking:object[]}} key
 * @property {string[]} scale
 * @property {'piano'|'melody'} source   detected from the piano, or suggested from the melody
 * @property {object[]} sections         per section: segments [{chord, roman, alt, notes}], progressionText
 */

/* ------------------------------------------------------------------------ */
/*  Single-chord detection with bass help (used by the song analyser)       */
/* ------------------------------------------------------------------------ */

/**
 * Which chord is sounding, from a 12-bin chroma (+ optional bass chroma).
 * The bass note gets a vote for the root, so C/E-style ambiguity (Am vs C)
 * is decided by what the bass plays.
 * @returns {{rootPc:number, shape:string, name:string, roman:string, score:number}|null}
 */
export function chordFromChroma(key, chroma, bass = null) {
  const total = chroma.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const bSum = bass ? bass.reduce((a, b) => a + b, 0) : 0;
  const bn = bSum > 0 ? bass.map((x) => x / bSum) : null;
  const diatonic = diatonicChords(key);
  let best = null;
  for (let r = 0; r < 12; r++) {
    for (const shape of ['maj', 'min', 'dom7', 'maj7', 'min7']) {
      const v = new Array(12).fill(0);
      CHORD_SHAPES[shape].iv.forEach((i, n) => { v[(r + i) % 12] = n === 0 ? 1.2 : 1; });
      let d = 0, na = 0, nb = 0;
      for (let i = 0; i < 12; i++) { d += chroma[i] * v[i]; na += chroma[i] * chroma[i]; nb += v[i] * v[i]; }
      let score = na && nb ? d / Math.sqrt(na * nb) : 0;
      if (diatonic.some((c) => c.rootPc === r)) score += 0.03;
      if (shape.length > 3) score -= 0.04;
      if (bn) score += 0.3 * bn[r] - 0.1 * (1 - bn[r]) * (bn[r] < 0.1 ? 1 : 0);
      if (!best || score > best.score) best = { rootPc: r, shape, score };
    }
  }
  if (best.score < 0.5) return null;
  return { ...best, name: chordName(best.rootPc, best.shape), roman: roman(key, best.rootPc, best.shape) };
}
