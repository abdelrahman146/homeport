import '@fontsource-variable/jetbrains-mono';
import { type MouseEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EditorView } from '@codemirror/view';
import { flushSync } from 'react-dom';
import { type Hit, type Link, type Shelf, baseOf, finder, folderOf, follow, isInside, isNote, titleOf, wayFrom } from '../shared/notes.ts';
import { showsAs } from '../shared/files.ts';
import { Draw, type Drawn } from './drawings.tsx';
import { Editor, write } from './editor.ts';
import { Keeper, type State, sendDrafts } from './keeper.ts';
import { Doing, Failed, Sheet, abc, asker, things } from './parts.tsx';
import { useWindow } from './window.ts';

const ask = asker('notes');
const NEW = 'New note';

/** What the browser remembers for each step, so that its back button leads through folders and notes. */
interface Step { own?: boolean; deep?: number; /** A folder, or '' for the beginning. */ shelf?: string; note?: string | undefined }
const step = () => (history.state ?? {}) as Step;
const isHere = () => location.hash === '#notes';

// ---------- kept on each device
interface Kept { opened: Record<string, number>; wide: string[]; reading: boolean }
const KEY = 'homeport notes';
function readKept(): Kept {
  let k: Partial<Kept> = {};
  try { k = (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as Partial<Kept>; } catch { /* starts anew */ }
  return { opened: k.opened && typeof k.opened === 'object' ? k.opened : {}, wide: Array.isArray(k.wide) ? k.wide : [], reading: k.reading === true };
}
const isTouch = matchMedia('(pointer: coarse)');

type Asked = { what: 'menu'; path: string; folder: boolean; x: number; y: number } | { what: 'more'; x: number; y: number } | { what: 'name'; path: string } | { what: 'folder'; into: string } | { what: 'move'; path: string } | { what: 'trash'; path: string } | { what: 'help' };

export function Notes({ open, wanted, onClose, onSignedOut }: { open: boolean; /** A note to open, chosen in another window. */ wanted: RefObject<string | null>; onClose: () => void; onSignedOut: () => void }) {
  const frame = useRef<HTMLElement>(null);
  const { phone, full, setFull, drag, bar } = useWindow(frame, open);
  const [at, setAt] = useState<{ shelf: string; note: string | undefined; deep: number }>({ shelf: '', note: undefined, deep: 1 });
  const [furthest, setFurthest] = useState(1);
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [kept, setKept] = useState(readKept);
  const [chosen, setChosen] = useState<string | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [words, setWords] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [seeking, setSeeking] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const catcher = useRef<HTMLInputElement>(null);
  const page = useRef<{ keeper: Keeper; editor: Editor } | null>(null);
  /** What to do as soon as the next note is on the screen. */
  const next = useRef<{ fresh?: boolean; to?: { heading: string } | { words: string } }>({});

  const keep = useCallback((part: (k: Kept) => Partial<Kept>) => setKept((k) => { const all = { ...k, ...part(k) }; try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* until the page is closed */ } return all; }), []);
  const fail = useCallback((error: unknown) => { if ((error as Failed).status === 401) onSignedOut(); else setNote({ text: (error as Error).message, bad: true }); }, [onSignedOut]);
  useEffect(() => { if (!note || note.bad) return; const timer = setTimeout(() => setNote(null), 4000); return () => clearTimeout(timer); }, [note]);

  // ---------- what there is
  const lately = useRef('');
  const load = useCallback(async () => {
    try {
      const found = await ask<Shelf>('all'); const text = JSON.stringify(found);
      if (text !== lately.current) { lately.current = text; setShelf(found); }
      setWrong(null);
      return found;
    } catch (error) { if ((error as Failed).status === 401) onSignedOut(); else setWrong((error as Error).message); return null; }
  }, [onSignedOut]);
  useEffect(() => {
    if (!open) return;
    const again = () => { if (!document.hidden) { void load(); void sendDrafts(page.current?.keeper.path ?? step().note); } };
    again();
    const timer = setInterval(again, 5000);
    document.addEventListener('visibilitychange', again);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', again); };
  }, [open, load]);
  const root = shelf?.root ?? '';
  const find = useMemo(() => finder(shelf?.notes.map((n) => n.path) ?? []), [shelf]);
  const inside = useMemo(() => {
    const all = new Map<string, { folders: string[]; notes: Shelf['notes'] }>();
    const of = (folder: string) => { let x = all.get(folder); if (!x) { x = { folders: [], notes: [] }; all.set(folder, x); } return x; };
    for (const f of shelf?.folders ?? []) of(folderOf(f)).folders.push(f);
    for (const n of shelf?.notes ?? []) of(folderOf(n.path)).notes.push(n);
    for (const x of all.values()) { x.folders.sort((a, b) => abc.compare(baseOf(a), baseOf(b))); x.notes.sort((a, b) => abc.compare(titleOf(a.path), titleOf(b.path))); }
    return (folder: string) => all.get(folder) ?? { folders: [], notes: [] };
  }, [shelf]);
  const count = (folder: string) => shelf?.notes.filter((n) => isInside(n.path, folder)).length ?? 0;
  /** What was opened here or changed anywhere, the latest first. */
  const recent = useMemo(() => (shelf?.notes ?? []).map((n) => ({ ...n, when: Math.max(n.changed, kept.opened[n.path] ?? 0) })).sort((a, b) => b.when - a.when), [shelf, kept.opened]);
  const placeOf = (path: string) => (!root || !isInside(path, root) ? baseOf(folderOf(path)) : folderOf(path) === root ? 'Notes' : folderOf(path).slice(root.length + 1).split('/').join(', '));

  // ---------- where to
  /** What got another name or place: the steps from before still say the old one. */
  const moved = useRef<[was: string, is: string][]>([]);
  const nowAt = (path: string) => moved.current.reduce((p, [was, is]) => (isInside(p, was) ? is + p.slice(was.length) : p), path);
  const arrive = useCallback(() => { const s = step(); setAt({ shelf: nowAt(s.shelf ?? ''), note: s.note && nowAt(s.note), deep: s.deep ?? 1 }); setAsked(null); setWords(''); setSeeking(false); }, []);
  const go = useCallback((to: { shelf?: string; note?: string }, instead = false) => {
    const s = step();
    if (to.note !== undefined && to.note === s.note) { setAsked(null); setWords(''); return; }
    const step2: Step = { own: true, deep: (s.deep ?? 1) + (instead ? 0 : 1), shelf: to.shelf ?? s.shelf ?? '', note: to.note };
    history[instead ? 'replaceState' : 'pushState'](step2, '', '#notes');
    if (!instead) setFurthest(step2.deep!);
    arrive();
  }, [arrive]);
  const last = useRef(at);
  last.current = at;
  useEffect(() => {
    if (!open) return;
    if (wanted.current) { history.replaceState({ ...step(), shelf: '', note: wanted.current } satisfies Step, '', '#notes'); wanted.current = null; }
    else if (step().shelf === undefined) history.replaceState({ ...step(), shelf: last.current.shelf, note: last.current.note } satisfies Step, '', '#notes');
    arrive();
    const back = () => { if (isHere()) arrive(); };
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, [open, arrive, wanted]);
  // A computer has room for a note beside the list, so it begins with the last one.
  const first = recent[0]?.path;
  useEffect(() => { if (open && !phone && at.note === undefined && first && isHere() && step().shelf !== undefined) go({ note: first }, true); }, [open, phone, at.note, first, go]);
  const outside = at.note !== undefined && root !== '' && !isInside(at.note, root);
  /** Where a new note goes. */
  const here = (phone ? at.shelf : (chosen ?? (at.note && !outside ? folderOf(at.note) : ''))) || root;
  const wide = useMemo(() => new Set(kept.wide), [kept.wide]);
  const unfold = useCallback((folder: string, on = true) => keep((k) => ({ wide: on ? [...new Set([...k.wide, folder])] : k.wide.filter((f) => f !== folder) })), [keep]);
  useEffect(() => { if (!at.note || !root || outside) return; const up: string[] = []; for (let f = folderOf(at.note); f !== root && isInside(f, root); f = folderOf(f)) up.push(f); if (up.length) keep((k) => (up.every((f) => k.wide.includes(f)) ? {} : { wide: [...new Set([...k.wide, ...up])] })); setChosen(null); }, [at.note, root, outside, keep]);

  // ---------- looking for words
  useEffect(() => {
    if (!words.trim()) { setHits(null); return; }
    let gone = false;
    const timer = setTimeout(() => ask<{ hits: Hit[] }>(`search?${new URLSearchParams({ words })}`).then((found) => { if (!gone) setHits(found.hits); }, fail), 120);
    return () => { gone = true; clearTimeout(timer); };
  }, [words, fail]);
  const openHit = (hit: Hit) => { const mark = hit.marks[0]; if (mark) next.current = { to: { words: hit.line.slice(...mark) } }; go({ note: hit.path }); };

  // ---------- what can be done
  const show = (path: string) => go({ note: path });
  const make = async (into: string, name = NEW, fresh = true) => {
    // A phone only brings up its keyboard during a tap, so something takes it until the note is there.
    if (fresh && isTouch.matches) catcher.current?.focus({ preventScroll: true });
    try { const { path } = await ask<{ path: string }>('new', { into, name }); next.current = { fresh }; if (fresh) keep(() => ({ reading: false })); await load(); show(path); } catch (error) { catcher.current?.blur(); fail(error); }
  };
  /** Gives something another name or place. The open note is saved first, and goes along. */
  const change = async (what: 'rename' | 'move', path: string, more: object) => {
    const act = async () => (await ask<{ path: string }>(what, { path, ...more })).path;
    const now = page.current; const shown = now?.keeper.path; let to = path;
    const other = (f: string) => (isInside(f, path) ? to + f.slice(path.length) : f);
    if (now && shown && isInside(shown, path)) await now.keeper.during(async () => { to = await act(); return other(shown); }); else to = await act();
    if (to !== path) {
      moved.current.push([path, to]);
      if (session.current.path) session.current.path = other(session.current.path);
      setAt((old) => ({ ...old, shelf: other(old.shelf), note: old.note && other(old.note) }));
      setChosen((f) => f && other(f));
    }
    keep((k) => ({ wide: k.wide.map(other), opened: Object.fromEntries(Object.entries(k.opened).map(([f, when]) => [other(f), when])) }));
    setAsked(null);
    await load();
    return to;
  };
  const drop = async (path: string) => {
    const now = page.current; const isOpen = !!now && isInside(now.keeper.path, path);
    if (isOpen) await now.keeper.save();
    await ask('trash', { path });
    if (isOpen) now.keeper.release();
    setAsked(null); setNote({ text: `“${isNote(path) ? titleOf(path) : baseOf(path)}” is in the Trash.`, bad: false });
    await load();
    if (isOpen || (at.shelf && isInside(at.shelf, path))) { if (phone && at.deep > 1) history.back(); else go({ shelf: '' }, true); }
  };
  const followLink = (link: Pick<Link, 'kind' | 'target'>, from: string) => {
    if (link.kind === 'name') {
      const path = find(link.target, from); const heading = path && link.target.includes('#') && titleOf(path).toLowerCase() !== link.target.toLowerCase() ? link.target.slice(link.target.indexOf('#') + 1) : '';
      if (path) { if (path === from) { if (heading) page.current?.editor.jump({ heading }); return; } if (heading) next.current = { to: { heading } }; show(path); }
      else if (isInside(from, root)) void make(folderOf(from), link.target.split('#')[0]!.split('/').at(-1)!.trim(), false);
      else setNote({ text: `There is no note called “${link.target}”.`, bad: false });
      return;
    }
    if (/^(https?|mailto|tel):/i.test(link.target)) { window.open(link.target, '_blank', 'noopener'); return; }
    let heading = /#(.+)$/.exec(link.target)?.[1] ?? '';
    try { heading = decodeURIComponent(heading); } catch { /* as it is */ }
    const path = follow(link.target, folderOf(from));
    if (link.target.startsWith('#')) page.current?.editor.jump({ heading });
    else if (path && isNote(path)) { if (heading) next.current = { to: { heading } }; show(path); }
    else setNote({ text: path ? `“${baseOf(path)}” is not a note. You find it in the files.` : 'This link leads nowhere.', bad: false });
  };
  const gone = async (path: string) => { setNote({ text: `“${titleOf(path)}” is not there any more.`, bad: false }); await load(); if (phone && at.deep > 1) history.back(); else go({ shelf: '' }, true); };

  /** The page of a note stays the same one when the note gets another name. */
  const session = useRef<{ path: string | undefined; key: number }>({ path: undefined, key: 0 });
  if (session.current.path !== at.note) session.current = { path: at.note, key: session.current.key + 1 };

  const spot = (e: MouseEvent) => { const b = e.currentTarget.getBoundingClientRect(); return { x: b.left, y: b.bottom + 4 }; };
  const tool = (it: Drawn, label: string, onClick: (e: MouseEvent) => void, off = false) => <button type="button" className="tool" aria-label={label} title={phone ? undefined : label} disabled={off} onClick={onClick}><Draw it={it} /></button>;
  const row = (path: string, folder: boolean, more: { depth?: number; sub?: string; end?: ReactNode } = {}) => {
    const name = folder ? baseOf(path) : titleOf(path); const isOpen = folder && !phone && wide.has(path);
    return (
      <li key={path} className="leafy" data-on={(!folder && at.note === path) || (folder && !phone && chosen === path) || undefined} style={{ '--deep': more.depth ?? 0 } as React.CSSProperties} onContextMenu={(e) => { e.preventDefault(); setAsked({ what: 'menu', path, folder, x: e.clientX, y: e.clientY }); }}>
        <button type="button" aria-expanded={folder && !phone ? isOpen : undefined} aria-current={(!folder && at.note === path) || undefined} onClick={() => { if (!folder) show(path); else if (phone) go({ shelf: path }); else { setChosen(path); unfold(path, !isOpen); } }}>
          {!phone && (folder ? <Draw it={isOpen ? 'hide' : 'forward'} /> : <i />)}<Draw it={folder ? 'open' : 'sheet'} />
          <span className="name"><b dir="auto">{name}</b>{more.sub !== undefined && <small dir="auto">{more.sub}</small>}</span>{more.end}
        </button>
        {!phone && <button type="button" className="tool" aria-label={`More for ${name}`} onClick={(e) => setAsked({ what: 'menu', path, folder, ...spot(e) })}><Draw it="dots" /></button>}
      </li>
    );
  };
  const tree = (folder: string, depth = 0): ReactNode[] => { const { folders, notes } = inside(folder); return [...folders.flatMap((f) => [row(f, true, { depth }), ...(wide.has(f) ? tree(f, depth + 1) : [])]), ...notes.map((n) => row(n.path, false, { depth }))]; };
  const seek = <label className="look-for"><Draw it="find" /><input ref={field} type="search" aria-label="Search notes" placeholder="Search notes" value={words} autoComplete="off" enterKeyHint="search" onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && hits?.[0]) openHit(hits[0]); if (e.key === 'Escape') { setWords(''); e.currentTarget.blur(); } }} /></label>;
  const found = hits && (
    <ul className="hits">{hits.map((h) => <li key={h.path}><button type="button" onClick={() => openHit(h)}><b dir="auto">{titleOf(h.path)}</b><span dir="auto"><Marked {...h} /></span><small dir="auto">{placeOf(h.path)}</small></button></li>)}{!hits.length && <p className="empty">Nothing found.</p>}</ul>
  );
  const empty = shelf && !shelf.notes.length && !shelf.folders.length;
  const says = wrong && !shelf ? <div className="empty" role="alert"><p>{wrong}</p><button type="button" className="quiet" onClick={() => void load()}>Try again</button></div> : empty ? <p className="empty">No notes yet. They are kept as plain Markdown files in the folder Notes, in the Documents of this computer.</p> : null;
  const frameTools = <>{tool(full ? 'unfull' : 'full', full ? 'Make the window smaller' : 'Fill the screen', () => setFull(!full))}{tool('hide', 'Hide the notes', onClose)}</>;
  const modeTool = at.note !== undefined && tool(kept.reading ? 'pen' : 'book', kept.reading ? 'Write' : 'Read', () => keep((k) => ({ reading: !k.reading })));
  const more = tool('dots', 'More', (e) => setAsked(at.note && !outside ? { what: 'menu', path: at.note, folder: false, ...spot(e) } : phone && at.shelf && !at.note ? { what: 'menu', path: at.shelf, folder: true, ...spot(e) } : { what: 'more', ...spot(e) }));
  const { folders, notes } = inside(at.shelf || root);
  const way = !at.note ? [] : outside ? [baseOf(folderOf(at.note))] : folderOf(at.note).slice(root.length + 1).split('/').filter(Boolean);
  const upTo = outside ? 'Files' : at.note ? (at.shelf ? baseOf(at.shelf) : 'Notes') : folderOf(at.shelf) === root ? 'Notes' : baseOf(folderOf(at.shelf));
  const goUp = () => { if (at.deep > 1) history.back(); else if (at.note) go({ shelf: at.shelf }, true); else go({ shelf: folderOf(at.shelf) === root ? '' : folderOf(at.shelf) }, true); };

  return (
    <section ref={frame} data-part="notes" data-panel role="dialog" aria-label="Notes" className="window files book" inert={!open}>
      <input ref={catcher} className="catcher" tabIndex={-1} aria-hidden="true" />
      <div className="behind">
        {phone ? (
          <>
            <header>{at.note || at.shelf ? <button type="button" className="upward" onClick={goUp}><Draw it="back" /><bdi>{upTo}</bdi></button> : <span className="upward" />}{modeTool}{(at.note || at.shelf) && more}{tool('hide', 'Hide the notes', onClose)}</header>
            {!at.note && <h2 tabIndex={-1} dir="auto">{at.shelf ? baseOf(at.shelf) : 'Notes'}</h2>}
          </>
        ) : (
          <header {...bar}>
            {tool('back', 'Back', () => history.back(), at.deep < 2)}{tool('forward', 'Forward', () => history.forward(), at.deep >= furthest)}
            <div className="way">{way.map((name, i) => <span key={i}><bdi>{name}</bdi><Draw it="forward" /></span>)}<h2 tabIndex={-1} dir="auto">{at.note ? titleOf(at.note) : 'Notes'}</h2></div>
            {modeTool}{more}
            <button type="button" className="send strong" disabled={!shelf} onClick={() => void make(here)}><Draw it="more" />New note</button>
            {frameTools}
          </header>
        )}
        <div className="halves">
          {!phone && <nav className="shelf" aria-label="All notes">{seek}{found ?? <ul>{root && tree(root)}</ul>}</nav>}
          {at.note !== undefined ? (
            <Page key={session.current.key} path={at.note} root={root} open={open} reading={kept.reading} outside={outside} find={find} shelf={shelf} next={next} page={page} onFollow={followLink} onOpened={(path) => keep((k) => ({ opened: Object.fromEntries(Object.entries({ ...k.opened, [path]: Date.now() }).sort((a, b) => b[1] - a[1]).slice(0, 50)) }))} onRename={(path, name) => change('rename', path, { name })} onShow={show} onGone={(path) => void gone(path)} onFail={fail} onSignedOut={onSignedOut} onKeep={async (path, text) => { const { path: made } = await ask<{ path: string }>('new', { into: shelf?.folders.includes(folderOf(path)) ? folderOf(path) : root, name: titleOf(path) }); const { version } = await ask<{ version: string }>(`text?${new URLSearchParams({ path: made })}`); await ask('text', { path: made, text, was: version }); await load(); session.current = { path: made, key: session.current.key + 1 }; go({ note: made }, true); setAt((old) => ({ ...old, note: made })); }} />
          ) : phone ? (
            <div className="files-list">
              {(!at.shelf || seeking) && seek}
              {found ?? says ?? (at.shelf ? <><ul>{folders.map((f) => row(f, true, { sub: things(count(f), 'note') }))}{notes.map((n) => row(n.path, false, { sub: n.begins }))}</ul>{!folders.length && !notes.length && <p className="empty">Nothing in here yet.</p>}</> : <>
                {folders.length > 0 && <><h3>Collections</h3><ul>{folders.map((f) => row(f, true, { end: <em>{count(f)}</em> }))}</ul></>}
                {notes.length > 0 && <><h3>Without a collection</h3><ul>{notes.map((n) => row(n.path, false, { sub: n.begins }))}</ul></>}
                {recent.some((n) => folderOf(n.path) !== root) && <><h3>Recent</h3><ul>{recent.slice(0, 5).map((n) => row(n.path, false, { sub: placeOf(n.path) }))}</ul></>}
              </>)}
            </div>
          ) : <div className="files-list">{says ?? (shelf && !shelf.notes.length ? <p className="empty">This is where your first note will be.</p> : null)}</div>}
        </div>
        {note && <div role={note.bad ? 'alert' : 'status'} className="said"><span dir="auto">{note.text}</span><button type="button" onClick={() => setNote(null)}>OK</button></div>}
        {phone && at.note === undefined && (
          <footer className="four">
            <button type="button" className="strong" disabled={!shelf} onClick={() => void make(here)}><Draw it="more" />New note</button>
            <button type="button" disabled={!shelf} onClick={() => setAsked({ what: 'folder', into: here })}><Draw it="fold" />{at.shelf ? 'New folder' : 'New collection'}</button>
            {at.shelf && <button type="button" onClick={() => { flushSync(() => setSeeking(true)); field.current?.focus(); }}><Draw it="find" />Search</button>}
          </footer>
        )}
      </div>
      {!phone && !full && <i className="corner" onPointerDown={(e) => drag(e, 'size')} />}

      {(asked?.what === 'menu' || asked?.what === 'more') && (
        <Sheet label="What to do" at={phone ? null : asked} onClose={() => setAsked(null)}>
          {asked.what === 'menu' && <>
            {asked.folder && !(phone && asked.path === at.shelf) && <button type="button" onClick={() => { setAsked(null); void make(asked.path); }}><Draw it="more" />New note in here</button>}
            {asked.folder && !(phone && asked.path === at.shelf) && <button type="button" onClick={() => setAsked({ what: 'folder', into: asked.path })}><Draw it="fold" />New folder in here</button>}
            <button type="button" onClick={() => setAsked({ what: 'name', path: asked.path })}><Draw it="pen" />Rename</button>
            <button type="button" onClick={() => setAsked({ what: 'move', path: asked.path })}><Draw it="move" />Move to…</button>
            <button type="button" className="bad" onClick={() => setAsked({ what: 'trash', path: asked.path })}><Draw it="bin" />Move to Trash</button>
          </>}
          {!phone && <button type="button" onClick={() => setAsked({ what: 'folder', into: root })}><Draw it="fold" />New collection</button>}
          {!(asked.what === 'menu' && asked.folder) && <button type="button" onClick={() => setAsked({ what: 'help' })}><Draw it="help" />How to write</button>}
        </Sheet>
      )}
      {asked?.what === 'name' && <Naming title="Rename" does="Rename" value={shelf?.folders.includes(asked.path) ? baseOf(asked.path) : titleOf(asked.path)} onClose={() => setAsked(null)} onDone={async (name) => { await change('rename', asked.path, { name }); }} />}
      {asked?.what === 'folder' && <Naming title={asked.into === root ? 'New collection' : `New folder in “${baseOf(asked.into)}”`} does="Create" value="" onClose={() => setAsked(null)} onDone={async (name) => { const { path } = await ask<{ path: string }>('folder', { into: asked.into, name }); setAsked(null); await load(); if (phone) go({ shelf: path }); else { setChosen(path); if (asked.into !== root) unfold(asked.into); unfold(path); } }} />}
      {asked?.what === 'trash' && (
        <Doing title={`Move “${isNote(asked.path) ? titleOf(asked.path) : baseOf(asked.path)}” to the Trash?`} does="Move to Trash" onClose={() => setAsked(null)} onDo={() => drop(asked.path)}>
          <p>{shelf?.folders.includes(asked.path) && count(asked.path) > 0 ? `With ${things(count(asked.path), 'note')} in it. ` : ''}It stays in the Trash of the Mac until somebody empties it.</p>
        </Doing>
      )}
      {asked?.what === 'move' && shelf && <Moving path={asked.path} shelf={shelf} onClose={() => setAsked(null)} onDo={async (into) => { await change('move', asked.path, { into }); }} />}
      {asked?.what === 'help' && <Help onClose={() => setAsked(null)} />}
    </section>
  );
}

