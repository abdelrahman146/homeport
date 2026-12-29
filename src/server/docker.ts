import { type Context, Hono } from 'hono';
import { COLOURS } from '../shared/code.ts';
import { type Cleaned, type Heaps, type LogLine, type Order, WASTES, type Waste, isBad } from '../shared/docker.ts';
import { LABEL, changed, doing, isOff, labelOf, look, order, stopped } from './containers.ts';
import { type Listed, Refused, ask, drop, engine, everything, get, nameOf, outputsOf, plain, power, usesImage } from './engine.ts';
import { factsOf, hidden } from './facts.ts';
import { give, look as lookInside, ofQuery } from './inside.ts';
import { log } from './log.ts';
import { about, download, dropImage, forget, removeImage, removeVolume, run, stock, weighed } from './stock.ts';
import { usage, watchAgain } from './watch.ts';

// ---------- starting, stopping, deleting
/** Who needs whom, as Compose wrote it down: those that nobody waits for come first. */
export function inOrder<T extends { service: string | null; needs: string[] }>(all: T[]): T[][] {
  const steps: T[][] = []; let left = all;
  while (left.length) {
    const ready = left.filter((c) => !c.needs.some((n) => left.some((x) => x !== c && x.service === n)));
    const step = ready.length ? ready : left; // a circle
    steps.push(step);
    left = left.filter((c) => !step.includes(c));
  }
  return steps;
}
const touched = () => { changed(); watchAgain(); };
const post = (id: string, what: string) => ask(`/containers/${id}/${what}`, { method: 'POST', timeout: 10 * 60_000 });
async function during(c: Listed, what: 'starting' | 'stopping', work: () => Promise<unknown>) {
  if (doing.has(c.Id)) throw new Error(`${nameOf(c)} is ${doing.get(c.Id)} already.`);
  doing.set(c.Id, what); touched();
  try { await work(); } finally { doing.delete(c.Id); touched(); }
}
const start = (c: Listed) => during(c, 'starting', async () => { await post(c.Id, c.State === 'paused' ? 'unpause' : 'start'); stopped.delete(c.Id); });
const stop = (c: Listed) => during(c, 'stopping', async () => { stopped.add(c.Id); try { await post(c.Id, 'stop'); } catch (error) { stopped.delete(c.Id); throw error; } });
async function remove(c: Listed) { if (!isOff(c)) await stop(c); await drop(`/containers/${c.Id}`); }

type What = 'start' | 'stop' | 'restart' | 'delete';
async function act(what: What, which: { id?: unknown; project?: unknown }) {
  const its = (await everything()).filter((c) => (typeof which.project === 'string' ? labelOf(c, 'project') === which.project : c.Id === which.id));
  if (!its.length) throw new Error('It is not there any more.');
  log.info('docker.do', { what, names: its.map(nameOf) });
  const wanted = its.filter((c) => (what === 'delete' ? true : what === 'start' ? (isOff(c) || c.State === 'paused') && (its.length === 1 || labelOf(c, 'oneoff') !== 'True') : !isOff(c)));
  const steps = inOrder(wanted.map((c) => ({ c, service: labelOf(c, 'service'), needs: (labelOf(c, 'depends_on') ?? '').split(',').map((d) => d.split(':')[0]!).filter(Boolean) })));
  if (what === 'stop' || what === 'delete') steps.reverse();
  const each = { start, stop, delete: remove, restart: (c: Listed) => during(c, 'starting', () => post(c.Id, 'restart')) }[what];
  const wrong: string[] = [];
  for (const step of steps) for (const [i, r] of (await Promise.allSettled(step.map(({ c }) => each(c)))).entries()) if (r.status === 'rejected') wrong.push(its.length > 1 ? `${nameOf(step[i]!.c)}: ${plain(r.reason)}` : plain(r.reason));
  if (what === 'delete' && typeof which.project === 'string' && !wrong.length) for (const n of (await networks()).filter((n) => n.Labels?.[`${LABEL}project`] === which.project)) await drop(`/networks/${n.Id}`).catch(() => {}); // as "compose down" does
  touched(); heaps = null;
  if (wrong.length) throw new Error(wrong.join(' '));
}

