import '@fontsource-variable/albert-sans';
import '@fontsource-variable/figtree';
import '@fontsource-variable/inter';
import '@fontsource-variable/manrope';
import '@fontsource-variable/onest';
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/urbanist';
import './styles.css';
import { type FormEvent, type MouseEvent, type ReactNode, StrictMode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AppState, AppView, View } from '../shared/types.ts';
import { partsOf } from '../shared/widgets.ts';
import { showsAs } from '../shared/files.ts';
import { FolderColour } from './drawings.tsx';
import { SettingsPanel, Switch } from './Settings.tsx';
import { Happened, Notice, deviceName, leaveDevice, useNews } from './News.tsx';
import type { DockerState } from '../shared/docker.ts';
import type { Told } from '../shared/news.ts';
import { Widgets } from './Widgets.tsx';
import { arrange, arrangement, putWidget, takeWidget, useArrangement } from './arrangement.ts';
import { Whale } from './whale.tsx';
import type { Wish } from './Docker.tsx';
import { asker } from './parts.tsx';
import { chooseDock, dockFor, hide, placed, useDock, useHidden } from './dock.ts';
import { Desktop, type Model, type Open, type Win, dockRoom, isWindow } from './desktop.ts';
import { ACCENTS, FONTS, hourCycleOf, settings, useSettings } from './settings.ts';
import { fills } from './window.ts';

async function send(path: string, json: object = {}) {
  const answer = await fetch(path, { method: 'POST', body: JSON.stringify(json), headers: { 'Content-Type': 'application/json' } }).catch(() => { throw new Error('The computer cannot be reached.'); });
  if (!answer.ok) throw new Error(((await answer.json().catch(() => ({}))) as { error?: string }).error ?? 'Something went wrong.');
}

/** What runs on the computer, asked again every few seconds while somebody is looking. */
function useView() {
  const [view, setView] = useState<View | null>(null);
  const [lost, setLost] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const answer = await fetch('/api/view', { headers: { 'X-Device': deviceName() ?? '' } });
      if (!answer.ok) throw new Error();
      setView((await answer.json()) as View);
      setLost(false);
    } catch { setLost(true); }
  }, []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => { clearTimeout(timer); if (document.hidden) return; await refresh(); clearTimeout(timer); timer = setTimeout(() => void tick(), 3000); };
    void tick();
    const wake = () => void tick();
    document.addEventListener('visibilitychange', wake);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', wake); };
  }, [refresh]);
  return { view, lost, refresh };
}

const NO_APPS = 'No apps yet. Add the first one to config.yaml, in the homeport folder of this computer. It shows up here as soon as you save.';
const STATES: Record<AppState, string> = { running: 'Running', stopped: 'Off', starting: 'Starting…', stopping: 'Stopping…' };

const Icon = ({ app }: { app: AppView }) => <span className="icon" aria-hidden="true">{app.icon ? <img src={app.icon} alt="" draggable={false} /> : <span className="letter">{[...app.name][0]?.toUpperCase()}</span>}</span>;
const Gear = () => <span className="icon system dark" aria-hidden="true"><svg viewBox="0 0 100 100"><path fill="var(--accent)" stroke="var(--accent)" strokeWidth="9" strokeLinejoin="round" d="M39.8 22.9L42.1 10.8L57.9 10.8L60.2 22.9L68.4 27.6L80.0 23.5L87.9 37.3L78.6 45.3L78.6 54.7L87.9 62.7L80.0 76.5L68.4 72.4L60.2 77.1L57.9 89.2L42.1 89.2L39.8 77.1L31.6 72.4L20.0 76.5L12.1 62.7L21.4 54.7L21.4 45.3L12.1 37.3L20.0 23.5L31.6 27.6Z" /><circle cx="50" cy="50" r="13.500" fill="#1f1430" /></svg></span>;
const Grid = () => <span className="icon system dark" aria-hidden="true"><svg viewBox="0 0 100 100" fill="currentColor">{[26, 50, 74].flatMap((y) => [26, 50, 74].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="7.5" />))}</svg></span>;

const Prompt = () => <span className="icon system dark" aria-hidden="true"><svg viewBox="0 0 100 100" fill="none" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round"><path stroke="var(--accent)" d="M20 30l22 20-22 20" /><path stroke="currentColor" d="M54 72h27" /></svg></span>;

/** Tells the time in the way that was chosen: like the device, or always with 24 or 12 hours. */
function Clock() {
  const { clock } = useSettings();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => { clearTimeout(timer); setNow(new Date()); timer = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 20); };
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);
  const hourCycle = hourCycleOf(clock);
  const time = new Intl.DateTimeFormat('en-GB', { hour: hourCycle.startsWith('h2') ? '2-digit' : 'numeric', minute: '2-digit', hourCycle: hourCycle as 'h23' }).formatToParts(now).filter((p) => ['hour', 'literal', 'minute'].includes(p.type)).map((p) => p.value).join('').trim();
  return (
    <div data-part="clock" className="clock">
      <p>{new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(now)}</p>
      <time data-part="digits" dateTime={now.toISOString()} aria-label={time}>{[...time].map((c, i, all) => <span key={all.length - i} aria-hidden="true"><i key={c}>{c}</i></span>)}</time>
    </div>
  );
}

