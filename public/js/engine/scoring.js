// Sistema de pontuação: compara, nota a nota, o tom (cents), o tempo e o volume (dB) cantados
// com a música original. Módulo puro (sem APIs de navegador), testável em Node.
//
// Para cada nota da música:
//   • TOM (60%)    — desvio em cents de cada quadro cantado em relação à nota alvo, já dobrado de
//                    oitava (homem cantando uma oitava abaixo não é penalizado). ≤ 40 cents = 100%,
//                    ≥ 200 cents = 0%, linear no meio.
//   • TEMPO (25%)  — quanto da duração da nota foi sustentada (cobertura) + atraso/adiantamento:
//                    o avaliador procura o deslocamento (±200 ms) que melhor alinha a voz com a nota.
//   • VOLUME (15%) — decibéis: presença acima do ruído de fundo + dinâmica relativa (a pessoa canta
//                    mais forte onde a música é forte e mais suave onde é suave), comparando dB
//                    relativos do cantor com os dB relativos da referência.
// Tempo e volume só valem cheio se o tom estiver certo (não dá para pontuar só gritando no ritmo).
// Total da música: 10.000 pontos = 9.000 de precisão (ponderada pela duração das notas) + 1.000 de combo.

import { clamp, foldedCents } from './dsp.js';

export const RATINGS = [
  ['perfeito', 0.9],
  ['ótimo', 0.75],
  ['bom', 0.55],
  ['ok', 0.3],
  ['errou', 0],
];
const COMBO_RATINGS = new Set(['perfeito', 'ótimo', 'bom']);

export const DEFAULT_SCORING = {
  maxScore: 10000,
  comboShare: 0.1,
  pitchFullCents: 40,
  pitchZeroCents: 200,
  hitCents: 50,
  maxLag: 0.2,
  lagStep: 0.025,
  minCoverage: 0.15,
  fullCoverage: 0.7,
  weights: { pitch: 0.6, timing: 0.25, volume: 0.15 },
  noiseFloorDb: -65,
  traceInterval: 0.1,
};

export function ratingFor(accuracy) {
  for (const [name, min] of RATINGS) if (accuracy >= min) return name;
  return 'errou';
}

export function gradeFor(accuracyPct) {
  if (accuracyPct >= 90) return 'S';
  if (accuracyPct >= 80) return 'A';
  if (accuracyPct >= 65) return 'B';
  if (accuracyPct >= 50) return 'C';
  return 'D';
}

/** Pontuação de tom de um quadro (0..1) a partir do desvio em cents. */
export function pitchFrameScore(cents, full = DEFAULT_SCORING.pitchFullCents, zero = DEFAULT_SCORING.pitchZeroCents) {
  const e = Math.abs(cents);
  if (e <= full) return 1;
  if (e >= zero) return 0;
  return 1 - (e - full) / (zero - full);
}

/** Velocity (0..1) da referência → dB relativos (para comparar dinâmica). */
export function velocityToDb(v) {
  return -18 * (1 - clamp(v)); // ff = 0 dB, mf ≈ -4,5 dB, p ≈ -10 dB
}