// ---------- cleaning up
interface Network { Id: string; Name: string; Labels: Record<string, string> | null; Ingress?: boolean }
interface Room { Images: { Id: string; RepoTags: string[] | null; RepoDigests: string[] | null; Size: number; SharedSize: number }[] | null; Containers: { Id: string; SizeRw?: number }[] | null; Volumes: { Name: string; UsageData?: { Size: number; RefCount: number } | null }[] | null; BuildCache: { ID: string; Description?: string; Size: number; InUse: boolean; Shared: boolean }[] | null }
const networks = () => get<Network[]>('/networks');
/** Everything that nothing uses. What belongs to a container that is off counts as used: it will need it again. */
async function find(): Promise<Heaps> {
  const [all, room, nets, loose] = await Promise.all([everything(), get<Room>('/system/df', { timeout: 5 * 60_000 }), networks(), get<{ Id: string }[]>(`/images/json?filters=${encodeURIComponent('{"dangling":["true"]}')}`)]);
  weighed(room.Volumes);
  const heap = (all: { id: string; name: string; bytes: number }[]) => { const items = all.map((i) => ({ ...i, bytes: Math.max(0, i.bytes) })).sort((a, b) => b.bytes - a.bytes || order.compare(a.name, b.name)); return { bytes: items.reduce((n, i) => n + i.bytes, 0), items }; }; // -1 is how Docker says that it does not know
  const spare = (room.Images ?? []).filter((i) => !all.some((c) => usesImage(c, i))).map((i) => ({ id: i.Id, name: i.RepoTags?.[0] ?? i.RepoDigests?.[0]?.split('@')[0] ?? i.Id.slice(7, 19), bytes: i.Size - Math.max(0, i.SharedSize) }));
  const isLoose = ({ id }: { id: string }) => loose.some((l) => l.Id === id);
  const nets_ = new Set(all.flatMap((c) => Object.entries(c.NetworkSettings?.Networks ?? {}).flatMap(([name, n]) => [name, n.NetworkID])));
  const mounted = new Set(all.flatMap((c) => c.Mounts?.flatMap((m) => m.Name ?? []) ?? []));
  return {
    containers: heap(all.filter((c) => isOff(c) && !doing.has(c.Id)).map((c) => ({ id: c.Id, name: nameOf(c), bytes: room.Containers?.find((x) => x.Id === c.Id)?.SizeRw ?? 0 }))),
    leftovers: heap(spare.filter(isLoose)),
    cache: heap((room.BuildCache ?? []).filter((b) => !b.InUse).map((b) => ({ id: b.ID, name: b.Description ?? b.ID, bytes: b.Shared ? 0 : b.Size }))),
    networks: heap(nets.filter((n) => !['bridge', 'host', 'none', 'docker_gwbridge'].includes(n.Name) && !n.Ingress && !nets_.has(n.Id) && !nets_.has(n.Name)).map((n) => ({ id: n.Id, name: n.Name, bytes: 0 }))),
    images: heap(spare.filter((i) => !isLoose(i))),
    volumes: heap((room.Volumes ?? []).filter((v) => v.UsageData?.RefCount === 0 && !mounted.has(v.Name)).map((v) => ({ id: v.Name, name: v.Name, bytes: v.UsageData!.Size }))),
  };
}
let heaps: { at: number; it: Promise<Heaps> } | null = null;
const waste = (oldest: number) => { if (!heaps || Date.now() - heaps.at >= oldest) { const mine = { at: Date.now(), it: find() }; mine.it.catch(() => { if (heaps === mine) heaps = null; }); heaps = mine; } return heaps.it; };

