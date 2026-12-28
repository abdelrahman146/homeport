import { DIMMED, Glass, type Pane } from './glass.ts';
import { Spring, clamp, lerp } from './motion.ts';
import { edgeOf, type Light, lightAt } from './scene.ts';
import { HOURS, type Settings } from './settings.ts';
import { WALLPAPERS } from './wallpapers.ts';
import { fills } from './window.ts';

/** What opens as a window. One at a time. */
const WINDOWS = ['terminal', 'files', 'notes', 'code', 'computer'] as const;
export type Win = (typeof WINDOWS)[number];
export const isWindow = (open: unknown): open is Win => WINDOWS.includes(open as Win);
export type Open = 'control' | 'apps' | 'settings' | Win | 'menu' | null;
export interface Model { open: Open; /** Whose menu is open. */ menuOf: string | null; settings: Settings; /** Dock items that hop because their app is starting. */ starting: Set<string>; /** The page of an app that does not answer. */ away: boolean; /** An app is about to fill the screen. */ leaving: boolean }
export interface Calls { open(what: Open, menuOf?: string): void; choose(id: string): void }

const PHONE = 620;
/** Wide enough to put the settings beside the clock and the dock. */
const WIDE = 940;
const ICON: Record<string, number> = { small: 46, medium: 57, large: 70 };
const PAD = 11;
const gapFor = (width: number) => (width < PHONE ? 12 : 10);
/** How many icons fit into the dock before they get too small to touch. */
export const dockRoom = (width: number) => Math.max(2, Math.floor((width - 40 - 2 * PAD + gapFor(width)) / (46 + gapFor(width))));

