/* --------------------------------------------------------------------------
   VocalWaveform — calm, fixed-height waveform with section regions.

   Mouse
     drag on empty space ....... create a region (uses the current Tag)
     click empty space ......... move the playhead there
     click a region ............ select it
     drag inside a region ...... move it
     drag a region's edge ...... resize it
   Keyboard (when the waveform has focus)
     Delete / Backspace ........ remove the selected region
     Esc ....................... deselect

   Design rules: fixed height (no layout shift), no animation except the
   playhead while audio plays, no red anywhere. Regions never overlap and
   (with Snap on) their edges snap to just before the nearest syllable.
   All pointer handling lives on one wrapper element; regions are plain
   divs with pointer-events: none, so behaviour stays predictable.
   -------------------------------------------------------------------------- */
import { useEffect, useMemo, useRef, useState } from 'react';
import { computePeaks } from '../vocal/vocalAnalyzer.js';
import { SECTION_TYPES, SECTION_TEXT, withAlpha, makeRegion } from '../vocal/sections.js';
import SectionSymbol from './SectionSymbol.jsx';

export const WAVE_HEIGHT = 200;   // total component height, px — never changes
const ONSET_LANE = 16;            // strip at the bottom for onset ticks
const EDGE_PX = 6;                // grab distance for region edges
const DRAG_PX = 4;                // movement before a click becomes a drag
const SNAP_PX = 8;                // snap distance to an onset
const MIN_LEN = 0.3;              // shortest region, seconds
const SNAP_LEAD = 0.02;           // region starts 20 ms before the syllable

const COLORS = {
  wave: '#0ea5e9',
  waveCore: '#7dd3fc',
  centre: 'rgba(190, 222, 255, 0.12)',
  consonant: '#7dd3fc',  // icy blue tick
  vowel: '#c084fc',      // purple tick
  playhead: '#c084fc',   // purple = "now" (Mai UI rule)
  bar: 'rgba(190, 222, 255, 0.10)',
  bar4: 'rgba(190, 222, 255, 0.22)',
  bar1: '#7dd3fc',
};

