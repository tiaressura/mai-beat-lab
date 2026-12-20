/* ==========================================================================
   pianoSeparation.js — "piano mode": voice + piano take → voice only.

   1. Decode the file here with Chromium (WAV, MP3, Telegram OGG/Opus …)
      at 44.1 kHz and send it to Electron as a plain WAV.
   2. Electron runs Demucs (Python, offline) — see electron/main.js and
      separator/separate.py. Results are cached, so a take is only ever
      separated once.
   3. The separated vocal comes back as a WAV File and goes through
      loadVocal() exactly like a vocal-only upload. The piano part is
      kept too, for the Key & chords analysis.
   ========================================================================== */
import { decodeAudioFile, toMono, ANALYSIS_RATE } from './vocalAnalyzer.js';
import { encodeWav } from '../audio/wav.js';

export const SETUP_MESSAGE = '⎔ Piano mode needs a one-time setup: run “Setup Piano Mode.bat” in the Mai Beat Lab folder.';
export const FAILED_MESSAGE = '⎔ Couldn’t separate the voice from the piano. Try again, or turn off “With piano” for vocal-only takes.';

/** Error the UI shows as a calm purple line (never red, never a popup). */
export class SeparationError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'SeparationError';
    this.detail = detail;
  }
}

const bridge = () => (typeof window !== 'undefined' ? window.bard?.separator : null);

/** → { ready, reason } — reason: 'not-electron' | 'missing-folder' | 'not-installed' | 'setup-incomplete' */
export async function separatorStatus() {
  const b = bridge();
  if (!b) return { ready: false, reason: 'not-electron' };
  try { return await b.status(); } catch { return { ready: false, reason: 'not-electron' }; }
}

/** Stop a running separation (e.g. when another file is loaded). */
export function cancelSeparation() { bridge()?.cancel(); }

/**
 * Separate a voice + piano recording.
 * @param {File} file
 * @param {(p:{stage:string, value:number|null}) => void} [onProgress]
 * @returns {Promise<{ vocalFile: File, accompaniment: Float32Array }>}
 *          accompaniment = mono piano at ANALYSIS_RATE (for chord detection)
 */
export async function separateVocal(file, onProgress) {
  const status = await separatorStatus();
  if (!status.ready) throw new SeparationError(SETUP_MESSAGE, status.reason);

  onProgress?.({ stage: 'preparing', value: null });
  const { buffer } = await decodeAudioFile(file, 44100);   // throws VocalFormatError
  const wav = encodeWav(buffer, 16);

  const off = bridge().onProgress((p) => onProgress?.(p));
  let res;
  try {
    res = await bridge().run(wav);
  } finally {
    off();
  }
  if (!res?.ok) {
    if (res?.reason === 'cancelled') throw new SeparationError('cancelled', 'cancelled');
    if (res?.reason && res.reason !== 'failed') throw new SeparationError(SETUP_MESSAGE, res.reason);
    throw new SeparationError(FAILED_MESSAGE, res?.detail);
  }

  const base = file.name.replace(/\.[^.]+$/, '');
  const vocalFile = new File([res.vocals], `${base} (vocal).wav`, { type: 'audio/wav' });
  const pianoFile = new File([res.accompaniment], `${base} (piano).wav`, { type: 'audio/wav' });
  const { buffer: pianoBuf } = await decodeAudioFile(pianoFile, ANALYSIS_RATE);
  return { vocalFile, accompaniment: toMono(pianoBuf) };
}
