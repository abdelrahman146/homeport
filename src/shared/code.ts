import type { Text } from './notes.ts';

export type { Text };
/** What the page and the server say to each other about code. Paths are always whole ones. */
export interface Project { path: string; name: string; language: string | null; changed: number; /** Somewhere else than in Projects, and only here because it was opened. */ away: boolean }
export interface Script { path: string; changed: number }
export interface Start { root: string; home: string; projects: Project[]; scripts: Script[] }

export interface Entry { name: string; folder: boolean; /** Git leaves it out, such as what was downloaded or built. */ ignored: boolean }
export interface Change { path: string; what: 'new' | 'changed' | 'gone'; /** Lines, or null when they cannot be counted. */ plus: number | null; minus: number | null }
export interface Task { id: string; name: string; command: string; /** What the command starts, when the project says it. */ does?: string }
/** What a page asks for every few seconds: only the folders and files it shows. */
export interface Look { path: string | null; wide: string[]; open: { path: string; have: string }[] }
export interface Seen {
  project: { path: string; name: string; language: string | null; goModule: boolean; folders: Record<string, Entry[]>; tasks: Task[]; /** Null without Git. */ changes: Change[] | null; more: number; /** What was committed last. */ head: string | null } | null;
  /** Only files that are not as the page has them. Null means gone. */
  texts: Record<string, Text | null>;
}
export interface Line { n: number; text: string; marks: [number, number][] }
export interface Found { files: string[]; lines: { path: string; lines: Line[] }[]; /** There were more than are said here. */ more: boolean }

/** One command that was started, and what became of it. */
export interface Run {
  id: string; folder: string; task: string; command: string; began: number;
  ended: number | null; code: number | null; stopped: boolean;
  /** What the tests said in the end: "1 failed, 11 passed". */
  said: string | null;
}

/** What programs write to colour their words. */
export const COLOURS = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
/** Reads the last words of the usual test programs. */
export function summaryOf(output: string): string | null {
  const text = output.replace(COLOURS, '').slice(-6000);
  const last = (which: RegExp) => { const all = [...text.matchAll(new RegExp(which.source, 'gm'))]; return all.at(-1) ?? null; };
  const say = (failed: number, passed: number) => (failed + passed === 0 ? null : [failed && `${failed} failed`, passed && `${passed} passed`].filter(Boolean).join(', '));
  const number = (from: RegExpExecArray | RegExpMatchArray | null, which: RegExp) => Number(which.exec(from?.[0] ?? '')?.[1] ?? 0);
  const [nodePass, nodeFail] = [last(/^(?:ℹ|#) pass (\d+)\s*$/), last(/^(?:ℹ|#) fail (\d+)\s*$/)]; // node --test
  if (nodePass) return say(Number(nodeFail?.[1] ?? 0), Number(nodePass[1]));
  const js = last(/^\s*Tests:?\s+.*\d+ (?:passed|failed).*$/); // vitest, jest
  if (js) return say(number(js, /(\d+) failed/), number(js, /(\d+) passed/));
  const cargo = [...text.matchAll(/^test result: \w+\. (\d+) passed; (\d+) failed/gm)];
  if (cargo.length) return say(cargo.reduce((n, m) => n + Number(m[2]), 0), cargo.reduce((n, m) => n + Number(m[1]), 0));
  const pytest = last(/^=* ?(?:\d+ \w+, )*\d+ (?:passed|failed|errors?)\b.* in [\d.]+s.*$/);
  if (pytest) return say(number(pytest, /(\d+) failed/) + number(pytest, /(\d+) errors?/), number(pytest, /(\d+) passed/));
  const unit = last(/^Ran (\d+) tests? in .*$/); // unittest of Python
  if (unit) { const end = last(/^FAILED \(.*\)\s*$/); const failed = number(end, /failures=(\d+)/) + number(end, /errors=(\d+)/); return say(failed, Number(unit[1]) - failed); }
  const mocha = last(/^\s*(\d+) passing\b.*$/);
  if (mocha) return say(Number(last(/^\s*(\d+) failing\b.*$/)?.[1] ?? 0), Number(mocha[1]));
  const [bad, good] = [[...text.matchAll(/^--- FAIL: /gm)].length, [...text.matchAll(/^--- PASS: /gm)].length]; // go test, which counts nothing itself
  if (bad) return say(bad, good);
  return null;
}

/** Places in a file that an output speaks of, such as "src/tides.ts:24:7". */
export function placesIn(line: string): { from: number; to: number; path: string; line: number; column: number }[] {
  const out: ReturnType<typeof placesIn> = [];
  if (line.length > 2000) return out;
  for (const m of line.matchAll(/(?:file:\/\/)?((?:~|\.{1,2})?(?:\/?[\w@+.()[\]-]+\/)*[\w@+.[\]-]*\.[A-Za-z]\w{0,9})[:(](\d+)(?:[:,](\d+))?\)?/g)) out.push({ from: m.index, to: m.index + m[0].length - (m[0].endsWith(')') && !m[0].includes('(') ? 1 : 0), path: m[1]!, line: Number(m[2]), column: Number(m[3] ?? 1) });
  for (const m of line.matchAll(/File "([^"]+)", line (\d+)/g)) out.push({ from: m.index, to: m.index + m[0].length, path: m[1]!, line: Number(m[2]), column: 1 });
  return out;
}
