import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { DockerState } from '../shared/docker.ts';
import { type Env, canRun, userEnv, which } from './env.ts';
import { log } from './log.ts';
import { clearDocker } from './programs.ts';

/** What Docker says no to, with its own words. */
export class Refused extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

// ---------- where Docker is
interface Found { cli: string | null; env: Env; socket: string | null; /** Docker Desktop, which can be started and stopped from outside. */ desktop: boolean; /** The address of a Docker on another computer. */ away: string | null }
const home = os.homedir();
const PROGRAMS = ['/usr/local/bin/docker', '/opt/homebrew/bin/docker', path.join(home, '.docker/bin/docker'), '/Applications/Docker.app/Contents/Resources/bin/docker'];
const SOCKETS = [path.join(home, '.docker/run/docker.sock'), '/var/run/docker.sock', path.join(home, '.orbstack/run/docker.sock'), path.join(home, '.colima/default/docker.sock')];
const run = (cli: string, args: string[], env: Env, timeout = 8000) => new Promise<string>((resolve, reject) => execFile(cli, args, { env, timeout }, (error, out, says) => { if (error) reject(new Error(says.trim() || out.trim() || error.message)); else resolve(out.trim()); }));
const endOf = (file: string) => { try { return fs.realpathSync(file); } catch { try { return fs.readlinkSync(file); } catch { return file; } } };

/** The Docker that the user's own terminal talks to. HOMEPORT_DOCKER names another program, for tests. */
async function find(): Promise<Found> {
  const env = await userEnv();
  const cli = process.env.HOMEPORT_DOCKER ?? which('docker', env) ?? PROGRAMS.find(canRun) ?? null;
  const said = cli ? await run(cli, ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], env).catch(() => '') : '';
  const away = /^(tcp|ssh|https?):/.test(said) ? said : null;
  const named = said.startsWith('unix://') ? said.slice(7) : null;
  const socket = away ? null : process.env.HOMEPORT_DOCKER || (named && fs.existsSync(named)) ? named : (SOCKETS.find((s) => fs.existsSync(s)) ?? named);
  return { cli, env, socket, desktop: !!socket && /\/\.docker\/(run|desktop)\//.test(endOf(socket)), away };
}
let known: { at: number; it: Promise<Found> } | null = null;
const where = (oldest: number) => { if (!known || Date.now() - known.at > oldest) known = { at: Date.now(), it: find() }; return known.it; };

