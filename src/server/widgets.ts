import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { bare, frontOf, isNote, titleOf } from '../shared/notes.ts';
import { type Content, type Newest, type Row, type Widget, partsOf } from '../shared/widgets.ts';
import { isUp } from './apps.ts';
import { glance } from './computer.ts';
import type { AppConfig, Config } from './config.ts';
import { Refused, explain, guard, inTurn, isIn, said, whole } from './disk.ts';
import { NOTES } from './notes.ts';
import { Overtaken, readText, saveText } from './text.ts';
import { inShort } from './watch.ts';

type Door = 'open' | 'locked' | null;
/** More than fits on the largest screen, and little enough to send again and again. */
const [ROWS, FILES, LETTERS] = [24, 8, 200];

// ---------- a note
const TASK = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+)([^\n]*)$/;
/** The lines of a note that say something, with those that can be ticked off. */
export function rowsOf(text: string, title: string): Row[] {
  const lines = text.split(/\r?\n/);
  const rows: Row[] = [];
  for (let line = frontOf(lines); line < lines.length && rows.length < ROWS; line++) {
    const task = TASK.exec(lines[line]!);
    const words = bare(lines[line]!).slice(0, LETTERS);
    if (!/[\p{L}\p{N}]/u.test(words)) continue;
    const heading = /^#{1,6}\s/.test(lines[line]!);
    if (heading && !rows.length && words.toLowerCase() === title.toLowerCase()) continue;
    rows.push({ line, text: words, done: task ? task[2] !== ' ' : null, heading });
  }
  return rows;
}
/** The text with one line ticked off, or not any more. The line is looked for again when others stand above it now. */
export function ticked(text: string, at: number, words: string, done: boolean): string | null {
  const lines = text.split('\n');
  const isIt = (line: string | undefined) => line !== undefined && TASK.test(line) && bare(line.replace(/\r$/, '')).slice(0, LETTERS) === words;
  const line = isIt(lines[at]) ? at : lines.findIndex(isIt);
  if (line < 0) return null;
  lines[line] = lines[line]!.replace(TASK, (_, before: string, _was, after: string, rest: string) => `${before}${done ? 'x' : ' '}${after}${rest}`);
  return lines.join('\n');
}
async function tick(file: string, line: number, words: string, done: boolean) {
  for (let again = 0; ; again++) {
    const { text, version } = await readText(file);
    const next = ticked(text, line, words, done);
    if (next === null) throw new Refused(409, 'This line is not in the note any more.');
    try { await saveText(file, next, version); return; } catch (error) { if (!(error instanceof Overtaken) || again > 2) throw error; }
  }
}

// ---------- a folder
interface Seen { at: number; changed: number; files: Newest[] }
const seen = new Map<string, Seen>();
/** What came last is on top. A folder with many files is only gone through again when something came or went, and once in a while. */
async function newest(dir: string): Promise<Newest[]> {
  const { mtimeMs } = await stat(dir);
  const before = seen.get(dir);
  if (before && before.changed === mtimeMs && Date.now() - before.at < 30_000) return before.files;
  const all = await inTurn((await readdir(dir)).filter((name) => !name.startsWith('.')), async (name) => {
    const s = await stat(path.join(dir, name)).catch(() => null);
    return s && (s.isFile() || s.isDirectory()) ? { name, folder: s.isDirectory(), changed: Math.round(Math.max(s.mtimeMs, s.birthtimeMs)) } : null;
  });
  const files = all.filter((f) => f !== null).sort((a, b) => b.changed - a.changed || (a.name < b.name ? -1 : 1)).slice(0, FILES);
  if (seen.size > 50) seen.clear();
  seen.set(dir, { at: Date.now(), changed: mtimeMs, files });
  return files;
}

// ---------- an app
const words = z.union([z.string(), z.number()]).transform((x) => (typeof x === 'number' ? x.toLocaleString('en-GB') : x).trim().slice(0, LETTERS));
const contentSchema = z.object({
  value: words.default(''), label: words.default(''),
  bars: z.array(z.object({ name: words.default(''), value: z.number().nonnegative() })).default([]).transform((all) => all.slice(-14)),
  lines: z.array(z.union([z.string().transform((text) => ({ text })), z.object({ text: words, detail: words.optional() })]).transform((l) => ({ text: l.text.slice(0, LETTERS), detail: ('detail' in l && l.detail) || '' }))).default([]).transform((all) => all.slice(0, FILES)),
});
/** Reads what an app sent, or says what is wrong with it, for whoever builds the app. */
export function contentFrom(text: string): Content | string {
  let json: unknown;
  try { json = JSON.parse(text); } catch { return 'It did not send JSON.'; }
  const read = contentSchema.safeParse(json);
  if (!read.success) { const [issue] = read.error.issues; return `${issue!.path.join('.') || 'The answer'}: ${issue!.message}`; }
  const { value, label, bars, lines } = read.data;
  return value || label || bars.length || lines.length ? read.data : 'There is nothing in it.';
}
const LARGEST = 64 * 1024;
async function askApp(app: AppConfig): Promise<Widget> {
  const none = (why: string): Widget => ({ kind: 'none', why });
  try {
    const answer = await fetch(`http://127.0.0.1:${app.port}${app.widget}`, { redirect: 'manual', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2500) });
    if (answer.status !== 200) { void answer.body?.cancel(); return none(answer.status >= 500 && !(await isUp(app)) ? 'Not running' : `Its widget answered with ${answer.status}.`); }
    let size = 0; const parts: Uint8Array[] = [];
    for await (const part of answer.body ?? []) { size += part.length; if (size > LARGEST) return none('Its widget sent too much.'); parts.push(part); }
    const content = contentFrom(Buffer.concat(parts).toString('utf8'));
    return typeof content === 'string' ? none(`Its widget cannot be shown. ${content}`) : { kind: 'app', content };
  } catch (error) { return none((error as Error).name === 'TimeoutError' ? 'It takes too long to answer.' : 'Not running'); }
}

