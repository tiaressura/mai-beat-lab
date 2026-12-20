/* --------------------------------------------------------------------------
   VocalMapper — screen for the Vocal Groove & Meter Mapper.

   Several takes at once:
   - Add one or many files (button, or drop several). Each becomes a row in
     "Takes" and is analysed on its own, one after another in the
     background (so the PC never runs two heavy jobs at the same time).
   - Click a take to see and tag it. Every take keeps its own sections,
     sensitivity and results; switching takes never mixes them.

   Two toggles:
   - With piano:   takes added while it's on get the voice separated from
                   the piano first (Demucs, offline). Shown per take.
   - Key & chords: key/chord analysis, run per take, only while it's on.

   Calm-UI rules: fixed-height areas (nothing jumps when data arrives), no
   blinking or shimmer (the playhead is the only motion), no red anywhere.
   -------------------------------------------------------------------------- */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import VocalWaveform, { WAVE_HEIGHT } from './VocalWaveform.jsx';
import SectionSymbol from './SectionSymbol.jsx';
import { SECTION_TYPES, SECTION_ORDER, SECTION_TEXT } from '../vocal/sections.js';
import {
  loadVocal, unloadVocal, detectOnsets, repickOnsets, analyzeRegion, analyzePitch, ACCEPTED_TYPES, VocalFormatError,
} from '../vocal/vocalAnalyzer.js';
import { separateVocal, separatorStatus, cancelSeparation, SeparationError, SETUP_MESSAGE } from '../vocal/pianoSeparation.js';
import { analyzeKeyAndChords } from '../vocal/keyChords.js';
import KeyChordsPanel from './KeyChordsPanel.jsx';
import { engine } from '../audio/audioEngine.js';

/** Remember toggle positions between launches (light convenience; safe if storage is unavailable). */
const remembered = (key, fallback) => { try { const v = localStorage.getItem(key); return v == null ? fallback : v === '1'; } catch { return fallback; } };
const remember = (key, on) => { try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* ignore */ } };

const MAX_TAKES = 20;

const STAGE_TEXT = {
  preparing: 'Preparing for separation…',
  'loading model': 'Loading the separation model…',
  'reading audio': 'Separating voice from piano…',
  separating: 'Separating voice from piano…',
  writing: 'Finishing separation…',
  cached: 'Using the earlier separation…',
};

const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const BUSY = ['separating', 'loading', 'analysing'];
let takeSeq = 0;

/** A new row in the Takes list. Everything about a take lives in this object. */
const newTake = (file, withPiano, sensitivity) => ({
  id: `t${++takeSeq}`,
  number: takeSeq,
  file,                       // dropped after processing
  sourceName: file.name,
  withPiano,
  status: 'queued',           // queued → separating → loading → analysing → ready | failed
  progress: null,
  message: 'Waiting…',
  notice: null,               // calm purple text when something failed
  take: null,                 // VocalTake (samples, url, …)
  analysis: null,             // onsets
  regions: [],
  selectedRegionId: null,
  sensitivity,
  keyStatus: 'none',          // none → queued → busy → ready | failed
  keyProgress: 0,
  pitch: null,                // { vocal, piano } frames for Key & chords
});

/* ---------- cached maths (a take's results only change when its data changes) ---------- */
const wholeCache = new WeakMap();   // analysis → whole-take rhythm
const keyCache = new WeakMap();     // pitch → { sig, result }

function wholeRhythm(t) {
  if (!t.analysis) return null;
  if (!wholeCache.has(t.analysis)) wholeCache.set(t.analysis, analyzeRegion(t.analysis, 0, t.take.duration));
  return wholeCache.get(t.analysis);
}

