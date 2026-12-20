/* ==========================================================================
   Kit sounds per variation. Variation 0 = the genre's own sound, untouched.
   "New variation" walks through these flavours so each variation also
   sounds different, not only plays different notes.
   ========================================================================== */
import { GenreRules } from './genreRules.js';

export const KIT_FLAVOURS = [
  null,  // 0: genre default
  { name: 'Tight',  kick: { decay: 0.7, pitchDecay: 0.8 }, snare: { decay: 0.75, filterFreq: 1.2 }, hat: { decay: 0.7, openDecay: 0.7 }, bass: { filterFreq: 1.15 }, chords: { filterFreq: 1.1 }, melody: { type: 'square' } },
  { name: 'Deep',   kick: { decay: 1.4, pitchDecay: 1.4, octaves: 1 }, snare: { decay: 1.15, filterFreq: 0.8 }, hat: { filterFreq: 0.85 }, bass: { filterFreq: 0.75 }, chords: { filterFreq: 0.8 }, melody: { type: 'sine' } },
  { name: 'Bright', kick: { pitchDecay: 0.7 }, snare: { filterFreq: 1.4, noise: 'white' }, hat: { filterFreq: 1.25 }, bass: { filterFreq: 1.4 }, chords: { filterFreq: 1.35 }, melody: { type: 'sawtooth' } },
  { name: 'Dusty',  snare: { noise: 'pink' }, drumBus: { lowpass: 9000, drive: 0.25 }, bass: { filterFreq: 0.85 }, chords: { filterFreq: 0.75 }, melody: { type: 'triangle' } },
  { name: 'Punchy', kick: { decay: 0.9, octaves: 1, volume: 1.5 }, snare: { decay: 0.9, volume: 1 }, hat: { decay: 0.85 }, bass: { filterFreq: 1.2 }, chords: { filterFreq: 1.0 }, melody: { type: 'square' } },
  { name: 'Roomy',  snare: { decay: 1.5 }, hat: { decay: 1.3, openDecay: 1.3 }, bass: { filterFreq: 0.95 }, chords: { filterFreq: 0.9 }, melody: { type: 'triangle' } },
];

/** Which flavour a variation uses (0 → default; 1… cycles through the six). */
export const flavourOf = (variation = 0) => (variation > 0 ? ((variation - 1) % (KIT_FLAVOURS.length - 1)) + 1 : 0);
export const kitSoundName = (variation = 0) => KIT_FLAVOURS[flavourOf(variation)]?.name ?? 'genre default';

const MULT = new Set(['decay', 'pitchDecay', 'filterFreq', 'openDecay']);   // multiplied
const ADD = new Set(['octaves', 'volume']);                                  // added

function tweak(base, t) {
  if (!t) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(t)) {
    if (MULT.has(k) && typeof base[k] === 'number') out[k] = base[k] * v;
    else if (ADD.has(k) && typeof base[k] === 'number') out[k] = base[k] + v;
    else if (k === 'lowpass') out[k] = Math.min(base[k], v);
    else if (k === 'drive') out[k] = Math.max(base[k] || 0, v);
    else if (k === 'type') { if (base.engine !== 'fm') out[k] = v; }
    else out[k] = v;
  }
  return out;
}

/** The sound settings for a genre + variation (variation 0 → exactly GenreRules[genre].sound). */
export function soundFor(genre, variation = 0) {
  const s = GenreRules[genre].sound;
  const f = KIT_FLAVOURS[flavourOf(variation)];
  if (!f) return s;
  return {
    ...s,
    kick: tweak(s.kick, f.kick), snare: tweak(s.snare, f.snare), hat: tweak(s.hat, f.hat),
    drumBus: tweak(s.drumBus, f.drumBus), bass: tweak(s.bass, f.bass),
    chords: tweak(s.chords, f.chords), melody: tweak(s.melody, f.melody),
  };
}
