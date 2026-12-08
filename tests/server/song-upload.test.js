import test from "node:test";
import assert from "node:assert/strict";
import {
  lyricsFromText,
  candidateLyrics,
  uploadError,
} from "../../public/js/app/upload-utils.js";
import { validateSong, Rooms } from "../../server/rooms.js";

test("letra colada: distingue texto simples de LRC com ou sem centésimos", () => {
  assert.deepEqual(lyricsFromText("  A gente canta junto\nNa mesma canção  "), {
    text: "A gente canta junto\nNa mesma canção",
  });
  for (const text of [
    "[00:12] Primeira linha",
    "[00:12.50] Primeira linha\n[01:20.123] Outra linha",
    "[ar:Artista]\n[03:10] Refrão",
  ])
    assert.deepEqual(lyricsFromText(text), { lrc: text });
  assert.throws(() => lyricsFromText(" "), /Cole a letra/);
  assert.throws(() => lyricsFromText("a".repeat(20001)), /20.000/);
  assert.equal(lyricsFromText("a".repeat(20000)).text.length, 20000);
});
test("busca: prefere letra sincronizada, preserva texto simples e rejeita resultado vazio", () => {
  assert.deepEqual(
    candidateLyrics({ synced: true, lrc: "[00:01] Oi", text: "Oi" }),
    { lrc: "[00:01] Oi" },
  );
  assert.deepEqual(candidateLyrics({ synced: false, text: "Olá" }), {
    text: "Olá",
  });
  assert.throws(() => candidateLyrics(null), /Escolha uma versão/);
  assert.throws(
    () => candidateLyrics({ synced: false, text: null }),
    /não contém letra/,
  );
  assert.throws(
    () => candidateLyrics({ synced: false, text: "x".repeat(20001) }),
    /20.000/,
  );
});
test("erros da análise e da busca têm instruções em português", () => {
  assert.match(
    uploadError({ code: "no-melody" }),
    /Não encontramos voz cantada neste áudio/,
  );
  assert.match(
    uploadError({ code: "decode-failed" }),
    /Formato de áudio não suportado/,
  );
  assert.match(uploadError({ code: "lyrics-offline" }), /Colar letra/);
  assert.match(uploadError({ name: "AbortError" }), /cancelada/);
});
test("música própria com 400 linhas de 80 caracteres passa na validação e mantém resumo pequeno", () => {
  const text =
    "Uma letra comprida para cantar junto com todos os amigos nesta mesma noite de luar";
  const song = {
    id: "custom-long",
    title: "Nossa música",
    artist: "Nossa galera",
    difficulty: "médio",
    bpm: 0,
    duration: 1200,
    audio: null,
    range: { minMidi: 60, maxMidi: 67 },
    notes: [],
    lines: [],
  };
  for (let i = 0; i < 400; i++) {
    song.notes.push({
      index: i,
      line: i,
      start: i * 3,
      end: i * 3 + 2,
      midi: 60,
      lyric: text,
      velocity: 0.75,
    });
    song.lines.push({
      index: i,
      start: i * 3,
      end: i * 3 + 2,
      text,
      noteIndexes: [i],
    });
  }
  assert.equal(validateSong(song).lines.length, 400);
  const rooms = new Rooms(),
    room = rooms.create("host", "Ana");
  rooms.select("host", song, { custom: true });
  assert.ok(Buffer.byteLength(JSON.stringify(rooms.state(room))) < 1000);
});
