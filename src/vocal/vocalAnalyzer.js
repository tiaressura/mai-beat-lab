/* ==========================================================================
   vocalAnalyzer.js — load a raw vocal take and map its rhythm.

   Public API
     loadVocal(file)                         → VocalTake   (decode + mono + waveform data)
     detectOnsets(take, {sensitivity}, onProgress) → OnsetAnalysis   (Meyda, in a worker)
     repickOnsets(analysis, sensitivity)     → OnsetAnalysis   (instant, no re-analysis)
     analyzeRegion(analysis, start, end)     → RegionRhythm    (IOI maths for one tagged section)
     computePeaks(samples, buckets, from, to) → Float32Array  (min/max pairs for drawing)

   Everything runs locally. Decoding uses the browser's own decoder
   (WAV, MP3, FLAC, OGG, M4A); analysis runs at 22.05 kHz mono, which keeps
   every syllable onset while halving the work compared to 44.1 kHz.
   ========================================================================== */
import OnsetWorker from './onsetWorker.js?worker&inline';
import { pickOnsets, DEFAULTS } from './onsetCore.js';

export const ANALYSIS_RATE = 22050;
/**
 * Formats the file picker offers. Telegram voice notes are Ogg/Opus and arrive
 * as .ogg, .oga or .opus — all decoded natively by Chromium (no FFmpeg, no
 * online converter). FLAC/M4A/AAC also decode natively, so they stay allowed.
 */
export const ACCEPTED_EXTENSIONS = ['.ogg', '.oga', '.opus', '.wav', '.mp3', '.flac', '.m4a', '.aac'];
export const ACCEPTED_TYPES = [...ACCEPTED_EXTENSIONS, 'audio/ogg', 'audio/opus', 'audio/wav', 'audio/mpeg'].join(',');

/** The one calm message shown for any file we can't decode. */
export const UNSUPPORTED_MESSAGE = '⎔ File format unsupported or corrupted. Please try a standard WAV or MP3.';

/** Error type the UI can recognise (shown in purple, never red, never a popup). */
export class VocalFormatError extends Error {
  constructor(detail) {
    super(UNSUPPORTED_MESSAGE);
    this.name = 'VocalFormatError';
    this.detail = detail;          // technical reason, for the console only
  }
}

/* ------------------------------------------------------------------------ */
/*  1. Loading                                                              */
/* ------------------------------------------------------------------------ */

const extensionOf = (name) => (name.match(/\.[^.]+$/)?.[0] ?? '').toLowerCase();

/**
 * Validate and decode any accepted audio file with Chromium's built-in
 * decoders. WAV, MP3 and Telegram Ogg/Opus all take exactly the same path:
 *   File → ArrayBuffer → decodeAudioData → AudioBuffer (resampled to `rate`).
 * Used for analysis (22.05 kHz) and for piano-mode separation (44.1 kHz).
 * @param {File|Blob} file   must have a .name (File) for the extension check
 * @param {number} rate      output sample rate
 * @returns {Promise<{buffer: AudioBuffer, playable: Blob}>}
 * @throws {VocalFormatError} for unsupported, empty or corrupted files
 */
