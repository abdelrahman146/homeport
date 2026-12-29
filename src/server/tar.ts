/** Reads the archives in which Docker hands out files, while they arrive. Nothing is ever written with this. */
export interface Entry {
  name: string; kind: 'file' | 'folder' | 'link' | 'other'; size: number; /** In milliseconds. */ changed: number; /** Where a link leads. */ link: string;
  /** What is in it. It has to be read before the next one is asked for, and what is left is passed over. */
  body: () => AsyncGenerator<Buffer>;
}

/** Pieces of any length, given out as they are needed. */
class Bytes {
  private readonly from: AsyncIterator<Buffer>; private rest: Buffer = Buffer.alloc(0);
  constructor(from: AsyncIterable<Buffer>) { this.from = from[Symbol.asyncIterator](); }
  /** The next piece, with at most so many bytes, or null at the end. */
  async some(most: number): Promise<Buffer | null> {
    while (!this.rest.length) { const next = await this.from.next(); if (next.done) return null; this.rest = next.value; }
    const part = this.rest.subarray(0, most);
    this.rest = this.rest.subarray(part.length);
    return part;
  }
  async take(size: number): Promise<Buffer | null> {
    const parts: Buffer[] = [];
    for (let left = size; left;) { const part = await this.some(left); if (!part) return null; parts.push(part); left -= part.length; }
    return Buffer.concat(parts);
  }
  async end() { await this.from.return?.(); }
}

const BLOCK = 512;
const padded = (size: number) => Math.ceil(size / BLOCK) * BLOCK;
const words = (head: Buffer, at: number, length: number) => { const part = head.subarray(at, at + length); const end = part.indexOf(0); return part.subarray(0, end < 0 ? length : end).toString(); };
/** Written as text to the base of 8, or as plain bytes when it is too large for that. */
function number(head: Buffer, at: number, length: number) {
  if (head[at]! & 0x80) { let n = head[at]! & 0x7f; for (let i = 1; i < length; i++) n = n * 256 + head[at + i]!; return n; }
  return parseInt(words(head, at, length).trim(), 8) || 0;
}
/** "30 mtime=1735380000.123\n", again and again. The number is the length of the whole line, in bytes. */
function extras(all: Buffer) {
  const found: Record<string, string> = {};
  for (let at = 0; at < all.length;) {
    const space = all.indexOf(32, at); const length = Number(all.subarray(at, space).toString());
    if (space < 0 || !(length > 0)) break;
    const line = all.subarray(space + 1, at + length - 1).toString(); const equals = line.indexOf('=');
    found[line.slice(0, equals)] = line.slice(equals + 1);
    at += length;
  }
  return found;
}
const KINDS: Record<string, Entry['kind']> = { '0': 'file', '\0': 'file', '7': 'file', '1': 'link', '2': 'link', '5': 'folder' };

export async function* entries(from: AsyncIterable<Buffer>): AsyncGenerator<Entry> {
  const bytes = new Bytes(from);
  /** What was said ahead about the next one: long names, and large sizes. */
  let more: Record<string, string> = {};
  try {
    for (;;) {
      const head = await bytes.take(BLOCK);
      if (!head || head.every((b) => b === 0)) return;
      const type = String.fromCharCode(head[156]!);
      const size = Number(more.size ?? number(head, 124, 12));
      if ('xgLK'.includes(type)) {
        const said = await bytes.take(padded(size));
        if (!said) return;
        const text = said.subarray(0, size);
        if (type === 'x') more = { ...more, ...extras(text) }; else if (type !== 'g') more[type === 'L' ? 'path' : 'linkpath'] = words(text, 0, size);
        continue;
      }
      const before = words(head, 257, 5) === 'ustar' ? words(head, 345, 155) : '';
      const name = more.path ?? `${before && `${before}/`}${words(head, 0, 100)}`;
      // Only files have something behind them.
      let left = type === '1' || type === '2' || type === '5' ? 0 : size; let gap = padded(left) - left;
      const body = async function* () { while (left) { const part = await bytes.some(left); if (!part) return; left -= part.length; yield part; } };
      yield { name, kind: KINDS[type] ?? 'other', size: left, changed: Math.round(Number(more.mtime ?? number(head, 136, 12)) * 1000), link: more.linkpath ?? words(head, 157, 100), body };
      more = {};
      for (const over of [left, gap]) for (let n = over; n;) { const part = await bytes.some(n); if (!part) return; n -= part.length; }
      left = gap = 0;
    }
  } finally { await bytes.end(); }
}
