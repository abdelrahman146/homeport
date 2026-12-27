import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Change } from '../shared/code.ts';
import { inTurn, isIn, isThere, mac } from './disk.ts';

/** Only looks, and never changes anything in a repository. */
const call = (file: string, args: string[], input?: string) => new Promise<{ code: number; out: Buffer }>((resolve, reject) => {
  const child = execFile(file, args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 20_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }, (error, stdout) => { if (error && typeof error.code !== 'number') reject(error); else resolve({ code: Number(error?.code ?? 0), out: stdout }); });
  child.stdin?.on('error', () => {});
  child.stdin?.end(input);
});
let program: Promise<string | null> | null = null;
/** On a Mac without the developer tools, /usr/bin/git is only a question whether to install them. */
export const tools = async () => !mac || (await call('/usr/bin/xcode-select', ['-p']).catch(() => ({ code: 1 }))).code === 0;
export function gitProgram() {
  return (program ??= (async () => {
    const found = [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].filter(Boolean).map((d) => path.join(d, 'git')).find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
    if (found && (found !== '/usr/bin/git' || (await tools()))) return found;
    program = null; // it may be installed later
    return null;
  })());
}
export async function git(folder: string, args: string[], input?: string) {
  const file = await gitProgram();
  return file ? call(file, ['-C', folder, '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', ...args], input) : { code: 127, out: Buffer.alloc(0) };
}
const parts = (out: Buffer) => out.toString('utf8').split('\0').filter(Boolean);

/** Where the repository of a folder begins, in the way the folder itself is written. */
export async function topOf(folder: string): Promise<string | null> {
  const { code, out } = await git(folder, ['rev-parse', '--show-prefix']);
  if (code) return null;
  const prefix = out.toString('utf8').replace(/\n$/, '').replace(/\/$/, '');
  return prefix ? folder.slice(0, -prefix.length - 1) || '/' : folder;
}
export const headOf = async (folder: string) => { const { code, out } = await git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']); return code ? null : out.toString().trim(); };
/** A repository without anything in it, to compare the first files with. */
const NOTHING = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const MOST = 400;
export async function changesIn(folder: string, top: string, head: string | null): Promise<{ changes: Change[]; more: number }> {
  const { code, out } = await git(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=all', '--', '.']);
  if (code) return { changes: [], more: 0 };
  const all = parts(out).map((line) => ({ state: line.slice(0, 2), path: path.join(top, line.slice(3)) })).filter((c) => !c.path.endsWith(path.sep) && isIn(c.path, folder));
  if (!all.length) return { changes: [], more: 0 };
  const counted = new Map(parts((await git(folder, ['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', head ?? NOTHING, '--', '.'])).out).map((line) => { const [plus, minus, name] = line.split('\t'); const n = (t = '-') => (t === '-' ? null : Number(t)); return [path.join(top, name ?? ''), [n(plus), n(minus)] as const]; }));
  const changes = await inTurn(all.slice(0, MOST), async ({ state, path: file }): Promise<Change | null> => {
    const there = await isThere(file).catch(() => null);
    if (there?.isDirectory()) return null;
    const count = counted.get(file);
    if (state !== '??') return { path: file, what: !there ? 'gone' : state.startsWith('A') || !head ? 'new' : 'changed', plus: count?.[0] ?? null, minus: count?.[1] ?? null };
    const s = await stat(file).catch(() => null);
    const bytes = s?.isFile() && s.size < 1024 * 1024 ? await readFile(file).catch(() => null) : null;
    let plus: number | null = null;
    if (bytes && !bytes.includes(0)) { plus = 0; for (const b of bytes) if (b === 10) plus++; if (bytes.length && bytes.at(-1) !== 10) plus++; }
    return { path: file, what: 'new', plus, minus: null };
  });
  return { changes: changes.filter((c) => c !== null).sort((a, b) => (a.path < b.path ? -1 : 1)), more: Math.max(0, all.length - MOST) };
}
/** Which of these Git leaves out. */
export async function ignoredOf(folder: string, files: string[]) {
  if (!files.length) return new Set<string>();
  return new Set(parts((await git(folder, ['check-ignore', '-z', '--stdin'], `${files.map((f) => path.relative(folder, f)).join('\0')}\0`)).out).map((f) => path.join(folder, f)));
}
/** What a file was when it was committed last, or null when it was not. */
export async function committed(file: string, top: string): Promise<Buffer | null> {
  const { code, out } = await git(top, ['cat-file', 'blob', `HEAD:${path.relative(top, file)}`]);
  return code ? null : out;
}
/** Every file of a project that Git would keep. */
export const filesOf = async (folder: string) => { const { code, out } = await git(folder, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate']); return code ? null : parts(out).map((f) => path.join(folder, f)); };
/** Begins a repository, with the first files in it, so that later changes can be seen. */
export async function beginRepository(folder: string) {
  if (!(await gitProgram()) || (await topOf(await realpath(path.dirname(folder))))) return;
  if ((await git(folder, ['init', '--quiet'])).code) return;
  await git(folder, ['add', '--all']);
  await git(folder, ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '--no-verify', '-m', 'Begin']); // without a name set up in Git there is no first commit, and that is fine
}
