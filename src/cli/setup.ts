import { spawnSync } from 'node:child_process';
import { hashPassword } from '../server/access.ts';
import { changeConfig, needConfig } from '../server/config.ts';
import { findNginx, findProgram } from '../server/nginx.ts';
import { type Serving, findTailscale, readServing, readTailnet, serve, targetOf, unserve } from '../server/tailscale.ts';
import { ask, canAsk, yes } from './ask.ts';
import { openInBrowser } from './macos.ts';

export async function getNginx() {
  if (findNginx()) return;
  const brew = findProgram('brew');
  if (!brew) throw new Error('Homeport needs nginx. Install Homebrew from https://brew.sh, then run "brew install nginx" and this command again.');
  if (!canAsk() || !(await yes('Homeport needs nginx, which is not installed. Install it with Homebrew?'))) throw new Error('Install nginx with "brew install nginx", then run this command again.');
  if (spawnSync(brew, ['install', 'nginx'], { stdio: 'inherit' }).status !== 0 || !findNginx()) throw new Error('nginx could not be installed.');
}

/** Waits for the user to bring Tailscale up. Returns the name of this computer in the tailnet, or null when they would rather go on without. */
export async function getTailscale(): Promise<string | null> {
  for (;;) {
    const { state, name } = await readTailnet();
    if (state === 'on' && name) return name;
    const [what, open] = state === 'missing' ? ['Tailscale is not installed. Get it, open it and sign in.', 'https://tailscale.com/download/mac']
      : state === 'signed-out' ? ['You are not signed in to Tailscale. Sign in from its icon in the menu bar.', null] : ['Tailscale is turned off. Turn it on from its icon in the menu bar.', null];
    console.log(what);
    if (!canAsk()) return null;
    if (open) openInBrowser(open); else spawnSync('open', ['-a', 'Tailscale']);
    const answer = await ask('Press Enter when that is done, or write "skip" to go on without: ');
    if (answer === null || answer.trim().toLowerCase() === 'skip') return null;
  }
}

const isOurs = (s: Serving, port: number) => s.target.replace('localhost', '127.0.0.1').replace(/\/$/, '') === targetOf(port);

/**
 * Sends the address of this computer in the tailnet to Homeport. What it opened until now is only replaced after a yes. Whoever already
 * had the short http address keeps it, now with Homeport behind it.
 */
export async function connect(port: number, replace = false): Promise<string | null> {
  const name = await getTailscale();
  if (!name) return null;
  const now = (await readServing()).filter((s) => s.port === 443 || s.port === 80);
  const others = now.filter((s) => !isOurs(s, port));
  if (others.length && !replace) {
    const question = `https://${name} opens ${[...new Set(others.map((s) => s.target))].join(' and ')} now. Send it to Homeport instead?`;
    if (!canAsk()) throw new Error(`${question}\nRun again with --replace to do that.`);
    if (!(await yes(question))) return null;
  }
  const wanted: [scheme: 'https' | 'http', on: number][] = [['https', 443]];
  if (now.some((s) => s.port === 80)) wanted.push(['http', 80]);
  for (const [scheme, on] of wanted) {
    if (now.some((s) => s.port === on && isOurs(s, port))) continue;
    const { ok, out } = await serve(scheme, on, port);
    if (!ok) throw new Error(`Tailscale did not accept it:\n${out}`);
  }
  return `https://${name}`;
}
/** Takes back only what leads to Homeport. */
export async function disconnect(port: number) {
  if (!findTailscale()) return;
  for (const s of await readServing()) if (isOurs(s, port)) await unserve(s.scheme, s.port);
}

export async function choosePassword() {
  if (!canAsk()) throw new Error('Run this in a terminal, so that you can type the password.');
  const before = needConfig().admin?.username ?? 'admin';
  const username = (await ask(`Username [${before}]: `))?.trim() || before;
  for (;;) {
    const password = await ask('Password: ', true);
    if (password === null) throw new Error('No password was set.');
    if (password.length < 8) { console.log('Use at least 8 characters.'); continue; }
    if ((await ask('The same again: ', true)) !== password) { console.log('Those were not the same.'); continue; }
    changeConfig([[['admin', 'username'], username], [['admin', 'password'], await hashPassword(password)]]);
    console.log(`Sign in on the dashboard as "${username}". Whoever was signed in has to do it again.`);
    return;
  }
}
