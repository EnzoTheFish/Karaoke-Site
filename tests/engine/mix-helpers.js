// Mixagens sintéticas: voz (centro) + acordes (abertos no estéreo) + baixo (centro) + bateria.
import { midiToFreq } from '../../public/js/engine/dsp.js';
import { renderSinger } from './helpers.js';

export function renderMix(song, { sampleRate = 16000, stereo = true, instrumentGain = 1, voiceGain = 1, voiceOpts = {} } = {}) {
  const voice = renderSinger(song, { sampleRate, noise: 0, ...voiceOpts });
  const n = voice.length;
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = R[i] = voice[i] * voiceGain;
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  song.chords.forEach((c, ci) => {
    const iv = c.quality === 'm' ? [0, 3, 7] : [0, 4, 7];
    const voices = [...iv.map((x, j) => ({ m: 48 + c.root + x, a: 0.12, pan: stereo ? (j % 2 ? 0.85 : -0.85) : 0 })), { m: 36 + c.root, a: 0.25, pan: 0 }];
    for (const v of voices) {
      const f = midiToFreq(v.m);
      const gl = instrumentGain * (stereo ? Math.min(1, 1 - v.pan) : 1);
      const gr = instrumentGain * (stereo ? Math.min(1, 1 + v.pan) : 1);
      const i0 = Math.floor(c.start * sampleRate);
      const i1 = Math.min(n, Math.floor(c.end * sampleRate));
      for (let i = i0; i < i1; i++) {
        const t = i / sampleRate;
        let s = 0;
        for (let h = 1; h <= 5; h++) s += Math.sin(2 * Math.PI * f * h * t + ci) / h;
        const env = Math.min(1, (i - i0) / (0.01 * sampleRate));
        L[i] += v.a * 0.6 * s * gl * env;
        R[i] += v.a * 0.6 * s * gr * env;
      }
    }
  });
  // chimbal: ruído curto a cada beat, aberto no estéreo
  if (song.bpm) {
    const spb = 60 / song.bpm;
    for (let t = 0; t < song.duration; t += spb) {
      const i0 = Math.floor(t * sampleRate);
      for (let i = 0; i < 0.04 * sampleRate && i0 + i < n; i++) {
        const s = (rand() * 2 - 1) * 0.08 * (1 - i / (0.04 * sampleRate)) * instrumentGain;
        L[i0 + i] += s * (stereo ? 0.3 : 1);
        R[i0 + i] += s;
      }
    }
  }
  return stereo ? [L, R] : [L.map((x, i) => (x + R[i]) / 2)];
}

/** Quantas notas da melodia original aparecem (sobreposição + tom certo, oitava livre). */
export function melodyRecall(song, notes) {
  let found = 0;
  for (const r of song.notes) {
    if (notes.some((n) => n.start < r.end && n.end > r.start && Math.abs(((((n.midi - r.midi) % 12) + 18) % 12) - 6) < 0.5)) found++;
  }
  let correct = 0;
  for (const n of notes) {
    const mid = (n.start + n.end) / 2;
    const r = song.notes.find((x) => x.start - 0.06 <= mid && mid <= x.end + 0.06);
    if (r && Math.abs(((((n.midi - r.midi) % 12) + 18) % 12) - 6) < 0.5) correct++;
  }
  return { recall: found / song.notes.length, precision: notes.length ? correct / notes.length : 0, count: notes.length };
}
