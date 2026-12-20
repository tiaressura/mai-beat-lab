/* --------------------------------------------------------------------------
   KeyChordsPanel — result card for the on-demand Key & chords analysis.
   Shown only while the "Key & chords" toggle is on. Fixed minimum height,
   no animation, cool colours only (no red).
   -------------------------------------------------------------------------- */
import SectionSymbol from './SectionSymbol.jsx';
import { SECTION_TYPES, SECTION_TEXT } from '../vocal/sections.js';

const MAX_CHIPS = 16;

export default function KeyChordsPanel({ result, busy, progress, notice }) {
  return (
    <section className="panel" aria-label="Key and chords">
      <div className="flex items-center justify-between gap-4">
        <p className="eyebrow">Key &amp; chords</p>
        {result && (
          <span className="chip">{result.source === 'piano' ? 'detected from your piano' : 'suggested from your melody'}</span>
        )}
      </div>

      <div className="flex min-h-[176px] flex-col gap-4">
        {notice ? (
          <p className="flex items-center gap-2 text-sm font-bold text-purple-hi" role="status">
            <SectionSymbol type="verse" size={14} />{notice.replace(/^⎔\s*/, '')}
          </p>
        ) : busy ? (
          <div className="flex items-center gap-3 text-sm text-muted">
            <div className="mbar w-40"><i style={{ width: `${Math.round((progress ?? 0) * 100)}%`, background: '#7e22ce' }} /></div>
            Reading the notes…
          </div>
        ) : !result ? (
          <p className="text-sm text-muted">Load a take to find its key and chords.</p>
        ) : (
          <>
            {/* Summary tiles */}
            <div className="grid grid-cols-[1.2fr_1.5fr_1fr] gap-2.5">
              <div className="tile">
                <span className="k">Key</span>
                <span className="v led text-2xl">{result.key.name}</span>
                <span className="text-xs text-muted">or {result.key.relative} (relative)</span>
              </div>
              <div className="tile">
                <span className="k">Scale</span>
                <span className="mt-1 flex flex-wrap gap-1.5">
                  {result.scale.map((n, i) => (
                    <span key={n} className="rounded-md border border-line px-2 py-0.5 text-sm font-bold"
                      style={{ color: i === 0 ? '#c084fc' : 'var(--color-text)' }}>{n}</span>
                  ))}
                </span>
              </div>
              <div className="tile">
                <span className="k">Confidence</span>
                <span className="v led text-2xl">{Math.round(result.key.confidence * 100)}%</span>
                <div className="mbar"><i style={{ width: `${Math.round(result.key.confidence * 100)}%`, background: 'linear-gradient(90deg,#7e22ce,#0ea5e9)' }} /></div>
              </div>
            </div>
            {result.key.decidedBy && <p className="text-xs text-muted">Major vs. minor decided by: {result.key.decidedBy}.</p>}

            {/* Chords per section */}
            <div className="flex flex-col gap-2">
              {result.sections.map((sec, i) => {
                const t = sec.type ? SECTION_TYPES[sec.type] : null;
                const color = sec.type ? SECTION_TEXT[sec.type] : 'var(--color-ice-2)';
                const chips = sec.segments.slice(0, MAX_CHIPS);
                return (
                  <div key={sec.id ?? i} className="grid grid-cols-[110px_1fr] items-start gap-4 rounded-tile border border-line bg-well px-4 py-3">
                    <span className="flex items-center gap-2 pt-1 text-sm font-bold" style={{ color }}>
                      {t ? <SectionSymbol type={sec.type} size={16} /> : <SectionSymbol type="intro" size={16} />}
                      {t ? t.label : 'Whole take'}
                    </span>
                    <div className="flex min-w-0 flex-col gap-2">
                      <span className="led text-sm">{sec.progressionText}</span>
                      <div className="flex flex-wrap gap-1.5">
                        {chips.map((s, j) => (
                          <span key={j} title={s.alt ? `alternative: ${s.alt}${s.notes.length ? ` · notes: ${s.notes.join(' ')}` : ''}` : ''}
                            className="flex min-w-14 flex-col items-center rounded-lg border border-line px-2 py-1"
                            style={{ opacity: s.held || s.chord === '—' ? 0.45 : 1 }}>
                            <span className="text-sm font-bold">{s.chord}</span>
                            <span className="text-[11px] text-muted">{s.roman || ' '}</span>
                          </span>
                        ))}
                        {sec.segments.length > MAX_CHIPS && (
                          <span className="self-center text-xs text-muted">+{sec.segments.length - MAX_CHIPS} bars</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
