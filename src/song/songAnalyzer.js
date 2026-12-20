/* ==========================================================================
   songAnalyzer.js — read a beatless song (vocals, guitar, bass, synths in
   ONE file) and turn it into a beat suggestion.

   Pure maths, instant (< 1 s): it works on data the background worker has
   already produced for the file:
     det    — onset curve (odf), low-band onset curve (lowFlux), loudness
     onsets — picked onsets
     pitch  — chroma + bass chroma per ~46 ms frame
   so the UI can re-run it whenever you change the BPM, move bar 1 or edit
   the sections.

   Steps
   1. Tempo   — your BPM if you typed one, else an estimate from the
                onset curve's autocorrelation (with half/double options).
   2. Grid    — where the beats sit (phase), then which beat is beat 1 of
                the bar (bass hits + chord changes land on bar starts).
   3. Feel    — swing, push/lay-back, 8th or 16th subdivision.
   4. Harmony — chord per bar (bass decides the root), key.
   5. Form    — automatic sections from chord/energy changes; repeated,
                loudest part = chorus. You can correct them afterwards.
   6. Groove  — where the low end hits inside the bar, per section type,
                so the kick can lock to your bass.
   7. Genres  — how well each of the four genres fits (tempo, swing, chords).
   ========================================================================== */
import { NOTE_NAMES } from '../audio/theory.js';
import { GenreRules, GENRES } from '../audio/genreRules.js';
import { detectKey, scaleOf, chordFromChroma } from '../vocal/keyChords.js';

/* ------------------------------------------------------------------------ */
/*  helpers                                                                 */
/* ------------------------------------------------------------------------ */
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const cos = (a, b) => {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
};

/** Value of a frame curve at time t (seconds), max over ±1 frame. */
function curveAt(curve, det, t) {
  const f = Math.round((t - (det.latencySec || 0)) / det.hopSec);
  if (f < 0 || f >= curve.length) return 0;
  return Math.max(curve[f], curve[Math.max(0, f - 1)], curve[Math.min(curve.length - 1, f + 1)]);
}

/** Mean of a 12-bin pitch curve between two times. */
function chromaBetween(arr, pitch, a, b) {
  const f0 = Math.max(0, Math.floor(a / pitch.hopSec));
  const f1 = Math.min(pitch.frames, Math.ceil(b / pitch.hopSec));
  const out = new Array(12).fill(0);
  for (let f = f0; f < f1; f++) for (let p = 0; p < 12; p++) out[p] += arr[f * 12 + p];
  const n = Math.max(1, f1 - f0);
  return out.map((x) => x / n);
}

/* ------------------------------------------------------------------------ */
/*  1. Tempo                                                                */
/* ------------------------------------------------------------------------ */

/** Estimate BPM from the onset curve. Folded into 70–160 (where all four genres live). */
export function estimateTempo(det) {
  const { odf, hopSec } = det;
  const n = odf.length;
  const m = mean(Array.from(odf));
  const x = Float32Array.from(odf, (v) => v - m);
  const maxLag = Math.min(n - 1, Math.round(2.0 / hopSec));
  const acf = new Float32Array(maxLag + 2);
  let e0 = 0;
  for (let i = 0; i < n; i++) e0 += x[i] * x[i];
  for (let lag = Math.round(0.25 / hopSec); lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += x[i] * x[i + lag];
    acf[lag] = e0 ? s / e0 : 0;
  }
  const at = (lag) => {           // interpolated
    const i = Math.floor(lag);
    if (i + 1 >= acf.length) return 0;
    return acf[i] + (acf[i + 1] - acf[i]) * (lag - i);
  };
  // comb: a real beat period also repeats at 2×, 3×, 4× its lag
  let best = { bpm: 100, score: -Infinity };
  for (let bpm = 60; bpm <= 180; bpm += 0.25) {
    const lag = 60 / bpm / hopSec;
    const s = at(lag) + 0.6 * at(2 * lag) + 0.4 * at(3 * lag) + 0.4 * at(4 * lag);
    if (s > best.score) best = { bpm, score: s };
  }
  let bpm = best.bpm;
  while (bpm < 70) bpm *= 2;
  while (bpm > 160) bpm /= 2;
  return bpm;
}

