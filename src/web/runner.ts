import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import type { IDecoration, IMarker, Terminal as Screen } from '@xterm/xterm';
import { type Run, placesIn } from '../shared/code.ts';
import type { FromTerminal, ToTerminal } from '../shared/terminal.ts';
import { asker } from './parts.tsx';
import { COLORS, SIZES, newScreen, scrollWithFingers } from './screen.ts';

const ask = asker('code');
export interface Heard { runs: Run[]; lost: boolean; /** The run on the screen. */ on: string | null }
interface Calls { heard(h: Heard): void; failed(why: string): void; /** Opens a place in a file that an output speaks of. Without it, none is looked for. */ goTo?(path: string, line: number, column: number): void }

/** What was started on the computer, and a screen that shows what one of them says. */
export class Runner {
  private readonly host = document.createElement('div');
  private readonly screen: Screen = newScreen();
  private readonly fit = new FitAddon();
  private readonly calls: Calls;
  private state: Heard = { runs: [], lost: false, on: null };
  private socket: WebSocket | null = null; private wanted = false; private tries = 0; private timer: ReturnType<typeof setTimeout> | undefined; private hiddenAt = 0;
  private drawn = 0; private opened = false; private readonly stop = new AbortController(); private readonly watch: ResizeObserver;
  private links: { it: IDecoration | IMarker; at: () => string }[] = []; private looked = 0; private soon: ReturnType<typeof setTimeout> | undefined; private readonly known = new Map<string, string | null>();
  /** The next letter counts as pressed together with Control, for keyboards without that key. */
  ctrl = false;
  private readonly address: string;
  /** Said as soon as there is a connection. */
  private waiting: ToTerminal[] = [];
  constructor(calls: Calls, address = '/api/code/runs') {
    this.calls = calls; this.address = address; this.host.className = 'lines';
    const { screen } = this;
    screen.loadAddon(this.fit); screen.loadAddon(new WebLinksAddon((_, address) => window.open(address, '_blank', 'noopener')));
    screen.options.cursorStyle = 'bar'; screen.options.cursorInactiveStyle = 'none';
    screen.onData((text) => this.type(text));
    let late: ReturnType<typeof setTimeout>;
    this.watch = new ResizeObserver(() => { clearTimeout(late); late = setTimeout(() => this.size(), 60); });
    this.watch.observe(this.host);
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.hiddenAt = Date.now(); else if (this.wanted && Date.now() - this.hiddenAt > 4000) this.connect(); }, { signal: this.stop.signal });
  }
  private set(part: Partial<Heard>) { this.state = { ...this.state, ...part }; this.calls.heard(this.state); }
  private send(m: ToTerminal) { if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(m)); else if (m.do !== 'type' && m.do !== 'drawn' && m.do !== 'size') this.waiting.push(m); }

  type(text: string) {
    if (this.ctrl) { this.ctrl = false; if (/^[a-z@[\\\]^_ ]$/i.test(text)) text = String.fromCharCode(text.toUpperCase().charCodeAt(0) & 31); }
    this.send({ do: 'type', text });
  }
  arrow(letter: string) { this.type(`\x1b${this.screen.modes.applicationCursorKeysMode ? 'O' : '['}${letter}`); }
  paste(text: string) { this.screen.paste(text); }
  focus() { this.screen.focus(); }

  begin() { if (this.wanted) return; this.wanted = true; this.connect(); }
  pause() { this.wanted = false; clearTimeout(this.timer); this.socket?.close(); this.socket = null; this.screen.blur(); }
  private connect() {
    clearTimeout(this.timer); this.socket?.close();
    const socket = (this.socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${this.address}`));
    let first = true;
    socket.onmessage = (e) => {
      if (socket !== this.socket) return;
      const m = JSON.parse(e.data as string) as FromTerminal;
      if (m.is === 'runs' && first) {
        first = false; this.tries = 0;
        this.set({ runs: m.runs, lost: false });
        const { waiting } = this; this.waiting = [];
        if (this.state.on && !waiting.some((w) => w.do === 'run' || w.do === 'show')) this.show(this.state.on);
        for (const one of waiting) this.send(one);
        return;
      }
      this.hear(m);
    };
    socket.onclose = () => { if (socket !== this.socket || !this.wanted) return; this.socket = null; this.timer = setTimeout(() => this.connect(), Math.min(5000, 300 * 2 ** this.tries++)); if (this.tries > 1) this.set({ lost: true }); };
  }
  private hear(m: FromTerminal) {
    const { screen } = this;
    if (m.is === 'runs') { this.set({ runs: m.runs }); this.quiet(); }
    else if (m.is === 'screen') { this.drawn = 0; this.forgetLinks(); screen.reset(); screen.resize(m.cols, m.rows); screen.write(m.text, () => this.later()); this.set({ on: m.id }); this.quiet(); this.size(); }
    else if (m.is === 'text') screen.write(m.text, () => { this.drawn += m.text.length; if (this.drawn > 60_000) { this.send({ do: 'drawn', count: this.drawn }); this.drawn = 0; } this.later(); });
    else if (m.is === 'size') { screen.resize(m.cols, m.rows); this.forgetLinks(); this.later(); }
    else if (m.is === 'failed') this.calls.failed(m.why);
  }
  /** Nobody can type into something that has ended, and then a tap brings up no keyboard. */
  private quiet() {
    const over = !!this.state.runs.find((r) => r.id === this.state.on)?.ended;
    this.screen.options.disableStdin = over;
    if (this.screen.textarea) { this.screen.textarea.readOnly = over; this.screen.textarea.inputMode = over ? 'none' : ''; }
    this.host.toggleAttribute('data-over', over);
  }
  private room() { const room = this.opened && this.host.isConnected && this.host.clientHeight > 20 ? this.fit.proposeDimensions() : undefined; return room && Number.isFinite(room.cols) && Number.isFinite(room.rows) ? { cols: Math.max(10, room.cols), rows: Math.max(2, room.rows) } : null; }
  private size() {
    const room = this.room();
    if (!room || !this.state.on || (room.cols === this.screen.cols && room.rows === this.screen.rows)) return;
    this.screen.resize(room.cols, room.rows); this.send({ do: 'size', ...room }); this.forgetLinks(); this.later();
  }
  private guess() { return this.room() ?? { cols: innerWidth < 620 ? Math.floor((innerWidth - 24) / 7.6) : 110, rows: innerWidth < 620 ? 20 : 12 }; }
  show(id: string) { this.send({ do: 'show', id, ...this.guess() }); }
  run(folder: string, task: string, command: string) { this.send({ do: 'run', folder, task, command, ...this.guess() }); }
  end(id: string) { this.send({ do: 'stop', id }); }
  /** Puts the screen into the page, or takes it out again. */
  attach(place: HTMLElement) {
    place.append(this.host);
    if (!this.opened) { this.opened = true; this.screen.open(this.host); scrollWithFingers(this.host, this.screen, this.stop.signal); this.quiet(); }
    this.size();
    return () => this.host.remove();
  }
  look(mono: string, phone: boolean, blink: boolean, cursor: string) { Object.assign(this.screen.options, { fontSize: SIZES[mono]![phone ? 1 : 0] - 0.5, cursorBlink: blink, theme: { ...COLORS, cursor } }); this.size(); }
  text() { const { active } = this.screen.buffer; let all = ''; for (let i = 0; i < active.length; i++) { const l = active.getLine(i)!; all += (i && !l.isWrapped ? '\n' : '') + l.translateToString(!active.getLine(i + 1)?.isWrapped); } return all.trimEnd(); }

  // ---------- places in files, which can be opened
  private forgetLinks() { for (const { it } of this.links) it.dispose(); this.links = []; this.looked = 0; }
  private later() { clearTimeout(this.soon); this.soon = setTimeout(() => void this.link(), 160); }
  private async link() {
    const run = this.state.runs.find((r) => r.id === this.state.on); const { active } = this.screen.buffer;
    if (!run || !this.calls.goTo || !this.opened || active.type !== 'normal' || this.links.length > 600) return;
    const end = active.baseY + active.cursorY;
    let row = Math.max(this.looked, end - 1500);
    while (row > 0 && active.getLine(row)?.isWrapped) row--;
    const found: { row: number; cells: number[]; text: string }[] = [];
    let from = row;
    for (; from <= end;) {
      let text = ''; const cells: number[] = []; let i = from;
      do {
        const line = active.getLine(i); if (!line) break;
        for (let x = 0; x < line.length; x++) { const cell = line.getCell(x)!; if (cell.getWidth() === 0) continue; const chars = cell.getChars() || ' '; for (let k = 0; k < chars.length; k++) cells.push((i - from) * this.screen.cols + x); text += chars; }
        i++;
      } while (active.getLine(i)?.isWrapped);
      found.push({ row: from, cells, text: text.trimEnd() });
      from = Math.max(i, from + 1);
    }
    const places = found.flatMap((f) => placesIn(f.text).map((p) => ({ ...f, p })));
    const marked = places.map((one) => ({ ...one, marker: this.screen.registerMarker(one.row - end) }));
    this.looked = Math.max(0, end); // the last line may not be finished
    const key = (p: string) => `${run.folder}\n${p}`;
    const asked = [...new Set(places.map(({ p }) => p.path))].filter((p) => !this.known.has(key(p)));
    if (asked.length) { const answer = await ask<{ found: Record<string, string> }>('where', { folder: run.folder, paths: asked }).catch(() => null); if (answer) for (const p of asked) this.known.set(key(p), answer.found[p] ?? null); }
    const seen = new Set(this.links.map((l) => l.at()));
    for (const { p, cells, marker } of marked) {
      const path = this.known.get(key(p.path));
      if (!marker || marker.isDisposed) continue;
      if (!path || this.state.on !== run.id) { marker.dispose(); continue; }
      this.links.push({ it: marker, at: () => '' });
      const { cols } = this.screen; const [first, last] = [cells[p.from] ?? 0, cells[p.to - 1] ?? 0];
      for (let r = Math.floor(first / cols); r <= Math.floor(last / cols); r++) {
        const x = r === Math.floor(first / cols) ? first % cols : 0; const to = r === Math.floor(last / cols) ? last % cols : cols - 1;
        const on = r === 0 ? marker : this.screen.registerMarker(marker.line + r - (active.baseY + active.cursorY));
        if (!on || seen.has(`${on.line} ${x}`)) continue;
        const mark = this.screen.registerDecoration({ marker: on, x, width: to - x + 1, foregroundColor: '#8ec9ff', layer: 'top' });
        if (!mark) continue;
        mark.onRender((el) => { if (el.classList.contains('to-file')) return; el.classList.add('to-file'); el.title = `${p.path}:${p.line}`; el.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); }); el.addEventListener('click', (e) => { e.stopPropagation(); this.calls.goTo?.(path, p.line, p.column); }); });
        this.links.push({ it: mark, at: () => `${on.line} ${x}` });
      }
    }
  }
  quit() { this.pause(); this.stop.abort(); this.watch.disconnect(); clearTimeout(this.soon); this.screen.dispose(); }
}
