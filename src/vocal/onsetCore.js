/* ==========================================================================
   onsetCore.js — pure DSP for vocal onset detection (no DOM, no Meyda import).
   The feature extractor is injected, so this file runs in the Web Worker
   (with Meyda) and in Node tests (with a plain FFT).

   Pipeline (per frame of `frameSize` samples, hop `hop`):
   1. SuperFlux-style spectral flux on a log-compressed magnitude spectrum.
      The previous frame is max-filtered across frequency first, so vibrato
      and pitch slides — constant in sung vocals — do NOT read as new onsets.
   2. Log-energy rise (catches soft vowel entries that have little flux).
   3. Combined Onset Detection Function (ODF) = 0.7·flux + 0.3·energy rise.
   4. Adaptive peak picking (local max + above local mean + min gap).
   5. Each onset is labelled "consonant" (noisy, bright attack) or "vowel".
   ========================================================================== */

export const DEFAULTS = {
  frameSize: 1024,      // FFT size (power of two) — ~46 ms at 22.05 kHz
  hop: 128,             // ~5.8 ms time resolution at 22.05 kHz
  maxFreq: 8000,        // ignore spectrum above this (breath/noise)
  compression: 100,     // log(1 + C·|X|)
  maxFilterBins: 3,     // SuperFlux frequency max-filter width
  fluxLag: 2,           // compare with the frame `lag` hops back
  sensitivity: 0.5,     // 0 = only obvious onsets, 1 = every tiny syllable
  minGapSec: 0.07,      // two onsets can't be closer than this
  silenceDb: -45,       // frames quieter than (peak − 45 dB) can't hold onsets
};

/**
 * Compute the onset detection function for a mono signal.
 * @param {Float32Array} samples  mono audio
 * @param {number} sampleRate
 * @param {(frame: Float32Array) => {amplitudeSpectrum: Float32Array|number[], rms: number, zcr: number}} extract
 * @param {object} [opts]  see DEFAULTS
 * @param {(p: number) => void} [onProgress]  0–1
 * @returns {{odf: Float32Array, rmsDb: Float32Array, bright: Float32Array, zcr: Float32Array, hopSec: number, frames: number}}
 */
export function computeODF(samples, sampleRate, extract, opts = {}, onProgress) {
  const o = { ...DEFAULTS, ...opts };
  const N = o.frameSize;
  const frames = Math.max(0, Math.floor((samples.length - N) / o.hop) + 1);
  const bins = N / 2;
  const maxBin = Math.min(bins, Math.round((o.maxFreq / sampleRate) * N));
  const hiBin = Math.round((3000 / sampleRate) * N);       // "bright" band starts at 3 kHz
  const lowBin = Math.max(2, Math.round((250 / sampleRate) * N)); // "low" band: bass / kick region (< 250 Hz)

  const flux = new Float32Array(frames);
  const low = new Float32Array(frames);   // flux of the low band only (bass notes, kick-like hits)
  const rise = new Float32Array(frames);
  const rmsDb = new Float32Array(frames);
  const bright = new Float32Array(frames);
  const zcr = new Float32Array(frames);

  // Ring buffer of previous log spectra for the lagged comparison
  const history = [];
  const frame = new Float32Array(N);
  let prevDb = -120;

  for (let f = 0; f < frames; f++) {
    frame.set(samples.subarray(f * o.hop, f * o.hop + N));
    const feat = extract(frame);
    const mag = feat.amplitudeSpectrum;

    // log-compressed spectrum (limited to maxBin)
    const logSpec = new Float32Array(maxBin);
    let total = 0, high = 0;
    for (let k = 1; k < maxBin; k++) {
      const m = mag[k];
      logSpec[k] = Math.log1p(o.compression * m);
      total += m;
      if (k >= hiBin) high += m;
    }

    // SuperFlux: positive difference vs. max-filtered older frame
    const ref = history.length >= o.fluxLag ? history[history.length - o.fluxLag] : null;
    if (ref) {
      let s = 0, sl = 0;
      const w = o.maxFilterBins >> 1;
      for (let k = 1; k < maxBin; k++) {
        let mx = 0;
        for (let j = Math.max(1, k - w); j <= Math.min(maxBin - 1, k + w); j++) if (ref[j] > mx) mx = ref[j];
        const d = logSpec[k] - mx;
        if (d > 0) { s += d; if (k <= lowBin) sl += d; }
      }
      flux[f] = s;
      low[f] = sl;
    }
    history.push(logSpec);
    if (history.length > o.fluxLag) history.shift();

    const db = 20 * Math.log10((feat.rms || 0) + 1e-9);
    rmsDb[f] = db;
    rise[f] = Math.max(0, db - prevDb);
    prevDb = db;
    bright[f] = total > 0 ? high / total : 0;
    zcr[f] = feat.zcr ?? 0;

    if (onProgress && f % 2000 === 0) onProgress(f / frames);
  }

  // Normalise each cue by a robust maximum (99th percentile) and combine
  const nFlux = normalizeRobust(flux);
  const nRise = normalizeRobust(rise);
  const odf = new Float32Array(frames);
  for (let f = 0; f < frames; f++) odf[f] = 0.7 * nFlux[f] + 0.3 * nRise[f];
  const smooth = movingAverage(odf, 3);

  const lowFlux = movingAverage(normalizeRobust(low), 3);

  onProgress?.(1);
  // A transient shows up in a frame's spectrum before the frame's centre reaches it,
  // and the lag/smoothing add one more hop. Shift reported times by that amount
  // (measured ≈ 29 ms at 22.05 kHz) so onset markers sit on the actual attack.
  const latencySec = (N / 2 + o.hop) / sampleRate;
  return { odf: smooth, lowFlux, rmsDb, bright, zcr, hopSec: o.hop / sampleRate, latencySec, frames };
}