/* ------------------------------------------------------------------------ */
/*  2. Beat grid + bar 1                                                    */
/* ------------------------------------------------------------------------ */

/** Best beat phase (0..P) for a beat period P: onsets + low hits land on beats. */
function bestPhase(det, P, duration, from = 0, to = duration) {
  let best = { phase: 0, score: -Infinity };
  for (let ph = 0; ph < P; ph += 0.004) {
    let s = 0, k = 0;
    for (let t = ph + Math.ceil((from - ph) / P) * P; t < to; t += P) {
      s += curveAt(det.odf, det, t) + 0.6 * curveAt(det.lowFlux, det, t);
      k++;
    }
    if (k && s / k > best.score) best = { phase: ph, score: s / k };
  }
  return best;
}

/** Refine BPM around a guess by how well the beat grid lines up with the onsets. */
function refineTempo(det, bpm, duration) {
  let best = { bpm, score: -Infinity, phase: 0 };
  for (let b = bpm * 0.98; b <= bpm * 1.02; b += bpm * 0.002) {
    const r = bestPhase(det, 60 / b, duration);
    if (r.score > best.score) best = { bpm: b, score: r.score, phase: r.phase };
  }
  return best;
}

/** Which of the 4 beats is beat 1: bass hits + chord changes happen on bar starts. */
function findDownbeat(det, pitch, phase, P, duration) {
  const scores = [];
  for (let j = 0; j < 4; j++) {
    let low = 0, nov = 0, k = 0;
    for (let t = phase + j * P; t < duration - P; t += 4 * P) {
      low += curveAt(det.lowFlux, det, t);
      if (pitch && t - P >= 0) {
        const a = chromaBetween(pitch.chroma, pitch, t - P, t);
        const b = chromaBetween(pitch.chroma, pitch, t, t + P);
        nov += 1 - cos(a, b);
      }
      k++;
    }
    scores.push({ j, low: k ? low / k : 0, nov: k ? nov / k : 0 });
  }
  const maxLow = Math.max(...scores.map((s) => s.low), 1e-9);
  const maxNov = Math.max(...scores.map((s) => s.nov), 1e-9);
  scores.forEach((s) => { s.score = 0.6 * (s.low / maxLow) + 1.0 * (s.nov / maxNov); });
  scores.sort((a, b) => b.score - a.score);
  const margin = scores[0].score - scores[1].score;
  return { j: scores[0].j, confidence: clamp(margin / 0.4, 0, 1) };
}

/**
 * Check your BPM against the parts: the tempo the onsets actually sit at,
 * for the whole song and for each half (to spot speeding up / slowing down).
 */
function checkTempo(det, bpm, duration) {
  const fit = (from, to) => {
    let best = { bpm, score: -Infinity };
    for (let b = bpm * 0.97; b <= bpm * 1.03; b += bpm * 0.001) {
      const r = bestPhase(det, 60 / b, duration, from, to);
      if (r.score > best.score) best = { bpm: b, score: r.score };
    }
    return best.bpm;
  };
  const whole = fit(0, duration);
  const first = fit(0, duration / 2);
  const second = fit(duration / 2, duration);
  return {
    partsBpm: r1(whole),
    matchesYours: Math.abs(whole - bpm) < 0.35,
    firstHalfBpm: r1(first), secondHalfBpm: r1(second),
    tempoChanges: Math.abs(second - first) > 0.8,
  };
}

/* ------------------------------------------------------------------------ */
/*  Main                                                                    */
/* ------------------------------------------------------------------------ */