const Folder = () => <span className="icon system dark" aria-hidden="true"><svg viewBox="0 0 100 100"><path d="M6 24a9 9 0 0 1 9-9h19a9 9 0 0 1 7 3.300l5.200 6.200H85a9 9 0 0 1 9 9V60H6Z" fill="color-mix(in srgb, var(--accent), #5a1c10 38%)" /><rect x="6" y="35" width="88" height="49" rx="10" fill="var(--accent)" /></svg></span>;

const Leaf = () => <span className="icon system dark" aria-hidden="true"><svg viewBox="0 0 100 100"><path d="M20 12h44l18 18v50a9 9 0 0 1-9 9H29a9 9 0 0 1-9-9Z" fill="var(--accent)" /><path d="M64 12v12a6 6 0 0 0 6 6h12Z" fill="color-mix(in srgb, var(--accent), #5a1c10 38%)" /><path d="M35 48h32M35 65h20" stroke="#2a1638" strokeWidth="8" strokeLinecap="round" /></svg></span>;

const Angles = () => <span className="icon system dark" aria-hidden="true"><svg viewBox="0 0 100 100" fill="none" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round"><path stroke="var(--accent)" d="M30 28L8 50l22 22M70 28l22 22-22 22" /><path stroke="currentColor" d="M58 18L42 82" /></svg></span>;

/** What Docker's icon in the dock offers besides opening it. It asks every time, and shows what was so before meanwhile. */
let dockerRan = { runs: true, control: true };
function DockerChoices({ onWish }: { onWish: (wish: Wish) => void }) {
  const [{ runs, control }, setNow] = useState(dockerRan);
  useEffect(() => { let gone = false; asker('docker')<{ state: DockerState; control: boolean }>('state').then(({ state, control }) => { dockerRan = { runs: state === 'running', control }; if (!gone) setNow(dockerRan); }, () => {}); return () => { gone = true; }; }, []);
  const choice = (wish: Wish, name: string) => <button type="button" role="menuitem" onClick={() => onWish(wish)}>{name}</button>;
  return <>{runs && choice('clean', 'Clean up…')}{control && (runs ? choice('stop', 'Stop Docker…') : choice('start', 'Start Docker'))}</>;
}
const Pulse = () => <span className="icon system dark" aria-hidden="true"><svg viewBox="0 0 100 100" fill="none" stroke="var(--accent)" strokeWidth="9.500" strokeLinecap="round" strokeLinejoin="round"><path d="M7 53h19l13-30 21 56 13-26h20" /></svg></span>;

/** The windows that only the admin may open: what they are called, and what is said to anybody else. */
const WINDOWS: Record<Win, { name: string; icon: () => ReactNode; about: string; noPassword: string }> = {
  files: { name: 'Files', icon: Folder, about: 'The files of this computer are only for the admin.', noPassword: 'The files are only for the admin. Set a password on the computer first: homeport password' },
  notes: { name: 'Notes', icon: Leaf, about: 'The notes on this computer are only for the admin.', noPassword: 'The notes are only for the admin. Set a password on the computer first: homeport password' },
  code: { name: 'Code', icon: Angles, about: 'Code can read, change and run everything on this computer that you can. It is only for the admin.', noPassword: 'Code is only for the admin. Set a password on the computer first: homeport password' },
  terminal: { name: 'Terminal', icon: Prompt, about: 'The terminal can do everything on this computer that you can. It is only for the admin.', noPassword: 'The terminal is only for the admin. Set a password on the computer first: homeport password' },
  computer: { name: 'Computer', icon: Pulse, about: 'How this computer is doing, and what runs on it, is only for the admin.', noPassword: 'This is only for the admin. Set a password on the computer first: homeport password' },
  docker: { name: 'Docker', icon: Whale, about: 'Docker on this computer is only for the admin.', noPassword: 'Docker is only for the admin. Set a password on the computer first: homeport password' },
};
/** The name and picture of what is not an app, by its name in the dock. */
const own = (id: string) => (id === '@settings' ? { name: 'Settings', icon: Gear } : WINDOWS[id.slice(1) as Win]);
const Failure = ({ children }: { children: string }) => <pre role="alert" className="failure" dir="auto">{children}</pre>;

