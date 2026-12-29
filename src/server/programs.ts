import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Listener, Program } from '../shared/computer.ts';
import { begun, canStop } from './apps.ts';
import type { Config } from './config.ts';
import { log } from './log.ts';
import { paths } from './paths.ts';
import { tell } from './readings.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Remembers an answer for a moment, so that several questions at once ask macOS only once. */
function lately<T>(ms: number, ask: () => Promise<T>) {
  let last: { at: number; what: Promise<T> } | null = null;
  return (fresh = false) => { if (fresh || !last || Date.now() - last.at > ms) last = { at: Date.now(), what: ask() }; return last.what; };
}

export interface Process { pid: number; parent: number; user: number; cpu: number; began: string; file: string }
export function processesIn(ps: string) {
  const all = new Map<number, Process>();
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.*)$/.exec(line);
    if (m) all.set(Number(m[1]), { pid: Number(m[1]), parent: Number(m[2]), user: Number(m[3]), cpu: Number(m[4]), began: m[5]!, file: m[6]!.trim() });
  }
  return all;
}
const processes = lately(1500, async () => processesIn(await tell('/bin/ps', ['-axo', 'pid=,ppid=,uid=,pcpu=,lstart=,comm='])));

export interface Running { pid: number; name: string; id: string; policy: number; place: string }
/** Which programs have windows, and to which of them every process belongs. Only macOS knows that: the pages of Safari, for example, are processes that nobody would find under it. */
const WHO = `ObjC.import('AppKit');
function run(argv) {
  const text = (x) => ObjC.unwrap(x) || '';
  const running = $.NSWorkspace.sharedWorkspace.runningApplications.js.map((a) => ({ pid: a.processIdentifier, name: text(a.localizedName), id: text(a.bundleIdentifier), policy: a.activationPolicy, place: ObjC.unwrap(a.bundleURL) ? text(a.bundleURL.path) : '' }));
  let of = [];
  try { ObjC.bindFunction('responsibility_get_pid_responsible_for_pid', ['int', ['int']]); of = argv.map((p) => [+p, $.responsibility_get_pid_responsible_for_pid(+p)]); } catch (e) {}
  return JSON.stringify({ running, of });
}`;
const script = (code: string, args: string[]) => tell('/usr/bin/osascript', ['-l', 'JavaScript', '-e', code, ...args]);
const owners = lately(8000, async () => {
  const known = await processes();
  try { const { running, of } = JSON.parse(await script(WHO, [...known.keys()].map(String))) as { running: Running[]; of: [number, number][] }; return { running, of: new Map(of) }; } catch { return { running: [] as Running[], of: new Map<number, number>() }; }
});

const part = (text: string) => text.split('\n');
export interface Heard { pid: number; ports: number[] }
/** The programs of this user that wait for connections. */
export function listenersIn(lsof: string): Heard[] {
  const all: Heard[] = [];
  for (const line of part(lsof)) {
    if (line[0] === 'p') all.push({ pid: Number(line.slice(1)), ports: [] });
    const port = line[0] === 'n' && Number(/:(\d+)$/.exec(line)?.[1]);
    if (port && !all.at(-1)!.ports.includes(port)) all.at(-1)!.ports.push(port);
  }
  return all.filter((h) => h.ports.length).map((h) => ({ ...h, ports: h.ports.sort((a, b) => a - b) }));
}
const listeners = lately(2500, async () => listenersIn(await tell('/usr/sbin/lsof', ['-nP', '-a', '-u', String(os.userInfo().uid), '-iTCP', '-sTCP:LISTEN', '-Fpn'])));

/** The app a file lies in. Apps can have apps inside; the outer one is the one people know. Python lies in an app too, inside a framework, and is none. */
export const appOf = (file: string) => { const place = /^(\/.*?\.app)(?:\/|$)/.exec(file)?.[1] ?? null; return place?.includes('.framework/') ? null : place; };
/** What comes with macOS and is not one of the apps people open. */
export const isMac = (file: string) => /^\/(System\/(?!Applications\/|Volumes\/Preboot\/Cryptexes\/App\/|Cryptexes\/App\/)|usr\/(?!local\/)|bin\/|sbin\/|Library\/Apple\/)/.test(file);

