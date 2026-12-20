/* ==========================================================================
   genreRules.js — the "Genre Logic" dictionary.
   Every musical decision the generator makes is driven from here, so tuning
   a genre never means touching generator code.

   Pattern strings are 16 steps (1/16 notes) per bar:
     X = accent hit   x = normal hit   o = ghost hit   . = rest
   Progressions are [semitones above key root, chord quality] — see theory.js.
   ========================================================================== */

export const GENRES = ['Lo-Fi', 'Trap', 'Synthwave', 'Boom Bap', 'Metalcore', 'Alt Metal', 'Electronicore', 'Industrial', 'Darkwave'];
export const STEMS = ['drums', 'bass', 'chords', 'melody'];

/**
 * Song form shared by all genres. `drums` modes:
 *   filtered     — groove through a low-pass filter (intro "loop" feel)
 *   simple       — the genre's sparse groove
 *   full         — the genre's main groove (+ rolls/ghosts)
 *   dropThenFill — bars 1–4 silent, fill on the last 2 beats of bar 4, full groove bars 5–8
 * `melody`: false | 'lateSparse' (second half only, thinned) | 'sparse' | 'full'
 */
export const ARRANGEMENT = [
  { name: 'Intro',  bars: 8,  energy: 0.30, progression: 'main',
    stems: { drums: 'filtered',     bass: false, chords: true, melody: false } },
  { name: 'Verse',  bars: 16, energy: 0.55, progression: 'main',
    stems: { drums: 'simple',       bass: true,  chords: true, melody: 'lateSparse' } },
  { name: 'Chorus', bars: 8,  energy: 1.00, progression: 'main',
    stems: { drums: 'full',         bass: true,  chords: true, melody: 'full' } },
  { name: 'Bridge', bars: 8,  energy: 0.60, progression: 'bridge',
    stems: { drums: 'dropThenFill', bass: true,  chords: true, melody: 'sparse' } },
];

/**
 * Song form for the newer genres (metal / electronic). Adds ◇ pre-choruses and
 * a ▽ breakdown. Drum modes on top of the ones above:
 *   build     — pre-chorus: driving 8th hats; last bar drops the kick and rolls into the chorus
 *   breakdown — genre decides (drums.breakdown.style):
 *               'heavy' (metal): half-time chugs, kick locked to the riff, china on quarters
 *               otherwise: no drums for the first half, then filtered kick + hats
 * The four original genres keep using ARRANGEMENT (unchanged).
 */
export const MODERN_ARRANGEMENT = [
  { name: 'Intro', type: 'intro', bars: 4, energy: 0.35, progression: 'main',
    stems: { drums: 'filtered', bass: false, chords: true, melody: false } },
  { name: 'Verse', type: 'verse', bars: 8, energy: 0.6, progression: 'main',
    stems: { drums: 'simple', bass: true, chords: true, melody: false } },
  { name: 'Pre-Chorus', type: 'prechorus', bars: 4, energy: 0.75, progression: 'bridge',
    stems: { drums: 'build', bass: true, chords: true, melody: false } },
  { name: 'Chorus', type: 'chorus', bars: 8, energy: 1.0, progression: 'main',
    stems: { drums: 'full', bass: true, chords: true, melody: 'sparse' } },
  { name: 'Verse', type: 'verse', bars: 8, energy: 0.6, progression: 'main',
    stems: { drums: 'simple', bass: true, chords: true, melody: false } },
  { name: 'Pre-Chorus', type: 'prechorus', bars: 4, energy: 0.75, progression: 'bridge',
    stems: { drums: 'build', bass: true, chords: true, melody: false } },
  { name: 'Chorus', type: 'chorus', bars: 8, energy: 1.0, progression: 'main',
    stems: { drums: 'full', bass: true, chords: true, melody: 'full' } },
  { name: 'Breakdown', type: 'breakdown', bars: 8, energy: 0.9, progression: 'main',
    stems: { drums: 'breakdown', bass: true, chords: true, melody: false } },
  { name: 'Chorus', type: 'chorus', bars: 8, energy: 1.0, progression: 'main',
    stems: { drums: 'full', bass: true, chords: true, melody: 'full' } },
];

