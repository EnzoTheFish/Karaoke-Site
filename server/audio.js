import { randomBytes } from "node:crypto";
import { raw } from "express";

export const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const TOKEN_LIFETIME = 5 * 60 * 1000;

export class AudioStore {
  constructor(rooms, now = Date.now) {
    this.rooms = rooms;
    this.now = now;
    this.tokens = new Map();
    this.files = new Map();
    this.byRoom = new Map();
  }
  authorized({ room, host }) {
    return this.rooms.rooms.get(room.code) === room && room.host === host;
  }
  token(host) {
    const room = this.rooms.host(host);
    this.prune();
    for (const [key, value] of this.tokens)
      if (value.room === room) this.tokens.delete(key);
    const token = randomBytes(32).toString("hex");
    this.tokens.set(token, {
      room,
      host,
      expires: this.now() + TOKEN_LIFETIME,
    });
    return token;
  }
  consume(token) {
    const grant = this.tokens.get(token);
    this.tokens.delete(token);
    if (!grant || grant.expires <= this.now() || !this.authorized(grant))
      return null;
    return grant;
  }
  save(grant, buffer, contentType) {
    if (!this.authorized(grant)) return null;
    const previous = this.byRoom.get(grant.room);
    if (previous) this.files.delete(previous);
    const id = randomBytes(16).toString("hex");
    this.files.set(id, { room: grant.room, buffer, contentType });
    this.byRoom.set(grant.room, id);
    return `/api/audio/${id}`;
  }
  owns(room, url) {
    return this.files.get(url.slice("/api/audio/".length))?.room === room;
  }
  prune() {
    for (const [token, grant] of this.tokens) {
      if (grant.expires <= this.now() || !this.authorized(grant))
        this.tokens.delete(token);
    }
    for (const [room, id] of this.byRoom) {
      if (this.rooms.rooms.get(room.code) !== room) {
        this.files.delete(id);
        this.byRoom.delete(room);
      }
    }
  }
}

export function audioRoutes(app, store) {
  app.post(
    "/api/audio",
    (req, res, next) => {
      const grant =
        typeof req.query.token === "string" && store.consume(req.query.token);
      if (!grant)
        return res.status(403).json({
          ok: false,
          error: "Token inválido ou expirado. Peça um novo token ao anfitrião.",
        });
      const contentType = req.get("Content-Type") || "";
      if (!/^audio\/[a-z0-9.+-]+(?:\s*;.*)?$/i.test(contentType))
        return res
          .status(415)
          .json({ ok: false, error: "Envie um arquivo de áudio." });
      req.audioGrant = grant;
      req.audioContentType = contentType;
      next();
    },
    expressRaw(),
    (req, res) => {
      if (!req.body?.length)
        return res
          .status(400)
          .json({ ok: false, error: "O arquivo está vazio." });
      const url = store.save(req.audioGrant, req.body, req.audioContentType);
      if (!url)
        return res.status(403).json({
          ok: false,
          error: "A sala ou o anfitrião mudou durante o envio.",
        });
      res.json({ ok: true, url });
    },
    (err, req, res, next) => {
      if (err.type === "entity.too.large")
        return res
          .status(413)
          .json({ ok: false, error: "O áudio deve ter no máximo 15 MB." });
      if (err.status >= 400 && err.status < 500)
        return res.status(err.status).json({
          ok: false,
          error: "Não foi possível ler o arquivo de áudio.",
        });
      next(err);
    },
  );
  app.get("/api/audio/:id", (req, res) => {
    store.prune();
    const file = store.files.get(req.params.id);
    if (!file)
      return res
        .status(404)
        .json({ ok: false, error: "Áudio não encontrado." });
    res.set({
      "Content-Type": file.contentType,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.send(file.buffer);
  });
}

const expressRaw = () =>
  raw({ type: () => true, limit: MAX_AUDIO_BYTES, inflate: false });
