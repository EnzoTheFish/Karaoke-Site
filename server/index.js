import express from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Rooms } from "./rooms.js";
import { normalizeSong } from "../public/js/engine/song.js";
import { AudioStore, audioRoutes } from "./audio.js";

export function createApp({ now = Date.now } = {}) {
  const app = express(),
    http = createServer(app),
    rooms = new Rooms({ now });
  const io = new Server(http, { maxHttpBufferSize: 1100000, cors: false });
  const audio = new AudioStore(rooms, now);
  app.disable("x-powered-by");
  audioRoutes(app, audio);
  app.get("/favicon.ico", (_, res) => res.redirect("/assets/favicon.svg"));
  app.use(express.static(fileURLToPath(new URL("../public", import.meta.url))));
  const state = (r) => io.to(r.code).emit("room:state", rooms.state(r));
  const results = (r) => {
    io.to(r.code).emit("game:results", rooms.scores(r));
    state(r);
  };
  io.on("connection", (socket) => {
    const limits = new Map();
    const on = (event, limit, fn) =>
      socket.on(event, async (payload, ack) => {
        if (typeof payload === "function") {
          ack = payload;
          payload = undefined;
        }
        const reply = typeof ack === "function" ? ack : () => {};
        try {
          const t = now(),
            bucket = limits.get(event) || { at: t, count: 0 };
          if (t - bucket.at >= 1000) {
            bucket.at = t;
            bucket.count = 0;
          }
          limits.set(event, bucket);
          if (++bucket.count > limit)
            throw new Error("Muitas solicitações. Aguarde um instante.");
          await fn(payload, reply);
        } catch (e) {
          reply({ ok: false, error: e.message });
          socket.emit("room:error", { message: e.message });
        }
      });
    on("time:ping", 20, (p, ack) => {
      if (!Number.isFinite(p?.clientTime)) throw new Error("Relógio inválido.");
      ack({ clientTime: p.clientTime, serverTime: now() });
    });
    for (const event of ["room:create", "room:join"])
      on(event, 3, (p, ack) => {
        const r =
          event === "room:create"
            ? rooms.create(socket.id, p?.name)
            : rooms.join(socket.id, p?.code, p?.name);
        socket.join(r.code);
        ack({ ok: true, code: r.code, playerId: socket.id });
        state(r);
      });
    const leave = () => {
      const code = rooms.members.get(socket.id);
      const r = rooms.leave(socket.id);
      audio.prune();
      if (code) socket.leave(code);
      if (r) {
        state(r);
        if (r.phase === "results") results(r);
      }
    };
    on("room:leave", 3, leave);
    socket.on("disconnect", leave);
    on("room:ready", 4, (p) => state(rooms.ready(socket.id, p?.ready)));
    on("audio:token", 2, (_, ack) =>
      ack({ ok: true, token: audio.token(socket.id) }),
    );
    on("room:selectSong", 2, async (p, ack) => {
      const current = rooms.host(socket.id);
      let song = p?.customSong;
      if (!song) {
        if (typeof p?.songId !== "string" || !/^[\w-]{1,80}$/.test(p.songId))
          throw new Error("Música inválida.");
        const list = JSON.parse(
          await readFile(
            new URL("../public/songs/index.json", import.meta.url),
            "utf8",
          ),
        );
        if (!list.some((s) => s.id === p.songId))
          throw new Error("Música não encontrada.");
        song = normalizeSong(
          JSON.parse(
            await readFile(
              new URL(`../public/songs/${p.songId}.json`, import.meta.url),
              "utf8",
            ),
          ),
        );
      }
      if (
        typeof song.audio === "string" &&
        song.audio.startsWith("/api/audio/") &&
        !audio.owns(current, song.audio)
      )
        throw new Error("O áudio não pertence a esta sala ou foi substituído.");
      const r = rooms.select(socket.id, song, { custom: !!p?.customSong });
      state(r);
      ack({ ok: true });
    });
    on("game:start", 2, (_, ack) => {
      const r = rooms.start(socket.id);
      state(r);
      io.to(r.code).emit("game:starting", {
        startAtServer: r.startAtServer,
        song: r.song,
      });
      ack({ ok: true });
    });
    on("game:score", 7, (p) => rooms.score(socket.id, p));
    on("game:pitch", 12, (p) => {
      const r = rooms.get(socket.id);
      if (
        !["countdown", "playing"].includes(r.phase) ||
        !Number.isFinite(p?.t) ||
        p.t < -10 ||
        p.t > r.song.duration + 10 ||
        !(
          p.midi === null ||
          (Number.isFinite(p.midi) && p.midi >= 0 && p.midi <= 127)
        )
      )
        throw new Error("Tom inválido.");
      socket
        .to(r.code)
        .emit("game:pitch", { playerId: socket.id, t: p.t, midi: p.midi });
    });
    on("game:finish", 2, (p) => {
      if (Buffer.byteLength(JSON.stringify(p)) > 1024 * 1024)
        throw new Error("Resultado muito grande.");
      const r = rooms.finish(socket.id, p);
      if (r.phase === "results") results(r);
    });
    on("chat:send", 3, (p) => {
      const r = rooms.get(socket.id);
      if (typeof p?.text !== "string" || !p.text.trim() || p.text.length > 200)
        throw new Error("Mensagem deve ter entre 1 e 200 caracteres.");
      io.to(r.code).emit("chat:message", {
        playerId: socket.id,
        name: r.players.find((p) => p.id === socket.id).name,
        text: p.text.trim(),
        at: now(),
      });
    });
  });
  const timer = setInterval(() => {
    audio.prune();
    for (const r of rooms.rooms.values()) {
      const before = r.phase;
      rooms.tick(r);
      if (r.phase === "results" && before !== "results") results(r);
      else if (r.phase !== before) state(r);
      if (["playing", "countdown"].includes(r.phase))
        io.to(r.code).emit("game:scores", rooms.scores(r));
    }
  }, 250);
  timer.unref();
  return {
    app,
    http,
    io,
    rooms,
    audio,
    close: () =>
      new Promise((resolve) => {
        clearInterval(timer);
        io.close(() => http.close(() => resolve()));
      }),
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { http } = createApp();
  http.listen(Number(process.env.PORT) || 3000, "0.0.0.0", () =>
    console.log(`Canta Junto em http://localhost:${process.env.PORT || 3000}`),
  );
}
