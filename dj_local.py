#!/usr/bin/env python3
"""DJ Virtual — modo local.

Roda o DJ Virtual no seu computador e libera música online que o navegador sozinho não alcança:
YouTube Music, YouTube, SoundCloud, Bandcamp, Mixcloud, Audius (via yt-dlp) e playlists do Spotify
(lidas da página pública e encontradas no YouTube Music).

Uso:  python dj_local.py            (abre http://localhost:8777)
      python dj_local.py --cookies-from-browser chrome   (se o YouTube pedir login/"não é robô")
Requer: Python 3.9+ e  pip install -U yt-dlp
"""
import argparse, hashlib, json, mimetypes, os, re, shutil, subprocess, sys, threading, time, urllib.parse, urllib.request, webbrowser
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path

try:
    import yt_dlp
except ImportError:
    sys.exit('Falta o yt-dlp. Instale com:  pip install -U yt-dlp')

ROOT = Path(__file__).resolve().parent
CACHE = Path(os.environ.get('DJ_CACHE', Path.home() / '.dj-virtual-cache'))
CACHE_MAX_GB = float(os.environ.get('DJ_CACHE_GB', '5'))
MIN_DUR, MAX_DUR = 60, 15 * 60
OPTS = {'quiet': True, 'no_warnings': True, 'noprogress': True}
locks, locks_guard = {}, threading.Lock()


def ydl(**extra):
    return yt_dlp.YoutubeDL({**OPTS, **extra})


def clean_artist(s):
    return re.sub(r'\s*-\s*Topic$', '', s or '').strip()


def to_track(e, fallback_artist=''):
    """Converte uma entrada do yt-dlp no formato da biblioteca do DJ."""
    url = e.get('webpage_url') or e.get('url') or ''
    if e.get('ie_key') in ('Youtube', 'YoutubeTab') or (url and re.fullmatch(r'[\w-]{11}', url)):
        url = f"https://music.youtube.com/watch?v={e.get('id')}"
    title = e.get('track') or e.get('title') or ''
    artist = e.get('artist') or e.get('creator') or ''
    if isinstance(e.get('artists'), list) and e['artists']:
        artist = artist or ', '.join(e['artists'])
    if not artist:
        m = re.match(r'^(.+?)\s+[-–—]\s+(.+)$', title)
        if m:
            artist, title = m.group(1), m.group(2)
    artist = clean_artist(artist or e.get('channel') or e.get('uploader') or fallback_artist) or 'Online'
    title = re.sub(r'\s*[\(\[](official|video|clipe|lyric|audio|visualizer)[^\)\]]*[\)\]]', '', title, flags=re.I).strip()
    key = (e.get('ie_key') or e.get('extractor_key') or 'web').lower()
    tid = 'lx_' + hashlib.sha1(f"{key}:{e.get('id') or url}".encode()).hexdigest()[:16]
    genre = e.get('genre') or ((e.get('genres') or [''])[0] if isinstance(e.get('genres'), list) else '')
    return {'id': tid, 'title': title or 'Sem título', 'artist': artist, 'genre': genre or '',
            'source': {'type': 'local', 'url': url, 'link': url if url.startswith('http') else '', 'vid': e.get('id'), 'site': key, 'duration': e.get('duration'), 'bpm': None, 'key': None}}


def usable(t):
    d = t['source'].get('duration')
    return t['source']['url'] and (d is None or MIN_DUR <= d <= MAX_DUR)


def flat(url, limit=None):
    opts = {'extract_flat': 'in_playlist', 'skip_download': True}
    if limit:
        opts['playlistend'] = limit
    with ydl(**opts) as y:
        return y.extract_info(url, download=False)


def fill_missing(entries):
    """Algumas fontes não trazem título na listagem rápida: completa em paralelo."""
    def full(e):
        if e.get('title'):
            return e
        try:
            with ydl(skip_download=True) as y:
                return y.extract_info(e.get('url') or e.get('webpage_url'), download=False)
        except Exception:
            return e
    with ThreadPoolExecutor(8) as pool:
        return list(pool.map(full, entries))


