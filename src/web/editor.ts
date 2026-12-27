import { type CompletionContext, autocompletion, completionKeymap, completionStatus, startCompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentLess, indentMore, undo } from '@codemirror/commands';
import { insertNewlineContinueMarkup, markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, indentUnit, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, search, searchKeymap, setSearchQuery } from '@codemirror/search';
import { Annotation, ChangeSet, Compartment, EditorSelection, EditorState, Facet, Prec, type Range, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, type Panel, ViewPlugin, type ViewUpdate, WidgetType, keymap, placeholder } from '@codemirror/view';
import type { SyntaxNode, SyntaxNodeRef } from '@lezer/common';
import { tags as t } from '@lezer/highlight';
import type { MarkdownConfig, MarkdownParser } from '@lezer/markdown';
import { type Link, isAway } from '../shared/notes.ts';

/** What the editor asks the window around it. */
export interface Around {
  /** Whether there is a note with this name. */
  exists(name: string): boolean;
  /** The address of a picture, or null when it is not on this computer. */
  picture(target: string): string | null;
  follow(link: Pick<Link, 'kind' | 'target'>): void;
  /** Names of other notes, for the list that opens after "[[". */
  names(): { label: string; detail?: string; apply?: string }[];
  changed(): void;
  focus(on: boolean): void;
  pictures(files: File[]): void;
  /** The cursor wants to go up from the first line. */
  above(): void;
}

// ---------- [[Links]] are not part of Markdown itself
const Named: MarkdownConfig = {
  defineNodes: ['NamedLink', 'NamedMark'],
  parseInline: [{
    name: 'NamedLink', before: 'Link',
    parse(cx, next, pos) {
      if (next !== 91 || cx.char(pos + 1) !== 91) return -1;
      const inside = /^\[\[([^[\]\n]+)\]\]/.exec(cx.slice(pos, cx.end))?.[1];
      if (!inside) return -1;
      const end = pos + inside.length + 4; const bar = inside.indexOf('|');
      return cx.addElement(cx.elt('NamedLink', pos, end, [cx.elt('NamedMark', pos, pos + 2 + (bar < 0 ? 0 : bar + 1)), cx.elt('NamedMark', end - 2, end)]));
    },
  }],
};
const parser = markdown({ base: markdownLanguage, extensions: [Named], codeLanguages: languages, completeHTMLTags: false, pasteURLAsLink: true });
const inline = (markdownLanguage.parser as MarkdownParser).configure([Named]);

const colours = HighlightStyle.define([
  { tag: t.strong, class: 't-strong' }, { tag: t.emphasis, class: 't-em' }, { tag: t.strikethrough, class: 't-gone' },
  { tag: [t.processingInstruction, t.contentSeparator, t.url, t.labelName], class: 't-mark' }, { tag: [t.comment, t.meta], class: 't-comment' },
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.tagName, t.definitionKeyword], class: 't-key' }, { tag: [t.string, t.special(t.string), t.regexp, t.inserted], class: 't-string' },
  { tag: [t.number, t.bool, t.null, t.atom, t.deleted], class: 't-number' }, { tag: [t.function(t.variableName), t.function(t.propertyName), t.propertyName, t.macroName], class: 't-name' }, { tag: [t.typeName, t.className, t.namespace, t.attributeName], class: 't-type' },
]);

// ---------- which way a line runs
const ARABIC = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/g; const LETTER = /\p{L}/gu;
/** By its letters and not only by the first one: an Arabic sentence can begin with an English word. */
export function runs(text: string): 'rtl' | 'ltr' | null {
  const all = text.match(LETTER)?.length ?? 0;
  return all ? ((text.match(ARABIC)?.length ?? 0) * 3 > all ? 'rtl' : 'ltr') : null;
}

