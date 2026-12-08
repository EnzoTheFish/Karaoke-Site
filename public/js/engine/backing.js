// Trilha de acompanhamento: toca o áudio original (se houver) ou sintetiza acordes, baixo,
// batida e a melodia-guia com Web Audio.

import { midiToFreq } from './dsp.js';

const CHORD_INTERVALS = {
  maj: [0, 4, 7],
  m: [0, 3, 7],
  7: [0, 4, 7, 10],
  m7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
};

export class BackingTrack {
  constructor(ctx) {
    this.ctx = ctx;
    this.master = null;
    this.guideGain = null;
    this.musicGain = null;
    this.sources = [];
    this.backingVolume = 0.6;
    this.guideVolume = 0.5;
  }

  setBackingVolume(v) {
    this.backingVolume = v;
    if (this.musicGain) this.musicGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  setGuideVolume(v) {
    this.guideVolume = v;
    if (this.guideGain) this.guideGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  async prepare(song) {
    this.audioBuffer = null;
    let data = null;
    if (song.audioBlob) data = await song.audioBlob.arrayBuffer();
    else if (song.audio) {
      const res = await fetch(song.audio);
      if (res.ok) data = await res.arrayBuffer();
    }
    if (data) this.audioBuffer = await this.ctx.decodeAudioData(data);
  }

  /** Agenda toda a trilha para começar no instante `when` (tempo do AudioContext). */
  start(song, when) {
    this.stop();
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 1;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = this.backingVolume;
    this.musicGain.connect(this.master);
    this.guideGain = ctx.createGain();
    this.guideGain.gain.value = this.guideVolume;
    this.guideGain.connect(this.master);

    if (this.audioBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.audioBuffer;
      src.connect(this.musicGain);
      const offset = Math.max(0, ctx.currentTime - when);
      src.start(Math.max(when, ctx.currentTime), offset);
      this.sources.push(src);
      // Com áudio original a melodia-guia fica bem baixa (o cantor original já guia).
      this.guideGain.gain.value = this.guideVolume * 0.3;
    } else {
      this._scheduleChords(song, when);
      this._scheduleBeat(song, when);
    }
    this._scheduleGuide(song, when);
  }

  stop() {
    if (!this.master) return;
    const ctx = this.ctx;
    const master = this.master;
    master.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
    const sources = this.sources;
    setTimeout(() => {
      for (const s of sources) {
        try {
          s.stop();
        } catch {
          /* já parado */
        }
      }
      master.disconnect();
    }, 200);
    this.sources = [];
    this.master = null;
  }

  _osc(type, freq, start, end, gainNode, peak, attack = 0.02, release = 0.08) {
    const ctx = this.ctx;
    if (end <= ctx.currentTime) return;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const g = ctx.createGain();
    const s = Math.max(start, ctx.currentTime);
    g.gain.setValueAtTime(0, s);
    g.gain.linearRampToValueAtTime(peak, s + attack);
    g.gain.setValueAtTime(peak, Math.max(s + attack, end - release));
    g.gain.linearRampToValueAtTime(0, end);
    osc.connect(g).connect(gainNode);
    osc.start(s);
    osc.stop(end + 0.05);
    this.sources.push(osc);
  }

  _scheduleChords(song, when) {
    const ctx = this.ctx;
    const pad = ctx.createBiquadFilter();
    pad.type = 'lowpass';
    pad.frequency.value = 1400;
    pad.connect(this.musicGain);
    for (const c of song.chords || []) {
      const start = when + c.start;
      const end = when + c.end;
      const intervals = CHORD_INTERVALS[c.quality] || CHORD_INTERVALS.maj;
      for (const iv of intervals) {
        this._osc('triangle', midiToFreq(48 + c.root + iv + (c.root + iv < 7 ? 12 : 0)), start, end, pad, 0.07, 0.08, 0.15);
      }
      // Baixo: tônica no início e quinta no meio do acorde.
      const half = (c.end - c.start) / 2;
      this._osc('sine', midiToFreq(36 + c.root), start, start + half, this.musicGain, 0.28, 0.01, 0.1);
      this._osc('sine', midiToFreq(36 + c.root + 7), start + half, end, this.musicGain, 0.22, 0.01, 0.1);
    }
  }

  _scheduleBeat(song, when) {
    if (!song.bpm) return;
    const ctx = this.ctx;
    const spb = 60 / song.bpm;
    const bar = song.beatsPerBar || 4;
    const noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.05), ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 6000;
    hp.connect(this.musicGain);
    const beats = Math.floor(song.duration / spb);
    for (let b = 0; b < beats; b++) {
      const t = when + b * spb;
      if (t < ctx.currentTime) continue;
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const g = ctx.createGain();
      g.gain.value = b % bar === 0 ? 0.35 : 0.18;
      src.connect(g).connect(hp);
      src.start(t);
      this.sources.push(src);
    }
  }

  _scheduleGuide(song, when) {
    for (const n of song.notes) {
      const peak = 0.12 + 0.1 * (n.velocity ?? 0.75);
      this._osc('sine', midiToFreq(n.midi), when + n.start, when + n.end - 0.01, this.guideGain, peak, 0.02, 0.05);
    }
  }
}