const DROPS: Record<Exclude<Waste, 'cache'>, (id: string) => Promise<unknown>> = { containers: (id) => drop(`/containers/${id}`), leftovers: dropImage, images: dropImage, networks: (id) => drop(`/networks/${id}`), volumes: (id) => drop(`/volumes/${encodeURIComponent(id)}`) };
/** Deletes one by one what somebody saw and agreed to, as far as nothing uses it. Docker's own prune would also take what came to it since. */
async function clean(parts: Partial<Record<Waste, string[]>>): Promise<Cleaned> {
  const now = await waste(0);
  const cleaned: Cleaned = { bytes: 0, kept: [] };
  for (const part of WASTES) {
    const wanted = parts[part];
    if (!wanted) continue;
    if (part === 'cache') { if (now.cache.items.length) cleaned.bytes += (JSON.parse(String(await ask('/build/prune?all=true', { method: 'POST', timeout: 10 * 60_000 }))) as { SpaceReclaimed?: number }).SpaceReclaimed ?? 0; continue; }
    for (const { id, name, bytes } of now[part].items.filter((i) => wanted.includes(i.id))) {
      try { await DROPS[part](id); cleaned.bytes += bytes; } catch (error) { if (error instanceof Refused && error.status === 404) continue; cleaned.kept.push(name); log.warn('docker.kept', { part, name, error }); }
    }
  }
  log.info('docker.cleaned', { parts: Object.keys(parts), ...cleaned });
  heaps = null; touched();
  return cleaned;
}

// ---------- logs
export function linesOf(all: Buffer): LogLine[] {
  const streams = (outputsOf(all) ?? [all]).map(String);
  const lines: LogLine[] = [];
  for (const text of streams) for (const line of text.split('\n')) {
    const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) ?(.*)$/s.exec(line);
    if (!m) continue;
    const said = m[2]!.replace(COLOURS, '').replace(/\r$/, '').replace(/^.*\r/s, '').slice(0, 4000);
    lines.push({ at: m[1]!, text: said, ...(isBad(said) && { bad: true as const }) });
  }
  return lines.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?Z$/;
/** Docker wants seconds since 1970, with everything behind the point. */
const seconds = (at: string) => `${Math.floor(Date.parse(at) / 1000)}.${(/\.(\d+)Z$/.exec(at)?.[1] ?? '0').padEnd(9, '0')}`;
async function logs(id: string, after?: string, before?: string) {
  const all = linesOf(await ask(`/containers/${id}/logs?stdout=1&stderr=1&timestamps=1&tail=1000${after ? `&since=${seconds(after)}` : ''}${before ? `&until=${seconds(before)}` : ''}`, { most: 16e6 }));
  return all.filter((l) => (!after || l.at > after) && (!before || l.at < before));
}

const CONTAINER = /^[a-f0-9]{64}$/;
const IMAGE = /^sha256:[a-f0-9]{64}$/;
/** What the page sent, when all of it has the right form. */
function ordered(x: Record<string, unknown>): Order | null {
  const port = (n: unknown) => Number.isInteger(n) && (n as number) > 0 && (n as number) < 65_536;
  const list = (all: unknown, fits: (one: Record<string, unknown>) => boolean) => Array.isArray(all) && all.length <= 100 && all.every((one) => one && typeof one === 'object' && fits(one));
  const fine = ['image', 'name', 'folder', 'to', 'settings'].every((k) => typeof x[k] === 'string') && IMAGE.test(x.image as string) && typeof x.near === 'boolean' && typeof x.always === 'boolean'
    && list(x.ports, (p) => port(p.here) && port(p.inside) && (p.kind === 'tcp' || p.kind === 'udp')) && list(x.keeps, (k) => typeof k.volume === 'string' && typeof k.inside === 'string');
  return fine ? (x as unknown as Order) : null;
}

