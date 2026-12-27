import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type Env = NodeJS.ProcessEnv;
export const canRun = (file: string) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };
export const which = (name: string, env: Env) => (env.PATH ?? '').split(':').filter(Boolean).map((dir) => path.join(dir, name)).find(canRun) ?? null;

/** The shell the user has in the terminal. */
export const login = [os.userInfo().shell, '/bin/zsh', '/bin/sh'].find((s) => s && canRun(s)) ?? '/bin/sh';
let known: { at: number; env: Promise<Env> } | null = null;
/** What the user's own shell sets up, such as where programs are. Homeport itself is started without it. */
export function userEnv(): Promise<Env> {
  if (known && Date.now() - known.at < 60_000) return known.env;
  const sign = '--homeport--';
  const env = new Promise<Env>((resolve) => {
    const child = execFile(login, ['-l', '-i', '-c', `'${process.execPath.replaceAll("'", "'\\''")}' -e 'console.log("${sign}" + JSON.stringify(process.env) + "${sign}")'`], { timeout: 10_000, maxBuffer: 8e6, env: { ...process.env, TERM: 'dumb' } }, (_, out) => {
      try { resolve(JSON.parse(out.split(sign)[1]!) as Env); } catch { resolve(process.env); }
    });
    child.stdin?.end();
  });
  known = { at: Date.now(), env };
  return env;
}
