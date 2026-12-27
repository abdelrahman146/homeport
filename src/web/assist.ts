import { type Completion, type CompletionContext, type CompletionResult, acceptCompletion, autocompletion, insertCompletionText, pickedCompletion } from '@codemirror/autocomplete';
import { language, syntaxTree } from '@codemirror/language';
import { ChangeSet, EditorSelection, type EditorState, type Extension, Prec, StateEffect, StateField, type Text as Doc } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, type Tooltip, type ViewUpdate, hoverTooltip, keymap, showTooltip, tooltips } from '@codemirror/view';
import { highlightCode } from '@lezer/highlight';
import type { About, Asking, Expects, Extra, Helped, Offers, Place, Problem, Sent, Spot } from '../shared/help.ts';
import { type Language as Known, languageOf } from '../shared/languages.ts';
import type { Bench, OpenFile } from './bench.ts';
import { asker } from './parts.tsx';
import { changeTo, colours } from './writing.ts';

const ask = asker('code');
export type HelperId = NonNullable<Known['helper']>;
export const helperOf = (path: string): HelperId | null => languageOf(path)?.helper ?? null;
const PAGE = Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('');
const LARGEST = 1_000_000;
const isMac = /Mac|iP(hone|ad)/.test(navigator.platform);
export const isTouch = matchMedia('(pointer: coarse)');

const offset = (doc: Doc, { line, column }: Spot) => { if (line >= doc.lines) return doc.length; const l = doc.line(line + 1); return Math.min(l.to, l.from + column); };
const spotOf = (doc: Doc, at: number): Spot => { const l = doc.lineAt(at); return { line: l.number - 1, column: at - l.from }; };

// ---------- mistakes, underlined in the text
export interface Marked extends Problem { at: number; end: number }
const setMarks = StateEffect.define<{ from: number; to: number; problem: Problem }[]>();
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(all, tr) { all = all.map(tr.changes); for (const e of tr.effects) if (e.is(setMarks)) all = Decoration.set(e.value.map(({ from, to, problem }) => Decoration.mark({ class: `m-${problem.how}`, problem }).range(from, to)), true); return all; },
  provide: (f) => EditorView.decorations.from(f),
});
function marked(state: EditorState, from = 0, to = state.doc.length): Marked[] {
  const out: Marked[] = [];
  state.field(marks, false)?.between(from, to, (at, end, d) => { out.push({ ...(d.spec as { problem: Problem }).problem, at, end }); });
  return out;
}
/** Those that count. The others are only shown paler in the text. */
export const mistakesIn = (state: EditorState) => marked(state).filter((m) => m.how === 'wrong' || m.how === 'careful');

// ---------- the name that leads somewhere, or that was tapped
const setName = StateEffect.define<{ from: number; to: number; look: 'leads' | 'touched-name' } | null>();
const name = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(all, tr) { all = tr.docChanged ? Decoration.none : all; for (const e of tr.effects) if (e.is(setName)) all = e.value ? Decoration.set(Decoration.mark({ class: e.value.look }).range(e.value.from, e.value.to)) : Decoration.none; return all; },
  provide: (f) => EditorView.decorations.from(f),
});

// ---------- what a function expects, above the line
const setExpects = StateEffect.define<{ pos: number; expects: Expects } | null>();
const expecting = StateField.define<{ pos: number; expects: Expects; tooltip: Tooltip } | null>({
  create: () => null,
  update(value, tr) {
    if (value && tr.docChanged) { const pos = tr.changes.mapPos(value.pos); value = { ...value, pos, tooltip: { ...value.tooltip, pos } }; }
    for (const e of tr.effects) if (e.is(setExpects)) value = !e.value ? null : value && value.expects.label === e.value.expects.label && String(value.expects.now) === String(e.value.expects.now) ? value : { ...e.value, pos: value?.pos ?? e.value.pos, tooltip: { pos: value?.pos ?? e.value.pos, above: true, create: () => ({ dom: drawExpects((e.value as { expects: Expects }).expects) }) } };
    return value;
  },
  provide: (f) => showTooltip.from(f, (v) => v?.tooltip ?? null),
});
function drawExpects({ label, now, words }: Expects) {
  const dom = document.createElement('div'); dom.className = 'explains'; const code = document.createElement('pre');
  if (now) { const b = document.createElement('b'); b.textContent = label.slice(...now); code.append(label.slice(0, now[0]), b, label.slice(now[1])); } else code.textContent = label;
  dom.append(code);
  if (words) { const p = document.createElement('p'); p.textContent = words; dom.append(p); }
  const outer = document.createElement('div'); outer.append(dom); // the editor gives it its own look
  return outer;
}

