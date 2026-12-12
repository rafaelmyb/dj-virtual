// Modo Diversão: efeitos sonoros sintetizados na hora + frases engraçadas para festas gospel.
// Tudo sai pelo motor de áudio (entra na gravação) e abaixa a música enquanto a voz fala.

// ---------- efeitos sonoros (ctx, saída, instante) ----------
const env = (g, t, a, d, peak = 1) => { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); };
function osc(c, out, t, type, f0, f1, dur, peak = 0.5, a = 0.005) {
  const o = c.createOscillator(), g = c.createGain(); o.type = type;
  o.frequency.setValueAtTime(f0, t); if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
  env(g, t, a, dur, peak); o.connect(g).connect(out); o.start(t); o.stop(t + dur + a + 0.05); return o;
}
function noise(c, out, nb, t, dur, type, f0, f1, peak = 0.5, q = 1, a = 0.003) {
  const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  s.buffer = nb; s.loop = true; f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(f0, t); if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  env(g, t, a, dur, peak); s.connect(f).connect(g).connect(out); s.start(t, Math.random()); s.stop(t + dur + a + 0.05);
}
const horn = (c, o, t, dur = 0.55, base = 466) => { for (const m of [1, 1.26, 1.5]) for (const d of [-4, 4]) { const x = osc(c, o, t, 'sawtooth', base * m * 0.94, base * m, 0.06, 0.13, 0.01); x.detune.value = d; const y = osc(c, o, t + 0.05, 'sawtooth', base * m, base * m * 0.99, dur, 0.13, 0.01); y.detune.value = d; } };
const bell = (c, o, t, f = 660, dur = 2.2, peak = 0.3) => { for (const [m, v] of [[1, 1], [2.0, 0.5], [2.76, 0.35], [5.4, 0.2], [8.9, 0.1]]) osc(c, o, t, 'sine', f * m, f * m, dur / Math.sqrt(m), peak * v, 0.002); };
const brass = (c, o, t, f, dur, peak = 0.22) => { const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(500, t); lp.frequency.linearRampToValueAtTime(3200, t + 0.08); lp.connect(o); for (const d of [-6, 0, 6]) { const x = osc(c, lp, t, 'sawtooth', f, f, dur, peak, 0.03); x.detune.value = d; } };