// ---------- pieces that stand in for the text
class Sign extends WidgetType {
  readonly kind: 'dot' | 'open' | 'done';
  constructor(kind: Sign['kind']) { super(); this.kind = kind; }
  override eq(other: Sign) { return other.kind === this.kind; }
  toDOM() {
    const el = document.createElement('span');
    el.className = `sign ${this.kind}`;
    if (this.kind !== 'dot') { el.setAttribute('role', 'checkbox'); el.setAttribute('aria-checked', String(this.kind === 'done')); el.innerHTML = '<i><svg viewBox="0 0 20 20"><path d="M4.500 10.500l3.500 3.500 7.500-8"/></svg></i>'; }
    return el;
  }
  override ignoreEvent() { return false; }
}
class Shown extends WidgetType {
  readonly src: string; readonly alt: string;
  constructor(src: string, alt: string) { super(); this.src = src; this.alt = alt; }
  override eq(other: Shown) { return other.src === this.src && other.alt === this.alt; }
  toDOM(view: EditorView) {
    const el = document.createElement('span'); const img = new Image();
    el.className = 'shown';
    img.alt = this.alt; img.src = this.src; img.draggable = false;
    img.onload = () => view.requestMeasure();
    img.onerror = () => { el.textContent = this.alt ? `This picture is not there: ${this.alt}` : 'This picture is not there.'; el.classList.add('missing'); view.requestMeasure(); };
    el.append(img);
    return el;
  }
  override ignoreEvent() { return false; }
}

/** The text of one cell, with bold words, code and links. */
function pour(into: HTMLElement, text: string) {
  const walk = (node: SyntaxNode, el: HTMLElement, from: number, to: number) => {
    let at = from;
    const plain = (end: number) => { if (end > at) el.append(text.slice(at, end)); at = Math.max(at, end); };
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.to <= from || child.from >= to) continue;
      const tag = { StrongEmphasis: 'b', Emphasis: 'i', Strikethrough: 's', InlineCode: 'code', Link: 'span', NamedLink: 'span' }[child.name];
      if (/Mark$/.test(child.name)) { plain(child.from); at = child.to; continue; }
      if (child.name === 'Escape') { plain(child.from); at = child.from + 1; plain(child.to); continue; }
      if (!tag) { if (child.name === 'Paragraph') { plain(child.from); walk(child, el, child.from, child.to); at = child.to; } continue; }
      plain(child.from);
      const link = linkOf(child, (a, b) => text.slice(a, b));
      const inner = document.createElement(tag);
      if (link) { inner.className = 'link'; inner.dataset.to = link.target; inner.dataset.kind = link.kind; }
      walk(child, inner, link?.from ?? child.from, link?.to ?? child.to);
      el.append(inner);
      at = child.to;
    }
    plain(to);
  };
  walk(inline.parse(text).topNode, into, 0, text.length);
}
const cellsOf = (row: string) => { const out: { text: string; at: number }[] = []; const start = /^\s*\|?/.exec(row)![0].length; let at = start; let code = false; for (let i = start; i <= row.length; i++) { const c = row[i]; if (c === '\\') { i++; continue; } if (c === '`') code = !code; if (c === undefined || (c === '|' && !code)) { const raw = row.slice(at, i); if (c !== undefined || raw.trim()) out.push({ text: raw.trim().replace(/\\\|/g, '|'), at: at + raw.length - raw.trimStart().length }); at = i + 1; } } return out; };
class Table extends WidgetType {
  readonly text: string;
  constructor(text: string) { super(); this.text = text; }
  override eq(other: Table) { return other.text === this.text; }
  toDOM(view: EditorView) {
    const box = document.createElement('div'); const table = document.createElement('table');
    box.className = 'table'; box.dir = runs(this.text) ?? 'ltr';
    const rows = this.text.split('\n'); const sides = cellsOf(rows[1] ?? '').map(({ text }) => (/^:-+:$/.test(text) ? 'center' : text.endsWith(':') ? 'end' : text.startsWith(':') ? 'start' : ''));
    let start = 0;
    rows.forEach((row, y) => {
      const from = start; start += row.length + 1;
      if (y === 1) return;
      const tr = table.insertRow(); const cells = cellsOf(row);
      sides.forEach((side, x) => { const cell = document.createElement(y ? 'td' : 'th'); cell.style.textAlign = side; cell.dataset.at = String(from + (cells[x]?.at ?? row.length)); pour(cell, cells[x]?.text ?? ''); tr.append(cell); });
    });
    box.append(table);
    box.addEventListener('mousedown', (e) => {
      const cell = (e.target as Element).closest<HTMLElement>('[data-at]');
      if (!cell || view.state.facet(reading) || (e.target as Element).closest('[data-to]')) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, view.posAtDOM(box) + Number(cell.dataset.at)) } });
      view.focus();
    });
    return box;
  }
  override ignoreEvent(e: Event) { return !(e.target as Element).closest?.('[data-to]'); }
}

