// Letras: leitura de LRC/texto, divisão silábica (português), busca no LRCLIB e alinhamento
// das sílabas com as notas extraídas do áudio. Funções puras exceto searchLyrics (usa fetch).

import { median } from './dsp.js';

// ------------------------------------------------------------------ leitura

const TIME_TAG = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;

/** true se o texto parece LRC (linhas com [mm:ss.xx]). */
export function isLrc(text) {
  return /^\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/m.test(String(text || ''));
}

/**
 * Lê LRC. Retorna linhas com texto e horário; linhas vazias do LRC viram fim de trecho.
 * @returns {Array<{start:number, end:number|null, text:string}>}
 */
export function parseLrc(lrc) {
  const entries = [];
  let offset = 0;
  for (const raw of String(lrc || '').split(/\r?\n/)) {
    const off = /^\s*\[offset:\s*([+-]?\d+)\s*\]/i.exec(raw);
    if (off) {
      offset = Number(off[1]) / 1000;
      continue;
    }
    const times = [];
    let m;
    TIME_TAG.lastIndex = 0;
    let last = 0;
    while ((m = TIME_TAG.exec(raw))) {
      times.push(Number(m[1]) * 60 + Number(m[2].replace(':', '.')));
      last = TIME_TAG.lastIndex;
    }
    if (!times.length) continue;
    const text = cleanLine(raw.slice(last).replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, ''));
    for (const t of times) entries.push({ time: Math.max(0, t - offset), text });
  }
  entries.sort((a, b) => a.time - b.time);
  const lines = [];
  entries.forEach((e, i) => {
    if (!e.text) return;
    const next = entries[i + 1];
    lines.push({ start: e.time, end: next ? next.time : null, text: e.text });
  });
  return lines;
}

/** Texto simples → linhas (ignora vazias e marcações tipo [Refrão]). */
export function parseTextLyrics(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => cleanLine(l.replace(/^\s*\[[^\]]*\]\s*$/, '')))
    .filter(Boolean)
    .map((t) => ({ start: null, end: null, text: t }));
}

