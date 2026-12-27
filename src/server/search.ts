import { type ChildProcess, fork } from 'node:child_process';
import path from 'node:path';
import type { Found } from '../shared/files.ts';
import { log } from './log.ts';

/** `skip` are folders that are not looked into, unless the search begins in there. */
export interface Wanted { words: string; roots: string[]; hidden: boolean; skip: string[] }
export type Told = { id: number; wanted: Wanted } | { changed: true };
export interface Answer { id: number; found: Found }

/** It remembers all names for the next letter, and goes when nobody has searched for this long. */
const REST = 60_000;
let host: ChildProcess | null = null;
let rest: NodeJS.Timeout | undefined;
let count = 0;
const asked = new Map<number, { resolve: (found: Found) => void; reject: (error: Error) => void }>();

function reach(): ChildProcess {
  if (host) return host;
  // Every folder that macOS asks about holds one thread until it has its answer.
  const mine = fork(path.join(import.meta.dirname, `search-host${path.extname(import.meta.filename)}`), { execArgv: process.execArgv.filter((a) => !a.startsWith('--watch')), env: { ...process.env, UV_THREADPOOL_SIZE: '24' }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const over = (error?: Error) => {
    if (host !== mine) return;
    host = null;
    if (error) log.error('files.search', { error });
    for (const { reject } of asked.values()) reject(new Error('The search ended.'));
    asked.clear();
  };
  mine.on('message', ({ id, found }: Answer) => { asked.get(id)?.resolve(found); asked.delete(id); });
  mine.once('error', over).once('exit', () => over());
  host = mine;
  return mine;
}

export function search(wanted: Wanted): Promise<Found> {
  const to = reach();
  clearTimeout(rest);
  rest = setTimeout(() => host?.kill('SIGKILL'), REST).unref();
  return new Promise((resolve, reject) => { const id = ++count; asked.set(id, { resolve, reject }); to.send({ id, wanted } satisfies Told, (error) => { if (error && asked.delete(id)) reject(error); }); });
}
/** What was remembered may not be true any more. */
export const namesChanged = () => { host?.send({ changed: true } satisfies Told, () => {}); };