/** Key & chords for one take — the same answer in the Takes list and in the panel. */
function keyResultFor(t) {
  if (!t?.pitch || !t.take) return null;
  const sig = t.regions.map((r) => `${r.type}:${r.start.toFixed(3)}-${r.end.toFixed(3)}`).join('|') + `#${t.sensitivity}`;
  const hit = keyCache.get(t.pitch);
  if (hit && hit.sig === sig && hit.analysis === t.analysis) return hit.result;
  const timing = (rh) => ({ beatSec: rh?.tempos?.[0] ? 60 / rh.tempos[0].bpm : undefined, anchor: rh?.grid?.anchor });
  const sections = t.regions.length
    ? t.regions.map((r) => ({ id: r.id, type: r.type, start: r.start, end: r.end,
        ...timing(t.analysis ? analyzeRegion(t.analysis, r.start, r.end) : null) }))
    : [{ id: null, type: null, start: 0, end: t.take.duration, ...timing(wholeRhythm(t)) }];
  const result = analyzeKeyAndChords({ vocal: t.pitch.vocal, piano: t.pitch.piano, sections });
  keyCache.set(t.pitch, { sig, analysis: t.analysis, result });
  return result;
}

export default function VocalMapper() {
  const [takes, setTakes] = useState([]);
  const [currentId, setCurrentId] = useState(null);
  const [message, setMessage] = useState(null);         // screen-level { kind, text }
  const [activeType, setActiveType] = useState('verse');
  const [snap, setSnap] = useState(true);
  const [defaultSensitivity, setDefaultSensitivity] = useState(0.5);
  const [audio, setAudio] = useState(null);             // <audio> element (callback ref)
  const [playing, setPlaying] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [pianoMode, setPianoMode] = useState(() => remembered('mbl.withPiano', false));
  const [keyMode, setKeyMode] = useState(() => remembered('mbl.keyChords', false));
  const [tick, setTick] = useState(0);                  // nudges the job runners after a job ends
  const fileInput = useRef(null);
  const stopAt = useRef(null);
  const takesRef = useRef(takes);
  takesRef.current = takes;
  const busyId = useRef(null);                          // take currently being analysed
  const keyBusyId = useRef(null);                       // take currently in Key & chords

  const cur = takes.find((t) => t.id === currentId) ?? null;
  const take = cur?.take ?? null;
  const analysis = cur?.analysis ?? null;
  const regions = cur?.regions ?? [];
  const selectedId = cur?.selectedRegionId ?? null;
  const selected = regions.find((r) => r.id === selectedId) ?? null;

  /** Patch one take by id (object or function of the old take). */
  const update = useCallback((id, patch) => setTakes((ts) => ts.map((t) =>
    (t.id === id ? { ...t, ...(typeof patch === 'function' ? patch(t) : patch) } : t))), []);
  const alive = (id) => takesRef.current.some((t) => t.id === id);

  /* ---------------- adding takes ---------------- */
  const addFiles = useCallback((fileList) => {
    const files = [...(fileList || [])];
    if (!files.length) return;
    const room = MAX_TAKES - takesRef.current.length;
    if (room <= 0) { setMessage({ kind: 'notice', text: `⎔ ${MAX_TAKES} takes is the limit. Remove a take to add another.` }); return; }
    const added = files.slice(0, room).map((f) => newTake(f, pianoMode, defaultSensitivity));
    setTakes((ts) => [...ts, ...added]);
    setCurrentId((id) => id ?? added[0].id);             // first take ever → show it
    setMessage(files.length > room
      ? { kind: 'notice', text: `⎔ Added ${room} of ${files.length} files — ${MAX_TAKES} takes is the limit.` }
      : { kind: 'info', text: `Added ${added.length} take${added.length > 1 ? 's' : ''}. They're analysed one by one.` });
  }, [pianoMode, defaultSensitivity]);

  /* ---------------- job runner 1: rhythm analysis, one take at a time ---------------- */
  const processTake = useCallback(async (item) => {
    const id = item.id;
    busyId.current = id;
    try {
      let vocalFile = item.file;
      const extra = { sourceName: item.sourceName, separated: false, accompaniment: null };
      if (item.withPiano) {
        update(id, { status: 'separating', progress: 0, message: STAGE_TEXT.preparing });
        const sep = await separateVocal(item.file, (p) => {
          if (!alive(id)) return;
          update(id, (t) => ({ message: STAGE_TEXT[p.stage] ?? STAGE_TEXT.separating, progress: p.value ?? t.progress }));
        });
        if (!alive(id)) return;
        vocalFile = sep.vocalFile;
        Object.assign(extra, { separated: true, accompaniment: sep.accompaniment });
      }
      update(id, { status: 'loading', progress: null, message: 'Reading…' });
      const t = await loadVocal(vocalFile, extra);
      if (!alive(id)) { unloadVocal(t); return; }
      update(id, { take: t, file: null, status: 'analysing', progress: 0, message: 'Finding syllables…' });
      const a = await detectOnsets(t, { sensitivity: item.sensitivity }, (p) => alive(id) && update(id, { progress: p }));
      if (!alive(id)) return;
      update(id, { analysis: a, status: 'ready', progress: null, message: `${a.onsets.length} onsets` });
    } catch (err) {
      if (!alive(id) || err.message === 'superseded' || err.detail === 'cancelled') return;
      if (err instanceof VocalFormatError) console.info('[Vocal] could not decode:', item.sourceName, '-', err.detail);
      if (err instanceof SeparationError) console.info('[Vocal] separation:', err.detail);
      update(id, { status: 'failed', progress: null, file: null, notice: err.message });
    } finally {
      busyId.current = null;
      setTick((n) => n + 1);
    }
  }, [update]);

  useEffect(() => {
    if (busyId.current) return;
    const next = takes.find((t) => t.status === 'queued');
    if (next) processTake(next);
  }, [takes, tick, processTake]);

  /* ---------------- job runner 2: Key & chords, one take at a time, only while on ---------------- */
  const keyTake = useCallback(async (item) => {
    const id = item.id;
    keyBusyId.current = id;
    update(id, { keyStatus: 'busy', keyProgress: 0 });
    try {
      const t = item.take;
      const share = t.accompaniment ? 0.5 : 1;
      const vocal = await analyzePitch(t.samples, 'vocal', (p) => alive(id) && update(id, { keyProgress: p * share }));
      const piano = t.accompaniment
        ? await analyzePitch(t.accompaniment, 'piano', (p) => alive(id) && update(id, { keyProgress: 0.5 + p * 0.5 }))
        : null;
      if (alive(id)) update(id, { pitch: { vocal, piano }, keyStatus: 'ready' });
    } catch {
      if (alive(id)) update(id, { keyStatus: 'failed' });
    } finally {
      keyBusyId.current = null;
      setTick((n) => n + 1);
    }
  }, [update]);

  useEffect(() => {
    if (!keyMode || keyBusyId.current) return;
    // the take on screen goes first, then the rest in list order
    const wants = (t) => t.status === 'ready' && t.take && (t.keyStatus === 'none' || t.keyStatus === 'queued');
    const next = (cur && wants(cur) ? cur : null) ?? takes.find(wants);
    if (next) keyTake(next);
  }, [keyMode, takes, tick, cur, keyTake]);

  /* ---------------- removing a take ---------------- */
  const removeTake = (id) => {
    const t = takesRef.current.find((x) => x.id === id);
    if (!t) return;
    if (id === currentId) audio?.pause();
    if (t.status === 'separating') cancelSeparation();
    unloadVocal(t.take);
    const rest = takesRef.current.filter((x) => x.id !== id);
    setTakes(rest);
    if (id === currentId) {
      const idx = takesRef.current.findIndex((x) => x.id === id);
      setCurrentId(rest[Math.min(idx, rest.length - 1)]?.id ?? null);
    }
  };

  const showTake = (id) => {
    if (id === currentId) return;
    audio?.pause();
    stopAt.current = null;
    setCurrentId(id);
  };

  /* ---------------- the two toggles ---------------- */
  const togglePiano = async () => {
    const on = !pianoMode;
    setPianoMode(on); remember('mbl.withPiano', on);
    if (on) {
      const st = await separatorStatus();
      if (!st.ready) { setMessage({ kind: 'notice', text: SETUP_MESSAGE }); return; }
    }
    setMessage({ kind: 'info', text: `With piano is ${on ? 'on' : 'off'} for takes you add from now on.` });
  };
  const toggleKey = () => {
    const on = !keyMode;
    setKeyMode(on); remember('mbl.keyChords', on);
  };

  /* ---------------- per-take edits ---------------- */
  const setRegions = (rs) => cur && update(cur.id, { regions: typeof rs === 'function' ? rs(cur.regions) : rs });
  const select = (rid) => cur && update(cur.id, { selectedRegionId: rid });
  const retag = (rid, type) => setRegions((rs) => rs.map((r) => (r.id === rid ? { ...r, type } : r)));
  const removeRegion = (rid) => cur && update(cur.id, (t) => ({
    regions: t.regions.filter((r) => r.id !== rid),
    selectedRegionId: t.selectedRegionId === rid ? null : t.selectedRegionId,
  }));
  // Sensitivity belongs to the take on screen; changing it only re-picks peaks (instant).
  const changeSensitivity = (v) => {
    setDefaultSensitivity(v);
    if (cur) update(cur.id, (t) => ({ sensitivity: v, analysis: t.analysis ? repickOnsets(t.analysis, v) : t.analysis }));
  };

  /* ---------------- maths for the take on screen ---------------- */
  const rhythm = useMemo(() => {
    if (!analysis) return {};
    return Object.fromEntries(regions.map((r) => [r.id, analyzeRegion(analysis, r.start, r.end)]));
  }, [regions, analysis]);

  const keyResult = useMemo(() => (keyMode ? keyResultFor(cur) : null), [keyMode, cur]);

  /** One-line summary per take for the Takes list (whole-take tempo + key). Cached per take. */
  const summaries = useMemo(() => Object.fromEntries(takes.map((t) => {
    if (t.status !== 'ready') return [t.id, null];
    const whole = wholeRhythm(t);
    const bpm = whole?.enough && whole.tempos[0] ? Math.round(whole.tempos[0].bpm) : null;
    const key = keyMode ? keyResultFor(t)?.key.name ?? null : null;
    return [t.id, { bpm, key }];
  })), [takes, keyMode]);

  /* ---------------- playback (the take on screen) ---------------- */
  const play = () => {
    if (!audio || !take) return;
    engine.stop(); // don't play the beat and the vocal on top of each other (yet)
    if (selected) { audio.currentTime = selected.start; stopAt.current = selected.end; }
    else stopAt.current = null;
    audio.play();
  };
  const stop = () => audio?.pause();

  useEffect(() => {  // precise stop at the region end (timeupdate is only ~4×/s)
    if (!audio) return;
    let raf = 0;
    const loop = () => {
      if (stopAt.current != null && audio.currentTime >= stopAt.current) { audio.pause(); return; }
      if (!audio.paused) raf = requestAnimationFrame(loop);
    };
    const onPlay = () => { setPlaying(true); raf = requestAnimationFrame(loop); };
    const onPause = () => { setPlaying(false); cancelAnimationFrame(raf); };
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onPause);
    return () => {
      cancelAnimationFrame(raf);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onPause);
    };
  }, [audio]);

  const onKeyDown = (e) => {
    const tag = e.target.tagName;
    if (e.code === 'Space' && tag !== 'BUTTON' && tag !== 'INPUT') {
      e.preventDefault();
      playing ? stop() : play();
    }
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    addFiles(e.dataTransfer.files);
  };

  /* ---------------- render ---------------- */
  const curStatusText = !cur ? null
    : cur.status === 'failed' ? null
    : cur.status !== 'ready' ? cur.message
    : `${analysis.onsets.length} onsets in ${fmt(take.duration)}. Drag on the waveform to tag a section.`;

  return (
    <div
      className="flex flex-col gap-5"
      onKeyDown={onKeyDown}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragOver(false); }}
      onDrop={onDrop}
    >
      {/* ================= Takes ================= */}
      <section className="panel">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="eyebrow">vocal groove &amp; meter mapper · takes</p>
            <p className="text-sm text-muted">
              {takes.length ? `${takes.length} take${takes.length > 1 ? 's' : ''} · each analysed on its own` : 'Add one take or several at once'}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button className="toggle h-11 px-3" aria-pressed={pianoMode} onClick={togglePiano}
              title="Takes you add while this is on have piano: the voice is separated first">
              With piano
            </button>
            <button className="toggle h-11 px-3" aria-pressed={keyMode} onClick={toggleKey}
              title="Find the key and suggest chords for every take (runs only while this is on)">
              Key &amp; chords
            </button>
            <button className="ghost" onClick={() => fileInput.current.click()}>Add takes</button>
          </div>
          <input ref={fileInput} type="file" accept={ACCEPTED_TYPES} multiple className="hidden"
            onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
        </div>

        {/* fixed-height list; scrolls inside when there are many takes */}
        <div className="flex h-[196px] flex-col gap-1.5 overflow-y-auto pr-1" role="listbox" aria-label="Takes">
          {takes.length === 0 ? (
            <button
              onClick={() => fileInput.current.click()}
              className="flex h-full w-full flex-col items-center justify-center gap-1 rounded-inner border-[1.5px] border-dashed bg-well text-center"
              style={{ borderColor: dragOver ? '#0ea5e9' : 'rgba(169, 212, 255, 0.35)' }}
            >
              <strong className="text-base">{pianoMode ? 'Drop voice + piano takes here' : 'Drop raw vocal takes here'}</strong>
              <span className="text-sm text-muted">One or many · WAV, MP3 or Telegram voice notes (OGG / OGA / OPUS) · analysed on this PC</span>
            </button>
          ) : takes.map((t) => (
            <TakeRow key={t.id} t={t} current={t.id === currentId} summary={summaries[t.id]} keyMode={keyMode}
              onShow={() => showTake(t.id)} onRemove={() => removeTake(t.id)} />
          ))}
        </div>

        {/* screen-level message line — fixed height */}
        <div className="flex h-5 items-center text-sm">
          {message && (message.kind === 'notice' ? (
            <span className="flex min-w-0 items-center gap-2 font-bold text-purple-hi" role="status">
              <SectionSymbol type="verse" size={14} /><span className="truncate">{message.text.replace(/^⎔\s*/, '')}</span>
            </span>
          ) : <span className="truncate text-muted">{message.text}</span>)}
        </div>
      </section>

      {/* ================= The take on screen ================= */}
      <section className="panel">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="eyebrow">{cur ? `take ${cur.number}` : 'no take selected'}</p>
            <p className="truncate text-sm text-muted">
              {cur ? `${cur.sourceName}${cur.withPiano ? ' · voice separated from piano' : ''}` : 'Add a take above'}
            </p>
          </div>
          {/* fixed width so the label change never shifts the layout */}
          <button className="ghost w-40 shrink-0" disabled={!take} onClick={playing ? stop : play}>
            {playing ? 'Stop' : selected ? `Play ${SECTION_TYPES[selected.type].label}` : 'Play'}
          </button>
        </div>

        {/* Toolbar — always rendered, disabled until the take is ready */}
        <div className="flex flex-wrap items-center gap-4">
          <span className="eyebrow">New section</span>
          <div className="seg grid-cols-7" role="group" aria-label="Tag for new sections">
            {SECTION_ORDER.map((id) => (
              <button key={id} aria-pressed={activeType === id} disabled={!take}
                className="flex items-center justify-center gap-1.5 px-2.5"
                onClick={() => setActiveType(id)}>
                <span style={{ color: SECTION_TEXT[id] }}><SectionSymbol type={id} size={14} /></span>
                <span className="text-sm">{SECTION_TYPES[id].label}</span>
              </button>
            ))}
          </div>
          <button className="toggle px-3" aria-pressed={snap} onClick={() => setSnap((s) => !s)} disabled={!take}>Snap</button>
          <label className="flex min-w-56 flex-1 items-center gap-3">
            <span className="eyebrow">Sensitivity</span>
            <input type="range" min="0" max="1" step="0.05" value={cur?.sensitivity ?? defaultSensitivity} disabled={!analysis}
              onChange={(e) => changeSensitivity(+e.target.value)} />
            <span className="led w-10 text-right">{Math.round((cur?.sensitivity ?? defaultSensitivity) * 100)}</span>
          </label>
        </div>

        {/* Waveform OR placeholder — same fixed height either way */}
        {take && analysis ? (
          <VocalWaveform
            key={cur.id}
            take={take}
            onsets={analysis.onsets}
            regions={regions}
            selectedId={selectedId}
            activeType={activeType}
            snap={snap}
            audio={audio}
            onChange={setRegions}
            onSelect={select}
            onSeek={(t) => { if (audio) audio.currentTime = t; }}
          />
        ) : (
          <div className="flex w-full flex-col items-center justify-center gap-2 rounded-inner border border-line bg-well text-center text-sm text-muted"
            style={{ height: WAVE_HEIGHT }}>
            {!cur ? 'Add a take above to see its waveform here.'
              : cur.status === 'failed' ? (
                <span className="flex items-center gap-2 font-bold text-purple-hi"><SectionSymbol type="verse" size={14} />{cur.notice.replace(/^⎔\s*/, '')}</span>
              ) : (
                <>
                  <span>{cur.message}</span>
                  {cur.progress != null && <div className="mbar w-48"><i style={{ width: `${Math.round(cur.progress * 100)}%`, background: '#0ea5e9' }} /></div>}
                </>
              )}
          </div>
        )}

        {/* Status line — fixed height */}
        <div className="flex h-6 items-center gap-3 text-sm">
          {curStatusText && <span className="truncate text-muted">{curStatusText}</span>}
        </div>

        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
          <span className="flex items-center gap-1.5"><i className="inline-block h-3 w-[2px]" style={{ background: '#7dd3fc' }} />consonant onset</span>
          <span className="flex items-center gap-1.5"><i className="inline-block h-3 w-[2px]" style={{ background: '#c084fc' }} />vowel onset</span>
          <span>Drag to tag · drag edges to resize · Del removes · Space plays</span>
        </div>

        <audio ref={setAudio} src={take?.url} preload="auto" className="hidden" />
      </section>

      {keyMode && (
        <KeyChordsPanel
          result={keyResult}
          busy={!!cur && (cur.keyStatus === 'busy' || cur.keyStatus === 'queued' || (cur.status === 'ready' && cur.keyStatus === 'none'))}
          progress={cur?.keyStatus === 'busy' ? cur.keyProgress : 0}
          notice={cur?.keyStatus === 'failed' ? '⎔ Couldn’t read the notes of this take. Try turning Key & chords off and on again.' : null}
        />
      )}

      {/* Tagged sections of the take on screen — reserved height */}
      <section className="panel">
        <p className="eyebrow">Tagged sections{cur ? ` · take ${cur.number}` : ''}</p>
        <div className="flex min-h-[168px] flex-col gap-2">
          {regions.length === 0 && (
            <p className="text-sm text-muted">No sections yet. Pick a tag under “New section”, then drag across the waveform.</p>
          )}
          {regions.map((r) => (
            <RegionRow key={r.id} region={r} rhythm={rhythm[r.id]} selected={r.id === selectedId}
              onSelect={() => select(r.id)} onRetag={(type) => retag(r.id, type)} onRemove={() => removeRegion(r.id)} />
          ))}
        </div>
      </section>
    </div>
  );
}

