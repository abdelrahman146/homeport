import { type RefObject, useEffect, useRef } from 'react';
import { clamp } from './motion.ts';

/** What can be made larger: a picture by moving it, a document by laying it out anew. Places are those of the screen. */
export interface Zoomable {
  now(): number;
  /** To this many times the size that fits, around a place. */
  to(zoom: number, x?: number, y?: number, smooth?: boolean): void;
  /** Only for what does not scroll by itself. */
  move?(dx: number, dy: number): void;
  /** After fingers let go. */
  settle(): void;
}
export const LARGEST = 8;

interface Does {
  thing: () => Zoomable | null;
  /** Whether a swipe can lead there: -1 is the one before, 1 the one after. */
  has: (way: -1 | 1) => boolean;
  go: (way: -1 | 1) => void;
  /** Null where pulling down scrolls. */
  close: (() => void) | null;
  tap: (e: PointerEvent) => void;
}
const SLOP = 9;

/** Fingers and the mouse on the stage: swipe to the next one, pull down to close, pinch, and double tap. */
export function useGestures(stage: RefObject<HTMLElement | null>, track: RefObject<HTMLElement | null>, root: RefObject<HTMLElement | null>, does: Does) {
  const latest = useRef(does);
  latest.current = does;
  useEffect(() => {
    const el = stage.current!; const stop = new AbortController(); const { signal } = stop;
    const fingers = new Map<number, { x: number; y: number }>();
    let doing: 'swipe' | 'close' | 'pan' | 'pinch' | 'nothing' | null = null;
    let from = { x: 0, y: 0, at: 0 }; let last = { x: 0, y: 0 }; let speed = { x: 0, y: 0 }; let when = 0; let reach = { apart: 1, zoom: 1 };
    let tapped = { x: 0, y: 0, at: -1e9 }; let soon: ReturnType<typeof setTimeout> | undefined; let going: ReturnType<typeof setTimeout> | undefined;
    const both = () => { const [a, b] = [...fingers.values()] as [{ x: number; y: number }, { x: number; y: number }]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) }; };
    const place = (x: number, y: number, smooth: boolean) => {
      const t = track.current; if (!t) return;
      const pull = clamp(y / 320, 0, 1);
      t.style.transition = smooth ? 'transform 0.26s cubic-bezier(0.2, 0.8, 0.3, 1)' : 'none';
      t.style.transform = x || y ? `translate3d(${x}px,${y}px,0) scale(${1 - pull * 0.25})` : '';
      root.current?.style.setProperty('--pull', String(pull));
      root.current?.toggleAttribute('data-pulled', pull > 0);
    };
    /** Slides to the one beside it, and only then says that it is there. */
    const leave = (way: -1 | 1) => {
      place(-way * (el.clientWidth + 20), 0, true);
      clearTimeout(going);
      going = setTimeout(() => { place(0, 0, false); latest.current.go(way); }, document.documentElement.hasAttribute('data-calm') ? 0 : 240);
    };
    const down = (e: PointerEvent) => {
      if (e.button || (e.target as Element).closest('button, input, form')) return;
      if (going !== undefined) { clearTimeout(going); going = undefined; place(0, 0, false); }
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (e.pointerType !== 'mouse') try { el.setPointerCapture(e.pointerId); } catch { /* it is gone already */ }
      if (fingers.size === 1) { doing = null; from = { x: e.clientX, y: e.clientY, at: e.timeStamp }; last = from; speed = { x: 0, y: 0 }; when = from.at; } else if (fingers.size === 2) {
        const thing = latest.current.thing();
        if (doing === 'swipe' || doing === 'close') place(0, 0, true);
        doing = thing ? 'pinch' : 'nothing';
        const b = both(); last = b; reach = { apart: b.apart, zoom: thing?.now() ?? 1 };
      }
    };
    const move = (e: PointerEvent) => {
      const finger = fingers.get(e.pointerId);
      if (!finger) return;
      finger.x = e.clientX; finger.y = e.clientY;
      const { thing, has, close } = latest.current; const it = thing();
      if (doing === 'pinch') {
        if (fingers.size < 2) return;
        const b = both();
        it?.move?.(b.x - last.x, b.y - last.y);
        it?.to(clamp((reach.zoom * b.apart) / reach.apart, 0.7, LARGEST), b.x, b.y);
        last = b;
        return;
      }
      const [dx, dy] = [e.clientX - from.x, e.clientY - from.y];
      if (!doing) {
        if (Math.hypot(dx, dy) < SLOP) return;
        const large = (it?.now() ?? 1) > 1.01;
        if (large) doing = it?.move ? 'pan' : 'nothing';
        else if (e.pointerType === 'mouse') doing = 'nothing';
        else if (Math.abs(dx) > Math.abs(dy)) doing = 'swipe';
        else doing = dy > 0 && close ? 'close' : 'nothing';
      }
      const now = e.timeStamp; const past = Math.max(1, now - when);
      speed = { x: speed.x * 0.6 + ((e.clientX - last.x) / past) * 0.4, y: speed.y * 0.6 + ((e.clientY - last.y) / past) * 0.4 }; when = now;
      if (doing === 'pan') it?.move?.(e.clientX - last.x, e.clientY - last.y);
      if (doing === 'swipe') place(has(dx < 0 ? 1 : -1) ? dx : dx * 0.25, 0, false);
      if (doing === 'close') place(dx * 0.6, Math.max(0, dy), false);
      last = { x: e.clientX, y: e.clientY };
    };
    const up = (e: PointerEvent) => {
      if (!fingers.delete(e.pointerId)) return;
      const { thing, has, close, tap } = latest.current; const it = thing(); const done = doing; const lost = e.type === 'pointercancel';
      const [dx, dy] = [e.clientX - from.x, e.clientY - from.y];
      if (done === 'pinch') {
        it?.settle();
        if (fingers.size === 1) { const [left] = [...fingers.values()]; last = left!; from = { ...left!, at: -1e9 }; doing = (it?.now() ?? 1) > 1.01 && it?.move ? 'pan' : 'nothing'; }
        return;
      }
      if (fingers.size) return;
      doing = null;
      if (done === 'pan') it?.settle();
      if (done === 'swipe') { const way = dx < 0 ? 1 : -1; if (!lost && has(way) && (Math.abs(dx) > el.clientWidth * 0.28 || speed.x * -way > 0.35)) leave(way); else place(0, 0, true); }
      if (done === 'close') { if (!lost && (dy > 120 || speed.y > 0.55)) close?.(); else place(0, 0, true); }
      if (done || lost || e.timeStamp - from.at > 450 || e.pointerType === 'mouse') return;
      const twice = e.timeStamp - tapped.at < 300 && Math.hypot(e.clientX - tapped.x, e.clientY - tapped.y) < 40;
      clearTimeout(soon);
      if (twice && it) { tapped.at = -1e9; it.to(it.now() > 1.01 ? 1 : 2.5, e.clientX, e.clientY, true); } else { tapped = { x: e.clientX, y: e.clientY, at: e.timeStamp }; if (it) soon = setTimeout(() => tap(e), 300); else tap(e); }
    };
    el.addEventListener('pointerdown', down, { signal });
    for (const [name, act] of [['pointermove', move], ['pointerup', up], ['pointercancel', up]] as const) addEventListener(name, act, { signal });
    // The mouse and the trackpad
    el.addEventListener('dblclick', (e) => { if ((e.target as Element).closest('button, input') || !matchMedia('(hover: hover)').matches) return; const it = latest.current.thing(); it?.to(it.now() > 1.01 ? 1 : 2.5, e.clientX, e.clientY, true); }, { signal });
    el.addEventListener('click', (e) => { if ((e as PointerEvent).pointerType === 'mouse' && !(e.target as Element).closest('button, input, form')) latest.current.tap(e as PointerEvent); }, { signal });
    el.addEventListener('wheel', (e) => {
      const it = latest.current.thing();
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); it?.to(clamp(it.now() * Math.exp(-clamp(e.deltaY, -40, 40) * 0.012), 1, LARGEST), e.clientX, e.clientY); clearTimeout(soon); soon = setTimeout(() => it?.settle(), 160); } else if (it?.move) { e.preventDefault(); if (it.now() > 1.01) { it.move(-e.deltaX, -e.deltaY); } }
    }, { signal, passive: false });
    // Safari tells about the trackpad in its own way, and about fingers as well, which were counted above.
    let began = 1;
    for (const name of ['gesturestart', 'gesturechange', 'gestureend']) el.addEventListener(name, (event) => {
      const e = event as MouseEvent & { scale: number };
      e.preventDefault();
      const it = latest.current.thing();
      if (fingers.size || !it) return;
      if (name === 'gesturestart') began = it.now(); else if (name === 'gesturechange') it.to(clamp(began * e.scale, 0.8, LARGEST), e.clientX, e.clientY); else it.settle();
    }, { signal, passive: false });
    return () => { stop.abort(); clearTimeout(soon); clearTimeout(going); };
  }, [stage, track, root]);
}