/**
 * @param {object} a
 * @param {number} a.duration
 * @param {object} a.det         onset curves from the worker (odf, lowFlux, rmsDb, hopSec, latencySec)
 * @param {object[]} a.onsets
 * @param {object} a.pitch       pitch frames (chroma, bassChroma, hopSec, frames)
 * @param {number|null} [a.bpm]  your BPM (optional)
 * @param {number} [a.bpmFactor] 0.5 / 1 / 2 — the half/double switch for an estimated BPM
 * @param {number|null} [a.bar1] your bar-1 time in seconds (optional override)
 * @param {{type:string,start:number,end:number}[]|null} [a.sections] your edited sections (optional)
 * @returns {SongAnalysis}
 */
export function analyzeSong({ duration, det, onsets, pitch, bpm = null, bpmFactor = 1, bar1 = null, sections = null }) {
  /* ---- 1. tempo + 2. grid ---- */
  const bpmSource = bpm ? 'yours' : 'estimated';
  let grid;
  if (bpm) {
    const P = 60 / bpm;
    grid = { bpm, ...bestPhase(det, P, duration) };
  } else {
    const est = estimateTempo(det) * bpmFactor;
    grid = refineTempo(det, est, duration);
  }
  const usedBpm = grid.bpm;
  const P = 60 / usedBpm;
  const barSec = 4 * P;

  let bar1Time;
  let downbeatConfidence = 1;
  if (bar1 != null) {
    bar1Time = bar1;
  } else {
    const db = findDownbeat(det, pitch, grid.phase, P, duration);
    downbeatConfidence = db.confidence;
    bar1Time = grid.phase + db.j * P;
    while (bar1Time - barSec >= -0.05) bar1Time -= barSec; // earliest bar start in the file
    if (bar1Time < -0.05) bar1Time += barSec;
  }

  // Bars from bar 1 to the end (a last partial bar counts if it's over half full)
  const bars = [];
  for (let t = bar1Time, i = 0; t + barSec * 0.5 < duration; t += barSec, i++) {
    bars.push({ index: i, start: r3(t), end: r3(Math.min(duration, t + barSec)) });
  }

  const drift = bpm ? checkTempo(det, bpm, duration) : null;

  /* ---- 3. feel ---- */
  const us = onsets.map((o) => ({ u: (((o.time - bar1Time) / P) % 1 + 1) % 1, o }));
  const offbeats = us.filter((x) => x.u > 0.42 && x.u < 0.72).map((x) => x.u);
  const swing = offbeats.length >= 8 ? clamp((median(offbeats) - 0.5) * 6, 0, 0.85) : 0;
  const onbeat = us.filter((x) => x.u < 0.12 || x.u > 0.88).map((x) => (x.u > 0.5 ? x.u - 1 : x.u) * P * 1000);
  const pushMs = onbeat.length >= 8 ? Math.round(median(onbeat)) : 0;    // − = ahead of the beat
  const near = (u, c, w) => Math.abs(u - c) < w;
  const sixteenths = us.filter((x) => near(x.u, 0.25, 0.06) || near(x.u, 0.75, 0.06)).length;
  const eighths = us.filter((x) => near(x.u, 0.5, 0.08)).length;
  const triplets = us.filter((x) => near(x.u, 1 / 3, 0.05) || near(x.u, 2 / 3, 0.05)).length;
  const hatGrid = sixteenths > 0.5 * Math.max(1, eighths) ? 16 : 8;
  const tripletShare = r2(triplets / Math.max(1, us.length));

  /* ---- 4. harmony: loudness + chroma per bar ---- */
  let peakDb = -120;
  for (let f = 0; f < det.rmsDb.length; f++) if (det.rmsDb[f] > peakDb) peakDb = det.rmsDb[f];
  bars.forEach((b) => {
    const f0 = Math.max(0, Math.floor(b.start / det.hopSec)), f1 = Math.min(det.rmsDb.length, Math.ceil(b.end / det.hopSec));
    let s = 0; for (let f = f0; f < f1; f++) s += Math.pow(10, det.rmsDb[f] / 20);
    b.loudDb = 20 * Math.log10(s / Math.max(1, f1 - f0) + 1e-9);
    b.chroma = chromaBetween(pitch.chroma, pitch, b.start, b.end);
    b.bass = chromaBetween(pitch.bassChroma, pitch, b.start, b.end);
    // where the low end hits inside this bar, per 1/16 step (swing-aware)
    b.lowSteps = Array.from({ length: 16 }, (_, s16) => {
      const beat = Math.floor(s16 / 4), p = s16 % 4;
      const s8 = 2 + swing * (2 / 3);
      const wp = p <= 2 ? (p * s8) / 2 : s8 + ((p - 2) * (4 - s8)) / 2;
      return curveAt(det.lowFlux, det, b.start + (beat * 4 + wp) * (P / 4));
    });
  });
  const dbs = bars.map((b) => b.loudDb).sort((x, y) => x - y);
  const lo = dbs[Math.floor(dbs.length * 0.1)] ?? -60, hi = dbs[Math.floor(dbs.length * 0.95)] ?? 0;
  bars.forEach((b) => { b.energy = r2(clamp((b.loudDb - lo) / Math.max(3, hi - lo), 0, 1)); });

  // key from the whole song (chroma, bass counts double), then chords per bar
  const prof = new Array(12).fill(0);
  bars.forEach((b) => { const bs = b.bass.reduce((a, x) => a + x, 0) || 1; for (let p = 0; p < 12; p++) prof[p] += b.chroma[p] + 0.5 * (b.bass[p] / bs); });
  let key = detectKey(prof);
  const chordsFor = (k) => {
    let prev = null;
    return bars.map((b) => { const c = chordFromChroma(k, b.chroma, b.bass) ?? prev; prev = c; return c; });
  };
  let chords = chordsFor(key);
  // relative major/minor: which tonic chord does the song lean on (first/last bars count more)?
  const relPc = key.mode === 'major' ? (key.tonicPc + 9) % 12 : (key.tonicPc + 3) % 12;
  const relMode = key.mode === 'major' ? 'minor' : 'major';
  const vote = (pc, mode) => chords.reduce((s, c, i) => s + (c && c.rootPc === pc && (mode === 'major') === !c.shape.startsWith('min')
    ? (i < 2 || i >= chords.length - 2 ? 2 : 1) : 0), 0);
  if (vote(relPc, relMode) > vote(key.tonicPc, key.mode)) {
    key = { ...key, tonicPc: relPc, mode: relMode, name: `${NOTE_NAMES[relPc]} ${relMode}`, relative: key.name };
    chords = chordsFor(key);
  } else {
    key.relative = `${NOTE_NAMES[relPc]} ${relMode}`;
  }
  bars.forEach((b, i) => { b.chord = chords[i] ? { name: chords[i].name, roman: chords[i].roman, rootPc: chords[i].rootPc, shape: chords[i].shape } : null; });

  /* ---- 5. form: your sections, or detected ones ---- */
  const detected = detectSections(bars);
  // your sections (an empty list = you cleared them: the whole song is one verse until you draw some)
  const form = sections
    ? (sections.length ? sectionsFromRegions(sections, bars, bar1Time, barSec) : [{ type: 'verse', startBar: 0, bars: bars.length }])
    : detected;
  form.forEach((sec) => {
    const bb = bars.slice(sec.startBar, sec.startBar + sec.bars);
    sec.energy = r2(mean(bb.map((b) => b.energy)));
    const names = bb.map((b) => b.chord?.name ?? '—');
    sec.progressionText = names.filter((n, i) => n !== '—' && n !== names[i - 1]).slice(0, 8).join(' – ') || '—';
  });

  /* ---- 6. groove: kick steps per section type, from where the low end hits ---- */
  const grooves = {};
  for (const type of new Set(form.map((s) => s.type))) {
    const bb = form.filter((s) => s.type === type).flatMap((s) => bars.slice(s.startBar, s.startBar + s.bars));
    const prof16 = Array.from({ length: 16 }, (_, s16) => mean(bb.map((b) => b.lowSteps[s16])));
    grooves[type] = kickFromProfile(prof16);
  }

  /* ---- 7. genre fit ---- */
  const seventhShare = mean(bars.filter((b) => b.chord).map((b) => (b.chord.shape.length > 3 ? 1 : 0)));
  const genreRanking = rankGenres({ bpm: usedBpm, swing, seventhShare, minor: key.mode === 'minor' });

  // how sure we are about the grid: on-beat onset strength vs. average
  const gridConfidence = clamp((grid.score / (mean(Array.from(det.odf)) * 1.6 + 1e-9) - 1) / 1.5, 0, 1);

  return {
    duration,
    bpm: r2(usedBpm), bpmSource, beatSec: r3(P), barSec: r3(barSec),
    bar1: r3(bar1Time), bar1Source: bar1 != null ? 'yours' : 'detected',
    gridConfidence: r2(gridConfidence), downbeatConfidence: r2(downbeatConfidence),
    drift,
    swing: r2(swing), pushMs, hatGrid, tripletShare,
    key: { ...key }, scale: scaleOf(key),
    bars: bars.map(({ lowSteps, chroma, bass, loudDb, ...rest }) => rest),
    sections: form,
    detectedSections: detected,
    grooves,
    seventhShare: r2(seventhShare),
    genreRanking,
  };
}