type Owner = Pick<Program, 'id' | 'name' | 'of' | 'kind' | 'app'>;
export interface World { processes: Map<number, Process>; of: Map<number, number>; running: Running[]; /** What begins here belongs to these. */ roots: Map<number, Owner>; /** The project that a program was started in, for those without an app. */ projects: Map<number, string>; user: number }
const MAC = { id: 'mac', name: 'macOS itself', of: null, kind: 'mac', app: null } as const;
const CLAUDE_CODE = { id: 'claude code', name: 'Claude Code', of: null, kind: 'other', app: null } as const;
/** Its file is only called "claude", next to the app Claude, or by its version. */
const isClaudeCode = (file: string) => plainName(file) === 'claude' || /\/claude\/versions\/[^/]+$/.test(file);
/** Whose a process is. */
export function ownerOf(world: World, pid: number): Owner {
  const me = world.processes.get(pid);
  if (!me) return MAC;
  for (let at: Process | undefined = me, n = 0; at && n < 40; at = world.processes.get(at.parent), n++) { const root = world.roots.get(at.pid); if (root) return root; }
  const answers = world.processes.get(world.of.get(pid) ?? pid) ?? me;
  for (const one of [answers, me]) {
    if (isMac(one.file)) continue;
    if (isClaudeCode(one.file)) return CLAUDE_CODE;
    const place = appOf(one.file);
    if (!place) continue;
    const open = world.running.find((r) => r.place === place);
    const name = open?.name || path.basename(place, '.app');
    // A helper that macOS does not count as an open app has no icon that anybody knows.
    return open ? { id: place, name, of: null, kind: 'app', app: null } : { id: `other ${name}`, name, of: null, kind: 'other', app: null };
  }
  if (isMac(answers.file) || answers.user !== world.user) return MAC;
  const project = world.projects.get(pid);
  if (project) return { id: `project ${project}`, name: path.basename(project), of: short(project), kind: 'other', app: null };
  const name = plainName(answers.file);
  return { id: `other ${name}`, name, of: null, kind: 'other', app: null };
}

const HOME = os.homedir();
const short = (folder: string) => (folder === HOME ? 'Your home folder' : folder.startsWith(`${HOME}/`) ? folder.slice(HOME.length + 1) : folder);
/** Some programs write behind their name what they are doing. */
const plainName = (file: string) => path.basename(file.split(': ')[0]!).replace(/^-/, '');
const foldersIn = (lsof: string) => new Map(lsof.split(/^p/m).slice(1).map((one) => [parseInt(one, 10), /^n(.*)$/m.exec(one)?.[1] ?? '']));
const foldersOf = async (pids: number[]) => (pids.length ? foldersIn(await tell('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-p', pids.join(), '-Fpn'])) : new Map<number, string>());
/** The folder with the repository that a folder belongs to. A home folder is no project, and neither is a hidden one. */
export function projectOf(folder: string, home = HOME) {
  if (!folder.startsWith(`${home}/`) || folder.slice(home.length).includes('/.') || folder.startsWith(`${home}/Library`)) return null;
  for (let at = folder; at.length > home.length; at = path.dirname(at)) if (fs.existsSync(path.join(at, '.git'))) return at;
  return folder;
}

