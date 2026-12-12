// Cérebro do piloto automático: escolhe a transição como um DJ profissional e prepara os efeitos de cada faixa.
import { barTime, barLen, barPh } from './analyzer.js';

export const TRANSITIONS = {
  blend: 'Blend com troca de graves',
  filter: 'Varredura de filtro',
  echo: 'Echo out',
  wash: 'Reverb wash',
  brake: 'Freio de vinil',
  fade: 'Crossfade suave',
  cut: 'Corte seco no tempo 1',
  roll: 'Loop roll (repete e acelera)',
  gate: 'Picote acelerando',
  drop: 'Pausa dramática + entrada',
  riser: 'Subida de ruído + impacto',
  spin: 'Backspin (disco girando para trás)',
  stab: 'Chamada: a próxima avisa antes de entrar',
};
export const CUT_TYPES = ['cut', 'brake', 'echo', 'wash', 'fade', 'roll', 'gate', 'drop', 'riser', 'spin', 'stab'];

export function camelotScore(a, b) {
  const na = a.camelotNum, nb = b.camelotNum, la = a.minor, lb = b.minor;
  const d = Math.min((na - nb + 12) % 12, (nb - na + 12) % 12);
  let s;
  if (d === 0 && la === lb) s = 1;
  else if (d === 0) s = 0.85;          // relativa maior/menor
  else if (d === 1 && la === lb) s = 0.9;
  else if (d === 2 && la === lb) s = 0.55; // energy boost
  else if (d === 1) s = 0.5;
  else s = 0.15;
  const conf = Math.min(1, ((a.keyConf ?? 0.5) + (b.keyConf ?? 0.5)) / 2 + 0.3);
  return s * conf + 0.5 * (1 - conf);
}

export const tempoDiff = (a, b) => Math.abs(a.bpm / b.bpm - 1);
const snap8 = (a, j) => j - ((j - a.phraseOffset) % 8 + 8) % 8;

// Ponto de saída quando o DJ não toca a música inteira: fim de uma frase onde a energia cai (fim de refrão/drop).
function earlyOut(A, startBar, maxPlay) {
  const target = startBar + Math.round(maxPlay / barLen(A));
  if (target >= A.mixOutBar - 8) return null;
  let best = null, bs = -1;
  for (let b = snap8(A, target) ; b <= Math.min(target + 24, A.mixOutBar - 8); b += 8) {
    if (b < target - 4 || b < 1) continue;
    const fall = (A.E[b - 1] || 0) - (A.E[b] || 0), near = 1 - Math.abs(b - target) / 32;
    const sc = fall * 1.5 + near;
    if (sc > bs) { bs = sc; best = b; }
  }
  return best;
}

const mean = (arr, j, n) => { let x = 0, c = 0; for (let i = Math.max(0, j); i < j + n && i < arr.length; i++) { x += arr[i]; c++; } return c ? x / c : 0; };

// Ponto mais quente para ENTRAR: começo de refrão/drop com energia sustentada lá em cima (o mais cedo entre os melhores).
export function hotBar(B) {
  const hi = Math.min(B.mixOutBar - 24, Math.floor(B.bars * 0.62)), c = [];
  for (let j = Math.max(0, B.mixInBar); j <= hi; j++) {
    if (((j - B.phraseOffset) % 4 + 4) % 4) continue;
    const d = B.drops.find(x => x.bar === j);
    const sc = 0.55 * mean(B.E, j, 8) + 0.35 * mean(B.L, j, 8) + 0.3 * Math.max(0, mean(B.E, j, 4) - mean(B.E, j - 4, 4))
      + (d ? Math.min(0.2, 0.15 * d.strength) : 0) + (((j - B.phraseOffset) % 8 + 8) % 8 ? 0 : 0.04);
    c.push({ bar: j, sc });
  }
  if (!c.length) return null;
  const top = Math.max(...c.map(x => x.sc));
  return c.find(x => x.sc >= top - 0.07);
}
// Ponto para SAIR ainda no alto: logo antes de a energia cair por 8 compassos (verso calmo, breakdown longo, final).
export function hotOut(A, startBar, minPlay = 50) {
  const from = startBar + Math.max(16, Math.round(minPlay / barLen(A)));
  for (let b = snap4(A, from + 3); b < A.mixOutBar; b += 4) {
    if (mean(A.E, b, 8) < 0.5 && mean(A.E, b - 4, 4) >= 0.55) return b;
  }
  return null;
}
const snap4 = (a, j) => j - ((j - a.phraseOffset) % 4 + 4) % 4;
// o quanto a batida real "anda" em relação à grade num trecho (s)
function drift(a, j, n) {
  if (!a.ph) return 0; let lo = 1e9, hi = -1e9;
  for (let i = Math.max(0, j); i <= j + n && i < a.ph.length; i++) { lo = Math.min(lo, a.ph[i]); hi = Math.max(hi, a.ph[i]); }
  return hi >= lo ? (hi - lo) / 1000 : 0;
}

