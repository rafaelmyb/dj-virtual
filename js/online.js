// Fontes de música online: Audius (catálogo aberto, faixas completas, CORS liberado),
// playlists externas (Audius, Deezer, M3U/M3U8/PLS/XSPF, links diretos de áudio)
// e listas coladas de outros serviços (Spotify, YouTube Music…), casadas por busca no Audius.
const API = 'https://api.audius.co/v1', APP = 'app_name=dj-virtual';
const MIN_DUR = 90, MAX_DUR = 15 * 60; // fora disso costuma ser vinheta ou DJ mix inteiro

async function aj(path) {
  const r = await fetch(`${API}${path}${path.includes('?') ? '&' : '?'}${APP}`);
  if (!r.ok) throw new Error(`Audius respondeu ${r.status}`);
  return (await r.json()).data;
}

export const audiusId = id => 'au_' + id;

// ---------- modo local (dj_local.py): YouTube Music, Spotify, SoundCloud, Bandcamp… ----------
let LOCAL = null;
export async function detectLocal() {
  try { const r = await fetch('/api/health', { cache: 'no-store' }); LOCAL = r.ok ? await r.json() : null; } catch { LOCAL = null; }
  return LOCAL;
}
export const isLocal = () => !!LOCAL;
async function lapi(path) {
  const r = await fetch('/api/' + path);
  const d = await r.json().catch(() => ({ error: `servidor local respondeu ${r.status}` }));
  if (!r.ok || d.error) throw new Error(d.error || `servidor local respondeu ${r.status}`);
  return d;
}
const LOCAL_SITES = /(^|\.)(youtube\.com|youtu\.be|spotify\.com|soundcloud\.com|bandcamp\.com|mixcloud\.com|vimeo\.com)$/;
export async function searchAny(q, n = 10) {
  if (LOCAL) { try { const d = await lapi(`search?q=${encodeURIComponent(q)}&n=${n}`); if (d.tracks.length) return d.tracks; } catch (e) { console.warn(e); } }
  return searchTracks(q, n);
}
export async function radio(vid, n = 25) { return (await lapi(`radio?vid=${encodeURIComponent(vid)}&n=${n}`)).tracks; }

// converte faixa do Audius no formato da biblioteca
export function fromAudius(t) {
  return {
    id: audiusId(t.id), title: t.title, artist: t.user?.name || 'Audius', genre: t.genre || '',
    source: { type: 'audius', id: t.id, link: 'https://audius.co' + (t.permalink || ''), art: t.artwork?.['150x150'] || '', bpm: t.bpm || null, key: t.musical_key || null, duration: t.duration },
  };
}
const usable = t => t && t.is_streamable !== false && !t.is_stream_gated && t.duration >= MIN_DUR && t.duration <= MAX_DUR;

export const searchTracks = async (q, limit = 12) => (await aj(`/tracks/search?query=${encodeURIComponent(q)}&limit=${limit}`) || []).filter(usable).map(fromAudius);
export async function trending(genre, limit = 20) {
  const g = genre ? `&genre=${encodeURIComponent(genre)}` : '';
  return (await aj(`/tracks/trending?limit=${limit}${g}`) || []).filter(usable).map(fromAudius);
}
export async function artistTracks(name, limit = 8) {
  const users = await aj(`/users/search?query=${encodeURIComponent(name)}&limit=1`);
  if (!users?.length) return [];
  return (await aj(`/users/${users[0].id}/tracks?limit=${limit}&sort=plays`) || []).filter(usable).map(fromAudius);
}

async function resolveAudius(url) {
  const r = await fetch(`${API}/resolve?url=${encodeURIComponent(url)}&${APP}`);
  if (!r.ok) throw new Error('link do Audius não encontrado');
  let d = (await r.json()).data; if (Array.isArray(d)) d = d[0];
  if (!d) throw new Error('link do Audius não encontrado');
  if (d.playlist_name != null) {
    const ts = await aj(`/playlists/${d.id}/tracks`);
    return { name: d.playlist_name, tracks: (ts || []).filter(usable).map(fromAudius) };
  }
  if (d.handle != null) {
    const ts = await aj(`/users/${d.id}/tracks?limit=50`);
    return { name: d.name, tracks: (ts || []).filter(usable).map(fromAudius) };
  }
  return { name: d.title, tracks: usable(d) ? [fromAudius(d)] : [] };
}

