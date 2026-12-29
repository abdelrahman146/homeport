import { type PointerEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { News, Rule, Told } from '../shared/news.ts';
import type { AppView } from '../shared/types.ts';
import { Switch } from './Settings.tsx';
import { Draw } from './drawings.tsx';
import { Spring } from './motion.ts';
import { asker, things } from './parts.tsx';

const ask = asker('news');
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* stays until the page is closed */ } };
const [SEEN, DEVICE] = ['homeport news', 'homeport device'];
/** The name under which the computer reaches this browser, when it may. */
export const deviceName = () => read(DEVICE);

/** What was told, asked for when there is something new, and shown one after the other. */
export function useNews(newest: number, on: boolean) {
  const [news, setNews] = useState<News | null>(null);
  const [queue, setQueue] = useState<Told[]>([]);
  const load = useCallback(() => ask<News>('all').then((n) => { setNews(n); return n; }, () => null), []);
  useEffect(() => {
    if (!on) { setNews(null); setQueue([]); return; }
    const before = read(SEEN);
    // The first time on a device, what is old stays old.
    if (before === null || Number(before) > newest) { write(SEEN, String(newest)); return; }
    if (Number(before) === newest) return;
    write(SEEN, String(newest));
    void load().then((n) => {
      const fresh = n?.told.filter((t) => t.id > Number(before) && t.id <= newest && Date.now() - t.at < 15 * 60_000 && (n.rules.find((r) => r.by === t.by)?.here ?? true)) ?? [];
      if (fresh.length) setQueue((q) => [...q, ...fresh.slice(0, 3).reverse()]);
    });
  }, [newest, on, load]);
  return { news, setNews, load, now: queue[0] ?? null, next: useCallback(() => setQueue((q) => q.slice(1)), []) };
}

/** A notice that falls out of the control centre like a drop. `Desktop` moves it, and draws its glass. */
export function Notice({ now, over, picture, onOpen, onOver }: { now: Told | null; /** Something else lies under it, and the glass of the desktop cannot be seen there. */ over: boolean; picture: (t: Told) => ReactNode; onOpen: (t: Told) => void; onOver: () => void }) {
  const last = useRef<Told | null>(null);
  if (now) last.current = now;
  const shown = last.current;
  const [held, setHeld] = useState(false);
  const from = useRef<number | null>(null);
  const end = useRef(onOver);
  end.current = onOver;
  useEffect(() => { if (!now || held) return; const timer = setTimeout(() => end.current(), 7000); return () => clearTimeout(timer); }, [now, held]);
  if (!shown) return null;
  const up = (e: PointerEvent) => { const y = from.current; from.current = null; if (y !== null && y - e.clientY > 18) { e.currentTarget.toggleAttribute('data-swiped', true); onOver(); } };
  return (
    <div data-part="notice" data-still className="notice" data-over={over || undefined} inert={!now} onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHeld(true); }} onPointerLeave={() => setHeld(false)} onPointerDown={(e) => { e.currentTarget.toggleAttribute('data-swiped', false); from.current = e.clientY; }} onPointerUp={up}>
      <button type="button" onClick={(e) => { if (e.currentTarget.parentElement!.hasAttribute('data-swiped')) return; onOver(); onOpen(shown); }}>
        {picture(shown)}<span role="status"><b dir="auto">{shown.title}</b>{shown.text && <small dir="auto">{shown.text}</small>}</span>
      </button>
    </div>
  );
}

const when = (at: number) => { const m = Math.floor((Date.now() - at) / 60_000); return m < 1 ? 'Now' : m < 60 ? `${m} min` : m < 1440 ? things(Math.floor(m / 60), 'hour') : m < 2880 ? 'Yesterday' : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(at); };

/** After signing out, nothing more may arrive here. */
export async function leaveDevice() {
  const id = deviceName();
  if (id === null) return;
  await ask('forget', { id }).catch(() => {});
  write(DEVICE, null);
  await (await (await navigator.serviceWorker?.getRegistration('/'))?.pushManager?.getSubscription())?.unsubscribe().catch(() => false);
}
const bytesOf = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
/** Whether this browser can be reached while the page is closed, and if not, what would help. */
function able(): true | string {
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return Notification.permission === 'denied' ? 'Notifications of this page are blocked in the settings of this device.' : true;
  if (!isSecureContext) return 'To get them on this device, open Homeport at its https address.';
  if (/iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) return 'To get them on this device, tap Share, choose “Add to Home Screen”, and open Homeport from there.';
  return 'This browser cannot show notifications.';
}

