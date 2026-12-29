import fs from 'node:fs';
import type { Mood } from '../shared/computer.ts';
import { type DockerState, type Usage, type Used, troubleIn } from '../shared/docker.ts';
import type { Meter } from '../shared/widgets.ts';
import { History } from './computer.ts';
import { type Work, closer, doing, mistake, time, used } from './containers.ts';
import { type Listed, ask, everything, get, nameOf, quickly } from './engine.ts';
import { log } from './log.ts';
import { paths, writeFileAtomic } from './paths.ts';

/** Looks at the containers now and then, also when nobody has the window open: for what they used, and for those that stop by themselves. */
const EVERY = 15_000;

// ---------- those that stop by themselves
export interface Seen { id: string; name: string; looping: boolean; failed: number | null; full: boolean; /** When it started or stopped. */ since: number | null; /** How often Docker started it again. */ again: number }
type Notice = { title: string; text: string };
export class Crashes {
  private before: Map<string, Seen> | null = null;
  private told = new Map<string, number>();
  /** Docker itself was off. Whatever stopped then did not stop by itself. */
  forget() { this.before = null; }
  /** The ones that stopped since the last time. The first time nothing is news. */
  next(all: Seen[], at: number): { one: Seen; notice: Notice }[] {
    const { before } = this;
    this.before = new Map(all.map((c) => [c.id, c]));
    for (const key of this.told.keys()) if (!all.some((c) => key.endsWith(c.id))) this.told.delete(key);
    if (!before) return [];
    return all.flatMap((c) => {
      const was = before.get(c.id);
      if (!was) return []; // somebody made it a moment ago, and is looking at it
      const why = c.full ? 'It needed more memory than it may have.' : 'Its logs may say why.';
      if (c.again > was.again || (c.looping && !was.looping)) {
        const often = c.again >= 3; const key = `${often ? 'often' : 'once'} ${c.id}`;
        if (at - (this.told.get(key) ?? -Infinity) < 6 * 3600_000) return [];
        this.told.set(key, at);
        return [{ one: c, notice: often ? { title: `${c.name} keeps stopping`, text: `Docker has started it again ${c.again} times. ${why}` } : { title: `${c.name} stopped by itself`, text: `Docker started it again. ${why}` } }];
      }
      if (c.failed === null || c.looping || c.since === was.since) return [];
      return [{ one: c, notice: { title: `${c.name} stopped with a mistake`, text: c.full ? why : `It ended with code ${c.failed}. ${why}` } }];
    });
  }
}
/** These signals only ask a program to do something. All others end it. */
const ASKS = new Set(['1', '10', '12']);
/** Whether somebody stopped it, in a terminal or elsewhere. Some programs end with a code of their own then. */
async function wasStopped({ id, since }: Seen) {
  const end = Math.ceil((since ?? Date.now()) / 1000);
  const all = String(await ask(`/events?since=${end - 120}&until=${end + 1}&filters=${encodeURIComponent(JSON.stringify({ container: [id], event: ['kill'] }))}`, { timeout: 5000, most: 1e6 }).catch(() => ''));
  return all.split('\n').some((line) => { const signal = /"signal":"(\w+)"/.exec(line)?.[1]; return signal !== undefined && !ASKS.has(signal); });
}

// ---------- looking
type Tell = (what: Notice) => void;
const crashes = new Crashes();
const work: Work = new Map();
/** By name, because a container that is made anew after a change is still the same one for its owner. */
let past = new Map<string, History>();
let now: { at: number; state: DockerState; all: Listed[]; bad: Seen[]; uses: Map<string, { cpu: number | null; memory: number }> } | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let teller: Tell = () => {};
let kept = 0; let idle = 0;

async function seenNow(c: Listed): Promise<Seen> {
  const more = await closer(c);
  return { id: c.Id, name: nameOf(c), looping: c.State === 'restarting', failed: mistake(c, more), full: more?.State.OOMKilled ?? false, since: time(c.State === 'running' ? more?.State.StartedAt : more?.State.FinishedAt), again: more?.RestartCount ?? 0 };
}
async function note() {
  const at = Date.now();
  const state = await quickly();
  if (state !== 'running') { crashes.forget(); work.clear(); now = { at, state, all: [], bad: [], uses: new Map() }; return; }
  const all = await everything();
  const uses = new Map(await Promise.all(all.filter((c) => c.State === 'running').map(async (c) => [c.Id, await used(c.Id, work)] as const)));
  for (const id of work.keys()) if (!uses.has(id)) work.delete(id);
  for (const c of all) {
    const use = uses.get(c.Id);
    if (use?.cpu == null) continue; // the first time there is nothing to compare it with
    const name = nameOf(c);
    if (!past.has(name)) past.set(name, new History());
    past.get(name)!.add(at, use.cpu, use.memory, null, 0);
  }
  const seen = await Promise.all(all.map(seenNow));
  now = { at, state, all, bad: seen.filter((s) => s.failed !== null), uses };
  if (at - kept > 10 * 60_000) keep();
  const gone = crashes.next(seen.filter((s) => !doing.has(s.id)), at);
  if (!gone.length) return;
  // Docker takes its containers down with it when it ends, one after the other.
  await new Promise((r) => setTimeout(r, 2000));
  if ((await quickly()) !== 'running') { crashes.forget(); return; }
  const own = (await Promise.all(gone.map(async (g) => ((await wasStopped(g.one)) ? null : g)))).filter((g) => g !== null);
  if (own.length) log.info('docker.stopped_by_itself', { names: own.map((g) => g.one.name) });
  if (own.length > 2) teller({ title: `${own.length} containers stopped`, text: `${own.map((g) => g.one.name).join(', ')}.` }); else for (const { notice } of own) teller(notice);
}
let busy: Promise<void> | null = null;
export const tick = () => (busy ??= note().catch((error: unknown) => log.warn('docker.watch_failed', { error })).finally(() => { busy = null; }));
/** Something was done here, so what is known is old. */
export function watchAgain() { if (timer) { idle = 0; setTimeout(() => void tick(), 300).unref(); } }

