import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Context, Hono } from 'hono';
import type { About, Asking, Expects, Extra, Offer, Offers, Place, Problem, Sent, Span, Spot, Words } from '../shared/help.ts';
import { languageOf } from '../shared/languages.ts';
import { Refused, isIn, said, whole } from './disk.ts';
import { userEnv } from './env.ts';
import { type HelperId, NODE_TYPES, PROGRAMS, helped, install } from './helpers.ts';
import { log } from './log.ts';
import { Talk, Unanswered } from './lsp.ts';
import { paths } from './paths.ts';

// ---------- the parts of the protocol that are used
interface Range { start: { line: number; character: number }; end: { line: number; character: number } }
type Markup = string | { language?: string; value: string } | { kind: string; value: string };
interface Diagnostic { range: Range; severity?: number; tags?: number[]; message: string | { value: string } }
interface Edit { range: Range; newText: string }
interface Item { label: string; kind?: number; detail?: string; labelDetails?: { description?: string }; documentation?: Markup; sortText?: string; filterText?: string; insertText?: string; preselect?: boolean; textEdit?: Edit | { newText: string; insert: Range }; additionalTextEdits?: Edit[] }
interface Signature { label: string; documentation?: Markup; parameters?: { label: string | [number, number]; documentation?: Markup }[]; activeParameter?: number }
interface Abilities { diagnosticProvider?: unknown; completionProvider?: { resolveProvider?: boolean } }

const MOST = 3; const IDLE = 10 * 60_000; const LARGEST = 1_500_000;
const KINDS: Record<number, string> = { 2: 'method', 3: 'function', 4: 'constructor', 5: 'field', 6: 'variable', 7: 'class', 8: 'interface', 9: 'module', 10: 'property', 12: 'value', 13: 'enum', 14: 'keyword', 17: 'file', 19: 'folder', 20: 'value', 21: 'constant', 22: 'struct', 25: 'type' };
const ABILITIES = {
  general: { positionEncodings: ['utf-16'] },
  workspace: { configuration: true, workspaceFolders: true, didChangeWatchedFiles: { dynamicRegistration: true } },
  textDocument: {
    synchronization: {}, diagnostic: { tagSupport: { valueSet: [1, 2] } }, definition: {}, publishDiagnostics: { tagSupport: { valueSet: [1, 2] } }, hover: { contentFormat: ['markdown', 'plaintext'] },
    completion: { contextSupport: true, completionItem: { documentationFormat: ['markdown', 'plaintext'], labelDetailsSupport: true, resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] } } },
    signatureHelp: { signatureInformation: { documentationFormat: ['markdown', 'plaintext'], activeParameterSupport: true, parameterInformation: { labelOffsetSupport: true } } },
  },
};
const uriOf = (file: string) => pathToFileURL(file).href;
const spanOf = (r: Range): Span => ({ from: { line: r.start.line, column: r.start.character }, to: { line: r.end.line, column: r.end.character } });

