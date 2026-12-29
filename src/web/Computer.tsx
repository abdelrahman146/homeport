import { type PointerEvent as Press, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { type Line, type Listener, type Look, MEASURES, type Measure, type Past, type Program, type Span } from '../shared/computer.ts';
import type { AppView } from '../shared/types.ts';
import { Switch } from './Settings.tsx';
import { Draw, type Drawn } from './drawings.tsx';
import { clamp } from './motion.ts';
import { Doing, type Failed, asker, things } from './parts.tsx';
import { hourCycleOf, useSettings } from './settings.ts';
import { useWindow } from './window.ts';

const ask = asker('computer');
const NAMES: Record<Measure, { name: string; sign: Drawn }> = { cpu: { name: 'Processor', sign: 'chip' }, memory: { name: 'Memory', sign: 'memory' }, storage: { name: 'Storage', sign: 'drive' }, battery: { name: 'Battery', sign: 'battery' }, network: { name: 'Network', sign: 'traffic' }, ports: { name: 'Open ports', sign: 'plug' } };

const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const rough = (n: number) => number.format(n < 10 ? n : Math.round(n));
const percent = (part: number) => `${part > 0 && part < 0.01 ? number.format(part * 100) : Math.round(part * 100)}%`;
/** Memory is counted in steps of 1024, so that a Mac with 8 GB has 8 GB. Everything else goes by 1000, as in the Finder. */
function sized(bytes: number, step = 1000) { let [n, i] = [bytes, 0]; while (n >= step * 0.9995 && i < 4) { n /= step; i++; } return i ? `${rough(n)} ${['', 'KB', 'MB', 'GB', 'TB'][i]}` : `${Math.round(n)} bytes`; }
const memory = (bytes: number) => sized(bytes, 1024);
const speed = (bytes: number) => (bytes < 1000 ? '0 KB/s' : `${sized(bytes)}/s`);
const hours = (minutes: number) => (minutes < 60 ? things(minutes, 'minute') : things(Math.round(minutes / 60), 'hour'));
const ago = (since: number) => { const m = (Date.now() - since) / 60_000; return m < 1 ? 'just now' : `for ${m < 60 ? things(Math.floor(m), 'minute') : m < 1440 ? things(Math.floor(m / 60), 'hour') : things(Math.floor(m / 1440), 'day')}`; };
function useTime() {
  const { clock } = useSettings();
  const hourCycle = hourCycleOf(clock);
  return (at: number) => new Intl.DateTimeFormat('en-GB', { hour: hourCycle.startsWith('h2') ? '2-digit' : 'numeric', minute: '2-digit', hourCycle: hourCycle as 'h23' }).format(at);
}

/** Asks again and again while somebody is looking. */
export function useAsked<T>(what: string | null, every: number, failed: (error: Failed) => void, from = ask) {
  const [got, setGot] = useState<{ what: string; it: T } | null>(null);
  const fail = useRef(failed);
  fail.current = failed;
  const again = useRef(() => Promise.resolve());
  useEffect(() => {
    if (!what) return;
    let timer: ReturnType<typeof setTimeout>;
    let turn = 0;
    const go = async () => {
      const mine = ++turn;
      clearTimeout(timer);
      if (!document.hidden) try { const it = await from<T>(what); if (mine === turn) setGot({ what, it }); } catch (error) { if (mine === turn) fail.current(error as Failed); }
      if (mine === turn) timer = setTimeout(() => void go(), every);
    };
    again.current = go;
    void go();
    const wake = () => { if (!document.hidden) void go(); };
    document.addEventListener('visibilitychange', wake);
    return () => { turn = -1e9; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); };
  }, [what, every]);
  return { got: got && got.what === what ? got.it : null, last: got?.it ?? null, again: useCallback(() => again.current(), []) };
}

/** A line that stops where nothing was measured. */
function drawn(line: Line, most: number, w: number, h: number) {
  let [path, area, from] = ['', '', -1];
  const x = (i: number) => (i / (line.length - 1)) * w;
  line.forEach((v, i) => {
    if (v === null) return;
    const y = h - clamp(v / most, 0, 1) * h;
    if (from < 0) { from = i; path += `M${x(i)} ${y}h0`; area += `M${x(i)} ${h}V${y}`; } else { path += `L${x(i)} ${y}`; area += `L${x(i)} ${y}`; }
    if (i === line.length - 1 || line[i + 1] === null) { area += `V${h}Z`; from = -1; }
  });
  return { path, area };
}
/** Two or three numbers are no line yet, only a speck. */
const Small = ({ line, most }: { line: Line; most: number }) => line.filter((v) => v !== null).length > 2 && <svg className="spark" viewBox="0 0 72 26" preserveAspectRatio="none" aria-hidden="true"><path d={drawn(line, most, 72, 26).path} /></svg>;
export const topOf = (line: Line, least: number) => { const most = Math.max(least, ...line.map((v) => v ?? 0)); const step = 10 ** Math.floor(Math.log10(most)); return [1, 2, 5, 10].map((n) => n * step).find((n) => n >= most)!; };

