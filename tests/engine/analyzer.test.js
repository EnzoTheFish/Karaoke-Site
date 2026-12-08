import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractContour, smoothContour, contourToNotes, ANALYSIS_RATE } from '../../public/js/engine/analyzer.js';
import { normalizeSong } from '../../public/js/engine/song.js';
import { loadSongFile, renderSinger, runPipeline } from './helpers.js';

test('áudio original → notas: recupera melodia e dinâmica da gravação', async () => {
  const song = loadSongFile('brilha-estrelinha');
  // "Gravação original": voz com dinâmica (forte = mais alto)
  const audio = renderSinger(song, { sampleRate: ANALYSIS_RATE, ampFor: (n) => 0.05 + 0.4 * n.velocity, noise: 0.001 });
  const contour = smoothContour(await extractContour(audio, ANALYSIS_RATE));
  const { notes, lines } = contourToNotes(contour);

  // Notas repetidas iguais (ex.: "Bri-lha" em C4 C4) podem se fundir; o importante é a melodia.
  assert.ok(notes.length >= song.notes.length * 0.6 && notes.length <= song.notes.length * 1.1, `${notes.length} notas`);
  assert.ok(lines.length >= 3);
  let matched = 0;
  for (const n of notes) {
    const mid = (n.start + n.end) / 2;
    const ref = song.notes.find((r) => r.start - 0.05 <= mid && mid <= r.end + 0.05);
    if (ref && Math.abs(n.midi - ref.midi) < 0.3) matched++;
  }
  assert.ok(matched / notes.length > 0.9, `apenas ${matched}/${notes.length} notas com o tom certo`);
  const loud = notes.filter((n) => n.start > song.lines[4].start - 0.1);
  const soft = notes.filter((n) => n.start > song.lines[2].start - 0.1 && n.end < song.lines[3].end + 0.1);
  const avg = (a) => a.reduce((s, n) => s + n.velocity, 0) / a.length;
  assert.ok(avg(loud) > avg(soft), `dinâmica: forte ${avg(loud)} vs suave ${avg(soft)}`);

  // A música gerada é jogável: cantar igual à gravação pontua alto.
  const generated = normalizeSong({ id: 'custom-test', title: 't', notes, lines, duration: song.duration });
  const { state } = runPipeline(generated, renderSinger(song, { sampleRate: 48000, ampFor: (n) => 0.05 + 0.4 * n.velocity }));
  assert.ok(state.score >= 8500, `score ${state.score}`);
});
