import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp, { type Color, type Sharp } from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Found, Listing, Places } from '../src/shared/files.ts';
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

describe('favourites', () => {
  const all = async () => ((await (await call('files/places')).json()) as Places).favourites.map((p) => [p.kind, p.name, p.path]);
  const made = (name: string) => { fs.mkdirSync(at('fav', name, 'deep'), { recursive: true }); return at('fav', name); };
  it('are kept in the order the person gives them, and only folders', async () => {
    const [a, b, c] = ['a', 'b', 'c'].map(made) as [string, string, string];
    expect(await all()).toEqual([]);
    for (const p of [a, b, c, a]) expect((await post('favourite', { path: p, at: 9 })).status).toBe(200);
    expect(await all()).toEqual([['favourite', 'b', b], ['favourite', 'c', c], ['favourite', 'a', a]]);
    await post('favourite', { path: a, at: 0 }); await post('favourite', { path: c, at: null });
    expect((await all()).map(([, name]) => name)).toEqual(['a', 'b']);
    expect((await post('favourite', { path: put(at('fav', 'file.txt')), at: 0 })).status).toBe(400);
    expect((await post('favourite', { path: at('fav', 'nowhere'), at: 0 })).status).toBe(404);
    expect((await post('favourite', { path: 'a', at: 0 })).status).toBe(400);
    expect((await call('files/favourite', { method: 'POST', headers: { cookie: '' }, body: '{}' })).status).toBe(401);
  });
  it('follow a folder to its new name and place, and can be taken away when it is gone', async () => {
    await post('favourite', { path: at('fav', 'a', 'deep'), at: 0 });
    await post('rename', { path: at('fav', 'a'), name: 'z' });
    expect((await all()).map(([, , p]) => p)).toEqual([at('fav', 'z', 'deep'), at('fav', 'z'), at('fav', 'b')]);
    await post('move', { paths: [at('fav', 'z')], into: at('fav', 'b') });
    expect((await all()).map(([, , p]) => p)).toEqual([at('fav', 'b', 'z', 'deep'), at('fav', 'b', 'z'), at('fav', 'b')]);
    fs.rmSync(at('fav', 'b'), { recursive: true });
    expect(await all()).toHaveLength(3);
    for (const p of ['b/z/deep', 'b/z', 'b']) expect((await post('favourite', { path: at('fav', p), at: null })).status).toBe(200);
    expect(await all()).toEqual([]);
  });
});