/* ------------------------------------------------------------------------ */
/*  5. Section detection                                                    */
/* ------------------------------------------------------------------------ */

/**
 * Songs repeat in 4-bar phrases, and verse/chorus often share the same
 * chords in a different ORDER — so phrases are compared as whole sequences
 * (bar 1 chroma, bar 2 chroma, …), not as a bag of chords.
 * 1. cut the song into 4-bar phrases from bar 1
 * 2. phrases with the same chord sequence + similar loudness get one label
 * 3. neighbouring phrases with the same label merge into a section
 * 4. the repeated, loudest label = chorus; a quiet first/last section =
 *    intro/outro; a one-off section after the first chorus = bridge;
 *    everything else = verse.
 */
export function detectSections(bars) {
  const n = bars.length;
  if (n < 6) return [{ type: 'verse', startBar: 0, bars: n }];
  const norm = (v) => { const s = v.reduce((a, x) => a + x, 0) || 1; return v.map((x) => x / s); };
  const barVec = bars.map((b) => [...norm(b.chroma), ...norm(b.bass).map((x) => 0.6 * x)]);

  // 1. phrases (a short tail joins the last phrase)
  const phrases = [];
  for (let i = 0; i < n; i += 4) phrases.push({ startBar: i, bars: Math.min(4, n - i) });
  if (phrases.length > 1 && phrases[phrases.length - 1].bars < 3) {
    const tail = phrases.pop(); phrases[phrases.length - 1].bars += tail.bars;
  }
  phrases.forEach((ph) => {
    ph.vec = [];
    for (let k = 0; k < 4; k++) ph.vec.push(...barVec[Math.min(n - 1, ph.startBar + k)]);
    ph.energy = mean(bars.slice(ph.startBar, ph.startBar + ph.bars).map((b) => b.energy));
  });

  // 2. label phrases by sequence similarity
  const labels = [];
  phrases.forEach((ph) => {
    const l = labels.find((L) => cos(L.vec, ph.vec) > 0.85 && Math.abs(L.energy - ph.energy) < 0.25);
    if (l) { l.members.push(ph); ph.label = l; } else { const nl = { vec: ph.vec, energy: ph.energy, members: [ph] }; labels.push(nl); ph.label = nl; }
  });

  // 3. merge neighbours with the same label
  const segs = [];
  phrases.forEach((ph) => {
    const last = segs[segs.length - 1];
    if (last && last.label === ph.label) last.bars += ph.bars;
    else segs.push({ startBar: ph.startBar, bars: ph.bars, label: ph.label });
  });
  segs.forEach((sg) => { sg.energy = mean(bars.slice(sg.startBar, sg.startBar + sg.bars).map((b) => b.energy)); });
  labels.forEach((L) => { L.segs = segs.filter((sg) => sg.label === L); L.energy = mean(L.segs.map((x) => x.energy)); });

  // 4. name them
  const repeated = labels.filter((L) => L.segs.length >= 2);
  const chorus = (repeated.length ? repeated : labels.filter((L) => L.segs[0] !== segs[0]))
    .sort((a, b) => b.energy - a.energy)[0] ?? null;
  const medE = median(segs.map((x) => x.energy));
  const firstChorus = segs.findIndex((x) => x.label === chorus);
  const chorusE = chorus ? chorus.energy : Math.max(...segs.map((x) => x.energy));
  segs.forEach((sg, i) => {
    const quiet = sg.energy < medE * 0.85 && sg.bars <= 8;
    if (sg.label === chorus) sg.type = 'chorus';
    else if (i === 0 && quiet) sg.type = 'intro';
    else if (i === segs.length - 1 && quiet) sg.type = 'outro';
    // breakdown: clearly quieter than the chorus and the song around it, after the first chorus, not the ending
    else if (firstChorus >= 0 && i > firstChorus && i < segs.length - 1 && sg.energy < 0.7 * chorusE && sg.energy < medE * 0.85) sg.type = 'breakdown';
    else if (firstChorus >= 0 && i > firstChorus && sg.label.segs.length === 1) sg.type = 'bridge';
    else sg.type = 'verse';
  });
  // pre-chorus: a short part that sits right before a chorus and isn't the verse itself
  const verseLabel = segs.find((x) => x.type === 'verse')?.label;
  segs.forEach((sg, i) => {
    const next = segs[i + 1];
    // …and it either comes back before choruses, or leads into the FIRST chorus
    // (a one-off part late in the song, before the last chorus, stays a bridge)
    const repeats = sg.label.segs.length >= 2;
    const beforeFirstChorus = i + 1 === firstChorus;
    if (next?.type === 'chorus' && (sg.type === 'verse' || sg.type === 'bridge') && sg.label !== verseLabel && sg.bars <= 8
      && (repeats || beforeFirstChorus)) sg.type = 'prechorus';
  });
  // a song has (at most) one bridge: keep the least verse-like one
  const bridges = segs.filter((x) => x.type === 'bridge');
  if (bridges.length > 1) {
    const verseVec = labels.find((L) => L.segs.some((x) => x.type === 'verse'))?.vec;
    const keep = verseVec ? bridges.sort((a, b) => cos(a.label.vec, verseVec) - cos(b.label.vec, verseVec))[0] : bridges[0];
    bridges.forEach((x) => { if (x !== keep) x.type = 'verse'; });
  }
  // neighbours that ended up with the same name merge
  const out = [];
  segs.forEach((sg) => {
    const last = out[out.length - 1];
    if (last && last.type === sg.type) last.bars += sg.bars;
    else out.push({ type: sg.type, startBar: sg.startBar, bars: sg.bars });
  });
  return out;
}

