import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands';
import { LanguageDescription, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { Chunk } from '@codemirror/merge';
import { closeSearchPanel, openSearchPanel, search, searchKeymap, searchPanelOpen } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, type Extension, RangeSet, RangeSetBuilder, StateEffect, StateField, type Text as Doc } from '@codemirror/state';
import { Decoration, EditorView, GutterMarker, WidgetType, drawSelection, gutter, highlightActiveLine, keymap, lineNumberMarkers, lineNumbers } from '@codemirror/view';
import type { Text } from '../shared/code.ts';
import { languageOf } from '../shared/languages.ts';
import { Assist, type Hooks, helperOf } from './assist.ts';
import { chunksOf, textOf, type Woven } from './diff.ts';
import { Failed, asker } from './parts.tsx';
import { changeTo, colours, finderPanel, outside } from './writing.ts';

const ask = asker('code');
export const baseOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';

let coming: Promise<unknown> | undefined;
/** The editor measures its lines once, so its letters have to be there before. Without them it goes on after a moment. */
export const letters = () => (coming ??= Promise.race([document.fonts.load("500 13px 'JetBrains Mono Variable'").catch(() => {}), new Promise((done) => setTimeout(done, 2500))]));

/** Finds the colours for a file by its name. */
function languageFor(name: string) {
  const other = /^\.env|\.(env|conf|cfg|service)$/i.test(name) ? 'Properties files' : /\.zsh$|^\.(zsh|bash|zprofile|profile)/i.test(name) ? 'Shell' : /\.(json[c5l]|jsonl|webmanifest)$/i.test(name) ? 'JSON' : /^Dockerfile/i.test(name) ? 'Dockerfile' : /\.(plist|entitlements)$/i.test(name) ? 'XML' : /\.h$/.test(name) ? 'C++' : null;
  return (other && languages.find((l) => l.name === other)) || LanguageDescription.matchFilename(languages, name);
}
/** How far lines are moved in, as the file does it already. */
function stepOf(text: string, name: string) {
  let tabs = 0; const steps = new Map<number, number>(); let last = 0; let seen = 0;
  for (const line of text.split('\n', 2000)) {
    if (!line.trim()) continue;
    if (line.startsWith('\t')) tabs++;
    const n = /^ */.exec(line)![0].length; const step = Math.abs(n - last);
    if (step === 2 || step === 4 || step === 8) { steps.set(step, (steps.get(step) ?? 0) + 1); seen++; }
    last = n;
  }
  if (tabs > seen || (!seen && !tabs && /\.go$|^(GNUm|m|M)akefile$|\.mk$/.test(name))) return '\t';
  const most = [...steps].sort((a, b) => b[1] - a[1])[0]?.[0];
  return ' '.repeat(most ?? (/\.(py|rs|java|php|swift|kt|cs|c|cpp)$/.test(name) ? 4 : 2));
}

// ---------- what changed since the last commit, beside the numbers
const setBefore = StateEffect.define<Doc | null>();
interface Since { before: Doc | null; marks: RangeSet<GutterMarker> }
class Mark extends GutterMarker { override elementClass: string; constructor(name: string) { super(); this.elementClass = name; } }
const MARKS = { added: new Mark('added'), changed: new Mark('changed'), cut: new Mark('cut') };
function marksOf(chunks: readonly Chunk[], doc: Doc) {
  const build = new RangeSetBuilder<GutterMarker>();
  let done = -1;
  const add = (from: number, mark: GutterMarker) => { if (from > done) { build.add(from, from, mark); done = from; } };
  for (const c of chunks) {
    if (c.fromB >= c.toB) { add(doc.lineAt(Math.min(c.fromB, doc.length)).from, MARKS.cut); continue; }
    for (let at = c.fromB; at < c.toB && at <= doc.length;) { const line = doc.lineAt(at); add(line.from, c.fromA === c.toA ? MARKS.added : MARKS.changed); at = line.to + 1; }
  }
  return build.finish();
}
const since = StateField.define<Since & { chunks: readonly Chunk[] }>({
  create: () => ({ before: null, chunks: [], marks: RangeSet.empty }),
  update(value, tr) {
    let { before, chunks } = value; let anew = false;
    for (const e of tr.effects) if (e.is(setBefore)) { before = e.value; anew = true; }
    if (!anew && !(tr.docChanged && before)) return value;
    chunks = !before ? [] : anew ? chunksOf(before, tr.newDoc) : Chunk.updateB(chunks, before, tr.newDoc, tr.changes, { scanLimit: 500, timeout: 80 });
    return { before, chunks, marks: marksOf(chunks, tr.newDoc) };
  },
});

