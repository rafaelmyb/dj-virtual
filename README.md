# DJ Virtual

DJ no navegador com dois decks, análise de BPM e tom, mixagem automática,
efeitos, gravação do set, microfone, MIDI, biblioteca local e fontes online.

## Publicação na Vercel

Importe este repositório com o preset **Other**. O `vercel.json` prepara a
interface e publica a API Python em Vercel Functions. Não requer um Mac ligado.

- `/api/search`, `/api/import`, `/api/radio`: busca e metadados via yt-dlp.
- `/api/audio`: download no servidor e resposta em streaming para o navegador.
- `/api/voices`, `/api/say`: vozes em português via edge-tts, entregues em MP3
  para entrar no motor de efeitos e na gravação.
- Arquivos enviados pelo usuário e preferências continuam no IndexedDB do navegador.
- O cache do servidor é temporário em `/tmp`; não é uma biblioteca permanente.

A Vercel executa as funções por invocação, com duração máxima configurada de
300 segundos. O site depende da disponibilidade dos serviços de música e voz.
YouTube e outros provedores podem restringir servidores de datacenter, exigir
login ou não oferecer áudio para determinados links. O Spotify fornece os nomes
das faixas; o aplicativo procura essas faixas em outra fonte, como no modo local.
Não há garantia de reprodução de qualquer link ou de funcionamento irrestrito
do YouTube. As vozes online são fornecidas por um serviço externo, não pelo macOS.

## Uso privado pelo celular

Proteja **todos os deployments**, incluindo o domínio de produção, com Vercel
Authentication. No celular, abra o endereço do site e entre na conta Vercel
que possui acesso ao projeto. O Mac não precisa ficar ligado.

O servidor aceita uma sessão opcional do YouTube em `YOUTUBE_COOKIES_B64`,
variável de ambiente **sensitive** da Vercel. O conteúdo deve ser um arquivo de
cookies Netscape, exportado somente para `youtube.com`, codificado em base64.
Base64 não é criptografia: a proteção vem do armazenamento de segredos da Vercel.
Nunca coloque cookies no GitHub, no frontend, em URLs ou em mensagens de log.
Depois de configurar a variável, faça um novo deployment.

A aplicação materializa o segredo somente em um arquivo temporário com
permissão 0600, usado pelo yt-dlp. `/api/health` informa apenas se há uma sessão
configurada, nunca seu conteúdo. Cookies podem expirar e o YouTube ainda pode
rejeitar a origem da solicitação; a autenticação precisa ser validada em produção.

## Desenvolvimento local

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
node scripts/build.mjs
.venv/bin/uvicorn api.index:app --port 8000
```

O comando acima inicia apenas a API. Para a interface com o servidor local
original, execute `.venv/bin/python dj_local.py` e abra `http://localhost:8777`.

## Testes da API

```sh
.venv/bin/pip install pytest httpx
.venv/bin/python -m pytest tests -q
```

Use apenas áudio que você tem autorização para acessar e utilizar.
