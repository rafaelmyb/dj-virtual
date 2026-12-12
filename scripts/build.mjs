import { cpSync, mkdirSync, rmSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
// O runtime Python não inclui o Node disponível durante o build da Vercel.
// Empacota esse executável para o yt-dlp executar os scripts EJS em produção.
mkdirSync('vendor', { recursive: true });
cpSync(process.execPath, 'vendor/node');
chmodSync('vendor/node', 0o755);
console.log('JavaScript para yt-dlp:', execFileSync('vendor/node', ['--version'], { encoding: 'utf8' }).trim());
rmSync('public', { recursive: true, force: true });
mkdirSync('public');
for (const asset of ['index.html', 'css', 'js', 'voz']) {
  cpSync(asset, `public/${asset}`, { recursive: true });
}
console.log('Interface e áudios preparados em public/');
