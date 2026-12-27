import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { FromTerminal, Tab, ToTerminal } from '../src/shared/terminal.ts';
import { freePort, freshHome, until } from './helpers.ts';

/** Real shells, behind a real nginx. They get an empty home folder, so that nothing of the user's own is read or written. */
const home = freshHome();
const { hashPassword } = await import('../src/server/access.ts');
const { ensureHome, paths } = await import('../src/server/paths.ts');
const root = path.join(import.meta.dirname, '..');
const socketFile = path.join(paths.run, 'tty-2.sock');
let port = 0;
let main: ChildProcess;
let admin = { cookie: '' };
const write = (terminal: boolean, password = '') => fs.writeFileSync(paths.config, `port: ${port}\ntailscale: false\nterminal: ${terminal}\nadmin: { username: me${password && `, password: ${password}`} }\n`);
const launch = async () => {
  main = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src/server/main.ts')], { cwd: root, env: { ...process.env, HOMEPORT_HOME: home, HOME: home }, stdio: 'inherit' });
  await until(async () => (await view().catch(() => null)) !== null, 'Homeport');
};
const halt = async () => { const over = new Promise((r) => main.once('exit', r)); main.kill('SIGTERM'); await over; };
// A connection for each request: nginx closes the open ones when the config changes.
const signIn = async (password: string) => ({ cookie: (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { connection: 'close' }, body: JSON.stringify({ username: 'me', password }) })).headers.get('set-cookie')!.split(';')[0]! });
const view = async ({ cookie } = admin) => (await (await fetch(`http://127.0.0.1:${port}/api/view`, { headers: { cookie, connection: 'close' } })).json()) as { terminal: string | null };

/** A page as the browser would be one, that only collects the text. */
class Page {
  text = ''; tabs: Tab[] = []; id = ''; size = [0, 0]; busy = ''; failed = ''; closed = false; screens = 0; draws = true; code: number | null | undefined;
  readonly socket: WebSocket;
  constructor(headers: Record<string, string> = {}) {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/api/terminal`, { headers: { origin: `http://127.0.0.1:${port}`, ...admin, ...headers } });
    this.socket.on('message', (data) => this.hear(JSON.parse(String(data)) as FromTerminal));
    this.socket.on('close', () => { this.closed = true; });
  }
  private hear(m: FromTerminal) {
    if (m.is === 'tabs') this.tabs = m.tabs;
    if (m.is === 'screen') { this.screens++; this.id = m.id; this.text = m.text; this.size = [m.cols, m.rows]; }
    if (m.is === 'text') { this.text += m.text; if (this.draws) this.do({ do: 'drawn', count: m.text.length }); }
    if (m.is === 'size') this.size = [m.cols, m.rows];
    if (m.is === 'busy') this.busy = m.program;
    if (m.is === 'failed') this.failed = m.why;
    if (m.is === 'gone' && m.id === this.id) { this.code = m.code; this.id = ''; }
  }
  do(m: ToTerminal) { this.socket.send(JSON.stringify(m)); }
  type(text: string) { this.do({ do: 'type', text }); }
  sees = (what: string | RegExp) => until(() => (typeof what === 'string' ? this.text.includes(what) : what.test(this.text)), `${what} in ${JSON.stringify(this.text.slice(-300))}`);
  static async open(headers = {}) { const page = new Page(headers); await new Promise((resolve, reject) => { page.socket.once('open', resolve).once('error', reject); }); return page; }
}
const refused = (headers: Record<string, string>) => Page.open(headers).then(() => 'open', (e: Error) => Number(/\d{3}/.exec(e.message)?.[0]));

beforeAll(async () => {
  ensureHome();
  fs.writeFileSync(path.join(home, '.zshrc'), ''); // or zsh asks how to set itself up
  port = await freePort();
  write(false);
  await launch();
});
afterAll(async () => {
  write(false);
  await until(() => !fs.existsSync(socketFile), 'the terminals to end').finally(halt);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // the logo may still be being drawn
});

