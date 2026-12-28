import { clamp } from './motion.ts';

/** Where the widgets go: a few squares between the clock and the dock. */
export interface Grid { cols: number; rows: number; /** A square, and the room between two of them. */ cw: number; ch: number; gap: number; top: number }
export interface Sized { id: string; w: number; h: number }
export interface Place { c: number; r: number }

/** `top` and `bottom` are the edges of the free room. Where there is too little of it, there are no rows. */
export function gridFor(width: number, top: number, bottom: number, phone: boolean): Grid {
  const gap = phone ? 14 : 20;
  const room = bottom - top;
  const cols = phone ? 2 : clamp(Math.floor((width - 40 + gap) / (150 + gap)), 2, 6);
  const cw = Math.min(phone ? 260 : 180, (width - (phone ? 32 : 40) - (cols - 1) * gap) / cols);
  const low = phone ? 112 : 122;
  const rows = clamp(Math.floor((room + gap) / (low + gap)), 0, phone ? 4 : cols < 6 ? 4 : 3);
  const ch = clamp((room - (rows - 1) * gap) / Math.max(1, rows), low, phone ? 150 : 180);
  return { cols, rows, cw, ch, gap, top: top + Math.max(0, room - rows * ch - (rows - 1) * gap) / 2 };
}

/** Gives each the first free place, row by row, in this order. What does not fit is left out. */
export function pack(all: Sized[], { cols, rows }: Pick<Grid, 'cols' | 'rows'>) {
  const taken = new Set<number>();
  const at = new Map<string, Place>();
  for (const { id, w, h } of all) {
    const squares = (c: number, r: number) => Array.from({ length: w * h }, (_, i) => (r + Math.floor(i / w)) * cols + c + (i % w));
    search: for (let r = 0; r + h <= rows; r++) for (let c = 0; c + w <= cols; c++) {
      if (squares(c, r).some((s) => taken.has(s))) continue;
      for (const s of squares(c, r)) taken.add(s);
      at.set(id, { c, r });
      break search;
    }
  }
  return at;
}
/** The middle and the size of each on the screen. Together they stand in the middle of it. */
export function spots(all: Sized[], grid: Grid, width: number) {
  const { cw, ch, gap, top } = grid;
  const at = pack(all, grid);
  const long = (n: number, one: number) => n * one + (n - 1) * gap;
  const used = Math.max(0, ...all.map((a) => { const p = at.get(a.id); return p ? p.c + a.w : 0; }));
  const left = (width - long(used, cw)) / 2;
  return new Map(all.flatMap((a) => { const p = at.get(a.id); if (!p) return []; const [w, h] = [long(a.w, cw), long(a.h, ch)]; return [[a.id, { x: left + p.c * (cw + gap) + w / 2, y: top + p.r * (ch + gap) + h / 2, w, h }] as const]; }));
}
/** The order in which one of them lies closest to a point, while everything that has a place now keeps one. */
export function moved(all: Sized[], id: string, to: { x: number; y: number }, grid: Grid, width: number): string[] {
  const it = all.find((a) => a.id === id)!;
  const rest = all.filter((a) => a !== it);
  const count = pack(all, grid).size;
  let best = { far: Infinity, order: all };
  for (let i = 0; i <= rest.length; i++) {
    const order = rest.toSpliced(i, 0, it);
    const there = spots(order, grid, width); const p = there.get(id);
    if (!p || there.size < count) continue;
    const far = Math.hypot(p.x - to.x, p.y - to.y);
    if (far < best.far - 1) best = { far, order };
  }
  return best.order.map((a) => a.id);
}