interface Item { id: string; el: HTMLElement; x: number; top: number; swell: Spring; press: Spring; rise: Spring; hopSince: number }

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
  private over: number | null = null; private tipOf: Item | null = null; private tipTop = 0; private tipText = ''; private menuItem: Item | null = null;
  private touch: { x: number; y: number; lastY: number; at: number; speed: number; dock: boolean; finger: boolean; moved: boolean; drag: 'apps' | 'control' | 'shut' | 'none' | null; hold: ReturnType<typeof setTimeout> | undefined } | null = null;
  /** Phones and tablets show their clock on one colour, so the sky begins with it there. */
  private finger = matchMedia('(pointer: coarse)');
  private swallow = 0; private stop = new AbortController();
  private s = {
    camX: new Spring(0, 26, 10), camY: new Spring(0, 26, 10), dark: new Spring(0, 40, 13), swell: new Spring(0, 260, 30), tip: new Spring(0, 420, 32), tipX: new Spring(0, 520, 40), tipW: new Spring(80, 520, 40),
    menu: new Spring(0, 380, 28), control: new Spring(0, 260, 25), apps: new Spring(0, 210, 27), settings: new Spring(0, 200, 25), terminal: new Spring(0, 230, 27), files: new Spring(0, 230, 27), notes: new Spring(0, 230, 27), code: new Spring(0, 230, 27), computer: new Spring(0, 230, 27), leave: new Spring(0, 160, 24), size: new Spring(57, 260, 28),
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
    this.items = [...this.root.querySelectorAll<HTMLElement>('[data-dock]')].map((el, i) => {
      const id = el.dataset.dock!;
      const item = this.known.get(id) ?? { id, el, x: this.W / 2, top: this.H, swell: new Spring(1, 420, 34), press: new Spring(1, 600, 26), rise: new Spring(model.settings.motion ? 140 : 0, 130, 17), hopSince: 0 };
      item.el = el; el.style.setProperty('--n', String(i));
      if (model.starting.has(id)) item.hopSince ||= performance.now(); else item.hopSince = 0;
      this.known.set(id, item);
      return item;
    });
    if (this.tipOf && !this.items.includes(this.tipOf)) this.tipOf = null;
    this.scrollable();
    this.s.control.to = model.open === 'control' ? 1 : 0; this.s.apps.to = model.open === 'apps' ? 1 : 0; this.s.settings.to = model.open === 'settings' || model.away ? 1 : 0; for (const win of WINDOWS) this.s[win].to = model.open === win && this.parts.has(win) ? 1 : 0; this.s.menu.to = model.open === 'menu' ? 1 : 0; this.s.leave.to = model.leaving ? 1 : 0;
    if (model.open === 'menu') { this.menuItem = this.items.find((i) => i.id === model.menuOf) ?? null; this.tipOf = null; this.s.swell.to = 0; }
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
    const probe = getComputedStyle(this.parts.get('safe')!);
    this.safe = { top: parseFloat(probe.paddingTop) || 0, bottom: parseFloat(probe.paddingBottom) || 0 };
  };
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
    on('click', (e) => { if (performance.now() < this.swallow && (e.target as Element).closest?.('[data-dock]')) { e.preventDefault(); e.stopPropagation(); } }, { capture: true });
    on('contextmenu', (e) => { if (!this.inDock(e.clientX, e.clientY) || this.onWindow(e) || this.model.open === 'settings' && this.W < WIDE) return; const item = this.at(e.clientX); e.preventDefault(); if (item && !item.id.startsWith('@')) this.calls.open('menu', item.id); });
    document.documentElement.addEventListener('mouseleave', () => { this.leaveDock(); this.pointer = { x: 0, y: 0 }; }, { signal: this.stop.signal });
    this.root.addEventListener('focusin', (e) => { const el = (e.target as Element).closest<HTMLElement>('[data-dock]'); this.tipOf = el?.matches(':focus-visible') ? (this.items.find((i) => i.el === el) ?? null) : null; }, { signal: this.stop.signal });
    this.root.addEventListener('focusout', () => { this.tipOf = null; }, { signal: this.stop.signal });
    if (matchMedia('(hover: none)').matches && !('requestPermission' in (window.DeviceOrientationEvent ?? {}))) this.followTilt();
  }
  /** A window reaches down to the dock. */
  private onWindow = (e: MouseEvent) => isWindow(this.model.open) && !!(e.target as Element).closest?.(`[data-part="${this.model.open}"]`);
  private leaveDock() { this.s.swell.to = 0; this.tipOf = null; }
  private move(e: PointerEvent) {
    const { W, H, touch: t, model } = this;
    this.pointer = { x: clamp((e.clientX / W - 0.5) * 2, -1, 1), y: clamp((e.clientY / H - 0.5) * 2, -1, 1) };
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
    if (this.model.open && this.model.open !== 'apps' && !isWindow(this.model.open) && !on.closest('[data-panel], [data-part="toggle"]') && !(dock && this.model.open === 'settings')) { this.calls.open(null); this.swallow = performance.now() + 500; return; }
    if (on.closest('[data-panel]') && this.model.open !== 'apps') return;
    const finger = e.pointerType !== 'mouse';
    this.touch = { x: e.clientX, y: e.clientY, lastY: e.clientY, at: e.timeStamp, speed: 0, dock, finger, moved: false, drag: null, hold: undefined };
    if (!dock) return;
    const item = this.at(e.clientX);
    this.over = e.clientX; item.press.to = 0.88;
    if (finger) { this.s.swell.to = 1; this.tipOf = item; if (!item.id.startsWith('@')) this.touch.hold = setTimeout(() => { if (!this.touch || this.touch.moved) return; this.touch = null; item.press.to = 1; this.swallow = performance.now() + 1500; this.leaveDock(); this.calls.open('menu', item.id); }, 460); }
  }
  private up(e: PointerEvent) {
    for (const item of this.items) item.press.to = 1;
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

    if (this.items.length) {
      const gap = gapFor(W); const n = this.items.length; const room = W >= WIDE ? W - 434 * aside : W;
      const base = (this.base = Math.max(30, Math.min(phone ? Math.min(62, s.size.x + 4) : s.size.x, (room - 40 - 2 * PAD - gap * (n - 1)) / n)));
      const away = Math.max(W < WIDE ? aside : 0, fills() ? clamp(Math.max(...WINDOWS.map((win) => s[win].x)), 0, 1) : 0) * (base + 60);
      let at = middle - (n * base + (n - 1) * gap) / 2; const reach = base * 2.7; const most = settings.swell ? (phone ? 0.42 : 0.6) : 0;
      for (const item of this.items) { const q = this.over === null ? 9 : Math.abs(this.over - at - base / 2) / reach; at += base + gap; item.swell.to = 1 + most * s.swell.to * (q < 1 ? Math.cos((q * Math.PI) / 2) ** 2 : 0); item.swell.step(dt); item.press.step(dt); }
      const width = (this.dockWidth = this.items.reduce((sum, i) => sum + base * i.swell.x, 0) + gap * (n - 1)); let x = middle - width / 2; const bottom = H - Math.max(phone ? 20 : 12, this.safe.bottom) - PAD - 5;
      this.items.forEach((item, i) => {
        item.rise.to = age > 0.25 + i * 0.05 ? 0 : item.rise.to; item.rise.step(dt);
        const w = base * item.swell.x; item.x = x + w / 2; x += w + gap;
        const p = item.hopSince && !calm ? ((now - item.hopSince) / 640) % 1 : 0; const hop = -4 * p * (1 - p) * 30;
        item.top = bottom - w + hop;
        item.el.style.transform = `translate3d(${item.x.toFixed(2)}px,${(bottom + hop + item.rise.x + away).toFixed(2)}px,0) scale(${((item.swell.x * item.press.x * base) / 100).toFixed(4)})`;
      });
      panes[0] = { x: middle - width / 2 - PAD, y: bottom - base - PAD + this.items[0]!.rise.x + away, w: width + 2 * PAD, h: base + 2 * PAD + 5, round: Math.min(30, base * 0.24 + PAD + 3), tint: lerp(0.13, 0.22, s.dark.x) + 0.12 * against * s.dark.x };

      const tip = this.parts.get('tip'); const shown = this.tipOf && !this.touch?.drag && model.open !== 'apps' && !isWindow(model.open) ? this.tipOf : null;
      s.tip.to = shown ? 1 : 0;
      if (tip) {
        if (shown) { const name = shown.el.dataset.name ?? ''; if (name !== this.tipText) { this.tipText = tip.textContent = name; s.tipW.to = tip.offsetWidth; } if (s.tip.x < 0.05) { s.tipX.jump(shown.x); s.tipW.jump(tip.offsetWidth); } s.tipX.to = shown.x; this.tipTop = shown.top; }
        const k = clamp(s.tip.x, 0, 1.2); const c = clamp(s.tipX.x, s.tipW.x / 2 + 8, W - s.tipW.x / 2 - 8); const y = this.tipTop - 14 - 34 * k + (1 - k) * 26; const w = s.tipW.x * (0.35 + 0.65 * k);
        if (k > 0.04) panes[1] = { x: c - w / 2, y, w, h: 34 * k, round: 17, tint: tint(0.55) };
        put(tip, `translate3d(calc(${c.toFixed(1)}px - 50%),${y.toFixed(1)}px,0)`, clamp(k * 1.6 - 0.6, 0, 1));
      }
      const menu = this.parts.get('menu');
      if (menu && this.menuItem) {
        const k = clamp(s.menu.x, 0, 1.12); const [w0, h0] = [menu.offsetWidth, menu.offsetHeight]; const c = clamp(this.menuItem.x, w0 / 2 + 10, W - w0 / 2 - 10); const [w, h] = [w0 * (0.3 + 0.7 * k), h0 * k]; const y = bottom - base - PAD - 18 - h + (1 - k) * 44;
        if (k > 0.04) panes[2] = { x: lerp(this.menuItem.x, c, k) - w / 2, y, w, h, round: 24, tint: tint(0.55) };
        put(menu, `translate3d(calc(${c.toFixed(1)}px - 50%),${y.toFixed(1)}px,0) scale(${(0.8 + 0.2 * k).toFixed(3)})`, clamp(k * 2 - 1, 0, 1));
      }
    }
    const control = this.parts.get('control'); const toggle = this.parts.get('toggle'); let covered = 0;
    if (control && toggle) {
      const k = clamp(s.control.x, 0, 1.12); const b = toggle.getBoundingClientRect(); const [w1, h1] = [control.offsetWidth, control.offsetHeight]; const [x1, y1] = [W - w1 - 10, 48 + this.safe.top];
      if (k > 0.01) panes[3] = { x: lerp(b.left, x1, k), y: lerp(b.top, y1, k), w: lerp(b.width, w1, k), h: lerp(b.height, h1, k), round: lerp(18, 32, clamp(k, 0, 1)), tint: tint(0.64) * clamp(k * 8, 0, 1) };
      put(control, `translate3d(${x1}px,${lerp(b.top, y1, k).toFixed(1)}px,0) scale(${(0.9 + 0.1 * k).toFixed(3)})`, clamp(k * 2.2 - 1.2, 0, 1));
      const clock = this.parts.get('digits');
      if (clock && x1 < middle + clock.offsetWidth / 2 + 12) covered = clamp(k, 0, 1);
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
      if (k > 0.01) [...apps.querySelectorAll<HTMLElement>('[data-tile]')].forEach((tile, i) => { const q = clamp(k * 1.25 - Math.min(i, 10) * 0.03, 0, 1.08); tile.style.transform = `translate3d(${(cx * 5).toFixed(1)}px,${((1 - q) * 90 + cy * 4).toFixed(1)}px,0) scale(${(0.7 + 0.3 * q).toFixed(3)})`; });
    }
    const clock = this.parts.get('clock'); const enter = calm ? 0 : Math.exp(-age * 3.2);
    if (clock) put(clock, `translate3d(${(cx * 9 + middle - W / 2).toFixed(2)}px,${(cy * 6 - calmness * 60 - enter * 26).toFixed(2)}px,0) scale(${(1 - calmness * 0.12 - covered * 0.05 + enter * 0.05).toFixed(4)})`, clamp((1 - calmness * 1.4) * (1 - covered * 1.3) * (1 - enter), 0, 1));

    // The background moves slowly: while nothing else does, half the frames are enough, and none when it stands still.
    const moving = turning || Object.values(s).some((x) => x.moving) || this.items.some((i) => i.swell.moving || i.rise.moving || i.press.moving);
    if (!moving && !this.stale && (calm || now - this.drawn < 30)) return;
    if (model.leaving && s.leave.x > 0.97) return;
    this.stale = false; this.panes = panes;
    this.paintGlass(now);
  };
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
    this.panes.forEach((p, i) => { const el = this.flat[i]!; el.hidden = p.w < 2 || p.h < 2; el.style.cssText = `transform:translate(${p.x}px,${p.y}px);width:${p.w}px;height:${p.h}px;border-radius:${p.round}px;--tint:${Math.round(p.tint * 100)}%`; });
  }
}
