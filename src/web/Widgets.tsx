import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { showsAs } from '../shared/files.ts';
import { baseOf, titleOf } from '../shared/notes.ts';
import type { AppView } from '../shared/types.ts';
import { type Content, type Newest, type Row, type Widget, partsOf, sizeOf } from '../shared/widgets.ts';
import { Draw, Picture } from './drawings.tsx';
import { type Failed, asker, things } from './parts.tsx';

const ask = asker('widgets');
/** Null stands for one that has not answered yet. */
type Looks = Record<string, Widget | null>;

const agoIn = (since: number) => { const m = Math.floor((Date.now() - since) / 60_000); return m < 1 ? 'Just now' : m < 60 ? `${things(m, 'minute')} ago` : m < 1440 ? `${things(Math.floor(m / 60), 'hour')} ago` : m < 2880 ? 'Yesterday' : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', ...(m > 300 * 1440 && { year: 'numeric' }) }).format(since); };

/** Asks for all of them together, again and again while somebody is looking. */
function useLooks(ids: string[], on: boolean, onSignedOut: () => void) {
  const [looks, setLooks] = useState<Looks | null>(null);
  const again = useRef(() => Promise.resolve());
  const all = ids.join('\0');
  useEffect(() => {
    if (!on || !all) return;
    let timer: ReturnType<typeof setTimeout>;
    let turn = 0;
    const go = async () => {
      const mine = ++turn;
      clearTimeout(timer);
      if (!document.hidden) try {
        const { widgets } = await ask<{ widgets: Looks }>('look', { ids: all.split('\0') });
        // While one takes long, what it showed before stays.
        if (mine === turn) setLooks((old) => Object.fromEntries(Object.entries(widgets).map(([id, w]) => [id, w ?? old?.[id] ?? null])));
      } catch (error) { if (mine === turn && (error as Failed).status === 401) onSignedOut(); }
      if (mine === turn) timer = setTimeout(() => void go(), 4000);
    };
    again.current = go;
    void go();
    const wake = () => { if (!document.hidden) void go(); };
    document.addEventListener('visibilitychange', wake);
    return () => { turn = -1e9; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); };
  }, [all, on, onSignedOut]);
  return { looks, again: useCallback(() => again.current(), []) };
}

/** How many lines fit under everything else in the widget. */
function useRoom(line: number, taken: number) {
  const el = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState(0);
  useEffect(() => {
    const box = el.current!.closest('.widget')!;
    const measure = () => setRows(Math.max(1, Math.floor((box.clientHeight - taken) / line)));
    const seen = new ResizeObserver(measure);
    seen.observe(box); measure();
    return () => seen.disconnect();
  }, [line, taken]);
  return { el, rows };
}

function Meters({ shows }: { shows: Widget & { kind: 'computer' | 'docker' } }) {
  const { mood } = shows;
  // When something is wrong, the sentence about it needs the room of the others.
  const about = shows.meters.filter((m) => m.name.toLowerCase() === mood.about);
  const off = shows.kind === 'docker' && !shows.meters.length;
  const meters = mood.fine ? shows.meters : about.length ? about : shows.meters.slice(-1);
  return (
    <>
      <div className="saying" data-fine={mood.fine || undefined} data-off={off || undefined}><i><Draw it={off ? 'stop' : mood.fine ? 'tick' : 'alert'} /></i><div><b>{mood.title}</b>{(off || !mood.fine) && <small>{mood.more}</small>}</div></div>
      {!off && <dl>{meters.map((m) => <div key={m.name}><dt>{m.name}</dt><dd className="meter"><i style={{ width: `${m.part * 100}%` }} /></dd><dd>{m.says}</dd></div>)}</dl>}
    </>
  );
}

function List({ path, rows: all, onChanged }: { path: string; rows: Row[]; onChanged: () => Promise<void> }) {
  const { el, rows } = useRoom(42, 72);
  /** Ticked here, and on its way to the note. */
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const key = (r: Row) => `${r.line} ${r.text}`;
  const tick = async (r: Row, done: boolean) => {
    setTicks((t) => ({ ...t, [key(r)]: done }));
    await ask('tick', { path, line: r.line, text: r.text, done }).catch(() => {});
    await onChanged();
    setTicks(({ [key(r)]: _, ...rest }) => rest);
  };
  // Where not all fit, what is still to do goes first.
  let shown = all;
  if (all.length > rows) { const open = all.filter((r) => !r.done); shown = open.length ? open : all; }
  const more = shown.length > rows ? shown.length - rows + 1 : 0;
  return (
    <div ref={el} className="list">
      {!all.length && <p>Nothing is in this note yet.</p>}
      <ul>
        {(more ? shown.slice(0, rows - 1) : shown).map((r) => {
          const done = ticks[key(r)] ?? r.done;
          return <li key={key(r)} data-heading={r.heading || undefined}>{done === null ? <span dir="auto">{r.text}</span> : <button type="button" role="checkbox" aria-checked={done} onClick={() => void tick(r, !done)}><i><Draw it="tick" /></i><span dir="auto">{r.text}</span></button>}</li>;
        })}
        {more > 0 && <li><small>and {more} more</small></li>}
      </ul>
    </div>
  );
}

