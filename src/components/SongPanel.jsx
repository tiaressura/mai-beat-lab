/* --------------------------------------------------------------------------
   SongPanel — "Your song" on the Beat Sketchpad screen.

   Upload ONE beatless file (vocals, guitar, bass, synths together) →
   the app finds tempo, bar 1, feel, key, chords and the song's sections →
   shows a beat suggestion. Generate (below) then builds a beat that fits,
   and plays it together with your song.

   You can help it:
   - type the BPM if you know it (most reliable); otherwise use ½ / 2× if
     the estimate is half or double the real tempo
   - nudge bar 1 by a beat, or set it at the playhead
   - drag/retag the sections (they snap to whole bars)

   Calm-UI rules: fixed-height areas, no blinking, no red.
   Mai UI rule: green = yes / confirm, purple = now (playhead, playing bar).
   -------------------------------------------------------------------------- */
import { useEffect, useMemo, useRef, useState } from 'react';
import VocalWaveform, { WAVE_HEIGHT } from './VocalWaveform.jsx';
import SectionSymbol from './SectionSymbol.jsx';
import { SECTION_TYPES, SECTION_ORDER, SECTION_TEXT } from '../vocal/sections.js';
import {
  loadVocal, unloadVocal, decodeAudioFile, detectOnsets, analyzePitch, ACCEPTED_TYPES, VocalFormatError,
} from '../vocal/vocalAnalyzer.js';
import { analyzeSong } from '../song/songAnalyzer.js';

const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const parseBpm = (txt) => {
  const v = parseFloat(String(txt).replace(',', '.'));
  return Number.isFinite(v) && v >= 40 && v <= 240 ? v : null;
};