export function Chart({ line, past, most, say, name }: { line: Line; past: Pick<Past, 'until' | 'step'>; most: number; say: (v: number) => string; name: string }) {
  const time = useTime();
  const [at, setAt] = useState<number | null>(null);
  const { path, area } = drawn(line, most, 600, 160);
  const when = (i: number) => past.until - (line.length - 1 - i) * past.step;
  const point = (e: Press<HTMLElement>) => { const box = e.currentTarget.getBoundingClientRect(); setAt(clamp(Math.round(((e.clientX - box.left) / box.width) * (line.length - 1)), 0, line.length - 1)); };
  const last = line.at(-1) ?? null;
  const shown = at === null ? null : (line[at] ?? null);
  const known = line.filter((v) => v !== null);
  const top = (v: number) => `${(1 - clamp(v / most, 0, 1)) * 100}%`;
  return (
    <figure className="chart">
      <div className="plot" role="img" aria-label={known.length ? `${name} from ${time(when(0))} until now: between ${say(Math.min(...known))} and ${say(Math.max(...known))}` : `${name}: nothing measured yet`} onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(null)} onPointerCancel={() => setAt(null)}>
        <svg viewBox="0 0 600 160" preserveAspectRatio="none" aria-hidden="true"><path className="grid" d="M0 0H600M0 80H600M0 160H600" /><path className="area" d={area} /><path className="line" d={path} /></svg>
        {at === null && last !== null && <i className="dot" style={{ left: '100%', top: top(last) }} />}
        {at !== null && <><i className="hair" style={{ left: `${(at / (line.length - 1)) * 100}%` }} />{shown !== null && <i className="dot" style={{ left: `${(at / (line.length - 1)) * 100}%`, top: top(shown) }} />}<span className="read" style={{ left: `${clamp((at / (line.length - 1)) * 100, 14, 86)}%` }}><b>{shown === null ? 'Not measured' : say(shown)}</b> {at === line.length - 1 ? 'now' : time(when(at))}</span></>}
      </div>
      <div className="highs" aria-hidden="true"><span>{say(most)}</span><span>0</span></div>
      <div className="times" aria-hidden="true">{[0, 1, 2].map((n) => <span key={n}>{time(when(Math.round((n * (line.length - 1)) / 3)))}</span>)}<span>Now</span></div>
      {known.length < 3 && <figcaption>The line begins now, and grows while Homeport runs.</figcaption>}
    </figure>
  );
}

const Letter = ({ of }: { of: string }) => <span className="letter">{[...of][0]?.toUpperCase()}</span>;
/** What a program looks like, as people know it from the Dock. */
function Face({ program, apps }: { program: Pick<Program, 'kind' | 'name' | 'icon' | 'app'>; apps: AppView[] }) {
  const [broken, setBroken] = useState(false);
  const { kind, name } = program;
  const picture = kind === 'homeport' ? '/icon-192.png' : program.app ? (apps.find((a) => a.id === program.app)?.icon ?? null) : program.icon;
  const sign: Drawn | null = kind === 'terminals' ? 'terminal' : kind === 'other' && !program.icon ? 'code' : kind === 'mac' ? 'desktop' : null;
  return <span className="icon" data-kind={kind} aria-hidden="true">{sign ? <span className="glyph"><Draw it={sign} /></span> : picture && !broken ? <img src={picture} alt="" draggable={false} onError={() => setBroken(true)} /> : <Letter of={name} />}</span>;
}

type Question = { title: string; does: string; text: string; go: () => Promise<unknown> };
interface Step { own?: boolean; deep?: number; measure?: Measure }
const step = () => (history.state ?? {}) as Step;
const isHere = () => location.hash === '#computer';

