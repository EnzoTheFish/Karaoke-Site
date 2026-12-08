import { drawTrack, drawResult } from "./canvas.js";
import { StableOctave } from "./pitch-view.js";
import { setupSongUpload } from "./song-upload.js";

const $ = (id) => document.getElementById(id),
  params = new URLSearchParams(location.search),
  socket = io();
let engine,
  api,
  room,
  playerId,
  song,
  songList = [],
  screen = "home",
  micReady = false,
  offset = 0,
  localResult,
  frame = {},
  localTrace = [],
  remoteTrace = new Map(),
  judgements = new Map(),
  octave = new StableOctave(),
  lastPitch = 0,
  lastScore = 0,
  activeGame = false,
  toastTimer,
  judgementTimer,
  animatedScore = 0,
  targetScore = 0,
  reconnectRoom,
  uploader;
let clockSync,
  lastSyncAt = -Infinity;
const fmt = (s) =>
  `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, "0")}`;
function show(name) {
  if (name !== "lobby") uploader?.close();
  screen = name;
  for (const el of document.querySelectorAll(".screen"))
    el.hidden = el.id !== name;
  window.scrollTo({ top: 0, behavior: "instant" });
  if (name === "results") {
    clearTimeout(toastTimer);
    $("toast").hidden = true;
    requestAnimationFrame(() =>
      drawResult($("result-canvas"), song, localResult?.pitchTrace || []),
    );
  }
}
function toast(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 6500);
}
function micError(e) {
  toast(
    e.code === "mic-denied"
      ? "Microfone bloqueado. Clique no cadeado da barra de endereço, permita o microfone e tente novamente."
      : e.code === "unsupported"
        ? "Este navegador precisa de HTTPS ou localhost para usar o microfone. Abra um endereço seguro e tente novamente."
        : e.message ||
          "Não foi possível acessar o microfone. Confira se ele está conectado.",
  );
}
function request(event, payload) {
  return new Promise((resolve, reject) => {
    socket
      .timeout(7000)
      .emit(event, payload, (err, data) =>
        err
          ? reject(
              new Error("O servidor demorou a responder. Tente novamente."),
            )
          : data?.ok === false
            ? reject(new Error(data.error || "Não foi possível concluir."))
            : resolve(data),
      );
  });
}
async function syncClock() {
  if (clockSync) return clockSync;
  if (performance.now() - lastSyncAt < 5000) return;
  clockSync = measureClock();
  try {
    await clockSync;
  } finally {
    clockSync = null;
  }
}
async function measureClock() {
  let best = Infinity;
  for (let i = 0; i < 7; i++) {
    const before = Date.now();
    try {
      const pong = await request("time:ping", { clientTime: before }),
        after = Date.now(),
        rtt = after - before;
      if (rtt < best) {
        best = rtt;
        offset = pong.serverTime - (before + after) / 2;
      }
    } catch {
      break;
    }
  }
  if (best < Infinity) lastSyncAt = performance.now();
}
function releaseEngine() {
  activeGame = false;
  engine?.destroy();
  engine = null;
  micReady = false;
}
async function initEngine() {
  if (!api)
    api = await import(
      params.get("mock") === "1" ? "./engine-mock.js" : "/js/engine/index.js"
    );
  if (!engine) {
    engine = new api.KaraokeEngine({ backingVolume: 0.6, guideVolume: 0.5 });
    engine.on("frame", (f) => {
      frame = f;
      $("mic-db").textContent = `${Math.round(f.db)} dB`;
      $("game-db").textContent = `${Math.round(f.db)} dB`;
      $("mic-level").style.width = $("game-level").style.width =
        `${Math.max(0, Math.min(100, (f.db + 80) / 0.7))}%`;
      $("mic-note").textContent =
        f.voiced && f.midi != null
          ? `${["Dó", "Dó♯", "Ré", "Ré♯", "Mi", "Fá", "Fá♯", "Sol", "Sol♯", "Lá", "Lá♯", "Si"][((Math.round(f.midi) % 12) + 12) % 12]} · ${Math.round(f.freq || 0)} Hz`
          : "Cante uma nota…";
      if (!activeGame) return;
      const folded = octave.add(f.time, f.midi, f.target?.midi);
      localTrace.push([f.time, f.midi]);
      while (localTrace.length > 900) localTrace.shift();
      if (performance.now() - lastPitch >= 110) {
        socket.volatile.emit("game:pitch", { t: f.time, midi: folded });
        lastPitch = performance.now();
      }
      renderLyrics(f.time);
      $("game-time").textContent = `${fmt(f.time)} / ${fmt(song.duration)}`;
      $("progress").style.width =
        `${Math.min(100, Math.max(0, (f.time / song.duration) * 100))}%`;
      if (f.time >= 0) $("countdown").textContent = "";
    });
    engine.on("score", (s) => {
      if (!activeGame) return;
      targetScore = s.score;
      $("combo").replaceChildren(
        document.createTextNode(s.combo),
        Object.assign(document.createElement("span"), { textContent: "×" }),
      );
      $("accuracy").textContent = `${Math.round(s.accuracy)}%`;
      if (performance.now() - lastScore >= 200) {
        socket.volatile.emit("game:score", pickScore(s));
        lastScore = performance.now();
      }
    });
    engine.on("countdown", ({ value }) => {
      $("countdown").textContent = value;
    });
    engine.on("note", (n) => {
      judgements.set(n.index, n.rating);
      $("judgement").textContent = n.rating.toUpperCase();
      $("judgement").classList.remove("pop");
      void $("judgement").offsetWidth;
      $("judgement").classList.add("pop");
      clearTimeout(judgementTimer);
      judgementTimer = setTimeout(
        () => ($("judgement").textContent = ""),
        1000,
      );
    });
    engine.on("line", () => renderLyrics(frame.time || 0));
    engine.on("end", (r) => {
      if (!activeGame) return;
      activeGame = false;
      localResult = r;
      const { perNote, ...result } = r;
      socket.emit("game:finish", result);
      $("countdown").textContent = "✓";
      toast("Sua apresentação terminou! Aguardando as outras vozes.");
    });
    engine.on("error", micError);
  }
  if (!micReady) {
    await engine.init();
    micReady = true;
  }
  return engine;
}
function pickScore(s) {
  return {
    score: s.score,
    accuracy: s.accuracy,
    combo: s.combo,
    grade: s.grade,
    notesJudged: s.notesJudged,
  };
}
async function join(create = false) {
  try {
    const name = $("name").value.trim();
    if (!name) {
      $("name").focus();
      return toast("Escolha seu nome de palco.");
    }
    const data = await request(create ? "room:create" : "room:join", {
      name,
      code: $("code").value.trim().toUpperCase(),
    });
    playerId = data.playerId;
    localStorage.setItem("canta-name", name);
    reconnectRoom = data.code || $("code").value.toUpperCase();
    show("lobby");
    syncClock();
  } catch (e) {
    toast(e.message);
  }
}
function renderRoom(r) {
  const oldHost = room?.host;
  room = r;
  reconnectRoom = r.code;
  $("room-code").textContent = r.code;
  $("player-count").textContent = `${r.players.length} / 8`;
  $("players").replaceChildren();
  for (const p of r.players) {
    const li = document.createElement("li"),
      avatar = document.createElement("span"),
      name = document.createElement("span"),
      status = document.createElement("span");
    avatar.className = "avatar";
    avatar.style.background = p.color;
    avatar.textContent = [...p.name][0].toUpperCase();
    name.className = "player-name";
    name.append(
      document.createTextNode(p.name + (p.id === playerId ? " (você)" : "")),
    );
    const role = document.createElement("small");
    role.textContent = p.id === r.host ? "ANFITRIÃO" : "CONVIDADO";
    name.append(role);
    status.className = `status ${p.ready ? "" : "waiting"}`;
    status.textContent = p.ready ? "✓ Pronto" : "Aquecendo";
    li.append(avatar, name, status);
    $("players").append(li);
  }
  const host = r.host === playerId,
    ready = r.players.find((p) => p.id === playerId)?.ready;
  $("start").hidden = !host;
  $("start").disabled =
    !r.song || !r.players.every((p) => p.ready) || r.phase !== "lobby";
  $("ready").textContent = ready ? "Pronto! Desmarcar" : "Estou pronto ✓";
  $("ready").disabled = r.phase !== "lobby";
  $("host-message").textContent = host
    ? "Você é o anfitrião. Escolha a música e comece o show."
    : "O anfitrião escolhe a música e inicia o show.";
  uploader?.update();
  $("selected-song").textContent = r.song
    ? `♪ ${r.song.title} · ${fmt(r.song.duration)}`
    : "Escolha uma música para começar.";
  if (oldHost && oldHost !== r.host)
    toast(
      host
        ? "O anfitrião saiu. Agora você comanda o palco!"
        : "O anfitrião saiu. A sala tem um novo anfitrião.",
    );
  renderSongs();
  if (r.phase === "lobby" && ["game", "results"].includes(screen)) {
    activeGame = false;
    show("lobby");
  }
}
function renderSongs() {
  $("songs").replaceChildren();
  if (room?.song?.custom) {
    const custom = room.song,
      card = document.createElement("div");
    card.className = "song-card selected custom-song-card";
    card.setAttribute("aria-label", "Música enviada selecionada");
    const art = document.createElement("div");
    art.className = "song-art";
    art.textContent = "♫";
    const badge = document.createElement("small");
    badge.textContent = "MÚSICA ENVIADA ✓";
    art.append(badge);
    const title = document.createElement("strong");
    title.textContent = custom.title;
    const artist = document.createElement("small");
    artist.textContent = custom.artist;
    const meta = document.createElement("div");
    meta.className = "song-meta";
    meta.textContent = `● ${custom.difficulty} · ${fmt(custom.duration)} · Selecionada`;
    card.append(art, title, artist, meta);
    $("songs").append(card);
  }
  for (const s of songList) {
    const b = document.createElement("button");
    b.className = `song-card ${room?.song?.id === s.id ? "selected" : ""}`;
    b.disabled =
      !room ||
      room.host !== playerId ||
      !["lobby", "results"].includes(room.phase);
    b.setAttribute("aria-pressed", String(room?.song?.id === s.id));
    const art = document.createElement("div");
    art.className = "song-art";
    art.textContent = "♫";
    const badge = document.createElement("small");
    badge.textContent =
      room?.song?.id === s.id ? "SELECIONADA ✓" : "CANTA JUNTO ORIGINAL";
    art.append(badge);
    const title = document.createElement("strong");
    title.textContent = s.title;
    const artist = document.createElement("small");
    artist.textContent = s.artist;
    const meta = document.createElement("div");
    meta.className = "song-meta";
    const diff = document.createElement("span");
    diff.textContent = `● ${s.difficulty}`;
    const duration = document.createElement("span");
    duration.textContent = `${fmt(s.duration)} · ${s.bpm} BPM`;
    meta.append(diff, duration);
    b.append(art, title, artist, meta);
    b.onclick = async () => {
      try {
        await request("room:selectSong", { songId: s.id });
      } catch (e) {
        toast(e.message);
      }
    };
    $("songs").append(b);
  }
  if (!songList.length) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent =
      "A biblioteca está carregando. Você também pode enviar sua música.";
    $("songs").append(p);
  }
}
function renderLyrics(time) {
  let index =
    song?.lines.findIndex((l) => time >= l.start && time < l.end) ?? -1;
  const upcoming = index < 0;
  if (upcoming) index = song?.lines.findIndex((l) => l.start > time) ?? -1;
  const line = song?.lines[index];
  const current = $("lyric-current");
  current.replaceChildren();
  if (!line) current.textContent = time < 0 ? "Prepare a voz…" : "♪";
  else if (upcoming) current.textContent = line.text;
  else {
    const notes = (line.noteIndexes || [])
      .map((i) => song.notes.find((n) => n.index === i))
      .filter(Boolean);
    const syllables = notes.map((n) => n.lyric).join("");
    if (
      notes.length &&
      syllables.replace(/\s/g, "") === line.text.replace(/\s/g, "")
    )
      for (const n of notes) {
        const span = document.createElement("span");
        span.textContent = n.lyric;
        if (time >= n.start && time < n.end) span.className = "active";
        current.append(span);
      }
    else {
      current.textContent = line.text;
      const target = notes.find((n) => time >= n.start && time < n.end);
      if (target?.lyric) {
        const pos = line.text.indexOf(target.lyric);
        if (pos >= 0) {
          const span = document.createElement("span");
          span.className = "active";
          span.textContent = target.lyric;
          current.replaceChildren(
            document.createTextNode(line.text.slice(0, pos)),
            span,
            document.createTextNode(line.text.slice(pos + target.lyric.length)),
          );
        }
      }
    }
  }
  const next = index >= 0 ? song.lines[index + 1] : null;
  $("lyric-next").textContent = next?.text || "";
}
function renderScores(target, scores) {
  $(target).replaceChildren();
  scores.forEach((p, index) => {
    const li = document.createElement("li");
    li.className = "score-row";
    const place = document.createElement("span");
    place.className = "place";
    place.textContent = `${index + 1}`;
    const avatar = document.createElement("span");
    avatar.className = "avatar";
    avatar.style.background = p.color;
    avatar.textContent = [...p.name][0].toUpperCase();
    const name = document.createElement("span");
    name.className = "player-name";
    name.textContent = p.name + (p.playerId === playerId ? " (você)" : "");
    const value = document.createElement("strong");
    value.className = "score-value";
    value.textContent = Math.round(p.score).toLocaleString("pt-BR");
    li.append(place, avatar, name, value);
    $(target).append(li);
  });
}
function compactScores(scores) {
  const list = $("compact-scores");
  list.replaceChildren();
  scores.forEach((p, index) => {
    if (index > 2 && p.playerId !== playerId) return;
    const item = document.createElement("li");
    if (p.playerId === playerId) item.className = "you";
    const name = document.createElement("span");
    name.textContent = `${index + 1}. ${p.name}${p.playerId === playerId ? " (você)" : ""}`;
    const points = document.createElement("strong");
    points.textContent = Math.round(p.score).toLocaleString("pt-BR");
    item.append(name, points);
    list.append(item);
  });
}
function renderResults(ranking) {
  activeGame = false;
  if (engine && screen === "game") engine.stop();
  renderScores("final-scores", ranking);
  const me = ranking.find((p) => p.playerId === playerId),
    r = localResult || me || {};
  $("grade").textContent = r.grade || "D";
  $("result-score").textContent =
    `${Math.round(r.score || 0).toLocaleString("pt-BR")} pontos`;
  $("result-combo").textContent =
    `${Math.round(r.accuracy || 0)}% de precisão · melhor combo ${r.maxCombo || r.combo || 0}×`;
  $("result-song").textContent =
    `${song?.title || "Sua música"} · ${song?.artist || ""}`;
  $("criteria").replaceChildren();
  for (const [key, label] of [
    ["pitch", "Tom"],
    ["timing", "Ritmo"],
    ["volume", "Volume"],
  ]) {
    const row = document.createElement("div");
    row.className = "criterion";
    const text = document.createElement("span");
    text.textContent = label;
    const bar = document.createElement("div"),
      fill = document.createElement("b"),
      value = document.createElement("span");
    const num = Math.min(100, Math.max(0, r[key] || 0));
    fill.style.width = `${num}%`;
    bar.append(fill);
    value.textContent = `${Math.round(num)}%`;
    row.append(text, bar, value);
    $("criteria").append(row);
  }
  $("ratings").replaceChildren();
  for (const rating of ["perfeito", "ótimo", "bom", "ok", "errou"]) {
    const div = document.createElement("div"),
      count = document.createElement("strong"),
      label = document.createElement("small");
    count.textContent = r.ratings?.[rating] || 0;
    label.textContent = rating;
    div.append(count, label);
    $("ratings").append(div);
  }
  show("results");
}
socket.on("connect", () => {
  $("connection-dot").classList.remove("off");
  $("connection-label").textContent = "Conectado ao palco";
  $("reconnecting").hidden = true;
  if (playerId && playerId !== socket.id) {
    activeGame = false;
    engine?.stop();
    playerId = null;
    room = null;
    $("code").value = reconnectRoom || "";
    show("home");
    toast(
      "Conexão restabelecida. Entre novamente na sala; partidas em andamento ficam disponíveis ao terminar.",
    );
  }
  syncClock();
});
socket.on("disconnect", () => {
  uploader?.close();
  releaseEngine();
  lastSyncAt = -Infinity;
  $("connection-dot").classList.add("off");
  $("connection-label").textContent = "Reconectando";
  $("reconnecting").hidden = false;
});
socket.on("room:state", renderRoom);
socket.on("room:error", (e) => toast(e.message || e));
socket.on("game:starting", async (data) => {
  try {
    await initEngine();
    song = data.song;
    localResult = null;
    localTrace = [];
    remoteTrace.clear();
    judgements.clear();
    octave = new StableOctave();
    targetScore = animatedScore = 0;
    $("score").textContent = "0";
    $("combo").textContent = "0×";
    $("accuracy").textContent = "0%";
    $("game-title").textContent = song.title;
    $("game-artist").textContent = song.artist;
    $("countdown").textContent = "Prepare-se";
    $("judgement").textContent = "";
    await engine.loadSong(song);
    activeGame = true;
    show("game");
    const startAt =
      performance.now() + (data.startAtServer - (Date.now() + offset));
    await engine.start({ startAt });
    renderScores(
      "live-scores",
      room.players.map((p) => ({ ...p, playerId: p.id, score: 0 })),
    );
    compactScores(
      room.players.map((p) => ({ ...p, playerId: p.id, score: 0 })),
    );
  } catch (e) {
    micError(e);
  }
});
socket.on("game:scores", (scores) => {
  renderScores("live-scores", scores);
  compactScores(scores);
});
socket.on("game:pitch", ({ playerId: id, t, midi }) => {
  if (!remoteTrace.has(id)) remoteTrace.set(id, []);
  const points = remoteTrace.get(id);
  points.push([t, midi]);
  while (points.length > 150) points.shift();
});
socket.on("game:results", renderResults);
socket.on("chat:message", (p) => {
  const row = document.createElement("p"),
    name = document.createElement("strong");
  name.textContent = `${p.name}: `;
  row.append(name, document.createTextNode(p.text));
  $("messages").append(row);
  while ($("messages").children.length > 80) $("messages").firstChild.remove();
  $("messages").scrollTop = $("messages").scrollHeight;
});
$("create").onclick = () => join(true);
$("join").onclick = () => join();
$("code").oninput = () =>
  ($("code").value = $("code")
    .value.toUpperCase()
    .replace(/[^A-Z]/g, ""));