function lowerBound(frames, time) {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class ScoreTracker {
  /**
   * @param {object} song Song normalizado (precisa de notes[{start,end,midi,velocity}])
   * @param {object} [options] sobrescreve DEFAULT_SCORING
   */
  constructor(song, options = {}) {
    this.opts = { ...DEFAULT_SCORING, ...options, weights: { ...DEFAULT_SCORING.weights, ...(options.weights || {}) } };
    this.song = song;
    this.notes = song.notes;
    this.noteWeights = this.notes.map((n) => Math.max(0.05, n.end - n.start));
    this.totalWeight = this.noteWeights.reduce((a, b) => a + b, 0) || 1;
    this.refDb = this.notes.map((n) => velocityToDb(n.velocity ?? 0.75));
    this.frames = [];
    this.nextToJudge = 0;
    this.cursor = 0;
    this.lastTraceTime = -Infinity;
    this.pitchTrace = [];
    this.perNote = [];
    this.points = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.judgedWeight = 0;
    this.sums = { accuracy: 0, pitch: 0, timing: 0, volume: 0 };
    this.ratings = { perfeito: 0, ótimo: 0, bom: 0, ok: 0, errou: 0 };
    this.dbStats = { player: 0, ref: 0, count: 0 };
  }

  setNoiseFloor(db) {
    if (Number.isFinite(db)) this.opts.noiseFloorDb = db;
  }

  /** Nota ativa no instante t (ou null). Assume tempos crescentes. */
  activeNote(t) {
    const notes = this.notes;
    while (this.cursor < notes.length && notes[this.cursor].end <= t) this.cursor++;
    const n = notes[this.cursor];
    return n && n.start <= t ? n : null;
  }

  /**
   * Adiciona um quadro de análise da voz.
   * @param {{time:number, midi:number|null, db:number, voiced:boolean}} frame
   * @returns {{target: object|null, centsOff: number|null, hit: boolean, judgements: object[]}}
   */
  addFrame(frame) {
    const f = {
      time: frame.time,
      midi: frame.voiced && Number.isFinite(frame.midi) ? frame.midi : null,
      db: Number.isFinite(frame.db) ? frame.db : -100,
    };
    f.voiced = f.midi != null;
    this.frames.push(f);

    if (f.time - this.lastTraceTime >= this.opts.traceInterval) {
      this.lastTraceTime = f.time;
      this.pitchTrace.push([Math.round(f.time * 100) / 100, f.midi == null ? null : Math.round(f.midi * 100) / 100]);
    }

    const note = f.time >= 0 ? this.activeNote(f.time) : null;
    let centsOff = null;
    let hit = false;
    if (note && f.voiced) {
      centsOff = foldedCents(f.midi, note.midi);
      hit = Math.abs(centsOff) <= this.opts.hitCents;
    }
    const target = note ? { midi: note.midi, lyric: note.lyric, index: note.index } : null;
    return { target, centsOff, hit, judgements: this.judgeUntil(f.time) };
  }

  /** Avalia todas as notas cuja janela de avaliação já terminou antes de `time`. */
  judgeUntil(time) {
    const out = [];
    while (this.nextToJudge < this.notes.length) {
      const n = this.notes[this.nextToJudge];
      if (n.end + this.opts.maxLag + 0.02 > time) break;
      out.push(this.judgeNote(this.nextToJudge));
      this.nextToJudge++;
    }
    return out;
  }

  /** Avalia todas as notas restantes (fim da música). */
  finalize() {
    return this.judgeUntil(Infinity);
  }

  judgeNote(i) {
    const o = this.opts;
    const note = this.notes[i];
    const dur = note.end - note.start;
    const attack = Math.min(0.06, dur * 0.2);
    const from = lowerBound(this.frames, note.start - o.maxLag);
    const to = lowerBound(this.frames, note.end + o.maxLag + 1e-9);

    // Procura o deslocamento de tempo que melhor alinha a voz com a nota.
    let best = null;
    for (let lag = -o.maxLag; lag <= o.maxLag + 1e-9; lag += o.lagStep) {
      let total = 0;
      let voiced = 0;
      let pitchSum = 0;
      let dbSum = 0;
      for (let k = from; k < to; k++) {
        const fr = this.frames[k];
        const t = fr.time - lag;
        if (t < note.start + attack || t >= note.end) continue;
        total++;
        if (fr.voiced) {
          voiced++;
          pitchSum += pitchFrameScore(foldedCents(fr.midi, note.midi), o.pitchFullCents, o.pitchZeroCents);
          dbSum += fr.db;
        }
      }
      if (!total) continue;
      const coverage = voiced / total;
      const pitch = voiced ? pitchSum / voiced : 0;
      // Cobertura bruta (não saturada) para que atrasos sejam detectados mesmo em notas longas.
      const quality = pitch * coverage - 0.02 * (Math.abs(lag) / o.maxLag);
      if (!best || quality > best.quality) {
        best = { lag, total, voiced, coverage, pitch, quality, db: voiced ? dbSum / voiced : -100 };
      }
    }

    let pitch = 0;
    let timing = 0;
    let volume = 0;
    let accuracy = 0;
    if (best && best.voiced >= 2 && best.coverage >= o.minCoverage) {
      pitch = best.pitch;
      const coverageScore = Math.min(1, best.coverage / o.fullCoverage);
      const lagScore = 1 - clamp((Math.abs(best.lag) - 0.05) / 0.25);
      timing = 0.6 * coverageScore + 0.4 * lagScore;

      // Decibéis: presença acima do ruído + dinâmica relativa comparada à referência.
      this.dbStats.player += best.db;
      this.dbStats.ref += this.refDb[i];
      this.dbStats.count++;
      const presence = clamp((best.db - (o.noiseFloorDb + 6)) / 12);
      let dynamics = 1;
      if (this.dbStats.count >= 3) {
        const playerRel = best.db - this.dbStats.player / this.dbStats.count;
        const refRel = this.refDb[i] - this.dbStats.ref / this.dbStats.count;
        dynamics = 1 - clamp((Math.abs(playerRel - refRel) - 2) / 8);
      }
      volume = 0.4 * presence + 0.6 * dynamics;

      const w = o.weights;
      accuracy = w.pitch * pitch + (w.timing * timing + w.volume * volume) * (0.3 + 0.7 * pitch);
      accuracy = clamp(accuracy / (w.pitch + w.timing + w.volume));
    }

    const rating = ratingFor(accuracy);
    const weight = this.noteWeights[i];
    const share = weight / this.totalWeight;
    let points = o.maxScore * (1 - o.comboShare) * share * accuracy;
    if (COMBO_RATINGS.has(rating)) {
      this.combo++;
      points += o.maxScore * o.comboShare * share * Math.min(1, this.combo / 5);
    } else {
      this.combo = 0;
    }
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.points += points;
    this.judgedWeight += weight;
    this.sums.accuracy += accuracy * weight;
    this.sums.pitch += pitch * weight;
    this.sums.timing += timing * weight;
    this.sums.volume += volume * weight;
    this.ratings[rating]++;

    const judgement = {
      index: i,
      rating,
      accuracy: round3(accuracy),
      points: Math.round(points),
      pitch: round3(pitch),
      timing: round3(timing),
      volume: round3(volume),
      lagMs: best && best.voiced ? Math.round(best.lag * 1000) : null,
    };
    this.perNote.push(judgement);
    return judgement;
  }

  getState() {
    const jw = this.judgedWeight || 1;
    const pct = (x) => (this.judgedWeight ? Math.round((x / jw) * 1000) / 10 : 0);
    const accuracy = pct(this.sums.accuracy);
    return {
      score: Math.min(this.opts.maxScore, Math.round(this.points)),
      accuracy,
      pitch: pct(this.sums.pitch),
      timing: pct(this.sums.timing),
      volume: pct(this.sums.volume),
      combo: this.combo,
      maxCombo: this.maxCombo,
      notesJudged: this.nextToJudge,
      notesTotal: this.notes.length,
      ratings: { ...this.ratings },
      grade: gradeFor(accuracy),
    };
  }

  getResult({ songId, finished }) {
    return {
      ...this.getState(),
      songId: songId ?? this.song.id,
      finished: !!finished,
      pitchTrace: this.pitchTrace,
      perNote: this.perNote,
    };
  }
}

function round3(x) {
  return Math.round(x * 1000) / 1000;
}
