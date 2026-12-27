import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, open, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type Context, Hono } from 'hono';
import type { Entry, Found, Look, Project, Script, Seen, Start, Task, Text } from '../shared/code.ts';
import { LANGUAGES, languageBy, languageOf, quoted } from '../shared/languages.ts';
import { Refused, give, guard, home, inTurn, isIn, isThere, nameOf, said, trash, whole } from './disk.ts';
import { beginRepository, changesIn, committed, filesOf, headOf, ignoredOf, tools, topOf } from './git.ts';
import { paths, writeFileAtomic } from './paths.ts';
import { showPicture } from './previews.ts';
import { PROJECTS, SCRIPTS } from './starters.ts';
import { readText, saveAsked, textOf } from './text.ts';

/** New projects are made here. Those in other places are remembered once they were opened. */
const ROOT = path.join(home, 'Projects');
const SCRIPTS_IN = path.join(ROOT, 'Scripts');

// ---------- projects and scripts
const REMEMBERED = path.join(paths.run, 'code.json');
let opened: Record<string, number> | null = null;
const remembered = () => { if (!opened) { try { opened = (JSON.parse(fs.readFileSync(REMEMBERED, 'utf8')) as { opened: Record<string, number> }).opened ?? {}; } catch { opened = {}; } } return opened; };
function remember(folder: string, when: number | null) {
  const all = { ...remembered() };
  if (when) all[folder] = when; else delete all[folder];
  opened = Object.fromEntries(Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, 60));
  writeFileAtomic(REMEMBERED, JSON.stringify({ opened }));
}
/** A folder with code, and not the one that holds everything of this user. */
function project(given: unknown) {
  const folder = whole(given);
  if (isIn(home, folder) || isIn(path.join(home, 'Library'), folder)) throw new Refused(400, 'Choose a folder inside this one.');
  return folder;
}
const namesIn = async (folder: string) => (await readdir(folder).catch(() => [])) as string[];
function languageFrom(names: string[]) {
  const has = new Set(names);
  const found = LANGUAGES.find((l) => l.marks?.some((m) => has.has(m)));
  if (found?.id === 'javascript' && names.some((n) => /\.tsx?$/.test(n))) return 'typescript';
  return found?.id ?? LANGUAGES.find((l) => names.some((n) => l.ends.some((e) => n.endsWith(`.${e}`))))?.id ?? null;
}
async function start(): Promise<Start> {
  const inside = await readdir(ROOT, { withFileTypes: true }).catch(() => []);
  const own = inside.filter((i) => i.isDirectory() && !i.name.startsWith('.') && i.name !== 'Scripts').map((i) => path.join(ROOT, i.name));
  const when = remembered();
  const away = Object.keys(when).filter((f) => !own.includes(f) && f !== SCRIPTS_IN);
  const projects = (await inTurn([...own, ...away], async (folder): Promise<Project | null> => {
    const s = await stat(folder).catch(() => null);
    return s?.isDirectory() ? { path: folder, name: path.basename(folder), language: languageFrom(await namesIn(folder)), changed: Math.round(Math.max(s.mtimeMs, when[folder] ?? 0)), away: away.includes(folder) } : null;
  })).filter((p) => p !== null);
  const scripts = (await inTurn((await readdir(SCRIPTS_IN, { withFileTypes: true }).catch(() => [])).filter((i) => i.isFile() && !i.name.startsWith('.')), async (i): Promise<Script | null> => { const file = path.join(SCRIPTS_IN, i.name); const s = await stat(file).catch(() => null); return s && { path: file, changed: Math.round(s.mtimeMs) }; })).filter((s) => s !== null);
  const latest = <T extends { changed: number }>(all: T[]) => all.sort((a, b) => b.changed - a.changed);
  return { root: ROOT, home, projects: latest(projects), scripts: latest(scripts) };
}

