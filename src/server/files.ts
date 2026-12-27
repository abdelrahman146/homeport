import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { type Context, Hono } from 'hono';
import { ZipFile } from 'yazl';
import { type Item, type Listing, type Place, type Places, showsAs } from '../shared/files.ts';
import { Refused, give, guard, home, inTurn, isIn, isThere, mac, movable, nameOf, run, said, several, trash, upload, whole } from './disk.ts';
import { favourites } from './favourites.ts';
import { log } from './log.ts';
import { measure, showPicture } from './previews.ts';
import { namesChanged, search } from './search.ts';

const CLOUD = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');

// ---------- looking around
const KINDS: [Place['kind'], string][] = [['desktop', 'Desktop'], ['documents', 'Documents'], ['downloads', 'Downloads'], ['pictures', 'Pictures'], ['movies', 'Movies'], ['music', 'Music']];
async function places(): Promise<Places> {
  const usual: Place[] = [{ kind: 'home', name: 'Home', path: home }, ...KINDS.map(([kind, name]) => ({ kind, name, path: path.join(home, name) })), ...(mac ? [{ kind: 'cloud' as const, name: 'iCloud Drive', path: CLOUD }] : [])];
  const there = await Promise.all(usual.map((p) => stat(p.path).then((s) => s.isDirectory(), () => false)));
  return {
    places: [...usual.filter((_, i) => there[i]), ...(await drives()).map((name): Place => ({ kind: 'drive', name, path: path.join('/Volumes', name) })), { kind: 'computer', name: mac ? 'This Mac' : 'This computer', path: path.parse(home).root }],
    favourites: favourites.all().map((file) => ({ kind: 'favourite', name: path.basename(file) || file, path: file })),
  };
}
/** The drive of the computer itself is in there too, as a link, and is left out. */
const drives = async () => (mac ? (await readdir('/Volumes', { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name) : []);

/** What Finder does not show either, though its name does not begin with a dot. */
const UNSEEN = new Set(mac ? [path.join(home, 'Library'), ...['bin', 'cores', 'dev', 'etc', 'home', 'opt', 'private', 'sbin', 'tmp', 'usr', 'var', 'Volumes'].map((n) => `/${n}`)] : []);
/** Looking into some folders makes macOS ask the person at the Mac, so that is left until somebody opens one. */
const mayCount = (dir: string, name: string) => dir !== home && dir !== '/' && dir !== '/Volumes' && (!isIn(dir, path.join(home, 'Library')) || isIn(dir, CLOUD)) && !/\.\w*library$/i.test(name);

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
    favourites.follow(file, to);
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
    // What was found by searching can come from different folders and have the same name.
    const taken = new Set<string>();
    for (const file of files) {
      const { name, ext } = path.parse(path.basename(file) || 'Computer');
      let free = name + ext;
      for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${name} ${n}${ext}`;
      taken.add(free.toLowerCase());
      await add(file, free, true);
    }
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

  // Whoever asks after a change has to see it.
  guard(app, may, () => { looking.clear(); namesChanged(); });
  app.get('/places', async (c) => c.json(await places(), 200, { 'Cache-Control': 'no-store' }));
  app.get('/list', async (c) => c.json(await list(whole(c.req.query('path'))), 200, { 'Cache-Control': 'no-store' }));

  /** Without a folder, it looks everywhere: at home, in iCloud Drive and on the other drives. */
  app.get('/find', async (c) => {
    const given = c.req.query('in');
    const roots = given ? [whole(given)] : [home, ...(mac ? [CLOUD, ...(await drives()).map((name) => path.join('/Volumes', name))] : [])];
    return c.json(await search({ words: c.req.query('words') ?? '', roots, hidden: c.req.query('hidden') === '1', skip: [...UNSEEN, ...(mac ? ['/System'] : ['/proc', '/sys', '/dev'])] }), 200, { 'Cache-Control': 'no-store' });
  });
  /** `at` is its place among the favourites, or null to take it away. */
  app.post('/favourite', async (c) => {
    const { path: given, at } = await said(c);
    const file = whole(given);
    if (at !== null && !(await stat(file)).isDirectory()) throw new Refused(400, 'This is not a folder.');
    favourites.put(file, typeof at === 'number' ? at : at === null ? null : Infinity);
    return c.json({ ok: true });
  });

  app.get('/picture', (c) => showPicture(c, whole(c.req.query('path')), c.req.query('size')));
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

  app.post('/upload', async (c) => c.json({ name: await upload(c, whole(c.req.query('into')), nameOf(c.req.query('name'))) }));
  app.post('/folder', async (c) => { const { into, name } = await said(c); await mkdir(path.join(whole(into), nameOf(name))); return c.json({ ok: true }); });
  app.post('/rename', async (c) => { const { path: file, name } = await said(c); await give(whole(file), nameOf(name)); return c.json({ ok: true }); });
  app.post('/move', async (c) => { const { paths, into } = await said(c); await move(several(paths), whole(into)); return c.json({ ok: true }); });
  app.post('/trash', async (c) => { await trash(several((await said(c)).paths)); return c.json({ ok: true }); });
  return app;
}