export function Computer({ open, apps, onTerminal, onChanged, onClose, onSignedOut }: { open: boolean; apps: AppView[]; onTerminal: (() => void) | null; onChanged: () => void; onClose: () => void; onSignedOut: () => void }) {
  const frame = useRef<HTMLElement>(null);
  const { phone, full, setFull, drag, bar } = useWindow(frame, open);
  const [span, setSpan] = useState<Span>('hour');
  const [at, setAt] = useState<Measure | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const failed = (error: Failed) => { if (error.status === 401) onSignedOut(); else setWrong(error.message); };
  const { last: look, again: lookAgain } = useAsked<Look>(open ? `look?span=${span}` : null, 3000, failed);
  useEffect(() => setWrong(null), [look]);

  useEffect(() => {
    if (!open) return;
    const back = () => { if (isHere()) setAt(step().measure ?? null); };
    back();
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, [open]);
  // Beside the list there is always something: what is wrong, or else the first one.
  const first = useRef<Measure | null>(null);
  if (!open) first.current = null; else if (look) first.current ??= look.mood.about ?? 'cpu';
  const on = at ?? (phone ? null : first.current);
  const choose = (measure: Measure) => {
    const next: Step = { ...step(), measure };
    if (phone) history.pushState({ ...next, deep: (step().deep ?? 1) + 1 }, '', '#computer'); else history.replaceState(next, '', '#computer');
    setAt(measure);
  };
  const up = () => { if ((step().deep ?? 1) > 1) history.back(); else { const { measure: _, ...rest } = step(); history.replaceState(rest, '', '#computer'); setAt(null); } };

  const by = on === 'cpu' || on === 'memory' || on === 'network' ? on : null;
  const { got: programs, again: programsAgain } = useAsked<{ programs: Program[]; stoppable: string[] }>(open && by ? `programs?by=${by}` : null, 4000, failed);
  const { got: ports, again: portsAgain } = useAsked<{ listeners: Listener[]; stoppable: string[] }>(open && on === 'ports' ? 'ports' : null, 4000, failed);
  const refresh = () => { void lookAgain(); void programsAgain(); void portsAgain(); onChanged(); };
  const stopApp = (id: string, name: string) => setQuestion({ title: `Stop ${name}?`, does: 'Stop', text: 'You can start it again from the dashboard.', go: () => asker('apps')(`${id}/stop`, {}) });
  const quit = (p: Program) => setQuestion({ title: `Quit ${p.name}?`, does: 'Quit', text: 'It is asked to close by itself, as on the computer. Everything that runs inside it stops too.', go: () => ask('quit', { id: p.id }) });
  const end = (l: Listener) => setQuestion({ title: `End ${l.name}?`, does: 'End', text: `It answers on port ${l.ports[0]}${l.of ? `, from ${l.of}` : ''}. What it has not saved is lost.`, go: () => ask('end', { pid: l.pid, began: l.began }) });

  const pane = on && look && (
    <div className="measure" key={on}>
      {phone && <h2 className="title" tabIndex={-1}>{nameOf(on, look)}</h2>}
      {on === 'ports' ? <Ports list={ports} apps={apps} onStop={stopApp} onEnd={end} /> : <Detail on={on} look={look} span={span} setSpan={setSpan} named={!phone} />}
      {on === 'battery' && <Sleep awake={look.awake} onChange={async (yes) => { try { await ask('awake', { on: yes }); } catch (error) { failed(error as Failed); } await lookAgain(); }} />}
      {by && <Users list={programs} by={by} swapped={look.memory.swapped} apps={apps} onQuit={quit} onStop={stopApp} onTerminal={onTerminal} />}
    </div>
  );
  return (
    <section ref={frame} data-part="computer" data-panel role="dialog" aria-label="Computer" className="window files computing" inert={!open}>
      <header {...(phone ? {} : bar)}>
        {phone && on ? <button type="button" className="tool upward" onClick={up}><Draw it="back" />Computer</button> : <h2 tabIndex={-1}>Computer</h2>}
        {!phone && <button type="button" className="tool" aria-label={full ? 'Make the window smaller' : 'Fill the screen'} onClick={() => setFull(!full)}><Draw it={full ? 'unfull' : 'full'} /></button>}
        <button type="button" className="tool" aria-label="Hide this window" onClick={onClose}><Draw it="hide" /></button>
      </header>
      {wrong && <p role="status" className="said">{wrong} Trying again…</p>}
      {look && !(phone && on) && <div className="mood" data-fine={look.mood.fine || undefined} role="status"><i><Draw it={look.mood.fine ? 'tick' : 'alert'} /></i><div><h3>{look.mood.title}</h3><p>{look.mood.more}</p></div></div>}
      {look && (phone ? (on ? <div className="scrolls">{pane}</div> : <div className="scrolls"><Measures look={look} on={null} onChoose={choose} phone /></div>) : <div className="halves"><nav aria-label="What is measured"><Measures look={look} on={on} onChoose={choose} /></nav><div className="scrolls">{pane}</div></div>)}
      {question && <Doing title={question.title} does={question.does} onClose={() => setQuestion(null)} onDo={async () => { try { await question.go(); } finally { refresh(); } setQuestion(null); }}><p>{question.text}</p></Doing>}
      {!phone && !full && <i className="corner" onPointerDown={(e) => drag(e, 'size')} />}
    </section>
  );
}

const nameOf = (measure: Measure, look: Look) => (measure === 'battery' && !look.battery ? 'Power' : NAMES[measure].name);
/** The few words about it in the list. */
function inShort(measure: Measure, look: Look) {
  const { battery, drives, memory: m, network } = look;
  switch (measure) {
    case 'cpu': return percent(look.cpu);
    case 'memory': return `${rough(m.used / 2 ** 30)} of ${memory(m.total)}`;
    case 'storage': return drives[0] ? `${sized(drives[0].free)} free` : 'Not known';
    case 'battery': return battery ? `${percent(battery.level)}${battery.plugged ? (battery.charging ? ', charging' : ', plugged in') : battery.minutes ? `, ${hours(battery.minutes)} left` : ''}` : 'Plugged in';
    case 'network': return network.in >= network.out ? `${speed(network.in)} in` : `${speed(network.out)} out`;
    case 'ports': return things(look.ports, 'program');
  }
}
function Measures({ look, on, onChoose, phone }: { look: Look; on: Measure | null; onChoose: (measure: Measure) => void; phone?: boolean }) {
  const small = (measure: Measure): ReactNode => {
    const drive = look.drives[0];
    switch (measure) {
      case 'cpu': return <Small line={look.hour.cpu} most={1} />;
      case 'memory': return <Small line={look.hour.memory} most={look.memory.total} />;
      case 'battery': return look.battery && <Small line={look.hour.battery} most={1} />;
      case 'network': return <Small line={look.hour.network} most={topOf(look.hour.network, 100_000)} />;
      case 'storage': return drive && <Full free={drive.free} total={drive.total} />;
      case 'ports': return null;
    }
  };
  return <ul className="measures">{MEASURES.map((m) => <li key={m}><button type="button" aria-current={on === m || undefined} data-short={look.mood.about === m || undefined} onClick={() => onChoose(m)}><Draw it={NAMES[m].sign} /><span><b>{nameOf(m, look)}</b><small>{inShort(m, look)}</small></span>{small(m)}{phone && <Draw it="forward" />}</button></li>)}</ul>;
}
const Full = ({ free, total }: { free: number; total: number }) => <span className="full"><i style={{ width: `${clamp(1 - free / total, 0, 1) * 100}%` }} /></span>;

function Detail({ on, look, span, setSpan, named }: { on: Exclude<Measure, 'ports'>; look: Look; span: Span; setSpan: (span: Span) => void; named: boolean }) {
  const time = useTime();
  const { battery, memory: m, network, drives } = look;
  if (on === 'storage') return (
    <>
      {named && <h3 className="much">Storage</h3>}
      <ul className="drives">{drives.map((d) => <li key={d.name}><div><b>{d.name}</b><span>{sized(d.free)} free of {sized(d.total)}</span></div><Full free={d.free} total={d.total} /></li>)}</ul>
    </>
  );
  const past = span === 'day' && look.day ? look.day : look.hour;
  const line = past[on];
  const days = battery?.since ? Math.floor((Date.now() - battery.since) / 86_400_000) : 0;
  const since = !battery?.since ? '' : days ? ` for ${things(days, 'day')}` : ` since ${time(battery.since)}`;
  const about = {
    cpu: { much: percent(look.cpu), more: 'Of everything the processor could do.', most: 1, say: percent },
    memory: { much: `${rough(m.used / 2 ** 30)} of ${memory(m.total)}`, more: m.swapped > 2 ** 28 ? `And ${memory(m.swapped)} more on the disk, which is slower.` : 'Everything fits.', most: m.total, say: memory },
    battery: { much: battery ? `${percent(battery.level)}${battery.minutes ? `, ${hours(battery.minutes)} ${battery.plugged ? 'until it is full' : 'left'}` : ''}` : 'Plugged in', more: !battery ? 'This Mac has no battery.' : `${battery.plugged ? 'Plugged in' : 'On battery'}${since}.`, most: 1, say: percent },
    network: { much: `${speed(network.in)} in, ${speed(network.out)} out`, more: 'The line is both together.', most: topOf(line, 100_000), say: speed },
  }[on];
  return (
    <>
      <div className="head">
        <div><h3 className="much">{named && `${nameOf(on, look)}, `}{named && !battery && on === 'battery' ? 'plugged in' : about.much}</h3><p>{about.more}</p></div>
        {(on !== 'battery' || battery) && <div role="radiogroup" aria-label="How far back" className="segments">{(['hour', 'day'] as const).map((s) => <label key={s}><input type="radio" name="span" checked={span === s} onChange={() => setSpan(s)} /><span>{s === 'hour' ? 'Hour' : 'Day'}</span></label>)}</div>}
      </div>
      {(on !== 'battery' || battery) && <Chart key={span} line={line} past={past} most={about.most} say={about.say} name={nameOf(on, look)} />}
    </>
  );
}

function Sleep({ awake, onChange }: { awake: boolean; onChange: (on: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return <><h4>Sleep</h4><div className="setting"><div><b>Stay awake while plugged in</b><small>A sleeping computer cannot be reached from your phone. With its lid closed a laptop still sleeps.</small></div><Switch on={awake} label="Stay awake while plugged in" busy={busy} onChange={() => { setBusy(true); void onChange(!awake).finally(() => setBusy(false)); }} /></div></>;
}

function Users({ list, by, swapped, apps, onQuit, onStop, onTerminal }: { list: { programs: Program[]; stoppable: string[] } | null; by: 'cpu' | 'memory' | 'network'; swapped: number; apps: AppView[]; onQuit: (p: Program) => void; onStop: (id: string, name: string) => void; onTerminal: (() => void) | null }) {
  const least = { cpu: 0.001, memory: 2 ** 20, network: 1000 }[by];
  const shown = list?.programs.filter((p) => p.amount >= least);
  const most = Math.max(...(shown ?? []).map((p) => p.amount));
  const say = { cpu: percent, memory, network: speed }[by];
  const act = (p: Program) => (p.app && list!.stoppable.includes(p.app) ? <button type="button" className="does" onClick={() => onStop(p.app!, p.name)}>Stop</button> : p.canQuit ? <button type="button" className="does" onClick={() => onQuit(p)}>Quit</button> : p.kind === 'terminals' && onTerminal ? <button type="button" className="does" onClick={onTerminal}>Open</button> : <span className="does" />);
  return (
    <>
      <h4>What uses it</h4>
      {!shown ? <p className="wait" role="status">Looking…</p> : !shown.length ? <p className="wait">Nothing right now.</p> : <ul className="users">{shown.map((p) => <li key={p.id} data-kind={p.kind}><Face program={p} apps={apps} /><span className="whose"><b dir="auto">{p.name}</b>{(p.app || (p.of && p.of !== p.name)) && <small>{p.app ? 'One of your apps' : p.of}</small>}</span><span className="amount"><i style={{ width: `${(p.amount / most) * 100}%` }} /></span><em>{say(p.amount)}</em>{act(p)}</li>)}</ul>}
      {by === 'memory' && shown && swapped > 2 ** 28 && <p className="hint">This counts what was moved to the disk as well, so all of it together is more than the memory.</p>}
    </>
  );
}

function Ports({ list, apps, onStop, onEnd }: { list: { listeners: Listener[]; stoppable: string[] } | null; apps: AppView[]; onStop: (id: string, name: string) => void; onEnd: (l: Listener) => void }) {
  return (
    <>
      <h4>Programs that answer on this computer</h4>
      {!list ? <p className="wait" role="status">Looking…</p> : !list.listeners.length ? <p className="wait">None right now.</p> : <ul className="users ports">{list.listeners.map((l) => <li key={`${l.pid} ${l.began}`}><em>{l.ports[0]}</em><span className="whose"><b dir="auto">{l.app ? (apps.find((a) => a.id === l.app)?.name ?? l.name) : l.name}</b><small>{[l.app ? 'One of your apps' : l.of, ago(l.since), l.ports.length > 1 && `also on ${l.ports.length > 3 ? `${l.ports.length - 1} other ports` : l.ports.slice(1).join(' and ')}`].filter(Boolean).join(', ')}</small></span>{l.app && list.stoppable.includes(l.app) ? <button type="button" className="does" onClick={() => onStop(l.app!, l.name)}>Stop</button> : l.canEnd && <button type="button" className="does" onClick={() => onEnd(l)}>End</button>}</li>)}</ul>}
      <p className="hint">A port is the number a program answers on. Something you started and forgot is easy to find here, and to end.</p>
    </>
  );
}
