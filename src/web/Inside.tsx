import { useEffect, useRef, useState } from 'react';
import { type Container, type Facts, type Inside, type Usage, typeOf } from '../shared/docker.ts';
import { Chart, topOf } from './Computer.tsx';
import { ask, called, percent, sized, span, useAsked } from './docker.ts';
import { Draw, Picture } from './drawings.tsx';
import { type Failed, abc, fetchFile } from './parts.tsx';

/** What a container has in it, how it was made, and what it used. */
export type Of = { id: string } | { volume: string };
type Fail = (error: Failed) => void;

// ---------- its files
const inOf = (of: Of, path: string, more: Record<string, string> = {}) => String(new URLSearchParams({ ...of, path, ...more }));
const join = (folder: string, name: string) => `${folder === '/' ? '' : folder}/${name}`;
/** So many are shown at once. Some folders have thousands in them. */
const MANY = 400;

export function Files({ of, path, file, off, onGo, onFail }: { of: Of; path: string; file: boolean; /** Nothing runs that could be asked, so everything has to be read. */ off: boolean; onGo: (path: string, file: boolean) => void; onFail: Fail }) {
  const [got, setGot] = useState<{ key: string; it: Inside | null; wrong: string | null } | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const fail = useRef(onFail);
  fail.current = onFail;
  const key = inOf(of, path, file ? { is: 'file' } : {});
  useEffect(() => {
    let over = false;
    setAll(false);
    ask<Inside>(`inside?${key}`).then((it) => { if (!over) setGot({ key, it, wrong: null }); }, (error: Failed) => { if (over) return; if (error.status === 401) fail.current(error); setGot({ key, it: null, wrong: error.message }); });
    return () => { over = true; };
  }, [key]);
  const load = async (what: string) => {
    setBusy(what);
    try { await ask(`file?${inOf(of, what, { look: '1' })}`); fetchFile(`/api/docker/file?${inOf(of, what)}`); } catch (error) { onFail(error as Failed); }
    setBusy(null);
  };
  const now = got?.key === key ? got : null;
  const parts = path.split('/').filter(Boolean);
  const { items = null, file: one = null, part = false } = now?.it ?? {};
  const sorted = items && [...items].sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || abc.compare(a.name, b.name));
  const image = one && typeOf(path);
  return (
    <div className="scrolls within">
      <div className="path">
        <nav aria-label="Where this is"><button type="button" disabled={!parts.length} aria-label="The top" onClick={() => onGo('/', false)}>/</button>{parts.map((p, i) => <span key={i}>{i > 0 && '/'}<button type="button" disabled={i === parts.length - 1} dir="auto" onClick={() => onGo(`/${parts.slice(0, i + 1).join('/')}`, false)}>{p}</button></span>)}</nav>
        {parts.length > 0 && (items || one) && <button type="button" className="tool" disabled={busy !== null} aria-label={`Download ${parts.at(-1)}`} title="Download" onClick={() => void load(path)}><Draw it="down" /></button>}
      </div>
      {!now && <p className="wait" role="status">{off ? 'Looking… It is off, so this can take a moment.' : 'Looking…'}</p>}
      {now?.wrong && <p className="wait" role="alert">{now.wrong}</p>}
      {sorted && !sorted.length && <p className="wait">Nothing is in here.</p>}
      {sorted && sorted.length > 0 && <ul className="boxes stock">{(all ? sorted : sorted.slice(0, MANY)).map((i) => <li key={i.name}>
        <button type="button" className="unit" disabled={i.kind === 'other'} onClick={() => onGo(join(path, i.name), i.kind === 'file')}><Picture name={i.name} folder={i.kind === 'folder'} /><span><b dir="auto">{i.name}</b>{i.kind !== 'folder' && <small>{i.kind === 'other' ? (i.link ? 'Leads nowhere' : 'Not a file') : `${span(i.changed)} ago`}</small>}</span></button>
        <em>{i.kind === 'file' ? sized(i.size) : ''}</em>
        <button type="button" className="tool" disabled={i.kind === 'other' || busy !== null} aria-label={`Download ${i.name}`} onClick={() => void load(join(path, i.name))}><Draw it="down" /></button>
      </li>)}</ul>}
      {sorted && !all && sorted.length > MANY && <button type="button" className="rest" onClick={() => setAll(true)}>Show all {sorted.length}</button>}
      {one && <>
        <p className="wait">{sized(one.size)}, changed {span(one.changed)} ago</p>
        {image ? <img className="shown" src={`/api/docker/file?${inOf(of, path, { show: '1' })}`} alt={parts.at(-1)} /> : one.text === null ? <p>This cannot be shown here. Download it to open it.</p> : one.text === '' ? <p>It is empty.</p> : <pre className="print" tabIndex={0}>{one.text}</pre>}
        {one.cut && one.text !== null && <p className="hint">This is only its beginning. Download it to have all of it.</p>}
      </>}
      {part && <p className="hint">There is too much in here to go through all of it, so something may be missing.</p>}
      {items && <p className="hint">{'id' in of ? 'Only to look at and download. To change something, use its terminal.' : 'Only to look at and download.'}</p>}
    </div>
  );
}

