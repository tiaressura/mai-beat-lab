/* ==========================================================================
   sections.js — the section/tag system shared by the Vocal Mapper and
   (later) the beat timeline, so a section looks identical everywhere.

   Symbols (drawn as SVG by <SectionSymbol>, so they never fall back to a
   missing-glyph box):
     ✧ Intro / Outro   ⎔ Verse   ◇ Pre-Chorus   ◈ Chorus   ⬡ Bridge   ▽ Breakdown
   (◇ is the chorus diamond without its centre: it builds toward ◈;
    ▽ points down: the energy drops.)
   Colours: cool tones only — NO RED.
   ========================================================================== */

export const SECTION_TYPES = {
  intro:  { id: 'intro',  label: 'Intro',  glyph: '✧', color: '#7dd3fc', importance: 1 },
  verse:  { id: 'verse',  label: 'Verse',  glyph: '⎔', color: '#0ea5e9', importance: 2 },
  prechorus: { id: 'prechorus', label: 'Pre-Chorus', glyph: '◇', color: '#6366f1', importance: 2 },
  chorus: { id: 'chorus', label: 'Chorus', glyph: '◈', color: '#7e22ce', importance: 3 },
  bridge: { id: 'bridge', label: 'Bridge', glyph: '⬡', color: '#a78bfa', importance: 2 },
  breakdown: { id: 'breakdown', label: 'Breakdown', glyph: '▽', color: '#64748b', importance: 2 },
  outro:  { id: 'outro',  label: 'Outro',  glyph: '✧', color: '#7dd3fc', importance: 1 },
};

/** Display order for pickers. */
export const SECTION_ORDER = ['intro', 'verse', 'prechorus', 'chorus', 'bridge', 'breakdown', 'outro'];

/** Lighter version of a section colour for text and thin lines on dark backgrounds. */
export const SECTION_TEXT = {
  intro: '#bae6fd', verse: '#7dd3fc', prechorus: '#a5b4fc', chorus: '#c084fc', bridge: '#c4b5fd', breakdown: '#cbd5e1', outro: '#bae6fd',
};

/** "rgba()" helper for translucent fills. */
export function withAlpha(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

let nextId = 1;
/** Create a region object. Times are in seconds. */
export const makeRegion = (type, start, end) => ({ id: `r${nextId++}`, type, start, end });
