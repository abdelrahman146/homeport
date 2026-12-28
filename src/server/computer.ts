import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { type Context, Hono } from 'hono';
import type { Battery, Drive, Line, Look, Mood, Past, Span } from '../shared/computer.ts';
import type { Meter } from '../shared/widgets.ts';
import type { Config } from './config.ts';
import { log } from './log.ts';
import { paths, writeFileAtomic } from './paths.ts';
import { endListener, iconOf, listenersOf, programsBy, quit, stoppable } from './programs.ts';
import { readBattery, readDrives, readMemory, readTraffic, worked } from './readings.ts';

const MINUTE = 60_000;
const DAY = 24 * 60;
const EVERY = 15_000;

/** What was measured within one minute: how often, and the sum of it. */
type Minute = [n: number, cpu: number, memory: number, battery: number | null, network: number];
/** The last 24 hours, minute by minute. It begins with the time in minutes since 1970. */
export class History {
  private minutes = new Map<number, Minute>();
  add(at: number, cpu: number, memory: number, battery: number | null, network: number) {
    const key = Math.floor(at / MINUTE);
    const m = this.minutes.get(key) ?? [0, 0, 0, null, 0];
    this.minutes.set(key, [m[0] + 1, m[1] + cpu, m[2] + memory, battery === null ? m[3] : (m[3] ?? 0) + battery, m[4] + network]);
    for (const old of this.minutes.keys()) { if (old > key - DAY && old <= key) break; this.minutes.delete(old); }
  }
  /** An hour in minutes, or a day in quarters of an hour, up to now. */
  past(span: Span, now: number): Past {
    const [count, wide] = span === 'hour' ? [60, 1] : [96, 15];
    const last = Math.floor(now / MINUTE);
    const [cpu, memory, battery, network]: [Line, Line, Line, Line] = [[], [], [], []];
    for (let i = count - 1; i >= 0; i--) {
      const sum = [0, 0, 0, 0, 0]; let charge = 0;
      for (let k = 0; k < wide; k++) { const m = this.minutes.get(last - i * wide - k); if (!m) continue; for (let j = 0; j < 5; j++) sum[j]! += m[j] ?? 0; if (m[3] !== null) charge += m[0]; }
      const n = sum[0]!;
      cpu.push(n ? sum[1]! / n : null); memory.push(n ? sum[2]! / n : null); battery.push(charge ? sum[3]! / charge : null); network.push(n ? sum[4]! / n : null);
    }
    return { until: now, step: wide * MINUTE, cpu, memory, battery, network };
  }
  /** The mean of the processor over the last minutes, or null while too little is known. */
  busy(now: number, minutes = 5) { let [n, sum] = [0, 0]; const last = Math.floor(now / MINUTE); for (let i = 0; i < minutes; i++) { const m = this.minutes.get(last - i); if (m) { n += m[0]; sum += m[1]; } } return n * EVERY >= (minutes - 1) * MINUTE ? sum / n : null; }
  toJSON() { return [...this.minutes].map(([at, m]) => [at, ...m]); }
  static from(json: unknown, now = Date.now()) {
    const h = new History(); const last = Math.floor(now / MINUTE);
    if (Array.isArray(json)) for (const one of json as unknown[]) { if (!Array.isArray(one) || one.length !== 6 || !one.every((x, i) => typeof x === 'number' || (i === 4 && x === null))) continue; const [at, ...m] = one as [number, ...Minute]; if (at > last - DAY && at <= last) h.minutes.set(at, m); }
    return h;
  }
}

const GB = 1e9;
const small = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
export const howLong = (minutes: number) => { const [d, h, m] = [Math.floor(minutes / DAY), Math.floor(minutes / 60), Math.round(minutes)]; const [n, what] = d ? [d, 'day'] : h ? [h, 'hour'] : [Math.max(1, m), 'minute']; return `${n} ${what}${n === 1 ? '' : 's'}`; };
export interface State { cpu: number | null; level: number; drives: Drive[]; battery: Battery | null; up: number; /** The program that uses the most of what is short, when that is known. */ most: { name: string; amount: number } | null }
/** One sentence that says how the computer is doing. What is worst comes first. */
export function moodOf({ cpu, level, drives, battery, up, most }: State): Mood {
  const not = (about: Mood['about'], title: string, more: string): Mood => ({ fine: false, about, title, more });
  const who = (amount: string) => (most ? ` ${most.name} uses the most${amount}.` : '');
  if (battery && !battery.plugged && battery.level <= 0.15) return not('battery', 'The battery is low', `${Math.round(battery.level * 100)}%${battery.minutes ? `, about ${howLong(battery.minutes)} left` : ''}. Without power, nothing here can be reached.`);
  if (level > 1) return not('memory', level > 2 ? 'Memory is full' : 'Memory is almost full', `${level > 2 ? 'Everything gets slow.' : 'Things may get slow.'}${who(most ? `, ${small.format(most.amount / 2 ** 30)} GB` : '')}`);
  const full = drives[0] && drives[0].free < Math.min(10 * GB, drives[0].total * 0.05) ? drives[0] : null;
  if (full) return not('storage', 'Storage is almost full', `Only ${small.format(full.free / GB)} GB are free.`);
  if (cpu !== null && cpu > 0.85) return not('cpu', 'The processor is very busy', `It has been for some minutes.${who('')}`);
  return { fine: true, about: null, title: 'Everything is fine', more: `On for ${howLong(up / 60)}${battery ? `, now ${battery.plugged ? 'plugged in' : 'on battery'}` : ''}.` };
}