const Marked = ({ line, marks }: Hit) => { let at = 0; const out: ReactNode[] = []; for (const [from, to] of marks) { out.push(line.slice(at, from), <mark key={from}>{line.slice(from, to)}</mark>); at = to; } return <>{out}{line.slice(at)}</>; };

function Naming({ title, does, value, onClose, onDone }: { title: string; does: string; value: string; onClose: () => void; onDone: (name: string) => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current!.focus(); input.current!.select(); }, []);
  return <Doing title={title} does={does} onClose={onClose} onDo={async () => { const name = input.current!.value.trim(); if (value && name === value) onClose(); else await onDone(name); }}><label>Name<input ref={input} defaultValue={value} autoComplete="off" dir="auto" required /></label></Doing>;
}
function Moving({ path, shelf, onClose, onDo }: { path: string; shelf: Shelf; onClose: () => void; onDo: (into: string) => Promise<void> }) {
  const [into, setInto] = useState<string | null>(null);
  const places = [shelf.root, ...shelf.folders.filter((f) => !isInside(f, path)).sort((a, b) => abc.compare(a, b))];
  return (
    <Doing title={`Move “${isNote(path) ? titleOf(path) : baseOf(path)}”`} does="Move here" off={into === null} onClose={onClose} onDo={() => onDo(into!)}>
      <div className="target"><div className="folders" role="group" aria-label="Where to">{places.map((f) => <button key={f} type="button" aria-pressed={into === f} disabled={f === folderOf(path)} style={{ paddingInlineStart: `${0.7 + 1.3 * (f.split('/').length - shelf.root.split('/').length)}rem` }} onClick={() => setInto(f)}><Draw it={f === shelf.root ? 'documents' : 'open'} /><bdi>{f === shelf.root ? 'Notes, without a collection' : baseOf(f)}</bdi>{into === f && <Draw it="tick" />}</button>)}</div></div>
    </Doing>
  );
}
const SIGNS = [['## Heading', 'A heading. More # make it smaller'], ['**bold**', 'Bold words'], ['*italic*', 'Italic words'], ['- one', 'A list'], ['1. first', 'A list with numbers'], ['- [ ] do this', 'A box to tick'], ['> words', 'A quotation'], ['`code`', 'Code, or a block of it between two lines of ```'], ['[[Another note]]', 'A link to a note. It is made when there is none'], ['[words](address)', 'A link to the web'], ['---', 'A line across']] as const;
function Help({ onClose }: { onClose: () => void }) {
  const el = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { if (!el.current!.open) el.current!.showModal(); }, []);
  return <dialog ref={el} className="doing signs" aria-label="How to write" onClose={onClose}><h2>How to write</h2><dl>{SIGNS.map(([sign, what]) => <div key={sign}><dt><code>{sign}</code></dt><dd>{what}</dd></div>)}</dl><div className="buttons"><button type="button" className="main" onClick={onClose}>Close</button></div></dialog>;
}

