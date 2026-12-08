// Extração da melodia cantada de uma música COMPLETA (voz + instrumentos).
//
// 1. Espectro (STFT, Hann) de cada canal.
// 2. Realce da voz: a voz principal costuma estar no centro do estéreo. Em cada faixa de frequência
//    medimos a semelhança entre L e R (módulo e fase); o que é igual nos dois lados é mantido, o que
//    é diferente (instrumentos abertos no estéreo, reverb) é atenuado. Em arquivos mono não muda nada.
// 3. Saliência harmônica (estilo Melodia, Salamon & Gómez 2012): para cada tom candidato soma a
//    energia dos picos do espectro nos seus harmônicos (peso decrescente). A voz, com muitos
//    harmônicos fortes, se destaca dos acordes e do baixo.
// 4. Seguidor de melodia (Viterbi) sobre os 5 melhores candidatos por quadro + estado "sem voz":
//    favorece continuidade (saltos grandes custam) e, quando há letra sincronizada, só permite voz
//    dentro dos trechos com letra.
// Módulo puro (sem APIs de navegador), testável em Node.

import { freqToMidi, percentile } from './dsp.js';

const twiddleCache = new Map();

/** FFT radix-2 in-place (re, im de tamanho potência de 2). */
export function fft(re, im) {
  const n = re.length;
  let tw = twiddleCache.get(n);
  if (!tw) {
    tw = { cos: new Float64Array(n / 2), sin: new Float64Array(n / 2) };
    for (let i = 0; i < n / 2; i++) {
      tw.cos[i] = Math.cos((2 * Math.PI * i) / n);
      tw.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
    twiddleCache.set(n, tw);
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const c = tw.cos[k * step];
        const s = tw.sin[k * step];
        const a = start + k;
        const b = a + half;
        const tr = re[b] * c - im[b] * s;
        const ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

export const MELODY_DEFAULTS = {
  frameSize: 2048,
  hopSeconds: 0.02,
  minMidi: 45, // Lá2 (110 Hz)
  maxMidi: 84, // Dó6
  harmonics: 10,
  harmonicDecay: 0.8,
  dynamicRangeDb: 40,
  maxPeaks: 30,
  candidates: 5,
  centerPower: 4,
};

/**
 * Passo pesado: calcula, por quadro, os candidatos de tom (saliência harmônica) e o volume da voz.
 * @param {Float32Array[]} channels 1 ou 2 canais
 * @returns {Promise<{ frames: Array<{time:number, db:number, cands:Array<{midi:number, sal:number}>}>, hop:number }>}
 */
export async function computeSalience(channels, sampleRate, options = {}) {
  const o = { ...MELODY_DEFAULTS, ...options };
  const N = o.frameSize;
  const hop = Math.round(sampleRate * o.hopSeconds);
  const L = channels[0];
  const R = channels[1] && channels[1] !== channels[0] ? channels[1] : null;
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const reL = new Float64Array(N);
  const imL = new Float64Array(N);
  const reR = new Float64Array(N);
  const imR = new Float64Array(N);
  const mag = new Float64Array(N / 2);
  const binHz = sampleRate / N;
  const kMin = Math.max(1, Math.floor(80 / binHz));
  const kMax = Math.min(N / 2 - 2, Math.ceil(Math.min(5000, sampleRate / 2 - 200) / binHz));
  const kVoxLo = Math.floor(100 / binHz);
  const kVoxHi = Math.ceil(Math.min(4000, sampleRate / 2 - 200) / binHz);
  const salBins = (o.maxMidi - o.minMidi) * 10 + 1; // resolução de 10 cents
  const sal = new Float64Array(salBins);
  const frames = [];
  const total = Math.max(0, Math.floor((L.length - N) / hop) + 1);

  for (let f = 0; f < total; f++) {
    if (o.signal?.aborted) throw Object.assign(new Error('Análise cancelada'), { name: 'AbortError' });
    const off = f * hop;
    for (let i = 0; i < N; i++) {
      reL[i] = L[off + i] * win[i];
      imL[i] = 0;
      if (R) {
        reR[i] = R[off + i] * win[i];
        imR[i] = 0;
      }
    }
    fft(reL, imL);
    if (R) fft(reR, imR);

    // Espectro realçado no centro + energia na faixa da voz
    let maxMag = 0;
    let voxEnergy = 0;
    for (let k = kMin; k <= kMax; k++) {
      let m;
      if (R) {
        const pl = reL[k] * reL[k] + imL[k] * imL[k];
        const pr = reR[k] * reR[k] + imR[k] * imR[k];
        const cross = Math.hypot(reL[k] * reR[k] + imL[k] * imR[k], imL[k] * reR[k] - reL[k] * imR[k]);
        const sim = pl + pr > 1e-20 ? (2 * cross) / (pl + pr) : 0;
        const mask = Math.pow(sim, o.centerPower);
        m = (mask * Math.hypot(reL[k] + reR[k], imL[k] + imR[k])) / 2;
      } else {
        m = Math.hypot(reL[k], imL[k]);
      }
      mag[k] = m;
      if (m > maxMag) maxMag = m;
      if (k >= kVoxLo && k <= kVoxHi) voxEnergy += m * m;
    }
    const db = voxEnergy > 0 ? Math.max(-100, 10 * Math.log10(voxEnergy / (N * N / 16))) : -100;

    // Picos espectrais (com interpolação parabólica em dB)
    const floor = maxMag * Math.pow(10, -o.dynamicRangeDb / 20);
    const peaks = [];
    for (let k = kMin + 1; k < kMax; k++) {
      const m = mag[k];
      if (m > floor && m >= mag[k - 1] && m > mag[k + 1]) {
        const a = 20 * Math.log10(mag[k - 1] + 1e-12);
        const b = 20 * Math.log10(m + 1e-12);
        const c = 20 * Math.log10(mag[k + 1] + 1e-12);
        const d = a - 2 * b + c;
        const delta = d !== 0 ? (0.5 * (a - c)) / d : 0;
        peaks.push({ freq: (k + delta) * binHz, mag: m / maxMag });
      }
    }
    peaks.sort((x, y) => y.mag - x.mag);
    if (peaks.length > o.maxPeaks) peaks.length = o.maxPeaks;

    // Saliência harmônica
    sal.fill(0);
    for (const p of peaks) {
      let weight = p.mag;
      for (let h = 1; h <= o.harmonics; h++, weight *= o.harmonicDecay) {
        const m = freqToMidi(p.freq / h);
        if (m < o.minMidi - 0.5 || m > o.maxMidi + 0.5) continue;
        const center = (m - o.minMidi) * 10;
        const lo = Math.max(0, Math.ceil(center - 5));
        const hi = Math.min(salBins - 1, Math.floor(center + 5));
        for (let b = lo; b <= hi; b++) {
          const dist = (b - center) / 10; // semitons (≤ 0,5)
          const w = Math.cos(dist * Math.PI);
          sal[b] += weight * w * w;
        }
      }
    }

    // Melhores candidatos (máximos locais)
    const cands = [];
    for (let b = 1; b < salBins - 1; b++) {
      if (sal[b] > 0 && sal[b] >= sal[b - 1] && sal[b] > sal[b + 1]) {
        cands.push({ midi: o.minMidi + b / 10, sal: sal[b] * maxMag });
      }
    }
    cands.sort((x, y) => y.sal - x.sal);
    if (cands.length > o.candidates) cands.length = o.candidates;

    frames.push({ time: (off + N / 2) / sampleRate, db, cands });
    if (f % 200 === 0) {
      o.onProgress?.(f / Math.max(1, total));
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  o.onProgress?.(1);
  return { frames, hop };
}

/**
 * Passo leve: escolhe a melodia (Viterbi) a partir dos candidatos.
 * @param {object} opts
 * @param {Array<[number, number]>|null} opts.voicedWindows trechos com letra; fora deles não há voz
 * @param {number} opts.timeShift desloca as janelas (s)
 * @returns {Array<{time:number, midi:number|null, db:number}>}
 */
export function trackMelody(frames, { voicedWindows = null, timeShift = 0, unvoicedLevel = null, jumpCost = 0.12, voicingCost = 0.7 } = {}) {
  if (!frames.length) return [];
  const sals = frames.map((f) => f.cands[0]?.sal || 0).filter((x) => x > 0);
  const ref = percentile(sals, 0.9) || 1;
  // Limiar de voz adaptativo: separa "voz + acompanhamento" de "só acompanhamento" (Otsu).
  if (unvoicedLevel == null) unvoicedLevel = Math.min(0.85, Math.max(0.08, otsu(sals.map((x) => x / ref))));
  const inWindow = windowLookup(voicedWindows, timeShift);
  const n = frames.length;
  const back = new Array(n);
  let prevScores = null;
  let prevStates = null;

  for (let i = 0; i < n; i++) {
    const fr = frames[i];
    let uLevel = unvoicedLevel;
    if (inWindow) uLevel = inWindow(fr.time) ? unvoicedLevel * 0.15 : 1e3;
    const states = [{ midi: null, emit: Math.log(uLevel) }];
    for (const c of fr.cands) states.push({ midi: c.midi, emit: Math.log(c.sal / ref + 1e-3) });
    const scores = new Float64Array(states.length);
    const bp = new Int16Array(states.length);
    for (let s = 0; s < states.length; s++) {
      if (!prevStates) {
        scores[s] = states[s].emit;
        bp[s] = -1;
        continue;
      }
      let best = -Infinity;
      let arg = 0;
      for (let p = 0; p < prevStates.length; p++) {
        const a = prevStates[p].midi;
        const b = states[s].midi;
        let t = 0;
        if (a == null && b == null) t = 0;
        else if (a == null || b == null) t = -voicingCost;
        else t = -jumpCost * Math.abs(a - b);
        const v = prevScores[p] + t;
        if (v > best) {
          best = v;
          arg = p;
        }
      }
      scores[s] = best + states[s].emit;
      bp[s] = arg;
    }
    back[i] = { states, bp };
    prevScores = scores;
    prevStates = states;
  }

  let s = 0;
  for (let k = 1; k < prevScores.length; k++) if (prevScores[k] > prevScores[s]) s = k;
  const out = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    const { states, bp } = back[i];
    out[i] = { time: frames[i].time, midi: states[s].midi, db: frames[i].db };
    s = bp[s];
  }
  return out;
}

/** Limiar de Otsu (dois grupos) para valores em [0, ~1.5]. */
export function otsu(values, bins = 64, bias = 0.5) {
  if (values.length < 10) return 0.12;
  const max = Math.max(...values);
  const hist = new Float64Array(bins);
  for (const v of values) hist[Math.min(bins - 1, Math.floor((v / max) * bins))]++;
  const total = values.length;
  let sumAll = 0;
  for (let i = 0; i < bins; i++) sumAll += i * hist[i];
  let wB = 0;
  let sumB = 0;
  let best = 0;
  let means = [0, 0];
  for (let i = 0; i < bins; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      means = [mB, mF];
    }
  }
  const mB = ((means[0] + 0.5) / bins) * max;
  const mF = ((means[1] + 0.5) / bins) * max;
  // Grupos bem separados (ex.: estéreo, voz no centro): corte mais perto do grupo "sem voz", pois
  // perder voz custa mais do que marcar um pouco de acompanhamento. Grupos próximos: o Otsu dividiu
  // a própria voz (música quase toda cantada) → corte logo abaixo do grupo de baixo.
  return (mF - mB) / mF > 0.45 ? mB + bias * (mF - mB) : mB * 0.95;
}

function windowLookup(windows, shift) {
  if (!windows || !windows.length) return null;
  const sorted = windows.map(([a, b]) => [a + shift, b + shift]).sort((x, y) => x[0] - y[0]);
  return (t) => {
    let lo = 0;
    let hi = sorted.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid][1] < t) lo = mid + 1;
      else if (sorted[mid][0] > t) hi = mid - 1;
      else return true;
    }
    return false;
  };
}

