import { useSyncExternalStore } from 'react';
import { WALLPAPERS } from './wallpapers.ts';

const apple = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);
/** `gap` is the space between the digits of the large clock, which every font needs a little different. */
export const FONTS = [
  { id: 'urbanist', name: 'Urbanist', family: 'Urbanist Variable', gap: -0.02 },
  { id: 'system', name: apple ? 'San Francisco' : "This device's font", family: 'system-ui', gap: -0.03 },
  { id: 'inter', name: 'Inter', family: 'Inter Variable', gap: -0.055 },
  { id: 'jakarta', name: 'Plus Jakarta Sans', family: 'Plus Jakarta Sans Variable', gap: -0.05 },
  { id: 'figtree', name: 'Figtree', family: 'Figtree Variable', gap: -0.035 },
  { id: 'manrope', name: 'Manrope', family: 'Manrope Variable', gap: -0.055 },
  { id: 'onest', name: 'Onest', family: 'Onest Variable', gap: -0.04 },
  { id: 'albert', name: 'Albert Sans', family: 'Albert Sans Variable', gap: -0.035 },
];
export const ACCENTS = [
  { id: 'apricot', name: 'Apricot', color: '#ff9257' }, { id: 'rose', name: 'Rose', color: '#ff7f98' }, { id: 'lilac', name: 'Lilac', color: '#b794ff' },
  { id: 'sky', name: 'Sky', color: '#62aefc' }, { id: 'mint', name: 'Mint', color: '#4fc99a' }, { id: 'sand', name: 'Sand', color: '#dcb46a' },
];
/** The hour whose light stays, when the background does not follow the clock. */
export const HOURS: Record<string, number> = { sunrise: 6.5, day: 12.5, sunset: 18.2, night: 23 };

const CHOICES = {
  wallpaper: WALLPAPERS.map((w) => w.id), light: ['auto', ...Object.keys(HOURS)], theme: ['auto', 'light', 'dark'], accent: ACCENTS.map((a) => a.id),
  font: FONTS.map((f) => f.id), weight: ['light', 'regular', 'bold'], clock: ['auto', '24', '12'], dock: ['small', 'medium', 'large'], mono: ['small', 'medium', 'large'],
};
export interface Settings { wallpaper: string; light: string; theme: string; accent: string; font: string; weight: string; clock: string; dock: string; /** Size of the text in the terminal. */ mono: string; swell: boolean; motion: boolean; tilt: boolean }
export const FIRST: Settings = { wallpaper: 'dunes', light: 'auto', theme: 'auto', accent: 'apricot', font: 'urbanist', weight: 'regular', clock: 'auto', dock: 'medium', mono: 'medium', swell: true, motion: true, tilt: false };

/** Takes what is known and leaves out the rest, so that an old or damaged entry never breaks the page. */
export function readSettings(saved: string | null, first = FIRST): Settings {
  let found: Record<string, unknown> = {};
  try { const read: unknown = JSON.parse(saved ?? '{}'); if (read && typeof read === 'object') found = read as Record<string, unknown>; } catch { /* starts anew */ }
  return Object.fromEntries(Object.entries(first).map(([key, value]) => {
    const v = found[key];
    return [key, typeof value === 'boolean' ? (typeof v === 'boolean' ? v : value) : CHOICES[key as keyof typeof CHOICES].includes(v as string) ? v : value];
  })) as unknown as Settings;
}

/** Hours as the person chose them: like the device, or always 24 or 12. */
export const hourCycleOf = (clock: string) => (clock === '24' ? 'h23' : clock === '12' ? 'h12' : (new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle ?? 'h23'));

// All apps share this address and its storage, so the name says whose it is.
const KEY = 'homeport settings';
const first = () => ({ ...FIRST, motion: !matchMedia('(prefers-reduced-motion: reduce)').matches });
const saved = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
let now: Settings = typeof window === 'undefined' ? FIRST : readSettings(saved(), first());
const listeners = new Set<() => void>();
const tell = () => { for (const l of listeners) l(); };
if (typeof window !== 'undefined') addEventListener('storage', (e) => { if (e.key === KEY) { now = readSettings(e.newValue, first()); tell(); } });
export const settings = () => now;
export function change(part: Partial<Settings>) {
  now = { ...now, ...part };
  try { localStorage.setItem(KEY, JSON.stringify(now)); } catch { /* stays until the page is closed */ }
  tell();
}
export function reset() { now = first(); try { localStorage.removeItem(KEY); } catch { /* nothing was saved */ } tell(); }
export const useSettings = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, settings);