// opts: intensity, quick, pref (aprendido), force (tipo pedido), recent (últimos tipos), startBar, maxPlay (s), party (festa: sempre no alto)
export function planTransition(curr, next, opts = {}) {
  const A = curr.analysis, B = next.analysis;
  const intensity = opts.intensity ?? 1, quick = !!opts.quick, pref = opts.pref || {}, party = !!opts.party;
  // casa também metade/dobro do andamento (70 com 140)
  let mult = 1, diff = tempoDiff(A, B);
  for (const m of [2, 0.5]) { const d = Math.abs(A.bpm / (B.bpm * m) - 1); if (d < diff - 0.02) { diff = d; mult = m; } }
  const key = camelotScore(A, B);
  const steady = A.steady !== false && B.steady !== false;
  // ponte de andamento: até ~10% de diferença as duas se encontram no meio do caminho (a que sai acelera/freia um pouco)
  const bridge = steady && !quick && diff > 0.065 && diff <= 0.09;
  const syncable = steady && (diff <= 0.065 || bridge);
  const calm = !party && A.energy < 0.42 && B.energy < 0.42;
  const hot = party ? hotBar(B) : null;
  const c = [];
  // grade pouco nítida (bateria solta, ao vivo): não sobrepõe as duas, troca com corte/efeito
  const gq = Math.min(A.gridQ ?? 9, B.gridQ ?? 9);
  if (syncable && gq >= 1.7) {
    const longOk = A.outBars >= 32 && B.introBeatBars >= 16;
    let bars = quick ? 4 : key < 0.5 ? 8 : (longOk && intensity < 2 ? 32 : 16);
    if (!quick) bars = Math.min(bars, Math.max(8, A.outBars - (A.outBars % 4)));
    if (party || mult !== 1 || bridge) bars = Math.min(bars, 8);
    if (gq < 2) bars = Math.min(bars, 4);
    if (party && hot && !quick) { while (bars > 4 && hot.bar - bars / mult < 0) bars /= 2; }
    const ok = party || (A.outroMixable && B.introHasBeat);
    if (ok) c.push({ type: 'blend', bars, score: 0.6 + 0.4 * key - (party ? 0.12 : 0) });
    c.push({ type: 'filter', bars: quick ? 4 : 8, score: (ok ? 0.42 : 0.62) + 0.15 * key });
  }
  c.push({ type: 'echo', bars: 0, score: !steady ? 0.4 : syncable ? 0.3 : 0.7 });
  c.push({ type: 'wash', bars: 0, score: (B.energy < A.energy - 0.08 ? 0.66 : 0.25) + (syncable ? 0 : 0.1) + (!steady ? 0.15 : 0) });
  c.push({ type: 'fade', bars: 0, score: !steady ? 0.85 : calm ? 0.72 : party ? 0.05 : 0.2 });
  if (intensity >= 2 && steady) c.push({ type: 'brake', bars: 0, score: syncable ? 0.15 : 0.55 });
  if (steady && intensity >= 1) {
    // truques de festa: a que entra chega direto no ponto forte
    const b = (syncable ? 0.36 : 0.62) + (party ? 0.3 : 0) + (intensity >= 2 ? 0.08 : 0);
    c.push({ type: 'roll', bars: 0, score: b + 0.03 }, { type: 'riser', bars: 0, score: b + 0.02 }, { type: 'gate', bars: 0, score: b }, { type: 'drop', bars: 0, score: b - 0.02 },
      { type: 'stab', bars: 0, score: b + 0.01 }, { type: 'spin', bars: 0, score: b - 0.04 + (intensity >= 2 ? 0.05 : 0) });
    if (party) for (const o of c) if (o.type === 'echo') o.score += 0.25;
  }
  const recent = opts.recent || [];
  for (const o of c) {
    o.score += pref[o.type] || 0;
    // variedade: DJ bom não repete o mesmo truque três vezes seguidas
    if (recent.length >= 2 && recent.slice(-2).every(t => t === o.type) && o.type !== 'blend') o.score -= 0.25;
    if (recent.slice(-1)[0] === o.type && o.bars === 0) o.score -= party ? 0.3 : 0.1;
    if (party && o.bars === 0 && recent.slice(-3, -1).includes(o.type)) o.score -= 0.12;
  }
  c.sort((a, b) => b.score - a.score);
  let pick = c[0];
  if (opts.force) {
    pick = c.find(o => o.type === opts.force) || (CUT_TYPES.includes(opts.force) ? { type: opts.force, bars: 0 } : null)
      || { type: steady ? 'echo' : 'fade', bars: 0, fallback: true };
  }
  const isFade = pick.type === 'fade', cutType = pick.bars === 0;
  const fadeSec = isFade ? (quick ? 4 : calm ? 11 : party ? 5 : 8) : 0;

  // saída: outro da música, ou antes se o DJ estiver girando rápido
  let outBar = cutType ? Math.min(A.mixOutBar + (A.outBars >= 16 && !party ? 8 : 0), Math.max(A.mixOutBar, A.endBeatBar)) : A.mixOutBar;
  let early = false, keptHigh = false;
  if (!quick && opts.maxPlay && steady) {
    const eb = earlyOut(A, opts.startBar || 0, opts.maxPlay);
    if (eb != null) { outBar = eb; early = true; }
  }
  if (!quick && party) {
    // festa: nunca deixa a pista esfriar; a troca termina exatamente onde a energia cairia
    const fall = hotOut(A, opts.startBar || 0);
    if (fall != null) {
      const ob = Math.max((opts.startBar || 0) + 8, fall - pick.bars);
      if (ob < outBar) { outBar = ob; early = true; keptHigh = true; }
    }
  }
  // batida "andando" no trecho da mixagem: encurta a sobreposição para não embolar
  if (!cutType && !quick && pick.bars > 4) {
    const nb0 = Math.round(pick.bars / mult), dr = Math.max(drift(A, outBar, pick.bars), drift(B, Math.max(0, (hot ? hot.bar : B.mixInBar + nb0) - nb0), nb0));
    if (dr > 0.03 || Math.min(A.beatConf ?? 1, B.beatConf ?? 1) < 0.82) pick.bars = dr > 0.05 ? 4 : Math.min(pick.bars, 8);
  }
  // entrada casada por frase: o ponto forte da próxima (drop/refrão) cai exatamente no fim da transição
  let inBar = B.mixInBar, phraseMatched = false, hotIn = false;
  const nB = Math.round(pick.bars / mult);
  if (hot && !quick) { inBar = Math.max(0, hot.bar - nB); phraseMatched = hotIn = hot.bar - nB >= 0; }
  else if (hot && quick) { inBar = Math.max(0, hot.bar - nB); hotIn = true; }
  else if (quick) inBar = Math.max(B.mixInBar, B.introEndBar);
  else if (!cutType) {
    const main = B.drops.length ? B.drops[0].bar : B.introEndBar;
    if (main - nB >= B.mixInBar && main - nB <= B.mixInBar + 32) { inBar = main - nB; phraseMatched = main > 0; }
  }
  const endT = A.endTime ?? A.duration;
  return {
    type: pick.type, label: TRANSITIONS[pick.type], bars: pick.bars, outBar: quick ? null : outBar, inBar, quick, mult, party, hotIn, keptHigh,
    // com trava de tom a próxima absorve toda a diferença sem mudar de altura; sem ela, as duas dividem
    rateA: bridge && !cutType && !opts.keylock ? Math.max(0.97, Math.min(1.03, Math.sqrt(B.bpm * mult / A.bpm))) : 1, bridge: bridge && !cutType,
    outTime: isFade && !quick ? (early ? barTime(A, outBar) : Math.max(0, endT - fadeSec - 0.4)) : null,
    inTime: isFade ? (hot ? Math.max(B.startTime || 0, barTime(B, hot.bar) + barPh(B, hot.bar) - 0.35) : (B.startTime || 0)) : null, fadeSec,
    diff, key, syncable, steady, early, phraseMatched, fallback: !!pick.fallback,
    rateB: syncable && !cutType ? A.bpm / (B.bpm * mult) : 1,
    steps: describe(pick.type, pick.bars, intensity, fadeSec, phraseMatched || hotIn),
  };
}

