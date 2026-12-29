import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { lstat, open, rename, rm, stat } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { Context, Hono } from 'hono';
import { favourites } from './favourites.ts';
import { log } from './log.ts';

/** What the windows that work with files have in common. */
export const mac = process.platform === 'darwin';
export const home = path.resolve(os.homedir());
export const run = promisify(execFile);

/** Something the person can understand and do something about. */
export class Refused extends Error {
  readonly status: 400 | 403 | 404 | 409 | 413 | 415 | 501 | 503 | 507;
  constructor(status: Refused['status'], message: string) { super(message); this.status = status; }
}
const LOCKED = 'macOS did not allow this. If the Mac asks on its own screen, allow it there and try again. To allow all folders, add node to System Settings → Privacy & Security → Full Disk Access.';
export function explain(error: unknown): Refused | null {
  if (error instanceof Refused) return error;
  switch ((error as NodeJS.ErrnoException).code) {
    case 'ENOENT': return new Refused(404, 'This is not there any more.');
    case 'ENOTDIR': return new Refused(400, 'This is not a folder.');
    case 'EPERM': return new Refused(403, mac ? LOCKED : 'The computer did not allow this.');
    case 'EACCES': return new Refused(403, 'Your user on this computer may not do this.');
    case 'EROFS': return new Refused(403, 'Nothing can be changed on this drive.');
    case 'EEXIST': case 'ENOTEMPTY': return new Refused(409, 'Something with this name is already there.');
    case 'ENAMETOOLONG': return new Refused(400, 'This name is too long.');
    case 'ENOSPC': case 'EDQUOT': return new Refused(507, 'There is no room left on the computer.');
    default: return null;
  }
}

export function whole(given: unknown): string {
  if (typeof given !== 'string' || !path.isAbsolute(given) || given.includes('\0')) throw new Refused(400, 'This is not the path of a file or folder.');
  return path.resolve(given);
}
export function several(given: unknown) {
  if (!Array.isArray(given) || !given.length) throw new Refused(400, 'Choose something first.');
  return given.map(whole);
}
export function nameOf(given: unknown): string {
  const name = typeof given === 'string' ? given.trim() : '';
  if (!name || name === '.' || name === '..' || /[/\0]/.test(name)) throw new Refused(400, 'A name needs at least one letter and no "/".');
  if (Buffer.byteLength(name) > 255) throw new Refused(400, 'This name is too long.');
  return name;
}
export const isIn = (inner: string, outer: string) => inner === outer || inner.startsWith(outer === path.sep ? outer : outer + path.sep);
/** The home folder, and what it lies in, hold everything else together. */
export const movable = (file: string) => { if (isIn(home, file)) throw new Refused(403, 'This folder has to stay where it is.'); return file; };
export const isThere = (file: string) => lstat(file).then((s) => s, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });

export async function inTurn<T, R>(all: T[], act: (one: T) => Promise<R>, atOnce = 16) {
  const out = new Array<R>(all.length);
  let next = 0;
  await Promise.all(Array.from({ length: atOnce }, async () => { while (next < all.length) { const i = next++; out[i] = await act(all[i]!); } }));
  return out;
}
/** Takes a name that is still free: "Photo.jpg", then "Photo 2.jpg". */
export async function claim(dir: string, name: string) {
  const { name: stem, ext } = path.parse(name);
  for (let n = 1; ; n++) {
    const file = path.join(dir, n === 1 ? name : `${stem} ${n}${ext}`);
    try { await (await open(file, 'wx')).close(); return file; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || n > 9999) throw error; }
  }
}
/** The file gets its name when all of it has arrived. Until then, and if it never does, nothing else is touched. */
async function receive(from: Readable, dir: string, name: string) {
  if (!(await stat(dir)).isDirectory()) throw new Refused(400, 'This is not a folder.');
  const part = path.join(dir, `.homeport-${randomUUID()}.part`);
  try {
    await pipeline(from, fs.createWriteStream(part, { flags: 'wx' }));
    const file = await claim(dir, name);
    try { await rename(part, file); } catch (error) { await rm(file, { force: true }); throw error; }
    return path.basename(file);
  } catch (error) { await rm(part, { force: true }).catch(() => {}); throw error; }
}
/** What a browser sends as the plain body of a request. */
export async function upload(c: Context, into: string, name: string) {
  try { return await receive((c.env as { incoming: IncomingMessage }).incoming, into, name); } catch (error) {
    if (['ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new Refused(400, 'The upload was interrupted.');
    throw error;
  }
}
export async function give(file: string, name: string) {
  const to = path.join(path.dirname(movable(file)), name);
  const [now, other] = await Promise.all([lstat(file), isThere(to)]);
  // Most Macs do not tell "a" from "A", so there the new name of a file can be the file itself.
  if (other && !(other.ino === now.ino && other.dev === now.dev)) throw new Refused(409, `“${name}” is already there.`);
  await rename(file, to);
  favourites.follow(file, to);
}
const TRASH = `ObjC.import('Foundation');
function run(files) {
  return JSON.stringify(files.map((file) => { const why = $(); return $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(file), null, why) ? '' : ObjC.unwrap(why.localizedDescription); }));
}`;
/** Asks macOS itself, so that Finder can put it back. Nothing here deletes for good. */
export async function trash(files: string[]) {
  if (!mac) throw new Refused(501, 'Moving to the Trash only works on a Mac so far.');
  for (const file of files) await lstat(movable(file));
  for (let i = 0; i < files.length; i += 200) {
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', TRASH, ...files.slice(i, i + 200)], { maxBuffer: 16 * 1024 * 1024 });
    const wrong = (JSON.parse(stdout) as string[]).find(Boolean);
    if (wrong) throw new Refused(403, wrong);
  }
  for (const file of files) favourites.follow(file, null);
}

/** Lets only those in who may, and says what went wrong in words that help. */
export function guard(app: Hono, may: (c: Context) => 'open' | 'locked' | null, changed: () => void) {
  app.onError((error, c) => {
    const known = explain(error);
    if (known) return c.json({ error: known.message }, known.status);
    log.error('files.failed', { path: c.req.path, error });
    return c.json({ error: 'Something went wrong. The details are in the log.' }, 500);
  });
  app.use('*', async (c, next) => {
    const now = may(c);
    if (now !== 'open') return c.json({ error: now ? 'Sign in first.' : 'Not found.' }, now ? 401 : 404);
    await next();
    if (c.req.method === 'POST') changed();
  });
}
export const said = async (c: Context) => (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

// ---------- giving out a file
/** Always saved and never shown as a page: a file could hold a page that acts in the name of the admin. */
export const saved = (name: string, type = 'application/octet-stream') => ({
  'Content-Type': type, 'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\%]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
  'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'no-store',
});
/** What a program reads, as what a browser gets. */
export const body = (stream: Readable) => Readable.toWeb(stream) as ReadableStream;