// ---------- one note
interface PageCalls {
  onFollow(link: Pick<Link, 'kind' | 'target'>, from: string): void; onOpened(path: string): void; onRename(path: string, name: string): Promise<string>; onShow(path: string): void;
  onGone(path: string): void; onFail(error: unknown): void; onSignedOut(): void; /** Makes a new note of words whose own note is gone. */ onKeep(path: string, text: string): Promise<void>;
}
function Page({ path, root, open, reading, outside, find, shelf, next, page, ...calls }: { path: string; root: string; open: boolean; reading: boolean; outside: boolean; find: ReturnType<typeof finder>; shelf: Shelf | null; next: RefObject<{ fresh?: boolean; to?: { heading: string } | { words: string } }>; page: RefObject<{ keeper: Keeper; editor: Editor } | null> } & PageCalls) {
  const holder = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLTextAreaElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<State | null>(null);
  const [ready, setReady] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const [focus, setFocus] = useState(false);
  const [adding, setAdding] = useState(false);
  /** The name on top is left out when the text begins with the same words. */
  const [named, setNamed] = useState(true);
  const latest = useRef({ ...calls, find, shelf, path, root, reading });
  latest.current = { ...calls, find, shelf, path, root, reading };
  const now = useRef<{ keeper: Keeper; editor: Editor } | null>(null);
  const [turn, setTurn] = useState(0);

  const add = async (files: File[]) => {
    const { keeper, editor } = now.current!;
    setAdding(true);
    try {
      for (const file of files) {
        const end = /\.\w+$/.exec(file.name)?.[0] ?? `.${file.type.split('/')[1] ?? 'png'}`;
        if (!showsAs(`x${end}`)) throw new Error('Only pictures can be put into a note.');
        const answer = await fetch(`/api/notes/picture?${new URLSearchParams({ for: keeper.path, name: `${titleOf(keeper.path)}${end.toLowerCase()}` })}`, { method: 'POST', body: file }).catch(() => { throw new Failed(0, 'The computer cannot be reached.'); });
        const said = (await answer.json().catch(() => ({}))) as { path?: string; error?: string };
        if (!said.path) throw new Failed(answer.status, said.error ?? 'Something went wrong.');
        if (now.current?.editor === editor) write.picture(editor.view, wayFrom(folderOf(keeper.path), said.path));
      }
    } catch (error) { latest.current.onFail(error); } finally { setAdding(false); }
  };
  const adds = useRef(add);
  adds.current = add;

  useEffect(() => {
    const { path } = latest.current;
    let over = false;
    const editor = new Editor(holder.current!, {
      exists: (name) => latest.current.find(name, now.current?.keeper.path ?? path) !== null,
      picture: (target) => { const file = follow(target, folderOf(now.current?.keeper.path ?? path)); return file && showsAs(file) === 'picture' ? `/api/notes/picture?${new URLSearchParams({ path: file })}` : null; },
      follow: (link) => latest.current.onFollow(link, now.current?.keeper.path ?? path),
      names: () => { const me = now.current?.keeper.path; const all = (latest.current.shelf?.notes ?? []).filter((n) => n.path !== me); const twice = new Set<string>(); const seen = new Set<string>(); for (const n of all) { const t = titleOf(n.path).toLowerCase(); if (seen.has(t)) twice.add(t); seen.add(t); } return all.map((n) => { const label = titleOf(n.path); const folder = folderOf(n.path).slice(latest.current.root.length + 1); return { label, ...(folder && { detail: baseOf(folder) }), ...(folder && twice.has(label.toLowerCase()) && { apply: `${folder}/${label}` }) }; }); },
      changed: () => now.current?.keeper.changed(), focus: setFocus, pictures: (files) => void adds.current(files), above: () => title.current?.focus(),
    });
    const keeper = new Keeper(path, { text: () => editor.text, replace: (text) => editor.replace(text), told: setState, signedOut: () => latest.current.onSignedOut(), gone: () => latest.current.onGone(keeper.path) });
    setReady(false); setWrong(null); setState(null);
    keeper.open().then((text) => {
      if (over) return;
      const wants = next.current; next.current = {};
      const begins = /^\ufeff?(?:---\n[\s\S]*?\n---\n)?\s*# +(.+?)(?: #+)?\s*(?:\n|$)/.exec(text)?.[1]?.replace(/[*_`]/g, '');
      setNamed(!begins || begins.toLowerCase() !== titleOf(path).toLowerCase());
      editor.show(text, latest.current.reading);
      now.current = { keeper, editor }; page.current = now.current;
      setReady(true); latest.current.onOpened(path);
      if (wants.fresh) requestAnimationFrame(() => { title.current?.focus(); title.current?.select(); });
      if (wants.to) { const { to } = wants; requestAnimationFrame(() => editor.jump(to)); }
    }, (error: Failed) => { if (over) return; if (error.status === 401) latest.current.onSignedOut(); else setWrong(error.message); });
    const away = () => void keeper.save(true); const hidden = () => { if (document.hidden) away(); };
    document.addEventListener('visibilitychange', hidden); addEventListener('pagehide', away);
    return () => { over = true; document.removeEventListener('visibilitychange', hidden); removeEventListener('pagehide', away); keeper.end(); editor.end(); if (page.current?.keeper === keeper) page.current = null; now.current = null; };
  }, [turn, next, page]);
  useEffect(() => { const keeper = now.current?.keeper; if (!keeper) return; keeper.resting = !open; if (!open) void keeper.save(); }, [open, ready]);
  useEffect(() => { now.current?.editor.setReading(reading); }, [reading]);
  useEffect(() => { now.current?.editor.refresh(); }, [find]);
  // The keyboard of a phone takes half of the room, and the line being written has to stay above it.
  useEffect(() => {
    const paper = holder.current!.closest('.paper')!; let height = paper.clientHeight;
    const seen = new ResizeObserver(() => { const less = paper.clientHeight < height; height = paper.clientHeight; const view = now.current?.editor.view; if (less && view?.hasFocus) requestAnimationFrame(() => view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'nearest', yMargin: 36 }) })); });
    seen.observe(paper);
    return () => seen.disconnect();
  }, []);

  const from = state?.from ?? []; const clash = state?.clash;
  const tap = (e: MouseEvent) => { if (reading || !now.current || !(e.target as Element).matches('.paper, .sheet-of, .holder, .cm-scroller')) return; const { view } = now.current.editor; view.dispatch({ selection: { anchor: view.state.doc.length } }); view.focus(); };
  const button = (it: Drawn, label: string, act: () => void) => <button type="button" aria-label={label} onClick={act}><Draw it={it} /></button>;
  const does = (what: (view: Editor['view']) => unknown) => () => { if (now.current) what(now.current.editor.view); };
  return (
    <div className="paper-of">
      <div className="paper" data-reading={reading || undefined} onMouseDown={(e) => { if ((e.target as Element).matches('.paper, .sheet-of, .holder')) e.preventDefault(); }} onClick={tap}>
        <div className="sheet-of" hidden={!ready}>
          {named && !outside && <Title ref={title} path={path} reading={reading} onName={(name) => calls.onRename(path, name)} onFail={calls.onFail} onDown={() => { const view = now.current?.editor.view; if (view) { view.dispatch({ selection: { anchor: 0 } }); view.focus(); } }} />}
          <div ref={holder} className="holder" />
          {from.length > 0 && <p className="from"><span>Linked from</span>{from.map((f) => <button key={f} type="button" onClick={() => calls.onShow(f)}><bdi>{titleOf(f)}</bdi></button>)}</p>}
        </div>
        {wrong && <div className="empty" role="alert"><p>{wrong}</p><button type="button" className="quiet" onClick={() => setTurn((n) => n + 1)}>Try again</button></div>}
      </div>
      {adding && <div role="status" className="said"><span>Adding the picture…</span></div>}
      {clash ? (
        <div role="alert" className="said asks"><span>{clash.now ? 'This note was changed somewhere else while you were writing.' : 'This note was moved or deleted somewhere else while you were writing.'}</span>
          <button type="button" className="strong" onClick={() => { const { keeper } = now.current!; if (clash.now || outside) { void keeper.settle('mine'); if (clash.now && !reading) now.current!.editor.view.focus(); if (!clash.now) calls.onFail(new Error('The folder of this file is gone. Copy your text first.')); } else calls.onKeep(path, keeper.release()).catch(calls.onFail); }}>{clash.now ? 'Keep mine' : 'Keep as a new note'}</button>
          <button type="button" onClick={() => { void now.current?.keeper.settle('theirs'); if (clash.now && !reading) now.current?.editor.view.focus(); }}>{clash.now ? 'Take the other one' : 'Let it go'}</button>
        </div>
      ) : state?.trouble && <div role="alert" className="said"><span>Not saved yet. {state.trouble} Trying again…</span></div>}
      <input ref={chooser} type="file" accept="image/*" multiple hidden onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; if (files.length) void add(files); }} />
      {focus && !reading && isTouch.matches && (
        <div className="shapes" role="toolbar" aria-label="How the words look" onMouseDown={(e) => e.preventDefault()}>
          {button('heading', 'Heading', does(write.heading))}{button('bold', 'Bold', does(write.bold))}{button('bullets', 'List', does(write.bullets))}{button('check', 'Box to tick', does(write.check))}{button('link', 'Link to a note', does(write.link))}{button('pictures', 'Picture', () => chooser.current?.click())}{button('undo', 'Undo', does(write.undo))}
        </div>
      )}
    </div>
  );
}

