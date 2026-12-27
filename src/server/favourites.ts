import fs from 'node:fs';
import path from 'node:path';
import { paths, writeFileAtomic } from './paths.ts';

/** The folders to have at hand in the files, the same on every device. */
function read(): string[] {
  try {
    const { folders } = JSON.parse(fs.readFileSync(paths.favourites, 'utf8')) as { folders?: unknown };
    return Array.isArray(folders) ? folders.filter((f) => typeof f === 'string' && path.isAbsolute(f)) : [];
  } catch { return []; }
}
const write = (folders: string[]) => writeFileAtomic(paths.favourites, `${JSON.stringify({ folders }, null, 2)}\n`);

export const favourites = {
  all: read,
  /** Gives a folder its place in the list, or takes it away. */
  put(folder: string, at: number | null) {
    const others = read().filter((f) => f !== folder);
    if (at !== null) others.splice(Math.max(0, at), 0, folder);
    write(others);
  },
  /** After something got another name or place, or went to the Trash, with everything in it. */
  follow(from: string, to: string | null) {
    const before = read();
    const after = before.flatMap((f) => (f === from || f.startsWith(from + path.sep) ? (to === null ? [] : [to + f.slice(from.length)]) : [f]));
    if (after.join('\0') !== before.join('\0')) write([...new Set(after)]);
  },
};