function SignIn({ open, about, onClose, onDone }: { open: boolean; about: string; onClose: () => void; onDone: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setError(null); dialog.current?.showModal(); } else dialog.current?.close(); }, [open]);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    setError(null);
    try {
      await send('/api/login', Object.fromEntries(new FormData(form)));
      form.reset();
      await onDone();
      onClose();
    } catch (problem) { setError((problem as Error).message); } finally { setBusy(false); }
  };
  return (
    <dialog ref={dialog} aria-labelledby="sign-in" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <h2 id="sign-in">Sign in</h2>
        <p>{about}</p>
        <label>Username<input name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" required /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        {error && <Failure>{error}</Failure>}
        <div className="buttons"><button type="button" className="quiet" onClick={onClose}>Cancel</button><button className="main" disabled={busy}>Sign in</button></div>
      </form>
    </dialog>
  );
}

/** Starting and stopping, with what is on its way right now. */
function useApps(view: View | null, refresh: () => Promise<void>) {
  const [doing, setDoing] = useState<Record<string, AppState>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});
  const control = async (id: string, what: 'start' | 'stop') => {
    const without = <T,>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== id));
    setDoing((d) => ({ ...d, [id]: what === 'start' ? 'starting' : 'stopping' }));
    setFailed(without);
    let fine = true;
    try { await send(`/api/apps/${id}/${what}`); } catch (error) { fine = false; setFailed((f) => ({ ...f, [id]: (error as Error).message })); }
    await refresh();
    setDoing(without);
    return fine;
  };
  const apps = (view?.apps ?? []).map((a) => { const state = doing[a.id] ?? a.state; return { ...a, state, error: failed[a.id] ?? (state === 'stopped' ? a.error : null) }; });
  return { apps, control };
}

/** The strongest colour of a picture, for the moment in which its app fills the screen. */
function colorOf(img: HTMLImageElement | null) {
  try {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    c.drawImage(img!, 0, 0, 12, 12);
    const { data } = c.getImageData(0, 0, 12, 12);
    let [r, g, b, all] = [0, 0, 0, 0];
    for (let i = 0; i < data.length; i += 4) { const [x, y, z] = [data[i]!, data[i + 1]!, data[i + 2]!]; const w = ((data[i + 3]! / 255) * (8 + Math.max(x, y, z) - Math.min(x, y, z))) ** 1.5; r += x * w; g += y * w; b += z * w; all += w; }
    return all ? `rgb(${Math.round(r / all)} ${Math.round(g / all)} ${Math.round(b / all)})` : null;
  } catch { return null; }
}

const useWidth = () => { const [w, set] = useState(innerWidth); useEffect(() => { const on = () => set(innerWidth); addEventListener('resize', on); return () => removeEventListener('resize', on); }, []); return w; };

