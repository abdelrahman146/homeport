// Holds the terminals, in a process of its own: they go on when nobody is looking, and when Homeport is restarted or updated.
// The commands that Code runs are held in the same way, by a second process of this kind, and the shells inside of containers by a third.
// It listens on a socket file that only this user can open. Who may come in is decided by terminal.ts.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { IPty } from 'node-pty';
import type { Terminal as Screen } from '@xterm/headless';
import type { SerializeAddon } from '@xterm/addon-serialize';
import { type WebSocket, WebSocketServer } from 'ws';
import { type Run, summaryOf } from '../shared/code.ts';
import { quoted } from '../shared/languages.ts';
import { BACKGROUND, FOREGROUND, type FromTerminal, HISTORY, type ToTerminal } from '../shared/terminal.ts';

const need = createRequire(import.meta.url);
const pty = need('node-pty') as typeof import('node-pty');
const { Terminal } = need('@xterm/headless') as typeof import('@xterm/headless');
const { SerializeAddon: Serialize } = need('@xterm/addon-serialize') as typeof import('@xterm/addon-serialize');
const { Unicode11Addon } = need('@xterm/addon-unicode11') as typeof import('@xterm/addon-unicode11');

const file = process.argv[2]!;
/** This one only opens shells inside of containers. The page says in which, and never what is run on this computer. */
const onlyInside = process.argv[3] === 'docker';
const DOCKER = process.env.HOMEPORT_DOCKER ?? 'docker';
function intoContainer(id: string) {
  if (!/^[a-f0-9]{12,64}$/.test(id)) throw new Error('This is not a container.');
  return `${quoted(DOCKER)} exec -it -e TERM=xterm-256color ${id} sh -c 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'`;
}
const MOST = 24;
/** So many commands that ended are still remembered, with what they said. */
const ENDED = 30;
/** Characters on their way to a page before it is considered behind, and output waiting here before the program has to wait. */
const BEHIND = 600_000;
const WAITING = 2_000_000;

interface Page { socket: WebSocket; shows: Shell | null; /** What comes while the screen is being taken. */ held: string[] | null; open: number; behind: boolean; alive: boolean }
interface Shell { id: string; pty: IPty; name: string; title: string; screen: Screen; picture: SerializeAddon; cols: number; rows: number; next: string; timer: NodeJS.Timeout | null; waiting: number; began: number; ending: boolean; run: Run | null; /** What the setup of the shell says before the command itself begins. Nobody wants to see that. */ before: string | null; /** Begins once this has ended. */ then: (() => void) | null }
const shells = new Map<string, Shell>();
const pages = new Set<Page>();

