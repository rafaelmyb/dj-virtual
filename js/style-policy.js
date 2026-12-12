export const styleKey = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

export function belongsToStyle(track, selected) {
  return !!styleKey(selected) && styleKey(track.style) === styleKey(selected);
}

export function selectExclusiveStyle(taste, name) {
  for (const style of Object.values(taste.s.styles)) style.active = false;
  if (name) taste.style(name).active = true;
}

export function isDemoTrack(track) {
  return /^Gerador Demo - .+\.wav$/i.test(track.fileName || '') || styleKey(track.artist) === 'gerador demo';
}
