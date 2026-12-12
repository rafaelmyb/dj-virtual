// Modelo de gosto: aprende com curtidas, rejeições, músicas pulsadas e ouvidas até o fim,
// pesa quais características importam para você e escolhe a próxima música.
import { camelotScore, tempoDiff } from './planner.js';
import { styleKey } from './style-policy.js';

const clamp01 = x => Math.max(0, Math.min(1, x));
export const FEATURES = [
  ['bpm', 'Andamento (BPM)'], ['energy', 'Energia'], ['bright', 'Brilho/agudos'], ['bass', 'Peso do grave'],
  ['dance', 'Groove marcado'], ['density', 'Densidade rítmica'], ['loud', 'Volume/pressão'],
  ['keyX', 'Tom (roda)'], ['keyY', 'Tom (roda)'], ['minor', 'Menor × maior'],
];

export function featVec(a) {
  const ang = ((a.camelotNum - 1) / 12) * 2 * Math.PI;
  return [
    clamp01((a.bpm - 60) / 120), a.energy, clamp01((a.brightness - 400) / 3600), clamp01(a.bassiness),
    clamp01((a.danceability - 1) / 6), clamp01(a.onsetRate / 8), clamp01((a.loudness + 30) / 25),
    0.5 + 0.5 * Math.cos(ang), 0.5 + 0.5 * Math.sin(ang), a.minor ? 1 : 0,
  ];
}

const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

export class Taste {
  constructor(state) {
    this.s = Object.assign({ likes: {}, dislikes: {}, plays: {}, artists: {}, trans: {}, refs: '', history: [], styles: {} }, state || {});
  }
  toJSON() { return this.s; }
  likeCount() { return Object.values(this.s.likes).reduce((a, b) => a + b, 0); }

  // estilos pedidos ficam gravados e ganham/perdem pontos conforme você curte ou pula
  style(name) { const k = norm(name); return k ? (this.s.styles[k] ||= { name: name.trim(), n: 0, score: 0, active: false, last: 0 }) : null; }
  bumpStyle(name, d) { const st = name && this.s.styles[norm(name)]; if (st) st.score = Math.max(-2, Math.min(5, st.score + d)); }
  activeStyles() { return Object.values(this.s.styles).filter(x => x.active).map(x => norm(x.name)); }
  topStyles(n = 3) { return Object.values(this.s.styles).filter(x => x.score > -0.5).sort((a, b) => (b.active - a.active) || (b.score - a.score) || (b.last - a.last)).slice(0, n).map(x => x.name); }

  like(t) {
    this.bumpStyle(t.style, 0.5);
    this.s.likes[t.id] = (this.s.likes[t.id] || 0) + 1;
    delete this.s.dislikes[t.id];
    this.bumpArtist(t.artist, 0.35);
  }
  dislike(t) {
    this.bumpStyle(t.style, -0.4);
    this.s.dislikes[t.id] = (this.s.dislikes[t.id] || 0) + 1;
    delete this.s.likes[t.id];
    this.bumpArtist(t.artist, -0.3);
  }
  bumpArtist(name, d) {
    const k = norm(name); if (!k || k === 'artista desconhecido') return;
    this.s.artists[k] = Math.max(-1.5, Math.min(2, (this.s.artists[k] || 0) + d));
  }
  // fraction = quanto da música tocou; skipped = usuário apertou "próxima"
  recordPlay(t, fraction, skipped) {
    const p = this.s.plays[t.id] || (this.s.plays[t.id] = { n: 0, done: 0, skip: 0, last: 0 });
    p.n++; p.last = Date.now();
    if (skipped && fraction < 0.5) { p.skip++; this.bumpArtist(t.artist, -0.08); this.bumpStyle(t.style, -0.1); } else if (fraction > 0.75) { p.done++; this.bumpArtist(t.artist, 0.04); this.bumpStyle(t.style, 0.08); }
    this.s.history.push(t.id); if (this.s.history.length > 60) this.s.history.shift();
  }
  // pular logo depois de uma transição = a transição não agradou
  transitionFeedback(type, good) {
    this.s.trans[type] = Math.max(-0.3, Math.min(0.2, (this.s.trans[type] || 0) + (good ? 0.01 : -0.06)));
  }

  refArtists() {
    return this.s.refs.split(/\n+/).map(l => norm(l.split(/\s[-–—]\s/)[0])).filter(x => x.length > 1);
  }

  // perfil: média ponderada das curtidas e das rejeições + pesos por característica
  profile(tracks) {
    const pos = [], neg = [];
    for (const t of tracks) {
      if (!t.analysis) continue;
      const v = featVec(t.analysis), p = this.s.plays[t.id];
      if (this.s.likes[t.id]) pos.push([v, 1 + 0.5 * (this.s.likes[t.id] - 1)]);
      else if (p && p.done > p.skip) pos.push([v, 0.25 * Math.min(3, p.done - p.skip)]);
      if (this.s.dislikes[t.id]) neg.push([v, 1]);
      else if (p && p.skip > p.done) neg.push([v, 0.3 * Math.min(3, p.skip - p.done)]);
    }
    const mean = arr => {
      if (!arr.length) return null;
      const m = new Array(FEATURES.length).fill(0); let w = 0;
      for (const [v, k] of arr) { v.forEach((x, i) => m[i] += x * k); w += k; }
      return m.map(x => x / w);
    };
    const mp = mean(pos), mn = mean(neg);
    let weights = new Array(FEATURES.length).fill(1);
    if (pos.length >= 3) {
      weights = mp.map((m, i) => { let v = 0, w = 0; for (const [x, k] of pos) { v += k * (x[i] - m) ** 2; w += k; } return 1 / (v / w + 0.012); });
      const avg = weights.reduce((a, b) => a + b, 0) / weights.length;
      weights = weights.map(w => w / avg);
    }
    return { pos: mp, neg: mn, weights, nPos: pos.length, nNeg: neg.length };
  }

