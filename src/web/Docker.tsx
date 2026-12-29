import '@fontsource-variable/jetbrains-mono';
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type Cleaned, type Container, type Heaps, type Image, type LogLine, type Look, SAFE, type Stock, WASTES, type Waste, troubleIn } from '../shared/docker.ts';
import { Files, Made, Uses } from './Inside.tsx';
import { Downloading, Images, Running, Volumes, calledImage, usedBy } from './Stock.tsx';
import { ask, called, does, list, percent, sized, span, useAsked } from './docker.ts';
import { Draw, type Drawn } from './drawings.tsx';
import { Doing, type Failed, Sheet, things } from './parts.tsx';
import { type Heard, Runner } from './runner.ts';
import { FONT } from './screen.ts';
import { hourCycleOf, useSettings } from './settings.ts';
import { Keys } from './Terminal.tsx';
import { Whale } from './whale.tsx';
import { useWindow } from './window.ts';

const PARTS = { containers: { name: 'Containers', sign: 'box' }, images: { name: 'Images', sign: 'layers' }, volumes: { name: 'Volumes', sign: 'drive' } } as const;
type Part = keyof typeof PARTS;
const TABS = { logs: 'Logs', shell: 'Terminal', files: 'Files', made: 'Settings', uses: 'Usage' } as const;
type Tab = keyof typeof TABS;
interface Step { own?: boolean; deep?: number; part?: Part; container?: string; tab?: Tab; volume?: string; /** Where somebody is among the files, and whether that is one. */ path?: string; file?: boolean; /** How deep the list was from which this was opened. */ list?: number }
const step = () => (history.state ?? {}) as Step;
/** Where a page of a container is, seen from this device. One that only answers on the computer itself is nowhere else. */
const isHere = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const pageOf = (c: Container) => (c.page && c.state === 'running' && (isHere || !c.page.near) ? `http://${location.hostname}:${c.page.port}` : null);

interface Question { title: string; does: string; bad?: boolean; body: ReactNode; go: () => Promise<unknown>; after?: string }
interface Choice { name: string; sign: Drawn; bad?: boolean; off?: boolean; go: () => void }
export type Wish = 'clean' | 'start' | 'stop';

