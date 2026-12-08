import test from "node:test";
import assert from "node:assert/strict";
import { Rooms, validateSong, validateScore } from "../../server/rooms.js";

export const song = {
  id: "teste",
  title: "Teste",
  artist: "Original",
  bpm: 100,
  duration: 10,
  difficulty: "fácil",
  audio: null,
  notes: [
    {
      index: 0,
      start: 0,
      end: 1,
      midi: 60,
      lyric: "Oi",
      line: 0,
      velocity: 0.7,
    },
  ],
  lines: [{ index: 0, start: 0, end: 1, text: "Oi", noteIndexes: [0] }],
  range: { minMidi: 60, maxMidi: 72 },
};
export const score = {
  score: 9000,
  accuracy: 90,
  combo: 3,
  grade: "A",
  notesJudged: 4,
};
test("cria sala com código de cinco letras, entra e limita a oito jogadores", () => {
  const store = new Rooms();
  const room = store.create("host", "Ana");
  assert.match(room.code, /^[A-Z]{5}$/);
  assert.equal(room.host, "host");
  for (let i = 0; i < 7; i++)
    store.join(`p${i}`, room.code.toLowerCase(), `Pessoa ${i}`);
  assert.equal(room.players.length, 8);
  assert.throws(() => store.join("extra", room.code, "Extra"), /cheia/);
  assert.throws(() => store.join("host", room.code, "Ana"), /já/);
});
test("transfere anfitrião e apaga a sala vazia", () => {
  const s = new Rooms(),
    r = s.create("a", "Ana");
  s.join("b", r.code, "Bia");
  s.leave("a");
  assert.equal(r.host, "b");
  s.leave("b");
  assert.equal(s.rooms.size, 0);
  assert.equal(s.members.size, 0);
  assert.equal(s.leave("b"), null);
});
test("valida nome, sala, música, privilégios e pontuação", () => {
  const s = new Rooms();
  assert.throws(() => s.create("a", " "));
  assert.throws(() => s.create("a", "x".repeat(21)));
  assert.throws(() => s.join("a", "XXXXX", "Ana"), /encontrada/);
  const r = s.create("a", "Ana");
  s.join("b", r.code, "Bia");
  assert.throws(() => s.select("b", song), /anfitrião/);
  assert.throws(() => s.ready("a", 1));
  for (const invalid of [
    null,
    { ...song, duration: Infinity },
    { ...song, notes: [{ start: -1 }] },
    { ...song, audio: "https://example.com/song.mp3" },
    { ...song, title: "x".repeat(1024 * 1024) },
  ])
    assert.throws(() => validateSong(invalid));
  assert.throws(() => validateScore({ ...score, score: 10001 }));
  assert.throws(() => validateScore({ ...score, accuracy: NaN }));
  assert.throws(() => validateScore({ ...score, combo: -1 }));
  assert.throws(() => validateScore({ ...score, grade: "X" }));
});
test("início sincronizado, placar, ranking e fim quando todos terminam", () => {
  let time = 100000;
  const s = new Rooms({ now: () => time }),
    r = s.create("a", "Ana");
  s.join("b", r.code, "Bia");
  assert.throws(() => s.start("a"));
  s.select("a", song);
  s.ready("a", true);
  assert.throws(() => s.start("a"));
  s.ready("b", true);
  s.start("a");
  assert.equal(r.startAtServer, 105000);
  assert.equal(r.phase, "countdown");
  assert.throws(() => s.join("c", r.code, "Caio"), /começou/);
  time = 105000;
  s.tick(r);
  assert.equal(r.phase, "playing");
  s.score("a", score);
  assert.equal(s.scores(r)[0].playerId, "a");
  s.finish("a", score);
  assert.equal(r.phase, "playing");
  s.finish("b", { ...score, score: 9500 });
  assert.equal(r.phase, "results");
  assert.equal(s.scores(r)[0].playerId, "b");
  s.select("a", song);
  assert.equal(r.phase, "lobby");
  assert.ok(r.players.every((p) => !p.ready));
});
test("fim por duração ou desconexão dos outros não quebra a sala", () => {
  let time = 0;
  const s = new Rooms({ now: () => time }),
    r = s.create("a", "Ana");
  s.join("b", r.code, "Bia");
  s.select("a", song);
  for (const p of r.players) s.ready(p.id, true);
  s.start("a");
  s.finish("a", score);
  s.leave("b");
  assert.equal(r.phase, "results");
  assert.equal(s.scores(r).length, 1);
  s.select("a", song);
  s.ready("a", true);
  s.start("a");
  time = 25001;
  s.tick(r);
  assert.equal(r.phase, "results");
});
