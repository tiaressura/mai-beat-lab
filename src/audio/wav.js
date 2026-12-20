/* wav.js — tiny PCM WAV encoder shared by stem export and piano-mode separation. */

/**
 * Encode an AudioBuffer as a PCM WAV file.
 * @param {AudioBuffer} buffer
 * @param {16|24} bitDepth
 * @returns {ArrayBuffer}
 */
export function encodeWav(buffer, bitDepth = 24) {
  const ch = buffer.numberOfChannels;
  const sr = buffer.sampleRate;
  const len = buffer.length;
  const bps = bitDepth / 8;
  const dataSize = len * ch * bps;
  const ab = new ArrayBuffer(44 + dataSize);
  const v = new DataView(ab);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));

  str(0, 'RIFF'); v.setUint32(4, 36 + dataSize, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);     // PCM
  v.setUint16(22, ch, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * ch * bps, true); v.setUint16(32, ch * bps, true); v.setUint16(34, bitDepth, true);
  str(36, 'data'); v.setUint32(40, dataSize, true);

  const chans = Array.from({ length: ch }, (_, c) => buffer.getChannelData(c));
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < ch; c++) {
      const x = Math.max(-1, Math.min(1, chans[c][i]));
      if (bitDepth === 16) {
        v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); o += 2;
      } else {
        const n = Math.round(x < 0 ? x * 0x800000 : x * 0x7fffff);
        v.setUint8(o, n & 0xff); v.setUint8(o + 1, (n >> 8) & 0xff); v.setUint8(o + 2, (n >> 16) & 0xff); o += 3;
      }
    }
  }
  return ab;
}
