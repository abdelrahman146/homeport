import { describe, expect, it } from 'vitest';
import { dockFor, placed, readDock } from '../src/web/dock.ts';

const WINDOWS = ['@files', '@notes', '@code', '@terminal', '@computer'];
describe('the dock', () => {
  it('fills itself until somebody chooses', () => {
    expect(dockFor(null, ['a', 'b'], WINDOWS, 20)).toEqual(['a', 'b', ...WINDOWS, '@settings']);
    expect(dockFor(null, ['a', 'b'], WINDOWS, 5)).toEqual(['a', '@files', '@notes', '@code', '@terminal']); // a phone
    expect(dockFor(null, ['a', 'b'], [], 5)).toEqual(['a', 'b', '@settings']);
  });
  it('then shows what was chosen, as far as it is there and fits', () => {
    expect(dockFor(['@settings', 'b', 'gone', '@files'], ['a', 'b'], ['@files'], 20)).toEqual(['@settings', 'b', '@files']);
    expect(dockFor(['@settings', 'b', '@files'], ['b'], ['@files'], 2)).toEqual(['@settings', 'b']);
    expect(dockFor([], ['a'], WINDOWS, 5)).toEqual([]);
  });
  it('takes icons in, out, and to another place', () => {
    expect(placed(null, ['a', '@files'], 'b', 1, 5)).toEqual(['a', 'b', '@files']);
    expect(placed(null, ['a', '@files'], 'a', null, 5)).toEqual(['@files']);
    expect(placed(['a', 'b', 'c'], ['a', 'b', 'c'], 'a', 2, 3)).toEqual(['b', 'c', 'a']);
  });
  it('says when it is full, but still changes the order then', () => { expect(placed(null, ['a', 'b'], 'c', 0, 2)).toBeNull(); expect(placed(null, ['a', 'b'], 'b', 0, 2)).toEqual(['b', 'a']); });
  it('keeps what cannot be shown right now', () => { expect(placed(['a', 'off', 'b'], ['a', 'b'], 'a', null, 5)).toEqual(['b', 'off']); expect(placed(['a', 'off'], ['a'], 'off', null, 5)).toEqual(['a']); });
  it('reads only what makes sense', () => { expect(readDock(null)).toBeNull(); expect(readDock('{')).toBeNull(); expect(readDock('{"a":1}')).toBeNull(); expect(readDock('["a","a",4,"","@apps"]')).toEqual(['a']); expect(readDock('[]')).toEqual([]); });
});