// ---------- how the text looks: signs only on the line that is being written
const reading = Facet.define<boolean, boolean>({ combine: (all) => all.some(Boolean) });
const again = StateEffect.define<null>();
const setFocus = StateEffect.define<boolean>();
const focused = StateField.define<boolean>({ create: () => false, update: (was, tr) => { for (const e of tr.effects) if (e.is(setFocus)) return e.value; return was; } });
/** Whether somebody is writing between these places. */
function writing(state: EditorState, from: number, to: number) {
  if (state.facet(reading) || !state.field(focused)) return false;
  const [a, b] = [state.doc.lineAt(from).from, state.doc.lineAt(Math.min(to, state.doc.length)).to];
  return state.selection.ranges.some((r) => r.from <= b && r.to >= a);
}
const within = (state: EditorState, from: number, to: number) => !state.facet(reading) && state.field(focused) && state.selection.ranges.some((r) => (r.empty ? r.head >= from && r.head < to : r.from < to && r.to > from));

/** Where a link leads, and which part of it is shown. */
function linkOf(node: SyntaxNode | SyntaxNodeRef, slice: (from: number, to: number) => string) {
  const n = 'node' in node ? node.node : node;
  if (n.name === 'NamedLink') { const marks = n.getChildren('NamedMark'); return { kind: 'name' as const, target: slice(n.from + 2, n.to - 2).split('|')[0]!, from: marks[0]!.to, to: marks[1]!.from }; }
  const url = n.getChild('URL');
  if (!['Link', 'Image'].includes(n.name) || !url) return null;
  const marks = n.getChildren('LinkMark');
  return { kind: 'path' as const, target: slice(url.from, url.to).replace(/^<|>$/g, ''), from: marks[0]!.to, to: marks[1]!.from };
}

const tablesIn = (state: EditorState) => {
  const out: Range<Decoration>[] = [];
  syntaxTree(state).iterate({ enter: (node) => {
    if (node.name === 'Table') { const line = state.doc.lineAt(node.from); if (line.from === node.from && !writing(state, node.from, node.to)) out.push(Decoration.replace({ widget: new Table(state.sliceDoc(node.from, node.to)), block: true }).range(line.from, state.doc.lineAt(node.to).to)); return false; }
    return ['Document', 'Blockquote'].includes(node.name);
  } });
  return Decoration.set(out);
};
/** Pieces that change the height of the text have to be known before it is laid out. */
const tables = StateField.define<DecorationSet>({
  create: tablesIn,
  update: (was, tr) => (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(setFocus)) || tr.reconfigured || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? tablesIn(tr.state) : was),
  provide: (field) => EditorView.decorations.from(field),
});

