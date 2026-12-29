import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Facts, type Inside, isSecret } from '../src/shared/docker.ts';
import { FakeDocker, type Tree, box, packed, picture } from './fake-docker.ts';
import { freshHome } from './helpers.ts';

/** Never the real Docker: this is set before anything that would look for it. */
const home = freshHome();
const fake = new FakeDocker(path.join(home, 'd'));
process.env.HOMEPORT_DOCKER = fake.cli;
const { ensureHome } = await import('../src/server/paths.ts');
const { dockerApi } = await import('../src/server/docker.ts');
const { LIST, innersOf } = await import('../src/server/inside.ts');
const { entries } = await import('../src/server/tar.ts');

let door: 'open' | 'locked' | null = 'open';
const api = dockerApi(() => door);
const ask = (what: string, q: Record<string, string>) => api.request(`/${what}?${new URLSearchParams(q)}`);
const get = async <T>(what: string, q: Record<string, string>) => { const r = await ask(what, q); const json = (await r.json()) as T & { error?: string }; if (r.status !== 200) throw new Error(`${r.status} ${json.error}`); return json; };
const look = (of: Record<string, string>, at: string, more = {}) => get<Inside>('inside', { ...of, path: at, ...more });
const names = (i: Inside) => i.items!.map((x) => `${x.name}${x.kind === 'folder' ? '/' : x.kind === 'other' ? '?' : ''}${x.link ? '@' : ''}`).sort();

const LONG = `${'very-'.repeat(30)}long name ü.txt`;
const APP: Tree = { '/app/server.js': 'listen(3000)\n', '/app/data/a b.csv': '1,2\n', [`/app/data/${LONG}`]: 'x', '/app/logo.png': Buffer.from([137, 80, 78, 71, 0, 1]), '/app/tool': Buffer.from([0, 1, 2, 255]), '/app/now': { to: 'data' }, '/app/gone': { to: '/nowhere' }, '/app/pipe': { special: true }, '/etc/hosts': '127.0.0.1 localhost\n', '/bin': { to: 'usr/bin' }, '/usr/bin/node': 'x'.repeat(2000), '/empty': null };
beforeAll(async () => { ensureHome(); await fake.wake(); });
beforeEach(() => {
  door = 'open'; fake.asked = [];
  fake.boxes = [box('api', { files: APP, volumes: ['shop_data'] }), box('off', { state: 'exited', files: APP }), box('bare', { files: APP, shell: false })];
  fake.pictures = [picture('big', ['big:1'], 900), picture('small', ['small:1'], 5)];
  fake.volumes = [{ name: 'shop_data', size: 10, files: { '/orders.db': 'orders', '/old/2025.db': 'older' } }, { name: 'left', size: 10, files: { '/note.txt': 'still here' } }];
});
afterAll(async () => { await fake.quit(); fs.rmSync(home, { recursive: true, force: true }); });

