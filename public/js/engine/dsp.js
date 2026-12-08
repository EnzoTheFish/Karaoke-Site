// Utilitários de processamento de sinal: conversões de tom, decibéis e cents.
// Módulo puro (sem APIs de navegador) para poder ser testado em Node.

export const A4_FREQ = 440;
export const A4_MIDI = 69;
export const MIN_DB = -100;

const NOTE_NAMES = ['Dó', 'Dó#', 'Ré', 'Ré#', 'Mi', 'Fá', 'Fá#', 'Sol', 'Sol#', 'Lá', 'Lá#', 'Si'];
const LETTER_TO_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Frequência (Hz) → número MIDI fracionário. */
export function freqToMidi(freq) {
  if (!freq || freq <= 0) return null;
  return A4_MIDI + 12 * Math.log2(freq / A4_FREQ);
}

/** Número MIDI → frequência (Hz). */
export function midiToFreq(midi) {
  return A4_FREQ * Math.pow(2, (midi - A4_MIDI) / 12);
}

/** Nome da nota em português, ex.: 60 → "Dó4". */
export function midiToName(midi) {
  if (midi == null || !Number.isFinite(midi)) return '—';
  const n = Math.round(midi);
  return `${NOTE_NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
}

/** Nome científico ("C4", "F#3", "Bb4") → número MIDI. */
export function noteNameToMidi(name) {
  const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(String(name).trim());
  if (!m) throw new Error(`Nota inválida: "${name}"`);
  const base = LETTER_TO_SEMITONE[m[1].toUpperCase()];
  const acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  return (Number(m[3]) + 1) * 12 + base + acc;
}

/** Valor RMS de um trecho do buffer. */
export function rms(buf, start = 0, length = buf.length - start) {
  let sum = 0;
  const end = Math.min(buf.length, start + length);
  for (let i = start; i < end; i++) sum += buf[i] * buf[i];
  const n = end - start;
  return n > 0 ? Math.sqrt(sum / n) : 0;
}

/** Amplitude linear → dBFS (limitado a MIN_DB). */
export function ampToDb(amp) {
  if (!(amp > 0)) return MIN_DB;
  return Math.max(MIN_DB, 20 * Math.log10(amp));
}

/** Volume em dBFS de um trecho do buffer. */
export function bufferDb(buf, start, length) {
  return ampToDb(rms(buf, start, length));
}

/**
 * Diferença em cents entre a nota cantada e a nota alvo, dobrada para a oitava mais próxima
 * (cantar uma oitava abaixo/acima não é erro). Resultado em [-600, 600).
 */
export function foldedCents(sungMidi, targetMidi) {
  const cents = (sungMidi - targetMidi) * 100;
  return ((((cents + 600) % 1200) + 1200) % 1200) - 600;
}

/** Leva a nota cantada para a oitava da nota alvo (útil para desenhar). */
export function foldToOctaveOf(sungMidi, targetMidi) {
  return targetMidi + foldedCents(sungMidi, targetMidi) / 100;
}

export function clamp(x, lo = 0, hi = 1) {
  return x < lo ? lo : x > hi ? hi : x;
}

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function percentile(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const idx = clamp(p, 0, 1) * (s.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}
