import { type DragEvent, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { type Found, type Hit, type Item, type Listing, type Place, type Places, showsAs } from '../shared/files.ts';
import { isText } from '../shared/languages.ts';
import { fold, isNote, marksIn } from '../shared/notes.ts';
import { Preview, type PreviewActs, Thumb } from './Preview.tsx';
import { Switch } from './Settings.tsx';
import { followWidget, putWidget, takeWidget, useArrangement } from './arrangement.ts';
import { Draw, type Drawn, Picture } from './drawings.tsx';
import { Doing, type Failed, Marked, Sheet, abc, asker, things } from './parts.tsx';
import { hourCycleOf, useSettings } from './settings.ts';
import { uploads, useUploads } from './uploads.ts';
import { useWindow } from './window.ts';

// ---------- talking to the computer
const ask = asker('files');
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
const nameIn = (path: string) => path.slice(path.lastIndexOf('/') + 1);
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
const inOrder = (items: Item[], { by, down, hidden }: Look) => items.filter((i) => hidden || !i.hidden).sort((a, b) => Number(b.folder) - Number(a.folder) || (by === 'name' ? 0 : by === 'changed' ? a.changed - b.changed : (a.folder ? (a.count ?? 0) - (b.count ?? 0) : a.size - b.size)) * (down ? -1 : 1) || abc.compare(a.name, b.name) * (by === 'name' && down ? -1 : 1));
/** So many are drawn at first. More would make a phone slow. */
const MANY = 1000;

/** What the browser remembers for each step, so that its back button leads through the folders. */
interface Step {
  own?: boolean; deep?: number; folder?: string; from?: string;
  /** The name of the file that is shown large. */
  file?: string;
  /** What is searched for, and whether only in this folder. */
  words?: string; near?: boolean;
  /** Came here from what a search found. */
  found?: boolean;
}
const step = () => (history.state ?? {}) as Step;
const isHere = () => location.hash === '#files';

/** Things are told apart by their paths, because a search finds the same name in several folders. */
type Asked = { what: 'menu'; item: Hit; x: number; y: number } | { what: 'look'; x: number; y: number } | { what: 'favourite'; place: Place; x: number; y: number } | { what: 'name'; item: Hit | null } | { what: 'trash'; paths: string[] } | { what: 'move'; paths: string[] };

export function Files({ open, wanted: asksFor, terminal, onTerminal, onNote, onCode, onClose, onSignedOut }: { open: boolean; /** A folder to open, and a file to show in it, chosen on the desktop. */ wanted: RefObject<{ folder: string; file?: string } | null>; terminal: boolean; onTerminal: (folder: string) => void; /** Opens a Markdown file in the notes, when they are turned on. */ onNote: ((path: string) => void) | null; /** Opens a text or a whole folder in Code, when that is turned on. */ onCode: ((path: string, folder: boolean) => void) | null; onClose: () => void; onSignedOut: () => void }) {
  const { clock } = useSettings();
  const hourCycle = useMemo(() => hourCycleOf(clock), [clock]);
  const widgets = useArrangement();
  const frame = useRef<HTMLElement>(null);
  const { phone, full, setFull, drag, bar } = useWindow(frame, open);
  const [places, setPlaces] = useState<Place[]>([]);
  const [favourites, setFavourites] = useState<Place[]>([]);
  /** Where this is: a path, or '' for the places to start from, which only a phone shows by themselves. */
  const [at, setAt] = useState<{ folder: string; from: string | undefined; deep: number; file: string | undefined; words: string | undefined; near: boolean; found: boolean }>({ folder: '', from: undefined, deep: 1, file: undefined, words: undefined, near: false, found: false });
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
  const field = useRef<HTMLInputElement>(null);
  const lately = useRef(new Map<string, { all: Item[]; text: string; top: number }>());
  const anchor = useRef<string | null>(null);
  const press = useRef('mouse');
  const home = places[0]?.path;
  const folder = at.folder || (phone ? '' : (home ?? ''));

  const now = useRef(folder);
  now.current = folder;

  // ---------- where to
  const typed = useRef<{ timer: ReturnType<typeof setTimeout>; part: Step } | null>(null);
  const arrive = useCallback(() => { const s = step(); clearTimeout(typed.current?.timer); typed.current = null; setAt({ folder: s.folder ?? '', from: s.from, deep: s.deep ?? 1, file: s.file, words: s.words, near: s.near === true, found: s.found === true }); setPicked(new Set()); setPicking(false); setAsked(null); setAll(false); }, []);
  /** Browsers only allow a few changes in a short time, so what is typed goes into the history after a moment, or before anything else does. */
  const keepWords = useCallback(() => { const last = typed.current; clearTimeout(last?.timer); typed.current = null; if (last && isHere() && step().words !== undefined) history.replaceState({ ...step(), ...last.part }, '', '#files'); }, []);
  const seek = useCallback((words: string, near: boolean) => {
    const s = step();
    if (s.words === undefined) {
      const next: Step = { own: true, deep: (s.deep ?? 1) + 1, folder: now.current, from: s.from, words, near };
      history.pushState(next, '', '#files');
      setFurthest(next.deep!);
      arrive();
      return;
    }
    clearTimeout(typed.current?.timer);
    typed.current = { part: { words, near }, timer: setTimeout(keepWords, 350) };
    setPicked(new Set());
    setAt((old) => ({ ...old, words, near }));
  }, [arrive, keepWords]);
  const go = useCallback((to: string, instead = false) => {
    keepWords();
    const s = step();
    const searched = s.words !== undefined;
    if (to === now.current && !searched) { setAsked(null); return; }
    const next: Step = instead ? { own: s.own, deep: s.deep, folder: to } : { own: true, deep: (s.deep ?? 1) + 1, folder: to, ...(searched ? { found: true } : { from: s.folder ?? '' }) };
    history[instead ? 'replaceState' : 'pushState'](next, '', '#files');
    if (!instead) setFurthest(next.deep!);
    arrive();
  }, [arrive, keepWords]);
  /** Shows a file. Going back from there leads to the folder, or to what was found, however many were looked at in between. */
  const view = useCallback((name: string, inside = now.current) => {
    keepWords();
    const s = step();
    if (s.file !== undefined) { history.replaceState({ ...s, file: name }, '', '#files'); setAt((old) => ({ ...old, file: name })); return; }
    const next: Step = { own: true, deep: (s.deep ?? 1) + 1, folder: inside, file: name, ...(s.words === undefined ? { from: s.from, found: s.found } : { found: true }) };
    history.pushState(next, '', '#files');
    setFurthest(next.deep!);
    arrive();
  }, [arrive, keepWords]);
  const current = useRef(at.folder);
  current.current = at.folder;
  useEffect(() => {
    if (!open) return;
    const wish = asksFor.current; asksFor.current = null;
    if (wish) { history.replaceState({ own: step().own, deep: step().deep, folder: wish.folder } satisfies Step, '', '#files'); if (wish.file) view(wish.file, wish.folder); }
    else if (step().folder === undefined) history.replaceState({ ...step(), folder: current.current }, '', '#files');
    arrive();
    const back = () => { if (isHere()) arrive(); };
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, [open, arrive, view, asksFor]);
  const way = useMemo(() => wayTo(folder, places), [folder, places]);
  const searches = at.words !== undefined;
  /** One up, or back to where this began: the start, or a search. */
  const above = searches ? { name: way.at(-1)?.name ?? 'Files', path: at.folder } : at.found ? { name: 'Search', path: '' } : at.from === '' || way.length < 2 ? { name: 'Files', path: '' } : way.at(-2)!;
  const goUp = () => { if (searches || at.found || at.from === above.path) history.back(); else go(above.path, true); };

  // ---------- what is there
  const fail = useCallback((error: unknown) => { if ((error as Failed).status === 401) onSignedOut(); else setNote({ text: (error as Error).message, bad: true }); }, [onSignedOut]);
  const readPlaces = useCallback(() => ask<Places>('places').then((p) => { setPlaces(p.places); setFavourites(p.favourites); }, fail), [fail]);
  useEffect(() => { if (open) void readPlaces(); }, [open, readPlaces]);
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
  const inside = useMemo(() => (here ? inOrder(here, how).map((i): Hit => ({ ...i, path: join(folder, i.name) })) : []), [here, how, folder]);
  const shows = useMemo(() => inside.filter((i) => !i.folder && i.size > 0 && showsAs(i.name)), [inside]);

  // ---------- searching
  const wanted = (at.words ?? '').trim();
  const finding = wanted !== '';
  const [found, setFound] = useState<(Found & { words: string }) | null>(null);
  const [lost, setLost] = useState<string | null>(null);
  /** Goes up when something was changed, to search again. */
  const [turn, setTurn] = useState(0);
  const foundTop = useRef(0);
  const searchIn = at.near ? folder : '';
  useEffect(() => { if (open && at.words !== undefined && !finding) { setFound(null); foundTop.current = 0; } }, [open, at.words, finding]);
  useEffect(() => {
    if (!open || !finding) return;
    let gone = false; let timer: ReturnType<typeof setTimeout>; let times = 0;
    const next = async () => {
      try {
        const answer = await ask<Found>(`find?${new URLSearchParams({ words: wanted, ...(searchIn && { in: searchIn }), ...(how.hidden && { hidden: '1' }) })}`);
        if (gone) return;
        setFound({ ...answer, words: wanted }); setLost(null);
        if (!answer.over) timer = setTimeout(() => void next(), Math.min(3000, 300 + times++ * 150));
      } catch (error) { if (gone) return; if ((error as Failed).status === 401) onSignedOut(); else { setFound(null); setLost((error as Error).message); } }
    };
    timer = setTimeout(() => void next(), 130);
    return () => { gone = true; clearTimeout(timer); };
  }, [open, finding, wanted, searchIn, how.hidden, turn, onSignedOut]);
  const seen = finding ? (found?.items ?? NONE) : inside;
  const focusField = useCallback(() => { field.current?.focus(); field.current?.select(); }, []);
  useEffect(() => {
    if (!open) return;
    const key = (e: globalThis.KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === 'f' && field.current && !document.querySelector('dialog[open], .files .preview')) { e.preventDefault(); focusField(); } };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [open, focusField]);
  /** A thing to point out in its folder, once that is there. */
  const toShow = useRef<string | null>(null);
  const reveal = (path: string) => { toShow.current = path; go(parentOf(path)); };
  useEffect(() => {
    const path = toShow.current;
    if (!path || finding || !here || parentOf(path) !== folder) return;
    toShow.current = null;
    const index = inside.findIndex((i) => i.path === path);
    if (index < 0) return;
    flushSync(() => { if (index >= MANY) setAll(true); setPicked(new Set([path])); });
    const button = [...(scroller.current?.querySelectorAll<HTMLElement>('.what') ?? [])].find((b) => b.dataset.path === path);
    button?.focus({ preventScroll: true }); button?.scrollIntoView({ block: 'center' });
  }, [finding, here, folder, inside]);
  const large = at.file === undefined ? null : (here?.find((i) => i.name === at.file) ?? null);
  useEffect(() => { if (open && at.file !== undefined && here && !large) history.back(); }, [open, at.file, here, large]);
  /** Back in the folder, the keyboard goes on from the file that was shown. */
  const wasLarge = useRef<string | undefined>(undefined);
  useEffect(() => {
    const name = wasLarge.current;
    wasLarge.current = at.file === undefined ? undefined : join(folder, at.file);
    if (!open || at.file !== undefined || name === undefined) return;
    const button = [...(scroller.current?.querySelectorAll<HTMLElement>('.what') ?? [])].find((b) => b.dataset.path === name);
    button?.focus({ preventScroll: true }); button?.scrollIntoView({ block: 'nearest' });
  }, [open, at.file, folder]);
  const shown = all ? seen : seen.slice(0, MANY);
  const has = here !== null;
  useLayoutEffect(() => { if (scroller.current) scroller.current.scrollTop = finding ? foundTop.current : (lately.current.get(folder)?.top ?? 0); }, [folder, has, finding]);
  useEffect(() => { if (!note || note.bad) return; const timer = setTimeout(() => setNote(null), 4000); return () => clearTimeout(timer); }, [note]);
  const change = (part: Partial<Look>) => setHow((h) => { const next = { ...h, ...part }; try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* until the page is closed */ } return next; });

  // ---------- what can be done
  /** Only what is still there and can be seen. */
  const chosen = seen.filter((i) => picked.has(i.path)).map((i) => i.path);
  const fetchThem = (paths: string[]) => { setAsked(null); if (paths.length) { setPicking(false); download(paths).then(() => setPicked(new Set()), fail); } };
  /** After a change: says it, and shows everything as it is now. */
  const done = (text: string, gone: string[] = [], named?: { from: string; to: string }) => {
    const large = at.file === undefined ? null : join(folder, at.file);
    if (named) followWidget(named.from, named.to);
    // What is shown large goes on to its new name, or to the next one.
    if (large && named?.from === large) { const to = nameIn(named.to); setItems((old) => old && { ...old, all: old.all.map((i) => (i.name === at.file ? { ...i, name: to } : i)) }); view(to); }
    if (large && gone.includes(large)) { const i = shows.findIndex((x) => x.path === large); const next = shows[i + 1] ?? shows[i - 1]; setItems((old) => old && { ...old, all: old.all.filter((x) => !gone.includes(join(folder, x.name))) }); if (i >= 0 && next) view(next.name); else history.back(); }
    setFound((old) => old && { ...old, items: old.items.flatMap((i) => (gone.includes(i.path) ? [] : i.path === named?.from ? [{ ...i, path: named.to, name: nameIn(named.to) }] : [i])) });
    setAsked(null); setPicked(new Set()); setPicking(false); setNote({ text, bad: false }); void load(folder, true); setTurn((n) => n + 1);
    if (gone.length || named) void readPlaces(); // a favourite can be among them
  };
  const star = (path: string, place: number | null) => {
    setAsked(null);
    ask('favourite', { path, at: place }).then(readPlaces).then(() => { if (place === null || !favourites.some((f) => f.path === path)) setNote({ text: place === null ? `“${nameIn(path)}” is not a favourite any more.` : `“${nameIn(path)}” is a favourite now.`, bad: false }); }, fail);
  };
  const put = (list: FileList | File[]) => { if (folder && !searches) uploads.add([...list], folder); };
  const pick = (path: string, e?: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => {
    if (e?.shiftKey && anchor.current) {
      const [a, b] = [seen.findIndex((i) => i.path === anchor.current), seen.findIndex((i) => i.path === path)];
      if (a >= 0) { setPicked(new Set(seen.slice(Math.min(a, b), Math.max(a, b) + 1).map((i) => i.path))); return; }
    }
    anchor.current = path;
    setPicked((old) => { if (!picking && !e?.metaKey && !e?.ctrlKey) return new Set([path]); const next = new Set(old); if (!next.delete(path)) next.add(path); return next; });
  };
  const menuAt = (item: Hit, x: number, y: number) => { if (!picked.has(item.path)) { setPicked(phone ? new Set() : new Set([item.path])); anchor.current = item.path; } setAsked({ what: 'menu', item, x, y }); };
  const openIt = (item: Hit) => { if (item.folder) go(item.path); else if (onNote && isNote(item.name)) { keepWords(); onNote(item.path); } else if (onCode && isText(item.name)) { keepWords(); onCode(item.path, false); } else view(item.name, parentOf(item.path)); };
  /** Enter was pressed before these words were looked for: the best one opens as soon as it is there. */
  const entered = useRef<string | null>(null);
  useEffect(() => {
    if (entered.current === null || (finding && found?.words !== wanted)) return;
    const first = entered.current === wanted ? found?.items[0] : undefined;
    entered.current = null;
    if (first && open) openIt(first);
  });
  const act = {
    click(item: Hit, e: MouseEvent) {
      if (picking) { pick(item.path, e); return; }
      const mouse = press.current === 'mouse' && e.detail > 0;
      // Safari does not do this by itself, and then the space bar would do nothing.
      if (mouse) (e.currentTarget as HTMLElement).focus({ preventScroll: true });
      if (mouse && (e.metaKey || e.ctrlKey || e.shiftKey || e.detail === 1)) { pick(item.path, e); return; }
      openIt(item);
    },
    menu(item: Hit, e: MouseEvent) { e.preventDefault(); const b = e.currentTarget.getBoundingClientRect(); menuAt(item, e.clientX || b.left, e.clientY || b.bottom); },
    get(item: Hit) { fetchThem([item.path]); },
  };
  const latest = useRef(act);
  latest.current = act;
  const calls = useMemo<typeof act>(() => ({ click: (i, e) => latest.current.click(i, e), menu: (i, e) => latest.current.menu(i, e), get: (i) => latest.current.get(i) }), []);
  const keys = (e: KeyboardEvent) => {
    if (asked || at.file !== undefined || (e.target as Element).matches('input')) return;
    const on = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.item');
    if (e.key === 'Escape') { if (searches && !picked.size) history.back(); setPicked(new Set()); setPicking(false); }
    else if ((e.metaKey || e.ctrlKey) && e.key === 'a') { e.preventDefault(); setPicked(new Set(seen.map((i) => i.path))); }
    else if ((e.metaKey || e.ctrlKey) && e.key === 'Backspace' && chosen.length) { e.preventDefault(); setAsked({ what: 'trash', paths: chosen }); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = on ? (e.key === 'ArrowDown' ? on.nextElementSibling : on.previousElementSibling) : scroller.current?.querySelector('.item');
      const button = next?.querySelector<HTMLElement>('.what');
      if (button) { e.preventDefault(); button.focus(); button.scrollIntoView({ block: 'nearest' }); pick(button.dataset.path!); }
    }
  };
  const drop = {
    onDragOver: (e: DragEvent) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); const takes = !!folder && !searches; e.dataTransfer.dropEffect = takes ? 'copy' : 'none'; setOver(takes); },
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
  const placeNow = searches ? undefined : closest(folder, [...favourites, ...places]);
  /** Two favourites with the same name also say where they are. */
  const twice = (p: Place) => p.kind === 'favourite' && favourites.some((f) => f !== p && f.name === p.name) && <small dir="auto">{nameIn(parentOf(p.path))}</small>;
  const several = picking || chosen.length > 1;
  const tool = (it: Drawn, label: string, onClick: (e: MouseEvent) => void, off = false) => <button type="button" className="tool" aria-label={label} title={phone ? undefined : label} disabled={off} onClick={onClick}><Draw it={it} /></button>;
  const say = (paths: string[]) => (paths.length === 1 ? `“${nameIn(paths[0]!)}”` : things(paths.length));
  /** Offers to keep a folder at hand, unless it is there anyway. */
  const starring = (path: string) => !places.some((p) => p.path === path) && (favourites.some((f) => f.path === path) ? <button type="button" onClick={() => star(path, null)}><Draw it="star" />Remove from favourites</button> : <button type="button" onClick={() => star(path, favourites.length)}><Draw it="star" />Add to favourites</button>);
  const onDesktop = (path: string) => { const id = `folder:${path}`; return widgets.includes(id) ? <button type="button" onClick={() => { setAsked(null); takeWidget(id); }}><Draw it="desktop" />Take off the desktop</button> : <button type="button" onClick={() => { setAsked(null); putWidget(id); setNote({ text: `“${nameIn(path)}” is on the desktop now.`, bad: false }); }}><Draw it="desktop" />Put on the desktop</button>; };
  const start = (p: Place) => <button key={p.path} type="button" data-kind={p.kind} aria-current={(!phone && p === placeNow) || undefined} title={!phone && p.kind === 'favourite' ? p.path : undefined} onClick={() => go(p.path)} onContextMenu={p.kind === 'favourite' ? (e) => { e.preventDefault(); setAsked({ what: 'favourite', place: p, x: e.clientX, y: e.clientY }); } : undefined}>{p.kind === 'favourite' ? <Picture name={p.name} folder /> : <Draw it={p.kind} />}<bdi>{p.name}</bdi>{twice(p)}</button>;
  /** The whole home folder is searched anyway. */
  const narrow = folder !== '' && folder !== home;
  const seeker = (
    <label key="seek" className="look-for"><Draw it="find" /><input ref={field} type="search" value={at.words ?? ''} placeholder="Search" aria-label="Search files by name" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="search"
      onFocus={() => { if (phone && !searches) seek('', false); }}
      onChange={(e) => { foundTop.current = 0; if (scroller.current) scroller.current.scrollTop = 0; seek(e.target.value, at.near); }}
      onKeyDown={(e) => {
        const first = scroller.current?.querySelector<HTMLElement>('.item .what');
        if (e.key === 'Enter' && phone) e.currentTarget.blur();
        else if (e.key === 'Enter' && finding) { if (found?.words !== wanted) entered.current = wanted; else if (found.items[0]) openIt(found.items[0]); }
        else if (e.key === 'ArrowDown' && first) { e.preventDefault(); first.focus(); pick(first.dataset.path!); }
        else if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.blur(); if (searches) history.back(); }
      }} /></label>
  );
  const quoted = (paths: string[]) => new Intl.ListFormat('en-GB').format(paths.map((p) => `“${places.find((x) => x.path === p)?.name ?? nameIn(p)}”`));
  const results = finding && (
    <>
      <div className="scope">
        {narrow && <div className="either" role="group" aria-label="Where to search">{([[false, 'Everywhere'], [true, way.at(-1)?.name ?? 'This folder']] as const).map(([near, name]) => <button key={String(near)} type="button" aria-pressed={at.near === near} onClick={() => { foundTop.current = 0; seek(at.words!, near); }}><bdi>{name}</bdi></button>)}</div>}
        <p role="status">{!found ? (lost ? '' : 'Searching…') : found.items.length ? `${found.more ? 'The best ' : ''}${found.items.length} found${found.over ? '' : ', still searching…'}` : found.over ? '' : 'Searching…'}</p>
      </div>
      <ul className="lines-of found">{seen.map((i) => <Entry key={i.path} item={i} on={picked.has(i.path)} picking={picking} phone={phone} when={dayOf(i.changed, hourCycle)} calls={calls} words={found!.words} places={places} />)}</ul>
      {found?.more && <p className="told">There are more. Write more of the name to find them.</p>}
      {found?.over && !found.items.length && <div className="empty"><p>{`Nothing ${at.near && narrow ? 'in here ' : ''}is called “${found.words}”.`}</p>{at.near && narrow && <button type="button" className="quiet" onClick={() => seek(at.words!, false)}>Search everywhere</button>}</div>}
      {found && found.waiting.length > 0 && <p className="told">Still waiting for {quoted(found.waiting)}. The Mac may be asking on its own screen whether Homeport may look in there.</p>}
      {found && found.shut.length > 0 && <p className="told">macOS does not let Homeport look into {quoted(found.shut)}. To allow it, add node on the Mac to System Settings → Privacy & Security → Full Disk Access.</p>}
      {found?.full && <p className="told">There are too many files to go through all of them. Open a folder first, and search in there.</p>}
      {lost && <div className="empty" role="alert"><p>{lost}</p><button type="button" className="quiet" onClick={() => { setLost(null); setTurn((n) => n + 1); }}>Try again</button></div>}
    </>
  );

  const list = (
    <div ref={scroller} className="files-list" onScroll={(e) => { if (finding) { foundTop.current = e.currentTarget.scrollTop; return; } const known = lately.current.get(folder); if (known && has) known.top = e.currentTarget.scrollTop; }} onPointerDown={(e) => { press.current = e.pointerType; if (e.pointerType === 'mouse' && !e.button && !picking && !(e.target as Element).closest('button')) setPicked(new Set()); }}>
      {results || <>
      {has && !how.tiles && !phone && seen.length > 0 && (
        <div className="sorts">{([['name', 'Name'], ['changed', 'Changed'], ['size', 'Size']] as const).map(([by, name]) => <button key={by} type="button" aria-pressed={how.by === by} onClick={() => change({ by, down: how.by === by ? !how.down : by !== 'name' })}>{name}{how.by === by && <svg viewBox="0 0 20 20" aria-label={how.down ? 'descending' : 'ascending'}><path d={how.down ? 'M6 8l4 4 4-4' : 'M6 12l4-4 4 4'} /></svg>}</button>)}</div>
      )}
      <ul className={how.tiles && !phone ? 'tiles' : 'lines-of'}>{shown.map((i) => <Entry key={i.path} item={i} on={picked.has(i.path)} picking={picking} phone={phone} when={dayOf(i.changed, hourCycle)} calls={calls} />)}</ul>
      {seen.length > shown.length && <button type="button" className="quiet more" onClick={() => setAll(true)}>Show all {seen.length} items</button>}
      {!has && !wrong && slow && <p className="empty">Still waiting. The Mac may be asking on its own screen whether this folder may be opened.</p>}
      {!has && wrong && <div className="empty" role="alert"><p>{wrong}</p><button type="button" className="quiet" onClick={() => { setWrong(null); void load(folder); }}>Try again</button></div>}
      {has && !seen.length && <p className="empty">{here.length ? 'Only hidden files are in here.' : `This folder is empty. ${phone ? 'Upload something to it.' : 'Drop files here to upload them.'}`}</p>}
      </>}
    </div>
  );
  const said = note && <div role={note.bad ? 'alert' : 'status'} className="said"><span>{note.text}</span><button type="button" onClick={() => setNote(null)}>OK</button></div>;
  const frameTools = <>{tool(full ? 'unfull' : 'full', full ? 'Make the window smaller' : 'Fill the screen', () => setFull(!full))}{tool('hide', 'Hide the files', onClose)}</>;
  const thing = (item: Item): Hit => ({ ...item, path: join(folder, item.name) });
  const acts: PreviewActs = { get: (name) => fetchThem([join(folder, name)]), rename: (item) => setAsked({ what: 'name', item: thing(item) }), move: (name) => setAsked({ what: 'move', paths: [join(folder, name)] }), trash: (name) => setAsked({ what: 'trash', paths: [join(folder, name)] }), menu: (item, e) => setAsked({ what: 'menu', item: thing(item), ...spot(e) }) };
  return (
    <section ref={frame} data-part="files" data-panel role="dialog" aria-label="Files" className="window files" inert={!open} onKeyDown={keys} data-over={over || undefined} {...drop}>
      <svg className="defs" aria-hidden="true"><linearGradient id="folder-front" x2="0" y2="1"><stop stopColor="#ffb98f" /><stop offset="1" stopColor="#ff8d50" /></linearGradient></svg>
      <input ref={chooser} type="file" multiple hidden onChange={(e) => { put(e.target.files ?? []); e.target.value = ''; }} />
      <div className="behind" inert={!!large}>
      {phone ? (
        <>
          <header>{at.folder || searches ? <button type="button" className="upward" onClick={goUp}><Draw it="back" /><bdi>{above.name}</bdi></button> : <span className="upward" />}{at.folder && !searches && tool('find', 'Search', () => { flushSync(() => seek('', false)); focusField(); })}{at.folder && !searches && tool('dots', 'Order and hidden files', (e) => setAsked({ what: 'look', ...spot(e) }))}{tool('hide', 'Hide the files', onClose)}</header>
          {(picking || !searches) && <h2 key="title" tabIndex={-1} dir="auto">{picking ? `${chosen.length} selected` : at.folder ? way.at(-1)?.name : 'Files'}</h2>}
          {(searches || !at.folder) && seeker}
        </>
      ) : (
        <header {...bar}>
          {tool('back', 'Back', () => history.back(), at.deep < 2)}{tool('forward', 'Forward', () => history.forward(), at.deep >= furthest)}
          {searches ? <nav className="way"><h2 tabIndex={-1}>Search</h2></nav> : <nav className="way" aria-label="Where this folder is">{way.map((w, i) => (i < way.length - 1 ? <span key={w.path}><button type="button" onClick={() => go(w.path)}><bdi>{w.name}</bdi></button><Draw it="forward" /></span> : <h2 key={w.path} tabIndex={-1} dir="auto">{w.name}</h2>))}</nav>}
          {!searches && <>{tool(how.tiles ? 'rows' : 'tiles', how.tiles ? 'Show as rows' : 'Show as icons', () => change({ tiles: !how.tiles }))}
          {tool('fold', 'New folder', () => setAsked({ what: 'name', item: null }), !has)}
          {terminal && tool('terminal', 'Open this folder in the terminal', () => onTerminal(folder), !has)}</>}
          {tool('dots', 'Order and hidden files', (e) => setAsked({ what: 'look', ...spot(e) }))}
          {!searches && <button type="button" className="send strong" disabled={!has} onClick={upload}><Draw it="up" />Upload</button>}
          {frameTools}
        </header>
      )}
      {phone && !at.folder && !finding ? (
        <div className="files-list">{favourites.length > 0 && <><h3>Favourites</h3><div className="starts">{favourites.map(start)}</div><h3>Places</h3></>}<div className="starts">{places.map(start)}</div></div>
      ) : (
        <div className="halves">
          {!phone && <div className="aside">{seeker}<nav className="places" aria-label="Places">{favourites.length > 0 && <><h3>Favourites</h3>{favourites.map(start)}<h3>Places</h3></>}{places.map(start)}</nav></div>}
          {list}
        </div>
      )}
      {!large && said}
      <Sending shown={!!folder} />
      {several ? (
        <footer className={phone ? 'four' : 'chosen'} role="toolbar" aria-label="What to do with the selected ones">
          {!phone && <b>{chosen.length} selected</b>}
          <button type="button" disabled={!chosen.length} onClick={() => fetchThem(chosen)}><Draw it="down" />Download</button>
          <button type="button" disabled={!chosen.length} onClick={() => setAsked({ what: 'move', paths: chosen })}><Draw it="move" />Move to…</button>
          <button type="button" disabled={!chosen.length} onClick={() => setAsked({ what: 'trash', paths: chosen })}><Draw it="bin" />{phone ? 'Trash' : 'Move to Trash'}</button>
          <button type="button" onClick={() => { setPicking(false); setPicked(new Set()); }}><Draw it="close" />Cancel</button>
        </footer>
      ) : phone && at.folder && !searches && (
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
        const { item } = asked; const paths = chosen.length > 1 && picked.has(item.path) ? chosen : [item.path]; const one = paths.length === 1;
        return (
          <Sheet label={say(paths)} at={phone ? null : asked} onClose={() => setAsked(null)}>
            {phone && <div className="about"><Thumb item={item} path={item.path} /><span className="name"><b dir="auto">{item.name}</b><small>{[amount(item), small(dayOf(item.changed, hourCycle))].filter(Boolean).join(', ')}</small></span></div>}
            {one && !phone && !large && <button type="button" onClick={() => openIt(item)}><Draw it={item.folder ? 'open' : onNote && isNote(item.name) ? 'sheet' : 'open'} />{!item.folder && onNote && isNote(item.name) ? 'Open in Notes' : 'Open'}</button>}
            {one && finding && <button type="button" onClick={() => reveal(item.path)}><Draw it="find" />Show in its folder</button>}
            {one && item.folder && starring(item.path)}
            {one && item.folder && onDesktop(item.path)}
            {one && onCode && (item.folder || isNote(item.name)) && <button type="button" onClick={() => { setAsked(null); keepWords(); onCode(item.path, item.folder); }}><Draw it="code" />Open in Code</button>}
            <button type="button" onClick={() => fetchThem(paths)}><Draw it="down" />{one && !item.folder ? 'Download' : 'Download as zip'}</button>
            {one && item.folder && terminal && <button type="button" onClick={() => { setAsked(null); keepWords(); onTerminal(item.path); }}><Draw it="terminal" />Open in Terminal</button>}
            {one && <button type="button" onClick={() => setAsked({ what: 'name', item })}><Draw it="pen" />Rename</button>}
            <button type="button" onClick={() => setAsked({ what: 'move', paths })}><Draw it="move" />Move to…</button>
            <button type="button" className="bad" onClick={() => setAsked({ what: 'trash', paths })}><Draw it="bin" />Move to Trash</button>
          </Sheet>
        );
      })()}
      {asked?.what === 'look' && (
        <Sheet label="Order and hidden files" at={phone ? null : asked} onClose={() => setAsked(null)}>
          {!searches && starring(folder)}
          {!searches && folder && onDesktop(folder)}
          {!searches && ([['name', 'By name', false], ['changed', 'Newest first', true], ['size', 'Largest first', true]] as const).map(([by, name, down]) => <button key={by} type="button" aria-pressed={how.by === by && how.down === down} onClick={() => { change({ by, down }); setAsked(null); }}>{how.by === by && how.down === down ? <Draw it="tick" /> : <svg viewBox="0 0 20 20" aria-hidden="true" />}{name}</button>)}
          <div className="setting"><span>Show hidden files</span><Switch on={how.hidden} label="Show hidden files" onChange={() => change({ hidden: !how.hidden })} /></div>
        </Sheet>
      )}
      {asked?.what === 'favourite' && (() => {
        const { place } = asked; const index = favourites.findIndex((f) => f.path === place.path);
        return (
          <Sheet label={place.name} at={phone ? null : asked} onClose={() => setAsked(null)}>
            {index > 0 && <button type="button" onClick={() => star(place.path, index - 1)}><Draw it="higher" />Move up</button>}
            {index < favourites.length - 1 && <button type="button" onClick={() => star(place.path, index + 1)}><Draw it="lower" />Move down</button>}
            {starring(place.path)}
          </Sheet>
        );
      })()}
      {asked?.what === 'name' && <Naming item={asked.item} onClose={() => setAsked(null)} onDone={async (name) => { if (asked.item) await ask('rename', { path: asked.item.path, name }); else await ask('folder', { into: folder, name }); done(asked.item ? `Renamed to “${name}”.` : `Created “${name}”.`, [], asked.item ? { from: asked.item.path, to: join(parentOf(asked.item.path), name) } : undefined); }} />}
      {asked?.what === 'trash' && (
        <Doing title={`Move ${say(asked.paths)} to the Trash?`} does="Move to Trash" onClose={() => setAsked(null)} onDo={async () => { await ask('trash', { paths: asked.paths }); done(`${say(asked.paths)} ${asked.paths.length === 1 ? 'is' : 'are'} in the Trash.`, asked.paths); }}>
          <p>{asked.paths.length === 1 ? 'It stays' : 'They stay'} in the Trash of the Mac until somebody empties it.</p>
        </Doing>
      )}
      {asked?.what === 'move' && <Moving what={say(asked.paths)} paths={asked.paths} places={places} favourites={favourites} onClose={() => setAsked(null)} onDo={async (into, name) => { await ask('move', { paths: asked.paths, into }); done(`Moved ${say(asked.paths)} to “${name}”.`, asked.paths); }} />}
    </section>
  );
}

