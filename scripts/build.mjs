import { cpSync, mkdirSync, rmSync } from 'node:fs';
rmSync('public', { recursive: true, force: true });
mkdirSync('public');
for (const asset of ['index.html', 'css', 'js', 'voz']) {
  cpSync(asset, `public/${asset}`, { recursive: true });
}
console.log('Interface e áudios preparados em public/');