// ---------- the programs that run
interface Doc { text: string; language: string }
/** One program that understands one project, or the single files that belong to none. */
class Helper {
  readonly id: HelperId; readonly root: string; talk!: Talk; can: Abilities = {}; used = Date.now();
  private readonly docs = new Map<string, Doc & { version: number }>(); private count = 0;
  private readonly watched = new Map<string, fs.FSWatcher>(); private readonly touched = new Map<string, boolean>(); private soon: ReturnType<typeof setTimeout> | undefined;
  constructor(id: HelperId, root: string) { this.id = id; this.root = root; }
  async start(command: string[], env: NodeJS.ProcessEnv, ended: () => void) {
    const about = { uri: uriOf(this.root), name: path.basename(this.root) };
    this.talk = new Talk(command, { cwd: this.root, env }, (method, params) => (method === 'workspace/configuration' ? (params as { items: unknown[] }).items.map(() => null) : method === 'workspace/workspaceFolders' ? [about] : null), (code) => {
      clearTimeout(this.soon); for (const w of this.watched.values()) w.close();
      if (code) log.warn('helper.ended', { id: this.id, code, said: this.talk.said });
      ended();
    });
    const { capabilities } = await this.talk.ask<{ capabilities: Abilities }>('initialize', { processId: process.pid, clientInfo: { name: 'homeport' }, rootUri: about.uri, workspaceFolders: [about], initializationOptions: PROGRAMS[this.id].options, capabilities: ABILITIES });
    this.can = capabilities;
    this.talk.tell('initialized', {});
  }
  /** Tells what other programs do in a folder, because the helper keeps in mind what it has read. */
  watch(folder: string, deep: boolean) {
    if (this.watched.has(folder) || this.talk.over) return;
    try {
      this.watched.set(folder, fs.watch(folder, { recursive: deep, persistent: false }, (what, name) => {
        if (!name || /(^|\/)\.git(\/|$)/.test(name)) return;
        const file = path.join(folder, name); this.touched.set(file, what === 'rename' || !!this.touched.get(file));
        this.soon ??= setTimeout(() => this.tellTouched(), 150);
      }).on('error', () => {}));
    } catch { /* it cannot be watched, so it is read again when the helper starts again */ }
  }
  private tellTouched() {
    this.soon = undefined;
    const changes = [...this.touched].flatMap(([file, named]) => { const uri = uriOf(file); return !fs.existsSync(file) ? [{ uri, type: 3 }] : named ? [{ uri, type: 1 }, { uri, type: 2 }] : [{ uri, type: 2 }]; });
    this.touched.clear();
    this.talk.tell('workspace/didChangeWatchedFiles', { changes });
  }
  /** Makes the helper see exactly these texts, and every other file as it is on the computer. */
  sync(wanted: Map<string, Doc>) {
    this.used = Date.now();
    if (this.soon) { clearTimeout(this.soon); this.tellTouched(); }
    for (const uri of [...this.docs.keys()]) if (!wanted.has(uri)) { this.docs.delete(uri); this.talk.tell('textDocument/didClose', { textDocument: { uri } }); }
    for (const [uri, { text, language }] of wanted) {
      const there = this.docs.get(uri);
      if (there?.text === text) continue;
      const version = ++this.count;
      this.docs.set(uri, { text, language, version });
      if (there) this.talk.tell('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] }); else this.talk.tell('textDocument/didOpen', { textDocument: { uri, version, languageId: language, text } });
    }
  }
}
const helpers = new Map<string, Promise<Helper>>();
const falls = new Map<string, number[]>();
async function helperFor(id: HelperId, root: string): Promise<Helper> {
  const key = `${id} ${root}`; const there = helpers.get(key);
  if (there) return there;
  const recent = (falls.get(key) ?? []).filter((t) => Date.now() - t < 5 * 60_000);
  if (recent.length > 2) throw new Refused(503, `${PROGRAMS[id].name} stopped several times. The reason is in the log.`);
  const starting = (async () => {
    const env = await userEnv(); const command = PROGRAMS[id].find(env);
    if (!command) throw new Refused(503, `${PROGRAMS[id].name} is not installed.`);
    const helper = new Helper(id, root); let wanted = true;
    try { await helper.start(command, env, () => { if (helpers.get(key) !== starting) return; helpers.delete(key); if (wanted) falls.set(key, [...recent, Date.now()]); }); } catch (error) { wanted = false; helper.talk.quit(); throw error; }
    return helper;
  })();
  helpers.set(key, starting);
  starting.catch(() => { if (helpers.get(key) === starting) { helpers.delete(key); falls.set(key, [...recent, Date.now()]); } });
  void tidy();
  return starting;
}
const quit = (key: string) => { const one = helpers.get(key); helpers.delete(key); void one?.then((h) => h.talk.quit(), () => {}); };
/** They need much memory, so only a few run, and none that nobody uses. */
async function tidy() {
  const all = (await Promise.all([...helpers].map(async ([key, one]) => ({ key, used: (await one.catch(() => null))?.used ?? 0 })))).sort((a, b) => b.used - a.used);
  all.forEach(({ key, used }, i) => { if (i >= MOST || Date.now() - used > IDLE) quit(key); });
}
setInterval(() => void tidy(), 60_000).unref();

// ---------- what each page has written
const pages = new Map<string, Map<string, { stamp: number; text: string }>>();
/** Brings the texts of a page up to date. Those that cannot be are returned, and the page sends them whole. */
function take(page: string, sent: Sent[]) {
  const had = pages.get(page); const now = new Map<string, { stamp: number; text: string }>(); const lacks: string[] = [];
  for (const { path: file, stamp, was, change, text } of sent) {
    const there = had?.get(file);
    if (typeof text === 'string') now.set(file, { stamp, text });
    else if (there?.stamp === stamp) now.set(file, there);
    else if (there && change && there.stamp === was) now.set(file, { stamp, text: there.text.slice(0, change.from) + change.insert + there.text.slice(change.to) });
    else lacks.push(file);
  }
  pages.delete(page); pages.set(page, now); // the last one used is at the end
  if (pages.size > 12) pages.delete(pages.keys().next().value!);
  return { texts: now, lacks };
}

// ---------- which project a file belongs to
function above(file: string, names: string[]) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) { if (names.some((n) => fs.existsSync(path.join(dir, n)))) return dir; if (dir === path.dirname(dir)) return null; }
}
const SINGLE = path.join(paths.helpers, 'single');
const HAS_MAIN = /^func main\(/m;
/** Two programs in one folder, each a file that is run by itself. */
async function sharesFolder(file: string, text: string) {
  if (!HAS_MAIN.test(text)) return false;
  const dir = path.dirname(file); const others = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.go') && !n.endsWith('_test.go') && n !== path.basename(file)).slice(0, 300);
  for (const n of others) if (HAS_MAIN.test(await readFile(path.join(dir, n), 'utf8').catch(() => ''))) return true;
  return false;
}
const languageIdOf = (file: string) => (/\.tsx$/.test(file) ? 'typescriptreact' : /\.jsx$/.test(file) ? 'javascriptreact' : (languageOf(file)?.id ?? 'plaintext'));
/** Rules for TypeScript where a folder has none. Only the helper sees them. */
const rulesFor = (dir: string, files: string[]) => JSON.stringify({
  compilerOptions: { target: 'esnext', module: 'esnext', moduleResolution: 'bundler', moduleDetection: 'force', strict: true, noEmit: true, allowJs: true, allowImportingTsExtensions: true, resolveJsonModule: true, skipLibCheck: true, jsx: 'preserve', typeRoots: [NODE_TYPES], types: ['node'] },
  files: files.map((f) => path.relative(dir, f)),
});
/** A project may have rules and not the types of Node.js, because it runs without them. Then the helper sees the rules with ours. */
async function withNodeTypes(dir: string) {
  if (above(path.join(dir, 'x'), ['node_modules/@types/node'])) return null;
  const file = path.join(dir, 'tsconfig.json'); const text = await readFile(file, 'utf8').catch(() => '');
  if (/"(types|typeRoots)"\s*:/.test(text)) return null;
  const more = text.replace(/"compilerOptions"\s*:\s*\{(\s*\})?/, (begin, end) => `${begin.replace(/\}$/, '')} "typeRoots": ${JSON.stringify([NODE_TYPES])}, "types": ["node"]${end ? ' }' : ','}`);
  return more === text ? null : { file, text: more };
}
/** The texts for the helper, and under which name it knows each file. */
async function docsOf(id: HelperId, project: string | null, texts: Map<string, { text: string }>) {
  const docs = new Map<string, Doc>(); const names = new Map<string, string>(); const bare = new Map<string, string[]>();
  for (const [file, { text }] of texts) {
    if (languageOf(file)?.helper !== id) continue;
    let as = file;
    if (id === 'go' && !above(file, ['go.mod', 'go.work']) && (await sharesFolder(file, text))) as = path.join(SINGLE, createHash('sha256').update(file).digest('hex').slice(0, 12), path.basename(file));
    if (id === 'typescript' && !file.includes('/node_modules/')) {
      const ruled = above(file, ['tsconfig.json', 'jsconfig.json']); const rules = ruled && (await withNodeTypes(ruled));
      if (rules) docs.set(uriOf(rules.file), { text: rules.text, language: 'jsonc' });
      if (!ruled) { const dir = project && isIn(file, project) ? project : path.dirname(file); bare.set(dir, [...(bare.get(dir) ?? []), file]); }
    }
    names.set(file, uriOf(as));
    docs.set(uriOf(as), { text, language: languageIdOf(file) });
  }
  for (const [dir, files] of bare) docs.set(uriOf(path.join(dir, 'tsconfig.json')), { text: rulesFor(dir, files), language: 'jsonc' });
  return { docs, names };
}

/** Everything that is needed to ask about a file. The question has to follow without waiting for anything else. */
async function ready(c: Context) {
  const asking = (await said(c)) as Partial<Asking>;
  const file = whole(asking.path); const project = asking.project ? whole(asking.project) : null; const id = languageOf(file)?.helper;
  if (!id || !Array.isArray(asking.texts) || typeof asking.page !== 'string') throw new Refused(400, 'There is nothing to ask.');
  const { texts, lacks } = take(asking.page, asking.texts);
  if (lacks.length || !texts.has(file)) return { lacks: lacks.length ? lacks : [file] };
  if (texts.get(file)!.text.length > LARGEST) throw new Refused(413, 'This file is too large.');
  const { docs, names } = await docsOf(id, project, texts);
  const root = project ?? above(file, PROGRAMS[id].marks) ?? SINGLE;
  if (root === SINGLE) await mkdir(SINGLE, { recursive: true });
  const real = await realpath(root).catch(() => root);
  const helper = await helperFor(id, root);
  if (root === SINGLE) helper.watch(path.dirname(file), false); else helper.watch(root, true);
  const uri = names.get(file)!; const at = asking.at;
  /** The helper may know a file by another name than the page. */
  const pathOf = (given: string) => {
    if (!given.startsWith('file:')) return null;
    const there = path.normalize(fileURLToPath(given)); const same = uriOf(there);
    for (const [f, u] of names) if (u === same) return f;
    return real !== root && isIn(there, real) ? root + there.slice(real.length) : there;
  };
  const ask = async <T>(method: string, more: object = {}): Promise<T | null> => {
    for (let tries = 0; ; tries++) {
      helper.sync(docs);
      try { return await helper.talk.ask<T | null>(method, { textDocument: { uri }, ...(at && { position: { line: at.line, character: at.column } }), ...more }, c.req.raw.signal); } catch (error) {
        const code = error instanceof Unanswered ? error.code : null;
        if ((code === -32801 || code === -32802) && tries < 2) continue; // something changed while it was thinking
        if (code !== null && code !== 0) return null; // it has nothing to say about this place
        throw error;
      }
    }
  };
  return { helper, ask, pathOf, at, texts, file, page: asking.page };
}

// ---------- words
const plain = (text: string) => text.replace(/([^\n])\n(?=[^\s\-*+#>|@]|\*\*?\w)(?!\d+[.)] )/g, '$1 ').replace(/\{@\w+ ([^}]*)\}/g, '$1').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^#{1,6} +/gm, '').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/(^|[^\w*])\*([^*\n]+)\*(?!\w)/g, '$1$2').replace(/`([^`\n]*)`/g, '$1').replace(/\\([\\`*_{}[\]()#+\-.!<>])/g, '$1');
/** Takes a documentation apart into code and words, without its signs. */
export function wordsOf(all: Markup | Markup[] | undefined): Words {
  const out: Words = [];
  for (const one of Array.isArray(all) ? all : all ? [all] : []) {
    const text = typeof one === 'string' ? one : 'language' in one && one.language ? `\`\`\`\n${one.value}\n\`\`\`` : one.value;
    text.split(/^```.*$/m).forEach((part, i) => {
      const code = i % 2 === 1;
      const lines = (code ? part : plain(part.replace(/^.*\]\(https:\/\/pkg\.go\.dev\/.*$|^-{3,}$/gm, '')))
        .replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '');
      if (lines) out.push({ code, text: lines.replace(/^\(alias\) /, '').slice(0, 4000) });
    });
  }
  return out;
}
/** How well a name fits to what was typed; smaller is better, and null is not at all. */
export function fits(name: string, typed: string): number | null {
  if (!typed) return 0;
  if (name.startsWith(typed)) return 0;
  const [low, all] = [typed.toLowerCase(), name.toLowerCase()];
  if (all.startsWith(low)) return 1;
  // The beginnings of its words: "rfs" and "readsync" for readFileSync.
  const words = name.match(/[A-Z]?[a-z0-9]+|[A-Z]+(?![a-z])/g) ?? [];
  const from = (i: number, rest: string): boolean => { if (!rest) return true; for (let w = i; w < words.length; w++) { const word = words[w]!.toLowerCase(); let n = 0; while (n < word.length && word[n] === rest[n]) n++; for (; n > 0; n--) if (from(w + 1, rest.slice(n))) return true; } return false; };
  if (low.length < 24 && from(0, low)) return 2;
  return all.includes(low) ? 3 : null;
}

const lists = new Map<string, { list: number; helper: Helper; items: Item[] }>(); let count = 0;
const HOW = { 1: 'wrong', 2: 'careful' } as const;

export function helpApi(app: Hono) {
  const idOf = (language: unknown) => { const id = typeof language === 'string' && Object.hasOwn(PROGRAMS, language) ? (language as HelperId) : null; if (!id) throw new Refused(400, 'There is no helper for this language.'); return id; };
  app.get('/help/state', async (c) => c.json(await helped(idOf(c.req.query('helper'))), 200, { 'Cache-Control': 'no-store' }));
  app.post('/help/install', async (c) => {
    const id = idOf((await said(c)).helper);
    install(id, () => { for (const key of [...helpers.keys()]) if (key.startsWith(`${id} `)) quit(key); falls.clear(); });
    return c.json(await helped(id));
  });

  type Ready = Exclude<Awaited<ReturnType<typeof ready>>, { lacks: string[] }>;
  const answer = <T>(what: string, act: (r: Ready) => Promise<T>) => app.post(`/help/${what}`, async (c) => {
    try {
      const r = await ready(c);
      return 'lacks' in r ? c.json({ error: 'These texts are not known here.', lacks: r.lacks }, 409) : c.json((await act(r as Ready)) as object);
    } catch (error) { if (error instanceof Unanswered) throw new Refused(503, error.message); throw error; }
  });

  answer('check', async ({ helper, ask }): Promise<{ problems: Problem[] }> => {
    if (!helper.can.diagnosticProvider) return { problems: [] };
    const got = await ask<{ items?: Diagnostic[] }>('textDocument/diagnostic');
    return { problems: (got?.items ?? []).flatMap((d): Problem[] => {
      const how = HOW[d.severity as 1 | 2] ?? (d.tags?.includes(1) ? 'unused' : d.tags?.includes(2) ? 'old' : d.severity === undefined ? 'wrong' : null);
      return how ? [{ ...spanOf(d.range), how, text: (typeof d.message === 'string' ? d.message : d.message.value).slice(0, 2000) }] : [];
    }).slice(0, 500) };
  });
  answer('about', async ({ ask, pathOf }): Promise<About> => {
    const [hover, found] = await Promise.all([ask<{ contents: Markup | Markup[] }>('textDocument/hover'), ask<{ uri: string; range: Range } | { uri: string; range: Range }[]>('textDocument/definition')]);
    const places = (Array.isArray(found) ? found : found ? [found] : []).flatMap((l): Place[] => { const file = pathOf(l.uri); return file ? [{ path: file, ...spanOf(l.range) }] : []; });
    return { words: wordsOf(hover?.contents).filter((w) => w.text !== 'any'), places };
  });
  answer('offers', async ({ helper, ask, at, texts, file, page }): Promise<Offers> => {
    const got = await ask<Item[] | { items: Item[] }>('textDocument/completion', { context: { triggerKind: 1 } });
    const line = texts.get(file)!.text.split('\n', at!.line + 1)[at!.line] ?? ''; const begins = /[\w$]*$/.exec(line.slice(0, at!.column))!.index;
    const usual: Span = { from: { line: at!.line, column: begins }, to: at! };
    const items = Array.isArray(got) ? got : (got?.items ?? []);
    const good = items.flatMap((item, id) => {
      const edit = item.textEdit; const span = edit ? spanOf('range' in edit ? edit.range : edit.insert) : usual;
      if (span.from.line !== at!.line || span.from.column > at!.column) return [];
      const typed = line.slice(span.from.column, at!.column).replace(/^[?.]+/, ''); const rank = fits((item.filterText ?? item.label).replace(/^[?.]+/, ''), typed);
      return rank === null ? [] : [{ item, id, span, rank }];
    }).sort((a, b) => a.rank - b.rank || Number(b.item.preselect ?? false) - Number(a.item.preselect ?? false) || ((a.item.sortText ?? a.item.label) < (b.item.sortText ?? b.item.label) ? -1 : 1)).slice(0, 60);
    lists.delete(page); lists.set(page, { list: ++count, helper, items });
    if (lists.size > 12) lists.delete(lists.keys().next().value!);
    return { list: count, offers: good.map(({ item, id, span }): Offer => ({ id, label: item.label, kind: KINDS[item.kind ?? 0] ?? '', ...(item.labelDetails?.description && { source: item.labelDetails.description }), text: item.textEdit?.newText ?? item.insertText ?? item.label, span })) };
  });
  answer('expects', async ({ ask }): Promise<{ expects: Expects | null }> => {
    const got = await ask<{ signatures: Signature[]; activeSignature?: number; activeParameter?: number }>('textDocument/signatureHelp');
    const one = got?.signatures[got.activeSignature ?? 0] ?? got?.signatures[0];
    if (!one) return { expects: null };
    const now = one.parameters?.[one.activeParameter ?? got!.activeParameter ?? 0]; let mark: [number, number] | null = null;
    if (Array.isArray(now?.label)) mark = now.label; else if (now) { const from = one.label.indexOf(now.label, one.label.indexOf('(') + 1); if (from >= 0) mark = [from, from + now.label.length]; }
    const words = wordsOf(now?.documentation).concat(wordsOf(one.documentation)).find((w) => !w.code)?.text.split('\n\n')[0] ?? '';
    return { expects: { label: one.label, now: mark, words: words.slice(0, 400) } };
  });
  app.post('/help/extra', async (c) => {
    const { page, list, id } = await said(c); const known = lists.get(String(page)); let item = known?.list === list ? known?.items[Number(id)] : undefined;
    if (!known || !item) return c.json({ words: [], edits: [] } satisfies Extra);
    if (known.helper.can.completionProvider?.resolveProvider) item = await known.helper.talk.ask<Item>('completionItem/resolve', item, c.req.raw.signal).catch(() => item!);
    return c.json({ words: [...(item.detail ? [{ code: true, text: item.detail }] : []), ...wordsOf(item.documentation)], edits: (item.additionalTextEdits ?? []).map((e) => ({ ...spanOf(e.range), text: e.newText })) } satisfies Extra);
  });
}