/**
 * Acha o deslocamento (s) que melhor encaixa a letra sincronizada na voz detectada (corrige letras
 * de outra versão/edição). O horário de cada linha do LRC marca o início de uma frase cantada, então
 * comparamos os inícios das linhas com os ataques de voz (voz depois de uma pausa) e, como desempate,
 * com a cobertura de voz dentro dos trechos.
 * @param {Array<{time:number, midi:number|null}>} contour
 * @param {Array<[number, number]>} windows trechos [início, fim] das linhas
 */
export function bestWindowShift(contour, windows, { maxShift = 6, step = 0.05, minGap = 0.1, sigma = 0.15, duration = Infinity, minGain = 0.5 } = {}) {
  if (!windows?.length || contour.length < 2) return 0;
  // Deslocamentos grandes só fazem sentido em músicas longas, e a letra precisa caber na música.
  const firstStart = Math.min(...windows.map((w) => w[0] + 0.15));
  const lastEnd = Math.max(...windows.map((w) => w[1]));
  const lim = Math.min(maxShift, Number.isFinite(duration) ? duration * 0.1 : maxShift);
  const lo = Math.max(-lim, -firstStart);
  const hi = Math.min(lim, Number.isFinite(duration) ? duration - lastEnd : lim);
  if (hi < lo) return 0;
  const dt = contour[1].time - contour[0].time;
  const t0 = contour[0].time;
  const voiced = contour.map((f) => (f.midi != null ? 1 : 0));
  const meanV = voiced.reduce((a, b) => a + b, 0) / voiced.length;
  const onsets = [];
  let silent = Infinity;
  for (let i = 0; i < voiced.length; i++) {
    if (voiced[i]) {
      if (silent * dt >= minGap) onsets.push(contour[i].time);
      silent = 0;
    } else silent++;
  }
  const nearest = (t) => {
    let lo = 0;
    let hi = onsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (onsets[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    let d = Infinity;
    for (const k of [lo - 1, lo]) if (k >= 0 && k < onsets.length) d = Math.min(d, Math.abs(onsets[k] - t));
    return d;
  };
  let best = 0;
  let bestScore = -Infinity;
  let zeroScore = -Infinity;
  const steps = Math.floor((hi - lo) / step + 1e-9);
  const candidates = [0];
  for (let k = 0; k <= steps; k++) candidates.push(lo + k * step);
  for (const shift of candidates) {
    if (shift < lo - 1e-9 || shift > hi + 1e-9) continue;
    let onsetScore = 0;
    let cover = 0;
    let count = 0;
    for (const [a, b] of windows) {
      const start = a + 0.15 + shift; // a janela começa 150 ms antes da linha
      if (onsets.length) {
        const d = nearest(start);
        onsetScore += Math.exp(-(d * d) / (2 * sigma * sigma));
      }
      const i0 = Math.max(0, Math.floor((a + shift - t0) / dt));
      const i1 = Math.min(voiced.length, Math.ceil((b + shift - t0) / dt));
      for (let i = i0; i < i1; i++) {
        cover += voiced[i] - meanV;
        count++;
      }
    }
    const score = onsetScore + (count ? (cover / count) * 2 : 0) - Math.abs(shift) * 0.02;
    if (shift === 0) zeroScore = score;
    if (score > bestScore) {
      bestScore = score;
      best = shift;
    }
  }
  // Só desloca se o encaixe melhorar de verdade (≈ meia linha a mais encaixada).
  if (bestScore - zeroScore < minGain) return 0;
  return Math.round(best * 100) / 100;
}
