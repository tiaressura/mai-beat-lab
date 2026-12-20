/* --------------------------------------------------------------------------
   Mixer — one strip per part: On/Off · Solo · volume fader · level meter.
   Off = that part does not play (and is left out of "Full beat" on download).
   Fader volumes go into every downloaded WAV. "My song" is only for listening.
   Calm: meters move only while playing, no peak flashing, no red.
   -------------------------------------------------------------------------- */
import { useEffect, useRef, useState } from 'react';
import { engine, STEMS } from '../audio/audioEngine.js';

const LABEL = { drums: 'Drums', bass: 'Bass', chords: 'Chords', melody: 'Melody', song: 'My song' };
const MIN_DB = -30;   // fader bottom = silent
const MAX_DB = 6;

const dbText = (db) => (db <= MIN_DB ? '−∞' : `${db > 0 ? '+' : ''}${db.toFixed(0)} dB`);
const meterPct = (db) => (Number.isFinite(db) ? Math.max(0, Math.min(1, (db + 48) / 48)) * 100 : 0);

/**
 * @param {object} props
 * @param {Record<string, boolean>} props.on        which parts are on (drums…melody, song)
 * @param {(next: Record<string, boolean>) => void} props.onChange
 * @param {boolean} props.hasSong                   show the "My song" strip
 * @param {boolean} props.playing
 */
export default function Mixer({ on, onChange, hasSong, playing }) {
  const strips = [...STEMS, ...(hasSong ? ['song'] : [])];
  const [vol, setVol] = useState(() => ({ ...Object.fromEntries(STEMS.map((st) => [st, engine.mixer[st].volume])), song: engine.songMix.volume }));
  const [solo, setSolo] = useState({});
  const [levels, setLevels] = useState({});
  const raf = useRef(0);

  // meters: only while playing (calm when stopped)
  useEffect(() => {
    if (!playing) { setLevels({}); return undefined; }
    let last = 0;
    const tick = (t) => {
      if (t - last > 66) { last = t; setLevels(engine.getLevels() ?? {}); }   // ~15 fps is plenty
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [playing]);

  function setVolume(st, db) {
    setVol((v) => ({ ...v, [st]: db }));
    const real = db <= MIN_DB ? -Infinity : db;
    if (st === 'song') engine.setSongVolume(real); else engine.setVolume(st, real);
  }
  function toggleSolo(st) {
    const next = { ...solo, [st]: !solo[st] };
    setSolo(next);
    if (st === 'song') engine.setSongSolo(next[st]); else engine.setSolo(st, next[st]);
  }
  function resetAll() {
    strips.forEach((st) => setVolume(st, 0));
    strips.forEach((st) => { if (solo[st]) { if (st === 'song') engine.setSongSolo(false); else engine.setSolo(st, false); } });
    setSolo({});
  }
  const anySolo = Object.values(solo).some(Boolean);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <span className="eyebrow">Mixer</span>
        <span className="flex-1 text-sm text-muted">
          {anySolo ? 'Solo is on — only soloed parts play.' : 'Off = the part doesn’t play and isn’t in the full-beat download. Volumes go into every WAV.'}
        </span>
        <button className="toggle h-8 px-3" onClick={resetAll} title="All faders to 0 dB, solo off">Reset</button>
      </div>
      <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${strips.length}, minmax(0, 1fr))` }}>
        {strips.map((st) => (
          <div key={st} className={`tile !gap-2 ${on[st] ? '' : 'opacity-60'}`}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold">{LABEL[st]}</span>
              <span className="led text-xs text-muted">{on[st] ? dbText(vol[st]) : 'off'}</span>
            </div>
            <div className="flex gap-1.5">
              <button className="toggle h-8 flex-1" aria-pressed={on[st]} onClick={() => onChange({ ...on, [st]: !on[st] })}
                title={on[st] ? 'Turn this part off' : 'Turn this part on'}>{on[st] ? 'On' : 'Off'}</button>
              <button className="toggle mute h-8 w-9" aria-pressed={!!solo[st]} onClick={() => toggleSolo(st)} title="Solo: hear only this part (and other soloed parts)">S</button>
            </div>
            <input type="range" min={MIN_DB} max={MAX_DB} step="1" value={vol[st]} disabled={!on[st]}
              aria-label={`${LABEL[st]} volume`} onChange={(e) => setVolume(st, +e.target.value)}
              onDoubleClick={() => setVolume(st, 0)} title="Double-click = 0 dB" />
            {/* level meter: fixed height, icy blue, no peak flashing */}
            <span className="mbar h-1.5 w-full"><i style={{ width: `${on[st] ? meterPct(levels[st]) : 0}%`, background: '#0ea5e9', transition: 'width 80ms linear' }} /></span>
          </div>
        ))}
      </div>
    </div>
  );
}
