# Mai Beat Lab

> Desktop beat sketchpad: pick a genre, BPM and tags and get a 40-bar arrangement you can preview and export as WAV or MIDI.
>
> **Built with:** Electron, React, Tailwind, Tone.js; optional Python (Demucs) for piano mode · **Runs on:** Windows 10/11

![Screenshot of the app](screenshots/app.png)

## Browser version

Try it: **https://tiaressura.github.io/mai-beat-lab/**

This is the real app running in the browser. Beats download as files instead of going to a chosen folder, and Piano mode (Python separation) is desktop-only. Rebuild with `npm run build:web` (output in `docs/`).


Beat sketchpad: pick a genre, BPM and tags → get a 40-bar arrangement (Intro 8 · Verse 16 · Chorus 8 · Bridge 8) of placeholder stems — Drums, Bass, Chords, Melody — that you can preview bar-by-bar and export as WAV.

Electron + React + Tailwind v4 + Tone.js. Frost Take theme. All sounds are synthesised; fonts are bundled. **Runs fully offline** after the one-time `npm install`.

## Install (Windows 10/11)

1. On this page click **Code → Download ZIP**, then unzip it anywhere (for example your Desktop).
2. Open the unzipped folder and double-click **`Build Mai Beat Lab.bat`**.
   - If Node.js isn't installed, it installs it for you (via winget). Close the window and double-click the file again.
   - It then downloads the packages it needs (internet needed this once) and builds the app. This takes a few minutes.
3. When it's done, the app opens and a **Mai Beat Lab** shortcut is on your Desktop. After this it runs fully offline.

**Optional, Piano mode** (separates a piano from a full song): double-click **`Setup Piano Mode.bat`** once. It needs Python 3.10–3.13 (installs 3.12 if missing) and downloads about 1–2 GB.

## How to use

1. **Beat Sketchpad** tab: under **Source**, keep **Genre only**.
2. Pick a genre (Lo-Fi, Trap, Metalcore, …) and set the **BPM** with the slider.
3. Click **Generate Beat**, then the **Play** button (or press Space). Use the **Mixer** to change the levels of drums, bass, chords and melody.
4. Not happy? Click **New variation**. Changed settings? Click **Update beat**.
5. Click **Download** to save the beat as WAV and MIDI files for your DAW.
6. Have a song without drums? Click **Load song**, choose **My song** as the source, and it builds a beat that fits your tempo, key and sections.
7. **Vocal Groove** tab: load a raw vocal and tag its sections on the waveform to see the rhythm of each part (tempo, pulse, pattern).

## Run / build

| What | How |
|---|---|
| Dev (live reload) | double-click `Run Dev.bat` — or `npm install` then `npm run dev` |
| Build the app | double-click `Build Mai Beat Lab.bat` → `release\win-unpacked\MaiBeatLab.exe` + Desktop shortcut |
| Installer | `npm run dist` → `release\Mai Beat Lab Setup 0.1.0.exe` |

First run needs internet (Node.js via winget + npm packages). After that, nothing online is used.

## Project structure

