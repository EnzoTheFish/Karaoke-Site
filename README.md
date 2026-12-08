# Canta Junto

Karaokê multiplayer em português, com até oito pessoas por sala, pista de tons, voz guia, chat e placar em tempo real. Interface escura com roxo neon e verde, responsiva a partir de 360 px e sem build de front-end.

## Rodar

Requer Node.js 20 ou superior (desenvolvido com Node 24).

```sh
npm install
npm start
```

Abra http://localhost:3000. A porta pode ser definida pela variável de ambiente `PORT`. Para reiniciar automaticamente ao editar o servidor, use `npm run dev`.

## Cantar com amigos

1. Informe seu nome e crie uma sala. Compartilhe o código de cinco letras ou o link de convite.
2. O anfitrião escolhe uma música. Cada participante testa e permite o microfone, de preferência usando fones de ouvido, e clica em **Estou pronto**.
3. O anfitrião começa o show. A partida começa cinco segundos depois, com relógios sincronizados; acompanhe as barras e a letra e confira o ranking ao final.
4. **Jogar de novo** prepara a sala para outra rodada. Se o anfitrião sair, outro participante assume automaticamente.

Na rede local, o servidor aceita conexões em todas as interfaces: compartilhe `http://IP-DO-COMPUTADOR:3000` e permita a porta no firewall quando necessário. **O navegador exige HTTPS ou localhost para acessar o microfone.** O endereço HTTP da rede local permite abrir a página, mas normalmente bloqueia o microfone nos outros aparelhos. Para uma partida funcional entre aparelhos, configure HTTPS com certificado confiável ou use um túnel HTTPS (por exemplo, Cloudflare Tunnel ou ngrok) apontando para `http://localhost:3000`; compartilhe o endereço HTTPS gerado, que também deve transportar WebSocket. Pela internet, use esse túnel ou um servidor com HTTPS e suporte a Socket.IO.

**Música própria:** no lobby, o anfitrião abre **Enviar música própria** e escolhe um áudio de até 15 MB (música completa ou a cappella). Confira o título e artista sugeridos pelo nome do arquivo. Busque a letra no LRCLIB e escolha a versão correta, cole texto simples ou LRC com horários (até 20.000 caracteres), ou escolha **Sem letra** para cantar com notas ♪. Letras sincronizadas ajudam a alinhar as sílabas com a gravação. Clique em **Analisar e usar** para acompanhar o progresso; **Cancelar** interrompe a análise ou o envio e permite ajustar os dados. A busca precisa de internet; se ela falhar ou não encontrar a música, você pode colar a letra.

O motor extrai notas e volume e o servidor compartilha o Song serializado (até 1 MB). Todos ouvem a gravação original enviada pelo anfitrião; a voz guia também pode ser ajustada no jogo. A análise leva algum tempo e depende da qualidade do áudio. Use músicas que você pode compartilhar. A letra vem do LRCLIB, um banco aberto de letras. O áudio fica apenas na memória do servidor, um arquivo por sala: um novo envio substitui o anterior e a sala vazia apaga a gravação. O anfitrião recebe pelo socket um token aleatório, de uso único e válido por cinco minutos, para autorizar o envio HTTP.

O servidor encerra a rodada quando todos terminam ou dez segundos após a duração da música. Jogadores desconectados são removidos do placar; ao reconectar, podem entrar de novo no lobby ou após a rodada atual. As salas ficam apenas na memória e desaparecem quando ficam vazias ou o servidor reinicia. As pontuações são calculadas pelo navegador e validadas por faixa no servidor; este protótipo é destinado a partidas entre amigos.

## Testes

```sh
npm test
```

Usa `node:test`, incluindo testes puros das salas e integração com dois clientes Socket.IO reais (portas efêmeras, sem servidor externo). O motor tem seus próprios testes em `tests/engine/`.

## Estrutura

- `server/index.js`: Express, transporte Socket.IO, limites de eventos e ciclo de vida das salas.
- `server/rooms.js`: regras e validação das salas, independentes do transporte.
- `server/audio.js`: tokens de upload e armazenamento temporário de áudio por sala, com limite de 15 MB.
- `public/index.html`, `public/css/style.css`: telas e identidade visual.
- `public/js/app/main.js`: navegação, estado da sala, clock sync pelo menor RTT, integração do motor e chat.
- `public/js/app/canvas.js`: pista rolante e gráfico de resultados em Canvas, incluindo correção visual de oitava.
- `public/js/app/pitch-view.js`: deslocamento estável de oitava para a voz, sem saltos artificiais nas trocas de nota.
- `public/js/app/song-upload.js`, `public/js/app/upload-utils.js`: painel de música própria, busca e seleção de letra, leitura da duração, progresso e cancelamento.
- `public/js/engine/`: captação de microfone, detecção de tom, análise de áudio e pontuação.
- `public/songs/`: catálogo e músicas normalizadas.
- `tests/server/`, `tests/engine/`: testes de servidor e motor.
- `docs/CONTRACT.md`: contrato das interfaces do motor e dos eventos de rede.

O front-end importa `/js/engine/index.js` diretamente e usa apenas o cliente Socket.IO servido na mesma origem. Google Fonts é opcional: há fontes locais de fallback. Não há bundler nem framework.

Para revisar as telas sem acesso a um microfone, abra `http://localhost:3000/?mock=1`. Essa opção explícita usa um simulador de voz apenas em `public/js/app/engine-mock.js`; para jogar de verdade, abra o endereço sem essa opção. O script de testes usa um glob entre aspas, pois o Node 24 no Windows não descobre o diretório `tests/` quando ele é passado como argumento direto.
