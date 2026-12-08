// Desloca a voz inteira por oitavas, sem dobrar cada nota em direção ao alvo.
const shiftFor = (target, midi) => Math.round((target - midi) / 12);
function mode(values, previous = 0) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  let winner = previous,
    count = counts.get(previous) || 0;
  for (const [value, votes] of counts)
    if (votes > count) {
      winner = value;
      count = votes;
    }
  return { winner, count };
}
export class StableOctave {
  constructor() {
    this.offset = 0;
    this.samples = [];
  }
  add(time, midi, targetMidi) {
    this.samples = this.samples.filter((p) => p.time >= time - 1.5);
    if (Number.isFinite(midi) && Number.isFinite(targetMidi)) {
      this.samples.push({ time, shift: shiftFor(targetMidi, midi) });
      const { winner, count } = mode(
        this.samples.map((p) => p.shift),
        this.offset / 12,
      );
      // Uma troca de alvo isolada não deve mudar a oitava de toda a voz.
      if (
        this.samples.length >= 10 &&
        time - this.samples[0].time >= 0.25 &&
        count / this.samples.length >= 0.65
      )
        this.offset = winner * 12;
    }
    return midi == null ? null : midi + this.offset;
  }
}
export function songOctaveOffset(song, points) {
  let index = 0;
  const shifts = [];
  for (const [time, midi] of points) {
    while (index < song.notes.length && song.notes[index].end < time) index++;
    const target = song.notes[index];
    if (Number.isFinite(midi) && target && target.start <= time)
      shifts.push(shiftFor(target.midi, midi));
  }
  return mode(shifts).winner * 12;
}
