import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeSong, serializeSong, splitSyllables, parseMelody } from '../../public/js/engine/song.js';

const dir = new URL('../../public/songs/', import.meta.url);
const index = JSON.parse(fs.readFileSync(new URL('index.json', dir), 'utf8'));

test('index.json lista todas as músicas e elas são válidas', () => {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json');
  assert.equal(index.length, files.length);
  for (const entry of index) {
    const song = normalizeSong(JSON.parse(fs.readFileSync(new URL(`${entry.id}.json`, dir), 'utf8')));
    assert.equal(song.id, entry.id);
    assert.ok(song.notes.length > 20);
    assert.ok(song.lines.length > 0);
    assert.ok(['fácil', 'médio', 'difícil'].includes(song.difficulty));
    for (let i = 1; i < song.notes.length; i++) {
      assert.ok(song.notes[i].start >= song.notes[i - 1].end - 1e-9, `${entry.id}: notas sobrepostas em ${i}`);
    }
    for (const line of song.lines) {
      const text = line.noteIndexes.map((k) => song.notes[k].lyric).join('').trim();
      assert.equal(text, line.text);
    }
    assert.ok(song.duration > song.notes.at(-1).end);
    // Song normalizado é serializável e renormaliza igual (para enviar pelo socket)
    const again = normalizeSong(JSON.parse(JSON.stringify(serializeSong(song))));
    assert.deepEqual(again.notes, song.notes);
    assert.deepEqual(again.lines, song.lines);
  }
});

test('sílabas e melodia', () => {
  assert.deepEqual(splitSyllables('Bri-lha, bri-lha_es-tre-li-nha'), ['Bri', 'lha, ', 'bri', 'lha es', 'tre', 'li', 'nha ']);
  assert.deepEqual(parseMelody('C4/1 R/0.5 F#3/1.5'), [{ midi: 60, beats: 1 }, { midi: null, beats: 0.5 }, { midi: 54, beats: 1.5 }]);
  assert.throws(() => normalizeSong({ id: 'x', title: 'x', bpm: 100, lines: [{ melody: 'C4/1 D4/1', lyrics: 'um' }] }), /2 notas e 1 sílabas/);
});