async function look(config: Config): Promise<World> {
  const [all, who, heard, args] = await Promise.all([processes(), owners(), listeners(), tell('/bin/ps', ['-axww', '-o', 'pid=,args='])]);
  const roots: World['roots'] = new Map([[process.pid, { id: 'homeport', name: 'Homeport', of: null, kind: 'homeport', app: null }]]);
  for (const line of part(args)) if (line.includes('terminal-host') && line.includes(paths.run)) roots.set(parseInt(line, 10), { id: 'terminals', name: 'Your terminals', of: null, kind: 'terminals', app: null });
  for (const [id, app] of Object.entries(config.apps)) {
    const root = { id: `app ${id}`, name: app.name, of: null, kind: 'own', app: id } as const;
    for (const h of heard) { const file = all.get(h.pid)?.file ?? ''; if (h.ports.includes(app.port) && !appOf(file)) roots.set(h.pid, root); } // Docker answers for what runs inside it, and is more than that
    const pid = begun(id);
    if (pid) roots.set(pid, root);
  }
  const world: World = { processes: all, of: who.of, running: who.running, roots, projects: new Map(), user: os.userInfo().uid };
  const without = [...all.values()].filter((p) => p.user === world.user && !isMac(p.file) && ownerOf(world, p.pid).kind === 'other').map((p) => p.pid);
  for (const [pid, folder] of await foldersOf(without)) { const project = projectOf(folder); if (project) world.projects.set(pid, project); }
  return world;
}

const UNITS: Record<string, number> = { B: 1, K: 2 ** 10, M: 2 ** 20, G: 2 ** 30, T: 2 ** 40 };
/** Memory of every process, as "123 45M" in each line. */
export function memoryIn(top: string) {
  const all = new Map<number, number>();
  for (const line of part(top)) { const m = /^\s*(\d+)\*?\s+([\d.]+)([BKMGT])[+-]?\s*$/.exec(line); if (m) all.set(Number(m[1]), Number(m[2]) * UNITS[m[3]!]!); }
  return all;
}
const memories = lately(3500, async () => memoryIn(await tell('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem'])));

/** Bytes that every process received and sent since it began, as "name.123,45,67," in each line. */
export function trafficOf(nettop: string) {
  const all = new Map<number, number>();
  for (const line of part(nettop)) { const m = /\.(\d+),(\d+),(\d+),?$/.exec(line); if (m) all.set(Number(m[1]), (all.get(Number(m[1])) ?? 0) + Number(m[2]) + Number(m[3])); }
  return all;
}
const count = async () => ({ at: Date.now(), of: trafficOf(await tell('/usr/bin/nettop', ['-n', '-P', '-L', '1', '-x', '-t', 'external', '-J', 'bytes_in,bytes_out'])) });
let counted: Awaited<ReturnType<typeof count>> | null = null;
const traffic = lately(1500, async () => {
  let before = counted;
  if (!before || Date.now() - before.at > 20_000) { before = await count(); await pause(1000); }
  const now = (counted = await count());
  const seconds = Math.max(0.5, (now.at - before.at) / 1000);
  return new Map([...now.of].flatMap(([pid, bytes]) => { const was = before.of.get(pid); return was !== undefined && bytes > was ? [[pid, (bytes - was) / seconds] as const] : []; }));
});

/** Without Tailscale nobody could come back here from another device, and so it is not to be quit from one. */
const isBridge = (id: string) => id.startsWith('io.tailscale.');
/** The processes to ask when an app is to quit. None for what macOS needs itself, such as the Finder, whoever asks. */
export const toQuit = (world: Pick<World, 'running'>, place: string) => { if (isMac(`${place}/`)) return []; const apps = world.running.filter((r) => r.place === place && r.policy < 2); return apps.some((a) => isBridge(a.id)) ? [] : apps; };

