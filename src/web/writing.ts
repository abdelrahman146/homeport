import { HighlightStyle } from '@codemirror/language';
import { SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, setSearchQuery } from '@codemirror/search';
import { Annotation, type Text } from '@codemirror/state';
import type { EditorView, Panel } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

/** What the editors of Notes and Code share. */
export const colours = HighlightStyle.define([
  { tag: t.strong, class: 't-strong' }, { tag: t.emphasis, class: 't-em' }, { tag: t.strikethrough, class: 't-gone' },
  { tag: [t.processingInstruction, t.contentSeparator, t.url, t.labelName], class: 't-mark' }, { tag: [t.comment, t.meta], class: 't-comment' },
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.tagName, t.definitionKeyword], class: 't-key' }, { tag: [t.string, t.special(t.string), t.regexp, t.inserted], class: 't-string' },
  { tag: [t.number, t.bool, t.null, t.atom, t.deleted], class: 't-number' }, { tag: [t.function(t.variableName), t.function(t.propertyName), t.propertyName, t.macroName], class: 't-name' }, { tag: [t.typeName, t.className, t.namespace, t.attributeName], class: 't-type' },
]);

/** Marks what came from the file, and was not written here. */
export const outside = Annotation.define<boolean>();
/** Only what differs is changed, so that the cursor stays where it is. */
export function changeTo(doc: Text, text: string) {
  const now = doc.toString(); if (now === text) return null;
  let [a, b] = [0, 0]; const most = Math.min(now.length, text.length);
  while (a < most && now[a] === text[a]) a++;
  while (b < most - a && now[now.length - 1 - b] === text[text.length - 1 - b]) b++;
  return { from: a, to: now.length - b, insert: text.slice(a, text.length - b) };
}

/** Looks for words in the text. */
export const finderPanel = (label: string) => (view: EditorView): Panel => {
  const dom = document.createElement('div'); dom.className = 'seek';
  const input = Object.assign(document.createElement('input'), { type: 'search', placeholder: label, value: getSearchQuery(view.state).search }); input.setAttribute('main-field', 'true'); input.setAttribute('aria-label', label);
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
};
