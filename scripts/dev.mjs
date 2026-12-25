// Runs Homeport from source and Vite with hot reload, with its own home folder. Without Tailscale and without starting at login.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const home = process.env.HOMEPORT_HOME ?? path.join(os.homedir(), '.homeport-dev');
fs.mkdirSync(home, { recursive: true });
if (!fs.existsSync(path.join(home, 'config.yaml'))) fs.writeFileSync(path.join(home, 'config.yaml'), 'name: Homeport dev\nport: 4710\ntailscale: false\napps: {}\n', { mode: 0o600 });
const env = { ...process.env, HOMEPORT_DEV: '1', HOMEPORT_HOME: home };
const start = (args) => spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
const children = [start(['--import', 'tsx', '--watch-path=src/server', '--watch-path=src/shared', 'src/server/main.ts']), start([path.join('node_modules', 'vite', 'bin', 'vite.js')])];
const stop = () => { for (const c of children) c.kill(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const c of children) c.on('exit', stop);
