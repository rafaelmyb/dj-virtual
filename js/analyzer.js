// Análise profunda de cada faixa: bandas de energia, onsets, BPM, grade de batidas,
// downbeat, frases, tom/Camelot, intro/drops/breakdowns/outro e pontos de mix.
import { fft } from './fft.js';

export const SR = 16000, HOP = 160, FPS = SR / HOP; // 100 quadros/s
export const WF_FPS = 50;
const tick = () => new Promise(r => setTimeout(r, 0));
const clamp01 = x => Math.max(0, Math.min(1, x));

// ---------- grade (usada por todo o app) ----------
export const beatLen = a => 60 / a.bpm;
export const barLen = a => 240 / a.bpm;
export const barTime = (a, j) => a.firstDownbeat + j * barLen(a);
// correção fina da batida perto do compasso j (a grade global pode "andar" alguns ms em músicas tocadas por gente)
export const barPh = (a, j) => a.ph && a.ph.length ? (a.ph[Math.max(0, Math.min(a.ph.length - 1, Math.round(j)))] || 0) / 1000 : 0;
// Ajuste fino "de ouvido": compara os ataques reais das duas faixas no trecho em que vão tocar juntas e devolve
// quanto deslocar a faixa B (s) e quanto corrigir a velocidade dela para as batidas ficarem coladas até o fim.
export function fineSync(a, tA, rA, b, tB, rB, secs, maxLag = 0.06) {
  if (!a.on || !b.on || secs < 2) return { lag: 0, dr: 0, gain: 1 };
  const at = (arr, t) => { const x = t * FPS, i = Math.floor(x); if (i < 0 || i + 1 >= arr.length) return 0; const f = x - i; return arr[i] * (1 - f) + arr[i + 1] * f; };
  const n = Math.floor(secs * 100), xa = new Float32Array(n);
  for (let i = 0; i < n; i++) xa[i] = at(a.on, tA + rA * i / 100);
  const score = (lag, dr) => { let x = 0; for (let i = 0; i < n; i++) { const v = xa[i]; if (v > 8) x += v * at(b.on, tB + lag + (rB + dr) * i / 100); } return x; };
  const base = score(0, 0); let best = { lag: 0, dr: 0, s: base };
  for (const dr of secs >= 8 ? [0, -0.0012, 0.0012, -0.0025, 0.0025] : [0]) for (let k = -24; k <= 24; k++) {
    const lag = k * maxLag / 24, sc = score(lag, dr) * (1 - Math.abs(k) * 0.003 - Math.abs(dr) * 12);
    if (sc > best.s) best = { lag, dr, s: sc };
  }
  return best.s > base * 1.04 ? { lag: best.lag, dr: best.dr, gain: best.s / (base || 1) } : { lag: 0, dr: 0, gain: 1 };
}
export const barAt = (a, t) => Math.floor((t - a.firstDownbeat) / barLen(a) + 1e-6);

const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const majNum = pc => ((pc * 7) % 12 + 7) % 12 + 1;
export function camelot(pc, minor) {
  const n = minor ? majNum((pc + 3) % 12) : majNum(pc);
  return { num: n, code: n + (minor ? 'A' : 'B'), name: NOTE[pc] + (minor ? 'm' : '') };
}

function interp(a, x) {
  const i = Math.floor(x);
  if (i < 0 || i >= a.length - 1) return 0;
  return a[i] + (a[i + 1] - a[i]) * (x - i);
}

async function renderBands(buf) {
  const len = Math.max(1, Math.ceil(buf.duration * SR));
  const ctx = new OfflineAudioContext(4, len, SR);
  ctx.destination.channelInterpretation = 'discrete';
  const src = ctx.createBufferSource(); src.buffer = buf;
  const merger = ctx.createChannelMerger(4);
  const f = (type, fr, q = 0.707) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = fr; b.Q.value = q; return b; };
  src.connect(f('lowpass', 150)).connect(f('lowpass', 150)).connect(merger, 0, 0);
  src.connect(f('highpass', 300)).connect(f('lowpass', 3000)).connect(merger, 0, 1);
  src.connect(f('highpass', 4500)).connect(merger, 0, 2);
  src.connect(merger, 0, 3);
  merger.connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  return [0, 1, 2, 3].map(c => out.getChannelData(c));
}

