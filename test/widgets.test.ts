import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Widget, partsOf, sizeOf } from '../src/shared/widgets.ts';
import { readArrangement } from '../src/web/arrangement.ts';
import { gridFor, moved, pack, spots } from '../src/web/grid.ts';
import { freePort, freshHome, until } from './helpers.ts';

const home = freshHome();
const { hashPassword } = await import('../src/server/access.ts');
const { ensureHome, paths } = await import('../src/server/paths.ts');
const { contentFrom, rowsOf, ticked } = await import('../src/server/widgets.ts');
const root = path.join(import.meta.dirname, '..');
const put = (file: string, text = 'x', ago = 0) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); if (ago) fs.utimesSync(file, Date.now() / 1000 - ago, Date.now() / 1000 - ago); return file; };

describe('the places of widgets', () => {
  const wide = (id: string) => ({ id, w: 2, h: 1 });
  const large = (id: string) => ({ id, w: 2, h: 2 });
  it('are filled row by row, and small ones close the gaps', () => {
    const at = pack([wide('a'), large('b'), large('c'), wide('d'), wide('e')], { cols: 6, rows: 3 });
    expect(Object.fromEntries(at)).toEqual({ a: { c: 0, r: 0 }, b: { c: 2, r: 0 }, c: { c: 4, r: 0 }, d: { c: 0, r: 1 }, e: { c: 0, r: 2 } });
  });
  it('leave out what does not fit, but not what comes after it', () => {
    expect([...pack([large('a'), large('b'), wide('c')], { cols: 2, rows: 3 }).keys()]).toEqual(['a', 'c']);
    expect(pack([wide('a')], { cols: 2, rows: 0 }).size).toBe(0);
  });
  it('lie between the clock and the dock on every screen, without touching each other', () => {
    for (const [width, height] of [[320, 568], [375, 667], [393, 790], [430, 932], [768, 1024], [1024, 768], [1280, 800], [1728, 1117], [3440, 1440]] as const) {
      const [top, bottom] = [height * 0.27, height - 110];
      const all = [wide('a'), large('b'), large('c'), wide('d'), wide('e'), large('f')];
      const there = [...spots(all, gridFor(width, top, bottom, width < 620), width).values()];
      expect(there.length, `${width} x ${height}`).toBeGreaterThan(0);
      for (const p of there) {
        expect(p.x - p.w / 2).toBeGreaterThanOrEqual(15); expect(p.x + p.w / 2).toBeLessThanOrEqual(width - 15);
        expect(p.y - p.h / 2).toBeGreaterThanOrEqual(top - 1); expect(p.y + p.h / 2).toBeLessThanOrEqual(bottom + 1);
        for (const q of there) if (q !== p) expect(Math.abs(p.x - q.x) >= (p.w + q.w) / 2 + 13 || Math.abs(p.y - q.y) >= (p.h + q.h) / 2 + 13).toBe(true);
      }
    }
    expect(gridFor(700, 200, 260, false).rows).toBe(0); // a phone on its side
  });
  it('change with the one that is carried', () => {
    const grid = gridFor(1280, 230, 680, false); const all = [wide('a'), large('b'), wide('c')];
    const at = spots(all, grid, 1280);
    expect(moved(all, 'c', at.get('a')!, grid, 1280)).toEqual(['c', 'a', 'b']);
    expect(moved(all, 'c', at.get('c')!, grid, 1280)).toEqual(['a', 'b', 'c']);
  });
  it('do not push another one off the screen', () => {
    const grid = { cols: 2, rows: 3, cw: 170, ch: 112, gap: 14, top: 180 }; const all = [wide('a'), large('b'), wide('off')];
    for (let y = 100; y < 700; y += 20) expect([...pack(moved(all, 'a', { x: 196, y }, grid, 393).map((id) => all.find((x) => x.id === id)!), grid).size.toString()]).toEqual(['2']);
  });
});

describe('what a widget is called', () => {
  it('says what it shows', () => {
    expect(partsOf('computer')).toEqual({ kind: 'computer', of: '' });
    expect(partsOf('note:/n/a: b.md')).toEqual({ kind: 'note', of: '/n/a: b.md' });
    for (const id of ['', 'computer:', 'note:', 'note:a.md', 'other:/x', 'app:']) expect(partsOf(id), id).toBe(null);
  });
  it('is kept on the device, and never breaks the desktop', () => {
    expect(readArrangement(null)).toEqual(['computer']);
    expect(readArrangement('[]')).toEqual([]);
    expect(readArrangement('["app:a","computer","app:a",3,"nonsense"]')).toEqual(['app:a', 'computer']);
    for (const broken of ['{', '{}', '3']) expect(readArrangement(broken)).toEqual(['computer']);
  });
  it('decides on its size, with what an app sends', () => {
    expect(sizeOf('computer')).toEqual({ w: 2, h: 1 }); expect(sizeOf('folder:/x')).toEqual({ w: 2, h: 2 }); expect(sizeOf('app:a')).toEqual({ w: 2, h: 1 });
    expect(sizeOf('app:a', { kind: 'app', content: { value: '', label: '', bars: [], lines: [{ text: 'x', detail: '' }] } })).toEqual({ w: 2, h: 2 });
  });
});

