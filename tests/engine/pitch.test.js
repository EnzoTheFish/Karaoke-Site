import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPitchDetector } from '../../public/js/engine/pitch.js';
import { freqToMidi, foldedCents, midiToName, noteNameToMidi, ampToDb, bufferDb } from '../../public/js/engine/dsp.js';
import { voiceLike } from './helpers.js';

const cents = (a, b) => 1200 * Math.log2(a / b);

for (const sampleRate of [44100, 48000]) {
  test(`YIN detecta tons de voz com erro < 8 cents (${sampleRate} Hz)`, () => {
    const det = createPitchDetector({ sampleRate, minFreq: 70, maxFreq: 1100 });
    for (const f of [82.4, 110, 146.8, 196, 261.6, 329.6, 440, 587.3, 880]) {
      const buf = voiceLike(f, sampleRate, 0.1, { vibratoCents: 0 });
      const { freq, clarity } = det.detect(buf);
      assert.ok(freq, `sem tom para ${f} Hz`);
      assert.ok(Math.abs(cents(freq, f)) < 8, `${f} Hz → ${freq.toFixed(2)} Hz`);
      assert.ok(clarity > 0.9, `clareza baixa ${clarity}`);
    }
  });
}

test('YIN: ruído branco tem clareza baixa', () => {
  const det = createPitchDetector({ sampleRate: 48000 });
  const buf = new Float32Array(det.requiredLength).map(() => Math.random() * 2 - 1);
  const { clarity } = det.detect(buf);
  assert.ok(clarity < 0.8, `clareza ${clarity}`);
});

test('YIN: senoide pura também funciona', () => {
  const sr = 48000;
  const det = createPitchDetector({ sampleRate: sr });
  const buf = new Float32Array(det.requiredLength).map((_, i) => Math.sin((2 * Math.PI * 220 * i) / sr));
  assert.ok(Math.abs(cents(det.detect(buf).freq, 220)) < 3);
});

test('conversões de nota, cents e decibéis', () => {
  assert.equal(Math.round(freqToMidi(440)), 69);
  assert.equal(noteNameToMidi('C4'), 60);
  assert.equal(noteNameToMidi('F#3'), 54);
  assert.equal(noteNameToMidi('Bb4'), 70);
  assert.equal(midiToName(60), 'Dó4');
  assert.equal(midiToName(70), 'Lá#4');
  assert.equal(foldedCents(48, 60), 0); // oitava abaixo = sem erro
  assert.equal(foldedCents(61, 60), 100);
  assert.equal(foldedCents(59.5, 60), -50);
  assert.equal(Math.round(ampToDb(1)), 0);
  assert.equal(Math.round(ampToDb(0.1)), -20);
  const sine = new Float32Array(4800).map((_, i) => Math.sin(i / 10));
  assert.ok(Math.abs(bufferDb(sine, 0, 4800) - -3.01) < 0.1);
});