function describe(type, n, intensity, fadeSec, pm) {
  const h = n / 2;
  switch (type) {
    case 'blend': return [
      [0, 'Entra com graves cortados e agudos baixos'],
      [Math.max(1, n / 4), 'Sobe o volume da próxima'],
      [h, 'Troca de graves no tempo 1'],
      [Math.max(h + 1, n - 4), 'Filtro passa-alta na que sai' + (intensity >= 2 ? ' + echo final' : '')],
      [n, 'Sai a anterior' + (pm ? ' e o ponto forte da próxima entra junto' : '')],
    ];
    case 'filter': return [[0, 'Entra filtrada (passa-baixa)'], [n - 2, 'Abre o filtro da que entra'], [n, 'Filtro fecha a que sai']];
    case 'echo': return [[-0.5, 'Eco sincronizado (3/4 de tempo)'], [0, 'Corta no tempo 1, eco continua']];
    case 'wash': return [[-2, 'Reverb + passa-alta crescendo'], [0, 'Corte seco, entra a próxima']];
    case 'brake': return [[-0.5, 'Freio de vinil'], [0, 'Entra a próxima no tempo 1']];
    case 'fade': return [[0, `Crossfade de ${fadeSec} s sem forçar a batida (andamento livre)`], [0, 'Grave da que sai é reduzido para não embolar']];
    case 'cut': return [[0, 'Corte seco: sai uma, entra a outra no tempo 1']];
    case 'roll': return [[-1, 'Repete o último tempo: 1/2, 1/4, 1/8…'], [0, 'Solta a próxima direto no ponto forte']];
    case 'gate': return [[-1, 'Picota o som cada vez mais rápido'], [0, 'Entra a próxima no tempo 1']];
    case 'drop': return [[-0.25, 'Corta tudo: um tempo só de eco'], [0, 'A próxima entra com tudo']];
    case 'spin': return [[-0.5, 'Backspin: o disco gira para trás'], [0, 'Entra a próxima no ponto forte']];
    case 'stab': return [[-0.5, 'A próxima dá três toques de aviso por cima'], [0, 'E entra inteira no tempo 1']];
    case 'riser': return [[-2, 'Subida de ruído + filtro abrindo'], [0, 'Impacto e entra a próxima no ponto forte']];
  }
  return [];
}

