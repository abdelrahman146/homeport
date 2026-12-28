import { setWithoutRoom } from './arrangement.ts';
import { DIMMED, Glass, type Pane } from './glass.ts';
import { type Grid, gridFor, moved, spots } from './grid.ts';
import { Spring, clamp, lerp } from './motion.ts';
import { edgeOf, type Light, lightAt } from './scene.ts';
import { HOURS, type Settings } from './settings.ts';
import { WALLPAPERS } from './wallpapers.ts';
import { fills } from './window.ts';

/** What opens as a window. One at a time. */
const WINDOWS = ['terminal', 'files', 'notes', 'code', 'computer', 'docker'] as const;
export type Win = (typeof WINDOWS)[number];
export const isWindow = (open: unknown): open is Win => WINDOWS.includes(open as Win);
export type Open = 'control' | 'apps' | 'settings' | Win | 'menu' | null;
export interface Model { open: Open; /** Whose menu is open. */ menuOf: string | null; /** The menu belongs to an icon in "All apps", and lies over them. */ overApps: boolean; /** How many icons the dock has room for, beside "All apps". */ room: number; settings: Settings; /** Dock items that hop because their app is starting. */ starting: Set<string>; /** The page of an app that does not answer. */ away: boolean; /** An app is about to fill the screen. */ leaving: boolean; /** Whether a notice hangs from the control centre. */ telling: boolean }
export interface Calls { open(what: Open, menuOf?: string, menuIn?: 'dock' | 'apps'): void; /** An icon was put at a place in the dock, or taken out. */ dock(id: string, at: number | null): void; choose(id: string): void; /** The widgets were put into another order, or one was taken away. */ arrange(ids: string[]): void }

const PHONE = 620;
/** Wide enough to put the settings beside the clock and the dock. */
const WIDE = 940;
const ICON: Record<string, number> = { small: 46, medium: 57, large: 70 };
const PAD = 11;
const gapFor = (width: number) => (width < PHONE ? 12 : 10);
/** How many icons fit into the dock beside "All apps" before they get too small to touch. Every phone gets five. */
export const dockRoom = (width: number) => Math.max(5, Math.floor((width - 40 - 2 * PAD + gapFor(width)) / (46 + gapFor(width))) - 1);

interface Item { id: string; el: HTMLElement; x: number; top: number; swell: Spring; press: Spring; rise: Spring; /** How far it still is from its place, after the others made room. */ slide: Spring; hopSince: number }
/** An icon under the finger, on its way into the dock, out of it, or to another place there. */
interface Grab { id: string; from: 'dock' | 'apps'; pointer: number; x: number; y: number; /** A mouse takes it at once, a finger after a moment. */ ready: boolean; hold: ReturnType<typeof setTimeout> | undefined; lifted: boolean; /** The place in the dock it would get. */ at: number | null; first: number }
/** The picture that follows the finger. */
interface Carried { id: string; el: HTMLElement; x: Spring; y: Spring; s: Spring; state: 'held' | 'lands' | 'goes'; /** When it was let go. */ since: number }
/** Two panels closer than this would melt into one. */
const NEAR = 12;
/** A widget. `el` is gone as soon as it was taken away, while its glass still sinks into the dock. */
interface Piece { id: string; el: HTMLElement | null; from: string; w: number; h: number; W: number; H: number; x: Spring; y: Spring; s: Spring; /** Whether there is room for it. */ there: boolean; born: number }

/** Moves everything on the desktop: React says what is there, this says where it is right now. Everything made of glass is drawn by `Glass`. */
export class Desktop {
  model: Model;
  private readonly root: HTMLElement; private readonly calls: Calls; private readonly glass: Glass; private readonly flat: HTMLElement[] = [];
  private parts = new Map<string, HTMLElement>();
  private items: Item[] = []; private known = new Map<string, Item>();
  private W = 0; private H = 0; private safe = { top: 0, bottom: 0 }; private base = 57; private dockWidth = 0;
  private light: Light; private hour: number; private painted = -Infinity; private wallpaper: string; private windowAt = '';
  private began = performance.now(); private last = this.began; private drawn = 0; private handle = 0; private stale = true;
  private pointer = { x: 0, y: 0 }; private tilt = { x: 0, y: 0 }; private tilting = false;
  private over: number | null = null; private tipOf: Item | null = null; private tipTop = 0; private tipText = ''; private menuItem: Item | null = null; private menuTile: HTMLElement | null = null;
  private pieces = new Map<string, Piece>(); private order: string[] | null = null; private grid: Grid | null = null; private gridBase = 0; private group = { width: 0, y: 0 };
  private held: { piece: Piece; id: number; x: number; y: number; dx: number; dy: number; lifted: boolean; sinks: boolean; finger: boolean; tested: number; hold: ReturnType<typeof setTimeout> | undefined } | null = null;
  private touch: { x: number; y: number; lastY: number; at: number; speed: number; dock: boolean; finger: boolean; moved: boolean; drag: 'apps' | 'control' | 'shut' | 'none' | null; hold: ReturnType<typeof setTimeout> | undefined } | null = null;
  private grab: Grab | null = null; private carried: Carried | null = null; private relaid = false;
  /** Phones and tablets show their clock on one colour, so the sky begins with it there. */
  private finger = matchMedia('(pointer: coarse)');
  private swallow = 0; private stop = new AbortController();
  private s = {
    camX: new Spring(0, 26, 10), camY: new Spring(0, 26, 10), dark: new Spring(0, 40, 13), swell: new Spring(0, 260, 30), tip: new Spring(0, 420, 32), tipX: new Spring(0, 520, 40), tipW: new Spring(80, 520, 40),
    menu: new Spring(0, 380, 28), control: new Spring(0, 260, 25), apps: new Spring(0, 210, 27), settings: new Spring(0, 200, 25), terminal: new Spring(0, 230, 27), files: new Spring(0, 230, 27), notes: new Spring(0, 230, 27), code: new Spring(0, 230, 27), computer: new Spring(0, 230, 27), docker: new Spring(0, 230, 27), leave: new Spring(0, 160, 24), drop: new Spring(0, 150, 19), spread: new Spring(0, 190, 17), size: new Spring(57, 260, 28),
    /** What is left of the old size of the dock and its icons after something came or went. */
    fit: new Spring(0, 300, 28), wide: new Spring(0, 300, 28),
  };

  constructor(root: HTMLElement, canvas: HTMLCanvasElement, model: Model, calls: Calls) {
    this.root = root; this.calls = calls; this.model = model; this.wallpaper = model.settings.wallpaper;
    this.glass = new Glass(canvas);
    this.hour = this.wanted() - (model.settings.motion ? 2.2 : 0);
    this.light = lightAt(this.hour, this.mood());
    this.s.dark.jump(this.darkGlass() ? 1 : 0); this.s.size.jump(ICON[model.settings.dock]!);
    this.sync(model); this.measure(); this.listen();
    this.handle = requestAnimationFrame(this.frame);
  }
  end() { cancelAnimationFrame(this.handle); this.stop.abort(); this.glass.end(); for (const pane of this.flat) pane.remove(); }