let history = new History();
let before = { ...worked(), at: Date.now() };
/** How busy the processor was since somebody last asked, and at least for a second. */
let load = 0;
function busy() { const now = { ...worked(), at: Date.now() }; if (now.at - before.at > 1000 && now.all > before.all) { load = (now.busy - before.busy) / (now.all - before.all); before = now; } return load; }
let passed: { at: number; in: number; out: number } | null = null;
let speed = { in: 0, out: 0 };
async function flow() {
  const now = { ...(await readTraffic()), at: Date.now() };
  if (!passed || now.at - passed.at > 3 * EVERY) { speed = { in: 0, out: 0 }; passed = now; return speed; }
  const seconds = (now.at - passed.at) / 1000;
  if (seconds >= 1) { speed = { in: Math.max(0, now.in - passed.in) / seconds, out: Math.max(0, now.out - passed.out) / seconds }; passed = now; }
  return speed;
}
let power: { plugged: boolean; since: number | null } | null = null;
async function charge(): Promise<Battery | null> {
  const now = await readBattery();
  if (!now) return null;
  if (!power || power.plugged !== now.plugged) power = { plugged: now.plugged, since: power && Date.now() };
  return { ...now, since: power.since };
}
async function measure() {
  const [memory, battery, network] = await Promise.all([readMemory(), charge(), flow()]);
  return { at: Date.now(), cpu: busy(), memory, battery, network };
}
type Now = Awaited<ReturnType<typeof measure>>;
let latest: { at: number; what: Promise<Now> } | null = null;
/** Several pages that look at the same time share one answer. */
const now = () => { if (!latest || Date.now() - latest.at > 1500) latest = { at: Date.now(), what: measure() }; return latest.what; };

let awake: ChildProcess | null = null;
const wantsAwake = () => { try { return (JSON.parse(fs.readFileSync(paths.computer, 'utf8')) as { awake?: unknown }).awake === true; } catch { return false; } };
/** macOS itself keeps the computer awake, as long as it has power and this process is there. */
function stayAwake(on: boolean) {
  if (!on) { awake?.kill(); awake = null; return; }
  if (awake) return;
  const child = spawn('/usr/bin/caffeinate', ['-s', '-w', String(process.pid)], { stdio: 'ignore' });
  awake = child;
  const over = () => { if (awake === child) awake = null; };
  child.once('exit', over).once('error', (error) => { log.warn('computer.awake_failed', { error }); over(); });
}

let timer: NodeJS.Timeout | null = null;
let kept = 0;
function keep() { kept = Date.now(); try { writeFileAtomic(paths.past, JSON.stringify({ power, minutes: history })); } catch (error) { log.warn('computer.past_failed', { error }); } }
async function note() {
  const m = await now();
  if (!timer) return;
  history.add(m.at, m.cpu, m.memory.used, m.battery?.level ?? null, m.network.in + m.network.out);
  if (Date.now() - kept > 10 * MINUTE) keep();
}
/** Called whenever the config was read. While this is turned off, nothing is measured and nothing kept awake. */
export function watchComputer(on: boolean) {
  if (!on) { closeComputer(); return; }
  stayAwake(wantsAwake());
  if (timer) return;
  try { const was = JSON.parse(fs.readFileSync(paths.past, 'utf8')) as { power: typeof power; minutes: unknown }; history = History.from(was.minutes); if (typeof was.power?.plugged === 'boolean') power = was.power; } catch { /* the first time */ }
  kept = Date.now();
  const tick = () => void note().catch((error: unknown) => log.warn('computer.failed', { error }));
  timer = setInterval(tick, EVERY);
  void now().catch(() => {}); // speeds need a moment between two looks
  setTimeout(tick, 2000).unref();
}
export function closeComputer() {
  stayAwake(false);
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  keep();
}