const hidden = Decoration.replace({});
function dress(view: EditorView, around: Around) {
  const { state } = view; const { doc } = state;
  const out: Range<Decoration>[] = []; const whole: Range<Decoration>[] = [];
  const lines = new Map<number, { classes: Set<string>; depth?: number; code?: boolean }>();
  const line = (at: number) => { let l = lines.get(at); if (!l) { l = { classes: new Set() }; lines.set(at, l); } return l; };
  const each = (from: number, to: number, act: (l: { from: number; to: number; text: string }, i: number) => void) => { for (let at = from, i = 0; at <= to; i++) { const l = doc.lineAt(at); act(l, i); at = l.to + 1; } };
  const hide = (from: number, to: number) => { if (to > from) out.push(hidden.range(from, to)); };
  const spaceAfter = (at: number) => (/[ \t]/.test(doc.sliceString(at, at + 1)) ? at + 1 : at);
  const slice = (a: number, b: number) => doc.sliceString(a, b);
  const link = (from: number, to: number, kind: string, target: string, missing = false) => { if (to > from) out.push(Decoration.mark({ class: missing ? 'link missing' : 'link', attributes: { 'data-to': target, 'data-kind': kind } }).range(from, to)); };

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({ from, to, enter: (node) => {
      const busy = () => writing(state, node.from, node.to);
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name);
      if (heading) { each(node.from, node.to, (l) => line(l.from).classes.add(`h h${heading[1]}`)); return; }
      switch (node.name) {
        case 'HeaderMark': if (!writing(state, node.from, node.to)) hide(node.from, spaceAfter(node.to)); return;
        case 'EmphasisMark': case 'StrikethroughMark': case 'CodeMark': case 'NamedMark': case 'SubscriptMark': case 'SuperscriptMark':
          if (node.name === 'CodeMark' && node.node.parent?.name === 'FencedCode') return;
          if (!busy()) hide(node.from, node.to); return;
        case 'Escape': if (!busy()) hide(node.from, node.from + 1); return;
        case 'InlineCode': out.push(Decoration.mark({ class: 'code', attributes: { dir: 'ltr' } }).range(node.from, node.to)); return;
        case 'QuoteMark': if (!busy()) hide(node.from, spaceAfter(node.to)); return;
        case 'Blockquote': each(node.from, node.to, (l) => line(l.from).classes.add('quote')); return;
        case 'HorizontalRule': if (!busy()) { line(doc.lineAt(node.from).from).classes.add('rule'); hide(node.from, node.to); } return;
        case 'Table': each(node.from, node.to, (l) => { line(l.from).classes.add('mono'); }); return;
        case 'CodeBlock': each(node.from, node.to, (l, i) => { const it = line(l.from); it.code = true; it.classes.add('src'); if (!i) it.classes.add('first'); if (l.to >= node.to) it.classes.add('last'); }); return;
        case 'FencedCode': {
          const marks = node.node.getChildren('CodeMark'); const last = doc.lineAt(node.to).from; const closed = marks.length > 1 && doc.lineAt(marks.at(-1)!.from).from === last; const open = busy();
          each(node.from, node.to, (l, i) => {
            const it = line(l.from); it.code = true; it.classes.add('src');
            if (!i) it.classes.add('first'); if (l.from === last) it.classes.add('last');
            if (!open && (!i || (closed && l.from === last))) { it.classes.add('fence'); hide(l.from, l.to); }
          });
          return;
        }
        case 'ListItem': {
          const mark = node.node.getChild('ListMark')!; const task = node.node.getChild('Task')?.getChild('TaskMarker');
          let depth = 0; for (let up: SyntaxNode | null = node.node; up; up = up.parent) if (up.name === 'ListItem') depth++;
          const first = doc.lineAt(node.from); const content = spaceAfter(mark.to) - first.from; const done = task && /x/i.test(slice(task.from, task.to));
          each(node.from, node.to, (l, i) => {
            const it = line(l.from); it.depth = depth;
            it.classes.delete('item'); it.classes.add(i ? 'under' : 'item'); if (!i) it.classes.delete('under');
            if (!i && done) it.classes.add('checked');
            const space = i ? /^[ \t]*/.exec(l.text.slice(0, content))![0].length : /[ \t]*$/.exec(l.text.slice(0, mark.from - l.from))![0].length;
            const start = i ? l.from : mark.from - space;
            if (space) whole.push(hidden.range(start, start + space));
          });
          const end = spaceAfter((task ?? mark).to);
          if (within(state, mark.from, end)) return;
          if (task || node.node.parent?.name === 'BulletList') out.push(Decoration.replace({ widget: new Sign(task ? (done ? 'done' : 'open') : 'dot') }).range(mark.from, end));
          else out.push(Decoration.mark({ class: 'sign number' }).range(mark.from, end));
          return;
        }
        case 'Image': case 'Link': case 'NamedLink': {
          const found = linkOf(node, slice);
          if (!found) return;
          const open = busy(); const text = slice(found.from, found.to);
          if (node.name === 'Image') {
            const src = around.picture(found.target);
            if (src) { const widget = new Shown(src, text); out.push(open ? Decoration.widget({ widget, side: 1 }).range(node.to) : Decoration.replace({ widget }).range(node.from, node.to)); return false; }
          }
          // Pictures from the web are not loaded: it would tell somebody there that this note is being read.
          if (!open) { if (node.name !== 'NamedLink') { hide(node.from, found.from); hide(found.to, node.to); } if (!text) { hide(node.from, node.to); return false; } }
          link(found.from, found.to, found.kind, found.target, found.kind === 'name' && !around.exists(found.target));
          return;
        }
        case 'Autolink': if (!busy()) { hide(node.from, node.from + 1); hide(node.to - 1, node.to); } return;
        case 'URL': if (!['Link', 'Image', 'LinkReference'].includes(node.node.parent?.name ?? '')) { const url = slice(node.from, node.to); link(node.from, node.to, 'path', isAway(url) ? url : /^[^\s/]+@[^\s/]+$/.test(url) ? `mailto:${url}` : `https://${url}`); } return;
        default:
      }
    } });
    // The way each line runs. One without letters goes along with the one before it.
    let way: 'rtl' | 'ltr' | null = null;
    const start = doc.lineAt(from).number;
    for (let n = start - 1; n > Math.max(0, start - 40) && !way; n--) way = runs(doc.line(n).text);
    each(from, to, (l) => {
      const it = line(l.from);
      if (!it.code && !l.text.trim() && !writing(state, l.from, l.from)) it.classes.add('blank');
      if (!it.code) way = runs(l.text.replace(/`[^`]*`|\]\([^)]*\)|https?:\S+/g, '')) ?? way;
      out.push(Decoration.line({ class: [...it.classes].join(' '), attributes: { dir: it.code ? 'ltr' : (way ?? 'ltr'), ...(it.depth && { style: `--depth:${it.depth}` }) } }).range(l.from));
    });
  }
  return { all: Decoration.set([...out, ...whole], true), whole: Decoration.set(whole, true) };
}

// ---------- looking for words in this text
function finderPanel(view: EditorView): Panel {
  const dom = document.createElement('div'); dom.className = 'seek';
  const input = Object.assign(document.createElement('input'), { type: 'search', placeholder: 'Find in this note', value: getSearchQuery(view.state).search }); input.setAttribute('main-field', 'true'); input.setAttribute('aria-label', 'Find in this note');
  const act = (label: string, path: string, run: (view: EditorView) => boolean) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'tool'; b.setAttribute('aria-label', label); b.innerHTML = `<svg viewBox="0 0 20 20"><path d="${path}"/></svg>`; b.onclick = () => { run(view); }; return b; };
  input.oninput = () => {
    const query = new SearchQuery({ search: input.value, literal: true }); const { state } = view;
    // From where the cursor is, so that one more letter stays at the same place, and then from the top.
    const next = (from: number) => { const step = query.getCursor(state, from).next(); return step.done ? null : step.value; };
    const found = query.valid ? next(state.selection.main.from) ?? next(0) : null;
    view.dispatch({ effects: setSearchQuery.of(query), ...(found && { selection: { anchor: found.from, head: found.to }, scrollIntoView: true, userEvent: 'select.search' }) });
  };
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); (e.shiftKey ? findPrevious : findNext)(view); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSearchPanel(view); view.focus(); } };
  dom.append(input, act('Previous', 'M5 12l5-5 5 5', findPrevious), act('Next', 'M5 8l5 5 5-5', findNext), act('Close', 'M6 6l8 8M14 6l-8 8', (v) => { v.focus(); return closeSearchPanel(v); }));
  return { dom, top: true, mount: () => input.select() };
}

// ---------- writing
const lineOf = (state: EditorState) => { const { from, to } = state.selection.main; const out = []; for (let at = from; at <= to;) { const l = state.doc.lineAt(at); out.push(l); at = l.to + 1; } return out; };
const inside = (state: EditorState, what: RegExp) => { for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(state.selection.main.head, -1); n; n = n.parent) if (what.test(n.name)) return true; return false; };
/** Puts signs around the chosen words, or takes them away again. */
const around = (sign: string) => (view: EditorView) => {
  const { state } = view; const n = sign.length;
  view.dispatch(state.changeByRange((r) => {
    const range = r.empty ? (state.wordAt(r.head) ?? r) : r;
    const is = (a: number, b: number) => a >= 0 && state.sliceDoc(a, b) === sign;
    if (is(range.from - n, range.from) && is(range.to, range.to + n)) return { changes: [{ from: range.from - n, to: range.from }, { from: range.to, to: range.to + n }], range: r.empty ? EditorSelection.cursor(r.head - n) : EditorSelection.range(range.from - n, range.to - n) };
    return { changes: [{ from: range.from, insert: sign }, { from: range.to, insert: sign }], range: r.empty ? EditorSelection.cursor(r.head + n) : EditorSelection.range(range.from + n, range.to + n) };
  }), { userEvent: 'input', scrollIntoView: true });
  return true;
};
const BEGIN = /^(\s*)(#{1,6} |(?:[-*+]|\d+[.)]) (?:\[[ xX]\] )?)?/;
/** Gives the chosen lines another beginning. */
const begin = (next: (now: string) => string) => (view: EditorView) => {
  const { state } = view; const all = lineOf(state); const some = all.length > 1 ? all.filter((l) => l.text.trim()) : all;
  const wanted = next(BEGIN.exec(some[0]?.text ?? '')?.[2] ?? '');
  const changes = ChangeSet.of(some.map((l) => { const m = BEGIN.exec(l.text)!; const from = l.from + m[1]!.length; return { from, to: from + (m[2]?.length ?? 0), insert: wanted }; }), state.doc.length);
  view.dispatch({ changes, selection: state.selection.map(changes, 1), userEvent: 'input', scrollIntoView: true });
  return true;
};
export const write = {
  bold: around('**'), italic: around('*'), undo,
  heading: begin((now) => (now === '## ' ? '### ' : now === '### ' ? '' : '## ')),
  bullets: begin((now) => (/^[-*+] $/.test(now) ? '' : '- ')),
  check: begin((now) => (now.includes('[') ? '' : '- [ ] ')),
  link: (view: EditorView) => { const { from, to } = view.state.selection.main; view.dispatch({ changes: [{ from, insert: '[[' }, ...(to > from ? [{ from: to, insert: ']]' }] : [])], selection: { anchor: to + (to > from ? 4 : 2) }, userEvent: 'input' }); if (to === from) startCompletion(view); return true; },
  /** On a line of its own. */
  picture: (view: EditorView, address: string) => { const l = view.state.doc.lineAt(view.state.selection.main.head); const empty = !l.text.trim(); const insert = `${empty ? '' : '\n\n'}![](${address})\n`; const from = empty ? l.from : l.to; view.dispatch({ changes: { from, to: l.to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input', scrollIntoView: true }); },
};
const tab = (view: EditorView) => { if (inside(view.state, /^ListItem$/)) return indentMore(view); if (inside(view.state, /Code$/)) view.dispatch(view.state.replaceSelection('  '), { userEvent: 'input' }); return true; };

const outside = Annotation.define<boolean>();
const mode = new Compartment();
const modeOf = (on: boolean) => [reading.of(on), EditorState.readOnly.of(on), EditorView.editable.of(!on), EditorView.contentAttributes.of(on ? { tabindex: '0', 'aria-label': 'Note' } : { 'aria-label': 'Note', spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' })];

/** Goes on with the list. On an empty item it ends the list, with the empty line that Markdown needs before other words. */
function enter(view: EditorView): boolean {
  if (completionStatus(view.state) === 'active') return false;
  const here = () => view.state.doc.lineAt(view.state.selection.main.head);
  const ends = /^\s*(>\s*)*([-*+]|\d+[.)])?(\s+\[[ xX]\])?\s*$/.test(here().text) && here().text.trim() !== '';
  if (!insertNewlineContinueMarkup(view)) return false;
  const line = here();
  if (ends && !line.text.trim() && line.number > 1 && view.state.doc.line(line.number - 1).text.trim()) view.dispatch(view.state.replaceSelection('\n'), { userEvent: 'input' });
  return true;
}

export class Editor {
  readonly view: EditorView;
  private readonly around: Around;
  constructor(parent: HTMLElement, around: Around) { this.around = around; this.view = new EditorView({ parent }); }
  private extensions(on: boolean) {
    const calls = this.around;
    const looks = ViewPlugin.define((view) => { let made = dress(view, calls); return { get all() { return made.all; }, get whole() { return made.whole; }, update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged || u.selectionSet || u.transactions.some((tr) => tr.reconfigured || tr.effects.some((e) => e.is(again) || e.is(setFocus))) || syntaxTree(u.state) !== syntaxTree(u.startState)) made = dress(u.view, calls); } }; }, {
      decorations: (v) => v.all, provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.whole ?? Decoration.none),
    });
    /** A tap on a link or a box does what it says. While its line is being written, a link is only text. */
    const press = (target: EventTarget | null, view: EditorView, act: boolean, meta = false) => {
      const el = target instanceof Element ? target : null;
      const box = el?.closest('.sign.open, .sign.done');
      if (box) {
        if (act) { const from = view.posAtDOM(box); const at = view.state.sliceDoc(from, from + 40).search(/\[[ xX]\]/); if (at >= 0) view.dispatch({ changes: { from: from + at + 1, to: from + at + 2, insert: box.classList.contains('done') ? ' ' : 'x' }, userEvent: 'input' }); }
        return true;
      }
      const link = el?.closest<HTMLElement>('[data-to]');
      if (!link) return false;
      const at = view.posAtDOM(link);
      if (!meta && !link.closest('table') && writing(view.state, at, at)) return false;
      if (act) calls.follow({ kind: link.dataset.kind as Link['kind'], target: link.dataset.to! });
      return true;
    };
    let touch: { x: number; y: number } | null = null;
    const files = (data: DataTransfer | null) => [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/'));
    return [
      mode.of(modeOf(on)), focused, EditorView.focusChangeEffect.of((_, now) => setFocus.of(now)), tables, looks, parser, syntaxHighlighting(colours),
      history(), indentUnit.of('    '), EditorView.lineWrapping, EditorView.perLineTextDirection.of(true), search({ createPanel: finderPanel, top: true }),
      placeholder('Write here. Type [[ to link another note.'),
      autocompletion({ icons: false, override: [(cx: CompletionContext) => { const before = cx.matchBefore(/\[\[[^[\]\n|]*/); return before && { from: before.from + 2, options: calls.names().map((n) => ({ label: n.label, ...(n.detail && { detail: n.detail }), apply: (view, _, from, to) => { const closed = view.state.sliceDoc(to, to + 2) === ']]'; const name = n.apply ?? n.label; view.dispatch({ changes: { from, to, insert: name + (closed ? '' : ']]') }, selection: { anchor: from + name.length + 2 }, userEvent: 'input.complete' }); } })), validFor: /^[^[\]\n|]*$/ }; }] }),
      Prec.highest(keymap.of([{ key: 'Enter', run: enter }])),
      keymap.of([
        { key: 'ArrowUp', run: (view) => { const { main } = view.state.selection; if (!main.empty || view.state.doc.lineAt(main.head).number > 1 || view.moveVertically(main, false).head !== main.head && view.coordsAtPos(main.head)!.top - view.coordsAtPos(0)!.top > 5) return false; calls.above(); return true; } },
        { key: 'Mod-b', run: write.bold }, { key: 'Mod-i', run: write.italic, preventDefault: true }, { key: 'Mod-k', run: write.link }, { key: 'Tab', run: tab, shift: (view) => (inside(view.state, /^ListItem$/) ? indentLess(view) : true) },
        ...completionKeymap, ...searchKeymap, ...historyKeymap, ...defaultKeymap,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !u.transactions.every((tr) => !tr.docChanged || tr.annotation(outside))) calls.changed();
        if (u.focusChanged) calls.focus(u.view.hasFocus);
      }),
      EditorView.domEventHandlers({
        mousedown: (e, view) => { if (e.button || !press(e.target, view, false, e.metaKey || e.ctrlKey)) return false; e.preventDefault(); return true; },
        click: (e, view) => press(e.target, view, true, e.metaKey || e.ctrlKey),
        touchstart: (e) => { const p = e.touches[0]; touch = p && e.touches.length === 1 ? { x: p.clientX, y: p.clientY } : null; return false; },
        // Before the browser puts the cursor there and brings up the keyboard.
        touchend: (e, view) => { const p = e.changedTouches[0]; if (!touch || !p || Math.hypot(p.clientX - touch.x, p.clientY - touch.y) > 9 || !press(e.target, view, true)) return false; e.preventDefault(); return true; },
        paste: (e) => { const found = files(e.clipboardData); if (!found.length || e.clipboardData?.getData('text/plain')) return false; e.preventDefault(); calls.pictures(found); return true; },
        drop: (e, view) => { const found = files(e.dataTransfer); if (!found.length) return false; e.preventDefault(); const at = view.posAtCoords({ x: e.clientX, y: e.clientY }); if (at !== null) view.dispatch({ selection: { anchor: at } }); calls.pictures(found); return true; },
      }),
    ];
  }

  /** Shows another note, with nothing to undo from the one before. */
  show(text: string, on: boolean) { this.view.setState(EditorState.create({ doc: text, extensions: this.extensions(on) })); }
  get text() { return this.view.state.doc.toString(); }
  /** Only what differs is changed, so that the cursor stays where it is. */
  replace(text: string) {
    const now = this.text; if (now === text) return;
    let [a, b] = [0, 0]; const most = Math.min(now.length, text.length);
    while (a < most && now[a] === text[a]) a++;
    while (b < most - a && now[now.length - 1 - b] === text[text.length - 1 - b]) b++;
    this.view.dispatch({ changes: { from: a, to: now.length - b, insert: text.slice(a, text.length - b) }, annotations: outside.of(true) });
  }
  setReading(on: boolean) { if (this.view.state.facet(reading) !== on) this.view.dispatch({ effects: mode.reconfigure(modeOf(on)) }); }
  /** Other notes came or went, so links may look different. */
  refresh() { this.view.dispatch({ effects: again.of(null) }); }
  /** Goes to a heading, or to the first place with these words. */
  jump(to: { heading: string } | { words: string }) {
    const { state } = this.view; const slug = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
    let at = -1;
    if ('words' in to) at = this.text.normalize('NFC').toLowerCase().indexOf(to.words.normalize('NFC').toLowerCase());
    else for (let n = 1; n <= state.doc.lines && at < 0; n++) { const l = state.doc.line(n); if (/^#{1,6} /.test(l.text) && slug(l.text) === slug(to.heading)) at = l.from; }
    if (at >= 0) this.view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'start', yMargin: 24 }) });
  }
  end() { this.view.destroy(); }
}
