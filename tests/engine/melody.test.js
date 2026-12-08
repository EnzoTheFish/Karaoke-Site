import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSalience, trackMelody, fft } from '../../public/js/engine/melody.js';
import { smoothContour, contourToNotes, buildSongData, extractContour } from '../../public/js/engine/analyzer.js';
import { normalizeSong } from '../../public/js/engine/song.js';
import { loadSongFile, renderSinger, runPipeline } from './helpers.js';
import { renderMix, melodyRecall } from './mix-helpers.js';

const SR = 16000;
const fmt = (t) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}`;
const toLrc = (song, shift = 0) => song.lines.map((l) => `[${fmt(Math.max(0, l.start + shift))}] ${l.text}`).join('\n');

test('FFT confere com DFT direta', () => {
  const n = 16;
  const re = Float64Array.from({ length: n }, (_, i) => Math.sin(i) + 0.5 * Math.cos(3 * i));
  const im = new Float64Array(n);
  const ref = [];
  for (let k = 0; k < n; k++) {
    let a = 0, b = 0;
    for (let t = 0; t < n; t++) { a += re[t] * Math.cos((2 * Math.PI * k * t) / n); b -= re[t] * Math.sin((2 * Math.PI * k * t) / n); }
    ref.push([a, b]);
  }
  fft(re, im);
  for (let k = 0; k < n; k++) { assert.ok(Math.abs(re[k] - ref[k][0]) < 1e-9); assert.ok(Math.abs(im[k] - ref[k][1]) < 1e-9); }
});

test('música completa: novo extrator acha a melodia onde o detector antigo falhava', async () => {
  const song = loadSongFile('ode-alegria');
  const [mono] = renderMix(song, { stereo: false });
  const oldNotes = contourToNotes(smoothContour(await extractContour(mono, SR))).notes;
  const old = melodyRecall(song, oldNotes);
  const stereo = renderMix(song, { stereo: true });
  const neu = melodyRecall(song, contourToNotes(smoothContour(trackMelody((await computeSalience(stereo, SR)).frames)), { minNoteDur: 0.08 }).notes);
  const neuMono = melodyRecall(song, contourToNotes(smoothContour(trackMelody((await computeSalience([mono], SR)).frames)), { minNoteDur: 0.08 }).notes);
  assert.ok(old.recall < 0.3, `antigo ${old.recall}`);
  assert.ok(neu.recall >= 0.85 && neu.precision >= 0.8, `estéreo recall ${neu.recall} precisão ${neu.precision}`);
  assert.ok(neuMono.recall >= 0.65, `mono recall ${neuMono.recall}`);
});

for (const id of ['ode-alegria', 'mangas-verdes']) {
  test(`${id}: música completa + letra sincronizada → letra certa, notas certas, jogável`, async () => {
    const song = loadSongFile(id);
    const data = await buildSongData(renderMix(song, { stereo: true }), SR, { lyrics: { lrc: toLrc(song) } });
    assert.equal(data.lyricsSource, 'lrc');
    assert.deepEqual(data.lines.map((l) => l.text), song.lines.map((l) => l.text));
    for (const l of data.lines) assert.equal(l.noteIndexes.map((k) => data.notes[k].lyric).join('').trim(), l.text);
    const m = melodyRecall(song, data.notes);
    assert.ok(m.recall >= 0.85, `recall ${m.recall}`);
    // linhas começam perto do lugar certo
    data.lines.forEach((l, i) => assert.ok(Math.abs(l.start - song.lines[i].start) < 0.35, `linha ${i}: ${l.start} vs ${song.lines[i].start}`));
    // cantar igual ao original pontua alto na música gerada
    const generated = normalizeSong({ id: 'custom-t', title: 't', notes: data.notes, lines: data.lines, duration: song.duration });
    const { state } = runPipeline(generated, renderSinger(song, { sampleRate: 48000 }));
    assert.ok(state.score >= 8000, `score ${state.score}`);
  });
}

test('letra sincronizada de outra versão (1,5 s adiantada) é corrigida automaticamente', async () => {
  const song = loadSongFile('ode-alegria');
  const data = await buildSongData(renderMix(song, { stereo: true }), SR, { lyrics: { lrc: toLrc(song, 1.5) } });
  assert.ok(Math.abs(data.shift + 1.5) <= 0.25, `deslocamento ${data.shift}`);
  data.lines.forEach((l, i) => assert.ok(Math.abs(l.start - song.lines[i].start) < 0.4, `linha ${i}: ${l.start}`));
});

test('letra colada sem horários é distribuída pelas frases cantadas', async () => {
  const song = loadSongFile('ode-alegria');
  const text = song.lines.map((l) => l.text).join('\n');
  const data = await buildSongData(renderMix(song, { stereo: true }), SR, { lyrics: { text } });
  assert.equal(data.lyricsSource, 'text');
  assert.equal(data.lines.length, song.lines.length);
  const close = data.lines.filter((l, i) => Math.abs(l.start - song.lines[i].start) < 1).length;
  assert.ok(close >= song.lines.length * 0.75, `${close}/${song.lines.length} linhas no lugar`);
});

test('instrumentos mais altos que a voz: a letra sincronizada ajuda a achar a melodia', async () => {
  const song = loadSongFile('brilha-estrelinha');
  const mix = renderMix(song, { stereo: false, instrumentGain: 2 });
  const free = melodyRecall(song, (await buildSongData(mix, SR)).notes);
  const guided = melodyRecall(song, (await buildSongData(mix, SR, { lyrics: { lrc: toLrc(song) } })).notes);
  assert.ok(guided.precision > free.precision, `com letra ${guided.precision} vs sem ${free.precision}`);
});

test('música curta com letra no tempo 0: nenhum tempo negativo nem além do fim (bug reportado)', async () => {
  // 5 s, notas 60/64/67/64/60 de 1 s, LRC [00:00] .. [00:04] (reprodução do Codex)
  const song = normalizeSong({ id: 'curta', title: 'c', bpm: 60, offsetBeats: 0, chords: 'C/5',
    lines: [{ melody: 'C4/1 E4/1 G4/1 E4/1 C4/1', lyrics: 'Luz da ci-da-de' }] });
  const lrc = '[00:00.00] Luz\n[00:01.00] da cidade\n[00:02.00] vem\n[00:03.00] cantar\n[00:04.00] aqui';
  for (const stereo of [true, false]) {
    const mix = renderMix(song, { stereo });
    const duration = mix[0].length / SR;
    const data = await buildSongData(mix, SR, { lyrics: { lrc } });
    assert.ok(data.notes.length >= 5);
    for (const n of data.notes) assert.ok(n.start >= 0 && n.end <= duration + 1e-9 && n.end > n.start, JSON.stringify(n));
    for (const l of data.lines) assert.ok(l.start >= 0 && l.end <= duration + 1e-9);
    assert.equal(data.shift, 0);
    assert.deepEqual(data.lines.map((l) => l.text), ['Luz', 'da cidade', 'vem', 'cantar', 'aqui']);
  }
});

test('letra colada de qualquer tamanho sempre gera música aceita pelo servidor (bug "Nota inválida")', async () => {
  const { validateSong } = await import('../../server/rooms.js');
  const { serializeSong } = await import('../../public/js/engine/song.js');
  const song = loadSongFile('ode-alegria');
  const mix = renderMix(song, { stereo: true });
  const duration = mix[0].length / SR;
  const base = song.lines.map((l) => l.text);
  const cases = {
    exata: base,
    'refrões repetidos 3x': [...base, ...base, ...base],
    'versos extras': [...base.slice(0, 4), 'Uma linha que não existe no áudio', 'Outra linha extra bem comprida', ...base.slice(4)],
    metade: base.slice(0, 4),
    'letra enorme': Array.from({ length: 60 }, (_, i) => `Linha número ${i} de uma letra muito longa que alguém colou inteira aqui`),
    'uma linha só': ['Lá lá lá'],
  };
  for (const [name, lines] of Object.entries(cases)) {
    for (const lyrics of [{ text: lines.join('\n') }, { lrc: lines.map((l, i) => `[00:${String(4 + i).padStart(2, '0')}.00] ${l}`).join('\n') }]) {
      const d = await buildSongData(mix, SR, { lyrics });
      const s = normalizeSong({ id: 'custom-x', title: 't', artist: 'a', difficulty: 'médio', bpm: 0, duration, notes: d.notes, lines: d.lines });
      assert.doesNotThrow(() => validateSong(serializeSong(s)), `${name} (${Object.keys(lyrics)[0]})`);
      for (let i = 1; i < s.notes.length; i++) assert.ok(s.notes[i].start >= s.notes[i - 1].end - 1e-9, `${name}: ordem na nota ${i}`);
      for (const l of s.lines) assert.equal(l.noteIndexes.map((k) => s.notes[k].lyric).join('').trim(), l.text);
    }
  }
});
