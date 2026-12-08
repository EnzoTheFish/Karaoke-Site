# Karaokê Online — Contrato de Arquitetura

Este documento é a fonte da verdade entre as duas frentes de trabalho:

| Frente | Dono | Pastas |
| --- | --- | --- |
| Motor de áudio, detecção de tom/decibéis, pontuação, músicas | **Claude** (coordenador) | `public/js/engine/**`, `public/songs/**`, `tests/engine/**`, `docs/CONTRACT.md` |
| Design do site, UI, servidor, salas, conexão simultânea (tempo real) | **Codex** | `package.json`, `server/**`, `public/index.html`, `public/css/**`, `public/js/app/**`, `public/assets/**`, `tests/server/**`, `README.md` |

Ninguém edita a pasta do outro. Se precisar de mudança no contrato, peça ao coordenador.

## Stack

- Node.js >= 20 (ES modules, `"type": "module"`), **Express** + **Socket.IO** no servidor.
- Front-end sem build step: HTML + CSS + JavaScript ES modules servidos estaticamente de `public/`.
- `npm start` → sobe o servidor em `http://localhost:3000` (porta via `PORT`).
- `npm test` → `node --test tests/` (testes do motor e do servidor).
- Interface toda em **português do Brasil**.

## 1. Motor (`public/js/engine/index.js`)

```js
import { KaraokeEngine, loadSongList, loadSong, analyzeAudioToSong } from '/js/engine/index.js';
```

### Carregar músicas

- `await loadSongList()` → `[{ id, title, artist, difficulty, duration, bpm }]` (lê `/songs/index.json`).
- `await loadSong(id)` → objeto **Song normalizado** (lê `/songs/<id>.json`).
- `await analyzeAudioToSong(fileOrArrayBuffer, { title, artist, lyrics, onProgress, signal })` → Song normalizado
  gerado a partir do áudio original (funciona com a música completa, voz + instrumentos; a cappella é ainda melhor).
  Realça a voz (centro do estéreo), extrai a melodia (tom + volume) e vira notas. `lyrics` (opcional) é
  `{ lrc }` (letra sincronizada, formato LRC `[mm:ss.xx] linha`) ou `{ text }` (letra simples colada): com letra,
  cada sílaba vira uma nota alinhada e só os trechos cantados são analisados. `onProgress(p)` com p de 0 a 1.
  Retorna também `song.audioBlob` (o arquivo) e `song.lyricsSource` (`'lrc' | 'text' | null`).
  Erros com `.code`: `'no-melody'`, `'decode-failed'`.
- `await searchLyrics({ title, artist, duration })` → até 8 candidatos do LRCLIB (banco aberto de letras), melhores
  primeiro: `[{ id, title, artist, album, duration, synced, lrc, text }]` (`synced` = tem horários; `lrc`/`text`
  podem ser `null`). `duration` (s) do arquivo ajuda a escolher a versão certa. Rejeita com `.code = 'lyrics-offline'`.
- `guessTitleArtist(fileName)` → `{ title, artist }` a partir de nomes como "Artista - Título.mp3".

Song normalizado:

```js
{
  id, title, artist, bpm, duration,          // duration em segundos
  difficulty: 'fácil' | 'médio' | 'difícil',
  audio: null | '/songs/audio/x.mp3' | '/api/audio/<id>', // trilha original opcional (o motor toca se houver)
  beatsPerBar,                               // 3 ou 4 (músicas próprias: ausente)
  notes: [ { index, start, end, midi, lyric, line, velocity } ], // segundos; midi = nota MIDI (60 = Dó central)
                                             // lyric já traz espaço final quando a palavra termina:
                                             // para renderizar uma linha, concatene as lyrics das notas.
                                             // velocity 0..1 = dinâmica (volume alvo em dB relativos)
  chords: [ { start, end, root, quality } ],  // acompanhamento sintetizado
  lines: [ { index, start, end, text, noteIndexes: [..] } ],      // linhas de letra
  range: { minMidi, maxMidi }                                      // para desenhar a pista de tons
}
```

Um Song normalizado é JSON-serializável (exceto `audioBlob`), então pode ser enviado pelo socket para os outros
jogadores da sala (`engine.serializeSong(song)` remove o que não é serializável).

### Ciclo de vida

```js
const engine = new KaraokeEngine({ backingVolume: 0.6, guideVolume: 0.5 });
await engine.init();          // PRECISA ser chamado dentro de um clique (pede microfone, cria AudioContext)
await engine.calibrate(1500); // opcional: mede ruído ambiente por 1,5 s → { noiseFloorDb }
await engine.loadSong(song);  // prepara pontuação e trilha (Promise: decodifica o áudio original, se houver)
await engine.start({ startAt }); // startAt = timestamp em ms no relógio performance.now() local
                              // (omitido = começa em 3 s). Use para sincronizar todos os jogadores.
engine.stop();                // interrompe; emite 'end' com o resultado parcial
engine.destroy();             // libera microfone e AudioContext
engine.getCurrentTime();      // tempo da música em segundos (negativo durante a contagem)
engine.getState();            // ScoreState atual
engine.setBackingVolume(0..1); engine.setGuideVolume(0..1); engine.setLatencyMs(ms);
engine.on(evento, handler); engine.off(evento, handler);
```

### Eventos