// Deezer: a API pública não libera CORS, mas aceita JSONP. Só traz nomes → casamos no Audius.
function jsonp(url) {
  return new Promise((res, rej) => {
    const cb = 'dz' + Math.random().toString(36).slice(2), s = document.createElement('script');
    const to = setTimeout(() => { cleanup(); rej(new Error('Deezer não respondeu')); }, 12000);
    const cleanup = () => { clearTimeout(to); delete window[cb]; s.remove(); };
    window[cb] = d => { cleanup(); d?.error ? rej(new Error(d.error.message || 'erro no Deezer')) : res(d); };
    s.src = `${url}${url.includes('?') ? '&' : '?'}output=jsonp&callback=${cb}`;
    s.onerror = () => { cleanup(); rej(new Error('Deezer bloqueado')); };
    document.head.appendChild(s);
  });
}
async function deezerList(url) {
  const m = url.match(/deezer\.com\/(?:[a-z]{2}\/)?(playlist|album)\/(\d+)/);
  if (!m) throw new Error('use o link completo do Deezer (deezer.com/…/playlist/…)');
  const d = await jsonp(`https://api.deezer.com/${m[1]}/${m[2]}?limit=500`);
  return { name: d.title, wanted: (d.tracks?.data || []).map(t => ({ artist: t.artist?.name || '', title: t.title_short || t.title })) };
}

// listas de reprodução em arquivo/URL
export function parsePlaylistText(text, base) {
  const abs = u => { try { return new URL(u.trim(), base || location.href).href; } catch { return null; } };
  const out = [];
  if (/<playlist[\s>]/i.test(text)) { // XSPF
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    for (const tr of doc.getElementsByTagName('track')) {
      const g = n => tr.getElementsByTagName(n)[0]?.textContent?.trim();
      const u = abs(g('location') || ''); if (u) out.push({ url: u, title: g('title'), artist: g('creator') });
    }
    return out;
  }
  if (/^\[playlist\]/im.test(text)) { // PLS
    const files = {}, titles = {};
    for (const l of text.split(/\r?\n/)) {
      let m = l.match(/^File(\d+)=(.+)$/i); if (m) files[m[1]] = m[2];
      m = l.match(/^Title(\d+)=(.+)$/i); if (m) titles[m[1]] = m[2];
    }
    for (const k of Object.keys(files)) { const u = abs(files[k]); if (u) out.push({ url: u, ...split(titles[k]) }); }
    return out;
  }
  let info = null; // M3U / M3U8 / lista simples de links
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim(); if (!l) continue;
    const m = l.match(/^#EXTINF:[^,]*,(.*)$/i);
    if (m) { info = m[1]; continue; }
    if (l.startsWith('#')) continue;
    if (/^https?:\/\//i.test(l) || base) { const u = abs(l); if (u) out.push({ url: u, ...split(info) }); }
    info = null;
  }
  return out;
}
function split(s) {
  if (!s) return {};
  const m = s.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { title: s.trim() };
}
const fileName = u => decodeURIComponent(u.split('?')[0].split('/').pop() || 'faixa').replace(/\.[a-z0-9]{2,5}$/i, '');
const fromUrl = e => {
  const f = split(fileName(e.url));
  return { id: 'url_' + hashStr(e.url), title: e.title || f.title || 'Faixa online', artist: e.artist || f.artist || 'Online', genre: '', source: { type: 'url', url: e.url, link: e.url } };
};
function hashStr(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0).toString(36); }

// lista colada ("Artista - Música" por linha), como a copiada do Spotify/YouTube Music
export function parseSongList(text) {
  return text.split(/\r?\n/).map(l => l.replace(/^\s*\d+[.)]\s*/, '').trim()).filter(l => l && !/^https?:/i.test(l))
    .map(l => { const s = split(l); return { artist: s.artist || '', title: s.title || l }; });
}