/** Several pages that look at the same time share one answer. So does one that asks again while macOS waits for the person at the Mac. */
const asking = new Map<string, { at: number; what: Promise<Widget> }>();
const KEPT = 1500;

/** Everything under /api/widgets. A widget shows no more than the window it belongs to. */
export function widgetsApi(may: (c: Context) => Door, doors: Record<'computer' | 'docker' | 'notes' | 'files', (c: Context) => Door>, config: () => Config) {
  const app = new Hono();
  const only = (door: Door) => { if (door !== 'open') throw new Refused(403, 'This is turned off.'); };
  const noteFrom = (c: Context, given: string) => {
    only(doors.notes(c));
    const file = whole(given);
    if (!isNote(file) || (!isIn(file, NOTES) && doors.files(c) !== 'open')) throw new Refused(403, 'This is not one of the notes.');
    return file;
  };
  /** Looks whether it may be shown, and gives back how to read it. */
  const allowed = (c: Context, id: string): (() => Promise<Widget>) => {
    const it = partsOf(id);
    if (it?.kind === 'computer') { only(doors.computer(c)); return async () => ({ kind: 'computer', ...(await glance(config())) }); }
    if (it?.kind === 'docker') { only(doors.docker(c)); return async () => ({ kind: 'docker', ...(await inShort()) }); }
    if (it?.kind === 'note') { const file = noteFrom(c, it.of); return async () => ({ kind: 'note', rows: rowsOf((await readText(file)).text, titleOf(file)) }); }
    if (it?.kind === 'folder') { only(doors.files(c)); return async () => ({ kind: 'folder', files: await newest(whole(it.of)) }); }
    const { apps } = config();
    const from = it && Object.hasOwn(apps, it.of) ? apps[it.of]! : null;
    if (!from?.widget) throw new Refused(404, 'It is not there any more.');
    return () => askApp(from);
  };
  const look = (c: Context, id: string) => {
    const none = (error: unknown): Widget => { const known = explain(error); if (!known) throw error; return { kind: 'none', why: known.message }; };
    let read: () => Promise<Widget>;
    // Before an answer that was kept is used, so that nothing is shown any more once it is turned off.
    try { read = allowed(c, id); } catch (error) { return Promise.resolve(error).then(none); }
    const now = asking.get(id);
    if (now && Date.now() - now.at < KEPT) return now.what;
    const what = read().catch(none);
    asking.set(id, { at: Infinity, what }); // nobody asks again until it has answered
    const over = () => { if (asking.get(id)?.what === what) asking.set(id, { at: Date.now(), what }); };
    what.then(over, () => { asking.delete(id); });
    if (asking.size > 100) asking.delete(asking.keys().next().value!);
    return what;
  };
  /** One that takes long does not keep the others waiting. */
  const soon = (what: Promise<Widget>) => new Promise<Widget | null>((resolve, reject) => { const timer = setTimeout(() => resolve(null), 3000); what.then(resolve, reject).finally(() => clearTimeout(timer)); });

  guard(app, may, () => {});
  /** Null stands for one that has not answered yet. */
  app.post('/look', async (c) => {
    const { ids } = await said(c);
    if (!Array.isArray(ids) || ids.length > 40 || !ids.every((id) => typeof id === 'string')) throw new Refused(400, 'Say which widgets.');
    const found = await Promise.all((ids as string[]).map(async (id) => [id, await soon(look(c, id))] as const));
    return c.json({ widgets: Object.fromEntries(found) }, 200, { 'Cache-Control': 'no-store' });
  });
  app.post('/tick', async (c) => {
    const { path: given, line, text, done } = await said(c);
    if (typeof given !== 'string' || typeof line !== 'number' || typeof text !== 'string' || typeof done !== 'boolean') throw new Refused(400, 'Say which line.');
    await tick(noteFrom(c, given), line, text, done);
    asking.delete(`note:${given}`);
    return c.json({ ok: true });
  });
  return app;
}