function frameRms(x, nF) {
  const r = new Float32Array(nF);
  for (let i = 0; i < nF; i++) {
    let s = 0; const o = i * HOP;
    for (let k = 0; k < HOP; k++) { const v = x[o + k]; s += v * v; }
    r[i] = Math.sqrt(s / HOP);
  }
  return r;
}

function detrend(o, w) {
  const n = o.length, ps = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) ps[i + 1] = ps[i] + o[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - w), b = Math.min(n, i + w + 1);
    out[i] = Math.max(0, o[i] - (ps[b] - ps[a]) / (b - a));
  }
  return out;
}

const pct = (arr, p) => { const s = Array.from(arr).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };

// autocorrelação com atraso fracionário
function ac(o, lag, a0, a1) {
  let s = 0; const end = Math.min(a1, o.length - Math.ceil(lag) - 2);
  for (let t = a0; t < end; t++) s += o[t] * interp(o, t + lag);
  return end > a0 ? s / (end - a0) : 0;
}

function estimateTempo(o) {
  const n = o.length, span = Math.min(n, 120 * FPS);
  const a0 = Math.max(0, Math.floor((n - span) / 2)), a1 = a0 + span;
  let best = -1, bestB = 120;
  for (let b = 70; b <= 180; b += 0.5) {
    const p = 60 * FPS / b;
    const s = ac(o, p, a0, a1) + 0.5 * ac(o, 2 * p, a0, a1) + 0.25 * ac(o, 4 * p, a0, a1);
    const w = Math.exp(-0.5 * (Math.log2(b / 124) / 0.9) ** 2);
    if (s * w > best) { best = s * w; bestB = b; }
  }
  return bestB;
}

function gridScore(o, bpm) {
  const p = 60 * FPS / bpm, K = Math.floor((o.length - 2) / p);
  let best = -1, bestPh = 0;
  for (let ph = 0; ph < p; ph += 0.5) {
    let s = 0;
    for (let k = 0; k < K; k++) s += interp(o, ph + k * p);
    s /= Math.max(1, K);
    if (s > best) { best = s; bestPh = ph; }
  }
  return { s: best, ph: bestPh };
}

function fitGrid(o, bpm0) {
  let best = { s: -1 };
  const search = (lo, hi, step) => {
    for (let b = lo; b <= hi + 1e-9; b += step) {
      const g = gridScore(o, b);
      if (g.s > best.s) best = { s: g.s, ph: g.ph, bpm: b };
    }
  };
  search(bpm0 - 0.6, bpm0 + 0.6, 0.05);
  search(best.bpm - 0.05, best.bpm + 0.05, 0.005);
  const r = Math.round(best.bpm);
  if (Math.abs(best.bpm - r) < 0.06) {
    const g = gridScore(o, r);
    if (g.s >= best.s * 0.985) best = { s: g.s, ph: g.ph, bpm: r };
  }
  return best;
}

