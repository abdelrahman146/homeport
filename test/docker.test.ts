import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { Run } from '../src/shared/code.ts';
import { type About, type Cleaned, type Heaps, type LogLine, type Look, type Order, type Stock, WASTES, isBad, volumeOf } from '../src/shared/docker.ts';
import type { FromTerminal } from '../src/shared/terminal.ts';
import { FakeDocker, box, picture } from './fake-docker.ts';
import { freePort, freshHome, until } from './helpers.ts';

/** Never the real Docker: this is set before anything that would look for it. */
const home = freshHome();
const fake = new FakeDocker(path.join(home, 'd'));
process.env.HOMEPORT_DOCKER = fake.cli;
const { hashPassword } = await import('../src/server/access.ts');
const { ensureHome, paths } = await import('../src/server/paths.ts');
const { dockerApi, inOrder, linesOf } = await import('../src/server/docker.ts');
const { Refused, plain } = await import('../src/server/engine.ts');
const { leftOfDocker, processesIn } = await import('../src/server/programs.ts');
const { imageNamed, settingsFrom } = await import('../src/server/stock.ts');
const root = path.join(import.meta.dirname, '..');
const MB = 1e6;

let door: 'open' | 'locked' | null = 'open';
const api = dockerApi(() => door);
const get = async <T>(what: string) => { const r = await api.request(`/${what}`); const json = (await r.json()) as T & { error?: string }; if (r.status !== 200) throw new Error(`${r.status} ${json.error}`); return json; };
const post = async <T = object>(json: object) => { const r = await api.request('/do', { method: 'POST', body: JSON.stringify(json) }); const answer = (await r.json()) as T & { error?: string }; if (r.status !== 200) throw new Error(`${r.status} ${answer.error}`); return answer; };
/** A look that is not the one from a moment ago. */
const look = async () => { await new Promise((r) => setTimeout(r, 1050)); return get<Look>('look'); };
const one = (l: Look, name: string) => l.containers.find((c) => c.name === name)!;

const site = http.createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<p>hello'); });
let sitePort = 0;
const compose = path.join(home, 'compose.yaml');
beforeAll(async () => { await new Promise<void>((r) => site.listen(0, '127.0.0.1', r)); sitePort = (site.address() as AddressInfo).port; fs.writeFileSync(compose, 'services: {}\n'); await fake.wake(); });
beforeEach(() => {
  door = 'open'; fake.slow = 0; fake.asked = [];
  const shop = { project: 'shop', file: `${compose},/elsewhere.yaml`, network: 'shop_default' };
  fake.boxes = [
    box('shop-web-1', { ...shop, service: 'web', needs: 'api:service_started:true', port: [sitePort, 80] }), box('shop-api-1', { ...shop, service: 'api', image: 'api:1', needs: 'db:service_healthy:false', cpu: 12.5 }),
    box('shop-db-1', { ...shop, service: 'db', image: 'postgres:18', port: [5433, 5432, '127.0.0.1'], memory: 200 * 2 ** 20, volumes: ['shop_data'], ends: 0 }),
    box('import', { image: 'python:3', state: 'exited', code: 1, size: 5 * MB }), box('old-job', { image: 'python:3', state: 'exited', code: 0, size: 2 * MB, network: 'jobs' }),
  ];
  fake.pictures = [picture('web', ['web:1'], 100 * MB), picture('api', ['api:1'], 50 * MB), picture('pg', ['postgres:18'], 400 * MB), picture('py', ['python:3'], 900 * MB), picture('node', ['node:22', 'node:latest'], 700 * MB), picture('loose', [], 90 * MB)];
  fake.volumes = [{ name: 'shop_data', size: 800 * MB }, { name: 'old_data', size: 300 * MB }];
  fake.networks = [{ id: 'n1', name: 'shop_default', labels: { 'com.docker.compose.project': 'shop' } }, { id: 'n2', name: 'left_default' }, { id: 'n3', name: 'jobs' }];
  fake.cache = [{ size: 30 * MB }, { size: 10 * MB }, { size: 5 * MB, used: true }];
  fake.afar = {};
  fake.keep();
});
afterAll(async () => { site.close(); await fake.quit(); fs.rmSync(home, { recursive: true, force: true }); });