/** The name of the note is the name of its file. */
function Title({ ref, path, reading, onName, onDown, onFail }: { ref: RefObject<HTMLTextAreaElement | null>; path: string; reading: boolean; onName: (name: string) => Promise<string>; onDown: () => void; onFail: (error: unknown) => void }) {
  const [name, setName] = useState(titleOf(path));
  const busy = useRef(false);
  useEffect(() => setName(titleOf(path)), [path]);
  useLayoutEffect(() => { const el = ref.current!; const fit = () => { el.style.height = '0'; el.style.height = `${el.scrollHeight}px`; }; fit(); const seen = new ResizeObserver(([e]) => { if (e && e.contentRect.width !== width) { width = e.contentRect.width; requestAnimationFrame(fit); } }); let width = 0; seen.observe(el); return () => seen.disconnect(); }, [name, ref]);
  const done = () => { const wanted = name.trim(); if (busy.current) return; if (!wanted || wanted === titleOf(path)) { setName(titleOf(path)); return; } busy.current = true; onName(wanted).catch((error) => { setName(titleOf(path)); onFail(error); }).finally(() => { busy.current = false; }); };
  return <textarea ref={ref} className="title" rows={1} dir="auto" aria-label="Name of the note" value={name} readOnly={reading} enterKeyHint="next" autoComplete="off" onChange={(e) => setName(e.target.value.replace(/\n/g, ' '))} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter' || (e.key === 'ArrowDown' && e.currentTarget.selectionEnd === name.length)) { e.preventDefault(); onDown(); } if (e.key === 'Escape') { setName(titleOf(path)); e.currentTarget.blur(); } }} />;
}