def import_url(url):
    if 'open.spotify.com' in url:
        return spotify(url)
    info = flat(url)
    if info.get('_type') == 'playlist' or info.get('entries') is not None:
        entries = [e for e in (info.get('entries') or []) if e][:300]
        entries = fill_missing(entries)
        tracks = [to_track(e, info.get('uploader') or '') for e in entries]
        return {'name': info.get('title') or 'Playlist', 'tracks': [t for t in tracks if usable(t)]}
    t = to_track(info)
    return {'name': t['title'], 'tracks': [t] if usable(t) else []}


def spotify(url):
    """Lê a lista pública do Spotify (página embed) — o Spotify não libera o áudio, só os nomes."""
    m = re.search(r'open\.spotify\.com/(?:intl-\w+/)?(playlist|album|track)/([A-Za-z0-9]+)', url)
    if not m:
        raise ValueError('Link do Spotify não reconhecido')
    req = urllib.request.Request(f'https://open.spotify.com/embed/{m.group(1)}/{m.group(2)}', headers={'User-Agent': 'Mozilla/5.0'})
    html = urllib.request.urlopen(req, timeout=20).read().decode('utf-8', 'replace')
    data = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
    if not data:
        raise ValueError('Não consegui ler essa playlist do Spotify (ela é pública?)')
    ent = json.loads(data.group(1))['props']['pageProps']['state']['data']['entity']
    items = ent.get('trackList') or [{'title': ent.get('title'), 'subtitle': ', '.join(a.get('name', '') for a in ent.get('artists', []))}]
    wanted = [{'title': i.get('title', ''), 'artist': (i.get('subtitle') or '').split(',')[0].strip()} for i in items]
    return {'name': ent.get('name') or ent.get('title') or 'Spotify', 'tracks': [], 'wanted': wanted}


def search(q, n=10):
    """Busca no YouTube Music (aba de músicas); se falhar, busca no YouTube."""
    try:
        info = flat(f'https://music.youtube.com/search?q={urllib.parse.quote(q)}#songs', limit=n)
        tracks = [to_track(e) for e in (info.get('entries') or []) if e]
        if tracks:
            return tracks[:n]
    except Exception:
        pass
    info = flat(f'ytsearch{n}:{q}')
    return [t for t in (to_track(e) for e in (info.get('entries') or []) if e) if usable(t)]


def radio(vid, n=25):
    """Rádio do YouTube Music a partir de uma música: as recomendações do próprio YouTube Music."""
    info = flat(f'https://music.youtube.com/watch?v={vid}&list=RDAMVM{vid}', limit=n)
    return [t for t in (to_track(e) for e in (info.get('entries') or []) if e) if usable(t) and t['source']['vid'] != vid]


def audio_file(url):
    key = hashlib.sha1(url.encode()).hexdigest()[:20]
    with locks_guard:
        lock = locks.setdefault(key, threading.Lock())
    with lock:
        hit = next(iter(CACHE.glob(key + '.*')), None)
        if hit and not hit.name.endswith('.part'):
            return hit
        CACHE.mkdir(parents=True, exist_ok=True)
        # m4a/AAC decodifica em todos os navegadores; sem ffmpeg necessário
        with ydl(format='bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio/best', outtmpl=str(CACHE / f'{key}.%(ext)s'), noplaylist=True) as y:
            y.download([url])
        prune()
        hit = next((p for p in CACHE.glob(key + '.*') if not p.name.endswith('.part')), None)
        if not hit:
            raise RuntimeError('download não gerou arquivo')
        return hit


def prune():
    files = sorted((p for p in CACHE.glob('*') if p.is_file()), key=lambda p: p.stat().st_atime)
    total = sum(p.stat().st_size for p in files)
    while files and total > CACHE_MAX_GB * 1e9:
        p = files.pop(0); total -= p.stat().st_size; p.unlink(missing_ok=True)