/** Whether this device is told too, and below what it is given, everything else about devices. */
function ThisDevice({ news, more, children, onNews, onFail }: { news: News; more: boolean; children: ReactNode; onNews: (n: News) => void; onFail: (text: string) => void }) {
  const [id, setId] = useState(deviceName);
  const [busy, setBusy] = useState(false);
  const can = able();
  const on = id !== null && news.devices.some((d) => d.id === id);
  const doing = async (work: () => Promise<void>) => { setBusy(true); try { await work(); } catch (error) { onFail((error as Error).message); } finally { setBusy(false); } };
  const turn = () => doing(async () => {
    const worker = await navigator.serviceWorker.getRegistration('/');
    if (on) {
      onNews(await ask<News>('forget', { id })); write(DEVICE, null); setId(null);
      await (await worker?.pushManager.getSubscription())?.unsubscribe();
      return;
    }
    if (!worker) throw new Error('This page is not ready for it yet. Reload it, and try again.');
    // Browsers only ask right after a tap.
    if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications were not allowed on this device.');
    let have = await worker.pushManager.getSubscription();
    if (have && btoa(String.fromCharCode(...new Uint8Array(have.options.applicationServerKey ?? new ArrayBuffer(0)))) !== btoa(String.fromCharCode(...bytesOf(news.key)))) { await have.unsubscribe(); have = null; }
    const subscription = have ?? (await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesOf(news.key) }));
    const { id: mine } = await ask<{ id: string }>('device', { subscription: subscription.toJSON() });
    write(DEVICE, mine); setId(mine);
    onNews(await ask<News>('all'));
  });
  const others = news.devices.filter((d) => d.id !== id);
  return (
    <>
      {(can === true || on) && <div className="setting"><div><b>Also on this device</b><small>{on ? 'They arrive while Homeport is closed.' : 'Even while Homeport is closed'}</small></div><Switch on={on} busy={busy} label="Also on this device" onChange={() => void turn()} /></div>}
      {children}
      {more && can !== true && !on && <p>{can}</p>}
      {more && others.map((d) => <div key={d.id} className="setting"><div><b>{d.name}</b><small>Since {new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' }).format(d.since)}</small></div><Switch on label={d.name} onChange={() => void doing(async () => onNews(await ask<News>('forget', { id: d.id })))} /></div>)}
      {more && news.devices.length > 0 && <div className="setting"><div><b>Quiet at night</b><small>Devices are left alone from 22 to 7.</small></div><Switch on={news.quiet} label="Quiet at night" onChange={() => void doing(async () => onNews(await ask<News>('quiet', { on: !news.quiet })))} /></div>}
      {more && on && <button type="button" className="quiet" disabled={busy} onClick={() => void doing(async () => { await ask('try', { id }); })}>Send one to try it</button>}
    </>
  );
}

/** The part of the control centre with what happened, and who may tell. */
export function Happened({ news, apps, picture, onNews, onOpen }: { news: News; apps: AppView[]; picture: (t: Pick<Told, 'by' | 'app'>) => ReactNode; onNews: (n: News) => void; onOpen: (t: Told) => void }) {
  const [all, setAll] = useState(false);
  const [rules, setRules] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const names = (by: string): [string, string] => (by === 'computer' ? ['Computer', 'Battery, memory and storage'] : by === 'docker' ? ['Docker', 'A container stopped by itself'] : by === 'apps' ? ['Your apps', 'One of them stopped by itself'] : by === 'command' ? ['Commands', 'homeport tell'] : [apps.find((a) => `app:${a.id}` === by)?.name ?? by.slice(4), 'What the app wants to say']);
  const tick = (rule: Rule, where: 'here' | 'phone') => { const next = { ...rule, [where]: !rule[where] }; onNews({ ...news, rules: news.rules.map((r) => (r.by === rule.by ? next : r)) }); ask<News>('rule', next).then(onNews, (e: Error) => setWrong(e.message)); };
  return (
    <div className="happened">
      <h2>What happened{news.told.length > 3 && <button type="button" onClick={() => setAll(!all)}>{all ? 'Show less' : 'Show all'}</button>}</h2>
      {!news.told.length && <p>Nothing yet.</p>}
      <ul className="past">{(all ? news.told : news.told.slice(0, 3)).map((t) => <li key={t.id}><button type="button" onClick={() => onOpen(t)}>{picture(t)}<span><b dir="auto">{t.title}</b>{t.text && <small dir="auto">{t.text}</small>}</span><time dateTime={new Date(t.at).toISOString()}>{when(t.at)}</time></button></li>)}</ul>
      {all && news.told.length > 3 && <button type="button" className="quiet" onClick={() => { setAll(false); ask<News>('clear', {}).then(onNews, (e: Error) => setWrong(e.message)); }}>Clear the list</button>}
      <ThisDevice news={news} more={rules} onNews={onNews} onFail={setWrong}>
        <button type="button" className="unfold" aria-expanded={rules} onClick={(e) => { const el = e.currentTarget; setRules(!rules); if (!rules) requestAnimationFrame(() => el.scrollIntoView({ block: 'start', behavior: Spring.calm ? 'auto' : 'smooth' })); }}>Who may tell you <Draw it="forward" /></button>
        {rules && (
          <div className="rules">
            <div className="top" aria-hidden="true"><span /><small>Here</small><small>Devices</small></div>
            {news.rules.map((r) => { const [name, what] = names(r.by); return <div key={r.by}><span><b dir="auto">{name}</b><small>{what}</small></span>{(['here', 'phone'] as const).map((w) => <button key={w} type="button" role="checkbox" aria-checked={r[w]} aria-label={`${name}, ${w === 'here' ? 'on the open dashboard' : 'on your devices'}`} onClick={() => tick(r, w)}><i><Draw it="tick" /></i></button>)}</div>; })}
          </div>
        )}
      </ThisDevice>
      {wrong && <p role="alert">{wrong}</p>}
    </div>
  );
}
