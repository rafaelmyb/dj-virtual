import * as store from './store.js';
import { analyze, decodeFile, barTime, barLen, barAt } from './analyzer.js';
import { Engine } from './engine.js';
import { Taste, FEATURES } from './taste.js';
import { planTransition, TRANSITIONS } from './planner.js';
import { readTags } from './id3.js';
import { drawDeck, drawOverview } from './wave.js';
import * as online from './online.js';
import { Fun, SFX, PHRASES, VOICE_STYLES, phraseId } from './fun.js';
import { libraryState, restoreTrack } from './library-state.js';
import { belongsToStyle, selectExclusiveStyle, isDemoTrack } from './style-policy.js';

{
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = s => { if (!isFinite(s)) return '—'; s = Math.max(0, s); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const hash = str => { let h = 2166136261; for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return 't' + (h >>> 0).toString(36); };

const engine = new Engine();
const S = { tracks: [], blobs: new Map(), taste: new Taste(), settings: { intensity: 1, returnTempo: true, volume: 0.9, discover: true, auto: true, maxPlay: 0, arc: true, party: true, duck: 14, autoVoice: 1, keylock: true }, recent: [], setN: 0, startBar: 0, myPhrases: [], midi: {}, forced: null, nextInfo: null, skipFlag: false, lastTrans: null, log: [], queue: [], busy: false, exclude: [] };
window.__dj = { S, engine };

const ok = t => t.status === 'ok' && t.analysis;
const selectedTracks = () => S.tracks.filter(t => belongsToStyle(t, S.settings.selectedStyle));
const ready = () => selectedTracks().filter(ok);
const saveTaste = () => store.setKV('taste', S.taste.toJSON());
const saveSettings = () => store.setKV('settings', S.settings);

let toastT;
function toast(msg) { const el = $('#toast'); el.textContent = msg; el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2600); }
function log(msg) {
  const d = new Date();
  S.log.unshift(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} · ${msg}`);
  S.log = S.log.slice(0, 5);
  $('#log').innerHTML = S.log.map(l => `<li>${esc(l)}</li>`).join('');
}

// ---------- biblioteca ----------
async function addFiles(list) {
  if (!S.settings.selectedStyle) { toast('Selecione um estilo antes de adicionar músicas'); return; }
  const files = [...list].filter(f => /^audio\//.test(f.type) || /\.(mp3|wav|flac|ogg|oga|m4a|aac|opus|webm)$/i.test(f.name));
  if (!files.length) { toast('Nenhum arquivo de áudio encontrado'); return; }
  let added = 0;
  for (const f of files) {
    const id = hash(`${f.name}|${f.size}|${f.lastModified}`);
    if (S.tracks.some(t => t.id === id)) continue;
    const tags = await readTags(f);
    const t = { id, ...tags, style: S.settings.selectedStyle, fileName: f.name, size: f.size, added: Date.now(), status: 'queued' };
    S.blobs.set(id, f);
    await store.putFile(id, f);
    await store.putTrack(t);
    S.tracks.push(t); if (belongsToStyle(t, S.settings.selectedStyle)) S.queue.push(t); added++;
  }
  toast(added ? `${added} música(s) na fila de análise` : 'Essas músicas já estão na biblioteca');
  renderLib(); runQueue();
}

async function getBlob(t) { return S.blobs.get(t.id) || await store.getFile(t.id); }

// ---------- música online ----------
async function addOnline(list, label) {
  if (!S.settings.selectedStyle) { toast('Selecione um estilo antes de adicionar músicas'); return 0; }
  let added = 0;
  for (const item of list) {
    const o = { ...item, style: item.style || S.settings.selectedStyle };
    if (!belongsToStyle(o, S.settings.selectedStyle)) continue;
    const existing = S.tracks.find(t => t.id === o.id);
    if (existing) {
      if (o.style) { existing.style = o.style; await store.putTrack(existing); }
      if (existing.status === 'queued' && belongsToStyle(existing, S.settings.selectedStyle) && !S.queue.includes(existing)) S.queue.push(existing);
      continue;
    }
    const t = { ...o, added: Date.now(), status: 'queued' };
    await store.putTrack(t);
    S.tracks.push(t); if (belongsToStyle(t, S.settings.selectedStyle)) S.queue.push(t); added++;
  }
  if (label) toast(added ? `${added} música(s) de "${label}" na fila` : 'Essas músicas já estão na biblioteca');
  renderLib(); setStatus(); runQueue();
  return added;
}

function showImport(html) { $('#impOut').innerHTML = html; }

async function importLink() {
  const v = $('#impUrl').value.trim(); if (!v) return;
  const b = $('#impGo'); b.disabled = true; b.textContent = 'Buscando…';
  try {
    const res = await online.importInput(v, (i, n, w) => showImport(`<p class="note">Procurando online ${i + 1} de ${n}: ${esc(w.artist)} - ${esc(w.title)}</p>`));
    if (!res.tracks.length) { showImport(`<p class="note">Nenhuma música disponível encontrada${res.missing ? ` (${res.missing.length} não estão disponíveis online)` : ''}.</p>`); return; }
    if (/^https?:/i.test(v)) {
      const n = await addOnline(res.tracks, res.name);
      showImport(`<p class="note">${n} música(s) importada(s) de <b>${esc(res.name)}</b>.${res.missing?.length ? ` ${res.missing.length} não estão disponíveis online: ${esc(res.missing.slice(0, 6).map(m => m.title).join(', '))}${res.missing.length > 6 ? '…' : ''}` : ''}</p>`);
    } else {
      S.results = res.tracks;
      showImport(`<div class="lh"><b>${res.tracks.length} resultado(s)</b><button class="btn ghost" data-all>Adicionar todas</button></div><ul class="res">${res.tracks.map((t, i) => `<li><span><b>${esc(t.title)}</b> <span class="ta">${esc(t.artist)}${t.source.bpm ? ` · ${Math.round(t.source.bpm)} BPM` : ''}</span></span><button class="btn ghost" data-i="${i}">Adicionar</button></li>`).join('')}</ul>`);
    }
  } catch (e) {
    showImport(`<p class="note">${esc(e.message)}</p>`);
    if (e.needsList) $('#impList').focus();
  } finally { b.disabled = false; b.textContent = 'Importar'; }
}

async function importList() {
  const text = $('#impList').value.trim(); if (!text) return;
  const b = $('#impListGo'); b.disabled = true;
  try {
    const urls = online.importPlaylistText(text);
    if (urls.length) { const n = await addOnline(urls, 'lista colada'); showImport(`<p class="note">${n} link(s) de áudio na fila.</p>`); return; }
    const wanted = online.parseSongList(text);
    const { found, missing } = await online.matchSongs(wanted, (i, n, w) => showImport(`<p class="note">Procurando online ${i + 1} de ${n}: ${esc(w.artist)} - ${esc(w.title)}</p>`));
    // tudo o que você colou também vira referência de gosto
    const refs = new Set((S.taste.s.refs || '').split('\n').filter(Boolean));
    wanted.forEach(w => w.artist && refs.add(`${w.artist} - ${w.title}`));
    S.taste.s.refs = [...refs].join('\n'); $('#refs').value = S.taste.s.refs; saveTaste();
    const n = await addOnline(found);
    showImport(`<p class="note">${found.length} de ${wanted.length} encontrada(s) online${found.length ? ` (${n} nova(s) na fila, ${found.length - n} já estava(m) na biblioteca)` : ''}.${missing.length ? ` Não disponíveis (ficam como referência de gosto): ${esc(missing.slice(0, 8).map(m => m.title).join(', '))}${missing.length > 8 ? '…' : ''}` : ''}</p>`);
  } finally { b.disabled = false; }
}

let discovering = false;
const ytSeed = t => t?.source?.type === 'local' && /youtube/.test(t.source.site || t.source.url) && t.source.vid;
async function discoverMore(seed) {
  if (discovering || !S.settings.discover) return; discovering = true;
  try {
    const name = S.settings.selectedStyle;
    if (!name) return;
    const found = (await styleSearch(name, 1)).filter(t => !S.tracks.some(x => x.id === t.id)).slice(0, 4);
    if (S.settings.selectedStyle !== name) return;
    if (found.length) { await addOnline(found); log(`Descobri ${found.length} música(s) do estilo ${name}`); }
  } catch (e) { console.warn('descoberta', e); }
  finally { discovering = false; }
}

async function runQueue() {
  if (S.busy) return; S.busy = true;
  while (S.queue.length) {
    const t = S.queue.shift();
    if (!S.tracks.includes(t) || !belongsToStyle(t, S.settings.selectedStyle)) continue;
    try {
      t.status = 'analyzing'; t.progress = 0; t.msg = 'decodificando'; renderLib(); setStatus();
      let blob = await getBlob(t);
      if (!blob && t.source) {
        let lastDraw = 0;
        t.msg = 'baixando';
        blob = await online.fetchAudio(t, f => { t.progress = f * 0.5; t.msg = `baixando ${Math.round(f * 100)}%`; if (performance.now() - lastDraw > 200) { lastDraw = performance.now(); renderLib(); } });
        await store.putFile(t.id, blob); S.blobs.set(t.id, blob);
      }
      if (!blob) throw new Error('arquivo não encontrado');
      const buf = await decodeFile(blob);
      let lastDraw = 0;
      t.analysis = await analyze(buf, (p, m) => { t.progress = p; t.msg = m; if (performance.now() - lastDraw > 150) { lastDraw = performance.now(); renderLib(); } });
      t.status = 'ok'; delete t.msg; delete t.progress;
      await store.putTrack(t);
    } catch (e) {
      console.error(e); t.status = 'error'; t.msg = t.source ? `online: ${e.message}` : 'não foi possível ler este arquivo';
      delete t.analysis; delete t.progress;
      await store.putTrack({ ...t, analysis: undefined });
    }
    renderLib(); renderTaste(); setStatus();
    if (!engine.A?.src) renderPlan();
    if (engine.A?.src && !engine.next && !engine.trans) prepareNext();
  }
  S.busy = false; setStatus();
}

function setStatus() {
  const state = libraryState(selectedTracks()), n = state.ready.length, q = state.pending.length;
  $('#status').textContent = !S.settings.selectedStyle ? 'Selecione um estilo para começar' : q ? `Analisando… ${n} pronta(s), ${q} na fila` : n ? `${n} música(s) analisada(s) e prontas para mixar` : state.failed.length ? 'Não foi possível preparar o áudio. Veja o motivo na biblioteca.' : 'Carregue suas músicas para começar';
}

function renderLib() {
  const q = $('#search').value.trim().toLowerCase();
  const cur = engine.A?.track?.id, nx = S.nextInfo?.pick?.t?.id;
  const rows = (S.settings.selectedStyle ? selectedTracks() : S.tracks).filter(t => !q || `${t.title} ${t.artist} ${t.style || ''} ${t.analysis?.camelot || ''} ${t.analysis?.keyName || ''}`.toLowerCase().includes(q))
    .sort((a, b) => (b.id === cur) - (a.id === cur) || (b.id === nx) - (a.id === nx) || a.title.localeCompare(b.title));
  $('#rows').innerHTML = rows.length ? rows.map(t => {
    const a = t.analysis, liked = S.taste.s.likes[t.id];
    const state = t.status === 'ok' ? '' : t.status === 'error' ? `<span class="prog">${esc(t.msg)}</span>` : `<span class="prog">${t.status === 'queued' ? 'na fila' : `${Math.round((t.progress || 0) * 100)}% · ${esc(t.msg || '')}`}</span>`;
    return `<tr class="${t.id === cur ? 'cur' : t.id === nx ? 'nx' : ''}" data-id="${esc(t.id)}">
      <td data-l="Música"><span class="tn">${esc(t.title)}${t.style ? ` <span class="st">${esc(t.style)}</span>` : ''}</span><span class="ta">${esc(t.artist)}${t.source?.link ? ` · <a href="${esc(t.source.link)}" target="_blank" rel="noopener">${t.source.type === 'audius' ? 'Audius' : /youtube/.test(t.source.link) ? 'YouTube Music' : 'link'}</a>` : ''}</span> ${state}</td>
      <td class="n" data-l="BPM">${a ? a.bpm.toFixed(1) : ''}</td>
      <td class="n" data-l="Tom">${a ? `${esc(a.camelot)} <span class="ta">${esc(a.keyName)}</span>` : ''}</td>
      <td data-l="Energia">${a ? `<div class="bar2" title="${Math.round(a.energy * 100)}%"><i style="width:${Math.round(a.energy * 100)}%"></i></div>` : ''}</td>
      <td class="n" data-l="Duração">${a ? fmt(a.duration) : ''}</td>
      <td data-l=""><div class="ra">
        ${a && belongsToStyle(t, S.settings.selectedStyle) ? `<button data-act="queue" title="Tocar em seguida" aria-label="Tocar em seguida">Em seguida</button>` : ''}
        ${t.status === 'error' ? '<button data-act="retry">Tentar novamente</button>' : ''}
        <button data-act="like" class="${liked ? 'on' : ''}" aria-label="Curtir" title="Curtir">${liked ? '♥' : '♡'}</button>
        <button data-act="del" aria-label="Remover" title="Remover">✕</button></div></td></tr>`;
  }).join('') : `<tr><td class="empty" colspan="6">Nenhuma música deste estilo na biblioteca. Faça a busca por estilo e adicione as faixas que quiser.</td></tr>`;
}

$('#rows').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const id = b.closest('tr').dataset.id, t = S.tracks.find(x => x.id === id); if (!t) return;
  if (b.dataset.act === 'queue') {
    if (!belongsToStyle(t, S.settings.selectedStyle)) return;
    S.forced = t; toast(`"${t.title}" vai tocar em seguida`);
    if (engine.A?.src) { if (engine.trans && engine.now < engine.trans.T) engine.cancelCommitted(); prepareNext(); }
  } else if (b.dataset.act === 'retry') {
    if (t.status !== 'error') return;
    t.status = 'queued'; delete t.msg; delete t.analysis;
    S.queue.push(t); await store.putTrack(t); renderLib(); setStatus(); runQueue();
  } else if (b.dataset.act === 'like') {
    if (S.taste.s.likes[id]) delete S.taste.s.likes[id]; else S.taste.like(t);
    saveTaste(); renderLib(); renderTaste(); maybeRepick();
  } else if (b.dataset.act === 'del') {
    if (engine.A?.track?.id === id || engine.B?.track?.id === id) { toast('Essa música está nos decks agora'); return; }
    S.tracks = S.tracks.filter(x => x.id !== id); S.blobs.delete(id); await store.delTrack(id);
    if (S.nextInfo?.pick?.t?.id === id) prepareNext();
    renderLib(); setStatus();
  }
});

// ---------- reprodução ----------
let prepTok = 0;
async function prepareNext() {
  const tok = ++prepTok, cur = engine.A?.track;
  if (!cur || engine.trans) return;
  let pick;
  if (S.forced && S.forced.id !== cur.id && ok(S.forced) && belongsToStyle(S.forced, S.settings.selectedStyle)) pick = { t: S.forced, why: ['você escolheu tocar em seguida'] };
  else pick = S.taste.pickNext(cur, ready(), { exclude: S.exclude, targetEnergy: targetEnergy() });
  const recent = new Set(S.taste.s.history.slice(-10));
  if (ready().filter(t => t.id !== cur.id && !recent.has(t.id)).length < 4) discoverMore();
  if (!pick) { S.nextInfo = null; engine.clearNext(); renderPlan(); return; }
  const plan = planTransition(cur, pick.t, planOpts());
  S.nextInfo = { pick, plan, loading: true }; renderPlan(); renderLib();
  const buf = await engine.decode(await getBlob(pick.t));
  if (tok !== prepTok || engine.trans) return;
  engine.setNext(pick.t, buf, plan);
  S.nextInfo.loading = false; renderPlan();
  log(`Preparado: ${plan.label} → ${pick.t.title}`);
}
const planOpts = () => ({ intensity: S.settings.intensity, pref: S.taste.s.trans, recent: S.recent, startBar: S.startBar, maxPlay: S.settings.maxPlay || 0, party: !!S.settings.party, keylock: S.settings.keylock !== false });
// curva do set: sobe, segura o pico, respira (ciclo de 8 músicas), medido pela energia da sua biblioteca
const ARC = [[0.45, 'aquecendo'], [0.6, 'subindo'], [0.75, 'subindo'], [0.88, 'quase no pico'], [0.95, 'pico'], [0.85, 'segurando o pico'], [0.6, 'respirando'], [0.4, 'respirando']];
function targetEnergy() {
  if (!S.settings.arc) return null;
  const es = ready().map(t => t.analysis.energy).sort((a, b) => a - b);
  // modo festa: a curva continua, mas nunca desce da metade de cima da biblioteca
  const q = S.settings.party ? Math.max(0.62, ARC[(S.setN + 1) % 8][0]) : ARC[(S.setN + 1) % 8][0];
  return es.length < 5 ? null : es[Math.min(es.length - 1, Math.floor(q * es.length))];
}
function maybeRepick() { if (engine.A?.src && !engine.trans && !S.forced) prepareNext(); }

async function onPlay() {
  if (!S.settings.selectedStyle) { toast('Selecione um estilo antes de tocar'); return; }
  const selection = S.settings.selectedStyle;
  await engine.init(); engine.setVolume(S.settings.volume);
  engine.intensity = S.settings.intensity; engine.returnTempo = S.settings.returnTempo; engine.keylock = S.settings.keylock !== false; applyAuto();
  if (engine.A.src) {
    if (engine.ctx.state === 'running') await engine.pause(); else await engine.play();
    renderPlay(); return;
  }
  const list = ready();
  if (!list.length) { toast(selectedTracks().length ? libraryState(selectedTracks()).message : `Adicione músicas do estilo ${S.settings.selectedStyle}`); renderPlan(); return; }
  const first = (S.forced && ok(S.forced) && belongsToStyle(S.forced, selection) ? S.forced : null) || S.taste.pickNext(null, list)?.t;
  S.forced = null;
  $('#playLbl').textContent = 'Carregando…';
  const buf = await engine.decode(await getBlob(first));
  if (S.settings.selectedStyle !== selection) { renderPlay(); return; }
  await engine.play();
  if (S.settings.selectedStyle !== selection) { renderPlay(); return; }
  S.setN = 0; S.startBar = 0; S.recent = [];
  engine.playFirst(first, buf, 0);
  renderPlay(); renderLib(); prepareNext();
}

async function onNext() {
  if (!engine.A?.src) { onPlay(); return; }
  if (engine.ctx.state !== 'running') await engine.play();
  S.skipFlag = true;
  if (S.lastTrans && Date.now() - S.lastTrans.at < 25000) { S.taste.transitionFeedback(S.lastTrans.type, false); saveTaste(); }
  if (engine.canAccelerate()) { engine.accelerate(); log('Transição acelerada'); return; }
  engine.cancelCommitted();
  if (!engine.next) await prepareNext();
  if (!engine.next) { toast('Não há outra música pronta'); S.skipFlag = false; return; }
  const plan = planTransition(engine.A.track, engine.next.track, { ...planOpts(), quick: true });
  engine.next.plan = plan; if (S.nextInfo) S.nextInfo.plan = plan;
  engine.commit();
  renderPlan();
}

// "Mixar agora com": o DJ escolhe a transição na mão
async function mixNow(type) {
  if (!engine.A?.src) { toast('Dê play primeiro'); return; }
  if (engine.ctx.state !== 'running') await engine.play();
  if (engine.trans) { if (engine.now >= engine.trans.T) { toast('Já está mixando'); return; } engine.cancelCommitted(); }
  if (!engine.next) await prepareNext();
  if (!engine.next) { toast('Não há outra música pronta'); return; }
  const plan = planTransition(engine.A.track, engine.next.track, { ...planOpts(), quick: true, force: type });
  if (plan.type !== type) toast(`${TRANSITIONS[type]} não cabe entre essas duas (BPM distante). Usando: ${plan.label}`);
  engine.next.plan = plan; if (S.nextInfo) S.nextInfo.plan = plan;
  engine.commit(); renderPlan();
}

function onLike() {
  const t = engine.A?.track; if (!t) return;
  S.taste.like(t); saveTaste(); toast(`Curtiu "${t.title}" — ajustando as próximas`);
  log(`Curtida: ${t.title}`);
  renderLib(); renderTaste(); renderPlay(); maybeRepick();
  if (ytSeed(t)) discoverMore(t); // curtiu algo do YouTube Music: puxa a rádio dela
}
function onDislike() {
  const t = engine.A?.track; if (!t) return;
  S.taste.dislike(t); saveTaste(); toast('Anotado. Pulando e evitando músicas parecidas');
  renderTaste(); onNext();
}

engine.on('trackstart', ({ track }) => log(`No ar: ${track.title}`));
engine.on('committed', tr => {
  renderPlan(); log(`${TRANSITIONS[tr.type] || tr.type} agendado no tempo 1` + (tr.plan.fine ? ` · ajuste fino da batida ${tr.plan.fine.ms > 0 ? '+' : ''}${tr.plan.fine.ms} ms` : '') + (tr.plan.bridge ? ' · ponte de andamento' : '') + (tr.plan.locked ? ' · trava de tom' : ''));
  autoVoice(tr);
});
// locutor automático: uma fala gravada termina exatamente quando a próxima música explode
let voiceJob = null, voiceN = 0;
async function autoVoice(tr) {
  const mode = S.settings.autoVoice | 0;
  if (!fun) fun = Object.assign(new Fun(engine, online.isLocal()), { duck: S.settings.duck / 100 });
  if (!mode || tr.plan.quick || tr.type === 'fade') return;
  if (mode === 1 && (voiceN++ % 3) !== 1) return;
  try {
    if (!fun) return; const ids = new Set(await fun.recorded());
    const pool = PHRASES.Geral.filter(t => ids.has(phraseId(t)) && !S.saidLately?.includes(t));
    if (!pool.length) return;
    const text = pool[Math.floor(Math.random() * pool.length)], buf = await fun.load(phraseId(text));
    if (engine.trans !== tr) return;
    const end = tr.plan.bars ? tr.end : tr.T;
    voiceJob = fun.sayUntil(buf, end - 0.05);
    if (voiceJob) { S.saidLately = [...(S.saidLately || []), text].slice(-20); log(`Locutor: "${text}"`); }
  } catch (e) { console.warn(e); }
}
engine.on('cancelled', () => { if (voiceJob) { voiceJob.stop(); voiceJob = null; } });
engine.on('transitionstart', tr => log(`Mixando: ${TRANSITIONS[tr.type] || tr.type}`));
engine.on('fx', f => log(`Efeito: ${f.label}`));
engine.on('trackchange', ({ prev, prevPos, track, type }) => {
  if (prev) S.taste.recordPlay(prev, prevPos / prev.analysis.duration, S.skipFlag);
  if (!S.skipFlag && S.lastTrans) S.taste.transitionFeedback(S.lastTrans.type, true);
  S.skipFlag = false; S.lastTrans = { type, at: Date.now() };
  S.recent.push(type); S.recent = S.recent.slice(-4); S.setN++;
  const pl = S.nextInfo?.plan, na = track.analysis;
  S.startBar = pl ? (pl.inTime != null ? Math.max(0, barAt(na, pl.inTime)) : pl.inBar || 0) : 0;
  $('#xf').value = 0; engine.setCross(0);
  document.querySelectorAll('.tempo').forEach(el => { el.value = 0; el.closest('.sl').querySelector('.tv').textContent = '0%'; });
  if (S.forced && S.forced.id === track.id) S.forced = null;
  S.exclude = []; S.nextInfo = null;
  saveTaste(); renderLib(); renderTaste(); renderPlay(); prepareNext();
});
engine.on('safety', () => {
  // modo manual: a música está acabando e ninguém mixou. O DJ assume para a pista não ficar em silêncio.
  if (!engine.next || engine.trans) return;
  const plan = planTransition(engine.A.track, engine.next.track, { ...planOpts(), quick: true, force: 'fade' });
  engine.next.plan = plan; if (S.nextInfo) S.nextInfo.plan = plan;
  engine.commit(); renderPlan(); log('Rede de segurança: a música ia acabar, o DJ mixou');
});
engine.on('ended', () => { S.nextInfo = null; renderPlan(); renderPlay(); toast('Fim do set. Adicione mais músicas para continuar'); });

// ---------- render ----------
function renderPlay() {
  const playing = engine.playing;
  $('#playIcon').setAttribute('d', playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z');
  $('#playLbl').textContent = playing ? 'Pausar' : engine.A?.src ? 'Continuar' : 'Play';
  $('#play').setAttribute('aria-label', playing ? 'Pausar' : 'Tocar');
  const t = engine.A?.track;
  $('#like').classList.toggle('on', !!(t && S.taste.s.likes[t.id]));
}

function renderPlan() {
  const el = $('#plan'), ni = S.nextInfo;
  const state = libraryState(selectedTracks());
  if (!S.settings.selectedStyle) { el.innerHTML = '<div class="row"><span class="nm">Selecione um estilo</span></div><p class="note">Escolha o estilo na busca para montar o set.</p>'; return; }
  if (!engine.A?.src && state.phase === 'error') {
    el.innerHTML = `<div class="row"><span class="nm">Não foi possível preparar o áudio</span></div><p class="note">${esc(state.message)}</p><p class="note">Use “Tentar novamente” na biblioteca ou adicione o arquivo de áudio do seu aparelho.</p>`;
    return;
  }
  if (!engine.A?.src) { el.innerHTML = `<div class="row"><span class="nm">Pronto para começar</span></div><p class="note">Aperte Play. No piloto automático o DJ escolhe as músicas, casa batida e tom, entra no ponto certo da frase e solta os efeitos sozinho. Você pode assumir quando quiser.</p>`; return; }
  if (!ni) { el.innerHTML = `<div class="row"><span class="nm">Sem próxima música</span></div><p class="note">Adicione mais músicas à biblioteca para o DJ continuar o set.</p>`; return; }
  const { pick, plan } = ni, t = pick.t, a = t.analysis;
  const locked = !!engine.trans;
  el.innerHTML = `
    <div class="row"><span class="note" style="margin:0">A seguir</span><span class="nm">${esc(t.title)}</span><span class="ta">${esc(t.artist)}</span>
      <span class="cd" id="cd">${ni.loading ? 'preparando…' : ''}</span></div>
    <div class="chips"><span class="chip tr">${esc(plan.label)}${plan.bars ? ` · ${plan.bars} compassos` : ''}${plan.quick ? ' · rápida' : ''}</span>
      <span class="chip">${a.bpm.toFixed(1)} BPM</span><span class="chip">${esc(a.camelot)} · ${esc(a.keyName)}</span>
      ${plan.steady ? '' : '<span class="chip">tempo livre: sem forçar a batida</span>'}${plan.phraseMatched && !plan.hotIn ? '<span class="chip">entrada casada com o ponto forte</span>' : ''}${plan.hotIn ? '<span class="chip">festa: entra no ponto mais forte</span>' : ''}${plan.keptHigh ? '<span class="chip">sai antes de a energia cair</span>' : plan.early ? '<span class="chip">sai no fim de uma frase, antes do final</span>' : ''}
      ${S.settings.arc && targetEnergy() != null && !S.forced ? `<span class="chip">set: ${ARC[(S.setN + 1) % 8][1]}</span>` : ''}${engine.auto ? '' : '<span class="chip">manual: use Próxima ou "Mixar agora com"</span>'}
      ${pick.why.map(w => `<span class="chip">${esc(w)}</span>`).join('')}${pick.explored ? '<span class="chip">explorando algo novo</span>' : ''}</div>
    <ol class="steps">${plan.steps.map(([b, s]) => `<li><b>${b < 0 ? `${-b * 4 === 2 ? '2 tempos' : -b < 1 ? 'último tempo' : -b + ' compassos'} antes` : b === 0 ? 'Tempo 1' : `+${b} comp.`}</b> ${esc(s)}</li>`).join('')}</ol>
    ${locked ? '' : '<div class="row"><button class="mini" id="reroll">Escolher outra</button></div>'}`;
  const rr = $('#reroll');
  if (rr) rr.onclick = () => { S.exclude.push(t.id); if (S.forced?.id === t.id) S.forced = null; prepareNext(); };
}

function renderTaste() {
  const tk = S.taste, prof = tk.profile(ready()), likes = tk.likeCount();
  const stage = likes === 0 ? 'Explorando' : likes < 5 ? 'Aprendendo' : likes < 15 ? 'Afinando' : 'Afinado';
  let html = `<p><span class="pill">${stage}</span> <span class="note">${likes} curtida(s) · ${Object.keys(tk.s.dislikes).length} rejeitada(s) · ${tk.s.history.length} tocada(s)</span></p>`;
  if (prof.pos) {
    const p = prof.pos;
    const rows = [['BPM preferido', p[0], `${Math.round(p[0] * 120 + 60)}`], ['Energia', p[1], `${Math.round(p[1] * 100)}%`], ['Peso do grave', p[3], `${Math.round(p[3] * 100)}%`], ['Brilho/agudos', p[2], `${Math.round(p[2] * 100)}%`], ['Groove marcado', p[4], `${Math.round(p[4] * 100)}%`]];
    html += `<div class="kv">${rows.map(([k, v, s]) => `<span>${k}</span><div class="bar2"><i style="width:${Math.round(v * 100)}%"></i></div><span class="v">${s}</span>`).join('')}</div>`;
    const w = FEATURES.map(([k, l], i) => ({ l, w: prof.weights[i] })).filter((x, i) => i !== 8);
    const top = w.sort((a, b) => b.w - a.w).slice(0, 3).map(x => x.l.replace(' (roda)', ''));
    if (prof.nPos >= 3) html += `<p class="note" style="margin-top:10px">O que mais define seu gosto até agora: <b>${esc(top.join(', '))}</b>.</p>`;
  } else html += `<p class="note">Curta músicas enquanto tocam. Cada curtida, rejeição, música pulada ou ouvida até o fim ajusta o perfil.</p>`;
  const arts = Object.entries(tk.s.artists).filter(([, v]) => v > 0.2).sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (arts.length) html += `<p class="note">Artistas em alta para você: ${arts.map(([a]) => esc(a)).join(', ')}</p>`;
  $('#taste').innerHTML = html;
  renderYtm(prof);
}

function genre(bpm, e) {
  if (bpm >= 165) return 'drum and bass';
  if (bpm >= 145) return 'hard techno';
  if (bpm >= 133) return e > 0.6 ? 'techno' : 'trance';
  if (bpm >= 124) return e > 0.6 ? 'tech house' : 'melodic techno';
  if (bpm >= 115) return 'deep house';
  if (bpm >= 96) return 'reggaeton';
  return 'hip hop';
}
function renderYtm(prof) {
  const y = q => `https://music.youtube.com/search?q=${encodeURIComponent(q)}`;
  const liked = S.tracks.filter(t => S.taste.s.likes[t.id]).slice(-4).reverse();
  const items = [];
  for (const t of liked) {
    const who = t.artist && t.artist !== 'Artista desconhecido' ? t.artist + ' ' : '';
    items.push(`<li><a href="${esc(y(who + t.title))}" target="_blank" rel="noopener">${esc(t.title)}</a> · <a href="${esc(y(who + t.title + ' radio'))}" target="_blank" rel="noopener">rádio parecida</a></li>`);
  }
  const arts = Object.entries(S.taste.s.artists).filter(([, v]) => v > 0.2).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([a]) => a);
  for (const a of arts) items.push(`<li><a href="${esc(y(a + ' mix'))}" target="_blank" rel="noopener">Mixes de ${esc(a)}</a></li>`);
  if (prof.pos) {
    const bpm = Math.round(prof.pos[0] * 120 + 60), g = genre(bpm, prof.pos[1]);
    items.push(`<li><a href="${esc(y(`${g} ${bpm} bpm`))}" target="_blank" rel="noopener">Descobrir: ${esc(g)} perto de ${bpm} BPM</a></li>`);
  }
  $('#ytm').innerHTML = items.length ? `<ul class="links">${items.join('')}</ul>` : '<p class="note">Os links aparecem aqui assim que você curtir as primeiras músicas.</p>';
}