/** The commands that a project offers by itself. */
export async function tasksOf(folder: string): Promise<Task[]> {
  const names = await namesIn(folder); const has = (name: string) => names.includes(name);
  const read = (name: string) => readFile(path.join(folder, name), 'utf8').catch(() => '');
  const out: Task[] = [];
  const add = (name: string, command: string, does?: string) => { if (!out.some((t) => t.id === name)) out.push({ id: name, name, command, ...(does && { does: does.slice(0, 200) }) }); };
  if (has('package.json')) {
    let scripts: Record<string, unknown> = {};
    try { scripts = (JSON.parse(await read('package.json')) as { scripts?: Record<string, unknown> }).scripts ?? {}; } catch { /* half written */ }
    const by = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock') || has('bun.lockb') ? 'bun' : 'npm';
    for (const [name, does] of Object.entries(scripts)) if (typeof does === 'string' && !(/^(pre|post)./.test(name) && Object.hasOwn(scripts, name.replace(/^(pre|post)/, '')))) add(name, name === 'test' && by !== 'bun' ? `${by} test` : `${by} run ${quoted(name)}`, does);
  }
  if (has('go.mod')) {
    const main = async (dir: string) => { for (const n of await namesIn(path.join(folder, dir))) if (n.endsWith('.go') && !n.endsWith('_test.go') && /^package main\b/m.test(await read(path.join(dir, n)))) return true; return false; };
    add('test', 'go test ./...');
    if (await main('.')) add('run', 'go run .');
    if (has('cmd')) for (const dir of await namesIn(path.join(folder, 'cmd'))) if (await main(path.join('cmd', dir))) add(dir, `go run ${quoted(`./cmd/${dir}`)}`);
    add('build', 'go build ./...');
    add('vet', 'go vet ./...');
  }
  if (languageFrom(names) === 'python' || has('pyproject.toml') || has('requirements.txt')) {
    const setup = (await Promise.all(['pyproject.toml', 'requirements.txt', 'requirements-dev.txt', 'setup.cfg'].map(read))).join('\n');
    const python = has('uv.lock') ? 'uv run python' : has('.venv') ? '.venv/bin/python' : has('venv') ? 'venv/bin/python' : 'python3';
    if (/\bpytest\b/.test(setup) || has('pytest.ini') || has('conftest.py')) add('test', `${python} -m pytest`);
    else if (names.some((n) => /^test_.*\.py$|^tests?$/.test(n))) add('test', has('tests') ? `${python} -m unittest discover -s tests -t .` : `${python} -m unittest`);
    if (has('manage.py')) add('server', `${python} manage.py runserver`);
    for (const n of ['main.py', 'app.py']) if (has(n)) add(n === 'main.py' ? 'run' : 'app', `${python} ${n}`);
  }
  if (has('Cargo.toml')) { add('test', 'cargo test'); add('run', 'cargo run'); add('build', 'cargo build'); }
  if (has('Package.swift')) { add('test', 'swift test'); add('run', 'swift run'); add('build', 'swift build'); }
  const make = names.find((n) => /^(GNUm|m|M)akefile$/.test(n));
  if (make) for (const m of (await read(make)).matchAll(/^([A-Za-z0-9][\w.-]*)\s*:(?![=:])/gm)) if (out.length < 40) add(out.some((t) => t.id === m[1]) ? `make ${m[1]}` : m[1]!, `make ${m[1]}`);
  return out;
}

