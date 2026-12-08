import {
  candidateLyrics,
  lyricsFromText,
  uploadError,
  readAudioDuration,
  MAX_AUDIO_SIZE,
} from "./upload-utils.js";

export function setupSongUpload({
  getApi,
  canUpload,
  uploadAudio,
  onSong,
  onNotice,
}) {
  const $ = (id) => document.getElementById(id),
    dialog = $("song-upload");
  let file,
    duration,
    mode = "search",
    candidates = [],
    selected = null,
    busy = false,
    controller,
    metadataController,
    searchVersion = 0,
    fileVersion = 0;
  const formatDuration = (value) =>
    Number.isFinite(value)
      ? `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`
      : "—";
  function error(message = "") {
    $("upload-error").textContent = message;
    $("upload-error").hidden = !message;
  }
  function refresh() {
    const allowed = canUpload();
    $("open-upload").hidden = !allowed;
    $("open-upload").disabled = !allowed || busy;
    $("upload-fields").disabled = busy;
    $("analyze-song").hidden = busy;
    $("cancel-analysis").hidden = !busy;
    $("analyze-song").disabled =
      !file ||
      !$("song-title").value.trim() ||
      (mode === "search" && selected === null) ||
      (mode === "paste" && !$("lyrics-text").value.trim());
    if (!allowed && dialog.open) close();
  }
  function close() {
    controller?.abort();
    metadataController?.abort();
    searchVersion++;
    if (dialog.open) dialog.close();
  }
  function setMode(value, focus = false) {
    mode = value;
    for (const tab of dialog.querySelectorAll("[data-lyrics-mode]")) {
      const active = tab.dataset.lyricsMode === value;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      $(tab.getAttribute("aria-controls")).hidden = !active;
      if (active && focus) tab.focus();
    }
    error();
    refresh();
  }
  for (const tab of dialog.querySelectorAll("[data-lyrics-mode]")) {
    tab.onclick = () => setMode(tab.dataset.lyricsMode);
    tab.onkeydown = (event) => {
      const modes = ["search", "paste", "none"],
        index = modes.indexOf(mode);
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? 2
              : (index + (event.key === "ArrowRight" ? 1 : 2)) % 3;
        setMode(modes[next], true);
      }
    };
  }
  $("open-upload").onclick = () => {
    if (canUpload()) {
      error();
      dialog.showModal();
      refresh();
    }
  };
  $("close-upload").onclick = close;
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  $("cancel-analysis").onclick = () => controller?.abort();
  $("song-title").oninput = $("song-artist").oninput = () => {
    searchVersion++;
    selected = null;
    candidates = [];
    $("lyrics-candidates").replaceChildren();
    $("lyrics-preview").hidden = true;
    $("lyrics-search-status").textContent =
      "Dados alterados. Busque novamente para encontrar a versão certa.";
    refresh();
  };
  $("lyrics-text").oninput = () => {
    $("lyrics-char-count").textContent =
      `${$("lyrics-text").value.length.toLocaleString("pt-BR")} / 20.000`;
    refresh();
  };
  $("audio-file").onchange = async (event) => {
    const chosen = event.target.files[0];
    if (!chosen) return;
    if (chosen.size > MAX_AUDIO_SIZE) {
      event.target.value = "";
      error("O áudio deve ter no máximo 15 MB.");
      return;
    }
    const version = ++fileVersion;
    metadataController?.abort();
    metadataController = new AbortController();
    file = chosen;
    duration = undefined;
    selected = null;
    candidates = [];
    searchVersion++;
    error();
    $("lyrics-candidates").replaceChildren();
    $("lyrics-preview").hidden = true;
    $("lyrics-search-status").textContent =
      "Letras sincronizadas acompanham o tempo da gravação.";
    $("audio-file-name").textContent = chosen.name;
    $("audio-file-meta").textContent =
      `${(chosen.size / 1024 / 1024).toFixed(1)} MB · lendo duração…`;
    try {
      const api = await getApi(),
        guessed = api.guessTitleArtist(chosen.name);
      if (version !== fileVersion) return;
      $("song-title").value = guessed.title.slice(0, 120);
      $("song-artist").value = guessed.artist.slice(0, 120);
      refresh();
      const seconds = await readAudioDuration(
        chosen,
        metadataController.signal,
      );
      if (version !== fileVersion) return;
      duration = seconds;
      $("audio-file-meta").textContent =
        `${formatDuration(seconds)} · ${(chosen.size / 1024 / 1024).toFixed(1)} MB · clique para trocar`;
    } catch (e) {
      if (e.name !== "AbortError") error(uploadError(e));
    }
    refresh();
  };
  function chooseCandidate(index) {
    selected = index;
    for (const [i, button] of [...$("lyrics-candidates").children].entries())
      button.setAttribute("aria-pressed", String(i === index));
    const candidate = candidates[index];
    $("lyrics-preview-text").textContent = (
      candidate.text ||
      candidate.lrc ||
      ""
    )
      .replace(/^\s*\[[^\]]+\]/gm, "")
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .slice(0, 4)
      .join("\n");
    $("lyrics-preview").hidden = false;
    error();
    refresh();
  }
  $("search-lyrics").onclick = async () => {
    if (!$("song-title").value.trim()) {
      $("song-title").focus();
      return error("Informe o título da música para buscar a letra.");
    }
    const version = ++searchVersion,
      button = $("search-lyrics");
    button.disabled = true;
    button.textContent = "Buscando…";
    error();
    $("lyrics-search-status").textContent = "Buscando versões no LRCLIB…";
    selected = null;
    candidates = [];
    $("lyrics-candidates").replaceChildren();
    $("lyrics-preview").hidden = true;
    refresh();
    try {
      const api = await getApi();
      const results = await api.searchLyrics({
        title: $("song-title").value.trim(),
        artist: $("song-artist").value.trim(),
        duration,
      });
      if (version !== searchVersion || !dialog.open) return;
      candidates = results.slice(0, 8);
      $("lyrics-search-status").textContent = candidates.length
        ? `${candidates.length} ${candidates.length === 1 ? "versão encontrada. Escolha para ver a prévia." : "versões encontradas. Escolha para ver a prévia."}`
        : "Não encontramos esta música. Confira título e artista ou use Colar letra.";
      candidates.forEach((candidate, index) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "lyrics-candidate";
        item.setAttribute("aria-pressed", "false");
        const info = document.createElement("span"),
          title = document.createElement("strong"),
          details = document.createElement("small"),
          badge = document.createElement("span");
        title.textContent = candidate.title;
        details.textContent = `${candidate.artist} · ${candidate.album || "Álbum não informado"} · ${formatDuration(candidate.duration)}`;
        info.append(title, details);
        badge.className = candidate.synced ? "synced-badge" : "plain-badge";
        badge.textContent = candidate.synced
          ? "✓ Sincronizada"
          : "Texto simples";
        item.append(info, badge);
        item.onclick = () => chooseCandidate(index);
        $("lyrics-candidates").append(item);
      });
    } catch (e) {
      if (version === searchVersion)
        $("lyrics-search-status").textContent = uploadError(e);
    } finally {
      button.disabled = false;
      button.textContent = "Buscar no LRCLIB ↗";
      refresh();
    }
  };
  function progress(percent, stage) {
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    $("analysis-bar").value = value;
    $("analysis-percent").textContent = `${value}%`;
    $("analysis-stage").textContent = stage;
  }
  $("song-upload-form").onsubmit = async (event) => {
    event.preventDefault();
    if (busy || !file || !canUpload()) return;
    error();
    try {
      const lyrics =
        mode === "none"
          ? null
          : mode === "paste"
            ? lyricsFromText($("lyrics-text").value)
            : candidateLyrics(candidates[selected]);
      const title = $("song-title").value.trim(),
        artist = $("song-artist").value.trim();
      if (!title) return;
      busy = true;
      controller = new AbortController();
      const signal = controller.signal;
      refresh();
      $("analysis-progress").hidden = false;
      progress(0, "Encontrando a voz e alinhando as notas…");
      const api = await getApi();
      signal.throwIfAborted();
      const custom = await api.analyzeAudioToSong(file, {
        title,
        artist,
        lyrics,
        signal,
        onProgress: (p) => {
          if (!signal.aborted)
            progress(p * 90, "Encontrando a voz e alinhando as notas…");
        },
      });
      signal.throwIfAborted();
      const serial = api.serializeSong(custom);
      if (new TextEncoder().encode(JSON.stringify(serial)).length > 1024 * 1024)
        throw new Error(
          "A análise ultrapassou 1 MB. Experimente um trecho menor.",
        );
      progress(92, "Compartilhando a gravação original com sua sala…");
      serial.audio = await uploadAudio(file, signal);
      signal.throwIfAborted();
      progress(98, "Preparando seu repertório…");
      await onSong(serial);
      signal.throwIfAborted();
      progress(100, "Sua música está pronta!");
      onNotice(
        "Música pronta! Todos ouvem a gravação original, com a letra e as notas compartilhadas.",
      );
      dialog.close();
    } catch (e) {
      error(uploadError(e));
    } finally {
      busy = false;
      controller = null;
      $("analysis-progress").hidden = true;
      refresh();
    }
  };
  refresh();
  return { update: refresh, close };
}