/** Says what is wrong with a place in the text, and what the name there is. */
export function explain(state: EditorState, problems: Problem[], about: { words: About['words'] } | null, go: (() => void) | null) {
  const dom = document.createElement('div'); dom.className = 'explains';
  for (const { how, text } of problems) { const p = document.createElement('p'); p.className = 'wrongs'; p.dataset.how = how; p.dir = 'auto'; p.textContent = text; dom.append(p); }
  const parser = state.facet(language)?.parser;
  for (const { code, text } of about?.words ?? []) {
    const el = document.createElement(code ? 'pre' : 'p');
    if (code && parser) highlightCode(text, parser.parse(text), colours, (part, look) => { const s = document.createElement('span'); if (look) s.className = look; s.textContent = part; el.append(s); }, () => el.append('\n')); else el.textContent = text;
    dom.append(el);
  }
  if (go) { const b = document.createElement('button'); b.type = 'button'; b.className = 'leap'; b.textContent = 'Go to definition'; if (!isTouch.matches) b.title = `${isMac ? '⌘' : 'Ctrl'}-click on the name does the same`; b.onclick = go; dom.append(b); }
  return dom;
}

export interface Peek { path: string; at: number; problems: Problem[]; about: About | null; /** Where the name was made, unless it is this very place. */ leads: Place | null }
export interface Hooks { told: () => void; go: (to: Place) => void; note: (text: string, bad: boolean) => void }

/** Asks the program that understands the language, and shows in the editor what it says. */
export class Assist {
  /** What is known about each helper. */
  readonly states = new Map<HelperId, Helped>();
  private readonly answers = new Set<HelperId>();
  /** What was tapped on a screen without a pointer. */
  peek: Peek | null = null;
  project: string | null = null;
  private readonly bench: Bench; private readonly hooks: Hooks;
  private readonly known = new Map<string, { stamp: number; doc: Doc }>(); private stamp = 0;
  private later: ReturnType<typeof setTimeout> | undefined; private soon: ReturnType<typeof setTimeout> | undefined; private turn = 0; private expects = 0; private taps = 0;
  /** A function was begun, and what it expects is not known yet. */
  private begun = false;
  /** What was written since the offers were asked for. */
  private since: { path: string; changes: ChangeSet } | null = null;
  private hovered: { path: string; doc: Doc; from: number; to: number; got: Promise<Peek> } | null = null;
  private pointer: { x: number; y: number } | null = null;
  constructor(bench: Bench, hooks: Hooks) { this.bench = bench; this.hooks = hooks; }

  private get file(): OpenFile | undefined { return this.bench.on === null ? undefined : this.bench.files.get(this.bench.on); }
  /** Whether questions about a file are answered. While a newer helper is installed, the one before still does. */
  private can(file: OpenFile | undefined): file is OpenFile { const id = file && helperOf(file.path); return !!id && this.answers.has(id) && file.state.doc.length < LARGEST; }

  // ---------- the helper itself
  async learn(id: HelperId) {
    const before = this.states.get(id)?.state;
    const now = await ask<Helped>(`help/state?helper=${id}`).catch(() => null);
    if (now) this.heard(id, now, before);
  }
  private heard(id: HelperId, now: Helped, before: Helped['state'] | undefined) {
    this.states.set(id, now);
    const began = now.state === 'ready' && !this.answers.has(id);
    if (now.state === 'ready') this.answers.add(id); else if (now.state === 'missing') this.answers.delete(id);
    if (before === 'installing' && now.state === 'ready') { this.hooks.note(now.why ? `${now.name} could not be updated: ${now.why}` : `${now.name} is ready.`, !!now.why); this.check(); }
    if (now.state === 'installing') { clearTimeout(this.soon); this.soon = setTimeout(() => void this.learn(id), 1500); }
    if (began) this.check();
    this.hooks.told();
  }
  async install(id: HelperId) { this.heard(id, await ask<Helped>('help/install', { helper: id }), undefined); }