/** How it is doing now, in one sentence, with everything that sentence was made from. */
async function stateNow(config: Config) {
  const [m, drives] = await Promise.all([now(), readDrives()]);
  const state = { cpu: history.busy(m.at), level: m.memory.level, drives, battery: m.battery, up: os.uptime(), most: null };
  let mood = moodOf(state);
  if (mood.about === 'memory' || mood.about === 'cpu') mood = moodOf({ ...state, most: (await programsBy(mood.about, config)).find((p) => p.kind !== 'mac') ?? null });
  return { m, drives, mood };
}
export const moodNow = async (config: Config) => (await stateNow(config)).mood;
/** The little that a widget shows. A computer without a battery says how full its drive is instead. */
export async function glance(config: Config): Promise<{ mood: Mood; meters: Meter[] }> {
  const { m: { battery, memory }, drives: [drive], mood } = await stateNow(config);
  const meters: Meter[] = [];
  if (battery) meters.push({ name: 'Battery', part: battery.level, says: `${Math.round(battery.level * 100)}%${battery.charging ? ', charging' : !battery.plugged && battery.minutes ? `, ${howLong(battery.minutes)}` : ''}` });
  else if (drive) meters.push({ name: 'Storage', part: 1 - drive.free / drive.total, says: `${small.format(Math.round(drive.free / GB))} GB free` });
  meters.push({ name: 'Memory', part: memory.used / memory.total, says: `${small.format(memory.used / 2 ** 30)} of ${small.format(memory.total / 2 ** 30)} GB` });
  return { mood, meters };
}

async function lookNow(config: Config, span: Span): Promise<Look> {
  const [{ m, drives, mood }, listening] = await Promise.all([stateNow(config), listenersOf(config)]);
  const { used, total, swapped } = m.memory;
  return { mood, cpu: m.cpu, memory: { used, total, swapped }, drives, battery: m.battery, network: m.network, ports: listening.length, awake: awake !== null, hour: history.past('hour', m.at), day: span === 'day' ? history.past('day', m.at) : null };
}

/** Everything about the computer itself. `door` says whether somebody may come in. */
export function computerApi(door: (c: Context) => 'open' | 'locked' | null, config: () => Config) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    const may = door(c);
    if (may !== 'open') return c.json({ error: may ? 'Sign in first.' : 'Not found.' }, may ? 401 : 404);
    c.header('Cache-Control', 'no-store');
    await next();
  });
  const body = async (c: Context) => ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  /** Says why something did not work, in the words of whoever tried. */
  const doing = async (c: Context, work: () => Promise<void>) => { try { await work(); return c.json({ ok: true }); } catch (error) { return c.json({ error: (error as Error).message }, 409); } };

  app.get('/look', async (c) => c.json(await lookNow(config(), c.req.query('span') === 'day' ? 'day' : 'hour')));
  app.get('/programs', async (c) => {
    const what = c.req.query('by');
    if (what !== 'cpu' && what !== 'memory' && what !== 'network') return c.json({ error: 'Not found.' }, 404);
    return c.json({ programs: await programsBy(what, config()), stoppable: stoppable(config()) });
  });
  app.get('/ports', async (c) => c.json({ listeners: await listenersOf(config()), stoppable: stoppable(config()) }));
  app.get('/icon', async (c) => {
    const icon = await iconOf(c.req.query('of') ?? '');
    return icon ? new Response(new Uint8Array(icon), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400' } }) : c.json({ error: 'Not found.' }, 404);
  });
  app.post('/quit', async (c) => { const { id } = await body(c); return typeof id === 'string' ? doing(c, () => quit(id)) : c.json({ error: 'Say which program.' }, 400); });
  app.post('/end', async (c) => { const { pid, began } = await body(c); return typeof pid === 'number' && typeof began === 'string' ? doing(c, () => endListener(config(), pid, began)) : c.json({ error: 'Say which program.' }, 400); });
  app.post('/awake', async (c) => {
    const { on } = await body(c);
    if (typeof on !== 'boolean') return c.json({ error: 'Say whether it should stay awake.' }, 400);
    writeFileAtomic(paths.computer, JSON.stringify({ awake: on }));
    stayAwake(on);
    log.info('computer.awake', { on });
    return c.json({ ok: true });
  });
  return app;
}
