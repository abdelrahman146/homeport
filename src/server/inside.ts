import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { Context } from 'hono';
import { type Inner, type Inside, typeOf } from '../shared/docker.ts';
import { body, saved } from './disk.ts';
import { HELPER, type Listed, Refused, ask, drop, everything, get, helpers, nameOf, open, runIn } from './engine.ts';
import { log } from './log.ts';
import { entries } from './tar.ts';

/** Looks into containers and volumes. Nothing in them is ever changed from here. */
export type Of = { id: string } | { volume: string };
const { posix } = path;

// ---------- where it is
/** A container through which something can be reached, and the folder in it where that begins. */
interface Spot { id: string; name: string; root: string; running: boolean; done: () => Promise<void> }
const nothing = async () => {};
const mine = new Set<string>();

/** Docker only hands out files of containers. So a volume that none of them has gets one for a moment. It is never started, so nothing runs in it, and which image it has does not matter. */
async function helperFor(volume: string): Promise<Spot> {
  for (const c of await helpers()) if (!mine.has(c.Id) && Date.now() / 1000 - (c.Created ?? 0) > 600) await drop(`/containers/${c.Id}?v=1`).catch(() => {}); // left behind when Homeport ended meanwhile
  const [image] = (await get<{ Id: string; Size: number }[]>('/images/json')).sort((a, b) => a.Size - b.Size);
  if (!image) throw new Error('Docker needs at least one image to look into a volume. Download any image, and try again.');
  const made = {
    Image: image.Id, Cmd: ['true'], Labels: { [HELPER]: 'look' },
    HostConfig: { NetworkMode: 'none', Mounts: [{ Type: 'volume', Source: volume, Target: '/homeport-volume', ReadOnly: true, VolumeOptions: { NoCopy: true } }] },
  };
  const { Id: id } = JSON.parse(String(await ask(`/containers/create?name=homeport-look-${randomUUID().slice(0, 8)}`, { method: 'POST', body: made }))) as { Id: string };
  mine.add(id);
  let over: Promise<void> | null = null;
  // With "v" the volumes without a name go too, which the image may have asked for. Those with a name always stay.
  const done = () => (over ??= drop(`/containers/${id}?v=1`).then(() => {}, (error: unknown) => log.warn('docker.helper_stays', { id, error })).finally(() => mine.delete(id)));
  return { id, name: volume, root: '/homeport-volume', running: false, done };
}
async function spotOf(of: Of): Promise<Spot> {
  const all = await everything();
  if ('id' in of) {
    const c = all.find((x) => x.Id === of.id);
    if (!c) throw new Error('It is not there any more.');
    return { id: c.Id, name: nameOf(c), root: '/', running: c.State === 'running', done: nothing };
  }
  // Docker would make a volume that is not there.
  if (!((await get<{ Volumes: { Name: string }[] | null }>('/volumes')).Volumes ?? []).some((v) => v.Name === of.volume)) throw new Error('It is not there any more.');
  const whereIn = (c: Listed) => c.Mounts?.find((m) => m.Name === of.volume)?.Destination;
  const c = all.filter(whereIn).sort((a, b) => Number(b.State === 'running') - Number(a.State === 'running'))[0];
  return c ? { id: c.Id, name: of.volume, root: whereIn(c)!, running: c.State === 'running', done: nothing } : helperFor(of.volume);
}

// ---------- one thing
interface Stat { size: number; mode: number; mtime: string; linkTarget: string }
/** Docker is written in Go, and so are its numbers for what a file is. */
const [FOLDER, LINK, SPECIAL] = [0x8000_0000, 0x800_0000, 0x728_0000];
const isIt = (mode: number, what: number) => (mode & what) !== 0;
const archive = (id: string, at: string) => `/containers/${id}/archive?path=${encodeURIComponent(at)}`;
const GONE = 'It is not there any more, or can only be read in the terminal of the container.';

/** What is at a place, after following links. */
async function statOf(id: string, at: string): Promise<{ at: string; stat: Stat }> {
  for (let i = 0; i < 5; i++) {
    const res = await open(archive(id, at), { method: 'HEAD' }).catch((error: unknown) => { throw error instanceof Refused && error.status === 404 ? new Error(GONE) : error; });
    res.resume();
    const stat = JSON.parse(Buffer.from(String(res.headers['x-docker-container-path-stat'] ?? ''), 'base64').toString() || '{}') as Partial<Stat>;
    if (typeof stat.mode !== 'number') throw new Error('Docker does not say what this is.');
    if (!isIt(stat.mode, LINK)) return { at, stat: stat as Stat };
    if (!stat.linkTarget) break;
    at = posix.resolve(posix.dirname(at), stat.linkTarget);
  }
  throw new Error('This leads nowhere.');
}