describe('the files in a container', () => {
  it('are shown the same whether it runs, is off, or has no tools', async () => {
    const ids = fake.boxes.map((b) => b.id);
    for (const [i, id] of ids.entries()) {
      expect(names(await look({ id: id }, '/')), String(i)).toEqual(['app/', 'bin/@', ...(i ? [] : ['data/']), 'empty/', 'etc/', 'usr/']);
      expect(names(await look({ id: id }, '/app')), String(i)).toEqual(['data/', 'gone?@', 'logo.png', 'now/@', 'pipe?', 'server.js', 'tool']);
      expect(names(await look({ id: id }, '/app/now')), String(i)).toEqual([LONG, 'a b.csv'].sort());
      expect((await look({ id: id }, '/app')).items!.find((x) => x.name === 'server.js')).toMatchObject({ size: 13, kind: 'file' });
      expect((await look({ id: id }, '/empty')).items).toEqual([]);
    }
  });
  it('can be read, and nobody has to say that it is a file', async () => {
    const id = fake.boxes[0]!.id;
    for (const more of [{}, { is: 'file' }]) expect(await look({ id }, '/app/server.js', more)).toMatchObject({ items: null, file: { text: 'listen(3000)\n', cut: false, size: 13 } });
    expect((await look({ id }, '/app/tool', { is: 'file' })).file!.text).toBe(null);
    expect((await look({ id }, '/bin/node', { is: 'file' })).file!.size).toBe(2000);
    fake.boxes[0]!.files = { '/large.txt': 'ü'.repeat(400_000) };
    const { file } = await look({ id }, '/large.txt', { is: 'file' });
    expect(file).toMatchObject({ cut: true, size: 800_000 }); expect(file!.text).toMatch(/^ü+$/);
  });
  it('are nowhere above the top, and say when they are gone', async () => {
    const { id } = fake.boxes[0]!;
    expect(names(await look({ id }, '/../../etc'))).toEqual(['hosts']);
    await expect(look({ id }, '/nothing')).rejects.toThrow('409 It is not there any more');
    await expect(look({ id }, '/app/gone', { is: 'file' })).rejects.toThrow('409');
    await expect(look({ id }, '/app/pipe', { is: 'file' })).rejects.toThrow('409 This is not a file');
    await expect(look({ id: 'f'.repeat(64) }, '/')).rejects.toThrow('409 It is not there any more.');
    for (const q of [{}, { id: 'x' }, { volume: '../x' }, { id: `${'a'.repeat(64)}/../..` }] as Record<string, string>[]) expect((await ask('inside', q)).status).toBe(400);
  });
  it('are downloaded as they are, and a folder as one archive', async () => {
    const { id } = fake.boxes[0]!;
    expect((await ask('file', { id, path: '/app/server.js', look: '1' })).status).toBe(200);
    const one = await ask('file', { id, path: '/app/data/a b.csv' });
    expect(await one.text()).toBe('1,2\n'); expect(one.headers.get('content-disposition')).toContain('attachment; filename="a b.csv"'); expect(one.headers.get('content-length')).toBe('4');
    const all = await ask('file', { id, path: '/app/data' });
    expect(all.headers.get('content-disposition')).toContain('data.tar');
    const found: string[] = []; for await (const e of entries((async function* () { yield Buffer.from(await all.arrayBuffer()); })())) found.push(e.name);
    expect(found).toEqual(['data/', 'data/a b.csv', `data/${LONG}`]);
    expect((await ask('file', { id, path: '/app/pipe' })).status).toBe(409);
  });
  it('are only shown in the page when they are pictures, and can do nothing there', async () => {
    const { id } = fake.boxes[0]!;
    const shown = await ask('file', { id, path: '/app/logo.png', show: '1' });
    expect(shown.headers.get('content-type')).toBe('image/png'); expect(shown.headers.get('content-security-policy')).toContain('sandbox');
    expect((await ask('file', { id, path: '/app/server.js', show: '1' })).status).toBe(409);
  });
});

describe('a volume', () => {
  it('is looked into through a container that has it', async () => {
    expect(names(await look({ volume: 'shop_data' }, '/'))).toEqual(['old/', 'orders.db']);
    expect((await look({ volume: 'shop_data' }, '/old/2025.db', { is: 'file' })).file!.text).toBe('older');
    expect(fake.asked.filter((a) => a.includes('create'))).toEqual([]);
  });
  it('that nothing uses gets a helper for a moment, which never runs', async () => {
    expect(names(await look({ volume: 'left' }, '/'))).toEqual(['note.txt']);
    expect(await (await ask('file', { volume: 'left', path: '/note.txt' })).text()).toBe('still here');
    await expect.poll(() => fake.boxes.map((b) => b.name)).toEqual(['api', 'off', 'bare']);
    expect(fake.asked.filter((a) => /start$/.test(a))).toEqual([]); expect(fake.volumes).toHaveLength(2);
  });
  it('is never made by looking for it', async () => {
    await expect(look({ volume: 'typo' }, '/')).rejects.toThrow('409 It is not there any more.'); expect(fake.volumes).toHaveLength(2);
    fake.pictures = []; await expect(look({ volume: 'left' }, '/x')).rejects.toThrow('409 Docker needs at least one image');
  });
});