describe('containers', () => {
  it('are listed with their project, their port and how they are', async () => {
    const l = await look();
    expect(l).toMatchObject({ state: 'running', control: true, problem: null });
    expect(l.containers.map((c) => c.name)).toEqual(['import', 'old-job', 'shop-api-1', 'shop-db-1', 'shop-web-1']);
    expect(one(l, 'shop-web-1')).toMatchObject({ project: 'shop', compose, state: 'running', failed: null, ports: [{ here: sitePort, inside: 80, near: false }], memory: 60 * 2 ** 20 });
    expect(one(l, 'shop-db-1')).toMatchObject({ ports: [{ here: 5433, inside: 5432, near: true }], page: null });
    expect(one(l, 'import')).toMatchObject({ project: null, compose: null, state: 'stopped', failed: 1 });
    expect(one(l, 'old-job').failed).toBe(null);
    expect(Math.abs(one(l, 'import').since! - fake.boxes[3]!.since)).toBeLessThan(1000);
  });
  it('say what they use once they were measured twice, and where their page is', async () => {
    await look();
    const l = await look();
    expect(one(l, 'shop-api-1').cpu).toBeCloseTo(12.5, 0);
    expect(one(l, 'shop-web-1').page).toEqual({ port: sitePort, near: false });
  });
  it('that never ran, are paused or stop again and again are told apart', async () => {
    fake.boxes = [box('a', { state: 'created' }), box('b', { state: 'paused' }), box('c', { state: 'restarting', code: 3 })];
    const l = await look();
    expect(l.containers.map((c) => [c.state, c.failed, c.since === null])).toEqual([['stopped', null, true], ['paused', null, false], ['looping', 3, true]].map((x, i) => (i === 2 ? ['looping', 3, false] : x)));
  });
  it('are started, stopped and deleted, one or a whole project, in the order they need each other', async () => {
    await post({ what: 'stop', project: 'shop' });
    const [web, api_, db, job] = fake.boxes.map((b) => b.id);
    expect(fake.asked).toEqual([web, api_, db].map((id) => `POST /containers/${id}/stop`));
    fake.asked = [];
    await post({ what: 'start', project: 'shop' });
    expect(fake.asked).toEqual([db, api_, web].map((id) => `POST /containers/${id}/start`));
    fake.asked = [];
    await post({ what: 'delete', id: job });
    expect(fake.asked).toEqual([`DELETE /containers/${job}`]);
    await post({ what: 'delete', project: 'shop' });
    expect(fake.boxes.map((b) => b.name)).toEqual(['old-job']);
    expect(fake.networks.map((n) => n.name)).toEqual(['left_default', 'jobs']);
    expect(fake.volumes).toHaveLength(2);
  });
  it('that were stopped here did not make a mistake, whatever they say', async () => {
    fake.boxes = [box('grumpy', { ends: 1 })];
    await post({ what: 'stop', id: fake.boxes[0]!.id });
    expect(one(await look(), 'grumpy')).toMatchObject({ state: 'stopped', failed: null });
  });
  it('show that they are on their way', async () => {
    fake.slow = 1600;
    const id = fake.boxes[3]!.id;
    const going = post({ what: 'start', id });
    expect(one(await look(), 'import').state).toBe('starting');
    await expect(post({ what: 'start', id })).rejects.toThrow('409 import is starting already.');
    await going;
    expect(one(await look(), 'import').state).toBe('running');
  });
  it('say in plain words what went wrong', async () => {
    fake.boxes.push(box('second', { state: 'exited', port: [sitePort, 80] }));
    await expect(post({ what: 'start', id: fake.boxes.at(-1)!.id })).rejects.toThrow(`409 Port ${sitePort} is already used by something else on this computer.`);
    await expect(post({ what: 'start', id: 'f'.repeat(64) })).rejects.toThrow('409 It is not there any more.');
    expect(plain(new Refused(500, 'something odd'))).toBe('Something odd.');
    for (const bad of [{}, { what: 'explode', id: 'a' }, { what: 'delete' }, { what: 'delete', id: 'a', project: 'b' }, { what: 'clean' }, { what: 'clean', parts: { everything: [] } }, { what: 'clean', parts: { volumes: 'all' } }]) await expect(post(bad)).rejects.toThrow('400');
    expect(fake.asked.filter((a) => !a.endsWith('/start'))).toEqual([]);
  });
  it('that need each other in a circle are still started', () => {
    const of = (service: string, ...needs: string[]) => ({ service, needs });
    expect(inOrder([of('a', 'b'), of('b', 'a'), of('c')]).map((s) => s.map((x) => x.service))).toEqual([['c'], ['a', 'b']]);
    expect(inOrder([of('a', 'gone', 'a')])).toHaveLength(1);
  });
});

