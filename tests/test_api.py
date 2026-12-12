import asyncio
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient
from api.index import app, core

client = TestClient(app)


def test_health_and_cloud_voices():
    assert client.get('/api/health').json()['mode'] == 'cloud'
    assert client.get('/api/voices').json()['voices'][0]['id'].startswith('pt-BR-')


def test_rejects_internal_urls_and_invalid_arguments():
    for url in ['http://127.0.0.1/', 'https://youtube.com.evil.invalid/', 'https://youtube.com@localhost/', 'https://youtube.com:444/']:
        assert client.get('/api/import', params={'url': url}).status_code == 400
    assert client.get('/api/search', params={'q': 'teste', 'n': 1000}).status_code == 422
    assert client.get('/api/radio', params={'vid': '../etc/passwd'}).status_code == 422
    assert client.get('/api/say', params={'text': 'teste', 'voice': 'unknown'}).status_code == 400


def test_search_uses_backend(monkeypatch):
    monkeypatch.setattr(core, 'search', lambda q, n: [{'id': q, 'title': str(n)}])
    assert client.get('/api/search', params={'q': 'teste', 'n': 2}).json()['tracks'] == [{'id': 'teste', 'title': '2'}]


def test_audio_stream_larger_than_function_buffer(monkeypatch, tmp_path):
    path = tmp_path / 'track.m4a'
    path.write_bytes(b'a' * 5_000_000)
    class Extractor:
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def extract_info(self, *args, **kwargs): return {'duration': 120}
    monkeypatch.setattr(core, 'ydl', lambda **kw: Extractor())
    monkeypatch.setattr(core, 'audio_file', lambda url: path)
    r = client.get('/api/audio', params={'url': 'https://soundcloud.com/artist/track'})
    assert r.status_code == 200
    assert len(r.content) == 5_000_000
    assert 'content-length' not in r.headers


def test_upstream_failure_is_json(monkeypatch):
    def fail(*args): raise RuntimeError('Sign in to confirm you are not a bot')
    monkeypatch.setattr(core, 'search', fail)
    with TestClient(app, raise_server_exceptions=False) as errors:
        r = errors.get('/api/search', params={'q': 'teste'})
    assert r.status_code == 502
    assert 'YouTube bloqueou' in r.json()['error']