$("code").onkeydown = (e) => {
  if (e.key === "Enter") join();
};
for (const el of document.querySelectorAll(".leave"))
  el.onclick = () => {
    releaseEngine();
    socket.emit("room:leave");
    room = null;
    playerId = null;
    reconnectRoom = null;
    $("messages").replaceChildren();
    show("home");
  };
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copiado! Compartilhe com sua galera.");
  } catch {
    toast(`Copie e compartilhe: ${text}`);
  }
}
$("copy-code").onclick = () => copy(room.code);
$("copy-link").onclick = () => copy(`${location.origin}/?sala=${room.code}`);
$("chat-form").onsubmit = (e) => {
  e.preventDefault();
  const text = $("chat").value.trim();
  if (text) socket.emit("chat:send", { text });
  $("chat").value = "";
};
$("open-mic").onclick = () => show("mic");
$("back-lobby").onclick = () => show("lobby");
$("enable-mic").onclick = async () => {
  const b = $("enable-mic");
  b.disabled = true;
  try {
    await initEngine();
    $("mic-status").textContent =
      "Faça silêncio por um instante. Medindo o ruído ambiente…";
    const result = await engine.calibrate(1500);
    $("mic-status").textContent =
      `Tudo pronto! Ruído ambiente: ${Math.round(result.noiseFloorDb)} dB. Cante para ver seu tom.`;
    b.textContent = "Calibrar novamente";
  } catch (e) {
    micError(e);
    $("mic-status").textContent = "Confira as permissões e tente novamente.";
  } finally {
    b.disabled = false;
  }
};
$("ready").onclick = async () => {
  try {
    if (!room.players.find((p) => p.id === playerId)?.ready) {
      await initEngine();
      await syncClock();
    }
    socket.emit("room:ready", {
      ready: !room.players.find((p) => p.id === playerId)?.ready,
    });
  } catch (e) {
    micError(e);
    show("mic");
  }
};
$("start").onclick = async () => {
  try {
    await request("game:start");
  } catch (e) {
    toast(e.message);
  }
};
$("stop-game").onclick = () => engine?.stop();
$("backing").oninput = (e) => engine?.setBackingVolume(+e.target.value);
$("guide").oninput = (e) => engine?.setGuideVolume(+e.target.value);
$("again").onclick = async () => {
  if (room?.host === playerId) {
    try {
      await request(
        "room:selectSong",
        room.song.custom ? { customSong: song } : { songId: room.song.id },
      );
    } catch (e) {
      toast(e.message);
    }
  } else {
    show("lobby");
    toast("Aguarde o anfitrião preparar a próxima música.");
  }
};
uploader = setupSongUpload({
  getApi: async () => {
    if (!api)
      api = await import(
        params.get("mock") === "1" ? "./engine-mock.js" : "/js/engine/index.js"
      );
    return api;
  },
  canUpload: () =>
    !!room &&
    room.host === playerId &&
    ["lobby", "results"].includes(room.phase),
  uploadAudio: async (file, signal) => {
    const { token } = await request("audio:token");
    signal.throwIfAborted();
    const response = await fetch(
      `/api/audio?token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": file.type.startsWith("audio/")
            ? file.type
            : "audio/octet-stream",
        },
        body: file,
        signal,
      },
    );
    const upload = await response.json();
    if (!response.ok)
      throw new Error(upload.error || "Não foi possível enviar o áudio.");
    return upload.url;
  },
  onSong: (customSong) => request("room:selectSong", { customSong }),
  onNotice: (text) => {
    $("upload-status").textContent = text;
  },
});
$("name").value = localStorage.getItem("canta-name") || "";
$("code").value = (params.get("sala") || "").toUpperCase().slice(0, 5);
async function library() {
  try {
    api = await import(
      params.get("mock") === "1" ? "./engine-mock.js" : "/js/engine/index.js"
    );
    songList = await api.loadSongList();
    renderSongs();
  } catch {
    toast(
      "Não foi possível carregar a biblioteca. Atualize a página para tentar novamente.",
    );
  }
}
library();
function animate() {
  if (screen === "game") {
    animatedScore += (targetScore - animatedScore) * 0.18;
    $("score").textContent = Math.round(animatedScore).toLocaleString("pt-BR");
    drawTrack(
      $("pitch-canvas"),
      song,
      engine?.getCurrentTime() || 0,
      localTrace,
      remoteTrace,
      room?.players || [],
      judgements,
      frame,
      octave.offset,
    );
  }
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);
window.addEventListener("resize", () => {
  if (screen === "results")
    drawResult($("result-canvas"), song, localResult?.pitchTrace || []);
});