export const SFX = [
  ['Buzina', (c, o, n, t) => horn(c, o, t, 0.7)],
  ['Buzina 3x', (c, o, n, t) => { horn(c, o, t, 0.14); horn(c, o, t + 0.22, 0.14); horn(c, o, t + 0.44, 0.9); }],
  ['Explosão', (c, o, n, t) => { noise(c, o, n, t, 1.6, 'lowpass', 4000, 60, 1.0, 0.7); osc(c, o, t, 'sine', 120, 28, 1.2, 0.9); noise(c, o, n, t, 0.08, 'highpass', 2000, 2000, 0.6); }],
  ['Tiroteio', (c, o, n, t) => { for (let i = 0; i < 7; i++) { const x = t + i * 0.09 + Math.random() * 0.02; noise(c, o, n, x, 0.07, 'bandpass', 1800, 500, 0.9, 0.8); osc(c, o, x, 'square', 220, 60, 0.05, 0.3); } }],
  ['Tampa de panela', (c, o, n, t) => { for (const [f, v] of [[523, 1], [811, 0.7], [1377, 0.5], [2093, 0.4], [3170, 0.25]]) osc(c, o, t, 'triangle', f, f * 0.995, 1.1, 0.22 * v, 0.001); noise(c, o, n, t, 0.05, 'highpass', 3000, 3000, 0.5); }],
  ['Tapa', (c, o, n, t) => { noise(c, o, n, t, 0.09, 'bandpass', 2500, 900, 1.0, 0.6, 0.001); osc(c, o, t, 'sine', 300, 90, 0.06, 0.4, 0.001); }],
  ['Laser', (c, o, n, t) => { for (let i = 0; i < 3; i++) osc(c, o, t + i * 0.13, 'sawtooth', 2400, 180, 0.12, 0.3, 0.002); }],
  ['Sirene', (c, o, n, t) => { const x = c.createOscillator(), g = c.createGain(); x.type = 'sawtooth'; for (let i = 0; i < 4; i++) { x.frequency.setValueAtTime(600, t + i * 0.6); x.frequency.linearRampToValueAtTime(1200, t + i * 0.6 + 0.3); x.frequency.linearRampToValueAtTime(600, t + i * 0.6 + 0.6); } g.gain.setValueAtTime(0.22, t); g.gain.setValueAtTime(0.22, t + 2.3); g.gain.linearRampToValueAtTime(0, t + 2.4); x.connect(g).connect(o); x.start(t); x.stop(t + 2.5); }],
  ['Fogos', (c, o, n, t) => { for (let k = 0; k < 3; k++) { const x = t + k * 0.55; osc(c, o, x, 'sine', 500, 2600, 0.45, 0.12, 0.02); noise(c, o, n, x + 0.48, 0.5, 'lowpass', 5000, 300, 0.9, 0.7); for (let i = 0; i < 14; i++) noise(c, o, n, x + 0.6 + Math.random() * 0.7, 0.03, 'highpass', 4000, 4000, 0.25 + Math.random() * 0.3); } }],
  ['Aplausos', (c, o, n, t) => { for (let i = 0; i < 140; i++) noise(c, o, n, t + Math.random() * 2.6, 0.03, 'bandpass', 1200 + Math.random() * 2500, 1000, 0.1 + Math.random() * 0.22 * Math.sin(Math.PI * Math.min(1, i / 140 + 0.2)), 1.5, 0.001); noise(c, o, n, t, 2.8, 'bandpass', 2500, 2500, 0.12, 0.5, 0.3); }],
  ['Ba dum tss', (c, o, n, t) => { osc(c, o, t, 'sine', 180, 70, 0.14, 0.9, 0.002); noise(c, o, n, t, 0.1, 'bandpass', 1800, 1800, 0.4); osc(c, o, t + 0.17, 'sine', 140, 55, 0.18, 0.9, 0.002); noise(c, o, n, t + 0.42, 0.9, 'highpass', 6000, 6000, 0.4); }],
  ['Sino de casamento', (c, o, n, t) => { bell(c, o, t, 784); bell(c, o, t + 0.45, 622); bell(c, o, t + 0.9, 784); bell(c, o, t + 1.35, 523, 3); }],
  ['Shofar', (c, o, n, t) => { const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800; lp.connect(o); for (const d of [-8, 0, 7]) { const x = c.createOscillator(), g = c.createGain(); x.type = 'sawtooth'; x.detune.value = d; x.frequency.setValueAtTime(220, t); x.frequency.linearRampToValueAtTime(233, t + 0.5); x.frequency.setValueAtTime(233, t + 1.1); x.frequency.linearRampToValueAtTime(349, t + 1.35); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.2, t + 0.15); g.gain.setValueAtTime(0.2, t + 2.1); g.gain.exponentialRampToValueAtTime(0.0001, t + 2.5); x.connect(g).connect(lp); x.start(t); x.stop(t + 2.6); } }],
  ['Tcharam!', (c, o, n, t) => { [523, 659, 784].forEach((f, i) => brass(c, o, t + i * 0.12, f, 0.12)); for (const f of [523, 659, 784, 1047]) brass(c, o, t + 0.4, f, 1.0, 0.13); noise(c, o, n, t + 0.4, 0.8, 'highpass', 7000, 7000, 0.2); }],
  ['Falhou (uó uó)', (c, o, n, t) => { [392, 370, 349, 330].forEach((f, i) => { const d = i === 3 ? 1.1 : 0.38; const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900; lp.connect(o); const x = osc(c, lp, t + i * 0.42, 'sawtooth', f, i === 3 ? f * 0.9 : f * 0.97, d, 0.3, 0.03); const l = c.createOscillator(), lg = c.createGain(); l.frequency.value = 6; lg.gain.value = i === 3 ? 12 : 0; l.connect(lg).connect(x.frequency); l.start(t); l.stop(t + 3); }); }],
  ['Boing', (c, o, n, t) => { const x = c.createOscillator(), g = c.createGain(), l = c.createOscillator(), lg = c.createGain(); x.frequency.setValueAtTime(140, t); x.frequency.exponentialRampToValueAtTime(420, t + 0.7); l.frequency.setValueAtTime(28, t); l.frequency.exponentialRampToValueAtTime(8, t + 0.7); lg.gain.value = 70; l.connect(lg).connect(x.frequency); env(g, t, 0.005, 0.8, 0.5); x.connect(g).connect(o); x.start(t); l.start(t); x.stop(t + 0.9); l.stop(t + 0.9); }],
  ['Apito', (c, o, n, t) => { for (const [a, d] of [[0, 0.18], [0.26, 0.6]]) { const x = osc(c, o, t + a, 'sine', 2300, 2300, d, 0.3, 0.01); const l = c.createOscillator(), lg = c.createGain(); l.frequency.value = 38; lg.gain.value = 180; l.connect(lg).connect(x.frequency); l.start(t + a); l.stop(t + a + d + 0.1); noise(c, o, n, t + a, d, 'bandpass', 2300, 2300, 0.12, 6); } }],
  ['Scratch', (c, o, n, t) => { [[0, 0.12, 600, 2600], [0.14, 0.1, 2600, 500], [0.27, 0.1, 500, 3000], [0.39, 0.16, 3000, 400]].forEach(([a, d, f0, f1]) => noise(c, o, n, t + a, d, 'bandpass', f0, f1, 0.9, 5)); }],
  ['Rebobinar', (c, o, n, t) => { noise(c, o, n, t, 0.9, 'bandpass', 300, 5000, 0.5, 4); osc(c, o, t, 'sawtooth', 120, 1400, 0.9, 0.1, 0.02); }],
  ['Ding dong', (c, o, n, t) => { bell(c, o, t, 659, 1.4, 0.35); bell(c, o, t + 0.5, 523, 2, 0.35); }],
  ['Contagem', (c, o, n, t) => { for (let i = 0; i < 3; i++) osc(c, o, t + i, 'sine', 880, 880, 0.14, 0.4, 0.003); osc(c, o, t + 3, 'sine', 1760, 1760, 0.7, 0.45, 0.003); }],
  ['Pop (rolha)', (c, o, n, t) => { osc(c, o, t, 'sine', 500, 1500, 0.045, 0.8, 0.001); noise(c, o, n, t + 0.04, 0.7, 'highpass', 5000, 9000, 0.2); }],
  ['Trovão', (c, o, n, t) => { noise(c, o, n, t, 0.12, 'highpass', 1500, 1500, 0.8); for (let i = 0; i < 5; i++) noise(c, o, n, t + 0.1 + i * 0.35 * Math.random() + i * 0.2, 1.4, 'lowpass', 400, 60, 0.9 - i * 0.12, 0.8, 0.05); }],
  ['Tambores', (c, o, n, t) => { for (let i = 0; i < 16; i++) { const x = t + i * 0.085 * (1 - i * 0.012); osc(c, o, x, 'sine', 170 + i * 6, 70, 0.1, 0.5 + i * 0.03, 0.002); noise(c, o, n, x, 0.05, 'bandpass', 1500, 1500, 0.2); } noise(c, o, n, t + 1.25, 1.2, 'highpass', 5000, 5000, 0.45); osc(c, o, t + 1.25, 'sine', 110, 45, 0.5, 0.9); }],
];