// ---------- a folder
const NO_FOLDER = 98; const NO_TOOL = 99;
/** Names, what they are, sizes and times: first of the things themselves, then of what links lead to. Written so that every small shell understands it. */
export const LIST = `cd -- "$1" 2>/dev/null || exit ${NO_FOLDER}
command -v stat >/dev/null 2>&1 || exit ${NO_TOOL}
all() { if command -v xargs >/dev/null 2>&1; then printf '%s\\0' "$@" | xargs -0 stat $how -c '%f %s %Y %n' --; else stat $how -c '%f %s %Y %n' -- "$@"; fi 2>/dev/null; }
set -- .[!.]* ..?* *
how=; all "$@"
echo //
how=-L; all "$@"
exit 0`;
/** Reads what LIST says. A name can have more than one line. */
export function innersOf(text: string): Inner[] {
  const all = new Map<string, Inner>();
  const cut = text.indexOf('\n//\n');
  for (const [followed, half] of [text.startsWith('//\n') ? '' : text.slice(0, cut < 0 ? undefined : cut), cut < 0 ? '' : text.slice(cut + 4)].entries()) {
    for (const one of half.split(/\n(?=[0-9a-f]{4} \d+ -?\d+ )/)) {
      const m = /^([0-9a-f]{4}) (\d+) (-?\d+) (.+?)\n?$/s.exec(one);
      if (!m) continue;
      const [type, name] = [parseInt(m[1]!, 16) & 0xf000, m[4]!];
      const before = all.get(name);
      if (followed && !before?.link) continue;
      const kind = type === 0x4000 ? 'folder' : type === 0x8000 ? 'file' : 'other';
      all.set(name, { name, kind, link: followed ? true : type === 0xa000, size: kind === 'file' ? Number(m[2]) : 0, changed: Number(m[3]) * 1000 });
    }
  }
  return [...all.values()];
}
/** Asks the container itself, which is quick. Null when it has no tools for that. */
async function byItself(id: string, at: string): Promise<Inner[] | null> {
  const { code, out } = await runIn(id, ['sh', '-c', LIST, 'sh', at]).catch((error: unknown) => { if (error instanceof Refused) return { code: NO_TOOL, out: Buffer.alloc(0) }; throw error; });
  if (code === NO_FOLDER) throw new Error(GONE);
  return code === 0 ? innersOf(out.toString()) : null;
}

/** Docker has no list of a folder. It only sends all that is in it, and this keeps the names. */
interface Index { at: string; until: number; folders: Map<string, Map<string, Inner>>; whole: boolean }
const [LONGEST, LARGEST, MOST] = [15_000, 6e9, 200_000];
async function byReading(id: string, at: string): Promise<Index> {
  const index: Index = { at, until: 0, folders: new Map([['', new Map()]]), whole: true };
  const res = await open(archive(id, at));
  const begun = Date.now(); let bytes = 0; let count = 0; let own: string | null = null;
  const links: [Inner, string][] = [];
  const counted = async function* () { for await (const part of res as AsyncIterable<Buffer>) { bytes += part.length; if (Date.now() - begun > LONGEST || bytes > LARGEST) { index.whole = false; return; } yield part; } };
  for await (const e of entries(counted())) {
    const full = e.name.replace(/^(\.?\/)+/, '').replace(/\/+$/, '');
    // The first one is the folder itself, and its name stands before all others.
    if (own === null) { own = full; continue; }
    const name = own && full.startsWith(`${own}/`) ? full.slice(own.length + 1) : full;
    if (!name) continue;
    const [folder, last] = [posix.dirname(name).replace(/^\.$/, ''), posix.basename(name)];
    const it: Inner = { name: last, kind: e.kind === 'link' ? 'other' : e.kind, link: false, size: e.kind === 'file' ? e.size : 0, changed: e.changed };
    if (e.kind === 'link') { it.link = true; const to = within(posix.resolve(at, folder, e.link), at); if (to) links.push([it, to]); }
    if (!index.folders.has(folder)) index.folders.set(folder, new Map());
    index.folders.get(folder)!.set(last, it);
    if (e.kind === 'folder' && !index.folders.has(name)) index.folders.set(name, new Map());
    if (++count >= MOST) { index.whole = false; break; }
  }
  res.destroy();
  const lead = (to: string) => index.folders.get(posix.dirname(to).replace(/^\.$/, ''))?.get(posix.basename(to));
  for (const [it, to] of links) { const end = lead(to); if (end && !end.link) Object.assign(it, { kind: end.kind, size: end.size }); }
  index.until = Date.now() + 60_000;
  return index;
}
const indexes = new Map<string, Promise<Index>>();
const keyOf = (of: Of) => ('id' in of ? of.id : `volume ${of.volume}`);
const within = (inner: string, outer: string) => (inner === outer ? '' : inner.startsWith(outer === '/' ? '/' : `${outer}/`) ? inner.slice(outer === '/' ? 1 : outer.length + 1) : null);
/** From the last time, when everything was gone through then. */
async function before(key: string, at: string) {
  const index = await indexes.get(key)?.catch(() => null);
  if (!index || index.until < Date.now()) { indexes.delete(key); return null; }
  const inner = within(at, index.at);
  const items = inner === null || (inner && !index.whole) ? undefined : index.folders.get(inner);
  return items && { items: [...items.values()], part: !index.whole };
}

