import { type ChildProcess, execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from './config.ts';
import { log } from './log.ts';
import { paths, writeFileAtomic } from './paths.ts';

export function findProgram(name: string, places: string[] = []) {
  for (const dir of [...(process.env.PATH ?? '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/sbin']) if (dir) places.push(path.join(dir, name));
  return places.find((file) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } }) ?? null;
}
export const findNginx = () => findProgram('nginx');

/** The dashboard is behind nginx, on the port after it. */
export const dashboardPort = (config: Pick<Config, 'port'>) => config.port + 1;

const quote = (text: string) => `"${text.replace(/["\\]/g, '\\$&')}"`;
export function render(config: Pick<Config, 'port' | 'apps'>, hosts: string[], withExtra = true) {
  const temp = ['client_body', 'proxy', 'fastcgi', 'uwsgi', 'scgi'].map((n) => `  ${n}_temp_path ${quote(path.join(paths.run, 'tmp', n))};`).join('\n');
  const apps = Object.entries(config.apps).map(([id, app]) => `
    # ${app.name.replace(/[^\p{L}\p{N} .-]/gu, '')}
    location = /apps/${id} { return 308 /apps/${id}/$is_args$args; }
    location /apps/${id}/ {
      proxy_pass http://127.0.0.1:${app.port}/;
      proxy_set_header X-Forwarded-Prefix /apps/${id};
      include proxy.conf;
      error_page 502 @down;
    }`).join('\n');
  return `# Written by Homeport from config.yaml. Changes in here are lost; put your own rules in extra/.
daemon off;
pid ${quote(paths.nginxPid)};
error_log ${quote(path.join(paths.logs, 'nginx.log'))} warn;
events { worker_connections 1024; }
http {
  access_log off;
  server_tokens off;
${temp}
  map $http_upgrade $connection_upgrade { default upgrade; '' ''; }
  # Tailscale ends the encryption and says so.
  map $http_x_forwarded_proto $proto { default $scheme; https https; }

  # Any name that is not this computer's own.
  server {
    listen 127.0.0.1:${config.port} default_server;
    default_type text/plain;
    return 403 "Homeport does not know this address. To allow it, add the name to \\"hosts\\" in config.yaml.\\n";
  }
  server {
    listen 127.0.0.1:${config.port};
    server_name ${hosts.join(' ')};
    absolute_redirect off;
    client_max_body_size 0;
${apps}

    location / {
      proxy_pass http://127.0.0.1:${dashboardPort(config)};
      include proxy.conf;
    }
    # Nothing listens there. The dashboard says so, at the address of the app.
    location @down {
      proxy_pass http://127.0.0.1:${dashboardPort(config)};
      proxy_method GET;
      proxy_pass_request_body off;
      include proxy.conf;
      proxy_set_header Content-Length "";
    }
${withExtra ? '    include extra/*.conf;\n' : ''}  }
}
`;
}
/** Shared by every place that hands a request on: live connections, large uploads and long answers pass through as they come. */
const PROXY = `# Written by Homeport.
proxy_http_version 1.1;
proxy_set_header Host $http_host;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $proto;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $connection_upgrade;
proxy_buffering off;
proxy_request_buffering off;
proxy_read_timeout 1h;
proxy_send_timeout 1h;
`;

const clean = (text: string) => text.split('\n').find((l) => /\[(emerg|alert|crit|error)\]/.test(l))?.replace(/^.*?\[\w+\]\s*(\d+#\d+:\s*)?/, '').trim() ?? text.trim().split('\n').at(-1) ?? '';

/** After a crash of Homeport its nginx can still be there and hold the port. */
export async function endLeftover() {
  let pid = 0;
  try { pid = Number(fs.readFileSync(paths.nginxPid, 'utf8')); } catch { return; }
  const isOurs = () => pid > 0 && spawnSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout.includes(paths.nginxConfig);
  if (!isOurs()) return;
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 30 && isOurs(); i++) await new Promise((r) => setTimeout(r, 100));
}

/** Runs nginx as a part of Homeport, with its own config, and starts it again when it ends by itself. */
export class Gateway {
  problem: string | null = null;
  private child: ChildProcess | null = null;
  private stopping = false;
  private fails = 0;

  /** Uses a new config if nginx accepts it. Returns what is wrong with it otherwise, and goes on with the one before. */
  async apply(text: string): Promise<string | null> {
    const nginx = findNginx();
    if (!nginx) return (this.problem = 'nginx is not installed. Run: homeport setup');
    writeFileAtomic(path.join(paths.nginx, 'proxy.conf'), PROXY);
    const trial = path.join(paths.nginx, 'trial.conf');
    writeFileAtomic(trial, text);
    const wrong = await new Promise<string | null>((resolve) => execFile(nginx, ['-t', '-q', '-p', paths.nginx, '-c', trial], (error, _, stderr) => resolve(error ? clean(stderr) || error.message : null)));
    if (wrong) { fs.rmSync(trial, { force: true }); return wrong; }
    fs.renameSync(trial, paths.nginxConfig);
    if (this.child) this.child.kill('SIGHUP'); else await this.start(nginx);
    return null;
  }

  private async start(nginx: string) {
    await endLeftover();
    if (this.stopping) return;
    const child = spawn(nginx, ['-p', paths.nginx, '-c', paths.nginxConfig], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
    this.child = child;
    const began = Date.now();
    child.once('error', (error) => { stderr = error.message; });
    child.once('close', (code) => {
      this.child = null;
      if (this.stopping) return;
      this.fails = Date.now() - began > 60_000 ? 1 : this.fails + 1;
      this.problem = `nginx ended: ${clean(stderr) || `code ${code}`}`;
      log.error('nginx.ended', { code, stderr });
      setTimeout(() => { if (!this.child) void this.start(nginx); }, Math.min(30, 2 ** (this.fails - 1)) * 1000);
    });
    setTimeout(() => { if (this.child === child) this.problem = null; }, 3000).unref();
  }

  async stop() {
    this.stopping = true;
    const { child } = this;
    if (!child) return;
    await new Promise<void>((resolve) => { child.once('close', () => resolve()); child.kill('SIGTERM'); setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3000).unref(); });
  }
}
