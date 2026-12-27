import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const run = (file, ...args) => {
  const { status } = spawnSync(process.execPath, [path.join(root, 'node_modules', file), ...args], { cwd: root, stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
};
fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
run('typescript/bin/tsc', '-p', 'tsconfig.server.json');
run('vite/bin/vite.js', 'build');
// The reader for PDFs fetches these when a document needs them: letters it does not bring along, and rare kinds of pictures.
for (const part of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) fs.cpSync(path.join(root, 'node_modules/pdfjs-dist', part), path.join(root, 'dist/web/pdf', part), { recursive: true });
