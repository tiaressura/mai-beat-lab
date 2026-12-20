/* ==========================================================================
   pitchCore.js — pure DSP for the Key & chords analysis (no DOM, no Meyda
   import; the spectrum extractor is injected like in onsetCore.js).

   Per frame (4096-point FFT, ~46 ms hop at 22.05 kHz) it returns:
   - chroma[12]  energy per pitch class, from spectral peaks between
                 55 Hz and 1.76 kHz (used for piano chords)
   - bassChroma[12] the same for 40–260 Hz only (bass notes → chord roots)
   - melody      the sung note (MIDI) by harmonic summation: for every
                 candidate note, add up its first 6 harmonics; the
                 strongest candidate wins (used for vocal key + chords)
   - salience    how clearly that note stood out (0–1, low = unvoiced/noise)
   - rmsDb       loudness
   ========================================================================== */

export const PITCH_DEFAULTS = {
  frameSize: 4096,
  hop: 1024,
  minMidi: 40,   // E2 — lowest sung note we look for
  maxMidi: 88,   // E6
  harmonics: 6,
};

const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

/**
 * @param {Float32Array} samples  mono
 * @param {number} sampleRate
 * @param {(frame: Float32Array) => {amplitudeSpectrum: ArrayLike<number>, rms: number}} extract
 * @returns {{ chroma: Float32Array, melody: Int16Array, salience: Float32Array, rmsDb: Float32Array, hopSec: number, frames: number }}
 *          chroma is frames×12, row-major
 */
export function computePitchFrames(samples, sampleRate, extract, opts = {}, onProgress) {
  const o = { ...PITCH_DEFAULTS, ...opts };
  const N = o.frameSize;
  const frames = Math.max(0, Math.floor((samples.length - N) / o.hop) + 1);
  const binHz = sampleRate / N;

  // Precompute: which pitch class each bin belongs to, and how close it is to the note centre
  const lo = Math.max(1, Math.floor(55 / binHz));
  const hi = Math.min(N / 2 - 1, Math.ceil(1760 / binHz));
  const binPc = new Int8Array(N / 2).fill(-1);
  const binW = new Float32Array(N / 2);
  for (let k = lo; k <= hi; k++) {
    const midi = 69 + 12 * Math.log2((k * binHz) / 440);
    const near = Math.round(midi);
    const dist = Math.abs(midi - near);          // 0 = exactly on a note
    if (dist > 0.4) continue;
    binPc[k] = ((near % 12) + 12) % 12;
    binW[k] = 1 - dist / 0.4;                    // triangular weighting
  }

  const chroma = new Float32Array(frames * 12);
  const bassChroma = new Float32Array(frames * 12);
  const bassHi = Math.min(hi, Math.ceil(260 / binHz));
  const melody = new Int16Array(frames).fill(-1);
  const salience = new Float32Array(frames);
  const rmsDb = new Float32Array(frames);
  const frame = new Float32Array(N);

  const magAt = (mag, hz) => {                   // linear interpolation between bins
    const x = hz / binHz;
    const i = Math.floor(x);
    if (i + 1 >= mag.length) return 0;
    return mag[i] + (mag[i + 1] - mag[i]) * (x - i);
  };

  for (let f = 0; f < frames; f++) {
    frame.set(samples.subarray(f * o.hop, f * o.hop + N));
    const { amplitudeSpectrum: mag, rms } = extract(frame);
    rmsDb[f] = 20 * Math.log10((rms || 0) + 1e-9);

    // chroma: squared magnitude of on-pitch bins, normalised to sum 1
    let total = 0;
    for (let k = lo; k <= hi; k++) {
      if (binPc[k] < 0) continue;
      const e = mag[k] * mag[k] * binW[k];
      chroma[f * 12 + binPc[k]] += e;
      total += e;
    }
    if (total > 0) for (let p = 0; p < 12; p++) chroma[f * 12 + p] /= total;

    // bass chroma: same idea, low band only; NOT normalised, so quiet frames stay quiet
    for (let k = lo; k <= bassHi; k++) {
      if (binPc[k] < 0) continue;
      bassChroma[f * 12 + binPc[k]] += mag[k] * mag[k] * binW[k];
    }

    // melody: harmonic summation over candidate notes
    let best = -1, bestS = 0, sumS = 0, count = 0;
    for (let m = o.minMidi; m <= o.maxMidi; m++) {
      const f0 = midiToHz(m);
      let s = 0;
      for (let h = 1; h <= o.harmonics; h++) {
        const fh = f0 * h;
        if (fh >= sampleRate / 2) break;
        s += magAt(mag, fh) * Math.pow(0.8, h - 1);
      }
      // a sub-octave candidate gets every 2nd harmonic of the real note for free;
      // require its own fundamental to be present
      s *= Math.min(1, magAt(mag, f0) / (0.15 * (magAt(mag, 2 * f0) + 1e-9)));
      sumS += s; count++;
      if (s > bestS) { bestS = s; best = m; }
    }
    melody[f] = best;
    salience[f] = sumS > 0 ? Math.min(1, (bestS / (sumS / count)) / 12) : 0;

    if (onProgress && f % 500 === 0) onProgress(f / frames);
  }
  onProgress?.(1);
  return { chroma, bassChroma, melody, salience, rmsDb, hopSec: o.hop / sampleRate, frames };
}
