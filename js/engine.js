// Motor de áudio: 2 decks (EQ, filtros, eco sincronizado, reverb), beatmatch com precisão de amostra,
// transições automáticas agendadas no relógio do AudioContext e efeitos automáticos por faixa.
import { barTime, barLen, barPh, fineSync } from './analyzer.js';
import { planAutoFx } from './planner.js';
import { lockedRegion } from './keylock.js';

const KILL = -26;
// tempos de preparação antes do corte, por tipo de transição
const PRE = { roll: 4.3, gate: 4.3, riser: 8.3, drop: 2.3 };
const dbToGain = db => Math.pow(10, db / 20);

function hold(p, t) {
  if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t);
  else { const v = p.value; p.cancelScheduledValues(t); p.setValueAtTime(v, t); }
}

function makeImpulse(c, sec) {
  const n = Math.floor(c.sampleRate * sec), b = c.createBuffer(2, n, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.6);
  }
  return b;
}

class Deck {
  constructor(c, out, revIn, name) {
    this.c = c; this.name = name;
    const biq = (type, f, q = 0.7) => { const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
    this.trim = c.createGain();
    this.low = biq('lowshelf', 180); this.mid = biq('peaking', 1000, 0.8); this.high = biq('highshelf', 5500);
    this.hp = biq('highpass', 20, 0.9); this.lp = biq('lowpass', 20000, 0.9);
    this.fader = c.createGain();
    this.echoSend = c.createGain(); this.echoSend.gain.value = 0;
    this.delay = c.createDelay(4); this.fb = c.createGain(); this.fb.gain.value = 0.5;
    this.echoTone = biq('highpass', 350); this.echoOut = c.createGain(); this.echoOut.gain.value = 0.75;
    this.revSend = c.createGain(); this.revSend.gain.value = 0;
    this.meter = c.createAnalyser(); this.meter.fftSize = 256;
    // canal do mixer (controles manuais): EQ de 3 bandas, filtro de um botão, fader e crossfader
    this.uLow = biq('lowshelf', 180); this.uMid = biq('peaking', 1000, 0.8); this.uHigh = biq('highshelf', 5500);
    this.uHP = biq('highpass', 20, 0.9); this.uLP = biq('lowpass', 20000, 0.9);
    this.uVol = c.createGain(); this.xf = c.createGain();
    this.trim.connect(this.low).connect(this.mid).connect(this.high).connect(this.hp).connect(this.lp).connect(this.fader)
      .connect(this.uLow).connect(this.uMid).connect(this.uHigh).connect(this.uHP).connect(this.uLP).connect(this.uVol).connect(this.xf).connect(out);
    this.xf.connect(this.meter);
    this.loop = null; this.cueJump = 0;
    this.lp.connect(this.echoSend).connect(this.delay).connect(this.fb).connect(this.delay);
    this.delay.connect(this.echoTone).connect(this.echoOut).connect(out);
    this.lp.connect(this.revSend).connect(revIn);
    this.src = null; this.track = null; this.segs = []; this.offset = 0; this.fx = []; this.stopAt = Infinity;
  }
  params() {
    return [[this.low.gain, 0], [this.mid.gain, 0], [this.high.gain, 0], [this.hp.frequency, 20], [this.lp.frequency, 20000],
      [this.fader.gain, 1], [this.echoSend.gain, 0], [this.revSend.gain, 0], [this.delay.delayTime, 0.3], [this.fb.gain, 0.5]];
  }
  setEq(band, db) { ({ low: this.uLow, mid: this.uMid, high: this.uHigh })[band].gain.setTargetAtTime(db, this.c.currentTime, 0.02); }
  // v de -1 (passa-baixa fechado) a +1 (passa-alta fechado); 0 = aberto
  setFilter(v) {
    const t = this.c.currentTime;
    this.uLP.frequency.setTargetAtTime(v < 0 ? 20000 * Math.pow(0.008, -v) : 20000, t, 0.03);
    this.uHP.frequency.setTargetAtTime(v > 0 ? 20 * Math.pow(250, v) : 20, t, 0.03);
    const q = 0.9 + Math.abs(v) * 3; this.uLP.Q.setTargetAtTime(q, t, 0.03); this.uHP.Q.setTargetAtTime(q, t, 0.03);
  }
  setVol(v) { this.uVol.gain.setTargetAtTime(v, this.c.currentTime, 0.02); }
  // loop de N tempos alinhado à grade (usa o loop nativo da fonte: sem falhas)
  loopOn(beats) {
    if (!this.src || !this.track) return false;
    const a = this.track.analysis, now = this.c.currentTime, bl = 60 / a.bpm * beats;
    if (this.loop) this.loopOff();
    const p = this.pos(now), s = a.firstDownbeat + Math.floor((p - a.firstDownbeat) / bl + 1e-6) * bl;
    if (s < 0 || s + bl > a.duration) return false;
    this.rebase(now, p);
    this.src.loopStart = s; this.src.loopEnd = s + bl; this.src.loop = true;
    this.loop = { s, e: s + bl, beats };
    return true;
  }
  loopOff() {
    if (!this.loop || !this.src) { this.loop = null; return; }
    const now = this.c.currentTime, p = this.pos(now);
    this.src.loop = false; this.loop = null;
    this.rebase(now, p);
  }
  rebase(now, p) {
    const r = this.rateAt(now);
    this.segs = [{ t: now, r }, ...this.segs.filter(g => g.t > now)]; this.offset = p;
  }
  // salta para uma posição (hot cue / clique na visão geral) no instante T
  jump(T, p, onended) {
    if (!this.src || !this.buffer) return;
    const r = this.rateAt(T), old = this.src;
    old.onended = null; try { old.stop(T); } catch { }
    const s = this.c.createBufferSource(); s.buffer = this.buffer; s.playbackRate.value = r; s.connect(this.trim);
    s.start(T, Math.max(0, p));
    const later = this.segs.filter(g => g.t > T);
    this.src = s; this.loop = null; this.offset = p; this.segs = [{ t: T, r }, ...later]; this.kl = null;
    if (later.length) { s.playbackRate.setValueAtTime(r, T); for (const g of later) s.playbackRate.linearRampToValueAtTime(g.r, g.t); }
    this.fx.forEach(f => { f.done = true; });
    this.stopAt = Infinity;
  }
  // fim da trava de tom: no instante T (um tempo 1) volta para o áudio original, já na velocidade r
  swapTo(T, p, r) {
    if (!this.src || !this.buffer) return;
    const old = this.src, r0 = this.rateAt(T); old.onended = null; try { old.stop(T); } catch { }
    const s = this.c.createBufferSource(); s.buffer = this.buffer; s.playbackRate.value = r; s.connect(this.trim); s.start(T, Math.max(0, p));
    this.segs = this.segs.filter(g => g.t < T - 0.002); this.segs.push({ t: T - 0.002, r: r0 }, { t: T, r });
    this.src = s; this.kl = null; this.stopAt = Infinity;
  }
  reset(t) { for (const [p, v] of this.params()) { p.cancelScheduledValues(0); p.setValueAtTime(v, t); } }
  holdAll(t) { for (const [p] of this.params()) hold(p, t); }
  settle(t) { for (const [p, v] of this.params()) { hold(p, t); p.linearRampToValueAtTime(v, t + 0.06); } }
  load(track, buffer) {
    this.unload();
    this.track = track; this.buffer = buffer; this.bridged = 0;
    this.trim.gain.cancelScheduledValues(0); this.trim.gain.value = dbToGain(track.analysis.gainDb || 0);
  }
  unload() {
    if (this.src) { try { this.src.onended = null; this.src.stop(); } catch { } this.src.disconnect(); }
    this.src = null; this.track = null; this.buffer = null; this.kl = null; this.segs = []; this.fx = []; this.stopAt = Infinity; this.loop = null;
  }
  // region (opcional): trecho com a altura compensada (trava de tom) que cobre [region.t0, region.t1] da faixa
  start(when, offset, rate, intensity, region) {
    const s = this.c.createBufferSource();
    s.buffer = region ? region.buffer : this.buffer;
    s.playbackRate.value = rate;
    s.connect(this.trim);
    s.start(when, Math.max(0, offset - (region ? region.t0 : 0)));
    this.kl = region || null;
    this.src = s; this.offset = offset; this.segs = [{ t: when, r: rate }]; this.stopAt = Infinity; this.loop = null; this.safety = false;
    this.fx = planAutoFx(this.track, intensity).map(e => ({ ...e }));
    return s;
  }
  rateAt(t) {
    const g = this.segs; if (!g.length) return 1;
    if (t <= g[0].t) return g[0].r;
    for (let i = 0; i < g.length - 1; i++) if (t < g[i + 1].t) return g[i].r + (g[i + 1].r - g[i].r) * (t - g[i].t) / (g[i + 1].t - g[i].t);
    return g[g.length - 1].r;
  }
  rampRate(t0, t1, r1) {
    if (!this.src) return;
    const r0 = this.rateAt(t0), pr = this.src.playbackRate;
    this.segs = this.segs.filter(s => s.t < t0);
    this.segs.push({ t: t0, r: r0 }, { t: t1, r: r1 });
    hold(pr, t0); pr.setValueAtTime(r0, t0); pr.linearRampToValueAtTime(r1, t1);
  }
  cutRateFuture(t) {
    if (!this.src) return;
    const r = this.rateAt(t);
    this.segs = this.segs.filter(s => s.t < t); this.segs.push({ t, r });
    hold(this.src.playbackRate, t);
  }
  // posição (segundos da faixa) no instante t do AudioContext
  pos(t) {
    const g = this.segs; if (!g.length) return this.offset;
    if (t <= g[0].t) return this.offset - (g[0].t - t) * g[0].r;
    let acc = this.offset;
    for (let i = 0; i < g.length; i++) {
      const a = g[i], b = g[i + 1];
      if (!b || t <= b.t) { const rt = this.rateAt(t); return this.wrap(acc + (a.r + rt) / 2 * (t - a.t)); }
      acc += (a.r + b.r) / 2 * (b.t - a.t);
    }
    return this.wrap(acc);
  }
  wrap(p) { const L = this.loop; return L && p >= L.e ? L.s + (p - L.s) % (L.e - L.s) : p; }
  // instante do AudioContext em que a faixa chega à posição p
  timeAt(p) {
    const g = this.segs; if (!g.length) return NaN;
    if (p <= this.offset) return g[0].t - (this.offset - p) / g[0].r;
    let acc = this.offset;
    for (let i = 0; i < g.length; i++) {
      const a = g[i], b = g[i + 1];
      const r1 = b ? b.r : a.r, T = b ? b.t - a.t : Infinity;
      const segLen = b ? (a.r + r1) / 2 * T : Infinity;
      if (p <= acc + segLen) {
        const need = p - acc, k = b ? (r1 - a.r) / T : 0;
        if (Math.abs(k) < 1e-9) return a.t + need / a.r;
        return a.t + (-a.r + Math.sqrt(Math.max(0, a.r * a.r + 2 * k * need))) / k;
      }
      acc += segLen;
    }
    return NaN;
  }
  stop(t) { if (this.src) { try { this.src.stop(t); } catch { } this.stopAt = t; } }
  level() {
    const a = new Uint8Array(this.meter.fftSize); this.meter.getByteTimeDomainData(a);
    let m = 0; for (const v of a) m = Math.max(m, Math.abs(v - 128)); return m / 128;
  }
}

export class Engine {
  constructor() {
    this.ctx = null; this.decks = []; this.active = 0; this.next = null; this.trans = null;
    this.intensity = 1; this.returnTempo = true; this.handlers = {}; this.lastTrans = null;
    this.auto = true; this.keylock = true; this.fxState = {}; this.xfade = 0; this.xfOn = false;
  }
  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); }
  emit(ev, d) { (this.handlers[ev] || []).forEach(f => f(d)); }

  async init() {
    if (this.ctx) return;
    const c = this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'playback' });
    this.master = c.createGain();
    this.comp = c.createDynamicsCompressor();
    Object.assign(this.comp, {});
    this.comp.threshold.value = -9; this.comp.knee.value = 6; this.comp.ratio.value = 10;
    this.comp.attack.value = 0.003; this.comp.release.value = 0.2;
    this.vol = c.createGain(); this.vol.gain.value = 0.9;
    this.analyser = c.createAnalyser(); this.analyser.fftSize = 2048;
    // música: master → gate → duck → pre → compressor/limiter → volume → saída
    this.gate = c.createGain(); this.duck = c.createGain(); this.pre = c.createGain();
    this.master.connect(this.gate).connect(this.duck).connect(this.pre).connect(this.comp).connect(this.vol).connect(this.analyser).connect(c.destination);
    const imp = makeImpulse(c, 3.4);
    this.reverb = c.createConvolver(); this.reverb.buffer = imp;
    const rr = c.createGain(); rr.gain.value = 0.7; this.reverb.connect(rr).connect(this.master);
    // efeitos de performance no master (eco sincronizado, reverb, flanger)
    this.mEcho = c.createGain(); this.mEcho.gain.value = 0; this.mDelay = c.createDelay(4); this.mFb = c.createGain(); this.mFb.gain.value = 0.55;
    const eTone = c.createBiquadFilter(); eTone.type = 'highpass'; eTone.frequency.value = 300;
    this.pre.connect(this.mEcho).connect(this.mDelay).connect(this.mFb).connect(this.mDelay); this.mDelay.connect(eTone).connect(this.comp);
    this.mRev = c.createGain(); this.mRev.gain.value = 0; this.reverb2 = c.createConvolver(); this.reverb2.buffer = imp;
    this.pre.connect(this.mRev).connect(this.reverb2).connect(this.comp);
    this.mFl = c.createGain(); this.mFl.gain.value = 0; this.flDelay = c.createDelay(0.05); this.flDelay.delayTime.value = 0.004;
    const flFb = c.createGain(); flFb.gain.value = 0.6; const lfo = c.createOscillator(); lfo.frequency.value = 0.25; const lfoG = c.createGain(); lfoG.gain.value = 0.003;
    lfo.connect(lfoG).connect(this.flDelay.delayTime); lfo.start();
    this.pre.connect(this.mFl).connect(this.flDelay).connect(flFb).connect(this.flDelay); this.flDelay.connect(this.comp);
    // vinhetas, vozes e efeitos sonoros: não passam pelo gate nem pelo duck
    this.sfx = c.createGain(); this.sfx.connect(this.comp);
    this.sfxWet = c.createGain(); this.sfxWet.gain.value = 0.35; this.sfx2 = c.createGain(); this.sfx2.connect(this.sfx); this.sfx2.connect(this.sfxWet).connect(this.reverb2);
    this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate); { const d = this.noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
    this.recDest = c.createMediaStreamDestination(); this.comp.connect(this.recDest);
    this.decks = [new Deck(c, this.master, this.reverb, 'A'), new Deck(c, this.master, this.reverb, 'B')];
    this.timer = setInterval(() => this.update(), 100);
  }
  get now() { return this.ctx ? this.ctx.currentTime : 0; }
  get A() { return this.decks[this.active]; }
  get B() { return this.decks[1 - this.active]; }
  get playing() { return !!(this.ctx && this.ctx.state === 'running' && this.A && this.A.src); }
  async decode(blob) { return await this.ctx.decodeAudioData(await blob.arrayBuffer()); }
  setVolume(v) { if (this.vol) this.vol.gain.setTargetAtTime(v, this.now, 0.05); }

  // ----- ferramentas de performance -----
  get beat() { const A = this.A; return A && A.track ? 60 / (A.track.analysis.bpm * A.rateAt(this.now)) : 0.5; }
  nextBeatTime(mult = 1) {
    const A = this.A; if (!A || !A.src || A.loop) return this.now + 0.05;
    const a = A.track.analysis, bl = 60 / a.bpm * mult, p = A.pos(this.now + 0.03);
    return A.timeAt(a.firstDownbeat + Math.ceil((p - a.firstDownbeat) / bl) * bl);
  }
  setFx(name, on, div = 0.75) {
    const t = this.now, b = this.beat; this.fxState[name] = on;
    if (name === 'echo') { if (on) this.mDelay.delayTime.setTargetAtTime(Math.min(3.9, b * div), t, 0.01); this.mEcho.gain.setTargetAtTime(on ? 0.8 : 0, t, 0.02); }
    else if (name === 'reverb') this.mRev.gain.setTargetAtTime(on ? 0.6 : 0, t, 0.05);
    else if (name === 'flanger') this.mFl.gain.setTargetAtTime(on ? 0.7 : 0, t, 0.05);
    else if (name === 'gate') {
      if (this.gateOsc) { try { this.gateOsc.stop(); } catch { } this.gateOsc.disconnect(); this.gateOsc = null; }
      this.gate.gain.cancelScheduledValues(t); this.gate.gain.setTargetAtTime(1, t, 0.01);
      if (on) {
        const T = this.nextBeatTime(), o = this.ctx.createOscillator(), g = this.ctx.createGain();
        o.type = 'square'; o.frequency.value = 1 / (b * div); g.gain.value = 0.5;
        this.gate.gain.setValueAtTime(0.5, T); o.connect(g).connect(this.gate.gain); o.start(T); this.gateOsc = o;
      }
    }
  }
  // subida de ruído que estoura no próximo tempo forte
  riser() {
    const c = this.ctx, t = this.now, A = this.A;
    let end = t + 8 * this.beat;
    if (A && A.src && !A.loop) { const a = A.track.analysis, bl = barLen(a) * 4, p = A.pos(t) + barLen(a) * 2; end = A.timeAt(a.firstDownbeat + Math.ceil((p - a.firstDownbeat) / bl) * bl); }
    if (!isFinite(end) || end - t > 20) end = t + 6;
    const s = c.createBufferSource(); s.buffer = this.noise; s.loop = true;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2.5; f.frequency.setValueAtTime(300, t); f.frequency.exponentialRampToValueAtTime(9000, end);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, end - 0.02); g.gain.linearRampToValueAtTime(0, end);
    s.connect(f).connect(g).connect(this.sfx2); s.start(t); s.stop(end + 0.05);
    return end - t;
  }
  setCross(v) { this.xfade = v; this.applyCross(); }
  applyCross() {
    const v = this.xfOn ? this.xfade : 0, t = this.now;
    this.decks[0].xf.gain.setTargetAtTime(v <= 0 ? 1 : Math.cos(v * Math.PI / 2), t, 0.01);
    this.decks[1].xf.gain.setTargetAtTime(v >= 0 ? 1 : Math.cos(-v * Math.PI / 2), t, 0.01);
  }
  setDuck(on, depth = 0.3) { this.duck.gain.cancelScheduledValues(this.now); this.duck.gain.setTargetAtTime(on ? depth : 1, this.now, on ? 0.04 : 0.3); }
  setTempo(pct) { const A = this.A; if (A && A.src && !this.trans) { A.rampRate(this.now + 0.01, this.now + 0.12, 1 + pct / 100); this.A.userTempo = pct; } }
  hotCue(p) {
    const A = this.A; if (!A || !A.src || this.trans) return false;
    const T = this.ctx.state === 'running' ? Math.min(this.nextBeatTime(), this.now + 0.7) : this.now + 0.02;
    A.jump(T, p); this.bindEnd(A); return true;
  }
  startRec() {
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
    if (!mime) return false;
    this.recChunks = []; this.rec = new MediaRecorder(this.recDest.stream, { mimeType: mime, audioBitsPerSecond: 256000 });
    this.rec.ondataavailable = e => { if (e.data.size) this.recChunks.push(e.data); };
    this.rec.start(1000); this.recAt = Date.now(); return true;
  }
  stopRec() {
    return new Promise(res => {
      if (!this.rec) return res(null);
      this.rec.onstop = () => { const b = new Blob(this.recChunks, { type: this.rec.mimeType }); this.rec = null; res(b); };
      this.rec.stop();
    });
  }
  async setMic(on) {
    if (!on) { if (this.micStream) { this.micStream.getTracks().forEach(t => t.stop()); this.micNode.disconnect(); this.micStream = null; } this.setDuck(false); return true; }
    this.micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    this.micNode = this.ctx.createMediaStreamSource(this.micStream); this.micNode.connect(this.sfx);
    this.setDuck(true, 0.4); return true;
  }

  async play() { if (this.ctx && this.ctx.state === 'suspended') await this.ctx.resume(); }
  async pause() { if (this.ctx && this.ctx.state === 'running') await this.ctx.suspend(); }

  stopAll() {
    if (this.trans && this.ctx) this.killExtra(this.trans, this.now);
    this.trans = null; this.next = null; this.lastTrans = null;
    this.decks.forEach(d => { d.unload(); d.reset(this.now); });
    this.active = 0;
  }

  playFirst(track, buffer, offset = 0) {
    const d = this.A, t = this.now + 0.08;
    this.decks.forEach(x => { x.unload(); x.reset(t); });
    this.next = null; this.trans = null;
    d.load(track, buffer);
    d.fader.gain.setValueAtTime(0, t); d.fader.gain.linearRampToValueAtTime(1, t + 0.3);
    d.start(t, offset, 1, this.intensity);
    this.bindEnd(d);
    this.emit('trackstart', { track, deck: d.name });
  }
  bindEnd(d) {
    const src = d.src;
    src.onended = () => {
      if (d.src !== src) return;
      if (this.decks[this.active] === d && !this.trans) { d.unload(); this.emit('ended', {}); }
    };
  }

  // define a próxima faixa e o plano; o compromisso no relógio de áudio acontece ~14 s antes
  setNext(track, buffer, plan) {
    if (this.trans) return false;
    this.next = { track, buffer, plan };
    return true;
  }
  clearNext() { if (!this.trans) this.next = null; }

  mixTime(plan) {
    const A = this.A, a = A.track.analysis;
    if (plan.type === 'fade') return { T: plan.quick || plan.outTime == null ? this.now + 0.3 : A.timeAt(plan.outTime) };
    if (plan.quick) {
      const beat = 60 / (a.bpm * A.rateAt(this.now));
      const lead = plan.bars ? 1.0 : (PRE[plan.type] || 2.3) * beat + 0.15;
      const p = A.pos(this.now + lead);
      let j = Math.ceil((p - a.firstDownbeat) / barLen(a) - 1e-6);
      return { T: A.timeAt(barTime(a, Math.max(0, j)) + barPh(a, j)), bar: j };
    }
    return { T: A.timeAt(barTime(a, plan.outBar) + barPh(a, plan.outBar)), bar: plan.outBar };
  }
  timeToMix() {
    if (!this.next || !this.A.src) return Infinity;
    if (this.trans) return this.trans.T - this.now;
    return this.mixTime(this.next.plan).T - this.now;
  }

  commit() {
    const nx = this.next, A = this.A, B = this.B, c = this.ctx;
    if (!nx || !A.src || this.trans) return;
    const a = A.track.analysis, b = nx.track.analysis, p = nx.plan;
    let { T } = this.mixTime(p);
    if (A.loop) A.loopOff();
    if (!isFinite(T) || T < this.now + 0.25) { p.quick = true; p.bars = p.bars && p.syncable ? Math.min(p.bars, 4) : 0; if (p.type === 'fade') p.fadeSec = Math.min(p.fadeSec || 4, 4); T = this.mixTime(p).T; }
    // ponte de andamento: a que sai desliza um pouco em direção à próxima antes da mixagem
    if (p.bridge && p.rateA && p.rateA !== 1 && !p.quick && T - this.now > 6) {
      const base = A.rateAt(this.now);
      A.rampRate(this.now + 0.2, this.now + Math.min(8, T - this.now - 3), base * p.rateA);
      T = this.mixTime(p).T; A.bridged = base;
    }
    const rA = A.rateAt(T), bpmA = a.bpm * rA, bar = 240 / bpmA, beat = bar / 4;
    const isFade = p.type === 'fade';
    const cut = !p.bars || !p.syncable;
    let rateB = cut ? 1 : bpmA / (b.bpm * (p.mult || 1));
    B.reset(this.now); B.load(nx.track, nx.buffer);
    let offB = isFade ? (p.inTime || 0) : Math.max(0, barTime(b, p.inBar) + barPh(b, p.inBar));
    const extra = [], t0 = this.now + 0.03;
    p.fine = null;
    if (!cut && !isFade) {
      // ajuste fino de ouvido: cola os ataques reais das duas faixas durante toda a sobreposição
      const f = fineSync(a, A.pos(T), rA, b, offB, rateB, p.bars * bar);
      if (f.lag || f.dr) { offB = Math.max(0, offB + f.lag); rateB += f.dr; p.fine = { ms: Math.round(f.lag * 1000), dr: f.dr }; }
    }
    const N = cut ? 0 : p.bars, e = T + N * bar, h = T + (N / 2) * bar;
    const lowA = A.low.gain, lowB = B.low.gain;
    if (p.quick) { A.settle(this.now + 0.01); A.fx.forEach(f => { f.done = true; }); }

    switch (cut ? p.type === 'blend' || p.type === 'filter' ? 'echo' : p.type : p.type) {
      case 'blend': {
        B.fader.gain.setValueAtTime(0, T); B.fader.gain.linearRampToValueAtTime(0.85, T + (N / 4) * bar); B.fader.gain.linearRampToValueAtTime(1, h);
        lowB.setValueAtTime(KILL, T); lowB.setValueAtTime(KILL, h - 0.02); lowB.linearRampToValueAtTime(0, h + 0.02);
        lowA.setValueAtTime(0, h - 0.02); lowA.linearRampToValueAtTime(KILL, h + 0.02);
        B.high.gain.setValueAtTime(-12, T); B.high.gain.linearRampToValueAtTime(0, h);
        A.high.gain.setValueAtTime(0, h); A.high.gain.linearRampToValueAtTime(-12, Math.max(h, e - 2 * bar));
        A.hp.frequency.setValueAtTime(20, Math.max(h, e - Math.min(4, N / 2) * bar)); A.hp.frequency.exponentialRampToValueAtTime(450, e);
        A.fader.gain.setValueAtTime(1, e - (N / 4) * bar); A.fader.gain.linearRampToValueAtTime(0, e);
        if (this.intensity >= 2) this.echoTail(A, e - beat, e, beat * 0.75, 0.5);
        break;
      }
      case 'filter': {
        A.hp.frequency.setValueAtTime(20, T); A.hp.frequency.exponentialRampToValueAtTime(2200, e);
        A.fader.gain.setValueAtTime(1, e - 2 * bar); A.fader.gain.linearRampToValueAtTime(0, e);
        if (this.intensity >= 1) this.echoTail(A, e - beat, e, beat * 0.75, 0.45);
        B.lp.frequency.setValueAtTime(260, T); B.lp.frequency.setValueAtTime(260, e - 2 * bar); B.lp.frequency.exponentialRampToValueAtTime(20000, e);
        B.fader.gain.setValueAtTime(0, T); B.fader.gain.linearRampToValueAtTime(1, T + Math.min(2, N / 2) * bar);
        lowB.setValueAtTime(-10, T); lowB.setValueAtTime(-10, e - 0.02); lowB.linearRampToValueAtTime(0, e + 0.02);
        break;
      }
      case 'echo': {
        A.hp.frequency.setValueAtTime(20, T - bar); A.hp.frequency.exponentialRampToValueAtTime(500, T);
        this.echoTail(A, T - 2 * beat, T, beat * 0.75, 0.58);
        A.fader.gain.setValueAtTime(1, T - 0.012); A.fader.gain.linearRampToValueAtTime(0, T);
        break;
      }
      case 'wash': {
        A.revSend.gain.setValueAtTime(0, T - 2 * bar); A.revSend.gain.linearRampToValueAtTime(0.9, T); A.revSend.gain.setValueAtTime(0, T + 0.005);
        A.hp.frequency.setValueAtTime(20, T - 2 * bar); A.hp.frequency.exponentialRampToValueAtTime(900, T);
        A.fader.gain.setValueAtTime(1, T - 0.15); A.fader.gain.linearRampToValueAtTime(0, T);
        B.lp.frequency.setValueAtTime(500, T); B.lp.frequency.exponentialRampToValueAtTime(20000, T + 2 * bar);
        break;
      }
      case 'brake': {
        A.rampRate(T - 2 * beat, T, 0.03);
        A.fader.gain.setValueAtTime(1, T - 0.1); A.fader.gain.linearRampToValueAtTime(0, T);
        break;
      }
      case 'cut': {
        A.fader.gain.setValueAtTime(1, T - 0.008); A.fader.gain.linearRampToValueAtTime(0, T);
        break;
      }
      case 'spin': {
        // backspin de verdade: o trecho que acabou de tocar volta de trás para frente, rápido, e morre no corte
        const s0 = Math.max(t0 + 0.05, T - 2 * beat), dur = T - s0, g = A.trim.gain.value, pS = A.pos(s0);
        const sr = A.buffer.sampleRate, n = Math.max(1, Math.floor(Math.min(pS, dur * 1.7 * rA + 0.2) * sr)), i0 = Math.max(0, Math.floor(pS * sr) - n);
        const rev = c.createBuffer(A.buffer.numberOfChannels, n, sr);
        for (let ch = 0; ch < rev.numberOfChannels; ch++) { const d = A.buffer.getChannelData(ch), o = rev.getChannelData(ch); for (let i = 0; i < n; i++) o[i] = d[i0 + n - 1 - i] || 0; }
        const src = c.createBufferSource(), rg = c.createGain(); src.buffer = rev; rg.connect(A.low); src.connect(rg);
        src.playbackRate.setValueAtTime(2.4, s0); src.playbackRate.exponentialRampToValueAtTime(0.5, T);
        rg.gain.setValueAtTime(g, s0); rg.gain.setValueAtTime(g, T - dur * 0.35); rg.gain.linearRampToValueAtTime(0, T);
        src.start(s0); src.stop(T + 0.02); extra.push(src, rg);
        A.trim.gain.setValueAtTime(g, s0 - 0.004); A.trim.gain.linearRampToValueAtTime(0, s0);
        A.fader.gain.setValueAtTime(1, T - 0.01); A.fader.gain.linearRampToValueAtTime(0, T);
        break;
      }
      case 'stab': {
        // chamada: o primeiro ataque da próxima toca três vezes por cima, cada vez mais forte, e então ela entra inteira
        const gB = dbToGain(b.gainDb || 0), sg = c.createGain(); sg.gain.value = 0; sg.connect(B.low); extra.push(sg);
        for (const [k, v] of [[2, 0.55], [1, 0.75], [0.5, 0.95]]) {
          const t = T - k * beat; if (t < t0) continue;
          const src = c.createBufferSource(); src.buffer = nx.buffer; src.connect(sg);
          const len = Math.min(beat * 0.45, k * beat - 0.01);
          sg.gain.setValueAtTime(gB * v, t); sg.gain.setValueAtTime(gB * v, t + len - 0.012); sg.gain.linearRampToValueAtTime(0, t + len);
          src.start(t, offB, len + 0.02); extra.push(src);
        }
        A.low.gain.setValueAtTime(0, Math.max(t0, T - 2 * beat) - 0.01); A.low.gain.linearRampToValueAtTime(-12, Math.max(t0, T - 2 * beat));
        A.hp.frequency.setValueAtTime(20, Math.max(t0, T - 2 * beat)); A.hp.frequency.exponentialRampToValueAtTime(600, T);
        A.fader.gain.setValueAtTime(1, T - 0.01); A.fader.gain.linearRampToValueAtTime(0, T);
        break;
      }
      case 'roll': {
        // loop roll: o último tempo antes do corte repete em 1/2, 1/4 e 1/8, com filtro subindo
        const s0 = Math.max(t0, T - bar), g = A.trim.gain.value, p0 = Math.max(0, A.pos(s0));
        const rg = c.createGain(); rg.gain.value = g; rg.connect(A.low); extra.push(rg);
        A.trim.gain.setValueAtTime(g, s0 - 0.004); A.trim.gain.linearRampToValueAtTime(0, s0);
        let t = s0;
        for (const [len, n] of [[beat / 2, 4], [beat / 4, 4], [beat / 8, 8]]) for (let k = 0; k < n && t < T - 0.01; k++) {
          const src = c.createBufferSource(); src.buffer = A.buffer; src.playbackRate.value = rA; src.connect(rg);
          src.start(t, p0, len * rA * 1.02); src.stop(Math.min(T, t + len)); extra.push(src); t += len;
        }
        A.hp.frequency.setValueAtTime(20, s0); A.hp.frequency.exponentialRampToValueAtTime(1400, T);
        A.fader.gain.setValueAtTime(1, T - 0.01); A.fader.gain.linearRampToValueAtTime(0, T);
        break;
      }
      case 'gate': {
        // picote: o som abre e fecha cada vez mais rápido até o corte
        const s0 = Math.max(t0, T - bar), f = A.fader.gain; let t = s0;
        for (const [len, n] of [[beat / 2, 4], [beat / 4, 4], [beat / 8, 8]]) for (let k = 0; k < n && t < T - 0.01; k++) {
          f.setValueAtTime(1, t); f.setValueAtTime(1, t + len * 0.5); f.linearRampToValueAtTime(0, t + len * 0.5 + 0.004); t += len;
        }
        f.setValueAtTime(0, T);
        A.hp.frequency.setValueAtTime(20, s0); A.hp.frequency.exponentialRampToValueAtTime(1100, T);
        this.echoTail(A, Math.max(t0, T - beat), T, beat * 0.5, 0.45);
        break;
      }
      case 'drop': {
        // pausa dramática: um tempo só com a cauda do eco, e a próxima entra com tudo
        const s0 = Math.max(t0 + 0.05, T - beat);
        this.echoTail(A, Math.max(t0, s0 - beat), s0, beat * 0.5, 0.5);
        A.fader.gain.setValueAtTime(1, s0 - 0.01); A.fader.gain.linearRampToValueAtTime(0, s0);
        this.impact(T, extra);
        break;
      }
      case 'riser': {
        // subida de ruído com filtro abrindo; estoura no tempo 1 da próxima
        const s0 = Math.max(t0, T - 2 * bar);
        const ns = c.createBufferSource(); ns.buffer = this.noise; ns.loop = true;
        const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.5; bp.frequency.setValueAtTime(300, s0); bp.frequency.exponentialRampToValueAtTime(9000, T);
        const g = c.createGain(); g.gain.setValueAtTime(0.0001, s0); g.gain.exponentialRampToValueAtTime(0.42, T - 0.02); g.gain.linearRampToValueAtTime(0, T);
        ns.connect(bp).connect(g).connect(this.sfx2); ns.start(s0); ns.stop(T + 0.05); extra.push(ns, g);
        A.hp.frequency.setValueAtTime(20, s0); A.hp.frequency.exponentialRampToValueAtTime(700, T);
        A.revSend.gain.setValueAtTime(0, s0); A.revSend.gain.linearRampToValueAtTime(0.4, T); A.revSend.gain.setValueAtTime(0, T + 0.005);
        A.low.gain.setValueAtTime(0, T - beat - 0.01); A.low.gain.linearRampToValueAtTime(KILL, T - beat);
        A.fader.gain.setValueAtTime(1, T - 0.01); A.fader.gain.linearRampToValueAtTime(0, T);
        this.impact(T, extra);
        break;
      }
      case 'fade': {
        // crossfade de potência constante, sem beatmatch (louvor ao vivo, baladas, andamento solto)
        const F = p.fadeSec || 8, n = 64, up = new Float32Array(n), down = new Float32Array(n);
        for (let i = 0; i < n; i++) { const x = i / (n - 1); up[i] = Math.sin(x * Math.PI / 2); down[i] = Math.cos(x * Math.PI / 2); }
        A.fader.gain.setValueCurveAtTime(down, T, F); B.fader.gain.setValueAtTime(0, T - 0.01); B.fader.gain.setValueCurveAtTime(up, T, F * 0.7);
        lowA.setValueAtTime(0, T); lowA.linearRampToValueAtTime(-14, T + F * 0.6);
        break;
      }
    }
    // trava de tom: o trecho da próxima que toca com a velocidade alterada é regravado na altura original
    let region = null;
    if (this.keylock && !cut && !isFade && Math.abs(rateB - 1) > 0.004 && T - this.now > 0.6) {
      try { region = lockedRegion(c, nx.buffer, Math.max(0, offB - 0.05), Math.min(b.duration, offB + (N + 3.5) * bar * rateB + 0.5), rateB); } catch (err) { console.warn('trava de tom', err); }
      if (region && region.t1 < offB + (N + 1.5) * bar * rateB) region = null; // faixa acaba logo: não vale a pena
    }
    p.locked = !!region;
    B.start(T, offB, rateB, this.intensity, region);
    B.fx.forEach(f => { if (barTime(b, f.bar - f.len) < offB + N * 240 / b.bpm + 0.5) f.done = true; });
    if (!cut && !region && this.returnTempo && Math.abs(rateB - 1) > 0.001) B.rampRate(e, e + 16 * bar, 1);
    const end = isFade ? T + (p.fadeSec || 8) : cut ? T + 0.02 : e;
    this.bindEnd(B);
    this.trans = { plan: p, T, end, from: this.active, to: 1 - this.active, started: false, type: cut && (p.type === 'blend' || p.type === 'filter') ? 'echo' : p.type, rateB, bpmA, extra, pre: T - (PRE[p.type] || 0) * beat };
    this.emit('committed', this.trans);
  }

  // impacto na entrada: grave descendo + chiado de prato (vai pela via das vinhetas, não some no duck)
  impact(T, keep = []) {
    const c = this.ctx, o = c.createOscillator(), og = c.createGain();
    o.frequency.setValueAtTime(110, T); o.frequency.exponentialRampToValueAtTime(34, T + 0.5);
    og.gain.setValueAtTime(0.0001, T - 0.005); og.gain.linearRampToValueAtTime(0.55, T + 0.005); og.gain.exponentialRampToValueAtTime(0.001, T + 0.9);
    o.connect(og).connect(this.sfx); o.start(T - 0.01); o.stop(T + 1);
    const n = c.createBufferSource(); n.buffer = this.noise; const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 5000;
    const ng = c.createGain(); ng.gain.setValueAtTime(0.0001, T - 0.005); ng.gain.linearRampToValueAtTime(0.22, T + 0.004); ng.gain.exponentialRampToValueAtTime(0.001, T + 1.3);
    n.connect(f).connect(ng).connect(this.sfx2); n.start(T - 0.01); n.stop(T + 1.4);
    keep.push(o, n);
  }
  killExtra(tr, t) {
    for (const x of tr.extra || []) { try { if (x.stop) x.stop(t); else if (x.gain) { x.gain.cancelScheduledValues(t); x.gain.setValueAtTime(0, t); } } catch { } }
  }
  // solta a trava de tom no próximo tempo 1: volta ao áudio original e ao andamento original da música
  unlock(D) {
    if (!D.kl || !D.src || !D.track) return;
    const a = D.track.analysis, kl = D.kl, p = D.pos(this.now + 0.3);
    const j = Math.ceil((p - a.firstDownbeat) / barLen(a) - 1e-6);
    let pS = barTime(a, j) + barPh(a, j);
    if (pS < p || pS > kl.t1 - 0.3) pS = Math.min(p, kl.t1 - 0.3);
    let T = D.timeAt(pS);
    if (!isFinite(T) || T < this.now + 0.03) { T = this.now + 0.05; pS = D.pos(T); }
    D.swapTo(T, pS, 1); this.bindEnd(D);
  }
  echoTail(D, t0, t1, delay, fb) {
    D.delay.delayTime.setValueAtTime(delay, t0 - 0.01);
    D.fb.gain.setValueAtTime(fb, t0 - 0.01);
    D.echoSend.gain.setValueAtTime(0, t0); D.echoSend.gain.linearRampToValueAtTime(1, t0 + 0.03);
    D.echoSend.gain.setValueAtTime(1, t1 - 0.005); D.echoSend.gain.linearRampToValueAtTime(0, t1);
  }

  // "Próxima": se a transição já começou, acelera; senão refaz como transição rápida
  canAccelerate() { return this.trans && this.now >= this.trans.T; }
  accelerate() {
    const tr = this.trans; if (!tr) return;
    const A = this.decks[tr.from], B = this.decks[tr.to], t = this.now + 0.02;
    const beat = 60 / tr.bpmA, fin = t + beat;
    if (tr.type === 'fade') { for (const D of [A, B]) { const v = D.fader.gain.value; D.fader.gain.cancelScheduledValues(0); D.fader.gain.setValueAtTime(v, t); } }
    A.holdAll(t); A.fader.gain.linearRampToValueAtTime(0, fin); A.stop(fin + 0.05);
    B.holdAll(t);
    for (const [p, v] of B.params()) if (p !== B.delay.delayTime && p !== B.fb.gain) p.linearRampToValueAtTime(v, fin);
    tr.end = fin;
  }
  cancelCommitted() {
    const tr = this.trans; if (!tr || this.now >= tr.T) return false;
    const A = this.decks[tr.from], B = this.decks[tr.to], t = this.now + 0.01;
    B.unload(); B.reset(t);
    this.killExtra(tr, t);
    { const g = A.trim.gain; g.cancelScheduledValues(0); g.setValueAtTime(dbToGain(A.track.analysis.gainDb || 0), t); }
    A.holdAll(t);
    for (const [p, v] of A.params()) { p.cancelScheduledValues(t); p.setValueAtTime(v, t); }
    A.cutRateFuture(t);
    if (A.bridged) { A.rampRate(t + 0.05, t + 2, A.bridged); A.bridged = 0; }
    A.fx.forEach(f => { f.done = true; });
    this.trans = null; this.emit('cancelled', tr);
    return true;
  }

  scheduleFx(D, until = Infinity) {
    if (!D.src || !D.track) return;
    const a = D.track.analysis, now = this.now;
    for (const f of D.fx) {
      if (f.done) continue;
      const t0 = D.timeAt(barTime(a, f.bar - f.len));
      if (!isFinite(t0) || t0 - now > 8) continue;
      f.done = true;
      const tEndFx = D.timeAt(barTime(a, f.type === 'verb' ? f.end : f.bar));
      if (t0 < now + 0.05 || tEndFx > until - 0.05) continue;
      const tDrop = D.timeAt(barTime(a, f.bar)), beat = (D.timeAt(barTime(a, f.bar + 1)) - tDrop) / 4;
      f.at = t0;
      if (f.type === 'riser') {
        D.hp.frequency.setValueAtTime(20, t0); D.hp.frequency.exponentialRampToValueAtTime(this.intensity >= 2 ? 900 : 550, tDrop - 0.01); D.hp.frequency.setValueAtTime(20, tDrop);
        D.delay.delayTime.setValueAtTime(beat / 2, t0); D.fb.gain.setValueAtTime(0.45, t0);
        D.echoSend.gain.setValueAtTime(0, tDrop - 4 * beat); D.echoSend.gain.linearRampToValueAtTime(0.45, tDrop - 0.02); D.echoSend.gain.setValueAtTime(0, tDrop);
        if (this.intensity >= 2) { D.low.gain.setValueAtTime(0, tDrop - beat - 0.01); D.low.gain.linearRampToValueAtTime(KILL, tDrop - beat); D.low.gain.setValueAtTime(KILL, tDrop - 0.01); D.low.gain.linearRampToValueAtTime(0, tDrop); }
      } else if (f.type === 'throw') {
        this.echoTail(D, tDrop - beat, tDrop, beat * 0.75, 0.55);
      } else if (f.type === 'verb') {
        const tEnd = D.timeAt(barTime(a, f.end));
        D.revSend.gain.setValueAtTime(0, tDrop); D.revSend.gain.linearRampToValueAtTime(0.28, tDrop + 4 * beat);
        D.revSend.gain.setValueAtTime(0.28, tEnd - 4 * beat); D.revSend.gain.linearRampToValueAtTime(0, tEnd);
      }
      this.emit('fx', { deck: D.name, ...f });
    }
  }

  update() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.now;
    const tr = this.trans;
    this.scheduleFx(this.A, tr ? tr.T : Infinity);
    if (tr) this.scheduleFx(this.decks[tr.to]);
    if (!tr) {
      const A = this.A;
      if (this.next && A.src && !A.loop) {
        const tt = this.timeToMix();
        if (this.auto && tt < 14) this.commit();
        // modo manual: rede de segurança para a pista nunca ficar em silêncio
        const a = A.track.analysis, left = ((a.endTime ?? a.duration) - A.pos(now)) / A.rateAt(now);
        if (!this.auto && !A.safety && left < 9) { A.safety = true; this.emit('safety', {}); }
      }
    } else {
      if (!tr.started && now >= tr.T) { tr.started = true; this.emit('transitionstart', tr); }
      if (now >= tr.end) {
        const prev = this.decks[tr.from];
        const prevTrack = prev.track, prevPos = prev.pos(tr.T);
        prev.stop(now + 0.1);
        this.active = tr.to;
        this.trans = null; this.next = null;
        for (const D of this.decks) D.userTempo = 0;
        this.unlock(this.A);
        this.lastTrans = { type: tr.type, at: now };
        setTimeout(() => { if (this.decks[1 - this.active] === prev && !this.trans) prev.unload(); }, 6000);
        this.emit('trackchange', { prev: prevTrack, prevPos, track: this.A.track, type: tr.type });
      }
    }
  }

  snapshot() {
    const now = this.now;
    return {
      now, active: this.active, trans: this.trans, next: this.next,
      decks: this.decks.map(d => ({
        name: d.name, track: d.track, pos: d.src || d.track ? (d.segs.length ? d.pos(now) : null) : null,
        rate: d.rateAt(now), live: !!d.src && (!d.segs.length || now >= d.segs[0].t) && now < d.stopAt, level: d.src ? d.level() : 0,
        fx: d.fx, startT: d.segs.length ? d.segs[0].t : null, loop: d.loop,
      })),
    };
  }
}
