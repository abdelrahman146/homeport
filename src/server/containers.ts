import fs from 'node:fs';
import type { Container, Look } from '../shared/docker.ts';
import { type Listed, engine, everything, get, nameOf } from './engine.ts';

/** What Docker says about its containers. */
interface Inspected { RestartCount?: number; State: { ExitCode: number; OOMKilled: boolean; Error: string; StartedAt: string; FinishedAt: string } }
interface Stats { cpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage?: number; online_cpus?: number }; memory_stats: { usage?: number; stats?: Record<string, number> } }
export const LABEL = 'com.docker.compose.';
export const labelOf = (c: Listed, name: string) => c.Labels?.[LABEL + name] ?? null;
export const isOff = (c: Listed) => ['exited', 'dead', 'created'].includes(c.State);

/** What is happening to a container right now, because somebody asked for it here. */
export const doing = new Map<string, 'starting' | 'stopping'>();
/** Those that were stopped here. Whatever code they ended with, it was no mistake. */
export const stopped = new Set<string>();
/** The codes of a program that was told to stop: Control C, killed, asked to end. */
const TOLD = [130, 137, 143];

/** Everything that only changes together with the status, such as "Up 3 minutes". */
const inspected = new Map<string, { status: string; it: Promise<Inspected | null> }>();
export function closer(c: Listed) {
  const status = `${c.State} ${c.Status}`;
  const had = inspected.get(c.Id);
  if (had?.status === status) return had.it;
  const it = get<Inspected>(`/containers/${c.Id}/json`).catch(() => { inspected.delete(c.Id); return null; });
  inspected.set(c.Id, { status, it });
  return it;
}
/** The code it stopped with, when that was a mistake and nobody stopped it. */
export function mistake(c: Listed, more: Inspected | null) {
  const code = more?.State.ExitCode ?? 0;
  return c.State === 'restarting' ? code : isOff(c) && !stopped.has(c.Id) && (more?.State.OOMKilled || (code !== 0 && !TOLD.includes(code))) ? code : null;
}
export const time = (text: string | undefined) => { const at = Date.parse(text ?? ''); return at > 0 ? at : null; };

/** What was measured before. Whoever measures keeps their own, so that nobody shortens the time of somebody else. */
export type Work = Map<string, { own: number; all: number }>;
const work: Work = new Map();
export async function used(id: string, work: Work): Promise<{ cpu: number | null; memory: number }> {
  const s = await get<Stats>(`/containers/${id}/stats?stream=false&one-shot=true`, { timeout: 8000 }).catch(() => null);
  if (!s?.cpu_stats.system_cpu_usage) return { cpu: null, memory: 0 };
  const now = { own: s.cpu_stats.cpu_usage.total_usage, all: s.cpu_stats.system_cpu_usage };
  const before = work.get(id);
  work.set(id, now);
  const { usage = 0, stats } = s.memory_stats;
  return { cpu: before && now.all > before.all && now.own >= before.own ? ((now.own - before.own) / (now.all - before.all)) * (s.cpu_stats.online_cpus ?? 1) * 100 : null, memory: Math.max(0, usage - (stats?.inactive_file ?? stats?.total_inactive_file ?? 0)) }; // files it could let go of do not count
}

/** Databases and the like. They would only write a complaint into their log. */
const NO_PAGE = new Set([21, 22, 25, 53, 465, 587, 1433, 1521, 1883, 2181, 3306, 4222, 5432, 5672, 6379, 6432, 9042, 9092, 11211, 27017, 27018]);
const pages = new Map<string, Promise<boolean>>();
/** Asked once each time a container starts, and again while nothing answers yet. */
function isPage(key: string, port: number) {
  let answer = pages.get(key);
  if (!answer) {
    answer = fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2500), redirect: 'manual' }).then((r) => { void r.body?.cancel(); return (r.status >= 300 && r.status < 400) || r.status === 401 || !!r.headers.get('content-type')?.includes('html'); });
    answer.catch(() => setTimeout(() => pages.delete(key), 5000).unref());
    pages.set(key, answer);
  }
  return Promise.race([answer.catch(() => false), new Promise<false>((r) => setTimeout(r, 150, false))]);
}

async function described(c: Listed): Promise<Container> {
  const running = c.State === 'running';
  const [more, uses] = await Promise.all([closer(c), running ? used(c.Id, work) : { cpu: null, memory: 0 }]);
  const ports: Container['ports'] = [];
  for (const p of c.Ports ?? []) {
    if (!p.PublicPort || p.Type !== 'tcp') continue;
    const near = /^(127\.|::1$)/.test(p.IP ?? ''); const had = ports.find((x) => x.here === p.PublicPort);
    if (had) had.near &&= near; else ports.push({ here: p.PublicPort, inside: p.PrivatePort, near });
  }
  ports.sort((a, b) => a.here - b.here);
  const since = time(running || c.State === 'paused' ? more?.State.StartedAt : more?.State.FinishedAt);
  const answers = running ? await Promise.all(ports.map((p) => !NO_PAGE.has(p.inside) && isPage(`${c.Id} ${since} ${p.here}`, p.here))) : [];
  const page = ports[answers.indexOf(true)];
  const file = labelOf(c, 'project.config_files')?.split(',')[0];
  return {
    id: c.Id, name: nameOf(c), image: c.Image, project: labelOf(c, 'project'), compose: file && fs.existsSync(file) ? file : null,
    state: doing.get(c.Id) ?? (running ? 'running' : c.State === 'paused' ? 'paused' : c.State === 'restarting' ? 'looping' : c.State === 'removing' ? 'stopping' : 'stopped'), since,
    failed: mistake(c, more),
    ports, page: page ? { port: page.here, near: page.near } : null, ...uses,
  };
}
export const order = new Intl.Collator('en', { numeric: true });
async function lookNow(): Promise<Look> {
  const is = await engine();
  if (is.state !== 'running') return { ...is, containers: [] };
  const all = await everything();
  for (const known of [inspected, work, stopped]) for (const id of known.keys()) if (!all.some((c) => c.Id === id)) known.delete(id);
  return { ...is, containers: (await Promise.all(all.map(described))).sort((a, b) => order.compare(a.project ?? '', b.project ?? '') || order.compare(a.name, b.name)) };
}
/** Several pages that look at the same time share one answer. */
let latest: { at: number; it: Promise<Look> } | null = null;
export const look = () => { if (!latest || Date.now() - latest.at > 1000) latest = { at: Date.now(), it: lookNow() }; return latest.it; };
/** Something was done to them, so what was seen before does not count any more. */
export const changed = () => { latest = null; };