describe('logs', () => {
  const at = Date.UTC(2026, 0, 5, 10);
  it('come from both outputs in the order they were written', async () => {
    fake.boxes = [box('a', { logs: [[at, '\x1b[32mready\x1b[0m'], [at + 5, 'ERROR no such table', 2], [at + 9, 'going on']] })];
    const { lines } = await get<{ lines: LogLine[] }>(`logs?id=${fake.boxes[0]!.id}`);
    expect(lines).toEqual([{ at: '2026-01-05T10:00:00.000000000Z', text: 'ready' }, { at: '2026-01-05T10:00:00.005000000Z', text: 'ERROR no such table', bad: true }, { at: '2026-01-05T10:00:00.009000000Z', text: 'going on' }]);
    const more = await get<{ lines: LogLine[] }>(`logs?id=${fake.boxes[0]!.id}&after=${lines[1]!.at}`);
    expect(more.lines.map((l) => l.text)).toEqual(['going on']);
  });
  it('go back a thousand lines at a time', async () => {
    fake.boxes = [box('a', { tty: true, logs: Array.from({ length: 2500 }, (_, i) => [at + i * 1000, `line ${i}`]) })];
    const { id } = fake.boxes[0]!;
    const last = (await get<{ lines: LogLine[] }>(`logs?id=${id}`)).lines;
    expect([last.length, last[0]!.text, last.at(-1)!.text]).toEqual([1000, 'line 1500', 'line 2499']);
    const before = (await get<{ lines: LogLine[] }>(`logs?id=${id}&before=${last[0]!.at}`)).lines;
    expect([before.length, before.at(-1)!.text]).toEqual([999, 'line 1499']);
  });
  it('are only given for a container and a time', async () => {
    for (const q of ['', '?id=../info', `?id=${'a'.repeat(64)}&after=yesterday`]) await expect(get(`logs${q}`)).rejects.toThrow('400');
  });
  it('keep what is behind a long line and drop half a piece', () => {
    const head = Buffer.from([1, 0, 0, 0, 0, 0, 0, 40]);
    expect(linesOf(Buffer.concat([head, Buffer.from('2026-01-05T10:00:00.000000000Z hello')]))).toEqual([{ at: '2026-01-05T10:00:00.000000000Z', text: 'hello' }]);
    expect(linesOf(Buffer.alloc(0))).toEqual([]);
  });
  it('mark mistakes by their words', () => {
    for (const bad of ['2026 ERROR x', 'TypeError: x is not a function', 'error: it broke', '{"level":"error","msg":"x"}', 'level=fatal msg=x', 'Traceback (most recent call last):']) expect(isBad(bad), bad).toBe(true);
    for (const fine of ['LOG: checkpoint complete', '0 errors found', 'GET /errors 200', 'terror on tour', '{"level":"info"}']) expect(isBad(fine), fine).toBe(false);
  });
});

describe('cleaning up', () => {
  const waste = () => get<Heaps>('waste?new');
  const names = (h: Heaps) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k, v.items.map((i) => i.name)]));
  const all = (h: Heaps, ...parts: (keyof Heaps)[]) => Object.fromEntries(parts.map((p) => [p, h[p].items.map((i) => i.id)]));
  it('finds what nothing uses, and leaves what a container that is off will need again', async () => {
    const h = await waste();
    expect(names(h)).toEqual({ containers: ['import', 'old-job'], leftovers: [expect.any(String)], cache: ['RUN npm ci', 'RUN npm ci'], networks: ['left_default'], images: ['node:22'], volumes: ['old_data'] });
    expect(WASTES.map((w) => h[w].bytes / MB)).toEqual([7, 90, 40, 0, 700, 300]);
  });
  it('deletes the chosen parts and nothing else', async () => {
    const h = await waste();
    expect(await post<Cleaned>({ what: 'clean', parts: all(h, 'containers', 'leftovers', 'cache', 'networks') })).toEqual({ bytes: 137 * MB, kept: [] });
    expect(fake.boxes.map((b) => b.name)).toEqual(['shop-web-1', 'shop-api-1', 'shop-db-1']);
    expect(fake.pictures).toHaveLength(5);
    expect(fake.volumes).toHaveLength(2);
    expect(fake.networks.map((n) => n.name)).toEqual(['shop_default', 'jobs']);
    expect(fake.cache).toHaveLength(1);
    const then = await waste();
    expect(names(then)).toMatchObject({ containers: [], leftovers: [], networks: ['jobs'], images: ['python:3', 'node:22'], volumes: ['old_data'] });
    expect(await post<Cleaned>({ what: 'clean', parts: all(then, 'images', 'volumes') })).toEqual({ bytes: 1900 * MB, kept: [] });
    expect(fake.volumes.map((v) => v.name)).toEqual(['shop_data']);
    expect(fake.pictures).toHaveLength(3);
  });
  it('never takes what came to it after somebody looked, or is used again', async () => {
    const h = await waste();
    fake.boxes.push(box('just-now', { state: 'exited' }));
    fake.boxes[3]!.state = 'running';
    fake.volumes.push({ name: 'new_data', size: MB });
    fake.boxes.push(box('uses-it', { volumes: ['old_data'] }));
    expect(await post<Cleaned>({ what: 'clean', parts: all(h, 'containers', 'volumes') })).toEqual({ bytes: 2 * MB, kept: [] });
    expect(fake.boxes.map((b) => b.name)).toContain('just-now');
    expect(fake.boxes.map((b) => b.name)).toContain('import');
    expect(fake.volumes.map((v) => v.name)).toEqual(['shop_data', 'old_data', 'new_data']);
  });
  it('cannot be talked into deleting what is in use', async () => {
    expect(await post<Cleaned>({ what: 'clean', parts: { volumes: ['shop_data'], containers: [fake.boxes[0]!.id], images: [fake.pictures[0]!.id], networks: ['n1'] } })).toEqual({ bytes: 0, kept: [] });
    expect(fake.asked).toEqual([]);
  });
});

