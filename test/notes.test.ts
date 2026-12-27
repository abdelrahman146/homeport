import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Hit, type Opened, type Shelf, type Text, bare, beginsWith, finder, fold, follow, linksIn, marksIn, wayFrom } from '../src/shared/notes.ts';
import { freePort, freshHome, until } from './helpers.ts';

const home = freshHome();
const { hashPassword } = await import('../src/server/access.ts');
const { ensureHome, paths } = await import('../src/server/paths.ts');
const root = path.join(import.meta.dirname, '..');
const notes = path.join(home, 'Documents', 'Notes');
const at = (...parts: string[]) => path.join(notes, ...parts);
const put = (file: string, text: string | Buffer = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
const read = (file: string) => fs.readFileSync(file, 'utf8');

describe('links', () => {
  const targets = (text: string) => linksIn(text).map((l) => { expect(text.slice(l.from, l.to)).toBe(l.target); return l.target; });
  it('are found in both ways of writing them', () => {
    expect(targets('See [[Goroutines]] and [[Go/Slices#Growing|slices]], [here](../a%20b.md "title"), [there](<x y.md>) and ![](Pictures/a(1).png).')).toEqual(['Goroutines', 'Go/Slices#Growing', '../a%20b.md', 'x y.md', 'Pictures/a(1).png']);
  });
  it('are not looked for in code', () => {
    expect(targets('`[[a]]` ``[[b]] ` c`` [[yes]]\n```md\n[[no]]\n```\n[[also]]\n~~~\n[x](no.md)\n~~~\n[[last]]')).toEqual(['yes', 'also', 'last']);
    expect(targets('[[one]]\n```\n[[never closed]]\n')).toEqual(['one']);
  });
  it('lead somewhere', () => {
    expect(follow('../Go/a%20b.md#top', '/n/Learning')).toBe('/n/Go/a b.md');
    expect(follow('100%.md', '/n')).toBe('/n/100%.md');
    for (const away of ['https://example.net/a.md', 'mailto:a@example.net', '//example.net', '#top', '']) expect(follow(away, '/n')).toBe(null);
    for (const [from, to] of [['/n/a', '/n/b/c d (1).md'], ['/n', '/n/50% #1?.md'], ['/n/a/b', '/n/خطة.md']] as const) expect(follow(wayFrom(from, to), from)).toBe(to);
    const find = finder(['/n/Go/Slices.md', '/n/Slices.md', '/n/Food/Rust/Slices.md', '/n/C# notes.md', '/n/Caf\u0065\u0301.md']);
    expect(find('slices', '/n/Go/x.md')).toBe('/n/Go/Slices.md');
    expect(find('Slices', '/n/Other/x.md')).toBe('/n/Slices.md');
    expect(find('Rust/Slices#Growing', '/n/x.md')).toBe('/n/Food/Rust/Slices.md');
    expect(find('C# notes', '/n/x.md')).toBe('/n/C# notes.md');
    expect(find('Caf\u00e9', '/n/x.md')).toBe('/n/Caf\u0065\u0301.md');
    expect(find('Nothing', '/n/x.md')).toBe(null);
  });
});

describe('words', () => {
  it('are shown without the signs of Markdown', () => {
    expect(bare('## **Bold** and `code` with [[Note|a name]], [[Go]] and [text](x.md)')).toBe('Bold and code with a name, Go and text');
    expect(bare('- [x] 2 * 3 is snake_case')).toBe('2 * 3 is snake_case');
    expect(beginsWith('# Packing list\n\n---\n- [ ] Tent', 'Packing list')).toBe('Tent');
  });
  it('are found whatever the accents', () => {
    expect(fold('Café ÉTÉ')).toBe('cafe ete');
    expect(fold('خُطَّة أسبوعيّة')).toBe(fold('خطه اسبوعية'));
    const line = 'خُطّة السفر';
    const [mark] = marksIn(line, [fold('خطة')]);
    expect(line.slice(...mark!)).toBe('خُطّة');
    expect(marksIn('go going gone', ['go'])).toEqual([[0, 2], [3, 5], [9, 11]]);
  });
});

describe('notes', () => {
  let port = 0; let main: ChildProcess; let cookie = ''; let password = '';
  const write = (more: string) => fs.writeFileSync(paths.config, `port: ${port}\ntailscale: false\n${more}\nadmin: { username: me, password: ${password} }\n`);
  const call = (what: string, { headers = {}, ...more }: RequestInit & { headers?: Record<string, string> } = {}) => fetch(`http://127.0.0.1:${port}/api/${what}`, { ...more, headers: { cookie, connection: 'close', ...headers } });
  const get = async <T>(what: string) => (await (await call(`notes/${what}`)).json()) as T;
  const post = async (what: string, json: object) => { const r = await call(`notes/${what}`, { method: 'POST', body: JSON.stringify(json) }); return { status: r.status, ...((await r.json()) as { error?: string; path?: string; version?: string; now?: Text | null }) }; };
  const text = (file: string, have = '') => get<Opened & { error?: string }>(`text?${new URLSearchParams({ path: file, have })}`);
  const door = async () => ((await (await call('view')).json().catch(() => ({}))) as { notes?: string | null }).notes;

  beforeAll(async () => {
    ensureHome();
    port = await freePort();
    password = await hashPassword('correct horse');
    write('files: true');
    main = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src/server/main.ts')], { cwd: root, env: { ...process.env, HOMEPORT_HOME: home, HOME: home }, stdio: 'inherit' });
    await until(() => call('health').then((r) => r.ok, () => false), 'Homeport');
  });
  afterAll(async () => {
    const over = new Promise((r) => main.once('exit', r));
    main.kill('SIGTERM');
    await over;
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('are only there when the config turns them on, and only for the admin', async () => {
    expect(await door()).toBe(null);
    expect((await call('notes/all')).status).toBe(404);
    write('notes: true');
    await until(async () => (await door().catch(() => null)) === 'locked', 'the notes');
    for (const what of ['all', 'search?words=a', `text?path=${at('a.md')}`, `picture?path=${at('a.png')}`]) expect((await call(`notes/${what}`)).status).toBe(401);
    for (const what of ['new', 'folder', 'rename', 'move', 'trash', 'text']) expect((await post(what, { path: at('a.md'), into: notes, name: 'x', text: '', was: '' })).status).toBe(401);
    cookie = (await call('login', { method: 'POST', body: JSON.stringify({ username: 'me', password: 'correct horse' }) })).headers.get('set-cookie')!.split(';')[0]!;
    expect(await door()).toBe('open');
  });

  it('begin with nothing, and looking makes nothing', async () => {
    expect(await get<Shelf>('all')).toEqual({ root: notes, folders: [], notes: [] });
    expect(fs.existsSync(notes)).toBe(false);
    const first = await post('new', { into: notes, name: 'First' });
    expect(first).toEqual({ status: 200, path: at('First.md') });
    expect((await post('new', { into: notes, name: 'First' })).path).toBe(at('First 2.md'));
    expect(read(at('First.md'))).toBe('');
  });

  it('are listed with their first words, and without what is not a note', async () => {
    put(at('Learning', 'Go', 'Goroutines.md'), '# Goroutines\n\nA **small** thread.'); put(at('Learning', '.hidden', 'x.md')); put(at('Learning', 'Go', 'data.csv'));
    put(at('Pictures', 'a.png')); fs.mkdirSync(at('Empty')); fs.symlinkSync(notes, at('Learning', 'round'));
    const { folders, notes: found } = await get<Shelf>('all');
    expect(folders.sort()).toEqual([at('Empty'), at('Learning'), at('Learning', 'Go')]);
    expect(found.map((n) => n.path).sort()).toEqual([at('First 2.md'), at('First.md'), at('Learning', 'Go', 'Goroutines.md')]);
    expect(found.find((n) => n.path.endsWith('Goroutines.md'))!.begins).toBe('A small thread.');
  });

  it('are saved as they were written, and the file stays what it was', async () => {
    const file = put(at('Kept.md'), '\ufeffone\r\ntwo');
    fs.chmodSync(file, 0o640);
    const { text: was, version } = await text(file);
    expect(was).toBe('\ufeffone\r\ntwo');
    expect((await text(file, version))).toEqual({ version, from: [] });
    const { version: next } = await post('text', { path: file, text: `${was}\r\nثلاثة 😀`, was: version });
    expect(read(file)).toBe('\ufeffone\r\ntwo\r\nثلاثة 😀');
    expect((await text(file)).version).toBe(next);
    expect(fs.statSync(file).mode & 0o777).toBe(0o640);
    expect(fs.readdirSync(notes).filter((n) => n.includes('homeport'))).toEqual([]);
    fs.symlinkSync(file, at('Link.md'));
    await post('text', { path: at('Link.md'), text: 'through', was: next! });
    expect([fs.lstatSync(at('Link.md')).isSymbolicLink(), read(file)]).toEqual([true, 'through']);
    fs.rmSync(at('Link.md'));
  });

  it('are never written over what somebody else wrote', async () => {
    const file = put(at('Shared.md'), 'one');
    const { version } = await text(file);
    fs.writeFileSync(file, 'theirs');
    const late = await post('text', { path: file, text: 'mine', was: version });
    expect([late.status, late.now?.text, read(file)]).toEqual([409, 'theirs', 'theirs']);
    expect((await post('text', { path: file, text: 'mine', was: late.now!.version })).status).toBe(200);
    expect(read(file)).toBe('mine');
    // The answer got lost and the page asks again.
    expect((await post('text', { path: file, text: 'mine', was: version })).status).toBe(200);
    // Ten at once: one is first, and the others hear about it.
    const { version: now } = await text(file);
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => post('text', { path: file, text: `writer ${i}`, was: now })));
    expect(answers.map((a) => a.status).sort()).toEqual([200, ...Array.from({ length: 9 }, () => 409)]);
    expect(read(file)).toBe(`writer ${answers.findIndex((a) => a.status === 200)}`);
    fs.rmSync(file);
    const gone = await post('text', { path: file, text: 'mine', was: now });
    expect([gone.status, gone.now, fs.existsSync(file)]).toEqual([409, null, false]);
  });

  it('keep their links when something gets another name or place', async () => {
    put(at('Links', 'A.md'), 'x'); put(at('Links', 'pic.png'));
    put(at('Links', 'B.md'), '[[A]] [[a#Top|shown]] [x](A.md#top) `[[A]]` ![](pic.png) [web](https://example.net/A.md) [[Nowhere]] [y](missing.md)');
    put(at('Other.md'), '[[Links/A]] [z](Links/A.md) [[B]]');
    expect((await text(at('Links', 'A.md'))).from.sort()).toEqual([at('Links', 'B.md'), at('Other.md')]);
    expect(await post('rename', { path: at('Links', 'A.md'), name: 'New name' })).toEqual({ status: 200, path: at('Links', 'New name.md') });
    expect(read(at('Links', 'B.md'))).toBe('[[New name]] [[New name#Top|shown]] [x](New%20name.md#top) `[[A]]` ![](pic.png) [web](https://example.net/A.md) [[Nowhere]] [y](missing.md)');
    expect(read(at('Other.md'))).toBe('[[Links/New name]] [z](Links/New%20name.md) [[B]]');
    await post('folder', { into: at('Links'), name: 'Deep' });
    expect((await post('move', { path: at('Links', 'B.md'), into: at('Links', 'Deep') })).path).toBe(at('Links', 'Deep', 'B.md'));
    expect(read(at('Links', 'Deep', 'B.md'))).toContain('[x](../New%20name.md#top) `[[A]]` ![](../pic.png)');
    // A whole folder: what is inside goes along, and what points there from outside follows.
    await post('rename', { path: at('Links'), name: 'Chains' });
    expect(read(at('Chains', 'Deep', 'B.md'))).toContain('![](../pic.png)');
    expect(read(at('Other.md'))).toBe('[[Chains/New name]] [z](Chains/New%20name.md) [[B]]');
    expect((await text(at('Chains', 'New name.md'))).from.sort()).toEqual([at('Chains', 'Deep', 'B.md'), at('Other.md')]);
  });

  it('take no place that is not free, and no wrong names', async () => {
    put(at('One', 'Same.md'), '1'); put(at('Two', 'Same.md'), '2'); put(at('Two', 'Else.md'), '3');
    expect((await post('move', { path: at('One', 'Same.md'), into: at('Two') })).error).toBe('“Same” is already there.');
    expect((await post('rename', { path: at('Two', 'Else.md'), name: 'Same' })).status).toBe(409);
    expect((await post('folder', { into: notes, name: 'One' })).status).toBe(409);
    expect((await post('move', { path: at('One'), into: at('One') })).status).toBe(409);
    for (const name of ['', ' ', '..', 'a/b', '.hidden']) expect((await post('new', { into: notes, name })).status).toBe(400);
    expect([read(at('One', 'Same.md')), read(at('Two', 'Same.md'))]).toEqual(['1', '2']);
    expect((await post('rename', { path: at('Two', 'Else.md'), name: 'else' })).path).toBe(at('Two', 'else.md'));
    expect(fs.readdirSync(at('Two'))).toContain('else.md');
  });

  it('are found by their words', async () => {
    put(at('Search', 'خطة السفر.md'), 'نبدأ من البحر.\nثم خُطّة أسبوعية للمدينة'); put(at('Search', 'Budget.md'), `${'word '.repeat(60)}the ferry costs more`);
    const look = async (words: string) => (await get<{ hits: Hit[] }>(`search?${new URLSearchParams({ words })}`)).hits;
    const [ferry, ...none] = await look('FERRY costs');
    expect([ferry!.path, none.length]).toEqual([at('Search', 'Budget.md'), 0]);
    expect(ferry!.marks.map(([a, b]) => ferry!.line.slice(a, b))).toEqual(['ferry', 'costs']);
    expect((await look('خطه اسبوعيه')).map((h) => h.path)).toEqual([at('Search', 'خطة السفر.md')]);
    expect((await look('budget')).map((h) => h.path)).toEqual([at('Search', 'Budget.md')]);
    expect(await look('ferry nowhere')).toEqual([]);
    expect(await look('  ')).toEqual([]);
  });

  it('take pictures', async () => {
    const file = put(at('Learning', 'Shown.md'), 'x');
    const picture = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#f00' } }).png().toBuffer();
    const send = async (note: string) => ((await (await call(`notes/picture?${new URLSearchParams({ for: note, name: 'Shown.png' })}`, { method: 'POST', body: new Uint8Array(picture) })).json()) as { path?: string }).path;
    expect([await send(file), await send(file)]).toEqual([at('Pictures', 'Shown.png'), at('Pictures', 'Shown 2.png')]);
    const seen = await call(`notes/picture?path=${encodeURIComponent(at('Pictures', 'Shown.png'))}`);
    expect([seen.status, seen.headers.get('content-type')]).toEqual([200, 'image/webp']);
  });

  it('are the only thing this opens, unless the files are open too', async () => {
    const outside = put(path.join(home, 'Projects', 'README.md'), '# Hello');
    const refused = [text(outside), post('text', { path: outside, text: 'x', was: '' }), text(at('..', '..', 'Projects', 'README.md'))];
    for (const answer of await Promise.all(refused)) expect(answer.error).toBe('This is not one of the notes.');
    expect((await call(`notes/picture?path=${encodeURIComponent(path.join(home, 'Projects', 'a.png'))}`)).status).toBe(403);
    write('notes: true\nfiles: true');
    await until(async () => (await text(outside)).text === '# Hello', 'the files');
    const { version } = await text(outside);
    expect((await post('text', { path: outside, text: '# Bye', was: version })).status).toBe(200);
    expect(read(outside)).toBe('# Bye');
    // Their names and places are for the window with the files.
    for (const what of ['rename', 'move', 'trash']) expect((await post(what, { path: outside, name: 'x', into: notes })).status).toBe(403);
    for (const file of [notes, home]) expect((await post('trash', { path: file })).status).toBe(403);
    expect((await text(put(at('data.csv')))).error).toBe('This is not a note.');
    expect((await text(put(at('binary.md'), Buffer.from([0xff, 0xfe, 0, 1])))).error).toContain('can be shown');
  });
});
