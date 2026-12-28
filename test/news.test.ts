import { createECDH, createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import { type Context, Hono } from 'hono';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Mood } from '../src/shared/computer.ts';
import { type News, isNight } from '../src/shared/news.ts';
import { freshHome } from './helpers.ts';

freshHome();
const { ensureHome, paths } = await import('../src/server/paths.ts');
const { addressFrom, newKeys, permit, push, seal } = await import('../src/server/push.ts');
const { Absent, Worry, hear, newest, newsApi, seenOn, tell } = await import('../src/server/news.ts');
type Config = Parameters<typeof newsApi>[1] extends () => infer C ? C : never;

const text = (s: string) => Buffer.from(s, 'base64url');
const browser = () => { const own = createECDH('prime256v1'); return { p256dh: own.generateKeys().toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') }; };
const SERVICE = 'https://web.push.apple.com/one';

describe('a message to a closed browser', () => {
  it('is sealed like the example in RFC 8291', () => {
    const mine = createECDH('prime256v1'); mine.setPrivateKey(text('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'));
    const sealed = seal(Buffer.from('When I grow up, I want to be a watermelon'), { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, mine, text('DGv6ra1nlYgDCS1FRnbzlw'));
    expect(sealed.toString('base64url')).toBe('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  });
  it('carries a signature that the service can check', () => {
    for (let i = 0; i < 20; i++) {
      const keys = newKeys(); expect(text(keys.private)).toHaveLength(32);
      const [, token, k] = /^vapid t=(\S+), k=(\S+)$/.exec(permit(SERVICE, keys, 0))!; const [head, body, signature] = token!.split('.');
      const open = text(k!); const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: open.subarray(1, 33).toString('base64url'), y: open.subarray(33).toString('base64url') } });
      expect(verify('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' }, text(signature!))).toBe(true);
      expect(JSON.parse(text(body!).toString())).toMatchObject({ aud: 'https://web.push.apple.com', exp: 12 * 3600 });
    }
  });
  it('only goes to the services of browsers', () => {
    const keys = browser();
    for (const endpoint of [SERVICE, 'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x']) expect(addressFrom({ endpoint, keys }), endpoint).not.toBeNull();
    for (const endpoint of ['http://web.push.apple.com/x', 'https://web.push.apple.com:8443/x', 'https://evilpush.apple.com.example.org/x', 'https://notpush.apple.com/x', 'https://127.0.0.1/x', 'https://localhost/x', 'nothing', 4]) expect(addressFrom({ endpoint, keys }), String(endpoint)).toBeNull();
    expect(addressFrom({ endpoint: SERVICE, keys: { ...keys, auth: 'short' } })).toBeNull(); expect(addressFrom({ endpoint: SERVICE, keys: { ...keys, p256dh: 'AAAA' } })).toBeNull(); expect(addressFrom(null)).toBeNull();
  });
});

describe('what is worth telling', () => {
  const MIN = 60_000;
  const fine: Mood = { fine: true, about: null, title: 'Everything is fine', more: '' };
  const bad = (about: Mood['about']): Mood => ({ fine: false, about, title: `${about}!`, more: 'more' });
  it('is said once, and again only when it was over in between', () => {
    const w = new Worry();
    expect(w.next(fine, 0)).toBeNull(); expect(w.next(bad('battery'), MIN)).toEqual({ title: 'battery!', text: 'more' });
    for (let i = 2; i < 300; i++) expect(w.next(bad('battery'), i * MIN)).toBeNull();
    w.next(fine, 300 * MIN); expect(w.next(bad('battery'), 301 * MIN)).not.toBeNull();
    w.next(fine, 302 * MIN); expect(w.next(bad('battery'), 303 * MIN)).toBeNull(); // on and off the cable
  });
  it('is not a moment without memory, nor a busy processor', () => {
    const w = new Worry();
    expect(w.next(bad('memory'), 0)).toBeNull(); expect(w.next(fine, MIN)).toBeNull(); expect(w.next(bad('memory'), 2 * MIN)).toBeNull(); expect(w.next(bad('memory'), 5 * MIN)).toBeNull(); expect(w.next(bad('memory'), 6 * MIN)).not.toBeNull();
    for (let i = 0; i < 60; i++) expect(w.next(bad('cpu'), i * MIN)).toBeNull();
  });
  it('is an app that ran and is gone, but not a restart, one that was off, or one stopped from here', () => {
    const a = new Absent(); const seen = (...ups: boolean[]) => ups.map((up) => a.next('x', up, true));
    expect(seen(false, false, false, false, false)).not.toContain(true);
    expect(seen(true, false, false, true, false, false)).not.toContain(true);
    expect(seen(false, false, false)).toEqual([true, false, false]);
    expect(seen(true)).toEqual([false]); for (let i = 0; i < 5; i++) expect(a.next('x', false, false)).toBe(false);
  });
  it('knows the night', () => { expect([21, 22, 23, 0, 6, 7, 12].map(isNight)).toEqual([false, true, true, true, true, false, false]); });
});

describe('the notifications', () => {
  let boss = true; let password = 'one';
  const config = (() => ({ name: 'Home', port: 8080, computer: false, admin: { password }, apps: { shop: { name: 'Shop', port: 1 }, films: { name: 'Films', port: 2 } } })) as unknown as () => Config;
  const app = new Hono().route('/api/news', newsApi((_: Context) => boss, config));
  const ask = async (what: string, json?: object, headers: Record<string, string> = {}) => { const answer = await app.request(`/api/news/${what}`, json ? { method: 'POST', body: JSON.stringify(json), headers: { host: 'home.example', 'x-forwarded-proto': 'https', 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Safari/604.1', ...headers } } : {}); return { status: answer.status, body: (await answer.json()) as News & { id: string; error: string } }; };
  const sent: string[] = []; let answers = 201;
  const settle = () => new Promise((r) => setTimeout(r, 30));
  beforeAll(() => { ensureHome(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 5, 1, 12)); vi.stubGlobal('fetch', async (to: string) => { sent.push(to); return new Response(null, { status: answers }); }); });
  afterEach(() => { sent.length = 0; answers = 201; boss = true; });
  afterAll(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('are only for the admin', async () => { boss = false; expect((await ask('all')).status).toBe(401); expect((await ask('device', { subscription: {} })).status).toBe(401); });
  it('take what an app says, and lead to a page of that app', async () => {
    expect(hear({ app: 'shop', title: '  A new\norder ', text: 'Two lamps', to: '/orders/7' }, config)).toBeNull();
    const { told, rules } = (await ask('all')).body;
    expect(told[0]).toMatchObject({ by: 'app:shop', app: 'shop', title: 'A new order', text: 'Two lamps', to: '/apps/shop/orders/7' }); expect(newest()).toBe(told[0]!.id);
    expect(rules.map((r) => r.by)).toEqual(['apps', 'app:shop']);
  });
  it('take what a command says, under the name of the computer', async () => { expect(hear({ text: 'The film is ready' }, config)).toBeNull(); expect((await ask('all')).body.told[0]).toMatchObject({ by: 'command', title: 'Home', text: 'The film is ready', to: '/' }); });
  it('refuse what makes no sense', () => {
    expect(hear({}, config)?.status).toBe(400); expect(hear({ app: 'nobody', text: 'x' }, config)?.status).toBe(404); expect(hear({ app: 'constructor', text: 'x' }, config)?.status).toBe(404);
    for (const to of ['//evil.example', 'https://evil.example', '/\\evil.example', 5]) expect(hear({ app: 'shop', text: 'x', to }, config)?.status, String(to)).toBe(400);
  });
  it('stop an app that says too much', () => { const all = Array.from({ length: 25 }, () => hear({ app: 'films', text: 'again' }, config)?.status ?? 200); expect(all.slice(0, 20).every((s) => s === 200)).toBe(true); expect(all.slice(20).every((s) => s === 429)).toBe(true); });
  it('reach a device, unless it is looking, silenced, or it is night', async () => {
    const { id } = (await ask('device', { subscription: { endpoint: SERVICE, keys: browser() } })).body;
    expect((await ask('all')).body.devices).toMatchObject([{ id, name: 'iPhone' }]); expect(JSON.stringify((await ask('all')).body)).not.toContain('push.apple.com');
    const say = async () => { sent.length = 0; tell({ by: 'command', title: 'Hello', text: '' }, config); await settle(); return sent.length; };
    expect(await say()).toBe(1);
    seenOn(id); expect(await say()).toBe(0); vi.setSystemTime(new Date(2026, 5, 1, 12, 1)); expect(await say()).toBe(1);
    await ask('rule', { by: 'command', here: true, phone: false }); expect(await say()).toBe(0); await ask('rule', { by: 'command', here: true, phone: true });
    vi.setSystemTime(new Date(2026, 5, 1, 23)); expect(await say()).toBe(0); await ask('quiet', { on: false }); expect(await say()).toBe(1); vi.setSystemTime(new Date(2026, 5, 2, 12));
    password = 'two'; expect(await say()).toBe(0); expect((await ask('all')).body.devices).toEqual([]); password = 'one';
    expect(await say()).toBe(1);
  });
  it('say nothing at all when somebody is silenced everywhere', async () => { const before = newest(); await ask('rule', { by: 'app:shop', here: false, phone: false }); hear({ app: 'shop', text: 'psst' }, config); expect(newest()).toBe(before); });
  it('forget a device that does not want them any more', async () => { answers = 410; tell({ by: 'command', title: 'Hello', text: '' }, config); await settle(); expect((await ask('all')).body.devices).toEqual([]); });
  it('are kept, but not for ever, and only readable for the owner', async () => {
    for (let i = 0; i < 60; i++) tell({ by: 'apps', title: `n ${i}`, text: '' }, config);
    expect((await ask('all')).body.told).toHaveLength(40); expect(fs.statSync(paths.news).mode & 0o077).toBe(0);
    const last = newest(); expect((await ask('clear', {})).body.told).toEqual([]); tell({ by: 'apps', title: 'next', text: '' }, config); expect(newest()).toBe(last + 1);
  });
  it('know whether a service wants another try', async () => { const to = { endpoint: SERVICE, ...browser() }; for (const [status, how] of [[201, 'sent'], [410, 'gone'], [503, 'later'], [429, 'later'], [403, 'refused']] as const) { answers = status; expect(await push(to, newKeys(), {})).toBe(how); } });
});

describe('the service worker', () => {
  const HERE = 'https://home.example';
  const load = (windows: { url: string; focus?: () => Promise<void>; navigate?: (to: string) => Promise<void> }[] = []) => {
    const on = new Map<string, (e: object) => void>(); const shown: [string, NotificationOptions & { data: { to?: string } }][] = []; const opened: string[] = [];
    const self = { location: { origin: HERE }, addEventListener: (name: string, act: (e: object) => void) => on.set(name, act), registration: { showNotification: async (title: string, options: never) => { shown.push([title, options]); } }, clients: { matchAll: async () => windows, openWindow: async (to: string) => { opened.push(to); } } };
    new Function('self', 'caches', fs.readFileSync(new URL('../src/web/public/sw.js', import.meta.url), 'utf8'))(self, {});
    const fire = async (name: string, e: object) => { let work: unknown; on.get(name)!({ ...e, waitUntil: (w: unknown) => { work = w; } }); await work; };
    return { fire, shown, opened };
  };
  it('shows what arrives, and something even when it cannot be read', async () => {
    const w = load();
    await w.fire('push', { data: { json: () => ({ web_push: 8030, notification: { title: 'A new order', body: 'Two lamps', navigate: `${HERE}/apps/shop/` } }) } });
    await w.fire('push', { data: null });
    expect(w.shown[0]).toMatchObject(['A new order', { body: 'Two lamps', data: { to: `${HERE}/apps/shop/` } }]); expect(w.shown[1]![0]).toBe('Homeport');
  });
  it('opens what was tapped, in the dashboard that is there already, and nothing from elsewhere', async () => {
    const tap = (to?: string) => ({ notification: { close: () => {}, data: { to } } });
    const w = load(); await w.fire('notificationclick', tap(`${HERE}/apps/shop/7`)); await w.fire('notificationclick', tap('https://evil.example/')); await w.fire('notificationclick', tap());
    expect(w.opened).toEqual([`${HERE}/apps/shop/7`, `${HERE}/`]);
    const went: string[] = []; const there = load([{ url: `${HERE}/#files`, focus: async () => { went.push('focus'); }, navigate: async (to) => { went.push(to); } }]);
    await there.fire('notificationclick', tap(`${HERE}/#computer`)); expect(went).toEqual(['focus', `${HERE}/#computer`]); expect(there.opened).toEqual([]);
  });
});
