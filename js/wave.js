// Desenho das waveforms (3 bandas), grade de batidas, pontos de mix, drops e efeitos agendados.
import { barTime } from './analyzer.js';

let colors = null, colorsAt = 0;
function css() {
  if (!colors || performance.now() - colorsAt > 1000) {
    // light-dark() não vale no canvas: resolve cada variável numa sonda invisível
    let probe = document.getElementById('cprobe');
    if (!probe) { probe = document.createElement('i'); probe.id = 'cprobe'; probe.style.display = 'none'; document.body.appendChild(probe); }
    const g = n => { probe.style.color = `var(${n})`; return getComputedStyle(probe).color; };
    colors = { well: g('--well'), ink: g('--ink'), mute: g('--mute'), a: g('--deckA'), b: g('--deckB'), hi: g('--hi'), mix: g('--mix') };
    colorsAt = performance.now();
  }
  return colors;
}

function fit(cv) {
  const dpr = Math.min(2, window.devicePixelRatio || 1), W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, W, H };
}

export function drawDeck(cv, d, info) {
  const { g, W, H } = fit(cv), C = css();
  g.fillStyle = C.well; g.fillRect(0, 0, W, H);
  const accent = d.name === 'A' ? C.a : C.b;
  if (!d.track || d.pos == null) {
    g.fillStyle = C.mute; g.font = '600 13px Archivo, system-ui, sans-serif'; g.textAlign = 'center';
    g.fillText(info.empty || 'Deck livre', W / 2, H / 2 + 4); return;
  }
  const a = d.track.analysis, wf = a.wf, span = W < 520 ? 7 : 11, pps = W / span, mid = W * 0.42, cy = H / 2;
  const pos = d.pos, X = t => mid + (t - pos) * pps;

  // região de mixagem planejada
  if (info.region) {
    const x0 = X(info.region[0]), x1 = X(info.region[1]);
    g.fillStyle = C.mix; g.globalAlpha = 0.16; g.fillRect(x0, 0, Math.max(3, x1 - x0), H); g.globalAlpha = 1;
    g.fillStyle = C.mix; g.fillRect(x0, 0, 2, H);
  }
  // efeitos agendados
  for (const f of d.fx || []) {
    const t0 = barTime(a, f.bar - f.len), t1 = barTime(a, f.type === 'verb' ? f.end : f.bar) + (f.len ? 0 : 0);
    const x0 = X(t0), x1 = X(Math.max(t1, t0 + 0.5));
    if (x1 < 0 || x0 > W) continue;
    g.fillStyle = C.hi; g.globalAlpha = 0.18; g.fillRect(x0, 0, x1 - x0, 14); g.globalAlpha = 1;
    g.fillStyle = C.ink; g.font = '600 10px Archivo, system-ui, sans-serif'; g.textAlign = 'left';
    g.fillText(f.type === 'riser' ? 'riser' : f.type === 'throw' ? 'echo throw' : 'reverb', Math.max(2, x0 + 3), 10);
  }
  // waveform: graves, médios, agudos
  const layers = [[wf.low, accent, 1], [wf.mid, C.ink, 0.62], [wf.high, C.b === accent ? C.a : C.b, 0.45]];
  for (const [arr, col, k] of layers) {
    g.fillStyle = col;
    for (let x = 0; x < W; x++) {
      const t = pos + (x - mid) / pps; if (t < 0 || t >= a.duration) continue;
      const v = arr[Math.floor(t * wf.fps)] / 255; if (!v) continue;
      const h = v * (H / 2 - 16) * k;
      g.globalAlpha = x < mid ? 0.4 : 0.95;
      g.fillRect(x, cy - h, 1, h * 2);
    }
  }
  g.globalAlpha = 1;
  // grade
  const bp = 60 / a.bpm, k0 = Math.ceil((pos - mid / pps - a.firstDownbeat) / bp), k1 = Math.floor((pos + (W - mid) / pps - a.firstDownbeat) / bp);
  for (let k = k0; k <= k1; k++) {
    const x = Math.round(X(a.firstDownbeat + k * bp)) + 0.5, down = ((k % 4) + 4) % 4 === 0;
    const bar = Math.floor(k / 4), phrase = down && ((bar - a.phraseOffset) % 8 + 8) % 8 === 0;
    g.strokeStyle = C.ink; g.globalAlpha = phrase ? 0.55 : down ? 0.28 : 0.12; g.lineWidth = phrase ? 2 : 1;
    g.beginPath(); g.moveTo(x, down ? 16 : H - 8); g.lineTo(x, H); g.stroke();
    if (phrase && bar >= 0) { g.globalAlpha = 0.7; g.fillStyle = C.ink; g.font = '600 10px Archivo, system-ui, sans-serif'; g.textAlign = 'left'; g.fillText(String(bar + 1), x + 3, H - 4); }
  }
  g.globalAlpha = 1;
  // drops
  for (const dr of a.drops) {
    const x = X(barTime(a, dr.bar)); if (x < -20 || x > W + 20) continue;
    g.fillStyle = C.hi; g.beginPath(); g.moveTo(x - 5, 16); g.lineTo(x + 5, 16); g.lineTo(x, 24); g.fill();
    g.font = '700 10px Archivo, system-ui, sans-serif'; g.textAlign = 'center'; g.fillText('drop', x, 34);
  }
  // cabeça de leitura
  g.fillStyle = C.ink; g.fillRect(Math.round(mid) - 1, 0, 2, H);
}

export function drawOverview(cv, d, info) {
  const { g, W, H } = fit(cv), C = css();
  g.fillStyle = C.well; g.fillRect(0, 0, W, H);
  if (!d.track) return;
  const a = d.track.analysis, n = a.E.length, bw = W / n, accent = d.name === 'A' ? C.a : C.b;
  const px = t => (t / a.duration) * W;
  for (let j = 0; j < n; j++) {
    const x = px(barTime(a, j)), h = Math.max(2, a.E[j] * (H - 4));
    g.fillStyle = a.L[j] > 0.35 ? accent : C.mute; g.globalAlpha = 0.85;
    g.fillRect(x, H - h, Math.max(1, bw - 1), h);
  }
  g.globalAlpha = 1;
  if (info.region) { g.fillStyle = C.mix; g.globalAlpha = 0.35; g.fillRect(px(info.region[0]), 0, Math.max(2, px(info.region[1]) - px(info.region[0])), H); g.globalAlpha = 1; }
  for (const dr of a.drops) { g.fillStyle = C.hi; g.fillRect(px(barTime(a, dr.bar)) - 1, 0, 2, 6); }
  if (info.loop) { g.fillStyle = '#49d17d'; g.globalAlpha = 0.5; g.fillRect(px(info.loop.s), 0, Math.max(2, px(info.loop.e) - px(info.loop.s)), H); g.globalAlpha = 1; }
  (info.cues || []).forEach((c, k) => { if (c == null) return; g.fillStyle = C.hi; g.fillRect(px(c) - 1, H - 9, 3, 9); g.font = '700 9px Archivo, sans-serif'; g.textAlign = 'left'; g.fillText(String(k + 1), px(c) + 3, H - 2); });
  if (d.pos != null) {
    const x = px(Math.max(0, d.pos));
    g.fillStyle = C.well; g.globalAlpha = 0.55; g.fillRect(0, 0, x, H); g.globalAlpha = 1;
    g.fillStyle = C.ink; g.fillRect(x - 1, 0, 2, H);
  }
}
