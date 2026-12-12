import test from 'node:test';
import assert from 'node:assert/strict';
import { libraryState, restoreTrack } from '../js/library-state.js';

test('download bloqueado não é apresentado como análise em andamento', () => {
  const t = { status: 'error', msg: 'O YouTube bloqueou o áudio.' };
  const state = libraryState([t]);
  assert.equal(state.phase, 'error');
  assert.equal(state.pending.length, 0);
  assert.equal(state.message, t.msg);
  assert.equal(restoreTrack(t).status, 'error');
});

test('análise interrompida retoma ao recarregar, sem reprocessar falhas', () => {
  assert.equal(restoreTrack({ status: 'analyzing' }).status, 'queued');
  assert.equal(libraryState([{ status: 'queued' }]).phase, 'pending');
});

test('uma faixa com falha não impede tocar outra pronta', () => {
  const state = libraryState([{ status: 'error' }, { status: 'ok', analysis: { v: 5 } }]);
  assert.equal(state.phase, 'ready');
  assert.equal(state.ready.length, 1);
});
