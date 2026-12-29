// Stands in for the program "docker". What it knows is in the folder that the test made: see fake-docker.ts.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const [dir, ...args] = process.argv.slice(2);
const [what, how] = args;
const fail = (text, code = 1) => { process.stderr.write(`${text}\n`); process.exit(code); };
if (what === 'context') console.log(`unix://${path.join(dir, '.docker/run/docker.sock')}`);
else if (what === 'desktop' && how === 'status') setTimeout(() => console.log(JSON.stringify({ Status: fs.readFileSync(path.join(dir, 'status'), 'utf8') })), fs.existsSync(path.join(dir, 'think')) ? Number(fs.readFileSync(path.join(dir, 'think'), 'utf8')) : 0);
else if (what === 'desktop') http.request({ socketPath: path.join(dir, 'control.sock'), path: `/${how}`, method: 'POST' }, (res) => { let text = ''; res.on('data', (d) => { text += d; }).on('end', () => { if (res.statusCode !== 200) fail(text); }); }).on('error', (e) => fail(e.message)).end();
else if (what === 'exec') {
  // docker exec -it -e TERM=… <id> sh -c …
  const id = args[4];
  const { name, shell } = JSON.parse(fs.readFileSync(path.join(dir, 'names'), 'utf8'))[id] ?? fail(`Error response from daemon: No such container: ${id}`);
  if (!shell) fail('OCI runtime exec failed: exec failed: unable to start container process: exec: "sh": executable file not found in $PATH', 127);
  process.exit(spawnSync('/bin/sh', ['-i'], { stdio: 'inherit', cwd: dir, env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', PS1: `root@${name}:/app# ` } }).status ?? 1);
} else fail(`unknown: ${args.join(' ')}`);
