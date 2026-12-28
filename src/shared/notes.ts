/** What the page and the server both know about notes: Markdown files in folders. Paths are always whole ones. */
export interface Note {
  path: string;
  /** When it was changed the last time, in milliseconds. */
  changed: number;
  /** Its first words. */
  begins: string;
}
/** All notes. A collection is a folder at the top. */
export interface Shelf { root: string; folders: string[]; notes: Note[] }
export interface Text { text: string; /** Says which text this is, to notice when somebody else changes it. */ version: string }
export interface Opened extends Partial<Text> { version: string; /** The notes with a link to this one. */ from: string[] }
/** A note with the words that were looked for, and where they stand in the line. */
export interface Hit { path: string; line: string; marks: [from: number, to: number][] }

const NOTE = /\.(md|markdown)$/i;
export const isNote = (name: string) => NOTE.test(name);
export const baseOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
export const titleOf = (path: string) => baseOf(path).replace(NOTE, '');
export const isInside = (inner: string, outer: string) => inner === outer || inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`);

// ---------- links
export interface Link { /** `name` for [[Note]], `path` for [text](Note.md). */ kind: 'name' | 'path'; /** Where the target stands in the text. */ from: number; to: number; target: string }
/** Code first, because nothing in there is a link. */
const LINKS = /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n(?! {0,3}\1)[^\n]*)*(?:\n {0,3}\1[^\n]*)?|(`+)(?!`)[^\n]*?[^`]\2(?!`)|\[\[([^[\]\n]+)\]\]|\]\(\s*(?:<([^<>\n]*)>|((?:[^\s()<>]|\([^\s()]*\))+))/gm;
export function linksIn(text: string): Link[] {
  const out: Link[] = [];
  for (const m of text.matchAll(LINKS)) {
    const [name, path] = [m[3], m[4] ?? m[5]];
    if (name !== undefined) { const target = name.split('|')[0]!; const from = m.index + 2; out.push({ kind: 'name', from, to: from + target.length, target }); }
    else if (path) { const from = m.index + m[0].lastIndexOf(path); out.push({ kind: 'path', from, to: from + path.length, target: path }); }
  }
  return out;
}
/** Whether an address leads out of the folders, to the web or a mail program. */
export const isAway = (address: string) => /^([a-z][a-z\d+.-]*:|\/\/)/i.test(address);
/** Where a path in a note leads, seen from the folder of that note. Null when it leads out of the folders. */
export function follow(address: string, folder: string): string | null {
  if (!address || isAway(address) || address.startsWith('#')) return null;
  let path = address.replace(/[?#].*$/, '');
  try { path = decodeURIComponent(path); } catch { /* a "%" that means itself */ }
  const way = path.startsWith('/') ? [] : folder.split('/').filter(Boolean);
  for (const part of path.split('/')) if (part === '..') way.pop(); else if (part && part !== '.') way.push(part);
  return `/${way.join('/')}`;
}
/** The way from a folder to a file, as it is written into a link. */
export function wayFrom(folder: string, file: string) {
  const [a, b] = [folder.split('/').filter(Boolean), file.split('/').filter(Boolean)];
  let same = 0;
  while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++;
  return [...a.slice(same).map(() => '..'), ...b.slice(same)].join('/').replace(/[%\s()<>?#]/g, (c) => (c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c)));
}
const plain = (name: string) => name.normalize('NFC').toLowerCase().trim();
/** Finds the note that a name means: the one in the same folder first, then the one nearest to the top. */
export function finder(paths: string[]) {
  const known = new Map<string, string[]>();
  for (const path of paths) { const key = plain(titleOf(path)); const all = known.get(key); if (all) all.push(path); else known.set(key, [path]); }
  const depth = (path: string) => path.split('/').length;
  const find = (target: string, from: string) => {
    const wanted = plain(target.replace(NOTE, ''));
    const all = (known.get(wanted.slice(wanted.lastIndexOf('/') + 1)) ?? []).filter((p) => !wanted.includes('/') || plain(p.replace(NOTE, '')).endsWith(`/${wanted.replace(/^\/+/, '')}`));
    return all.find((p) => folderOf(p) === folderOf(from)) ?? all.toSorted((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1))[0] ?? null;
  };
  /** A "#" can lead to a heading, or belong to the name. */
  return (target: string, from: string) => find(target, from) ?? (target.includes('#') ? find(target.slice(0, target.indexOf('#')), from) : null);
}
export type Find = ReturnType<typeof finder>;

// ---------- words
/** Without the signs of Markdown. */
export const bare = (line: string) => line.replace(/^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)*(?:\[[ xX]\]\s+)?/, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[\[(?:[^[\]|]*\|)?([^[\]]+)\]\]/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*~`]+(?=\S)|(?<=\S)[*~`]+|(?<![\p{L}\p{N}])_+(?=\S)|(?<=\S)_+(?![\p{L}\p{N}])/gu, '').trim();
/** How many lines at the top are what other programs keep about the note, between two lines of dashes. */
export const frontOf = (lines: string[]) => (lines[0]?.trimEnd() === '---' ? lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---') + 1 : 0);
export function beginsWith(text: string, title: string) {
  const lines = text.slice(0, 4000).split('\n');
  for (const line of lines.slice(frontOf(lines))) { const words = bare(line); if (/[\p{L}\p{N}]/u.test(words) && plain(words) !== plain(title)) return words.slice(0, 160); }
  return '';
}
const ALIKE: Record<string, string> = { أ: 'ا', إ: 'ا', آ: 'ا', ٱ: 'ا', ى: 'ي', ة: 'ه', ـ: '' };
const letter = (c: string) => ALIKE[c] ?? c.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
/** For looking things up: the same for "Café" and "cafe", and in Arabic with and without vowel marks. */
export const fold = (text: string) => text.normalize('NFC').replace(/[\u0080-\uffff]/g, letter).toLowerCase();
/** Where the words stand in a line that is already in its shortest form (NFC). */
export function marksIn(line: string, words: string[]): [number, number][] {
  let folded = ''; const at: number[] = [];
  for (let i = 0; i < line.length; i++) { const c = letter(line[i]!).toLowerCase(); for (let n = 0; n < c.length; n++) at.push(i); folded += c; }
  const found: [number, number][] = [];
  for (const word of words) for (let i = folded.indexOf(word); word && i >= 0; i = folded.indexOf(word, i + word.length)) found.push([at[i]!, (at[i + word.length] ?? line.length)]);
  const out: [number, number][] = [];
  for (const [from, to] of found.sort((a, b) => a[0] - b[0])) { const last = out.at(-1); if (last && from <= last[1]) last[1] = Math.max(last[1], to); else out.push([from, to]); }
  return out;
}
