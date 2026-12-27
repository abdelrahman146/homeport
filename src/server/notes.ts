import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, open, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { type Context, Hono } from 'hono';
import { type Find, type Hit, type Note, type Opened, type Shelf, type Text, beginsWith, finder, fold, follow, isNote, linksIn, marksIn, titleOf, wayFrom } from '../shared/notes.ts';
import { Refused, claim, give, guard, home, inTurn, isIn, isThere, nameOf, said, trash, upload, whole } from './disk.ts';
import { showPicture } from './previews.ts';

/** Where the notes are: plain files that every other program can read, too. */
const ROOT = path.join(home, 'Documents', 'Notes');
/** Pictures that were put into a note. */
const PICTURES = path.join(ROOT, 'Pictures');

// ---------- reading and writing a text
const LARGEST = 4 * 1024 * 1024;
const versionOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex').slice(0, 24);
function textOf(bytes: Buffer): Text {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new Refused(415, 'This is not a text that can be shown here.'); }
  if (text.includes('\0')) throw new Refused(415, 'This is not a text that can be shown here.');
  return { text, version: versionOf(bytes) };
}
async function readText(file: string) {
  const s = await stat(file);
  if (!s.isFile()) throw new Refused(400, 'This is not a file.');
  if (s.size > LARGEST) throw new Refused(415, 'This text is too large to be opened here.');
  return textOf(await readFile(file));
}

/** One after the other for each file, so that nothing is written between looking and writing. */
const lines = new Map<string, Promise<unknown>>();
function inLine<T>(file: string, act: () => Promise<T>): Promise<T> {
  const mine = (lines.get(file) ?? Promise.resolve()).then(act, act);
  const over = mine.catch(() => {}).finally(() => { if (lines.get(file) === over) lines.delete(file); });
  lines.set(file, over);
  return mine;
}
/** Somebody else changed the file meanwhile, or took it away. */
class Overtaken extends Error { readonly now: Text | null; constructor(now: Text | null) { super('Changed somewhere else.'); this.now = now; } }
/** Writes a text in place of the one that was read before, and never in place of another. The file is replaced as a whole, so it cannot end up half written. */
async function saveText(given: string, text: string, was: string): Promise<string> {
  const file = await realpath(given).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') throw new Overtaken(null); throw error; });
  return inLine(file, async () => {
    const before = await readFile(file).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') throw new Overtaken(null); throw error; });
    const bytes = Buffer.from(text);
    if (before.equals(bytes)) return versionOf(bytes);
    if (versionOf(before) !== was) throw new Overtaken(textOf(before));
    const part = path.join(path.dirname(file), `.homeport-${randomUUID()}.part`);
    try {
      await copyFile(file, part, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE); // keeps its rights, and the tags of Finder
      const h = await open(part, 'r+');
      try { await h.truncate(0); await h.writeFile(bytes); await h.sync(); } finally { await h.close(); }
      await rename(part, file);
    } catch (error) { await rm(part, { force: true }).catch(() => {}); throw error; }
    return versionOf(bytes);
  });
}

// ---------- what there is
interface Known { size: number; changed: number; begins: string; text: string; folded?: string }
interface All extends Shelf { known: Map<string, Known>; find: Find }
/** What was read of each note, until it changes. */
let known = new Map<string, Known>();
async function lookAt(file: string): Promise<Known | null> {
  const s = await stat(file).catch(() => null);
  if (!s?.isFile()) return null;
  const before = known.get(file);
  if (before && before.size === s.size && before.changed === s.mtimeMs) return before;
  // What only lies in the cloud takes no room here, and is not fetched only to show its first words.
  const text = s.size > LARGEST || (s.size && !s.blocks) ? '' : await readFile(file, 'utf8').catch(() => '');
  return { size: s.size, changed: s.mtimeMs, begins: beginsWith(text, titleOf(file)), text };
}
async function look(): Promise<All> {
  const folders: string[] = []; const files: string[] = [];
  /** Says whether to show the folder: one that only holds other things, such as pictures, is left out. */
  const walk = async (dir: string): Promise<boolean> => {
    const inside = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { if (dir !== ROOT || error.code === 'ENOENT') return []; throw error; });
    let [shown, others] = [false, false];
    for (const one of inside) {
      const file = path.join(dir, one.name);
      if (one.name.startsWith('.') || one.name === 'node_modules') continue;
      if (one.isDirectory()) { if (await walk(file)) { folders.push(file); shown = true; } }
      else if (isNote(one.name)) { files.push(file); shown = true; } else others = true;
    }
    return shown || !others;
  };
  await walk(ROOT);
  const read = await inTurn(files, lookAt);
  const now = new Map<string, Known>();
  files.forEach((file, i) => { if (read[i]) now.set(file, read[i]); });
  known = now;
  const paths = [...now.keys()];
  return { root: ROOT, folders, notes: paths.map((p): Note => ({ path: p, changed: Math.round(now.get(p)!.changed), begins: now.get(p)!.begins })), known: now, find: finder(paths) };
}
let looking: Promise<All> | null = null;
/** Everybody who asks at the same time gets the same answer. */
function all() {
  if (!looking) { const mine: Promise<All> = look().finally(() => { if (looking === mine) looking = null; }); looking = mine; }
  return looking;
}