  /** Called after React has drawn, with what is open and chosen now. */
  sync(model: Model) {
    if (model.settings.wallpaper !== this.wallpaper) this.fade(model.settings.wallpaper);
    this.model = model; this.stale = true;
    Spring.calm = !model.settings.motion;
    this.parts = new Map([...this.root.querySelectorAll<HTMLElement>('[data-part]')].map((el) => [el.dataset.part!, el]));
    const before = this.items;
    this.items = [...this.root.querySelectorAll<HTMLElement>('[data-dock]')].map((el, i) => {
      const id = el.dataset.dock!;
      const item = this.known.get(id) ?? { id, el, x: this.W / 2, top: this.H, swell: new Spring(1, 420, 34), press: new Spring(1, 600, 26), rise: new Spring(model.settings.motion && this.carried?.id !== id ? 140 : 0, 130, 17), slide: new Spring(0, 300, 28), hopSince: 0 };
      item.el = el; el.style.setProperty('--n', String(i));
      if (model.starting.has(id)) item.hopSince ||= performance.now(); else item.hopSince = 0;
      this.known.set(id, item);
      return item;
    });
    if (before.map((i) => i.id).join('\0') !== this.items.map((i) => i.id).join('\0')) {
      this.relaid = before.length > 0;
      for (const item of before) if (!this.items.includes(item)) { this.known.delete(item.id); if (this.carried?.id !== item.id) this.vanish(item); }
    }
    if (this.tipOf && !this.items.includes(this.tipOf)) this.tipOf = null;
    this.collect();
    this.scrollable();
    this.s.control.to = model.open === 'control' ? 1 : 0; this.s.apps.to = model.open === 'apps' || model.overApps ? 1 : 0; this.s.settings.to = model.open === 'settings' || model.away ? 1 : 0; for (const win of WINDOWS) this.s[win].to = model.open === win && this.parts.has(win) ? 1 : 0; this.s.menu.to = model.open === 'menu' ? 1 : 0; this.s.leave.to = model.leaving ? 1 : 0;
    if (model.open === 'menu') { this.menuItem = model.overApps ? null : (this.items.find((i) => i.id === model.menuOf) ?? null); this.menuTile = model.overApps ? this.root.querySelector<HTMLElement>(`[data-tile="${CSS.escape(model.menuOf!)}"]`) : null; this.tipOf = null; this.s.swell.to = 0; }
    this.s.size.to = ICON[model.settings.dock]!;
    this.painted = -Infinity;
    if (model.settings.tilt) this.askTilt();
  }

  private mood = () => (WALLPAPERS.find((w) => w.id === this.wallpaper) ?? WALLPAPERS[0]!).mood;
  private wanted() { const fixed = HOURS[this.model.settings.light]; if (fixed !== undefined) return fixed; const d = new Date(); return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600; }
  private darkGlass() { const { theme } = this.model.settings; return theme === 'auto' ? this.light.dark : theme === 'dark'; }
  /** All apps can be swiped away, unless there are so many that a swipe has to scroll them. */
  private scrollable() { const apps = this.parts.get('apps'); if (apps) apps.style.touchAction = apps.scrollHeight > apps.clientHeight + 1 ? 'pan-y' : 'none'; }
  private measure = () => {
    // Not innerHeight: Safari on a phone can give another height there than the page has, while its bars come and go.
    this.W = this.root.clientWidth; this.H = this.root.clientHeight; this.stale = true;
    this.scrollable();
    this.gridBase = 0;
    const probe = getComputedStyle(this.parts.get('safe')!);
    this.safe = { top: parseFloat(probe.paddingTop) || 0, bottom: parseFloat(probe.paddingBottom) || 0 };
    this.settle(false);
  };

  // ---------- widgets
  private dockTop = () => this.H - Math.max(this.W < PHONE ? 20 : 12, this.safe.bottom) - 2 * PAD - 5 - this.base;
  private iconOf(piece: Piece) { const item = this.items.find((i) => i.id === piece.from) ?? this.items.at(-1); return { x: item?.x ?? this.middle(), y: this.dockTop() + PAD + this.base / 2 }; }
  /** Finds out which widgets are there now, and how large. New ones come out of the dock, and those taken away go back into it. */
  collect() {
    const els = new Map([...this.root.querySelectorAll<HTMLElement>('[data-widget]')].map((el) => [el.dataset.widget!, el]));
    const first = this.pieces.size === 0; let i = 0;
    for (const [id, el] of els) {
      const [w, h] = el.dataset.size!.split('x').map(Number) as [number, number]; const from = el.dataset.from!;
      const known = this.pieces.get(id);
      if (known?.el) { Object.assign(known, { el, w, h, from }); continue; }
      const piece: Piece = { id, el, from, w, h, W: 0, H: 0, x: new Spring(0, 210, 23), y: new Spring(0, 210, 23), s: new Spring(0, 260, 22), there: false, born: performance.now() + (first ? 80 * i++ : 0) };
      if (!first) { const at = this.iconOf(piece); piece.x.jump(at.x); piece.y.jump(at.y); }
      this.pieces.set(id, piece);
    }
    for (const piece of this.pieces.values()) if (!els.has(piece.id) && piece.el) { piece.el = null; if (this.held?.piece === piece) this.held = null; }
    if (!this.held) this.order = null;
    this.settle(!first, first);
  }
  private sized = () => { const all = [...this.root.querySelectorAll<HTMLElement>('[data-widget]')].flatMap((el) => this.pieces.get(el.dataset.widget!) ?? []); const { order } = this; return order ? order.flatMap((id) => all.find((p) => p.id === id) ?? []) : all; };
  /** Gives every widget its place between the clock and the dock. */
  private settle(slowly = true, first = false) {
    const clock = this.parts.get('clock');
    if (!clock || !this.pieces.size) return;
    const phone = this.W < PHONE; const all = this.sized();
    this.gridBase = this.base;
    const grid = (this.grid = gridFor(this.W, clock.offsetTop + clock.offsetHeight + (phone ? 12 : 24), this.H < 520 ? 0 : this.dockTop() - (phone ? 16 : 28), phone));
    const at = spots(all, grid, this.W);
    const places = [...at.values()]; const [left, right, top, bottom] = [Math.min(...places.map((p) => p.x - p.w / 2)), Math.max(...places.map((p) => p.x + p.w / 2)), Math.min(...places.map((p) => p.y - p.h / 2)), Math.max(...places.map((p) => p.y + p.h / 2))];
    this.group = places.length ? { width: right - left, y: (top + bottom) / 2 } : { width: 0, y: 0 };
    for (const piece of this.pieces.values()) {
      const p = piece.el ? at.get(piece.id) : undefined;
      piece.there = Boolean(p);
      if (!p) { const icon = this.iconOf(piece); piece.x.to = icon.x; piece.y.to = icon.y; continue; }
      if (piece.W !== p.w || piece.H !== p.h) { piece.W = p.w; piece.H = p.h; piece.el!.style.width = `${p.w}px`; piece.el!.style.height = `${p.h}px`; }
      if (this.held?.piece === piece && this.held.lifted) continue;
      if (slowly) { piece.x.to = p.x; piece.y.to = p.y; } else { piece.x.jump(p.x); piece.y.jump(p.y); }
      if (first && !Spring.calm) { piece.y.jump(p.y + 60); piece.y.to = p.y; }
    }
    this.stale = true;
    if (!this.held) setWithoutRoom(all.filter((p) => !p.there).map((p) => p.id));
  }
  private lift() {
    const { held } = this;
    if (!held || held.lifted) return;
    held.lifted = true; this.touch = null; this.leaveDock();
    if (held.piece.el) held.piece.el.dataset.held = '';
  }
  private carry(e: PointerEvent) {
    const held = this.held!; const { piece } = held;
    held.sinks = e.clientY > this.dockTop() - 14 && Math.abs(e.clientX - this.middle()) < this.dockWidth / 2 + 70;
    piece.x.to = e.clientX + held.dx * (held.sinks ? 0.2 : 1); piece.y.to = held.sinks ? this.dockTop() - 4 : e.clientY + held.dy;
    if (held.sinks || !this.grid || performance.now() - held.tested < 70) return;
    held.tested = performance.now();
    const all = this.sized(); const next = moved(all, piece.id, { x: piece.x.to, y: piece.y.to }, this.grid, this.W);
    if (next.join('\0') !== all.map((p) => p.id).join('\0')) { this.order = next; this.settle(); }
  }
  private drop(sinks: boolean) {
    const held = this.held!; const { piece } = held;
    this.held = null; clearTimeout(held.hold);
    if (!held.lifted) return;
    this.swallow = performance.now() + 500;
    if (piece.el) delete piece.el.dataset.held;
    const ids = this.sized().map((p) => p.id);
    this.order = sinks ? ids.filter((id) => id !== piece.id) : ids;
    this.settle();
    this.calls.arrange(this.order);
  }