const NONE: Hit[] = [];
interface Calls { click(item: Hit, e: MouseEvent): void; menu(item: Hit, e: MouseEvent): void; get(item: Hit): void }
/** `words` and `places` are there when it was found by a search: then it also says where it is. */
const Entry = memo(function Entry({ item, on, picking, phone, when, calls, words, places }: { item: Hit; on: boolean; picking: boolean; phone: boolean; when: string; calls: Calls; words?: string; places?: Place[] }) {
  const much = amount(item);
  const name = words === undefined ? item.name : item.name.normalize('NFC');
  const way = places && wayTo(parentOf(item.path), places).map((w) => w.name);
  return (
    <li className="item" data-on={on || undefined} onContextMenu={(e) => calls.menu(item, e)}>
      <button type="button" className="what" data-path={item.path} aria-pressed={picking || on ? on : undefined} onClick={(e) => calls.click(item, e)}>
        {picking && <i className="mark">{on && <Draw it="tick" />}</i>}
        <Thumb item={item} path={item.path} />
        <span className="name"><b dir="auto">{words === undefined ? name : <Marked line={name} marks={marksIn(name, fold(words).split(/\s+/))} />}</b><small>{way ? (way.length > 1 && places![0]?.name === way[0] ? way.slice(1) : way).map((w, i) => <span key={i}>{i > 0 && ' › '}<bdi>{w}</bdi></span>) : phone ? [much, small(when)].filter(Boolean).join(', ') : much}</small></span>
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
function Moving({ what, paths, places, favourites, onClose, onDo }: { what: string; paths: string[]; places: Place[]; favourites: Place[]; onClose: () => void; onDo: (into: string, name: string) => Promise<void> }) {
  const [folder, setFolder] = useState(() => parentOf(paths[0]!));
  const [found, setFound] = useState<string[] | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  useEffect(() => {
    if (!folder) return;
    let gone = false;
    setFound(null); setWrong(null);
    look(folder).then(({ items }) => { if (!gone) setFound(items.filter((i) => i.folder && !i.hidden && !paths.includes(join(folder, i.name))).map((i) => i.name).sort(abc.compare)); }, (error: Error) => { if (!gone) setWrong(error.message); });
    return () => { gone = true; };
  }, [folder, paths]);
  const way = wayTo(folder, places);
  const name = folder ? (way.at(-1)?.name ?? '') : 'Places';
  return (
    <Doing title={`Move ${what}`} does="Move here" off={!folder || paths.every((p) => parentOf(p) === folder) || found === null} onClose={onClose} onDo={() => onDo(folder, name)}>
      <div className="target">
        <p className="to">{folder ? <button type="button" className="upward" onClick={() => setFolder(way.length > 1 ? parentOf(folder) : '')}><Draw it="back" /><b dir="auto">{name}</b></button> : <b>{name}</b>}</p>
        <div className="folders">
          {!folder ? [...favourites, ...places].map((p) => <button key={p.path} type="button" onClick={() => setFolder(p.path)}>{p.kind === 'favourite' ? <Picture name={p.name} folder /> : <Draw it={p.kind} />}<bdi>{p.name}</bdi></button>) : found?.map((n) => <button key={n} type="button" onClick={() => setFolder(join(folder, n))}><Picture name={n} folder /><bdi>{n}</bdi></button>)}
          {folder && found?.length === 0 && <p>No folders in here.</p>}
          {wrong && <p role="alert">{wrong}</p>}
        </div>
      </div>
    </Doing>
  );
}
