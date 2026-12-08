// Preview explícito em ?mock=1. O caminho padrão sempre usa o motor real.
export { loadSongList, loadSong, serializeSong } from "../engine/song.js";
export { analyzeAudioToSong } from "../engine/analyzer.js";
export { searchLyrics, guessTitleArtist } from "../engine/lyrics.js";
import { ScoreTracker } from "../engine/scoring.js";
export class KaraokeEngine {
  constructor() {
    this.handlers = new Map();
    this.playing = false;
    this.time = 0;
  }
  on(event, fn) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event).add(fn);
  }
  off(event, fn) {
    this.handlers.get(event)?.delete(fn);
  }
  emit(event, payload) {
    for (const fn of this.handlers.get(event) || []) fn(payload);
  }
  async init() {
    if (!this.timer) this.timer = setInterval(() => this.tick(), 25);
  }
  async calibrate() {
    return { noiseFloorDb: -70 };
  }
  async loadSong(song) {
    this.song = song;
  }
  async start({ startAt }) {
    this.startAt = startAt;
    this.tracker = new ScoreTracker(this.song);
    this.sent = new Set();
    this.playing = true;
  }
  tick() {
    this.time = this.playing ? (performance.now() - this.startAt) / 1000 : 0;
    const target = this.playing
      ? this.song.notes.find((n) => this.time >= n.start && this.time < n.end)
      : null;
    const midi =
        (target?.midi || 60) + Math.sin(performance.now() / 200) * 0.15,
      db = -25;
    const score = this.playing
      ? this.tracker.addFrame({ time: this.time, midi, db, voiced: true })
      : {};
    this.emit("frame", {
      time: this.time,
      freq: 440 * 2 ** ((midi - 69) / 12),
      midi,
      db,
      voiced: true,
      clarity: 0.99,
      target,
      centsOff: target ? (midi - target.midi) * 100 : null,
      hit: !!target,
    });
    if (!this.playing) return;
    for (const n of [3, 2, 1])
      if (this.time >= -n && !this.sent.has(n)) {
        this.sent.add(n);
        this.emit("countdown", { value: n });
      }
    for (const judgement of score.judgements || [])
      this.emit("note", judgement);
    this.emit("score", this.getState());
    if (this.time > this.song.duration + 0.3) this.finish(true);
  }
  getCurrentTime() {
    return this.time;
  }
  getState() {
    return this.tracker?.getState();
  }
  finish(finished) {
    if (!this.playing) return;
    this.playing = false;
    if (finished)
      for (const note of this.tracker.finalize()) this.emit("note", note);
    this.emit(
      "end",
      this.tracker.getResult({ songId: this.song.id, finished }),
    );
  }
  stop() {
    this.finish(false);
  }
  destroy() {
    this.stop();
    clearInterval(this.timer);
    this.timer = null;
  }
  setBackingVolume() {}
  setGuideVolume() {}
  setLatencyMs() {}
}