/** Everything about Docker. `door` says whether somebody may come in. */
export function dockerApi(door: (c: Context) => 'open' | 'locked' | null) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    const may = door(c);
    if (may !== 'open') return c.json({ error: may ? 'Sign in first.' : 'Not found.' }, may ? 401 : 404);
    c.header('Cache-Control', 'no-store');
    await next();
  });
  const trying = async (c: Context, work: () => Promise<object | void>) => { try { return c.json((await work()) ?? { ok: true }); } catch (error) { return c.json({ error: plain(error) }, 409); } };

  app.get('/look', (c) => trying(c, look));
  app.get('/state', (c) => trying(c, engine));
  app.get('/waste', (c) => trying(c, () => waste(c.req.query('new') === undefined ? 20_000 : 0)));
  app.get('/stock', (c) => trying(c, stock));
  app.get('/image', (c) => { const id = c.req.query('id') ?? ''; return IMAGE.test(id) ? trying(c, () => about(id)) : c.json({ error: 'Say which image.' }, 400); });
  app.get('/logs', (c) => {
    const { id = '', after, before } = c.req.query();
    if (!/^[a-f0-9]{12,64}$/.test(id) || [after, before].some((t) => t !== undefined && !TIME.test(t))) return c.json({ error: 'Say which container.' }, 400);
    return trying(c, async () => ({ lines: await logs(id, after, before) }));
  });
  const one = (work: (id: string, c: Context) => Promise<object>) => (c: Context) => { const id = c.req.query('id') ?? ''; return CONTAINER.test(id) ? trying(c, () => work(id, c)) : c.json({ error: 'Say which container.' }, 400); };
  app.get('/facts', one(factsOf));
  app.get('/hidden', one((id, c) => hidden(id, c.req.query('name') ?? null)));
  app.get('/usage', one(usage));
  const within = (c: Context, work: (of: NonNullable<ReturnType<typeof ofQuery>>, at: string) => Promise<Response>) => { const of = ofQuery(c); return of ? work(of, c.req.query('path') ?? '/').catch((error: unknown) => c.json({ error: plain(error) }, 409)) : c.json({ error: 'Say which container or volume.' }, 400); };
  app.get('/inside', (c) => within(c, async (of, at) => c.json(await lookInside(of, at, c.req.query('is') === 'file'))));
  /** With `look` it only says whether it can be had, because a browser does not say why a download failed. */
  app.get('/file', (c) => within(c, (of, at) => give(of, at, c.req.query('look') ? 'ask' : c.req.query('show') ? 'show' : 'save')));
  app.post('/do', async (c) => {
    const all = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const { what, id, project, parts, name } = all;
    if (what === 'start-docker' || what === 'stop-docker' || what === 'restart-docker') return trying(c, async () => { touched(); await power(what.slice(0, -7) as 'start' | 'stop' | 'restart'); });
    if (what === 'clean') {
      const asked = Object.entries((parts ?? {}) as Record<string, unknown>);
      if (!asked.length || !asked.every(([part, ids]) => (WASTES as readonly string[]).includes(part) && Array.isArray(ids) && ids.every((i) => typeof i === 'string'))) return c.json({ error: 'Say what to clean up.' }, 400);
      return trying(c, () => clean(parts as Partial<Record<Waste, string[]>>));
    }
    const changing = (work: () => Promise<object | void>) => trying(c, async () => { try { return await work(); } finally { touched(); heaps = null; } });
    if (what === 'run') { const order = ordered(all); return order ? changing(() => run(order)) : c.json({ error: 'Say what to run.' }, 400); }
    if (what === 'delete-image') return typeof id === 'string' && IMAGE.test(id) ? changing(() => removeImage(id)) : c.json({ error: 'Say which image.' }, 400);
    if (what === 'download' || what === 'forget' || what === 'delete-volume') return typeof name === 'string' && name ? changing(async () => ({ download, forget, 'delete-volume': removeVolume })[what](name)) : c.json({ error: 'Say which one.' }, 400);
    if (!['start', 'stop', 'restart', 'delete'].includes(what as string) || (typeof id === 'string') === (typeof project === 'string')) return c.json({ error: 'Say what to do, and with which container.' }, 400);
    return trying(c, () => act(what as What, { id, project }));
  });
  return app;
}
