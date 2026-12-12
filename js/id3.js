// Leitura mínima de tags ID3v2 (título, artista, gênero) + fallback pelo nome do arquivo.
const ss = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];

function decodeText(b) {
  const enc = b[0], data = b.subarray(1);
  let s;
  try {
    if (enc === 0) s = new TextDecoder('latin1').decode(data);
    else if (enc === 1) s = new TextDecoder('utf-16').decode(data);
    else if (enc === 2) s = new TextDecoder('utf-16be').decode(data);
    else s = new TextDecoder('utf-8').decode(data);
  } catch { s = ''; }
  return s.replace(/\u0000+/g, ' / ').replace(/(\s\/\s)+$/, '').trim();
}

export async function readTags(file) {
  const out = {};
  try {
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33 && head[3] >= 3) {
      const ver = head[3];
      const size = ss(head, 6);
      const buf = new Uint8Array(await file.slice(10, 10 + Math.min(size, 256 * 1024)).arrayBuffer());
      let p = 0;
      if (head[5] & 0x40) p = ver === 4 ? ss(buf, 0) : u32(buf, 0) + 4;
      while (p + 10 <= buf.length) {
        const id = String.fromCharCode(buf[p], buf[p + 1], buf[p + 2], buf[p + 3]);
        if (!/^[A-Z0-9]{4}$/.test(id)) break;
        const fsz = ver === 4 ? ss(buf, p + 4) : u32(buf, p + 4);
        if (fsz <= 0 || p + 10 + fsz > buf.length) break;
        if (id === 'TIT2' || id === 'TPE1' || id === 'TCON') out[id] = decodeText(buf.subarray(p + 10, p + 10 + fsz));
        p += 10 + fsz;
      }
    }
  } catch { /* sem tags */ }
  const base = file.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ').trim();
  let artist = out.TPE1, title = out.TIT2;
  if (!title) {
    const m = base.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (m) { artist = artist || m[1].trim(); title = m[2].trim(); } else title = base;
  }
  return { title, artist: artist || 'Artista desconhecido', genre: out.TCON || '' };
}
