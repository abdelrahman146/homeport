import '@fontsource-variable/jetbrains-mono';
import { type MouseEvent, type PointerEvent as Press, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Change, Found, Look, Run, Seen, Start, Task, Text } from '../shared/code.ts';
import { showsAs } from '../shared/files.ts';
import type { Place as Target } from '../shared/help.ts';
import { LANGUAGES, commandFor, languageBy, languageOf } from '../shared/languages.ts';
import { Mistakes, MistakeList, Need, Tapped } from './Assist.tsx';
import { helperOf } from './assist.ts';
import { Bench, type OpenFile, baseOf, folderOf, letters, showWoven } from './bench.ts';
import { weave } from './diff.ts';
import { Draw, type Drawn } from './drawings.tsx';
import { clamp } from './motion.ts';
import { Doing, type Failed, Marked, Naming, Sheet, abc, asker, things } from './parts.tsx';
import { type Heard, Runner } from './runner.ts';
import { hourCycleOf, useSettings } from './settings.ts';
import { useWindow } from './window.ts';

const ask = asker('code');
const isInside = (inner: string, outer: string) => inner === outer || inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`);
const join = (folder: string, name: string) => (folder.endsWith('/') ? folder : `${folder}/`) + name;
const isTouch = matchMedia('(pointer: coarse)');

/** What the browser remembers for each step, so that its back button leads through projects and files. */
interface Where { project?: string | undefined; file?: string | undefined; /** Shows what changed in the file, instead of the file. */ changes?: boolean | undefined; /** What is run in the project, shown large on a phone. */ task?: string | undefined; from?: 'files' | undefined; /** How many times somebody went to a definition to get here, and from which file. */ leaps?: number | undefined; came?: string | undefined; /** Part of a language or a library, which nobody wants to change by accident. */ foreign?: boolean | undefined }
interface Step extends Where { own?: boolean; deep?: number; code?: true; /** How many things had got another name by then. */ names?: number; /** Where somebody was in the file when they left it for a definition. */ spot?: { line: number; column: number } }
const step = () => (history.state ?? {}) as Step;
const isHere = () => location.hash === '#code';

// ---------- kept on each device
interface Kept { wide: Record<string, string[]>; tabs: Record<string, string[]>; last: Record<string, string>; height: number; /** Helpers that are not wanted here. */ later: string[] }
const KEY = 'homeport code';
function readKept(): Kept {
  let k: Partial<Kept> = {};
  try { k = (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as Partial<Kept>; } catch { /* starts anew */ }
  const map = <T,>(x: unknown) => (x && typeof x === 'object' ? x : {}) as Record<string, T>;
  return { wide: map(k.wide), tabs: map(k.tabs), last: map(k.last), height: typeof k.height === 'number' ? k.height : 170, later: Array.isArray(k.later) ? k.later : [] };
}

// ---------- words
function dayOf(ms: number) {
  const [then, now] = [new Date(ms), new Date()]; const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(then).setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', ...(then.getFullYear() !== now.getFullYear() && { month: 'short', year: 'numeric' }) }).format(then);
}
const long = (ms: number) => (ms < 60_000 ? `${Math.max(0.1, ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
const count = (c: Change) => [c.plus ? `+${c.plus}` : '', c.minus ? `−${c.minus}` : ''].filter(Boolean).join(' ') || (c.what === 'gone' ? 'deleted' : c.what);
const taskOf = (file: string) => `file:${file}`;
function runWords(run: Run, hourCycle: string, short = false): { text: string; look: 'good' | 'bad' | 'soft' } {
  if (!run.ended) return { text: `${run.stopped ? 'Stopping' : 'Running'} since ${new Intl.DateTimeFormat('en-GB', { hour: hourCycle.startsWith('h2') ? '2-digit' : 'numeric', minute: '2-digit', hourCycle: hourCycle as 'h23' }).format(run.began)}`, look: 'good' };
  if (run.stopped) return { text: 'Stopped', look: 'soft' };
  const fine = run.code === 0;
  if (run.said) return { text: run.said, look: fine ? 'good' : 'bad' };
  return fine ? { text: short ? long(run.ended - run.began) : `Finished in ${long(run.ended - run.began)}`, look: 'good' } : { text: `Ended with the code ${run.code}`, look: 'bad' };
}
const Badge = ({ of, empty = 'sheet' }: { of: string | null; empty?: Drawn }) => { const l = languageBy(of); return <span className="badge" style={l ? { background: l.color } : undefined} aria-hidden="true">{l ? l.sign : <Draw it={empty} />}</span>; };

type Asked =
  | { what: 'more' | 'tasks' | 'mistakes'; x: number; y: number } | { what: 'menu'; path: string; folder: boolean; x: number; y: number } | { what: 'entry'; path: string; x: number; y: number }
  | { what: 'project' | 'script' | 'folder' } | { what: 'new'; into: string; folder: boolean } | { what: 'name' | 'trash' | 'close'; path: string };

export function Code({ open, wanted, terminal, accent, onTerminal, onClose, onSignedOut }: { open: boolean; /** What was chosen in another window. */ wanted: RefObject<{ path: string; folder: boolean } | null>; terminal: boolean; accent: string; onTerminal: (folder: string) => void; onClose: () => void; onSignedOut: () => void }) {
  const { clock, mono, motion } = useSettings();
  const hourCycle = useMemo(() => hourCycleOf(clock), [clock]);
  const frame = useRef<HTMLElement>(null);
  const { phone, full, setFull, drag, bar } = useWindow(frame, open);
  const [at, setAt] = useState<Where & { deep: number }>({ deep: 1 });
  const [start, setStart] = useState<Start | null>(null);
  const [seen, setSeen] = useState<Seen['project']>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [fault, setFault] = useState<{ path: string; why: string } | null>(null);
  const [kept, setKept] = useState(readKept);
  const [side, setSide] = useState<'files' | 'search' | 'changes'>('files');
  const [asked, setAsked] = useState<Asked | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [words, setWords] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [seeking, setSeeking] = useState(false);
  const [writing, setWriting] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const [heard, setHeard] = useState<Heard>({ runs: [], lost: false, on: null });
  /** The result below the text is shown until somebody closes it. */
  const [below, setBelow] = useState(false);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const field = useRef<HTMLInputElement>(null);
  const goal = useRef<{ path: string; line: number; column: number } | null>(null);

  const fail = useCallback((error: unknown) => { if ((error as Failed).status === 401) onSignedOut(); else setNote({ text: (error as Error).message, bad: true }); }, [onSignedOut]);
  useEffect(() => { if (!note || note.bad) return; const timer = setTimeout(() => setNote(null), 4000); return () => clearTimeout(timer); }, [note]);
  const keep = useCallback((part: (k: Kept) => Partial<Kept>) => setKept((k) => { const all = { ...k, ...part(k) }; try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* until the page is closed */ } return all; }), []);

  // ---------- the editor, and what is run: they stay while the window is hidden
  const latest = useRef({ goTo: (_path: string, _line: number, _column: number) => {}, fail, leap: (_to: Target) => {} });
  const [bench, setBench] = useState<Bench | null>(null);
  const [runner, setRunner] = useState<Runner | null>(null);
  useEffect(() => {
    const it = new Bench({ told: redraw, go: (to) => latest.current.leap(to), note: (text, bad) => setNote({ text, bad }) }); const other = new Runner({ heard: setHeard, failed: (why) => latest.current.fail(new Error(why)), goTo: (...to) => latest.current.goTo(...to) });
    setBench(it); setRunner(other);
    const away = () => it.keepAll(); const hidden = () => { if (document.hidden) away(); };
    addEventListener('pagehide', away); document.addEventListener('visibilitychange', hidden);
    return () => { removeEventListener('pagehide', away); document.removeEventListener('visibilitychange', hidden); it.end(); other.quit(); };
  }, []);
  useEffect(() => { if (!runner || !open) return; runner.begin(); return () => runner.pause(); }, [runner, open]);
  useEffect(() => { runner?.look(mono, phone, motion, accent); }, [runner, mono, phone, motion, accent]);

  // ---------- where to
  /** What got another name: the steps from before still say the old one. */
  const moved = useRef<[was: string, is: string][]>([]);
  const arrive = useCallback(() => { const s = step(); const nowAt = (path: string | undefined) => path && moved.current.slice(s.names ?? 0).reduce((p, [was, is]) => (isInside(p, was) ? is + p.slice(was.length) : p), path); setAt({ project: nowAt(s.project), file: nowAt(s.file), changes: s.changes, task: s.task, from: s.from, leaps: s.leaps, came: nowAt(s.came), foreign: s.foreign, deep: s.deep ?? 1 }); setAsked(null); setSeeking(false); setWriting(false); }, []);
  const go = useCallback((to: Where, instead = false) => {
    const s = step();
    history[instead ? 'replaceState' : 'pushState']({ code: true, names: moved.current.length, own: true, deep: (s.deep ?? 1) + (instead ? 0 : 1), ...(instead && { leaps: s.leaps, came: s.came }), ...to } satisfies Step, '', '#code');
    arrive();
  }, [arrive]);
  const last = useRef(at);
  last.current = at;
  useEffect(() => {
    if (!open) return;
    const { own, deep } = step(); const to = wanted.current;
    if (to) { wanted.current = null; history.replaceState({ own: own ?? true, deep: deep ?? 1, code: true, names: moved.current.length, ...(to.folder ? { project: to.path } : { file: to.path }), from: 'files' } satisfies Step, '', '#code'); if (to.folder) ask('open', { path: to.path }).catch(fail); }
    else if (!step().code) { const { project, file, changes, task } = last.current; history.replaceState({ own: own ?? true, deep: deep ?? 1, code: true, names: moved.current.length, project, file, changes, task } satisfies Step, '', '#code'); }
    arrive();
    const back = () => { if (!isHere()) return; const { spot, file } = step(); if (spot && file) goal.current = { path: file, ...spot }; arrive(); };
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, [open, arrive, wanted, fail]);
  const { project, file } = at;
  const root = project ?? (file ? folderOf(file) : '');
  const tabs = (project && kept.tabs[project]) || [];
  /** Out of a file on a phone, and out of the project elsewhere, whatever was looked up in between. */
  const goUp = () => { const by = phone ? 1 : 1 + (at.leaps ?? 0); if (at.deep > by) history.go(-by); else if (project && phone && (file || at.task)) go({ project }, true); else go({}, true); };
  const show = useCallback((path: string, more: { changes?: boolean; to?: { line: number; column: number } } = {}) => {
    const { project: inside, file: now, changes, from } = last.current;
    if (more.to) goal.current = { path, ...more.to };
    if (path === now && !!more.changes === !!changes) { redraw(); return; }
    const within = inside !== undefined && isInside(path, inside);
    go({ project: within ? inside : undefined, file: path, changes: more.changes || undefined, from }, within && (!phone || now !== undefined));
  }, [go, phone]);
  /** Goes to a definition. The way back leads to the same place. */
  const leap = (to: Target) => {
    const { project: inside, file: now, from, leaps, foreign: out } = last.current; const s = step();
    history.replaceState({ ...s, spot: bench!.spot() } satisfies Step, '', '#code');
    goal.current = { path: to.path, line: to.from.line + 1, column: to.from.column + 1 };
    go({ project: inside, file: to.path, from, leaps: (leaps ?? 0) + 1, came: now, foreign: !inside && (out || !isInside(to.path, folderOf(now!))) ? true : undefined });
  };
  latest.current = { fail, leap, goTo: (path, line, column) => show(path, { to: { line, column } }) };

  // ---------- what there is
  const lately = useRef('');
  const loadStart = useCallback(async () => { try { setStart(await ask<Start>('start')); setWrong(null); } catch (error) { if ((error as Failed).status === 401) onSignedOut(); else setWrong((error as Error).message); } }, [onSignedOut]);
  const atStart = !project && !file;
  useEffect(() => { if (open) { void loadStart(); if (atStart) ask<{ tools: string[] }>('missing').then((m) => setMissing(m.tools), () => {}); } }, [open, atStart, loadStart]);
  const wide = useMemo(() => (project && kept.wide[project]) || [], [project, kept.wide]);
  const asking = useRef({ project, wide });
  asking.current = { project, wide };
  const turn = useRef(0);
  /** Asks for everything that is on the screen, and for the files that are open. */
  const look = useCallback(async () => {
    if (!bench) return;
    const mine = ++turn.current; const about = asking.current;
    const held = [...bench.files.values()].map((f) => ({ path: f.path, have: f.version }));
    if (!about.project && !held.length) return;
    try {
      const got = await ask<Seen>('look', { path: about.project ?? null, wide: about.wide, open: held } satisfies Look);
      for (const path of bench.heard(got.texts, held)) { bench.drop(path); gone.current(path); }
      if (mine !== turn.current || about.project !== asking.current.project) return;
      const text = JSON.stringify(got.project);
      if (text !== lately.current) { lately.current = text; setSeen(got.project); }
      if (got.project) for (const f of bench.files.values()) if (isInside(f.path, got.project.path) && f.head !== got.project.head) void bench.compare(f, got.project.head);
      setWrong(null);
    } catch (error) { if (mine !== turn.current) return; if ((error as Failed).status === 401) onSignedOut(); else if (about.project) { setWrong((error as Error).message); if ((error as Failed).status) { lately.current = ''; setSeen(null); } } }
  }, [bench, onSignedOut]);
  useEffect(() => {
    if (!open || !bench) return;
    const again = () => { if (!document.hidden) void look(); };
    again();
    const timer = setInterval(again, 3000);
    document.addEventListener('visibilitychange', again);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', again); };
  }, [open, bench, look, project, wide]);
  const here = seen && seen.path === project ? seen : null;
  const changes = here?.changes ?? null;
  const changeOf = useMemo(() => new Map((changes ?? []).map((c) => [c.path, c])), [changes]);
  const gone = useRef((_path: string) => {});
  gone.current = (path) => { forgetTab(path); if (path === last.current.file && !last.current.changes) { setNote({ text: `“${baseOf(path)}” is not there any more.`, bad: false }); leaveFile(path); } };

  // ---------- the file on the screen
  const picture = file !== undefined && showsAs(file) === 'picture' && !/\.svg$/i.test(file);
  const text = file !== undefined && !picture && !at.changes;
  const now = (file && bench?.files.get(file)) || null;
  const [turns, again] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!bench) return;
    if (!text) { bench.show(null); return; }
    let over = false;
    setFault(null);
    bench.open(file).then(() => { if (over) return; bench.show(file); redraw(); }, (error: Failed) => { if (over) return; if (error.status === 401) onSignedOut(); else { bench.show(null); setFault({ path: file, why: error.message }); } });
    return () => { over = true; };
  }, [bench, file, text, turns, onSignedOut]);
  const foreign = !!file && (project ? !isInside(file, project) : !!at.foreign);
  const writes = (!phone || writing) && !foreign;
  useEffect(() => { bench?.set(writes, phone); }, [bench, writes, phone]);
  const ready = text && !!now && bench?.on === file;
  useEffect(() => { const to = goal.current; if (!ready || !to || to.path !== file) return; goal.current = null; requestAnimationFrame(() => { bench!.jump(to.line, to.column); if (!isTouch.matches) bench!.view.focus(); }); });
  // On a computer the files of a project stay open in a row.
  useEffect(() => {
    if (!project || !file) return;
    keep((k) => ({ last: { ...k.last, [project]: file }, tabs: phone || k.tabs[project]?.includes(file) ? k.tabs : { ...k.tabs, [project]: [...(k.tabs[project] ?? []), file].slice(-24) } }));
    const up: string[] = []; for (let f = folderOf(file); f !== project && isInside(f, project); f = folderOf(f)) up.push(f);
    if (up.length) keep((k) => (up.every((f) => k.wide[project]?.includes(f)) ? {} : { wide: { ...k.wide, [project]: [...new Set([...(k.wide[project] ?? []), ...up])] } }));
  }, [project, file, phone, keep]);
  useEffect(() => { if (!open || phone || !project || file || !isHere()) return; const to = tabs.includes(kept.last[project] ?? '') ? kept.last[project]! : tabs.at(-1); if (to) go({ project, file: to, from: at.from }, true); }, [open, phone, project, file, go]); // eslint-disable-line
  useEffect(() => { bench?.tidy((path) => !!project && isInside(path, project)); setSide('files'); setWords(''); setBelow(false); }, [bench, project]);
  const helper = text ? helperOf(file) : null; const helped = helper && bench?.assist.states.get(helper);
  if (bench) bench.assist.project = project ?? null;
  // Other files changed, or were saved: what was wrong here may be right now.
  const around = (changes ?? []).map((c) => `${c.path} ${c.plus} ${c.minus}`).join();
  useEffect(() => { if (open) bench?.assist.check(200); }, [bench, open, around, now?.version]);
  const forgetTab = (path: string) => keep((k) => ({ tabs: Object.fromEntries(Object.entries(k.tabs).map(([p, all]) => [p, all.filter((f) => f !== path)])) }));
  /** After a file was closed: the one beside it, or what was there before. */
  const leaveFile = (path: string) => {
    const { project: inside, file: shown } = last.current;
    if (path !== shown) return;
    if (inside && !phone) { const i = tabs.indexOf(path); const next = tabs[i + 1] ?? tabs[i - 1]; go({ project: inside, file: next, from: at.from }, true); if (!next) keep((k) => ({ last: { ...k.last, [inside]: '' } })); } else goUp();
  };
  const closeFile = (path: string, sure = false) => { if (!sure && bench?.files.get(path)?.dirty) { setAsked({ what: 'close', path }); return; } forgetTab(path); leaveFile(path); bench?.drop(path); };
  const save = useCallback(async (path: string) => { try { const fine = await bench!.save(path); if (fine) void look(); return fine; } catch (error) { fail(error); return false; } }, [bench, look, fail]);

  // ---------- running
  const runs = heard.runs;
  const runOf = (task: string) => runs.find((r) => r.folder === root && r.task === task);
  const shown = runs.find((r) => r.id === heard.on && r.folder === root && (project || r.task === taskOf(file ?? ''))) ?? null;
  /** What is run is what is on the screen, so that is saved first. */
  const run = async (task: string, command: string) => {
    for (const f of bench?.files.values() ?? []) if (f.dirty && (f.path === file || (project && isInside(f.path, project))) && !(await save(f.path))) { if (f.clash) setNote({ text: `“${baseOf(f.path)}” was changed somewhere else. Choose which one to keep first.`, bad: true }); return; }
    setAsked(null); setBelow(true); runner!.run(root, task, command);
  };
  const stop = (one: Run) => { setAsked(null); runner!.end(one.id); };
  const showRun = (one: Run) => { setAsked(null); setBelow(true); runner!.show(one.id); };
  const fileCommand = file && !picture && !foreign ? commandFor(file, root, project ? (here?.goModule ?? false) : false) : null;
  const fileTask: Task | null = file && fileCommand ? { id: taskOf(file), name: baseOf(file), command: fileCommand } : null;
  const tasks = here?.tasks ?? [];
  const main = project ? (['test', 'start', 'run', 'dev'].map((id) => tasks.find((t) => t.id === id)).find(Boolean) ?? tasks[0] ?? fileTask) : fileTask;
  const mainRun = main && runOf(main.id);
  // What still runs, or was run last with this file, is there again when somebody comes back.
  const looked = useRef('');
  const known = runs.length > 0;
  useEffect(() => {
    if (!open || !root || looked.current === root + (project ?? file) || !known) return;
    looked.current = root + (project ?? file);
    const one = project ? runs.filter((r) => r.folder === project && !r.ended).at(-1) : runs.find((r) => r.folder === root && r.task === taskOf(file!));
    if (one) { runner!.show(one.id); setBelow(true); }
  });
  const ended = runs.filter((r) => r.ended).length;
  useEffect(() => { void look(); }, [ended, look]); // it may have written files

  // ---------- looking for words
  useEffect(() => {
    if (!words.trim() || !project) { setFound(null); return; }
    const stopped = new AbortController();
    const timer = setTimeout(() => void fetch(`/api/code/search?${new URLSearchParams({ path: project, words })}`, { signal: stopped.signal }).then(async (r) => { if (!r.ok) throw new Error(((await r.json()) as { error: string }).error); setFound((await r.json()) as Found); }).catch((error: Error) => { if (error.name !== 'AbortError') fail(error); }), 140);
    return () => { stopped.abort(); clearTimeout(timer); };
  }, [words, project, fail]);
  const seek = () => { if (phone) setSeeking(true); else setSide('search'); requestAnimationFrame(() => { field.current?.focus(); field.current?.select(); }); };

  // ---------- what can be done
  const rename = async (path: string, name: string) => {
    const { path: to } = await ask<{ path: string }>('rename', { path, name });
    const other = (f: string) => (isInside(f, path) ? to + f.slice(path.length) : f);
    moved.current.push([path, to]); bench!.moved(other);
    keep((k) => ({ tabs: Object.fromEntries(Object.entries(k.tabs).map(([p, all]) => [other(p), all.map(other)])), wide: Object.fromEntries(Object.entries(k.wide).map(([p, all]) => [other(p), all.map(other)])), last: Object.fromEntries(Object.entries(k.last).map(([p, f]) => [other(p), other(f)])) }));
    if (kept.tabs[path] || start?.projects.some((p) => p.path === path && p.away)) await ask('open', { path: to }).catch(() => {});
    setAsked(null); arrive(); void look(); void loadStart();
  };
  const drop = async (path: string) => {
    await ask('trash', { path });
    setAsked(null); setNote({ text: `“${baseOf(path)}” is in the Trash.`, bad: false });
    const { file: shownFile, project: inside } = last.current;
    for (const f of [...(bench?.files.keys() ?? [])]) if (isInside(f, path) && f !== shownFile) bench!.drop(f);
    if (inside && isInside(inside, path)) go({}, true);
    else if (shownFile && isInside(shownFile, path)) { forgetTab(shownFile); leaveFile(shownFile); bench!.drop(shownFile); }
    keep((k) => ({ tabs: Object.fromEntries(Object.entries(k.tabs).map(([p, all]) => [p, all.filter((f) => !isInside(f, path))])) }));
    void look(); void loadStart();
  };
  const unfold = (folder: string, on: boolean) => keep((k) => ({ wide: { ...k.wide, [project!]: on ? [...new Set([...(k.wide[project!] ?? []), folder])] : (k.wide[project!] ?? []).filter((f) => f !== folder) } }));
  const openProject = async (path: string) => { try { await ask('open', { path }); setAsked(null); go({ project: path }); } catch (error) { if (asked) throw error; fail(error); } };
  const keys = (e: KeyboardEvent) => {
    if (asked || !(e.metaKey || e.ctrlKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === 's') { e.preventDefault(); if (file && now?.dirty) void save(file); } else if (project && (key === 'p' || (key === 'f' && e.shiftKey))) { e.preventDefault(); seek(); }
  };
  const pressed = useRef(keys);
  pressed.current = keys;
  useEffect(() => { if (!open) return; const press = (e: KeyboardEvent) => pressed.current(e); addEventListener('keydown', press); return () => removeEventListener('keydown', press); }, [open]);

  // ---------- drawing
  const spot = (e: MouseEvent) => { const b = e.currentTarget.getBoundingClientRect(); return { x: b.left, y: b.bottom + 6 }; };
  const tool = (it: Drawn, label: string, act: (e: MouseEvent) => void, more: object = {}) => <button type="button" className="tool" aria-label={label} title={phone ? undefined : label} onClick={act} {...more}><Draw it={it} /></button>;
  const short = (path: string) => (start && isInside(path, start.home) ? `~${path.slice(start.home.length)}` : path);
  const inProject = (path: string) => (project && path !== project && isInside(path, project) ? path.slice(project.length + 1) : baseOf(path));
  const name = file ? (project ? inProject(file) : baseOf(file)) : project ? baseOf(project) : 'Code';
  const dirty = !!now?.dirty;
  const change = file ? changeOf.get(file) : undefined;
  const taskName = (task: string) => (task.startsWith('file:') ? baseOf(task) : task);

  const row = (path: string, folder: boolean, deep: number, ignored: boolean) => {
    const on = !folder && path === file; const wideNow = folder && wide.includes(path); const c = changeOf.get(path);
    const touched = c ?? (folder && !wideNow ? (changes ?? []).find((x) => isInside(x.path, path)) : undefined);
    return (
      <li key={path}>
        <div className="leafy" data-on={on || undefined} data-ignored={ignored || undefined} data-what={touched && (folder ? 'changed' : touched.what)} style={{ '--deep': deep } as object} onContextMenu={(e) => { e.preventDefault(); setAsked({ what: 'menu', path, folder, x: e.clientX, y: e.clientY }); }}>
          <button type="button" aria-expanded={folder ? wideNow : undefined} aria-current={on || undefined} onClick={() => (folder ? unfold(path, !wideNow) : show(path))}>
            <span className="fold">{folder && <Draw it={wideNow ? 'hide' : 'forward'} />}</span><Draw it={folder ? 'open' : 'sheet'} /><span className="name"><b>{baseOf(path)}</b></span>
          </button>
          {!folder && bench?.files.get(path)?.dirty && <i className="edited" title="Not saved" />}
          {c && c.what !== 'gone' && <em>{c.what}</em>}
          {phone && tool('dots', `What to do with ${baseOf(path)}`, () => setAsked({ what: 'menu', path, folder, x: 0, y: 0 }))}
        </div>
        {wideNow && tree(path, deep + 1)}
      </li>
    );
  };
  const tree = (folder: string, deep = 0): ReactNode => { const all = here?.folders[folder]; return all && <ul>{[...all].sort((a, b) => Number(b.folder) - Number(a.folder) || abc.compare(a.name, b.name)).map((e) => row(join(folder, e.name), e.folder, deep, e.ignored))}</ul>; };
  const changed = changes && (changes.length ? <ul>{changes.map((c) => <li key={c.path}><div className="leafy" data-what={c.what} data-on={(c.path === file && !!at.changes) || undefined}><button type="button" onClick={() => show(c.path, { changes: true })}><Draw it="sheet" /><span className="name"><b>{phone ? inProject(c.path) : baseOf(c.path)}</b>{!phone && folderOf(c.path) !== project && <small>{inProject(folderOf(c.path))}</small>}</span><em>{count(c)}</em></button></div></li>)}{here!.more > 0 && <li className="empty">And {things(here!.more, 'more file')}.</li>}</ul> : <p className="empty">Nothing changed since the last commit.</p>);
  const finding = <label className="look-for"><Draw it="find" /><input ref={field} type="search" value={words} placeholder="Find files and words" aria-label="Find files and words in this project" autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && found) { const f = found.files[0]; const l = found.lines[0]; if (f) show(f); else if (l) show(l.path, { to: { line: l.lines[0]!.n, column: (l.lines[0]!.marks[0]?.[0] ?? 0) + 1 } }); } if (e.key === 'Escape') { e.stopPropagation(); setWords(''); setSeeking(false); if (!phone) setSide('files'); } }} /></label>;
  const hits = found && (
    <div className="hits code-hits">
      {found.files.length > 0 && <><h3>Files</h3><ul>{found.files.map((f) => <li key={f}><button type="button" onClick={() => show(f)}><b>{baseOf(f)}</b>{folderOf(f) !== project && <small>{inProject(folderOf(f))}</small>}</button></li>)}</ul></>}
      {found.lines.map((f) => <section key={f.path}><h3>{inProject(f.path)}</h3><ul>{f.lines.map((l) => <li key={l.n}><button type="button" onClick={() => show(f.path, { to: { line: l.n, column: 1 } })}><u>{l.n}</u><code><Marked line={l.text} marks={l.marks} /></code></button></li>)}</ul></section>)}
      {!found.files.length && !found.lines.length && <p className="empty">Nothing found.</p>}
      {found.more && <p className="empty">There is more. Write a longer word to see less.</p>}
    </div>
  );
  const listed = (path: string, sign: ReactNode, when: number, act: () => void, away = false) => (
    <li key={path}><div className="entry"><button type="button" onClick={act}>{sign}<span className="name"><b dir="auto">{baseOf(path)}</b><small>{short(path === folderOf(path) ? path : sign && !away && start && folderOf(path) !== start.root ? folderOf(path) : path)}</small></span>{bench?.files.get(path)?.dirty && <i className="edited" title="Not saved" />}<time>{dayOf(when)}</time></button>{tool('dots', `What to do with ${baseOf(path)}`, (e) => setAsked({ what: 'entry', path, ...spot(e) }))}</div></li>
  );
  const lists = start && <>
    <h3>Projects</h3>
    {start.projects.length ? <ul>{start.projects.map((p) => listed(p.path, <Badge of={p.language} empty="open" />, p.changed, () => void openProject(p.path), p.away))}</ul> : <p className="empty left">New projects go into the folder Projects. You can also open one from another folder.</p>}
    {start.scripts.length > 0 && <><h3>Scripts</h3><ul>{start.scripts.map((s) => listed(s.path, <Badge of={languageOf(s.path)?.id ?? null} />, s.changed, () => go({ file: s.path })))}</ul></>}
  </>;
  const starts: [Drawn, string, 'project' | 'script' | 'folder'][] = [['more', 'New project', 'project'], ['sheet', 'New script', 'script'], ['fold', 'Open a folder', 'folder']];
  const trouble = wrong && <div className="empty" role="alert"><p>{wrong}</p><button type="button" className="quiet" onClick={() => void (atStart ? loadStart() : look())}>Try again</button></div>;
  const frameTools = <>{tool(full ? 'unfull' : 'full', full ? 'Make the window smaller' : 'Fill the screen', () => setFull(!full))}{tool('hide', 'Hide Code', onClose)}</>;
  const toggle = project && change && change.what !== 'gone' && file && tool(at.changes ? 'pen' : 'branch', at.changes ? 'Show the file' : 'Show what changed', () => show(file, { changes: !at.changes }));
  const saves = dirty && <button type="button" className="send" disabled={now?.saving} onClick={() => void save(file!)}><Draw it="tick" />Save</button>;
  const label = main && (main.id === 'test' ? 'tests' : main === fileTask ? '' : main.name);
  const starter = main ? (mainRun && !mainRun.ended ? <button type="button" className="send strong" onClick={() => stop(mainRun)}><Draw it="stop" />Stop {label}</button> : <button type="button" className="send strong" onClick={() => void run(main.id, main.command)}><Draw it="play" />Run {label}</button>) : null;
  const mistakes = ready && helper && <Mistakes bench={bench!} onOpen={(e) => setAsked({ what: 'mistakes', ...spot(e) })} />;
  const others = runs.filter((r) => r.folder === root && !r.ended && r.id !== mainRun?.id).length > 0;

  /** The text, a picture, or what changed. */
  const middle = file && (
    <div className="middle">
      {at.changes && project ? <Changes key={file} path={file} bench={bench!} now={now} change={change} phone={phone} onFail={fail} /> : picture ? <div className="sight"><img src={`/api/code/picture?${new URLSearchParams({ path: file })}`} alt={baseOf(file)} /></div> : <Place bench={bench} hidden={!ready} touch={isTouch.matches} />}
      {ready && foreign && <p className="foreign">This file comes from somewhere else, so it is only for reading.</p>}
      {ready && helper && helped && !kept.later.includes(helper) && <Need helped={helped} assist={bench!.assist} id={helper} onFail={fail} onLater={() => keep((k) => ({ later: [...k.later, helper] }))} />}
      {ready && <Tapped bench={bench!} onGo={leap} />}
      {fault?.path === file && text && <div className="empty" role="alert"><p>{fault.why}</p><button type="button" className="quiet" onClick={again}>Try again</button></div>}
      {now?.clash && text && (
        <div role="alert" className="said asks"><span>{now.clash.now ? 'This file was changed somewhere else, and you have changes that are not saved.' : 'This file was moved or deleted somewhere else, and you have changes that are not saved.'}</span>
          <button type="button" className="strong" onClick={() => void bench!.settle(file, 'mine').then(() => look(), fail)}>{now.clash.now ? 'Keep mine' : 'Save it again'}</button>
          <button type="button" onClick={() => void bench!.settle(file, 'theirs').then((stays) => { if (!stays) { forgetTab(file); leaveFile(file); } }, fail)}>{now.clash.now ? 'Take the other one' : 'Let it go'}</button>
        </div>
      )}
    </div>
  );
  const output = (large: boolean) => shown && (
    <Output runner={runner!} run={shown} words={runWords(shown, hourCycle, phone)} name={shown.command} height={large ? null : kept.height} phone={phone} onHeight={(height) => keep(() => ({ height }))} onList={project && !phone ? (e) => setAsked({ what: 'tasks', ...spot(e) }) : null}>
      {!phone && <>{shown.ended ? tool('again', 'Run again', () => void run(shown.task, shown.command)) : tool('stop', 'Stop', () => stop(shown))}{tool('close', 'Close', () => setBelow(false))}</>}
    </Output>
  );
  const keysRow = phone && writing && bench?.focused && isTouch.matches;
  const footer = (...all: ([Drawn, string, () => void, boolean?] | null | false | undefined)[]) => <footer className="four">{all.filter((x) => !!x).map(([it, what, act, off], i) => <button key={what} type="button" className={i ? undefined : 'strong'} disabled={off} onClick={act}><Draw it={it} />{what}</button>)}</footer>;
  const edit = () => { if (at.changes) show(file!, { changes: false }); setWriting(true); setBelow(false); if (ready) { bench!.set(true, true); bench!.view.focus(); } }; // at once: later, an iPhone brings up no keyboard
  const beside = (by: number) => { const i = (changes ?? []).findIndex((c) => c.path === file) + by; const c = changes?.[i]; return c ? () => show(c.path, { changes: true }) : null; };
  const task = at.task === undefined ? null : (tasks.find((t) => t.id === at.task) ?? null);
  const taskRun = at.task === undefined ? undefined : runOf(at.task);
  useEffect(() => { if (phone && taskRun && taskRun.id !== heard.on) runner!.show(taskRun.id); }, [phone, taskRun?.id]); // eslint-disable-line
  const fileRun = fileTask && runOf(fileTask.id);

  const phoneHead = (up: string | null, tools: ReactNode) => <header>{up !== null ? <button type="button" className="upward" onClick={goUp}><Draw it="back" /><bdi>{up}</bdi></button> : <span className="upward" />}{tools}{tool('hide', 'Hide Code', onClose)}</header>;
  const more = tool('dots', 'More', (e) => setAsked({ what: 'more', ...spot(e) }));
  const phoneView = () => {
    if (atStart) return <>{phoneHead(null, null)}<h2 tabIndex={-1}>Code</h2><div className="files-list">{trouble || lists}</div>{footer(['sheet', 'New script', () => setAsked({ what: 'script' })], ['more', 'New project', () => setAsked({ what: 'project' })], ['fold', 'Open a folder', () => setAsked({ what: 'folder' })])}</>;
    if (file) return (
      <>
        {phoneHead(at.leaps && at.came ? baseOf(at.came) : project ? baseOf(project) : at.from === 'files' ? 'Files' : 'Code', <>{writing && tool('undo', 'Undo', () => bench!.undo())}{saves}{more}</>)}
        <div className="titled"><h2 tabIndex={-1} className="less" dir="auto">{name}</h2>{mistakes}</div>
        {middle}
        {below && shown && shown.task === fileTask?.id && !keysRow && output(false)}
        {keysRow ? <Signs bench={bench!} />
          : at.changes ? footer(change?.what !== 'gone' && ['pen', 'Edit', edit], ['back', 'File before', beside(-1) ?? (() => {}), !beside(-1)], ['forward', 'Next file', beside(1) ?? (() => {}), !beside(1)])
          : writing ? footer(fileTask ? ['play', 'Run', () => { setWriting(false); void run(fileTask.id, fileTask.command); }] : ['tick', 'Save', () => void save(file), !dirty], ['find', 'Find', () => bench!.find()], ['book', 'Only read', () => setWriting(false)])
          : foreign ? footer(['find', 'Find', () => bench!.find(), !ready]) : !picture && footer(fileTask ? (fileRun && !fileRun.ended ? ['stop', 'Stop', () => stop(fileRun)] : [fileRun ? 'again' : 'play', fileRun ? 'Run again' : 'Run', () => void run(fileTask.id, fileTask.command)]) : ['pen', 'Edit', edit, !ready], fileTask && ['pen', 'Edit', edit, !ready], change ? ['branch', 'Changes', () => show(file, { changes: true })] : ['find', 'Find', () => bench!.find(), !ready], terminal && !project && ['terminal', 'Terminal', () => onTerminal(root)])}
      </>
    );
    if (at.task !== undefined) return (
      <>
        {phoneHead(baseOf(project!), more)}
        <h2 tabIndex={-1} className="less">{taskName(at.task)}</h2>
        {output(true) ?? <div className="files-list"><p className="empty">{task ? 'This was not run yet.' : 'This is not part of the project any more.'}</p></div>}
        {task && footer(taskRun && !taskRun.ended ? ['stop', 'Stop', () => stop(taskRun)] : [taskRun ? 'again' : 'play', taskRun ? 'Run again' : 'Run', () => void run(task.id, task.command)], terminal && ['terminal', 'Terminal', () => onTerminal(project!)])}
      </>
    );
    return (
      <>
        {phoneHead(at.from === 'files' ? 'Files' : 'Code', <>{tool('find', 'Find files and words', () => (seeking ? (setSeeking(false), setWords('')) : seek()), { 'aria-pressed': seeking })}{more}</>)}
        <h2 tabIndex={-1} dir="auto">{name}</h2>
        <div className="files-list">
          {seeking && finding}
          {(seeking && hits) || trouble || (here && <>
            {tasks.length > 0 && <><h3>Run</h3><ul>{tasks.map((t) => { const r = runOf(t.id); const says = r && runWords(r, hourCycle); const on = !!r && !r.ended; return <li key={t.id} className="task"><button type="button" onClick={() => { if (!r) void run(t.id, t.command); go({ project, task: t.id, from: at.from }); }}><b>{t.name}</b><small data-look={says?.look}>{says?.text ?? t.does ?? t.command}</small></button><button type="button" className="press" aria-label={`${on ? 'Stop' : 'Run'} ${t.name}`} onClick={() => (on ? stop(r) : void run(t.id, t.command))}><Draw it={on ? 'stop' : 'play'} /></button></li>; })}</ul></>}
            {!!changes?.length && <><h3>Changes</h3>{changed}</>}
            <h3>Files</h3>{tree(project!)}{here.folders[project!]?.length === 0 && <p className="empty left">Nothing in here yet.</p>}
          </>)}
        </div>
      </>
    );
  };
  const comesBack = !!at.leaps && at.came && <button type="button" className="send comes" title="Back to where you were" onClick={() => history.back()}><Draw it="back" /><bdi>{baseOf(at.came)}</bdi></button>;
  const wideView = () => {
    if (atStart) return (
      <>
        <header {...bar}><div className="way"><h2 tabIndex={-1}>Code</h2></div>{frameTools}</header>
        <div className="files-list begin"><div className="three">{starts.map(([it, what, which], i) => <button key={what} type="button" className={i ? undefined : 'strong'} onClick={() => setAsked({ what: which })}><Draw it={it} />{what}</button>)}</div>{trouble || lists}</div>
      </>
    );
    if (!project) return (
      <>
        <header {...bar}>
          <button type="button" className="upward" onClick={goUp}><Draw it="back" /><b>{at.from === 'files' ? 'Files' : 'Code'}</b></button>
          <div className="way centred"><h2 tabIndex={-1} dir="auto">{name}</h2>{dirty && <span>Edited</span>}</div>
          {comesBack}{mistakes}{!picture && tool('find', 'Find in this file', () => bench!.find(), { disabled: !ready })}{more}{starter ? <>{saves}{starter}</> : !picture && !foreign && <button type="button" className="send strong" disabled={!dirty || now?.saving} onClick={() => void save(file!)}><Draw it="tick" />Save</button>}
          {frameTools}
        </header>
        <div className="work">{middle}{below && output(false)}</div>
      </>
    );
    const sides: ['files' | 'search' | 'changes', Drawn, string][] = [['files', 'open', 'Files'], ['search', 'find', 'Find files and words'], ...(changes ? ([['changes', 'branch', `Changes, ${changes.length}`]] as ['changes', Drawn, string][]) : [])];
    return (
      <>
        <header {...bar}>
          <button type="button" className="upward" aria-label={`Back, out of ${name}`} onClick={goUp}><Draw it="back" /><h2 tabIndex={-1} dir="auto">{baseOf(project)}</h2></button>
          <span className="way" />
          {comesBack}{mistakes}{text && tool('find', 'Find in this file', () => bench!.find(), { disabled: !ready })}{toggle}{more}{saves}{starter}{(tasks.length > 0 || fileTask) && tool('hide', 'What else can be run', (e) => setAsked({ what: 'tasks', ...spot(e) }), { className: 'tool lit', 'data-busy': others || undefined })}
          <i className="gap" />{frameTools}
        </header>
        <div className="halves">
          <nav className="shelf" aria-label="The project">
            <div className="sides" role="tablist">{sides.map(([id, it, what]) => <button key={id} type="button" className="tool" role="tab" aria-selected={side === id} aria-label={what} title={what} onClick={() => (id === 'search' ? seek() : setSide(id))}><Draw it={it} />{id === 'changes' && changes!.length > 0 && <span>{changes!.length}</span>}</button>)}</div>
            {side === 'search' && finding}
            <div className="scrolls">{trouble || (side === 'search' ? hits : side === 'changes' ? changed : tree(project))}</div>
          </nav>
          <div className="work">
            {tabs.length > 0 && <div className="tabs" role="tablist" aria-label="Open files">{tabs.map((f) => { const d = bench?.files.get(f)?.dirty; return <div key={f} className="tab" data-on={f === file || undefined} data-dirty={d || undefined} ref={(el) => { if (f === file) el?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }}><button type="button" role="tab" aria-selected={f === file} title={inProject(f)} onClick={() => show(f)}><bdi>{baseOf(f)}</bdi></button><button type="button" aria-label={`Close ${baseOf(f)}${d ? ', not saved' : ''}`} onClick={() => closeFile(f)}><Draw it="close" /></button></div>; })}</div>}
            {middle || <div className="middle"><p className="empty">{here?.folders[project]?.length === 0 ? 'Nothing in here yet.' : 'Choose a file on the left.'}</p></div>}
            {below && output(false)}
          </div>
        </div>
      </>
    );
  };

  const taskRows = [...tasks, ...(fileTask && project ? [fileTask] : [])];
  const act = (it: Drawn, what: string, does: () => void, bad = false) => <button type="button" className={bad ? 'bad' : undefined} onClick={does}><Draw it={it} />{what}</button>;
  const copy = (words: string) => { setAsked(null); void navigator.clipboard.writeText(words).then(() => setNote({ text: 'Copied.', bad: false }), () => setNote({ text: 'The browser did not allow copying.', bad: true })); };
  return (
    <section ref={frame} data-part="code" data-panel role="dialog" aria-label="Code" className="window files book coding" inert={!open}>
      <div className="behind">
        {phone ? phoneView() : wideView()}
        {heard.lost && open && <p role="status" className="said">The connection is lost. Trying again…</p>}
        {note && <div role={note.bad ? 'alert' : 'status'} className="said"><span dir="auto">{note.text}</span><button type="button" onClick={() => setNote(null)}>OK</button></div>}
      </div>
      {!phone && !full && <i className="corner" onPointerDown={(e) => drag(e, 'size')} />}

      {(asked?.what === 'more' || asked?.what === 'menu' || asked?.what === 'tasks' || asked?.what === 'entry' || asked?.what === 'mistakes') && (
        <Sheet label="What to do" at={phone ? null : asked} onClose={() => setAsked(null)}>
          {asked.what === 'tasks' && taskRows.map((t) => { const r = runOf(t.id); const says = r && runWords(r, hourCycle); const on = !!r && !r.ended; return <div key={t.id} className="task"><button type="button" onClick={() => (on ? showRun(r) : void run(t.id, t.command))}><Draw it={on ? 'book' : 'play'} /><span className="name"><b>{t.name}</b><small data-look={says?.look}>{says?.text ?? t.does ?? t.command}</small></span></button>{r && (on ? tool('stop', `Stop ${t.name}`, () => stop(r)) : tool('book', `Show what ${t.name} said`, () => showRun(r)))}</div>; })}
          {asked.what === 'mistakes' && ready && <MistakeList bench={bench!} onChoose={(m) => { setAsked(null); requestAnimationFrame(() => bench!.assist.jump(m)); }} />}
          {asked.what === 'entry' && <>
            {start?.projects.some((p) => p.path === asked.path && p.away) ? act('close', 'Take out of this list', () => { setAsked(null); void ask('forget', { path: asked.path }).then(loadStart, fail); }) : <>
              {act('pen', 'Rename', () => setAsked({ what: 'name', path: asked.path }))}
              {act('bin', 'Move to Trash', () => setAsked({ what: 'trash', path: asked.path }), true)}
            </>}
          </>}
          {asked.what === 'menu' && <>
            {asked.folder && act('sheet', 'New file in here', () => setAsked({ what: 'new', into: asked.path, folder: false }))}
            {asked.folder && act('fold', 'New folder in here', () => setAsked({ what: 'new', into: asked.path, folder: true }))}
            {asked.folder && terminal && act('terminal', 'Open in Terminal', () => { setAsked(null); onTerminal(asked.path); })}
            {act('copy', 'Copy the path', () => copy(inProject(asked.path)))}
            {act('pen', 'Rename', () => setAsked({ what: 'name', path: asked.path }))}
            {act('bin', 'Move to Trash', () => setAsked({ what: 'trash', path: asked.path }), true)}
          </>}
          {asked.what === 'more' && <>
            {phone && ready && act('find', 'Find in this file', () => { setAsked(null); requestAnimationFrame(() => bench!.find()); })}
            {file && text && !phone && act('undo', 'Undo', () => { bench!.undo(); })}
            {file && text && (!phone || writing) && act('redo', 'Redo', () => { bench!.redo(); })}
            {project && !(phone && (file || at.task)) && <>
              {act('sheet', 'New file', () => setAsked({ what: 'new', into: project, folder: false }))}
              {act('fold', 'New folder', () => setAsked({ what: 'new', into: project, folder: true }))}
            </>}
            {shown && below && act('copy', 'Copy the result', () => copy(runner!.text()))}
            {terminal && act('terminal', 'Open in Terminal', () => { setAsked(null); onTerminal(root); })}
            {helper && helped && !helped.needs && helped.state !== 'installing' && act('down', `${helped.state === 'ready' ? 'Update' : 'Install'} ${helped.name}`, () => { setAsked(null); keep((k) => ({ later: k.later.filter((l) => l !== helper) })); void bench!.assist.install(helper).catch(fail); })}
            {file && !foreign && <>{act('pen', 'Rename the file', () => setAsked({ what: 'name', path: file }))}{act('bin', 'Move the file to the Trash', () => setAsked({ what: 'trash', path: file }), true)}</>}
          </>}
        </Sheet>
      )}
      {asked?.what === 'project' && <NewProject root={start ? short(start.root) : '~/Projects'} missing={missing} onClose={() => setAsked(null)} onDone={async (called, language) => { const { path } = await ask<{ path: string }>('project', { name: called, language }); setAsked(null); void loadStart(); go({ project: path }); }} />}
      {asked?.what === 'script' && <NewScript root={start ? short(start.root) : '~/Projects'} missing={missing} onClose={() => setAsked(null)} onDone={async (called, language) => { const { path } = await ask<{ path: string }>('script', { name: called, language }); setAsked(null); void loadStart(); go({ file: path }); }} />}
      {asked?.what === 'folder' && <Choosing home={start?.home ?? ''} short={short} onClose={() => setAsked(null)} onDone={openProject} />}
      {asked?.what === 'new' && <Naming title={`${asked.folder ? 'New folder' : 'New file'} in “${baseOf(asked.into)}”`} does="Create" value="" onClose={() => setAsked(null)} onDone={async (called) => { const { path } = await ask<{ path: string }>('new', { into: asked.into, name: called, folder: asked.folder }); setAsked(null); if (asked.into !== project) unfold(asked.into, true); if (asked.folder) unfold(path, true); await look(); if (!asked.folder) { show(path); if (phone) setWriting(true); } }} />}
      {asked?.what === 'name' && <Naming title="Rename" does="Rename" value={baseOf(asked.path)} upTo={baseOf(asked.path).lastIndexOf('.') > 0 ? baseOf(asked.path).lastIndexOf('.') : baseOf(asked.path).length} onClose={() => setAsked(null)} onDone={(called) => rename(asked.path, called)} />}
      {asked?.what === 'trash' && <Doing title={`Move “${baseOf(asked.path)}” to the Trash?`} does="Move to Trash" onClose={() => setAsked(null)} onDo={() => drop(asked.path)}><p>It stays in the Trash of the Mac until somebody empties it.</p></Doing>}
      {asked?.what === 'close' && (
        <Doing title={`Save “${baseOf(asked.path)}”?`} does="Save" onClose={() => setAsked(null)} onDo={async () => { if (!(await bench!.save(asked.path))) throw new Error('It was changed somewhere else. Open it, and choose which one to keep.'); setAsked(null); closeFile(asked.path, true); }}>
          <p>It has changes that are not saved. <button type="button" className="link" onClick={() => { setAsked(null); closeFile(asked.path, true); }}>Close it without saving</button></p>
        </Doing>
      )}
    </section>
  );
}