// ---------- asking it
interface Ask { method?: string; timeout?: number; /** Stops reading after so many bytes. */ most?: number; /** Is sent along as JSON. */ body?: object; /** Hears each piece as it comes. */ each?: (part: Buffer) => void; signal?: AbortSignal }
const request = (socketPath: string, address: string, { method = 'GET', timeout = 30_000, most = Infinity, body: sent, each, signal }: Ask = {}) => new Promise<Buffer>((resolve, reject) => {
  const text = sent && JSON.stringify(sent);
  const req = http.request({ socketPath, path: address, method, headers: { Host: 'docker', ...(text && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }) }, timeout, signal }, (res) => {
    const parts: Buffer[] = []; let size = 0;
    const done = () => {
      const body = Buffer.concat(parts);
      if (res.statusCode! < 400) { resolve(body); return; }
      let why = body.toString(); try { why = (JSON.parse(why) as { message: string }).message; } catch { /* as it is */ }
      reject(new Refused(res.statusCode!, why));
    };
    res.on('data', (part: Buffer) => { if (each && res.statusCode! < 400) { each(part); return; } parts.push(part); size += part.length; if (size > most) { done(); req.destroy(); } }).once('end', done).once('error', reject);
  });
  req.once('timeout', () => req.destroy(new Error('Docker does not answer.'))).once('error', reject).end(text);
});
/** The version of its API these files were written for. A newer Docker still speaks it, and an older one speaks its own. */
const API = 51;
const minor = (version: string) => Number(version.split('.')[1]);
let prefix = '';
async function awake(socket: string) {
  try {
    const { ApiVersion, MinAPIVersion } = JSON.parse(String(await request(socket, '/version', { timeout: 3000 }))) as { ApiVersion: string; MinAPIVersion: string };
    prefix = minor(ApiVersion) > API && minor(MinAPIVersion) <= API ? `/v1.${API}` : '';
    return true;
  } catch { return false; }
}
export async function ask(address: string, options?: Ask) {
  const { socket } = await where(60_000 * 5);
  if (!socket) throw new Error('Docker is not running.');
  return request(socket, prefix + address, options);
}
/** The answer itself, to be read while it comes. Whoever asks has to read all of it, or end it. */
export async function open(address: string, { method = 'GET', timeout = 30_000 }: Ask = {}): Promise<http.IncomingMessage> {
  const { socket } = await where(60_000 * 5);
  if (!socket) throw new Error('Docker is not running.');
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    let answered = false; // after that it may take as long as a phone needs to download it
    const req = http.request({ socketPath: socket, path: prefix + address, method, headers: { Host: 'docker' }, timeout }, (r) => { answered = true; resolve(r); });
    req.on('timeout', () => { if (!answered) req.destroy(new Error('Docker does not answer.')); }).on('error', reject).end();
  });
  if (res.statusCode! < 400) return res;
  let why = ''; for await (const part of res) why += String(part);
  try { why = (JSON.parse(why) as { message: string }).message; } catch { /* as it is */ }
  throw new Refused(res.statusCode!, why || 'Docker says no.');
}
/** Docker sends pieces of both outputs of a program, each with its length in front. One with a terminal sends plain text, and then this is null. */
export function outputsOf(all: Buffer): [out: Buffer, wrong: Buffer] | null {
  const split = (at: number) => all.length - at >= 8 && all[at]! <= 2 && all[at + 1] === 0 && all[at + 2] === 0 && all[at + 3] === 0;
  if (all.length && !split(0)) return null;
  const parts: [Buffer[], Buffer[]] = [[], []];
  for (let at = 0; split(at);) { const size = all.readUInt32BE(at + 4); parts[all[at] === 2 ? 1 : 0].push(all.subarray(at + 8, at + 8 + size)); at += 8 + size; }
  return [Buffer.concat(parts[0]), Buffer.concat(parts[1])];
}
/** Runs a program inside of a container that is running, and waits for its end. */
export async function runIn(id: string, Cmd: string[], timeout = 15_000): Promise<{ code: number; out: Buffer }> {
  const { Id } = JSON.parse(String(await ask(`/containers/${id}/exec`, { method: 'POST', body: { AttachStdout: true, AttachStderr: true, User: '0', WorkingDir: '/', Cmd } }))) as { Id: string };
  const said = await ask(`/exec/${Id}/start`, { method: 'POST', body: { Detach: false, Tty: false }, timeout, most: 64e6 });
  let how = { ExitCode: null as number | null };
  for (let i = 0; i < 20 && how.ExitCode === null; i++) { if (i) await new Promise((r) => setTimeout(r, 25)); how = await get(`/exec/${Id}/json`); } // it can say so a moment later
  return { code: how.ExitCode ?? 0, out: outputsOf(said)?.[0] ?? Buffer.alloc(0) };
}
export const get = async <T>(address: string, options?: Ask) => JSON.parse(String(await ask(address, options))) as T;
export const drop = (address: string) => ask(address, { method: 'DELETE', timeout: 10 * 60_000 });
/** Docker's own words, where they help, and plainer ones where they do not. */
export function plain(error: unknown) {
  const text = (error as Error).message.trim();
  if (!(error instanceof Refused)) return text;
  if (/port is already allocated|address already in use/.test(text)) { const port = /:(\d+)(?: failed|:| )/.exec(text)?.[1]; return `${port ? `Port ${port}` : 'Its port'} is already used by something else on this computer.`; }
  if (error.status === 404 && /No such container/.test(text)) return 'It is not there any more.';
  const name = /container name "\/?([^"]+)" is already in use/.exec(text)?.[1];
  if (name) return `There is already a container called ${name}.`;
  const folder = /bind source path does not exist: (.+)$/.exec(text)?.[1];
  if (folder) return `There is no folder ${folder} on this computer.`;
  if (/dependent child images/.test(text)) return 'Other images are built on it. Delete those first.';
  return text.charAt(0).toUpperCase() + text.slice(1, 300) + (/[.!?]$/.test(text) ? '' : '.');
}