function cleanLine(s) {
  return s
    .replace(/[\u0000-\u001f​-‏‪-‮⁠﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

// ------------------------------------------------------------ silabação

const VOWELS = 'aeiouáéíóúâêôãõàüyAEIOUÁÉÍÓÚÂÊÔÃÕÀÜY';
const isVowel = (c) => VOWELS.includes(c);
const ONSET_CLUSTERS = new Set(['pr', 'br', 'tr', 'dr', 'cr', 'gr', 'fr', 'vr', 'pl', 'bl', 'cl', 'gl', 'fl', 'tl', 'ch', 'lh', 'nh']);
const STRONG = 'aeoáéóâêôãõàAEOÁÉÓÂÊÔÃÕÀ';

/** Duas vogais seguidas ficam na mesma sílaba (ditongo)? */
function isDiphthong(a, b, nextChar) {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if ('ãõ'.includes(x) && 'eo'.includes(y)) return true; // mãe, pão, põe
  if ('íú'.includes(y)) return false; // saída, baú → hiato
  if ('iu'.includes(y) && !'iu'.includes(x)) {
    // ditongo decrescente (pai, meu), mas "ainda", "ruim", "rainha" → hiato antes de nh/m/n+cons
    if (nextChar && /[nm]/i.test(nextChar)) return false;
    return true;
  }
  if (x === 'i' && y === 'u') return true; // viu
  if (x === 'u' && y === 'i') return true; // fui
  return false;
}

/** Divide uma palavra em sílabas (regras do português; aproximado, suficiente para cantar). */
export function syllabify(word) {
  const w = String(word);
  const letters = [...w];
  const lower = w.toLowerCase();
  const isLetter = (c) => /\p{L}/u.test(c);
  // núcleos vocálicos
  const groups = []; // [inicio, fim) de cada núcleo
  for (let i = 0; i < letters.length; i++) {
    if (!isVowel(letters[i]) || !isLetter(letters[i])) continue;
    // "qu"/"gu" + e/i: o u não é núcleo
    if ('uü'.includes(lower[i]) && i > 0 && 'qg'.includes(lower[i - 1]) && i + 1 < letters.length && isVowel(letters[i + 1])) continue;
    const g = groups[groups.length - 1];
    if (g && g[1] === i && isDiphthong(letters[i - 1], letters[i], letters[i + 1])) {
      // tritongo/ditongo: estende o núcleo
      g[1] = i + 1;
    } else {
      groups.push([i, i + 1]);
    }
  }
  if (groups.length <= 1) return [w];
  const cuts = [];
  for (let g = 0; g < groups.length - 1; g++) {
    const a = groups[g][1];
    const b = groups[g + 1][0];
    const cons = lower.slice(a, b).replace(/[^\p{L}]/gu, '');
    let cut;
    if (cons.length === 0) cut = a; // hiato
    else if (cons.length === 1) cut = b - 1;
    else {
      const lastTwo = cons.slice(-2);
      if (ONSET_CLUSTERS.has(lastTwo) || lastTwo === 'qu' || lastTwo === 'gu') cut = b - 2;
      else cut = b - 1;
    }
    cuts.push(cut);
  }
  const out = [];
  let start = 0;
  for (const c of cuts) {
    if (c > start) out.push(letters.slice(start, c).join(''));
    start = Math.max(start, c);
  }
  out.push(letters.slice(start).join(''));
  return out.filter((s) => s.length);
}

/** Linha de letra → sílabas; a última sílaba de cada palavra leva espaço final. */
export function lineToSyllables(text) {
  const out = [];
  for (const word of String(text).trim().split(/\s+/).filter(Boolean)) {
    const parts = syllabify(word);
    parts.forEach((p, i) => out.push(i === parts.length - 1 ? `${p} ` : p));
  }
  return out;
}

// --------------------------------------------------------------- busca

const LRCLIB = 'https://lrclib.net/api/search';

/**
 * Busca letras no LRCLIB (banco aberto). Retorna até 8 candidatos, melhores primeiro.
 */
export async function searchLyrics({ title, artist, duration } = {}, { fetchImpl = globalThis.fetch, signal } = {}) {
  const t = String(title || '').trim();
  const a = String(artist || '').trim();
  if (!t) return [];
  const params = new URLSearchParams(a ? { track_name: t, artist_name: a } : { q: t });
  let list;
  try {
    const res = await fetchImpl(`${LRCLIB}?${params}`, { signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    list = await res.json();
    if (!list.length && a) {
      const res2 = await fetchImpl(`${LRCLIB}?${new URLSearchParams({ q: `${a} ${t}` })}`, { signal });
      if (res2.ok) list = await res2.json();
    }
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    const err = new Error('Não foi possível consultar o banco de letras agora.');
    err.code = 'lyrics-offline';
    err.cause = e;
    throw err;
  }
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  return (Array.isArray(list) ? list : [])
    .filter((r) => !r.instrumental && (r.syncedLyrics || r.plainLyrics))
    .map((r) => {
      let rank = r.syncedLyrics ? 0 : 20;
      if (Number.isFinite(duration) && Number.isFinite(r.duration)) rank += Math.min(30, Math.abs(r.duration - duration));
      if (a && norm(r.artistName) !== norm(a)) rank += 5;
      if (norm(r.trackName) !== norm(t)) rank += 3;
      return {
        id: r.id,
        title: String(r.trackName || ''),
        artist: String(r.artistName || ''),
        album: String(r.albumName || ''),
        duration: Number(r.duration) || null,
        synced: !!r.syncedLyrics,
        lrc: r.syncedLyrics || null,
        text: r.plainLyrics || null,
        rank,
      };
    })
    .sort((x, y) => x.rank - y.rank)
    .slice(0, 8)
    .map(({ rank, ...r }) => r);
}

/** "Artista - Título (Official Video).mp3" → { artist, title } */
export function guessTitleArtist(fileName) {
  let base = String(fileName || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ');
  base = base
    .replace(/[([{][^)\]}]*(official|oficial|video|vídeo|clipe|lyric|letra|audio|áudio|hd|4k|remaster)[^)\]}]*[)\]}]/gi, '')
    .replace(/^\s*\d{1,3}\s*[-.]\s+/, '') // número da faixa
    .replace(/\s+/g, ' ')
    .trim();
  const parts = base.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  return { artist: '', title: base };
}

// ----------------------------------------------------------- alinhamento

/** Janelas de canto [início, fim] a partir de linhas LRC (estima o fim quando falta ou é longo demais). */
export function lrcWindows(lines) {
  return lines.map((l) => {
    const syl = lineToSyllables(l.text).length;
    const est = Math.max(1.2, syl * 0.38 + 0.6);
    const end = l.end == null ? l.start + est : Math.min(l.end, l.start + Math.max(est * 1.8, 2.5));
    return [l.start - 0.15, end + 0.15];
  });
}