  // ---------- asking
  private sent(file: OpenFile): Sent {
    const { doc } = file.state; const had = this.known.get(file.path);
    if (had?.doc === doc) return { path: file.path, stamp: had.stamp };
    const stamp = ++this.stamp; this.known.set(file.path, { stamp, doc });
    if (!had) return { path: file.path, stamp, text: doc.toString() };
    const change = changeTo(had.doc, doc.toString());
    return { path: file.path, stamp, was: had.stamp, change: change ?? { from: 0, to: 0, insert: '' } };
  }
  private async ask<T>(what: string, file: OpenFile, at?: number, signal?: AbortSignal): Promise<T> {
    const all = [file, ...[...this.bench.files.values()].filter((f) => f !== file && f.dirty && helperOf(f.path) && f.state.doc.length < LARGEST)]; const { doc } = file.state;
    for (const path of [...this.known.keys()]) if (!all.some((f) => f.path === path)) this.known.delete(path);
    const asking: Asking = { page: PAGE, path: file.path, project: this.project, texts: all.map((f) => this.sent(f)), ...(at !== undefined && { at: spotOf(doc, at) }) };
    for (let again = false; ; again = true) {
      const answer = await fetch(`/api/code/help/${what}`, { method: 'POST', body: JSON.stringify(asking), headers: { 'Content-Type': 'application/json' }, ...(signal && { signal }) });
      if (answer.ok) return (await answer.json()) as T;
      if (answer.status !== 409 || again) throw new Error(((await answer.json().catch(() => ({}))) as { error?: string }).error ?? 'There is no answer.');
      // The server was started again, or the questions arrived in another order. So it gets everything once more.
      asking.texts = all.map((f) => { const { doc } = f.state; const stamp = ++this.stamp; this.known.set(f.path, { stamp, doc }); return { path: f.path, stamp, text: doc.toString() }; });
      if (file.state.doc !== doc) throw new Error('It is too late for this question.');
    }
  }

  // ---------- mistakes
  /** Looks for mistakes in the file on the screen, a moment after the last change. */
  check(wait = 0) {
    clearTimeout(this.later);
    this.later = setTimeout(async () => {
      const { file } = this; const mine = ++this.turn;
      if (!this.can(file)) return;
      const { doc } = file.state;
      const got = await this.ask<{ problems: Problem[] }>('check', file).catch(() => null);
      if (!got || mine !== this.turn || file.state.doc !== doc) return;
      const all = got.problems.map((problem) => {
        let [from, to] = [offset(doc, problem.from), offset(doc, problem.to)];
        // Something is needed to stand under.
        if (from >= to) { const word = file.state.wordAt(from); if (word && !word.empty) ({ from, to } = word); else if (from < doc.lineAt(from).to) to = from + 1; else { from = Math.max(doc.lineAt(from).from, from - 1); to = Math.max(from, offset(doc, problem.from)); } }
        return { from, to, problem };
      }).filter(({ from, to }) => to > from);
      this.bench.change(file, setMarks.of(all));
      this.hooks.told();
    }, wait);
  }
  /** Goes to the next one after the cursor, and from the end to the first. */
  private next(view: EditorView) {
    const all = mistakesIn(view.state); const to = all.find((m) => m.at > view.state.selection.main.head) ?? all[0];
    if (!to) return false;
    this.jump(to);
    return true;
  }
  jump(to: Marked) {
    const { view } = this.bench;
    view.dispatch({ selection: EditorSelection.cursor(to.at), effects: EditorView.scrollIntoView(to.at, { y: 'center' }) });
    if (isTouch.matches) void this.look(to.at); else view.focus();
  }