describe('searching', () => {
  const ask = async (words: string, more: Record<string, string> = { in: at('find') }) => {
    let found: Found;
    do { const r = await call(`files/find?${new URLSearchParams({ words, ...more })}`); expect(r.status).toBe(200); found = (await r.json()) as Found; } while (!found.over);
    return found;
  };
  const names = async (words: string, more?: Record<string, string>) => (await ask(words, more)).items.map((i) => i.path.slice(at('find').length + 1));
  beforeAll(() => {
    for (const f of ['Budget.csv', 'Trips/Budget 2025.csv', 'Trips/Summer/My budget.txt', 'Trips/Summer/rebudgeted.txt', 'Trips/Summer/Café Zürich.jpg', 'Trips/كتاب الرحلة.pdf', 'app/node_modules/budget/index.js', '.secret/budget.key', 'Tool.app/Contents/budget.plist']) put(at('find', f));
    fs.symlinkSync(at('find', 'Trips'), at('find', 'Trips', 'round')); fs.symlinkSync('/nowhere', at('find', 'budget lost'));
  });
  it('finds names in every folder, the best ones first', async () => {
    expect(await names('budget')).toEqual(['Budget.csv', 'Trips/Budget 2025.csv', 'Trips/Summer/My budget.txt', 'Trips/Summer/rebudgeted.txt']);
    expect((await ask('budget')).items[0]).toMatchObject({ name: 'Budget.csv', path: at('find', 'Budget.csv'), folder: false, size: 1, count: null, hidden: false });
    expect(await names('BUDGET 2025')).toEqual(['Trips/Budget 2025.csv']);
    expect((await names('summer budget')).sort()).toEqual(['Trips/Summer/My budget.txt', 'Trips/Summer/rebudgeted.txt']);
    expect(await names('.csv')).toHaveLength(2);
    expect((await ask('trips')).items[0]).toMatchObject({ name: 'Trips', folder: true });
    expect(await names('nothing like it')).toEqual([]);
    expect(await names('  ')).toEqual([]);
  });
  it('does not mind accents, and knows every script', async () => {
    expect(await names('cafe zurich')).toEqual(['Trips/Summer/Café Zürich.jpg']);
    expect(await names('الرحله')).toEqual(['Trips/كتاب الرحلة.pdf']);
  });
  it('shows what is hidden only when asked, and never goes through what programs made', async () => {
    const hidden = await names('budget', { in: at('find'), hidden: '1' });
    expect(hidden).toContain('.secret/budget.key');
    expect(hidden.some((n) => /node_modules|Tool\.app/.test(n))).toBe(false);
    expect(await names('budget', { in: at('find', 'app', 'node_modules') })).toEqual(['app/node_modules/budget']);
  });
  it('looks everywhere without a folder', async () => {
    expect(await names('café zürich', {})).toEqual(['Trips/Summer/Café Zürich.jpg']);
  });
  it('knows at once what was changed here', async () => {
    expect(await names('fresh')).toEqual([]);
    await upload(at('find'), 'fresh.txt', 'x');
    expect(await names('fresh')).toEqual(['fresh.txt']);
    await post('rename', { path: at('find', 'fresh.txt'), name: 'fresher.txt' });
    expect(await names('fresh')).toEqual(['fresher.txt']);
  });
  it('says when there is more than it shows', async () => {
    for (let i = 0; i < 230; i++) put(at('find', 'many', `leaf ${i}.txt`));
    await post('folder', { into: at('find'), name: 'to read the names again' });
    const found = await ask('leaf');
    expect([found.items.length, found.more]).toEqual([200, true]);
  });
  it('is only for the admin, and wants a whole path', async () => {
    expect((await call('files/find?words=budget', { headers: { cookie: '' } })).status).toBe(401);
    expect((await call('files/find?words=budget&in=Documents')).status).toBe(400);
  });
  it('packs files with the same name together', async () => {
    const twins = [put(at('find', 'one', 'twin.txt'), '1'), put(at('find', 'two', 'Twin.txt'), '2')];
    const { id } = await post('bundle', { paths: twins });
    fs.writeFileSync(at('got.zip'), Buffer.from(await (await call(`files/download?bundle=${id}`)).arrayBuffer()));
    execFileSync('ditto', ['-x', '-k', at('got.zip'), at('twins')]);
    expect(fs.readdirSync(at('twins')).sort()).toEqual(['Twin 2.txt', 'twin.txt']);
  });
});

