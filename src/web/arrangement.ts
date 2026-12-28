import { useSyncExternalStore } from 'react';
import { partsOf } from '../shared/widgets.ts';

/** Which widgets are on the desktop, and in which order. Each device has its own, because a phone has less room. */
const KEY = 'homeport widgets';
export const FIRST = ['computer'];
export function readArrangement(saved: string | null): string[] {
  try { const all: unknown = JSON.parse(saved ?? 'null'); if (Array.isArray(all)) return [...new Set(all.filter((id): id is string => typeof id === 'string' && partsOf(id) !== null))]; } catch { /* starts anew */ }
  return FIRST;
}
/** A value that React follows. */
export function kept<T>(first: T) {
  let now = first;
  const listeners = new Set<() => void>();
  const get = () => now;
  return { get, set(next: T) { now = next; for (const l of listeners) l(); }, use: () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, get) };
}
const saved = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const all = kept(typeof window === 'undefined' ? FIRST : readArrangement(saved()));
if (typeof window !== 'undefined') addEventListener('storage', (e) => { if (e.key === KEY) all.set(readArrangement(e.newValue)); });
export const useArrangement = all.use;
export const arrangement = all.get;
export function arrange(ids: string[]) {
  if (ids.join('\0') === all.get().join('\0')) return;
  all.set(ids);
  try { localStorage.setItem(KEY, JSON.stringify(ids)); } catch { /* stays until the page is closed */ }
}
export const putWidget = (id: string) => arrange([...arrangement().filter((x) => x !== id), id]);
export const takeWidget = (id: string) => arrange(arrangement().filter((x) => x !== id));
/** After a note or a folder got another name or place, with everything in it. */
export const followWidget = (from: string, to: string) => arrange(arrangement().map((id) => { const it = partsOf(id)!; return it.kind !== 'app' && (it.of === from || it.of.startsWith(`${from}/`)) ? `${it.kind}:${to}${it.of.slice(from.length)}` : id; }));

/** Those for which there is no room on this screen, as the desktop found out. */
const without = kept<string[]>([]);
export const useWithoutRoom = without.use;
export const setWithoutRoom = (ids: string[]) => { if (ids.join('\0') !== without.get().join('\0')) without.set(ids); };
