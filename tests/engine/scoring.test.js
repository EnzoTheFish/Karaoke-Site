import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScoreTracker, pitchFrameScore, ratingFor, gradeFor } from '../../public/js/engine/scoring.js';
import { loadSongFile, renderSinger, runPipeline } from './helpers.js';

const song = loadSongFile('ode-alegria');
const sr = 48000;
const cache = new Map();
function sing(opts = {}, id = 'ode-alegria') {
  const key = id + JSON.stringify(opts, (k, v) => (typeof v === 'function' ? v.toString() : v));
  if (!cache.has(key)) {
    const s = id === 'ode-alegria' ? song : loadSongFile(id);
    cache.set(key, runPipeline(s, renderSinger(s, { sampleRate: sr, ...opts }), { sampleRate: sr }));
  }
  return cache.get(key);
}

test('funções de avaliação', () => {
  assert.equal(pitchFrameScore(0), 1);
  assert.equal(pitchFrameScore(40), 1);
  assert.equal(pitchFrameScore(120), 0.5);
  assert.equal(pitchFrameScore(-250), 0);
  assert.equal(ratingFor(0.95), 'perfeito');
  assert.equal(ratingFor(0.6), 'bom');
  assert.equal(ratingFor(0.1), 'errou');
  assert.equal(gradeFor(91), 'S');
  assert.equal(gradeFor(10), 'D');
});

test('cantor afinado e no tempo → nota S e quase 10.000 pontos', () => {
  const { state, judgements } = sing();
  assert.equal(judgements.length, song.notes.length);
  assert.equal(state.notesJudged, state.notesTotal);
  assert.ok(state.score >= 9300, `score ${state.score}`);
  assert.equal(state.grade, 'S');
  assert.ok(state.pitch >= 95, `pitch ${state.pitch}`);
  assert.ok(state.ratings.errou === 0, JSON.stringify(state.ratings));
  assert.ok(state.maxCombo >= song.notes.length - 1);
});

test('cantar uma oitava abaixo não é penalizado', () => {
  const ref = sing().state.score;
  const low = sing({ semitoneOffset: -12 }).state.score;
  assert.ok(low >= ref - 300, `oitava abaixo ${low} vs ${ref}`);
});

test('quanto mais desafinado, menor a pontuação', () => {
  const s0 = sing().state.score;
  const s1 = sing({ semitoneOffset: 0.7 }).state.score; // 70 cents
  const s2 = sing({ semitoneOffset: 1.3 }).state.score; // 130 cents
  const s3 = sing({ semitoneOffset: 3 }).state.score;   // 3 semitons
  assert.ok(s0 > s1 && s1 > s2 && s2 > s3, `${s0} > ${s1} > ${s2} > ${s3}`);
  assert.ok(s3 < 2500 && sing({ semitoneOffset: 3 }).state.grade === "D", `3 semitons fora ainda deu ${s3}`);
});

test('pequena variação aleatória de afinação ainda pontua alto', () => {
  const { state } = sing({ jitterCents: 30 });
  assert.ok(state.score >= 8500, `score ${state.score}`);
});

test('atraso de 120 ms é tolerado; atraso de 600 ms é punido', () => {
  const s0 = sing().state;
  const late = sing({ delay: 0.12 }).state;
  const veryLate = sing({ delay: 0.6 }).state;
  assert.ok(late.score >= s0.score - 900, `atraso 120ms ${late.score} vs ${s0.score}`);
  assert.ok(late.timing < s0.timing, 'tempo deveria cair');
  assert.ok(veryLate.score < late.score - 2000, `atraso 600ms ${veryLate.score}`);
});

test('silêncio → zero pontos e nota D', () => {
  const { state } = sing({ skip: () => true });
  assert.equal(state.score, 0);
  assert.equal(state.grade, 'D');
  assert.equal(state.ratings.errou, song.notes.length);
});

test('cantar só metade das notas ≈ metade dos pontos', () => {
  const full = sing().state.score;
  const half = sing({ skip: (n) => n.line % 2 === 1 }).state.score;
  assert.ok(half > full * 0.3 && half < full * 0.65, `metade ${half} de ${full}`);
});

test('decibéis: seguir a dinâmica da música pontua mais volume que inverter', () => {
  // velocity da música: p/mf/f. Cantor A segue (forte onde é forte); cantor B inverte.
  const follow = sing({ ampFor: (n) => 0.05 + 0.5 * n.velocity }).state;
  const invert = sing({ ampFor: (n) => 0.05 + 0.5 * (1.3 - n.velocity) }).state;
  assert.ok(follow.volume > invert.volume + 5, `volume seguindo ${follow.volume} vs invertido ${invert.volume}`);
  assert.ok(follow.score > invert.score, `${follow.score} > ${invert.score}`);
});

test('cantar muito baixo (perto do ruído) perde pontos de volume', () => {
  const normal = sing().state;
  const whisper = runPipeline(song, renderSinger(song, { sampleRate: sr, ampFor: () => 0.004, noise: 0.0005 }), { sampleRate: sr, noiseFloorDb: -58 }).state;
  assert.ok(whisper.score < normal.score, `${whisper.score} < ${normal.score}`);
});

test('música difícil com 3/4 e notas graves também pontua alto quando afinada', () => {
  const { state } = sing({}, 'mangas-verdes');
  assert.ok(state.score >= 9000, `score ${state.score}`);
});

test('ScoreTracker: estado, combo e resultado', () => {
  const t = new ScoreTracker({ id: 'x', notes: [
    { index: 0, start: 0, end: 0.5, midi: 60, velocity: 0.75 },
    { index: 1, start: 0.5, end: 1, midi: 62, velocity: 0.75 },
  ] });
  const judged = [];
  for (let time = 0; time < 1.5; time += 0.02) {
    const midi = time < 0.5 ? 60 : time < 1 ? 62 : null;
    judged.push(...t.addFrame({ time, midi, db: -20, voiced: midi != null }).judgements);
  }
  judged.push(...t.finalize());
  assert.equal(judged.length, 2);
  const r = t.getResult({ finished: true });
  assert.equal(r.finished, true);
  assert.equal(r.perNote.length, 2);
  assert.ok(r.pitchTrace.length > 10);
  assert.equal(r.combo, 2);
  assert.ok(r.score > 8000 && r.score <= 10000, `score ${r.score}`);
});