describe('the terminal', () => {
  let page: Page;
  it('is only there when the config turns it on', async () => {
    expect((await view()).terminal).toBe(null);
    expect(await refused({})).toBe(404);
    expect(fs.existsSync(socketFile)).toBe(false);
    write(true);
    await until(async () => (await view()).terminal === 'locked', 'the terminal');
  });
  it('is for nobody before there is a password, and then only for the admin', async () => {
    expect(await refused({})).toBe(401);
    write(true, await hashPassword('correct horse'));
    await until(async () => (await signIn('correct horse').catch(() => null)) !== null, 'the password');
    expect((await view()).terminal).toBe('locked');
    expect(await refused({})).toBe(401);
    expect(await refused({ cookie: `homeport=${Date.now() + 9e9}.abc` })).toBe(401);
    expect(fs.existsSync(socketFile)).toBe(false);
    admin = await signIn('correct horse');
    expect((await view()).terminal).toBe('open');
  });
  it('is not open to other websites', async () => {
    expect(await refused({ origin: 'https://evil.example' })).toBe(403);
    expect(await refused({ origin: '' })).toBe(403);
    expect(await refused({ origin: 'http://evil.example', host: 'evil.example' })).toBe(403);
    expect(fs.existsSync(socketFile)).toBe(false);
  });
  it('runs commands as the user of this computer', async () => {
    page = await Page.open();
    page.do({ do: 'new', cols: 90, rows: 25 });
    await until(() => page.id !== '', 'the first screen');
    expect(fs.statSync(socketFile).mode & 0o077).toBe(0);
    page.type('echo "me=$(id -un) in=$PWD sum=$((6*7)) size=$(stty size) leak=[$HOMEPORT_HOME]"\r');
    await page.sees(`me=${os.userInfo().username} in=${home} sum=42 size=25 90 leak=[]`);
  });
  it('begins in another folder when asked to', async () => {
    const other = await Page.open();
    fs.mkdirSync(path.join(home, 'a folder'));
    other.do({ do: 'new', cols: 90, rows: 25, folder: path.join(home, 'a folder') });
    await until(() => other.id !== '', 'its screen');
    other.type('echo "in=$PWD"; exit\r');
    await other.sees(`in=${path.join(home, 'a folder')}`);
    await until(() => other.tabs.length === 1, 'it to end');
    other.do({ do: 'new', cols: 90, rows: 25, folder: path.join(home, 'gone') });
    await until(() => other.failed !== '', 'the refusal');
    expect(other.tabs.length).toBe(1);
    other.socket.close();
  });
  it('shows the same terminal on another device, in the size of the one used last', async () => {
    const phone = await Page.open();
    await until(() => phone.tabs.length === 1, 'the tab');
    phone.do({ do: 'show', id: phone.tabs[0]!.id, cols: 40, rows: 12 });
    await phone.sees('sum=42');
    await until(() => page.size.join() === '40,12', 'the size to change on the first');
    phone.type('echo from-$((1+1))-phone; printf "\\346\\227\\245\\360\\237\\232\\200"; stty size\r');
    await page.sees('from-2-phone');
    await phone.sees(/日🚀12 40/);
    phone.socket.close();
  });
  it('goes on when nobody looks, and when Homeport is restarted', async () => {
    const { id } = page;
    page.type('(sleep 1; echo done-$((40+2))) &\r');
    await page.sees(/\[1\] \d+/);
    await halt();
    await until(() => page.closed, 'the connection to end');
    await launch();
    page = await Page.open();
    await until(() => page.tabs[0]?.id === id, 'the same terminal');
    page.do({ do: 'show', id, cols: 90, rows: 25 });
    await page.sees('done-42');
  });
  it('gives a page that falls behind the screen instead of everything', async () => {
    page.draws = false;
    const { screens } = page;
    page.type('seq 1 400000; echo end-$((1+2))\r');
    await until(() => page.text.length > 600_000, 'the page to be behind');
    await new Promise((r) => setTimeout(r, 1500));
    expect(page.text.length).toBeLessThan(900_000);
    page.draws = true;
    page.do({ do: 'drawn', count: page.text.length });
    await until(() => page.screens > screens, 'the screen');
    await page.sees('end-3');
    expect(page.text).toContain('400000');
  });
  it('answers programs that ask about the terminal once, also with several pages', async () => {
    fs.writeFileSync(path.join(home, 'ask'), "printf '\\033]11;?\\033\\\\'; read -rs -t 2 -k 24 a; echo \"${(q)a}\"\n");
    page.type('/bin/zsh -f ask\r'); // the shell of the user may be another one
    await page.sees('rgb:1616/0e0e/2020');
  });
  it('asks before it ends something that runs', async () => {
    page.type('sleep 60\r');
    await new Promise((r) => setTimeout(r, 500));
    const { id } = page;
    page.do({ do: 'end', id, sure: false });
    await until(() => page.busy === 'sleep', 'the question');
    page.do({ do: 'end', id, sure: true });
    await until(() => page.tabs.length === 0 && page.code === null, 'the end');
  });
  it('shuts open pages out when the password changes', async () => {
    page.do({ do: 'new', cols: 80, rows: 24 });
    await until(() => page.id !== '', 'a new one');
    write(true, await hashPassword('another one'));
    await until(() => page.closed, 'the open page to be shut out');
    expect((await view()).terminal).toBe('locked');
    expect(await refused({})).toBe(401);
    admin = await signIn('another one');
    page = await Page.open();
    await until(() => page.tabs.length === 1, 'the terminal from before');
  });
  it('ends with everything in it when it is turned off', async () => {
    write(false);
    await until(() => page.closed && !fs.existsSync(socketFile), 'the end');
  });
});
