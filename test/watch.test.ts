import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Usage } from '../src/shared/docker.ts';
import { FakeDocker, box } from './fake-docker.ts';
import { freshHome } from './helpers.ts';

/** Never the real Docker: this is set before anything that would look for it. */
const home = freshHome();
const fake = new FakeDocker(path.join(home, 'd'));
process.env.HOMEPORT_DOCKER = fake.cli;
const { ensureHome, paths } = await import('../src/server/paths.ts');
const { Crashes, closeDocker, inShort, tick, usage, watchDocker } = await import('../src/server/watch.ts');
type Seen = Parameters<InstanceType<typeof Crashes>['next']>[0][number];

const one = (id: string, more: Partial<Seen> = {}): Seen => ({ id, name: id, looping: false, failed: null, full: false, since: 1, again: 0, ...more });
const HOUR = 3600_000;

describe('what is worth a message', () => {
  const titles = (c: InstanceType<typeof Crashes>, all: Seen[], at = 0) => c.next(all, at).map((n) => n.notice.title);
  it('is a container that stopped with a mistake, once each time', () => {
    const c = new Crashes();
    expect(titles(c, [one('old', { failed: 1 }), one('api')])).toEqual([]);
    expect(c.next([one('old', { failed: 1 }), one('api', { failed: 3, since: 2 })], 0)[0]!.notice).toEqual({ title: 'api stopped with a mistake', text: 'It ended with code 3. Its logs may say why.' });
    expect(titles(c, [one('api', { failed: 3, since: 2 })])).toEqual([]);
    expect(titles(c, [one('api', { failed: 3, since: 5 })])).toEqual(['api stopped with a mistake']);
    expect(c.next([one('api', { failed: 137, full: true, since: 6 })], 0)[0]!.notice.text).toBe('It needed more memory than it may have.');
  });
  it('is not one that ended well, was just made, or stopped while Docker was off', () => {
    const c = new Crashes(); c.next([one('a')], 0);
    expect(titles(c, [one('a', { since: 2 }), one('new', { failed: 1 })])).toEqual([]);
    c.forget(); expect(titles(c, [one('a', { failed: 255, since: 3 })])).toEqual([]);
  });
  it('is one that stops again and again, but not every time', () => {
    const c = new Crashes(); c.next([one('a')], 0);
    const all = [1, 2, 3, 4, 9].map((again, i) => titles(c, [one('a', { again, looping: i % 2 === 0, failed: 1 })], i * 60_000));
    expect(all).toEqual([['a stopped by itself'], [], ['a keeps stopping'], [], []]);
    expect(titles(c, [one('a', { again: 10 })], 7 * HOUR)).toEqual(['a keeps stopping']);
    // Started by hand, it counts from the beginning.
    expect(titles(c, [one('a')], 8 * HOUR)).toEqual([]);
  });
});

describe('watching', () => {
  const told: string[] = [];
  beforeAll(async () => { ensureHome(); fake.boxes = [box('api', { cpu: 80, memory: 2 ** 30 }), box('db', { cpu: 16, memory: 2 ** 30 }), box('job', { state: 'exited' })]; await fake.wake(); watchDocker((n) => told.push(n.title)); await tick(); });
  afterAll(async () => { closeDocker(); await fake.quit(); fs.rmSync(home, { recursive: true, force: true }); });

  it('knows what each of them used, also after a restart of Homeport', async () => {
    await tick(); await tick();
    const { id } = fake.boxes[0]!;
    const u: Usage = await usage(id);
    expect(u.cpu).toBeCloseTo(80, 0); expect(u.memory).toBe(2 ** 30);
    expect(u.hour.cpu).toHaveLength(60); expect(u.hour.cpu.at(-1)).toBeCloseTo(80, 0); expect(u.day.memory.at(-1)).toBeCloseTo(2 ** 30, -3); expect(u.hour.cpu[0]).toBe(null);
    closeDocker(); expect(fs.statSync(paths.containers).mode & 0o077).toBe(0);
    watchDocker((n) => told.push(n.title)); await tick();
    expect((await usage(id)).hour.cpu.at(-1)).toBeCloseTo(80, 0);
    await expect(usage('f'.repeat(64))).rejects.toThrow('not there any more');
  });
  it('says it in short for the desktop', async () => {
    await tick();
    expect(await inShort()).toMatchObject({ mood: { fine: true, title: '2 containers running' }, meters: [{ name: 'Processor', says: '12%' }, { name: 'Memory', part: 0.25, says: '2.0 GB' }] });
  });
  it('tells about one that stopped by itself, and not about one that somebody stopped', async () => {
    Object.assign(fake.boxes[1]!, { state: 'exited', code: 1, since: Date.now(), told: 15 }); await tick(); expect(told).toEqual([]);
    Object.assign(fake.boxes[0]!, { state: 'exited', code: 1, since: Date.now(), told: 1 }); await tick(); expect(told).toEqual(['api stopped with a mistake']);
    await tick(); expect(told).toHaveLength(1);
    expect((await inShort()).mood).toMatchObject({ fine: false, title: '2 containers stopped with a mistake', more: 'Nothing else is running.' });
  });
  it('says one sentence when many stop at once, and nothing when Docker itself ends', async () => {
    told.length = 0; fake.boxes = ['a', 'b', 'c'].map((n) => box(n)); await tick(); await tick();
    for (const b of fake.boxes) Object.assign(b, { state: 'exited', code: 2, since: Date.now() });
    await tick(); expect(told).toEqual(['3 containers stopped']);
    told.length = 0; fake.boxes = [box('x')]; await tick(); await tick();
    Object.assign(fake.boxes[0]!, { state: 'exited', code: 2, since: Date.now() });
    const looking = tick(); await new Promise((r) => setTimeout(r, 700)); await fake.sleep(); await looking; expect(told).toEqual([]);
    await tick(); expect(await inShort()).toMatchObject({ mood: { title: 'Docker is off' }, meters: [] });
  });
});
