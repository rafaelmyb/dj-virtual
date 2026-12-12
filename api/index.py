"""API web do DJ Virtual, executada em Vercel Functions ou com uvicorn."""
import asyncio
import mimetypes
import importlib.util
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlparse

os.environ.setdefault('DJ_CACHE', str(Path(tempfile.gettempdir()) / 'dj-virtual-cache'))
os.environ.setdefault('DJ_CACHE_GB', '0.3')

import edge_tts
import yt_dlp
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.concurrency import run_in_threadpool
import dj_local as core
from api.youtube_session import prepare_cookie_file

core.OPTS.update(socket_timeout=15, retries=1, extractor_retries=1, playlistend=100)
NODE = Path(__file__).resolve().parents[1] / 'vendor' / 'node'
NODE_PATH = str(NODE) if NODE.is_file() else shutil.which('node')
if NODE_PATH:
    core.OPTS['js_runtimes'] = {'node': {'path': NODE_PATH}}
# Evita que o yt-dlp tente gravar seu cache no diretório somente leitura do deploy.
core.OPTS['cachedir'] = str(core.CACHE / 'extractor')
YOUTUBE_SESSION = prepare_cookie_file(os.environ.get('YOUTUBE_COOKIES_B64'))
if YOUTUBE_SESSION:
    core.OPTS['cookiefile'] = str(YOUTUBE_SESSION)
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
VOICES = [
    {'id': 'pt-BR-FranciscaNeural', 'name': 'Francisca (Brasil)'},
    {'id': 'pt-BR-AntonioNeural', 'name': 'Antônio (Brasil)'},
    {'id': 'pt-PT-RaquelNeural', 'name': 'Raquel (Portugal)'},
    {'id': 'pt-PT-DuarteNeural', 'name': 'Duarte (Portugal)'},
]
SITES = ('youtube.com', 'youtu.be', 'spotify.com', 'soundcloud.com',
         'bandcamp.com', 'mixcloud.com', 'audius.co', 'vimeo.com')


def source_url(url):
    u = urlparse(url)
    host = (u.hostname or '').lower()
    if (u.scheme != 'https' or u.username or u.password or u.port not in (None, 443)
            or not any(host == d or host.endswith('.' + d) for d in SITES)):
        raise HTTPException(400, 'Use um link HTTPS de um serviço de música compatível.')
    return url


@app.exception_handler(HTTPException)
async def invalid_request(request, exc):
    return JSONResponse({'error': exc.detail}, status_code=exc.status_code)


@app.exception_handler(Exception)
async def upstream_error(request, exc):
    message = re.sub(r'\x1b\[[0-9;]*m', '', str(exc)).replace('ERROR: ', '')
    if 'Sign in' in message or 'not a bot' in message:
        message = 'O YouTube bloqueou esta solicitação do servidor. Tente outra fonte ou adicione o arquivo de áudio.'
    return JSONResponse({'error': message[:300]}, status_code=502)


@app.get('/api/health')
def health():
    node_version = None
    if NODE_PATH:
        try:
            node_version = subprocess.check_output([NODE_PATH, '--version'], text=True, timeout=5).strip()
        except (OSError, subprocess.SubprocessError):
            pass
    return {'ok': True, 'mode': 'cloud', 'ytdlp': yt_dlp.version.__version__,
            'say': True, 'voiceProvider': 'edge-tts',
            'javascript': node_version, 'ejs': importlib.util.find_spec('yt_dlp_ejs') is not None,
            'youtubeSessionConfigured': YOUTUBE_SESSION is not None}


@app.get('/api/search')
async def search(q: str = Query(min_length=1, max_length=200), n: int = Query(10, ge=1, le=25)):
    return {'tracks': await run_in_threadpool(core.search, q, n)}


@app.get('/api/import')
async def import_music(url: str = Query(max_length=2048)):
    return await run_in_threadpool(core.import_url, source_url(url))


@app.get('/api/radio')
async def radio(vid: str = Query(pattern=r'^[A-Za-z0-9_-]{11}$'), n: int = Query(25, ge=1, le=25)):
    return {'tracks': await run_in_threadpool(core.radio, vid, n)}


@app.get('/api/voices')
def voices():
    return {'voices': VOICES}


def audio_chunks(path):
    with path.open('rb') as audio:
        while chunk := audio.read(65536):
            yield chunk


@app.get('/api/audio')
async def audio(url: str = Query(max_length=2048)):
    source_url(url)
    # Valida a duração antes de baixar para limitar o trabalho de cada invocação.
    def download():
        with core.ydl(skip_download=True, noplaylist=True) as y:
            info = y.extract_info(url, download=False)
        duration = info.get('duration')
        if not duration or duration > core.MAX_DUR:
            raise HTTPException(400, 'Escolha uma faixa com duração de até 15 minutos.')
        return core.audio_file(url)
    path = await run_in_threadpool(download)
    # Sem Content-Length: entrega incremental, inclusive arquivos maiores que 4,5 MB.
    return StreamingResponse(audio_chunks(path), media_type=mimetypes.guess_type(path.name)[0] or 'audio/mp4',
                             headers={'Cache-Control': 'private, no-store'})


@app.get('/api/say')
async def say(text: str = Query(min_length=1, max_length=300), voice: str = ''):
    voice = voice or VOICES[0]['id']
    if voice not in {v['id'] for v in VOICES}:
        raise HTTPException(400, 'Selecione uma voz da lista.')
    # Gera antes de enviar cabeçalhos para devolver um erro legível em caso de falha.
    async def synthesize():
        chunks = []
        async for event in edge_tts.Communicate(text, voice).stream():
            if event['type'] == 'audio':
                chunks.append(event['data'])
        return chunks
    chunks = await asyncio.wait_for(synthesize(), timeout=35)
    if not chunks:
        raise HTTPException(502, 'O serviço de voz não retornou áudio.')
    return StreamingResponse(iter(chunks), media_type='audio/mpeg',
                             headers={'Cache-Control': 'private, no-store'})