```
Mai Beat Lab/
├─ electron/
│  ├─ main.js          # window, Download beat (folder picker + WAV/MIDI saving), piano-mode separation (Python)
│  └─ preload.js       # contextBridge → window.bard (beat: chooseFolder/saveFiles · separator: …)
├─ separator/
│  ├─ separate.py      # Demucs (htdemucs) voice/piano split, JSON progress lines
│  └─ .venv/           # created by "Setup Piano Mode.bat" (not in the .exe)
├─ src/
│  ├─ audio/
│  │  ├─ audioEngine.js  # Tone.js: rig, bar/section/song playback, mixer, offline WAV export
│  │  ├─ wav.js          # PCM WAV encoder (stem export + piano mode)
│  │  ├─ arranger.js     # generateBeat(): genre rules → 40-bar Beat object
│  │  ├─ midiExport.js   # Beat → Standard MIDI files (all parts + one per part)
│  │  ├─ soundVariants.js # kit sound per variation (0 = genre default)
│  │  ├─ genreRules.js   # GenreRules dictionary, ARRANGEMENT, TagModifiers
│  │  └─ theory.js       # notes, scales, chords, voice-leading, seeded RNG
│  ├─ song/
│  │  └─ songAnalyzer.js  # beatless song → tempo, bar 1, feel, key, chords per bar, sections, kick groove, genre fit
│  ├─ vocal/
│  │  ├─ vocalAnalyzer.js # load take, run onset worker, per-region IOI/pulse/tempo maths
│  │  ├─ onsetCore.js     # pure DSP: SuperFlux onset function + peak picking
│  │  ├─ onsetWorker.js   # Web Worker using Meyda: onsets + pitch frames (keeps the UI smooth)
│  │  ├─ pitchCore.js     # pure DSP: sung note (harmonic summation) + chroma per frame
│  │  ├─ keyChords.js     # key (Krumhansl profiles) + chord suggestions / piano chord detection
│  │  ├─ pianoSeparation.js # piano mode: decode → Electron → Demucs → vocal + piano
│  │  └─ sections.js      # section tags, colours, symbols (✧ ⎔ ◇ ◈ ⬡ ▽)
│  ├─ components/
│  │  ├─ SongPanel.jsx     # "Your song" on the Beat Sketchpad screen
│  │  ├─ Mixer.jsx         # on/off · solo · fader · meter per part
│  │  ├─ VocalMapper.jsx   # Vocal Groove screen
│  │  ├─ VocalWaveform.jsx # waveform + drag-to-tag regions
│  │  ├─ KeyChordsPanel.jsx # Key & chords result card
│  │  ├─ SectionSymbol.jsx # SVG section symbols
│  │  └─ BeatBench.jsx     # Beat Sketchpad screen (song → generator → timeline)
│  ├─ styles/theme.css   # Frost tokens (@theme = Tailwind config) + components
│  ├─ App.jsx            # two tabs: Beat Sketchpad · Vocal Groove
│  └─ main.jsx
├─ index.html
├─ vite.config.mjs
└─ package.json
```

## Engine API (for Step 3)

```js
import { engine, generateBeat, describeBar } from './audio/audioEngine.js';

const beat = generateBeat({ genre: 'Trap', bpm: 142, tags: 'dark, sparse' }); // seed optional
await engine.load(beat);           // call from a click the first time

engine.playBar(12);                // tap-a-bar preview  ({ loop: true } to cycle it)
engine.playSection(2);             // Chorus
engine.playAll({ fromBar: 8 });
engine.seek(20);                   // scrub while playing
engine.stop();
engine.getPlayhead();              // { barIndex, fraction, progress } for requestAnimationFrame

engine.setVolume('bass', -3); engine.setMute('drums', true); engine.setSolo('melody', true);
engine.getLevels();                // dB per stem for meters

engine.on('bar', ({ barIndex }) => …);   // also 'state', 'export'
const files = await engine.exportStems({ bitDepth: 24 }); // [{ stem, fileName, data: ArrayBuffer }]
```

`beat.metrics` → `genreMatch`, `energy`, `complexity` (+ breakdowns) for Summary Cards.
`beat.stemInfo[stem].rows` and `describeBar(beat, i).rows` → raw values for Detail Cards.

## Play / Stop

A bar fixed at the bottom of the window (always the same place): **Play / Stop** (purple while playing) · **⏮** back to the start · where you are (`bar 13/53 · Chorus`). **Space** does Play / Stop. Click any bar or section button to play from there; Stop remembers the spot.

## Mixer

One strip per part — Drums, Bass, Chords, Melody (+ My song when a song is loaded): **On/Off** · **S** (solo, purple) · volume fader (−30 dB = silent … +6 dB; double-click = 0 dB) · level meter (moves only while playing). **Reset** puts every fader at 0 dB and solo off.

- **Off** = that part does not play, and is left out of `01 Full beat` on download (its own stem is still saved).
- What you turn on/off stays that way through **New variation** and **Update beat**. Defaults (from a song: bass/chords/melody off) are only set for the first beat or when you switch *My song* / *Genre only*.
- Fader volumes go into every downloaded WAV. *My song* is only for listening.

## Update beat after changes

The bottom bar always has **New variation** and **Update beat**.

