import '@fontsource-variable/jetbrains-mono';
import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal as Screen } from '@xterm/xterm';
import { type PointerEvent as Press, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FOREGROUND, type FromTerminal, HISTORY, type Tab, type ToTerminal } from '../shared/terminal.ts';
import { clamp } from './motion.ts';
import { useSettings } from './settings.ts';

const FONT = "'JetBrains Mono Variable', ui-monospace, Menlo, monospace";
const SIZES: Record<string, [wide: number, phone: number]> = { small: [12, 11], medium: [13.5, 12.5], large: [16, 15] };
const COLORS = {
  background: 'rgba(0,0,0,0)', foreground: FOREGROUND, cursorAccent: '#160e20', selectionBackground: 'rgba(190,150,255,0.36)',
  black: '#3b3048', red: '#ff7a8a', green: '#7fd8a4', yellow: '#f2c879', blue: '#82b4ff', magenta: '#d3a0ff', cyan: '#74d6dc', white: '#e6dcec',
  brightBlack: '#9a8eae', brightRed: '#ff9aa6', brightGreen: '#a0e8bd', brightYellow: '#ffdc9c', brightBlue: '#a6caff', brightMagenta: '#e2bfff', brightCyan: '#9ae8ec', brightWhite: '#ffffff',
};

interface State { tabs: Tab[]; on: string | null; lost: boolean; busy: { id: string; program: string } | null; note: string | null }