// ---------- frases ----------
export const PHRASES = {
  'Geral': [
    'Sua boca tá afiada, hein? Aproveita pra orar!', 'Vai orar!', 'Ê, vasooo!', 'Varãããão!', 'Varoa!',
    'Onde tu tá, crente? Tá voando nas asas dos anjos?', 'Glória a Deus, irmão! Mas desce da cadeira!', 'Tá amarrado!', 'Misericórdia!',
    'Quem tá feliz dá um glória!', 'Ô irmão, o lanche é só depois do culto!', 'Essa é a dança de Davi, pode pular!', 'Solta o glória, igreja!',
    'Irmã, guarda um pedaço de bolo pra mim!', 'Atenção! O dono do Fusca branco: o farol tá aceso!', 'Quem não dançar vai lavar a louça da cantina!',
    'Recebaaa!', 'É hoje que o crente não dorme!', 'Olha o fogo! Calma, é fogo santo!', 'Cadê o grupo de jovens? Faz barulho!',
    'Pastor, libera mais uma, que a festa tá uma bênção!', 'Quem veio só pelo salgadinho levanta a mão!', 'Eita, esse aí é crente raiz!',
    'Sai do celular, varão, e vem pra pista!', 'Tá repreendido o desânimo!', 'Aleluia! Bateu a unção da alegria!', 'Vigia, irmão! Vigia!', 'Ô glóóória!',
    'Ô, varão de Deus! Chega mais, chega mais!', 'Eita, glória! Hoje o fogo desce!', 'Tá na bênção, meu irmão?', 'A paz do Senhor, igreja! Ninguém respondeu? A paz do Senhoooor!',
    'Sai da roda dos escarnecedores e vem pra pista, varão!', 'Recebe, irmão! Recebe essa alegria!', 'Isso não é bagunça não, é alegria do Senhor!', 'Quem tá no primeiro amor dá um grito!',
    'Ô irmã, larga o WhatsApp e vem glorificar de pé!', 'Tá ligado na tomada do céu esse aí!', 'Vaso de honra não fica parado, não!', 'Queima, queima, queima! Calma, é só o fogo do Espírito!',
    'Atenção, obreiros: tem varão passando do ponto na mesa do salgado!', 'Sapatinho de fogo, irmão! Sapatinho de fogo!', 'Deus tá vendo quem não tá batendo palma!', 'O crente frio hoje sai daqui pegando fogo!',
    'Xô, tristeza! Aqui só entra alegria!', 'Ô, abençoado! Tu veio pra festa ou veio pra vigiar?', 'Segura na mão de Deus e vem dançar!', 'É mistério, meu irmão! É mistério!',
    'Sobe o louvor, desce a glória!', 'Varoa de Deus, mostra como se louva!', 'Quem tem promessa não morre! Faz barulho!', 'Tô sentindo um cheiro… é cheiro de vitória ou é o churrasco?',
    'Põe a mão no ombro do irmão do lado e diz: bora pular!', 'Desviado não, só tava descansando! Volta pra roda!', 'Ô, glória! Arrepiou até o cabelo do pastor!', 'Canta, igreja! Canta que o inimigo não aguenta!',
    'Jejum quebrado com sucesso! Pode atacar a mesa!', 'Deus é fiel! E o DJ também!', 'Irmão, isso é língua estranha ou tu tá com a boca cheia?', 'Shalom, shalom, povo de Deus!',
    'Quem ama Jesus faz barulho!', 'Irmão, isso é jejum ou é dieta?', 'Chama o diácono, que o varão se empolgou!', 'Crente não pula, crente se alegra na presença!',
  ],
  'Casamento e noivado': [
    'Vivam os noivos!', 'Pode beijar a noiva! Com respeito, varão!', 'Casou! Agora é só glória!', 'Solteiros, atenção: o buquê vem aí!',
    'Varão, agora quem manda é a varoa!', 'O que Deus uniu, ninguém separa! Nem a sogra!', 'Noivo, cadê a aliança? Não vai perder de novo!',
    'Quem é o próximo a casar? Levanta a mão!', 'Encontrou a costela, varão! Glória a Deus!', 'Ficou noivo! Agora corre pra marcar a data, varão!',
    'Isaque achou a sua Rebeca! Glória a Deus!', 'Varoa, tu é a resposta de sete anos de oração desse varão!', 'Foi Deus quem uniu! E a irmã do círculo de oração que deu uma forcinha!', 'Cordão de três dobras não se rompe fácil!',
    'Aí, solteiros: esperar no Senhor funciona, olha aí a prova!', 'O varão orou, jejuou e casou! Aleluia!', 'Noiva linda desse jeito só pode ser bênção!', 'Agora é uma só carne e uma só conta bancária!',
    'Pastor, pode repetir a parte do "até que a morte os separe"?', 'Quem ora junto permanece junto! Viva os noivos!',
  ],
  'Ano novo': [
    'Feliz ano novo, povo abençoado!', 'Cinco! Quatro! Três! Dois! Um! Feliz ano novo!', 'Esse ano é o ano da vitória!',
    'Quem vai ler a Bíblia inteira esse ano levanta a mão! Agora vai, hein?', 'Adeus, ano velho! Tá amarrado o que passou!', 'Ano novo, crente renovado!',
    'As misericórdias do Senhor se renovam! E hoje renovou o ano também!', 'Até aqui nos ajudou o Senhor! Ebenézer!', 'Esse ano eu não falto nenhum culto! Amém ou ai de mim?', 'O que não deu certo ano passado, tá amarrado! Bola pra frente!',
    'Virou o ano, irmão! Vira a chave também!', 'Ano de porta aberta, igreja! Quem crê dá glória!',
  ],
  'Chás e festas': [
    'Abre o presente, irmã!', 'Quem errar a brincadeira paga um hino!', 'Vem aí mais um varãozinho! Glória a Deus!', 'Vem aí mais uma varoazinha! Glória a Deus!',
    'Parabéns pra você, nessa data abençoada!', 'O bolo tá liberado! Em ordem e com decência, irmãos!', 'Chá de panela abençoado! Quem deu panela de pressão é crente de fé!',
    'Bate palma quem ama o aniversariante!',
    'Mais um ano de vida! Presente de Deus!', 'Chá de bebê abençoado! Herança do Senhor chegando!', 'Quem trouxe fralda pequena vai ter que trocar a primeira!', 'Irmãs, a brincadeira é com decência e ordem, hein?',
    'É festa na casa do justo! Tem júbilo e tem salgadinho!', 'Parabéns, vaso de Deus! Que venham mais cem anos!', 'Chá de panela: a varoa ganha panela e o varão ganha comida!', 'Atenção, cantina: pode liberar o refrigerante dos irmãos!',
  ],
};

