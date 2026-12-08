// Análise de um áudio original → música jogável.
// Músicas completas (voz + instrumentos): melody.js realça a voz e extrai a melodia; com letra
// (LRC sincronizado ou texto colado), cada sílaba vira uma nota alinhada (lyrics.js). A referência de
// pontuação passa a ser a própria gravação: tons e decibéis do cantor original.
// extractContour (YIN) continua disponível para áudios só de voz.

import { createPitchDetector } from './pitch.js';
import { bufferDb, clamp, freqToMidi, median } from './dsp.js';
import { normalizeSong } from './song.js';
import { computeSalience, trackMelody, bestWindowShift } from './melody.js';
import { isLrc, parseLrc, parseTextLyrics, lrcWindows, placeTextLines, alignLyrics, guessTitleArtist } from './lyrics.js';

export const ANALYSIS_RATE = 16000;

/**
 * Extrai a curva de tom e volume de amostras mono.
 * @returns {Promise<Array<{time:number, midi:number|null, db:number, clarity:number}>>}
 */
export async function extractContour(samples, sampleRate, { hopSize, onProgress, minClarity = 0.8, signal } = {}) {
  const detector = createPitchDetector({ sampleRate, windowSize: Math.round(sampleRate * 0.032), minFreq: 70, maxFreq: 1000 });
  const N = detector.requiredLength;
  const hop = hopSize ?? Math.round(sampleRate * 0.02);
  const frames = [];
  const total = Math.max(0, Math.floor((samples.length - N) / hop));
  let peakDb = -100;
  for (let k = 0; k <= total; k++) {
    if (signal?.aborted) throw new DOMException('Análise cancelada', 'AbortError');
    const start = k * hop;
    const view = samples.subarray(start, start + N);
    if (view.length < N) break;
    const db = bufferDb(view, N - detector.windowSize, detector.windowSize);
    peakDb = Math.max(peakDb, db);
    const { freq, clarity } = detector.detect(view);
    const time = (start + N - detector.windowSize / 2) / sampleRate;
    frames.push({ time, midi: freq && clarity >= minClarity ? freqToMidi(freq) : null, db, clarity });
    if (k % 400 === 0) {
      onProgress?.(k / Math.max(1, total));
      await new Promise((r) => setTimeout(r, 0)); // não travar a interface
    }
  }
  // Silêncio relativo: quadros 35 dB abaixo do pico não contam como voz.
  for (const f of frames) if (f.db < peakDb - 35) f.midi = null;
  onProgress?.(1);
  return frames;
}

/** Filtro de mediana na curva de tom (remove saltos de oitava isolados). */
export function smoothContour(frames, radius = 2) {
  return frames.map((f, i) => {
    if (f.midi == null) return f;
    const vals = [];
    for (let j = i - radius; j <= i + radius; j++) {
      const m = frames[j]?.midi;
      if (m != null) vals.push(m);
    }
    return { ...f, midi: vals.length > radius ? median(vals) : null };
  });
}

/**
 * Segmenta a curva em notas.
 * @returns {{notes: object[], lines: object[]}}
 */
export function contourToNotes(frames, { minNoteDur = 0.12, maxGap = 0.06, splitSemitones = 0.75, lineGap = 0.6, maxLineNotes = 14 } = {}) {
  const raw = [];
  let cur = null;
  const close = () => {
    if (cur && cur.lastTime - cur.start >= minNoteDur - 1e-9) raw.push(cur);
    cur = null;
  };
  const frameDur = frames.length > 1 ? frames[1].time - frames[0].time : 0.02;

  for (const f of frames) {
    if (f.midi == null) {
      if (cur && f.time - cur.lastTime > maxGap) close();
      else if (cur && f.db < median(cur.dbs.slice(-8)) - 6) cur.dipDb = Math.min(cur.dipDb ?? Infinity, f.db);
      continue;
    }
    if (cur) {
      const center = median(cur.midis.slice(-8));
      const level = median(cur.dbs.slice(-8));
      // Ataque de sílaba: volume caiu (vale) e voltou a subir → nova nota, mesmo com o mesmo tom.
      if (cur.dipDb != null && f.db > cur.dipDb + 4 && f.time - cur.start >= minNoteDur) close();
      else if (Math.abs(f.midi - center) > splitSemitones || f.time - cur.lastTime > maxGap + frameDur) close();
      else if (f.db < level - 6) cur.dipDb = Math.min(cur.dipDb ?? Infinity, f.db);
    }
    if (!cur) cur = { start: f.time, lastTime: f.time, midis: [], dbs: [] };
    cur.lastTime = f.time;
    cur.midis.push(f.midi);
    cur.dbs.push(f.db);
  }
  close();

  const peakDb = Math.max(-100, ...raw.map((n) => median(n.dbs)));
  const notes = raw.map((n, index) => ({
    index,
    start: round2(n.start),
    end: round2(n.lastTime + frameDur),
    midi: Math.round(median(n.midis) * 100) / 100,
    lyric: '♪ ',
    line: 0,
    // velocity ↔ dB relativos ao pico (mesma escala de velocityToDb: 18 dB)
    velocity: Math.round(clamp((median(n.dbs) - (peakDb - 18)) / 18) * 100) / 100,
  }));

  // Frases: separa por pausas longas ou excesso de notas.
  const lines = [];
  let line = null;
  notes.forEach((n, i) => {
    const prev = notes[i - 1];
    if (!line || n.start - prev.end > lineGap || line.noteIndexes.length >= maxLineNotes) {
      line = { index: lines.length, start: n.start, end: n.end, text: '', noteIndexes: [] };
      lines.push(line);
    }
    n.line = line.index;
    line.noteIndexes.push(i);
    line.end = n.end;
  });
  for (const l of lines) l.text = l.noteIndexes.map(() => '♪').join(' ');
  return { notes, lines };
}

