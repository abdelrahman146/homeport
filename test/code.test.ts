import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { type Found, type Look, type Run, type Seen, type Start, type Task, type Text, placesIn, summaryOf } from '../src/shared/code.ts';
import { commandFor, isText, languageOf, quoted } from '../src/shared/languages.ts';
import type { FromTerminal, ToTerminal } from '../src/shared/terminal.ts';
import { freePort, freshHome, until } from './helpers.ts';

const home = freshHome();
const { hashPassword } = await import('../src/server/access.ts');
const { ensureHome, paths } = await import('../src/server/paths.ts');
const root = path.join(import.meta.dirname, '..');
const projects = path.join(home, 'Projects');
const at = (...parts: string[]) => path.join(projects, ...parts);
const put = (file: string, text: string | Buffer = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
const read = (file: string) => fs.readFileSync(file, 'utf8');
const git = (folder: string, ...args: string[]) => execFileSync('git', ['-C', folder, '-c', 'user.name=me', '-c', 'user.email=me@example.net', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: { ...process.env, HOME: home } });

describe('languages', () => {
  it('are told by the name of a file', () => {
    expect(['a.ts', 'b.go', '/x/c.PY', 'd.sh', 'e.md', 'Makefile'].map((f) => languageOf(f)?.id ?? null)).toEqual(['typescript', 'go', 'python', 'shell', null, null]);
    for (const yes of ['a.yml', 'a.TXT', '.gitignore', '.env', '.env.local', 'Dockerfile', '/x/Makefile', 'LICENSE', 'a.go', 'go.mod']) expect([yes, isText(yes)]).toEqual([yes, true]);
    for (const no of ['a.png', 'a.pdf', 'a.md', 'a.zip', 'thing', '.DS_Store']) expect([no, isText(no)]).toEqual([no, false]);
  });
  it('say how one file is run', () => {
    expect(commandFor('/p/src/a.ts', '/p')).toBe('node src/a.ts');
    expect(commandFor("/p/it's here.py", '/p')).toBe("python3 'it'\\''s here.py'");
    expect(commandFor('/p/-x.sh', '/p')).toBe('bash ./-x.sh');
    expect(commandFor('/p/x.zsh', '/p')).toBe('zsh x.zsh');
    expect(commandFor('/p/dice.go', '/p')).toBe('go run dice.go');
    expect(commandFor('/p/cmd/one/main.go', '/p', true)).toBe('go run ./cmd/one');
    expect(commandFor('/p/a_test.go', '/p', true)).toBe('go test .');
    for (const none of ['/p/a.d.ts', '/p/a.tsx', '/p/a.yml', '/p/a.rs']) expect(commandFor(none, '/p')).toBe(null);
    expect(quoted('$(rm x)')).toBe("'$(rm x)'");
  });
});

describe('what tests say', () => {
  it('is put into a few words', () => {
    const all: [string, string | null][] = [
      ['ℹ tests 3\nℹ pass 2\nℹ fail 1\nℹ duration_ms 40\n', '1 failed, 2 passed'],
      ['\x1b[2m Test Files \x1b[22m 1 failed (1)\n\x1b[2m      Tests \x1b[22m \x1b[31m1 failed\x1b[39m | \x1b[32m11 passed\x1b[39m (12)\n', '1 failed, 11 passed'],
      ['Tests:       12 passed, 12 total\n', '12 passed'],
      ['--- FAIL: TestA (0.00s)\n    a_test.go:9: no\nFAIL\nFAIL\tx\t0.2s\n', '1 failed'],
      ['ok  \tx\t0.2s\n', null],
      ['.F\nRan 4 tests in 0.001s\n\nFAILED (failures=1, errors=1)\n', '2 failed, 2 passed'],
      ['Ran 4 tests in 0.001s\n\nOK\n', '4 passed'],
      ['==== 1 failed, 3 passed in 0.12s ====\n', '1 failed, 3 passed'],
      ['test result: ok. 3 passed; 0 failed; 0 ignored\ntest result: FAILED. 1 passed; 2 failed; 0 ignored\n', '2 failed, 4 passed'],
      ['Hello, world!\n', null],
    ];
    for (const [said, short] of all) expect(summaryOf(said)).toBe(short);
  });
  it('leads to places in files', () => {
    const places = (line: string) => placesIn(line).map((p) => [p.path, p.line, p.column]);
    expect(places('  ❯ src/tides.ts:24:7')).toEqual([['src/tides.ts', 24, 7]]);
    expect(places('    at run (file:///p/src/a.ts:3:9)')).toEqual([['/p/src/a.ts', 3, 9]]);
    expect(places('    main_test.go:9: got "x"')).toEqual([['main_test.go', 9, 1]]);
    expect(places('src/a.ts(12,5): error TS2322')).toEqual([['src/a.ts', 12, 5]]);
    expect(places('  File "/p/my file.py", line 7, in f')).toEqual([['/p/my file.py', 7, 1]]);
    expect(places('  Local: http://localhost:5173/ at 12:30:11')).toEqual([]);
  });
});

/** Real projects and real commands, behind a real nginx, with an empty home folder. */
describe('code', () => {
  let port = 0; let main: ChildProcess; let cookie = ''; let password = '';
  const write = (more: string) => fs.writeFileSync(paths.config, `port: ${port}\ntailscale: false\n${more}\nadmin: { username: me, password: ${password} }\n`);
  const call = (what: string, { headers = {}, ...more }: RequestInit & { headers?: Record<string, string> } = {}) => fetch(`http://127.0.0.1:${port}/api/${what}`, { ...more, headers: { cookie, connection: 'close', ...headers } });
  const get = async <T>(what: string, asked: Record<string, string> = {}) => (await (await call(`code/${what}?${new URLSearchParams(asked)}`)).json()) as T;
  const post = async (what: string, json: object) => { const r = await call(`code/${what}`, { method: 'POST', body: JSON.stringify(json) }); return { status: r.status, ...((await r.json()) as { error?: string; path?: string; version?: string; now?: Text | null; found?: Record<string, string> }) }; };
  const look = async (folder: string | null, more: Partial<Look> = {}) => (await (await call('code/look', { method: 'POST', body: JSON.stringify({ path: folder, wide: [], open: [], ...more }) })).json()) as Seen;
  const door = async () => ((await (await call('view')).json().catch(() => ({}))) as { code?: string | null }).code;
  const runsFile = path.join(paths.run, 'code-1.sock');
  const launch = async () => {
    main = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src/server/main.ts')], { cwd: root, env: { ...process.env, HOMEPORT_HOME: home, HOME: home }, stdio: 'inherit' });
    await until(() => call('health').then((r) => r.ok, () => false), 'Homeport');
  };
  const halt = async () => { const over = new Promise((r) => main.once('exit', r)); main.kill('SIGTERM'); await over; };

  /** The part of the page that listens to what runs. */
  class Page {
    runs: Run[] = []; text = ''; id = ''; failed = '';
    readonly socket: WebSocket;
    constructor() {
      this.socket = new WebSocket(`ws://127.0.0.1:${port}/api/code/runs`, { headers: { origin: `http://127.0.0.1:${port}`, cookie } });
      this.socket.on('message', (data) => { const m = JSON.parse(String(data)) as FromTerminal; if (m.is === 'runs') this.runs = m.runs; if (m.is === 'screen') { this.id = m.id; this.text = m.text; } if (m.is === 'text') this.text += m.text; if (m.is === 'failed') this.failed = m.why; });
    }
    do(m: ToTerminal) { this.socket.send(JSON.stringify(m)); }
    run(folder: string, task: string, command: string) { this.do({ do: 'run', folder, task, command, cols: 100, rows: 20 }); }
    of = (task: string) => this.runs.find((r) => r.task === task);
    sees = (what: string) => until(() => this.text.includes(what), `${what} in ${JSON.stringify(this.text.slice(-300))}`, 15_000);
    ends = async (task: string) => { await until(() => !!this.of(task)?.ended, `${task} to end`, 20_000); return this.of(task)!; };
    static async open() { const page = new Page(); await new Promise((resolve, reject) => { page.socket.once('open', resolve).once('error', reject); }); return page; }
  }

  beforeAll(async () => {
    ensureHome();
    // Whichever shell this computer uses, it finds the same Node as the tests.
    for (const setup of ['.zshrc', '.bash_profile']) fs.writeFileSync(path.join(home, setup), `echo the setup says hello\nexport PATH="${path.dirname(process.execPath)}:$PATH"\n`);
    fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = me\n\temail = me@example.net\n');
    port = await freePort();
    password = await hashPassword('correct horse');
    write('');
    await launch();
  });
  afterAll(async () => {
    write('');
    await until(() => !fs.existsSync(runsFile), 'the runs to end').finally(halt);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('is only there when the config turns it on, and only for the admin', async () => {
    expect(await door()).toBe(null);
    expect((await call('code/start')).status).toBe(404);
    await expect(Page.open()).rejects.toThrow('404');
    write('code: true');
    await until(async () => (await door().catch(() => null)) === 'locked', 'code');
    for (const what of ['start', 'missing', 'search?path=/&words=a', `text?path=${paths.config}`, 'before?path=/a', 'folders', 'picture?path=/a.png']) expect((await call(`code/${what}`)).status).toBe(401);
    for (const what of ['look', 'text', 'where', 'open', 'forget', 'project', 'script', 'new', 'rename', 'trash']) expect((await post(what, { path: home, name: 'x' })).status).toBe(401);
    await expect(Page.open()).rejects.toThrow('401');
    expect(fs.existsSync(runsFile)).toBe(false);
    cookie = (await call('login', { method: 'POST', body: JSON.stringify({ username: 'me', password: 'correct horse' }) })).headers.get('set-cookie')!.split(';')[0]!;
    expect(await door()).toBe('open');
  });

  it('begins with nothing, and looking makes nothing', async () => {
    expect(await get<Start>('start')).toEqual({ root: projects, home, projects: [], scripts: [] });
    expect(fs.existsSync(projects)).toBe(false);
  });

  it('starts projects that run and whose tests pass', async () => {
    const page = await Page.open();
    for (const [name, language, says, tests] of [['Tide Clock', 'typescript', 'Hello, world!', '1 passed'], ['snake', 'python', 'Hello, world!', '1 passed']] as const) {
      expect(await post('project', { name, language })).toEqual({ status: 200, path: at(name) });
      const { project } = await look(at(name));
      expect(project).toMatchObject({ language, changes: [], more: 0 });
      expect(project!.head).toMatch(/^[0-9a-f]{40}$/);
      const task = (id: string) => project!.tasks.find((t) => t.id === id)!;
      page.run(at(name), 'test', task('test').command);
      expect(await page.ends('test')).toMatchObject({ code: 0, said: tests, folder: at(name) });
      const run = project!.tasks.find((t: Task) => ['start', 'run'].includes(t.id))!;
      page.run(at(name), run.id, run.command);
      await page.sees(says);
      expect((await page.ends(run.id)).code).toBe(0);
      for (const r of page.runs) page.do({ do: 'forget', id: r.id });
      await until(() => !page.runs.length, 'the runs to be forgotten');
    }
    page.socket.close();
    expect((await post('project', { name: 'snake', language: 'go' })).status).toBe(409);
    expect(read(at('snake', 'main.py'))).toContain('Hello');
    for (const name of ['', '../x', '.x', 'a/b', 'Scripts']) expect((await post('project', { name, language: 'go' })).status).toBeGreaterThan(399);
    await post('project', { name: 'plain' });
    expect(fs.readdirSync(at('plain')).filter((n) => n !== '.git')).toEqual([]);
    expect((await get<Start>('start')).projects.map((p) => [p.name, p.language, p.away]).sort()).toEqual([['Tide Clock', 'typescript', false], ['plain', null, false], ['snake', 'python', false]]);
  });

  it('writes a Go project that Go understands', async () => {
    await post('project', { name: 'waves', language: 'go' });
    const { project } = await look(at('waves'));
    expect(project!.tasks.map((t) => t.command)).toEqual(['go test ./...', 'go run .', 'go build ./...', 'go vet ./...']);
    expect(project!.goModule).toBe(true);
  });

  it('makes single scripts', async () => {
    expect((await post('script', { name: 'dice', language: 'go' })).path).toBe(at('Scripts', 'dice.go'));
    expect((await post('script', { name: 'backup.sh', language: 'shell' })).path).toBe(at('Scripts', 'backup.sh'));
    expect((await post('script', { name: 'dice', language: 'go' })).status).toBe(409);
    const all = await get<Start>('start');
    expect(all.scripts.map((s) => path.basename(s.path)).sort()).toEqual(['backup.sh', 'dice.go']);
    expect(all.projects.some((p) => p.name === 'Scripts')).toBe(false);
  });

  it('opens a project from anywhere, and lets go of it again', async () => {
    const away = path.join(home, 'work', 'harbour');
    put(path.join(away, 'package.json'), JSON.stringify({ scripts: { pretest: 'x', test: 'x', dev: 'x', 'build:web': 'x', 'odd one': 'x' } }));
    put(path.join(away, 'Makefile'), 'NAME := x\ntest: a\n\ttrue\nship:\n\ttrue\n.PHONY: test\n');
    expect((await post('open', { path: away })).status).toBe(200);
    expect((await get<Start>('start')).projects.find((p) => p.path === away)).toMatchObject({ away: true, language: 'javascript' });
    expect((await look(away)).project!.tasks).toEqual([['test', 'npm test'], ['dev', 'npm run dev'], ['build:web', 'npm run build:web'], ['odd one', "npm run 'odd one'"], ['make test', 'make test'], ['ship', 'make ship']].map(([id, command]) => ({ id, name: id, command, ...(!command!.startsWith('make') && { does: 'x' }) })));
    expect((await post('open', { path: home })).status).toBe(400);
    expect((await post('open', { path: '/' })).status).toBe(400);
    expect((await post('trash', { path: home })).status).toBe(400);
    await post('forget', { path: away });
    expect((await get<Start>('start')).projects.some((p) => p.path === away)).toBe(false);
    expect(fs.existsSync(away)).toBe(true);
  });

  it('shows what changed since the last commit', async () => {
    const dir = at('repo');
    put(path.join(dir, 'src', 'a.ts'), 'one\ntwo\nthree\n'); put(path.join(dir, 'gone.txt'), 'x\n'); put(path.join(dir, '.gitignore'), 'out\n'); put(path.join(dir, 'خطة عمل.txt'), 'x\n');
    git(dir, 'init', '--quiet'); git(dir, 'add', '-A'); git(dir, 'commit', '--quiet', '-m', 'x');
    expect((await look(dir)).project!.changes).toEqual([]);
    put(path.join(dir, 'src', 'a.ts'), 'one\n2\nthree\nfour\n'); fs.rmSync(path.join(dir, 'gone.txt')); put(path.join(dir, 'src', 'new', 'b.ts'), 'a\nb'); put(path.join(dir, 'out', 'big.js')); fs.appendFileSync(path.join(dir, 'خطة عمل.txt'), 'y\n');
    const { project } = await look(dir, { wide: [path.join(dir, 'src'), home, path.join(dir, 'never')] });
    expect(project!.changes).toEqual([
      { path: path.join(dir, 'gone.txt'), what: 'gone', plus: 0, minus: 1 }, { path: path.join(dir, 'src', 'a.ts'), what: 'changed', plus: 2, minus: 1 },
      { path: path.join(dir, 'src', 'new', 'b.ts'), what: 'new', plus: 2, minus: null }, { path: path.join(dir, 'خطة عمل.txt'), what: 'changed', plus: 1, minus: 0 },
    ]);
    expect(Object.keys(project!.folders)).toEqual([dir, path.join(dir, 'src')]);
    expect(project!.folders[dir]!.map((e) => [e.name, e.folder, e.ignored]).sort()).toEqual([['.gitignore', false, false], ['out', true, true], ['src', true, false], ['خطة عمل.txt', false, false]]);
    expect(await get('before', { path: path.join(dir, 'src', 'a.ts') })).toEqual({ text: 'one\ntwo\nthree\n' });
    expect(await get('before', { path: path.join(dir, 'gone.txt') })).toEqual({ text: 'x\n' });
    expect(await get('before', { path: path.join(dir, 'src', 'new', 'b.ts') })).toEqual({ text: null });
    // A project can be a part of a repository.
    expect((await look(path.join(dir, 'src'))).project!.changes!.map((c) => c.path)).toEqual([path.join(dir, 'src', 'a.ts'), path.join(dir, 'src', 'new', 'b.ts')]);
    fs.mkdirSync(path.join(home, 'bare')); put(path.join(home, 'bare', 'node_modules', 'x.js'));
    expect((await look(path.join(home, 'bare'))).project).toMatchObject({ changes: null, head: null, folders: { [path.join(home, 'bare')]: [{ name: 'node_modules', ignored: true }] } });
  });

  it('saves a text only in place of the one that was read', async () => {
    const file = put(at('repo', 'run.sh'), '#!/bin/sh\r\necho a\r\n'); fs.chmodSync(file, 0o755);
    const { text, version } = await get<Text>('text', { path: file });
    expect(text).toBe('#!/bin/sh\r\necho a\r\n');
    expect((await look(null, { open: [{ path: file, have: version }] })).texts).toEqual({});
    const saved = await post('text', { path: file, text: text.replace('a', 'b'), was: version });
    expect(saved.status).toBe(200);
    expect(read(file)).toBe('#!/bin/sh\r\necho b\r\n');
    expect(fs.statSync(file).mode & 0o777).toBe(0o755);
    fs.writeFileSync(file, 'other\n');
    expect(await post('text', { path: file, text: 'mine\n', was: saved.version! })).toMatchObject({ status: 409, now: { text: 'other\n' } });
    expect(read(file)).toBe('other\n');
    const gone = at('repo', 'nothing.ts');
    expect((await look(null, { open: [{ path: file, have: version }, { path: gone, have: 'x' }] })).texts).toMatchObject({ [file]: { text: 'other\n' }, [gone]: null });
    expect((await call(`code/text?${new URLSearchParams({ path: put(at('repo', 'a.bin'), Buffer.from([0, 1, 255])) })}`)).status).toBe(415);
  });

  it('finds files and lines', async () => {
    const dir = at('repo');
    put(path.join(dir, 'src', 'tides.ts'), 'export function nextTide() {}\n// nextTide, NEXTTIDE\n'); put(path.join(dir, 'out', 'copy.js'), 'nextTide');
    const small = await get<Found>('search', { path: dir, words: 'nexttide' });
    expect(small.lines).toEqual([{ path: path.join(dir, 'src', 'tides.ts'), lines: [{ n: 1, text: 'export function nextTide() {}', marks: [[16, 24]] }, { n: 2, text: '// nextTide, NEXTTIDE', marks: [[3, 11], [13, 21]] }] }]);
    expect((await get<Found>('search', { path: dir, words: 'nextTide' })).lines[0]!.lines[1]!.marks).toEqual([[3, 11]]);
    expect((await get<Found>('search', { path: dir, words: 'src tid' })).files).toEqual([path.join(dir, 'src', 'tides.ts')]);
    expect(await get<Found>('search', { path: dir, words: ' ' })).toEqual({ files: [], lines: [], more: false });
    expect((await post('where', { folder: dir, paths: ['src/tides.ts', 'tides.ts', 'none.ts', path.join(dir, 'run.sh')] })).found).toEqual({ 'src/tides.ts': path.join(dir, 'src', 'tides.ts'), 'tides.ts': path.join(dir, 'src', 'tides.ts'), [path.join(dir, 'run.sh')]: path.join(dir, 'run.sh') });
  });

  it('makes and renames files', async () => {
    const dir = at('repo');
    expect((await post('new', { into: dir, name: '.env' })).path).toBe(path.join(dir, '.env'));
    expect((await post('new', { into: dir, name: '.env' })).status).toBe(409);
    expect((await post('new', { into: dir, name: 'lib', folder: true })).status).toBe(200);
    expect((await post('rename', { path: path.join(dir, '.env'), name: 'env.txt' })).path).toBe(path.join(dir, 'env.txt'));
    expect((await post('rename', { path: path.join(dir, 'env.txt'), name: 'run.sh' })).status).toBe(409);
    expect((await post('rename', { path: path.join(dir, 'env.txt'), name: '../x' })).status).toBe(400);
  });

  it('runs commands that go on when nobody looks, and when Homeport is restarted', async () => {
    const dir = put(at("it's a \"folder\"", 'x.sh'), 'x').slice(0, -5);
    let page = await Page.open();
    page.run(dir, 'dev', 'echo "in=$PWD size=$(stty size)"; for i in 1 2 3 4 5 6 7 8 9; do sleep 0.4; echo tick-$i; done; sleep 60');
    await page.sees(`in=${dir} size=20 100`);
    expect(page.text).not.toContain('the setup says hello');
    expect(page.text).not.toContain('7770');
    expect(fs.statSync(runsFile).mode & 0o077).toBe(0);
    const { id } = page;
    await halt();
    await launch();
    page = await Page.open();
    await until(() => page.of('dev') !== undefined, 'the run');
    expect(page.of('dev')).toMatchObject({ id, ended: null, folder: dir });
    page.do({ do: 'show', id, cols: 100, rows: 20 });
    await page.sees('tick-9');
    page.do({ do: 'stop', id });
    expect(await page.ends('dev')).toMatchObject({ stopped: true });
    expect(page.text).toContain('tick-9');
    page.socket.close();
  });

  it('begins again instead of twice, and passes on what is typed', async () => {
    const page = await Page.open();
    page.run(home, 'ask', 'printf "name? "; read name; echo "hello $name"; exit 3');
    await page.sees('name? ');
    const { id } = page;
    page.run(home, 'ask', 'printf "name? "; read name; echo "hello $name"; exit 3');
    await until(() => page.id !== id && page.text.includes('name? '), 'the second one');
    expect(page.runs.filter((r) => r.task === 'ask').length).toBe(1);
    page.do({ do: 'type', text: 'Ada\r' });
    await page.sees('hello Ada');
    expect(await page.ends('ask')).toMatchObject({ code: 3, stopped: false });
    page.run(path.join(home, 'nowhere'), 'x', 'true');
    await until(() => page.failed !== '', 'the refusal');
    // Whoever does not listen to Control C is ended all the same.
    page.run(home, 'deaf', "trap '' INT; echo ready; while :; do sleep 0.1; done");
    await page.sees('ready');
    page.do({ do: 'stop', id: page.id });
    expect((await page.ends('deaf')).stopped).toBe(true);
    page.socket.close();
  });
});
