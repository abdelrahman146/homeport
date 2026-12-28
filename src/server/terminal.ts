import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http, { type IncomingMessage, type Server } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { doorFor, isKnownHost, isSameOrigin } from './access.ts';
import type { Config } from './config.ts';
import { log } from './log.ts';
import { paths } from './paths.ts';

export const COOKIE = 'homeport';
const cookieOf = (req: IncomingMessage) => req.headers.cookie?.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

/** Only the admin gets a terminal. */
export const terminalFor = (config: Pick<Config, 'terminal' | 'admin'>, token: string | undefined) => doorFor(config.terminal, config.admin, token);

const ask = (socketPath: string) => new Promise<void>((resolve) => { const req = http.request({ socketPath, path: '/quit', method: 'POST' }, (res) => { res.resume().once('end', resolve); }); req.once('error', () => resolve()).end(); });
/** A process of its own that holds terminals. The number in its name goes up when what is said over it changes, so that a new page never talks to an old process. */
class Host {
  private readonly file: string; private readonly kind: string; private readonly log: string;
  private starting: Promise<void> | null = null;
  constructor(kind: string, number: number, logName: string) { this.kind = kind; this.file = path.join(paths.run, `${kind}-${number}.sock`); this.log = path.join(paths.logs, logName); }
  private reach() { return new Promise<net.Socket | null>((resolve) => { const s = net.connect(this.file); s.once('connect', () => { s.removeAllListeners('error'); resolve(s); }).once('error', () => resolve(null)); }); }
  /** Starts the process, unless it is there from before. */
  private async begin() {
    if (process.platform !== 'win32') fs.rmSync(this.file, { force: true }); // nobody answers there any more
    for (const old of fs.readdirSync(paths.run)) if (old.startsWith(`${this.kind}-`) && /-\d+\.sock$/.test(old)) await ask(path.join(paths.run, old)); // of an older version, which no page can reach
    const own = path.extname(import.meta.filename);
    const out = fs.openSync(this.log, 'w', 0o600);
    const child = spawn(process.execPath, [...process.execArgv.filter((a) => !a.startsWith('--watch')), path.join(import.meta.dirname, `terminal-host${own}`), this.file, this.kind], { detached: true, stdio: ['ignore', out, out], cwd: own === '.ts' ? process.cwd() : paths.home });
    fs.closeSync(out);
    child.unref();
    let ended = false;
    child.once('exit', () => { ended = true; }).once('error', () => { ended = true; });
    for (let i = 0; i < 100 && !ended; i++) { const there = await this.reach(); if (there) { there.destroy(); return; } await new Promise((r) => setTimeout(r, 50)); }
    throw new Error(`The terminal did not start. ${fs.readFileSync(this.log, 'utf8').trim().slice(-600)}`);
  }
  async connect() {
    const there = await this.reach();
    if (there) return there;
    await (this.starting ??= this.begin().finally(() => { this.starting = null; }));
    return this.reach();
  }
  /** Ends everything in it. */
  quit() { return ask(this.file); }
}
const terminals = new Host('tty', 2, 'terminal.log');
/** What Code runs. */
const runs = new Host('code', 1, 'code.log');
/** The shells inside of containers. */
const inside = new Host('docker', 1, 'docker.log');
/** Ends every terminal, and everything that was run. */
export const quitTerminals = () => Promise.all([terminals.quit(), runs.quit(), inside.quit()]);
/** Which address leads to which of them, and what in the config opens it. */
const PLACES: Record<string, ['terminal' | 'code' | 'docker', Host]> = { '/api/terminal': ['terminal', terminals], '/api/code/runs': ['code', runs], '/api/docker/shells': ['docker', inside] };

export function serveTerminal(server: Server, config: () => Config, hosts: () => string[]) {
  const open = new Map<Duplex, () => boolean>();
  const refuse = (socket: Duplex, status: number) => socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const { host, origin } = req.headers;
    if (!isKnownHost(host, hosts())) return refuse(socket, 403);
    const place = Object.hasOwn(PLACES, req.url ?? '') ? PLACES[req.url!] : undefined;
    if (!place) return refuse(socket, 404);
    const [what, host_] = place;
    // Any website may open a WebSocket to any address, and the browser only says where it came from. So that has to be there, and be this page.
    if (!origin || !isSameOrigin(origin, host)) return refuse(socket, 403);
    const token = cookieOf(req);
    const door = () => doorFor(config()[what], config().admin, token);
    const may = door();
    if (may !== 'open') return refuse(socket, may ? 401 : 404);
    host_.connect().then((there) => {
      if (!there) throw new Error('The terminal does not answer.');
      if (socket.destroyed) { there.destroy(); return; }
      open.set(socket, () => door() === 'open');
      log.info(`${what}.opened`);
      there.write(`GET / HTTP/1.1\r\nHost: localhost\r\n${['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version'].map((h) => `${h}: ${String(req.headers[h] ?? '')}\r\n`).join('')}\r\n`);
      if (head.length) there.write(head);
      there.pipe(socket).pipe(there);
      there.on('error', () => socket.destroy()).on('close', () => socket.destroy());
      socket.on('close', () => { open.delete(socket); there.destroy(); });
    }).catch((error: unknown) => { log.error(`${what}.failed`, { error }); refuse(socket, 502); });
  });
  return {
    /** Closes those that may not be there any more: after a new password, or when a session is over. */
    check() {
      for (const [socket, may] of open) if (!may()) socket.destroy();
      if (!config().terminal) void terminals.quit();
      if (!config().code) void runs.quit();
      if (!config().docker) void inside.quit();
    },
    /** The terminals themselves go on. */
    close() { for (const socket of open.keys()) socket.destroy(); },
  };
}