// ---------- loop visual ----------
const deckEls = [0, 1].map(i => {
  const r = $('#deck' + i);
  return { r, wave: $('#wave' + i), ovw: r.querySelector('.ovw'), grid: r.querySelector('.grid'), vu: $('#vu' + i), cues: [...r.querySelectorAll('[data-cue]')], loops: [...r.querySelectorAll('[data-loop]')], title: r.querySelector('.title'), artist: r.querySelector('.artist'), bpm: r.querySelector('.bpm'), key: r.querySelector('.key'), time: r.querySelector('.time') };
});
const vuBuf = new Float32Array(2048); let vuPk = 0;
const setText = (el, v) => { if (el.textContent !== v) el.textContent = v; };
function frame() {
  if (engine.ctx) {
    const snap = engine.snapshot();
    snap.decks.forEach((d, i) => {
      const E = deckEls[i], info = {};
      // próxima música já preparada: mostra no deck livre, parada no ponto de entrada (cue)
      if (!d.track && i !== snap.active && snap.next && !snap.trans) {
        const nt = snap.next.track;
        d = { ...d, track: nt, pos: snap.next.plan.inTime != null ? snap.next.plan.inTime : barTime(nt.analysis, snap.next.plan.inBar), rate: snap.next.plan.rateB || 1, live: false, fx: [] };
      }
      const isA = i === snap.active, tr = snap.trans;
      if (d.track) {
        const a = d.track.analysis;
        if (isA && snap.next && !tr) {
          const p = snap.next.plan;
          if (p.type === 'fade' && p.outTime != null) info.region = [p.outTime, p.outTime + p.fadeSec];
          else if (!p.quick && p.outBar != null) info.region = [barTime(a, p.outBar), barTime(a, p.outBar) + Math.max(p.bars, 0.5) * barLen(a)];
        }
        if (tr && i === tr.from) { const s = engine.decks[i].pos(tr.T); info.region = [s, s + (engine.decks[i].pos(tr.end) - s) || 0.5]; }
        setText(E.title, d.track.title); setText(E.artist, d.track.artist);
        setText(E.bpm, (a.bpm * d.rate).toFixed(1)); setText(E.key, a.camelot);
        setText(E.time, d.pos != null ? (d.live ? '−' + fmt(a.duration - d.pos) : 'cue') : '—');
        setText(E.grid, a.steady === false ? 'tempo livre' : `firme ${Math.round((a.beatConf ?? 1) * 100)}%`);
        info.cues = d.track.cues; info.loop = d.loop;
        E.cues.forEach((b, k) => b.classList.toggle('set', d.track.cues?.[k] != null));
        E.loops.forEach(b => b.classList.toggle('on', !!d.loop && d.loop.beats === +b.dataset.loop));
      } else { setText(E.grid, '—'); E.cues.forEach(b => b.classList.remove('set')); E.loops.forEach(b => b.classList.remove('on')); setText(E.title, `Deck ${d.name}`); setText(E.artist, isA ? '' : 'a próxima música entra aqui'); setText(E.bpm, '—'); setText(E.key, '—'); setText(E.time, '—'); }
      E.r.classList.toggle('live', d.live); E.vu.style.width = Math.min(100, (d.level || 0) * 150) + '%';
      drawDeck(E.wave, d, { ...info, empty: isA ? 'Aperte Play' : 'Aguardando a próxima' });
      drawOverview(E.ovw, d, info);
    });
    const cd = $('#cd');
    if (cd && S.nextInfo && !S.nextInfo.loading) {
      const tr = snap.trans;
      setText(cd, tr && snap.now >= tr.T ? 'mixando agora' : engine.A.loop ? 'em loop' : !engine.auto && !tr ? 'manual' : `em ${fmt(engine.timeToMix())}`);
    }
    engine.analyser.getFloatTimeDomainData(vuBuf);
    let pk = 0; for (let i = 0; i < vuBuf.length; i += 4) pk = Math.max(pk, Math.abs(vuBuf[i]));
    vuPk = Math.max(pk, vuPk * 0.9); $('#vuM').style.width = Math.min(100, vuPk * 110) + '%';
    if (engine.rec) setText($('#recLbl'), fmt((Date.now() - engine.recAt) / 1000));
  } else {
    deckEls.forEach((E, i) => { drawDeck(E.wave, { name: i ? 'B' : 'A' }, { empty: i ? 'Aguardando a próxima' : 'Aperte Play' }); drawOverview(E.ovw, { name: i ? 'B' : 'A' }, {}); });
  }
  requestAnimationFrame(frame);
}