/** So many are named. What is left of the others is not worth a line. */
const NAMED = 9;
export function grouped(world: World, amounts: Map<number, number>): Program[] {
  const all = new Map<string, Program>();
  for (const [pid, amount] of amounts) {
    if (!amount || !world.processes.has(pid)) continue;
    const owner = ownerOf(world, pid);
    const program = all.get(owner.id) ?? { ...owner, amount: 0, icon: owner.kind === 'app' ? `/api/computer/icon?of=${encodeURIComponent(owner.id)}` : owner.id === CLAUDE_CODE.id ? '/claude-code.svg' : null, canQuit: owner.kind === 'app' && toQuit(world, owner.id).length > 0 };
    program.amount += amount;
    all.set(owner.id, program);
  }
  const mac = all.get('mac');
  const others = [...all.values()].filter((p) => p !== mac).sort((a, b) => b.amount - a.amount).slice(0, NAMED);
  return mac ? [...others, mac] : others;
}

export async function programsBy(what: 'cpu' | 'memory' | 'network', config: Config): Promise<Program[]> {
  const [world, amounts] = await Promise.all([look(config), what === 'memory' ? memories() : what === 'network' ? traffic() : processes().then((all) => new Map([...all.values()].map((p) => [p.pid, p.cpu / 100 / os.cpus().length])))]);
  return grouped(world, amounts);
}

/** Runs a script, and the name of the script says more than its own. */
const RUNNERS = /^(node|bun|deno|python[\d.]*|ruby|perl|php|java|tsx|npm|npx)$/i;
/** What people call a program that was started with these words. */
export function nameOf(file: string, args: string) {
  const name = plainName(file);
  if (!RUNNERS.test(name)) return name;
  const rest = args.startsWith(file) ? args.slice(file.length) : args.replace(/^\S+/, '');
  const words = /(?:^|\s)-m\s+(\S+)/.exec(rest)?.[1] ?? rest.trim().split(/\s+/).find((w) => w && !w.startsWith('-'));
  if (!words) return name.toLowerCase();
  const said = path.normalize(words);
  const inside = /.*\/node_modules\/(?:\.bin\/)?((?:@[^/]+\/)?[^/]+)/.exec(said)?.[1];
  return inside ?? (path.basename(said).replace(/^\.+$/, '') || name.toLowerCase());
}
async function listen(config: Config, fresh = false): Promise<Listener[]> {
  const [heard] = await Promise.all([listeners(fresh), fresh && processes(true)]);
  if (!heard.length) return [];
  const pids = heard.map((h) => h.pid).join();
  const [world, folderOf, args] = await Promise.all([look(config), foldersOf(heard.map((h) => h.pid)), tell('/bin/ps', ['-ww', '-o', 'pid=,args=', '-p', pids])]);
  const argsOf = new Map(part(args).map((line) => [parseInt(line, 10), line.trim().replace(/^\d+\s+/, '')]));
  const byPid = new Map(heard.map((h) => [h.pid, h]));
  const own = new Map<string, Listener>();
  return heard.flatMap((h) => {
    const p = world.processes.get(h.pid);
    // A helper that waits together with the program that began it is the same thing.
    const parent = p && byPid.get(p.parent);
    if (!p || (parent && h.ports.every((port) => parent.ports.includes(port))) || /^\/(System|usr\/libexec|usr\/sbin)\//.test(p.file)) return [];
    const owner = ownerOf(world, h.pid);
    const place = appOf(p.file);
    const partOf = place !== null;
    const base = { pid: h.pid, began: p.began, ports: h.ports, since: Date.parse(p.began), app: owner.app };
    if (owner.kind === 'own' || owner.kind === 'homeport') {
      const known = own.get(owner.id);
      if (known) { known.ports = [...new Set([...known.ports, ...h.ports])].sort((a, b) => a - b); return []; }
      const one = { ...base, name: owner.name, of: null, canEnd: false };
      own.set(owner.id, one);
      return [one];
    }
    const folder = folderOf.get(h.pid) ?? '';
    return [{ ...base, name: partOf ? owner.name : nameOf(p.file, argsOf.get(h.pid) ?? p.file), of: partOf || folder === '/' || !folder ? null : short(folder), canEnd: !partOf && p.user === world.user }];
  }).sort((a, b) => Number(!a.app) - Number(!b.app) || a.ports[0]! - b.ports[0]!);
}
export const listenersOf = listen;
/** Apps of the dashboard that can be stopped, the same as on the dashboard itself. */
export const stoppable = (config: Config) => Object.entries(config.apps).filter(([id, app]) => canStop(id, app)).map(([id]) => id);

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function goes(pids: number[], seconds: number) { for (const end = Date.now() + seconds * 1000; Date.now() < end;) { if (!pids.some(alive)) return true; await pause(150); } return !pids.some(alive); }

const QUIT = "ObjC.import('AppKit'); function run(pids) { for (const p of pids) { const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(+p); if (a.js) a.terminate; } }";
/** Asks an app to quit, as its menu does, so that it can save what is open. */
export async function quit(place: string, seconds = 8) {
  await processes(true);
  const { running } = await owners(true);
  const pids = toQuit({ running }, place).map((a) => a.pid);
  if (!pids.length) throw new Error('It is not running any more, or cannot be quit from here.');
  await script(QUIT, pids.map(String));
  log.info('computer.quit', { place });
  const gone = await goes(pids, seconds);
  void owners(true);
  if (!gone) throw new Error('It is still open. Maybe it asks something on the screen of the computer.');
}

/** The window of Docker Desktop when the program behind it is gone. While it is open, Docker Desktop takes itself for running and does not start. */
export const leftOfDocker = (running: Running[], processes: Map<number, Process>) => ([...processes.values()].some((p) => p.file.endsWith('/com.docker.backend')) ? [] : running.filter((r) => r.id === 'com.electron.dockerdesktop' && processes.has(r.pid)).map((r) => r.pid));
/** Closes what is left of Docker Desktop. Nothing runs in it any more, and so nothing can be lost when it does not listen. */
export async function clearDocker() {
  const all = await processes(true);
  const pids = leftOfDocker((await owners(true)).running, all);
  if (!pids.length) return;
  log.info('docker.leftover', { pids });
  await script(QUIT, pids.map(String));
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) { if (await goes(pids, 5)) break; for (const pid of pids.filter(alive)) try { process.kill(pid, signal); } catch { /* gone */ } }
  await goes(pids, 3);
  void owners(true);
}

