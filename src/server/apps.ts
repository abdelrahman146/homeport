import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AppState } from '../shared/types.ts';
import type { AppConfig } from './config.ts';
import { log } from './log.ts';
import { paths } from './paths.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const outputOf = (id: string) => path.join(paths.logs, `app-${id}.log`);
const begunFile = (id: string) => path.join(paths.run, `app-${id}.json`);

/** Whether it answers. An app that says "not allowed" or "moved" is running all the same. */
export async function isUp(app: AppConfig) {
  try {
    const answer = await fetch(`http://127.0.0.1:${app.port}${app.health}`, { redirect: 'manual', signal: AbortSignal.timeout(1500) });
    void answer.body?.cancel();
    return answer.status < 500;
  } catch { return false; }
}

/**
 * Apps get the plain surroundings of a login, whoever starts them: the dashboard and the command line give the same result,
 * and nothing of the program Homeport was called from leaks in.
 */
const surroundings = () => Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'SSH_AUTH_SOCK'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])).concat(tellAt ? [['HOMEPORT_TELL', tellAt]] : []));
/** Where an app can say something that is shown to the admin. */
let tellAt = '';
export const tellThrough = (address: string) => { tellAt = address; };

/** When a process began. Together with its number it names one process for good; numbers alone are used again. */
const beganAt = (pid: number) => spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).stdout?.trim() ?? '';
/** What `start` began and is still there, such as a server that does not go to the background by itself. */
export function begun(id: string): number | null {
  try {
    const { pid, at } = JSON.parse(fs.readFileSync(begunFile(id), 'utf8')) as { pid: number; at: string };
    return at && beganAt(pid) === at ? pid : null;
  } catch { return null; }
}

/** Whether Homeport started it, and nobody stopped it from here since then. */
export const ranFromHere = (id: string) => !doing.has(id) && fs.existsSync(begunFile(id));

function run(id: string, command: string, fresh: boolean) {
  const out = fs.openSync(outputOf(id), fresh ? 'w' : 'a', 0o600);
  // Its own group, so that it outlives Homeport, and can be ended together with what it began.
  const child = spawn('/bin/sh', ['-c', command], { detached: true, stdio: ['ignore', out, out], cwd: process.env.HOME, env: surroundings() });
  fs.closeSync(out);
  child.unref();
  let ended: number | null = null;
  child.once('exit', (code) => { ended = code ?? 1; }).once('error', () => { ended = 1; });
  return { pid: child.pid, ended: () => ended };
}
const said = (id: string) => { try { return fs.readFileSync(outputOf(id), 'utf8').trim().slice(-600); } catch { return ''; } };

const doing = new Map<string, 'starting' | 'stopping'>();
const errors = new Map<string, string>();
export const errorOf = (id: string) => errors.get(id) ?? null;
export async function stateOf(id: string, app: AppConfig): Promise<AppState> {
  return doing.get(id) ?? ((await isUp(app)) ? 'running' : 'stopped');
}
export const canStop = (id: string, app: AppConfig) => !!app.stop || begun(id) !== null;

async function once(id: string, what: 'starting' | 'stopping', work: () => Promise<void>) {
  if (doing.has(id)) throw new Error(`It is already ${doing.get(id)}.`);
  doing.set(id, what);
  errors.delete(id);
  try { await work(); log.info(`app.${what === 'starting' ? 'started' : 'stopped'}`, { id }); } catch (error) {
    errors.set(id, (error as Error).message);
    log.warn('app.failed', { id, what, error });
    throw error;
  } finally { doing.delete(id); }
}

export const startApp = (id: string, app: AppConfig, seconds = 60) => once(id, 'starting', async () => {
  if (await isUp(app)) return;
  if (!app.start) throw new Error('The config does not say how to start it.');
  const { pid, ended } = run(id, app.start, true);
  if (pid) fs.writeFileSync(begunFile(id), JSON.stringify({ pid, at: beganAt(pid) }));
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    if (await isUp(app)) return;
    if (ended()) throw new Error(`It did not start.${said(id) && `\n${said(id)}`}`);
    await pause(250);
  }
  throw new Error(`It was started, but does not answer on port ${app.port}${app.health}.${said(id) && `\n${said(id)}`}`);
});

export const stopApp = (id: string, app: AppConfig, seconds = 30) => once(id, 'stopping', async () => {
  const pid = begun(id);
  if (!app.stop && pid === null) {
    if (await isUp(app)) throw new Error('The config does not say how to stop it, and it was not started by Homeport.');
    return;
  }
  const command = app.stop ? run(id, app.stop, false) : null;
  const end = (signal: NodeJS.Signals) => { try { process.kill(-pid!, signal); } catch { /* gone */ } };
  if (!command) end('SIGTERM');
  for (const until = Date.now() + seconds * 1000; Date.now() < until;) {
    if (command?.ended()) throw new Error(`It could not be stopped.${said(id) && `\n${said(id)}`}`);
    if (!(await isUp(app)) && (command ? command.ended() !== null : begun(id) === null)) { fs.rmSync(begunFile(id), { force: true }); return; }
    await pause(200);
  }
  if (command) throw new Error('It is still running.');
  end('SIGKILL');
  fs.rmSync(begunFile(id), { force: true });
});
