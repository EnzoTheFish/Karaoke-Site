export const MAX_LYRICS_LENGTH = 20000;
export const MAX_AUDIO_SIZE = 15 * 1024 * 1024;
export function lyricsFromText(value) {
  if (value.length > MAX_LYRICS_LENGTH)
    throw new Error("A letra deve ter no máximo 20.000 caracteres.");
  const text = value.trim();
  if (!text)
    throw new Error("Cole a letra antes de analisar, ou escolha Sem letra.");
  return /^\s*\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/m.test(text)
    ? { lrc: text }
    : { text };
}
export function candidateLyrics(candidate) {
  if (!candidate)
    throw new Error(
      "Escolha uma versão da letra, cole a sua ou selecione Sem letra.",
    );
  const value =
    candidate.synced && candidate.lrc
      ? { lrc: candidate.lrc }
      : candidate.text
        ? { text: candidate.text }
        : null;
  if (!value)
    throw new Error(
      "Esta versão não contém letra. Escolha outra ou cole a letra.",
    );
  if ((value.lrc || value.text).length > MAX_LYRICS_LENGTH)
    throw new Error(
      "Esta letra ultrapassa 20.000 caracteres. Cole uma versão mais curta.",
    );
  return value;
}
export function uploadError(error) {
  if (error.name === "AbortError")
    return "Análise cancelada. Você pode ajustar a letra e tentar de novo.";
  if (error.code === "no-melody")
    return "Não encontramos voz cantada neste áudio. Experimente outra gravação ou um trecho com voz mais clara.";
  if (error.code === "decode-failed")
    return "Formato de áudio não suportado. Experimente um arquivo MP3 ou WAV.";
  if (error.code === "lyrics-offline")
    return "Não conseguimos acessar o LRCLIB agora. Tente novamente ou use Colar letra.";
  return (
    error.message || "Não foi possível preparar a música. Tente novamente."
  );
}
export function readAudioDuration(file, signal) {
  return new Promise((resolve, reject) => {
    const audio = new Audio(),
      url = URL.createObjectURL(file);
    const cleanup = () => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      audio.onloadedmetadata = audio.onerror = null;
      signal?.removeEventListener("abort", abort);
      audio.removeAttribute("src");
      audio.load();
    };
    const finish = (value, error) => {
      cleanup();
      error ? reject(error) : resolve(value);
    };
    const abort = () =>
      finish(undefined, new DOMException("Cancelado", "AbortError"));
    const timer = setTimeout(() => finish(undefined), 10000);
    audio.preload = "metadata";
    audio.onloadedmetadata = () =>
      finish(Number.isFinite(audio.duration) ? audio.duration : undefined);
    audio.onerror = () => finish(undefined);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) return abort();
    audio.src = url;
  });
}