/* One row in the Takes list. Fixed height; status on the right never changes width. */
function TakeRow({ t, current, summary, keyMode, onShow, onRemove }) {
  const sections = t.regions.length;
  return (
    <div
      role="option" aria-selected={current} tabIndex={0}
      onClick={onShow} onKeyDown={(e) => e.key === 'Enter' && onShow()}
      className="grid h-11 shrink-0 cursor-pointer grid-cols-[34px_1fr_250px_auto] items-center gap-3 rounded-tile border bg-well px-3 text-sm"
      style={{ borderColor: current ? '#7dd3fc' : 'var(--color-line)' }}
    >
      <span className="led text-xs text-muted">{String(t.number).padStart(2, '0')}</span>
      <span className="flex min-w-0 items-center gap-2">
        <span className={`truncate ${current ? 'font-bold' : ''}`}>{t.sourceName}</span>
        {t.withPiano && <span className="chip shrink-0">piano</span>}
        {sections > 0 && <span className="chip shrink-0">{sections} section{sections > 1 ? 's' : ''}</span>}
      </span>
      <span className="flex min-w-0 items-center gap-2 text-xs">
        {t.status === 'failed' ? (
          <span className="flex min-w-0 items-center gap-1.5 font-bold text-purple-hi" title={t.notice}>
            <SectionSymbol type="verse" size={12} /><span className="truncate">couldn’t analyse</span>
          </span>
        ) : t.status !== 'ready' ? (
          <>
            <div className="mbar w-20 shrink-0">
              <i style={{ width: `${Math.round((t.progress ?? (t.status === 'queued' ? 0 : 0.1)) * 100)}%`, background: '#0ea5e9' }} />
            </div>
            <span className="truncate text-muted">{t.status === 'queued' ? 'waiting' : t.message}</span>
          </>
        ) : (
          <span className="flex min-w-0 gap-3 text-muted">
            <span>{fmt(t.take.duration)}</span>
            {summary?.bpm && <span>{summary.bpm} BPM</span>}
            {keyMode && <span className="truncate font-bold text-text">{summary?.key ?? (t.keyStatus === 'failed' ? '—' : 'key…')}</span>}
          </span>
        )}
      </span>
      <button className="toggle px-2.5 text-xs" onClick={(e) => { e.stopPropagation(); onRemove(); }}>Remove</button>
    </div>
  );
}