/** Where the one editor stands. */
function Place({ bench, hidden, touch }: { bench: Bench | null; hidden: boolean; touch: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (!bench) return; el.current!.append(bench.host); bench.view.requestMeasure(); return () => bench.host.remove(); }, [bench]);
  // An iPhone zooms in on small letters as soon as somebody writes. Fingers can still zoom.
  const small = touch && !!bench?.focused;
  useEffect(() => { if (!small) return; const meta = document.querySelector<HTMLMetaElement>('meta[name=viewport]')!; const { content } = meta; meta.content = `${content}, maximum-scale=1`; return () => { meta.content = content; }; }, [small]);
  // The keyboard of a phone takes half of the room, and the line being written has to stay above it.
  useEffect(() => {
    if (!bench) return;
    let height = el.current!.clientHeight;
    const seen = new ResizeObserver(() => { const less = (el.current?.clientHeight ?? 0) < height; height = el.current?.clientHeight ?? 0; const { view } = bench; if (less && view.hasFocus) requestAnimationFrame(() => view.dispatch({ scrollIntoView: true })); });
    seen.observe(el.current!);
    return () => seen.disconnect();
  }, [bench]);
  return <div ref={el} className="place" hidden={hidden} />;
}

/** What the keyboard of a phone hides behind two taps. */
function Signs({ bench }: { bench: Bench }) {
  const key = (label: string, look: string, act: () => void) => <button key={label} type="button" aria-label={label} onClick={act}>{look}</button>;
  const { indent } = { indent: () => bench.insert(/^\t/m.test(bench.view.state.doc.sliceString(0, 5000)) ? '\t' : '  ') };
  return <div className="keys" role="toolbar" aria-label="More keys" onMouseDown={(e) => e.preventDefault()}>{key('Move in', 'tab', indent)}{['(', ')', '{', '}', '[', ']', '=', '"', "'", '`', ':', ';', '<', '>', '/', '$', '&', '|', '!', '_', '#'].map((c) => key(c, c, () => bench.insert(c)))}</div>;
}

