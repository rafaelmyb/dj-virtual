import { cpSync, mkdirSync, rmSync, chmodSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
// O runtime Python não inclui o Node disponível durante o build da Vercel.
// Empacota esse executável para o yt-dlp executar os scripts EJS em produção.
mkdirSync('vendor', { recursive: true });
if (process.platform === 'linux' && process.arch === 'x64') {
  // Node 22 LTS ocupa menos espaço que o Node 26 do build, respeitando o limite
  // de tamanho da função Python. Valida o arquivo com o manifesto oficial.
  const base = 'https://nodejs.org/dist/latest-v22.x/';
  const sums = await fetch(base + 'SHASUMS256.txt');
  if (!sums.ok) throw new Error('Não foi possível consultar o manifesto do Node');
  const entry = (await sums.text()).split('\n').map(s => s.trim().split(/\s+/))
    .find(([, name]) => /^node-v22\.\d+\.\d+-linux-x64\.tar\.xz$/.test(name || ''));
  if (!entry) throw new Error('Node 22 para Linux não encontrado');
  const [expected, name] = entry;
  const response = await fetch(base + name);
  if (!response.ok) throw new Error('Não foi possível baixar o Node');
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(archive).digest('hex') !== expected) throw new Error('Checksum do Node inválido');
  writeFileSync('vendor/node.tar.xz', archive);
  execFileSync('tar', ['-xJf', 'vendor/node.tar.xz', '--strip-components=2', '-C', 'vendor', name.replace(/\.tar\.xz$/, '') + '/bin/node']);
  rmSync('vendor/node.tar.xz');
} else {
  cpSync(process.execPath, 'vendor/node');
}
chmodSync('vendor/node', 0o755);
console.log('JavaScript para yt-dlp:', execFileSync('vendor/node', ['--version'], { encoding: 'utf8' }).trim());
rmSync('public', { recursive: true, force: true });
mkdirSync('public');
for (const asset of ['index.html', 'css', 'js', 'voz']) {
  cpSync(asset, `public/${asset}`, { recursive: true });
}
console.log('Interface e áudios preparados em public/');