  // ---------- what something is
  private async about(file: OpenFile, at: number): Promise<Peek> {
    const { state } = file; const word = state.wordAt(at);
    const problems = marked(state, at, at).filter((m) => m.how !== 'unused' || !word || m.at === word.from);
    const about = word ? await this.ask<About>('about', file, at).catch(() => null) : null;
    const leads = about?.places.find((p) => p.path !== file.path || offset(state.doc, p.from) > at || offset(state.doc, p.to) < at) ?? null;
    return { path: file.path, at, problems, about, leads };
  }
  private readonly hover = async (view: EditorView, pos: number) => {
    const { file } = this;
    if (!this.can(file) || isTouch.matches) return null;
    const word = view.state.wordAt(pos); const { problems, about, leads } = await this.under(file, pos);
    if (!problems.length && !about?.words.length) return null;
    const m = marked(view.state, pos, pos)[0]; const at = word ?? { from: m?.at ?? pos, to: m?.end ?? pos };
    return { pos: at.from, end: at.to, above: true, create: () => ({ dom: explain(view.state, problems, about, leads && (() => this.hooks.go(leads))) }) };
  };
  /** The same question is only asked once while the pointer stays on a name. */
  private under(file: OpenFile, pos: number) {
    const word = file.state.wordAt(pos); const { doc } = file.state; const h = this.hovered;
    if (word && h && h.path === file.path && h.doc === doc && h.from === word.from) return h.got;
    const got = this.about(file, pos);
    this.hovered = word && { path: file.path, doc, from: word.from, to: word.to, got };
    return got;
  }
  /** With the key held, a name that leads somewhere looks like a link. */
  private async lead(view: EditorView, held: boolean) {
    const { file } = this; const none = () => { if (view.state.field(name, false)?.size) view.dispatch({ effects: setName.of(null) }); };
    const pos = held && this.pointer && !isTouch.matches ? view.posAtCoords(this.pointer) : null; const word = pos === null ? null : view.state.wordAt(pos);
    if (!this.can(file) || !word) { none(); return; }
    const { doc } = view.state; const { leads } = await this.under(file, pos!);
    if (file !== this.file || view.state.doc !== doc || this.hovered?.from !== word.from) return;
    if (leads) view.dispatch({ effects: setName.of({ from: word.from, to: word.to, look: 'leads' }) }); else none();
  }
  /** Goes to where the name at this place was made. */
  async leap(pos: number) {
    const { file } = this;
    if (!this.can(file)) return;
    const { leads, about } = await this.under(file, pos);
    if (file !== this.file) return;
    if (leads) this.hooks.go(leads); else if (about?.places.length) this.hooks.note('This is where it is defined.', false);
  }
  /** On a screen without a pointer: shows below the text what was tapped. */
  async look(pos: number, onlyProblems = false) {
    const { file } = this; const { view } = this.bench;
    if (!this.can(file)) return;
    const word = view.state.wordAt(pos); const here = marked(view.state, pos, pos);
    if (onlyProblems ? !here.length : !word && !here.length) { this.close(); return; }
    const span = word ?? { from: here[0]!.at, to: here[0]!.end };
    if (span.to > span.from) view.dispatch({ effects: setName.of({ from: span.from, to: span.to, look: 'touched-name' }) });
    const mine = ++this.taps; // the last one counts
    const { doc } = view.state; const got = onlyProblems ? { path: file.path, at: pos, problems: here, about: null, leads: null } : await this.about(file, pos);
    if (mine !== this.taps || file !== this.file || view.state.doc !== doc) return;
    if (!got.problems.length && !got.about?.words.length) { this.close(); return; }
    this.peek = got; this.hooks.told();
  }
  close() { this.taps++; if (this.bench.view.state.field(name, false)?.size) this.bench.view.dispatch({ effects: setName.of(null) }); if (this.peek) { this.peek = null; this.hooks.told(); } }

