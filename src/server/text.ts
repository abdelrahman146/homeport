import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, open, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Context } from 'hono';
import type { Text } from '../shared/code.ts';
import { Refused, said } from './disk.ts';

/** Reading and saving a text, for the windows that edit one. */
export const LARGEST = 4 * 1024 * 1024;
export const versionOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex').slice(0, 24);
export function textOf(bytes: Buffer): Text {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new Refused(415, 'This is not a text that can be shown here.'); }
  if (text.includes('\0')) throw new Refused(415, 'This is not a text that can be shown here.');
  return { text, version: versionOf(bytes) };
}
export async function readText(file: string) {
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
export class Overtaken extends Error { readonly now: Text | null; constructor(now: Text | null) { super('Changed somewhere else.'); this.now = now; } }
/** Writes a text in place of the one that was read before, and never in place of another. The file is replaced as a whole, so it cannot end up half written. */
export async function saveText(given: string, text: string, was: string): Promise<string> {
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

/** Saves what a page sends, or answers with what is there instead. */
export async function saveAsked(c: Context, reach: (given: unknown) => string) {
  const { path: given, text, was } = await said(c);
  if (typeof text !== 'string' || typeof was !== 'string') throw new Refused(400, 'There is no text to save.');
  if (Buffer.byteLength(text) > LARGEST) throw new Refused(415, 'This text is too large to be saved here.');
  try { return c.json({ version: await saveText(reach(given), text, was) }); } catch (error) { if (error instanceof Overtaken) return c.json({ error: error.message, now: error.now }, 409); throw error; }
}