/** `wish` is what was asked for from the dock. */
export function Docker({ open, wish, accent, onCode, onClose, onSignedOut }: { open: boolean; wish: RefObject<Wish | null>; accent: string; onCode: ((path: string) => void) | null; onClose: () => void; onSignedOut: () => void }) {
  const frame = useRef<HTMLElement>(null);
  const { phone, full, setFull, drag, bar } = useWindow(frame, open);
  const [{ part = 'containers', container, tab = 'logs', volume, path = '/', file = false }, setAt] = useState<Step>({});
  const [wrong, setWrong] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [asking, setAsking] = useState<'download' | Image | null>(null);
  const [menu, setMenu] = useState<{ label: string; at: { x: number; y: number } | null; choices: Choice[] } | null>(null);
  const lost = (error: Failed) => { if (error.status === 401) onSignedOut(); else setWrong(error.message); };
  const failed = (error: Failed) => { if (error.status === 401) onSignedOut(); else setSaid({ text: error.message, bad: true }); };
  const { last: look, again } = useAsked<Look>(open ? 'look' : null, 1500, lost);
  const runs = look?.state === 'running';
  const { last: heaps, again: weigh } = useAsked<Heaps>(open && runs ? 'waste' : null, 60_000, () => {});
  const [busy, setBusy] = useState(false);
  const { last: stock, again: count } = useAsked<Stock>(open && runs ? 'stock' : null, busy ? 700 : 3000, () => {});
  useEffect(() => { setBusy(!!stock?.downloads.some((d) => !d.problem)); }, [stock]);
  useEffect(() => { setWrong(null); }, [look]);
  useEffect(() => { if (!said) return; const timer = setTimeout(() => setSaid(null), said.bad ? 12_000 : 4500); return () => clearTimeout(timer); }, [said]);
  useEffect(() => {
    if (!open) return;
    const back = () => { if (location.hash === '#docker') setAt(step()); };
    back();
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, [open]);

  const go = (next: Partial<Step>, deeper = false) => {
    const to = { ...step(), ...next };
    if (deeper) history.pushState({ ...to, deep: (step().deep ?? 1) + 1 }, '', '#docker'); else history.replaceState(to, '', '#docker');
    setAt(to);
  };
  const into = (what: { container: string; tab: Tab } | { volume: string }) => go({ ...what, path: undefined, file: undefined, list: step().deep ?? 1 }, true);
  /** To the list, over all the folders that were opened since. */
  const up = () => { const { deep = 1, list = 1 } = step(); if (deep > list) history.go(list - deep); else go({ container: undefined, tab: undefined, volume: undefined, path: undefined, file: undefined }); };
  const toPlace = (path: string, file: boolean) => go({ path, file }, true);
  const act = async (what: string, more: object = {}) => {
    const soon = setTimeout(() => void again(), 120); // shows at once that it is on its way
    try { await does(what, more); } catch (error) { failed(error as Failed); }
    clearTimeout(soon);
    await Promise.all([again(), count()]);
    void weigh();
  };
  const offer = (label: string, from: Element, choices: Choice[]) => { const box = from.getBoundingClientRect(); setMenu({ label, at: phone ? null : { x: box.right - 216, y: box.bottom + 4 }, choices }); };

  const running = look?.containers.filter((c) => ['running', 'looping', 'paused'].includes(c.state)) ?? [];
  const stopDocker = (restart = false) => setQuestion({
    title: restart ? 'Restart Docker?' : 'Stop Docker?', does: restart ? 'Restart' : 'Stop',
    body: running.length ? <><p>{restart ? 'These stop for a while. Those that are not set to start with Docker have to be started again:' : 'These stop with it:'}</p><ul className="named">{running.map((c) => <li key={c.id}>{c.name}</li>)}</ul></> : <p>Nothing is running in it.</p>,
    go: () => does(restart ? 'restart-docker' : 'stop-docker'),
  });
  useEffect(() => {
    if (!open || !look || !wish.current) return;
    const now = wish.current;
    if (now === 'clean' && look.state !== 'running') return;
    wish.current = null;
    if (now === 'start') { if (look.state === 'stopped') void act('start-docker'); } else if (now === 'clean') setCleaning(true); else if (look.state === 'running') stopDocker();
  });

  // ---------- what can be done with each thing
  const remove = (c: Container) => setQuestion({ title: `Delete ${c.name}?`, does: 'Delete', bad: true, body: <p>{c.state !== 'stopped' && 'It is running, and is stopped first. '}What it saved outside of its volumes is lost. Its volumes and its image stay.</p>, go: async () => { await does('delete', { id: c.id }); if (step().container === c.id) up(); }, after: `${c.name} is deleted.` });
  const more = (c: Container, from: Element) => { const page = pageOf(c); offer(c.name, from, [
    ...(page ? [{ name: 'Open its page', sign: 'desktop' as const, go: () => { window.open(page, '_blank', 'noopener'); } }] : []),
    { name: 'Logs', sign: 'rows', go: () => (container ? go({ tab: 'logs' }) : into({ container: c.id, tab: 'logs' })) },
    { name: 'Terminal', sign: 'terminal', off: c.state !== 'running', go: () => (container ? go({ tab: 'shell' }) : into({ container: c.id, tab: 'shell' })) },
    { name: 'Restart', sign: 'again', off: c.state !== 'running', go: () => void act('restart', { id: c.id }) },
    { name: 'Delete…', sign: 'bin', bad: true, go: () => remove(c) },
  ]); };
  const moreOf = (project: string, all: Container[], from: Element) => { const file = all.find((c) => c.compose)?.compose; offer(project, from, [
    { name: 'Restart all', sign: 'again', off: !all.some((c) => c.state === 'running'), go: () => void act('restart', { project }) },
    ...(file && onCode ? [{ name: 'Open its compose file', sign: 'code' as const, go: () => onCode(file) }] : []),
    { name: 'Delete all…', sign: 'bin', bad: true, go: () => setQuestion({ title: `Delete ${project}?`, does: 'Delete all', bad: true, body: <><p>These are stopped and deleted, with what they saved outside of their volumes. Their volumes and images stay{file && ', and the compose file can make them again'}.</p><ul className="named">{all.map((c) => <li key={c.id}>{c.name}</li>)}</ul></>, go: () => does('delete', { project }), after: `${project} is deleted.` }) },
  ]); };

  const removeImage = (i: Image) => setQuestion({ title: `Delete ${calledImage(i)}?`, does: 'Delete', bad: true, body: <p>It takes {sized(i.bytes)}. To have it again, it has to be downloaded again, or built again when it was made here.</p>, go: () => does('delete-image', { id: i.id }), after: `${calledImage(i)} is deleted.`.replace(/^an (old|image) /, 'An $1 ') });
  const removeVolume = ({ name, bytes }: Stock['volumes'][number]) => setQuestion({ title: `Delete ${called(name)}?`, does: 'Delete for good', bad: true, body: <p>{bytes ? `The ${sized(bytes)} saved in it are` : 'What is saved in it is'} lost for good. Nothing can bring {bytes ? 'them' : 'it'} back.</p>, go: async () => { await does('delete-volume', { name }); if (step().volume === name) up(); }, after: `${called(name)} is deleted.`.replace(/^one w/, 'One w') });

  const c = look?.containers.find((x) => x.id === container);
  const v = c ? undefined : stock?.volumes.find((x) => x.name === volume);
  const deep = Boolean(c || v);
  const used = running.reduce((n, x) => n + x.memory, 0);
  const trouble = troubleIn(look?.containers ?? []);
  const spare = heaps ? SAFE.reduce((n, w) => n + heaps[w].bytes, 0) : 0;
  const one = v ? <Volume key={v.name} v={v} path={path} file={file} onGo={toPlace} onDelete={() => removeVolume(v)} onUp={phone ? undefined : up} onFail={failed} /> : c && <One key={c.id} c={c} tab={tab} accent={accent} phone={phone} shown={open} setTab={(t) => go({ tab: t })} onAct={(what) => void act(what, { id: c.id })} onMore={(from) => more(c, from)} onUp={phone ? undefined : up} onFail={failed} path={path} file={file} onGo={toPlace} onCode={onCode} />;
  const lists = look && (
    part === 'containers' ? <Containers all={look.containers} phone={phone} onAct={(what, of) => void act(what, of)} onOpen={(x) => into({ container: x.id, tab: 'logs' })} onMore={more} onMoreOf={moreOf} />
      : !stock ? null
        : part === 'images' ? <Images all={stock.images} downloads={stock.downloads} phone={phone} onRun={setAsking} onDownload={() => setAsking('download')} onStop={(name) => void act('forget', { name })} onDelete={removeImage} />
          : <Volumes all={stock.volumes} onOpen={(x) => into({ volume: x.name })} onDelete={removeVolume} />
  );
  const inUse = (all: { users: string[] }[] | undefined) => (!all ? '\u00a0' : all.length ? `${all.filter((x) => x.users.length).length} of ${all.length} in use` : 'None yet');
  const inShort = { containers: look?.containers.length ? `${look.containers.filter((x) => x.state === 'running').length} of ${look.containers.length} running` : 'None yet', images: inUse(stock?.images), volumes: inUse(stock?.volumes) };
  const parts = Object.keys(PARTS) as Part[];
  return (
    <section ref={frame} data-part="docker" data-panel role="dialog" aria-label="Docker" className="window files computing docker" inert={!open}>
      <header {...(phone ? {} : bar)}>
        {phone && deep ? <button type="button" className="tool upward" onClick={up}><Draw it="back" />Docker</button> : <h2 tabIndex={-1}>Docker</h2>}
        {!phone && <button type="button" className="tool" aria-label={full ? 'Make the window smaller' : 'Fill the screen'} onClick={() => setFull(!full)}><Draw it={full ? 'unfull' : 'full'} /></button>}
        <button type="button" className="tool" aria-label="Hide this window" onClick={onClose}><Draw it="hide" /></button>
      </header>
      {wrong && <p role="status" className="said">{wrong} Trying again…</p>}
      {said && <div role={said.bad ? 'alert' : 'status'} className="said"><span>{said.text}</span>{said.bad && <button type="button" onClick={() => setSaid(null)}>OK</button>}</div>}
      {!look && <div className="resting looking" role="status"><span className="hopping"><Whale /></span><h3>Looking for Docker…</h3></div>}
      {look && !runs && <Resting look={look} onStart={() => void act('start-docker')} />}
      {look && runs && (deep ? one : <>
        <div className="mood" data-fine={!trouble || undefined}>
          <i><Draw it={trouble ? 'alert' : 'tick'} /></i>
          <div role="status"><h3>{trouble ?? 'Docker is running'}</h3><p>{running.length ? `${things(running.length, 'container')} ${running.length === 1 ? 'runs' : 'run'}, with ${sized(used, 1024)} of memory.` : 'Nothing is running in it.'}</p></div>
          <button type="button" className="sweep" onClick={() => setCleaning(true)}><Draw it="broom" /><b>Clean up</b><small>{!heaps ? '\u00a0' : spare ? sized(spare) : WASTES.some((w) => heaps[w].items.length) ? 'Have a look' : 'All clean'}</small></button>
          <button type="button" className="tool" aria-label="Docker itself" disabled={!look.control} title={look.control ? undefined : 'Homeport can only stop and restart Docker Desktop.'} onClick={(e) => offer('Docker itself', e.currentTarget, [{ name: 'Restart Docker…', sign: 'again', go: () => stopDocker(true) }, { name: 'Stop Docker…', sign: 'stop', go: () => stopDocker() }])}><Draw it="dots" /></button>
        </div>
        {phone ? <>
          <div role="radiogroup" aria-label="What is shown" className="segments views">{parts.map((p) => <label key={p}><input type="radio" name="docker-part" checked={part === p} onChange={() => go({ part: p })} /><span>{PARTS[p].name}</span></label>)}</div>
          <div key={part} className="scrolls">{lists}</div>
        </> : <div className="halves">
          <nav aria-label="What is shown"><ul className="measures">{parts.map((p) => <li key={p}><button type="button" aria-current={part === p || undefined} onClick={() => go({ part: p })}><Draw it={PARTS[p].sign} /><span><b>{PARTS[p].name}</b><small>{inShort[p]}</small></span></button></li>)}</ul></nav>
          <div key={part} className="scrolls">{lists}</div>
        </div>}
      </>)}
      {asking === 'download' && <Downloading onClose={() => setAsking(null)} onDone={async () => { await count(); setAsking(null); }} />}
      {asking && asking !== 'download' && <Running image={asking} volumes={stock?.volumes ?? []} onClose={() => setAsking(null)} onDone={async (id) => { void weigh(); await Promise.all([again(), count()]); setAsking(null); into({ container: id, tab: 'logs' }); }} />}
      {cleaning && <Cleaning onClose={() => setCleaning(false)} onDone={({ bytes, kept }) => { setCleaning(false); setSaid({ text: `${bytes ? `${sized(bytes)} are free again.` : 'Cleaned up.'}${kept.length ? ` Docker kept ${list(kept)}, because something still uses ${kept.length === 1 ? 'it' : 'them'}.` : ''}` }); void again(); void count(); void weigh(); }} />}
      {question && <div className={question.bad ? 'risky' : undefined}><Doing title={question.title} does={question.does} onClose={() => setQuestion(null)} onDo={async () => { await question.go(); setQuestion(null); if (question.after) setSaid({ text: question.after }); await Promise.all([again(), count()]); void weigh(); }}>{question.body}</Doing></div>}
      {menu && <Sheet label={menu.label} at={menu.at} onClose={() => setMenu(null)}>{phone && <h2 className="of">{menu.label}</h2>}{menu.choices.map((x) => <button key={x.name} type="button" className={x.bad ? 'bad' : undefined} disabled={x.off} onClick={() => { setMenu(null); x.go(); }}><Draw it={x.sign} />{x.name}</button>)}</Sheet>}
      {!phone && !full && <i className="corner" onPointerDown={(e) => drag(e, 'size')} />}
    </section>
  );
}

function Resting({ look: { state, control, problem }, onStart }: { look: Look; onStart: () => void }) {
  const moving = state === 'starting' || state === 'stopping';
  return (
    <div className="resting" role="status">
      <span className={moving ? 'hopping' : undefined}><Whale /></span>
      <h3>{{ stopped: 'Docker is not running', starting: 'Docker is starting…', stopping: 'Docker is stopping…', missing: 'Docker is not installed', running: '' }[state]}</h3>
      <p>{{ stopped: control ? 'Your containers, images and volumes are safe. They are back as soon as it runs.' : 'Start it on the computer, and it shows up here by itself.', starting: 'This can take a minute.', stopping: 'What runs in it is closed first.', missing: 'Install it on the computer, and it shows up here by itself.', running: '' }[state]}</p>
      {problem && !moving && <p role="alert" className="failure">{problem}</p>}
      {state === 'stopped' && control && <button type="button" className="main" onClick={onStart}>Start Docker</button>}
    </div>
  );
}

function Containers({ all, phone, onAct, onOpen, onMore, onMoreOf }: { all: Container[]; phone: boolean; onAct: (what: string, of: object) => void; onOpen: (c: Container) => void; onMore: (c: Container, from: Element) => void; onMoreOf: (project: string, all: Container[], from: Element) => void }) {
  if (!all.length) return <p className="wait">There are no containers yet. Run an image, or start a project with its compose file, and they show up here.</p>;
  const groups = [...new Set(all.map((c) => c.project))].sort((a, b) => Number(a === null) - Number(b === null));
  return groups.map((project) => {
    const its = all.filter((c) => c.project === project);
    const on = its.filter((c) => isOn(c)).length;
    return (
      <section key={project ?? ''} className="crew" aria-label={project ?? 'On their own'}>
        {(project || groups.length > 1) && <div className="crew-head"><h4>{project ?? 'On their own'}</h4>{project && <><small>{on === its.length ? 'All running' : on ? `${on} of ${its.length} running` : 'Off'}</small><button type="button" className="tool" disabled={its.some(isMoving)} aria-label={on ? `Stop all of ${project}` : `Start all of ${project}`} onClick={() => onAct(on ? 'stop' : 'start', { project })}><Draw it={on ? 'stop' : 'play'} /></button><button type="button" className="tool" aria-label={`More for ${project}`} onClick={(e) => onMoreOf(project, its, e.currentTarget)}><Draw it="dots" /></button></>}</div>}
        <ul className="boxes">{its.map((c) => { const page = pageOf(c); const port = c.page?.port ?? c.ports[0]?.here; const runs = c.state === 'running'; return <li key={c.id} data-state={c.failed !== null && !isMoving(c) ? 'failed' : c.state}>
          <button type="button" className="unit" onClick={() => onOpen(c)}><i className="lamp" /><span><b dir="auto">{c.name}</b><small>{runs ? (phone ? [percent(c.cpu), sized(c.memory, 1024)].filter(Boolean).join(', ') : c.image) : stateOf(c)}</small></span></button>
          {!phone && <>{page ? <a className="door" href={page} target="_blank" rel="noopener">Port {port}</a> : <span className="door">{runs && port ? `Port ${port}` : ''}</span>}<em>{runs ? percent(c.cpu) : ''}</em><em>{runs ? sized(c.memory, 1024) : ''}</em></>}
          <Power c={c} onAct={(what) => onAct(what, { id: c.id })} />
          <button type="button" className="tool" aria-label={`More for ${c.name}`} onClick={(e) => onMore(c, e.currentTarget)}><Draw it="dots" /></button>
        </li>; })}</ul>
      </section>
    );
  });
}
const isMoving = (c: Container) => c.state === 'starting' || c.state === 'stopping';
const isOn = (c: Container) => c.state === 'running' || c.state === 'looping' || c.state === 'stopping';
function stateOf(c: Container) {
  if (isMoving(c)) return c.state === 'starting' ? 'Starting…' : 'Stopping…';
  if (c.state === 'looping') return 'Keeps stopping, and Docker starts it again';
  const ago = c.since ? ` ${span(c.since)}` : '';
  if (c.state === 'paused') return 'Paused';
  return c.state === 'running' ? `Running${ago && ` for${ago}`}` : c.failed !== null ? `Stopped with a mistake${ago && `${ago} ago`}` : ago ? `Off for${ago}` : 'Never started';
}
const Power = ({ c, onAct }: { c: Container; onAct: (what: string) => void }) => <button type="button" className="tool" disabled={isMoving(c)} aria-label={isOn(c) ? `Stop ${c.name}` : `Start ${c.name}`} onClick={() => onAct(isOn(c) ? 'stop' : 'start')}><Draw it={isOn(c) ? 'stop' : 'play'} /></button>;

// ---------- cleaning up
const ABOUT: Record<Waste, { name: string; what: string; about: string }> = {
  containers: { name: 'Containers that are off', what: 'container', about: '' },
  leftovers: { name: 'Old versions of images', what: 'version', about: 'Left over when an image was built or downloaded again.' },
  cache: { name: 'Build cache', what: 'step', about: 'The next build takes longer once.' },
  networks: { name: 'Networks nothing uses', what: 'network', about: '' },
  images: { name: 'Images nothing uses', what: 'image', about: '' },
  volumes: { name: 'Volumes nothing uses', what: 'volume', about: '' },
};
const TICKS = 'homeport docker clean';
/** What was chosen last time on this device. Volumes are never remembered. */
function ticksBefore(): Waste[] { try { const kept: unknown = JSON.parse(localStorage.getItem(TICKS) ?? 'null'); return Array.isArray(kept) ? WASTES.filter((w) => w !== 'volumes' && kept.includes(w)) : [...SAFE]; } catch { return [...SAFE]; } }
function Cleaning({ onClose, onDone }: { onClose: () => void; onDone: (cleaned: Cleaned) => void }) {
  // Counted anew when it is opened, and then it stays: only what is seen here is deleted.
  const [heaps, setHeaps] = useState<Heaps | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [ticked, setTicked] = useState(ticksBefore);
  const [all, setAll] = useState<Waste | null>(null);
  useEffect(() => { ask<Heaps>('waste?new').then(setHeaps, (error: Error) => setWrong(error.message)); }, []);
  const there = heaps ? WASTES.filter((w) => heaps[w].items.length) : [];
  const chosen = there.filter((w) => ticked.includes(w));
  const bytes = heaps ? chosen.reduce((n, w) => n + heaps[w].bytes, 0) : 0;
  const tick = (w: Waste) => { const next = ticked.includes(w) ? ticked.filter((x) => x !== w) : [...ticked, w]; setTicked(next); try { localStorage.setItem(TICKS, JSON.stringify(next.filter((x) => x !== 'volumes'))); } catch { /* it asks the same again */ } };
  if (!heaps || !there.length) return <Doing key="none" title="Clean up" does="Fine" off={!heaps && !wrong} onClose={onClose} onDo={async () => onClose()}>{wrong ? <p role="alert" className="failure">{wrong}</p> : <p>{heaps ? 'There is nothing to clean up.' : 'Looking for what nothing uses…'}</p>}</Doing>;
  const clean = async () => onDone(await does<Cleaned>('clean', { parts: Object.fromEntries(chosen.map((w) => [w, w === 'cache' ? [] : heaps[w].items.map((i) => i.id)])) }));
  return (
    <div className={chosen.includes('volumes') ? 'risky' : undefined}>
      <Doing key="some" title="Clean up" does={bytes ? `Free ${sized(bytes)}` : 'Clean up'} off={!chosen.length} onClose={onClose} onDo={clean}>
        <ul className="ticks">{there.map((w) => {
          const { bytes: b, items } = heaps[w]; const { name, about, what } = ABOUT[w]; const names = items.map((i) => i.name); const most = all === w ? names.length : 3;
          return (
            <li key={w}>
              <label><input type="checkbox" checked={ticked.includes(w)} onChange={() => tick(w)} /><i><Draw it="tick" /></i><span><b>{name}</b><small>{w === 'volumes' && ticked.includes(w) ? <strong>What is saved in {list(names, most)} is lost for good.</strong> : about ? `${things(items.length, what)}. ${about}` : list(names, most)}</small></span><em>{b ? sized(b) : ''}</em></label>
              {!about && names.length > most && <button type="button" className="rest" onClick={() => setAll(w)}>Show all {names.length}</button>}
            </li>
          );
        })}</ul>
        <p>Nothing that is running is touched.</p>
      </Doing>
    </div>
  );
}

// ---------- one container
function One({ c, tab, accent, phone, shown, setTab, onAct, onMore, onUp, onFail, path, file, onGo, onCode }: { path: string; file: boolean; onGo: (path: string, file: boolean) => void; onCode: ((path: string) => void) | null; c: Container; tab: Tab; accent: string; phone: boolean; shown: boolean; setTab: (t: Tab) => void; onAct: (what: string) => void; onMore: (from: Element) => void; onUp?: () => void; onFail: (error: Failed) => void }) {
  const on = c.state === 'running'; const page = pageOf(c); const port = c.page?.port ?? c.ports[0]?.here;
  return (
    <div className="inner">
      <div className="inner-head">
        {onUp && <button type="button" className="tool" aria-label="Back" onClick={onUp}><Draw it="back" /></button>}
        <div><h3 tabIndex={-1}>{c.name}</h3><p data-failed={(c.failed !== null && !isMoving(c)) || undefined}>{stateOf(c)}{on && port && <>, on {page ? <a href={page} target="_blank" rel="noopener">port {port}</a> : `port ${port}`}</>}</p></div>
        <Power c={c} onAct={onAct} /><button type="button" className="tool" disabled={!on} aria-label={`Restart ${c.name}`} onClick={() => onAct('restart')}><Draw it="again" /></button><button type="button" className="tool" aria-label={`More for ${c.name}`} onClick={(e) => onMore(e.currentTarget)}><Draw it="dots" /></button>
      </div>
      <div role="radiogroup" aria-label="What is shown" className="segments views">{(Object.keys(TABS) as Tab[]).map((t) => <label key={t}><input type="radio" name="docker-tab" checked={tab === t} onChange={() => setTab(t)} /><span>{TABS[t]}</span></label>)}</div>
      {tab === 'logs' ? <Logs c={c} shown={shown} onFail={onFail} /> : tab === 'files' ? <Files of={{ id: c.id }} path={path} file={file} off={!on} onGo={onGo} onFail={onFail} /> : tab === 'made' ? <Made c={c} onCode={onCode} onFail={onFail} /> : tab === 'uses' ? <Uses c={c} shown={shown} onFail={onFail} /> : on ? <Shell key={c.since} c={c} accent={accent} phone={phone} shown={shown} onFail={onFail} /> : <p className="wait off">It has to run first.</p>}
    </div>
  );
}

/** What is saved in a volume, without the container that uses it. */
const Volume = ({ v, path, file, onGo, onDelete, onUp, onFail }: { v: Stock['volumes'][number]; path: string; file: boolean; onGo: (path: string, file: boolean) => void; onDelete: () => void; onUp?: () => void; onFail: (error: Failed) => void }) => (
  <div className="inner">
    <div className="inner-head">
      {onUp && <button type="button" className="tool" aria-label="Back" onClick={onUp}><Draw it="back" /></button>}
      <div><h3 tabIndex={-1} title={v.name}>{called(v.name).replace(/^one w/, 'W')}</h3><p>{[v.bytes !== null && sized(v.bytes), usedBy(v.users)].filter(Boolean).join(', ').replace(', Used', ', used').replace(', Nothing', ', nothing')}</p></div>
      <button type="button" className="tool" disabled={v.users.length > 0} aria-label={`Delete ${called(v.name)}`} title={v.users.length ? 'It is in use' : undefined} onClick={onDelete}><Draw it="bin" /></button>
    </div>
    <Files of={{ volume: v.name }} path={path} file={file} off={!v.users.length} onGo={onGo} onFail={onFail} />
  </div>
);

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
/** So many lines stay on the page while new ones come. */
const MOST = 6000;
function Logs({ c, shown, onFail }: { c: Container; shown: boolean; onFail: (error: Failed) => void }) {
  const { clock } = useSettings();
  const hourCycle = hourCycleOf(clock) as 'h23';
  const time = new Intl.DateTimeFormat('en-GB', { hour: hourCycle.startsWith('h2') ? '2-digit' : 'numeric', minute: '2-digit', second: '2-digit', hourCycle });
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [first, setFirst] = useState(false); // there is nothing before these
  const [wrong, setWrong] = useState<string | null>(null);
  const [find, setFind] = useState('');
  const [away, setAway] = useState(false);
  const [busy, setBusy] = useState(false);
  const el = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null);
  const fail = useRef(onFail);
  fail.current = onFail;
  useEffect(() => {
    if (!shown) return;
    let timer: ReturnType<typeof setTimeout>; let over = false;
    const next = async () => {
      if (!document.hidden) try {
        const from = last.current;
        const { lines: come } = await ask<{ lines: LogLine[] }>(`logs?id=${c.id}${from ? `&after=${from}` : ''}`);
        if (over) return;
        if (come.length) last.current = come.at(-1)!.at;
        setWrong(null);
        if (!from) { setLines(come); setFirst(come.length < 1000); } else if (come.length) setLines((had) => [...(had ?? []), ...come].slice(-MOST));
      } catch (error) { if (over) return; if ((error as Failed).status === 401) fail.current(error as Failed); else setWrong((error as Error).message); }
      timer = setTimeout(() => void next(), 1200);
    };
    void next();
    return () => { over = true; clearTimeout(timer); };
  }, [c.id, shown]);
  const words = find.trim().toLowerCase();
  const seen = words ? (lines ?? []).filter((l) => l.text.toLowerCase().includes(words)) : (lines ?? []);
  useLayoutEffect(() => { if (!away) el.current?.scrollTo({ top: 1e9 }); }, [lines, words, away]);
  const earlier = async () => {
    setBusy(true);
    try {
      const { lines: come } = await ask<{ lines: LogLine[] }>(`logs?id=${c.id}&before=${lines![0]!.at}`);
      const box = el.current!; const from = box.scrollHeight - box.scrollTop;
      setAway(true); setFirst(come.length < 1000); setLines((had) => [...come, ...(had ?? [])]);
      requestAnimationFrame(() => { box.scrollTop = box.scrollHeight - from; }); // what was being read stays where it is
    } catch (error) { fail.current(error as Failed); }
    setBusy(false);
  };
  const today = DAY.format(Date.now());
  const when = (at: string) => { const t = Date.parse(at); const day = DAY.format(t); return `${day === today ? '' : `${day}, `}${time.format(t)}`; };
  return (
    <div className="logs">
      <label className="in-logs"><Draw it="find" /><input type="search" placeholder="Search the logs" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Search the logs" autoCapitalize="none" autoCorrect="off" />{words && lines && <small>{seen.length}</small>}</label>
      <div ref={el} className="print" tabIndex={0} aria-label="Logs" onScroll={(e) => { const x = e.currentTarget; setAway(x.scrollHeight - x.scrollTop - x.clientHeight > 40); }}>
        {lines && lines.length > 0 && !first && <button type="button" className="earlier" disabled={busy} onClick={() => void earlier()}>{busy ? 'Looking…' : 'Show earlier lines'}</button>}
        {seen.map((l, i) => <p key={`${l.at} ${i}`} data-bad={l.bad}><time dateTime={l.at}>{when(l.at)}</time>{l.text}</p>)}
        {wrong ? <p>{wrong}</p> : lines && !seen.length && <p>{words && lines.length ? `Not in the last ${lines.length} lines.` : 'It has not written anything yet.'}</p>}
      </div>
      {away && seen.length > 0 && <button type="button" className="lowest" onClick={() => setAway(false)}><Draw it="lower" />Newest</button>}
    </div>
  );
}