export async function decodeAudioFile(file, rate = ANALYSIS_RATE) {
  const name = file.name || '';
  const ext = extensionOf(name);
  const looksAudio = ACCEPTED_EXTENSIONS.includes(ext) || (file.type || '').startsWith('audio/');
  if (!looksAudio) throw new VocalFormatError(`extension "${ext}" not accepted`);

  const bytes = await file.arrayBuffer();
  if (bytes.byteLength < 64) throw new VocalFormatError('file is empty');

  // Quick header sniff, so a damaged Telegram file fails fast and clearly.
  // Ogg files must start with "OggS"; WAV with "RIFF".
  const magic = String.fromCharCode(...new Uint8Array(bytes, 0, 4));
  const isOgg = ['.ogg', '.oga', '.opus'].includes(ext);
  if (isOgg && magic !== 'OggS') throw new VocalFormatError('missing OggS header');
  if (ext === '.wav' && magic !== 'RIFF') throw new VocalFormatError('missing RIFF header');

  // Playback copy: Windows often gives .oga/.opus files no MIME type, so label
  // Ogg files explicitly for the <audio> element. (Made before decoding,
  // because decodeAudioData detaches `bytes`.)
  const playable = isOgg && !file.type ? new Blob([file], { type: 'audio/ogg' }) : file;

  // An OfflineAudioContext decodes AND resamples to its own rate in one step.
  const ctx = new OfflineAudioContext(1, 1, rate);
  let buffer;
  try {
    buffer = await ctx.decodeAudioData(bytes);
  } catch (err) {
    throw new VocalFormatError(err?.message || 'decodeAudioData failed');
  }
  // A broken stream can "decode" to nothing — treat that as corrupted too.
  if (!buffer || buffer.length < rate * 0.25) throw new VocalFormatError('decoded audio is empty or under 0.25 s');
  return { buffer, playable };
}

/** Average all channels of an AudioBuffer into one Float32Array. */
export function toMono(buffer) {
  const len = buffer.length;
  const out = new Float32Array(len);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) out[i] += ch[i] / buffer.numberOfChannels;
  }
  return out;
}

/**
 * Decode an audio file to mono Float32 at ANALYSIS_RATE, ready for the onset worker.
 * @param {File} file
 * @param {object} [extra]  merged into the take, e.g. { sourceName, accompaniment }
 * @returns {Promise<VocalTake>}
 */
export async function loadVocal(file, extra = {}) {
  const { buffer, playable } = await decodeAudioFile(file, ANALYSIS_RATE);
  return {
    name: file.name,
    duration: buffer.duration,
    sampleRate: ANALYSIS_RATE,
    samples: toMono(buffer),
    url: URL.createObjectURL(playable), // original quality for playback
    ...extra,
  };
}

/** Release the playback URL when a take is replaced. */
export function unloadVocal(take) {
  if (take?.url) URL.revokeObjectURL(take.url);
}

/**
 * Min/max pairs for drawing a waveform: out[2i] = min, out[2i+1] = max.
 * @param {Float32Array} samples
 * @param {number} buckets   usually the canvas width in device pixels
 * @param {number} [from=0]  first sample
 * @param {number} [to]      end sample (exclusive)
 */
export function computePeaks(samples, buckets, from = 0, to = samples.length) {
  const out = new Float32Array(buckets * 2);
  const per = (to - from) / buckets;
  for (let b = 0; b < buckets; b++) {
    const s0 = Math.floor(from + b * per);
    const s1 = Math.max(s0 + 1, Math.floor(from + (b + 1) * per));
    let mn = 0, mx = 0;
    for (let i = s0; i < s1 && i < to; i++) {
      const v = samples[i];
      if (v < mn) mn = v; else if (v > mx) mx = v;
    }
    out[2 * b] = mn; out[2 * b + 1] = mx;
  }
  return out;
}

/* ------------------------------------------------------------------------ */
/*  2. Onset detection (worker)                                             */
/* ------------------------------------------------------------------------ */

let worker = null;
let nextId = 0;
const latest = {}; // newest job id per kind — older results of the same kind are dropped

/** Send one job to the shared analysis worker. */
function runWorker(kind, samples, sampleRate, opts, onProgress) {
  worker ??= new OnsetWorker();
  const id = ++nextId;
  latest[kind] = id;
  const copy = samples.slice(); // transferring empties the array, so send a copy
  return new Promise((resolve, reject) => {
    const onMsg = (e) => {
      const msg = e.data;
      if (msg.id !== id) return;
      if (msg.type === 'progress') { if (latest[kind] === id) onProgress?.(msg.value); return; }
      worker.removeEventListener('message', onMsg);
      if (latest[kind] !== id) return reject(new Error('superseded'));
      if (msg.type === 'error') reject(new Error(msg.message));
      else resolve(msg.result);
    };
    worker.addEventListener('message', onMsg);
    const jobKind = kind.startsWith('pitch') ? 'pitch' : 'onsets'; // slots like 'pitch-song' / 'onsets-song' → worker job
    worker.postMessage({ id, kind: jobKind, samples: copy, sampleRate, opts }, [copy.buffer]);
  });
}