/** What was, in red, and what is, in green. */
function Changes({ path, bench, now, change, phone, onFail }: { path: string; bench: Bench; now: OpenFile | null; change: Change | undefined; phone: boolean; onFail: (error: unknown) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const [says, setSays] = useState<string | null>(null);
  const failed = useRef(onFail);
  failed.current = onFail;
  const which = now ? `${now.version} ${now.head}` : `${change?.plus} ${change?.minus}`; const goneNow = change?.what === 'gone';
  useEffect(() => {
    let over = false; let view: ReturnType<typeof showWoven> | null = null;
    const read = async () => { const file = bench.files.get(path); if (file) return bench.textOf(file); return (await ask<Text>(`text?${new URLSearchParams({ path })}`)).text; };
    Promise.all([ask<{ text: string | null }>(`before?${new URLSearchParams({ path })}`), goneNow ? null : read(), letters()]).then(([{ text: was }, is]) => {
      if (over) return;
      const woven = weave(was, is);
      setSays(woven.lines.every((l) => l.was && l.is) ? 'Nothing changed since the last commit.' : null);
      view = showWoven(el.current!, baseOf(path), woven, phone);
    }).catch((error: Failed) => { if (over) return; if (error.status === 415) setSays('This is not a text, so there are no lines to compare.'); else failed.current(error); });
    return () => { over = true; view?.destroy(); };
  }, [path, bench, which, goneNow, phone]);
  return <>{says && <p className="empty">{says}</p>}<div ref={el} className="place bench woven" /></>;
}

/** What a program says. */
function Output({ runner, run, words, name, height, phone, onHeight, onList, children }: { runner: Runner; run: Run; words: ReturnType<typeof runWords>; name: string; height: number | null; phone: boolean; onHeight: (height: number) => void; onList: ((e: MouseEvent) => void) | null; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => runner.attach(place.current!), [runner]);
  const pull = (e: Press<HTMLElement>) => {
    const el = box.current!; const [y, from] = [e.clientY, el.offsetHeight]; const most = el.parentElement!.clientHeight - 120; const stop = new AbortController(); let now = from;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.addEventListener('pointermove', (m: PointerEvent) => { now = clamp(from + y - m.clientY, 90, Math.max(90, most)); el.style.height = `${now}px`; }, { signal: stop.signal });
    for (const over of ['pointerup', 'pointercancel']) e.currentTarget.addEventListener(over, () => { stop.abort(); onHeight(now); }, { signal: stop.signal });
  };
  return (
    <section ref={box} className="output" aria-label="What it said" data-large={height === null || undefined} style={height === null || phone ? undefined : { height }}>
      {height !== null && !phone && <i className="pull" onPointerDown={pull} />}
      <div className="told-by">{onList ? <button type="button" className="which" onClick={onList}><bdi>{name}</bdi><Draw it="hide" /></button> : <b><bdi>{name}</bdi></b>}<span role="status" data-look={words.look}>{words.text}</span>{children}</div>
      <div ref={place} className="says" data-over={run.ended !== null || undefined} />
    </section>
  );
}

const needs = (id: string | null, missing: string[]) => { const l = languageBy(id); return l?.tool && missing.includes(l.tool) ? `${l.name} is not on this computer yet, so it cannot run until you install it.` : null; };
function useName() { const input = useRef<HTMLInputElement>(null); const [name, setName] = useState(''); useEffect(() => input.current!.focus(), []); return { name: name.trim(), field: <label>Name<input ref={input} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} required /></label> }; }
function NewProject({ root, missing, onClose, onDone }: { root: string; missing: string[]; onClose: () => void; onDone: (name: string, language: string | null) => Promise<void> }) {
  const [language, setLanguage] = useState<string | null>('typescript');
  const { name, field } = useName();
  const kinds: (string | null)[] = ['typescript', 'go', 'python', null];
  return (
    <Doing title="New project" does="Create" off={!name} onClose={onClose} onDo={() => onDone(name, language)}>
      <div className="kinds" role="group" aria-label="Language">{kinds.map((id) => <button key={id ?? ''} type="button" aria-pressed={language === id} onClick={() => setLanguage(id)}><Badge of={id} empty="open" />{languageBy(id)?.name ?? 'Empty'}</button>)}</div>
      {field}
      <p className="hint">{needs(language, missing) ?? `Goes into ${root}/${name || 'its name'}${language ? ', with a first file that runs.' : '.'}`}</p>
    </Doing>
  );
}
function NewScript({ root, missing, onClose, onDone }: { root: string; missing: string[]; onClose: () => void; onDone: (name: string, language: string | null) => Promise<void> }) {
  const [chosen, setChosen] = useState<string>('typescript');
  const { name, field } = useName();
  const kinds = LANGUAGES.filter((l) => l.run);
  const own = languageOf(name); const language = own?.run ? own : languageBy(chosen)!; // an ending that was written says it already
  return (
    <Doing title="New script" does="Create" off={!name} onClose={onClose} onDo={() => onDone(name, language.id)}>
      <div className="kinds many" role="group" aria-label="Language">{kinds.map((l) => <button key={l.id} type="button" aria-pressed={language.id === l.id} onClick={() => setChosen(l.id)}><Badge of={l.id} />{l.name}</button>)}</div>
      {field}
      <p className="hint">{needs(language.id, missing) ?? `Goes into ${root}/Scripts as ${own ? name : `${name || 'name'}.${language.ends[0]}`}.`}</p>
    </Doing>
  );
}
/** Opens a folder from anywhere. */
function Choosing({ home, short, onClose, onDone }: { home: string; short: (path: string) => string; onClose: () => void; onDone: (path: string) => Promise<void> }) {
  const [at, setAt] = useState<{ path: string; up: string | null; names: string[] } | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const to = useCallback((path: string) => { setWrong(null); ask<{ path: string; up: string | null; names: string[] }>(`folders?${new URLSearchParams({ path })}`).then(setAt, (error: Error) => setWrong(error.message)); }, []);
  useEffect(() => to(home), [to, home]);
  const off = !at || at.path === '/' || isInside(home, at.path);
  return (
    <Doing title="Open a folder" does={off ? 'Open' : `Open “${baseOf(at.path)}”`} off={off} onClose={onClose} onDo={() => onDone(at!.path)}>
      <div className="target">
        <p className="to">{at?.up ? <button type="button" className="upward" onClick={() => to(at.up!)}><Draw it="back" /><bdi>{at.up === '/' ? 'The whole computer' : baseOf(at.up)}</bdi></button> : null}<b dir="auto">{at ? (at.path === home ? 'Home' : baseOf(at.path) || 'The whole computer') : ''}</b></p>
        <div className="folders">{wrong ? <p role="alert">{wrong}</p> : at?.names.length ? [...at.names].sort(abc.compare).map((n) => <button key={n} type="button" onClick={() => to(join(at.path, n))}><Draw it="open" /><bdi>{n}</bdi><Draw it="forward" /></button>) : at && <p>No folders in here.</p>}</div>
      </div>
      <p className="hint">{off ? 'Go into the folder of the project.' : short(at.path)}</p>
    </Doing>
  );
}
