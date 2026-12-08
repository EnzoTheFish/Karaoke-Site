import test from "node:test";
import assert from "node:assert/strict";
import {
  StableOctave,
  songOctaveOffset,
} from "../../public/js/app/pitch-view.js";
import { drawTrack } from "../../public/js/app/canvas.js";

test("oitava estável: troca de alvo de sete semitons não cria pico na voz", () => {
  const view = new StableOctave();
  for (let i = 0; i < 90; i++) assert.equal(view.add(i / 45, 60, 60), 60);
  for (let i = 90; i < 100; i++) assert.equal(view.add(i / 45, 60, 67), 60);
  for (let i = 100; i < 180; i++) assert.equal(view.add(i / 45, 67, 67), 67);
  assert.equal(view.offset, 0);
});
test("oitava estável: voz grave usa um só deslocamento inclusive sem alvo", () => {
  const view = new StableOctave();
  assert.equal(view.offset, 0);
  for (let i = 0; i < 90; i++) view.add(i / 45, 48, 60);
  assert.equal(view.offset, 12);
  assert.equal(view.add(2, 48, 67), 60);
  assert.equal(view.add(2.01, 49, null), 61);
  assert.equal(view.add(2.02, null, null), null);
});
test("resultado calcula deslocamento único na música inteira, sem dobrar transições", () => {
  const song = {
    notes: [
      { start: 0, end: 1, midi: 60 },
      { start: 1, end: 2, midi: 67 },
    ],
  };
  const points = Array.from({ length: 20 }, (_, i) => [
    i / 10,
    i < 12 ? 60 : 67,
  ]);
  assert.equal(songOctaveOffset(song, points), 0);
  assert.equal(
    songOctaveOffset(
      song,
      points.map(([t, m]) => [t, m - 12]),
    ),
    12,
  );
  assert.equal(songOctaveOffset(song, [[0, null]]), 0);
});
test("cor das barras depende do julgamento; um frame afinado só adiciona brilho", () => {
  const colors = [],
    context = new Proxy(
      {
        fill() {
          colors.push(this.fillStyle);
        },
        measureText() {
          return { width: 0 };
        },
      },
      {
        get(target, key) {
          return target[key] ?? (() => {});
        },
      },
    );
  const canvas = {
    width: 640,
    height: 300,
    getBoundingClientRect: () => ({ width: 640, height: 300 }),
    getContext: () => context,
  };
  globalThis.devicePixelRatio = 1;
  const song = {
    range: { minMidi: 60, maxMidi: 67 },
    notes: [{ index: 0, start: 0, end: 1, midi: 60 }],
  };
  for (const [rating, expected] of [
    ["perfeito", "#55e0be"],
    ["ótimo", "#55e0be"],
    ["bom", "#55e0be"],
    ["ok", "#fbbf24"],
    ["errou", "#874e60"],
    [undefined, "#c4a2ff"],
  ]) {
    colors.length = 0;
    drawTrack(
      canvas,
      song,
      0.5,
      [],
      new Map(),
      [],
      new Map(rating ? [[0, rating]] : []),
      { hit: true, target: { index: 0 } },
    );
    assert.equal(colors[0], expected);
  }
});