/** What has an address of its own, so that the back button of a phone closes it. */
const placeOf = (what: Open) => (what === 'settings' || isWindow(what) ? what : null);
const placeNow = () => (location.pathname.startsWith('/apps/') ? null : placeOf(location.hash.slice(1) as Open));
function useOpen() {
  const [open, setOpen] = useState<{ what: Open; menuOf: string | null; menuIn: 'dock' | 'apps' }>(() => ({ what: placeNow(), menuOf: null, menuIn: 'dock' }));
  useEffect(() => {
    // Opened by its address: a step before it, so that closing it leads to the desktop.
    if (placeNow() && !(history.state as { own?: boolean } | null)?.own) { const { hash } = location; history.replaceState(null, '', location.pathname); history.pushState({ own: true, deep: 1 }, '', hash); }
    const back = () => setOpen((o) => { const what = placeNow(); return what ? { ...o, what, menuOf: null } : placeOf(o.what) ? { ...o, what: null, menuOf: null } : o; });
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, []);
  const show = useCallback((what: Open, menuOf: string | null = null, menuIn: 'dock' | 'apps' = 'dock') => {
    const [there, next] = [placeNow(), placeOf(what)];
    const deep = (history.state as { deep?: number } | null)?.deep ?? 1;
    // Every folder, note and file is a step of its own, and closing goes back over all of them.
    if (next && (!there || (['files', 'notes', 'code', 'computer', 'docker'].includes(there) && next !== there))) history.pushState({ own: true, deep: there ? deep + 1 : 1 }, '', `#${next}`);
    else if (next && next !== there) history.replaceState(history.state, '', `#${next}`);
    if (!next && there) { if ((history.state as { own?: boolean } | null)?.own) history.go(-deep); else history.replaceState(null, '', location.pathname); }
    setOpen({ what, menuOf, menuIn });
  }, []);
  return { ...open, show };
}

function App() {
  const { view, lost, refresh } = useView();
  const { apps, control } = useApps(view, refresh);
  const chosen = useSettings();
  const { what: open, menuOf, menuIn, show } = useOpen();
  /** The menu of an icon in "All apps" lies over them, and leads back there. */
  const overApps = open === 'menu' && menuIn === 'apps';
  const [signIn, setSignIn] = useState<{ about: string; then?: Win } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const width = useWidth();
  const [Terminal, setTerminal] = useState<typeof import('./Terminal.tsx').Terminal | null>(null);
  const [Files, setFiles] = useState<typeof import('./Files.tsx').Files | null>(null);
  const [Notes, setNotes] = useState<typeof import('./Notes.tsx').Notes | null>(null);
  const [Code, setCode] = useState<typeof import('./Code.tsx').Code | null>(null);
  const [Computer, setComputer] = useState<typeof import('./Computer.tsx').Computer | null>(null);
  const [Docker, setDocker] = useState<typeof import('./Docker.tsx').Docker | null>(null);
  const dockerWish = useRef<Wish | null>(null);
  const noteToOpen = useRef<string | null>(null);
  const codeToOpen = useRef<{ path: string; folder: boolean } | null>(null);
  const folderToOpen = useRef<{ folder: string; file?: string } | null>(null);
  const shellFolder = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const splash = useRef<HTMLDivElement>(null);
  const desktop = useRef<Desktop | null>(null);
  const away = /^\/apps\/([^/]+)/.exec(location.pathname)?.[1] ?? null;

  useEffect(() => { if (!note) return; const timer = setTimeout(() => setNote(null), 6000); return () => clearTimeout(timer); }, [note]);
  useEffect(() => { const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && open && !isWindow(open)) show(overApps ? 'apps' : null); }; addEventListener('keydown', key); return () => removeEventListener('keydown', key); }, [open, overApps, show]);
  // The keyboard goes into what was opened, and back to where it was afterwards.
  const cameFrom = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) { if (document.activeElement === document.body) cameFrom.current?.focus({ preventScroll: true }); cameFrom.current = null; return; }
    if (document.activeElement !== document.body) cameFrom.current ??= document.activeElement as HTMLElement;
    if (open === 'terminal') return; // it takes the keyboard itself
    const timer = setTimeout(() => root.current?.querySelector<HTMLElement>(`[data-part="${open}"] :is(h2, a, button:enabled)`)?.focus({ preventScroll: true }), 280);
    return () => clearTimeout(timer);
  }, [open]);
  const terminal = view?.terminal ?? null;
  const files = view?.files ?? null;
  const notes = view?.notes ?? null;
  const code = view?.code ?? null;
  const computer = view?.computer ?? null;
  const docker = view?.docker ?? null;
  const doors = { terminal, files, notes, code, computer, docker };
  const windows = (['files', 'notes', 'code', 'terminal', 'computer', 'docker'] as const).filter((win) => doors[win]);
  useEffect(() => { if (terminal === 'open' && !away) void import('./Terminal.tsx').then((m) => setTerminal(() => m.Terminal), () => {}); }, [terminal, away]);
  useEffect(() => { if (files === 'open' && !away) void import('./Files.tsx').then((m) => setFiles(() => m.Files), () => {}); }, [files, away]);
  useEffect(() => { if (notes === 'open' && !away) void import('./Notes.tsx').then((m) => setNotes(() => m.Notes), () => {}); }, [notes, away]);
  useEffect(() => { if (code === 'open' && !away) void import('./Code.tsx').then((m) => setCode(() => m.Code), () => {}); }, [code, away]);
  useEffect(() => { if (computer === 'open' && !away) void import('./Computer.tsx').then((m) => setComputer(() => m.Computer), () => {}); }, [computer, away]);
  useEffect(() => { if (docker === 'open' && !away) void import('./Docker.tsx').then((m) => setDocker(() => m.Docker), () => {}); }, [docker, away]);
  const canLogin = view?.canLogin ?? false;
  const askFor = useCallback((win: Win) => { if (canLogin) setSignIn({ about: WINDOWS[win].about, then: win }); else setNote(WINDOWS[win].noPassword); }, [canLogin]);
  // Signed out meanwhile, or the address was opened directly.
  const shut = isWindow(open) ? doors[open] : 'open';
  useEffect(() => { if (view && isWindow(open) && shut !== 'open') { show(null); if (shut === 'locked') askFor(open); } }, [view, open, shut, show, askFor]);
  const signedOut = useCallback(() => void refresh(), [refresh]);
  // Coming back with the back button can show this page exactly as it was left.
  useEffect(() => { const back = (e: PageTransitionEvent) => { if (e.persisted) { setLeaving(false); splash.current!.hidden = true; void refresh(); } }; addEventListener('pageshow', back); return () => removeEventListener('pageshow', back); }, [refresh]);

  /** The app grows out of its icon until it fills the screen, and then it is there. */
  const enter = (app: AppView) => {
    const address = `/apps/${app.id}/`;
    const from = [...root.current!.querySelectorAll<HTMLElement>(`[data-app="${CSS.escape(app.id)}"] .icon`)].find((i) => i.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    if (!from || !settings().motion) { location.assign(address); return; }
    const box = from.getBoundingClientRect();
    const el = splash.current!;
    el.style.background = colorOf(from.querySelector('img')) ?? 'var(--accent)';
    document.documentElement.style.setProperty('--edge', el.style.background);
    el.replaceChildren(from.cloneNode(true));
    el.hidden = false;
    setLeaving(true);
    el.animate([{ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, borderRadius: `${box.width * 0.24}px` }, { left: 0, top: 0, width: '100%', height: '100%', borderRadius: 0 }], { duration: 440, easing: 'cubic-bezier(.3,.9,.25,1)', fill: 'both' });
    setTimeout(() => location.assign(address), 360);
  };
  const start = async (app: AppView, thenOpen: boolean) => {
    if (await control(app.id, 'start')) { if (thenOpen) enter(app); } else if (!away) show('control');
  };
  const launch = (app: AppView) => {
    if (app.state === 'starting' || app.state === 'stopping' || leaving) return;
    if (app.state === 'running') { enter(app); return; }
    if (app.canStart) { show(null); void start(app, true); return; }
    if (!view?.admin && view?.canLogin) setSignIn({ about: `${app.name} isn't running. Sign in to start it.` });
    else setNote(view?.admin ? `${app.name} isn't running, and the config does not say how to start it.` : `${app.name} isn't running. Start it on the computer.`);
  };
  const choose = (id: string) => {
    if (id === '@apps') show(open === 'apps' ? null : 'apps');
    else if (id === '@settings') show(open === 'settings' ? null : 'settings');
    else if (isWindow(id.slice(1)) && id.startsWith('@')) { const win = id.slice(1) as Win; if (doors[win] === 'locked') askFor(win); else show(open === win ? null : win); }
    else { const app = apps.find((a) => a.id === id); if (app) launch(app); }
  };

  // ---------- widgets
  const chosenWidgets = useArrangement();
  const boss = Boolean(view?.admin) && !away;
  const widgets = boss ? chosenWidgets.filter((id) => {
    const { kind, of } = partsOf(id)!;
    return kind === 'app' ? apps.some((a) => a.id === of && a.widget) : { computer, docker, note: notes, folder: files }[kind] === 'open';
  }) : [];
  const openWidget = (id: string, file?: { name: string; folder: boolean }) => {
    const { kind, of } = partsOf(id)!;
    if (kind === 'computer' || kind === 'docker') show(kind);
    else if (kind === 'note') { noteToOpen.current = of; show('notes'); }
    else if (kind === 'folder') { folderToOpen.current = file?.folder ? { folder: `${of.replace(/\/$/, '')}/${file.name}` } : { folder: of, ...(file && showsAs(file.name) && { file: file.name }) }; show('files'); }
    else { const app = apps.find((a) => a.id === of); if (app) launch(app); }
  };

  // ---------- notifications
  const { news, setNews, load: loadNews, now: told, next: nextNotice } = useNews(view?.news ?? 0, boss);
  useEffect(() => { if (open === 'control' && boss) void loadNews(); }, [open, boss, loadNews, view?.news]);
  const telling = told !== null && open !== 'control';
  useEffect(() => { if (told && open === 'control') nextNotice(); }, [told, open, nextNotice]); // it is in the list there
  const pictureOf = (t: Pick<Told, 'by' | 'app'>) => { const app = apps.find((a) => a.id === t.app); return app ? <Icon app={app} /> : t.by === 'computer' ? <Pulse /> : t.by === 'docker' ? <Whale /> : t.by === 'command' ? <Prompt /> : <Gear />; };
  const openTold = (t: Told) => {
    const app = apps.find((a) => a.id === t.app);
    if (t.to === '/#computer' && computer === 'open') show('computer');
    else if (t.to === '/#docker' && docker === 'open') show('docker');
    else if (app && t.by === 'apps') show('control');
    else if (app && t.to === `/apps/${app.id}/`) launch(app);
    else if (app) location.assign(t.to);
    else show('control');
  };

  // ---------- the dock
  const chosenDock = useDock();
  const room = dockRoom(width);
  const hidden = useHidden();
  const [shownApps, shownWindows] = [apps.filter((a) => !hidden.includes(a.id)), windows.filter((win) => !hidden.includes(`@${win}`))];
  const docked = dockFor(chosenDock, shownApps.map((a) => a.id), shownWindows.map((win) => `@${win}`), room);
  /** Puts it at a place in the dock, or with null takes it out. */
  const dock = (id: string, at: number | null) => {
    const next = placed(chosenDock, docked, id, at, room);
    if (next) chooseDock(next); else setNote('The dock is full on this screen. Take something out of it first.');
  };

  const latest = useRef({ choose, show, dock });
  latest.current = { choose, show, dock };
  const starting = apps.filter((a) => a.state === 'starting').map((a) => a.id);
  const model: Model = { open, menuOf, overApps, room, settings: chosen, starting: new Set(starting), away: Boolean(away && view), leaving, telling };
  useLayoutEffect(() => {
    const css = document.documentElement.style;
    const font = FONTS.find((f) => f.id === chosen.font)!;
    css.setProperty('--font', `'${font.family}'`);
    css.setProperty('--gap', `${font.gap}em`);
    css.setProperty('--clock', { light: '300', regular: '560', bold: '780' }[chosen.weight]!);
    css.setProperty('--accent', ACCENTS.find((a) => a.id === chosen.accent)!.color);
    document.documentElement.toggleAttribute('data-calm', !chosen.motion);
  }, [chosen]);
  useLayoutEffect(() => {
    if (desktop.current) desktop.current.sync(model);
    else desktop.current = new Desktop(root.current!, canvas.current!, model, { open: (what, of, where) => latest.current.show(what, of, where), dock: (id, at) => latest.current.dock(id, at), choose: (id) => latest.current.choose(id), arrange: (ids) => { const shown = [...document.querySelectorAll<HTMLElement>('[data-widget]')].map((el) => el.dataset.widget!); arrange([...ids, ...arrangement().filter((id) => !shown.includes(id))]); } });
  });
  useEffect(() => () => { desktop.current?.end(); desktop.current = null; }, []);

  const link = (app: AppView) => ({ href: `/apps/${app.id}/`, draggable: false, 'data-app': app.id, onClick: (e: MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); launch(app); } });
  const chosenApp = apps.find((a) => a.id === menuOf);
  const awayApp = apps.find((a) => a.id === away);
  const name = view?.name ?? '';
  const notices = (
    <>
      {lost && <p role="status">The computer can't be reached. Trying again…</p>}
      {view?.problem && open !== 'settings' && <p role="alert">{view.problem}</p>}
      {note && <p role="status">{note}</p>}
    </>
  );
  return (
    <div ref={root} className="desk" data-widgets={widgets.length ? '' : undefined}>
      <canvas ref={canvas} aria-hidden="true" />
      <FolderColour />
      <div data-part="safe" className="safe" />
      {view && (
        <>
          <header className="bar">
            {away ? <a href="/" dir="auto">{name}</a> : <h1 dir="auto">{name}</h1>}
            {!away && <button type="button" data-part="toggle" aria-label="Control centre" aria-expanded={open === 'control'} onClick={() => show(open === 'control' ? null : 'control')}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="7.6" rx="3.8" /><rect x="2" y="13.4" width="20" height="7.6" rx="3.8" /><circle cx="6" cy="6.8" r="1.6" fill="currentColor" /><circle cx="18" cy="17.2" r="1.6" fill="currentColor" /></svg></button>}
          </header>
          {away ? <AwayCard app={awayApp} view={view} onStart={() => void (awayApp && start(awayApp, false))} onSignIn={() => setSignIn({ about: 'To start and stop apps on this computer.' })} /> : (
            <>
              <Clock />
              {widgets.length > 0 && <Widgets ids={widgets} apps={apps} on={!isWindow(open) && open !== 'apps' && !overApps} onShape={() => desktop.current?.collect()} onOpen={openWidget} onSignedOut={signedOut} />}
              <nav data-part="apps" data-panel className="apps" aria-label="All apps" inert={open !== 'apps' && !overApps}>
                {shownApps.map((a) => <a key={a.id} data-tile={a.id} {...link(a)}><Icon app={a} /><b dir="auto">{a.name}</b><small>{a.state === 'running' ? '\u00a0' : STATES[a.state]}</small></a>)}
                {shownWindows.map((win) => { const { name: title, icon: Sign } = WINDOWS[win]; return <button key={win} type="button" data-tile={`@${win}`} onClick={() => choose(`@${win}`)}><Sign /><b>{title}</b><small>{'\u00a0'}</small></button>; })}
                <button type="button" data-tile="@settings" onClick={() => show('settings')}><Gear /><b>Settings</b><small>{'\u00a0'}</small></button>
              </nav>
              {Terminal && terminal === 'open' && <Terminal open={open === 'terminal'} accent={ACCENTS.find((a) => a.id === chosen.accent)!.color} folder={shellFolder} onClose={() => show(null)} />}
              {Files && files === 'open' && <Files open={open === 'files'} wanted={folderToOpen} terminal={terminal === 'open'} onTerminal={(folder) => { shellFolder.current = folder; show('terminal'); }} onNote={notes === 'open' ? (path) => { noteToOpen.current = path; show('notes'); } : null} onCode={code === 'open' ? (path, folder) => { codeToOpen.current = { path, folder }; show('code'); } : null} onClose={() => show(null)} onSignedOut={signedOut} />}
              {Notes && notes === 'open' && <Notes open={open === 'notes'} wanted={noteToOpen} onClose={() => show(null)} onSignedOut={signedOut} />}
              {Code && code === 'open' && <Code open={open === 'code'} wanted={codeToOpen} terminal={terminal === 'open'} accent={ACCENTS.find((a) => a.id === chosen.accent)!.color} onTerminal={(folder) => { shellFolder.current = folder; show('terminal'); }} onClose={() => show(null)} onSignedOut={signedOut} />}
              {Computer && computer === 'open' && <Computer open={open === 'computer'} apps={apps} onTerminal={terminal === 'open' ? () => show('terminal') : null} onChanged={signedOut} onClose={() => show(null)} onSignedOut={signedOut} />}
              {Docker && docker === 'open' && <Docker open={open === 'docker'} wish={dockerWish} accent={ACCENTS.find((a) => a.id === chosen.accent)!.color} onCode={code === 'open' ? (path) => { codeToOpen.current = { path, folder: false }; show('code'); } : null} onClose={() => show(null)} onSignedOut={signedOut} />}
              <nav className="dock" aria-label="Dock" inert={(open === 'settings' && width < 940) || (isWindow(open) && fills())}>
                {docked.map((id) => {
                  const a = apps.find((app) => app.id === id);
                  if (a) return <a key={id} data-dock={id} data-name={a.name} data-state={a.state} aria-label={`${a.name}, ${STATES[a.state].toLowerCase()}`} {...link(a)}><Icon app={a} /><u /></a>;
                  const { name: title, icon: Sign } = own(id);
                  return <button key={id} type="button" data-dock={id} data-name={title} aria-label={title} aria-expanded={`@${open}` === id} onClick={() => choose(id)}><Sign /></button>;
                })}
                <button type="button" data-dock="@apps" data-name="All apps" aria-label="All apps" aria-expanded={open === 'apps'} onClick={() => choose('@apps')}><Grid /></button>
              </nav>
              <div data-part="tip" className="tip" aria-hidden="true" />
              <div data-part="menu" data-panel className="menu" role="menu" aria-label={menuOf ? (chosenApp?.name ?? own(menuOf).name) : undefined} inert={open !== 'menu'}>
                {chosenApp ? <>
                  <button type="button" role="menuitem" onClick={() => { show(null); launch(chosenApp); }}>{chosenApp.state === 'stopped' && chosenApp.canStart ? 'Start and open' : 'Open'}</button>
                  {chosenApp.state === 'stopped' && chosenApp.canStart && <button type="button" role="menuitem" onClick={() => { show(null); void start(chosenApp, false); }}>Start</button>}
                  {chosenApp.state === 'running' && chosenApp.canStop && <button type="button" role="menuitem" onClick={() => { show(null); void control(chosenApp.id, 'stop'); }}>Stop</button>}
                  {chosenApp.widget && (chosenWidgets.includes(`app:${chosenApp.id}`) ? <button type="button" role="menuitem" onClick={() => { show(null); takeWidget(`app:${chosenApp.id}`); }}>Take its widget away</button> : <button type="button" role="menuitem" onClick={() => { show(null); putWidget(`app:${chosenApp.id}`); }}>Put its widget here</button>)}
                </> : menuOf && <button type="button" role="menuitem" onClick={() => choose(menuOf)}>Open</button>}
                {menuOf === '@docker' && docker === 'open' && <DockerChoices onWish={(wish) => { dockerWish.current = wish; show('docker'); }} />}
                {menuOf && <button type="button" role="menuitem" onClick={() => { show(overApps ? 'apps' : null); dock(menuOf, docked.includes(menuOf) ? null : docked.length); }}>{docked.includes(menuOf) ? 'Remove from dock' : 'Add to dock'}</button>}
                {menuOf && menuOf !== '@settings' && <button type="button" role="menuitem" onClick={() => { show(overApps ? 'apps' : null); hide(menuOf); setNote(`${chosenApp?.name ?? own(menuOf).name} is hidden. You find it in the ${chosenApp ? 'control centre and the ' : ''}settings.`); }}>Hide</button>}
                {chosenApp && !view.admin && view.canLogin && <button type="button" role="menuitem" onClick={() => { show(null); setSignIn({ about: 'To start and stop apps on this computer.' }); }}>Sign in…</button>}
              </div>
              <section data-part="control" data-panel className="control" role="dialog" aria-label="Control centre" inert={open !== 'control'}>
                <div className="rows">
                  {open === 'control' && <div className="told">{notices}</div>}
                  {apps.map((a) => {
                    const up = a.state === 'running' || a.state === 'starting';
                    return <div key={a.id} className="row" data-app={a.id}><a className="opens" {...link(a)} data-app={undefined}><Icon app={a} /><span className="words"><b dir="auto">{a.name}</b><small>{STATES[a.state]}{hidden.includes(a.id) && ', hidden'}</small></span></a>{view.admin && <Switch on={up} label={a.name} busy={a.state === 'starting' || a.state === 'stopping'} disabled={up ? !a.canStop : !a.canStart} onChange={() => void (a.state === 'running' ? control(a.id, 'stop') : start(a, false))} />}{a.error && <Failure>{a.error}</Failure>}</div>;
                  })}
                  {!apps.length && <p>{NO_APPS}</p>}
                  {boss && news && <Happened news={news} apps={apps} picture={pictureOf} onNews={setNews} onOpen={openTold} />}
                </div>
                {!view.canLogin && !view.admin && <p>To start and stop apps {windows.length > 0 && `and open ${new Intl.ListFormat('en-GB').format(windows.map((win) => ({ files: 'your files', notes: 'your notes', code: 'your code', terminal: 'the terminal', computer: 'the window about this computer', docker: 'Docker' })[win]))} `}from here, set a password on the computer: <code>homeport password</code></p>}
                <footer>
                  <button type="button" className="quiet" onClick={() => show('settings')}>Settings</button>
                  {view.admin ? <button type="button" className="quiet" onClick={() => void leaveDevice().then(() => send('/api/logout')).then(refresh, refresh)}>Sign out</button> : view.canLogin && <button type="button" className="main" onClick={() => setSignIn({ about: 'To start and stop apps on this computer.' })}>Sign in</button>}
                </footer>
              </section>
              {boss && <Notice now={telling ? told : null} over={isWindow(open)} picture={pictureOf} onOpen={openTold} onOver={nextNotice} />}
              <SettingsPanel open={open === 'settings'} hidden={hidden.flatMap((id) => { const app = apps.find((a) => a.id === id); return app ? [{ id, name: app.name, picture: <Icon app={app} /> }] : windows.some((win) => `@${win}` === id) ? [{ id, name: own(id).name, picture: own(id).icon() }] : []; })} onOpen={choose} terminal={terminal === 'open'} widgets={boss ? { computer: computer === 'open', docker: docker === 'open', notes: notes === 'open', files: files === 'open', apps } : null} onClose={() => show(null)} />
            </>
          )}
        </>
      )}
      <div className="notes" data-still>
        {open !== 'control' && notices}
        {view && !view.apps.length && !away && !open && <p>{NO_APPS}</p>}
      </div>
      <SignIn open={signIn !== null} about={signIn?.about ?? ''} onClose={() => setSignIn(null)} onDone={async () => { await refresh(); if (signIn?.then) show(signIn.then); }} />
      <div ref={splash} className="splash" hidden aria-hidden="true" />
    </div>
  );
}