// Efeitos automáticos durante a faixa (risers antes de drops, echo throws, reverb em breakdowns).
export function planAutoFx(track, intensity) {
  const A = track.analysis, ev = [];
  if (!intensity || A.steady === false) return ev;
  const lo = A.mixInBar + 4, hi = A.mixOutBar - 2;
  const drops = A.drops.filter(d => d.bar - 4 >= lo && d.bar < hi);
  const chosen = intensity >= 2 ? drops : [...drops].sort((a, b) => b.strength - a.strength).slice(0, 2).sort((a, b) => a.bar - b.bar);
  for (const d of chosen) ev.push({ type: 'riser', bar: d.bar, len: 4, label: 'Riser + eco antes do drop' + (intensity >= 2 ? ' + corte de graves' : '') });
  if (intensity >= 2) {
    for (const b of A.breakdowns) {
      if (b.start - 1 < lo || b.start >= hi) continue;
      if (drops.some(d => b.start >= d.bar - 5 && b.start <= d.bar)) continue; // é um build, não breakdown
      ev.push({ type: 'throw', bar: b.start, len: 1, label: 'Echo throw na entrada do breakdown' });
      if (b.end - b.start >= 4) ev.push({ type: 'verb', bar: b.start, len: 0, end: Math.min(b.end, hi), label: 'Reverb no breakdown' });
    }
  }
  return ev.sort((a, b) => (a.bar - a.len) - (b.bar - b.len));
}