export const GenreRules = {
  /* ------------------------------------------------------------------ */
  'Lo-Fi': {
    description: 'Dusty, swung, laid-back. Extended jazz chords over sparse sub-bass.',
    bpm: { min: 70, max: 92, default: 82 },
    swing: 0.55,              // 0 = straight, 1 = full triplet swing (offbeat 8ths pushed late)
    humanizeMs: 18,           // random timing drift per hit (precomputed, seeded)
    laidBackMs: 12,           // everything except kick/snare sits slightly late
    keys: ['C', 'D', 'Eb', 'F', 'G', 'A', 'Bb'],
    scale: 'dorian',
    melodyScale: 'minorPent',
    barsPerChord: 1,

    progressions: {
      main: [
        { mood: 'neutral', chords: [[5, 'min9'], [10, 'dom9'], [3, 'maj7'], [8, 'maj7']] },   // iv9–VII9–IIImaj7–VImaj7
        { mood: 'dark',    chords: [[0, 'min9'], [5, 'min9'], [8, 'maj7'], [7, 'dom7']] },    // i9–iv9–VImaj7–V7
        { mood: 'bright',  chords: [[8, 'maj9'], [10, 'dom9'], [3, 'maj7'], [0, 'min9']] },
        { mood: 'neutral', chords: [[2, 'm7b5'], [7, 'dom7'], [0, 'min9'], [0, 'min9']] },    // ii–V–i jazz cadence
      ],
      bridge: [
        { mood: 'neutral', chords: [[8, 'maj9'], [7, 'dom7'], [5, 'min9'], [10, 'dom9']] },
        { mood: 'dark',    chords: [[3, 'maj7'], [2, 'm7b5'], [7, 'dom7'], [0, 'min11']] },
      ],
    },

    chords: {
      voicing: { low: 55, high: 79 },
      // each hit: [startStep, lengthSteps]; one row picked per beat
      rhythms: [[[0, 15]], [[0, 10], [10, 6]], [[0, 7], [7, 9]]],
      strumMs: 22,            // stagger notes low→high like a lazy Rhodes hit
      velocity: 0.55,
      text: 'Rhodes-style FM keys, strummed, 7th/9th voicings',
    },

    drums: {
      kit: 'Dusty Lo-Fi Kit',
      full: [
        { kick: 'x.....x...x.....', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.x.', openHat: '................' },
        { kick: 'x......x..x.....', snare: '....x.......x..o', hat: 'x.xox.x.x.xox.x.', openHat: '................' },
      ],
      simple: [
        { kick: 'x.........x.....', snare: '....x.......x...', hat: 'x...x...x...x...', openHat: '................' },
      ],
      hatRolls: null,
      fill: 'snare16',
      velocityScale: 0.8,
      text: 'swung boom-bap feel, soft hats, ghost snares',
    },

    bass: {
      style: 'sparse',        // root on 1, optional 5th/octave, chromatic approach
      low: 33,                // lowest MIDI note for roots (A1)
      text: 'sparse, laid-back sub-bass',
    },

    melody: {
      range: { low: 67, high: 86 },
      grid: 2,                // onsets on 8ths
      density: 0.45,
      maxDur: 6,
      motifBars: 2,
      text: 'mellow sine-keys motif, pentatonic',
    },

    sound: {
      kick:  { pitchDecay: 0.04, octaves: 5, decay: 0.35, volume: -2 },
      snare: { noise: 'pink', decay: 0.16, filterType: 'bandpass', filterFreq: 1800, volume: -10 },
      hat:   { decay: 0.035, openDecay: 0.2, filterFreq: 6500, volume: -20 },
      drumBus: { lowpass: 9000, filteredFreq: 700, drive: 0.15 },
      bass:  { type: 'sine', attack: 0.01, decay: 0.3, sustain: 0.8, release: 0.25, filterFreq: 400 },
      chords: { engine: 'fm', harmonicity: 3, modulationIndex: 1.2, attack: 0.005, release: 1.4, filterFreq: 2600, reverb: 0.25, chorus: false },
      melody: { engine: 'synth', type: 'triangle', attack: 0.02, release: 0.6, delay: 0.15, reverb: 0.3 },
      volumes: { drums: -6, bass: -7, chords: -13, melody: -15 },
    },

    tagWords: ['chill', 'lofi', 'lo-fi', 'study', 'dusty', 'vinyl', 'jazzy', 'mellow', 'rainy', 'cozy', 'tape', 'relax'],
  },

  /* ------------------------------------------------------------------ */
  Trap: {
    description: 'Half-time, dark. 808 slides, rapid hi-hat rolls, minor triads.',
    bpm: { min: 130, max: 160, default: 142 },
    swing: 0,
    humanizeMs: 3,
    laidBackMs: 0,
    keys: ['C', 'Db', 'D', 'E', 'F', 'Gb', 'G', 'A'],
    scale: 'harmonicMinor',
    melodyScale: 'harmonicMinor',
    barsPerChord: 2,

    progressions: {
      main: [
        { mood: 'dark',    chords: [[0, 'min'], [8, 'maj'], [5, 'min'], [7, 'maj']] },   // i–VI–iv–V
        { mood: 'dark',    chords: [[0, 'min'], [1, 'maj'], [0, 'min'], [7, 'dim']] },   // phrygian ♭II
        { mood: 'neutral', chords: [[0, 'min'], [5, 'min'], [3, 'min'], [7, 'maj']] },
        { mood: 'bright',  chords: [[8, 'maj'], [3, 'maj'], [10, 'maj'], [0, 'min']] },
      ],
      bridge: [
        { mood: 'neutral', chords: [[8, 'maj'], [5, 'min'], [1, 'maj'], [7, 'maj']] },
        { mood: 'dark',    chords: [[5, 'min'], [1, 'maj'], [0, 'min'], [7, 'sus4']] },
      ],
    },

    chords: {
      voicing: { low: 55, high: 74 },
      rhythms: [[[0, 16]]],
      sustainAcross: true,    // one long note across both bars of the chord (2nd bar is "tied")
      strumMs: 0,
      velocity: 0.5,
      text: 'dark bell-pad, minor triads',
    },

    drums: {
      kit: '808 Kit',
      full: [
        { kick: 'X......x..x.....', snare: '........X.......', hat: 'x.x.x.x.x.x.x.x.', openHat: '..............x.' },
        { kick: 'X.....x...x..x..', snare: '........X.......', hat: 'x.x.x.x.x.x.x.x.', openHat: '................' },
      ],
      simple: [
        { kick: 'X.........x.....', snare: '........X.......', hat: 'x...x...x...x...', openHat: '................' },
      ],
      // Hi-hat rolls: chance per beat, divisions per 1/16 (2 → 1/32, 3 → 1/48 triplets)
      hatRolls: { chancePerBeat: 0.22, divisions: [2, 2, 3], ramp: true },
      fill: 'snare32',
      velocityScale: 1,
      text: 'half-time clap on 3, 1/32nd hat rolls',
    },

    bass: {
      style: 'slide808',      // follows the kick, long sustain, glides between notes
      low: 26,                // D1
      slideChance: 0.3,
      text: '808 sub with pitch slides',
    },

    melody: {
      range: { low: 72, high: 91 },
      grid: 1,                // onsets on 16ths
      density: 0.35,
      maxDur: 3,
      motifBars: 1,
      text: 'repetitive bell/pluck loop',
    },

    sound: {
      kick:  { pitchDecay: 0.02, octaves: 6, decay: 0.25, volume: -3 },
      snare: { noise: 'white', decay: 0.12, filterType: 'highpass', filterFreq: 1200, volume: -8 },
      hat:   { decay: 0.025, openDecay: 0.18, filterFreq: 8000, volume: -18 },
      drumBus: { lowpass: 20000, filteredFreq: 650, drive: 0 },
      bass:  { type: 'sine', attack: 0.005, decay: 1.2, sustain: 0.6, release: 0.3, filterFreq: 900, drive: 0.35 },
      chords: { engine: 'synth', type: 'triangle', attack: 0.4, release: 1.2, filterFreq: 1800, reverb: 0.35, chorus: false },
      melody: { engine: 'fm', harmonicity: 5.1, modulationIndex: 8, attack: 0.002, release: 0.5, delay: 0.2, reverb: 0.3 },
      volumes: { drums: -5, bass: -6, chords: -16, melody: -14 },
    },

    tagWords: ['hard', 'trap', '808', 'drill', 'aggressive', 'street', 'menacing', 'hype', 'bounce'],
  },

  /* ------------------------------------------------------------------ */
  Synthwave: {
    description: 'Straight, driving 80s. 1/8th-note bass, gated snare, lush pads.',
    bpm: { min: 85, max: 118, default: 100 },
    swing: 0,
    humanizeMs: 0,            // machine-tight on purpose
    laidBackMs: 0,
    keys: ['C', 'D', 'E', 'F', 'G', 'A', 'B'],
    scale: 'minor',
    melodyScale: 'minor',
    barsPerChord: 1,

    progressions: {
      main: [
        { mood: 'neutral', chords: [[0, 'min'], [8, 'maj'], [3, 'maj'], [10, 'maj']] },   // i–VI–III–VII
        { mood: 'bright',  chords: [[8, 'maj'], [10, 'maj'], [0, 'min'], [0, 'min']] },   // VI–VII–i
        { mood: 'dark',    chords: [[0, 'madd9'], [10, 'maj'], [8, 'add9'], [10, 'maj']] },
      ],
      bridge: [
        { mood: 'neutral', chords: [[5, 'min'], [8, 'maj'], [10, 'maj'], [7, 'sus4']] },
        { mood: 'bright',  chords: [[3, 'add9'], [10, 'maj'], [5, 'min7'], [7, 'maj']] },
      ],
    },

    chords: {
      voicing: { low: 57, high: 81 },
      rhythms: [[[0, 16]]],
      strumMs: 0,
      velocity: 0.45,
      text: 'wide saw pad with chorus',
    },

    drums: {
      kit: 'Gated Drum Machine',
      full: [
        { kick: 'X...x...X...x...', snare: '....X.......X...', hat: 'x...x...x...x...', openHat: '..x...x...x...x.' },
      ],
      simple: [
        { kick: 'X.......X.......', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.', openHat: '................' },
      ],
      hatRolls: null,
      fill: 'snare16',
      velocityScale: 1,
      text: 'four-on-the-floor-ish, big snare on 2 & 4, open hats on offbeats',
    },

    bass: {
      style: 'driving8',      // straight 1/8 notes, root with octave pops
      low: 33,
      text: 'driving 1/8th-note saw bass',
    },

    melody: {
      range: { low: 69, high: 88 },
      grid: 2,
      density: 0.55,
      maxDur: 8,
      motifBars: 2,
      text: 'square lead with echo',
    },

    sound: {
      kick:  { pitchDecay: 0.05, octaves: 6, decay: 0.4, volume: -3 },
      snare: { noise: 'white', decay: 0.28, filterType: 'bandpass', filterFreq: 2200, volume: -6 },
      hat:   { decay: 0.03, openDecay: 0.15, filterFreq: 9000, volume: -20 },
      drumBus: { lowpass: 20000, filteredFreq: 800, drive: 0 },
      bass:  { type: 'sawtooth', attack: 0.005, decay: 0.15, sustain: 0.5, release: 0.08, filterFreq: 700 },
      chords: { engine: 'synth', type: 'fatsawtooth', attack: 0.5, release: 1.5, filterFreq: 2200, reverb: 0.4, chorus: true },
      melody: { engine: 'synth', type: 'square', attack: 0.01, release: 0.3, delay: 0.3, reverb: 0.35 },
      volumes: { drums: -6, bass: -9, chords: -17, melody: -17 },
    },

    tagWords: ['synthwave', 'retro', '80s', 'neon', 'outrun', 'night', 'drive', 'cyber', 'nostalgic', 'vapor'],
  },

  /* ------------------------------------------------------------------ */
  'Boom Bap': {
    description: '90s breakbeat. Heavy swing, kick-locked bass, chopped jazz stabs.',
    bpm: { min: 84, max: 98, default: 90 },
    swing: 0.62,
    humanizeMs: 10,
    laidBackMs: 6,
    keys: ['C', 'D', 'E', 'F', 'G', 'A', 'Bb'],
    scale: 'dorian',
    melodyScale: 'minorPent',
    barsPerChord: 1,

    progressions: {
      main: [
        { mood: 'neutral', chords: [[0, 'min7'], [5, 'min7'], [0, 'min7'], [5, 'min7']] },   // i7–iv7 vamp
        { mood: 'dark',    chords: [[0, 'min9'], [10, 'dom9'], [8, 'maj7'], [7, 'dom7']] },
        { mood: 'bright',  chords: [[0, 'min7'], [3, 'maj7'], [5, 'min7'], [7, 'min7']] },
      ],
      bridge: [
        { mood: 'neutral', chords: [[8, 'maj7'], [7, 'dom7'], [5, 'min9'], [10, 'dom9']] },
        { mood: 'dark',    chords: [[5, 'min7'], [10, 'dom7'], [3, 'maj7'], [2, 'm7b5']] },
      ],
    },

    chords: {
      voicing: { low: 55, high: 76 },
      rhythms: [[[0, 3], [6, 2], [10, 4]], [[0, 4], [7, 3]], [[0, 2], [3, 2], [10, 3]]],  // chopped stabs
      strumMs: 0,
      velocity: 0.6,
      text: 'chopped jazz-sample stabs',
    },

    drums: {
      kit: 'SP-1200 Break Kit',
      full: [
        { kick: 'X.....x...x..x..', snare: '....X..o....X..o', hat: 'x.x.x.x.x.x.x.x.', openHat: '................' },
        { kick: 'X..x......x.....', snare: '....X..o.o..X...', hat: 'x.x.x.xxx.x.x.x.', openHat: '..............x.' },
      ],
      simple: [
        { kick: 'X.........x.....', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.', openHat: '................' },
      ],
      hatRolls: null,
      fill: 'breakChop',
      velocityScale: 0.95,
      text: 'swung breakbeat, ghost snares',
    },

    bass: {
      style: 'kickLocked',    // bass lands with the kick, walks into the next chord
      low: 31,
      text: 'kick-locked upright-style bass',
    },

    melody: {
      range: { low: 67, high: 84 },
      grid: 2,
      density: 0.4,
      maxDur: 4,
      motifBars: 2,
      text: 'short flute-like sample licks',
    },

    sound: {
      kick:  { pitchDecay: 0.03, octaves: 4, decay: 0.3, volume: -2 },
      snare: { noise: 'white', decay: 0.18, filterType: 'bandpass', filterFreq: 1500, volume: -7 },
      hat:   { decay: 0.04, openDecay: 0.22, filterFreq: 7000, volume: -19 },
      drumBus: { lowpass: 11000, filteredFreq: 700, drive: 0.25 },
      bass:  { type: 'triangle', attack: 0.01, decay: 0.25, sustain: 0.5, release: 0.15, filterFreq: 600 },
      chords: { engine: 'fm', harmonicity: 2, modulationIndex: 2.5, attack: 0.005, release: 0.25, filterFreq: 3000, reverb: 0.15, chorus: false },
      melody: { engine: 'synth', type: 'sine', attack: 0.04, release: 0.25, delay: 0.1, reverb: 0.25 },
      volumes: { drums: -5, bass: -8, chords: -13, melody: -16 },
    },

    tagWords: ['boom bap', 'boombap', '90s', 'golden era', 'sample', 'break', 'jazz', 'gritty', 'underground', 'old school'],
  },
  /* ------------------------------------------------------------------ */
  /*  Newer genres — reference bands: Bring Me The Horizon, Bad Omens,  */
  /*  IAMX. They use MODERN_ARRANGEMENT (pre-chorus + breakdown).       */
  /* ------------------------------------------------------------------ */
  Metalcore: {
    description: 'Early BMTH / Bad Omens heaviness. Double kick, half-time choruses, chug breakdowns, power chords.',
    bpm: { min: 120, max: 180, default: 150 },
    swing: 0,
    humanizeMs: 3,
    laidBackMs: 0,
    keys: ['C', 'Db', 'D', 'B', 'E', 'A'],        // drop-tuning friendly
    scale: 'minor',
    melodyScale: 'minor',
    barsPerChord: 1,
    arrangement: MODERN_ARRANGEMENT,

    progressions: {
      main: [
        { mood: 'dark',    chords: [[0, '5'], [1, '5'], [0, '5'], [8, '5']] },        // phrygian ♭II chug
        { mood: 'neutral', chords: [[0, '5'], [8, '5'], [3, '5'], [10, '5']] },       // i–VI–III–VII power
        { mood: 'bright',  chords: [[8, 'maj'], [3, 'maj'], [10, 'maj'], [0, 'min']] }, // anthemic chorus
        { mood: 'neutral', chords: [[0, 'min'], [10, 'maj'], [8, 'maj'], [7, '5']] },
      ],
      bridge: [
        { mood: 'neutral', chords: [[5, 'min'], [8, 'maj'], [10, 'maj'], [7, '5']] },
        { mood: 'dark',    chords: [[0, '5'], [6, '5'], [5, '5'], [1, '5']] },        // tritone tension
      ],
    },

    chords: {
      voicing: { low: 40, high: 64 },              // guitar register
      rhythms: [[[0, 16]], [[0, 8], [8, 8]], [[0, 6], [6, 4], [10, 6]]],
      strumMs: 0,
      velocity: 0.7,
      text: 'distorted power-chord synth (guitar stand-in)',
    },

    drums: {
      kit: 'Metal Kit (double kick + china)',
      full: [
        { kick: 'XxxxXxxxXxxxXxxx', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.', openHat: 'X...............' },  // double kick
        { kick: 'X.x.X.x.X.x.X.x.', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.', openHat: 'X.......X.......' },
        { kick: 'X.....x.X.x.....', snare: '........X.......', hat: 'x...x...x...x...', openHat: 'X...X...X...X...' },  // half-time
      ],
      simple: [
        { kick: 'X.x...x.X.x...x.', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.', openHat: '................' },
      ],
      breakdown: { style: 'heavy', kick: 'X.XX..X.X.XX..X.', snare: '........X.......', openHat: 'X...X...X...X...' },
      hatRolls: null,
      fill: 'snare16',
      velocityScale: 1,
      text: 'double kick, half-time choruses, chug breakdowns',
    },

    bass: {
      style: 'kickLocked',
      breakdownStyle: 'chug',   // 1/16 chugs with the kick in breakdowns
      low: 28,                  // E1
      text: 'distorted bass locked to the kick',
    },

    melody: {
      range: { low: 64, high: 84 },
      grid: 2,
      density: 0.35,
      maxDur: 6,
      motifBars: 2,
      text: 'atmospheric lead',
    },

    sound: {
      kick:  { pitchDecay: 0.01, octaves: 4, decay: 0.16, volume: -1 },
      snare: { noise: 'white', decay: 0.2, filterType: 'bandpass', filterFreq: 1800, volume: -5 },
      hat:   { decay: 0.05, openDecay: 0.7, filterFreq: 5000, volume: -17 },   // open hat = trashy china
      drumBus: { lowpass: 20000, filteredFreq: 900, drive: 0.3 },
      bass:  { type: 'sawtooth', attack: 0.003, decay: 0.2, sustain: 0.6, release: 0.08, filterFreq: 900, drive: 0.5 },
      chords: { engine: 'synth', type: 'fatsawtooth', attack: 0.005, release: 0.25, filterFreq: 3500, reverb: 0.12, chorus: false, drive: 0.75 },
      melody: { engine: 'synth', type: 'sawtooth', attack: 0.02, release: 0.4, delay: 0.25, reverb: 0.35 },
      volumes: { drums: -4, bass: -8, chords: -14, melody: -18 },
    },

    tagWords: ['metalcore', 'metal', 'heavy', 'breakdown', 'djent', 'chug', 'scream', 'deathcore', 'bmth', 'bring me the horizon'],
  },

  'Alt Metal': {
    description: 'Bad Omens / later BMTH groove. Syncopated nu-metal kick, big backbeat, chunky riffs.',
    bpm: { min: 85, max: 135, default: 105 },
    swing: 0.05,
    humanizeMs: 5,
    laidBackMs: 2,
    keys: ['C', 'Db', 'D', 'B', 'E'],
    scale: 'minor',
    melodyScale: 'minor',
    barsPerChord: 1,
    arrangement: MODERN_ARRANGEMENT,

    progressions: {
      main: [
        { mood: 'neutral', chords: [[0, '5'], [3, '5'], [5, '5'], [3, '5']] },
        { mood: 'dark',    chords: [[0, 'min'], [1, 'maj'], [0, 'min'], [10, 'maj']] },
        { mood: 'bright',  chords: [[8, 'maj'], [10, 'maj'], [0, 'min'], [0, 'min']] },
      ],
      bridge: [
        { mood: 'neutral', chords: [[5, '5'], [8, '5'], [10, '5'], [7, '5']] },
        { mood: 'dark',    chords: [[3, 'maj'], [1, 'maj'], [0, 'min'], [7, 'sus4']] },
      ],
    },

    chords: {
      voicing: { low: 40, high: 64 },
      rhythms: [[[0, 16]], [[0, 6], [6, 10]]],
      strumMs: 0,
      velocity: 0.7,
      text: 'chunky distorted riff chords',
    },

    drums: {
      kit: 'Alt Metal Kit',
      full: [
        { kick: 'X..x..x.X..x....', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.', openHat: '..............x.' },
        { kick: 'X.x...x.X..x..x.', snare: '....X.......X..o', hat: 'x.x.x.x.x.x.x.x.', openHat: 'X...............' },
      ],
      simple: [
        { kick: 'X.....x.X.......', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.', openHat: '................' },
      ],
      breakdown: { style: 'heavy', kick: 'X..X..X.X..X..X.', snare: '........X.......', openHat: 'X...X...X...X...' },
      hatRolls: null,
      fill: 'snare16',
      velocityScale: 1,
      text: 'syncopated groove kick, big backbeat',
    },

    bass: {
      style: 'kickLocked',
      breakdownStyle: 'chug',
      low: 28,
      text: 'gritty bass following the kick',
    },

    melody: {
      range: { low: 64, high: 84 },
      grid: 2,
      density: 0.4,
      maxDur: 6,
      motifBars: 2,
      text: 'moody lead line',
    },

    sound: {
      kick:  { pitchDecay: 0.015, octaves: 4, decay: 0.22, volume: -1 },
      snare: { noise: 'white', decay: 0.22, filterType: 'bandpass', filterFreq: 1600, volume: -5 },
      hat:   { decay: 0.05, openDecay: 0.5, filterFreq: 6000, volume: -18 },
      drumBus: { lowpass: 20000, filteredFreq: 800, drive: 0.25 },
      bass:  { type: 'sawtooth', attack: 0.004, decay: 0.25, sustain: 0.6, release: 0.1, filterFreq: 800, drive: 0.45 },
      chords: { engine: 'synth', type: 'fatsawtooth', attack: 0.005, release: 0.3, filterFreq: 3000, reverb: 0.15, chorus: false, drive: 0.6 },
      melody: { engine: 'synth', type: 'triangle', attack: 0.02, release: 0.5, delay: 0.3, reverb: 0.4 },
      volumes: { drums: -4, bass: -8, chords: -14, melody: -17 },
    },

    tagWords: ['alt metal', 'alternative metal', 'nu metal', 'nu-metal', 'groove', 'riff', 'bad omens', 'amo', 'grunge'],
  },

  Electronicore: {
    description: 'BMTH Post Human / Bad Omens electronic side. Metal kick + 808 + trap hats, half-time drops.',
    bpm: { min: 130, max: 170, default: 150 },
    swing: 0,
    humanizeMs: 2,
    laidBackMs: 0,
    keys: ['C', 'Db', 'D', 'F', 'G', 'A'],
    scale: 'harmonicMinor',
    melodyScale: 'harmonicMinor',
    barsPerChord: 1,
    arrangement: MODERN_ARRANGEMENT,

    progressions: {
      main: [
        { mood: 'neutral', chords: [[0, 'min'], [8, 'maj'], [3, 'maj'], [10, 'maj']] },
        { mood: 'dark',    chords: [[0, '5'], [8, '5'], [5, '5'], [7, '5']] },
        { mood: 'bright',  chords: [[8, 'maj'], [10, 'maj'], [3, 'maj'], [0, 'min']] },
      ],
      bridge: [
        { mood: 'neutral', chords: [[5, 'min'], [1, 'maj'], [0, 'min'], [7, 'maj']] },
        { mood: 'dark',    chords: [[0, 'min'], [1, 'maj'], [8, 'maj'], [7, 'maj']] },
      ],
    },

    chords: {
      voicing: { low: 45, high: 69 },
      rhythms: [[[0, 16]], [[0, 8], [8, 8]]],
      strumMs: 0,
      velocity: 0.6,
      text: 'distorted supersaw stacks',
    },

    drums: {
      kit: 'Metal kick + 808 + trap hats',
      full: [
        { kick: 'X.....x...x.....', snare: '........X.......', hat: 'x.x.x.x.x.x.x.x.', openHat: 'X...............' },
        { kick: 'X.x...x...x..x..', snare: '........X.......', hat: 'x.x.x.x.x.x.x.x.', openHat: '..............x.' },
      ],
      simple: [
        { kick: 'X.........x.....', snare: '........X.......', hat: 'x...x...x...x...', openHat: '................' },
      ],
      breakdown: { style: 'heavy', kick: 'X.XX..X.X.XX..X.', snare: '........X.......', openHat: 'X...X...X...X...' },
      hatRolls: { chancePerBeat: 0.2, divisions: [2, 2, 3], ramp: true },
      fill: 'snare32',
      velocityScale: 1,
      text: 'half-time trap hats with rolls, heavy drops',
    },

    bass: {
      style: 'slide808',
      breakdownStyle: 'chug',
      low: 26,
      slideChance: 0.3,
      text: 'distorted 808 with slides, chugs in breakdowns',
    },

    melody: {
      range: { low: 70, high: 90 },
      grid: 1,
      density: 0.3,
      maxDur: 3,
      motifBars: 1,
      text: 'glitchy bell / pluck hook',
    },

    sound: {
      kick:  { pitchDecay: 0.012, octaves: 5, decay: 0.2, volume: -2 },
      snare: { noise: 'white', decay: 0.18, filterType: 'highpass', filterFreq: 1300, volume: -6 },
      hat:   { decay: 0.025, openDecay: 0.6, filterFreq: 7000, volume: -18 },
      drumBus: { lowpass: 20000, filteredFreq: 700, drive: 0.2 },
      bass:  { type: 'sine', attack: 0.004, decay: 1.0, sustain: 0.6, release: 0.25, filterFreq: 1000, drive: 0.5 },
      chords: { engine: 'synth', type: 'fatsawtooth', attack: 0.01, release: 0.4, filterFreq: 4000, reverb: 0.25, chorus: true, drive: 0.5 },
      melody: { engine: 'fm', harmonicity: 5.1, modulationIndex: 8, attack: 0.002, release: 0.4, delay: 0.2, reverb: 0.3 },
      volumes: { drums: -4, bass: -6, chords: -16, melody: -15 },
    },

    tagWords: ['electronicore', 'edm', 'drop', 'post human', 'trap metal', 'dubstep', 'glitch', 'hyperpop'],
  },

  Industrial: {
    description: 'IAMX / Bad Omens electronic darkness. Mechanical 4/4, 16th hats, distorted synth bass.',
    bpm: { min: 95, max: 130, default: 116 },
    swing: 0,
    humanizeMs: 0,
    laidBackMs: 0,
    keys: ['C', 'D', 'E', 'F', 'A'],
    scale: 'phrygian',
    melodyScale: 'phrygian',
    barsPerChord: 1,
    arrangement: MODERN_ARRANGEMENT,

    progressions: {
      main: [
        { mood: 'dark',    chords: [[0, 'min'], [1, 'maj'], [0, 'min'], [1, 'maj']] },
        { mood: 'neutral', chords: [[0, 'min'], [8, 'maj'], [10, 'maj'], [0, 'min']] },
        { mood: 'bright',  chords: [[0, 'min7'], [5, 'min'], [8, 'maj7'], [7, 'sus4']] },
      ],
      bridge: [
        { mood: 'neutral', chords: [[5, 'min'], [3, 'maj'], [1, 'maj'], [7, 'sus4']] },
        { mood: 'dark',    chords: [[0, '5'], [1, '5'], [6, '5'], [5, '5']] },
      ],
    },

    chords: {
      voicing: { low: 50, high: 74 },
      rhythms: [[[0, 16]], [[0, 8], [8, 8]]],
      strumMs: 0,
      velocity: 0.5,
      text: 'cold, slightly distorted pad',
    },

    drums: {
      kit: 'Industrial Machine (gated + driven)',
      full: [
        { kick: 'X...X...X...X...', snare: '....X.......X...', hat: 'xoxoxoxoxoxoxoxo', openHat: '..............x.' },
        { kick: 'X..xX...X..xX...', snare: '....X.......X..o', hat: 'xoxoxoxoxoxoxoxo', openHat: '................' },
      ],
      simple: [
        { kick: 'X...X...X...X...', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.', openHat: '................' },
      ],
      hatRolls: null,
      fill: 'snare16',
      velocityScale: 1,
      text: 'four-on-the-floor machine, 16th hats',
    },

    bass: {
      style: 'driving16',       // 1/16 root pulse with octave accents
      low: 33,
      text: 'pulsing distorted synth bass',
    },

    melody: {
      range: { low: 64, high: 86 },
      grid: 2,
      density: 0.4,
      maxDur: 4,
      motifBars: 2,
      text: 'sharp square lead with echo',
    },

    sound: {
      kick:  { pitchDecay: 0.03, octaves: 5, decay: 0.3, volume: -2 },
      snare: { noise: 'white', decay: 0.26, filterType: 'bandpass', filterFreq: 2000, volume: -6 },
      hat:   { decay: 0.03, openDecay: 0.25, filterFreq: 8000, volume: -19 },
      drumBus: { lowpass: 20000, filteredFreq: 700, drive: 0.45 },
      bass:  { type: 'sawtooth', attack: 0.003, decay: 0.12, sustain: 0.4, release: 0.05, filterFreq: 1100, drive: 0.4 },
      chords: { engine: 'synth', type: 'sawtooth', attack: 0.3, release: 1.2, filterFreq: 2000, reverb: 0.3, chorus: true, drive: 0.25 },
      melody: { engine: 'synth', type: 'square', attack: 0.005, release: 0.25, delay: 0.3, reverb: 0.3 },
      volumes: { drums: -5, bass: -8, chords: -17, melody: -18 },
    },

    tagWords: ['industrial', 'iamx', 'nin', 'nine inch nails', 'mechanical', 'ebm', 'electro', 'cyber', 'distorted'],
  },

  Darkwave: {
    description: 'IAMX-style dark synth-pop. Cold drum machine, 8th-note saw bass, lush minor pads.',
    bpm: { min: 95, max: 125, default: 108 },
    swing: 0,
    humanizeMs: 0,
    laidBackMs: 0,
    keys: ['C', 'D', 'E', 'G', 'A', 'B'],
    scale: 'minor',
    melodyScale: 'minor',
    barsPerChord: 1,
    arrangement: MODERN_ARRANGEMENT,

    progressions: {
      main: [
        { mood: 'neutral', chords: [[0, 'min'], [8, 'maj'], [10, 'maj'], [0, 'min']] },
        { mood: 'dark',    chords: [[0, 'min'], [3, 'maj'], [10, 'maj'], [5, 'min']] },
        { mood: 'bright',  chords: [[0, 'madd9'], [8, 'add9'], [3, 'maj'], [10, 'maj']] },
      ],
      bridge: [
        { mood: 'neutral', chords: [[5, 'min'], [8, 'maj'], [3, 'maj'], [7, 'sus4']] },
        { mood: 'dark',    chords: [[8, 'maj'], [7, 'min'], [5, 'min'], [7, 'maj']] },
      ],
    },

    chords: {
      voicing: { low: 55, high: 79 },
      rhythms: [[[0, 16]]],
      strumMs: 0,
      velocity: 0.45,
      text: 'lush minor pads with chorus',
    },

    drums: {
      kit: 'Cold Drum Machine',
      full: [
        { kick: 'X.......X.x.....', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.', openHat: '................' },
        { kick: 'X...X...X...X...', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.', openHat: '..x...x...x...x.' },
      ],
      simple: [
        { kick: 'X.......X.......', snare: '....X.......X...', hat: 'x...x...x...x...', openHat: '................' },
      ],
      hatRolls: null,
      fill: 'snare16',
      velocityScale: 0.95,
      text: 'cold machine beat, snare on 2 & 4',
    },

    bass: {
      style: 'driving8',
      low: 33,
      text: 'driving 1/8th-note saw bass',
    },

    melody: {
      range: { low: 67, high: 86 },
      grid: 2,
      density: 0.45,
      maxDur: 8,
      motifBars: 2,
      text: 'melancholic lead with long echo',
    },

    sound: {
      kick:  { pitchDecay: 0.04, octaves: 5, decay: 0.35, volume: -3 },
      snare: { noise: 'white', decay: 0.3, filterType: 'bandpass', filterFreq: 2100, volume: -7 },
      hat:   { decay: 0.03, openDecay: 0.18, filterFreq: 9000, volume: -21 },
      drumBus: { lowpass: 16000, filteredFreq: 800, drive: 0 },
      bass:  { type: 'sawtooth', attack: 0.005, decay: 0.15, sustain: 0.5, release: 0.08, filterFreq: 650 },
      chords: { engine: 'synth', type: 'fatsawtooth', attack: 0.6, release: 1.8, filterFreq: 2000, reverb: 0.45, chorus: true },
      melody: { engine: 'synth', type: 'square', attack: 0.01, release: 0.4, delay: 0.35, reverb: 0.4 },
      volumes: { drums: -6, bass: -9, chords: -17, melody: -18 },
    },

    tagWords: ['darkwave', 'dark wave', 'coldwave', 'synthpop', 'synth-pop', 'post-punk', 'goth', 'new wave', 'melancholic'],
  },
};

/**
 * Tags that change how a beat is generated (any genre).
 * density  → multiplies note/hit probability (melody, rolls, ghosts)
 * mood     → which progressions are preferred
 * swingAdd → extra swing on top of the genre's
 */
export const TagModifiers = {
  sparse:     { density: 0.7 }, minimal: { density: 0.65 }, calm: { density: 0.75 }, ambient: { density: 0.6 },
  busy:       { density: 1.3 }, energetic: { density: 1.25 }, hype: { density: 1.3 }, aggressive: { density: 1.25 },
  dark:       { mood: 'dark' }, sad: { mood: 'dark' }, moody: { mood: 'dark' }, menacing: { mood: 'dark' },
  happy:      { mood: 'bright' }, bright: { mood: 'bright' }, uplifting: { mood: 'bright' }, dreamy: { mood: 'bright' },
  dusty:      { swingAdd: 0.05 }, vinyl: { swingAdd: 0.04 }, drunk: { swingAdd: 0.1 },
};