const leadsTo = (link: ReturnType<typeof linksIn>[number], from: string, find: Find) => (link.kind === 'name' ? find(link.target, from) : follow(link.target, path.dirname(from)));
const linksTo = ({ known: notes, find }: All, file: string) => [...notes].filter(([p, n]) => p !== file && linksIn(n.text).some((l) => leadsTo(l, p, find) === file)).map(([p]) => p);

function search({ known: notes }: All, wanted: string): Hit[] {
  const words = fold(wanted).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits: (Hit & { inTitle: boolean; changed: number })[] = [];
  for (const [file, note] of notes) {
    const title = fold(titleOf(file));
    note.folded ??= fold(note.text);
    if (!words.every((w) => title.includes(w) || note.folded!.includes(w))) continue;
    // The line that says the most about it.
    let best = ''; let most = 0;
    for (const line of note.text.split('\n')) { const folded = fold(line); const n = words.filter((w) => folded.includes(w)).length; if (n > most) { best = line; most = n; } if (most === words.length) break; }
    const line = best.normalize('NFC').replace(/^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)*(?:\[[ xX]\]\s+)?/, '').trim() || note.begins;
    const first = marksIn(line, words)[0]?.[0] ?? 0;
    const start = first > 60 ? line.indexOf(' ', first - 40) + 1 : 0;
    const shown = `${start ? '… ' : ''}${line.slice(start, start + 180)}`;
    hits.push({ path: file, line: shown, marks: marksIn(shown, words), inTitle: words.every((w) => title.includes(w)), changed: note.changed });
  }
  return hits.sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || b.changed - a.changed).slice(0, 60).map(({ path: p, line, marks }) => ({ path: p, line, marks }));
}