describe('images and volumes', () => {
  const stock = () => get<Stock>('stock');
  const byName = (s: Stock, name: string) => s.images.find((i) => i.name === name)!;
  it('are listed with their size and what uses them', async () => {
    fake.pictures.push(picture('old', [], 5 * MB, { from: 'node' }), picture('far', ['localhost:5000/team/tool:2', 'other:1'], MB));
    await get('waste?new');
    const s = await stock();
    expect(s.images.map((i) => [i.name, i.tag])).toEqual([['api', '1'], ['localhost:5000/team/tool', '2, other:1'], ['node', '22, latest'], ['node', ''], ['postgres', '18'], ['python', '3'], ['web', '1'], ['', '']]);
    expect(byName(s, 'python')).toMatchObject({ bytes: 900 * MB, users: ['import', 'old-job'] });
    expect(byName(s, 'node').users).toEqual([]);
    expect(s.volumes).toEqual([{ name: 'old_data', bytes: 300 * MB, users: [] }, { name: 'shop_data', bytes: 800 * MB, users: ['shop-db-1'] }]);
    fake.volumes = [{ name: 'brand_new', size: 1 }];
    expect((await stock()).volumes).toEqual([{ name: 'brand_new', bytes: null, users: [] }]);
  });
  it('are deleted when nothing uses them, and only then', async () => {
    const s = await stock();
    await post({ what: 'delete-image', id: byName(s, 'node').id });
    await post({ what: 'delete-volume', name: 'old_data' });
    expect(fake.pictures.map((p) => p.tags[0])).toEqual(['web:1', 'api:1', 'postgres:18', 'python:3', undefined]);
    expect(fake.volumes.map((v) => v.name)).toEqual(['shop_data']);
    fake.asked = []; fake.pictures[3]!.tags.push('python:latest');
    await expect(post({ what: 'delete-image', id: byName(s, 'python').id })).rejects.toThrow('409 import, old-job still use it.');
    await expect(post({ what: 'delete-volume', name: 'shop_data' })).rejects.toThrow('409 shop-db-1 still uses it.');
    expect(fake.asked).toEqual([]);
    fake.pictures.push(picture('base', ['base:1'], MB, { under: true }));
    await expect(post({ what: 'delete-image', id: fake.pictures.at(-1)!.id })).rejects.toThrow('409 Other images are built on it. Delete those first.');
    for (const bad of [{ what: 'delete-image', id: '../volumes/shop_data' }, { what: 'delete-image' }, { what: 'delete-volume' }, { what: 'download', name: 7 }]) await expect(post(bad)).rejects.toThrow('400');
  });
});