export const phraseId = t => { let h = 2166136261; for (const ch of t) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return 'f' + (h >>> 0).toString(36); };
export const VOICE_STYLES = { normal: ['Normal', 1, 1], locutor: ['Locutor', 0.78, 0.9], esquilo: ['Esquilo', 1.45, 1.05], devagar: ['Câmera lenta', 0.9, 0.6] };

export class Fun {
  constructor(engine, local) { this.e = engine; this.local = local; this.cache = new Map(); this.style = 'normal'; this.voice = ''; this.echo = true; this.duck = 0.14; }
  out() { return this.echo ? this.e.sfx2 : this.e.sfx; }
  play(i) { const c = this.e.ctx; SFX[i][1](c, this.out(), this.e.noise, c.currentTime + 0.02); }
  async voices() {
    if (this.local) { try { const d = await (await fetch('/api/voices')).json(); if (d.voices?.length) return d.voices.map(v => typeof v === 'string' ? { id: v, name: v + ' (Mac)' } : v); } catch { } }
    const list = () => speechSynthesis.getVoices().filter(v => /^pt/i.test(v.lang)).map(v => ({ id: v.name, name: v.name }));
    if (!('speechSynthesis' in window)) return [];
    let v = list(); if (!v.length) { await new Promise(r => { speechSynthesis.onvoiceschanged = r; setTimeout(r, 800); }); v = list(); }
    return v;
  }
  // frases que têm gravação (para o locutor automático)
  async recorded() { this.idx ||= await fetch('voz/index.json').then(r => r.ok ? r.json() : []).catch(() => []); return this.idx; }
  async load(id) {
    let buf = this.cache.get(id);
    if (!buf) { buf = await this.e.ctx.decodeAudioData(await (await fetch(`voz/${id}.mp3`)).arrayBuffer()); this.cache.set(id, buf); }
    return buf;
  }
  // fala gravada que termina exatamente em `end` (relógio do áudio); a música baixa e volta na hora da entrada
  sayUntil(buf, end) {
    const e = this.e, c = e.ctx, start = end - buf.duration - 0.12;
    if (start < c.currentTime + 0.15) return null;
    const s = c.createBufferSource(), g = c.createGain(); s.buffer = buf; g.gain.value = 1.5; s.connect(g).connect(this.out());
    const d = e.duck.gain; d.cancelScheduledValues(start - 0.3);
    d.setTargetAtTime(Math.max(this.duck, 0.22), start - 0.25, 0.08); d.setTargetAtTime(1, end - 0.1, 0.03);
    s.start(start);
    return { stop: () => { try { s.stop(); } catch { } d.cancelScheduledValues(c.currentTime); d.setTargetAtTime(1, c.currentTime, 0.1); } };
  }
  async say(text) {
    const [, pitch, rate] = VOICE_STYLES[this.style], e = this.e, c = e.ctx;
    // voz gravada (pasta voz/): fala de gente, com emoção. Só usa a voz sintética para frases sem gravação.
    if (!this.voice) {
      try {
        this.idx ||= await fetch('voz/index.json').then(r => r.ok ? r.json() : []).catch(() => []);
        const id = phraseId(text);
        if (this.idx.includes(id)) {
          let buf = this.cache.get(id);
          if (!buf) { buf = await c.decodeAudioData(await (await fetch(`voz/${id}.mp3`)).arrayBuffer()); this.cache.set(id, buf); }
          const s = c.createBufferSource(), g = c.createGain(); s.buffer = buf; s.playbackRate.value = this.style === 'normal' ? 1 : pitch * (this.style === 'devagar' ? 0.75 : 1); g.gain.value = 1.5;
          s.connect(g).connect(this.out()); e.setDuck(true, this.duck); s.onended = () => { if (!e.micStream) e.setDuck(false); }; s.start(c.currentTime + 0.12);
          return 'gravada';
        }
      } catch (err) { console.warn(err); }
    }
    // modo local no Mac: a voz é gerada em arquivo e entra no motor (ganha eco/reverb e sai na gravação)
    if (this.local) {
      try {
        const key = this.voice + '|' + text;
        let buf = this.cache.get(key);
        if (!buf) {
          const r = await fetch(`/api/say?text=${encodeURIComponent(text)}&voice=${encodeURIComponent(this.voice)}`);
          if (!r.ok) throw new Error('say');
          buf = await c.decodeAudioData(await r.arrayBuffer()); this.cache.set(key, buf);
        }
        const s = c.createBufferSource(), g = c.createGain(); s.buffer = buf; s.playbackRate.value = pitch * (this.style === 'devagar' ? 0.75 : 1); g.gain.value = 1.6;
        s.connect(g).connect(this.out()); e.setDuck(true, this.duck); s.onended = () => { if (!e.micStream) e.setDuck(false); }; s.start();
        return 'local';
      } catch { this.local = false; }
    }
    if (!('speechSynthesis' in window)) return null;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text); u.lang = 'pt-BR'; u.pitch = Math.min(2, pitch * (pitch > 1 ? 1.3 : 0.7 + 0.3 * pitch)); u.rate = rate; u.volume = 1;
    const v = speechSynthesis.getVoices().find(x => x.name === this.voice) || speechSynthesis.getVoices().find(x => /^pt.BR/i.test(x.lang)) || speechSynthesis.getVoices().find(x => /^pt/i.test(x.lang));
    if (v) u.voice = v;
    if (e.ctx) { e.setDuck(true, this.duck); u.onend = u.onerror = () => { if (!e.micStream) e.setDuck(false); }; }
    speechSynthesis.speak(u);
    return v ? 'web' : 'web-sem-voz';
  }
}