/* One row per tagged section: the raw rhythm numbers (Step 3 turns these into suggestions). */
function RegionRow({ region, rhythm, selected, onSelect, onRetag, onRemove }) {
  const t = SECTION_TYPES[region.type];
  const color = SECTION_TEXT[region.type];
  return (
    <div
      role="button" tabIndex={0} onClick={onSelect}
      onKeyDown={(e) => e.key === 'Enter' && onSelect()}
      className="grid grid-cols-[110px_auto_130px_1fr_auto] items-center gap-4 rounded-tile border bg-well px-4 py-3 text-sm"
      style={{ borderColor: selected ? color : 'var(--color-line)' }}
    >
      <span className="flex items-center gap-2 font-bold" style={{ color }}>
        <SectionSymbol type={region.type} size={16} /> {t.label}
      </span>
      {/* re-tag this region: icon-only mini picker */}
      <span className="seg grid-cols-7 !p-0.5" role="group" aria-label={`Tag for ${t.label} section`}
        onClick={(e) => e.stopPropagation()}>
        {SECTION_ORDER.map((id) => (
          <button key={id} aria-pressed={region.type === id} title={SECTION_TYPES[id].label}
            className="!min-h-7 w-7 flex items-center justify-center" style={{ color: SECTION_TEXT[id] }}
            onClick={() => onRetag(id)}>
            <SectionSymbol type={id} size={13} />
          </button>
        ))}
      </span>
      <span className="led text-xs text-muted">{fmt(region.start)} – {fmt(region.end)}</span>

      {!rhythm ? (
        <span className="text-muted">waiting for analysis…</span>
      ) : !rhythm.enough ? (
        <span className="text-muted">{rhythm.onsetCount} onsets · {rhythm.reason}</span>
      ) : (
        <span className="flex min-w-0 flex-wrap gap-x-5 gap-y-1">
          <Stat k="onsets" v={rhythm.onsetCount} />
          <Stat k="IOI median" v={`${Math.round(rhythm.ioi.median * 1000)} ms`} />
          <Stat k="steadiness" v={`${Math.round((1 - Math.min(1, rhythm.ioi.cv)) * 100)}%`} />
          <Stat k="pulse" v={`${Math.round(rhythm.tatum.sec * 1000)} ms (fit ${Math.round(rhythm.tatum.fit * 100)}%)`} />
          <Stat k="pattern" v={rhythm.tatum.patternText.split('-').slice(0, 12).join('-')} mono />
          {rhythm.tempos[0] && <Stat k="tempo" v={`${Math.round(rhythm.tempos[0].bpm)} BPM`} />}
        </span>
      )}

      <button className="toggle px-3" onClick={(e) => { e.stopPropagation(); onRemove(); }}>Remove</button>
    </div>
  );
}

const Stat = ({ k, v, mono }) => (
  <span className="whitespace-nowrap">
    <span className="text-muted">{k} </span>
    <span className={mono ? 'font-mono' : 'font-bold'}>{v}</span>
  </span>
);