/**
 * Find onsets (syllables / consonants) in the whole take.
 * Only the newest call resolves; an older call still running is dropped.
 * @param {VocalTake} take
 * @param {{sensitivity?: number}} [opts]
 * @param {(p:number)=>void} [onProgress]
 * @returns {Promise<OnsetAnalysis>}
 */
export async function detectOnsets(take, opts = {}, onProgress) {
  // opts.slot keeps independent screens from cancelling each other's jobs
  const r = await runWorker(opts.slot ? `onsets-${opts.slot}` : 'onsets', take.samples, take.sampleRate, opts, onProgress);
  return {
    det: r.det,
    onsets: r.onsets,
    sensitivity: opts.sensitivity ?? DEFAULTS.sensitivity,
    duration: take.duration,
  };
}

/**
 * Pitch frames (sung note + chroma) for Key & chords. Runs only when asked.
 * @param {Float32Array} samples  mono at ANALYSIS_RATE
 * @param {'vocal'|'piano'} [which]  separate "latest job" slots so both can run
 */
export function analyzePitch(samples, which = 'vocal', onProgress) {
  return runWorker(`pitch-${which}`, samples, ANALYSIS_RATE, {}, onProgress);
}

/** Re-run only the peak picking with a new sensitivity (instant). */
export function repickOnsets(analysis, sensitivity) {
  return { ...analysis, sensitivity, onsets: pickOnsets(analysis.det, { sensitivity }) };
}

/* ------------------------------------------------------------------------ */
/*  3. Region rhythm maths (IOI)                                            */
/* ------------------------------------------------------------------------ */

const PHRASE_GAP = 1.2;   // IOIs longer than this are breaths/pauses, not groove

/**
 * Rhythm analysis of one tagged region.
 * @param {OnsetAnalysis} analysis
 * @param {number} start  seconds
 * @param {number} end    seconds
 * @returns {RegionRhythm}
 */
export function analyzeRegion(analysis, start, end) {
  const onsets = analysis.onsets.filter((o) => o.time >= start && o.time < end);
  const base = { start, end, duration: end - start, onsetCount: onsets.length, onsets };
  if (onsets.length < 5) return { ...base, enough: false, reason: 'Needs at least 5 onsets — make the region longer or raise sensitivity.' };

  // ---- Inter-Onset Intervals ------------------------------------------
  const allIoi = [];
  for (let i = 1; i < onsets.length; i++) allIoi.push(onsets[i].time - onsets[i - 1].time);
  const groove = allIoi.filter((x) => x <= PHRASE_GAP);
  const pauses = allIoi.length - groove.length;
  const stats = describe(groove);

  // ---- Tatum: the smallest pulse every IOI is a whole multiple of ------
  const tatum = estimateTatum(groove, stats.median);

  // ---- Tempo candidates from ODF autocorrelation ----------------------
  const tempos = tempoCandidates(analysis.det, start, end);
  const top = tempos[0];
  // How many tatums fit in one beat of the strongest tempo (1, 2, 3 or 4)?
  const tatumsPerBeat = top && tatum.sec
    ? nearestOf([1, 2, 3, 4], (60 / top.bpm) / tatum.sec)
    : null;

  // ---- Accent grid on the tatum grid ----------------------------------
  const grid = accentGrid(onsets, tatum.sec, end);

  return {
    ...base,
    enough: true,
    onsetsPerSec: round2(onsets.length / (end - start)),
    consonantShare: round2(onsets.filter((o) => o.kind === 'consonant').length / onsets.length),
    ioi: { values: groove.map(round3), pauses, ...stats, histogram: histogram(groove, 0.02, PHRASE_GAP) },
    tatum,
    tempos,
    tatumsPerBeat,
    swing: swingRatio(groove, tatum.sec),
    grid,
  };
}