/** What stands at the address of an app that does not answer. It opens by itself once the app is there. */
function AwayCard({ app, view, onStart, onSignIn }: { app: AppView | undefined; view: View; onStart: () => void; onSignIn: () => void }) {
  const wasAway = useRef(false);
  const state = view.apps.find((a) => a.id === app?.id)?.state;
  useEffect(() => {
    if (state && state !== 'running') wasAway.current = true;
    else if (state && wasAway.current) location.reload();
  }, [state]);
  let inside: ReactNode;
  if (!app) inside = <><h1>There is no app here</h1><p>The address may be misspelled, or the app was taken out of the config.</p><a className="main" href="/">Back to {view.name}</a></>;
  else {
    const up = state === 'running'; const starting = app.state === 'starting'; const signIn = !view.admin && view.canLogin && !up;
    inside = (
      <>
        <span className={starting ? 'hopping' : undefined}><Icon app={app} /></span>
        <h1><bdi>{app.name}</bdi> {starting ? 'is starting' : up ? 'did not answer' : "isn't running"}</h1>
        <p>{starting ? 'It opens here as soon as it is ready.' : up ? 'It runs, but this page could not be loaded.' : view.admin ? (app.canStart ? 'Start it, and it opens here.' : 'Start it on the computer. The config does not say how to do that from here.') : signIn ? 'Start it on the computer, or sign in to start it from here.' : 'Start it on the computer. This page opens it as soon as it is there.'}</p>
        {up ? <button type="button" className="main" onClick={() => location.reload()}>Try again</button> : app.state === 'stopped' && app.canStart && <button type="button" className="main" onClick={onStart}>Start</button>}
        {signIn && <button type="button" className="main" onClick={onSignIn}>Sign in</button>}
        {app.error && <Failure>{app.error}</Failure>}
      </>
    );
  }
  return <main data-part="card" data-panel className="card">{inside}</main>;
}

if (import.meta.env.PROD) navigator.serviceWorker?.register('/sw.js').catch(() => {});
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
