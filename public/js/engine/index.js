// Motor do karaokê: captura do microfone, detecção de tom e decibéis em tempo real,
// sincronização com a trilha e pontuação. API documentada em docs/CONTRACT.md.

import { Emitter } from './emitter.js';
import { createPitchDetector } from './pitch.js';
import { bufferDb, freqToMidi, median, percentile } from './dsp.js';
import { ScoreTracker } from './scoring.js';
import { BackingTrack } from './backing.js';

export { loadSongList, loadSong, normalizeSong, serializeSong } from './song.js';
export { analyzeAudioToSong } from './analyzer.js';
export { searchLyrics, guessTitleArtist, parseLrc, syllabify } from './lyrics.js';
export { midiToName, foldToOctaveOf, foldedCents, midiToFreq, freqToMidi } from './dsp.js';
export { ScoreTracker, RATINGS, gradeFor } from './scoring.js';

const MIN_CLARITY = 0.8;
const DEFAULT_NOISE_FLOOR = -70;

function engineError(code, message, cause) {
  const err = new Error(message);
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}

export class KaraokeEngine extends Emitter {
  constructor({ backingVolume = 0.6, guideVolume = 0.5, latencyMs = 0 } = {}) {
    super();
    this.backingVolume = backingVolume;
    this.guideVolume = guideVolume;
    this.latencyMs = latencyMs;
    this.noiseFloorDb = DEFAULT_NOISE_FLOOR;
    this.state = 'idle'; // idle | ready | loaded | playing | ended
    this.ctx = null;
    this.song = null;
    this.tracker = null;
    this._recentMidi = [];
    this._calibration = null;
  }

  /** Pede o microfone e prepara o áudio. Chame dentro de um clique do usuário. */
  async init() {
    if (this.ctx) return;
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC || !navigator.mediaDevices?.getUserMedia) {
      throw engineError('unsupported', 'Este navegador não suporta captura de áudio. Use Chrome, Edge ou Firefox atualizados (em HTTPS ou localhost).');
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
    } catch (e) {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      const err = denied
        ? engineError('mic-denied', 'Permissão do microfone negada. Libere o microfone nas configurações do navegador.', e)
        : engineError('mic-unavailable', 'Nenhum microfone disponível ou ele está em uso por outro programa.', e);
      this.emit('error', { code: err.code, message: err.message });
      throw err;
    }

    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    this.stream = stream;
    if (ctx.state === 'suspended') await ctx.resume();

    const sr = ctx.sampleRate;
    this.detector = createPitchDetector({ sampleRate: sr, windowSize: sr > 60000 ? 2048 : 1024, minFreq: 70, maxFreq: 1100 });
    const bufferSize = this.detector.requiredLength;
    const hop = Math.round(sr / 47);
    const trackLatency = stream.getAudioTracks()[0]?.getSettings?.().latency;
    this.inputLatency = Number.isFinite(trackLatency) ? trackLatency : 0.01;

    this.source = ctx.createMediaStreamSource(stream);
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.sink.connect(ctx.destination);

