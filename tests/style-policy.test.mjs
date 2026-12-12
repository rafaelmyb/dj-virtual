import test from 'node:test';
import assert from 'node:assert/strict';
import { Taste } from '../js/taste.js';
import { Engine } from '../js/engine.js';
import { belongsToStyle, selectExclusiveStyle, isDemoTrack } from '../js/style-policy.js';
import * as store from '../js/store.js';

const analysis = { v: 5, bpm: 124, energy: .6, brightness: 1000, bassiness: .4,
  danceability: 3, onsetRate: 2, loudness: -15, camelotNum: 8, minor: true };
const song = (id, style) => ({ id, style, artist: 'Teste', analysis });

test('o piloto nunca escolhe outra categoria mesmo sem candidatas do estilo', () => {
  const taste = new Taste(); selectExclusiveStyle(taste, 'Louvor e adoração');
  const outside = song('outside', 'Eletrônica'), inside = song('inside', 'Louvor e adoração');
  taste.like(outside);
  assert.equal(taste.pickNext(null, [outside]), null);
  for (let i = 0; i < 30; i++) assert.equal(taste.pickNext(null, [outside, inside]).t.id, 'inside');
  assert.equal(taste.pickNext(inside, [outside, inside]), null);
});

test('trocar o estilo mantém só uma seleção e exclui faixas sem categoria', () => {
  const taste = new Taste();
  selectExclusiveStyle(taste, 'Worship'); selectExclusiveStyle(taste, 'Forró gospel');
  assert.deepEqual(taste.activeStyles(), ['forro gospel']);
  assert.equal(belongsToStyle(song('x', 'Forro gospel'), 'Forró gospel'), true);
  assert.equal(belongsToStyle(song('x', ''), 'Forró gospel'), false);
  assert.equal(belongsToStyle(song('x', 'Worship'), ''), false);
});

test('limpeza arquiva demos e preserva o arquivo para restauração', async () => {
  const demo = { id: 'demo', artist: 'Gerador Demo', title: 'Maré Alta' };
  const personal = { id: 'personal', artist: 'Outro artista', title: 'Maré Alta' };
  assert.equal(isDemoTrack(demo), true); assert.equal(isDemoTrack(personal), false);
  await store.putTrack(demo); await store.putTrack(personal);
  await store.putFile(demo.id, new Blob(['demo']));
  await store.archiveDemos([demo]);
  assert.deepEqual((await store.getTracks()).map(t => t.id), ['personal']);
  assert.equal((await store.getKV('archivedDemoTracks'))[0].id, 'demo');
  assert.equal(await (await store.getFile('demo')).text(), 'demo');
});

test('trocar a seleção interrompe os dois decks e os efeitos da transição', () => {
  const engine = new Engine(), calls = [];
  engine.ctx = { currentTime: 12 };
  engine.trans = { extra: [{ stop: t => calls.push(['effect', t]) }] };
  engine.next = { track: song('x', 'Worship') };
  engine.decks = [0, 1].map(i => ({ unload: () => calls.push(['unload', i]), reset: () => {} }));
  engine.stopAll();
  assert.equal(engine.next, null); assert.equal(engine.trans, null);
  assert.deepEqual(calls, [['effect', 12], ['unload', 0], ['unload', 1]]);
});