describe('the list that a container makes of a folder', () => {
  it('names everything in it, however it is called', () => {
    const dir = path.join(home, 'list'); fs.mkdirSync(path.join(dir, 'a folder'), { recursive: true }); fs.mkdirSync(path.join(home, 'bin'));
    // macOS has another "stat" than the small systems in containers.
    fs.writeFileSync(path.join(home, 'bin/stat'), `#!/bin/sh\nif /usr/bin/stat -c %n / >/dev/null 2>&1; then exec /usr/bin/stat "$@"; fi\nL=; [ "$1" = -L ] && { L=-L; shift; }\nshift 3\nexec /usr/bin/stat $L -f '%Xp %z %m %N' "$@"\n`, { mode: 0o755 });
    const odd = ['.hidden', '..twice', '-n', "it's $(x) `y`", 'two\nlines', 'ü *'];
    for (const name of odd) fs.writeFileSync(path.join(dir, name), 'four');
    fs.symlinkSync('a folder', path.join(dir, 'leads')); fs.symlinkSync('/nowhere', path.join(dir, 'broken'));
    const run = (at: string) => spawnSync('/bin/sh', ['-c', LIST, 'sh', at], { env: { PATH: `${path.join(home, 'bin')}:/usr/bin:/bin` } });
    const all = innersOf(String(run(dir).stdout));
    expect(all.map((i) => i.name).sort()).toEqual([...odd, 'a folder', 'leads', 'broken'].sort());
    for (const name of odd) expect(all.find((i) => i.name === name)).toMatchObject({ kind: 'file', size: 4, link: false });
    expect(all.find((i) => i.name === 'leads')).toMatchObject({ kind: 'folder', link: true }); expect(all.find((i) => i.name === 'broken')).toMatchObject({ kind: 'other', link: true });
    expect(innersOf(String(run(path.join(dir, 'a folder')).stdout))).toEqual([]);
    expect(run(path.join(dir, 'nothing')).status).toBe(98); expect(run('$(touch /tmp/never)').status).toBe(98);
  });
});

describe('archives', () => {
  it('are read in pieces of any size', async () => {
    const all = Buffer.concat([packed('top', null), packed(`top/${LONG}`, 'hello'), packed('top/b', 'y'.repeat(1300)), packed('top/l', { to: 'b' }), Buffer.alloc(1024)]);
    for (const step of [1, 7, 512, 5000]) {
      const got: string[] = [];
      for await (const e of entries((async function* () { for (let i = 0; i < all.length; i += step) yield all.subarray(i, i + step); })())) { let n = 0; if (e.name !== 'top/b') for await (const part of e.body()) n += part.length; got.push(`${e.name} ${e.kind} ${e.size} ${n} ${e.link}`); }
      expect(got, String(step)).toEqual(['top/ folder 0 0 ', `top/${LONG} file 5 5 `, 'top/b file 1300 0 ', 'top/l link 0 0 b']);
    }
  });
});

describe('how a container was made', () => {
  it('is told, but for what may be a password', async () => {
    fake.boxes = [box('api', { image: 'big:1', port: [8081, 3000], env: ['NODE_ENV=production', 'API_KEY=abc123', 'DATABASE_URL=postgres://me:hush@db/shop', 'EMPTY='], command: ['node', 'my server.js'], policy: 'unless-stopped', volumes: ['shop_data'], network: 'shop' })];
    const { id } = fake.boxes[0]!;
    const facts = await get<Facts>('facts', { id });
    expect(facts).toMatchObject({ image: 'big:1', starts: "node 'my server.js'", again: { name: 'unless-stopped' }, ports: [{ here: 8081, inside: 3000, kind: 'tcp', near: false }], keeps: [{ kind: 'volume', from: 'shop_data', inside: '/data', reads: false }], networks: ['shop'], most: null });
    expect(facts.settings).toEqual([{ name: 'API_KEY', value: null, own: true }, { name: 'DATABASE_URL', value: null, own: true }, { name: 'EMPTY', value: '', own: true }, { name: 'NODE_ENV', value: 'production', own: true }, { name: 'PATH', value: '/usr/bin:/bin', own: false }]);
    expect(JSON.stringify(facts)).not.toMatch(/abc123|hush/);
    expect(await get('hidden', { id, name: 'API_KEY' })).toEqual({ value: 'abc123' });
    await expect(get('hidden', { id, name: 'NOPE' })).rejects.toThrow('409');
    fake.boxes[0]!.command = ['redis-server', '--requirepass', 'hush'];
    expect((await get<Facts>('facts', { id })).starts).toBe(null); expect(await get('hidden', { id })).toEqual({ value: 'redis-server --requirepass hush' });
  });
  it('is only for whoever may come in', async () => {
    for (const d of ['locked', null] as const) { door = d; for (const what of ['facts', 'hidden', 'usage', 'inside', 'file']) expect((await ask(what, { id: fake.boxes[0]!.id })).status).toBe(d ? 401 : 404); }
  });
  it('hides rather one too many', () => {
    for (const name of ['POSTGRES_PASSWORD', 'secretKey', 'AWS_ACCESS_KEY_ID', 'SESSION_SALT', 'authToken']) expect(isSecret(name), name).toBe(true);
    for (const name of ['NODE_ENV', 'PORT', 'PGDATA', 'LANG', 'HOSTNAME']) expect(isSecret(name, 'x'), name).toBe(false);
    expect(isSecret('REDIS', 'redis://:hush@cache:6379')).toBe(true); expect(isSecret('REDIS', 'redis://cache:6379')).toBe(false);
  });
});