const { shell: login, username } = os.userInfo();
const homedir = os.homedir();
const program = [login, process.env.SHELL, '/bin/zsh', '/bin/sh'].find((s): s is string => { try { fs.accessSync(s!, fs.constants.X_OK); return true; } catch { return false; } }) ?? '/bin/sh';
const base = path.basename(program);
/** The package ships this helper without the right to be run. */
function allowHelper() {
  const helper = path.join(path.dirname(need.resolve('node-pty/package.json')), 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
  try { if (!(fs.statSync(helper).mode & 0o100)) fs.chmodSync(helper, 0o755); } catch { /* built on this computer, and fine */ }
}
/** What a terminal window starts with. The rest comes from the user's own setup of the shell, which a login shell reads. */
const surroundings = () => ({
  HOME: homedir, USER: username, LOGNAME: username, SHELL: program, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: process.env.LANG ?? 'en_US.UTF-8', TMPDIR: os.tmpdir(),
  ...(process.env.SSH_AUTH_SOCK && { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK }), TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Homeport',
});

const send = (page: Page, message: FromTerminal) => { if (page.socket.readyState === 1) page.socket.send(JSON.stringify(message)); };
const tellTabs = () => { const tabs = [...shells.values()].filter((s) => !s.run).map(({ id, title }) => ({ id, title })); for (const page of pages) send(page, { is: 'tabs', tabs }); };
const tellRuns = () => { const runs = [...shells.values()].flatMap((s) => s.run ?? []); for (const page of pages) send(page, { is: 'runs', runs }); };
const size = (n: unknown, most: number) => Math.max(2, Math.min(most, Math.floor(Number(n)) || 2));

function sendText(page: Page, text: string) {
  if (page.behind) return;
  if (page.held) { page.held.push(text); return; }
  page.open += text.length;
  if (page.open > BEHIND) page.behind = true; // and the screen follows once it has caught up
  send(page, { is: 'text', text });
}
/** Passes on what came, a few milliseconds' worth at a time. */
function flush(shell: Shell) {
  if (shell.timer) clearTimeout(shell.timer);
  shell.timer = null;
  const text = shell.next;
  if (!text) return;
  shell.next = '';
  shell.waiting += text.length;
  if (shell.waiting > WAITING) shell.pty.pause();
  shell.screen.write(text, () => { const was = shell.waiting; shell.waiting -= text.length; if (was > WAITING && shell.waiting <= WAITING) shell.pty.resume(); });
  for (const page of pages) if (page.shows === shell) sendText(page, text);
}
function sendScreen(page: Page, shell: Shell) {
  flush(shell);
  page.shows = shell; page.held = []; page.behind = false; page.open = 0;
  // Runs when everything until here was drawn, and before anything that comes later.
  shell.screen.write('', () => {
    if (page.shows !== shell || !page.held) return;
    const { held } = page;
    page.held = null;
    send(page, { is: 'screen', id: shell.id, cols: shell.cols, rows: shell.rows, text: shell.picture.serialize({ scrollback: HISTORY }) });
    for (const text of held) sendText(page, text);
  });
}
/** The device that was used last decides the size. */
function resize(shell: Shell, cols: number, rows: number, by: Page) {
  if (shell.cols === cols && shell.rows === rows) return;
  flush(shell);
  shell.cols = cols; shell.rows = rows;
  if (!shell.run?.ended) try { shell.pty.resize(cols, rows); } catch { /* it is just ending */ }
  shell.screen.resize(cols, rows);
  for (const page of pages) if (page !== by && page.shows === shell) send(page, { is: 'size', cols, rows });
}

/** Written by the shell when its setup is done and the command begins. */
const GO = '\x1b]7770;go\x07';
/** Opens a terminal, or runs one command in it when there is a `run`. */
function open(cols: number, rows: number, folder = homedir, run: Run | null = null) {
  if ([...shells.values()].filter((s) => !s.run?.ended).length >= MOST) throw new Error(run ? `${MOST} commands are already running. Stop one first.` : `There are already ${MOST} terminals. Close one first.`);
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error('This folder is not there any more.');
  allowHelper();
  const child = pty.spawn(program, run ? ['-l', '-i', '-c', `cd ${quoted(folder)} && printf '\\033]7770;go\\007'; ${run.command}`] : ['-l'], { name: 'xterm-256color', cols, rows, cwd: folder, env: surroundings() });
  const screen = new Terminal({ cols, rows, scrollback: HISTORY, allowProposedApi: true });
  const picture = new Serialize();
  screen.loadAddon(picture as never);
  screen.loadAddon(new Unicode11Addon() as never);
  screen.unicode.activeVersion = '11';
  const shell: Shell = { id: run?.id ?? randomUUID(), pty: child, name: base, title: base, screen, picture, cols, rows, next: '', timer: null, waiting: 0, began: Date.now(), ending: false, run, before: run && '', then: null };
  shells.set(shell.id, shell);
  // Programs ask the terminal what it can do. It is answered here, once, however many pages are looking.
  screen.onData((answer) => child.write(answer));
  const color = (code: number, hex: string) => screen.parser.registerOscHandler(code, (text) => { if (text === '?') child.write(`\x1b]${code};rgb:${[1, 3, 5].map((i) => hex.slice(i, i + 2).repeat(2)).join('/')}\x1b\\`); return true; });
  color(10, FOREGROUND); color(11, BACKGROUND);
  // Many shells write "name@computer: folder" there; only the folder is worth the room.
  screen.onTitleChange((title) => { const short = title.replace(/^[^\s@]+@[^\s:]+:\s*/, '').trim().slice(0, 80) || base; if (short !== shell.title) { shell.title = short; tellTabs(); } });
  child.onData((text) => {
    if (shell.before !== null) {
      shell.before += text;
      const at = shell.before.indexOf(GO);
      if (at < 0) return;
      text = shell.before.slice(at + GO.length);
      shell.before = null;
      run!.began = Date.now();
      tellRuns();
    }
    shell.next += text; if (shell.next.length > 60_000) flush(shell); else shell.timer ??= setTimeout(() => flush(shell), 4);
  });
  // A setup that asks something, or takes long, has to be seen after all.
  const show = () => { if (shell.before !== null) { shell.next += shell.before; shell.before = null; flush(shell); } };
  if (run) setTimeout(show, 10_000).unref();
  child.onExit(({ exitCode }) => {
    show();
    flush(shell);
    if (run) { over(shell, run, exitCode); return; }
    shells.delete(shell.id);
    const early = !shell.ending && exitCode !== 0 && Date.now() - shell.began < 2000;
    for (const page of pages) { if (page.shows === shell) { page.shows = null; page.held = null; } send(page, { is: 'gone', id: shell.id, code: early ? exitCode : null }); }
    screen.dispose();
    tellTabs();
    rest();
  });
  return shell;
}
/** The command has ended. What it said stays. */
function over(shell: Shell, run: Run, code: number) {
  screenOf(shell, (text) => {
    run.ended = Date.now(); run.code = code; run.said = run.stopped ? null : summaryOf(text);
    if (shell.then) { shell.then(); return; }
    const old = [...shells.values()].filter((s) => s.run?.ended).sort((a, b) => b.run!.ended! - a.run!.ended!).slice(ENDED);
    for (const one of old) forget(one);
    tellRuns();
  });
}
const screenOf = (shell: Shell, use: (text: string) => void) => shell.screen.write('', () => { const { active } = shell.screen.buffer; let all = ''; for (let i = 0; i < active.length; i++) { const l = active.getLine(i)!; all += (i && !l.isWrapped ? '\n' : '') + l.translateToString(true); } use(all); });
function forget(shell: Shell) {
  shells.delete(shell.id);
  for (const page of pages) if (page.shows === shell) { page.shows = null; page.held = null; }
  shell.screen.dispose();
  rest();
}
/** As with Control C. Whoever does not listen to that is ended all the same. */
function stop(shell: Shell) {
  if (!shell.run || shell.run.ended || shell.run.stopped) return;
  shell.run.stopped = true;
  shell.pty.write('\x03');
  setTimeout(() => { if (!shell.run!.ended) end(shell); }, 2500).unref();
}
function begin(page: Page, m: Extract<ToTerminal, { do: 'run' }>) {
  const run: Run = { id: randomUUID(), folder: m.folder, task: m.task, command: onlyInside ? intoContainer(m.task) : m.command, began: Date.now(), ended: null, code: null, stopped: false, said: null };
  const start = () => { const made = open(size(m.cols, 500), size(m.rows, 300), m.folder, run); tellRuns(); sendScreen(page, made); };
  const before = [...shells.values()].find((s) => s.run?.folder === m.folder && s.run.task === m.task);
  if (!before) { start(); return; }
  const again = () => { forget(before); try { start(); } catch (error) { tellRuns(); send(page, { is: 'failed', why: (error as Error).message }); } };
  if (before.run!.ended) again(); else { before.then = again; stop(before); }
}
function end(shell: Shell) {
  shell.ending = true;
  shell.pty.kill('SIGHUP');
  setTimeout(() => { if (shells.has(shell.id) && !shell.run?.ended) shell.pty.kill('SIGKILL'); }, 2000).unref();
}

function hear(page: Page, message: ToTerminal) {
  const shell = page.shows;
  switch (message.do) {
    case 'new': {
      if (onlyInside) return;
      const made = open(size(message.cols, 500), size(message.rows, 300), typeof message.folder === 'string' ? message.folder : undefined);
      tellTabs();
      sendScreen(page, made);
      return;
    }
    case 'show': {
      const wanted = shells.get(message.id);
      if (!wanted) return;
      resize(wanted, size(message.cols, 500), size(message.rows, 300), page);
      sendScreen(page, wanted);
      return;
    }
    case 'size': if (shell) resize(shell, size(message.cols, 500), size(message.rows, 300), page); return;
    case 'type': if (shell && !shell.run?.ended && typeof message.text === 'string') shell.pty.write(message.text); return;
    case 'drawn': page.open -= Number(message.count) || 0; if (page.behind && page.open <= 0 && shell) sendScreen(page, shell); return;
    case 'run': if ([message.folder, message.task, message.command].every((t) => typeof t === 'string' && t && !t.includes('\0'))) begin(page, message); return;
    case 'stop': { const which = shells.get(message.id); if (which) { stop(which); tellRuns(); } return; }
    case 'forget': { const which = shells.get(message.id); if (which?.run?.ended) { forget(which); tellRuns(); } return; }
    case 'end': {
      const which = shells.get(message.id);
      if (!which) return;
      const running = path.basename(which.pty.process).replace(/^-/, '');
      if (!message.sure && running && running !== which.name) send(page, { is: 'busy', id: which.id, program: running }); else end(which);
    }
  }
}

const server = http.createServer((req, res) => {
  // Homeport ends all of this when the terminal is turned off.
  if (req.method === 'POST' && req.url === '/quit') { res.end('bye'); quit(); } else { res.statusCode = 404; res.end(); }
});
const sockets = new WebSocketServer({ server, maxPayload: 8 * 1024 * 1024 });
sockets.on('error', () => { /* said by the server below */ });
sockets.on('connection', (socket) => {
  const page: Page = { socket, shows: null, held: null, open: 0, behind: false, alive: true };
  pages.add(page);
  socket.on('message', (data) => {
    try { hear(page, JSON.parse(String(data)) as ToTerminal); } catch (error) { console.error(error); send(page, { is: 'failed', why: (error as Error).message }); }
  });
  socket.on('pong', () => { page.alive = true; });
  socket.on('error', () => socket.terminate());
  socket.on('close', () => { pages.delete(page); rest(); });
  tellTabs();
  tellRuns();
});
// Keeps connections open through everything in between, and notices those that are gone.
setInterval(() => { for (const page of pages) { if (!page.alive) { page.socket.terminate(); continue; } page.alive = false; page.socket.ping(); } }, 25_000).unref();

/** Without terminals and without anybody looking there is nothing to hold. The next one starts it again, in its newest version. */
let resting: NodeJS.Timeout | undefined;
function rest() { clearTimeout(resting); resting = setTimeout(() => { if (!shells.size && !pages.size) quit(); }, 10_000); }
function quit() {
  for (const shell of shells.values()) if (!shell.run?.ended) shell.pty.kill('SIGHUP');
  fs.rmSync(file, { force: true });
  setTimeout(() => process.exit(0), 100);
}
process.on('SIGTERM', quit);
process.on('SIGHUP', () => { /* outlives whoever started it */ });
process.on('uncaughtException', (error) => { console.error(error); });

server.once('error', (error) => { console.error(error); process.exit(1); });
process.umask(0o077);
server.listen(file, () => { process.umask(0o022); rest(); });
