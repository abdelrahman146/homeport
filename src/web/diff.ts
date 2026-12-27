import { Chunk } from '@codemirror/merge';
import { Text } from '@codemirror/state';

const HOW = { scanLimit: 1500, timeout: 300 };
export const textOf = (text: string) => Text.of(text.split(/\r\n|\r|\n/));
export const chunksOf = (before: Text, now: Text) => Chunk.build(before, now, HOW);

export interface Woven {
  text: string;
  /** For each line: its number in the text before, and in the one now. */
  lines: { was: number | null; is: number | null }[];
  /** Lines that nobody changed, far from everything that was: the first and the last of each part. */
  quiet: [from: number, to: number][];
}
const AROUND = 3;
/** Puts what was and what is into one text: old lines first, then those that took their place. Null stands for no file at all. */
export function weave(before: string | null, now: string | null): Woven {
  const [a, b] = [before === null ? null : textOf(before), now === null ? null : textOf(now)];
  const words: string[] = []; const lines: Woven['lines'] = [];
  const old = (n: number) => { words.push(a!.line(n).text); lines.push({ was: n, is: null }); };
  const fresh = (n: number) => { words.push(b!.line(n).text); lines.push({ was: null, is: n }); };
  if (!a || !b) { const only = a ?? b; for (let n = 1; only && n <= only.lines; n++) if (n < only.lines || only.line(n).text) (a ? old : fresh)(n); return { text: words.join('\n'), lines, quiet: [] }; }
  let [was, is] = [1, 1];
  const same = (until: number) => { while (is < until) { words.push(b.line(is).text); lines.push({ was: was++, is: is++ }); } };
  const last = (text: Text, from: number, to: number) => (to > from ? text.lineAt(Math.min(to - 1, text.length)).number : 0);
  for (const chunk of chunksOf(a, b)) {
    same(chunk.fromB > b.length ? b.lines + 1 : b.lineAt(chunk.fromB).number);
    for (const to = last(a, chunk.fromA, chunk.toA); was <= to;) old(was++);
    for (const to = last(b, chunk.fromB, chunk.toB); is <= to;) fresh(is++);
  }
  same(b.lines + 1);
  if (lines.at(-1)?.was && lines.at(-1)?.is && !words.at(-1)) { words.pop(); lines.pop(); } // only the end of the last line
  const quiet: Woven['quiet'] = [];
  for (let i = 0; i < lines.length;) {
    if (!lines[i]!.was || !lines[i]!.is) { i++; continue; }
    let end = i; while (end < lines.length && lines[end]!.was && lines[end]!.is) end++;
    const [from, to] = [i ? i + AROUND : 0, end < lines.length ? end - AROUND : end];
    if (to - from > 3) quiet.push([from + 1, to]);
    i = end;
  }
  return { text: words.join('\n'), lines, quiet };
}