const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\(.*?\)|\[.*?\]|feat\.?.*$|ft\..*$/g, ' ').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
function sim(a, b) {
  const A = new Set(norm(a).split(' ').filter(Boolean)), B = new Set(norm(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let i = 0; for (const x of A) if (B.has(x)) i++;
  return i / Math.max(A.size, B.size);
}
// procura cada música no Audius; só aceita quando título e artista batem de verdade
export async function matchSongs(wanted, onStep = () => {}) {
  const found = [], missing = [];
  for (let i = 0; i < wanted.length; i++) {
    const w = wanted[i]; onStep(i, wanted.length, w);
    try {
      const res = await searchAny(`${w.artist} ${w.title}`.trim(), 8);
      let best = null, bs = 0;
      for (const t of res) {
        const s = 0.6 * sim(w.title, t.title) + 0.4 * (w.artist ? Math.max(sim(w.artist, t.artist), norm(t.title).includes(norm(w.artist)) ? 1 : 0) : 0.5);
        if (s > bs) { bs = s; best = t; }
      }
      if (best && bs >= 0.62) found.push(best); else missing.push(w);
    } catch { missing.push(w); }
  }
  return { found, missing };
}

// importa a partir de um link ou termo de busca
export async function importInput(input, onStep) {
  const s = input.trim();
  if (!/^https?:\/\//i.test(s)) return { name: `Busca: ${s}`, tracks: await searchAny(s, 15) };
  const u = new URL(s), h = u.hostname.replace(/^www\./, '');
  if (/(^|\.)audius\.co$/.test(h)) return resolveAudius(s);
  if (LOCAL && LOCAL_SITES.test(h)) {
    const d = await lapi(`import?url=${encodeURIComponent(s)}`);
    if (d.wanted) { const { found, missing } = await matchSongs(d.wanted, onStep); return { name: d.name, tracks: found, missing }; }
    return d;
  }
  if (/deezer\.com$/.test(h)) {
    const { name, wanted } = await deezerList(s);
    const { found, missing } = await matchSongs(wanted, onStep);
    return { name, tracks: found, missing };
  }
  if (/spotify\.com|youtube\.com|youtu\.be|music\.apple\.com|soundcloud\.com|tidal\.com|amazon\./.test(h)) {
    const e = new Error('No navegador esse serviço não libera o áudio. Rode o modo local (python dj_local.py) para importar YouTube Music, Spotify e SoundCloud direto pelo link, ou cole a lista de músicas no campo "Colar lista de músicas".');
    e.needsList = true; throw e;
  }
  if (/\.(mp3|wav|ogg|oga|flac|m4a|aac|opus|webm)(\?|$)/i.test(u.pathname)) return { name: fileName(s), tracks: [fromUrl({ url: s })] };
  let text;
  try { const r = await fetch(s); if (!r.ok) throw new Error(); text = await r.text(); }
  catch { throw new Error('Esse site não permite que o navegador leia a playlist (CORS). Baixe o arquivo .m3u/.pls/.xspf e cole o conteúdo aqui.'); }
  if (/#EXT-X-/.test(text)) throw new Error('Isso é um stream HLS de rádio ao vivo, não uma playlist de músicas.');
  const entries = parsePlaylistText(text, s);
  if (!entries.length) throw new Error('Não encontrei músicas nesse link');
  return { name: fileName(s), tracks: entries.map(fromUrl) };
}

// conteúdo de playlist colado (M3U/PLS/XSPF ou links)
export function importPlaylistText(text) {
  return parsePlaylistText(text, null).filter(e => /^https?:/i.test(e.url)).map(fromUrl);
}

// baixa o áudio completo (necessário para analisar a batida) com progresso
export async function fetchAudio(track, onProgress = () => {}) {
  const src = track.source;
  const url = src.type === 'audius' ? `${API}/tracks/${src.id}/stream?${APP}` : src.type === 'local' ? `/api/audio?url=${encodeURIComponent(src.url)}` : src.url;
  let r;
  try { r = await fetch(url); } catch { throw new Error(src.type === 'url' ? 'o site não libera o áudio para o navegador (CORS)' : 'falha de rede'); }
  if (!r.ok) { const d = await r.json().catch(() => null); throw new Error(d?.error || `download falhou (${r.status})`); }
  const total = +r.headers.get('content-length') || 0;
  if (!r.body || !total) return await r.blob();
  const reader = r.body.getReader(), parts = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    parts.push(value); got += value.length; onProgress(got / total);
  }
  return new Blob(parts, { type: r.headers.get('content-type') || 'audio/mpeg' });
}

// descoberta: busca candidatas parecidas com o seu gosto no catálogo online
export async function discover({ artists = [], genres = [], bpm = null, exclude = new Set(), want = 5, seeds = [] }) {
  const pool = [];
  const add = list => { for (const t of list) if (!exclude.has(t.id) && !pool.some(p => p.id === t.id)) pool.push(t); };
  // rádio do YouTube Music a partir das músicas que você curtiu: as referências vêm do próprio YouTube Music
  if (LOCAL) for (const vid of seeds.slice(0, 2)) { try { add((await radio(vid, 25)).slice(0, 12)); } catch (e) { console.warn(e); } }
  if (pool.length >= want) return pool.sort(() => Math.random() - 0.5).slice(0, want);
  for (const a of artists.slice(0, 2)) { try { add(await artistTracks(a, 8)); } catch { } }
  for (const g of genres.slice(0, 2)) { try { add(await trending(g, 25)); } catch { } }
  if (pool.length < want) { try { add(await trending('Electronic', 30)); } catch { } }
  const score = t => (bpm && t.source.bpm ? -Math.min(1, Math.abs(t.source.bpm / bpm - 1) * 6) : 0) + Math.random() * 0.4;
  return pool.sort((a, b) => score(b) - score(a)).slice(0, want);
}