/**
 * Pipeline puro (testável em Node): canais de áudio → notas + linhas de letra.
 * @param {Float32Array[]} channels 1 ou 2 canais em `sampleRate`
 * @param {object} opts
 * @param {{lrc?:string, text?:string}|null} opts.lyrics
 */
export async function buildSongData(channels, sampleRate, { lyrics = null, onProgress, signal } = {}) {
  const duration = channels[0].length / sampleRate;
  let lyricLines = null;
  let lyricsSource = null;
  if (lyrics?.lrc && isLrc(lyrics.lrc)) {
    lyricLines = parseLrc(lyrics.lrc);
    lyricsSource = 'lrc';
  } else if (lyrics?.text || lyrics?.lrc) {
    const raw = lyrics.text || lyrics.lrc;
    if (isLrc(raw)) {
      lyricLines = parseLrc(raw);
      lyricsSource = 'lrc';
    } else {
      lyricLines = parseTextLyrics(raw);
      lyricsSource = 'text';
    }
  }
  if (lyricLines && !lyricLines.length) {
    lyricLines = null;
    lyricsSource = null;
  }

  const { frames } = await computeSalience(channels, sampleRate, { onProgress, signal });
  const segment = (contour) => contourToNotes(smoothContour(contour), { minNoteDur: 0.08 });
  let shift = 0;
  let contour;
  if (lyricsSource === 'lrc') {
    // 1ª passada livre → acha o deslocamento da letra → 2ª passada só dentro dos trechos com letra.
    const windows = lrcWindows(lyricLines);
    shift = bestWindowShift(trackMelody(frames), windows, { duration });
    contour = trackMelody(frames, { voicedWindows: windows, timeShift: shift });
    lyricLines = lyricLines.map((l) => ({ ...l, start: l.start + shift, end: l.end == null ? null : l.end + shift }));
    lyricLines = lyricLines.map((l, i) => {
      const [, wEnd] = windows[i];
      return { ...l, end: Math.min(l.end ?? Infinity, wEnd + shift) };
    });
  } else {
    contour = trackMelody(frames);
  }
  const base = segment(contour);
  if (!lyricLines) return { ...base, lyricsSource: null, shift: 0 };
  if (lyricsSource === 'text') lyricLines = placeTextLines(lyricLines, base.notes);
  const aligned = alignLyrics(lyricLines, base.notes, { duration });
  return { ...aligned, lyricsSource, shift };
}

/** Decodifica e reamostra para 16 kHz mantendo o estéreo (navegador). */
async function decodeToAnalysisBuffer(arrayBuffer) {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC || !globalThis.OfflineAudioContext) throw new Error('Navegador sem Web Audio API');
  const ctx = new AC();
  let decoded;
  try {
    decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
  } catch (e) {
    const err = new Error('Formato de áudio não suportado.');
    err.code = 'decode-failed';
    err.cause = e;
    throw err;
  } finally {
    ctx.close?.();
  }
  const channels = Math.min(2, decoded.numberOfChannels);
  const length = Math.ceil(decoded.duration * ANALYSIS_RATE);
  const off = new OfflineAudioContext(channels, length, ANALYSIS_RATE);
  const src = off.createBufferSource();
  src.buffer = decoded;
  const hp = off.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 70;
  src.connect(hp).connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  const out = [];
  for (let c = 0; c < channels; c++) out.push(rendered.getChannelData(c));
  return { channels: out, duration: decoded.duration };
}

/**
 * Gera um Song normalizado a partir do áudio original (música completa ou a cappella).
 * @param {File|Blob|ArrayBuffer} input
 * @param {{title?:string, artist?:string, lyrics?:{lrc?:string,text?:string}|null,
 *          onProgress?:(p:number)=>void, signal?:AbortSignal}} [opts]
 */
export async function analyzeAudioToSong(input, { title, artist, lyrics = null, onProgress, signal } = {}) {
  const isBlob = typeof Blob !== 'undefined' && input instanceof Blob;
  const arrayBuffer = isBlob ? await input.arrayBuffer() : input;
  onProgress?.(0);
  const { channels, duration } = await decodeToAnalysisBuffer(arrayBuffer);
  onProgress?.(0.05);
  const { notes, lines, lyricsSource } = await buildSongData(channels, ANALYSIS_RATE, {
    lyrics,
    signal,
    onProgress: (p) => onProgress?.(0.05 + p * 0.9),
  });
  if (notes.length < 3) {
    const err = new Error('Não foi possível detectar uma melodia cantada neste áudio.');
    err.code = 'no-melody';
    throw err;
  }
  const guessed = isBlob && input.name ? guessTitleArtist(input.name) : { title: 'Música enviada', artist: '' };
  const song = normalizeSong({
    id: `custom-${Date.now().toString(36)}`,
    title: (title || guessed.title || 'Música enviada').slice(0, 60),
    artist: (artist || guessed.artist || 'Áudio enviado').slice(0, 60),
    difficulty: 'médio',
    bpm: 0,
    duration,
    notes,
    lines,
  });
  song.lyricsSource = lyricsSource;
  song.audioBlob = isBlob ? input : new Blob([arrayBuffer]);
  onProgress?.(1);
  return song;
}

function round2(x) {
  return Math.round(x * 100) / 100;
}
