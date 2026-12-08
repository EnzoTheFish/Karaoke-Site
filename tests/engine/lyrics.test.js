import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syllabify, lineToSyllables, parseLrc, parseTextLyrics, isLrc, guessTitleArtist, searchLyrics, alignLyrics } from '../../public/js/engine/lyrics.js';

test('divisão silábica em português', () => {
  const cases = {
    cantar: 'can-tar', carro: 'car-ro', chuva: 'chu-va', palavra: 'pa-la-vra', coração: 'co-ra-ção',
    saudade: 'sau-da-de', ipanema: 'i-pa-ne-ma', excesso: 'ex-ces-so', graça: 'gra-ça', caminho: 'ca-mi-nho',
    quero: 'que-ro', poesia: 'po-e-si-a', sozinha: 'so-zi-nha', mãe: 'mãe', estrela: 'es-tre-la',
    menina: 'me-ni-na', guitarra: 'gui-tar-ra', saída: 'sa-í-da', amor: 'a-mor', 'você,': 'vo-cê,', mar: 'mar',
    dia: 'di-a', noite: 'noi-te', canção: 'can-ção', olhar: 'o-lhar', linda: 'lin-da', baby: 'ba-by',
  };
  for (const [word, expected] of Object.entries(cases)) assert.equal(syllabify(word).join('-'), expected, word);
  assert.deepEqual(lineToSyllables('Olha que coisa'), ['O', 'lha ', 'que ', 'coi', 'sa ']);
});

test('LRC e texto simples', () => {
  const lrc = '[ar:Teste]\n[00:12.50] Primeira linha\n[00:15.00]Segunda <00:15.50>linha\n[00:18.00]\n[01:02.3] Última';
  assert.ok(isLrc(lrc));
  assert.ok(!isLrc('Só texto\nsem tempo'));
  const lines = parseLrc(lrc);
  assert.deepEqual(lines.map((l) => l.text), ['Primeira linha', 'Segunda linha', 'Última']);
  assert.equal(lines[0].start, 12.5);
  assert.equal(lines[0].end, 15);
  assert.equal(lines[1].end, 18); // linha vazia encerra o trecho
  assert.equal(lines[2].start, 62.3);
  assert.equal(lines[2].end, null);
  assert.deepEqual(parseTextLyrics('[Refrão]\nLinha um\n\n  Linha   dois  ').map((l) => l.text), ['Linha um', 'Linha dois']);
});

test('título e artista pelo nome do arquivo', () => {
  assert.deepEqual(guessTitleArtist('Tom Jobim - Garota de Ipanema (Official Video).mp3'), { artist: 'Tom Jobim', title: 'Garota de Ipanema' });
  assert.deepEqual(guessTitleArtist('03 - Aquarela.m4a'), { artist: '', title: 'Aquarela' });
  assert.deepEqual(guessTitleArtist('minha_musica.wav'), { artist: '', title: 'minha musica' });
});

test('busca no LRCLIB: ordena por letra sincronizada e duração; erro de rede vira lyrics-offline', async () => {
  const fake = [
    { id: 1, trackName: 'Canção', artistName: 'Banda', albumName: 'A', duration: 250, syncedLyrics: null, plainLyrics: 'x' },
    { id: 2, trackName: 'Canção', artistName: 'Banda', albumName: 'B', duration: 199, syncedLyrics: '[00:01.00] x', plainLyrics: 'x' },
    { id: 3, trackName: 'Canção', artistName: 'Banda', albumName: 'C', duration: 230, syncedLyrics: '[00:01.00] x', plainLyrics: 'x' },
    { id: 4, trackName: 'Canção', artistName: 'Banda', duration: 200, instrumental: true },
  ];
  let url;
  const fetchImpl = async (u) => ((url = u), { ok: true, json: async () => fake });
  const r = await searchLyrics({ title: 'Canção', artist: 'Banda', duration: 200 }, { fetchImpl });
  assert.match(url, /lrclib\.net\/api\/search\?track_name=Can%C3%A7%C3%A3o&artist_name=Banda/);
  assert.deepEqual(r.map((x) => x.id), [2, 3, 1]);
  assert.equal(r[0].synced, true);
  await assert.rejects(searchLyrics({ title: 'x' }, { fetchImpl: async () => { throw new TypeError('offline'); } }), { code: 'lyrics-offline' });
});

test('alinhamento: uma nota por sílaba, notas extras viram continuação, notas faltando são divididas', () => {
  const notes = [
    { start: 1.0, end: 1.4, midi: 60, velocity: 0.7 },
    { start: 1.45, end: 1.6, midi: 62, velocity: 0.7 },
    { start: 1.62, end: 2.4, midi: 64, velocity: 0.7 }, // longa: precisa dividir
    { start: 5.0, end: 5.3, midi: 65, velocity: 0.7 }, // fora das linhas → descartada
  ];
  const { notes: out, lines } = alignLyrics([{ start: 0.9, end: 2.6, text: 'Can-ta comigo' }], notes);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, 'Can-ta comigo');
  assert.equal(out.map((n) => n.lyric).join(''), 'Can-ta comigo ');
  assert.ok(out.every((n) => n.end <= 2.6));
  for (let i = 1; i < out.length; i++) assert.ok(out[i].start >= out[i - 1].end - 1e-9);
});