describe('a note on the desktop', () => {
  it('shows what it says, without its title and its signs', () => {
    expect(rowsOf('---\ntags: x\n---\n# Today\n\n- [ ] Call **her**\n  * [x] Done\n1. [ ] Third\n## Later\n\n---\nJust words\n', 'Today')).toEqual([
      { line: 5, text: 'Call her', done: false, heading: false }, { line: 6, text: 'Done', done: true, heading: false }, { line: 7, text: 'Third', done: false, heading: false },
      { line: 8, text: 'Later', done: null, heading: true }, { line: 11, text: 'Just words', done: null, heading: false },
    ]);
  });
  it('can be ticked off, and nothing else in it changes', () => {
    const text = '# Today\r\n\r\n- [ ] One\r\n  - [ ] Two [x](y.md)  \r\n- [ ] One\r\n';
    expect(ticked(text, 4, 'One', true)).toBe('# Today\r\n\r\n- [ ] One\r\n  - [ ] Two [x](y.md)  \r\n- [x] One\r\n');
    expect(ticked(`above\n${text}`, 3, 'Two x', true)).toBe(`above\n${text.replace('[ ] Two', '[x] Two')}`);
    expect(ticked('- [X] One', 0, 'One', false)).toBe('- [ ] One');
    expect(ticked(text, 2, 'Gone', true)).toBe(null);
    expect(ticked('One', 0, 'One', true)).toBe(null);
  });
});

describe('what an app sends', () => {
  it('is taken as it comes, and cut where it is too long', () => {
    expect(contentFrom('{"value":1234.5,"label":" kilos "}')).toEqual({ value: '1,234.5', label: 'kilos', bars: [], lines: [] });
    const much = contentFrom(JSON.stringify({ bars: Array.from({ length: 30 }, (_, value) => ({ value })), lines: Array(30).fill('x'.repeat(900)), more: 1 }));
    expect(much).toMatchObject({ bars: { length: 14, 13: { name: '', value: 29 } }, lines: { length: 8, 0: { text: 'x'.repeat(200), detail: '' } } });
  });
  it('is explained when it is wrong', () => {
    expect(contentFrom('<html>')).toBe('It did not send JSON.');
    expect(contentFrom('{}')).toBe('There is nothing in it.');
    expect(contentFrom('{"bars":[{"value":"x"}]}')).toMatch(/^bars\.0\.value: /);
    expect(contentFrom('[]')).toMatch(/^The answer: /);
  });
});