- **Update beat** — after you change the BPM, re-tag a part (e.g. mark a chorus), set *Drums in a part*, move bar 1 or pick another genre. It turns green (**✓ Update beat**, with **Changed: …** next to it) when there is something to apply. Keeps the same ideas and keeps playing from where you are.
- **New variation** — new notes, a new drum idea and a new kit sound. Each variation cycles the kit through Tight · Deep · Bright · Dusty · Punchy · Roomy, and (song beats) switches the kick between *your low end*, *your low end + genre kick* and *genre groove*, and the hats between 8ths, 16ths, open off-beats and the genre's pattern. The bar shows e.g. `Variation 3 · Bright kit`. The very first beat is variation 0 = the genre's own sound, exactly as before.

Downloads (WAV, one-shots, MIDI) always use the beat as it is now, with its kit sound — so update first.

## Download beat (render to WAV)

After generating, **Audio + stems (WAV)** → pick a folder (remembered next time) → the app renders faster than real time and saves a new subfolder named like `Mai Beat Lab - Boom Bap 84 BPM A minor - for my-song`, then opens it:

- `01 Full beat.wav` — the parts turned **On** in the Mixer, mixed
- stems, always all of them (even parts you muted): `02 Drums`, then every drum sound alone (`Kick`, `Snare`, `Hi-hat`, `Open hat` — called `China` for the metal kits; a sound the beat never plays is skipped), then `Bass`, `Chords`, `Melody`
- `Drum one-shots/` — one hit of each drum sound (Kick, Snare, Hi-hat, Open hat/China) for your own sampler
- `MIDI/` (the **MIDI with audio** toggle, on by default) — `Beat - all parts.mid` (one track per part, section names as markers) + one `.mid` per part. Drums use the General MIDI drum map on channel 10 (kick 36, snare 38, hi-hat 42, open hat 46 / china 52); swing and humanize timing are included. The **MIDI** button saves just these, instantly.
- mixer volumes are applied to every file; On/Off only affects the full beat (solo doesn't change downloads)
- 24-bit / 44.1 kHz stereo. Your song itself is never included.
- **Line up with my song** (song beats, on by default): adds silence before bar 1, so the beat WAV and your song file both start at 0:00 in a DAW and play in sync.

## Genres

| Row | Genre | Reference | BPM | Drums / bass |
|---|---|---|---|---|
| Chill & hip-hop | Lo-Fi, Trap, Synthwave, Boom Bap | — | 70–118 | (unchanged) |
| Metal & electronic | **Metalcore** | early Bring Me The Horizon, Bad Omens | 120–180 | double kick, half-time choruses, chug breakdowns, china · distorted bass locked to the kick, power chords |
| | **Alt Metal** | Bad Omens, later BMTH (amo) | 85–135 | syncopated nu-metal kick · gritty bass |
| | **Electronicore** | BMTH *Post Human*, Bad Omens' electronic side | 130–170 | metal kick + trap hat rolls, half-time drops · distorted 808 with slides |
| | **Industrial** | IAMX, Bad Omens | 95–130 | mechanical 4/4, 16th hats · 1/16 pulsing synth bass |
| | **Darkwave** | IAMX | 95–125 | cold drum machine · 1/8 saw bass, lush pads |

The five newer genres use a longer form with ◇ pre-choruses and a ▽ breakdown (metal genres: half-time chug breakdown with the bass chugging on the kick). The four original genres are unchanged — a regression check confirms 560 old-genre beats come out identical note for note.

## Tuning genres

Everything musical lives in `src/audio/genreRules.js`: BPM range, swing, keys, progressions (`[semitones above key, quality]`), 16-step drum patterns (`X` accent, `x` hit, `o` ghost), hat rolls, bass style, melody density, synth settings and stem balance. Same seed + same settings = same beat.

## Beat for your song (Beat Sketchpad)

Load ONE beatless file (vocals + guitar + bass + synths together; WAV/MP3/OGG) under **Your song**:

| Found | How | You can correct it |
|---|---|---|
| Tempo | onset autocorrelation, refined on the beat grid | type the **BPM** (decimals ok), or ½ / 2× |
| Bar 1 | beats where bass hits + chord changes land | ← beat / beat → / at playhead |
| Feel | swing (where off-beat 8ths land), push / lay-back, 8th or 16th hats | — |
| Key + chords | chroma per bar, bass note decides the root | — |
| Sections | 4-bar phrases with the same chord sequence + loudness get one label; repeated loudest = chorus; short non-verse part before a chorus = pre-chorus; clearly quieter part after the first chorus = breakdown | drag / re-tag on the waveform (snaps to bars), Clear sections, Re-detect |
| Kick | where your low end hits inside the bar, per section type | — |
| Genre fit | tempo (incl. half/double time), swing, 7th-chord share | pick any genre |

With a typed BPM it also checks your parts: “Your parts sit at about 92 BPM (you typed 93)” + a green **Use 92** button, and a note if the tempo moves between the two halves.

**Generate for my song** keeps your tempo, swing, key, chords, sections and kick placement; the genre gives the drum kit, snare/hat style, fills and bass style. Bass/chords/melody stems are generated to match your chords but start off. Your song plays in sync (same engine), with its own strip in the **Mixer**. New variation / Update beat keep playing from the same bar. 4/4 only for now.

**Drums in a part** — click a section chip, then pick how much groove it gets: Auto (from the section type) · None · Light (kick + soft hats) · Medium (simple groove) · Full · Heavy (half-time breakdown in metal genres, full groove otherwise). Use it when your part leaves room for drums and the detection reads it as a quiet part. The chip shows e.g. “drums full”.

Section types and how the beat plays them: ✧ Intro (filtered drums) · ⎔ Verse (simple groove) · ◇ Pre-Chorus (8th hats, last bar drops the kick and rolls into the chorus) · ◈ Chorus (full groove) · ⬡ Bridge (drums drop, fill back in) · ▽ Breakdown (no drums for the first half, then filtered kick + hats, short fill out; no generated bass) · ✧ Outro (filtered).

Mai UI rules used here: green = yes / best fit, purple = now (playhead, playing bar), never red.

## Vocal Groove & Meter Mapper

Load a raw vocal (WAV, MP3, Telegram voice notes as .ogg/.oga/.opus, also FLAC/M4A) → onsets are found locally with Meyda → drag on the waveform to tag sections (✧ Intro/Outro · ⎔ Verse · ◇ Pre-Chorus · ◈ Chorus · ⬡ Bridge · ▽ Breakdown) → each section shows its rhythm numbers.

| Number | Meaning |
|---|---|
| IOI median | typical time between syllable onsets |
| steadiness | 100 % − spread of IOIs (low = free/rubato) |
| pulse | smallest grid every IOI is a whole multiple of (with fit %) |
| pattern | each IOI in pulses, e.g. `2-2-3` = 7-pulse cycle |
| tempo | strongest repetition in the onset curve |

Telegram Ogg/Opus is decoded by Chromium's built-in decoder (no FFmpeg, nothing online) and then analysed exactly like a WAV. Files that can't be decoded show one calm purple line: “⎔ File format unsupported or corrupted. Please try a standard WAV or MP3.” — the current take stays loaded.

Design rules: no red anywhere (accents are #7e22ce purple / #0ea5e9 icy blue), fixed-height areas, no blinking.
Analysis speed: a few seconds per minute of audio, in a background worker (the window stays responsive).

### Several takes

**Add takes** (or drop several files at once) — each file becomes a row in *Takes* and is analysed on its own, one after another in the background (up to 20 takes). Click a take to see it; every take keeps its own sections, sensitivity, key & chords. Rows show length, whole-take tempo and (with Key & chords on) the key. A file that can't be read shows “couldn't analyse” in purple; the others carry on.

### Toggles on the Vocal Groove screen

| Toggle | What it does | Cost |
|---|---|---|
| **With piano** | For takes with piano: separates the voice first (Demucs, offline), then analyses the voice like a vocal-only take. Applies to takes you add while it's on (marked “piano” in the list). Results are cached in `%TEMP%\MaiBeatLab-separation` (last 12). | Voice notes: seconds. A 4-min song: ~1–3 min on CPU. |
| **Key & chords** | Runs only while on. Finds the key (with the relative major/minor), the scale, and chords per bar for each tagged section. Vocal-only → chords *suggested* from the melody. With piano → chords *detected* from the piano. | A second or two. |

**Piano mode setup (once):** double-click `Setup Piano Mode.bat`. It installs Python 3.12 if missing, then CPU PyTorch + Demucs + soundfile into `separator\.venv` (~1–2 GB, needs internet), downloads the model (~80 MB) and runs a self-test. After that it works offline. The built .exe finds the setup through the relative path `..\..\..\separator`, so keep the .exe inside `release\win-unpacked`.

---

Designed and built by Daryna Shcherbak (Mai) with AI-assisted development (Claude).
