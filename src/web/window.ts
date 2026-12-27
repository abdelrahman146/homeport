import { type PointerEvent as Press, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clamp } from './motion.ts';

const PHONE = 620;
interface Box { x: number; y: number; w: number; h: number }
/** Whether a window takes the whole screen: on a phone, also when it is held sideways. */
export const fills = () => innerWidth < PHONE || innerHeight < 500;
/** Below the name, above the dock. */
const area = () => ({ x: 10, y: 48, w: innerWidth - 20, h: innerHeight - 48 - 112 });
function placed(box: Box | null, full: boolean): Box {
  const a = area();
  if (full) return a;
  const w = clamp(box?.w ?? Math.min(1040, a.w - 40), 360, a.w); const h = clamp(box?.h ?? Math.min(680, a.h), 200, a.h);
  return { w, h, x: clamp(box?.x ?? a.x + (a.w - w) / 2, a.x, a.x + a.w - w), y: clamp(box?.y ?? a.y + (a.h - h) / 2, a.y, a.y + a.h - h) };
}

/** Where a window is, and moving it. On a phone it fills what the keyboard leaves. */
export function useWindow(frame: RefObject<HTMLElement | null>, open: boolean) {
  const [phone, setPhone] = useState(innerWidth < PHONE);
  const [full, setFull] = useState(false);
  const box = useRef<Box | null>(null);
  const lay = useRef(() => {});
  lay.current = () => {
    const el = frame.current!; const view = window.visualViewport;
    const small = fills();
    setPhone(innerWidth < PHONE);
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

  /** Moves the window by its bar, or makes it larger by its corner. */
  const drag = (e: Press<HTMLElement>, what: 'move' | 'size') => {
    if (fills() || full || e.button || (what === 'move' && (e.target as Element).closest('button'))) return;
    const el: HTMLElement = e.currentTarget; const from = placed(box.current, false); const [x, y] = [e.clientX, e.clientY]; const stop = new AbortController();
    el.setPointerCapture(e.pointerId);
    el.addEventListener('pointermove', (m: PointerEvent) => {
      const [dx, dy] = [m.clientX - x, m.clientY - y];
      box.current = placed(what === 'move' ? { ...from, x: from.x + dx, y: from.y + dy } : { ...from, w: Math.min(from.w + dx, innerWidth - 10 - from.x), h: Math.min(from.h + dy, innerHeight - 112 - from.y) }, false);
      lay.current();
    }, { signal: stop.signal });
    for (const over of ['pointerup', 'pointercancel']) el.addEventListener(over, () => stop.abort(), { signal: stop.signal });
  };
  return { phone, full, setFull, drag, bar: { onPointerDown: (e: Press<HTMLElement>) => drag(e, 'move'), onDoubleClick: (e: { target: EventTarget }) => { if (!fills() && !(e.target as Element).closest('button')) setFull(!full); } } };
}