/** Your edited regions (seconds) → whole-bar sections covering the song; gaps continue the previous type. */
function sectionsFromRegions(regions, bars, bar1Time, barSec) {
  const n = bars.length;
  const typeAt = new Array(n).fill(null);
  regions.forEach((r) => {
    const a = clamp(Math.round((r.start - bar1Time) / barSec), 0, n);
    const b = clamp(Math.round((r.end - bar1Time) / barSec), 0, n);
    for (let i = a; i < b; i++) typeAt[i] = r.type;
  });
  for (let i = 0; i < n; i++) if (!typeAt[i]) typeAt[i] = i ? typeAt[i - 1] : (regions[0]?.type ?? 'intro');
  const out = [];
  typeAt.forEach((t, i) => {
    const last = out[out.length - 1];
    if (last && last.type === t && !regions.some((r) => Math.round((r.start - bar1Time) / barSec) === i)) last.bars++;
    else out.push({ type: t, startBar: i, bars: 1 });
  });
  return out;
}

/* ------------------------------------------------------------------------ */
/*  6. Kick from the low end                                                */
/* ------------------------------------------------------------------------ */

/** 16-step low-end profile → kick pattern string ("X.....x...x....."). */
export function kickFromProfile(prof16) {
  const max = Math.max(...prof16, 1e-9);
  const n = prof16.map((v) => v / max);
  const steps = [0];
  // strongest other positions, skipping the backbeat (4, 12) where the snare lives
  const order = n.map((v, i) => [v, i]).filter(([, i]) => i !== 0 && i !== 4 && i !== 12).sort((a, b) => b[0] - a[0]);
  for (const [v, i] of order) {
    if (steps.length >= 4) break;
    const strongEnough = v >= (i % 2 ? 0.75 : 0.55);          // odd 16ths need a clearer hit
    if (strongEnough && steps.every((s) => Math.abs(s - i) >= 2)) steps.push(i);
  }
  const str = Array.from({ length: 16 }, (_, i) => (i === 0 ? 'X' : steps.includes(i) ? 'x' : '.')).join('');
  return { pattern: str, profile: n.map(r2) };
}