const TEXT = 512 * 1024;
async function readText(id: string, at: string, size: number): Promise<{ text: string | null; cut: boolean }> {
  const parts: Buffer[] = []; let length = 0;
  const res = await open(archive(id, at));
  for await (const e of entries(res)) { for await (const part of e.body()) { parts.push(part); length += part.length; if (length >= TEXT) break; } break; }
  res.destroy();
  const all = Buffer.concat(parts).subarray(0, TEXT); const cut = size > all.length;
  // The end of a piece can lie in the middle of a letter.
  try { const text = new TextDecoder('utf-8', { fatal: true }).decode(all, { stream: cut }); return { text: text.includes('\0') ? null : text, cut }; } catch { return { text: null, cut }; }
}

/** The path as it is seen from the page: whole, and never above the place where it begins. */
const cleaned = (given: string) => posix.resolve('/', given);
/** `isFile` is what the page knows already, so that nobody has to find out. */
export async function look(of: Of, given: string, isFile: boolean): Promise<Inside> {
  const key = keyOf(of); const wanted = cleaned(given);
  const known = isFile ? null : await before(key, wanted);
  if (known) return { ...known, file: null };
  const spot = await spotOf(of);
  try {
    const at = posix.join(spot.root, wanted);
    if (!isFile && spot.running) {
      const items = await byItself(spot.id, at).catch((error: Error) => { if (error.message !== GONE) throw error; return null; }); // it can still be a file
      if (items) return { items, file: null, part: false };
    }
    const { at: real, stat } = await statOf(spot.id, at);
    if (isIt(stat.mode, SPECIAL)) throw new Error('This is not a file, but a way to something else. There is nothing to show.');
    if (!isIt(stat.mode, FOLDER)) return { items: null, file: { size: stat.size, changed: Date.parse(stat.mtime) || 0, ...(typeOf(real) ? { text: null, cut: false } : await readText(spot.id, real, stat.size)) }, part: false };
    const reading = byReading(spot.id, real).then((index) => ({ ...index, at: wanted }));
    indexes.set(key, reading);
    const { folders, whole } = await reading;
    return { items: [...folders.get('')!.values()], file: null, part: !whole };
  } finally { void spot.done(); }
}

/** A file as it is, a whole folder as one archive, or a picture to be shown in the page. */
export async function give(of: Of, given: string, how: 'ask' | 'show' | 'save'): Promise<Response> {
  const spot = await spotOf(of);
  try {
    const wanted = cleaned(given);
    const { at, stat } = await statOf(spot.id, posix.join(spot.root, wanted));
    if (isIt(stat.mode, SPECIAL)) throw new Error('This cannot be downloaded.');
    if (how === 'ask') { void spot.done(); return Response.json({ ok: true }); }
    const folder = isIt(stat.mode, FOLDER); const type = typeOf(wanted);
    if (how === 'show' && (folder || !type)) throw new Error('This is not a picture.');
    const res = await open(archive(spot.id, at));
    const name = posix.basename(wanted) || spot.name;
    const file = async function* () { for await (const e of entries(res)) { yield* e.body(); return; } };
    const stream = folder ? res : Readable.from(file(), { objectMode: false });
    // Also when the browser went away before it began.
    stream.once('close', () => { res.destroy(); void spot.done(); }).on('error', () => {});
    const headers = how === 'show'
      ? { 'Content-Type': type!, 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Cache-Control': 'no-store' }
      : saved(folder ? `${name}.tar` : name, folder ? 'application/x-tar' : undefined);
    return new Response(body(stream), { headers: { ...headers, ...(!folder && { 'Content-Length': String(stat.size) }) } });
  } catch (error) { void spot.done(); throw error; }
}
/** What the page asked for, or null when that makes no sense. */
export function ofQuery(c: Context): Of | null {
  const { id, volume } = c.req.query();
  return id ? (/^[a-f0-9]{64}$/.test(id) ? { id } : null) : volume && /^[\w][\w.-]*$/.test(volume) ? { volume } : null;
}