// ---------- how it was made
/** What may be a password only comes from the computer when somebody asks for it. */
function Kept({ id, name, onFail }: { id: string; name: string | null; onFail: Fail }) {
  const [value, setValue] = useState<string | null>(null);
  const what = name ?? 'how it starts';
  const show = () => void ask<{ value: string }>(`hidden?${new URLSearchParams({ id, ...(name !== null && { name }) })}`).then((r) => setValue(r.value), onFail);
  return value === null ? <button type="button" className="does" aria-label={`Show ${what}`} onClick={show}>Show</button> : <><code>{value || 'Empty'}</code><button type="button" className="does" aria-label={`Hide ${what}`} onClick={() => setValue(null)}>Hide</button></>;
}
const AGAIN = { no: 'Stays off when it stops', always: 'Starts again whenever it stops', 'unless-stopped': 'Starts again when it stops, unless you stopped it', 'on-failure': 'Starts again when it stops with a mistake' };
export function Made({ c, onCode, onFail }: { c: Container; onCode: ((path: string) => void) | null; onFail: Fail }) {
  const [facts, setFacts] = useState<Facts | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const fail = useRef(onFail);
  fail.current = onFail;
  useEffect(() => { ask<Facts>(`facts?id=${c.id}`).then((f) => { setFacts(f); setWrong(null); }, (error: Failed) => { if (error.status === 401) fail.current(error); setWrong(error.message); }); }, [c.id, c.state, c.since]);
  if (!facts) return <div className="scrolls"><p className="wait" role="status">{wrong ?? 'Looking…'}</p></div>;
  const { settings, ports, keeps, networks, again } = facts;
  const list = (all: Facts['settings']) => <dl className="facts typed">{all.map((s) => <div key={s.name}><dt>{s.name}</dt><dd>{s.value === null ? <Kept key={c.id} id={c.id} name={s.name} onFail={onFail} /> : <code>{s.value || 'Empty'}</code>}</dd></div>)}</dl>;
  const [own, came] = [settings.filter((s) => s.own), settings.filter((s) => !s.own)];
  return (
    <div className="scrolls">
      <dl className="facts">
        <div><dt>Image</dt><dd>{facts.image}</dd></div>
        <div><dt>Made</dt><dd>{span(facts.made)} ago</dd></div>
        <div><dt>Starts with</dt><dd>{facts.starts === null ? <Kept id={c.id} name={null} onFail={onFail} /> : <code>{facts.starts}</code>}</dd></div>
        <div><dt>By itself</dt><dd>{AGAIN[again.name]}{again.name === 'on-failure' && again.tries > 0 && `, ${again.tries} times at most`}</dd></div>
        {ports.length > 0 && <div><dt>{ports.length > 1 ? 'Ports' : 'Port'}</dt><dd>{ports.map((p, i) => <span key={i}>{p.here === null ? `${p.inside} inside, not open here` : `${p.here} here, ${p.inside} inside`}{p.kind !== 'tcp' && `, ${p.kind.toUpperCase()}`}{p.near && ', only on this computer'}</span>)}</dd></div>}
        {keeps.length > 0 && <div><dt>Keeps</dt><dd>{keeps.map((k) => <span key={k.inside}>{k.inside} {k.kind === 'memory' ? 'only in memory' : k.kind === 'volume' ? `in ${/^[a-f0-9]{64}$/.test(k.from) ? called(k.from).replace('one', 'a volume') : `the volume ${k.from}`}` : `in the folder ${k.from}`}{k.reads && ', only to read'}</span>)}</dd></div>}
        {networks.length > 0 && <div><dt>{networks.length > 1 ? 'Networks' : 'Network'}</dt><dd>{networks.map((n) => <span key={n}>{n}</span>)}</dd></div>}
        {facts.most !== null && <div><dt>Memory</dt><dd>{sized(facts.most, 1024)} at most</dd></div>}
      </dl>
      {own.length > 0 && <><h4>Its settings</h4>{list(own)}</>}
      {came.length > 0 && <><h4>Settings of its image</h4>{list(came)}</>}
      {c.compose && onCode && <button type="button" className="quiet" onClick={() => onCode(c.compose!)}>Open its compose file in Code</button>}
    </div>
  );
}

// ---------- what it used
export function Uses({ c, shown, onFail }: { c: Container; shown: boolean; onFail: Fail }) {
  const [far, setFar] = useState<'hour' | 'day'>('hour');
  const [wrong, setWrong] = useState<string | null>(null);
  const { last: usage } = useAsked<Usage>(shown ? `usage?id=${c.id}` : null, 5000, (error) => { if (error.status === 401) onFail(error); else setWrong(error.message); });
  useEffect(() => setWrong(null), [usage]);
  if (!usage) return <div className="scrolls"><p className="wait" role="status">{wrong ?? 'Looking…'}</p></div>;
  const on = c.state === 'running'; const past = usage[far];
  const unit = Math.max(...past.memory.map((m) => m ?? 0)) >= 2 ** 29 ? 2 ** 30 : 2 ** 20;
  const cpu = c.cpu ?? usage.cpu;
  return (
    <div className="scrolls uses">
      <div className="head">
        <h3 className="much">Processor{on && cpu !== null && `, ${percent(cpu)}`}</h3>
        <div role="radiogroup" aria-label="How far back" className="segments">{(['hour', 'day'] as const).map((s) => <label key={s}><input type="radio" name="docker-span" checked={far === s} onChange={() => setFar(s)} /><span>{s === 'hour' ? 'Hour' : 'Day'}</span></label>)}</div>
      </div>
      <Chart key={`cpu ${far}`} line={past.cpu} past={past} most={topOf(past.cpu, 10)} say={percent} name="Processor" />
      <h3 className="much">Memory{on && `, ${sized(c.memory, 1024)}`}</h3>
      <Chart key={`memory ${far}`} line={past.memory} past={past} most={topOf(past.memory.map((m) => m && m / unit), unit === 2 ** 30 ? 1 : 10) * unit} say={(v) => sized(v, 1024)} name="Memory" />
      <p className="hint">100% is one core of the processor, so with several of them it can be more.</p>
      {wrong && <p role="alert">{wrong}</p>}
    </div>
  );
}