def mac_voices():
    """Vozes em português instaladas no Mac (comando say)."""
    if not shutil.which('say'):
        return []
    out = subprocess.run(['say', '-v', '?'], capture_output=True, text=True, timeout=10).stdout
    return [m.group(1).strip() for m in (re.match(r'^(.+?)\s+pt[_-](?:BR|PT)\b', l) for l in out.splitlines()) if m]


def mac_say(text, voice=''):
    """Gera a fala em WAV com a voz do Mac; o DJ toca pelo motor de áudio (eco, reverb, gravação)."""
    if not shutil.which('say'):
        raise RuntimeError('voz do sistema disponível só no Mac')
    text = text[:300]
    out = CACHE / ('say_' + hashlib.sha1(f'{voice}|{text}'.encode()).hexdigest()[:20] + '.wav')
    if not out.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        base = ['say', '--file-format=WAVE', '--data-format=LEI16@22050', '-o', str(out)]
        r = subprocess.run(base + (['-v', voice] if voice else []) + ['--', text], capture_output=True, timeout=30)
        if r.returncode != 0 or not out.exists():
            pt = mac_voices()
            r = subprocess.run(base + (['-v', pt[0]] if pt else []) + ['--', text], capture_output=True, timeout=30)
        if r.returncode != 0 or not out.exists():
            raise RuntimeError('o comando say falhou')
    return out


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(ROOT), **k)

    def log_message(self, fmt, *args):
        if '/api/' in (args[0] if args else ''):
            sys.stderr.write('  ' + (fmt % args) + '\n')

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if not u.path.startswith('/api/'):
            return super().do_GET()
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        try:
            if u.path == '/api/health':
                return self.send_json({'ok': True, 'ytdlp': yt_dlp.version.__version__, 'say': bool(shutil.which('say'))})
            if u.path == '/api/import':
                return self.send_json(import_url(q['url']))
            if u.path == '/api/search':
                return self.send_json({'tracks': search(q['q'], int(q.get('n', 10)))})
            if u.path == '/api/radio':
                return self.send_json({'tracks': radio(q['vid'], int(q.get('n', 25)))})
            if u.path == '/api/voices':
                return self.send_json({'voices': mac_voices()})
            if u.path in ('/api/audio', '/api/say'):
                p = mac_say(q['text'], q.get('voice', '')) if u.path == '/api/say' else audio_file(q['url'])
                self.send_response(200)
                self.send_header('Content-Type', mimetypes.guess_type(p.name)[0] or ('audio/mp4' if p.suffix == '.m4a' else 'application/octet-stream'))
                self.send_header('Content-Length', str(p.stat().st_size))
                self.end_headers()
                with open(p, 'rb') as f:
                    while chunk := f.read(1 << 16):
                        self.wfile.write(chunk)
                return
            self.send_json({'error': 'rota desconhecida'}, 404)
        except Exception as e:
            msg = re.sub(r'\x1b\[[0-9;]*m', '', str(e)).replace('ERROR: ', '')
            if 'Sign in to confirm' in msg or 'not a bot' in msg:
                msg = 'O YouTube pediu login. Reinicie com: python dj_local.py --cookies-from-browser chrome'
            self.send_json({'error': msg[:300]}, 502)


def main():
    ap = argparse.ArgumentParser(description='DJ Virtual — modo local')
    ap.add_argument('--port', type=int, default=8777)
    ap.add_argument('--cookies-from-browser', metavar='NAVEGADOR', help='chrome, firefox, edge, safari… (usa seu login do YouTube)')
    ap.add_argument('--no-browser', action='store_true')
    a = ap.parse_args()
    if a.cookies_from_browser:
        OPTS['cookiesfrombrowser'] = (a.cookies_from_browser,)
    srv = ThreadingHTTPServer(('127.0.0.1', a.port), Handler)
    url = f'http://localhost:{a.port}/'
    print(f'DJ Virtual rodando em {url}  (cache: {CACHE})\nCtrl+C para sair.')
    if not a.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