describe('widgets', () => {
  let [port, up, down] = [0, 0, 0]; let main: ChildProcess; let app: ChildProcess; let cookie = ''; let password = '';
  const [today, folder] = [path.join(home, 'Documents', 'Notes', 'Today.md'), path.join(home, 'Downloads')];
  const write = (more: string) => fs.writeFileSync(paths.config, `port: ${port}\ntailscale: false\n${more}\nadmin: { username: me, password: ${password} }\napps:\n  up: { name: Up, port: ${up}, widget: /widget }\n  lines: { name: Lines, port: ${up}, widget: /lines }\n  wrong: { name: Wrong, port: ${up}, widget: /wrong }\n  endless: { name: Endless, port: ${up}, widget: /endless }\n  down: { name: Down, port: ${down}, widget: /widget }\n  none: { name: None, port: ${up} }\n`);
  const call = (what: string, json?: object) => fetch(`http://127.0.0.1:${port}/api/${what}`, { ...(json && { method: 'POST', body: JSON.stringify(json) }), headers: { cookie, connection: 'close' } });
  const look = async (...ids: string[]) => ((await (await call('widgets/look', { ids })).json()) as { widgets: Record<string, Widget> }).widgets;
  const one = async (id: string) => (await look(id))[id]!;

  beforeAll(async () => {
    ensureHome();
    [port, up, down] = [await freePort(), await freePort(), await freePort()];
    password = await hashPassword('correct horse');
    write('notes: true\nfiles: true\ncomputer: true');
    put(today, '# Today\n\n- [ ] Buy rope\n- [x] Pay\n'); put(path.join(folder, 'old.txt'), 'x', 900); put(path.join(folder, 'new.txt')); put(path.join(folder, '.hidden')); put(path.join(home, 'Elsewhere', 'a.md'), 'Words'); put(path.join(home, 'secret.txt'), 'secret');
    app = spawn(process.execPath, [path.join(import.meta.dirname, 'fake-app.mjs'), String(up)]);
    main = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src/server/main.ts')], { cwd: root, env: { ...process.env, HOMEPORT_HOME: home, HOME: home }, stdio: 'inherit' });
    await until(() => call('health').then((r) => r.ok, () => false), 'Homeport');
  });
  afterAll(async () => {
    const over = new Promise((r) => main.once('exit', r));
    main.kill('SIGTERM'); app.kill();
    await over;
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('are only for the admin', async () => {
    for (const [what, json] of [['look', { ids: ['computer', `note:${today}`] }], ['tick', { path: today, line: 2, text: 'Buy rope', done: true }]] as const) expect((await call(`widgets/${what}`, json)).status).toBe(401);
    expect(fs.readFileSync(today, 'utf8')).toContain('- [ ] Buy rope');
    const seen = async () => ((await (await call('view')).json()) as { apps: { id: string; widget: boolean }[] }).apps.filter((a) => a.widget).map((a) => a.id);
    expect(await seen()).toEqual([]);
    cookie = (await call('login', { username: 'me', password: 'correct horse' })).headers.get('set-cookie')!.split(';')[0]!;
    expect(await seen()).toEqual(['up', 'lines', 'wrong', 'endless', 'down']);
  });
  it('show the computer, a note and a folder', async () => {
    const all = await look('computer', `note:${today}`, `folder:${folder}`);
    expect(all.computer).toMatchObject({ kind: 'computer', mood: { title: expect.any(String) } });
    const { meters } = all.computer as Widget & { kind: 'computer' };
    expect(meters.at(-1)).toMatchObject({ name: 'Memory', says: expect.stringMatching(/ of .+ GB$/) }); for (const m of meters) { expect(m.part).toBeGreaterThanOrEqual(0); expect(m.part).toBeLessThanOrEqual(1); }
    expect(all[`note:${today}`]).toMatchObject({ kind: 'note', rows: [{ text: 'Buy rope', done: false }, { text: 'Pay', done: true }] });
    expect(all[`folder:${folder}`]).toMatchObject({ kind: 'folder', files: [{ name: 'new.txt', folder: false }, { name: 'old.txt' }] });
    put(path.join(folder, 'newer.txt'), 'x', -5);
    await until(async () => ((await one(`folder:${folder}`)) as { files: { name: string }[] }).files[0]!.name === 'newer.txt', 'the new file');
  });
  it('show what an app sends, or why there is nothing', async () => {
    const all = await look('app:up', 'app:lines', 'app:wrong', 'app:endless', 'app:down', 'app:none', 'app:constructor');
    expect(all['app:up']).toEqual({ kind: 'app', content: { value: '1,234', label: 'recipes', bars: [{ name: 'M', value: 3 }, { name: '', value: 5 }], lines: [] } });
    expect(all['app:lines']).toMatchObject({ content: { lines: [{ text: 'Soup', detail: '' }, { text: 'Bread', detail: 'Tomorrow' }] } });
    expect(all['app:wrong']).toMatchObject({ kind: 'none', why: expect.stringContaining('bars.0.value') });
    expect(all['app:endless']).toEqual({ kind: 'none', why: 'Its widget sent too much.' });
    expect(all['app:down']).toEqual({ kind: 'none', why: 'Not running' });
    for (const id of ['app:none', 'app:constructor']) expect(all[id]).toEqual({ kind: 'none', why: 'It is not there any more.' });
  });
  it('tick off a line in the note itself', async () => {
    expect((await call('widgets/tick', { path: today, line: 2, text: 'Buy rope', done: true })).status).toBe(200);
    expect(fs.readFileSync(today, 'utf8')).toBe('# Today\n\n- [x] Buy rope\n- [x] Pay\n');
    expect(await one(`note:${today}`)).toMatchObject({ rows: [{ done: true }, { done: true }] });
    expect((await call('widgets/tick', { path: today, line: 2, text: 'Never there', done: true })).status).toBe(409);
    expect((await call('widgets/tick', { path: today })).status).toBe(400);
  });
  it('show nothing of what is turned off, or is not a note', async () => {
    expect(await one(`note:${path.join(home, 'Elsewhere', 'a.md')}`)).toMatchObject({ kind: 'note', rows: [{ text: 'Words' }] });
    for (const file of [path.join(home, 'secret.txt'), path.join(home, 'gone.md')]) expect((await one(`note:${file}`)).kind).toBe('none');
    write('notes: true');
    await until(async () => (await one('computer')).kind === 'none', 'the computer to be off');
    expect(await one(`folder:${folder}`)).toEqual({ kind: 'none', why: 'This is turned off.' });
    expect((await one(`note:${path.join(home, 'Elsewhere', 'a.md')}`)).kind).toBe('none'); // without the files, only the notes
    expect((await one(`note:${path.join(home, 'Documents', 'Notes', '..', '..', 'Elsewhere', 'a.md')}`)).kind).toBe('none');
    expect((await one(`note:${today}`)).kind).toBe('note');
    expect((await call('widgets/tick', { path: path.join(home, 'Elsewhere', 'a.md'), line: 0, text: 'Words', done: true })).status).toBe(403);
    for (const ids of [null, 'computer', [1], Array(41).fill('computer')]) expect((await call('widgets/look', { ids })).status).toBe(400);
  });
});
