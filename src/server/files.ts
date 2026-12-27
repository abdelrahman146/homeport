import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { type Context, Hono } from 'hono';
import { ZipFile } from 'yazl';
import { type Item, type Listing, type Place, type Places, showsAs } from '../shared/files.ts';
import { log } from './log.ts';
import { isSize, measure, pictureOf } from './previews.ts';

const mac = process.platform === 'darwin';
const home = path.resolve(os.homedir());
const CLOUD = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
const run = promisify(execFile);

/** Something the person can understand and do something about. */
class Refused extends Error {
  readonly status: 400 | 403 | 404 | 409 | 415 | 501 | 507;
  constructor(status: Refused['status'], message: string) { super(message); this.status = status; }
}
const LOCKED = 'macOS did not allow this. If the Mac asks on its own screen, allow it there and try again. To allow all folders, add node to System Settings → Privacy & Security → Full Disk Access.';
function explain(error: unknown): Refused | null {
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

function whole(given: unknown): string {
  if (typeof given !== 'string' || !path.isAbsolute(given) || given.includes('\0')) throw new Refused(400, 'This is not the path of a file or folder.');
  return path.resolve(given);
}
function several(given: unknown) {
  if (!Array.isArray(given) || !given.length) throw new Refused(400, 'Choose something first.');
  return given.map(whole);
}
function nameOf(given: unknown): string {
  const name = typeof given === 'string' ? given.trim() : '';
  if (!name || name === '.' || name === '..' || /[/\0]/.test(name)) throw new Refused(400, 'A name needs at least one letter and no "/".');
  if (Buffer.byteLength(name) > 255) throw new Refused(400, 'This name is too long.');
  return name;
}
const isIn = (inner: string, outer: string) => inner === outer || inner.startsWith(outer === path.sep ? outer : outer + path.sep);
/** The home folder, and what it lies in, hold everything else together. */
const movable = (file: string) => { if (isIn(home, file)) throw new Refused(403, 'This folder has to stay where it is.'); return file; };
const isThere = (file: string) => lstat(file).then((s) => s, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });

// ---------- looking around
const KINDS: [Place['kind'], string][] = [['desktop', 'Desktop'], ['documents', 'Documents'], ['downloads', 'Downloads'], ['pictures', 'Pictures'], ['movies', 'Movies'], ['music', 'Music']];
async function places(): Promise<Places> {
  const usual: Place[] = [{ kind: 'home', name: 'Home', path: home }, ...KINDS.map(([kind, name]) => ({ kind, name, path: path.join(home, name) })), ...(mac ? [{ kind: 'cloud' as const, name: 'iCloud Drive', path: CLOUD }] : [])];
  const there = await Promise.all(usual.map((p) => stat(p.path).then((s) => s.isDirectory(), () => false)));
  // The drive of the computer itself is in there too, as a link.
  const drives = mac ? (await readdir('/Volumes', { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && !d.name.startsWith('.')) : [];
  return { places: [...usual.filter((_, i) => there[i]), ...drives.map((d): Place => ({ kind: 'drive', name: d.name, path: path.join('/Volumes', d.name) })), { kind: 'computer', name: mac ? 'This Mac' : 'This computer', path: path.parse(home).root }] };
}

/** What Finder does not show either, though its name does not begin with a dot. */
const UNSEEN = new Set(mac ? [path.join(home, 'Library'), ...['bin', 'cores', 'dev', 'etc', 'home', 'opt', 'private', 'sbin', 'tmp', 'usr', 'var', 'Volumes'].map((n) => `/${n}`)] : []);
/** Looking into some folders makes macOS ask the person at the Mac, so that is left until somebody opens one. */
const mayCount = (dir: string, name: string) => dir !== home && dir !== '/' && dir !== '/Volumes' && (!isIn(dir, path.join(home, 'Library')) || isIn(dir, CLOUD)) && !/\.\w*library$/i.test(name);

async function inTurn<T, R>(all: T[], act: (one: T) => Promise<R>, atOnce = 16) {
  const out = new Array<R>(all.length);
  let next = 0;
  await Promise.all(Array.from({ length: atOnce }, async () => { while (next < all.length) { const i = next++; out[i] = await act(all[i]!); } }));
  return out;
}
async function look(dir: string): Promise<Listing> {
  const found = await inTurn(await readdir(dir), async (name): Promise<Item | null> => {
    const file = path.join(dir, name);
    const s = await stat(file).catch(() => lstat(file)).catch(() => null); // a link that leads nowhere is shown as itself
    if (!s || !(s.isFile() || s.isDirectory() || s.isSymbolicLink())) return null;
    const folder = s.isDirectory();
    const count = folder && mayCount(dir, name) ? await readdir(file).then((n) => n.filter((x) => !x.startsWith('.')).length, () => null) : null;
    return { name, folder, size: folder ? 0 : s.size, changed: Math.round(s.mtimeMs), count, hidden: name.startsWith('.') || UNSEEN.has(file) };
  });
  return { path: dir, items: found.filter((i) => i !== null) };
}
/** While macOS asks the person, reading waits. Asking for the same folder again waits for the same answer, and does not use up more threads. */
const looking = new Map<string, Promise<Listing>>();
function list(dir: string) {
  let now = looking.get(dir);
  if (!now) { now = look(dir).finally(() => looking.delete(dir)); looking.set(dir, now); }
  return now;
}

// ---------- changing
/** Takes a name that is still free: "Photo.jpg", then "Photo 2.jpg". */
async function claim(dir: string, name: string) {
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
async function give(file: string, name: string) {
  const to = path.join(path.dirname(movable(file)), name);
  const [now, other] = await Promise.all([lstat(file), isThere(to)]);
  // Most Macs do not tell "a" from "A", so there the new name of a file can be the file itself.
  if (other && !(other.ino === now.ino && other.dev === now.dev)) throw new Refused(409, `“${name}” is already there.`);
  await rename(file, to);
}
async function move(files: string[], into: string) {
  if (!(await stat(into)).isDirectory()) throw new Refused(400, 'This is not a folder.');
  const all = files.filter((f) => path.dirname(movable(f)) !== into);
  const names = new Set<string>();
  for (const file of all) {
    const name = path.basename(file);
    await lstat(file);
    if (isIn(into, file)) throw new Refused(409, `“${name}” cannot be moved into itself.`);
    if (names.has(name) || await isThere(path.join(into, name))) throw new Refused(409, `“${name}” is already there. Nothing was moved.`);
    names.add(name);
  }
  for (const file of all) {
    const to = path.join(into, path.basename(file));
    try { await rename(file, to); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
      await run('/bin/mv', ['-n', file, to]); // to another drive: copies everything, and only then takes the old one away
    }
  }
}
const TRASH = `ObjC.import('Foundation');
function run(files) {
  return JSON.stringify(files.map((file) => { const why = $(); return $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(file), null, why) ? '' : ObjC.unwrap(why.localizedDescription); }));
}`;
/** Asks macOS itself, so that Finder can put it back. Nothing here deletes for good. */
async function trash(files: string[]) {
  if (!mac) throw new Refused(501, 'Moving to the Trash only works on a Mac so far.');
  for (const file of files) await lstat(movable(file));
  for (let i = 0; i < files.length; i += 200) {
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', TRASH, ...files.slice(i, i + 200)], { maxBuffer: 16 * 1024 * 1024 });
    const wrong = (JSON.parse(stdout) as string[]).find(Boolean);
    if (wrong) throw new Refused(403, wrong);
  }
}

// ---------- downloading
/** Phones use this to say what they can do with a file. What a browser would run is left out. */
const TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', zip: 'application/zip',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', aif: 'audio/aiff', aiff: 'audio/aiff', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
};
/** Always saved and never shown as a page: a file could hold a page that acts in the name of the admin. */
const saved = (name: string, type = 'application/octet-stream') => ({
  'Content-Type': type, 'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\%]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
  'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'no-store',
});
const body = (stream: Readable) => Readable.toWeb(stream) as ReadableStream;

async function sendFile(c: Context, file: string, size: number, changed: number) {
  const headers: Record<string, string> = { ...saved(path.basename(file), TYPES[path.extname(file).slice(1).toLowerCase()]), 'Accept-Ranges': 'bytes', ETag: `"${size}-${Math.round(changed)}"` };
  // A part of it, to go on with a download that was interrupted.
  const asked = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range') ?? '');
  const same = [undefined, headers.ETag].includes(c.req.header('if-range'));
  let [first, last] = [0, size - 1];
  const part = !!asked && same && !!(asked[1] || asked[2]);
  if (part) {
    if (asked[1]) { first = Number(asked[1]); if (asked[2]) last = Math.min(last, Number(asked[2])); } else first = Math.max(0, size - Number(asked[2]));
    if (first > last) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    headers['Content-Range'] = `bytes ${first}-${last}/${size}`;
  }
  headers['Content-Length'] = String(last - first + 1);
  const status = part ? 206 : 200;
  if (!size || c.req.method === 'HEAD') return new Response(null, { status, headers });
  return new Response(body((await open(file)).createReadStream({ start: first, end: last })), { status, headers });
}

const PACKED = /\.(jpe?g|png|gif|webp|heic|mp4|m4v|mov|mp3|m4a|zip|gz|dmg|pkg|docx|xlsx|pptx|key|pages|numbers)$/i;
/** Packs while it sends, so that even a large folder starts at once and needs no room on the disk. */
function zip(files: string[]) {
  const pack = new ZipFile();
  const out = pack.outputStream as Readable;
  const missing: string[] = [];
  let reading: Readable | null = null;
  const add = async (file: string, name: string, chosen: boolean): Promise<void> => {
    if (out.destroyed || path.basename(file) === '.DS_Store') return;
    try {
      let s = await lstat(file);
      if (s.isSymbolicLink()) { s = await stat(file); if (s.isDirectory() && !chosen) { missing.push(`${name} (a link to another folder)`); return; } } // could lead round in circles
      if (s.isDirectory()) {
        const inside = await readdir(file);
        pack.addEmptyDirectory(name, { mtime: s.mtime });
        for (const one of inside.sort()) await add(path.join(file, one), `${name}/${one}`, false);
      } else if (s.isFile()) {
        await (await open(file)).close(); // finds out now whether it can be read
        pack.addReadStreamLazy(name, { mtime: s.mtime, mode: s.mode, compress: !PACKED.test(name), forceZip64Format: s.size > 0xf000_0000 }, (go) => {
          if (out.destroyed) return;
          open(file).then((h) => { reading = h.createReadStream(); if (out.destroyed) reading.destroy(); else go(null, reading); }, (error) => go(error, null as never));
        });
      }
    } catch { missing.push(name); }
  };
  pack.on('error', (error: Error) => out.destroy(error));
  out.on('error', (error) => log.warn('files.zip', { error })).on('close', () => reading?.destroy());
  void (async () => {
    for (const file of files) await add(file, path.basename(file) || 'Computer', true);
    if (missing.length) pack.addBuffer(Buffer.from(`These could not be read, so they are not in here:\n\n${missing.join('\n')}\n`), 'Not included.txt');
    pack.end();
  })().catch((error: Error) => out.destroy(error));
  return out;
}

/** Everything under /api/files. Whoever gets in can do what the user of this computer can. */
export function filesApi(may: (c: Context) => 'open' | 'locked' | null) {
  const app = new Hono();
  /** Several things chosen for one download. The address would get too long with all their names. */
  const bundles = new Map<string, { files: string[]; until: number }>();
  const said = async (c: Context) => (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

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
    if (c.req.method === 'POST') looking.clear(); // whoever asks from now on has to see what changed
  });
  app.get('/places', async (c) => c.json(await places(), 200, { 'Cache-Control': 'no-store' }));
  app.get('/list', async (c) => c.json(await list(whole(c.req.query('path'))), 200, { 'Cache-Control': 'no-store' }));

  /** A picture of a photo, or of the beginning of a film or document. The browser asks each time, so that it shows nothing after signing out. */
  app.get('/picture', async (c) => {
    const [file, size] = [whole(c.req.query('path')), c.req.query('size')];
    const s = await stat(file);
    if (!isSize(size) || !s.isFile() || !['picture', 'movie', 'pdf'].includes(showsAs(file) ?? '')) throw new Refused(415, 'This cannot be shown.');
    // A file that only lies in the cloud takes no room here. Showing a folder must not fetch all of it.
    if (size === 'small' && s.size && !s.blocks) throw new Refused(415, 'This is not on the computer yet.');
    const headers = { ETag: `"${s.size}-${Math.round(s.mtimeMs)}-${size}"`, 'Cache-Control': 'private, no-cache', 'Content-Security-Policy': "default-src 'none'; sandbox" };
    if (c.req.header('if-none-match') === headers.ETag) return new Response(null, { status: 304, headers });
    await (await open(file)).close(); // says what is wrong when it may not be read
    const picture = await pictureOf(file, s, size, c.req.raw.signal).catch((error: Error) => { if (!c.req.raw.signal.aborted) log.warn('files.picture', { type: path.extname(file), error: error.message.split('\n')[0]!.replaceAll(file, 'the file') }); throw new Refused(415, 'This cannot be shown.'); });
    return new Response(new Uint8Array(picture), { headers: { ...headers, 'Content-Type': 'image/webp' } });
  });
  app.get('/measure', async (c) => {
    const file = whole(c.req.query('path'));
    if (showsAs(file) !== 'picture') throw new Refused(415, 'This is not a picture.');
    await (await open(file)).close();
    return c.json(await measure(file).catch(() => { throw new Refused(415, 'This cannot be shown.'); }), 200, { 'Cache-Control': 'no-store' });
  });

  app.post('/bundle', async (c) => {
    const files = several((await said(c)).paths);
    for (const [id, b] of bundles) if (b.until < Date.now()) bundles.delete(id);
    const id = randomUUID();
    bundles.set(id, { files, until: Date.now() + 60 * 60_000 });
    return c.json({ id });
  });
  app.get('/download', async (c) => {
    const id = c.req.query('bundle');
    const files = id ? bundles.get(id)?.files : [whole(c.req.query('path'))];
    if (!files) throw new Refused(404, 'This download is too old. Start it again.');
    const [first] = files as [string];
    const s = await stat(first);
    if (!s.isFile() && !s.isDirectory()) throw new Refused(400, 'This cannot be downloaded.');
    // The page asks first, because a browser does not say why a download failed.
    if (c.req.query('look')) { if (s.isDirectory()) await readdir(first); else await (await open(first)).close(); return c.json({ ok: true }); }
    if (files.length === 1 && s.isFile()) return sendFile(c, first, s.size, s.mtimeMs);
    const name = path.basename(files.length === 1 ? first : path.dirname(first)) || 'Computer';
    return new Response(c.req.method === 'HEAD' ? null : body(zip(files)), { headers: saved(`${name}.zip`, 'application/zip') });
  });

  app.post('/upload', async (c) => {
    const [into, name] = [whole(c.req.query('into')), nameOf(c.req.query('name'))];
    try { return c.json({ name: await receive((c.env as { incoming: IncomingMessage }).incoming, into, name) }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_STREAM_PREMATURE_CLOSE' || (error as NodeJS.ErrnoException).code === 'ECONNRESET') throw new Refused(400, 'The upload was interrupted.');
      throw error;
    }
  });
  app.post('/folder', async (c) => { const { into, name } = await said(c); await mkdir(path.join(whole(into), nameOf(name))); return c.json({ ok: true }); });
  app.post('/rename', async (c) => { const { path: file, name } = await said(c); await give(whole(file), nameOf(name)); return c.json({ ok: true }); });
  app.post('/move', async (c) => { const { paths, into } = await said(c); await move(several(paths), whole(into)); return c.json({ ok: true }); });
  app.post('/trash', async (c) => { await trash(several((await said(c)).paths)); return c.json({ ok: true }); });
  return app;
}
