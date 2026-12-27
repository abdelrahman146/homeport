import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { About, Asking, Expects, Extra, Helped, Offers, Problem } from '../src/shared/help.ts';
import { freshHome, until } from './helpers.ts';

const home = freshHome();
const bin = path.join(home, 'bin'); const helpers = path.join(home, 'helpers');
/** What the user's shell would say: only the programs of these tests. */
vi.mock(import('../src/server/env.ts'), async (real) => ({ ...(await real()), userEnv: async () => ({ ...process.env, PATH: `${bin}:/usr/bin:/bin`, GOBIN: bin }) }));
const { codeApi } = await import('../src/server/code.ts');
const { fits, wordsOf } = await import('../src/server/help.ts');
const app = codeApi(() => 'open');
const repo = path.join(import.meta.dirname, '..');

const put = (name: string, text: string) => { const file = path.join(home, 'work', name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
const program = (name: string, text: string) => { fs.mkdirSync(bin, { recursive: true }); fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 }); };
let stamp = 0;
const post = (what: string, json: object) => app.request(`/help/${what}`, { method: 'POST', body: JSON.stringify(json), headers: { 'Content-Type': 'application/json' } });
async function ask<T>(what: string, file: string, text = fs.readFileSync(file, 'utf8'), at?: [number, number], more: Partial<Asking> = {}) {
  const answer = await post(what, { page: 'one', path: file, project: null, texts: [{ path: file, stamp: ++stamp, text }], ...(at && { at: { line: at[0], column: at[1] } }), ...more });
  expect([answer.status, answer.ok ? '' : await answer.clone().text()]).toEqual([200, '']);
  return (await answer.json()) as T;
}
const says = (p: Problem[]) => p.map((x) => `${x.from.line + 1}:${x.from.column} ${x.how} ${x.text}`);