function detectKey(x) {
  const N = 8192, hop = 4096;
  const re = new Float32Array(N), im = new Float32Array(N), win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  const pcOf = new Int8Array(N / 2).fill(-1);
  for (let k = 1; k < N / 2; k++) {
    const f = k * SR / N; if (f < 60 || f > 2200) continue;
    const midi = 69 + 12 * Math.log2(f / 440), r = Math.round(midi);
    if (Math.abs(midi - r) <= 0.4) pcOf[k] = ((r % 12) + 12) % 12;
  }
  const frames = Math.floor((x.length - N) / hop);
  const step = Math.max(1, Math.floor(frames / 260));
  const chroma = new Float64Array(12);
  let cSum = 0, cW = 0;
  for (let fi = 0; fi < frames; fi += step) {
    const off = fi * hop;
    for (let i = 0; i < N; i++) { re[i] = x[off + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const fc = new Float64Array(12); let ms = 0, cs = 0;
    for (let k = 1; k < N / 2; k++) {
      const m = Math.hypot(re[k], im[k]);
      ms += m; cs += m * k * SR / N;
      if (pcOf[k] >= 0) fc[pcOf[k]] += k * SR / N < 260 ? 2.5 * m : m; // graves pesam mais (tônica)
    }
    const mx = Math.max(...fc);
    if (mx > 1e-3) for (let c = 0; c < 12; c++) chroma[c] += Math.sqrt(fc[c] / mx);
    if (ms > 1e-3) { cSum += cs; cW += ms; }
  }
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const corr = (prof, rot) => {
    let mx = 0, my = 0;
    for (let i = 0; i < 12; i++) { mx += chroma[i]; my += prof[i]; }
    mx /= 12; my /= 12;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < 12; i++) {
      const a = chroma[(i + rot) % 12] - mx, b = prof[i] - my;
      sxy += a * b; sxx += a * a; syy += b * b;
    }
    return sxy / Math.sqrt(sxx * syy || 1);
  };
  const scores = [];
  for (let r = 0; r < 12; r++) { scores.push({ pc: r, minor: false, c: corr(MAJ, r) }, { pc: r, minor: true, c: corr(MIN, r) }); }
  scores.sort((a, b) => b.c - a.c);
  return { ...scores[0], conf: clamp01((scores[0].c - scores[1].c) * 8 + (scores[0].c - 0.5)), centroid: cW ? cSum / cW : 1500 };
}

export async function analyze(buf, progress = () => {}) {
  const dur = buf.duration;
  progress(0.05, 'separando graves, médios e agudos');
  const bands = await renderBands(buf);
  await tick();
  const nF = Math.floor(bands[0].length / HOP);
  const rms = bands.map(b => frameRms(b, nF));
  progress(0.3, 'detectando ataques');

  const raw = new Float32Array(nF), lowOn = new Float32Array(nF);
  const W = [1, 0.75, 0.5];
  for (let b = 0; b < 3; b++) {
    const r = rms[b]; let prev = Math.log1p(1000 * r[0]);
    for (let i = 1; i < nF; i++) {
      const v = Math.log1p(1000 * r[i]), d = Math.max(0, v - prev);
      raw[i] += W[b] * d; if (b === 0) lowOn[i] = d; prev = v;
    }
  }
  const onset = detrend(raw, Math.round(FPS * 0.25));
  const lowOnD = detrend(lowOn, Math.round(FPS * 0.25));
  await tick();

  progress(0.45, 'calculando BPM');
  const bpm0 = estimateTempo(onset);
  await tick();
  progress(0.55, 'travando a grade de batidas');
  const phaseSig = new Float32Array(nF);
  for (let i = 0; i < nF; i++) phaseSig[i] = onset[i] + 1.5 * lowOnD[i];
  const grid = fitGrid(phaseSig, bpm0);
  const bpm = grid.bpm, period = 60 / bpm;
  let t0 = ((grid.ph / FPS) % period + period) % period;
  if (t0 > period - 0.04) t0 -= period; // batida colada no início da faixa
  const nBeats = Math.max(1, Math.floor((dur - t0) / period) + 1);
  await tick();

  // downbeat (primeiro tempo do compasso)
  const fAt = t => Math.min(nF - 1, Math.max(0, Math.round(t * FPS)));
  const meanR = (arr, a, b) => { let i0 = fAt(a), i1 = fAt(b); if (i1 <= i0) i1 = i0 + 1; let s = 0; for (let i = i0; i < i1 && i < nF; i++) s += arr[i]; return s / (i1 - i0); };
  const peakAt = (arr, t) => { const c = fAt(t); let m = 0; for (let i = c - 3; i <= c + 3; i++) if (i >= 0 && i < nF) m = Math.max(m, arr[i]); return m; };
  const bt = k => t0 + k * period;
  const s1 = [0, 0, 0, 0], s2 = [0, 0, 0, 0];
  for (let k = 0; k < nBeats; k++) {
    s1[k % 4] += peakAt(lowOnD, bt(k));
    if (k >= 4 && k + 4 < nBeats) {
      // contraste em 3 escalas (1, 2 e 4 tempos): mudanças de seção caem no tempo 1
      for (const w of [1, 2, 4]) for (const r of [rms[3], rms[0], rms[2]]) {
        const a = meanR(r, bt(k), bt(k + w)), b = meanR(r, bt(k - w), bt(k));
        s2[k % 4] += Math.abs(Math.log((a + 1e-4) / (b + 1e-4)));
      }
    }
  }
  const n1 = s1.reduce((a, b) => a + b, 0) || 1, n2 = s2.reduce((a, b) => a + b, 0) || 1;
  let m = 0, bestM = -1;
  for (let i = 0; i < 4; i++) { const sc = 0.35 * s1[i] / n1 + 0.65 * s2[i] / n2; if (sc > bestM) { bestM = sc; m = i; } }
  const firstDownbeat = bt(m);
  const bl = 4 * period;
  const J = Math.max(1, Math.floor((dur - firstDownbeat) / bl));

  progress(0.65, 'mapeando a estrutura');
  const E = [], L = [], H = [], O = [];
  for (let j = 0; j < J; j++) {
    const a = firstDownbeat + j * bl, b = a + bl;
    E.push(meanR(rms[3], a, b)); L.push(meanR(rms[0], a, b)); H.push(meanR(rms[2], a, b)); O.push(meanR(lowOnD, a, b));
  }
  const nz = arr => { const p = pct(arr, 0.95) || 1; return arr.map(v => +clamp01(v / p).toFixed(3)); };
  const En = nz(E), Ln = nz(L), Hn = nz(H), On = nz(O);

  // frases (8 compassos) alinhadas às mudanças de energia
  const nov = En.map((v, j) => j ? Math.abs(v - En[j - 1]) + Math.abs(Ln[j] - Ln[j - 1]) : 0);
  let phraseOffset = 0, bestP = -1;
  for (let o = 0; o < 8; o++) { let s = 0; for (let j = o; j < J; j += 8) s += nov[j]; if (s > bestP) { bestP = s; phraseOffset = o; } }
  const snapDown = j => j - ((j - phraseOffset) % 8 + 8) % 8;

  const beat = En.map((v, j) => Ln[j] > 0.35 && On[j] > 0.25);
  const firstBeatBar = beat.indexOf(true) < 0 ? 0 : beat.indexOf(true);
  let introEndBar = En.findIndex((v, j) => v > 0.6 && beat[j]);
  if (introEndBar < 0) introEndBar = firstBeatBar;
  const lastFull = En.length - 1 - [...En].reverse().findIndex((v, j) => v > 0.6 && beat[En.length - 1 - j]);
  const endBeatBar = beat.lastIndexOf(true) < 0 ? J - 1 : beat.lastIndexOf(true);
  const introHasBeat = beat.slice(0, 8).filter(Boolean).length >= 4;
  const mixInBar = introHasBeat ? 0 : Math.max(0, Math.min(snapDown(firstBeatBar + 7), introEndBar));
  let introBeatBars = 0;
  for (let j = mixInBar; j < J && beat[j]; j++) introBeatBars++;

  let mixOutBar = -1;
  for (let b = snapDown(endBeatBar); b > mixInBar + 16; b -= 8) {
    if (b + 16 <= endBeatBar + 1 && b >= lastFull - 8) { mixOutBar = b; break; }
  }
  if (mixOutBar < 0) for (let b = snapDown(endBeatBar); b > mixInBar + 8; b -= 8) { if (b + 16 <= endBeatBar + 1) { mixOutBar = b; break; } }
  const outroMixable = mixOutBar >= 0;
  if (!outroMixable) mixOutBar = Math.max(mixInBar + 4, J - 8);
  const outBars = Math.max(0, endBeatBar + 1 - mixOutBar);

  const drops = [];
  for (let j = 8; j < J - 4; j++) {
    if (((j - phraseOffset) % 4 + 4) % 4) continue;
    const after = (En[j] + En[j + 1] + En[j + 2] + En[j + 3]) / 4, before = (En[j - 1] + En[j - 2] + En[j - 3] + En[j - 4]) / 4;
    const la = (Ln[j] + Ln[j + 1] + Ln[j + 2] + Ln[j + 3]) / 4, lb = (Ln[j - 1] + Ln[j - 2] + Ln[j - 3] + Ln[j - 4]) / 4;
    const s = (after - before) + (la - lb);
    if (s > 0.45 && la > 0.6 && j < mixOutBar) drops.push({ bar: j, strength: +s.toFixed(2) });
  }
  const breakdowns = [];
  for (let j = introEndBar + 4; j < Math.min(J, mixOutBar); j++) {
    if (Ln[j] < 0.3 && Ln[j - 1] >= 0.3) {
      let e = j; while (e < J && Ln[e] < 0.3) e++;
      if (e - j >= 4) breakdowns.push({ start: j, end: e });
      j = e;
    }
  }

  // rastreador de batida: para cada compasso, quanto as batidas reais estão adiantadas/atrasadas em relação à grade (ms).
  // Caminho suave (Viterbi): segue a música quando ela "anda" sem pular atrás de ruído.
  const KP = 49, em = [];
  for (let j = 0; j < J; j++) {
    const base = firstDownbeat + j * bl, row = new Float32Array(KP); let mx = 1e-9, sum = 0;
    for (let k = 0; k < KP; k++) { const off = (k - 24) * 0.0025; let x = 0; for (let q = 0; q < 16; q++) x += interp(phaseSig, (base + q * period + off) * FPS); row[k] = x; sum += x; if (x > mx) mx = x; }
    em.push({ row, mx, mean: sum / KP });
  }
  const gm = pct(em.map(e => e.mx), 0.5) || 1;
  let pv = new Float32Array(KP); const back = [];
  for (let j = 0; j < J; j++) {
    const cur = new Float32Array(KP), bk = new Int8Array(KP), w = Math.min(1, em[j].mx / gm);
    for (let k = 0; k < KP; k++) {
      let bestV = -1e9, bi = k;
      for (let q = Math.max(0, k - 3); q <= Math.min(KP - 1, k + 3); q++) { const v = pv[q] - 0.06 * Math.abs(q - k); if (v > bestV) { bestV = v; bi = q; } }
      cur[k] = bestV + w * em[j].row[k] / em[j].mx - 0.002 * Math.abs(k - 24); bk[k] = bi;
    }
    back.push(bk); pv = cur;
  }
  let kk = 0; for (let i = 1; i < KP; i++) if (pv[i] > pv[kk]) kk = i;
  const ph = new Array(J), sharp = [];
  for (let j = J - 1; j >= 0; j--) { ph[j] = (kk - 24) * 2.5; sharp.push(em[j].row[kk] / (em[j].mean || 1)); kk = back[j][kk]; }
  // nitidez da grade: batida bem marcada dá > 2; abaixo de ~1,7 a grade não é confiável para sobrepor duas músicas
  const gridQ = +(pct(sharp, 0.3) || 0).toFixed(2);
  // envelope de ataques guardado (100 quadros/s): serve para o ajuste fino "de ouvido" na hora da mixagem
  const onP = pct(Array.from(phaseSig).filter((_, i) => i % 3 === 0), 0.995) || 1, on = new Uint8Array(nF);
  for (let i = 0; i < nF; i++) on[i] = Math.round(255 * clamp01(phaseSig[i] / onP));
  await tick();
  progress(0.8, 'identificando o tom');
  const key = detectKey(bands[3]);
  const cam = camelot(key.pc, key.minor);

  // timbre/energia global
  let full = 0, low = 0;
  for (let i = 0; i < nF; i++) { full += rms[3][i] ** 2; low += rms[0][i] ** 2; }
  const loudness = 20 * Math.log10(Math.sqrt(full / nF) + 1e-9);
  const bassiness = Math.sqrt(low / (full || 1));
  let mean = 0; for (let i = 0; i < nF; i++) mean += onset[i]; mean /= nF;
  let sd = 0; for (let i = 0; i < nF; i++) sd += (onset[i] - mean) ** 2; sd = Math.sqrt(sd / nF);
  let peaks = 0, last = -99;
  for (let i = 1; i < nF - 1; i++) if (onset[i] > mean + 1.5 * sd && onset[i] >= onset[i - 1] && onset[i] >= onset[i + 1] && i - last > 5) { peaks++; last = i; }
  const onsetRate = peaks / dur;
  const g = gridScore(phaseSig, bpm);
  let pm = 0; for (let i = 0; i < nF; i++) pm += phaseSig[i]; pm /= nF;
  const danceability = g.s / (pm || 1);
  const energy = clamp01(0.45 * clamp01((loudness + 28) / 20) + 0.35 * clamp01(onsetRate / 5) + 0.2 * clamp01((bpm - 70) / 110));

  // firmeza da grade: em janelas de 12 s, a fase global ainda é a melhor? (música ao vivo "anda")
  const pF = 60 * FPS / bpm, winF = Math.round(12 * FPS), ratios = [];
  for (let a0 = 0; a0 + winF < nF; a0 += winF) {
    const first = t0 * FPS + Math.ceil((a0 - t0 * FPS) / pF) * pF, K = Math.floor((winF - pF) / pF), sc = [];
    for (let j = 0; j < 16; j++) { let x = 0; for (let k = 0; k < K; k++) x += interp(phaseSig, first + j * pF / 16 + k * pF); sc.push(x / Math.max(1, K)); }
    const mx = Math.max(...sc);
    if (mx > pm * 0.8) ratios.push(Math.max(sc[0], sc[1], sc[15]) / mx);
  }
  const beatConf = ratios.length ? pct(ratios, 0.35) : 0;
  const steady = beatConf >= 0.72 && danceability >= 1.6 && ratios.length >= 3;
  // início e fim audíveis (corta silêncio)
  const thr = (pct(rms[3].filter((_, i) => i % 5 === 0), 0.9) || 0.01) * 0.06;
  let fs = 0, fe = nF - 1;
  while (fs < nF - 1 && rms[3][fs] < thr) fs++;
  while (fe > fs && rms[3][fe] < thr) fe--;
  const startTime = Math.max(0, fs / FPS - 0.05), endTime = Math.min(dur, (fe + 1) / FPS);

  progress(0.92, 'desenhando a forma de onda');
  const step = FPS / WF_FPS, nW = Math.floor(nF / step);
  const wf = [0, 1, 2].map(b => {
    const r = rms[b], p = pct(r.filter((_, i) => i % 7 === 0), 0.99) || 1, out = new Uint8Array(nW);
    for (let i = 0; i < nW; i++) { let mx = 0; for (let k = 0; k < step; k++) mx = Math.max(mx, r[i * step + k] || 0); out[i] = Math.round(255 * clamp01(mx / p)); }
    return out;
  });

  progress(1, 'pronto');
  return {
    v: 5, duration: dur, startTime: +startTime.toFixed(2), endTime: +endTime.toFixed(2), steady, beatConf: +beatConf.toFixed(2), bpm: +bpm.toFixed(3), t0, firstDownbeat, bars: J, phraseOffset,
    E: En, L: Ln, H: Hn, ph, gridQ, on,
    mixInBar, introEndBar, introHasBeat, introBeatBars, mixOutBar, outroMixable, outBars, endBeatBar,
    drops, breakdowns,
    keyPc: key.pc, minor: key.minor, keyConf: +key.conf.toFixed(2), keyName: cam.name, camelot: cam.code, camelotNum: cam.num,
    loudness: +loudness.toFixed(1), gainDb: +Math.max(-9, Math.min(6, -17 - loudness)).toFixed(1),
    energy: +energy.toFixed(3), brightness: Math.round(key.centroid), bassiness: +bassiness.toFixed(3),
    danceability: +danceability.toFixed(2), onsetRate: +onsetRate.toFixed(2),
    wf: { fps: WF_FPS, low: wf[0], mid: wf[1], high: wf[2] },
  };
}

export async function decodeFile(blob) {
  const ab = await blob.arrayBuffer();
  const ctx = new OfflineAudioContext(2, 44100, 44100);
  return await ctx.decodeAudioData(ab);
}
