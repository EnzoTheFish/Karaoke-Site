// Detecção de frequência fundamental (tom) com o algoritmo YIN
// (de Cheveigné & Kawahara, 2002). Módulo puro, testável em Node.

/**
 * Cria um detector de tom.
 * @param {object} opts
 * @param {number} opts.sampleRate   taxa de amostragem do áudio
 * @param {number} [opts.windowSize] janela de integração (amostras). O buffer passado a detect()
 *                                   precisa ter pelo menos windowSize + sampleRate/minFreq amostras.
 * @param {number} [opts.minFreq]    menor frequência detectada (Hz)
 * @param {number} [opts.maxFreq]    maior frequência detectada (Hz)
 * @param {number} [opts.threshold]  limiar absoluto do YIN (menor = mais rígido)
 */
export function createPitchDetector({
  sampleRate,
  windowSize,
  minFreq = 65,
  maxFreq = 1100,
  threshold = 0.15,
} = {}) {
  if (!sampleRate) throw new Error('sampleRate é obrigatório');
  const W = windowSize ?? (sampleRate > 30000 ? 1024 : 512);
  const tauMax = Math.floor(sampleRate / minFreq);
  const tauMin = Math.max(2, Math.floor(sampleRate / maxFreq));
  const d = new Float32Array(tauMax + 2);
  const requiredLength = W + tauMax + 2;

  /**
   * @param {Float32Array} buf amostras (usa as últimas requiredLength amostras)
   * @returns {{freq: number|null, clarity: number}} clarity ∈ [0,1] (1 = periódico perfeito)
   */
  function detect(buf) {
    if (buf.length < requiredLength) {
      throw new Error(`Buffer curto: ${buf.length} < ${requiredLength}`);
    }
    const off = buf.length - requiredLength;

    // 1) Função diferença d(tau) = Σ (x[j] - x[j+tau])²
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      let sum = 0;
      for (let j = 0; j < W; j++) {
        const delta = buf[off + j] - buf[off + j + tau];
        sum += delta * delta;
      }
      d[tau] = sum;
    }

    // 2) Diferença média normalizada cumulativa (CMNDF)
    d[0] = 1;
    let running = 0;
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      running += d[tau];
      d[tau] = running > 0 ? (d[tau] * tau) / running : 1;
    }

    // 3) Limiar absoluto: primeiro mínimo abaixo do limiar
    let tau = -1;
    for (let t = tauMin; t <= tauMax; t++) {
      if (d[t] < threshold) {
        while (t + 1 <= tauMax && d[t + 1] < d[t]) t++;
        tau = t;
        break;
      }
    }
    // Sem mínimo abaixo do limiar → pega o mínimo global (com clareza baixa)
    if (tau === -1) {
      let best = tauMin;
      for (let t = tauMin + 1; t <= tauMax; t++) if (d[t] < d[best]) best = t;
      tau = best;
    }

    const clarity = Math.max(0, Math.min(1, 1 - d[tau]));

    // 4) Interpolação parabólica para precisão sub-amostra
    let betterTau = tau;
    if (tau > 1 && tau < tauMax + 1) {
      const s0 = d[tau - 1];
      const s1 = d[tau];
      const s2 = d[tau + 1];
      const denom = 2 * (2 * s1 - s2 - s0);
      if (denom !== 0) betterTau = tau + (s2 - s0) / denom;
    }

    const freq = sampleRate / betterTau;
    if (!(freq >= minFreq * 0.97 && freq <= maxFreq * 1.03)) return { freq: null, clarity: 0 };
    return { freq, clarity };
  }

  return { detect, requiredLength, sampleRate, windowSize: W };
}
