import { type DragEvent, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type Item, type Listing, type Place, type Places, showsAs } from '../shared/files.ts';
import { Preview, type PreviewActs, Thumb } from './Preview.tsx';
import { Switch } from './Settings.tsx';
import { Draw, type Drawn, Picture } from './drawings.tsx';
import { clamp } from './motion.ts';
import { hourCycleOf, useSettings } from './settings.ts';
import { uploads, useUploads } from './uploads.ts';
import { useWindow } from './window.ts';

// ---------- talking to the computer
class Failed extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
async function ask<T>(what: string, json?: object): Promise<T> {
  const answer = await fetch(`/api/files/${what}`, json && { method: 'POST', body: JSON.stringify(json), headers: { 'Content-Type': 'application/json' } }).catch(() => { throw new Failed(0, 'The computer cannot be reached.'); });
  if (!answer.ok) throw new Failed(answer.status, ((await answer.json().catch(() => ({}))) as { error?: string }).error ?? 'Something went wrong.');
  return (await answer.json()) as T;
}
const look = (folder: string) => ask<Listing>(`list?${new URLSearchParams({ path: folder })}`);
async function download(paths: string[]) {
  const which = new URLSearchParams(paths.length === 1 ? { path: paths[0]! } : { bundle: (await ask<{ id: string }>('bundle', { paths })).id });
  await ask(`download?${which}&look=1`); // the browser itself would not say what is wrong
  const a = document.createElement('a');
  a.href = `/api/files/download?${which}`;
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
}

