// Utilitários de teste: sintetiza "vozes" e roda o pipeline (YIN + dB + pontuação) sem navegador.
import fs from 'node:fs';
import { createPitchDetector } from '../../public/js/engine/pitch.js';
import { bufferDb, freqToMidi, median, midiToFreq } from '../../public/js/engine/dsp.js';
import { normalizeSong } from '../../public/js/engine/song.js';
import { ScoreTracker } from '../../public/js/engine/scoring.js';

export function loadSongFile(id) {
  return normalizeSong(JSON.parse(fs.readFileSync(new URL(`../../public/songs/${id}.json`, import.meta.url), 'utf8')));
}

/** Sinal tipo voz: dente-de-serra suavizada (harmônicos) com vibrato. */
export function voiceLike(freq, sampleRate, seconds, { vibratoCents = 20, amp = 0.3 } = {}) {
  const n = Math.floor(sampleRate * seconds);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const f = freq * Math.pow(2, (vibratoCents / 1200) * Math.sin(2 * Math.PI * 5.5 * t));
    phase += (2 * Math.PI * f) / sampleRate;
    let s = 0;
    for (let h = 1; h <= 6; h++) s += Math.sin(h * phase) / h;
    out[i] = amp * 0.6 * s;
  }
  return out;
}

/**
 * Renderiza um cantor virtual para a música.
 * @param {object} song
 * @param {object} o  { sampleRate, semitoneOffset, delay, ampFor(note)->amp, skip(note)->bool, noise }
 */
export function renderSinger(song, { sampleRate = 48000, semitoneOffset = 0, delay = 0, ampFor = () => 0.3, skip = () => false, noise = 0.002, jitterCents = 0 } = {}) {
  const total = Math.ceil((song.duration + 1) * sampleRate);
  const out = new Float32Array(total);
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < total; i++) out[i] = (rand() * 2 - 1) * noise;
  for (const n of song.notes) {
    if (skip(n)) continue;
    const dur = n.end - n.start - 0.03;
    const cents = jitterCents ? (rand() * 2 - 1) * jitterCents : 0;
    const f = midiToFreq(n.midi + semitoneOffset + cents / 100);
    const seg = voiceLike(f, sampleRate, dur, { amp: ampFor(n) });
    const start = Math.floor((n.start + delay) * sampleRate);
    for (let i = 0; i < seg.length && start + i < total; i++) {
      // envelope de ataque/soltura de 15 ms
      const env = Math.min(1, i / (0.015 * sampleRate), (seg.length - i) / (0.015 * sampleRate));
      if (start + i >= 0) out[start + i] += seg[i] * env;
    }
  }
  return out;
}

/** Roda o mesmo pipeline do KaraokeEngine._onSamples sobre um áudio já renderizado. */
export function runPipeline(song, samples, { sampleRate = 48000, noiseFloorDb = -70 } = {}) {
  const det = createPitchDetector({ sampleRate, windowSize: 1024, minFreq: 70, maxFreq: 1100 });
  const N = det.requiredLength;
  const W = det.windowSize;
  const hop = Math.round(sampleRate / 47);
  const tracker = new ScoreTracker(song, { noiseFloorDb });
  const gate = Math.max(-60, noiseFloorDb + 8);
  const judgements = [];
  let recent = [];
  let hits = 0;
  let targetFrames = 0;
  for (let end = N; end <= samples.length; end += hop) {
    const win = samples.subarray(end - N, end);
    const db = bufferDb(win, N - W, W);
    let freq = null;
    let clarity = 0;
    if (db > gate) ({ freq, clarity } = det.detect(win));
    let midi = null;
    if (freq && clarity >= 0.8) {
      recent.push(freqToMidi(freq));
      if (recent.length > 3) recent.shift();
      midi = recent.length >= 2 ? median(recent) : recent[0];
    } else recent = [];
    const time = (end - W / 2) / sampleRate;
    const r = tracker.addFrame({ time, midi, db, voiced: midi != null });
    if (r.target) {
      targetFrames++;
      if (r.hit) hits++;
    }
    judgements.push(...r.judgements);
  }
  judgements.push(...tracker.finalize());
  return { state: tracker.getState(), result: tracker.getResult({ finished: true }), judgements, hitRate: hits / Math.max(1, targetFrames) };
}
