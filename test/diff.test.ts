import { expect, test } from 'vitest';
import { weave } from '../src/web/diff.ts';

const drawn = (before: string | null, now: string | null) => { const { text, lines } = weave(before, now); return text.split('\n').map((t, i) => `${lines[i]!.was ?? ''}|${lines[i]!.is ?? ''} ${t}`); };

test('old lines come before those that took their place', () => {
  expect(drawn('a\nb\nc\n', 'a\nx\ny\nc\n')).toEqual(['1|1 a', '2| b', '|2 x', '|3 y', '3|4 c']);
  expect(drawn('a\nb\n', 'a\n')).toEqual(['1|1 a', '2| b']);
  expect(drawn('a\n', 'a\nb\n')).toEqual(['1|1 a', '|2 b']);
  expect(drawn('b\n', 'a\nb\n')).toEqual(['|1 a', '1|2 b']);
});
test('a file that is new, gone, empty or the same', () => {
  expect(drawn(null, 'a\nb\n')).toEqual(['|1 a', '|2 b']);
  expect(drawn('a\nb', null)).toEqual(['1| a', '2| b']);
  expect(drawn('a\r\nb\r\n', 'a\nb\n')).toEqual(['1|1 a', '2|2 b']);
  expect(weave(null, '').lines).toEqual([]);
  expect(weave('', 'a\n').lines.filter((l) => l.is).length).toBeGreaterThan(0);
});
test('every line of both texts is there once and in its order', () => {
  let seed = 7; const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 60; round++) {
    const before = Array.from({ length: next(30) + 1 }, () => 'abcde'[next(5)]!); const now = before.flatMap((l) => (next(6) === 0 ? [] : next(6) === 0 ? [l, `new ${next(4)}`] : [l]));
    const { text, lines } = weave(`${before.join('\n')}\n`, `${now.join('\n')}\n`); const words = text.split('\n');
    const of = (side: 'was' | 'is') => lines.flatMap((l, i) => (l[side] ? [[l[side], words[i]]] : []));
    expect(of('was').filter(([n]) => (n as number) <= before.length)).toEqual(before.map((l, i) => [i + 1, l]));
    expect(of('is').filter(([n]) => (n as number) <= now.length && now.length > 0)).toEqual(now.map((l, i) => [i + 1, l]));
  }
});
test('long parts that nobody changed can be left out', () => {
  const many = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  const { quiet } = weave(many.join('\n'), many.map((l, i) => (i === 19 ? 'other' : l)).join('\n'));
  expect(quiet).toEqual([[1, 16], [25, 41]]);
});