/* ------------------------------------------------------------------------ */
/*  7. Genre fit                                                            */
/* ------------------------------------------------------------------------ */

const HARMONY_TARGET = {
  'Lo-Fi': 0.6, 'Boom Bap': 0.45, Trap: 0.1, Synthwave: 0.15,
  Metalcore: 0.05, 'Alt Metal': 0.05, Electronicore: 0.1, Industrial: 0.1, Darkwave: 0.15,
};

export function rankGenres({ bpm, swing, seventhShare, minor }) {
  return GENRES.map((g) => {
    const r = GenreRules[g];
    const fitAt = (b) => (b >= r.bpm.min && b <= r.bpm.max ? 1 : Math.exp(-(((b < r.bpm.min ? r.bpm.min - b : b - r.bpm.max) / 12) ** 2)));
    // half-time / double-time feel counts, slightly less
    const tempo = Math.max(fitAt(bpm), 0.85 * fitAt(bpm * 2), 0.85 * fitAt(bpm / 2));
    const feel = clamp(1 - Math.abs(swing - r.swing) * 1.4, 0, 1);
    const harmony = clamp(1 - Math.abs(seventhShare - HARMONY_TARGET[g]) * 1.5, 0, 1);
    const mode = minor ? 1 : g === 'Trap' ? 0.75 : 0.9;
    const score = Math.round(100 * (0.45 * tempo + 0.3 * feel + 0.25 * harmony) * mode);
    const why = [
      tempo >= 0.99 ? `${Math.round(bpm)} BPM fits` : tempo > 0.8 ? 'tempo fits at half/double time' : 'tempo is outside its range',
      feel > 0.8 ? (r.swing > 0.3 ? 'swung feel matches' : 'straight feel matches') : (r.swing > 0.3 ? 'it usually swings more' : 'it is usually straighter'),
      harmony > 0.7 ? (HARMONY_TARGET[g] > 0.3 ? '7th chords match' : 'plain triads match') : (HARMONY_TARGET[g] > 0.3 ? 'it usually has richer chords' : 'it usually has simpler chords'),
    ];
    return { genre: g, score, why };
  }).sort((a, b) => b.score - a.score);
}

/**
 * @typedef {object} SongAnalysis
 * @property {number} bpm          BPM used (yours or estimated)
 * @property {'yours'|'estimated'} bpmSource
 * @property {number} bar1         time of bar 1 in the file (s)
 * @property {object[]} bars       [{index, start, end, energy, chord}]
 * @property {object[]} sections   [{type, startBar, bars, energy, progressionText}]
 * @property {object} grooves      per section type: { pattern: "X.....x...x.....", profile }
 * @property {number} swing        0–0.85 (same scale as the beat engine)
 * @property {number} pushMs       − ahead of the beat, + laid back
 * @property {8|16} hatGrid
 * @property {object} key          { name, tonicPc, mode, relative, confidence }
 * @property {object[]} genreRanking [{ genre, score, why[] }]
 * @property {object|null} drift   when you typed a BPM: { partsBpm, matchesYours, firstHalfBpm, secondHalfBpm, tempoChanges }
 */