  // ---------- suggestions
  private readonly offers = async (cx: CompletionContext): Promise<CompletionResult | null> => {
    const { file } = this;
    if (!this.can(file) || file.state.doc !== cx.state.doc) return null;
    const { doc } = cx.state; const word = cx.matchBefore(/[\w$]+/); const start = word?.from ?? cx.pos; const before = doc.sliceString(Math.max(0, start - 2), start); const last = before.slice(-1);
    if (!cx.explicit) {
      if (word ? /^\d/.test(word.text) : before === '..' || !/[.'"`/@]/.test(last)) return null;
      if (/[/'"`@]/.test(word ? '' : last) && !/String/.test(syntaxTree(cx.state).resolveInner(cx.pos, -1).name)) return null; // a division, and not a path
    }
    const stop = new AbortController(); cx.addEventListener('abort', () => stop.abort(), { onDocChange: true });
    const since = { path: file.path, changes: ChangeSet.empty(doc.length) }; this.since = since;
    const got = await this.ask<Offers>('offers', file, cx.pos, stop.signal).catch(() => null);
    if (cx.aborted || !got?.offers.length) return null;
    if (!cx.explicit && word && got.offers[0]!.text === word.text) return null; // it is written already, and Enter begins a new line
    const from = offset(doc, got.offers[0]!.span.from);
    const extras = new Map<number, Promise<Extra>>();
    const extra = (id: number) => { let one = extras.get(id); if (!one) { one = ask<Extra>('help/extra', { page: PAGE, list: got.list, id }).catch(() => ({ words: [], edits: [] })); extras.set(id, one); } return one; };
    return {
      from, filter: false,
      getMatch: (c) => { const typed = cx.state.sliceDoc(from, cx.pos).length; return c.label.toLowerCase().startsWith(cx.state.sliceDoc(from, cx.pos).toLowerCase()) ? [0, typed] : []; },
      options: got.offers.map((o): Completion => ({
        label: o.label, detail: o.source ? `from ${o.source}` : o.kind,
        ...(!isTouch.matches && { info: async () => { const { words } = await extra(o.id); return words.length ? explain(cx.state, [], { words }, null) : null; } }),
        apply: (view, chosen, a, b) => {
          view.dispatch({ ...insertCompletionText(view.state, o.text, a - (from - offset(doc, o.span.from)), b), annotations: pickedCompletion.of(chosen) });
          void extra(o.id).then(({ edits }) => {
            if (!edits.length || this.bench.on !== since.path || since !== this.since || since.changes.newLength !== view.state.doc.length) return;
            view.dispatch({ changes: ChangeSet.of(edits.map((e) => ({ from: offset(doc, e.from), to: offset(doc, e.to), insert: e.text })), doc.length).map(since.changes, true), userEvent: 'input.complete' });
          });
        },
      })),
    };
  };
  private async tellExpects(view: EditorView) {
    const { file } = this; const mine = ++this.expects;
    if (!this.can(file)) return;
    const { doc } = view.state; const pos = view.state.selection.main.head;
    const got = await this.ask<{ expects: Expects | null }>('expects', file, pos).catch(() => null);
    if (mine !== this.expects || file !== this.file || view.state.doc !== doc) return;
    this.begun = false;
    view.dispatch({ effects: setExpects.of(got?.expects ? { pos, expects: got.expects } : null) });
  }

  // ---------- in the editor
  /** Called after everything that happens in the editor. */
  updated(u: ViewUpdate) {
    if (u.docChanged) {
      if (this.since) this.since.changes = this.since.changes.compose(u.changes);
      this.hovered = null; if (this.peek) { this.peek = null; this.hooks.told(); }
      this.check(450);
    }
    if (isTouch.matches || !(u.docChanged || u.selectionSet)) return;
    let opens = false;
    if (u.transactions.some((tr) => tr.isUserEvent('input.type'))) u.changes.iterChanges((_, __, ___, ____, text) => { if (/^[(,]/.test(text.toString())) opens = true; });
    if (opens) this.begun = true;
    if (this.begun || u.state.field(expecting, false)) void this.tellExpects(u.view);
  }
  /** Another file is on the screen now. */
  shown() { this.since = null; this.hovered = null; this.peek = null; this.expects++; this.taps++; this.begun = false; const { file } = this; const id = file && helperOf(file.path); if (!id) return; this.check(); if (this.states.get(id)?.state !== 'ready') void this.learn(id); }
  readonly extension: Extension = [
    marks, name, expecting,
    autocompletion({ override: [(cx) => this.offers(cx)], icons: false, activateOnTypingDelay: 40, maxRenderedOptions: 60 }),
    hoverTooltip((view, pos) => this.hover(view, pos), { hoverTime: 350, hideOnChange: true }),
    tooltips({ tooltipSpace: (view) => { const b = (view.dom.closest('.window') ?? document.body).getBoundingClientRect(); return { left: b.left + 8, top: b.top + 8, right: b.right - 8, bottom: b.bottom - 8 }; } }),
    Prec.high(keymap.of([
      { key: 'Tab', run: acceptCompletion },
      { key: 'F12', run: (view) => { void this.leap(view.state.selection.main.head); return true; } },
      { key: 'F8', run: (view) => this.next(view) },
    ])),
    keymap.of([{ key: 'Escape', run: (view) => { this.begun = false; if (!view.state.field(expecting)) return false; view.dispatch({ effects: setExpects.of(null) }); return true; } }]),
    EditorView.domEventHandlers({
      mousemove: (e, view) => { this.pointer = { x: e.clientX, y: e.clientY }; void this.lead(view, isMac ? e.metaKey : e.ctrlKey); },
      mouseleave: (_, view) => { this.pointer = null; void this.lead(view, false); },
      keydown: (e, view) => { if (e.key === (isMac ? 'Meta' : 'Control')) void this.lead(view, true); },
      keyup: (e, view) => { if (e.key === (isMac ? 'Meta' : 'Control')) void this.lead(view, false); },
      mousedown: (e, view) => {
        if (e.button !== 0 || !(isMac ? e.metaKey : e.ctrlKey) || isTouch.matches || !this.can(this.file)) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos === null || !view.state.wordAt(pos)) return false;
        e.preventDefault(); void this.leap(pos);
        return true;
      },
      click: (e, view) => {
        if (!isTouch.matches || !view.state.selection.main.empty) return;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }); if (pos === null) { this.close(); return; }
        void this.look(pos, !view.state.readOnly);
      },
    }),
  ];
  end() { clearTimeout(this.later); clearTimeout(this.soon); }
}
