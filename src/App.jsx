/* --------------------------------------------------------------------------
   Mai Beat Lab — app shell with two tabs.
   Both screens stay mounted (just hidden), so switching tabs never loses a
   loaded vocal, its regions, or the current beat.
   -------------------------------------------------------------------------- */
import { useState } from 'react';
import BeatBench from './components/BeatBench.jsx';
import VocalMapper from './components/VocalMapper.jsx';

const TABS = [
  { id: 'beat', label: 'Beat Sketchpad' },
  { id: 'vocal', label: 'Vocal Groove' },
];

export default function App() {
  const [tab, setTab] = useState('beat');
  return (
    <>
      <div className="sky" />
      <main className="mx-auto flex max-w-6xl flex-col gap-5 p-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow">beat sketchpad</p>
            <h1 className="title text-3xl">MAI<span className="text-icy-hi">·</span>BEAT<span className="text-icy-hi">·</span>LAB</h1>
          </div>
          <nav className="seg w-80 grid-cols-2" aria-label="Screens">
            {TABS.map((t) => (
              <button key={t.id} aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>
            ))}
          </nav>
        </header>

        <div hidden={tab !== 'beat'}><BeatBench /></div>
        <div hidden={tab !== 'vocal'}><VocalMapper /></div>
      </main>
    </>
  );
}
