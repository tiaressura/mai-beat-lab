/* --------------------------------------------------------------------------
   BeatBench — the Beat Sketchpad screen (temporary layout until the full
   Step 3 UI): your song (optional) → generator → timeline + stems.

   With a song loaded and "Source: My song", Generate builds a beat that
   fits it (tempo, feel, key, chords, sections, kick from your low end) and
   plays it together with your song. Regenerate keeps playing from the same
   spot, so you can compare quickly.
   Mai UI rules: green = yes / best fit, purple = now (playing bar).
   -------------------------------------------------------------------------- */
import { useEffect, useRef, useState } from 'react';
import { engine, generateBeat, generateBeatFromSong, GENRES, GenreRules, STEMS } from '../audio/audioEngine.js';
import { midiFiles } from '../audio/midiExport.js';
import { kitSoundName } from '../audio/soundVariants.js';

const GENRE_ROWS = [
  { label: 'Chill & hip-hop', genres: GENRES.slice(0, 4) },
  { label: 'Metal & electronic', genres: GENRES.slice(4) },
];
const countText = (files) => {
  const wav = files.filter((f) => f.fileName.endsWith('.wav')).length;
  const mid = files.length - wav;
  return [wav && `${wav} WAV`, mid && `${mid} MIDI`].filter(Boolean).join(' + ') + ' files';
};
import SectionSymbol from './SectionSymbol.jsx';
import SongPanel from './SongPanel.jsx';
import Mixer from './Mixer.jsx';

const SECTION_COLOR = { Intro: 'bg-intro', Verse: 'bg-verse', 'Pre-Chorus': 'bg-prechorus', Chorus: 'bg-chorus', Bridge: 'bg-bridge', Breakdown: 'bg-breakdown', Outro: 'bg-outro' };

