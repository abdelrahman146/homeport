import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { type Context, Hono } from 'hono';
import type { Mood } from '../shared/computer.ts';
import { type News, type Rule, type Told, isNight } from '../shared/news.ts';
import { isUp, ranFromHere } from './apps.ts';
import { moodNow } from './computer.ts';
import type { Config } from './config.ts';
import { log } from './log.ts';
import { paths, writeFileAtomic } from './paths.ts';
import { type Address, type Keys, addressFrom, newKeys, push } from './push.ts';

/** A browser that asked to be told. `origin` is where it opens Homeport, and `boss` the admin password that counted then. */
interface Reached extends Address { id: string; name: string; since: number; origin: string; boss: string }
interface Kept { last: number; told: Told[]; rules: Rule[]; quiet: boolean; keys: Keys | null; devices: Reached[] }
const MOST = 40;

const EMPTY = (): Kept => ({ last: 0, told: [], rules: [], quiet: true, keys: null, devices: [] });
let kept: Kept | null = null;
function all(): Kept {
  if (kept) return kept;
  try { kept = { ...EMPTY(), ...(JSON.parse(fs.readFileSync(paths.news, 'utf8')) as Partial<Kept>) }; } catch { kept = EMPTY(); }
  return kept;
}
function change(part: Partial<Kept>) { kept = { ...all(), ...part }; writeFileAtomic(paths.news, JSON.stringify(kept)); }
const keys = () => { const have = all().keys; if (have) return have; const fresh = newKeys(); change({ keys: fresh }); return fresh; };
const ruleOf = (by: string): Rule => all().rules.find((r) => r.by === by) ?? { by, here: true, phone: true };
/** With another password, everybody has to sign in again, and so has a device. */
const bossOf = (config: Config) => (config.admin?.password ? createHash('sha256').update(`news ${config.admin.password}`).digest('base64url').slice(0, 16) : '');

/** Which devices look at the dashboard now. They see it there. */
const looking = new Map<string, number>();
export const seenOn = (device: string | undefined) => { if (device && all().devices.some((d) => d.id === device)) looking.set(device, Date.now()); };
const looksNow = (id: string) => Date.now() - (looking.get(id) ?? 0) < 8000;

const messageFor = (told: Told, origin: string) => ({ web_push: 8030, notification: { title: told.title, body: told.text, navigate: origin + told.to, tag: `homeport ${told.id}`, lang: 'en', silent: false } });
async function reach(told: Told, config: () => Config, only?: string) {
  await Promise.all(all().devices.map(async ({ id }) => {
    if (only ? id !== only : looksNow(id)) return;
    // The laptop may be without a network for a moment, for example right after it woke up.
    for (const wait of [0, 20, 120]) {
      if (wait) await new Promise((r) => setTimeout(r, wait * 1000).unref());
      const device = all().devices.find((d) => d.id === id);
      if (!device || device.boss !== bossOf(config())) return;
      const how = await push(device, keys(), messageFor(told, device.origin));
      if (how === 'gone') change({ devices: all().devices.filter((d) => d.id !== id) });
      if (how === 'refused') log.warn('news.refused', { service: new URL(device.endpoint).hostname });
      if (how !== 'later') return;
    }
  }));
}
/** Keeps it, shows it on the open dashboard, and sends it to the devices, as far as the rules allow. */
export function tell(what: Pick<Told, 'by' | 'title' | 'text'> & Partial<Told>, config: () => Config) {
  const rule = ruleOf(what.by);
  if (!rule.here && !rule.phone) return;
  const { last, told, quiet } = all();
  const it: Told = { app: null, to: '/', ...what, id: last + 1, at: Date.now() };
  change({ last: it.id, told: [it, ...told].slice(0, MOST) });
  if (rule.phone && !(quiet && isNight(new Date().getHours()))) void reach(it, config).catch((error: unknown) => log.warn('news.failed', { error }));
}
/** The newest one that the open dashboard should show. */
export const newest = () => all().told.find((t) => ruleOf(t.by).here)?.id ?? 0;

// ---------- what apps and commands say
const lately = new Map<string, number[]>();
const MANY = 20;
const cut = (given: unknown, length: number) => (typeof given === 'string' ? given.replace(/\s+/g, ' ').trim().slice(0, length) : '');
/** Takes a message from a program on this computer. Gives back what is wrong with it, or null. */
export function hear(given: Record<string, unknown>, config: () => Config): { error: string; status: 400 | 404 | 429 } | null {
  const { apps } = config();
  const { app } = given;
  if (app !== undefined && (typeof app !== 'string' || !Object.hasOwn(apps, app))) return { error: `There is no app "${String(app)}" in the config.`, status: 404 };
  const [title, text] = [cut(given.title, 80), cut(given.text, 300)];
  if (!title && !text) return { error: 'There is nothing to say. Send a "title" or a "text".', status: 400 };
  if (given.to !== undefined && (typeof given.to !== 'string' || !/^\/(?!\/)[^\s\\]{0,500}$/.test(given.to))) return { error: '"to" has to be a path of the app that begins with "/".', status: 400 };
  const by = app ? `app:${app}` : 'command';
  const before = (lately.get(by) ?? []).filter((at) => Date.now() - at < 3600_000);
  if (before.length >= MANY) return { error: `These are too many. At most ${MANY} an hour are passed on.`, status: 429 };
  lately.set(by, [...before, Date.now()]);
  const name = app ? apps[app as string]!.name : config().name;
  tell({ by, app: (app as string | undefined) ?? null, title: title || name, text, to: app ? `/apps/${app as string}${(given.to as string | undefined) ?? '/'}` : '/' }, config);
  return null;
}