  // ---------- changing the dock by hand
  /** Taken out by its menu: it shrinks where it was. */
  private vanish(item: Item) {
    if (Spring.calm || !this.parts.has('menu')) return;
    const copy = item.el.cloneNode(true) as HTMLElement; copy.removeAttribute('data-dock'); copy.inert = true;
    this.root.querySelector('.dock')?.append(copy);
    copy.animate([{ opacity: 1, transform: item.el.style.transform }, { opacity: 0, transform: `${item.el.style.transform} scale(0.3)` }], { duration: 220, easing: 'ease-in', fill: 'both' }).onfinish = () => copy.remove();
  }
  private pick() {
    const grab = this.grab!; const { from, id } = grab;
    const icon = this.root.querySelector<HTMLElement>(`[data-${from === 'dock' ? 'dock' : 'tile'}="${CSS.escape(id)}"] .icon`);
    if (!icon) { this.grab = null; return; }
    grab.lifted = true; grab.first = this.items.findIndex((i) => i.id === id);
    this.touch = null; this.leaveDock(); for (const item of this.items) item.press.to = 1;
    if (this.model.open === 'menu') this.calls.open(from === 'apps' ? 'apps' : null);
    this.carried?.el.remove();
    const box = icon.getBoundingClientRect(); const el = document.createElement('div');
    el.className = 'carried'; el.inert = true; el.append(icon.cloneNode(true)); this.root.append(el);
    this.carried = { id, el, x: new Spring(box.left + box.width / 2, 900, 52), y: new Spring(box.top + box.height / 2, 900, 52), s: new Spring(box.width / 100, 300, 24), state: 'held', since: 0 };
    this.root.dataset.carrying = '';
  }
  private bear(e: PointerEvent) {
    const grab = this.grab!; const carried = this.carried!;
    carried.x.to = e.clientX; carried.y.to = e.clientY - (e.pointerType === 'mouse' ? 0 : 26);
    const others = this.items.filter((i) => i.id !== grab.id).length; // with "All apps", which stays the last one
    let at: number | null = null;
    if (this.inDock(e.clientX, e.clientY) && others - 1 < this.model.room) {
      const step = this.base + gapFor(this.W); const start = this.middle() - (step * (others + 1) - gapFor(this.W)) / 2;
      at = clamp(Math.floor((e.clientX - start) / step), 0, others - 1);
    }
    if (at !== grab.at) { grab.at = at; this.relaid = true; }
  }
  private letGo(e: PointerEvent) {
    const grab = this.grab!; this.grab = null; clearTimeout(grab.hold);
    if (!grab.lifted) { if (grab.hold !== undefined && grab.ready) this.swallow = performance.now() + 350; return; } // the click after a long press
    this.swallow = performance.now() + 500; delete this.root.dataset.carrying;
    const { id, from } = grab; const done = e.type === 'pointerup';
    const at = done ? grab.at : from === 'dock' ? grab.first : null;
    Object.assign(this.carried!, { state: at === null ? 'goes' : 'lands', since: performance.now() }); this.relaid = true;
    if (from === 'dock' && at === grab.first) return;
    if (at !== null || (done && from === 'dock')) this.calls.dock(id, at);
    else if (done && this.inDock(e.clientX, e.clientY)) this.calls.dock(id, this.items.length); // says that it is full
  }
  /** Whose place in the dock is empty or taken by the gap, while its picture is carried. */
  private absent = () => (this.grab?.lifted && (this.grab.from === 'dock' || this.grab.at !== null) ? this.grab.id : null);
  private moveCarried(dt: number, base: number) {
    const c = this.carried;
    if (!c) return;
    const home = c.state === 'lands' ? this.items.find((i) => i.id === c.id) : undefined;
    if (home) { c.x.to = home.x - home.slide.x + home.slide.to; c.y.to = home.top + base / 2; }
    c.s.to = c.state === 'goes' ? 0 : ((c.state === 'held' ? 1.18 : 1) * Math.max(base, 46)) / 100;
    if (home) c.s.to = base / 100;
    for (const spring of [c.x, c.y, c.s]) spring.step(dt);
    c.el.style.transform = `translate3d(${c.x.x.toFixed(2)}px,${c.y.x.toFixed(2)}px,0) scale(${Math.max(0, c.s.x).toFixed(4)})`;
    const there = home ? Math.hypot(c.x.x - c.x.to, c.y.x - c.y.to) < 0.8 && Math.abs(c.s.x - c.s.to) < 0.01 : performance.now() - c.since > 300;
    if (c.state === 'goes' ? c.s.x < 0.03 : c.state === 'lands' && there) { c.el.remove(); this.carried = null; this.stale = true; }
  }

