import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { io } from "socket.io-client";
import { createApp } from "../../server/index.js";
import { MAX_AUDIO_BYTES } from "../../server/audio.js";

const song = {
  id: "custom-test",
  title: "Gravação",
  artist: "Ana",
  duration: 5,
  difficulty: "fácil",
  bpm: 0,
  notes: [{ index: 0, start: 0, end: 1, midi: 60, lyric: "Oi" }],
  lines: [{ index: 0, start: 0, end: 1, text: "Oi", noteIndexes: [0] }],
  range: { minMidi: 60, maxMidi: 60 },
};
const emit = (socket, event, data) =>
  new Promise((resolve, reject) =>
    socket
      .timeout(3000)
      .emit(event, data, (error, value) =>
        error ? reject(error) : resolve(value),
      ),
  );
async function fixture(t) {
  let now = Date.now();
  const server = createApp({ now: () => now });
  server.http.listen(0, "127.0.0.1");
  await once(server.http, "listening");
  const base = `http://127.0.0.1:${server.http.address().port}`;
  const host = io(base, { transports: ["websocket"] }),
    guest = io(base, { transports: ["websocket"] });
  t.after(async () => {
    host.disconnect();
    guest.disconnect();
    await server.close();
  });
  await Promise.all([once(host, "connect"), once(guest, "connect")]);
  const { code } = await emit(host, "room:create", { name: "Ana" });
  await emit(guest, "room:join", { code, name: "Beto" });
  return {
    server,
    base,
    host,
    guest,
    code,
    advance: (ms) => (now += ms),
    token: async () => {
      now += 1001;
      const result = await emit(host, "audio:token");
      assert.equal(result.ok, true);
      assert.match(result.token, /^[a-f0-9]{64}$/);
      return result.token;
    },
    upload: (token, body = Buffer.from("RIFF-original"), type = "audio/wav") =>
      fetch(`${base}/api/audio?token=${token}`, {
        method: "POST",
        headers: { "Content-Type": type },
        body,
      }),
  };
}
test("áudio: apenas anfitrião obtém token; token inválido, expirado e reutilizado retornam 403", async (t) => {
  const f = await fixture(t);
  assert.equal((await emit(f.guest, "audio:token")).ok, false);
  assert.equal((await f.upload("invalido")).status, 403);
  const expired = await f.token();
  f.advance(5 * 60 * 1000);
  assert.equal((await f.upload(expired)).status, 403);
  const token = await f.token();
  const uploaded = await f.upload(token);
  assert.equal(uploaded.status, 200);
  assert.equal((await f.upload(token)).status, 403);
  const revoked = await f.token();
  await f.token();
  assert.equal((await f.upload(revoked)).status, 403);
});
test("áudio: limite de 15 MB, Content-Type e consumo do token em upload rejeitado", async (t) => {
  const f = await fixture(t);
  let token = await f.token();
  assert.equal(
    (await f.upload(token, Buffer.alloc(MAX_AUDIO_BYTES + 1))).status,
    413,
  );
  assert.equal((await f.upload(token)).status, 403);
  token = await f.token();
  assert.equal(
    (await f.upload(token, Buffer.from("texto"), "text/plain")).status,
    415,
  );
  token = await f.token();
  assert.equal((await f.upload(token, Buffer.alloc(0))).status, 400);
  token = await f.token();
  assert.equal(
    (await f.upload(token, Buffer.alloc(MAX_AUDIO_BYTES))).status,
    200,
  );
});
test("áudio: original compartilhado, resumo pequeno, substituição e remoção da sala apagam gravações", async (t) => {
  const f = await fixture(t),
    original = Buffer.from("RIFF-gravacao-original");
  let response = await f.upload(
    await f.token(),
    original,
    "audio/wav; codecs=1",
  );
  const { url } = await response.json();
  response = await fetch(f.base + url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "audio/wav; codecs=1");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), original);
  const statePromise = once(f.guest, "room:state");
  assert.equal(
    (
      await emit(f.host, "room:selectSong", {
        customSong: { ...song, audio: url },
      })
    ).ok,
    true,
  );
  const [state] = await statePromise;
  assert.deepEqual(state.song, {
    id: song.id,
    title: song.title,
    artist: song.artist,
    duration: song.duration,
    difficulty: song.difficulty,
    custom: true,
  });
  assert.ok(!("notes" in state.song));
  assert.ok(!("audio" in state.song));
  const next = await (
    await f.upload(await f.token(), Buffer.from("novo"))
  ).json();
  assert.notEqual(next.url, url);
  assert.equal((await fetch(f.base + url)).status, 404);
  assert.equal((await fetch(f.base + next.url)).status, 200);
  f.host.emit("room:leave");
  const remaining = once(f.guest, "room:state");
  await remaining;
  const deleted = once(
    f.server.io.sockets.sockets.get(f.guest.id),
    "disconnect",
  );
  f.guest.disconnect();
  await deleted;
  assert.equal((await fetch(f.base + next.url)).status, 404);
  assert.equal(f.server.audio.files.size, 0);
  assert.equal(f.server.audio.tokens.size, 0);
});
test("áudio: mudança de anfitrião revoga o token pendente", async (t) => {
  const f = await fixture(t),
    token = await f.token();
  const transferred = once(f.guest, "room:state");
  f.host.disconnect();
  await transferred;
  assert.equal((await f.upload(token)).status, 403);
  assert.equal((await emit(f.guest, "audio:token")).ok, true);
});
