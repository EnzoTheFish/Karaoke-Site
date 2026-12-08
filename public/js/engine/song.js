// Carregamento e normalização de músicas.
//
// Formato de autoria (public/songs/<id>.json):
// {
//   "id": "ode-alegria", "title": "...", "artist": "...", "difficulty": "médio",
//   "bpm": 110, "beatsPerBar": 4, "offsetBeats": 8,
//   "chords": "C/4 G/4 | C/4 ...",          // acordes a partir do beat 0 (inclui introdução)
//   "lines": [
//     { "melody": "E4/1 E4/1 F4/1 R/1 ...",  // nota/duração em beats; R = pausa
//       "lyrics": "Can-ta, can-ta, mi-nha",  // sílabas separadas por espaço ou hífen; _ = elisão
//       "dyn": "mf" }                        // dinâmica: pp p mp mf f ff (vira velocity → volume alvo)
//   ]
// }
// Também aceita músicas já normalizadas (com "notes" em segundos), como as geradas por analyzeAudioToSong.

import { noteNameToMidi } from './dsp.js';

const DYNAMICS = { pp: 0.3, p: 0.45, mp: 0.6, mf: 0.75, f: 0.9, ff: 1 };

/** Divide uma linha de letra em sílabas; cada sílaba leva espaço final quando termina uma palavra. */
export function splitSyllables(lyrics) {
  const out = [];
  const words = String(lyrics || '').trim().split(/\s+/).filter(Boolean);
  for (const word of words) {
    const parts = word.split('-').filter((p) => p.length > 0);
    parts.forEach((p, i) => {
      const text = p.replace(/_/g, ' ');
      out.push(i === parts.length - 1 ? `${text} ` : text);
    });
  }
  return out;
}

/** "C4/1 R/0.5 F#4/1.5" → [{ midi|null, beats }] */
export function parseMelody(melody) {
  return String(melody || '')
    .trim()
    .split(/\s+/)
    .filter((t) => t && t !== '|')
    .map((token) => {
      const [name, dur] = token.split('/');
      const beats = Number(dur ?? 1);
      if (!(beats > 0)) throw new Error(`Duração inválida em "${token}"`);
      return { midi: name.toUpperCase() === 'R' ? null : noteNameToMidi(name), beats };
    });
}