// ---------- what Homeport notices itself
/** Decides when something about the computer is worth a message: once, and not for what is over in a moment. */
export class Worry {
  private since = new Map<string, number>();
  private told = new Map<string, number>();
  private over = new Map<string, number>();
  /** Gives back what to tell, if anything. */
  next({ about, title, more }: Mood, at: number): { title: string; text: string } | null {
    const now = about === 'battery' || about === 'memory' || about === 'storage' ? about : null;
    for (const other of this.since.keys()) if (other !== now) { this.since.delete(other); this.over.set(other, at); }
    if (!now) return null;
    if (!this.since.has(now)) this.since.set(now, at);
    // Memory is often full for a moment and then has room again.
    if (at - this.since.get(now)! < (now === 'memory' ? 4 * 60_000 : 0)) return null;
    const last = this.told.get(now);
    if (last !== undefined && (at - last < { battery: 30 * 60_000, memory: 3 * 3600_000, storage: 24 * 3600_000 }[now] || (this.over.get(now) ?? 0) < last)) return null;
    this.told.set(now, at);
    return { title, text: more };
  }
}
/** Notices when an app that was started from here does not answer any more, though nobody stopped it from here. */
export class Absent {
  private missed = new Map<string, number>();
  next(id: string, up: boolean, expected: boolean): boolean {
    if (up) { this.missed.set(id, 0); return false; }
    const before = this.missed.get(id);
    if (!expected || before === undefined) { this.missed.delete(id); return false; }
    this.missed.set(id, before + 1);
    if (before + 1 < 3) return false; // a restart takes a moment
    this.missed.delete(id);
    return true;
  }
}
const worry = new Worry();
const absent = new Absent();
let round = 0;
async function lookAround(config: () => Config) {
  const { apps, computer } = config();
  await Promise.all(Object.entries(apps).map(async ([id, app]) => {
    const up = await isUp(app);
    if (absent.next(id, up, ranFromHere(id))) tell({ by: 'apps', app: id, title: `${app.name} stopped`, text: 'It does not answer any more. You can start it again from the dashboard.' }, config);
  }));
  if (computer && round++ % 3 === 0) { const found = worry.next(await moodNow(config()), Date.now()); if (found) tell({ by: 'computer', to: '/#computer', ...found }, config); }
}
export function watchForNews(config: () => Config) {
  let busy = false;
  setInterval(() => { if (busy) return; busy = true; void lookAround(config).catch((error: unknown) => log.warn('news.look_failed', { error })).finally(() => { busy = false; }); }, 20_000).unref();
}

// ---------- for the page
const nameOf = (agent = '') => {
  const what = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android phone' : /Macintosh/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows computer' : 'Device';
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : '';
  return what === 'iPhone' || what === 'iPad' || !browser ? what : `${what}, ${browser}`;
};
export function newsApi(may: (c: Context) => boolean, config: () => Config) {
  const app = new Hono();
  app.use('*', async (c, next) => { if (!may(c)) return c.json({ error: 'Sign in first.' }, 401); c.header('Cache-Control', 'no-store'); await next(); });
  const said = async (c: Context) => ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const news = (): News => {
    const { told, quiet, devices } = all(); const { apps, computer, docker } = config();
    // Every app in the config that has said something can be silenced, and so can the commands.
    const by = [...(computer ? ['computer'] : []), ...(docker ? ['docker'] : []), 'apps', ...Object.keys(apps).map((id) => `app:${id}`).filter((id) => told.some((t) => t.by === id) || all().rules.some((r) => r.by === id)), ...(told.some((t) => t.by === 'command') || all().rules.some((r) => r.by === 'command') ? ['command'] : [])];
    return { told, quiet, rules: by.map(ruleOf), devices: devices.filter((d) => d.boss === bossOf(config())).map(({ id, name, since }) => ({ id, name, since })), key: keys().public };
  };
  app.get('/all', (c) => c.json(news()));
  app.post('/rule', async (c) => {
    const { by, here, phone } = await said(c);
    if (typeof by !== 'string' || by.length > 100 || typeof here !== 'boolean' || typeof phone !== 'boolean') return c.json({ error: 'Say who may tell you, and where.' }, 400);
    change({ rules: [...all().rules.filter((r) => r.by !== by), { by, here, phone }] });
    return c.json(news());
  });
  app.post('/quiet', async (c) => { const { on } = await said(c); change({ quiet: on === true }); return c.json(news()); });
  app.post('/clear', (c) => { change({ told: [] }); return c.json(news()); });
  app.post('/device', async (c) => {
    const address = addressFrom((await said(c)).subscription);
    if (!address) return c.json({ error: 'Homeport does not know the service that this browser uses for notifications.' }, 400);
    const id = createHash('sha256').update(address.endpoint).digest('base64url').slice(0, 16);
    const origin = `${c.req.header('x-forwarded-proto') === 'https' ? 'https' : 'http'}://${c.req.header('host')}`;
    change({ devices: [...all().devices.filter((d) => d.id !== id), { ...address, id, name: nameOf(c.req.header('user-agent')), since: Date.now(), origin, boss: bossOf(config()) }].slice(-20) });
    return c.json({ id });
  });
  app.post('/forget', async (c) => { const { id } = await said(c); change({ devices: all().devices.filter((d) => d.id !== id) }); return c.json(news()); });
  app.post('/try', async (c) => {
    const { id } = await said(c);
    if (!all().devices.some((d) => d.id === id)) return c.json({ error: 'This device is not registered any more.' }, 404);
    void reach({ id: 0, at: Date.now(), by: 'command', app: null, title: config().name, text: 'This is how it looks when something happens.', to: '/' }, config, id as string);
    return c.json({ ok: true });
  });
  return app;
}
