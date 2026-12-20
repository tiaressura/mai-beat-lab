/* ==========================================================================
   onsetWorker.js — heavy audio analysis off the UI thread, so the window
   never stutters while a long take is analysed.
   Imported by vocalAnalyzer.js as an inline worker (?worker&inline), which
   works the same in dev and in the packaged .exe.

   in : { id, kind: 'onsets'|'pitch', samples: Float32Array (transferred), sampleRate, opts }
   out: { id, type: 'progress', value }  |  { id, type: 'done', result }  |  { id, type: 'error', message }
   ========================================================================== */
import Meyda from 'meyda';
import { computeODF, pickOnsets, DEFAULTS } from './onsetCore.js';
import { computePitchFrames, PITCH_DEFAULTS } from './pitchCore.js';

self.onmessage = (e) => {
  const { id, kind = 'onsets', samples, sampleRate, opts = {} } = e.data;
  const progress = (p) => self.postMessage({ id, type: 'progress', value: p });
  try {
    // Meyda's offline API: configure, then extract frame by frame.
    Meyda.sampleRate = sampleRate;
    Meyda.windowingFunction = 'hanning';

    if (kind === 'pitch') {
      // Key & chords: sung note + chroma per ~46 ms frame
      const o = { ...PITCH_DEFAULTS, ...opts };
      Meyda.bufferSize = o.frameSize;
      const extract = (frame) => Meyda.extract(['amplitudeSpectrum', 'rms'], frame);
      const r = computePitchFrames(samples, sampleRate, extract, o, progress);
      self.postMessage({ id, type: 'done', result: r },
        [r.chroma.buffer, r.bassChroma.buffer, r.melody.buffer, r.salience.buffer, r.rmsDb.buffer]);
      return;
    }

    // Onsets (rhythm)
    const o = { ...DEFAULTS, ...opts };
    Meyda.bufferSize = o.frameSize;
    const extract = (frame) => Meyda.extract(['amplitudeSpectrum', 'rms', 'zcr'], frame);
    const det = computeODF(samples, sampleRate, extract, o, progress);
    const onsets = pickOnsets(det, o);
    self.postMessage(
      { id, type: 'done', result: { det, onsets } },
      [det.odf.buffer, det.lowFlux.buffer, det.rmsDb.buffer, det.bright.buffer, det.zcr.buffer], // hand arrays back without copying
    );
  } catch (err) {
    self.postMessage({ id, type: 'error', message: err?.message || String(err) });
  }
};
