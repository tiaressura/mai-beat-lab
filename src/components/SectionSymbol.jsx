/* --------------------------------------------------------------------------
   SectionSymbol — the geometric section marks, drawn as SVG so they look
   identical on every PC (no font fallback boxes) and scale crisply.
     ✧ Intro / Outro   ⎔ Verse   ◇ Pre-Chorus   ◈ Chorus   ⬡ Bridge   ▽ Breakdown
   Colour comes from `currentColor`, so set it with a text-* class or style.
   -------------------------------------------------------------------------- */
import { SECTION_TYPES } from '../vocal/sections.js';

const SHAPES = {
  // ✧ four-point sparkle (outline)
  intro: <path d="M12 2.5 C12.9 8.2 15.8 11.1 21.5 12 C15.8 12.9 12.9 15.8 12 21.5 C11.1 15.8 8.2 12.9 2.5 12 C8.2 11.1 11.1 8.2 12 2.5 Z" />,
  outro: <path d="M12 2.5 C12.9 8.2 15.8 11.1 21.5 12 C15.8 12.9 12.9 15.8 12 21.5 C11.1 15.8 8.2 12.9 2.5 12 C8.2 11.1 11.1 8.2 12 2.5 Z" />,
  // ⎔ hexagon with points left/right
  verse: <path d="M2.5 12 L7.25 4.5 H16.75 L21.5 12 L16.75 19.5 H7.25 Z" />,
  // ◈ diamond with a solid inner diamond
  chorus: (
    <>
      <path d="M12 2.5 L21.5 12 L12 21.5 L2.5 12 Z" />
      <path d="M12 8 L16 12 L12 16 L8 12 Z" fill="currentColor" stroke="none" />
    </>
  ),
  // ◇ outline diamond (the chorus shape without its centre — it builds toward ◈)
  prechorus: <path d="M12 2.5 L21.5 12 L12 21.5 L2.5 12 Z" />,
  // ▽ downward triangle — the energy drops
  breakdown: <path d="M3 5 H21 L12 20.5 Z" />,
  // ⬡ hexagon with points up/down
  bridge: <path d="M12 2.5 L20.2 7.25 V16.75 L12 21.5 L3.8 16.75 V7.25 Z" />,
};

export default function SectionSymbol({ type, size = 16, className = '', title }) {
  const t = SECTION_TYPES[type];
  if (!t) return null;
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"
      className={`inline-block shrink-0 ${className}`}
      role="img" aria-label={title ?? `${t.glyph} ${t.label}`}
    >
      {SHAPES[type]}
    </svg>
  );
}
