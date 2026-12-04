import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('..', import.meta.url));
const binary = fileURLToPath(new URL('../../../target/debug/mast-next-dev-bridge', import.meta.url));
try { await access(binary); } catch {
  console.error('Build mast-next-dev-bridge in the worktree target directory before running dev:real.');
  process.exit(1);
}
const bridge = spawn(binary, [], { cwd: app, stdio: 'inherit' });
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5182', '--strictPort'], {
  cwd: app, stdio: 'inherit', env: { ...process.env, VITE_MAST_API: 'bridge' },
});
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  bridge.kill('SIGTERM');
  vite.kill('SIGTERM');
  Promise.all([bridge, vite].map(child => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once('exit', resolve);
  }))).finally(() => process.exit(code));
}
for (const child of [bridge, vite]) {
  child.on('error', error => { console.error(error.message); stop(1); });
  child.on('exit', (code, signal) => stop(signal ? 1 : (code ?? 1)));
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