const Thumb = ({ path, file }: { path: string; file: Newest }) => {
  const [failed, setFailed] = useState(false);
  const shows = !file.folder && showsAs(file.name);
  return shows && shows !== 'sound' && !failed ? <img className={shows === 'pdf' ? 'printed' : undefined} src={`/api/files/picture?${new URLSearchParams({ path, size: 'small', v: String(file.changed) })}`} alt="" draggable={false} onError={() => setFailed(true)} /> : <Picture name={file.name} folder={file.folder} />;
};
function Newer({ folder, files, onOpen }: { folder: string; files: Newest[]; onOpen: (file: Newest) => void }) {
  const { el, rows } = useRoom(56, 66);
  return (
    <div ref={el} className="newest">
      {!files.length && <p>This folder is empty.</p>}
      <ul>{files.slice(0, rows).map((f) => <li key={f.name}><button type="button" onClick={() => onOpen(f)}><Thumb path={`${folder.replace(/\/$/, '')}/${f.name}`} file={f} /><span><b dir="auto">{f.name}</b><small>{agoIn(f.changed)}</small></span></button></li>)}</ul>
    </div>
  );
}

function Own({ name, content: { value, label, bars, lines } }: { name: string; content: Content }) {
  const figure = Boolean(value || label || bars.length);
  const { el, rows } = useRoom(44, figure ? 168 : 72);
  const most = Math.max(...bars.map((b) => b.value), 0) || 1;
  return (
    <div ref={el} className="own">
      {figure ? (
        <div className="figure">
          <div><small dir="auto">{name}</small><strong dir="auto" data-long={value.length > 6 || undefined}>{value}</strong><b dir="auto">{label}</b></div>
          {bars.length > 0 && <ol aria-label={label || name}>{bars.map((b, i) => <li key={i} data-now={i === bars.length - 1 || undefined} aria-label={`${b.name}: ${b.value}`}><i style={{ height: `calc((100% - 1.3rem) * ${b.value / most})` }} />{b.name && <span>{b.name}</span>}</li>)}</ol>}
        </div>
      ) : <h2 dir="auto">{name}</h2>}
      {lines.length > 0 && <ul>{lines.slice(0, rows).map((l, i) => <li key={i}><span dir="auto">{l.text}</span><small dir="auto">{l.detail}</small></li>)}</ul>}
    </div>
  );
}

/** The widgets, made of the glass of the desktop. Where each of them is, and moving them, is up to `Desktop`. */
export function Widgets({ ids, apps, on, onShape, onOpen, onSignedOut }: { ids: string[]; apps: AppView[]; on: boolean; /** Others are there now, or they have other sizes. */ onShape: () => void; onOpen: (id: string, file?: Newest) => void; onSignedOut: () => void }) {
  const { looks, again } = useLooks(ids, on, onSignedOut);
  // Their sizes depend on what they show, so they wait a moment for it, and only a moment.
  const [waited, setWaited] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setWaited(true), 1500); return () => clearTimeout(timer); }, []);
  const sizes = ids.map((id) => sizeOf(id, looks?.[id] ?? undefined));
  const there = Boolean(looks) || waited;
  const shape = there ? ids.map((id, i) => `${id} ${sizes[i]!.w}x${sizes[i]!.h}`).join('\0') : '';
  const report = useRef(onShape);
  report.current = onShape;
  useLayoutEffect(() => { if (shape) report.current(); }, [shape]);
  if (!there) return null;
  return (
    <div className="widgets">
      {ids.map((id, i) => {
        const { kind, of } = partsOf(id)!;
        const shows = looks?.[id] ?? undefined;
        const name = kind === 'computer' ? 'Computer' : kind === 'docker' ? 'Docker' : kind === 'note' ? titleOf(of) : kind === 'folder' ? baseOf(of) || of : (apps.find((a) => a.id === of)?.name ?? of);
        const { w, h } = sizes[i]!;
        let inside: ReactNode;
        if (shows?.kind === 'computer' || shows?.kind === 'docker') inside = <Meters shows={shows} />;
        else if (shows?.kind === 'note') inside = <><h2 dir="auto">{name}</h2><List path={of} rows={shows.rows} onChanged={again} /></>;
        else if (shows?.kind === 'folder') inside = <><h2 dir="auto">{name}</h2><Newer folder={of} files={shows.files} onOpen={(file) => onOpen(id, file)} /></>;
        else if (shows?.kind === 'app') inside = <Own name={name} content={shows.content} />;
        else inside = <><h2 dir="auto">{name}</h2><p>{shows ? shows.why : looks && id in looks ? 'Waiting for the computer…' : '\u00a0'}</p></>;
        return (
          <section key={id} data-widget={id} data-size={`${w}x${h}`} data-from={kind === 'app' ? of : { computer: '@computer', docker: '@docker', note: '@notes', folder: '@files' }[kind]} className={`widget of-${kind === 'docker' ? 'computer' : kind}`} aria-label={name}>
            <button type="button" className="whole" aria-label={`Open ${name}`} onClick={() => onOpen(id)} />
            {inside}
          </section>
        );
      })}
    </div>
  );
}