  /** The old background stays on top for a moment and fades. */
  private fade(next: string) {
    const from = this.glass.canvas;
    if (this.glass.works && this.model.settings.motion && this.drawn) {
      this.paintGlass(this.last);
      const copy = document.createElement('canvas');
      copy.width = from.width; copy.height = from.height; copy.className = 'fading';
      copy.getContext('2d')?.drawImage(from, 0, 0);
      from.after(copy);
      copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 700, easing: 'ease-out', fill: 'both' }).onfinish = () => copy.remove();
    }
    this.wallpaper = next;
  }

  // ---------- pointer, touch and tilt
  private inDock = (x: number, y: number) => !this.model.away && y > this.H - this.base - this.safe.bottom - 62 && Math.abs(x - this.middle()) < this.dockWidth / 2 + 20;
  private at = (x: number) => this.items.reduce((best, item) => (Math.abs(item.x - x) < Math.abs(best.x - x) ? item : best), this.items[0]!);
  /** The settings push the desktop to the left when there is room. */
  private middle = () => this.W / 2 - (this.W >= WIDE && !this.model.away ? 217 * clamp(this.s.settings.x, 0, 1) : 0);
  private listen() {
    const on = <K extends keyof WindowEventMap>(name: K, act: (e: WindowEventMap[K]) => void, options: AddEventListenerOptions = {}) => addEventListener(name, act, { ...options, signal: this.stop.signal });
    on('resize', this.measure);
    const box = new ResizeObserver(this.measure); box.observe(this.root); this.stop.signal.addEventListener('abort', () => box.disconnect());
    on('pointermove', (e) => this.move(e)); on('pointerdown', (e) => this.down(e)); on('pointerup', (e) => this.up(e)); on('pointercancel', (e) => this.up(e));
    on('click', (e) => { if (performance.now() < this.swallow && (e.target as Element).closest?.('[data-dock], [data-tile], [data-widget]')) { e.preventDefault(); e.stopPropagation(); } }, { capture: true });
    // Once an icon is held, the page under it must not scroll.
    document.addEventListener('touchmove', (e) => { if (this.grab?.ready && e.cancelable) e.preventDefault(); }, { passive: false, signal: this.stop.signal });
    on('contextmenu', (e) => { if ((e.target as Element).closest?.('[data-widget]')) e.preventDefault(); const tile = (e.target as Element).closest?.<HTMLElement>('[data-tile]'); if (tile) { e.preventDefault(); if (!this.grab?.lifted) this.calls.open('menu', tile.dataset.tile!, 'apps'); return; } if (this.grab?.lifted) { e.preventDefault(); return; } if (!this.inDock(e.clientX, e.clientY) || this.onWindow(e) || this.model.open === 'settings' && this.W < WIDE) return; const item = this.at(e.clientX); e.preventDefault(); if (item && item.id !== '@apps') this.calls.open('menu', item.id); });
    document.documentElement.addEventListener('mouseleave', () => { this.leaveDock(); this.pointer = { x: 0, y: 0 }; }, { signal: this.stop.signal });
    this.root.addEventListener('focusin', (e) => { const el = (e.target as Element).closest<HTMLElement>('[data-dock]'); this.tipOf = el?.matches(':focus-visible') ? (this.items.find((i) => i.el === el) ?? null) : null; }, { signal: this.stop.signal });
    this.root.addEventListener('focusout', () => { this.tipOf = null; }, { signal: this.stop.signal });
    if (matchMedia('(hover: none)').matches && !('requestPermission' in (window.DeviceOrientationEvent ?? {}))) this.followTilt();
  }
  /** A window reaches down to the dock. */
  private onWindow = (e: MouseEvent) => isWindow(this.model.open) && !!(e.target as Element).closest?.(`[data-part="${this.model.open}"]`);
  private leaveDock() { this.s.swell.to = 0; this.tipOf = null; }
  private move(e: PointerEvent) {
    const { W, H, model } = this;
    this.pointer = { x: clamp((e.clientX / W - 0.5) * 2, -1, 1), y: clamp((e.clientY / H - 0.5) * 2, -1, 1) };
    const { grab } = this;
    if (grab && e.pointerId === grab.pointer) {
      if (!grab.lifted && Math.hypot(e.clientX - grab.x, e.clientY - grab.y) > 8) { if (grab.ready) this.pick(); else { clearTimeout(grab.hold); this.grab = null; } }
      if (this.grab?.lifted) { this.bear(e); return; }
      if (this.grab?.ready && this.model.open === 'menu') return;
    }
    const { held } = this;
    if (held && e.pointerId === held.id) {
      // A mouse takes a widget at once. A finger holds it for a moment, because it also swipes over the desktop.
      if (!held.lifted && Math.hypot(e.clientX - held.x, e.clientY - held.y) > 7) { if (held.finger) { clearTimeout(held.hold); this.held = null; } else this.lift(); }
      if (this.held?.lifted) { this.carry(e); return; }
    }
    const { touch: t } = this;
    if (e.pointerType === 'mouse' || t?.dock) {
      if (this.inDock(e.clientX, e.clientY) && model.open !== 'menu' && !this.onWindow(e) && !(model.open === 'settings' && W < WIDE)) { this.s.swell.to = 1; this.over = e.clientX; this.tipOf = this.at(e.clientX); } else this.leaveDock();
    }
    if (!t) return;
    const [dx, dy] = [e.clientX - t.x, e.clientY - t.y];
    if (!t.moved && Math.hypot(dx, dy) > 9) { clearTimeout(t.hold); t.moved = true; }
    if (!t.finger) return;
    if (t.dock && dy < -50 && Math.abs(dy) > Math.abs(dx)) { t.dock = false; this.leaveDock(); t.drag = 'apps'; }
    if (!t.dock && !t.drag && t.moved) t.drag = Math.abs(dy) < Math.abs(dx) || model.away ? 'none' : model.open === 'apps' ? 'shut' : model.open ? 'none' : dy < 0 ? 'apps' : 'control';
    const done = clamp(Math.abs(dy) / (H * 0.32), 0, 1.05);
    if (t.drag === 'apps') this.s.apps.jump(dy < 0 ? done : 0);
    if (t.drag === 'control') this.s.control.jump(dy > 0 ? done : 0);
    if (t.drag === 'shut') this.s.apps.jump(dy > 0 ? 1 - done : 1);
    t.speed = 0.6 * t.speed + (0.4 * (e.clientY - t.lastY)) / Math.max(1, e.timeStamp - t.at); t.lastY = e.clientY; t.at = e.timeStamp;
  }
  private down(e: PointerEvent) {
    const on = e.target as Element;
    if (this.model.settings.tilt) this.askTilt();
    if (e.button || !e.isPrimary || this.model.leaving || on.closest('dialog, [data-still]')) return;
    const dock = this.inDock(e.clientX, e.clientY) && !on.closest('[data-panel]');
    if (this.model.open && this.model.open !== 'apps' && !isWindow(this.model.open) && !on.closest(this.model.overApps ? '[data-part="menu"]' : '[data-panel], [data-part="toggle"]') && !(dock && this.model.open === 'settings')) { this.calls.open(this.model.overApps ? 'apps' : null); this.swallow = performance.now() + 500; return; }
    if (on.closest('[data-panel]') && this.model.open !== 'apps') return;
    const finger = e.pointerType !== 'mouse';
    const name = dock || this.model.open ? undefined : on.closest<HTMLElement>('[data-widget]')?.dataset.widget; const piece = name === undefined ? undefined : this.pieces.get(name);
    if (piece) this.held = { piece, id: e.pointerId, x: e.clientX, y: e.clientY, dx: piece.x.x - e.clientX, dy: piece.y.x - e.clientY, lifted: false, sinks: false, finger, tested: 0, hold: finger ? setTimeout(() => this.lift(), 340) : undefined };
    this.touch = { x: e.clientX, y: e.clientY, lastY: e.clientY, at: e.timeStamp, speed: 0, dock, finger, moved: false, drag: null, hold: undefined };
    const tile = dock || this.model.open !== 'apps' ? undefined : on.closest<HTMLElement>('[data-tile]')?.dataset.tile;
    if (tile) this.take(tile, 'apps', e);
    if (!dock) return;
    const item = this.at(e.clientX);
    if (item.id !== '@apps') this.take(item.id, 'dock', e);
    this.over = e.clientX; item.press.to = 0.88;
    if (finger) { this.s.swell.to = 1; this.tipOf = item; }
  }
  /** A finger that stays opens the menu. One that then moves takes the icon along. */
  private take(id: string, from: 'dock' | 'apps', e: PointerEvent) {
    const finger = e.pointerType !== 'mouse';
    const grab: Grab = (this.grab = { id, from, pointer: e.pointerId, x: e.clientX, y: e.clientY, ready: !finger, lifted: false, at: null, first: 0, hold: undefined });
    if (finger) grab.hold = setTimeout(() => { if (this.grab !== grab) return; grab.ready = true; this.touch = null; for (const item of this.items) item.press.to = 1; this.leaveDock(); this.calls.open('menu', id, from); }, 460);
  }
  private up(e: PointerEvent) {
    for (const item of this.items) item.press.to = 1;
    if (this.grab && e.pointerId === this.grab.pointer) this.letGo(e);
    if (this.held && e.pointerId === this.held.id) this.drop(this.held.sinks && e.type === 'pointerup');
    const t = this.touch;
    if (!t) return;
    this.touch = null; clearTimeout(t.hold);
    const { open } = this.model;
    if (t.dock) {
      if (t.finger) this.leaveDock();
      if (e.type === 'pointerup' && !e.metaKey && !e.ctrlKey && !e.shiftKey && this.inDock(e.clientX, e.clientY)) { this.swallow = performance.now() + 500; this.calls.choose(this.at(e.clientX).id); }
    } else if (t.drag === 'apps' || t.drag === 'control') {
      const spring = this.s[t.drag]; const yes = spring.x > 0.4 || Math.abs(t.speed) > 0.5;
      spring.to = yes ? 1 : 0; this.calls.open(yes ? t.drag : null);
    } else if (t.drag === 'shut') { if (this.s.apps.x < 0.65 || t.speed > 0.5) { this.s.apps.to = 0; this.calls.open(null); } else this.s.apps.to = 1;
    } else if (!t.moved && open === 'apps' && !(e.target as Element).closest('a, button')) this.calls.open(null);
  }
  private followTilt() {
    if (this.tilting) return;
    this.tilting = true;
    let rest: { g: number; b: number } | null = null;
    addEventListener('deviceorientation', (e) => {
      if (e.gamma === null || e.beta === null) return;
      rest ??= { g: e.gamma, b: e.beta };
      // However the phone is held for a while becomes the middle.
      rest.g += (e.gamma - rest.g) * 0.004; rest.b += (e.beta - rest.b) * 0.004;
      this.tilt = { x: clamp((e.gamma - rest.g) / 20, -1.2, 1.2), y: clamp((e.beta - rest.b) / 20, -1.2, 1.2) };
    }, { signal: this.stop.signal });
  }
  private asked = false;
  /** iPhones ask the person first, and only after a touch. */
  private askTilt() {
    const ask = (window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> } | undefined)?.requestPermission;
    if (!ask || this.asked || this.tilting) return;
    ask.call(window.DeviceOrientationEvent).then((answer) => { this.asked = true; if (answer === 'granted') this.followTilt(); }, () => { /* not after a touch: asks again at the next one */ });
  }

  // ---------- one frame
  private panes: Pane[] = [];
  private frame = (now: number) => {
    this.handle = requestAnimationFrame(this.frame);
    const dt = Math.min(0.033, (now - this.last) / 1000);
    this.last = now;
    const { s, W, H, model } = this; const { settings } = model; const calm = !settings.motion; const phone = W < PHONE; const age = (now - this.began) / 1000;
    // light
    const ahead = ((this.wanted() - this.hour + 36) % 24) - 12;
    const turning = Math.abs(ahead) > 0.01;
    this.hour += calm || !turning ? ahead : ahead * (1 - Math.exp(-dt * 3));
    if (turning || now - this.painted > 2000) { this.painted = now; this.paint(); }
    s.dark.to = this.darkGlass() ? 1 : 0;
    s.camX.to = calm ? 0 : clamp(this.pointer.x + this.tilt.x, -1.3, 1.3); s.camY.to = calm ? 0 : clamp(this.pointer.y + this.tilt.y, -1.3, 1.3);
    for (const spring of Object.values(s)) spring.step(dt);
    const [cx, cy] = [s.camX.x, s.camY.x]; const middle = this.middle();
    const put = (el: HTMLElement, transform: string, seen: number) => { el.style.transform = transform; el.style.opacity = seen.toFixed(3); el.style.visibility = seen < 0.02 ? 'hidden' : ''; };
    // Glass whose colour goes against the light behind it has to be thicker, or nothing on it can be read.
    const against = Math.abs(s.dark.x - this.light.night);
    const tint = (t: number) => Math.min(0.9, t + 0.32 * against);
    const panes: Pane[] = Array.from({ length: 5 }, () => ({ x: 0, y: 0, w: 0, h: 0, round: 0, tint: 0 }));
    const aside = clamp(s.settings.x, 0, 1);
    /** The menu over "All apps": what lies under it steps back, so that it can be read. */
    let menuBox: { x: number; y: number; r: number; b: number; k: number } | null = null;

    if (this.items.length) {
      const absent = this.absent(); const items = absent ? this.items.filter((i) => i.id !== absent) : this.items; const hole = this.grab?.lifted ? this.grab.at : null;
      const gap = gapFor(W); const n = items.length + (hole === null ? 0 : 1); const room = W >= WIDE ? W - 434 * aside : W;
      const should = Math.max(30, Math.min(phone ? Math.min(62, s.size.x + 4) : s.size.x, (room - 40 - 2 * PAD - gap * (n - 1)) / n));
      if (this.relaid) s.fit.jump(this.base - should);
      s.fit.to = 0; const base = (this.base = should + s.fit.x);
      const away = Math.max(W < WIDE ? aside : 0, fills() ? clamp(Math.max(...WINDOWS.map((win) => s[win].x)), 0, 1) : 0) * (base + 60);
      let at = middle - (n * base + (n - 1) * gap) / 2; const reach = base * 2.7; const most = settings.swell ? (phone ? 0.42 : 0.6) : 0;
      for (const [i, item] of items.entries()) { if (i === hole) at += base + gap; const q = this.over === null ? 9 : Math.abs(this.over - at - base / 2) / reach; at += base + gap; item.swell.to = 1 + most * s.swell.to * (q < 1 ? Math.cos((q * Math.PI) / 2) ** 2 : 0); item.swell.step(dt); item.press.step(dt); }
      const width = items.reduce((sum, i) => sum + base * i.swell.x, hole === null ? 0 : base) + gap * (n - 1); let x = middle - width / 2;
      if (this.relaid) s.wide.jump(this.dockWidth - width);
      s.wide.to = 0; const drawn = (this.dockWidth = width + s.wide.x); const bottom = H - Math.max(phone ? 20 : 12, this.safe.bottom) - PAD - 5;
      items.forEach((item, i) => {
        if (i === hole) x += base + gap;
        item.rise.to = age > 0.25 + i * 0.05 ? 0 : item.rise.to; item.rise.step(dt);
        const w = base * item.swell.x; const place = x + w / 2; x += w + gap;
        if (this.relaid) item.slide.jump(item.x && item.el.style.transform ? item.x - place : 0);
        item.slide.to = 0; item.slide.step(dt); item.x = place + item.slide.x;
        const p = item.hopSince && !calm ? ((now - item.hopSince) / 640) % 1 : 0; const hop = -4 * p * (1 - p) * 30;
        item.top = bottom - w + hop;
        item.el.style.transform = `translate3d(${item.x.toFixed(2)}px,${(bottom + hop + item.rise.x + away).toFixed(2)}px,0) scale(${((item.swell.x * item.press.x * base) / 100).toFixed(4)})`;
      });
      this.relaid = false;
      this.moveCarried(dt, base);
      for (const item of this.items) item.el.style.opacity = item.id === absent || (this.carried?.state === 'lands' && this.carried.id === item.id) ? '0' : '';
      panes[0] = { x: middle - drawn / 2 - PAD, y: bottom - base - PAD + this.items.at(-1)!.rise.x + away, w: drawn + 2 * PAD, h: base + 2 * PAD + 5, round: Math.min(30, base * 0.24 + PAD + 3), tint: lerp(0.13, 0.22, s.dark.x) + 0.12 * against * s.dark.x };

      const tip = this.parts.get('tip'); const out = this.grab?.lifted && this.grab.from === 'dock' && this.grab.at === null && this.carried ? { name: 'Remove', x: this.carried.x.x, top: this.carried.y.x - base * 0.6 } : null;
      const shown = out ?? (this.tipOf && !this.touch?.drag && model.open !== 'apps' && !isWindow(model.open) && !this.grab?.lifted ? { name: this.tipOf.el.dataset.name ?? '', x: this.tipOf.x, top: this.tipOf.top } : null);
      s.tip.to = shown ? 1 : 0;
      if (tip) {
        if (shown) { const { name } = shown; if (name !== this.tipText) { this.tipText = tip.textContent = name; s.tipW.to = tip.offsetWidth; } if (s.tip.x < 0.05) { s.tipX.jump(shown.x); s.tipW.jump(tip.offsetWidth); } s.tipX.to = shown.x; this.tipTop = shown.top; }
        const k = clamp(s.tip.x, 0, 1.2); const c = clamp(s.tipX.x, s.tipW.x / 2 + 8, W - s.tipW.x / 2 - 8); const y = this.tipTop - 14 - 34 * k + (1 - k) * 26; const w = s.tipW.x * (0.35 + 0.65 * k);
        if (k > 0.04) panes[1] = { x: c - w / 2, y, w, h: 34 * k, round: 17, tint: tint(0.55) };
        put(tip, `translate3d(calc(${c.toFixed(1)}px - 50%),${y.toFixed(1)}px,0)`, clamp(k * 1.6 - 0.6, 0, 1));
      }
      const menu = this.parts.get('menu');
      if (menu && this.menuTile) {
        // Beside its icon: above it, or below when there is no room.
        const k = clamp(s.menu.x, 0, 1.12); const icon = this.menuTile.querySelector('.icon')!.getBoundingClientRect(); const [w0, h0] = [menu.offsetWidth, menu.offsetHeight];
        const own = icon.left + icon.width / 2; const c = clamp(own, w0 / 2 + 10, W - w0 / 2 - 10); const above = icon.top - h0 - 14 > this.safe.top + 46; const [w, h] = [w0 * (0.3 + 0.7 * k), h0 * k]; const y = above ? icon.top - 14 - h : this.menuTile.getBoundingClientRect().bottom + 8;
        if (k > 0.04) panes[2] = { x: lerp(own, c, k) - w / 2, y, w, h, round: 24, tint: tint(0.55) };
        put(menu, `translate3d(calc(${c.toFixed(1)}px - 50%),${y.toFixed(1)}px,0) scale(${(0.8 + 0.2 * k).toFixed(3)})`, clamp(k * 2 - 1, 0, 1));
        menuBox = { x: c - w0 / 2, y: above ? icon.top - 14 - h0 : y, r: c + w0 / 2, b: above ? icon.top - 14 : y + h0, k: clamp(k, 0, 1) };
      } else if (menu && this.menuItem) {
        const k = clamp(s.menu.x, 0, 1.12); const [w0, h0] = [menu.offsetWidth, menu.offsetHeight]; const c = clamp(this.menuItem.x, w0 / 2 + 10, W - w0 / 2 - 10); const [w, h] = [w0 * (0.3 + 0.7 * k), h0 * k]; const y = bottom - base - PAD - 18 - h + (1 - k) * 44;
        if (k > 0.04) panes[2] = { x: lerp(this.menuItem.x, c, k) - w / 2, y, w, h, round: 24, tint: tint(0.55) };
        put(menu, `translate3d(calc(${c.toFixed(1)}px - 50%),${y.toFixed(1)}px,0) scale(${(0.8 + 0.2 * k).toFixed(3)})`, clamp(k * 2 - 1, 0, 1));
      }
    }
    const control = this.parts.get('control'); const toggle = this.parts.get('toggle'); let covered = 0;
    if (control && toggle) {
      // It ends above the dock, unless the screen is too low for that.
      const room = `${Math.floor((H < 520 ? H - 10 : this.dockTop() - 14) - 48 - this.safe.top)}px`;
      if (control.style.maxHeight !== room) control.style.maxHeight = room;
      const k = clamp(s.control.x, 0, 1.12); const b = toggle.getBoundingClientRect(); const [w1, h1] = [control.offsetWidth, control.offsetHeight]; const [x1, y1] = [W - w1 - 10, 48 + this.safe.top];
      if (k > 0.01) panes[3] = { x: lerp(b.left, x1, k), y: lerp(b.top, y1, k), w: lerp(b.width, w1, k), h: lerp(b.height, h1, k), round: lerp(18, 32, clamp(k, 0, 1)), tint: tint(0.64) * clamp(k * 8, 0, 1) };
      put(control, `translate3d(${x1}px,${lerp(b.top, y1, k).toFixed(1)}px,0) scale(${(0.9 + 0.1 * k).toFixed(3)})`, clamp(k * 2.2 - 1.2, 0, 1));
      const clock = this.parts.get('digits');
      if (clock && x1 < middle + clock.offsetWidth / 2 + 12) covered = clamp(k, 0, 1);
    }
    const notice = this.parts.get('notice');
    if (notice && toggle) {
      // A drop falls out of the button for the control centre, and then becomes as wide as its words. It leaves in the same way.
      s.spread.to = model.telling && (calm || s.drop.x > 0.4) ? 1 : 0; s.drop.to = model.telling || s.spread.x > 0.4 ? 1 : 0;
      const b = toggle.getBoundingClientRect(); const [w1, h1] = [notice.offsetWidth, notice.offsetHeight]; const [x1, y1] = [W < PHONE ? (W - w1) / 2 : W - w1 - 16, 54 + this.safe.top];
      const fall = clamp(s.drop.x, 0, 1.1); const wide = clamp(s.spread.x, 0, W < PHONE ? 1.015 : 1.08); // a phone has no room to swing beyond it
      const [w, h] = [lerp(26, w1, wide), lerp(26, h1, clamp(s.spread.x * 1.3, 0, 1.03))]; const [mx, my] = [lerp(b.left + b.width / 2, x1 + w1 / 2, lerp(fall * 0.12, 1, wide)), lerp(b.top + b.height / 2, y1 + h1 / 2, fall)];
      if (fall > 0.02 && !notice.dataset.over) {
        panes.push({ x: mx - w / 2, y: my - h / 2, w, h, round: Math.min(26, h / 2), tint: tint(0.6) * clamp(fall * 3, 0, 1) });
        const drips = clamp(fall * (1.6 - wide), 0, 1);
        if (drips > 0.02) panes.push({ x: b.left + 5, y: b.top + 3, w: b.width - 10, h: b.height - 6, round: 16, tint: 0.3 * drips });
      }
      put(notice, `translate3d(${(mx - w1 / 2).toFixed(1)}px,${(my - h1 / 2).toFixed(1)}px,0) scale(${(0.8 + 0.2 * clamp(wide, 0, 1)).toFixed(3)})`, clamp(wide * 5 - 4, 0, 1));
      const clock = this.parts.get('digits');
      if (clock && x1 < middle + clock.offsetWidth / 2 + 12) covered = Math.max(covered, clamp(s.spread.x, 0, 1));
    }
    const calmness = clamp(s.apps.x, 0, 1);
    const sheet = this.parts.get('settings');
    if (sheet) {
      const k = clamp(s.settings.x, 0, 1.08); const wide = W >= WIDE; const w = sheet.offsetWidth, h = sheet.offsetHeight; const [x, y] = wide ? [W - w - 12 + (1 - k) * (w + 40), 50 + this.safe.top] : [(W - w) / 2, H - h - 8 + (1 - k) * (h + 40)];
      if (k > 0.005) panes[4] = { x, y, w, h, round: 34, tint: tint(0.6) };
      put(sheet, `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`, k > 0.01 ? 1 : 0);
    }
    for (const win of WINDOWS) {
      const el = this.parts.get(win); const spring = s[win];
      if (!el) continue;
      // It grows out of its icon in the dock, and goes back there.
      const k = clamp(spring.x, 0, 1.03); const [x, y, w, h] = [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight];
      const icon = this.items.find((i) => i.id === `@${win}`); const [fx, fy] = [icon?.x ?? middle, icon ? icon.top + this.base / 2 : H];
      const size = lerp(0.08, 1, k); const [mx, my] = [lerp(fx, x + w / 2, k), lerp(fy, y + h / 2, k)];
      const resting = !spring.moving && k > 0.99;
      put(el, resting ? 'none' : `translate3d(${(mx - x - w / 2).toFixed(1)}px,${(my - y - h / 2).toFixed(1)}px,0) scale(${size.toFixed(4)})`, clamp(k * 3 - 0.3, 0, 1));
      if (k > 0.02 && !fills() && spring.x > s.settings.x && spring.to >= Math.max(...WINDOWS.map((other) => s[other].to))) panes[4] = { x: mx - (w * size) / 2, y: my - (h * size) / 2, w: w * size, h: h * size, round: 24 * size, tint: 0.3 * clamp(k * 3, 0, 1) };
      const now4 = `${win} ${x} ${y} ${w} ${h}`;
      if (k > 0.02 && now4 !== this.windowAt) { this.windowAt = now4; this.stale = true; }
      covered = Math.max(covered, clamp(k * 1.4, 0, 1));
    }
    const card = this.parts.get('card');
    if (card) {
      const k = clamp(s.settings.x, 0, 1.08); const [w, h] = [card.offsetWidth, card.offsetHeight]; const [x, y] = [(W - w) / 2 + cx * 5, (H - h) / 2 + (1 - k) * 40 + cy * 4];
      panes[4] = { x: x + (w * (1 - k)) / 6, y, w: w * (1 - (1 - k) / 3), h: h * Math.min(1, k + 0.001), round: 36, tint: tint(0.5) };
      put(card, `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`, clamp(k * 2 - 1, 0, 1));
    }
    const apps = this.parts.get('apps');
    if (apps) {
      const k = clamp(s.apps.x, 0, 1.08);
      put(apps, '', clamp(k * 1.5 - 0.35, 0, 1));
      if (k > 0.01) [...apps.querySelectorAll<HTMLElement>('[data-tile]')].forEach((tile, i) => { const q = clamp(k * 1.25 - Math.min(i, 10) * 0.03, 0, 1.08); if (menuBox) { const r = tile.getBoundingClientRect(); const { x, y, r: right, b, k: seen } = menuBox; tile.style.opacity = tile === this.menuTile ? '' : (1 - seen * (r.left < right && r.right > x && r.top < b && r.bottom > y ? 1 : 0.55)).toFixed(3); } else tile.style.opacity = ''; tile.style.transform = `translate3d(${(cx * 5).toFixed(1)}px,${((1 - q) * 90 + cy * 4).toFixed(1)}px,0) scale(${(0.7 + 0.3 * q).toFixed(3)})`; });
    }
    this.placeWidgets(now, dt, panes, tint(0.6), middle, aside);
    const clock = this.parts.get('clock'); const enter = calm ? 0 : Math.exp(-age * 3.2);
    if (clock) put(clock, `translate3d(${(cx * 9 + middle - W / 2).toFixed(2)}px,${(cy * 6 - calmness * 60 - enter * 26).toFixed(2)}px,0) scale(${(1 - calmness * 0.12 - covered * 0.05 + enter * 0.05).toFixed(4)})`, clamp((1 - calmness * 1.4) * (1 - covered * 1.3) * (1 - enter), 0, 1));

    // The background moves slowly: while nothing else does, half the frames are enough, and none when it stands still.
    const moving = turning || Object.values(s).some((x) => x.moving) || [...this.pieces.values()].some((p) => p.x.moving || p.y.moving || p.s.moving) || this.carried !== null || this.items.some((i) => i.slide.moving || i.swell.moving || i.rise.moving || i.press.moving);
    if (!moving && !this.stale && (calm || now - this.drawn < 30)) return;
    if (model.leaving && s.leave.x > 0.97) return;
    this.stale = false; this.panes = panes;
    this.paintGlass(now);
  };
  private placeWidgets(now: number, dt: number, panes: Pane[], tint: number, middle: number, aside: number) {
    if (!this.pieces.size) return;
    const { s, W, H } = this;
    if (Math.abs(this.gridBase - this.base) > 0.5) this.settle();
    // What opens over them makes them step back, so that no two texts lie on top of each other.
    const covers = ([['control', s.control.x], ['notice', s.spread.x], ['menu', s.menu.x], ...(W < WIDE ? [['settings', s.settings.x] as const] : [])] as const).flatMap(([part, k]) => {
      const el = this.parts.get(part);
      if (!el || k < 0.01) return [];
      const [w, h] = [el.offsetWidth, el.offsetHeight]; const x = part === 'control' ? W - w - 10 : part === 'notice' ? (W < PHONE ? (W - w) / 2 : W - w - 16) : part === 'menu' ? clamp((this.menuItem?.x ?? 0) - w / 2, 10, W - w - 10) : (W - w) / 2; const y = part === 'control' ? 48 + this.safe.top : part === 'notice' ? 54 + this.safe.top : part === 'menu' ? this.dockTop() - 18 - h : H - h - 8;
      return [{ x: x - NEAR, y: y - NEAR, r: x + w + NEAR, b: y + h + NEAR, k: clamp(k, 0, 1) }];
    });
    if (this.grab?.lifted && this.carried && s.tip.x > 0.01) covers.push({ x: this.carried.x.x - 60, y: this.carried.y.x - this.base * 0.6 - 60, r: this.carried.x.x + 60, b: this.carried.y.x + this.base * 0.6, k: clamp(s.tip.x, 0, 1) }); // so that "Remove" can be read
    const shut = clamp(1 - 1.4 * Math.max(s.apps.x, s.leave.x, ...WINDOWS.map((win) => s[win].x)), 0, 1);
    const fit = this.group.width ? lerp(1, Math.min(1, (W - 434 - 40) / this.group.width), W >= WIDE ? aside : 0) : 1;
    for (const p of this.pieces.values()) {
      const held = this.held?.piece === p && this.held.lifted ? this.held : null;
      p.s.to = !p.there || now < p.born ? 0 : held ? (held.sinks ? 0.36 : 1.045) : 1;
      for (const spring of [p.x, p.y, p.s]) spring.step(dt);
      const hides = held ? 0 : Math.max(0, ...covers.map((c) => (p.x.x - p.W / 2 < c.r && p.x.x + p.W / 2 > c.x && p.y.x - p.H / 2 < c.b && p.y.x + p.H / 2 > c.y ? c.k : 0)));
      const size = Math.max(0, p.s.x) * (1 - hides) * fit; const deep = held ? 1.6 : 1;
      const [x, y] = [middle + (p.x.x - W / 2) * fit + s.camX.x * 5 * deep, this.group.y + (p.y.x - this.group.y) * fit + s.camY.x * 4 * deep];
      const [w, h] = [p.W * size * lerp(0.9, 1, shut), p.H * size * lerp(0.9, 1, shut)];
      if (size > 0.06 && shut > 0.02) panes.push({ x: x - w / 2, y: y - h / 2, w, h, round: 30 * size, tint: tint * shut });
      if (!p.el) { if (p.s.x < 0.04) this.pieces.delete(p.id); continue; }
      const seen = clamp((size / fit) * 2.4 - 1.2, 0, 1) * clamp(shut * 2 - 1, 0, 1);
      p.el.style.transform = `translate3d(${(x - p.W / 2).toFixed(2)}px,${(y - p.H / 2).toFixed(2)}px,0) scale(${(size * lerp(0.9, 1, shut)).toFixed(4)})`; p.el.style.opacity = seen.toFixed(3); p.el.style.visibility = seen < 0.02 ? 'hidden' : '';
    }
  }
  private paint() {
    this.light = lightAt(this.hour, this.mood());
    const root = document.documentElement;
    for (const [name, value] of Object.entries(this.light.colors)) root.style.setProperty(name, value);
    root.dataset.theme = this.darkGlass() ? 'dark' : 'light';
    this.paintEdge();
    this.stale = true;
  }
  /** The colour behind the clock of a phone. It changes at once to where the page is going. */
  private paintEdge() {
    if (this.model.leaving) return; // main.tsx gave it the colour of the app that opens
    const full = fills() && isWindow(this.model.open) && this.parts.has(this.model.open);
    // The colours of .window and .files in styles.css
    const color = full ? (this.model.open !== 'terminal' && !this.darkGlass() ? '#fbf6f4' : '#160e20') : edgeOf(this.light.colors['--top']!, this.glass.works ? DIMMED * this.s.apps.to : 0);
    document.documentElement.style.setProperty('--edge', color);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  }
  private paintGlass(now: number) {
    this.drawn = now;
    if (this.glass.works) this.glass.draw(this.wallpaper, { width: this.W, height: this.H, time: this.model.settings.motion ? now / 1000 : 0, camera: { x: this.s.camX.x, y: this.s.camY.x }, light: this.light, calm: clamp(this.s.apps.x, 0, 1), fade: this.finger.matches ? 84 : 0, dark: this.s.dark.x, panes: this.panes });
    if (!this.glass.works) this.plain();
  }
  /** Without WebGL: the glass of the browser itself, on a plain sky. */
  private plain() {
    document.documentElement.dataset.plain = '';
    while (this.flat.length < this.panes.length) { const el = document.createElement('div'); el.className = 'pane'; this.glass.canvas.after(el); this.flat.push(el); }
    this.flat.slice(this.panes.length).forEach((el) => { el.hidden = true; });
    this.panes.forEach((p, i) => { const el = this.flat[i]!; el.hidden = p.w < 2 || p.h < 2; el.style.cssText = `transform:translate(${p.x}px,${p.y}px);width:${p.w}px;height:${p.h}px;border-radius:${p.round}px;--tint:${Math.round(p.tint * 100)}%`; });
  }
}
