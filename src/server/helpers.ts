import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Helped } from '../shared/help.ts';
import type { Language } from '../shared/languages.ts';
import { type Env, canRun, userEnv, which } from './env.ts';
import { log } from './log.ts';
import { paths } from './paths.ts';

export type HelperId = NonNullable<Language['helper']>;
export interface Program {
  name: string; by: string;
  /** What installs it, and what that is called when it is not there. */
  with: string; needs: string;
  /** How it is started, or null when it is not there. */
  find(env: Env): string[] | null;
  /** Installs it into an empty folder, which takes its final place afterwards. */
  install(into: string): { args: string[]; env?: Env };
  /** What it is told in the beginning. */
  options: object;
  /** Files at the top of a folder that belongs together. */
  marks: string[];
}
const own = (id: string, ...more: string[]) => path.join(paths.helpers, id, ...more);

/** To add one, describe it here and name it with its languages in src/shared/languages.ts. */
export const PROGRAMS: Record<HelperId, Program> = {
  typescript: {
    name: 'TypeScript', by: 'Microsoft', with: 'npm', needs: 'npm', marks: ['tsconfig.json', 'jsconfig.json', 'package.json'],
    // Only our own copy. The one in a project belongs to the project, and looking at a file must not run what is in there.
    find: () => { const file = own('typescript', 'node_modules/typescript/bin/tsc'); return fs.existsSync(file) ? [process.execPath, file, '--lsp', '--stdio'] : null; },
    install: (into) => ({ args: ['install', '--prefix', into, '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error', 'typescript@7', '@types/node'] }),
    options: { disableAutomaticTypeAcquisition: true }, // it would download on its own
  },
  go: {
    name: 'gopls', by: 'the Go team', with: 'go', needs: 'Go', marks: ['go.work', 'go.mod'],
    find: (env) => { if (!which('go', env)) return null; const file = [own('go', 'gopls'), which('gopls', env), path.join(env.GOBIN || path.join(env.GOPATH?.split(':')[0] || path.join(os.homedir(), 'go'), 'bin'), 'gopls')].find((f) => f && canRun(f)); return file ? [file] : null; },
    // What it is built from goes into the same folder, and is thrown away.
    install: (into) => ({ args: ['install', 'golang.org/x/tools/gopls@latest'], env: { GOBIN: into, GOMODCACHE: path.join(into, 'parts'), GOFLAGS: '-modcacherw' } }),
    options: { pullDiagnostics: true },
  },
};
/** Where the types of Node.js are, for scripts that have none of their own. */
export const NODE_TYPES = own('typescript', 'node_modules/@types');

// ---------- installing
const installing = new Map<HelperId, Promise<void>>();
const failed = new Map<HelperId, string>();
export async function helped(id: HelperId): Promise<Helped> {
  const p = PROGRAMS[id]; const about = { name: p.name, by: p.by };
  if (installing.has(id)) return { state: 'installing', ...about };
  const env = await userEnv(); const why = failed.get(id);
  if (p.find(env)) return { state: 'ready', ...about, ...(why && { why }) };
  return { state: 'missing', ...about, ...(!which(p.with, env) && { needs: p.needs }), ...(why && { why }) };
}
/** Installs the newest one. The one that was there stays until that worked. */
export function install(id: HelperId, done: () => void) {
  if (installing.has(id)) return;
  const p = PROGRAMS[id]; const part = `${own(id)}.part`;
  const work = async () => {
    const env = await userEnv(); const file = which(p.with, env);
    if (!file) throw new Error(`${p.needs} is not on this computer.`);
    await rm(part, { recursive: true, force: true });
    await mkdir(part, { recursive: true });
    const { args, env: more } = p.install(part);
    await new Promise<void>((resolve, reject) => execFile(file, args, { cwd: part, env: { ...env, ...more }, timeout: 15 * 60_000, maxBuffer: 16e6 }, (error, _, says) => {
      if (error) reject(new Error(says.split('\n').map((l) => l.replace(/^npm (error|ERR!) ?/, '').trim()).filter((l) => l && !/^go: downloading|complete log of this run/.test(l)).slice(-3).join(' ').slice(0, 300) || 'It did not say why.')); else resolve();
    }));
    await rm(path.join(part, 'parts'), { recursive: true, force: true });
    await rm(own(id), { recursive: true, force: true });
    await rename(part, own(id));
  };
  failed.delete(id);
  log.info('helper.installing', { id });
  installing.set(id, work().then(() => { log.info('helper.installed', { id }); done(); }, async (error: Error) => { failed.set(id, error.message); log.warn('helper.not_installed', { id, error }); await rm(part, { recursive: true, force: true }).catch(() => {}); }).finally(() => installing.delete(id)));
}