    try {
      await ctx.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url));
      this.captureNode = new AudioWorkletNode(ctx, 'mic-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        processorOptions: { bufferSize, hop },
      });
      this.captureNode.port.onmessage = (e) => this._onSamples(e.data.samples, e.data.endTime);
      this.source.connect(this.captureNode).connect(this.sink);
    } catch {
      // Fallback sem AudioWorklet: AnalyserNode consultado por timer.
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1 << Math.ceil(Math.log2(bufferSize));
      const buf = new Float32Array(analyser.fftSize);
      this.source.connect(analyser).connect(this.sink);
      this._pollTimer = setInterval(() => {
        analyser.getFloatTimeDomainData(buf);
        this._onSamples(buf, ctx.currentTime);
      }, (hop / sr) * 1000);
    }

    this.backing = new BackingTrack(ctx);
    this.backing.setBackingVolume(this.backingVolume);
    this.backing.setGuideVolume(this.guideVolume);
    this._ticker = setInterval(() => this._tick(), 50);
    this.state = 'ready';
  }

  /** Mede o ruído ambiente (fique em silêncio). */
  calibrate(ms = 1500) {
    this._requireInit();
    return new Promise((resolve) => {
      this._calibration = [];
      setTimeout(() => {
        const dbs = this._calibration || [];
        this._calibration = null;
        if (dbs.length) this.noiseFloorDb = Math.max(-90, Math.min(-25, percentile(dbs, 0.6)));
        this.tracker?.setNoiseFloor(this.noiseFloorDb);
        resolve({ noiseFloorDb: Math.round(this.noiseFloorDb * 10) / 10 });
      }, ms);
    });
  }

  /** Prepara a música (pontuação + trilha). Retorna Promise (decodifica áudio original se houver). */
  loadSong(song) {
    this._requireInit();
    if (this.state === 'playing') this.stop();
    this.song = song;
    this.tracker = null;
    this.state = 'loaded';
    this._prepared = this.backing.prepare(song).catch((e) => {
      console.warn('[karaoke] não foi possível carregar o áudio original, usando trilha sintetizada', e);
    });
    return this._prepared;
  }

  /**
   * Começa a música no instante `startAt` (ms no relógio performance.now()).
   * Sem startAt, começa em 3 s.
   */
  async start({ startAt } = {}) {
    this._requireInit();
    if (!this.song) throw engineError('no-song', 'Nenhuma música carregada');
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    await this._prepared;
    const when = Number.isFinite(startAt) ? startAt : performance.now() + 3000;
    this.songStartCtx = this._perfToCtx(when);
    this.tracker = new ScoreTracker(this.song, { noiseFloorDb: this.noiseFloorDb });
    this._countdownSent = new Set();
    this._lineIndex = -1;
    this._lastScoreEmit = 0;
    this._recentMidi = [];
    this.backing.start(this.song, this.songStartCtx);
    this.state = 'playing';
  }

  stop() {
    if (this.state === 'playing') this._finish(false);
  }

  destroy() {
    this.stop();
    clearInterval(this._ticker);
    clearInterval(this._pollTimer);
    this.backing?.stop();
    if (this.captureNode) this.captureNode.port.onmessage = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
    this.ctx = null;
    this.state = 'idle';
  }

  /** Tempo da música (s) que está sendo ouvido agora; negativo durante a contagem. */
  getCurrentTime() {
    if (!this.ctx || this.songStartCtx == null) return 0;
    return this._heardCtxTime() - this.songStartCtx;
  }

  getState() {
    return this.tracker ? this.tracker.getState() : null;
  }

  setBackingVolume(v) {
    this.backingVolume = v;
    this.backing?.setBackingVolume(v);
  }

  setGuideVolume(v) {
    this.guideVolume = v;
    this.backing?.setGuideVolume(v);
  }

  /** Compensação extra de latência (ms) — ex.: fones Bluetooth. */
  setLatencyMs(ms) {
    this.latencyMs = Number(ms) || 0;
  }

  // ---------------------------------------------------------------- internos

  _requireInit() {
    if (!this.ctx) throw engineError('not-initialized', 'Chame engine.init() primeiro');
  }

  /** Instante do AudioContext que está saindo nos alto-falantes agora. */
  _heardCtxTime() {
    const ctx = this.ctx;
    const ts = ctx.getOutputTimestamp?.();
    if (ts && ts.performanceTime > 0 && ts.contextTime > 0) {
      return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    }
    return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
  }

  _perfToCtx(perfMs) {
    return this._heardCtxTime() + (perfMs - performance.now()) / 1000;
  }

  /** Converte o instante de captura (tempo do AudioContext) para tempo da música, compensando latências. */
  _captureToSongTime(captureCtxTime) {
    const outputLatency = Math.max(0, this.ctx.currentTime - this._heardCtxTime());
    return captureCtxTime - outputLatency - this.inputLatency - this.latencyMs / 1000 - this.songStartCtx;
  }

  _onSamples(samples, endTime) {
    if (!this.ctx) return;
    const det = this.detector;
    const W = det.windowSize;
    const db = bufferDb(samples, samples.length - W, W);
    if (this._calibration) this._calibration.push(db);

    const gate = Math.max(-60, this.noiseFloorDb + 8);
    let freq = null;
    let clarity = 0;
    if (db > gate) ({ freq, clarity } = det.detect(samples));
    const voiced = freq != null && clarity >= MIN_CLARITY;

    let midi = null;
    if (voiced) {
      this._recentMidi.push(freqToMidi(freq));
      if (this._recentMidi.length > 3) this._recentMidi.shift();
      midi = this._recentMidi.length >= 2 ? median(this._recentMidi) : this._recentMidi[0];
    } else {
      this._recentMidi = [];
    }

    const captureTime = endTime - W / 2 / this.ctx.sampleRate;
    const playing = this.state === 'playing';
    const time = playing ? this._captureToSongTime(captureTime) : 0;

    let target = null;
    let centsOff = null;
    let hit = false;
    let judgements = [];
    if (playing && time >= -1) {
      ({ target, centsOff, hit, judgements } = this.tracker.addFrame({ time, midi, db, voiced: midi != null }));
    }

    this.emit('frame', {
      time,
      freq: voiced ? freq : null,
      midi,
      db: Math.round(db * 10) / 10,
      voiced: midi != null,
      clarity: Math.round(clarity * 100) / 100,
      target,
      centsOff: centsOff == null ? null : Math.round(centsOff),
      hit,
    });
    this._emitJudgements(judgements);
  }

  _emitJudgements(judgements) {
    if (!judgements.length) return;
    for (const j of judgements) this.emit('note', j);
    this._lastScoreEmit = performance.now();
    this.emit('score', this.tracker.getState());
  }

  _tick() {
    if (this.state !== 'playing') return;
    const t = this.getCurrentTime();

    for (const value of [3, 2, 1]) {
      if (t >= -value && t < -value + 1 && !this._countdownSent.has(value)) {
        this._countdownSent.add(value);
        this.emit('countdown', { value });
      }
    }

    // Linha de letra atual (mostrada 1 s antes de começar).
    const lines = this.song.lines;
    let li = -1;
    for (let i = 0; i < lines.length; i++) if (lines[i].start - 1 <= t) li = i;
    if (li !== this._lineIndex && li >= 0) {
      this._lineIndex = li;
      this.emit('line', { lineIndex: li });
    }

    // Se os quadros do microfone pararem, as notas vencidas são julgadas como erro mesmo assim.
    const micTime = this._captureToSongTime(this.ctx.currentTime);
    this._emitJudgements(this.tracker.judgeUntil(micTime - 0.15));

    if (performance.now() - this._lastScoreEmit >= 200) {
      this._lastScoreEmit = performance.now();
      this.emit('score', this.tracker.getState());
    }

    if (t > this.song.duration + 0.3) this._finish(true);
  }

  _finish(finished) {
    this.state = 'ended';
    this.backing.stop();
    if (finished) this._emitJudgements(this.tracker.finalize());
    const result = this.tracker.getResult({ songId: this.song.id, finished });
    this.emit('score', this.tracker.getState());
    this.emit('end', result);
  }
}