/**
 * Distribui linhas de letra SEM horários pelas frases cantadas detectadas
 * (proporcional ao número de sílabas, preferindo cortar em pausas).
 */
export function placeTextLines(lines, notes) {
  if (!notes.length || !lines.length) return lines.map((l) => ({ ...l, start: null, end: null }));
  const syl = lines.map((l) => Math.max(1, lineToSyllables(l.text).length));
  const totalSyl = syl.reduce((a, b) => a + b, 0);
  const durs = notes.map((n) => n.end - n.start);
  const totalDur = durs.reduce((a, b) => a + b, 0);
  const cum = [0];
  for (const d of durs) cum.push(cum[cum.length - 1] + d);
  const out = [];
  let from = 0;
  let acc = 0;
  for (let i = 0; i < lines.length; i++) {
    acc += syl[i];
    let to;
    if (i === lines.length - 1) to = notes.length;
    else {
      const minTo = from + 1;
      const maxTo = notes.length - (lines.length - 1 - i);
      let best = Math.min(Math.max(minTo, from + 1), maxTo);
      let bestCost = Infinity;
      for (let j = minTo; j <= maxTo; j++) {
        const gap = j < notes.length ? notes[j].start - notes[j - 1].end : 1;
        // cada sílaba costuma ser uma nota: mistura fração de notas (70%) e de duração (30%)
        const frac = 0.7 * (j / notes.length) + 0.3 * (cum[j] / (totalDur || 1));
        const cost = Math.abs(frac - acc / totalSyl) - Math.min(gap, 1.2) * 0.06;
        if (cost < bestCost) {
          bestCost = cost;
          best = j;
        }
      }
      to = best;
    }
    if (to <= from) out.push({ ...lines[i], start: null, end: null });
    else out.push({ ...lines[i], start: notes[from].start - 0.05, end: notes[to - 1].end + 0.05 });
    from = Math.max(from, to);
  }
  return out;
}

/**
 * Junta letra e notas: cada sílaba ganha uma nota (notas extras viram continuação com letra vazia;
 * faltando notas, as mais longas são divididas). Notas fora das linhas são descartadas.
 * @param {Array<{start:number|null, end:number|null, text:string}>} lines com horários
 * @param {Array<{start:number,end:number,midi:number,velocity:number}>} notes
 * @returns {{notes:object[], lines:object[]}}
 */