  sim(v, m, w) {
    let d = 0, ws = 0;
    for (let i = 0; i < v.length; i++) { d += w[i] * (v[i] - m[i]) ** 2; ws += w[i]; }
    return Math.exp(-(d / ws) / 0.02);
  }

  tasteScore(t, prof) {
    const v = featVec(t.analysis);
    let s = 0;
    const why = [];
    if (prof.pos) { const x = this.sim(v, prof.pos, prof.weights); s += x; if (x > 0.55) why.push(`parecida com o que você curte (${Math.round(x * 100)}%)`); }
    if (prof.neg) s -= 0.7 * this.sim(v, prof.neg, prof.weights);
    const a = norm(t.artist), as = this.s.artists[a] || 0;
    s += 0.25 * Math.max(-1, Math.min(1, as));
    if (as > 0.3) why.push(`você curte ${t.artist}`);
    if (a && this.refArtists().some(r => a.includes(r) || r.includes(a))) { s += 0.35; why.push('está nas suas referências do YouTube Music'); }
    if (this.s.likes[t.id]) { s += 0.3; why.push('você curtiu essa'); }
    if (this.s.dislikes[t.id]) s -= 3;
    const p = this.s.plays[t.id];
    if (p) s += 0.05 * Math.min(4, p.done) - 0.15 * Math.min(4, p.skip);
    return { s, why };
  }

  // escolhe a próxima: gosto + mixabilidade (BPM/tom) + fluxo de energia + novidade + exploração
  pickNext(curr, tracks, extra = {}) {
    const prof = this.profile(tracks);
    const learned = this.likeCount() + prof.nPos * 0.3;
    const wTaste = learned ? Math.min(0.6, 0.25 + 0.05 * learned) : 0.08;
    const hist = this.s.history;
    const cands = [], act = this.activeStyles(), tgt = extra.targetEnergy;
    for (const t of tracks) {
      if (!t.analysis || (curr && t.id === curr.id) || (extra.exclude || []).includes(t.id)) continue;
      if (act.length && !act.includes(styleKey(t.style))) continue;
      const ts = this.tasteScore(t, prof);
      const why = [...ts.why];
      let mix = 0.5, flow = 0.5;
      if (curr) {
        const A = curr.analysis, B = t.analysis, td = tempoDiff(A, B), k = camelotScore(A, B);
        const st = td <= 0.03 ? 1 : td <= 0.065 ? 0.75 : td <= 0.1 ? 0.35 : 0.1;
        mix = 0.55 * st + 0.45 * k;
        if (td <= 0.065) why.push(`BPM ${A.bpm.toFixed(1)} → ${B.bpm.toFixed(1)} (${td < 0.001 ? 'igual' : (B.bpm > A.bpm ? '+' : '−') + (td * 100).toFixed(1) + '%'})`);
        if (k >= 0.8) why.push(`tom ${A.camelot} → ${B.camelot} combina`);
        const dE = B.energy - A.energy;
        flow = 1 - Math.min(1, Math.abs(dE - 0.03) * 3);
        // curva do set: o DJ conduz a energia em ondas (sobe, segura o pico, respira)
        if (tgt != null) flow = 0.45 * flow + 0.55 * (1 - Math.min(1, Math.abs(B.energy - tgt) * 3.2));
        if (B.steady === false && A.steady !== false && A.energy > 0.55) mix -= 0.15; // não derruba a pista com andamento solto
      }
      let bonus = 0;
      if (curr && norm(t.artist) === norm(curr.artist) && norm(t.artist) !== 'artista desconhecido') bonus -= 0.12; // evita o mesmo artista em seguida
      if (act.length) { if (t.style && act.includes(norm(t.style))) { bonus += 0.3; why.unshift(`estilo ${t.style}`); } else bonus -= 0.12; }
      else if (t.style && this.s.styles[norm(t.style)]) bonus += 0.04 * Math.max(-2, Math.min(3, this.s.styles[norm(t.style)].score));
      const ago = hist.length - 1 - hist.lastIndexOf(t.id);
      const nov = hist.lastIndexOf(t.id) < 0 ? 0 : ago < 4 ? 1.2 : ago < 12 ? 0.4 : 0.1;
      const score = wTaste * ts.s + (1 - wTaste) * (0.65 * mix + 0.35 * flow) - nov + bonus;
      cands.push({ t, score, why: why.slice(0, 3), mix });
    }
    if (!cands.length) return null;
    cands.sort((a, b) => b.score - a.score);
    // exploração: no começo arrisca mais, conforme aprende fica mais certeiro
    const temp = 0.03 + 0.12 / (1 + learned / 4);
    const top = cands.slice(0, 6), mx = top[0].score;
    const ws = top.map(c => Math.exp((c.score - mx) / temp)), tot = ws.reduce((a, b) => a + b, 0);
    let r = Math.random() * tot, i = 0;
    while (i < top.length - 1 && (r -= ws[i]) > 0) i++;
    return { ...top[i], ranked: cands, explored: i > 0 };
  }
}