const mode = new Compartment(); const wrap = new Compartment(); const colour = new Compartment();
const looks = [syntaxHighlighting(colours), EditorState.tabSize.of(4)];
const modeOf = (writes: boolean): Extension => (writes ? [highlightActiveLine(), EditorView.contentAttributes.of({ 'aria-label': 'The text of this file' })] : [EditorState.readOnly.of(true), EditorView.editable.of(false)]);
const wrapOf = (on: boolean): Extension => (on ? EditorView.lineWrapping : []);

/** What was written and is not saved. It outlives the page, because a phone may close that at any time. */
interface Draft { text: string; was: string; at: number }
const KEY = 'homeport code drafts';
const drafts = {
  all(): Record<string, Draft> { try { return (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as Record<string, Draft>; } catch { return {}; } },
  put(path: string, draft: Draft | null) { const all = drafts.all(); if (draft) all[path] = draft; else if (all[path]) delete all[path]; else return; try { if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all)); else localStorage.removeItem(KEY); } catch { /* no room: it is still on the screen */ } },
};

export interface OpenFile {
  path: string; version: string; /** Lines end in the way they did before. */ windows: boolean;
  saved: Doc; state: EditorState; scroll: StateEffect<unknown> | null; dirty: boolean; saving: boolean;
  /** What somebody else wrote while this was not saved; `now` is null when the file is gone. */
  clash: { now: Text | null } | null;
  /** The commit that its marks are about. */
  head: string | null;
}
const windowsIn = (text: string) => { const all = text.split('\n').length - 1; return all > 0 && text.split('\r\n').length - 1 > all / 2; };

/** The files that are open, and the one editor that shows one of them at a time. */
export class Bench {
  readonly host = document.createElement('div');
  readonly view: EditorView;
  readonly files = new Map<string, OpenFile>();
  on: string | null = null;
  focused = false;
  readonly assist: Assist;
  private readonly told: () => void;
  private writes = true; private wraps = false; private later: ReturnType<typeof setTimeout> | undefined;
  private readonly coming = new Map<string, Promise<OpenFile>>();
  constructor(hooks: Hooks) { this.told = hooks.told; this.assist = new Assist(this, hooks); this.host.className = 'bench'; this.view = new EditorView({ parent: this.host }); }