export function alignLyrics(lines, notes, { duration = Infinity } = {}) {
  // Linhas presas dentro da música (tempos nunca negativos nem além do fim).
  const maxT = Number.isFinite(duration) ? duration : Infinity;
  lines = lines
    .filter((l) => l.start == null || (l.start < maxT - 0.05 && (l.end == null || l.end > 0)))
    .map((l) => (l.start == null ? l : { ...l, start: Math.max(0, l.start), end: l.end == null ? null : Math.min(maxT, l.end) }));
  const outNotes = [];
  const outLines = [];
  const used = new Set();
  const fallbackMidi = notes.length ? median(notes.map((n) => n.midi)) : 60;
  let lastMidi = fallbackMidi;

  lines.forEach((line) => {
    const syllables = lineToSyllables(line.text);
    if (!syllables.length || line.start == null) return;
    const a = line.start;
    const b = line.end ?? a + Math.max(1.2, syllables.length * 0.38);
    let mine = [];
    notes.forEach((n, k) => {
      const mid = (n.start + n.end) / 2;
      if (!used.has(k) && mid >= a - 0.1 && mid < b + 0.1) {
        mine.push({ ...n });
        used.add(k);
      }
    });
    // Nunca volta no tempo: a linha começa depois da última nota já colocada.
    const cursor = outNotes.length ? outNotes[outNotes.length - 1].end : 0;
    mine = mine
      .map((n) => ({ ...n, start: Math.max(n.start, cursor) }))
      .filter((n) => n.end - n.start >= 0.03);
    if (!mine.length) {
      // Voz não detectada: notas na altura da última nota, espalhadas pela linha.
      const from = Math.max(a, cursor);
      const span = Math.max(0.3, Math.min(Math.max(b, from + 0.3) - from, syllables.length * 0.4));
      const d = span / syllables.length;
      mine = syllables.map((_, i) => ({ start: from + i * d, end: from + (i + 1) * d - Math.min(0.02, d * 0.2), midi: lastMidi, velocity: 0.6 }));
    }
    // Faltam notas: divide as mais longas.
    while (mine.length < syllables.length) {
      let li = 0;
      for (let i = 1; i < mine.length; i++) if (mine[i].end - mine[i].start > mine[li].end - mine[li].start) li = i;
      const n = mine[li];
      const mid = (n.start + n.end) / 2;
      if (n.end - n.start < 0.1) break;
      mine.splice(li, 1, { ...n, end: mid - 0.01 }, { ...n, start: mid });
    }
    // Quais notas começam sílaba: a primeira + as de ataque mais forte (pausa antes / mudança de tom).
    const starts = new Set([0]);
    if (mine.length > syllables.length) {
      const strength = mine.map((n, i) => (i === 0 ? Infinity : Math.max(0, n.start - mine[i - 1].end) * 4 + Math.min(3, Math.abs(n.midi - mine[i - 1].midi)) * 0.2 + 0.01 * (n.end - n.start)));
      const order = strength.map((s, i) => [s, i]).filter(([, i]) => i > 0).sort((x, y) => y[0] - x[0]);
      for (const [, i] of order.slice(0, syllables.length - 1)) starts.add(i);
    } else {
      for (let i = 1; i < mine.length; i++) starts.add(i);
    }
    const lineIndex = outLines.length;
    const noteIndexes = [];
    let s = 0;
    const assigned = mine.map((n, i) => {
      let lyric = '';
      if (starts.has(i) && s < syllables.length) lyric = syllables[s++];
      return { ...n, lyric };
    });
    // Sílabas que sobraram (notas curtas demais para dividir) vão para a última nota.
    if (s < syllables.length) assigned[assigned.length - 1].lyric += syllables.slice(s).join('');
    for (const n of assigned) {
      noteIndexes.push(outNotes.length);
      outNotes.push({
        index: outNotes.length,
        start: round2(n.start),
        end: round2(Math.max(n.end, n.start + 0.05)),
        midi: n.midi,
        lyric: n.lyric,
        line: lineIndex,
        velocity: n.velocity ?? 0.6,
      });
      lastMidi = n.midi;
    }
    const first = outNotes[noteIndexes[0]];
    const last = outNotes[noteIndexes[noteIndexes.length - 1]];
    outLines.push({ index: lineIndex, start: first.start, end: last.end, text: assigned.map((n) => n.lyric).join('').trim(), noteIndexes });
  });

  return sanitizeAligned(outNotes, outLines, maxT);
}

/**
 * Rede de segurança: notas em ordem, sem sobreposição, com duração positiva e dentro da música.
 * Notas que não cabem antes do fim são descartadas (e linhas que ficarem vazias também).
 */
export function sanitizeAligned(notes, lines, maxT = Infinity) {
  let prevEnd = 0;
  for (const n of notes) {
    n.start = round2(Math.max(0, n.start, prevEnd));
    n.end = round2(Math.max(n.end, n.start + 0.03));
    if (n.end - n.start < 0.03) n.end = round2(n.start + 0.03);
    prevEnd = n.end;
  }
  const keep = notes.filter((n) => n.end <= maxT + 1e-9);
  const newIndex = new Map();
  const outNotes = keep.map((n, i) => {
    newIndex.set(n, i);
    return n;
  });
  const outLines = [];
  for (const l of lines) {
    const idx = l.noteIndexes.map((k) => notes[k]).filter((n) => newIndex.has(n));
    if (!idx.length) continue;
    const lineIndex = outLines.length;
    for (const n of idx) n.line = lineIndex;
    outLines.push({
      index: lineIndex,
      start: idx[0].start,
      end: idx[idx.length - 1].end,
      text: idx.map((n) => n.lyric).join('').trim(),
      noteIndexes: idx.map((n) => newIndex.get(n)),
    });
  }
  // Notas cuja linha sumiu não deveriam existir; refaz a numeração final.
  const inLine = new Set(outLines.flatMap((l) => l.noteIndexes));
  const finalNotes = [];
  const remap = new Map();
  outNotes.forEach((n, i) => {
    if (!inLine.has(i)) return;
    remap.set(i, finalNotes.length);
    finalNotes.push({ ...n, index: finalNotes.length });
  });
  for (const l of outLines) l.noteIndexes = l.noteIndexes.map((k) => remap.get(k));
  return { notes: finalNotes, lines: outLines };
}

function round2(x) {
  return Math.round(x * 100) / 100;
}