// ---------- eventos de UI ----------
$('#play').onclick = onPlay;
$('#next').onclick = onNext;
$('#like').onclick = onLike;
$('#dislike').onclick = onDislike;
$('#files').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
$('#search').oninput = renderLib;
const drop = $('#drop');
['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); if (ev === 'drop' || e.target === drop) drop.classList.remove('over'); }));
document.addEventListener('drop', e => { if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files); });
$('#vol').oninput = e => { S.settings.volume = +e.target.value; engine.setVolume(S.settings.volume); saveSettings(); };
$('#impGo').onclick = importLink;
$('#impUrl').onkeydown = e => { if (e.key === 'Enter') importLink(); };
$('#impListGo').onclick = importList;
$('#impOut').onclick = e => {
  const b = e.target.closest('button'); if (!b || !S.results) return;
  if (b.hasAttribute('data-all')) addOnline(S.results, 'busca');
  else { addOnline([S.results[+b.dataset.i]]); b.disabled = true; b.textContent = 'Na fila'; }
};
$('#refsFind').onclick = () => { $('#impList').value = $('#refs').value; importList(); $('#impList').scrollIntoView({ block: 'center' }); };
$('#disc').onchange = e => { S.settings.discover = e.target.checked; saveSettings(); };
$('#retTempo').onchange = e => { S.settings.returnTempo = e.target.checked; engine.returnTempo = e.target.checked; saveSettings(); };
document.querySelectorAll('.seg button').forEach(b => b.onclick = () => {
  if (b.dataset.int != null) { S.settings.intensity = +b.dataset.int; engine.intensity = S.settings.intensity; } else S.settings.maxPlay = +b.dataset.len;
  saveSettings(); renderSeg();
  if (engine.A?.src && !engine.trans) prepareNext();
});
function renderSeg() { document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.int != null ? +b.dataset.int === S.settings.intensity : +b.dataset.len === (S.settings.maxPlay || 0)))); }
$('#keylock').onchange = e => { S.settings.keylock = e.target.checked; engine.keylock = e.target.checked; saveSettings(); maybeRepick(); };
$('#party').onchange = e => { S.settings.party = e.target.checked; saveSettings(); maybeRepick(); };
$('#arc').onchange = e => { S.settings.arc = e.target.checked; saveSettings(); maybeRepick(); };
let refT;
$('#refs').oninput = e => { clearTimeout(refT); refT = setTimeout(() => { S.taste.s.refs = e.target.value; saveTaste(); maybeRepick(); }, 600); };
document.addEventListener('keydown', e => {
  if (e.target.closest('input,textarea,button,select') || e.metaKey || e.ctrlKey) return;
  if (/^[1-9]$/.test(e.key) && !$('#fun').hidden) { funSfx(+e.key - 1); return; }
  if (e.code === 'Space') { e.preventDefault(); onPlay(); }
  else if (e.key === 'n' || e.key === 'N') onNext();
  else if (e.key === 'l' || e.key === 'L') onLike();
});