/** A shell inside of the container. It lives on the computer, and is still there when somebody comes back. */
function Shell({ c, accent, phone, shown, onFail }: { c: Container; accent: string; phone: boolean; shown: boolean; onFail: (error: Failed) => void }) {
  const { mono, motion } = useSettings();
  const place = useRef<HTMLDivElement>(null);
  const runner = useRef<Runner | null>(null);
  const [heard, setHeard] = useState<Heard>({ runs: [], lost: false, on: null });
  const [ready, setReady] = useState(false);
  const [ctrl, setCtrl] = useState(false);
  const fail = useRef(onFail);
  fail.current = onFail;
  const touch = matchMedia('(pointer: coarse)').matches;
  const { id, name } = c;
  useEffect(() => {
    let gone = false; let first = true;
    // Letters are measured only once, so their font has to be there before.
    void document.fonts.load(`14px ${FONT}`).catch(() => {}).then(() => { if (!gone) setReady(true); });
    const it = (runner.current = new Runner({
      heard: (h) => {
        setHeard(h); setCtrl(it.ctrl);
        if (!first || h.lost) return;
        first = false;
        const before = h.runs.find((r) => r.task === id && !r.ended);
        if (before) it.show(before.id); else it.run('/', id, name);
      },
      failed: (why) => fail.current(Object.assign(new Error(why), { status: 409 })),
    }, '/api/docker/shells'));
    return () => { gone = true; it.quit(); runner.current = null; };
  }, [id, name]);
  useEffect(() => {
    if (!ready || !shown) return;
    const it = runner.current!;
    const off = it.attach(place.current!);
    it.begin();
    const timer = touch ? undefined : setTimeout(() => it.focus(), 80); // on a phone that would bring up the keyboard unasked
    return () => { clearTimeout(timer); it.pause(); off(); };
  }, [ready, shown, touch]);
  useEffect(() => { if (ready) runner.current?.look(mono, phone, motion, accent); }, [ready, mono, phone, motion, accent]);
  const run = heard.runs.find((r) => r.id === heard.on);
  const over = !!run?.ended;
  const paste = async () => { try { runner.current?.paste(await navigator.clipboard.readText()); } catch { onFail(Object.assign(new Error('The browser did not allow reading what you copied.'), { status: 409 })); } runner.current?.focus(); };
  return (
    <>
      <div className="print shell" onPointerDown={() => { if (!over && !touch) setTimeout(() => runner.current?.focus()); }}>
        <div ref={place} className="says" />
        {(heard.lost || over) && <div className="closed" role="status"><span>{heard.lost ? 'The connection is lost. Trying again…' : run!.code === 126 || run!.code === 127 ? 'There is no shell in this container.' : 'The shell has ended.'}</span>{!heard.lost && run!.code !== 126 && run!.code !== 127 && <button type="button" onClick={() => { runner.current!.run('/', id, name); runner.current!.focus(); }}>Open it again</button>}</div>}
      </div>
      {touch && !over && <Keys line={runner} ctrl={ctrl} setCtrl={setCtrl} onPaste={() => void paste()} />}
    </>
  );
}
