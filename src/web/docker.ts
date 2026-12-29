import { useAsked as useAskedFrom } from './Computer.tsx';
import { type Failed, asker, things } from './parts.tsx';

export const ask = asker('docker');
/** Asks again and again while somebody is looking. */
export const useAsked = <T,>(what: string | null, every: number, failed: (error: Failed) => void) => useAskedFrom<T>(what, every, failed, ask);
export const does = <T,>(what: string, more: object = {}) => ask<T>('do', { what, ...more });
const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
/** Docker counts by 1000 for the disk, and by 1024 for the memory. */
export function sized(bytes: number, step = 1000) { let [n, i] = [bytes, 0]; while (n >= step * 0.9995 && i < 4) { n /= step; i++; } return `${number.format(n < 10 ? n : Math.round(n))} ${['bytes', 'KB', 'MB', 'GB', 'TB'][i]}`; }
export const percent = (n: number | null) => (n === null ? '' : `${n < 10 ? number.format(n) : Math.round(n)}%`);
export const span = (since: number) => { const m = Math.max(1, Math.floor((Date.now() - since) / 60_000)); return m < 60 ? things(m, 'minute') : m < 1440 ? things(Math.floor(m / 60), 'hour') : things(Math.floor(m / 1440), 'day'); };
/** Docker gives volumes without a name a very long number. */
export const called = (name: string) => (/^[a-f0-9]{64}$/.test(name) ? `one without a name (${name.slice(0, 6)})` : name);
export const list = (names: string[], most = 3) => new Intl.ListFormat('en-GB').format(names.length > most ? [...names.slice(0, most).map(called), `${names.length - most} more`] : names.map(called));