// ---------- changing
/** After something got another name or place: every link that led there goes on leading there. */
async function relink(before: All, was: string, is: string) {
  const moved = (file: string) => (isIn(file, was) ? is + file.slice(was.length) : file);
  for (const [old, note] of before.known) {
    const file = moved(old);
    let text = ''; let at = 0;
    for (const link of linksIn(note.text)) {
      const target = leadsTo(link, old, before.find);
      if (!target) continue;
      const to = moved(target);
      let instead = link.target;
      if (link.kind === 'path') { if (follow(link.target, path.dirname(file)) !== to && await isThere(to)) instead = wayFrom(path.dirname(file), to) + (/[?#].*$/.exec(link.target)?.[0] ?? ''); }
      else if (to !== target) {
        const hash = before.find(link.target.split('#')[0]!, old) === target ? link.target.indexOf('#') : -1;
        const [name, rest] = hash < 0 ? [link.target, ''] : [link.target.slice(0, hash), link.target.slice(hash)];
        instead = (name.includes('/') ? path.join(path.relative(ROOT, path.dirname(to)), titleOf(to)) : titleOf(to)) + rest;
        if (instead.toLowerCase() === link.target.toLowerCase() && titleOf(to) === titleOf(target)) instead = link.target;
      }
      if (instead !== link.target) { text += note.text.slice(at, link.from) + instead; at = link.to; }
    }
    // Whoever changed the note at this very moment wins.
    if (at) await saveText(file, text + note.text.slice(at), versionOf(Buffer.from(note.text))).catch((error) => { if (!(error instanceof Overtaken)) throw error; });
  }
}
const visible = (given: unknown) => { const name = nameOf(given); if (name.startsWith('.')) throw new Refused(400, 'A name cannot begin with a dot.'); return name; };
/** Something among the notes, but not all of them. */
function among(given: unknown) {
  const file = whole(given);
  if (file === ROOT || !isIn(file, ROOT)) throw new Refused(403, 'This is not one of the notes.');
  return file;
}
/** The folder to put something into. The first note makes the folder for all of them. */
async function into(given: unknown) {
  const folder = whole(given);
  if (!isIn(folder, ROOT)) throw new Refused(403, 'This is not one of the notes.');
  if (folder === ROOT) await mkdir(ROOT, { recursive: true });
  return folder;
}

/** Everything under /api/notes. Notes in other folders can be opened by those who may see the files. */
export function notesApi(may: (c: Context) => 'open' | 'locked' | null, files: (c: Context) => 'open' | 'locked' | null) {
  const app = new Hono();
  const reach = (c: Context, given: unknown) => { const file = whole(given); if (!isIn(file, ROOT) && files(c) !== 'open') throw new Refused(403, 'This is not one of the notes.'); return file; };
  const note = (c: Context, given: unknown) => { const file = reach(c, given); if (!isNote(file)) throw new Refused(415, 'This is not a note.'); return file; };
  const fresh = { 'Cache-Control': 'no-store' };

  guard(app, may, () => { looking = null; });
  app.get('/all', async (c) => { const { root, folders, notes } = await all(); return c.json({ root, folders, notes } satisfies Shelf, 200, fresh); });
  app.get('/search', async (c) => c.json({ hits: search(await all(), c.req.query('words') ?? '') }, 200, fresh));
  /** The text is only sent when it is not the one the page already has. */
  app.get('/text', async (c) => {
    const file = note(c, c.req.query('path'));
    const [{ text, version }, shelf] = [await readText(file), isIn(file, ROOT) ? await all() : null];
    return c.json({ version, ...(version !== c.req.query('have') && { text }), from: shelf ? linksTo(shelf, file) : [] } satisfies Opened, 200, fresh);
  });
  app.post('/text', async (c) => {
    const { path: file, text, was } = await said(c);
    if (typeof text !== 'string' || typeof was !== 'string') throw new Refused(400, 'There is no text to save.');
    if (Buffer.byteLength(text) > LARGEST) throw new Refused(415, 'This text is too large to be saved here.');
    try { return c.json({ version: await saveText(note(c, file), text, was) }); } catch (error) { if (error instanceof Overtaken) return c.json({ error: error.message, now: error.now }, 409); throw error; }
  });

  app.get('/picture', (c) => showPicture(c, reach(c, c.req.query('path')), 'large'));
  /** For a note among the others, all pictures are in one folder. Elsewhere a picture goes beside the text. */
  app.post('/picture', async (c) => {
    const file = note(c, c.req.query('for')); const name = visible(c.req.query('name'));
    const folder = isIn(file, ROOT) ? PICTURES : path.dirname(file);
    if (folder === PICTURES) await mkdir(PICTURES, { recursive: true });
    return c.json({ path: path.join(folder, await upload(c, folder, name)) });
  });

  app.post('/new', async (c) => { const { into: folder, name } = await said(c); return c.json({ path: await claim(await into(folder), `${titleOf(visible(name))}.md`) }); });
  app.post('/folder', async (c) => { const { into: folder, name } = await said(c); const file = path.join(await into(folder), visible(name)); await mkdir(file); return c.json({ path: file }); });
  app.post('/rename', async (c) => {
    const { path: given, name } = await said(c);
    const file = among(given); const end = isNote(file) && (await stat(file)).isFile() ? path.extname(file) : '';
    const before = await all(); const next = end ? titleOf(visible(name)) + end : visible(name);
    const to = path.join(path.dirname(file), next);
    if (to !== file) { await give(file, next); await relink(before, file, to); }
    return c.json({ path: to });
  });
  app.post('/move', async (c) => {
    const { path: given, into: folder } = await said(c);
    const file = among(given); const target = await into(folder); const to = path.join(target, path.basename(file));
    if (isIn(target, file)) throw new Refused(409, 'A folder cannot be moved into itself.');
    if (to !== file) {
      if (await isThere(to)) throw new Refused(409, `“${isNote(to) ? titleOf(to) : path.basename(to)}” is already there.`);
      const before = await all();
      await rename(file, to); await relink(before, file, to);
    }
    return c.json({ path: to });
  });
  app.post('/trash', async (c) => { await trash([among((await said(c)).path)]); return c.json({ ok: true }); });
  return app;
}
