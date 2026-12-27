import { type ChildProcess, execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Context } from 'hono';
import sharp, { type SharpOptions } from 'sharp';
import { showsAs } from '../shared/files.ts';
import { Refused } from './disk.ts';
import { log } from './log.ts';
import { paths } from './paths.ts';

const run = promisify(execFile);
const mac = process.platform === 'darwin';

/** The longest side of a picture: in a list, on the screen, and for zooming in. */
const SIDES = { small: 320, large: 2560, full: 6000 };
type Size = keyof typeof SIDES;
const isSize = (size: unknown): size is Size => typeof size === 'string' && Object.hasOwn(SIDES, size);

/** What sharp reads by itself. macOS knows the others, such as photos of an iPhone and of cameras. */
const OWN = /\.(jpe?g|jfif|png|gif|webp|avif|tiff?|svg)$/i;
/** These can be clear in places, which a JPEG cannot. */
const CLEAR = /\.(psd|icns|ico|tga|jxl|exr|bmp)$/i;

const busy = new Set<ChildProcess>();
process.on('exit', () => { for (const child of busy) child.kill('SIGKILL'); });
/** Runs a tool of macOS. A broken file can keep one busy for ever, so it has to be done in time, and never outlives Homeport. */
async function tool(name: 'sips' | 'qlmanage', args: string[], seconds: number) {
  const running = run(`/usr/bin/${name}`, args, { timeout: seconds * 1000, killSignal: 'SIGKILL' });
  busy.add(running.child);
  try { return await running; } finally { busy.delete(running.child); }
}
async function sizeBySips(file: string) {
  const { stdout } = await tool('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file], 20);
  const [width, height] = ['pixelWidth', 'pixelHeight'].map((what) => Number(new RegExp(`${what}: (\\d+)`).exec(stdout)?.[1]));
  if (!width || !height) throw new Error('macOS cannot read this picture.');
  return { width, height };
}
/** How large the picture itself is, the way up it is shown. */
export async function measure(file: string) {
  const m = await sharp(file).metadata().catch(() => null);
  if (!m?.width || !m.height) { if (mac) return sizeBySips(file); throw new Error('This picture cannot be read.'); }
  return (m.orientation ?? 1) > 4 ? { width: m.height, height: m.width } : { width: m.width, height: m.height };
}

const shrink = async (file: string, side: number, options: SharpOptions = {}, paper = false) => {
  let picture = sharp(file, { failOn: 'none', ...options }).autoOrient().resize(side, side, { fit: 'inside', withoutEnlargement: true });
  if (paper) picture = picture.flatten({ background: '#fff' });
  return picture.webp({ quality: side > SIDES.small ? 84 : 78, effort: 2 }).toBuffer();
};
async function draw(file: string, side: number, folder: string): Promise<Buffer> {
  const kind = showsAs(file);
  if (kind === 'picture' && OWN.test(file)) {
    if (!/\.svg$/i.test(file)) return shrink(file, side).catch((error) => { if (mac) return bySips(file, side, folder); throw error; });
    // A drawing has no size of its own that matters, so it is drawn as large as it is wanted.
    const { width, height } = await measure(file);
    return shrink(file, side, { density: Math.min(20_000, Math.max(1, (72 * Math.min(side, SIDES.large)) / Math.max(width, height))) });
  }
  if (!mac) throw new Error('Only macOS can show this.');
  if (kind !== 'movie') return bySips(file, side, folder);
  await tool('qlmanage', ['-t', '-s', String(Math.min(side, 1600)), '-o', folder, file], 8);
  return shrink(path.join(folder, `${path.basename(file)}.png`), side);
}
async function bySips(file: string, side: number, folder: string) {
  const { width, height } = await sizeBySips(file);
  const paper = showsAs(file) === 'pdf';
  const type = paper || CLEAR.test(file) ? 'png' : 'jpeg';
  const to = path.join(folder, `picture.${type}`);
  // It would make small pictures larger, too.
  await tool('sips', [...(paper || Math.max(width, height) > side ? ['-Z', String(side)] : []), '-s', 'format', type, file, '--out', to], 30);
  return shrink(to, side, {}, paper);
}

// ---------- one after the other
interface Job { act: () => Promise<Buffer>; signals: AbortSignal[]; done: (made: Buffer) => void; failed: (why: unknown) => void }
/** Reading and shrinking takes threads that the rest of Homeport needs, too, so only a few are made at once. The last one asked for comes first, because that is what the person looks at now. What nobody waits for any more is left out. */
class Lane {
  private busy = 0; private waiting: Job[] = []; private readonly atOnce: number;
  constructor(atOnce: number) { this.atOnce = atOnce; }
  add(job: Job) { this.waiting.push(job); this.next(); }
  private next() {
    while (this.busy < this.atOnce) {
      const job = this.waiting.pop();
      if (!job) return;
      if (job.signals.every((s) => s.aborted)) { job.failed(new Error('Nobody waits for this any more.')); continue; }
      this.busy++;
      job.act().then(job.done, job.failed).finally(() => { this.busy--; this.next(); });
    }
  }
}
/** A broken film takes its whole time to fail, and must not hold up the photos beside it. */
const lanes = { pictures: new Lane(3), films: new Lane(1) };

// ---------- what was made before
const KEEP = 500e6;
const DAYS = 30;
const folder = path.join(paths.run, 'previews');
let made = 0;
/** Takes away the oldest ones when there are too many, and those nobody has looked at for a month. */
export async function tidy(keep = KEEP) {
  const all = await Promise.all((await readdir(folder)).map(async (name) => { const file = path.join(folder, name); const s = await stat(file).catch(() => null); return s && { file, size: s.size, used: s.mtimeMs }; }));
  let left = all.reduce((sum, one) => sum + (one?.size ?? 0), 0);
  // Left behind when Homeport was stopped in the middle
  for (const one of all) if (one && path.basename(one.file).startsWith('work-') && one.used < Date.now() - 36e5) await rm(one.file, { recursive: true, force: true });
  for (const one of all.filter((a) => a !== null).sort((a, b) => a.used - b.used)) {
    if (left <= keep * 0.8 && one.used > Date.now() - DAYS * 864e5) break;
    await rm(one.file, { recursive: true, force: true });
    left -= one.size;
  }
}
const under = new Map<string, { job: Job; result: Promise<Buffer> }>();
/** What failed, and when. It gets another chance later, because the computer may only have been busy. */
const hopeless = new Map<string, number>();
const AGAIN = 10 * 60_000;

/** A picture of a file that every browser can show. The file itself is only read. */
export async function pictureOf(file: string, s: Stats, size: Size, signal: AbortSignal): Promise<Buffer> {
  const key = createHash('sha256').update([file, s.size, s.mtimeMs, size].join('\0')).digest('hex').slice(0, 40);
  const kept = path.join(folder, key);
  const before = await readFile(kept).catch(() => null);
  if (before) { void utimes(kept, new Date(), new Date()).catch(() => {}); return before; }
  if (Date.now() - (hopeless.get(key) ?? -Infinity) < AGAIN) throw new Error('This could not be shown before.');
  const already = under.get(key);
  if (already) { already.job.signals.push(signal); return already.result; }

  const act = async () => {
    const work = path.join(folder, `work-${randomUUID()}`);
    await mkdir(work, { recursive: true, mode: 0o700 });
    try {
      const picture = await draw(file, SIDES[size], work);
      await writeFile(path.join(work, 'done'), picture, { mode: 0o600 });
      await rename(path.join(work, 'done'), kept);
      if (made++ % 100 === 0) void tidy().catch(() => {});
      return picture;
    } catch (error) { if (hopeless.size > 5000) hopeless.clear(); hopeless.set(key, Date.now()); throw error; } finally { await rm(work, { recursive: true, force: true }); }
  };
  let job!: Job;
  const result = new Promise<Buffer>((done, failed) => { job = { act, signals: [signal], done, failed }; }).finally(() => under.delete(key));
  under.set(key, { job, result });
  lanes[showsAs(file) === 'movie' ? 'films' : 'pictures'].add(job);
  return result;
}

/** A picture of a photo, or of the beginning of a film or document. The browser asks each time, so that it shows nothing after signing out. */
export async function showPicture(c: Context, file: string, size: unknown) {
  const s = await stat(file);
  if (!isSize(size) || !s.isFile() || !['picture', 'movie', 'pdf'].includes(showsAs(file) ?? '')) throw new Refused(415, 'This cannot be shown.');
  // A file that only lies in the cloud takes no room here. Showing a folder must not fetch all of it.
  if (size === 'small' && s.size && !s.blocks) throw new Refused(415, 'This is not on the computer yet.');
  const headers = { ETag: `"${s.size}-${Math.round(s.mtimeMs)}-${size}"`, 'Cache-Control': 'private, no-cache', 'Content-Security-Policy': "default-src 'none'; sandbox" };
  if (c.req.header('if-none-match') === headers.ETag) return new Response(null, { status: 304, headers });
  await (await open(file)).close(); // says what is wrong when it may not be read
  const { signal } = c.req.raw;
  const picture = await pictureOf(file, s, size, signal).catch((error: Error) => { if (!signal.aborted) log.warn('files.picture', { type: path.extname(file), error: error.message.split('\n')[0]!.replaceAll(file, 'the file') }); throw new Refused(415, 'This cannot be shown.'); });
  return new Response(new Uint8Array(picture), { headers: { ...headers, 'Content-Type': 'image/webp' } });
}
