export function setupCanvas(canvas) {
  const ratio = Math.min(devicePixelRatio || 1, 2),
    { width, height } = canvas.getBoundingClientRect();
  if (
    canvas.width !== Math.round(width * ratio) ||
    canvas.height !== Math.round(height * ratio)
  ) {
    canvas.width = width * ratio;
    canvas.height = height * ratio;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}
function trace(ctx, points, x, y, color, thin = false) {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = thin ? 1.5 : 3;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  let pen = false;
  for (const [t, midi] of points) {
    if (midi == null || !Number.isFinite(midi)) {
      pen = false;
      continue;
    }
    if (pen) ctx.lineTo(x(t), y(midi));
    else ctx.moveTo(x(t), y(midi));
    pen = true;
  }
  if (!thin) {
    ctx.shadowColor = color;
    ctx.shadowBlur = 9;
  }
  ctx.stroke();
  ctx.shadowBlur = 0;
}
export function drawTrack(
  canvas,
  song,
  time,
  local,
  remote,
  players,
  judgements,
  frame,
  octaveOffset = 0,
) {
  if (!song) return;
  const { ctx, width: w, height: h } = setupCanvas(canvas),
    low = song.range.minMidi - 4,
    high = song.range.maxMidi + 4;
  const y = (m) => h - 20 - ((m - low) / Math.max(1, high - low)) * (h - 40),
    x = (t) => w * 0.23 + ((t - time) * w) / 9;
  for (let m = Math.floor(low); m <= high; m++) {
    ctx.beginPath();
    ctx.strokeStyle = m % 12 === 0 ? "#ffffff13" : "#ffffff07";
    ctx.moveTo(0, y(m));
    ctx.lineTo(w, y(m));
    ctx.stroke();
    if (m % 12 === 0) {
      ctx.fillStyle = "#777184";
      ctx.font = "9px sans-serif";
      ctx.fillText(`Dó ${Math.floor(m / 12) - 1}`, 8, y(m) - 5);
    }
  }
  for (let t = Math.ceil(time - 3); t < time + 9; t++) {
    ctx.strokeStyle = "#ffffff07";
    ctx.beginPath();
    ctx.moveTo(x(t), 0);
    ctx.lineTo(x(t), h);
    ctx.stroke();
  }
  const barHeight = Math.max(
    7,
    Math.min(16, ((h - 40) / Math.max(1, high - low)) * 0.7),
  );
  for (const n of song.notes) {
    if (x(n.end) < 0 || x(n.start) > w) continue;
    const rating = judgements.get(n.index);
    const hit = frame?.hit && frame.target?.index === n.index;
    ctx.fillStyle = rating
      ? ["perfeito", "ótimo", "bom"].includes(rating)
        ? "#55e0be"
        : rating === "ok"
          ? "#fbbf24"
          : "#874e60"
      : n.start <= time && n.end >= time
        ? "#c4a2ff"
        : "#7855a8";
    if (hit) {
      ctx.shadowColor = "#55e0be";
      ctx.shadowBlur = 7;
    }
    ctx.beginPath();
    ctx.roundRect(
      x(n.start),
      y(n.midi) - barHeight / 2,
      Math.max(3, x(n.end) - x(n.start) - 2),
      barHeight,
      4,
    );
    ctx.fill();
    ctx.shadowBlur = 0;
    if (n.lyric && x(n.end) - x(n.start) > 25) {
      ctx.fillStyle = "#d5c9e5";
      ctx.font = "10px sans-serif";
      ctx.fillText(
        n.lyric,
        x(n.start) + 2,
        y(n.midi) + 22,
        x(n.end) - x(n.start),
      );
    }
  }
  for (const [id, points] of remote)
    trace(
      ctx,
      points.filter((p) => p[0] > time - 3),
      x,
      y,
      players.find((p) => p.id === id)?.color || "#fb82b5",
      true,
    );
  trace(
    ctx,
    local
      .filter((p) => p[0] > time - 3)
      .map(([t, midi]) => [t, midi == null ? null : midi + octaveOffset]),
    x,
    y,
    "#55e0be",
  );
  ctx.strokeStyle = "#eee7ff99";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x(time), 0);
  ctx.lineTo(x(time), h);
  ctx.stroke();
  ctx.fillStyle = "#eee7ff";
  ctx.beginPath();
  ctx.moveTo(x(time) - 5, 0);
  ctx.lineTo(x(time) + 5, 0);
  ctx.lineTo(x(time), 7);
  ctx.fill();
}
export function drawResult(canvas, song, points) {
  if (!song) return;
  const { ctx, width: w, height: h } = setupCanvas(canvas),
    low = song.range.minMidi - 4,
    high = song.range.maxMidi + 4;
  const x = (t) => 8 + (t / song.duration) * (w - 16),
    y = (m) => h - 20 - ((m - low) / Math.max(1, high - low)) * (h - 40);
  ctx.fillStyle = "#926bb9";
  for (const n of song.notes)
    ctx.fillRect(
      x(n.start),
      y(n.midi) - 3,
      Math.max(2, x(n.end) - x(n.start)),
      6,
    );
  const octaveOffset = songOctaveOffset(song, points);
  const folded = points.map(([t, midi]) => [
    t,
    midi == null ? null : midi + octaveOffset,
  ]);
  trace(ctx, folded, x, y, "#55e0be", true);
}
import { songOctaveOffset } from "./pitch-view.js";
