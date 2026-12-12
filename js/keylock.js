// Trava de tom (key lock): muda o andamento sem mudar a altura.
// Estratégia: o trecho que vai tocar com a velocidade alterada é regravado com a altura compensada (WSOLA + reamostragem).
// Assim o motor continua tocando na velocidade `rate`, mas o ouvido escuta o tom original.

// chans: Float32Array[] (mesmo tamanho), sr: taxa de amostragem, rate: velocidade em que o trecho será tocado.
// Devolve canais do MESMO tamanho com a altura multiplicada por 1/rate.
export function pitchShift(chans, sr, rate) {
  const n = chans[0].length, alpha = 1 / rate; // fator de esticamento
  const W = 2048, Hs = 512, Ha = Hs / alpha, tol = Math.round(sr * 0.008), C = 768, D = 4;
  const outLen = Math.ceil(n * alpha) + W;
  const mono = chans.length === 1 ? chans[0] : (() => { const m = new Float32Array(n); for (const c of chans) for (let i = 0; i < n; i++) m[i] += c[i]; return m; })();
  const win = new Float32Array(W); for (let i = 0; i < W; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / W);
  const outs = chans.map(() => new Float32Array(outLen)), norm = new Float32Array(outLen);
  let prev = 0; // posição de entrada do quadro anterior
  const frames = Math.floor((outLen - W) / Hs);
  for (let k = 0; k < frames; k++) {
    const ideal = Math.round(k * Ha); let pos = ideal;
    if (k > 0) {
      // procura perto do ponto ideal o trecho que melhor continua o quadro anterior (evita "fantasma" e mantém os ataques)
      const nat = prev + Hs; let best, bd = 0;
      const lo = Math.max(-tol, -ideal), hi = Math.min(tol, n - W - ideal);
      const corr = d => { let s = 0; const a = ideal + d; for (let i = 0; i < C; i += D) s += (mono[a + i] || 0) * (mono[nat + i] || 0); return s; };
      best = lo <= 0 && hi >= 0 ? corr(0) : -Infinity; const eps = Math.abs(best) * 0.02 + 1e-6; // na dúvida, fica no ponto ideal (não atrasa os ataques)
      for (let d = lo; d <= hi; d += 6) { const s = corr(d); if (s > best + eps) { best = s; bd = d; } }
      for (let d = Math.max(lo, bd - 5); d <= Math.min(hi, bd + 5); d++) { const s = corr(d); if (s > best) { best = s; bd = d; } }
      if (hi >= lo) pos = ideal + bd;
    }
    if (pos < 0) pos = 0; if (pos + W > n) pos = Math.max(0, n - W);
    const o = k * Hs;
    for (let c = 0; c < chans.length; c++) { const x = chans[c], y = outs[c]; for (let i = 0; i < W; i++) y[o + i] += x[pos + i] * win[i]; }
    for (let i = 0; i < W; i++) norm[o + i] += win[i];
    prev = pos;
  }
  // reamostra de volta para o tamanho original (é isso que desloca a altura)
  return outs.map(y => {
    const r = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = i * alpha, j = Math.floor(x), f = x - j;
      const a = y[j] / (norm[j] || 1), b = (y[j + 1] || 0) / (norm[j + 1] || 1);
      r[i] = a + (b - a) * f;
    }
    return r;
  });
}

// Recorta [t0, t1] de um AudioBuffer e devolve um novo AudioBuffer com a altura compensada para tocar em `rate`.
export function lockedRegion(ctx, buffer, t0, t1, rate) {
  const sr = buffer.sampleRate, i0 = Math.max(0, Math.floor(t0 * sr)), i1 = Math.min(buffer.length, Math.ceil(t1 * sr));
  if (i1 - i0 < 8192) return null;
  const chans = []; for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c).subarray(i0, i1));
  const out = pitchShift(chans, sr, rate), b = ctx.createBuffer(out.length, i1 - i0, sr);
  out.forEach((d, c) => b.copyToChannel(d, c));
  return { buffer: b, t0: i0 / sr, t1: i1 / sr };
}