export default function BeatBench() {
  const [genre, setGenre] = useState('Lo-Fi');
  const [bpm, setBpm] = useState(GenreRules['Lo-Fi'].bpm.default);
  const [beat, setBeat] = useState(null);
  const [nowBar, setNowBar] = useState(null);
  const [song, setSong] = useState(null);                 // { analysis, buffer, name } from SongPanel
  const [source, setSource] = useState('genre');          // 'song' | 'genre'
  const [audible, setAudible] = useState({ drums: true, bass: true, chords: true, melody: true, song: true });
  const [alignToSong, setAlignToSong] = useState(true);
  const [withMidi, setWithMidi] = useState(true);
  const [exp, setExp] = useState(null);                   // download status { busy, text, progress, kind }
  const [playing, setPlaying] = useState(false);
  const [cue, setCue] = useState(0);                       // bar Play starts from
  const [madeFrom, setMadeFrom] = useState(null);         // what the current beat was made from (to spot changes)
  const loadedBuffer = useRef(null);
  const lastSongName = useRef(null);
  const rootRef = useRef(null);

  useEffect(() => {
    const offExport = engine.on('export', ({ stem, index, total, done }) => {
      if (!done) setExp({ busy: true, kind: 'info', text: `Rendering ${stem}… (${index + 1} of ${total})`, progress: index / total });
    });
    return offExport;
  }, []);

  useEffect(() => {
    const offBar = engine.on('bar', ({ barIndex }) => setNowBar(barIndex));
    const offState = engine.on('state', ({ playing: p }) => { setPlaying(!!p); if (!p) setNowBar(null); });
    return () => { offBar(); offState(); };
  }, []);

  // A song just finished analysing → switch to it and pre-select the best-fitting genre (once per file)
  useEffect(() => {
    if (!song) { setSource('genre'); lastSongName.current = null; return; }
    if (song.name !== lastSongName.current) {
      lastSongName.current = song.name;
      setSource('song');
      setGenre(song.analysis.genreRanking[0].genre);
    }
    if (beat?.fromSong) engine.setSongBar1(song.analysis.bar1); // bar-1 nudges apply right away
  }, [song]); // eslint-disable-line react-hooks/exhaustive-deps

  const fromSong = source === 'song' && song;

  /* ---------------- simple transport ----------------
     One Play/Stop button (Space does the same). Play starts at the cue bar —
     click any bar or section to move the cue there (and play from it). */
  function playFrom(bar) {
    if (!beat) return;
    const b = Math.max(0, Math.min(bar, beat.totalBars - 1));
    setCue(b);
    engine.playAll({ fromBar: b });
  }
  function togglePlay() {
    if (!beat) return;
    if (engine.playing) { const h = engine.getPlayhead(); if (h) setCue(h.barIndex); engine.stop(); }
    else playFrom(cue);
  }
  function toStart() {
    setCue(0);
    if (engine.playing) engine.playAll({ fromBar: 0 });
  }
  useEffect(() => {
    const onKey = (e) => {
      if (e.code !== 'Space' || e.repeat || !rootRef.current?.offsetParent) return;   // only on this screen
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'range') return;
      e.preventDefault();
      togglePlayRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const togglePlayRef = useRef(togglePlay);
  togglePlayRef.current = togglePlay;

  /* ---------------- changes since the beat was made ----------------
     New BPM, re-tagged sections (chorus etc.), drum amounts, bar 1 or genre →
     "Update beat" applies them and keeps the same musical ideas (same seed). */
  const inputs = { source, genre, bpm: fromSong ? null : bpm, analysis: fromSong ? song.analysis : null };
  const changed = beat && madeFrom && (
    madeFrom.source !== inputs.source || madeFrom.genre !== inputs.genre
    || madeFrom.bpm !== inputs.bpm || madeFrom.analysis !== inputs.analysis);
  const changeList = changed ? [
    madeFrom.source !== inputs.source && 'source',
    madeFrom.genre !== inputs.genre && 'genre',
    (madeFrom.bpm !== inputs.bpm || madeFrom.analysis?.bpm !== inputs.analysis?.bpm) && 'tempo',
    madeFrom.analysis && inputs.analysis && madeFrom.analysis !== inputs.analysis && madeFrom.analysis.bpm === inputs.analysis.bpm && 'song parts',
  ].filter(Boolean) : [];

  function applyAudible(next) {
    setAudible(next);
    STEMS.forEach((st) => engine.setMute(st, !next[st]));
    engine.setSongMute(!next.song);
  }

  async function generate({ keepIdeas = false, newIdeas = false } = {}) {
    // remember what was playing, so Regenerate / Update continue from the same spot
    const was = engine.playing ? { mode: engine.playing.mode, start: engine.playing.start, head: engine.getPlayhead() } : null;

    const seed = keepIdeas && beat ? beat.seed : undefined;   // Update = same ideas, new settings
    // New variation = new notes AND a different drum idea + kit sound; the first beat uses the genre's own sound
    const variation = keepIdeas ? (beat?.variation ?? 0) : newIdeas && beat ? (beat.variation ?? 0) + 1 : 0;
    const b = fromSong
      ? generateBeatFromSong({ song: song.analysis, genre, seed, variation })
      : generateBeat({ genre, bpm, seed, variation });
    await engine.load(b);
    if (fromSong) {
      if (loadedBuffer.current !== song.buffer) { await engine.setSong(song.buffer, song.analysis.bar1); loadedBuffer.current = song.buffer; }
      else engine.setSongBar1(song.analysis.bar1);
    }

    // On/Off: set the defaults only for the first beat or when you switch source
    // (from a song, bass/chords/melody start off — your song already has them).
    // After that, New variation / Update keep exactly what you turned on or off.
    const firstOfKind = !beat || !madeFrom || madeFrom.source !== source;
    if (firstOfKind) {
      const next = { ...audible };
      STEMS.forEach((st) => { next[st] = fromSong ? !b.defaultMuted?.includes(st) : true; });
      applyAudible(next);
    } else applyAudible(audible);
    setBeat(b);
    setMadeFrom(inputs);
    setCue((c) => Math.min(c, b.totalBars - 1));

    if (was) {
      const bar = Math.min(was.head?.barIndex ?? was.start, b.totalBars - 1);
      engine.playAll({ fromBar: bar });
    }
  }

  /* ---------------- Download beat ----------------
     Renders (faster than real time) the full beat + each part you can hear,
     as 24-bit WAVs. In the app you pick a folder first; in a plain browser
     the files download instead. */
  async function download({ midiOnly = false } = {}) {
    if (!beat || exp?.busy) return;
    const stems = STEMS.filter((st) => audible[st]);   // what goes into "Full beat"; stems are always all parts
    const bridge = window.bard?.beat;
    let folder = null;
    if (bridge) {
      folder = await bridge.chooseFolder();
      if (!folder) return;                                     // you cancelled — nothing happens
    }
    setNowBar(null);
    const align = alignToSong && !!beat.fromSong;
    const label = `Mai Beat Lab - ${beat.genre} ${beat.bpm} BPM ${beat.keyLabel}${beat.fromSong && song ? ` - for ${song.name.replace(/\.[^.]+$/, '')}` : ''}`;
    const midiOnlyFiles = () => midiFiles(beat, { offsetSec: align ? Math.max(0, engine.songBar1 ?? 0) : 0 });
    try {
      if (bridge) {
        // the app: make the folder, then save every file the moment it's rendered
        const start = await bridge.startSave(folder, label);
        if (!start.ok) { setExp({ kind: 'notice', text: `Couldn’t make the folder: ${start.detail}` }); return; }
        const saveOne = async (f) => {
          const r = await bridge.writeFile(start.dir, f.fileName, f.data);
          if (!r.ok) throw new Error(`Couldn’t save ${f.fileName}: ${r.detail}`);
        };
        let files;
        try {
          if (midiOnly) { files = midiOnlyFiles(); for (const f of files) await saveOne(f); }
          else files = await engine.exportBeat({ stems, alignToSong: align, midi: withMidi, onFile: saveOne });
        } finally {
          await bridge.finishSave(start.dir, true);   // opens the folder (also shows what got saved if something failed)
        }
        setExp({ kind: 'yes', text: `Saved ${countText(files)} to ${start.dir}` });
      } else {
        const files = midiOnly ? midiOnlyFiles() : await engine.exportBeat({ stems, alignToSong: align, midi: withMidi });
        files.forEach((f) => {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([f.data], { type: f.fileName.endsWith('.mid') ? 'audio/midi' : 'audio/wav' }));
          a.download = f.fileName.replace(/\//g, ' - '); a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        });
        setExp({ kind: 'yes', text: `Downloaded ${countText(files)}.` });
      }
    } catch (err) {
      setExp({ kind: 'notice', text: err.message || 'Rendering stopped.' });
    }
  }

  const ranking = song?.analysis.genreRanking ?? null;
  const scoreOf = (g) => ranking?.find((r) => r.genre === g)?.score;

  return (
    <div ref={rootRef} className={`flex flex-col gap-5 ${beat ? 'pb-24' : ''}`}>
      <SongPanel onSong={setSong} />
      {beat && (
        <>
      {/* transport: fixed at the bottom of the window, always the same place */}
      <div className="transport fixed bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-3 whitespace-nowrap"
            style={{ width: 'min(1100px, calc(100% - 2rem))' }}>
        <button className={`play ${playing ? 'on' : ''}`} onClick={togglePlay} aria-label={playing ? 'Stop' : 'Play'}
          title="Play / Stop (Space)">
          {playing
            ? <svg viewBox="0 0 24 24" width="22" height="22"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /></svg>
            : <svg viewBox="0 0 24 24" width="22" height="22"><path d="M8 5.5v13l11-6.5z" fill="currentColor" /></svg>}
          <span>{playing ? 'Stop' : 'Play'}</span>
        </button>
        <button className="toggle h-11 w-11 !p-0" onClick={toStart} aria-label="Back to start" title="Back to the start">
          <svg viewBox="0 0 24 24" width="18" height="18" className="mx-auto"><rect x="5" y="6" width="2.5" height="12" rx="1" fill="currentColor" /><path d="M19 6v12l-9-6z" fill="currentColor" /></svg>
        </button>
        <span className="led w-52 text-sm">
          {(() => {
            const at = nowBar ?? cue; const bar = beat.bars[at];
            return <>{playing ? <span className="text-purple-hi">▶ </span> : 'from '}bar {at + 1}/{beat.totalBars} · {bar?.sectionName}</>;
          })()}
        </span>
        <span className="flex-1" />
        <span className="min-w-0 truncate text-sm text-muted">
          {changed ? `Changed: ${changeList.join(', ') || 'settings'}` : `Variation ${beat.variation ?? 0} · ${kitSoundName(beat.variation)} kit`}
        </span>
        <button className="ghost shrink-0 !min-h-11" onClick={() => generate({ newIdeas: true })}
          title="New drum idea, new kit sound, new notes">
          New variation
        </button>
        <button className={`shrink-0 ${changed ? 'yes h-11 px-4' : 'ghost !min-h-11'}`} onClick={() => generate({ keepIdeas: true })}
          title="Apply your new tempo / sections / drums / genre, keep the same ideas">
          {changed ? '✓ ' : ''}Update beat
        </button>
      </div>
        </>
      )}

      <section className="panel">
        {/* source */}
        <div className="flex flex-wrap items-center gap-4">
          <span className="eyebrow">Source</span>
          <div className="seg w-72 grid-cols-2" role="group" aria-label="Beat source">
            <button aria-pressed={source === 'song'} disabled={!song} onClick={() => setSource('song')}>My song</button>
            <button aria-pressed={source === 'genre'} onClick={() => setSource('genre')}>Genre only</button>
          </div>
          <span className="min-w-0 truncate text-sm text-muted">
            {fromSong ? `Tempo, feel, key, chords and sections come from ${song.name}.` : 'A fresh 40-bar beat from the genre rules.'}
          </span>
        </div>

        {/* genre (with fit % when a song is loaded) */}
        {GENRE_ROWS.map((row) => (
        <div key={row.label} className="flex items-center gap-4">
        <span className="eyebrow w-36 shrink-0">{row.label}</span>
        <div className={`seg flex-1 ${row.genres.length === 5 ? 'grid-cols-5' : 'grid-cols-4'}`}>
          {row.genres.map((g) => (
            <button key={g} aria-pressed={g === genre} className="flex items-center justify-center gap-2"
              onClick={() => { setGenre(g); if (!fromSong) setBpm(GenreRules[g].bpm.default); }}>
              {g}
              {fromSong && scoreOf(g) != null && (
                <span className={`text-xs ${ranking[0].genre === g ? 'tick-yes' : 'text-muted'}`}>
                  {ranking[0].genre === g ? '✓ ' : ''}{scoreOf(g)}%
                </span>
              )}
            </button>
          ))}
        </div>
        </div>
        ))}

        <label className="flex items-center gap-4">
          <span className="eyebrow w-12">BPM</span>
          <input type="range" min="60" max="180" value={fromSong ? Math.round(song.analysis.bpm) : bpm} disabled={!!fromSong}
            onChange={(e) => setBpm(+e.target.value)} />
          <span className="led w-20 text-right text-xl">{fromSong ? song.analysis.bpm : bpm}</span>
        </label>

        <div className="flex gap-3">
          {changed && (
            <button className="yes min-h-12 flex-1" onClick={() => generate({ keepIdeas: true })}
              title="Apply your new tempo / sections / genre, keep the same ideas">✓ Update beat</button>
          )}
          <button className="go flex-1" onClick={() => generate({ newIdeas: !!beat })}
            title={beat ? 'A new variation (new ideas)' : undefined}>
            {beat ? 'New variation' : 'Generate Beat'}{fromSong ? ' for my song' : ''}
          </button>
        </div>
      </section>

      {beat && (
        <section className="panel">
          <div className="grid grid-cols-4 gap-2.5">
            <div className="tile"><span className="k">Genre match</span><span className="v led">{beat.metrics.genreMatch}%</span></div>
            <div className="tile"><span className="k">Energy</span><span className="v led">{beat.metrics.energy}</span></div>
            <div className="tile"><span className="k">Complexity</span><span className="v led">{beat.metrics.complexity}</span></div>
            <div className="tile"><span className="k">Key</span><span className="v led text-lg">{beat.keyLabel}</span></div>
          </div>

          {/* mixer: on/off, solo, volume, meter per part (+ your song) */}
          <Mixer on={audible} onChange={applyAudible} hasSong={!!beat.fromSong} playing={playing} />

          {/* download / render */}
          <div className="flex flex-wrap items-center gap-3">
            <span className="eyebrow mr-1">Download</span>
            <button className="go w-56 !min-h-11" onClick={() => download()} disabled={exp?.busy}
              title="Full beat, every stem, every drum sound alone, drum one-shots — plus MIDI if ticked">
              {exp?.busy ? 'Rendering…' : 'Audio + stems (WAV)'}
            </button>
            <button className="go w-44 !min-h-11" onClick={() => download({ midiOnly: true })} disabled={exp?.busy}
              title="Just the notes: one .mid with all parts + one per part. Instant.">
              MIDI
            </button>
            <button className="toggle h-9 px-3" aria-pressed={withMidi} onClick={() => setWithMidi((v) => !v)}
              title="Also put the MIDI files into the audio download">
              {withMidi ? '✓ ' : ''}MIDI with audio
            </button>
            {beat.fromSong && (
              <button className="toggle h-9 px-3" aria-pressed={alignToSong} onClick={() => setAlignToSong((v) => !v)}
                title="Adds silence before bar 1, so the WAV starts in sync with your song file at 0:00 in a DAW">
                Line up with my song
              </button>
            )}
            <span className="min-w-0 flex-1 truncate text-sm">
              {exp?.busy ? (
                <span className="flex items-center gap-3 text-muted">
                  <span className="mbar w-32 shrink-0"><i style={{ width: `${Math.round((exp.progress ?? 0) * 100)}%`, background: '#0ea5e9' }} /></span>
                  {exp.text}
                </span>
              ) : exp?.kind === 'yes' ? <span className="tick-yes">✓ {exp.text}</span>
                : exp?.kind === 'notice' ? <span className="font-bold text-purple-hi">{exp.text}</span>
                : <span className="text-muted">{changed ? 'Downloads the beat as it is now — press Update beat first to include your changes.' : `Audio: full beat + stems + each drum sound + one-shots${withMidi ? ' + MIDI' : ''}.`}</span>}
            </span>
          </div>

          <div className="flex h-36 items-end gap-0.5">
            {beat.bars.map((bar) => (
              <button key={bar.index} title={`${bar.sectionName} ${bar.barInSection + 1} · ${bar.chord.name}`}
                className={`barbtn ${nowBar === bar.index ? 'now' : ''}`}
                onClick={() => playFrom(bar.index)}>
                <i className={`col ${SECTION_COLOR[bar.sectionName] ?? 'bg-verse'}`} style={{ height: `${bar.energy * 100}%` }} />
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            {beat.sections.map((s, i) => (
              <button key={`${s.name}${i}`} className="ghost flex items-center gap-2" onClick={() => playFrom(s.startBar)}
                title={`Play from ${s.name}`}>
                <SectionSymbol type={s.type ?? s.name.toLowerCase()} size={14} />{s.name}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {Object.values(beat.stemInfo).map((info) => (
              <div key={info.title} className="tile text-sm">
                <span className="eyebrow">{info.title}</span>
                {info.rows.map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3">
                    <span className="text-muted">{k}</span><span className="truncate font-mono">{v}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
