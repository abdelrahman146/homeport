import { kept } from './arrangement.ts';

/** What is in the dock, and in which order: apps by their name in the config, and `@files`, `@settings` and so on. Each device has its own. "All apps" is always there, so that nothing gets lost.
 * Null until somebody chooses: then it fills itself. */
export function readDock(saved: string | null): string[] | null {
  try { const all: unknown = JSON.parse(saved ?? 'null'); if (Array.isArray(all)) return [...new Set(all.filter((id): id is string => typeof id === 'string' && id !== '' && id !== '@apps'))]; } catch { /* fills itself */ }
  return null;
}
/** A list that this device keeps, and that every open page of it follows. */
function list(key: string) {
  const saved = () => { try { return readDock(localStorage.getItem(key)); } catch { return null; } };
  const now = kept(typeof window === 'undefined' ? null : saved());
  if (typeof window !== 'undefined') addEventListener('storage', (e) => { if (e.key === key) now.set(readDock(e.newValue)); });
  return { ...now, choose(ids: string[] | null) { now.set(ids); try { if (ids) localStorage.setItem(key, JSON.stringify(ids)); else localStorage.removeItem(key); } catch { /* stays until the page is closed */ } } };
}
const dock = list('homeport dock');
export const useDock = dock.use;
export const chooseDock = dock.choose;

/** What is neither in the dock nor in "All apps". Apps can still be opened and stopped in the control centre, and everything is listed in the settings. */
const hidden = list('homeport hidden');
const NONE: string[] = [];
export const useHidden = () => hidden.use() ?? NONE;
export const hide = (id: string) => hidden.choose([...(hidden.get() ?? []).filter((x) => x !== id), id]);
export const unhide = (id: string) => hidden.choose((hidden.get() ?? []).filter((x) => x !== id));

/** What the dock shows when there is room for so many icons beside "All apps". */
export function dockFor(ids: string[] | null, apps: string[], windows: string[], room: number): string[] {
  if (ids) return ids.filter((id) => id === '@settings' || apps.includes(id) || windows.includes(id)).slice(0, room);
  // On a phone not all of them fit beside an app. The last ones are then found in "All apps".
  const some = windows.slice(0, Math.max(4, room - 1));
  const first = [...apps.slice(0, Math.max(1, room - some.length)), ...some];
  return first.length < room ? [...first, '@settings'] : first;
}
/** The new order after one was put at a place among those that are shown, or with null taken out. Those that cannot be shown right now are kept. Null when there is no room. */
export function placed(ids: string[] | null, shown: string[], id: string, at: number | null, room: number): string[] | null {
  const rest = shown.filter((x) => x !== id);
  if (at !== null && rest.length >= room) return null;
  const hidden = (ids ?? []).filter((x) => x !== id && !shown.includes(x));
  return [...(at === null ? rest : rest.toSpliced(at, 0, id)), ...hidden];
}