/** "C/4 Am/2 G7/2 N/4" → [{ startBeat, beats, root, quality }] (N = sem acorde) */
export function parseChords(chords) {
  const out = [];
  let beat = 0;
  for (const token of String(chords || '').trim().split(/\s+/)) {
    if (!token || token === '|') continue;
    const [name, dur] = token.split('/');
    const beats = Number(dur ?? 4);
    const m = /^([A-G])([#b]?)(m|7|m7|maj7)?$/.exec(name);
    if (name !== 'N' && !m) throw new Error(`Acorde inválido: "${token}"`);
    if (m) {
      const root = noteNameToMidi(`${m[1]}${m[2]}3`) % 12;
      out.push({ startBeat: beat, beats, root, quality: m[3] || 'maj' });
    }
    beat += beats;
  }
  return out;
}

function finalize(song) {
  const notes = song.notes;
  let minMidi = Infinity;
  let maxMidi = -Infinity;
  for (const n of notes) {
    minMidi = Math.min(minMidi, n.midi);
    maxMidi = Math.max(maxMidi, n.midi);
  }
  if (!notes.length) {
    minMidi = 57;
    maxMidi = 69;
  }
  song.range = { minMidi: Math.floor(minMidi), maxMidi: Math.ceil(maxMidi) };
  const lastEnd = notes.length ? notes[notes.length - 1].end : 0;
  song.duration = Math.max(song.duration || 0, lastEnd + 1);
  return song;
}

/** Converte o formato de autoria (ou um Song já normalizado) para o Song normalizado do contrato. */
export function normalizeSong(raw) {
  if (Array.isArray(raw.notes) && raw.notes.length && 'start' in raw.notes[0]) {
    // Já normalizado (ex.: veio de analyzeAudioToSong ou pelo socket)
    const song = {
      id: String(raw.id || 'custom'),
      title: String(raw.title || 'Música'),
      artist: String(raw.artist || ''),
      bpm: Number(raw.bpm) || 0,
      difficulty: raw.difficulty || 'médio',
      audio: raw.audio || null,
      duration: Number(raw.duration) || 0,
      chords: Array.isArray(raw.chords) ? raw.chords : [],
      notes: raw.notes.map((n, index) => ({
        index,
        start: Number(n.start),
        end: Number(n.end),
        midi: Number(n.midi),
        lyric: String(n.lyric ?? ''),
        line: Number(n.line) || 0,
        velocity: n.velocity == null ? 0.75 : Number(n.velocity),
      })),
      lines: (raw.lines || []).map((l, index) => ({
        index,
        start: Number(l.start),
        end: Number(l.end),
        text: String(l.text ?? ''),
        noteIndexes: Array.isArray(l.noteIndexes) ? l.noteIndexes.map(Number) : [],
      })),
    };
    if (raw.audioBlob) song.audioBlob = raw.audioBlob;
    return finalize(song);
  }

  const bpm = Number(raw.bpm);
  if (!(bpm > 0)) throw new Error('bpm inválido');
  const spb = 60 / bpm;
  const notes = [];
  const lines = [];
  let beat = Number(raw.offsetBeats ?? 8);

  (raw.lines || []).forEach((line, lineIndex) => {
    const tokens = parseMelody(line.melody);
    const syllables = splitSyllables(line.lyrics);
    const sung = tokens.filter((t) => t.midi != null);
    if (sung.length !== syllables.length) {
      throw new Error(
        `"${raw.id}" linha ${lineIndex + 1}: ${sung.length} notas e ${syllables.length} sílabas`,
      );
    }
    const velocity = DYNAMICS[line.dyn] ?? DYNAMICS.mf;
    const noteIndexes = [];
    let s = 0;
    for (const t of tokens) {
      if (t.midi != null) {
        noteIndexes.push(notes.length);
        notes.push({
          index: notes.length,
          start: beat * spb,
          end: (beat + t.beats) * spb,
          midi: t.midi,
          lyric: syllables[s++],
          line: lineIndex,
          velocity,
        });
      }
      beat += t.beats;
    }
    const first = notes[noteIndexes[0]];
    const last = notes[noteIndexes[noteIndexes.length - 1]];
    lines.push({
      index: lineIndex,
      start: first ? first.start : beat * spb,
      end: last ? last.end : beat * spb,
      text: syllables.join('').trim(),
      noteIndexes,
    });
  });

  const chords = parseChords(raw.chords).map((c) => ({
    start: c.startBeat * spb,
    end: (c.startBeat + c.beats) * spb,
    root: c.root,
    quality: c.quality,
  }));
  const chordsEnd = chords.length ? chords[chords.length - 1].end : 0;

  return finalize({
    id: String(raw.id),
    title: String(raw.title),
    artist: String(raw.artist || ''),
    bpm,
    beatsPerBar: Number(raw.beatsPerBar) || 4,
    difficulty: raw.difficulty || 'médio',
    audio: raw.audio || null,
    duration: chordsEnd,
    chords,
    notes,
    lines,
  });
}

/** Remove o que não pode ir por JSON/socket (ex.: o Blob do áudio). */
export function serializeSong(song) {
  // eslint-disable-next-line no-unused-vars
  const { audioBlob, ...rest } = song;
  return JSON.parse(JSON.stringify(rest));
}

const BASE = '/songs';

export async function loadSongList() {
  const res = await fetch(`${BASE}/index.json`);
  if (!res.ok) throw new Error(`Falha ao carregar lista de músicas (${res.status})`);
  return res.json();
}

export async function loadSong(id) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error('id de música inválido');
  const res = await fetch(`${BASE}/${id}.json`);
  if (!res.ok) throw new Error(`Música "${id}" não encontrada (${res.status})`);
  return normalizeSong(await res.json());
}
