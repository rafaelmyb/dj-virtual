export function libraryState(tracks) {
  const ready = tracks.filter(t => t.status === 'ok' && t.analysis);
  const pending = tracks.filter(t => t.status === 'queued' || t.status === 'analyzing');
  const failed = tracks.filter(t => t.status === 'error');
  const phase = ready.length ? 'ready' : pending.length ? 'pending' : failed.length ? 'error' : 'empty';
  const message = phase === 'pending' ? 'Preparando as músicas. O progresso aparece na biblioteca.'
    : phase === 'error' ? (failed[0].msg || 'Não foi possível preparar o áudio. Tente novamente ou adicione o arquivo.')
    : 'Adicione músicas ou gere as faixas demo';
  return { ready, pending, failed, phase, message };
}

export function restoreTrack(track) {
  // Falhas são terminais até o usuário solicitar nova tentativa.
  if (track.status === 'error' || (track.status === 'ok' && track.analysis?.v === 5)) return track;
  return { ...track, status: 'queued', analysis: undefined };
}