describe('previews', () => {
  const mac = process.platform === 'darwin';
  const plain = (width: number, height: number, background: Color = '#c33') => sharp({ create: { width, height, channels: 4, background } });
  const see = (file: string, size = 'small', headers = {}) => call(`files/picture?${new URLSearchParams({ path: file, size })}`, { headers });
  const seen = async (file: string, size = 'small') => {
    const r = await see(file, size);
    expect([path.basename(file), r.status]).toEqual([path.basename(file), 200]);
    return sharp(Buffer.from(await r.arrayBuffer()));
  };
  const sizeOf = async (picture: Sharp) => { const { width, height, format } = await picture.metadata(); return [width, height, format]; };
  const colour = async (picture: Sharp) => [...(await picture.ensureAlpha().raw().toBuffer()).subarray(0, 4)];
  const measured = async (file: string) => (await call(`files/measure?${new URLSearchParams({ path: file })}`)).json();
  /** A document of one empty page. */
  const page = (width: number, height: number) => {
    const parts = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${width} ${height}]>>`];
    let text = '%PDF-1.4\n'; const starts: number[] = [];
    parts.forEach((part, i) => { starts.push(text.length); text += `${i + 1} 0 obj${part}endobj\n`; });
    return `${text}xref\n0 4\n0000000000 65535 f \n${starts.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 4/Root 1 0 R>>\nstartxref\n${text.length}\n%%EOF`;
  };

  it('are small copies, the right way up, and leave the file alone', async () => {
    const original = await plain(1200, 800).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const file = put(at('previews', 'turned.jpg'), original);
    expect(await sizeOf(await seen(file))).toEqual([213, 320, 'webp']);
    expect(await sizeOf(await seen(file, 'large'))).toEqual([800, 1200, 'webp']);
    expect(await measured(file)).toEqual({ width: 800, height: 1200 });
    expect(fs.readFileSync(file).equals(original)).toBe(true);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['turned.jpg']);
  });
  it('are never larger than the picture, and stay clear', async () => {
    const file = put(at('previews', 'clear.png'), await plain(40, 20, { r: 0, g: 0, b: 0, alpha: 0 }).png().toBuffer());
    const small = await seen(file);
    expect(await sizeOf(small)).toEqual([40, 20, 'webp']);
    expect((await colour(small))[3]).toBe(0);
  });
  it('are asked for again only after a change', async () => {
    const file = put(at('previews', 'changing.png'), await plain(50, 50, '#f00').png().toBuffer());
    const first = await see(file); const etag = first.headers.get('etag')!;
    await first.arrayBuffer();
    expect((await see(file, 'small', { 'if-none-match': etag })).status).toBe(304);
    put(file, await plain(60, 60, '#00f').png().toBuffer());
    expect(await sizeOf(await seen(file))).toEqual([60, 60, 'webp']);
  });
  it('cannot run what is hidden in a drawing', async () => {
    const file = put(at('previews', 'drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><script>alert(1)</script><rect width="20" height="10" fill="#00f"/></svg>');
    const r = await see(file, 'large');
    expect(r.headers.get('content-type')).toBe('image/webp');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    const [width, height] = await sizeOf(sharp(Buffer.from(await r.arrayBuffer())));
    expect(Number(width)).toBeGreaterThan(1000);
    expect(Number(width) / Number(height)).toBeCloseTo(2, 1);
  });
  it('say when there is nothing to see, and are only for the admin', async () => {
    for (const [name, text] of [['notes.txt', 'x'], ['broken.jpg', 'no picture'], ['empty.png', '']] as const) expect([name, (await see(put(at('previews', name), text))).status]).toEqual([name, 415]);
    expect((await see(at('previews', 'nowhere.jpg'))).status).toBe(404);
    expect((await see(at('previews', 'clear.png'), 'huge')).status).toBe(415);
    for (const what of ['picture', 'measure']) expect((await call(`files/${what}?size=small&path=${encodeURIComponent(at('previews', 'clear.png'))}`, { headers: { cookie: '' } })).status).toBe(401);
  });
  it.runIf(mac)('show photos of an iPhone and documents', async () => {
    const photo = at('previews', 'photo.heic');
    execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', put(at('previews', 'photo.png'), await plain(900, 600).png().toBuffer()), '--out', photo], { stdio: 'pipe' });
    expect(await sizeOf(await seen(photo))).toEqual([320, 213, 'webp']);
    expect(await measured(photo)).toEqual({ width: 900, height: 600 });
    const paper = await seen(put(at('previews', 'paper.pdf'), page(200, 400)));
    expect(await sizeOf(paper)).toEqual([160, 320, 'webp']);
    expect(await colour(paper)).toEqual([255, 255, 255, 255]);
  });
  it.runIf(mac)('leave no tool running when Homeport stops', async () => {
    const script = put(path.join(home, 'stop.mts'), `
      import fs from 'node:fs';
      import { pictureOf } from ${JSON.stringify(path.join(root, 'src/server/previews.ts'))};
      const film = process.argv[2]!;
      void pictureOf(film, fs.statSync(film), 'small', new AbortController().signal).catch(() => {});
      setTimeout(() => process.exit(0), 1000);`);
    const film = put(at('previews', 'broken film.mp4'), Buffer.alloc(9000, 7));
    execFileSync(process.execPath, ['--import', 'tsx', script, film], { cwd: root, env: { ...process.env, HOMEPORT_HOME: home } });
    const left = () => execFileSync('/bin/ps', ['-axo', 'command'], { encoding: 'utf8' }).split('\n').filter((line) => line.startsWith('/usr/bin/qlmanage') && line.includes(film));
    await until(async () => left().length === 0, 'the tool to be gone', 3000);
  });
  it('do not fill the disk', async () => {
    const { tidy } = await import('../src/server/previews.ts');
    const folder = path.join(paths.run, 'previews');
    for (const name of fs.readdirSync(folder)) fs.rmSync(path.join(folder, name), { recursive: true });
    const day = 86_400;
    put(path.join(folder, 'work-stopped', 'half.png')); fs.utimesSync(path.join(folder, 'work-stopped'), Date.now() / 1000 - 7200, Date.now() / 1000 - 7200);
    put(path.join(folder, 'work-now', 'half.png'));
    for (const [name, days] of [['forgotten', 40], ['older', 3], ['old', 2], ['new', 1]] as const) { fs.writeFileSync(path.join(folder, name), Buffer.alloc(1000)); const when = Date.now() / 1000 - days * day; fs.utimesSync(path.join(folder, name), when, when); }
    await tidy(1e6);
    expect(fs.readdirSync(folder).sort()).toEqual(['new', 'old', 'older', 'work-now']);
    fs.rmSync(path.join(folder, 'work-now'), { recursive: true });
    await tidy(2600);
    expect(fs.readdirSync(folder).sort()).toEqual(['new', 'old']);
  });
});
