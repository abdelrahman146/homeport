import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Listing, Places } from '../src/shared/files.ts';
import { freePort, freshHome, until } from './helpers.ts';

/** Real files behind a real nginx, in a home folder made for this. */
const home = freshHome();
const { hashPassword } = await import('../src/server/access.ts');
const { ensureHome, paths } = await import('../src/server/paths.ts');
const root = path.join(import.meta.dirname, '..');
const at = (...parts: string[]) => path.join(home, 'Documents', ...parts);
const put = (file: string, text: string | Buffer = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
const read = (file: string) => fs.readFileSync(file, 'utf8');
let port = 0;
let main: ChildProcess;
let cookie = '';
let password = '';
const write = (files: boolean) => fs.writeFileSync(paths.config, `port: ${port}\ntailscale: false\nfiles: ${files}\nadmin: { username: me, password: ${password} }\n`);

// A connection for each request: nginx closes the open ones when the config changes.
const call = (what: string, { headers = {}, ...more }: RequestInit & { headers?: Record<string, string> } = {}) => fetch(`http://127.0.0.1:${port}/api/${what}`, { ...more, headers: { cookie, connection: 'close', ...headers } });
const post = async (what: string, json: object) => { const r = await call(`files/${what}`, { method: 'POST', body: JSON.stringify(json) }); return { status: r.status, ...((await r.json()) as { error?: string; id?: string }) }; };
const list = async (dir: string) => (await (await call(`files/list?path=${encodeURIComponent(dir)}`)).json()) as Listing;
const upload = async (into: string, name: string, body: string | Buffer) => { const r = await call(`files/upload?${new URLSearchParams({ into, name })}`, { method: 'POST', body: body as BodyInit }); return { status: r.status, ...((await r.json()) as { name?: string; error?: string }) }; };
const download = (file: string, headers = {}) => call(`files/download?path=${encodeURIComponent(file)}`, { headers });

beforeAll(async () => {
  ensureHome();
  port = await freePort();
  password = await hashPassword('correct horse');
  write(false);
  main = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src/server/main.ts')], { cwd: root, env: { ...process.env, HOMEPORT_HOME: home, HOME: home }, stdio: 'inherit' });
  await until(() => call('health').then((r) => r.ok, () => false), 'Homeport');
});
afterAll(async () => {
  const over = new Promise((r) => main.once('exit', r));
  main.kill('SIGTERM');
  await over;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('files', () => {
  it('are only there when the config turns them on, and only for the admin', async () => {
    const view = async () => ((await (await call('view')).json()) as { files: string | null }).files;
    expect(await view()).toBe(null);
    expect((await call('files/places')).status).toBe(404);
    write(true);
    await until(async () => (await view().catch(() => null)) === 'locked', 'the files');
    const file = put(at('secret.txt'), 'secret');
    for (const what of ['places', `list?path=${home}`, `download?path=${file}`]) expect((await call(`files/${what}`)).status).toBe(401);
    expect((await upload(at(), 'new.txt', 'x')).status).toBe(401);
    for (const what of ['folder', 'rename', 'move', 'trash', 'bundle']) expect((await post(what, { path: file, paths: [file], into: home, name: 'x' })).status).toBe(401);
    expect(fs.readdirSync(at())).toEqual(['secret.txt']);
    cookie = (await call('login', { method: 'POST', body: JSON.stringify({ username: 'me', password: 'correct horse' }) })).headers.get('set-cookie')!.split(';')[0]!;
    expect(await view()).toBe('open');
    expect((await call('files/trash', { method: 'POST', headers: { origin: 'https://evil.example' }, body: JSON.stringify({ paths: [file] }) })).status).toBe(403);
    expect(read(file)).toBe('secret');
  });

  it('are shown with what matters about them', async () => {
    put(at('Trip', 'one.txt'), '12345'); put(at('Trip', '.hidden')); put(at('Trip', 'Inside', 'a')); put(at('Trip', 'Inside', '.b'));
    fs.symlinkSync(at('Trip', 'Inside'), at('Trip', 'link')); fs.symlinkSync('/nowhere', at('Trip', 'broken'));
    execFileSync('mkfifo', [at('Trip', 'pipe')]);
    const { items } = await list(at('Trip'));
    const seen = Object.fromEntries(items.map((i) => [i.name, i]));
    expect(Object.keys(seen).sort()).toEqual(['.hidden', 'Inside', 'broken', 'link', 'one.txt']);
    expect(seen['one.txt']).toMatchObject({ folder: false, size: 5, count: null, hidden: false });
    expect(Math.abs(seen['one.txt']!.changed - Date.now())).toBeLessThan(60_000);
    expect(seen.Inside).toMatchObject({ folder: true, count: 1 });
    expect(seen.link).toMatchObject({ folder: true });
    expect(seen['.hidden']).toMatchObject({ hidden: true });
    // Counting in there would make macOS ask the person at the Mac, before anybody opened anything.
    expect((await list(home)).items.find((i) => i.name === 'Documents')).toMatchObject({ folder: true, count: null });
    const { places } = (await (await call('files/places')).json()) as Places;
    expect(places.slice(0, 2)).toEqual([{ kind: 'home', name: 'Home', path: home }, { kind: 'documents', name: 'Documents', path: at() }]);
    expect(places.at(-1)).toMatchObject({ kind: 'computer', path: '/' });
  });
  it('say what is wrong with a path', async () => {
    for (const [dir, status] of [[at('nope'), 404], [at('secret.txt'), 400], ['Documents', 400], ['', 400], [`${home}\0`, 400]] as const) expect((await call(`files/list?path=${encodeURIComponent(dir)}`)).status).toBe(status);
    fs.mkdirSync(at('shut'), { mode: 0 });
    const shut = await call(`files/list?path=${encodeURIComponent(at('shut'))}`);
    expect([shut.status, ((await shut.json()) as { error: string }).error]).toEqual([403, 'Your user on this computer may not do this.']);
    fs.rmdirSync(at('shut'));
  });

  it('are uploaded whole, and never over another one', async () => {
    const large = randomBytes(30 * 1024 * 1024);
    expect(await upload(at('Trip'), 'صورة 🚀.jpg', large)).toEqual({ status: 200, name: 'صورة 🚀.jpg' });
    expect(fs.readFileSync(at('Trip', 'صورة 🚀.jpg')).equals(large)).toBe(true);
    expect((await upload(at('Trip'), 'one.txt', 'other')).name).toBe('one 2.txt');
    expect((await upload(at('Trip'), 'one.txt', '')).name).toBe('one 3.txt');
    expect([read(at('Trip', 'one.txt')), read(at('Trip', 'one 2.txt')), read(at('Trip', 'one 3.txt'))]).toEqual(['12345', 'other', '']);
    for (const name of ['', '..', 'a/b', '../x', 'x'.repeat(300)]) expect((await upload(at('Trip'), name, 'x')).status).toBe(400);
    expect((await upload(at('nope'), 'a.txt', 'x')).status).toBe(404);
  });
  it('leave nothing behind when an upload is interrupted', async () => {
    const before = fs.readdirSync(at('Trip'));
    const req = http.request({ host: '127.0.0.1', port, path: `/api/files/upload?${new URLSearchParams({ into: at('Trip'), name: 'half.bin' })}`, method: 'POST', headers: { cookie, 'content-length': 50_000_000 } });
    req.on('error', () => {});
    req.write(randomBytes(3_000_000));
    await until(() => fs.readdirSync(at('Trip')).some((n) => n.endsWith('.part')), 'the upload to begin');
    req.destroy();
    await until(() => fs.readdirSync(at('Trip')).length === before.length, 'the part to go');
    expect(fs.readdirSync(at('Trip'))).toEqual(before);
  });

  it('are downloaded as files and never shown as pages', async () => {
    const page = await download(put(at(`it's "ü".html`), '<script>1</script>'));
    expect(page.headers.get('content-type')).toBe('application/octet-stream');
    expect(page.headers.get('content-disposition')).toBe(`attachment; filename="it's ___.html"; filename*=UTF-8''it%27s%20%22%C3%BC%22.html`);
    expect(page.headers.get('content-security-policy')).toContain('sandbox');
    expect(await page.text()).toBe('<script>1</script>');
    const file = put(at('ten.txt'), '0123456789');
    const part = async (range: string, more = {}) => { const r = await download(file, { range, ...more }); return [r.status, r.headers.get('content-range'), await r.text()]; };
    expect(await part('bytes=3-5')).toEqual([206, 'bytes 3-5/10', '345']);
    expect(await part('bytes=7-')).toEqual([206, 'bytes 7-9/10', '789']);
    expect(await part('bytes=-2')).toEqual([206, 'bytes 8-9/10', '89']);
    expect(await part('bytes=10-')).toEqual([416, 'bytes */10', '']);
    expect(await part('bytes=3-5', { 'if-range': '"older"' })).toEqual([200, null, '0123456789']);
    expect(await (await download(put(at('empty'), ''))).text()).toBe('');
    expect((await download(at('Trip', 'pipe'))).status).toBe(400);
    expect((await download(at('nope'))).status).toBe(404);
    expect((await call(`files/download?look=1&path=${encodeURIComponent(file)}`)).headers.get('content-disposition')).toBe(null);
  });
  it('are packed when it is a folder or several', async () => {
    const unpack = async (r: Response, to: string) => { fs.writeFileSync(at('got.zip'), Buffer.from(await r.arrayBuffer())); execFileSync('ditto', ['-x', '-k', at('got.zip'), at(to)]); fs.rmSync(at('got.zip')); return fs.readdirSync(at(to), { recursive: true }).map((n) => String(n).normalize('NFC')).sort(); };
    fs.chmodSync(put(at('Trip', 'mine')), 0);
    const folder = await download(at('Trip'));
    expect(folder.headers.get('content-disposition')).toContain('filename="Trip.zip"');
    expect(await unpack(folder, 'out')).toEqual(['Not included.txt', 'Trip', 'Trip/.hidden', 'Trip/Inside', 'Trip/Inside/.b', 'Trip/Inside/a', 'Trip/one 2.txt', 'Trip/one 3.txt', 'Trip/one.txt', 'Trip/صورة 🚀.jpg'].sort());
    expect(read(at('out', 'Not included.txt'))).toMatch(/Trip\/broken\nTrip\/link \(a link to another folder\)\nTrip\/mine\n/);
    expect(fs.readFileSync(at('out', 'Trip', 'صورة 🚀.jpg')).equals(fs.readFileSync(at('Trip', 'صورة 🚀.jpg')))).toBe(true);
    const { id } = await post('bundle', { paths: [at('ten.txt'), at('Trip', 'Inside')] });
    const both = await call(`files/download?bundle=${id}`);
    expect(both.headers.get('content-disposition')).toContain('filename="Documents.zip"');
    expect(await unpack(both, 'both')).toEqual(['Inside', 'Inside/.b', 'Inside/a', 'ten.txt']);
    expect((await call('files/download?bundle=x')).status).toBe(404);
  });

  it('get new folders and names, without losing what is there', async () => {
    expect((await post('folder', { into: at(), name: ' New ' })).status).toBe(200);
    expect((await post('folder', { into: at(), name: 'New' })).status).toBe(409);
    put(at('a.txt'), 'a'); put(at('b.txt'), 'b');
    expect(await post('rename', { path: at('a.txt'), name: 'b.txt' })).toEqual({ status: 409, error: '“b.txt” is already there.' });
    expect((await post('rename', { path: at('a.txt'), name: 'x/y' })).status).toBe(400);
    expect((await post('rename', { path: at('a.txt'), name: 'A.txt' })).status).toBe(200);
    expect(fs.readdirSync(at())).toContain('A.txt');
    expect([read(at('A.txt')), read(at('b.txt'))]).toEqual(['a', 'b']);
  });
  it('move, all of them or none', async () => {
    put(at('New', 'b.txt'), 'there');
    expect(await post('move', { paths: [at('A.txt'), at('b.txt')], into: at('New') })).toEqual({ status: 409, error: '“b.txt” is already there. Nothing was moved.' });
    expect(fs.readdirSync(at('New'))).toEqual(['b.txt']);
    expect((await post('move', { paths: [at('A.txt'), at('Trip')], into: at('New') })).status).toBe(200);
    expect(fs.readdirSync(at('New')).sort()).toEqual(['A.txt', 'Trip', 'b.txt']);
    expect((await post('move', { paths: [at('New')], into: at('New', 'Trip') })).status).toBe(409);
    for (const what of [home, path.dirname(home), '/']) expect((await post('move', { paths: [what], into: at() })).status).toBe(403);
  });
  it.runIf(process.platform === 'darwin')('go to the Trash and are not deleted', async () => {
    const name = `homeport test ${randomBytes(6).toString('hex')} "ü".txt`;
    const inTrash = path.join(os.userInfo().homedir, '.Trash', name);
    put(at(name), 'still here');
    try {
      expect((await post('trash', { paths: [at(name)] })).status).toBe(200);
      expect(fs.existsSync(at(name))).toBe(false);
      expect(read(inTrash)).toBe('still here');
    } finally { fs.rmSync(inTrash, { force: true }); }
    expect((await post('trash', { paths: [at(name)] })).status).toBe(404);
    expect((await post('trash', { paths: [] })).status).toBe(400);
    expect((await post('trash', { paths: [home] })).status).toBe(403);
    expect(fs.existsSync(home)).toBe(true);
  });
});
