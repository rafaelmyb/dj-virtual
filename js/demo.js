// Gera faixas eletrônicas de demonstração (BPM, tom e estrutura conhecidos) e as codifica em WAV.
const SR = 22050;

const DEMOS = [
  { title: 'Maré Alta', bpm: 124, root: 57, mood: 'minor' },   // A menor  (8A)
  { title: 'Concreto Azul', bpm: 126, root: 52, mood: 'minor' }, // E menor (9A)
  { title: 'Luz de Garagem', bpm: 125, root: 50, mood: 'minor' }, // D menor (7A)
  { title: 'Pista Quente', bpm: 140, root: 54, mood: 'minor' },  // F# menor (11A)
];

const mtof = m => 440 * Math.pow(2, (m - 69) / 12);

function wav(buf) {
  const d = buf.getChannelData(0), n = d.length, ab = new ArrayBuffer(44 + n * 2), v = new DataView(ab);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SR, true); v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, d[i])) * 32767, true);
  return new Blob([ab], { type: 'audio/wav' });
}

// Síntese direta em amostras (rápida): bumbo, chimbal, palma, baixo, acordes e riser.
function biquad(type, f, q) {
  const w = 2 * Math.PI * f / SR, a = Math.sin(w) / (2 * q), c = Math.cos(w);
  let b0, b1, b2;
  if (type === 'bp') { b0 = a; b1 = 0; b2 = -a; } else { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
  const a0 = 1 + a, a1 = -2 * c, a2 = 1 - a;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return x => { const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; };
}

async function renderDemo(spec) {
  const beat = 60 / spec.bpm, bar = 4 * beat;
  // estrutura: intro 8 | groove 8 | build 4 | drop 16 | break 8 | build 4 | drop 8 | outro 16
  const parts = [['intro', 8], ['groove', 8], ['build', 4], ['drop', 16], ['break', 8], ['build', 4], ['drop', 8], ['outro', 16]];
  const bars = parts.reduce((s, p) => s + p[1], 0);
  const N = Math.ceil((bars * bar + 1) * SR), out = new Float32Array(N);
  let seed = 12345 + spec.bpm;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1;

  const kick = t => {
    const s0 = Math.round(t * SR), L = Math.round(0.38 * SR); let ph = 0;
    for (let i = 0; i < L && s0 + i < N; i++) {
      const tau = i / SR, f = 45 + 115 * Math.exp(-tau / 0.03);
      ph += 2 * Math.PI * f / SR; out[s0 + i] += 0.9 * Math.sin(ph) * Math.exp(-tau / 0.11);
    }
  };
  const noise = (t, len, type, f, vol, q = 1) => {
    const s0 = Math.round(t * SR), L = Math.round(len * SR), flt = biquad(type, f, q);
    for (let i = 0; i < L && s0 + i < N; i++) out[s0 + i] += vol * flt(rnd()) * Math.exp(-5 * i / L);
  };
  const tone = (t, len, midi, vol, cutoff) => {
    const s0 = Math.round(t * SR), L = Math.round(len * SR), f = mtof(midi);
    const k = 1 - Math.exp(-2 * Math.PI * cutoff / SR); let y = 0, ph = Math.random();
    for (let i = 0; i < L && s0 + i < N; i++) {
      ph += f / SR; if (ph >= 1) ph -= 1;
      y += k * ((2 * ph - 1) - y);
      const env = Math.min(1, i / (0.01 * SR)) * Math.min(1, (L - i) / (0.3 * L));
      out[s0 + i] += vol * y * env;
    }
  };
  // i – VI – III – VII
  const prog = [[0, 3, 7], [-4, 0, 3], [3, 7, 10], [-2, 2, 5]];
  let b0 = 0;
  for (const [kind, n] of parts) {
    for (let j = 0; j < n; j++) {
      const bt = (b0 + j) * bar, chord = prog[Math.floor((b0 + j) / 2) % 4];
      const hasKick = kind !== 'break' && kind !== 'build';
      for (let k = 0; k < 4; k++) {
        const t = bt + k * beat;
        if (hasKick) kick(t);
        if (kind !== 'break') noise(t + beat / 2, 0.05, 'hp', 7000, kind === 'intro' || kind === 'outro' ? 0.12 : 0.18, 0.7);
        if (kind === 'drop' && (k === 1 || k === 3)) noise(t, 0.16, 'bp', 1800, 0.5, 0.8);
        if (kind === 'drop' || kind === 'groove') tone(t + beat / 2, beat / 2 * 0.9, spec.root - 24 + chord[0], 0.35, 380);
      }
      if (kind === 'build') {
        const pr = (j + 1) / n;
        for (let s = 0; s < 16; s++) noise(bt + s * beat / 4, 0.08, 'bp', 1500 + 3000 * pr, 0.15 + 0.3 * pr, 1);
      }
      if (kind === 'drop' || kind === 'break' || kind === 'groove') {
        const brk = kind === 'break';
        const times = brk ? [0] : [beat * 0.5, beat * 1.5, beat * 2.5, beat * 3.5];
        for (const dt of times) for (const iv of chord) tone(bt + dt, brk ? bar : beat * 0.4, spec.root + iv, brk ? 0.09 : 0.08, brk ? 1200 : 2400);
      }
    }
    b0 += n;
  }
  for (let i = 0; i < N; i++) out[i] = Math.tanh(out[i] * 0.8) * 0.85;
  return { getChannelData: () => out };
}

export async function makeDemos(onProgress = () => {}) {
  const files = [];
  for (let i = 0; i < DEMOS.length; i++) {
    onProgress(i / DEMOS.length, DEMOS[i].title);
    const buf = await renderDemo(DEMOS[i]);
    const f = new File([wav(buf)], `Gerador Demo - ${DEMOS[i].title}.wav`, { type: 'audio/wav', lastModified: 1700000000000 + i });
    f.demoSpec = DEMOS[i];
    files.push(f);
  }
  onProgress(1, '');
  return files;
}