| Evento | Frequência | Payload |
| --- | --- | --- |
| `frame` | ~45/s | `{ time, freq, midi, db, voiced, clarity, target, centsOff, hit }` |
| `note` | ao fim de cada nota da música | `NoteJudgement` |
| `score` | ~5/s e após cada nota | `ScoreState` |
| `line` | quando muda a linha da letra | `{ lineIndex }` |
| `countdown` | 3, 2, 1 antes de começar | `{ value }` |
| `end` | fim da música ou `stop()` | `Result` |
| `error` | erros (ex.: microfone negado) | `{ code, message }` |

- `frame.time`: tempo da música (s). `freq`: Hz ou `null`. `midi`: número MIDI fracionário ou `null`.
  `db`: volume em dBFS (−100 a 0). `voiced`: a pessoa está cantando. `target`: `{ midi, lyric, index }` da nota
  atual ou `null`. `centsOff`: desvio em cents da nota alvo (já corrigido de oitava) ou `null`. `hit`: dentro
  da tolerância.
- `NoteJudgement`: `{ index, rating, accuracy, points, pitch, timing, volume }` — `rating` ∈
  `'perfeito' | 'ótimo' | 'bom' | 'ok' | 'errou'`; `accuracy`/`pitch`/`timing`/`volume` em 0..1.
- `ScoreState`:
  ```js
  { score,            // 0..10000 (inteiro)
    accuracy,         // 0..100 média ponderada até agora
    pitch, timing, volume, // 0..100 por critério
    combo, maxCombo,
    notesJudged, notesTotal,
    ratings: { perfeito, ótimo, bom, ok, errou },
    grade }           // 'S' | 'A' | 'B' | 'C' | 'D'
  ```
- `Result` = `ScoreState` + `{ songId, finished: boolean, pitchTrace: [[t, midi|null], ...] (≈10/s), perNote: NoteJudgement[] }`.

Utilitários exportados: `midiToName(midi)` → "Dó4", `foldToOctaveOf(midi, alvo)` (para desenhar a voz
na oitava da nota alvo), `serializeSong(song)`, `normalizeSong(raw)`.

Recomende **fones de ouvido** na UI: se a trilha/melodia-guia vazar do alto-falante para o microfone, ela é
detectada como voz.

### Erros de `init()`

`engine.init()` rejeita com `Error` cujo `.code` é `'mic-denied'`, `'mic-unavailable'` ou `'unsupported'`.
A UI deve mostrar uma mensagem amigável e permitir tentar de novo.

## 2. Servidor / tempo real (Socket.IO)

Servido na mesma origem. Nomes de eventos são obrigatórios (o motor não depende deles, mas a revisão sim).

Cliente → servidor:

| Evento | Payload | Ack |
| --- | --- | --- |
| `room:create` | `{ name }` | `{ ok, code, playerId }` |
| `room:join` | `{ code, name }` | `{ ok, playerId, error? }` |
| `room:leave` | — | — |
| `room:ready` | `{ ready: boolean }` | — |
| `room:selectSong` (host) | `{ songId }` ou `{ customSong }` (Song serializado, ≤ 1 MB) | `{ ok }` |
| `game:start` (host) | — | `{ ok }` |
| `game:score` | `ScoreState` resumido `{ score, accuracy, combo, grade, notesJudged }` (máx. ~5/s) | — |
| `game:pitch` | `{ t, midi \| null }` (máx. ~10/s, opcional, para mostrar a voz dos outros) | — |
| `game:finish` | `Result` sem `perNote` | — |
| `chat:send` | `{ text }` | — |
| `time:ping` | `{ clientTime }` | `{ clientTime, serverTime }` |

HTTP — áudio original de música própria (para todos ouvirem a gravação original):

- O anfitrião pede um token pelo socket: `audio:token` → ack `{ ok, token }` (aleatório, uso único, expira em 5 min;
  os ids de jogador são visíveis para a sala, por isso não servem como autenticação).
- `POST /api/audio?token=<token>` com o arquivo no corpo (`Content-Type: audio/*`, ≤ 15 MB). Resposta `{ ok: true, url: '/api/audio/<id>' }`. Guardado em memória, um por sala
  (substitui o anterior) e apagado quando a sala é removida.
- `GET /api/audio/<id>` devolve o arquivo com o mesmo Content-Type.
- O cliente do anfitrião faz: `analyzeAudioToSong(file)` → upload → `serial.audio = url` → `room:selectSong { customSong }`.

Servidor → cliente: `room:state` (sala: código, host, jogadores, prontos, **resumo** da música
`{ id, title, artist, duration, difficulty, custom }` — a música completa só vai em `game:starting` —, fase
`lobby | countdown | playing | results`), `game:starting` `{ startAtServer, song }`, `game:scores`
(placar ao vivo de todos), `game:pitch` (`{ playerId, t, midi }`), `game:results` (ranking final),
`chat:message`, `room:error`.

Sincronização: o cliente mede o offset do relógio com vários `time:ping` (usa o de menor RTT) e converte
`startAtServer` (ms epoch do servidor, ~5 s no futuro) para `performance.now()` local:
`startAt = performance.now() + (startAtServer - (Date.now() + offset))`, e passa para `engine.start({ startAt })`.

Regras: código de sala de 5 letras, até 8 jogadores, host transferido se sair, sala apagada quando vazia,
servidor valida e limita payloads (pontuação 0..10000, nomes ≤ 20 chars, chat ≤ 200 chars, rate limit).
Fim de partida: quando todos enviam `game:finish` ou `duration + 10 s` após o início.