/** Mean, median, spread. cv (std/mean) low = steady rhythm, high = free/rubato. */
function describe(xs) {
  if (!xs.length) return { count: 0, mean: 0, median: 0, std: 0, cv: 0, min: 0, max: 0 };
  const s = [...xs].sort((a, b) => a - b);
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const std = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
  return {
    count: xs.length, mean: round3(mean), median: round3(s[Math.floor(s.length / 2)]),
    std: round3(std), cv: round2(std / mean), min: round3(s[0]), max: round3(s[s.length - 1]),
  };
}

/** IOI histogram: counts per `bin` seconds up to `max`. */
function histogram(xs, bin, max) {
  const counts = new Array(Math.ceil(max / bin)).fill(0);
  xs.forEach((x) => { const i = Math.min(counts.length - 1, Math.floor(x / bin)); counts[i]++; });
  return { bin, counts };
}

/**
 * Tatum search. For each candidate pulse T (90–600 ms) measure how close every
 * IOI is to a whole number of T. Small T always fits, so we keep the LARGEST T
 * that scores within 8 % of the best — the coarsest pulse that still explains
 * the rhythm. Then refine T by least squares.
 */
export function estimateTatum(iois, median) {
  if (iois.length < 3) return { sec: null, fit: 0, pattern: [] };
  const sigma = 0.12;   // tolerance, in fractions of one tatum
  const score = (T) => {
    let s = 0;
    for (const x of iois) {
      const r = x / T;
      const n = Math.round(r);
      const e = n < 1 ? 1 : r - n;    // shorter than one tatum = bad fit
      s += Math.exp(-(e * e) / (2 * sigma * sigma));
    }
    return s / iois.length;
  };
  const maxT = Math.min(0.6, (median || 0.6) * 1.08);
  const cands = [];
  for (let T = 0.09; T <= maxT; T += 0.002) cands.push([T, score(T)]);
  if (!cands.length) return { sec: null, fit: 0, pattern: [] };
  const best = Math.max(...cands.map((c) => c[1]));
  let T = cands.filter((c) => c[1] >= best * 0.92).pop()[0];

  // least-squares refine: T = Σ x·n / Σ n²
  let num = 0, den = 0;
  for (const x of iois) { const n = Math.max(1, Math.round(x / T)); num += x * n; den += n * n; }
  T = num / den;

  const pattern = iois.map((x) => Math.max(1, Math.round(x / T)));
  return {
    sec: round4(T),
    bpmAsQuarter: round1(60 / T),       // if the tatum were a quarter note
    fit: round2(score(T)),              // 0–1: how well IOIs sit on the grid
    pattern,                            // each IOI in tatums, e.g. [2,2,3,2,3]
    patternText: pattern.join('-'),
  };
}

/**
 * Tempo candidates: autocorrelation of the ODF inside the region,
 * searched between 50 and 220 BPM. Returns the 3 strongest peaks.
 */
export function tempoCandidates(det, start, end) {
  const { odf, hopSec } = det;
  const f0 = Math.max(0, Math.floor(start / hopSec));
  const f1 = Math.min(odf.length, Math.ceil(end / hopSec));
  const n = f1 - f0;
  const minLag = Math.round(60 / 220 / hopSec);
  const maxLag = Math.min(Math.round(60 / 50 / hopSec), n - 1);
  if (maxLag <= minLag) return [];

  // mean-removed segment
  let mean = 0;
  for (let i = f0; i < f1; i++) mean += odf[i];
  mean /= n;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = odf[f0 + i] - mean;
  let e0 = 0;
  for (let i = 0; i < n; i++) e0 += x[i] * x[i];
  if (e0 <= 0) return [];

  const acf = new Float32Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1 && lag < n; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += x[i] * x[i + lag];
    acf[lag] = s / e0;
  }
  const peaks = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (acf[lag] > 0 && acf[lag] >= acf[lag - 1] && acf[lag] >= acf[lag + 1]) {
      peaks.push({ bpm: round1(60 / (lag * hopSec)), strength: round2(acf[lag]), periodSec: round3(lag * hopSec) });
    }
  }
  return peaks.sort((a, b) => b.strength - a.strength).slice(0, 3);
}