describe('downloading an image', () => {
  const stock = () => get<Stock>('stock');
  it('takes a name, a command or the address of its page', () => {
    const digest = `ghcr.io/owner/tool@sha256:${'a'.repeat(64)}`;
    for (const [text, name] of [['nginx', 'nginx:latest'], [' redis:8-alpine ', 'redis:8-alpine'], ['docker pull postgres:18', 'postgres:18'], ['https://hub.docker.com/_/node', 'node:latest'], ['hub.docker.com/r/some/thing/tags?page=1', 'some/thing:latest'], ['localhost:5000/web', 'localhost:5000/web:latest'], ['https://ghcr.io/a/b__c:1', 'ghcr.io/a/b__c:1'], [digest, digest]] as const) expect(imageNamed(text), text).toBe(name);
    for (const text of ['', 'two words', 'Nginx', 'nginx:', '../etc', 'a&tag=b', '-x', 'a//b']) expect(() => imageNamed(text), text).toThrow('not the name of an image');
  });
  it('shows how far it is, and the image when it is there', async () => {
    fake.slow = 300; fake.afar = { 'nginx:latest': { layers: [40 * MB, 60 * MB], ports: ['80/tcp'] } };
    await post({ what: 'download', name: 'nginx' });
    await expect(post({ what: 'download', name: 'nginx:latest' })).rejects.toThrow('409 nginx:latest is on its way already.');
    const seen: Stock['downloads'] = [];
    await until(async () => { const [d] = (await stock()).downloads; if (d) seen.push(d); return !d; }, 'the image', 12_000);
    expect(seen.every((d) => d.name === 'nginx:latest' && d.problem === null && (!d.total || d.done <= d.total) && d.part <= 1)).toBe(true);
    expect(seen.map((d) => d.part)).toEqual(seen.map((d) => d.part).toSorted((a, b) => a - b));
    expect(new Set(seen.map((d) => d.step))).toEqual(new Set(['waiting', 'downloading', 'unpacking'].slice(seen[0]!.step === 'waiting' ? 0 : 1)));
    expect(seen.at(-1)).toMatchObject({ done: 100 * MB, total: 100 * MB, part: 1, step: 'unpacking' });
    expect(seen.some((d) => d.done > 0 && d.total === 0)).toBe(true); // the size of the second part is not known yet
    expect(seen.some((d) => d.done > 0 && d.done < d.total)).toBe(true);
    expect((await stock()).images.find((i) => i.name === 'nginx')).toMatchObject({ tag: 'latest', users: [] });
  });
  it('can be stopped, and leaves nothing', async () => {
    fake.slow = 400; fake.afar = { 'big:1': { layers: [900 * MB, 900 * MB] } };
    await post({ what: 'download', name: 'big:1' });
    expect((await stock()).downloads).toHaveLength(1);
    await post({ what: 'forget', name: 'big:1' });
    expect((await stock()).downloads).toEqual([]);
    await until(() => fake.asked.includes('big:1 was given up'), 'Docker to stop as well');
    expect(fake.pictures.some((p) => p.tags.includes('big:1'))).toBe(false);
  });
  it('says at once what cannot work, and later what broke on the way', async () => {
    const no = (error: string, status = 500) => ({ layers: [], error, status });
    fake.afar = { 'a:9': no('failed to resolve reference "docker.io/library/a:9": docker.io/library/a:9: not found', 404), 'b:1': no('no matching manifest for linux/arm64/v8 in the manifest list entries: no match for platform in manifest'), 'c:1': no('toomanyrequests: You have reached your unauthenticated pull rate limit.'), 'd:1': no('Get "https://registry-1.docker.io/v2/": dial tcp: lookup registry-1.docker.io: no such host'), 'e:1': { layers: [MB], error: 'unexpected EOF' } };
    for (const [name, why] of [['nobody/nothing', 'There is no nobody/nothing that everybody can download.'], ['a:9', 'There is no version 9 of a.'], ['b:1', 'There is no b:1 for this kind of computer.'], ['c:1', 'Docker Hub allows no more downloads for now.'], ['d:1', 'cannot be reached']]) await expect(post({ what: 'download', name }), name).rejects.toThrow(why);
    expect((await stock()).downloads).toEqual([]);
    fake.slow = 100;
    await post({ what: 'download', name: 'e:1' });
    await until(async () => (await stock()).downloads[0]?.problem != null, 'the problem');
    expect((await stock()).downloads[0]).toMatchObject({ name: 'e:1', problem: 'Unexpected EOF.' });
    await post({ what: 'forget', name: 'e:1' });
    expect((await stock()).downloads).toEqual([]);
  });
});