// ---------- paths and words
const join = (folder: string, name: string) => (folder.endsWith('/') ? folder : `${folder}/`) + name;
const parentOf = (folder: string) => folder.slice(0, folder.lastIndexOf('/')) || '/';
const isIn = (inner: string, outer: string) => inner === outer || inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`);
const closest = (folder: string, places: Place[]) => places.filter((p) => isIn(folder, p.path)).sort((a, b) => b.path.length - a.path.length)[0];
/** The way to a folder, from the home folder, a drive or the top of the computer. */
function wayTo(folder: string, places: Place[]) {
  const from = closest(folder, places.filter((p) => ['home', 'cloud', 'drive', 'computer'].includes(p.kind)));
  if (!from) return [];
  const way = [{ name: from.name, path: from.path }];
  for (const name of folder.slice(from.path.length).split('/').filter(Boolean)) way.push({ name, path: join(way.at(-1)!.path, name) });
  return way;
}
const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
function sizeOf(bytes: number) {
  if (bytes < 1000) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const step = Math.min(4, Math.floor(Math.log10(bytes) / 3));
  const value = bytes / 1000 ** step;
  return `${number.format(value < 10 && step > 1 ? value : Math.round(value))} ${['', 'KB', 'MB', 'GB', 'TB'][step]}`;
}
const things = (n: number, what = 'item') => `${n} ${what}${n === 1 ? '' : 's'}`;
const amount = (item: Item) => (!item.folder ? sizeOf(item.size) : item.count === null ? '' : things(item.count));
function dayOf(ms: number, hourCycle: string) {
  const [then, now] = [new Date(ms), new Date()];
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(then).setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return `Today, ${new Intl.DateTimeFormat('en-GB', { hour: hourCycle.startsWith('h2') ? '2-digit' : 'numeric', minute: '2-digit', hourCycle: hourCycle as 'h23' }).format(then)}`;
  if (days === 1) return 'Yesterday';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', ...(then.getFullYear() !== now.getFullYear() && { month: 'short', year: 'numeric' }) }).format(then);
}
const small = (text: string) => text.replace(/^[TY]/, (c) => c.toLowerCase());

// ---------- how the list looks, kept on each device
type By = 'name' | 'changed' | 'size';
interface Look { tiles: boolean; by: By; down: boolean; hidden: boolean }
const KEY = 'homeport files';
function readLook(): Look {
  let s: Partial<Look> = {};
  try { s = (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as Partial<Look>; } catch { /* starts anew */ }
  return { tiles: s.tiles === true, by: s.by === 'changed' || s.by === 'size' ? s.by : 'name', down: s.down === true, hidden: s.hidden === true };
}
const abc = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const inOrder = (items: Item[], { by, down, hidden }: Look) => items.filter((i) => hidden || !i.hidden).sort((a, b) => Number(b.folder) - Number(a.folder) || (by === 'name' ? 0 : by === 'changed' ? a.changed - b.changed : (a.folder ? (a.count ?? 0) - (b.count ?? 0) : a.size - b.size)) * (down ? -1 : 1) || abc.compare(a.name, b.name) * (by === 'name' && down ? -1 : 1));
/** So many are drawn at first. More would make a phone slow. */
const MANY = 1000;

/** What the browser remembers for each step, so that its back button leads through the folders. */
interface Step { own?: boolean; deep?: number; folder?: string; from?: string; /** The name of the file that is shown large. */ file?: string }
const step = () => (history.state ?? {}) as Step;
const isHere = () => location.hash === '#files';

type Asked = { what: 'menu'; item: Item; x: number; y: number } | { what: 'look'; x: number; y: number } | { what: 'name'; item: Item | null } | { what: 'trash'; names: string[] } | { what: 'move'; names: string[] };

export function Files({ open, terminal, onTerminal, onClose, onSignedOut }: { open: boolean; terminal: boolean; onTerminal: (folder: string) => void; onClose: () => void; onSignedOut: () => void }) {
  const { clock } = useSettings();
  const hourCycle = useMemo(() => hourCycleOf(clock), [clock]);
  const frame = useRef<HTMLElement>(null);
  const { phone, full, setFull, drag, bar } = useWindow(frame, open);
  const [places, setPlaces] = useState<Place[]>([]);
  /** Where this is: a path, or '' for the places to start from, which only a phone shows by themselves. */
  const [at, setAt] = useState<{ folder: string; from: string | undefined; deep: number; file: string | undefined }>({ folder: '', from: undefined, deep: 1, file: undefined });
  const [furthest, setFurthest] = useState(1);
  const [items, setItems] = useState<{ folder: string; all: Item[] } | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [how, setHow] = useState(readLook);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [picking, setPicking] = useState(false);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [over, setOver] = useState(false);
  const [all, setAll] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const lately = useRef(new Map<string, { all: Item[]; text: string; top: number }>());
  const anchor = useRef<string | null>(null);
  const press = useRef('mouse');
  const home = places[0]?.path;
  const folder = at.folder || (phone ? '' : (home ?? ''));

  const now = useRef(folder);
  now.current = folder;

  // ---------- where to
  const arrive = useCallback(() => { const s = step(); setAt({ folder: s.folder ?? '', from: s.from, deep: s.deep ?? 1, file: s.file }); setPicked(new Set()); setPicking(false); setAsked(null); setAll(false); }, []);
  const go = useCallback((to: string, instead = false) => {
    const s = step();
    if (to === now.current) { setAsked(null); return; }
    const next: Step = instead ? { ...s, folder: to, from: undefined, file: undefined } : { own: true, deep: (s.deep ?? 1) + 1, folder: to, from: s.folder ?? '' };
    history[instead ? 'replaceState' : 'pushState'](next, '', '#files');
    if (!instead) setFurthest(next.deep!);
    arrive();
  }, [arrive]);
  /** Shows a file. Going back from there leads to the folder, however many were looked at in between. */
  const view = useCallback((name: string) => {
    const s = step();
    if (s.file !== undefined) { history.replaceState({ ...s, file: name }, '', '#files'); setAt((old) => ({ ...old, file: name })); return; }
    const next: Step = { ...s, own: true, deep: (s.deep ?? 1) + 1, folder: now.current, file: name };
    history.pushState(next, '', '#files');
    setFurthest(next.deep!);
    arrive();
  }, [arrive]);
  const current = useRef(at.folder);
  current.current = at.folder;
  useEffect(() => {
    if (!open) return;
    if (step().folder === undefined) history.replaceState({ ...step(), folder: current.current }, '', '#files');
    arrive();
    const back = () => { if (isHere()) arrive(); };
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, [open, arrive]);
  const way = useMemo(() => wayTo(folder, places), [folder, places]);
  /** One up, or back to the start when that is where this began. */
  const above = at.from === '' || way.length < 2 ? { name: 'Files', path: '' } : way.at(-2)!;
  const goUp = () => { if (at.from === above.path) history.back(); else go(above.path, true); };

  // ---------- what is there
  const fail = useCallback((error: unknown) => { if ((error as Failed).status === 401) onSignedOut(); else setNote({ text: (error as Error).message, bad: true }); }, [onSignedOut]);
  useEffect(() => { if (open) ask<Places>('places').then((p) => setPlaces(p.places), fail); }, [open, fail]);
  /** Which folder is being read, and the how-many-eth reading this is: only the last one counts. */
  const reading = useRef<{ which: string | null; turn: number }>({ which: null, turn: 0 });
  const load = useCallback(async (which: string, anew = false) => {
    if (!which || (reading.current.which === which && !anew)) return;
    const turn = reading.current.turn + 1;
    reading.current = { which, turn };
    const counts = () => reading.current.turn === turn;
    const late = setTimeout(() => setSlow(true), 2500);
    try {
      const { items: found } = await look(which);
      if (!counts()) return;
      const text = JSON.stringify(found);
      const before = lately.current.get(which);
      if (before?.text !== text) lately.current.set(which, { all: found, text, top: before?.top ?? 0 });
      setItems((old) => (old?.folder === which && before?.text === text ? old : { folder: which, all: found }));
      setWrong(null);
    } catch (error) {
      if (!counts()) return;
      if ((error as Failed).status === 401) onSignedOut(); else { setItems((old) => (old?.folder === which ? null : old)); lately.current.delete(which); setWrong((error as Error).message); }
    } finally { clearTimeout(late); if (counts()) { reading.current.which = null; setSlow(false); } }
  }, [onSignedOut]);
  useEffect(() => {
    if (!open || !folder) { reading.current = { which: null, turn: reading.current.turn + 1 }; return; }
    const known = lately.current.get(folder);
    if (known) setItems({ folder, all: known.all });
    setWrong(null); setSlow(false);
    const again = () => { if (!document.hidden) void load(folder); };
    again();
    const timer = setInterval(again, 5000);
    document.addEventListener('visibilitychange', again);
    const arrived = (into: string) => { if (into === folder) void load(folder, true); };
    uploads.arrived.add(arrived);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', again); uploads.arrived.delete(arrived); };
  }, [open, folder, load]);
  const here = items?.folder === folder ? items.all : null;
  const seen = useMemo(() => (here ? inOrder(here, how) : []), [here, how]);
  const shows = useMemo(() => seen.filter((i) => !i.folder && i.size > 0 && showsAs(i.name)), [seen]);
  const large = at.file === undefined ? null : (here?.find((i) => i.name === at.file) ?? null);
  useEffect(() => { if (open && at.file !== undefined && here && !large) history.back(); }, [open, at.file, here, large]);
  /** Back in the folder, the keyboard goes on from the file that was shown. */
  const wasLarge = useRef<string | undefined>(undefined);
  useEffect(() => {
    const name = wasLarge.current;
    wasLarge.current = at.file;
    if (!open || at.file !== undefined || name === undefined) return;
    const button = [...(scroller.current?.querySelectorAll<HTMLElement>('.what') ?? [])].find((b) => b.dataset.name === name);
    button?.focus({ preventScroll: true }); button?.scrollIntoView({ block: 'nearest' });
  }, [open, at.file]);
  const shown = all ? seen : seen.slice(0, MANY);
  const has = here !== null;
  useLayoutEffect(() => { if (scroller.current) scroller.current.scrollTop = lately.current.get(folder)?.top ?? 0; }, [folder, has]);
  useEffect(() => { if (!note || note.bad) return; const timer = setTimeout(() => setNote(null), 4000); return () => clearTimeout(timer); }, [note]);
  const change = (part: Partial<Look>) => setHow((h) => { const next = { ...h, ...part }; try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* until the page is closed */ } return next; });

  // ---------- what can be done
  const pathsOf = (names: string[]) => names.map((n) => join(folder, n));
  /** Only what is still there and can be seen. */
  const chosen = seen.filter((i) => picked.has(i.name)).map((i) => i.name);
  const fetchThem = (names: string[]) => { setAsked(null); if (names.length) { setPicking(false); download(pathsOf(names)).then(() => setPicked(new Set()), fail); } };
  /** After a change: says it, and shows the folder as it is now. */
  const done = (text: string, gone: string[] = [], named?: { from: string; to: string }) => {
    // What is shown large goes on to its new name, or to the next one.
    if (at.file && named?.from === at.file) { setItems((old) => old && { ...old, all: old.all.map((i) => (i.name === named.from ? { ...i, name: named.to } : i)) }); view(named.to); }
    if (at.file && gone.includes(at.file)) { const i = shows.findIndex((x) => x.name === at.file); const next = shows[i + 1] ?? shows[i - 1]; setItems((old) => old && { ...old, all: old.all.filter((x) => !gone.includes(x.name)) }); if (i >= 0 && next) view(next.name); else history.back(); }
    setAsked(null); setPicked(new Set()); setPicking(false); setNote({ text, bad: false }); void load(folder, true);
  };
  const put = (list: FileList | File[]) => { if (folder) uploads.add([...list], folder); };
  const pick = (name: string, e?: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => {
    if (e?.shiftKey && anchor.current) {
      const [a, b] = [seen.findIndex((i) => i.name === anchor.current), seen.findIndex((i) => i.name === name)];
      if (a >= 0) { setPicked(new Set(seen.slice(Math.min(a, b), Math.max(a, b) + 1).map((i) => i.name))); return; }
    }
    anchor.current = name;
    setPicked((old) => { if (!picking && !e?.metaKey && !e?.ctrlKey) return new Set([name]); const next = new Set(old); if (!next.delete(name)) next.add(name); return next; });
  };
  const menuAt = (item: Item, x: number, y: number) => { if (!picked.has(item.name)) { setPicked(phone ? new Set() : new Set([item.name])); anchor.current = item.name; } setAsked({ what: 'menu', item, x, y }); };
  const act = {
    click(item: Item, e: MouseEvent) {
      if (picking) { pick(item.name, e); return; }
      const mouse = press.current === 'mouse' && e.detail > 0;
      // Safari does not do this by itself, and then the space bar would do nothing.
      if (mouse) (e.currentTarget as HTMLElement).focus({ preventScroll: true });
      if (mouse && (e.metaKey || e.ctrlKey || e.shiftKey || e.detail === 1)) { pick(item.name, e); return; }
      if (item.folder) go(join(folder, item.name)); else view(item.name);
    },
    menu(item: Item, e: MouseEvent) { e.preventDefault(); const b = e.currentTarget.getBoundingClientRect(); menuAt(item, e.clientX || b.left, e.clientY || b.bottom); },
    get(item: Item) { fetchThem([item.name]); },
  };
  const latest = useRef(act);
  latest.current = act;
  const calls = useMemo<typeof act>(() => ({ click: (i, e) => latest.current.click(i, e), menu: (i, e) => latest.current.menu(i, e), get: (i) => latest.current.get(i) }), []);
  const keys = (e: KeyboardEvent) => {
    if (asked || !here || at.file !== undefined) return;
    const on = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.item');
    if (e.key === 'Escape') { setPicked(new Set()); setPicking(false); }
    else if ((e.metaKey || e.ctrlKey) && e.key === 'a') { e.preventDefault(); setPicked(new Set(seen.map((i) => i.name))); }
    else if ((e.metaKey || e.ctrlKey) && e.key === 'Backspace' && chosen.length) { e.preventDefault(); setAsked({ what: 'trash', names: chosen }); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = on ? (e.key === 'ArrowDown' ? on.nextElementSibling : on.previousElementSibling) : scroller.current?.querySelector('.item');
      const button = next?.querySelector<HTMLElement>('.what');
      if (button) { e.preventDefault(); button.focus(); button.scrollIntoView({ block: 'nearest' }); pick(button.dataset.name!); }
    }
  };
  const drop = {
    onDragOver: (e: DragEvent) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); e.dataTransfer.dropEffect = folder ? 'copy' : 'none'; setOver(!!folder); },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); },
    onDrop: (e: DragEvent) => {
      e.preventDefault(); setOver(false);
      const dropped = [...e.dataTransfer.items].filter((i) => i.kind === 'file');
      const files = dropped.filter((i) => !i.webkitGetAsEntry()?.isDirectory).map((i) => i.getAsFile()).filter((f) => f !== null);
      if (files.length < dropped.length) setNote({ text: 'Whole folders cannot be uploaded yet. Pack them into a zip file first.', bad: true });
      put(files);
    },
  };
  // A file that misses the window would open in the browser, in place of this page.
  useEffect(() => { if (!open) return; const stop = new AbortController(); for (const what of ['dragover', 'drop'] as const) addEventListener(what, (e) => e.preventDefault(), { signal: stop.signal }); return () => stop.abort(); }, [open]);

  const spot = (e: MouseEvent) => { const b = e.currentTarget.getBoundingClientRect(); return { x: b.left, y: b.bottom + 4 }; };
  const upload = () => chooser.current?.click();
  const placeNow = closest(folder, places);
  const several = picking || chosen.length > 1;
  const tool = (it: Drawn, label: string, onClick: (e: MouseEvent) => void, off = false) => <button type="button" className="tool" aria-label={label} title={phone ? undefined : label} disabled={off} onClick={onClick}><Draw it={it} /></button>;
  const say = (names: string[]) => (names.length === 1 ? `“${names[0]}”` : things(names.length));

  const list = (
    <div ref={scroller} className="files-list" onScroll={(e) => { const known = lately.current.get(folder); if (known && has) known.top = e.currentTarget.scrollTop; }} onPointerDown={(e) => { press.current = e.pointerType; if (e.pointerType === 'mouse' && !e.button && !picking && !(e.target as Element).closest('button')) setPicked(new Set()); }}>
      {has && !how.tiles && !phone && seen.length > 0 && (
        <div className="sorts">{([['name', 'Name'], ['changed', 'Changed'], ['size', 'Size']] as const).map(([by, name]) => <button key={by} type="button" aria-pressed={how.by === by} onClick={() => change({ by, down: how.by === by ? !how.down : by !== 'name' })}>{name}{how.by === by && <svg viewBox="0 0 20 20" aria-label={how.down ? 'descending' : 'ascending'}><path d={how.down ? 'M6 8l4 4 4-4' : 'M6 12l4-4 4 4'} /></svg>}</button>)}</div>
      )}
      <ul className={how.tiles && !phone ? 'tiles' : 'lines-of'}>{shown.map((i) => <Entry key={i.name} item={i} path={join(folder, i.name)} on={picked.has(i.name)} picking={picking} phone={phone} when={dayOf(i.changed, hourCycle)} calls={calls} />)}</ul>
      {seen.length > shown.length && <button type="button" className="quiet more" onClick={() => setAll(true)}>Show all {seen.length} items</button>}
      {!has && !wrong && slow && <p className="empty">Still waiting. The Mac may be asking on its own screen whether this folder may be opened.</p>}
      {!has && wrong && <div className="empty" role="alert"><p>{wrong}</p><button type="button" className="quiet" onClick={() => { setWrong(null); void load(folder); }}>Try again</button></div>}
      {has && !seen.length && <p className="empty">{here.length ? 'Only hidden files are in here.' : `This folder is empty. ${phone ? 'Upload something to it.' : 'Drop files here to upload them.'}`}</p>}
    </div>
  );
  const said = note && <div role={note.bad ? 'alert' : 'status'} className="said"><span>{note.text}</span><button type="button" onClick={() => setNote(null)}>OK</button></div>;
  const frameTools = <>{tool(full ? 'unfull' : 'full', full ? 'Make the window smaller' : 'Fill the screen', () => setFull(!full))}{tool('hide', 'Hide the files', onClose)}</>;
  const acts: PreviewActs = { get: (name) => fetchThem([name]), rename: (item) => setAsked({ what: 'name', item }), move: (name) => setAsked({ what: 'move', names: [name] }), trash: (name) => setAsked({ what: 'trash', names: [name] }), menu: (item, e) => setAsked({ what: 'menu', item, ...spot(e) }) };
  return (
    <section ref={frame} data-part="files" data-panel role="dialog" aria-label="Files" className="window files" inert={!open} onKeyDown={keys} data-over={over || undefined} {...drop}>
      <svg className="defs" aria-hidden="true"><linearGradient id="folder-front" x2="0" y2="1"><stop stopColor="#ffb98f" /><stop offset="1" stopColor="#ff8d50" /></linearGradient></svg>
      <input ref={chooser} type="file" multiple hidden onChange={(e) => { put(e.target.files ?? []); e.target.value = ''; }} />
      <div className="behind" inert={!!large}>
      {phone ? (
        <>
          <header>{at.folder ? <button type="button" className="upward" onClick={goUp}><Draw it="back" /><bdi>{above.name}</bdi></button> : <span className="upward" />}{at.folder && tool('dots', 'Order and hidden files', (e) => setAsked({ what: 'look', ...spot(e) }))}{tool('hide', 'Hide the files', onClose)}</header>
          <h2 tabIndex={-1} dir="auto">{picking ? `${chosen.length} selected` : at.folder ? way.at(-1)?.name : 'Files'}</h2>
        </>
      ) : (
        <header {...bar}>
          {tool('back', 'Back', () => history.back(), at.deep < 2)}{tool('forward', 'Forward', () => history.forward(), at.deep >= furthest)}
          <nav className="way" aria-label="Where this folder is">{way.map((w, i) => (i < way.length - 1 ? <span key={w.path}><button type="button" onClick={() => go(w.path)}><bdi>{w.name}</bdi></button><Draw it="forward" /></span> : <h2 key={w.path} tabIndex={-1} dir="auto">{w.name}</h2>))}</nav>
          {tool(how.tiles ? 'rows' : 'tiles', how.tiles ? 'Show as rows' : 'Show as icons', () => change({ tiles: !how.tiles }))}
          {tool('fold', 'New folder', () => setAsked({ what: 'name', item: null }), !has)}
          {terminal && tool('terminal', 'Open this folder in the terminal', () => onTerminal(folder), !has)}
          {tool('dots', 'Order and hidden files', (e) => setAsked({ what: 'look', ...spot(e) }))}
          <button type="button" className="send strong" disabled={!has} onClick={upload}><Draw it="up" />Upload</button>
          {frameTools}
        </header>
      )}
      {phone && !at.folder ? (
        <div className="files-list"><div className="starts">{places.map((p) => <button key={p.path} type="button" onClick={() => go(p.path)}><Draw it={p.kind} /><bdi>{p.name}</bdi></button>)}</div></div>
      ) : (
        <div className="halves">
          {!phone && <nav className="places" aria-label="Places">{places.map((p) => <button key={p.path} type="button" data-kind={p.kind} aria-current={p === placeNow || undefined} onClick={() => go(p.path)}><Draw it={p.kind} /><bdi>{p.name}</bdi></button>)}</nav>}
          {list}
        </div>
      )}
      {!large && said}
      <Sending shown={!!folder} />
      {several ? (
        <footer className={phone ? 'four' : 'chosen'} role="toolbar" aria-label="What to do with the selected ones">
          {!phone && <b>{chosen.length} selected</b>}
          <button type="button" disabled={!chosen.length} onClick={() => fetchThem(chosen)}><Draw it="down" />Download</button>
          <button type="button" disabled={!chosen.length} onClick={() => setAsked({ what: 'move', names: chosen })}><Draw it="move" />Move to…</button>
          <button type="button" disabled={!chosen.length} onClick={() => setAsked({ what: 'trash', names: chosen })}><Draw it="bin" />{phone ? 'Trash' : 'Move to Trash'}</button>
          <button type="button" onClick={() => { setPicking(false); setPicked(new Set()); }}><Draw it="close" />Cancel</button>
        </footer>
      ) : phone && at.folder && (
        <footer className="four">
          <button type="button" className="strong" disabled={!has} onClick={upload}><Draw it="up" />Upload</button>
          <button type="button" disabled={!has} onClick={() => setAsked({ what: 'name', item: null })}><Draw it="fold" />New folder</button>
          {terminal && <button type="button" disabled={!has} onClick={() => onTerminal(folder)}><Draw it="terminal" />Terminal</button>}
          <button type="button" disabled={!seen.length} onClick={() => { setPicked(new Set()); setPicking(true); }}><Draw it="tick" />Select</button>
        </footer>
      )}
      </div>
      {large && <Preview item={large} all={shows} pathOf={(name) => join(folder, name)} amount={amount(large)} place={way.at(-1)?.name ?? 'Files'} phone={phone} open={open} note={said} bar={phone ? {} : bar} tools={frameTools} acts={acts} onGo={view} onBack={() => history.back()} />}
      {!phone && !full && <i className="corner" onPointerDown={(e) => drag(e, 'size')} />}

      {asked?.what === 'menu' && (() => {
        const { item } = asked; const names = chosen.length > 1 && picked.has(item.name) ? chosen : [item.name]; const one = names.length === 1;
        return (
          <Sheet label={say(names)} at={phone ? null : asked} onClose={() => setAsked(null)}>
            {phone && <div className="about"><Thumb item={item} path={join(folder, item.name)} /><span className="name"><b dir="auto">{item.name}</b><small>{[amount(item), small(dayOf(item.changed, hourCycle))].filter(Boolean).join(', ')}</small></span></div>}
            {one && !phone && !large && <button type="button" onClick={() => (item.folder ? go(join(folder, item.name)) : view(item.name))}><Draw it="open" />Open</button>}
            <button type="button" onClick={() => fetchThem(names)}><Draw it="down" />{one && !item.folder ? 'Download' : 'Download as zip'}</button>
            {one && item.folder && terminal && <button type="button" onClick={() => { setAsked(null); onTerminal(join(folder, item.name)); }}><Draw it="terminal" />Open in Terminal</button>}
            {one && <button type="button" onClick={() => setAsked({ what: 'name', item })}><Draw it="pen" />Rename</button>}
            <button type="button" onClick={() => setAsked({ what: 'move', names })}><Draw it="move" />Move to…</button>
            <button type="button" className="bad" onClick={() => setAsked({ what: 'trash', names })}><Draw it="bin" />Move to Trash</button>
          </Sheet>
        );
      })()}
      {asked?.what === 'look' && (
        <Sheet label="Order and hidden files" at={phone ? null : asked} onClose={() => setAsked(null)}>
          {([['name', 'By name', false], ['changed', 'Newest first', true], ['size', 'Largest first', true]] as const).map(([by, name, down]) => <button key={by} type="button" aria-pressed={how.by === by && how.down === down} onClick={() => { change({ by, down }); setAsked(null); }}>{how.by === by && how.down === down ? <Draw it="tick" /> : <svg viewBox="0 0 20 20" aria-hidden="true" />}{name}</button>)}
          <div className="setting"><span>Show hidden files</span><Switch on={how.hidden} label="Show hidden files" onChange={() => change({ hidden: !how.hidden })} /></div>
        </Sheet>
      )}
      {asked?.what === 'name' && <Naming item={asked.item} onClose={() => setAsked(null)} onDone={async (name) => { if (asked.item) await ask('rename', { path: join(folder, asked.item.name), name }); else await ask('folder', { into: folder, name }); done(asked.item ? `Renamed to “${name}”.` : `Created “${name}”.`, [], asked.item ? { from: asked.item.name, to: name } : undefined); }} />}
      {asked?.what === 'trash' && (
        <Doing title={`Move ${say(asked.names)} to the Trash?`} does="Move to Trash" onClose={() => setAsked(null)} onDo={async () => { await ask('trash', { paths: pathsOf(asked.names) }); done(`${asked.names.length === 1 ? `“${asked.names[0]}” is` : `${things(asked.names.length)} are`} in the Trash.`, asked.names); }}>
          <p>{asked.names.length === 1 ? 'It stays' : 'They stay'} in the Trash of the Mac until somebody empties it.</p>
        </Doing>
      )}
      {asked?.what === 'move' && <Moving what={say(asked.names)} names={asked.names} from={folder} places={places} onClose={() => setAsked(null)} onDo={async (into, name) => { await ask('move', { paths: pathsOf(asked.names), into }); done(`Moved ${say(asked.names)} to “${name}”.`, asked.names); }} />}
    </section>
  );
}

interface Calls { click(item: Item, e: MouseEvent): void; menu(item: Item, e: MouseEvent): void; get(item: Item): void }
const Entry = memo(function Entry({ item, path, on, picking, phone, when, calls }: { item: Item; path: string; on: boolean; picking: boolean; phone: boolean; when: string; calls: Calls }) {
  const much = amount(item);
  return (
    <li className="item" data-on={on || undefined} onContextMenu={(e) => calls.menu(item, e)}>
      <button type="button" className="what" data-name={item.name} aria-pressed={picking || on ? on : undefined} onClick={(e) => calls.click(item, e)}>
        {picking && <i className="mark">{on && <Draw it="tick" />}</i>}
        <Thumb item={item} path={path} />
        <span className="name"><b dir="auto">{item.name}</b><small>{phone ? [much, small(when)].filter(Boolean).join(', ') : much}</small></span>
        <span className="when">{when}</span><span className="much">{much}</span>
      </button>
      {!picking && !phone && <button type="button" className="tool" aria-label={`Download ${item.name}`} title={item.folder ? 'Download as zip' : 'Download'} onClick={() => calls.get(item)}><Draw it="down" /></button>}
      {!picking && <button type="button" className="tool" aria-label={`More for ${item.name}`} onClick={(e) => calls.menu(item, e)}><Draw it="dots" /></button>}
    </li>
  );
});

function Sending({ shown }: { shown: boolean }) {
  const now = useUploads();
  const fine = now?.over && !now.failed;
  useEffect(() => { if (!fine) return; const timer = setTimeout(() => uploads.clear(), 4000); return () => clearTimeout(timer); }, [fine]);
  if (!now || !shown) return null;
  const { failed, of } = now;
  return (
    <div className="sending" role="status">
      <p><b>{!now.over ? (of === 1 ? 'Uploading' : `Uploading ${now.at} of ${of}`) : failed ? `${failed} of ${things(of, 'file')} did not arrive` : `${things(of, 'file')} uploaded`}</b>{!now.over && <span>{Math.floor(now.share * 100)}%</span>}</p>
      <small dir="auto">{now.over ? (failed ? now.why : `To “${now.into.split('/').at(-1) || '/'}”`) : now.name}</small>
      {!now.over && <u><i style={{ width: `${now.share * 100}%` }} /></u>}
      {(!now.over || failed > 0) && <div>{now.over && <button type="button" className="strong" onClick={() => uploads.again()}>Try again</button>}<button type="button" onClick={() => (now.over ? uploads.clear() : uploads.cancel())}>{now.over ? 'Close' : 'Cancel'}</button></div>}
    </div>
  );
}

/** Slides up on a phone, and opens where the pointer is elsewhere. */
function Sheet({ label, at, children, onClose }: { label: string; at: { x: number; y: number } | null; children: ReactNode; onClose: () => void }) {
  const el = useRef<HTMLDialogElement>(null);
  const [x, y] = [at?.x, at?.y];
  useLayoutEffect(() => {
    const d = el.current!;
    if (!d.open) d.showModal();
    if (x === undefined || y === undefined) return;
    d.style.left = `${clamp(x, 8, innerWidth - d.offsetWidth - 8)}px`;
    d.style.top = `${clamp(y, 8, innerHeight - d.offsetHeight - 8)}px`;
  }, [x, y]);
  return <dialog ref={el} className={at ? 'choices here' : 'choices'} aria-label={label} onClose={onClose} onClick={(e) => { if (e.target === el.current) onClose(); }}>{children}</dialog>;
}

/** A question with one answer that does something, and what went wrong with it. */
function Doing({ title, does, off, children, onClose, onDo }: { title: string; does: string; off?: boolean; children: ReactNode; onClose: () => void; onDo: (form: HTMLFormElement) => Promise<void> }) {
  const el = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => { if (!el.current!.open) el.current!.showModal(); }, []);
  const submit = async (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); setBusy(true); setError(null); try { await onDo(e.currentTarget); } catch (problem) { setError((problem as Error).message); setBusy(false); } };
  return (
    <dialog ref={el} className="doing" aria-label={title} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <h2 dir="auto">{title}</h2>
        {children}
        {error && <p role="alert" className="failure">{error}</p>}
        <div className="buttons"><button type="button" className="quiet" onClick={onClose}>Cancel</button><button className="main" disabled={busy || off}>{does}</button></div>
      </form>
    </dialog>
  );
}

function Naming({ item, onClose, onDone }: { item: Item | null; onClose: () => void; onDone: (name: string) => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { const el = input.current!; el.focus(); const dot = item && !item.folder ? el.value.lastIndexOf('.') : -1; el.setSelectionRange(0, dot > 0 ? dot : el.value.length); }, [item]);
  return (
    <Doing title={item ? 'Rename' : 'New folder'} does={item ? 'Rename' : 'Create'} onClose={onClose} onDo={async () => { const name = input.current!.value.trim(); if (item && name === item.name) onClose(); else await onDone(name); }}>
      <label>Name<input ref={input} defaultValue={item?.name ?? ''} autoComplete="off" autoCorrect="off" spellCheck={false} dir="auto" required /></label>
    </Doing>
  );
}

/** Looks for the folder to move something to. */
function Moving({ what, names, from, places, onClose, onDo }: { what: string; names: string[]; from: string; places: Place[]; onClose: () => void; onDo: (into: string, name: string) => Promise<void> }) {
  const [folder, setFolder] = useState(from);
  const [found, setFound] = useState<string[] | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  useEffect(() => {
    if (!folder) return;
    let gone = false;
    setFound(null); setWrong(null);
    look(folder).then(({ items }) => { if (!gone) setFound(items.filter((i) => i.folder && !i.hidden && !(folder === from && names.includes(i.name))).map((i) => i.name).sort(abc.compare)); }, (error: Error) => { if (!gone) setWrong(error.message); });
    return () => { gone = true; };
  }, [folder, from, names]);
  const way = wayTo(folder, places);
  const name = folder ? (way.at(-1)?.name ?? '') : 'Places';
  return (
    <Doing title={`Move ${what}`} does="Move here" off={!folder || folder === from || found === null} onClose={onClose} onDo={() => onDo(folder, name)}>
      <div className="target">
        <p className="to">{folder ? <button type="button" className="upward" onClick={() => setFolder(way.length > 1 ? parentOf(folder) : '')}><Draw it="back" /><b dir="auto">{name}</b></button> : <b>{name}</b>}</p>
        <div className="folders">
          {!folder ? places.map((p) => <button key={p.path} type="button" onClick={() => setFolder(p.path)}><Draw it={p.kind} /><bdi>{p.name}</bdi></button>) : found?.map((n) => <button key={n} type="button" onClick={() => setFolder(join(folder, n))}><Picture name={n} folder /><bdi>{n}</bdi></button>)}
          {folder && found?.length === 0 && <p>No folders in here.</p>}
          {wrong && <p role="alert">{wrong}</p>}
        </div>
      </div>
    </Doing>
  );
}