/**
 * Lay the onsets on the tatum grid, starting at the first strong onset.
 * cells[i] = accent weight in that cell (consonants count 20 % more).
 * acf[g]   = how strongly the accent pattern repeats every g cells (g = 1..16);
 *            Step 3 turns these into meter suggestions (3 → waltz, 7 → 7/8 …).
 */
function accentGrid(onsets, T, end) {
  if (!T) return null;
  const strengths = onsets.map((o) => o.strength).sort((a, b) => a - b);
  const med = strengths[Math.floor(strengths.length / 2)];
  const anchor = onsets.find((o) => o.strength >= med).time;
  const nCells = Math.max(1, Math.floor((end - anchor) / T) + 1);
  const cells = new Array(nCells).fill(0);
  let onGrid = 0;
  onsets.forEach((o) => {
    if (o.time < anchor) return;
    const pos = (o.time - anchor) / T;
    const i = Math.round(pos);
    if (Math.abs(pos - i) <= 0.35 && i < nCells) {
      cells[i] += o.strength * (o.kind === 'consonant' ? 1.2 : 1);
      onGrid++;
    }
  });
  let e0 = 0;
  cells.forEach((v) => (e0 += v * v));
  const acf = [0];
  for (let g = 1; g <= 16; g++) {
    let s = 0;
    for (let i = 0; i + g < nCells; i++) s += cells[i] * cells[i + g];
    acf.push(e0 ? round3(s / e0) : 0);
  }
  // share of accent weight on odd cells (off-the-pulse = syncopation)
  let odd = 0, all = 0;
  cells.forEach((v, i) => { all += v; if (i % 2) odd += v; });
  return {
    anchor: round3(anchor),
    cellSec: T,
    cells: cells.map(round3),
    onGridShare: round2(onGrid / onsets.length),
    acf,
    offbeatShare: all ? round2(odd / all) : 0,
  };
}

/**
 * Long–short ratio of consecutive IOI pairs that together make two tatums.
 * ~1.0 straight · ~1.5 light swing · ~2.0 triplet feel (6/8, shuffle).
 */
function swingRatio(iois, T) {
  if (!T) return null;
  const ratios = [];
  for (let i = 0; i + 1 < iois.length; i++) {
    const a = iois[i], b = iois[i + 1];
    if (Math.abs(a + b - 2 * T) < 0.18 * 2 * T && b > 0) { ratios.push(a / b); i++; }
  }
  if (ratios.length < 3) return { ratio: null, pairs: ratios.length };
  ratios.sort((x, y) => x - y);
  return { ratio: round2(ratios[Math.floor(ratios.length / 2)]), pairs: ratios.length };
}

/* ------------------------------ utils ----------------------------------- */
const nearestOf = (arr, x) => arr.reduce((b, v) => (Math.abs(v - x) < Math.abs(b - x) ? v : b), arr[0]);
const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;
const round3 = (x) => Math.round(x * 1000) / 1000;
const round4 = (x) => Math.round(x * 10000) / 10000;

/**
 * @typedef {object} VocalTake
 * @property {string} name
 * @property {number} duration     seconds
 * @property {number} sampleRate   ANALYSIS_RATE
 * @property {Float32Array} samples  mono
 * @property {string} url          blob URL of the original file (playback)
 *
 * @typedef {object} OnsetAnalysis
 * @property {{odf:Float32Array, rmsDb:Float32Array, bright:Float32Array, hopSec:number, frames:number}} det
 * @property {{time:number, strength:number, kind:'consonant'|'vowel'}[]} onsets
 * @property {number} sensitivity
 *
 * @typedef {object} RegionRhythm
 * @property {boolean} enough
 * @property {object} ioi        values, median, cv, histogram …
 * @property {object} tatum      sec, fit, pattern ("2-2-3-2-3")
 * @property {object[]} tempos   [{bpm, strength}]
 * @property {object} grid       accent cells + periodicity acf[1..16]
 * @property {object} swing      long/short ratio
 */
