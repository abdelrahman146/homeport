import type { Mood } from './computer.ts';

/**
 * What the page and the server say to each other about the widgets on the desktop.
 * A widget is named by what it shows: `computer`, `docker`, `note:<path>`, `folder:<path>` or `app:<id>`.
 */
export interface Meter { name: string; /** From 0 to 1. */ part: number; says: string }
export interface Row { /** Where it stands in the text, to tick it off there. */ line: number; text: string; /** Null when there is nothing to tick off. */ done: boolean | null; heading: boolean }
export interface Newest { name: string; folder: boolean; changed: number }
/** What an app wants to show. Everything in it is optional. */
export interface Content { value: string; label: string; bars: { name: string; value: number }[]; lines: { text: string; detail: string }[] }
export type Widget =
  | { kind: 'computer'; mood: Mood; meters: Meter[] }
  /** Without meters when nothing runs in it. */
  | { kind: 'docker'; mood: Mood; meters: Meter[] }
  | { kind: 'note'; rows: Row[] }
  | { kind: 'folder'; files: Newest[] }
  | { kind: 'app'; content: Content }
  /** There is nothing to show, and this is why. */
  | { kind: 'none'; why: string };
export type Kind = 'computer' | 'docker' | 'note' | 'folder' | 'app';

export function partsOf(id: string): { kind: Kind; of: string } | null {
  if (id === 'computer' || id === 'docker') return { kind: id, of: '' };
  const [, kind, of] = /^(note|folder|app):(.+)$/s.exec(id) ?? [];
  if (!kind || !of || (kind !== 'app' && !of.startsWith('/'))) return null;
  return { kind: kind as Kind, of };
}
/** How many squares it covers. Lists need more room than a number. */
export const sizeOf = (id: string, shows?: Widget): { w: number; h: number } => {
  const kind = partsOf(id)?.kind;
  return { w: 2, h: kind === 'note' || kind === 'folder' || (shows?.kind === 'app' && shows.content.lines.length > 0) ? 2 : 1 };
};
