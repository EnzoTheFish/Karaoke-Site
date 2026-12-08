import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { io } from "socket.io-client";
import { createApp } from "../../server/index.js";

const song = {
  id: "teste",
  title: "Teste",
  artist: "Original",
  bpm: 100,
  duration: 10,
  difficulty: "fácil",
  audio: null,
  notes: [{ index: 0, start: 0, end: 1, midi: 60, lyric: "Oi" }],
  lines: [{ index: 0, start: 0, end: 1, text: "Oi", noteIndexes: [0] }],
  range: { minMidi: 60, maxMidi: 72 },
};
const score = {
  score: 9000,
  accuracy: 90,
  combo: 3,
  grade: "A",
  notesJudged: 4,
};
const wait = (socket, event, predicate = () => true) =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timeout: ${event}`));
    }, 5000);
    function handler(value) {
      if (predicate(value)) {
        clearTimeout(timeout);
        socket.off(event, handler);
        resolve(value);
      }
    }
    socket.on(event, handler);
  });
const emit = (s, event, payload) =>
  new Promise((resolve, reject) =>
    s
      .timeout(3000)
      .emit(event, payload, (err, value) =>
        err ? reject(err) : resolve(value),
      ),
  );
test(
  "dois clientes: criar → entrar → música → iniciar → scores → resultados; chat, relógio e HTTP",
  { timeout: 15000 },
  async (t) => {
    let time = Date.now();
    const server = createApp({ now: () => time });
    server.http.listen(0, "127.0.0.1");
    await once(server.http, "listening");
    const base = `http://127.0.0.1:${server.http.address().port}`;
    const a = io(base, { transports: ["websocket"] }),
      b = io(base, { transports: ["websocket"] });
    t.after(async () => {
      a.disconnect();
      b.disconnect();
      await server.close();
    });
    await Promise.all([once(a, "connect"), once(b, "connect")]);
    assert.equal((await fetch(base)).status, 200);
    const catalogueResponse = await fetch(`${base}/songs/index.json`);
    assert.equal(catalogueResponse.status, 200);
    const catalogue = await catalogueResponse.json();
    assert.ok(catalogue.length > 0);
    const created = await emit(a, "room:create", { name: "Ana" });
    assert.equal(created.ok, true);
    const joinedState = wait(a, "room:state", (s) => s.players.length === 2);
    assert.equal(
      (await emit(b, "room:join", { code: created.code, name: "Bia" })).ok,
      true,
    );
    assert.equal((await joinedState).code, created.code);
    assert.equal(
      (await emit(b, "room:selectSong", { customSong: song })).ok,
      false,
    );
    assert.equal(
      (await emit(a, "room:selectSong", { songId: catalogue[0].id })).ok,
      true,
    );
    time += 1001;
    assert.equal(
      (await emit(a, "room:selectSong", { customSong: song })).ok,
      true,
    );
    const ready = wait(a, "room:state", (s) => s.players.every((p) => p.ready));
    a.emit("room:ready", { ready: true });
    b.emit("room:ready", { ready: true });
    await ready;
    const starting = wait(b, "game:starting");
    assert.equal((await emit(a, "game:start")).ok, true);
    const start = await starting;
    assert.equal(start.startAtServer, time + 5000);
    assert.equal(start.song.title, "Teste");
    time += 5001;
    const scores = wait(
      b,
      "game:scores",
      (s) => s.find((p) => p.playerId === a.id)?.score === 9000,
    );
    a.emit("game:score", score);
    assert.equal((await scores).length, 2);
    const pitch = wait(b, "game:pitch");
    a.emit("game:pitch", { t: 1, midi: 60 });
    assert.equal((await pitch).playerId, a.id);
    const message = wait(b, "chat:message");
    a.emit("chat:send", { text: "Vamos cantar!" });
    assert.equal((await message).text, "Vamos cantar!");
    const pong = await emit(a, "time:ping", { clientTime: 123 });
    assert.deepEqual(pong, { clientTime: 123, serverTime: time });
    const results = wait(a, "game:results");
    a.emit("game:finish", { ...score, finished: true, pitchTrace: [] });
    b.emit("game:finish", { ...score, score: 9500, finished: true });
    const ranking = await results;
    assert.equal(ranking[0].name, "Bia");
    assert.equal(ranking[0].score, 9500);
    const transferred = wait(
      b,
      "room:state",
      (s) => s.host === b.id && s.players.length === 1,
    );
    a.disconnect();
    await transferred;
    assert.equal(server.rooms.rooms.get(created.code).host, b.id);
  },
);
test(
  "rejeita chat, tom, score e rajadas inválidas sem encerrar a conexão",
  { timeout: 10000 },
  async (t) => {
    const server = createApp();
    server.http.listen(0, "127.0.0.1");
    await once(server.http, "listening");
    const a = io(`http://127.0.0.1:${server.http.address().port}`, {
      transports: ["websocket"],
    });
    t.after(async () => {
      a.disconnect();
      await server.close();
    });
    await once(a, "connect");
    await emit(a, "room:create", { name: "Ana" });
    const error = wait(a, "room:error");
    a.emit("chat:send", { text: "x".repeat(201) });
    assert.match((await error).message, /200/);
    const invalidPitch = wait(a, "room:error");
    a.emit("game:pitch", { t: -Infinity, midi: 900 });
    assert.match((await invalidPitch).message, /inválido/);
    const burst = wait(a, "room:error", (e) => /solicitações/.test(e.message));
    for (let i = 0; i < 25; i++) a.emit("time:ping", { clientTime: i });
    await burst;
    assert.equal(a.connected, true);
  },
);
test(
  "desconexão do anfitrião durante a partida remove seu placar e mantém a rodada",
  { timeout: 10000 },
  async (t) => {
    const server = createApp();
    server.http.listen(0, "127.0.0.1");
    await once(server.http, "listening");
    const base = `http://127.0.0.1:${server.http.address().port}`;
    const a = io(base, { transports: ["websocket"] }),
      b = io(base, { transports: ["websocket"] });
    t.after(async () => {
      a.disconnect();
      b.disconnect();
      await server.close();
    });
    await Promise.all([once(a, "connect"), once(b, "connect")]);
    const { code } = await emit(a, "room:create", { name: "Ana" });
    await emit(b, "room:join", { code, name: "Bia" });
    await emit(a, "room:selectSong", { customSong: song });
    const ready = wait(a, "room:state", (s) => s.players.every((p) => p.ready));
    a.emit("room:ready", { ready: true });
    b.emit("room:ready", { ready: true });
    await ready;
    await emit(a, "game:start");
    const transferred = wait(
      b,
      "room:state",
      (s) => s.host === b.id && s.players.length === 1,
    );
    const scores = wait(b, "game:scores", (s) => s.length === 1);
    a.disconnect();
    const state = await transferred;
    assert.equal(state.phase, "countdown");
    assert.equal((await scores)[0].playerId, b.id);
    const results = wait(b, "game:results");
    b.emit("game:finish", { ...score, finished: true });
    assert.equal((await results).length, 1);
    a.connect();
    await once(a, "connect");
    assert.equal(
      (await emit(a, "room:join", { code, name: "Ana voltou" })).ok,
      true,
    );
    assert.equal(server.rooms.rooms.get(code).players.length, 2);
  },
);
