import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Found, Hit } from '../shared/files.ts';
import { fold } from '../shared/notes.ts';
import type { Answer, Told, Wanted } from './search.ts';

/**
 * Finds files by their names. This is a process of its own: while macOS asks the person at the Mac whether a folder
 * may be opened, reading it waits, and that must not hold up the rest of Homeport.
 */
const AT_ONCE = 16;
/** So many names are remembered at most, and so many hits are shown. */
const [NAMES, SHOWN] = [600_000, 200];
/** After this long, the names are read again when somebody searches. */
const FRESH = 20_000;
const SLOW = 2500;
/** Full of files that nobody gave a name to. */
const HEAVY = new Set(['node_modules', '.git', '.Trash', '.Trashes', '.cache', '.npm', '.Spotlight-V100', '.fseventsd', '.DocumentRevisions-V100', '.TemporaryItems']);
/** Folders that macOS shows as one file, such as programs and the library of Photos. */
const PACKAGE = /\.(app|bundle|framework|plugin|kext|xcodeproj|xcworkspace|\w*library)$/i;
/** What a drive with copies made by Time Machine has at its top. */
const BACKUPS = ['Backups.backupdb', 'backup_manifest.plist'];

/** `folded` is the way from where the search began, and `deep` how far that is. */
interface Dir { path: string; folded: string; deep: number }
interface Name { dir: Dir; name: string; folded: string }

class Walk {
  readonly names: Name[] = []; readonly shut: string[] = [];
  over = false; full = false; stale = false; private ended = 0; private stopped = false;
  /** What is being read now, and since when. */
  private readonly reading = new Map<string, number>();
  private readonly queue: Dir[]; private next = 0; private readonly hidden: boolean; private readonly skip: Set<string>;
  constructor({ roots, hidden, skip }: Wanted) {
    this.hidden = hidden; this.skip = new Set(skip);
    this.queue = roots.map((root) => ({ path: root, folded: '', deep: 0 }));
    this.go();
  }
  get old() { return this.over && (this.stale || Date.now() - this.ended > FRESH); }
  get waiting() { return [...this.reading].filter(([, since]) => Date.now() - since > SLOW).map(([dir]) => dir); }
  stop() { this.stopped = true; }
  private go() {
    while (this.reading.size < AT_ONCE && this.next < this.queue.length && !this.full && !this.stopped) {
      const dir = this.queue[this.next++]!;
      this.reading.set(dir.path, Date.now());
      void this.read(dir).finally(() => { this.reading.delete(dir.path); this.go(); });
    }
    if (!this.reading.size && !this.over) { this.over = true; this.ended = Date.now(); this.queue.length = 0; }
  }
  private async read(dir: Dir) {
    let inside;
    try { inside = await readdir(dir.path, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EPERM') this.shut.push(dir.path); return; }
    if (!dir.deep && inside.some((i) => BACKUPS.includes(i.name))) return;
    for (const one of inside) {
      const file = path.join(dir.path, one.name);
      if (!this.hidden && (one.name.startsWith('.') || this.skip.has(file))) continue;
      if (!(one.isFile() || one.isDirectory() || one.isSymbolicLink())) continue;
      if (this.names.length >= NAMES) { this.full = true; return; }
      const folded = fold(one.name);
      this.names.push({ dir, name: one.name, folded: folded === one.name ? one.name : folded });
      if (one.isDirectory() && !HEAVY.has(one.name) && !PACKAGE.test(one.name) && !this.skip.has(file)) this.queue.push({ path: file, folded: `${dir.folded}/${folded}`, deep: dir.deep + 1 });
    }
  }
}

/** How well a name fits, the smaller the better, or null. At least one word has to be in the name, the others can be in the names of the folders it is in. */
function fits({ name, dir }: { name: string; dir: Dir }, words: string[], all: string): number | null {
  let [here, begins] = [0, true];
  for (const word of words) {
    let at = name.indexOf(word);
    if (at < 0) { if (dir.folded.includes(word)) continue; return null; }
    here++;
    while (at > 0 && /[\p{L}\p{N}]/u.test(name[at - 1]!)) at = name.indexOf(word, at + 1);
    if (at < 0) begins = false; // only in the middle of other words
  }
  if (!here) return null;
  if (here < words.length) return 4;
  return name === all || name.replace(/\.[^.]+$/, '') === all ? 0 : name.startsWith(all) ? 1 : begins ? 2 : 3;
}

async function find({ names }: Walk, given: string): Promise<{ items: Hit[]; more: boolean }> {
  const words = fold(given).split(/\s+/).filter(Boolean);
  if (!words.length) return { items: [], more: false };
  const all = words.join(' ');
  const fitting: { one: Name; rank: number }[] = [];
  for (const one of names) { const rank = fits({ name: one.folded, dir: one.dir }, words, all); if (rank !== null) fitting.push({ one, rank }); }
  fitting.sort((a, b) => a.rank - b.rank || a.one.dir.deep - b.one.dir.deep || a.one.name.length - b.one.name.length);
  const best = await Promise.all(fitting.slice(0, SHOWN + 50).map(async ({ one, rank }) => {
    const file = path.join(one.dir.path, one.name);
    const s = await stat(file).catch(() => null); // gone meanwhile, or a link that leads nowhere
    if (!s) return null;
    const hit: Hit = { path: file, name: one.name, folder: s.isDirectory(), size: s.isDirectory() ? 0 : s.size, changed: Math.round(s.mtimeMs), count: null, hidden: one.name.startsWith('.') };
    return { hit, rank, id: `${s.dev} ${s.ino}` };
  }));
  // With Documents in iCloud, the same folder can be reached in two ways.
  const seen = new Set<string>();
  const items = best.filter((b) => b !== null && !seen.has(b.id) && !!seen.add(b.id)) as { hit: Hit; rank: number }[];
  items.sort((a, b) => a.rank - b.rank || b.hit.changed - a.hit.changed);
  return { items: items.slice(0, SHOWN).map(({ hit }) => hit), more: fitting.length > best.length || items.length > SHOWN };
}

/** For each place to search in: the names, and those that are being read to take their place. */
const known = new Map<string, { now: Walk; next: Walk | null }>();
async function answer(wanted: Wanted): Promise<Found> {
  const key = JSON.stringify([wanted.roots, wanted.hidden]);
  const entry = known.get(key) ?? { now: new Walk(wanted), next: null };
  known.delete(key); known.set(key, entry); // the last one is the one that was used last
  for (const [other, { now, next }] of known) { if (known.size <= 2) break; now.stop(); next?.stop(); known.delete(other); }
  if (entry.next?.over) { entry.now = entry.next; entry.next = null; }
  if (entry.now.old && !entry.next) entry.next = new Walk(wanted);
  // Short searches are over before the page would have to ask again.
  const running = entry.next ?? entry.now;
  for (let i = 0; i < 12 && !running.over; i++) await new Promise((r) => setTimeout(r, 25));
  const from = entry.next?.over ? entry.next : entry.now;
  return { ...(await find(from, wanted.words)), over: running.over, full: from.full, waiting: running.waiting, shut: from.shut };
}

process.on('message', (told: Told) => {
  if ('changed' in told) { for (const { now, next } of known.values()) { now.stale = true; if (next) next.stale = true; } return; }
  void answer(told.wanted).then((found) => process.send!({ id: told.id, found } satisfies Answer, () => {}));
});
// Leaving in the usual way would wait for folders that macOS still asks about.
process.once('disconnect', () => process.kill(process.pid, 'SIGKILL'));