// ---------- the files of a project
/** Never part of what somebody wrote, and often huge. */
const HEAVY = new Set(['.git', '.hg', '.svn', 'node_modules', '__pycache__', '.venv', 'venv', 'target', 'dist', 'build', '.next', '.cache', '.build', 'DerivedData', 'Pods']);
const NEVER = new Set(['.git', '.DS_Store']);
const MOST = 20_000;
/** Every file worth looking into. */
async function allFiles(folder: string): Promise<string[]> {
  const known = await filesOf(folder);
  if (known) return known.slice(0, MOST);
  const out: string[] = [];
  const walk = async (dir: string) => { for (const i of await readdir(dir, { withFileTypes: true }).catch(() => [])) { if (out.length >= MOST) return; if (i.isDirectory()) { if (!HEAVY.has(i.name)) await walk(path.join(dir, i.name)); } else if (i.isFile() && !NEVER.has(i.name)) out.push(path.join(dir, i.name)); } };
  await walk(folder);
  return out;
}
async function entriesOf(folder: string, inGit: boolean): Promise<Entry[]> {
  const all = (await readdir(folder, { withFileTypes: true })).filter((i) => !NEVER.has(i.name) && !(i.name.startsWith('.homeport-') && i.name.endsWith('.part')));
  const found = await inTurn(all.slice(0, 2000), async (i) => ({ name: i.name, folder: i.isDirectory() || (i.isSymbolicLink() && !!(await stat(path.join(folder, i.name)).catch(() => null))?.isDirectory()) }));
  const ignored = inGit ? await ignoredOf(folder, found.map((i) => path.join(folder, i.name))) : null;
  return found.map((i) => ({ ...i, ignored: ignored ? ignored.has(path.join(folder, i.name)) : HEAVY.has(i.name) }));
}
async function look({ path: given, wide, open: held }: Look): Promise<Seen> {
  const seen: Seen = { project: null, texts: {} };
  const texts = inTurn(held.slice(0, 40), async ({ path: file, have }) => {
    try { const now = await readText(whole(file)); if (now.version !== have) seen.texts[file] = now; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') seen.texts[file] = null; }
  });
  if (given !== null) {
    const folder = project(given);
    if (!(await stat(folder)).isDirectory()) throw new Refused(400, 'This is not a folder.');
    const top = await topOf(folder);
    const head = top && (await headOf(folder));
    const dirs = [folder, ...new Set(wide.map(whole).filter((f) => isIn(f, folder) && f !== folder))].slice(0, 300);
    const [lists, changed, tasks, names] = await Promise.all([inTurn(dirs, (dir) => entriesOf(dir, top !== null).catch((error) => { if (dir === folder) throw error; return null; }), 6), top ? changesIn(folder, top, head) : null, tasksOf(folder), namesIn(folder)]);
    const folders: Record<string, Entry[]> = {};
    dirs.forEach((dir, i) => { if (lists[i]) folders[dir] = lists[i]; });
    seen.project = { path: folder, name: path.basename(folder), language: languageFrom(names), goModule: names.includes('go.mod'), folders, tasks, changes: changed?.changes ?? null, more: changed?.more ?? 0, head };
  }
  await texts;
  return seen;
}

/** Words as they are, in the names of files and in their lines. Capitals only count when there are some. */
async function search(folder: string, words: string, over: AbortSignal): Promise<Found> {
  const found: Found = { files: [], lines: [], more: false };
  const exact = words !== words.toLowerCase(); const wanted = exact ? words : words.toLowerCase();
  const as = (text: string) => (exact ? text : text.toLowerCase());
  if (!wanted.trim()) return found;
  const all = await allFiles(folder);
  const inName = wanted.trim().split(/\s+/);
  const rank = (file: string) => { const name = as(path.basename(file)); return name === inName[0] ? 0 : name.startsWith(inName[0]!) ? 1 : name.includes(inName[0]!) ? 2 : 3; };
  found.files = all.filter((f) => { const name = as(path.relative(folder, f)); return inName.every((w) => name.includes(w)); }).sort((a, b) => rank(a) - rank(b) || a.length - b.length).slice(0, 12);
  if (wanted.length < 2) return found;
  let lines = 0; let next = 0;
  const hits: (Found['lines'][number] | undefined)[] = [];
  await Promise.all(Array.from({ length: 16 }, async () => {
    while (next < all.length && !over.aborted) {
      if (lines >= 500) { found.more = true; return; }
      const i = next++; const file = all[i]!;
      const s = await stat(file).catch(() => null);
      if (!s?.isFile() || s.size > 1024 * 1024 || (s.size && !s.blocks)) continue;
      const bytes = await readFile(file).catch(() => null);
      if (!bytes || bytes.subarray(0, 8000).includes(0)) continue;
      const text = bytes.toString('utf8');
      if (!as(text).includes(wanted)) continue;
      const hit: Found['lines'][number] = { path: file, lines: [] };
      text.split('\n').forEach((line, n) => {
        const plain = as(line);
        let at = plain.length === line.length ? plain.indexOf(wanted) : -1;
        if (at < 0) return;
        if (hit.lines.length >= 40) { found.more = true; return; }
        const cut = Math.max(0, at > 60 ? at - 30 : line.length - line.trimStart().length); const shown = line.slice(cut, cut + 220);
        const marks: [number, number][] = [];
        for (; at >= 0 && at - cut < shown.length; at = plain.indexOf(wanted, at + wanted.length)) marks.push([at - cut, Math.min(shown.length, at - cut + wanted.length)]);
        hit.lines.push({ n: n + 1, text: shown, marks });
        lines++;
      });
      if (hit.lines.length) hits[i] = hit;
    }
  }));
  found.lines = hits.filter((h) => h !== undefined);
  return found;
}

// ---------- the programs that languages need
const login = [os.userInfo().shell, '/bin/zsh', '/bin/sh'].find((s): s is string => { try { fs.accessSync(s!, fs.constants.X_OK); return true; } catch { return false; } }) ?? '/bin/sh';
let missing: { at: number; which: Promise<string[]> } | null = null;
/** Which are not on this computer. The setup of the user's own shell says where they are, as it does when something is run. */
function missingTools() {
  if (missing && Date.now() - missing.at < 30_000) return missing.which;
  const all = [...new Set(LANGUAGES.flatMap((l) => l.tool ?? []))];
  const which = new Promise<string[]>((resolve) => {
    const child = execFile(login, ['-l', '-i', '-c', `echo; ${all.map((t) => `command -v ${t}`).join('; ')}; true`], { timeout: 10_000, env: { ...process.env, TERM: 'dumb' } }, (error, out) => {
      if (error) { resolve([]); return; } // nothing known is not the same as nothing there
      const there = out.split('\n').map((l) => l.trim());
      void tools().then((real) => resolve(all.filter((t) => { const at = there.find((l) => l === t || l.endsWith(`/${t}`)); return !at || (!real && ['/usr/bin/python3', '/usr/bin/swift'].includes(at)); })));
    });
    child.stdin?.end();
  });
  missing = { at: Date.now(), which };
  return which;
}

/** Everything under /api/code. Whoever may run commands may also open every file, so there is no second limit here. */
export function codeApi(may: (c: Context) => 'open' | 'locked' | null) {
  const app = new Hono();
  const fresh = { 'Cache-Control': 'no-store' };
  guard(app, may, () => {});
  app.get('/start', async (c) => c.json(await start(), 200, fresh));
  app.get('/missing', async (c) => c.json({ tools: await missingTools() }, 200, fresh));
  app.post('/look', async (c) => {
    const { path: folder, wide, open: held } = await said(c);
    return c.json(await look({ path: folder === null ? null : whole(folder), wide: Array.isArray(wide) ? (wide as string[]) : [], open: Array.isArray(held) ? (held as Look['open']) : [] }));
  });
  app.get('/search', async (c) => c.json(await search(project(c.req.query('path')), c.req.query('words') ?? '', c.req.raw.signal), 200, fresh));
  app.get('/text', async (c) => c.json(await readText(whole(c.req.query('path'))) satisfies Text, 200, fresh));
  app.post('/text', (c) => saveAsked(c, whole));
  /** The text of the last commit, to see what changed since. */
  app.get('/before', async (c) => {
    const file = whole(c.req.query('path')); let dir = path.dirname(file);
    while (!(await isThere(dir)) && dir !== path.dirname(dir)) dir = path.dirname(dir); // its folder can be gone as well
    const top = await topOf(dir); const bytes = top && (await committed(file, top));
    return c.json({ text: bytes ? textOf(bytes).text : null }, 200, fresh);
  });
  app.get('/picture', (c) => showPicture(c, whole(c.req.query('path')), 'large'));
  /** Which of these places in an output are files. */
  app.post('/where', async (c) => {
    const { folder, paths: given } = await said(c); const from = whole(folder);
    if (!Array.isArray(given)) throw new Refused(400, 'There is nothing to look for.');
    const found: Record<string, string> = {}; let names: string[] | null = null;
    for (const one of (given as string[]).slice(0, 200)) {
      const file = path.resolve(from, one.replace(/^~(?=\/)/, home));
      if ((await stat(file).catch(() => null))?.isFile()) { found[one] = file; continue; }
      // Go and others only say the name, and leave out its folder.
      if (one.includes('/')) continue;
      names ??= isIn(home, from) ? [] : await allFiles(from);
      const same = names.filter((n) => path.basename(n) === one);
      if (same.length === 1) found[one] = same[0]!;
    }
    return c.json({ found });
  });

  app.get('/folders', async (c) => {
    const folder = whole(c.req.query('path') || home);
    const inside = (await readdir(folder, { withFileTypes: true })).filter((i) => i.isDirectory() && !i.name.startsWith('.') && i.name !== 'node_modules' && !(folder === home && i.name === 'Library'));
    return c.json({ path: folder, up: folder === '/' ? null : path.dirname(folder), names: inside.map((i) => i.name) }, 200, fresh);
  });
  app.post('/open', async (c) => { const folder = project((await said(c)).path); if (!(await stat(folder)).isDirectory()) throw new Refused(400, 'This is not a folder.'); await readdir(folder); remember(folder, Date.now()); return c.json({ ok: true }); });
  app.post('/forget', async (c) => { remember(whole((await said(c)).path), null); return c.json({ ok: true }); });

  const visible = (given: unknown) => { const name = nameOf(given); if (name.startsWith('.')) throw new Refused(400, 'A name cannot begin with a dot.'); return name; };
  const put = async (file: string, text: string) => { const h = await open(file, 'wx'); try { await h.writeFile(text); } finally { await h.close(); } };
  app.post('/project', async (c) => {
    const { name: given, language } = await said(c);
    const name = visible(given); const folder = path.join(ROOT, name);
    if (name.toLowerCase() === 'scripts') throw new Refused(409, 'The folder Scripts is for single scripts. Choose another name.');
    await mkdir(ROOT, { recursive: true });
    await mkdir(folder);
    const files = typeof language === 'string' && Object.hasOwn(PROJECTS, language) ? PROJECTS[language]!(name) : {};
    for (const [file, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(folder, file)), { recursive: true }); await writeFile(path.join(folder, file), text); }
    await beginRepository(folder);
    remember(folder, Date.now());
    return c.json({ path: folder });
  });
  app.post('/script', async (c) => {
    const { name: given, language: id } = await said(c);
    const language = languageBy(typeof id === 'string' ? id : null); let name = visible(given);
    if (language && languageOf(name) !== language) name += `.${language.ends[0]}`;
    await mkdir(SCRIPTS_IN, { recursive: true });
    const file = path.join(SCRIPTS_IN, name);
    await put(file, (language && SCRIPTS[language.id]) ?? '');
    return c.json({ path: file });
  });
  app.post('/new', async (c) => {
    const { into, name, folder } = await said(c);
    const file = path.join(whole(into), nameOf(name));
    if (folder === true) await mkdir(file); else await put(file, '');
    return c.json({ path: file });
  });
  app.post('/rename', async (c) => { const { path: given, name } = await said(c); const file = whole(given); const next = nameOf(name); if (next !== path.basename(file)) await give(file, next); return c.json({ path: path.join(path.dirname(file), next) }); });
  app.post('/trash', async (c) => { await trash([project((await said(c)).path)]); return c.json({ ok: true }); });
  return app;
}