export default function VocalWaveform({
  take,              // VocalTake from loadVocal()
  onsets = [],       // from detectOnsets()/repickOnsets()
  regions,           // [{id, type, start, end}]
  selectedId,
  activeType,        // tag used for new regions
  snap = true,
  audio,             // HTMLAudioElement playing the take (for the playhead)
  gridTimes = null,  // optional bar start times (s): faint bar lines, every 4th brighter, bar 1 icy
  snapTimes = null,  // optional: snap region edges to these times (e.g. bar starts) instead of onsets
  onChange,          // (regions) => void
  onSelect,          // (id|null) => void
  onSeek,            // (seconds) => void
}) {
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const playheadRef = useRef(null);
  const gesture = useRef(null);
  const draftRef = useRef(null);
  const [width, setWidth] = useState(0);
  const [draft, setDraftState] = useState(null);
  const setDraft = (d) => { draftRef.current = d; setDraftState(d); };

  const duration = take?.duration || 1;
  const pps = width / duration; // pixels per second

  /* ---------------- measure (ResizeObserver, no polling) ---------------- */
  useEffect(() => {
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  /* ---------------- normalise once per take ---------------- */
  const peakAbs = useMemo(() => {
    if (!take) return 1;
    let m = 0;
    const s = take.samples;
    for (let i = 0; i < s.length; i++) { const v = Math.abs(s[i]); if (v > m) m = v; }
    return m || 1;
  }, [take]);

  /* ---------------- draw waveform + onset ticks ---------------- */
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !width) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(width * dpr);
    cv.height = Math.round(WAVE_HEIGHT * dpr);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, WAVE_HEIGHT);
    if (!take) return;

    const waveH = WAVE_HEIGHT - ONSET_LANE - 6;
    const mid = waveH / 2 + 2;
    const scale = (waveH / 2) * 0.92 / peakAbs;

    // centre line
    g.fillStyle = COLORS.centre;
    g.fillRect(0, Math.round(mid), width, 1);

    // waveform: one bar per CSS pixel, outer body + brighter core
    const peaks = computePeaks(take.samples, width);
    const pass = (color, k) => {
      g.fillStyle = color;
      for (let x = 0; x < width; x++) {
        const y1 = mid - peaks[2 * x + 1] * scale * k, y2 = mid - peaks[2 * x] * scale * k;
        g.fillRect(x, y1, 1, Math.max(1, y2 - y1));
      }
    };
    pass(withAlpha(COLORS.wave, 0.75), 1);       // body
    pass(withAlpha(COLORS.waveCore, 0.55), 0.45); // brighter core

    // bar grid (song mode)
    if (gridTimes?.length) {
      gridTimes.forEach((t, i) => {
        const x = Math.round((t / duration) * width);
        g.fillStyle = i === 0 ? COLORS.bar1 : i % 4 === 0 ? COLORS.bar4 : COLORS.bar;
        g.fillRect(x, 0, i === 0 ? 2 : 1, WAVE_HEIGHT - ONSET_LANE);
      });
      g.fillStyle = COLORS.bar1;
      g.font = 'bold 11px system-ui, sans-serif';
      g.fillText('1', Math.round((gridTimes[0] / duration) * width) + 4, 12);
    }

    // onset lane
    g.fillStyle = 'rgba(7, 14, 28, 0.6)';
    g.fillRect(0, WAVE_HEIGHT - ONSET_LANE, width, ONSET_LANE);
    for (const o of onsets) {
      const x = (o.time / duration) * width;
      const h = 4 + Math.min(1, o.strength) * (ONSET_LANE - 6);
      g.fillStyle = o.kind === 'consonant' ? COLORS.consonant : COLORS.vowel;
      g.fillRect(Math.round(x), WAVE_HEIGHT - h - 1, 1.5, h);
    }
  }, [take, onsets, width, peakAbs, duration, gridTimes]);

  /* ---------------- playhead (rAF only while playing) ---------------- */
  useEffect(() => {
    if (!audio || !take) return;
    let raf = 0;
    const place = () => {
      const x = (audio.currentTime / duration) * width;
      if (playheadRef.current) playheadRef.current.style.transform = `translateX(${x}px)`;
    };
    const tick = () => { place(); if (!audio.paused) raf = requestAnimationFrame(tick); };
    const onPlay = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(tick); };
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', place);
    audio.addEventListener('seeked', place);
    place();
    return () => {
      cancelAnimationFrame(raf);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', place);
      audio.removeEventListener('seeked', place);
    };
  }, [audio, take, width, duration]);

  /* ---------------- geometry helpers ---------------- */
  const timeAt = (clientX) => {
    const r = wrapRef.current.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * duration;
  };

  const hitTest = (t) => {
    const x = t * pps;
    // edges first (selected region wins ties), then bodies
    const ordered = [...regions].sort((a, b) => (a.id === selectedId ? -1 : b.id === selectedId ? 1 : 0));
    for (const r of ordered) {
      if (Math.abs(x - r.start * pps) <= EDGE_PX) return { r, mode: 'start' };
      if (Math.abs(x - r.end * pps) <= EDGE_PX) return { r, mode: 'end' };
    }
    for (const r of regions) if (t > r.start && t < r.end) return { r, mode: 'move' };
    return null;
  };

  /** Free space around a time (create) or around a region (move/resize). */
  const boundsAround = (from, to, excludeId) => {
    let lo = 0, hi = duration;
    for (const o of regions) {
      if (o.id === excludeId) continue;
      if (o.end <= from + 1e-6) lo = Math.max(lo, o.end);
      if (o.start >= to - 1e-6) hi = Math.min(hi, o.start);
    }
    return { lo, hi };
  };

  /** Snap to just before the nearest onset within SNAP_PX. */
  const snapT = (t) => {
    if (snap && snapTimes?.length && pps) {            // song mode: snap to the nearest bar line
      const near = snapTimes.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b), snapTimes[0]);
      return Math.abs(near - t) * pps <= SNAP_PX * 3 ? near : t;
    }
    if (!snap || !onsets.length || !pps) return t;
    let lo = 0, hi = onsets.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (onsets[m].time < t) lo = m + 1; else hi = m; }
    const near = [onsets[lo - 1], onsets[lo]].filter(Boolean)
      .reduce((b, o) => (!b || Math.abs(o.time - t) < Math.abs(b.time - t) ? o : b), null);
    if (near && Math.abs(near.time - t) * pps <= SNAP_PX) return Math.max(0, near.time - SNAP_LEAD);
    return t;
  };

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /* ---------------- pointer handling ---------------- */
  const onPointerDown = (e) => {
    if (!take || e.button !== 0) return;
    wrapRef.current.setPointerCapture(e.pointerId);
    wrapRef.current.focus({ preventScroll: true });
    const t = timeAt(e.clientX);
    const hit = hitTest(t);
    const b = hit ? boundsAround(hit.r.start, hit.r.end, hit.r.id) : boundsAround(t, t);
    gesture.current = { x0: e.clientX, t0: t, hit, started: false, ...b };
    if (hit) onSelect(hit.r.id);
  };

  const onPointerMove = (e) => {
    if (!take) return;
    const g = gesture.current;
    const t = timeAt(e.clientX);
    if (!g) { // hover: show what a press would do
      const h = hitTest(t);
      wrapRef.current.style.cursor = !h ? 'crosshair' : h.mode === 'move' ? 'grab' : 'ew-resize';
      return;
    }
    if (!g.started && Math.abs(e.clientX - g.x0) < DRAG_PX) return;
    g.started = true;

    if (!g.hit) { // create
      const a = clamp(snapT(Math.min(g.t0, t)), g.lo, g.hi);
      const b = clamp(snapT(Math.max(g.t0, t)), g.lo, g.hi);
      setDraft({ id: null, type: activeType, start: a, end: b });
      return;
    }
    const r = g.hit.r;
    if (g.hit.mode === 'start') setDraft({ ...r, start: clamp(snapT(t), g.lo, r.end - MIN_LEN) });
    else if (g.hit.mode === 'end') setDraft({ ...r, end: clamp(snapT(t), r.start + MIN_LEN, g.hi) });
    else {
      const len = r.end - r.start;
      const s = clamp(snapT(r.start + (t - g.t0)), g.lo, g.hi - len);
      setDraft({ ...r, start: s, end: s + len });
      wrapRef.current.style.cursor = 'grabbing';
    }
  };

  const onPointerUp = () => {
    const g = gesture.current;
    gesture.current = null;
    const d = draftRef.current;
    setDraft(null);
    if (!g) return;
    if (!g.started) {                       // a click, not a drag
      if (!g.hit) { onSelect(null); onSeek?.(g.t0); }
      return;
    }
    if (!d) return;
    if (d.id === null) {                    // new region
      if (d.end - d.start < MIN_LEN) return;
      const r = makeRegion(d.type, d.start, d.end);
      onChange([...regions, r].sort((a, b) => a.start - b.start));
      onSelect(r.id);
    } else {                                // moved / resized
      onChange(regions.map((r) => (r.id === d.id ? { ...r, start: d.start, end: d.end } : r)));
    }
  };

  const onKeyDown = (e) => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
      e.preventDefault();
      onChange(regions.filter((r) => r.id !== selectedId));
      onSelect(null);
    } else if (e.key === 'Escape') onSelect(null);
  };

  /* ---------------- render ---------------- */
  const shown = regions.map((r) => (draft && draft.id === r.id ? draft : r));
  if (draft && draft.id === null) shown.push({ ...draft, id: '__draft' });

  return (
    <div
      ref={wrapRef}
      tabIndex={0}
      aria-label="Vocal waveform. Drag to tag a section."
      className="relative w-full select-none overflow-hidden rounded-inner border border-line bg-well outline-none focus-visible:ring-2 focus-visible:ring-icy"
      style={{ height: WAVE_HEIGHT, touchAction: 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
    >
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />

      {shown.map((r) => {
        const t = SECTION_TYPES[r.type];
        const sel = r.id === selectedId || r.id === '__draft';
        const left = r.start * pps;
        const w = Math.max(1, (r.end - r.start) * pps);
        return (
          <div
            key={r.id}
            className="pointer-events-none absolute top-0"
            style={{
              left, width: w, bottom: ONSET_LANE,
              background: withAlpha(t.color, sel ? 0.28 : 0.16),
              borderLeft: `1px solid ${withAlpha(SECTION_TEXT[r.type], 0.85)}`,
              borderRight: `1px solid ${withAlpha(SECTION_TEXT[r.type], 0.85)}`,
              boxShadow: sel ? `inset 0 0 0 2px ${withAlpha(SECTION_TEXT[r.type], 0.9)}` : 'none',
            }}
          >
            {w > 44 && (
              <span
                className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold"
                style={{ color: SECTION_TEXT[r.type], background: 'rgba(7, 14, 28, 0.7)' }}
              >
                <SectionSymbol type={r.type} size={12} />
                {w > 90 && t.label}
              </span>
            )}
          </div>
        );
      })}

      {/* playhead: moved by transform only — no re-render, no layout */}
      <div
        ref={playheadRef}
        className="pointer-events-none absolute left-0 top-0 w-px"
        style={{ height: WAVE_HEIGHT, background: COLORS.playhead, boxShadow: '0 0 6px rgba(192, 132, 252, 0.6)' }}
      />
    </div>
  );
}