/**
 * Adaptive peak picking on the ODF.
 * @returns {{time:number, frame:number, strength:number, kind:'consonant'|'vowel'}[]}
 */
export function pickOnsets(det, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const { odf, rmsDb, bright, hopSec, frames, latencySec = 0 } = det;
  const toF = (sec) => Math.max(1, Math.round(sec / hopSec));
  const preMax = toF(0.03), postMax = toF(0.03);
  const preAvg = toF(0.1), postAvg = toF(0.07);
  const minGap = toF(o.minGapSec);
  // sensitivity 0..1 → threshold offset 0.16..0.02
  const delta = 0.16 - 0.14 * Math.max(0, Math.min(1, o.sensitivity));

  let peakDb = -120;
  for (let f = 0; f < frames; f++) if (rmsDb[f] > peakDb) peakDb = rmsDb[f];
  const gateDb = peakDb + o.silenceDb;

  const onsets = [];
  let last = -Infinity;
  for (let f = 1; f < frames - 1; f++) {
    const v = odf[f];
    if (v < delta) continue;
    // must be the local maximum
    let isMax = true;
    for (let j = Math.max(0, f - preMax); j <= Math.min(frames - 1, f + postMax); j++) {
      if (odf[j] > v) { isMax = false; break; }
    }
    if (!isMax) continue;
    // must stand out from the local average
    let sum = 0, n = 0;
    for (let j = Math.max(0, f - preAvg); j <= Math.min(frames - 1, f + postAvg); j++) { sum += odf[j]; n++; }
    if (v < sum / n + delta) continue;
    // must not be silence (check a few frames after, where the sound actually is)
    const loud = Math.max(rmsDb[f], rmsDb[Math.min(frames - 1, f + 3)]);
    if (loud < gateDb) continue;
    if (f - last < minGap) {
      // too close: keep the stronger of the two
      if (onsets.length && v > onsets[onsets.length - 1].strength) onsets.pop();
      else continue;
    }
    const b = (bright[f] + bright[Math.min(frames - 1, f + 1)]) / 2;
    onsets.push({ time: round4(f * hopSec + latencySec), frame: f, strength: round3(v), kind: b > 0.22 ? 'consonant' : 'vowel' });
    last = f;
  }
  return onsets;
}

/* ------------------------------ helpers --------------------------------- */

export function normalizeRobust(arr) {
  const sorted = Float32Array.from(arr).sort();
  const p99 = sorted[Math.floor(sorted.length * 0.99)] || 1;
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = Math.min(1.5, arr[i] / (p99 || 1));
  return out;
}

export function movingAverage(arr, width) {
  const out = new Float32Array(arr.length);
  const h = width >> 1;
  for (let i = 0; i < arr.length; i++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(arr.length - 1, i + h); j++) { s += arr[j]; n++; }
    out[i] = s / n;
  }
  return out;
}

const round3 = (x) => Math.round(x * 1000) / 1000;
const round4 = (x) => Math.round(x * 10000) / 10000;