/** The screen in this page and its connection to the terminals, which live on the computer. */
class Line {
  readonly screen: Screen;
  state: State = { tabs: [], on: null, lost: false, busy: null, note: null };
  /** The next letter counts as pressed together with Control, for keyboards without that key. */
  ctrl = false;
  private readonly fit = new FitAddon(); private readonly tell: (s: State) => void; private readonly onCtrl: (on: boolean) => void; private readonly close: () => void;
  private socket: WebSocket | null = null; private wanted = false; private tries = 0; private timer: ReturnType<typeof setTimeout> | undefined; private drawn = 0; private sized = ''; private asked = false; private hiddenAt = 0;
  constructor(place: HTMLElement, calls: { state: (s: State) => void; ctrl: (on: boolean) => void; close: () => void }) {
    this.tell = calls.state; this.onCtrl = calls.ctrl; this.close = calls.close;
    this.screen = new Screen({ allowProposedApi: true, allowTransparency: true, scrollback: HISTORY, fontFamily: FONT, lineHeight: 1.18, theme: COLORS, minimumContrastRatio: 3, macOptionClickForcesSelection: true, cursorInactiveStyle: 'outline' });
    const { screen } = this;
    screen.loadAddon(this.fit); screen.loadAddon(new Unicode11Addon()); screen.unicode.activeVersion = '11';
    screen.loadAddon(new WebLinksAddon((_, address) => window.open(address, '_blank', 'noopener')));
    // Questions of programs are answered on the computer. A second answer from here would end up in the prompt.
    for (const id of [{ final: 'c' }, { prefix: '>', final: 'c' }, { prefix: '>', final: 'q' }, { final: 'n' }, { prefix: '?', final: 'n' }, { intermediates: '$', final: 'p' }, { prefix: '?', intermediates: '$', final: 'p' }]) screen.parser.registerCsiHandler(id, () => true);
    screen.parser.registerDcsHandler({ intermediates: '$', final: 'q' }, () => true);
    for (const code of [4, 10, 11, 12]) screen.parser.registerOscHandler(code, (text) => text.includes('?'));
    screen.onData((text) => this.type(text));
    // A new line without sending, as some programs understand it.
    screen.attachCustomKeyEventHandler((e) => { if (e.key !== 'Enter' || !e.shiftKey || e.isComposing) return true; if (e.type === 'keydown') { e.preventDefault(); this.type('\x1b\r'); } return false; });
    screen.open(place);
  }
  private set(part: Partial<State>) { this.state = { ...this.state, ...part }; this.tell(this.state); }
  private send(m: ToTerminal) { if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(m)); }
  type(text: string) {
    if (this.ctrl) { this.ctrl = false; this.onCtrl(false); if (/^[a-z@[\\\]^_ ]$/i.test(text)) text = String.fromCharCode(text.toUpperCase().charCodeAt(0) & 31); }
    this.claim();
    this.send({ do: 'type', text });
  }
  arrow(letter: string) { this.type(`\x1b${this.screen.modes.applicationCursorKeysMode ? 'O' : '['}${letter}`); }
  /** Takes as many letters as there is room for, and says so when that changed. */
  claim() {
    const room = this.fit.proposeDimensions();
    if (!room || !Number.isFinite(room.cols) || !Number.isFinite(room.rows)) return this.screen;
    const size = `${room.cols} ${room.rows}`;
    if (size === this.sized) return this.screen;
    this.sized = size;
    this.screen.resize(room.cols, room.rows);
    this.send({ do: 'size', cols: room.cols, rows: room.rows });
    return this.screen;
  }
  begin() { this.wanted = true; this.asked = false; this.connect(); }
  pause() { this.wanted = false; clearTimeout(this.timer); this.socket?.close(); this.socket = null; this.set({ lost: false, busy: null, note: null }); }
  /** A phone that slept can hold a connection that is long gone without knowing. */
  wake() { if (document.hidden) { this.hiddenAt = Date.now(); return; } if (this.wanted && Date.now() - this.hiddenAt > 4000) this.connect(); }
  private connect() {
    clearTimeout(this.timer);
    this.socket?.close();
    const socket = (this.socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/terminal`));
    let first = true;
    socket.onmessage = (e) => {
      if (socket !== this.socket) return;
      const m = JSON.parse(e.data as string) as FromTerminal;
      if (m.is === 'tabs' && first) { first = false; this.tries = 0; this.set({ tabs: m.tabs, lost: false }); this.first(m.tabs); return; }
      this.hear(m);
    };
    socket.onclose = () => {
      if (socket !== this.socket || !this.wanted) return;
      this.socket = null;
      this.timer = setTimeout(() => this.connect(), Math.min(5000, 300 * 2 ** this.tries++));
      if (this.tries > 1) this.set({ lost: true });
    };
  }
  private first(tabs: Tab[]) {
    const tab = tabs.find((t) => t.id === this.state.on) ?? tabs.at(-1);
    if (tab) this.show(tab.id); else if (!this.asked) this.add(); else this.close();
  }
  show(id: string) { const { cols, rows } = this.claim(); this.set({ on: id, busy: null, note: null }); this.send({ do: 'show', id, cols, rows }); }
  add() { this.asked = true; const { cols, rows } = this.claim(); this.set({ busy: null, note: null }); this.send({ do: 'new', cols, rows }); }
  end(id: string, sure = false) { this.send({ do: 'end', id, sure }); if (sure) this.set({ busy: null }); }
  keep() { this.set({ busy: null }); }
  private hear(m: FromTerminal) {
    const { screen } = this;
    if (m.is === 'tabs') this.set({ tabs: m.tabs });
    else if (m.is === 'screen') { this.drawn = 0; screen.reset(); screen.resize(m.cols, m.rows); this.sized = `${m.cols} ${m.rows}`; screen.write(m.text); this.set({ on: m.id }); this.claim(); }
    else if (m.is === 'text') screen.write(m.text, () => { this.drawn += m.text.length; if (this.drawn > 60_000) { this.send({ do: 'drawn', count: this.drawn }); this.drawn = 0; } });
    else if (m.is === 'size') { screen.resize(m.cols, m.rows); this.sized = ''; }
    else if (m.is === 'busy') this.set({ busy: m });
    else if (m.is === 'failed') this.set({ note: m.why });
    else if (m.is === 'gone') {
      const tabs = this.state.tabs.filter((t) => t.id !== m.id);
      this.set({ tabs, busy: this.state.busy?.id === m.id ? null : this.state.busy, ...(m.code !== null && { note: `The shell ended at once, with the code ${m.code}. Something in its setup may be wrong.` }) });
      if (m.id !== this.state.on) return;
      this.set({ on: null });
      const next = tabs.at(-1);
      if (next) { const { note } = this.state; this.show(next.id); this.set({ note }); } else if (m.code === null) this.close();
    }
  }
  look(size: number, blink: boolean, cursor: string) { Object.assign(this.screen.options, { fontSize: size, cursorBlink: blink, theme: { ...COLORS, cursor } }); this.claim(); }
  /** Everything that can be scrolled to, with lines that only wrapped put together again. */
  text() {
    const { active } = this.screen.buffer;
    let all = '';
    for (let i = 0; i < active.length; i++) { const line = active.getLine(i)!; all += (i && !line.isWrapped ? '\n' : '') + line.translateToString(!active.getLine(i + 1)?.isWrapped); }
    return all.trimEnd();
  }
  quit() { this.pause(); this.screen.dispose(); }
}

function scrollWithFingers(place: HTMLElement, screen: Screen, signal: AbortSignal) {
  let last = { y: 0, at: 0 }; let speed = 0; let glide = 0; let moved = false; let rest = 0;
  const wheel = (dy: number, x: number, y: number) => {
    const lines = place.querySelector('.xterm-screen')!;
    rest += dy / (lines.clientHeight / screen.rows);
    const whole = Math.trunc(rest);
    if (!whole) return;
    rest -= whole;
    if (screen.buffer.active.type === 'normal' && screen.modes.mouseTrackingMode === 'none') { screen.scrollLines(whole); return; }
    // A program that fills the screen scrolls by itself, when it hears of a wheel.
    for (let i = 0; i < Math.abs(whole); i++) lines.dispatchEvent(new WheelEvent('wheel', { deltaY: Math.sign(whole), deltaMode: 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  };
  place.addEventListener('touchstart', (e) => { cancelAnimationFrame(glide); last = { y: e.touches[0]!.clientY, at: e.timeStamp }; speed = 0; rest = 0; moved = false; }, { signal, passive: true });
  place.addEventListener('touchmove', (e) => {
    const t = e.touches[0]!; const dy = last.y - t.clientY;
    if (e.touches.length > 1 || (!moved && Math.abs(dy) < 6)) return;
    moved = true; e.preventDefault();
    speed = 0.7 * (dy / Math.max(1, e.timeStamp - last.at)) + 0.3 * speed; last = { y: t.clientY, at: e.timeStamp };
    wheel(dy, t.clientX, t.clientY);
  }, { signal, passive: false });
  place.addEventListener('touchend', (e) => {
    if (!moved || e.timeStamp - last.at > 60) return;
    const x = e.changedTouches[0]!.clientX; const { y } = last; let before = performance.now();
    const step = (now: number) => { const dt = now - before; before = now; speed *= Math.exp(-dt / 320); if (Math.abs(speed) < 0.04) return; wheel(speed * dt, x, y); glide = requestAnimationFrame(step); };
    glide = requestAnimationFrame(step);
  }, { signal, passive: true });
}

const PHONE = 620;
interface Box { x: number; y: number; w: number; h: number }
/** Below the name, above the dock. */
const area = () => ({ x: 10, y: 48, w: innerWidth - 20, h: innerHeight - 48 - 112 });
function placed(box: Box | null, full: boolean): Box {
  const a = area();
  if (full) return a;
  const w = clamp(box?.w ?? Math.min(1040, a.w - 40), 360, a.w); const h = clamp(box?.h ?? Math.min(680, a.h), 200, a.h);
  return { w, h, x: clamp(box?.x ?? a.x + (a.w - w) / 2, a.x, a.x + a.w - w), y: clamp(box?.y ?? a.y + (a.h - h) / 2, a.y, a.y + a.h - h) };
}

export function Terminal({ open, accent, onClose }: { open: boolean; accent: string; onClose: () => void }) {
  const { mono, motion } = useSettings();
  const [state, setState] = useState<State>({ tabs: [], on: null, lost: false, busy: null, note: null });
  const [ctrl, setCtrl] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [phone, setPhone] = useState(innerWidth < PHONE);
  const [full, setFull] = useState(false);
  const frame = useRef<HTMLElement>(null);
  const place = useRef<HTMLDivElement>(null);
  const line = useRef<Line | null>(null);
  const box = useRef<Box | null>(null);
  const [ready, setReady] = useState(false);
  const close = useRef(onClose);
  close.current = onClose;
  const touch = matchMedia('(pointer: coarse)').matches;

  // Where the window is. On a phone it fills what the keyboard leaves.
  const lay = useRef(() => {});
  lay.current = () => {
    const el = frame.current!; const view = window.visualViewport;
    const small = innerWidth < PHONE;
    setPhone(small);
    const b = small ? { x: 0, y: view?.offsetTop ?? 0, w: innerWidth, h: view?.height ?? innerHeight } : placed(box.current, full);
    el.toggleAttribute('data-keyboard', small && b.h < innerHeight - 120);
    Object.assign(el.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
  };
  useLayoutEffect(() => lay.current(), [full, open]);
  useEffect(() => {
    const stop = new AbortController();
    const on = () => lay.current();
    addEventListener('resize', on, { signal: stop.signal });
    for (const what of ['resize', 'scroll']) visualViewport?.addEventListener(what, on, { signal: stop.signal });
    return () => stop.abort();
  }, []);

  // The screen is made the first time it is opened, once its font is there: letters are measured only once.
  useEffect(() => {
    if (!open || ready) return;
    let gone = false;
    void document.fonts.load(`14px ${FONT}`).catch(() => {}).then(() => { if (!gone) setReady(true); });
    return () => { gone = true; };
  }, [open, ready]);
  useEffect(() => {
    if (!ready) return;
    const it = (line.current = new Line(place.current!, { state: setState, ctrl: setCtrl, close: () => close.current() }));
    const stop = new AbortController();
    scrollWithFingers(place.current!, it.screen, stop.signal);
    document.addEventListener('visibilitychange', () => it.wake(), { signal: stop.signal });
    place.current!.addEventListener('pointerdown', () => it.claim(), { signal: stop.signal });
    let soon: ReturnType<typeof setTimeout>;
    const watch = new ResizeObserver(() => { clearTimeout(soon); soon = setTimeout(() => it.claim(), 70); });
    watch.observe(place.current!);
    return () => { stop.abort(); watch.disconnect(); clearTimeout(soon); it.quit(); line.current = null; };
  }, [ready]);
  useEffect(() => { line.current?.look(SIZES[mono]![phone ? 1 : 0], motion, accent); }, [ready, mono, phone, motion, accent]);
  useEffect(() => {
    if (!ready || !open) return;
    line.current!.begin();
    // The window is only a moment later there to be focused. On a phone that would bring up the keyboard unasked.
    const timer = touch ? undefined : setTimeout(() => line.current?.screen.focus(), 60);
    return () => { clearTimeout(timer); line.current?.pause(); line.current?.screen.blur(); setText(null); };
  }, [ready, open, touch]);

  /** Moves the window by its bar, or makes it larger by its corner. */
  const drag = (e: Press<HTMLElement>, what: 'move' | 'size') => {
    if (phone || full && what === 'size' || e.button || (what === 'move' && (e.target as Element).closest('button'))) return;
    const el: HTMLElement = e.currentTarget; const from = placed(box.current, full); const [x, y] = [e.clientX, e.clientY]; const stop = new AbortController();
    el.setPointerCapture(e.pointerId);
    el.addEventListener('pointermove', (m: PointerEvent) => {
      const [dx, dy] = [m.clientX - x, m.clientY - y];
      if (full) return;
      box.current = placed(what === 'move' ? { ...from, x: from.x + dx, y: from.y + dy } : { ...from, w: Math.min(from.w + dx, innerWidth - 10 - from.x), h: Math.min(from.h + dy, innerHeight - 112 - from.y) }, false);
      lay.current();
    }, { signal: stop.signal });
    for (const over of ['pointerup', 'pointercancel']) el.addEventListener(over, () => stop.abort(), { signal: stop.signal });
  };
  const back = () => { if (!touch || document.activeElement?.classList.contains('xterm-helper-textarea')) line.current?.screen.focus(); };
  const paste = async () => { try { line.current?.screen.paste(await navigator.clipboard.readText()); } catch { setState((s) => ({ ...s, note: 'The browser did not allow reading what you copied.' })); } back(); };
  const { tabs, on, lost, busy, note } = state;
  return (
    <section ref={frame} data-part="terminal" data-panel role="dialog" aria-label="Terminal" className="window" inert={!open}>
      <header onPointerDown={(e) => drag(e, 'move')} onDoubleClick={(e) => { if (!phone && !(e.target as Element).closest('button')) setFull(!full); }}>
        <div className="tabs" role="tablist" aria-label="Terminals">
          {tabs.map((t) => (
            <div key={t.id} className="tab" data-on={t.id === on || undefined} ref={(el) => { if (t.id === on) el?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }}>
              <button type="button" role="tab" aria-selected={t.id === on} onClick={() => { if (t.id !== on) line.current?.show(t.id); back(); }}><bdi>{t.title}</bdi></button>
              <button type="button" aria-label={`End ${t.title}`} onClick={() => { line.current?.end(t.id); back(); }}><svg viewBox="0 0 20 20"><path d="M6 6l8 8M14 6l-8 8" /></svg></button>
            </div>
          ))}
          <button type="button" className="tool" aria-label="New terminal" onClick={() => { line.current?.add(); back(); }}><svg viewBox="0 0 20 20"><path d="M10 4.5v11M4.5 10h11" /></svg></button>
        </div>
        {!phone && <button type="button" className="tool" aria-label={full ? 'Make the window smaller' : 'Fill the screen'} onClick={() => { setFull(!full); back(); }}><svg viewBox="0 0 20 20"><path d={full ? 'M8.5 4v4.5H4M11.5 16v-4.5H16' : 'M11.5 4H16v4.5M8.5 16H4v-4.5'} /></svg></button>}
        <button type="button" className="tool" aria-label="Hide the terminal" onClick={onClose}><svg viewBox="0 0 20 20"><path d="M4.5 7.5L10 13l5.5-5.5" /></svg></button>
      </header>
      {lost && <p role="status" className="said">The connection is lost. Trying again…</p>}
      {busy && <div role="alert" className="said"><span><b>{busy.program}</b> is still running here.</span><button type="button" onClick={() => { line.current?.keep(); back(); }}>Keep it</button><button type="button" className="strong" onClick={() => { line.current?.end(busy.id, true); back(); }}>End it</button></div>}
      {note && <div role="alert" className="said"><span>{note}</span><button type="button" onClick={() => setState((s) => ({ ...s, note: null }))}>OK</button></div>}
      <div ref={place} className="lines" />
      {text !== null && (
        <div className="reading">
          <pre ref={(el) => { if (el) el.scrollTop = el.scrollHeight; }} dir="auto">{text}</pre>
          <footer><button type="button" onClick={() => void navigator.clipboard.writeText(text).then(() => setText(null), () => {})}>Copy all</button><button type="button" className="strong" onClick={() => setText(null)}>Done</button></footer>
        </div>
      )}
      {touch && text === null && <Keys line={line} ctrl={ctrl} setCtrl={setCtrl} onPaste={() => void paste()} onText={() => { setText(line.current?.text() ?? ''); line.current?.screen.blur(); }} />}
      {!phone && !full && <i className="corner" onPointerDown={(e) => drag(e, 'size')} />}
    </section>
  );
}

/** What the keyboard of a phone does not have. */
function Keys({ line, ctrl, setCtrl, onPaste, onText }: { line: { current: Line | null }; ctrl: boolean; setCtrl: (on: boolean) => void; onPaste: () => void; onText: () => void }) {
  const again = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hold = (letter: string) => { const go = () => { line.current?.arrow(letter); again.current = setTimeout(go, 70); }; line.current?.arrow(letter); clearTimeout(again.current); again.current = setTimeout(go, 420); };
  const free = () => clearTimeout(again.current);
  useEffect(() => free, []);
  const key = (name: string, look: string, act: () => void, more = {}) => <button key={name} type="button" aria-label={name} onClick={act} {...more}>{look}</button>;
  const type = (t: string) => () => line.current?.type(t);
  const arrow = (name: string, look: string, letter: string) => <button key={name} type="button" aria-label={name} onPointerDown={() => hold(letter)} onPointerUp={free} onPointerCancel={free} onPointerLeave={free} onClick={(e) => { if (!e.detail) line.current?.arrow(letter); }}>{look}</button>;
  return (
    // The keyboard stays open: these keys never take the focus.
    <div className="keys" role="toolbar" aria-label="More keys" onMouseDown={(e) => e.preventDefault()}>
      {key('Escape', 'esc', type('\x1b'))}{key('Tab', 'tab', type('\t'))}
      {key('Control', 'ctrl', () => { line.current!.ctrl = !ctrl; setCtrl(!ctrl); }, { 'aria-pressed': ctrl })}
      {key('Stop, Control C', '^C', type('\x03'))}
      {arrow('Up', '↑', 'A')}{arrow('Down', '↓', 'B')}{arrow('Left', '←', 'D')}{arrow('Right', '→', 'C')}
      {['|', '/', '~', '-'].map((c) => key(c, c, type(c)))}
      {key('Paste', 'Paste', onPaste)}{key('Select text', 'Select', onText)}
    </div>
  );
}
