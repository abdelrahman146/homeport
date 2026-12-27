import { type ComponentProps, type MouseEvent, type ReactNode, type RefObject, Suspense, lazy, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { type Item, type Shows, showsAs } from '../shared/files.ts';
import { Draw, Picture } from './drawings.tsx';
import { clamp } from './motion.ts';
import { LARGEST, type Zoomable, useGestures } from './zoom.ts';

const Pdf = lazy(() => import('./Pdf.tsx'));

// ---------- where pictures come from
const asked = (path: string, item: Item, more: Record<string, string> = {}) => new URLSearchParams({ path, at: String(item.changed), ...more });
const fileOf = (path: string, item: Item) => `/api/files/download?${asked(path, item)}`;
const pictureOf = (path: string, item: Item, size: 'small' | 'large' | 'full') => `/api/files/picture?${asked(path, item, { size })}`;
/** Every browser shows these as they are. Those that can move always come as they are. */
const PLAIN = /\.(jpe?g|jfif|png|gif|webp)$/i;
const MOVES = /\.(gif|webp)$/i;
/** Up to this many bytes, making a smaller one is not worth the wait. */
const LIGHT = 600_000;
/** Tiny pictures are not blown up further than this. */
const MOST = 4;
/** The longest side of what the server calls "large". */
const LARGE = 2560;

/** Browsers open only about six connections to one address. Small pictures that take long must leave some of them for the file that somebody opens. */
class Turns {
  private free: number; private waiting: (() => void)[] = [];
  constructor(free: number) { this.free = free; }
  /** Calls back when it is this one's turn. What it returns gives the turn, or the place in the line, to the next one. */
  take(go: () => void) {
    let mine = false; let over = false;
    const start = () => { mine = true; this.free--; go(); };
    if (this.free > 0) start(); else this.waiting.push(start);
    return () => {
      if (over) return;
      over = true;
      if (!mine) { this.waiting = this.waiting.filter((other) => other !== start); return; }
      this.free++;
      this.waiting.shift()?.();
    };
  }
}
const turns = { pictures: new Turns(2), films: new Turns(1) };

/** What a file looks like, small. Its usual drawing is there until that has arrived, and stays when there is none. */
export function Thumb({ item, path }: { item: Item; path: string }) {
  const kind = item.folder ? null : showsAs(item.name);
  const src = kind && kind !== 'sound' && item.size ? pictureOf(path, item, 'small') : null;
  const [state, setState] = useState<{ src: string | null; ok: boolean | null }>({ src, ok: null });
  const [wanted, setWanted] = useState<string | null>(null);
  const box = useRef<HTMLSpanElement>(null); const image = useRef<HTMLImageElement>(null);
  const ok = state.src === src ? state.ok : null;
  useEffect(() => {
    if (!src || ok !== null) return;
    let leave: (() => void) | undefined; let began = false;
    const eye = new IntersectionObserver((seen) => {
      if (began) return;
      if (seen.at(-1)!.isIntersecting) leave ??= turns[kind === 'movie' ? 'films' : 'pictures'].take(() => { began = true; setWanted(src); });
      else { leave?.(); leave = undefined; }
    });
    eye.observe(box.current!);
    return () => { eye.disconnect(); if (image.current && !image.current.complete) image.current.removeAttribute('src'); leave?.(); };
  }, [src, ok, kind]);
  if (!src || ok === false) return <Picture name={item.name} folder={item.folder} />;
  return (
    <span ref={box} className="thumb" data-kind={kind} data-ok={ok || undefined}>
      {!ok && <Picture name={item.name} folder={false} />}
      {wanted === src && <img key={src} ref={image} src={src} alt="" decoding="async" draggable={false} onLoad={() => setState({ src, ok: true })} onError={() => setState({ src, ok: false })} />}
      {ok && kind === 'movie' && <svg viewBox="0 0 20 20" className="plays" aria-hidden="true"><path d="M6.500 4.500l9 5.500-9 5.500Z" /></svg>}
    </span>
  );
}

interface Told { onInfo: (text: string) => void; onZoom: (zoom: number) => void; onBad: () => void }

// ---------- pictures
function Photo({ item, path, on, zoomable, onInfo, onZoom, onBad }: { item: Item; path: string; on: boolean; zoomable: RefObject<Zoomable | null> } & Told) {
  const plain = PLAIN.test(item.name);
  const [direct, setDirect] = useState(plain && (MOVES.test(item.name) || item.size < LIGHT));
  const [ready, setReady] = useState(false);
  const [close, setClose] = useState(false);
  const [real, setReal] = useState<{ width: number; height: number } | null>(null);
  const box = useRef<HTMLDivElement>(null); const layer = useRef<HTMLDivElement>(null); const main = useRef<HTMLImageElement>(null);
  const view = useRef({ zoom: 1, x: 0, y: 0 });
  const told = useRef({ onInfo, onZoom });
  told.current = { onInfo, onZoom };
  useEffect(() => {
    if (!on) return;
    const stop = new AbortController();
    fetch(`/api/files/measure?${asked(path, item)}`, { signal: stop.signal }).then(async (r) => { if (r.ok) setReal((await r.json()) as { width: number; height: number }); }).catch(() => {});
    return () => stop.abort();
  }, [on, path, item]);
  useEffect(() => { if (on && real) told.current.onInfo(`${real.width} × ${real.height}`); }, [on, real]);

  const show = (smooth = false) => {
    const { zoom, x, y } = view.current; const el = layer.current!;
    el.style.transition = smooth ? 'transform 0.24s cubic-bezier(0.2, 0.8, 0.3, 1)' : 'none';
    el.style.transform = zoom === 1 && !x && !y ? '' : `translate(${x}px,${y}px) scale(${zoom})`;
    if (zoom > 1.4) setClose(true);
    told.current.onZoom(zoom);
  };
  /** Keeps the picture from being pushed out of sight. What is wider than the stage covers all of it. */
  const hold = () => {
    const v = view.current; const [b, stage, img] = [box.current!.getBoundingClientRect(), box.current!.closest('.stage')!.getBoundingClientRect(), main.current];
    if (v.zoom <= 1.01 || !img?.naturalWidth) { if (v.zoom <= 1.01) { v.x = 0; v.y = 0; } return; }
    const fit = Math.min(MOST, b.width / img.naturalWidth, b.height / img.naturalHeight);
    const side = (size: number, middle: number, low: number, high: number) => { const [a, z] = [low - (middle - size / 2), high - (middle + size / 2)]; return [Math.min(a, z), Math.max(a, z)] as const; };
    v.x = clamp(v.x, ...side(img.naturalWidth * fit * v.zoom, b.left + b.width / 2, stage.left, stage.right));
    v.y = clamp(v.y, ...side(img.naturalHeight * fit * v.zoom, b.top + b.height / 2, stage.top, stage.bottom));
  };
  const thing: Zoomable = {
    now: () => view.current.zoom,
    to(zoom, x, y, smooth) {
      const v = view.current; const b = box.current!.getBoundingClientRect();
      const [px, py] = [(x ?? b.left + b.width / 2) - (b.left + b.width / 2), (y ?? b.top + b.height / 2) - (b.top + b.height / 2)];
      const by = zoom / v.zoom;
      view.current = { zoom, x: px - (px - v.x) * by, y: py - (py - v.y) * by };
      if (smooth) hold();
      show(smooth);
    },
    move(dx, dy) { view.current.x += dx; view.current.y += dy; hold(); show(); },
    settle() { const v = view.current; v.zoom = v.zoom < 1.05 ? 1 : v.zoom; hold(); show(true); },
  };
  useImperativeHandle(on ? zoomable : null, () => thing);
  useEffect(() => { if (on) return; view.current = { zoom: 1, x: 0, y: 0 }; if (layer.current) { layer.current.style.transition = 'none'; layer.current.style.transform = ''; } }, [on]);

  const larger = close && on && !direct && (!real || Math.max(real.width, real.height) > LARGE);
  return (
    <div ref={box} className="fits">
      {!ready && <p className="opening">Opening…</p>}
      <div ref={layer} className="layer">
        {!ready && <img src={pictureOf(path, item, 'small')} alt="" draggable={false} onError={(e) => { e.currentTarget.hidden = true; }} />}
        <img ref={main} src={direct ? fileOf(path, item) : pictureOf(path, item, 'large')} alt={item.name} draggable={false} onLoad={(e) => { const i = e.currentTarget; i.style.maxWidth = `${i.naturalWidth * MOST}px`; i.style.maxHeight = `${i.naturalHeight * MOST}px`; setReady(true); }} onError={() => { if (direct) setDirect(false); else onBad(); }} />
        {larger && <img src={plain ? fileOf(path, item) : pictureOf(path, item, 'full')} alt="" draggable={false} onError={(e) => { e.currentTarget.hidden = true; }} />}
      </div>
    </div>
  );
}

// ---------- films and sound
const clock = (s: number) => { const n = Number.isFinite(s) ? Math.floor(s) : 0; const two = (x: number) => String(x).padStart(2, '0'); return n >= 3600 ? `${Math.floor(n / 3600)}:${two(Math.floor(n / 60) % 60)}:${two(n % 60)}` : `${Math.floor(n / 60)}:${two(n % 60)}`; };
export interface Playable { toggle(): void }
function Player({ item, path, kind, open, line, playable, onInfo, onBad }: { item: Item; path: string; kind: 'movie' | 'sound'; open: boolean; line: HTMLElement | null; playable: RefObject<Playable | null> } & Omit<Told, 'onZoom'>) {
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [is, setIs] = useState({ playing: false, at: 0, of: 0, loaded: 0, muted: false, waiting: false });
  const [begun, setBegun] = useState(false);
  /** Its first picture is there. Safari only gets it when it is told where to begin. */
  const [seen, setSeen] = useState(false);
  const look = () => {
    const m = media.current; if (!m) return;
    let loaded = 0;
    for (let i = 0; i < m.buffered.length; i++) if (m.buffered.start(i) <= m.currentTime + 0.1) loaded = Math.max(loaded, m.buffered.end(i));
    setIs({ playing: !m.paused, at: m.currentTime, of: Number.isFinite(m.duration) ? m.duration : 0, loaded, muted: m.muted, waiting: !m.paused && m.readyState < 3 });
  };
  const toggle = () => { const m = media.current!; if (m.paused) { setBegun(true); m.play().catch((e: Error) => { if (e.name === 'NotSupportedError') onBad(); }); } else m.pause(); };
  useImperativeHandle(playable, () => ({ toggle }));
  useEffect(() => { if (!open) media.current?.pause(); }, [open]);
  // Lets go of the file: Safari would go on loading it.
  useEffect(() => { const m = media.current!; return () => { m.pause(); m.removeAttribute('src'); m.load(); }; }, []);
  const events = Object.fromEntries(['onPlay', 'onPause', 'onTimeUpdate', 'onProgress', 'onDurationChange', 'onVolumeChange', 'onWaiting', 'onPlaying', 'onSeeked', 'onEnded'].map((name) => [name, look])) as ComponentProps<'video'>;
  const common = { ref: media, src: `${fileOf(path, item)}${kind === 'movie' ? '#t=0.001' : ''}`, preload: 'metadata', onError: onBad, ...events } as const;
  const share = (n: number) => `${is.of ? clamp((n / is.of) * 100, 0, 100) : 0}%`;
  return (
    <div className="fits" data-playing={is.playing || undefined}>
      {kind === 'movie' && !begun && !seen && <img src={pictureOf(path, item, 'large')} alt="" draggable={false} onError={(e) => { e.currentTarget.hidden = true; }} />}
      {kind === 'movie' ? <video {...common} playsInline aria-label={item.name} onLoadedData={() => setSeen(true)} onLoadedMetadata={(e) => { look(); const v = e.currentTarget; if (v.videoWidth) onInfo(`${v.videoWidth} × ${v.videoHeight}`); }} /> : <><audio {...common} /><div className="heard"><Picture name={item.name} folder={false} /></div></>}
      {!is.playing && <button type="button" className="play" aria-label="Play" onClick={toggle}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6.500 4.500l9 5.500-9 5.500Z" /></svg></button>}
      {is.waiting && <p className="opening">Loading…</p>}
      {line && createPortal(
        <div className="line">
          <button type="button" className="tool" aria-label={is.playing ? 'Pause' : 'Play'} onClick={toggle}><Draw it={is.playing ? 'pause' : 'play'} /></button>
          <span>{clock(is.at)}</span>
          <input type="range" min={0} max={is.of || 1} step="any" value={is.at} disabled={!is.of} aria-label="Where it plays" aria-valuetext={`${clock(is.at)} of ${clock(is.of)}`} style={{ '--at': share(is.at), '--loaded': share(is.loaded) } as object} onChange={(e) => { media.current!.currentTime = Number(e.target.value); setIs((now) => ({ ...now, at: Number(e.target.value) })); }} />
          <span>{clock(is.of)}</span>
          <button type="button" className="tool" aria-label={is.muted ? 'Sound on' : 'Sound off'} aria-pressed={is.muted} onClick={() => { media.current!.muted = !media.current!.muted; }}><Draw it={is.muted ? 'silent' : 'sound'} /></button>
        </div>, line)}
    </div>
  );
}

// ---------- the viewer
export interface PreviewActs { get: (name: string) => void; rename: (item: Item) => void; move: (name: string) => void; trash: (name: string) => void; menu: (item: Item, e: MouseEvent) => void }
const coarse = matchMedia('(pointer: coarse)');
/** This many are drawn to each side in the strip. */
const NEAR = 30;

/** Shows one file large, and leads to the others in its folder that can be shown. */
export function Preview({ item, all, pathOf, amount, place, phone, open, note, bar, tools, acts, onGo, onBack }: {
  item: Item; all: Item[]; pathOf: (name: string) => string; amount: string; /** The name of the folder. */ place: string; phone: boolean; open: boolean;
  note: ReactNode; bar: ComponentProps<'header'>; tools: ReactNode; acts: PreviewActs; onGo: (name: string) => void; onBack: () => void;
}) {
  const root = useRef<HTMLDivElement>(null); const stage = useRef<HTMLDivElement>(null); const track = useRef<HTMLDivElement>(null); const head = useRef<HTMLElement>(null); const foot = useRef<HTMLDivElement>(null); const film = useRef<HTMLDivElement>(null);
  const zoomable = useRef<Zoomable | null>(null); const playable = useRef<Playable | null>(null);
  const [line, setLine] = useState<HTMLElement | null>(null);
  const [bare, setBare] = useState(false);
  const [told, setTold] = useState<{ of: string; info: string; zoom: number }>({ of: item.name, info: '', zoom: 1 });
  const [bad, setBad] = useState<ReadonlySet<string>>(new Set());
  const id = (i: Item) => `${i.name}\n${i.changed}`;
  const kindOf = (i: Item): Shows | null => (bad.has(id(i)) || !i.size ? null : showsAs(i.name));
  const kind = kindOf(item);
  const index = all.findIndex((i) => i.name === item.name);
  const others = index < 0 ? [] : all;
  const beside = (way: -1 | 1) => others[index + way];
  const now = told.of === item.name ? told : { info: '', zoom: 1 };
  const tell = (part: Partial<typeof told>) => setTold((old) => ({ ...(old.of === item.name ? old : { of: item.name, info: '', zoom: 1 }), ...part }));
  const failed = useCallback((which: Item) => setBad((old) => new Set(old).add(id(which))), []);
  const zooms = kind === 'picture' || kind === 'pdf';
  const large = now.zoom > 1.01;

  useGestures(stage, track, root, {
    thing: () => (zooms ? zoomable.current : null),
    has: (way) => !!beside(way),
    go: (way) => { const to = beside(way); if (to) onGo(to.name); },
    close: kind !== 'pdf' ? onBack : null,
    tap: (e) => { if (e.pointerType !== 'mouse') setBare(!bare && !!kind); else if (kind === 'movie') playable.current?.toggle(); },
  });
  // The one that was slid to is in the middle now.
  useLayoutEffect(() => { const t = track.current!; t.style.transition = 'none'; t.style.transform = ''; root.current!.style.setProperty('--pull', '0'); root.current!.removeAttribute('data-pulled'); }, [item.name]);
  useEffect(() => { if (!kind) setBare(false); }, [kind]);
  /** The bars lie over the stage, so that a picture that is made larger can fill all of it. */
  useLayoutEffect(() => {
    const measure = () => { root.current!.style.setProperty('--head', `${head.current!.offsetHeight}px`); root.current!.style.setProperty('--foot', `${foot.current!.offsetHeight}px`); };
    const sizes = new ResizeObserver(measure);
    measure(); sizes.observe(head.current!); sizes.observe(foot.current!);
    return () => sizes.disconnect();
  }, []);
  useEffect(() => { root.current!.focus({ preventScroll: true }); }, []);
  // What lies behind the clock of a phone has to have the colour of this, see .edge in styles.css.
  useEffect(() => { if (!phone || !open) return; document.documentElement.style.setProperty('--over', '#0e0815'); return () => { document.documentElement.style.removeProperty('--over'); }; }, [phone, open]);
  useLayoutEffect(() => { const f = film.current; const on = f?.querySelector<HTMLElement>('[aria-current]'); if (f && on) f.scrollLeft = on.offsetLeft + on.offsetWidth / 2 - f.clientWidth / 2; }, [item.name, others.length, phone]);

  const zoomBy = (by: number) => { const z = zoomable.current; if (z) z.to(by ? clamp(z.now() * by, 1, LARGEST) : 1, undefined, undefined, true); };
  const keys = useRef((_: KeyboardEvent) => {});
  keys.current = (e) => {
    if (!open || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
    const on = e.target as HTMLElement; const typing = on.matches('input:not([type=range])'); const sliding = on.matches('input[type=range]');
    const act = { Escape: onBack, ArrowLeft: () => { const to = beside(-1); if (to) onGo(to.name); }, ArrowRight: () => { const to = beside(1); if (to) onGo(to.name); }, '+': () => zoomBy(1.3), '=': () => zoomBy(1.3), '-': () => zoomBy(1 / 1.3), 0: () => zoomBy(0), ' ': () => (kind === 'movie' || kind === 'sound' ? playable.current?.toggle() : onBack()) }[e.key];
    if (!act || (typing && e.key !== 'Escape') || (sliding && e.key.startsWith('Arrow')) || (e.key === ' ' && on.closest('button:not([aria-current])'))) return;
    e.preventDefault(); e.stopPropagation();
    act();
  };
  useEffect(() => { const stop = new AbortController(); addEventListener('keydown', (e) => keys.current(e), { capture: true, signal: stop.signal }); return () => stop.abort(); }, []);

  const tool = (it: ComponentProps<typeof Draw>['it'], label: string, onClick: (e: MouseEvent) => void, off = false) => <button type="button" className="tool" aria-label={label} title={phone ? undefined : label} disabled={off} onClick={onClick}><Draw it={it} /></button>;
  const slide = (i: Item, where: -1 | 0 | 1) => {
    const path = pathOf(i.name); const on = where === 0; const what = kindOf(i); const onBad = () => failed(i);
    return (
      <div key={id(i)} className="slide" data-on={on || undefined} aria-hidden={!on || undefined} style={{ transform: where ? `translateX(calc(${where * 100}% + ${where * 20}px))` : undefined }}>
        {what === 'picture' ? <Photo item={i} path={path} on={on} zoomable={zoomable} onInfo={(info) => tell({ info })} onZoom={(zoom) => { if (on) { tell({ zoom }); if (coarse.matches && zoom > 1.05) setBare(true); } }} onBad={onBad} />
          : !on && what ? (what === 'sound' ? <div className="fits heard"><Picture name={i.name} folder={false} /></div> : <div className="fits"><img src={pictureOf(path, i, 'small')} alt="" draggable={false} onError={(e) => { e.currentTarget.hidden = true; }} /></div>)
          : what === 'pdf' ? <Suspense fallback={<p className="opening">Opening…</p>}><Pdf src={fileOf(path, i)} name={i.name} phone={phone} zoomable={zoomable} onPages={(n) => tell({ info: `${n} ${n === 1 ? 'page' : 'pages'}` })} onZoom={(zoom) => tell({ zoom })} onBad={onBad} /></Suspense>
          : what ? <Player item={i} path={path} kind={what} open={open} line={line} playable={playable} onInfo={(info) => tell({ info })} onBad={onBad} />
          : <div className="cannot"><Picture name={i.name} folder={false} /><h3 dir="auto">{i.name}</h3><p>{!i.size ? 'This file is empty.' : showsAs(i.name) ? 'This file cannot be shown. It may be damaged, or of a kind that this browser does not know.' : 'This kind of file cannot be shown here yet.'}</p><button type="button" className="strong" onClick={() => acts.get(i.name)}><Draw it="down" />Download{on && amount ? `, ${amount}` : ''}</button></div>}
      </div>
    );
  };
  const [first, last] = [Math.max(0, index - NEAR), index + NEAR + 1];
  return (
    <div ref={root} className="preview" role="group" aria-label={item.name} tabIndex={-1} data-bare={bare || undefined} data-large={large || undefined} data-shows={kind ?? 'nothing'}>
      <div ref={stage} className="stage"><div ref={track} className="track">
        {beside(-1) && slide(beside(-1)!, -1)}{slide(item, 0)}{beside(1) && slide(beside(1)!, 1)}
      </div></div>
      {!phone && others.length > 1 && <>
        <button type="button" className="tool turn" data-way="before" aria-label="The one before" disabled={!beside(-1)} onClick={() => onGo(beside(-1)!.name)}><Draw it="back" /></button>
        <button type="button" className="tool turn" data-way="after" aria-label="The next one" disabled={!beside(1)} onClick={() => onGo(beside(1)!.name)}><Draw it="forward" /></button>
      </>}
      <header ref={head} {...bar}>
        <div>{phone ? tool('back', `Back to ${place}`, onBack) : <button type="button" className="upward" onClick={onBack}><Draw it="back" /><bdi>{place}</bdi></button>}</div>
        <div className="called"><h2 dir="auto">{item.name}</h2><small>{phone && others.length > 1 ? `${index + 1} of ${others.length}` : [now.info, amount].filter(Boolean).join(', ')}</small></div>
        <div>{!phone && <>
          {zooms && <>{tool('less', 'Smaller', () => zoomBy(1 / 1.3), !large)}<button type="button" className="percent" aria-label={`${Math.round(now.zoom * 100)}%, show it whole`} onClick={() => zoomBy(0)}>{Math.round(now.zoom * 100)}%</button>{tool('more', 'Larger', () => zoomBy(1.3), now.zoom >= (kind === 'pdf' ? LARGEST / 2 : LARGEST) - 0.01)}</>}
          <button type="button" className="send strong" onClick={() => acts.get(item.name)}><Draw it="down" />Download</button>
          {tool('dots', `More for ${item.name}`, (e) => acts.menu(item, e))}{tools}
        </>}</div>
      </header>
      <div ref={foot} className="under">
        {note}
        <div ref={setLine} className="slot" />
        {others.length > 1 && (
          <div ref={film} className="film" role="group" aria-label={`What else can be shown in ${place}`}><div>{others.slice(first, last).map((i) => <button key={i.name} type="button" aria-label={i.name} aria-current={i.name === item.name || undefined} onClick={() => onGo(i.name)}><Thumb item={i} path={pathOf(i.name)} /></button>)}</div></div>
        )}
        {phone && (
          <footer className="four">
            <button type="button" className="strong" onClick={() => acts.get(item.name)}><Draw it="down" />Download</button>
            <button type="button" onClick={() => acts.rename(item)}><Draw it="pen" />Rename</button>
            <button type="button" onClick={() => acts.move(item.name)}><Draw it="move" />Move to…</button>
            <button type="button" onClick={() => acts.trash(item.name)}><Draw it="bin" />Trash</button>
          </footer>
        )}
      </div>
    </div>
  );
}