beforeAll(() => {
  fs.mkdirSync(bin, { recursive: true }); fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  fs.mkdirSync(path.join(helpers, 'typescript'), { recursive: true });
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(helpers, 'typescript/node_modules')); // instead of installing it
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('TypeScript', () => {
  const other = put('scripts/other.ts', 'export const high = (metres: number, wide = false) => metres * 2;\n');
  const script = put('scripts/tides.ts', "import fs from 'node:fs';\nimport { high } from './other.ts';\nconst name: string = 'x';\nconsole.log(name.lenght, process.argv, high(2));\nawait fs.promises.readdir('.');\n");
  it('finds the mistakes in a single script, and knows Node.js', async () => {
    const { problems } = await ask<{ problems: Problem[] }>('check', script);
    expect(says(problems)).toEqual(["4:17 wrong Property 'lenght' does not exist on type 'string'. Did you mean 'length'?"]);
    expect(fs.readdirSync(path.dirname(script)).sort()).toEqual(['other.ts', 'tides.ts']); // nothing was put beside it
  });
  it('sees single scripts as separate programs', async () => {
    const a = put('scripts/a.ts', "const name = 'a';\nconsole.log(name);\n"); put('scripts/b.ts', "const name = 'b';\nconsole.log(name);\n");
    expect((await ask<{ problems: Problem[] }>('check', a)).problems).toEqual([]);
  });
  it('says what something is, and where it was made', async () => {
    const { words, places } = await ask<About>('about', script, undefined, [3, 40]);
    expect(words[0]).toEqual({ code: true, text: expect.stringContaining('(metres: number, wide?: boolean) => number') });
    expect(places).toEqual([{ path: other, from: { line: 0, column: 13 }, to: { line: 0, column: 17 } }]);
    const read = await ask<About>('about', script, undefined, [4, 21]);
    expect(read.places[0]!.path).toMatch(/@types\/node\/fs\/promises\.d\.ts$/);
  });
  it('offers names, and brings the import along', async () => {
    const text = `${fs.readFileSync(other, 'utf8')}higher`; // not saved
    const offers = await ask<Offers>('offers', script, "const s = 'x';\ns.toUp", [1, 6]);
    expect(offers.offers[0]).toMatchObject({ label: 'toUpperCase', kind: 'method', text: 'toUpperCase', span: { from: { line: 1, column: 2 }, to: { line: 1, column: 6 } } });
    expect(offers.offers.every((o) => fits(o.label, 'toUp') !== null)).toBe(true);
    put('proj/tsconfig.json', '{"compilerOptions":{"strict":true,"module":"nodenext"},"include":["src"]}'); put('proj/src/water.ts', 'export function levelOfWater() { return 1; }\n');
    const main = put('proj/src/main.ts', 'levelOf'); const project = path.join(home, 'work/proj');
    const list = await ask<Offers>('offers', main, 'levelOf', [0, 7], { project });
    const found = list.offers.find((o) => o.label === 'levelOfWater')!;
    expect(found.source).toBe('./water');
    const extra = (await (await post('extra', { page: 'one', list: list.list, id: found.id })).json()) as Extra;
    expect(extra.edits.map((e) => e.text).join('')).toContain('import { levelOfWater } from');
    expect(text).toBeTruthy();
  });
  it('says what a function expects', async () => {
    const { expects } = await ask<{ expects: Expects }>('expects', script, "import { high } from './other.ts';\nhigh(1, ", [1, 8]);
    expect(expects.label).toBe('high(metres: number, wide?: boolean): number');
    expect(expects.label.slice(...expects.now!)).toBe('wide?: boolean');
    expect((await ask<{ expects: Expects | null }>('expects', script, 'const a = 1;', [0, 3])).expects).toBe(null);
  });
  it('finds nothing wrong in a new project', async () => {
    const { PROJECTS } = await import('../src/server/starters.ts'); const project = path.join(home, 'work/fresh');
    for (const [name, text] of Object.entries(PROJECTS.typescript!('fresh'))) put(`fresh/${name}`, text);
    for (const name of ['src/main.ts', 'test/greet.test.ts']) expect(says((await ask<{ problems: Problem[] }>('check', path.join(project, name), undefined, undefined, { project })).problems)).toEqual([]);
    put('fresh/tsconfig.json', '{ "compilerOptions": {} }'); // a comma too many would make all of it void
    expect(says((await ask<{ problems: Problem[] }>('check', path.join(project, 'test/greet.test.ts'), undefined, undefined, { project })).problems)).toEqual([expect.stringContaining('allowImportingTsExtensions')]);
  });
  it('notices what other programs do', async () => {
    const project = path.join(home, 'work/proj'); const main = put('proj/src/use.ts', "import { depth } from './depth.js';\ndepth.toFixed();\n");
    const wrong = async () => (await ask<{ problems: Problem[] }>('check', main, undefined, undefined, { project })).problems.length;
    expect(await wrong()).toBe(1);
    put('proj/src/depth.ts', 'export const depth = 1;\n');
    await until(async () => (await wrong()) === 0, 'the new file');
    put('proj/src/depth.ts', "export const depth = 'deep';\n");
    await until(async () => (await wrong()) === 1, 'the changed file');
  });
});

describe('texts', () => {
  it('are sent once, and then only what changed', async () => {
    const file = put('scripts/c.ts', 'x'); const all = { page: 'two', path: file, project: null };
    const check = async (texts: object[]) => { const a = await post('check', { ...all, texts }); return a.ok ? ((await a.json()) as { problems: Problem[] }).problems.length : ((await a.json()) as { lacks: string[] }).lacks; };
    expect(await check([{ path: file, stamp: 1 }])).toEqual([file]);
    expect(await check([{ path: file, stamp: 1, text: 'export let a: number = 1;' }])).toBe(0);
    expect(await check([{ path: file, stamp: 2, was: 1, change: { from: 23, to: 24, insert: "'b'" } }])).toBe(1);
    expect(await check([{ path: file, stamp: 2 }])).toBe(1);
    expect(await check([{ path: file, stamp: 4, was: 3, change: { from: 0, to: 0, insert: '' } }])).toEqual([file]);
  });
  it('are refused when there is nothing to ask', async () => {
    expect((await post('check', { page: 'x', path: put('a.txt', ''), project: null, texts: [] })).status).toBe(400);
    expect((await post('check', { page: 'x', path: 'a.ts', project: null, texts: [] })).status).toBe(400);
  });
});

describe('Go', () => {
  const state = async () => (await (await app.request('/help/state?helper=go')).json()) as Helped;
  const heard = (p: { problems: Problem[] }) => JSON.parse(p.problems[0]!.text) as { asked: string; docs: Record<string, string> };
  it('is installed when somebody asks for it', async () => {
    expect(await state()).toMatchObject({ state: 'missing', name: 'gopls', needs: 'Go' });
    program('go', 'echo "go: downloading x" >&2; echo "no network" >&2; exit 1');
    await post('install', { helper: 'go' });
    await until(async () => (await state()).state === 'missing', 'the failure');
    expect((await state()).why).toBe('no network');
    program('go', `[ "$1 $2" = "install golang.org/x/tools/gopls@latest" ] || exit 1; mkdir "$GOMODCACHE"; cp '${path.join(repo, 'test/fake-gopls.mjs')}' "$GOBIN/gopls"; chmod +x "$GOBIN/gopls"`);
    expect(await (await post('install', { helper: 'go' })).json()).toMatchObject({ state: 'installing' });
    await until(async () => (await state()).state === 'ready', 'the helper');
    expect(fs.readdirSync(path.join(helpers, 'go'))).toEqual(['gopls']);
  }, 20_000);
  it('has every single script for itself', async () => {
    const main = 'package main\n\nfunc main() {}\n'; const dice = put('go/dice.go', main);
    expect(heard(await ask('check', dice)).asked).toMatch(/\/go\/dice\.go$/);
    put('go/hello.go', main);
    const { asked, docs } = heard(await ask('check', dice));
    expect(asked).toMatch(/\/helpers\/single\/\w+\/dice\.go$/);
    expect(Object.keys(docs)).toEqual([asked]);
    put('go/go.mod', 'module x\n');
    expect(heard(await ask('check', dice)).asked).toMatch(/\/go\/dice\.go$/);
  });
  it('starts again after it fell, but not for ever', async () => {
    const file = put('fall/a.go', 'package a\n'); put('fall/go.mod', 'module a\n');
    const status = async (text: string) => (await post('check', { page: 'one', path: file, project: null, texts: [{ path: file, stamp: ++stamp, text }] })).status;
    expect(await status('FALL')).toBe(503);
    await until(async () => (await status('package a')) === 200, 'the next one');
    for (let i = 0; i < 2; i++) expect(await status('FALL')).toBe(503);
    expect(await status('package a')).toBe(503);
  });
});

describe('words', () => {
  it('lose the signs of Markdown', () => {
    expect(wordsOf({ kind: 'markdown', value: '```go\nfunc Println(a ...any)\n```\n\n---\n\nPrintln **formats** with `a`.\n\nMore \\[here\\].\n\n[`fmt.Println` on pkg.go.dev](https://pkg.go.dev/fmt#Println)' })).toEqual([{ code: true, text: 'func Println(a ...any)' }, { code: false, text: 'Println formats with a.\n\nMore [here].' }]);
    expect(wordsOf(['plain', { language: 'ts', value: 'let a' }])).toEqual([{ code: false, text: 'plain' }, { code: true, text: 'let a' }]);
    expect(wordsOf(undefined)).toEqual([]);
    expect(wordsOf('A line that\ngoes on.\n- one\n- two\n\n*@param* `x` the first\n\n    kept')[0]!.text).toBe('A line that goes on.\n- one\n- two\n\n@param x the first\n\n    kept');
  });
  it('are found by their beginnings', () => {
    expect(['readFileSync', 'READ', 'fileRead', 'unread', 'other'].map((n) => fits(n, 'read'))).toEqual([0, 1, 2, 3, null]);
    expect([fits('readFileSync', 'rfs'), fits('readFileSync', 'readSync'), fits('readFileSync', 'xs'), fits('any', '')]).toEqual([2, 2, null, 0]);
  });
});
