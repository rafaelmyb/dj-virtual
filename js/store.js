// Persistência local (IndexedDB) com fallback em memória quando o navegador bloquear.
const mem = { tracks: new Map(), files: new Map(), kv: new Map() };
let db = null;

export async function init() {
  try {
    db = await new Promise((res, rej) => {
      const r = indexedDB.open('dj-virtual', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('tracks', { keyPath: 'id' });
        d.createObjectStore('files');
        d.createObjectStore('kv');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  } catch { db = null; }
  return !!db;
}

function tx(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const req = fn(s);
    t.oncomplete = () => res(req && req.result);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}

async function safe(store, op, memFn, dbFn) {
  if (db) { try { return await tx(store, op, dbFn); } catch (e) { console.warn('IndexedDB', e); } }
  return memFn(mem[store]);
}

export const putTrack = t => safe('tracks', 'readwrite', m => m.set(t.id, t), s => s.put(t));
export const getTracks = () => safe('tracks', 'readonly', m => [...m.values()], s => s.getAll());
export const delTrack = id => Promise.all([
  safe('tracks', 'readwrite', m => m.delete(id), s => s.delete(id)),
  safe('files', 'readwrite', m => m.delete(id), s => s.delete(id)),
]);
export const putFile = (id, blob) => safe('files', 'readwrite', m => m.set(id, blob), s => s.put(blob, id));
export const getFile = id => safe('files', 'readonly', m => m.get(id), s => s.get(id));
export const getKV = k => safe('kv', 'readonly', m => m.get(k), s => s.get(k));
export const setKV = (k, v) => safe('kv', 'readwrite', m => m.set(k, v), s => s.put(v, k));

// Arquiva apenas os registros demo. Os arquivos permanecem disponíveis para restauração.
export async function archiveDemos(tracks) {
  if (!tracks.length) return;
  const archived = await getKV('archivedDemoTracks') || [];
  const byId = new Map([...archived, ...tracks].map(t => [t.id, t]));
  await setKV('archivedDemoTracks', [...byId.values()]);
  for (const t of tracks) await safe('tracks', 'readwrite', m => m.delete(t.id), s => s.delete(t.id));
}