/** Ends a program that listens. The number of a process is used again, so when it began has to be right as well. */
export async function endListener(config: Config, pid: number, began: string, seconds = 5) {
  const one = (await listen(config, true)).find((l) => l.pid === pid && l.began === began);
  if (!one) throw new Error('It is not running any more.');
  if (!one.canEnd) throw new Error('This cannot be ended from here.');
  process.kill(pid, 'SIGTERM');
  if (!(await goes([pid], seconds))) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  log.info('computer.ended', { name: one.name, ports: one.ports });
  await pause(700);
  if ((await listen(config, true)).some((l) => l.ports.some((p) => one.ports.includes(p)))) throw new Error('It was ended, and something started it again at once.');
}

const DRAW = `ObjC.import('AppKit');
function run([from, to]) {
  const size = 128;
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, size, size, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
  $.NSWorkspace.sharedWorkspace.iconForFile(from).drawInRect($.NSMakeRect(0, 0, size, size));
  $.NSGraphicsContext.restoreGraphicsState;
  rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(to, true);
}`;
const icons = new Map<string, Promise<Buffer | null>>();
/** The icon of an app that runs. Anything else is none of the page's business. */
export async function iconOf(place: string) {
  const [all] = await Promise.all([processes()]);
  if (appOf(place) !== place || ![...all.values()].some((p) => p.file.startsWith(`${place}/`))) return null;
  const drawn = icons.get(place) ?? (async () => {
    const to = path.join(paths.run, 'tmp', `icon-${process.pid}-${icons.size}.png`);
    await script(DRAW, [place, to]);
    try { return fs.readFileSync(to); } catch { return null; } finally { fs.rmSync(to, { force: true }); }
  })();
  icons.set(place, drawn);
  return drawn;
}