export default function SongPanel({ onSong }) {
  const [take, setTake] = useState(null);          // 22 kHz mono, for analysis + waveform
  const [full, setFull] = useState(null);          // 44.1 kHz AudioBuffer, for play-along
  const [det, setDet] = useState(null);            // onset curves
  const [onsets, setOnsets] = useState([]);
  const [pitch, setPitch] = useState(null);
  const [progress, setProgress] = useState(null);
  const [message, setMessage] = useState(null);    // { kind: 'info'|'notice', text }
  const [bpmText, setBpmText] = useState('');
  const [factor, setFactor] = useState(1);         // ½ / 1 / 2 for an estimated BPM
  const [bar1, setBar1] = useState(null);          // your bar-1 override (s)
  const [regions, setRegions] = useState([]);      // your edited sections (s)
  const [edited, setEdited] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [grooves, setGrooves] = useState({});      // drum amount per section, keyed by its first bar
  const [activeType, setActiveType] = useState('verse');
  const [audio, setAudio] = useState(null);
  const [playing, setPlaying] = useState(false);
  const fileInput = useRef(null);
  const loadToken = useRef(0);

  const userBpm = parseBpm(bpmText);

  /* ---------------- load + background analysis ---------------- */
  async function openFile(file) {
    if (!file) return;
    const token = ++loadToken.current;
    const stale = () => token !== loadToken.current;
    audio?.pause();
    setMessage({ kind: 'info', text: `Reading ${file.name}…` });
    setProgress(0);
    try {
      const t = await loadVocal(file);                                   // same decoder as Vocal Groove (WAV/MP3/OGG…)
      const { buffer } = await decodeAudioFile(file, 44100);            // full quality for play-along
      if (stale()) { unloadVocal(t); return; }
      setTake((old) => { unloadVocal(old); return t; });
      setFull(buffer);
      setDet(null); setPitch(null); setOnsets([]); setBar1(null); setFactor(1);
      setRegions([]); setEdited(false); setSelectedId(null); setGrooves({});
      setMessage({ kind: 'info', text: 'Finding the beat…' });
      const a = await detectOnsets(t, { sensitivity: 0.55, slot: 'song' }, (p) => !stale() && setProgress(p * 0.6));
      if (stale()) return;
      setMessage({ kind: 'info', text: 'Reading chords and sections…' });
      const pf = await analyzePitch(t.samples, 'song', (p) => !stale() && setProgress(0.6 + p * 0.4));
      if (stale()) return;
      setDet(a.det); setOnsets(a.onsets); setPitch(pf);
      setProgress(null);
      setMessage(null);
    } catch (err) {
      if (stale() || err.message === 'superseded') return;
      setProgress(null);
      if (err instanceof VocalFormatError) console.info('[Song] could not decode:', file.name, '-', err.detail);
      setMessage({ kind: 'notice', text: err.message });
    }
  }

  function removeSong() {
    loadToken.current++;
    audio?.pause();
    unloadVocal(take);
    setTake(null); setFull(null); setDet(null); setPitch(null); setOnsets([]);
    setRegions([]); setEdited(false); setBar1(null); setMessage(null); setProgress(null); setGrooves({});
  }

  /* ---------------- the analysis (instant; re-runs on every change) ---------------- */
  const analysis = useMemo(() => {
    if (!take || !det || !pitch) return null;
    return analyzeSong({
      duration: take.duration, det, onsets, pitch,
      bpm: userBpm, bpmFactor: factor, bar1, sections: edited ? regions : null,
    });
  }, [take, det, onsets, pitch, userBpm, factor, bar1, edited, regions]);

  // sections shown on the waveform: yours once you edit, otherwise the detected ones
  const shownRegions = useMemo(() => {
    if (edited) return regions;
    if (!analysis) return [];
    return analysis.sections.map((s, i) => ({
      id: `auto${i}`, type: s.type,
      start: analysis.bars[s.startBar]?.start ?? 0,
      end: analysis.bars[Math.min(analysis.bars.length - 1, s.startBar + s.bars - 1)]?.end ?? take.duration,
    }));
  }, [edited, regions, analysis, take]);

  const barTimes = useMemo(() => analysis?.bars.map((b) => b.start) ?? null, [analysis]);

  // "how much groove" per part (your parts often leave room for drums, so the analyser can't tell)
  const barOf = (t) => {
    if (!analysis) return 0;
    let best = 0;
    analysis.bars.forEach((b, i) => { if (Math.abs(b.start - t) < Math.abs(analysis.bars[best].start - t)) best = i; });
    return best;
  };
  const songForBeat = useMemo(() => analysis && {
    ...analysis,
    sections: analysis.sections.map((s) => ({ ...s, groove: grooves[s.startBar] ?? 'auto' })),
  }, [analysis, grooves]);
  const selected = shownRegions.find((r) => r.id === selectedId) ?? null;
  const grooveOfRegion = (r) => grooves[barOf(r.start)] ?? 'auto';
  const setGrooveOf = (r, level) => setGrooves((g) => ({ ...g, [barOf(r.start)]: level }));

  useEffect(() => { onSong?.(songForBeat && full ? { analysis: songForBeat, buffer: full, name: take?.name } : null); }, [songForBeat, full]); // eslint-disable-line react-hooks/exhaustive-deps

  const editRegions = (rs) => { setRegions(typeof rs === 'function' ? rs(shownRegions) : rs); setEdited(true); };
  const retag = (id, type) => editRegions(shownRegions.map((r) => (r.id === id ? { ...r, type } : r)));
  const removeRegion = (id) => editRegions(shownRegions.filter((r) => r.id !== id));
  const redetect = () => { setEdited(false); setRegions([]); setSelectedId(null); };
  const clearSections = () => { setRegions([]); setEdited(true); setSelectedId(null); };

  /* ---------------- bar 1 ---------------- */
  const nudgeBar1 = (beats) => {
    if (!analysis) return;
    let t = analysis.bar1 + beats * analysis.beatSec;
    if (t < 0) t += analysis.barSec;
    setBar1(Math.round(t * 1000) / 1000);
  };

  /* ---------------- song preview (your file alone) ---------------- */
  useEffect(() => {
    if (!audio) return;
    const on = () => setPlaying(true), off = () => setPlaying(false);
    audio.addEventListener('play', on); audio.addEventListener('pause', off); audio.addEventListener('ended', off);
    return () => { audio.removeEventListener('play', on); audio.removeEventListener('pause', off); audio.removeEventListener('ended', off); };
  }, [audio]);

  /* ---------------- render ---------------- */
  const a = analysis;
  const best = a?.genreRanking[0];
  return (
    <section className="panel" aria-label="Your song">
      {/* header */}
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="eyebrow">your song · optional</p>
          <p className="truncate text-sm text-muted">
            {take ? take.name : 'Load a beatless song (vocals, guitar, bass, synths in one file) to get a beat that fits it'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <label className="flex items-center gap-2" title="Type it if you know it — it makes the beat grid more reliable">
            <span className="eyebrow">BPM</span>
            <input className="numfield" type="number" step="0.1" min="40" max="240" placeholder="auto"
              value={bpmText} onChange={(e) => setBpmText(e.target.value)} />
          </label>
          <button className="ghost w-28" disabled={!take} onClick={() => (playing ? audio.pause() : audio.play())}>
            {playing ? 'Stop' : 'Play song'}
          </button>
          <button className="ghost" onClick={() => fileInput.current.click()}>{take ? 'Replace' : 'Load song'}</button>
          {take && <button className="toggle px-3" onClick={removeSong}>Remove</button>}
        </div>
        <input ref={fileInput} type="file" accept={ACCEPTED_TYPES} className="hidden"
          onChange={(e) => { openFile(e.target.files?.[0]); e.target.value = ''; }} />
      </div>

      {take && (
        <>
          {/* toolbar: section tag + bar 1 */}
          <div className="flex flex-wrap items-center gap-4">
            <span className="eyebrow">New section</span>
            <div className="seg grid-cols-7" role="group" aria-label="Tag for new sections">
              {SECTION_ORDER.map((id) => (
                <button key={id} aria-pressed={activeType === id} className="flex items-center justify-center gap-1.5 px-2.5"
                  onClick={() => setActiveType(id)}>
                  <span style={{ color: SECTION_TEXT[id] }}><SectionSymbol type={id} size={14} /></span>
                  <span className="text-sm">{SECTION_TYPES[id].label}</span>
                </button>
              ))}
            </div>
            <span className="flex items-center gap-2 text-sm">
              <span className="eyebrow">Bar 1</span>
              <span className="led w-16 text-right">{a ? fmt(a.bar1) : '—'}</span>
              <button className="toggle px-2.5" disabled={!a} onClick={() => nudgeBar1(-1)} title="One beat earlier">← beat</button>
              <button className="toggle px-2.5" disabled={!a} onClick={() => nudgeBar1(1)} title="One beat later">beat →</button>
              <button className="toggle px-2.5" disabled={!a || !audio} onClick={() => setBar1(Math.round(audio.currentTime * 1000) / 1000)}
                title="Bar 1 starts where the playhead is">at playhead</button>
              {bar1 != null && <button className="toggle px-2.5" onClick={() => setBar1(null)} title="Back to the detected bar 1">auto</button>}
            </span>
          </div>

          {/* waveform with bar grid + sections */}
          {det ? (
            <VocalWaveform
              take={take} onsets={onsets} regions={shownRegions} selectedId={selectedId}
              activeType={activeType} snap audio={audio}
              gridTimes={barTimes} snapTimes={barTimes}
              onChange={editRegions} onSelect={setSelectedId}
              onSeek={(t) => { if (audio) audio.currentTime = t; }}
            />
          ) : (
            <div className="flex flex-col items-center justify-center gap-2 rounded-inner border border-line bg-well text-sm text-muted" style={{ height: WAVE_HEIGHT }}>
              <span>{message?.kind === 'info' ? message.text : 'Analysing…'}</span>
              {progress != null && <div className="mbar w-48"><i style={{ width: `${Math.round(progress * 100)}%`, background: '#0ea5e9' }} /></div>}
            </div>
          )}
        </>
      )}

      {/* message line — fixed height */}
      <div className="flex h-5 items-center gap-3 text-sm">
        {message?.kind === 'notice' && (
          <span className="flex min-w-0 items-center gap-2 font-bold text-purple-hi" role="status">
            <SectionSymbol type="verse" size={14} /><span className="truncate">{message.text.replace(/^⎔\s*/, '')}</span>
          </span>
        )}
        {a && <TempoNote a={a} userBpm={userBpm} onUse={(v) => setBpmText(String(v))} />}
      </div>

      {a && (
        <>
          {/* sections list */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="eyebrow">Sections {edited ? '· yours' : '· detected'}</span>
              <span className="flex gap-2">
                {/* clearing frees the whole waveform so you can drag your own sections */}
                <button className="toggle px-3 text-xs" onClick={clearSections} disabled={edited && regions.length === 0}>Clear sections</button>
                {edited && <button className="toggle px-3 text-xs" onClick={redetect}>Re-detect</button>}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {shownRegions.map((r) => (
                <SectionChip key={r.id} r={r} bars={Math.max(1, Math.round((r.end - r.start) / a.barSec))} groove={grooveOfRegion(r)}
                  selected={r.id === selectedId} onSelect={() => setSelectedId(r.id)}
                  onRetag={(type) => retag(r.id, type)} onRemove={() => removeRegion(r.id)} />
              ))}
              {shownRegions.length === 0 && <span className="text-sm text-muted">No sections — pick a tag under “New section”, then drag across the waveform. Untagged bars continue the section before them.</span>}
            </div>
            {/* how much drum groove this part gets */}
            {shownRegions.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <span className="eyebrow">Drums in {selected ? SECTION_TYPES[selected.type]?.label ?? 'this part' : 'a part'}</span>
                {selected ? (
                  <div className="seg w-[30rem] grid-cols-6" role="group" aria-label="How much drum groove">
                    {GROOVE_CHOICES.map(([id, label, tip]) => (
                      <button key={id} aria-pressed={grooveOfRegion(selected) === id} title={tip} onClick={() => setGrooveOf(selected, id)}>{label}</button>
                    ))}
                  </div>
                ) : (
                  <span className="text-sm text-muted">Pick a section to choose how much groove it gets — handy when your part leaves room for drums.</span>
                )}
              </div>
            )}
          </div>

          {/* suggestion */}
          <div className="grid grid-cols-[1fr_1fr_1.2fr_1.4fr] gap-2.5">
            <div className="tile">
              <span className="k">Tempo · {a.bpmSource === 'yours' ? 'yours' : 'estimated'}</span>
              <span className="v led">{a.bpm}</span>
              {a.bpmSource === 'estimated' ? (
                <span className="seg mt-1 grid-cols-3 !p-0.5" role="group" aria-label="Half or double tempo">
                  {[[0.5, '½'], [1, '1×'], [2, '2×']].map(([f, l]) => (
                    <button key={f} aria-pressed={factor === f} className="!min-h-7 text-xs" onClick={() => setFactor(f)}>{l}</button>
                  ))}
                </span>
              ) : <span className="text-xs text-muted">bar {fmt(a.barSec)} long</span>}
            </div>
            <div className="tile">
              <span className="k">Key</span>
              <span className="v led text-xl">{a.key.name}</span>
              <span className="text-xs text-muted">or {a.key.relative}</span>
            </div>
            <div className="tile">
              <span className="k">Feel</span>
              <span className="v led text-xl">{a.swing > 0.08 ? `swing ${Math.round(a.swing * 100)}%` : 'straight'}</span>
              <span className="text-xs text-muted">
                {a.pushMs < -4 ? `${-a.pushMs} ms ahead` : a.pushMs > 4 ? `${a.pushMs} ms laid back` : 'on the beat'} · hats 1/{a.hatGrid}
              </span>
            </div>
            <div className="tile">
              <span className="k">Kick · follows your low end</span>
              <KickRow pattern={(a.grooves.chorus ?? a.grooves.verse ?? Object.values(a.grooves)[0])?.pattern} />
              <span className="text-xs text-muted">{a.grooves.chorus ? 'chorus' : 'main'} pattern, 16 steps</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="tile gap-2">
              <span className="k">Genre fit</span>
              {a.genreRanking.map((g, i) => (
                <div key={g.genre} className="grid grid-cols-[90px_1fr_42px_auto] items-center gap-2 text-sm" title={g.why.join(' · ')}>
                  <span className={i === 0 ? 'font-bold' : 'text-muted'}>{g.genre}</span>
                  <div className="mbar"><i style={{ width: `${g.score}%`, background: 'linear-gradient(90deg,#7e22ce,#0ea5e9)' }} /></div>
                  <span className="led text-right text-xs">{g.score}%</span>
                  <span className="w-16 text-xs">{i === 0 && <span className="tick-yes">✓ best fit</span>}</span>
                </div>
              ))}
              {best && <span className="text-xs text-muted">{best.genre}: {best.why.join(' · ')}</span>}
            </div>
            <div className="tile gap-1.5">
              <span className="k">Chords by section</span>
              {a.sections.slice(0, 6).map((s, i) => (
                <div key={i} className="flex items-center gap-2 text-sm">
                  <span className="flex w-28 shrink-0 items-center gap-1.5 whitespace-nowrap font-bold" style={{ color: SECTION_TEXT[s.type] }}>
                    <SectionSymbol type={s.type} size={13} />{SECTION_TYPES[s.type]?.label}
                  </span>
                  <span className="truncate font-mono text-xs">{s.progressionText}</span>
                </div>
              ))}
              {a.sections.length > 6 && <span className="text-xs text-muted">+{a.sections.length - 6} more sections</span>}
            </div>
          </div>
        </>
      )}

      <audio ref={setAudio} src={take?.url} preload="auto" className="hidden" />
    </section>
  );
}

/** Calm one-line tempo notes: grid uncertain, your BPM vs. the parts, tempo changes. */
function TempoNote({ a, userBpm, onUse }) {
  const d = a.drift;
  if (d && !d.matchesYours) {
    return (
      <span className="flex items-center gap-3 text-purple-hi">
        <span className="flex items-center gap-2 font-bold"><SectionSymbol type="verse" size={14} />Your parts sit at about {d.partsBpm} BPM (you typed {userBpm}).</span>
        <button className="yes" onClick={() => onUse(d.partsBpm)}>Use {d.partsBpm}</button>
      </span>
    );
  }
  if (d?.tempoChanges) {
    return <span className="text-muted">Tempo moves from {d.firstHalfBpm} to {d.secondHalfBpm} BPM between the two halves — a fixed-tempo beat may drift a little.</span>;
  }
  if (a.gridConfidence < 0.35 || a.downbeatConfidence < 0.25) {
    return <span className="text-muted">The beat grid is a best guess — typing the BPM or moving bar 1 makes it exact.</span>;
  }
  return <span className="text-muted">{a.bars.length} bars · bar 1 {a.bar1Source === 'yours' ? 'set by you' : 'detected'} · click Play song to check the grid.</span>;
}

/** 16 cells, filled where the kick hits. */
function KickRow({ pattern }) {
  if (!pattern) return <span className="text-sm text-muted">—</span>;
  return (
    <span className="mt-1 grid grid-cols-16 gap-[3px]" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
      {[...pattern].map((c, i) => (
        <i key={i} className="h-5 rounded-[3px]"
          style={{ background: c === '.' ? 'rgba(190,222,255,0.08)' : c === 'X' ? '#0ea5e9' : '#7dd3fc', outline: i % 4 === 0 ? '1px solid rgba(190,222,255,0.18)' : 'none' }} />
      ))}
    </span>
  );
}

/** One section as a chip: symbol, name, length, mini re-tag picker, remove. */
const GROOVE_CHOICES = [
  ['auto', 'Auto', 'From the section type'],
  ['none', 'None', 'No drums'],
  ['light', 'Light', 'Kick + soft hats, no snare'],
  ['medium', 'Medium', 'The genre’s simple groove'],
  ['full', 'Full', 'The genre’s full groove'],
  ['heavy', 'Heavy', 'Half-time breakdown (metal genres) / full groove'],
];
const GROOVE_LABEL = Object.fromEntries(GROOVE_CHOICES.map(([id, label]) => [id, label]));

function SectionChip({ r, bars, groove, selected, onSelect, onRetag, onRemove }) {
  const color = SECTION_TEXT[r.type];
  return (
    <span role="button" tabIndex={0} onClick={onSelect} onKeyDown={(e) => e.key === 'Enter' && onSelect()}
      className="flex items-center gap-2 rounded-tile border bg-well px-2.5 py-1 text-sm"
      style={{ borderColor: selected ? color : 'var(--color-line)' }}>
      <span className="flex items-center gap-1.5 font-bold" style={{ color }}><SectionSymbol type={r.type} size={13} />{SECTION_TYPES[r.type]?.label}</span>
      <span className="text-xs text-muted">{bars} bars{groove !== 'auto' ? ` · drums ${GROOVE_LABEL[groove].toLowerCase()}` : ''}</span>
      {selected && (
        <span className="seg grid-cols-7 !p-0.5" onClick={(e) => e.stopPropagation()}>
          {SECTION_ORDER.map((id) => (
            <button key={id} aria-pressed={r.type === id} title={SECTION_TYPES[id].label}
              className="!min-h-6 flex w-6 items-center justify-center" style={{ color: SECTION_TEXT[id] }} onClick={() => onRetag(id)}>
              <SectionSymbol type={id} size={11} />
            </button>
          ))}
        </span>
      )}
      <button className="text-xs text-muted hover:text-text" onClick={(e) => { e.stopPropagation(); onRemove(); }} title="Remove section">✕</button>
    </span>
  );
}