  private extensions(name: string, text: string): Extension {
    const plain = !languageFor(name) && !languageOf(name);
    return [
      mode.of(modeOf(this.writes)), wrap.of(wrapOf(this.wraps || plain)), colour.of([]), looks, since,
      gutter({ class: 'marks', markers: (view) => view.state.field(since).marks, initialSpacer: () => MARKS.added }), lineNumbers(), history(), drawSelection({ cursorBlinkRate: 1000 }), indentUnit.of(stepOf(text, name)), indentOnInput(), bracketMatching(), closeBrackets(),
      plain ? EditorView.perLineTextDirection.of(true) : [], search({ createPanel: finderPanel('Find in this file'), top: true }),
      EditorView.contentAttributes.of({ autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' }),
      helperOf(name) ? this.assist.extension : [],
      keymap.of([...closeBracketsKeymap, ...searchKeymap, ...historyKeymap, indentWithTab, ...defaultKeymap]),
      EditorView.updateListener.of((u) => {
        const file = this.on === null ? undefined : this.files.get(this.on);
        if (u.focusChanged && this.focused !== u.view.hasFocus) { this.focused = u.view.hasFocus; this.told(); }
        if (!file) return;
        file.state = u.state;
        if (helperOf(file.path)) this.assist.updated(u);
        if (!u.docChanged) return;
        const dirty = !u.state.doc.eq(file.saved);
        clearTimeout(this.later);
        if (!dirty) drafts.put(file.path, null); else this.later = setTimeout(() => this.keep(file), 400);
        if (dirty !== file.dirty) { file.dirty = dirty; this.told(); }
      }),
    ];
  }
  private keep(file: OpenFile) { if (file.dirty && this.files.get(file.path) === file) drafts.put(file.path, { text: this.textOf(file), was: file.version, at: Date.now() }); }
  /** Before the page may go away. */
  keepAll() { for (const file of this.files.values()) this.keep(file); }
  textOf(file: OpenFile) { return file.state.doc.sliceString(0, undefined, file.windows ? '\r\n' : '\n'); }

  /** Reads a file, unless it is open already. What was written before and never saved is there again. */
  open(path: string): Promise<OpenFile> {
    const there = this.files.get(path);
    if (there) return Promise.resolve(there);
    let mine = this.coming.get(path);
    if (!mine) { mine = this.read(path).finally(() => this.coming.delete(path)); this.coming.set(path, mine); }
    return mine;
  }
  private async read(path: string) {
    const [got] = await Promise.all([ask<Text>(`text?${new URLSearchParams({ path })}`), letters()]); const name = baseOf(path);
    const draft = drafts.all()[path]; const text = draft?.text ?? got.text; const saved = textOf(got.text);
    const state = EditorState.create({ doc: textOf(text), extensions: this.extensions(name, text) });
    const file: OpenFile = { path, version: draft?.was ?? got.version, windows: windowsIn(got.text), saved, state, scroll: null, dirty: !state.doc.eq(saved), saving: false, clash: null, head: null };
    if (!file.dirty) { file.version = got.version; drafts.put(path, null); } else if (draft!.was !== got.version) file.clash = { now: got };
    this.files.set(path, file);
    void languageFor(name)?.load().then((support) => this.change(file, colour.reconfigure(support)), () => {});
    void this.compare(file, null);
    this.told();
    return file;
  }
  /** Something about a file that is no writing. */
  change(file: OpenFile, effects: StateEffect<unknown>) { if (this.files.get(file.path) !== file) return; if (this.on === file.path) this.view.dispatch({ effects }); else file.state = file.state.update({ effects }).state; }
  /** Marks what is different from the last commit. */
  async compare(file: OpenFile, head: string | null) {
    file.head = head;
    const { text } = await ask<{ text: string | null }>(`before?${new URLSearchParams({ path: file.path })}`).catch(() => ({ text: null }));
    this.change(file, setBefore.of(text === null ? null : textOf(text)));
  }
  show(path: string | null) {
    if (path === this.on) return;
    const before = this.on === null ? undefined : this.files.get(this.on);
    if (before) { before.state = this.view.state; before.scroll = this.view.scrollSnapshot(); }
    const file = path === null ? undefined : this.files.get(path);
    this.on = file ? path : null;
    if (!file) { this.assist.shown(); return; }
    this.view.setState(file.state);
    this.view.dispatch({ effects: [...this.how(file), ...(file.scroll ? [file.scroll] : [])] });
    this.assist.shown();
  }
  private how(file: OpenFile) { const plain = !languageFor(baseOf(file.path)) && !languageOf(file.path); return [mode.reconfigure(modeOf(this.writes)), wrap.reconfigure(wrapOf(this.wraps || plain))]; }
  /** Whether it may be written in, and whether long lines go on below. */
  set(writes: boolean, wraps: boolean) {
    if (writes === this.writes && wraps === this.wraps) return;
    this.writes = writes; this.wraps = wraps;
    const file = this.on === null ? undefined : this.files.get(this.on);
    if (file) this.view.dispatch({ effects: this.how(file) });
  }
  /** Where the cursor is, or the first line that is seen when nobody writes. */
  spot() { const { state } = this.view; const at = state.readOnly ? this.view.lineBlockAtHeight(this.view.scrollDOM.scrollTop + this.view.scrollDOM.clientHeight / 2 - this.view.documentPadding.top).from : state.selection.main.head; const l = state.doc.lineAt(at); return { line: l.number, column: at - l.from + 1 }; }
  jump(line: number, column = 1) {
    const { doc } = this.view.state; const l = doc.line(Math.max(1, Math.min(doc.lines, line))); const at = Math.min(l.to, l.from + Math.max(0, column - 1));
    this.view.dispatch({ selection: EditorSelection.cursor(at), effects: EditorView.scrollIntoView(at, { y: 'center' }) });
  }
  find() { if (searchPanelOpen(this.view.state)) { closeSearchPanel(this.view); this.view.focus(); } else openSearchPanel(this.view); }
  undo() { undo(this.view); }
  redo() { redo(this.view); }
  insert(text: string) { this.view.dispatch(this.view.state.replaceSelection(text), { userEvent: 'input', scrollIntoView: true }); }

  /** Says whether it is on the computer now. */
  async save(path: string): Promise<boolean> {
    const file = this.files.get(path);
    if (!file || file.saving) return false;
    if (file.clash) return false;
    if (!file.dirty) return true;
    const { doc } = file.state; const text = this.textOf(file);
    file.saving = true; this.told();
    try {
      const answer = await fetch('/api/code/text', { method: 'POST', body: JSON.stringify({ path, text, was: file.version }), headers: { 'Content-Type': 'application/json' } }).catch(() => { throw new Failed(0, 'The computer cannot be reached.'); });
      const said = (await answer.json().catch(() => ({}))) as { version?: string; error?: string; now?: Text | null };
      if (answer.status === 409) { file.clash = { now: said.now ?? null }; return false; }
      if (!answer.ok || !said.version) throw new Failed(answer.status, said.error ?? 'Something went wrong.');
      file.version = said.version; file.saved = doc; file.dirty = !file.state.doc.eq(doc);
      if (file.dirty) this.keep(file); else drafts.put(path, null);
      return true;
    } finally { file.saving = false; this.told(); }
  }
  /** What the computer says about the files that are open. Those that are gone and lose nothing are returned. */
  heard(texts: Record<string, Text | null>, asked: { path: string; have: string }[]) {
    const gone: string[] = []; let told = false;
    for (const { path, have } of asked) {
      const file = this.files.get(path);
      if (!(path in texts) || !file || file.saving || file.version !== have) continue;
      const now = texts[path]!;
      if (file.dirty) { if (file.clash?.now?.version !== now?.version || !file.clash) { file.clash = { now }; told = true; } } else if (!now) gone.push(path); else this.take(file, now);
    }
    if (told) this.told();
    return gone;
  }
  private take(file: OpenFile, now: Text) {
    file.version = now.version; file.windows = windowsIn(now.text); file.saved = textOf(now.text); file.clash = null;
    const changes = changeTo(file.state.doc, file.saved.toString());
    if (changes) { const how = { changes, annotations: outside.of(true) }; if (this.on === file.path) this.view.dispatch(how); else file.state = file.state.update(how).state; }
    file.dirty = false; drafts.put(file.path, null); this.told();
  }
  /** Ends a clash: with what is written here, or with what is in the file. Says whether the file is still open. */
  async settle(path: string, whose: 'mine' | 'theirs') {
    const file = this.files.get(path); const clash = file?.clash;
    if (!file || !clash) return true;
    if (whose === 'theirs') { if (clash.now) { this.take(file, clash.now); return true; } this.drop(path); return false; }
    if (clash.now) file.version = clash.now.version;
    else { await ask('new', { into: folderOf(path), name: baseOf(path) }); file.version = (await ask<Text>(`text?${new URLSearchParams({ path })}`)).version; }
    file.clash = null;
    await this.save(path);
    return true;
  }
  /** Lets go of a file, and of what was not saved of it. */
  drop(path: string) { if (this.on === path) this.on = null; this.files.delete(path); drafts.put(path, null); this.told(); }
  /** Lets go of everything else that is saved. */
  tidy(stay: (path: string) => boolean) { for (const file of [...this.files.values()]) if (!file.dirty && file.path !== this.on && !stay(file.path)) this.files.delete(file.path); }
  /** After something got another name. */
  moved(other: (path: string) => string) {
    for (const file of [...this.files.values()]) { const to = other(file.path); if (to === file.path) continue; this.files.delete(file.path); drafts.put(file.path, null); if (this.on === file.path) this.on = to; file.path = to; this.files.set(to, file); this.keep(file); }
    this.told();
  }
  end() { this.assist.end(); this.keepAll(); clearTimeout(this.later); this.view.destroy(); }
}

// ---------- old and new lines in one text
class Quiet extends WidgetType {
  readonly count: number; readonly open: () => void;
  constructor(count: number, open: () => void) { super(); this.count = count; this.open = open; }
  override eq(other: Quiet) { return other.count === this.count; }
  toDOM() { const b = document.createElement('button'); b.type = 'button'; b.className = 'quiet-lines'; b.textContent = `Show ${this.count} more lines`; b.onclick = this.open; return b; }
  override ignoreEvent() { return true; }
}
/** Shows a woven text. It is only for reading. */
export function showWoven(parent: HTMLElement, name: string, { text, lines, quiet }: Woven, wraps: boolean) {
  const kind = (n: number) => { const l = lines[n - 1]; return !l || (l.was && l.is) ? '' : l.is ? 'plus' : 'minus'; };
  const opened = StateEffect.define<number>();
  const doc = textOf(text); const build = new RangeSetBuilder<Decoration>(); const beside = new RangeSetBuilder<GutterMarker>();
  const marks = { plus: new Mark('plus'), minus: new Mark('minus') };
  for (let n = 1; n <= doc.lines; n++) { const k = kind(n); if (k) { const { from } = doc.line(n); build.add(from, from, Decoration.line({ class: k })); beside.add(from, from, marks[k]); } }
  const [rows, gutters] = [build.finish(), beside.finish()];
  let view: EditorView;
  const hidden = StateField.define({
    create: () => Decoration.set(quiet.map(([from, to], i) => Decoration.replace({ widget: new Quiet(to - from + 1, () => view.dispatch({ effects: opened.of(i) })), block: true, part: i }).range(doc.line(from).from, doc.line(to).to))),
    update: (all, tr) => { for (const e of tr.effects) if (e.is(opened)) all = all.update({ filter: (_, __, d) => (d.spec as { part: number }).part !== e.value }); return all; },
    provide: (f) => EditorView.decorations.from(f),
  });
  view = new EditorView({ parent, state: EditorState.create({ doc, extensions: [looks, colour.of([]), wrapOf(wraps), modeOf(false), hidden, EditorView.decorations.of(rows), lineNumberMarkers.of(gutters), lineNumbers({ formatNumber: (n) => String(lines[n - 1]?.is ?? lines[n - 1]?.was ?? '') })] }) });
  void languageFor(name)?.load().then((support) => view.dispatch({ effects: colour.reconfigure(support) }), () => {});
  return view;
}
