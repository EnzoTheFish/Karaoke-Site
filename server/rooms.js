import { randomBytes } from "node:crypto";

const fail = (message) => {
  throw new Error(message);
};
const finite = (v, min, max) =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
export function validateSong(song) {
  if (!song || Buffer.byteLength(JSON.stringify(song)) > 1024 * 1024)
    fail("Música excede 1 MB.");
  if (
    typeof song.id !== "string" ||
    song.id.length > 120 ||
    typeof song.title !== "string" ||
    song.title.length > 120 ||
    typeof song.artist !== "string" ||
    song.artist.length > 120 ||
    !finite(song.duration, 1, 1800) ||
    !finite(song.bpm, 0, 400)
  )
    fail("Música inválida.");
  if (
    !Array.isArray(song.notes) ||
    song.notes.length > 20000 ||
    !Array.isArray(song.lines) ||
    song.lines.length > 5000 ||
    !song.range ||
    !finite(song.range.minMidi, 0, 127) ||
    !finite(song.range.maxMidi, song.range.minMidi, 127)
  )
    fail("Notas ou extensão inválidas.");
  if (!["fácil", "médio", "difícil"].includes(song.difficulty))
    fail("Dificuldade inválida.");
  for (const [i, n] of song.notes.entries())
    if (
      !n ||
      n.index !== i ||
      !finite(n.start, 0, song.duration) ||
      !finite(n.end, n.start, song.duration) ||
      n.end === n.start ||
      (i > 0 && n.start < song.notes[i - 1].start) ||
      !finite(n.midi, 0, 127) ||
      typeof n.lyric !== "string" ||
      n.lyric.length > 500 ||
      (n.velocity != null && !finite(n.velocity, 0, 1)) ||
      (n.line != null &&
        (!Number.isInteger(n.line) ||
          !finite(n.line, 0, Math.max(0, song.lines.length - 1))))
    )
      fail("Nota inválida.");
  for (const [i, l] of song.lines.entries())
    if (
      !l ||
      l.index !== i ||
      !finite(l.start, 0, song.duration) ||
      !finite(l.end, l.start, song.duration) ||
      typeof l.text !== "string" ||
      l.text.length > 2000 ||
      !Array.isArray(l.noteIndexes) ||
      l.noteIndexes.length > song.notes.length ||
      l.noteIndexes.some(
        (n) => !Number.isInteger(n) || !finite(n, 0, song.notes.length - 1),
      )
    )
      fail("Letra inválida.");
  if (song.beatsPerBar != null && !finite(song.beatsPerBar, 1, 16))
    fail("Compasso inválido.");
  if (
    song.chords != null &&
    (!Array.isArray(song.chords) ||
      song.chords.length > 10000 ||
      song.chords.some(
        (c) =>
          !c ||
          !finite(c.start, 0, song.duration) ||
          !finite(c.end, c.start, song.duration) ||
          !Number.isInteger(c.root) ||
          !finite(c.root, 0, 11) ||
          !["maj", "m", "7", "m7", "maj7"].includes(c.quality),
      ))
  )
    fail("Acordes inválidos.");
  if (
    song.audio != null &&
    (typeof song.audio !== "string" ||
      !/^(?:\/songs\/audio\/[\w.-]+|\/api\/audio\/[a-f0-9]{32})$/.test(
        song.audio,
      ))
  )
    fail("Trilha inválida.");
  return JSON.parse(JSON.stringify(song));
}
export function validateScore(s) {
  if (
    !s ||
    !finite(s.score, 0, 10000) ||
    !finite(s.accuracy, 0, 100) ||
    !Number.isInteger(s.combo) ||
    !finite(s.combo, 0, 20000) ||
    !Number.isInteger(s.notesJudged) ||
    !finite(s.notesJudged, 0, 20000) ||
    !["S", "A", "B", "C", "D"].includes(s.grade)
  )
    fail("Pontuação inválida.");
  return {
    score: Math.round(s.score),
    accuracy: s.accuracy,
    combo: s.combo,
    grade: s.grade,
    notesJudged: s.notesJudged,
  };
}
export class Rooms {
  constructor({ now = Date.now, random = () => randomBytes(5) } = {}) {
    this.rooms = new Map();
    this.members = new Map();
    this.now = now;
    this.random = random;
  }
  name(value) {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      [...value.trim()].length > 20
    )
      fail("Use um nome de até 20 caracteres.");
    return value.trim();
  }
  create(id, name) {
    name = this.name(name);
    if (this.members.has(id)) fail("Você já está em uma sala.");
    let code;
    do {
      code = [...this.random()]
        .slice(0, 5)
        .map((n) => String.fromCharCode(65 + (n % 26)))
        .join("");
    } while (this.rooms.has(code));
    this.rooms.set(code, {
      code,
      host: id,
      players: [],
      song: null,
      phase: "lobby",
      startAtServer: null,
    });
    return this.join(id, code, name);
  }
  join(id, code, name) {
    name = this.name(name);
    if (this.members.has(id)) fail("Você já está em uma sala.");
    const room = this.rooms.get(String(code).toUpperCase());
    if (!room) fail("Sala não encontrada.");
    if (room.players.length >= 8) fail("Sala cheia (máximo de 8 jogadores).");
    if (["playing", "countdown"].includes(room.phase))
      fail("A partida já começou. Aguarde os resultados.");
    const color = [
      "#a78bfa",
      "#2dd4bf",
      "#fb7185",
      "#fbbf24",
      "#60a5fa",
      "#f472b6",
      "#a3e635",
      "#fb923c",
    ].find((color) => !room.players.some((p) => p.color === color));
    room.players.push({
      id,
      name,
      ready: false,
      color,
      score: null,
      result: null,
    });
    this.members.set(id, room.code);
    return room;
  }
  get(id) {
    const r = this.rooms.get(this.members.get(id));
    if (!r) fail("Entre em uma sala.");
    return r;
  }
  host(id) {
    const r = this.get(id);
    if (r.host !== id) fail("Somente o anfitrião pode fazer isso.");
    return r;
  }
  leave(id) {
    if (!this.members.has(id)) return null;
    const r = this.get(id);
    this.members.delete(id);
    r.players = r.players.filter((p) => p.id !== id);
    if (!r.players.length) {
      this.rooms.delete(r.code);
      return null;
    }
    if (r.host === id) r.host = r.players[0].id;
    this.maybeFinish(r);
    return r;
  }
  ready(id, ready) {
    const r = this.get(id);
    if (typeof ready !== "boolean" || r.phase !== "lobby")
      fail("Estado inválido.");
    r.players.find((p) => p.id === id).ready = ready;
    return r;
  }
  select(id, song, { custom = false } = {}) {
    const r = this.host(id);
    if (!["lobby", "results"].includes(r.phase)) fail("Partida em andamento.");
    r.song = validateSong(song);
    r.customSong = custom;
    r.phase = "lobby";
    for (const p of r.players) p.ready = false;
    return r;
  }
  start(id) {
    const r = this.host(id);
    if (!r.song || r.phase !== "lobby" || !r.players.every((p) => p.ready))
      fail("Escolha uma música e espere todos ficarem prontos.");
    r.phase = "countdown";
    r.startAtServer = this.now() + 5000;
    for (const p of r.players) {
      p.score = null;
      p.result = null;
    }
    return r;
  }
  score(id, score) {
    const r = this.get(id);
    if (!["countdown", "playing"].includes(r.phase))
      fail("Não há partida em andamento.");
    r.players.find((p) => p.id === id).score = validateScore(score);
    return r;
  }
  finish(id, result) {
    const r = this.get(id);
    if (
      result?.pitchTrace != null &&
      (!Array.isArray(result.pitchTrace) ||
        result.pitchTrace.length > 20000 ||
        result.pitchTrace.some(
          (p) =>
            !Array.isArray(p) ||
            p.length !== 2 ||
            !finite(p[0], -10, r.song.duration + 10) ||
            !(p[1] === null || finite(p[1], 0, 127)),
        ))
    )
      fail("Trilha de tom inválida.");
    this.score(id, result);
    const score = validateScore(result);
    r.players.find((p) => p.id === id).result = {
      ...score,
      finished: result.finished === true,
    };
    this.maybeFinish(r);
    return r;
  }
  maybeFinish(r, force = false) {
    if (
      ["playing", "countdown"].includes(r.phase) &&
      (force || r.players.every((p) => p.result))
    )
      r.phase = "results";
    return r;
  }
  tick(r) {
    if (r.phase === "countdown" && this.now() >= r.startAtServer)
      r.phase = "playing";
    if (
      r.phase === "playing" &&
      this.now() >= r.startAtServer + (r.song.duration + 10) * 1000
    )
      this.maybeFinish(r, true);
  }
  scores(r) {
    return r.players
      .map((p) => ({
        playerId: p.id,
        name: p.name,
        color: p.color,
        ...(p.result ||
          p.score || {
            score: 0,
            accuracy: 0,
            combo: 0,
            grade: "D",
            notesJudged: 0,
          }),
      }))
      .sort((a, b) => b.score - a.score);
  }
  state(r) {
    return {
      code: r.code,
      host: r.host,
      players: r.players.map(({ result, score, ...p }) => p),
      song: r.song
        ? {
            id: r.song.id,
            title: r.song.title,
            artist: r.song.artist,
            duration: r.song.duration,
            difficulty: r.song.difficulty,
            custom: !!r.customSong,
          }
        : null,
      phase: r.phase,
      startAtServer: r.startAtServer,
    };
  }
}