function keep() {
  const all: Record<string, unknown> = {};
  for (const [name, h] of past) { const json = h.toJSON(); if (json.length && (now?.all.some((c) => nameOf(c) === name) || json.some(([at]) => at! * 60_000 > Date.now() - 86_400_000))) all[name] = json; else past.delete(name); }
  kept = Date.now();
  writeFileAtomic(paths.containers, JSON.stringify(all));
}
export function watchDocker(tell: Tell) {
  teller = tell;
  if (timer) return;
  try { past = new Map(Object.entries(JSON.parse(fs.readFileSync(paths.containers, 'utf8')) as Record<string, unknown>).map(([name, json]) => [name, History.from(json)])); } catch { /* the first time */ }
  kept = Date.now();
  // When nothing runs in it, Docker Desktop goes to sleep, and is left alone most of the time.
  timer = setInterval(() => { if (now?.state === 'running' && !now.uses.size && ++idle % 4) return; void tick(); }, EVERY);
  void tick();
}
export function closeDocker() {
  if (!timer) return;
  clearInterval(timer);
  timer = null; now = null;
  crashes.forget(); work.clear();
  try { keep(); } catch (error) { log.warn('docker.not_kept', { error }); }
}

// ---------- for the page
export async function usage(id: string): Promise<Usage> {
  const c = (await everything()).find((x) => x.Id === id);
  if (!c) throw new Error('It is not there any more.');
  const history = past.get(nameOf(c)) ?? new History();
  const of = (span: 'hour' | 'day'): Used => { const { until, step, cpu, memory } = history.past(span, Date.now()); return { until, step, cpu, memory }; };
  const { cpu = null, memory = null } = now?.uses.get(id) ?? {};
  return { cpu, memory, hour: of('hour'), day: of('day') };
}
const count = (n: number) => `${n} container${n === 1 ? '' : 's'}`;
/** All that Docker may use, of which the containers have a part. */
let whole: { NCPU: number; MemTotal: number } | null = null;
/** For the widget on the desktop. */
export async function inShort(): Promise<{ mood: Mood; meters: Meter[] }> {
  if (!now || Date.now() - now.at > 5 * EVERY) await tick();
  const mood = (fine: boolean, title: string, more: string): Mood => ({ fine, about: null, title, more });
  if (!now) throw new Error('Docker does not answer.');
  const { state, all, bad, uses } = now;
  if (state !== 'running') { whole = null; return { mood: mood(true, state === 'starting' ? 'Docker is starting' : state === 'stopping' ? 'Docker is stopping' : 'Docker is off', state === 'stopped' ? 'You can start it in its window.' : 'This can take a minute.'), meters: [] }; }
  whole ??= await get<{ NCPU: number; MemTotal: number }>('/info');
  const { NCPU: cores, MemTotal: room } = whole;
  let cpu = 0; let memory = 0; let measured = false;
  for (const use of uses.values()) { memory += use.memory; if (use.cpu !== null) { cpu += use.cpu; measured = true; } }
  const [share, part] = [Math.min(1, cpu / 100 / cores), Math.min(1, memory / room)];
  const meters: Meter[] = [...(measured ? [{ name: 'Processor', part: share, says: `${share > 0 && share < 0.01 ? '<1' : Math.round(share * 100)}%` }] : []), { name: 'Memory', part, says: memory >= 1e9 ? `${(memory / 2 ** 30).toFixed(1)} GB` : `${Math.round(memory / 2 ** 20)} MB` }];
  const trouble = troubleIn(bad.map((s) => ({ name: s.name, failed: s.failed, state: s.looping ? 'looping' : 'stopped', since: s.since })));
  if (trouble) return { mood: mood(false, trouble, uses.size ? `${count(uses.size)} running.` : 'Nothing else is running.'), meters };
  return { mood: mood(true, uses.size ? `${count(uses.size)} running` : 'Nothing is running', ''), meters: uses.size ? meters : [] };
}