// ---------- ferramentas profissionais: mixer, cues, loops, tempo, efeitos ----------
const live = i => engine.ctx && engine.active === i && engine.decks[i].src;
function applyAuto() {
  const on = S.settings.auto; engine.auto = on; engine.xfOn = !on;
  const b = $('#auto'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.textContent = on ? 'Piloto automático' : 'Modo manual';
  $('#xf').disabled = on; $('#xfNote').textContent = on ? '(livre no modo manual)' : '(durante a mixagem)';
  if (engine.ctx) engine.applyCross();
}
$('#auto').onclick = () => {
  S.settings.auto = !S.settings.auto; saveSettings(); applyAuto(); renderPlan();
  toast(S.settings.auto ? 'Piloto automático ligado: o DJ mixa sozinho' : 'Modo manual: você decide a hora de mixar. Se a música acabar, o DJ assume');
};
$('.console').addEventListener('input', e => {
  const el = e.target, i = +el.dataset.deck; if (!engine.ctx) return;
  const D = engine.decks[i];
  if (el.dataset.eq) D.setEq(el.dataset.eq, +el.value);
  else if ('filter' in el.dataset) D.setFilter(+el.value);
  else if ('chvol' in el.dataset) D.setVol(+el.value);
  else if (el.id === 'xf') engine.setCross(+el.value);
  else if (el.classList.contains('tempo')) {
    if (!live(i) || engine.trans) { el.value = 0; return; }
    engine.setTempo(+el.value); el.closest('.sl').querySelector('.tv').textContent = `${+el.value > 0 ? '+' : ''}${(+el.value).toFixed(1)}%`;
  }
});
// dois cliques voltam o controle ao centro
document.addEventListener('dblclick', e => {
  const el = e.target; if (el.type !== 'range' || el.id === 'vol') return;
  el.value = el.defaultValue; el.dispatchEvent(new Event('input', { bubbles: true }));
});
$('.console').addEventListener('click', async e => {
  const b = e.target.closest('button'), ov = e.target.closest('.ovw');
  if (ov) {
    const i = +ov.id.slice(-1); if (!live(i)) return;
    const a = engine.A.track.analysis, r = ov.getBoundingClientRect(), bl = 60 / a.bpm;
    let p = ((e.clientX - r.left) / r.width) * a.duration;
    p = Math.max(0, a.firstDownbeat + Math.round((p - a.firstDownbeat) / bl) * bl);
    if (engine.hotCue(p)) { S.startBar = Math.max(0, barAt(a, p)); maybeRepick(); }
    return;
  }
  if (!b) return;
  const i = +b.closest('.pads').dataset.deck;
  if (!live(i)) { toast('Esse deck não está no ar'); return; }
  const D = engine.A, t = D.track, a = t.analysis;
  if (b.dataset.cue != null) {
    const k = +b.dataset.cue; t.cues ||= [null, null, null, null];
    if (e.shiftKey || e.altKey) { t.cues[k] = null; toast(`Cue ${k + 1} apagado`); }
    else if (t.cues[k] == null) { const bl = 60 / a.bpm, p = D.pos(engine.now); t.cues[k] = Math.max(0, a.firstDownbeat + Math.round((p - a.firstDownbeat) / bl) * bl); toast(`Cue ${k + 1} marcado (Shift+clique apaga)`); }
    else { if (!engine.hotCue(t.cues[k])) toast('Espere a mixagem terminar'); return; }
    store.putTrack(t);
  } else if (b.dataset.loop) {
    const n = +b.dataset.loop;
    if (engine.trans) { toast('Espere a mixagem terminar'); return; }
    if (D.loop && D.loop.beats === n) { D.loopOff(); log('Loop solto'); } else if (D.loopOn(n)) log(`Loop de ${n} tempo(s)`); else toast('Não cabe um loop aqui');
  }
});
document.querySelectorAll('[data-fx]').forEach(b => b.onclick = async () => {
  await engine.init(); const on = !b.classList.contains('on'); b.classList.toggle('on', on);
  engine.setFx(b.dataset.fx, on, +$('#echoDiv').value);
});
$('#echoDiv').onchange = () => { if (engine.ctx && engine.fxState.echo) engine.setFx('echo', true, +$('#echoDiv').value); };
$('#riser').onclick = async () => { await engine.init(); const s = engine.riser(); log(`Subida de ${s.toFixed(1)} s até o tempo forte`); };
document.querySelectorAll('[data-mix]').forEach(b => b.onclick = () => mixNow(b.dataset.mix));

// gravação do set
$('#rec').onclick = async () => {
  await engine.init(); const b = $('#rec');
  if (engine.rec) {
    const blob = await engine.stopRec(); b.classList.remove('on'); $('#recLbl').textContent = 'Gravar';
    if (blob) { const a = document.createElement('a'), d = new Date(); a.href = URL.createObjectURL(blob); a.download = `set-dj-virtual-${d.toISOString().slice(0, 16).replace(/[:T]/g, '-')}.${/mp4/.test(blob.type) ? 'm4a' : 'webm'}`; a.click(); toast('Gravação salva na pasta de downloads'); }
  } else if (engine.startRec()) { b.classList.add('on'); toast('Gravando o set (música, efeitos e vinhetas)'); } else toast('Este navegador não grava áudio');
};
$('#mic').onclick = async () => {
  await engine.init(); const b = $('#mic'), on = !b.classList.contains('on');
  try { await engine.setMic(on); b.classList.toggle('on', on); toast(on ? 'Microfone aberto: a música abaixa enquanto ele está ligado' : 'Microfone fechado'); }
  catch { toast('Não consegui abrir o microfone (permissão negada)'); }
};

// controladora MIDI: clique em MIDI, clique num controle da tela, mexa o botão da controladora
let midiLearn = false, midiTarget = null, midiOn = false;
function midiMsg(ev) {
  const [st, d1, d2] = ev.data, kind = st & 0xf0; if (kind !== 0x90 && kind !== 0xb0 && kind !== 0x80) return;
  const key = `${kind === 0xb0 ? 'cc' : 'n'}${st & 0x0f}:${d1}`;
  if (midiLearn && midiTarget && (kind === 0xb0 || (kind === 0x90 && d2))) {
    for (const k in S.midi) if (S.midi[k] === midiTarget) delete S.midi[k];
    S.midi[key] = midiTarget; store.setKV('midi', S.midi); toast(`Mapeado: ${midiTarget}`); midiTarget = null; return;
  }
  const id = S.midi[key], el = id && document.querySelector(`[data-midi="${id}"]`); if (!el) return;
  if (el.type === 'range') { el.value = +el.min + (d2 / 127) * (+el.max - +el.min); el.dispatchEvent(new Event('input', { bubbles: true })); }
  else if ((kind === 0x90 && d2) || (kind === 0xb0 && d2 > 63)) el.click();
}
$('#midi').onclick = async () => {
  const b = $('#midi');
  if (!navigator.requestMIDIAccess) { toast('Este navegador não tem MIDI. Use o Chrome ou o Edge'); return; }
  if (!midiOn) {
    try { const acc = await navigator.requestMIDIAccess(); const bind = () => acc.inputs.forEach(i => { i.onmidimessage = midiMsg; }); bind(); acc.onstatechange = bind; midiOn = true; }
    catch { toast('MIDI não autorizado'); return; }
  }
  midiLearn = !midiLearn; b.classList.toggle('on', midiLearn); document.body.classList.toggle('midilearn', midiLearn);
  toast(midiLearn ? 'Mapear: clique num controle da tela e mexa o botão da controladora. Clique em MIDI de novo para sair' : 'Mapeamento salvo');
};
document.addEventListener('click', e => {
  if (!midiLearn) return; const el = e.target.closest('[data-midi]'); if (!el) return;
  e.preventDefault(); e.stopPropagation(); midiTarget = el.dataset.midi; toast(`Agora mexa o controle da controladora para "${midiTarget}"`);
}, true);

// ---------- busca aprofundada por estilos ----------
const STYLE_PRESETS = ['Louvor e adoração', 'Worship', 'Pentecostal', 'Corinhos de fogo', 'Louvor animado para festa', 'Forró gospel', 'Pagode gospel', 'Sertanejo gospel', 'Gospel eletrônico remix', 'Rap e trap gospel', 'Rock gospel', 'Black gospel', 'Reggae gospel', 'Hinos da Harpa', 'Casamento gospel', 'Louvor infantil'];
const nrm = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
// várias buscas por estilo (e a rádio do YouTube Music no modo local), sem repetidas
async function styleSearch(name, depth = 3, onStep = () => {}) {
  const base = name.trim(), g = '';
  const all = [`${base}${g}`, `${base}${g} mais tocadas`, `${base}${g} ao vivo`, `melhores ${base}${g}`, `${base}${g} playlist`, `${base}${g} lançamentos`];
  const qs = depth >= 3 ? all.slice(0, online.isLocal() ? 5 : 3) : [all[Math.floor(Math.random() * all.length)]];
  const out = [], seen = new Set();
  const add = list => { for (const t of list || []) { const k = nrm(t.title) + '|' + nrm(t.artist); if (!t.id || seen.has(t.id) || seen.has(k)) continue; seen.add(t.id); seen.add(k); out.push({ ...t, style: base }); } };
  for (let i = 0; i < qs.length; i++) { onStep(i, qs.length, qs[i]); try { add(await online.searchAny(qs[i], 12)); } catch (e) { console.warn(e); } }
  return out;
}
let styleRequest = 0;
function chooseStyle(name) {
  if (S.settings.selectedStyle !== name) {
    ++prepTok; engine.stopAll(); S.nextInfo = null; S.forced = null; S.exclude = [];
    S.queue = S.queue.filter(t => belongsToStyle(t, name));
    S.styleRes = null; $('#styleOut').innerHTML = '';
  }
  S.settings.selectedStyle = name;
  selectExclusiveStyle(S.taste, name);
  saveSettings(); saveTaste();
  for (const t of selectedTracks()) if (t.status === 'queued' && !S.queue.includes(t)) S.queue.push(t);
  renderStyles(); renderLib(); renderPlan(); renderPlay(); setStatus(); runQueue();
}
async function runStyle(name) {
  name = (name || '').trim(); if (!name) return;
  const request = ++styleRequest; chooseStyle(name);
  const b = $('#styleGo'), out = $('#styleOut'); b.disabled = true;
  try {
    const res = await styleSearch(name, 3, (i, n, q) => { if (request === styleRequest) out.innerHTML = `<p class="note">Busca ${i + 1} de ${n}: ${esc(q)}</p>`; });
    if (request !== styleRequest || S.settings.selectedStyle !== name) return;
    const st = S.taste.style(name); st.n++; st.last = Date.now(); st.active = true; saveTaste(); renderStyles();
    S.styleRes = res;
    out.innerHTML = res.length ? `<div class="lh"><b>${res.length} música(s) de ${esc(name)}</b><button class="btn" data-all>Adicionar todas</button></div><ul class="res">${res.map((t, i) => `<li><span><b>${esc(t.title)}</b> <span class="ta">${esc(t.artist)}</span></span><button class="btn ghost" data-i="${i}"${S.tracks.some(x => x.id === t.id && belongsToStyle(x, name)) ? ' disabled>Na biblioteca' : '>Adicionar'}</button></li>`).join('')}</ul>`
      : `<p class="note">Nada encontrado para "${esc(name)}".${online.isLocal() ? '' : ' Fora do modo local a busca usa só o catálogo aberto do Audius, que tem pouco gospel. Rode o programa no Mac para buscar no YouTube Music.'}</p>`;
    maybeRepick();
  } finally { if (request === styleRequest) b.disabled = false; }
}
function renderStyles() {
  $('#stylePresets').innerHTML = STYLE_PRESETS.map(s => `<button class="chip ${S.settings.selectedStyle === s ? 'on' : ''}" data-s="${esc(s)}">${esc(s)}</button>`).join('');
  const saved = Object.values(S.taste.s.styles).sort((a, b) => b.last - a.last);
  $('#styleSaved').innerHTML = saved.length ? `<span class="pl" style="width:auto;align-self:center">Estilo único:</span>` + saved.map(s => `<button class="chip ${s.active ? 'on' : ''}" data-t="${esc(s.name)}" title="Selecionar somente este estilo · Shift+clique apaga">${esc(s.name)}${s.score > 0.4 ? ' ♥' : ''}</button>`).join('') : '';
}
$('#styleGo').onclick = () => runStyle($('#styleQ').value);
$('#styleQ').onkeydown = e => { if (e.key === 'Enter') runStyle($('#styleQ').value); };
$('#stylePresets').onclick = e => { const b = e.target.closest('button'); if (b) { $('#styleQ').value = b.dataset.s; runStyle(b.dataset.s); } };
$('#styleSaved').onclick = e => {
  const b = e.target.closest('button'); if (!b) return; const st = S.taste.style(b.dataset.t);
  if (e.shiftKey) { delete S.taste.s.styles[nrm(b.dataset.t)]; if (S.settings.selectedStyle === b.dataset.t) chooseStyle(''); saveTaste(); renderStyles(); }
  else { $('#styleQ').value = b.dataset.t; runStyle(b.dataset.t); }
};
$('#styleOut').onclick = e => {
  const b = e.target.closest('button'); if (!b || !S.styleRes) return;
  if (b.hasAttribute('data-all')) { addOnline(S.styleRes, S.styleRes[0]?.style); b.disabled = true; }
  else { addOnline([S.styleRes[+b.dataset.i]]); b.disabled = true; b.textContent = 'Na fila'; }
};

// ---------- modo Diversão ----------
let fun = null, funTab = 'Geral', warnedVoice = false;
async function funReady() {
  await engine.init();
  if (!fun) { fun = new Fun(engine, online.isLocal()); fun.style = $('#funStyle').value || 'normal'; fun.echo = $('#funEcho').checked; fun.voice = $('#funVoice').value; fun.duck = S.settings.duck / 100; }
  if (engine.ctx.state !== 'running') { if (engine.A?.src) { toast('A música está pausada: dê play para soltar vinhetas'); return false; } await engine.play(); }
  return true;
}
async function funSfx(i) { if (SFX[i] && await funReady()) fun.play(i); }
async function funSay(text) {
  if (!await funReady()) return;
  const r = await fun.say(text);
  if (!r) toast('Este navegador não tem voz. Use o Chrome ou o Safari');
  else if (r === 'web-sem-voz' && !warnedVoice) { warnedVoice = true; toast('Não achei voz em português neste aparelho; usando a voz padrão'); }
}
function renderFun() {
  $('#funSfx').innerHTML = SFX.map(([n], i) => `<button data-i="${i}">${i < 9 ? `<kbd>${i + 1}</kbd>` : ''}${esc(n)}</button>`).join('');
  const tabs = [...Object.keys(PHRASES), 'Minhas'];
  $('#funTabs').innerHTML = tabs.map(t => `<button class="chip ${t === funTab ? 'on' : ''}" data-t="${esc(t)}">${esc(t)}</button>`).join('');
  $('#funPhr').innerHTML = funTab === 'Minhas'
    ? (S.myPhrases.length ? S.myPhrases.map((p, i) => `<button class="mine" data-p="${esc(p)}"><span>${esc(p)}</span><span data-del="${i}" aria-label="Apagar">✕</span></button>`).join('') : '<p class="note">Escreva sua frase abaixo e salve. Ela vira um botão.</p>')
    : PHRASES[funTab].map(p => `<button data-p="${esc(p)}">${esc(p)}</button>`).join('');
}
$('#funBtn').onclick = $('#funClose').onclick = async () => {
  const open = $('#fun').hidden; $('#fun').hidden = !open; document.body.classList.toggle('funopen', open);
  $('#funBtn').classList.toggle('on', open); $('#funBtn').setAttribute('aria-pressed', open);
  if (open && !$('#funVoice').options.length) {
    $('#funStyle').innerHTML = Object.entries(VOICE_STYLES).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('');
    const vs = await new Fun(engine, online.isLocal()).voices();
    $('#funVoice').innerHTML = `<option value="">Voz gravada (crente raiz)</option>` + vs.map(v => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('');
  }
};
$('#funSfx').onclick = e => { const b = e.target.closest('button'); if (b) funSfx(+b.dataset.i); };
$('#funTabs').onclick = e => { const b = e.target.closest('button'); if (b) { funTab = b.dataset.t; renderFun(); } };
$('#funPhr').onclick = e => {
  const del = e.target.closest('[data-del]'), b = e.target.closest('button');
  if (del) { S.myPhrases.splice(+del.dataset.del, 1); store.setKV('phrases', S.myPhrases); renderFun(); return; }
  if (b) funSay(b.dataset.p);
};
$('#funAdd').onclick = () => { const v = $('#funNew').value.trim(); if (!v) return; S.myPhrases.unshift(v); store.setKV('phrases', S.myPhrases); $('#funNew').value = ''; funTab = 'Minhas'; renderFun(); funSay(v); };
$('#funNew').onkeydown = e => { if (e.key === 'Enter') $('#funAdd').click(); };
$('#funVoice').onchange = e => { if (fun) fun.voice = e.target.value; };
$('#funStyle').onchange = e => { if (fun) fun.style = e.target.value; };
$('#funAuto').onchange = e => { S.settings.autoVoice = +e.target.value; saveSettings(); };
$('#funDuck').oninput = e => { S.settings.duck = +e.target.value; $('#funDuckV').textContent = S.settings.duck + '%'; if (fun) fun.duck = S.settings.duck / 100; saveSettings(); };
$('#funEcho').onchange = e => { if (fun) fun.echo = e.target.checked; };

// ---------- início ----------
(async () => {
  await store.init();
  const backend = await online.detectLocal();
  if (backend) {
    document.body.classList.add('local');
    $('#impLbl').textContent = 'Importar online: link do YouTube Music, YouTube, Spotify, SoundCloud, Bandcamp, Audius, Deezer, M3U/PLS/XSPF, MP3 ou uma busca';
    $('#impUrl').placeholder = 'https://music.youtube.com/playlist?list=…  ou  nome da música';
    $('#modeNote').textContent = backend.mode === 'cloud'
      ? 'Serviços online ativos. Importe links, busque músicas e gere falas em português. Alguns serviços podem restringir o acesso ao áudio.'
      : 'Modo local ativo. A descoberta procura músicas somente do estilo selecionado.';
  }
  const [tracks, taste, settings] = await Promise.all([store.getTracks(), store.getKV('taste'), store.getKV('settings')]);
  await store.archiveDemos((tracks || []).filter(isDemoTrack));
  S.tracks = (tracks || []).filter(t => !isDemoTrack(t)).map(restoreTrack);
  S.taste = new Taste(taste);
  Object.assign(S.settings, settings || {});
  S.settings.selectedStyle ??= Object.values(S.taste.s.styles).filter(s => s.active).sort((a, b) => b.last - a.last)[0]?.name || '';
  selectExclusiveStyle(S.taste, S.settings.selectedStyle); saveSettings(); saveTaste();
  $('#styleQ').value = S.settings.selectedStyle;
  S.myPhrases = await store.getKV('phrases') || []; S.midi = await store.getKV('midi') || {};
  $('#arc').checked = S.settings.arc; $('#party').checked = !!S.settings.party; $('#keylock').checked = S.settings.keylock !== false; $('#funAuto').value = String(S.settings.autoVoice | 0); $('#funDuck').value = S.settings.duck; $('#funDuckV').textContent = S.settings.duck + '%'; applyAuto(); renderStyles(); renderFun();
  $('#vol').value = S.settings.volume; $('#retTempo').checked = S.settings.returnTempo; $('#disc').checked = S.settings.discover; $('#refs').value = S.taste.s.refs || '';
  renderSeg(); renderLib(); renderTaste(); renderPlan(); setStatus();
  S.queue.push(...selectedTracks().filter(t => t.status === 'queued'));
  runQueue();
  requestAnimationFrame(frame);
})();
Object.assign(window.__dj, { prepareNext, onNext, onPlay, onLike, addOnline, mixNow, styleSearch });
}