describe('running an image', () => {
  const idOf = (tag: string) => fake.pictures.find((p) => p.tags.includes(tag))!.id;
  const order = (image: string, more: Partial<Order> = {}) => ({ what: 'run', image: idOf(image), name: 'new-one', ports: [], near: true, keeps: [], folder: '', to: '', settings: '', always: false, ...more });
  const made = () => fake.boxes.at(-1)!;
  it('starts with answers that would work', async () => {
    fake.pictures.push(picture('db', ['ghcr.io/team/db:2'], MB, { ports: ['5433/tcp', '53/udp', `${sitePort}/tcp`, '7000-7005/tcp'], keeps: ['/data', '/backup'] }), picture('x', ['x:1'], MB));
    fake.boxes.push(box('db'));
    const a = await get<About>(`image?id=${idOf('ghcr.io/team/db:2')}`);
    expect(a).toMatchObject({ name: 'db-2', keeps: ['/backup', '/data'] });
    expect(a.ports.map((p) => [p.inside, p.kind])).toEqual([[53, 'udp'], [5433, 'tcp'], [sitePort, 'tcp']].sort((x, y) => Number(x[0]) - Number(y[0])));
    expect(a.ports.find((p) => p.inside === 53)!.here).toBeGreaterThanOrEqual(8053);
    expect(a.ports.find((p) => p.inside === 5433)!.here).toBeGreaterThan(5433); // the database of the shop has it
    expect(a.ports.find((p) => p.inside === sitePort)!.here).not.toBe(sitePort); // something else answers there
    expect(await get<About>(`image?id=${idOf('x:1')}`)).toEqual({ name: 'x-1', ports: [], keeps: [] });
    expect([volumeOf('db', '/data', ['/data']), volumeOf('db', '/var/lib/x/', ['/a', '/var/lib/x/'])]).toEqual(['db-data', 'db-x']);
    await expect(get('image?id=node')).rejects.toThrow('400');
  });
  it('makes a container with everything that was asked for', async () => {
    const { id } = await post<{ id: string }>(order('node:22', { name: 'site', ports: [{ here: 8123, inside: 80, kind: 'tcp' }, { here: 8053, inside: 53, kind: 'udp' }], keeps: [{ volume: 'site-data', inside: '/data' }], folder: home, to: '/code/', settings: '# mine\nexport A=1\n\nB=two words = fine\n', always: true }));
    expect(made()).toMatchObject({ id, name: 'site', image: 'node:22', state: 'running', volumes: ['site-data'] });
    expect(made().made).toMatchObject({ Env: ['A=1', 'B=two words = fine'], OpenStdin: false, ExposedPorts: { '80/tcp': {}, '53/udp': {} }, HostConfig: { PortBindings: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8123' }], '53/udp': [{ HostIp: '127.0.0.1', HostPort: '8053' }] }, RestartPolicy: { Name: 'unless-stopped' }, Mounts: [{ Type: 'volume', Source: 'site-data', Target: '/data' }, { Type: 'bind', Source: home, Target: '/code' }] } });
    expect(one(await look(), 'site')).toMatchObject({ state: 'running', ports: [{ here: 8123, inside: 80, near: true }] });
  });
  it('lets other devices in only when that is wanted, and keeps one without a port waiting', async () => {
    await post(order('node:22', { ports: [{ here: 8124, inside: 80, kind: 'tcp' }], near: false }));
    expect(made().made!.HostConfig).toMatchObject({ PortBindings: { '80/tcp': [{ HostIp: '', HostPort: '8124' }] }, RestartPolicy: { Name: 'no' } });
    await post(order('python:3', { name: 'waits' }));
    expect(made().made!.OpenStdin).toBe(true);
  });
  it('uses a folder instead of the volume that would be in the same place', async () => {
    await post(order('node:22', { keeps: [{ volume: 'new-data', inside: '/data' }], folder: home, to: '/data' }));
    expect(made().made!.HostConfig.Mounts).toEqual([{ Type: 'bind', Source: home, Target: '/data' }]);
  });
  it('leaves nothing behind when it cannot start, and never touches a volume from before', async () => {
    const before = fake.boxes.length;
    await expect(post(order('node:22', { ports: [{ here: sitePort, inside: 80, kind: 'tcp' }], keeps: [{ volume: 'fresh', inside: '/a' }, { volume: 'old_data', inside: '/b' }] }))).rejects.toThrow(`409 Port ${sitePort} is already used`);
    expect(fake.boxes).toHaveLength(before);
    expect(fake.volumes.map((v) => v.name)).toEqual(['shop_data', 'old_data']);
    expect(fake.asked).not.toContain('DELETE /volumes/old_data');
  });
  it('says in plain words what does not fit', async () => {
    const ports = [{ here: 8000, inside: 80, kind: 'tcp' as const }];
    for (const [more, why] of [
      [{ name: 'a b' }, 'The name can only have'], [{ name: 'import' }, 'There is already a container called import.'], [{ folder: 'here', to: '/x' }, 'Write the whole way'], [{ folder: home }, 'Say where it finds the folder'], [{ to: '/x' }, 'Say which folder'], [{ folder: `${home}/nowhere`, to: '/x' }, `There is no folder ${home}/nowhere on this computer.`],
      [{ keeps: [{ volume: '/etc', inside: '/x' }] }, '“/etc” cannot be the name of a volume.'], [{ settings: 'A=1\nB' }, 'Line 2 of the settings is not NAME=value.'], [{ ports: [...ports, { here: 8000, inside: 81, kind: 'tcp' as const }] }, 'Port 8000 is there twice.'],
    ] as [Partial<Order>, string][]) await expect(post(order('node:22', more)), why).rejects.toThrow(`409 ${why}`);
    for (const more of [{ image: 'node:22' }, { ports: [{ here: 0, inside: 80, kind: 'tcp' }] }, { ports: [{ here: 80, inside: 80, kind: 'x' }] }, { near: 'yes' }, { keeps: 'all' }, { settings: undefined }]) await expect(post({ ...order('node:22'), ...more })).rejects.toThrow('400');
    expect(fake.asked.filter((a) => a !== 'POST /containers/create')).toEqual([]);
    expect(settingsFrom('')).toEqual([]);
  });
});

describe('Docker itself', () => {
  it('is stopped and started again, and says what it is doing', async () => {
    fake.slow = 1300;
    await post({ what: 'stop-docker' });
    expect(await get('state')).toEqual({ state: 'stopping', control: true, problem: null });
    await expect(post({ what: 'start-docker' })).rejects.toThrow('409 Docker is stopping already.');
    await until(async () => (await get<Look>('state')).state === 'stopped', 'Docker to stop');
    expect((await look()).containers).toEqual([]);
    await expect(get('waste?new')).rejects.toThrow('409');
    await post({ what: 'start-docker' });
    expect((await get<Look>('state')).state).toBe('starting');
    await until(async () => (await get<Look>('state')).state === 'running', 'Docker to start');
    await until(() => fake.asked.length === 2, 'both');
    expect(fake.asked).toEqual(['desktop stop', 'desktop start']);
  });
  it('says at once that it is off, however long Docker Desktop thinks about it', async () => {
    await fake.sleep();
    fake.says('starting', 1500); // somebody else starts it
    const before = Date.now();
    expect((await get<Look>('state')).state).toBe('stopped');
    expect(Date.now() - before).toBeLessThan(1400);
    await until(async () => (await get<Look>('state')).state === 'starting', 'Docker Desktop to answer');
    fake.says('stopped');
    await until(async () => (await get<Look>('state')).state === 'stopped', 'it to give up');
    await fake.wake();
    expect((await get<Look>('state')).state).toBe('running');
  });
  it('says why it did not start, and forgets that once it runs', async () => {
    await fake.sleep();
    fake.problem = 'No room left.';
    await post({ what: 'start-docker' });
    await until(async () => (await get<Look>('state')).problem !== null, 'the problem');
    expect(await get('state')).toEqual({ state: 'stopped', control: true, problem: 'Docker did not start. No room left.' });
    fake.problem = null;
    await fake.wake();
    expect(await get('state')).toMatchObject({ state: 'running', problem: null });
  });
  it('says so when Docker Desktop claims to run and does not', async () => {
    await fake.sleep();
    fake.idle = true;
    await post({ what: 'start-docker' });
    expect((await get<Look>('state')).state).toBe('starting');
    await until(async () => (await get<Look>('state')).problem !== null, 'the problem', 14_000);
    expect(await get('state')).toMatchObject({ state: 'stopped', problem: 'Docker did not start. It says that it runs, but does not answer. Have a look at Docker Desktop on the computer.' });
    fake.idle = false;
    await fake.wake();
  }, 20_000);
  it('only closes a window of Docker Desktop that nothing is behind any more', () => {
    const window = { pid: 7, name: 'Docker Desktop', id: 'com.electron.dockerdesktop', policy: 0, place: '/Applications/Docker.app/Contents/MacOS/Docker Desktop.app' };
    const other = { ...window, pid: 9, id: 'org.example.notes' };
    const from = (...files: string[]) => processesIn(files.map((file, i) => `${7 + i} 1 501 0.0 Mon Dec 28 10:00:0${i} 2026 ${file}`).join('\n'));
    expect(leftOfDocker([window, other], from('/Applications/Docker.app/x', '/bin/sh', '/bin/sh'))).toEqual([7]);
    expect(leftOfDocker([window], from('/Applications/Docker.app/x', '/Applications/Docker.app/Contents/MacOS/com.docker.backend'))).toEqual([]);
    expect(leftOfDocker([window], new Map())).toEqual([]); // when nothing is known, nothing is closed
  });
  it('is only there for who may come in', async () => {
    door = 'locked';
    await expect(get('look')).rejects.toThrow('401');
    await expect(post({ what: 'stop-docker' })).rejects.toThrow('401');
    door = null;
    await expect(get('look')).rejects.toThrow('404');
    expect(fake.asked).toEqual([]);
  });
});

/** The whole of Homeport, with real terminals around a docker that only pretends. */
describe('a shell inside of a container', () => {
  let port = 0; let main: ChildProcess; let cookie = ''; let password = '';
  const write = (docker: boolean) => fs.writeFileSync(paths.config, `port: ${port}\ntailscale: false\ndocker: ${docker}\nadmin: { username: me, password: ${password} }\n`);
  const call = (what: string, headers = {}) => fetch(`http://127.0.0.1:${port}/api/${what}`, { headers: { cookie, connection: 'close', ...headers } });
  class Page {
    text = ''; runs: Run[] = []; on = ''; failed = ''; closed = false; readonly socket: WebSocket;
    constructor(headers = {}) {
      this.socket = new WebSocket(`ws://127.0.0.1:${port}/api/docker/shells`, { headers: { origin: `http://127.0.0.1:${port}`, cookie, ...headers } });
      this.socket.on('message', (data) => { const m = JSON.parse(String(data)) as FromTerminal; if (m.is === 'runs') this.runs = m.runs; if (m.is === 'screen') { this.on = m.id; this.text = m.text; } if (m.is === 'text') this.text += m.text; if (m.is === 'failed') this.failed = m.why; });
      this.socket.on('close', () => { this.closed = true; });
    }
    do(m: object) { this.socket.send(JSON.stringify(m)); }
    into(id: string, command = 'whatever') { this.do({ do: 'run', folder: '/', task: id, command, cols: 80, rows: 24 }); }
    sees = (what: string) => until(() => this.text.includes(what), `${what} in ${JSON.stringify(this.text.slice(-300))}`, 12_000);
    static async open(headers = {}) { const p = new Page(headers); await new Promise((resolve, reject) => { p.socket.once('open', resolve).once('error', reject); }); return p; }
  }
  const refused = (headers = {}) => Page.open(headers).then(() => 'open', (e: Error) => Number(/\d{3}/.exec(e.message)?.[0]));
  beforeAll(async () => {
    ensureHome();
    fs.writeFileSync(path.join(home, '.zshrc'), '');
    port = await freePort(); password = await hashPassword('docker docker'); write(true);
    main = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src/server/main.ts')], { cwd: root, env: { ...process.env, HOMEPORT_HOME: home, HOME: home }, stdio: 'inherit' });
    await until(async () => (await call('view').catch(() => null))?.status === 200, 'Homeport', 15_000);
    cookie = (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { connection: 'close' }, body: JSON.stringify({ username: 'me', password: 'docker docker' }) })).headers.get('set-cookie')!.split(';')[0]!;
  }, 30_000);
  afterAll(async () => { const over = new Promise((r) => main.once('exit', r)); write(false); await until(() => !fs.existsSync(path.join(paths.run, 'docker-1.sock')), 'the shells to end'); main.kill('SIGTERM'); await over; });

  it('is only for the admin, and only from this page', async () => {
    expect(await (await call('view')).json()).toMatchObject({ docker: 'open' });
    expect(await (await call('view', { cookie: '' })).json()).toMatchObject({ docker: 'locked' });
    expect(await refused({ cookie: '' })).toBe(401);
    expect(await refused({ origin: 'https://elsewhere.example' })).toBe(403);
  });
  it('runs in the container, whatever command the page names, and is still there later', async () => {
    const p = await Page.open();
    p.into(fake.boxes[0]!.id, `touch '${home}/broken-out'`);
    await p.sees('root@shop-web-1:/app# ');
    p.do({ do: 'type', text: 'echo in$((40+2))\r' });
    await p.sees('in42');
    p.socket.close();
    const later = await Page.open();
    await until(() => later.runs.length === 1, 'the shell from before');
    later.do({ do: 'show', id: later.runs[0]!.id, cols: 80, rows: 24 });
    await later.sees('in42');
    later.do({ do: 'type', text: 'exit\r' });
    await until(() => later.runs[0]!.ended !== null, 'its end');
    expect(fs.existsSync(path.join(home, 'broken-out'))).toBe(false);
  }, 30_000);
  it('opens nothing else', async () => {
    const p = await Page.open();
    p.into('$(touch broken-out)');
    await until(() => p.failed !== '', 'a no');
    expect(p.failed).toBe('This is not a container.');
    p.do({ do: 'new', cols: 80, rows: 24 });
    p.into(fake.boxes[1]!.id);
    await p.sees('root@shop-api-1');
    expect(p.runs.filter((r) => !r.ended)).toHaveLength(1);
  }, 30_000);
});