/** What Docker says about a container. It often says null where nothing is in a list. */
export interface Listed { Id: string; Names: string[] | null; Image: string; ImageID: string; State: string; Status: string; Labels: Record<string, string> | null; Ports: { IP?: string; PrivatePort: number; PublicPort?: number; Type: string }[] | null; Mounts?: { Type: string; Name?: string; Destination?: string }[] | null; Created?: number; NetworkSettings?: { Networks: Record<string, { NetworkID: string }> | null } | null }
export const nameOf = (c: Listed) => (c.Names?.[0] ?? c.Id.slice(0, 12)).replace(/^\//, '');
/** Marks the helpers of Homeport itself: see inside.ts. Nobody else has to see them. */
export const HELPER = 'homeport.helper';
export const helpers = async () => (await get<Listed[]>('/containers/json?all=1')).filter((c) => c.Labels?.[HELPER]);
export const everything = async () => (await get<Listed[]>('/containers/json?all=1')).filter((c) => !c.Labels?.[HELPER]);
export const usesImage = (c: Listed, image: { Id: string; RepoTags: string[] | null }) => c.ImageID === image.Id || !!image.RepoTags?.includes(c.Image);
export const usesVolume = (c: Listed, name: string) => !!c.Mounts?.some((m) => m.Name === name);

// ---------- Docker itself
let moving: 'starting' | 'stopping' | null = null;
let again = false;
/** Counts what was begun, so that the end of an older command changes nothing. */
let turn = 0;
let problem: string | null = null;
let heard: { at: number; done: boolean; last: string; it: Promise<void> } | null = null;
/** Docker Desktop also says when somebody else is starting it. When it is off that can take it a quarter of a minute, and nobody waits for that: until it answers, what it said before counts. */
async function said({ cli, env }: Found) {
  if (!heard || (heard.done && Date.now() - heard.at > 2500)) {
    const mine = { at: Date.now(), done: false, last: heard?.last ?? '', it: Promise.resolve() };
    mine.it = run(cli!, ['desktop', 'status', '--format', 'json'], env).then((out) => (JSON.parse(out) as { Status: string }).Status).catch(() => '').then((last) => { Object.assign(mine, { last, done: true, at: Date.now() }); });
    heard = mine;
  }
  const now = heard;
  await Promise.race([now.it, new Promise((r) => setTimeout(r, 400))]);
  return now.last;
}

export async function engine(): Promise<{ state: DockerState; control: boolean; problem: string | null }> {
  let found = await where(5 * 60_000);
  let there = !!found.socket && (await awake(found.socket));
  if (!there && !moving) { found = await where(15_000); there = !!found.socket && (await awake(found.socket)); }
  const control = found.desktop && !!found.cli;
  const is = (state: DockerState) => ({ state, control, problem });
  if (found.away) return { state: 'stopped', control: false, problem: `Your Docker is on another computer, at ${found.away}. Homeport only shows the one on this computer.` };
  if (!found.cli && !found.socket) return is('missing');
  if (moving === 'stopping' && again && !there) moving = 'starting';
  // Docker answers a little before its command ends. From then on it can be told the next thing.
  if (there && moving !== 'stopping') { if (moving) { moving = null; turn++; } problem = null; heard = null; return is('running'); }
  if (moving) return is(moving);
  const status = control ? await said(found) : '';
  return is(status === 'starting' || status === 'stopping' ? status : 'stopped');
}

/** The same without Docker Desktop's own word, which takes long. For what asks again and again although nobody looks. */
export async function quickly(): Promise<DockerState> {
  if (moving) return moving;
  const { socket } = await where(5 * 60_000);
  return socket && (await awake(socket)) ? 'running' : 'stopped';
}

async function begin(what: 'start' | 'stop' | 'restart', { cli, env, socket }: Found) {
  if (what === 'start' && !process.env.HOMEPORT_DOCKER && !(socket && (await awake(socket)))) await clearDocker().catch((error: Error) => log.warn('docker.leftover_stays', { error }));
  await run(cli!, ['desktop', what], env, 5 * 60_000);
  if (what === 'stop') return;
  // It can say that all is well when nothing happened.
  for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) { const { socket: now } = await where(1000); if (now && (await awake(now))) return; }
  throw new Error('It says that it runs, but does not answer. Have a look at Docker Desktop on the computer.');
}
/** Begins it and does not wait: this can take a minute, and a phone may be put away before that. */
export async function power(what: 'start' | 'stop' | 'restart') {
  if (moving) throw new Error(`Docker is ${moving} already.`);
  const found = await where(15_000);
  if (!found.cli || !found.desktop) throw new Error('Homeport can only start and stop Docker Desktop. Use the program that runs your Docker.');
  problem = null; heard = null; again = what === 'restart'; moving = what === 'start' ? 'starting' : 'stopping';
  const mine = ++turn;
  log.info('docker.power', { what });
  void begin(what, found)
    .catch((error: Error) => { if (mine === turn) problem = `Docker did not ${what}. ${error.message.split('\n').at(-1)!.slice(0, 200)}`; log.warn('docker.power_failed', { what, error }); })
    .finally(() => { if (mine === turn) { moving = null; heard = null; } });
}
