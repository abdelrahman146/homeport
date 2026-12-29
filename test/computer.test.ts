import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Listener, Look, Program } from '../src/shared/computer.ts';
import { freePort, freshHome, until } from './helpers.ts';

const home = freshHome();
const { hashPassword } = await import('../src/server/access.ts');
const { ensureHome, paths } = await import('../src/server/paths.ts');
const { batteryIn, drivesIn, trafficIn, usedIn } = await import('../src/server/readings.ts');
const { appOf, grouped, isMac, listenersIn, memoryIn, nameOf, ownerOf, processesIn, projectOf, toQuit, trafficOf } = await import('../src/server/programs.ts');
const { History, howLong, moodOf } = await import('../src/server/computer.ts');
const root = path.join(import.meta.dirname, '..');

describe('what macOS says', () => {
  it('about memory leaves out what is only kept because there is room', () => {
    const stat = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                                3870.\nPages wired down:                           100.\nPages purgeable:                             20.\nFile-backed pages:                        74852.\nAnonymous pages:                            300.\nPages stored in compressor:              900000.\nPages occupied by compressor:                40.\n';
    expect(usedIn(stat)).toBe((300 - 20 + 100 + 40) * 16384);
  });
  it('about the battery is understood in every state', () => {
    const say = (from: string, line: string) => batteryIn(`Now drawing from '${from}'\n -InternalBattery-0 (id=1234)\t${line} present: true\n`);
    expect(say('Battery Power', '84%; discharging; 5:12 remaining')).toEqual({ level: 0.84, plugged: false, charging: false, minutes: 312 });
    expect(say('Battery Power', '84%; discharging; (no estimate)')).toEqual({ level: 0.84, plugged: false, charging: false, minutes: null });
    expect(say('AC Power', '40%; charging; 1:05 remaining')).toEqual({ level: 0.4, plugged: true, charging: true, minutes: 65 });
    expect(say('AC Power', '97%; finishing charge; 0:10 remaining')).toEqual({ level: 0.97, plugged: true, charging: true, minutes: 10 });
    expect(say('AC Power', '100%; charged; 0:00 remaining')).toEqual({ level: 1, plugged: true, charging: false, minutes: null });
    expect(say('AC Power', '80%; AC attached; not charging')).toEqual({ level: 0.8, plugged: true, charging: false, minutes: null });
    expect(batteryIn("Now drawing from 'AC Power'\n")).toBe(null);
  });
  it('about the network counts every cable and Wi-Fi once', () => {
    const net = ['Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll',
      'lo0        16384 <Link#1>                          900     0      99999      900     0      99999     0',
      'en0        1500  <Link#14>   aa:bb:cc:dd:ee:ff       10     0       1000       20     0        200     0',
      'en0        1500  192.168.1     192.168.1.5           10     -       1000       20     -        200     -',
      'en5        1500  <Link#6>                             1     0         30        1     0          4     0',
      'utun3      1280  <Link#20>                          10     0        500       10     0        500     0'].join('\n');
    expect(trafficIn(net)).toEqual({ in: 1030, out: 204 });
    expect(trafficOf(',bytes_in,bytes_out,\nmy app.12,100,20,\nx.y.12,1,1,\nother.7,5,5,\n')).toEqual(new Map([[12, 122], [7, 10]]));
  });
  it('about drives leaves out its own', () => {
    expect(drivesIn('Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3s1 1 1 1 1% 1 1 0% /\n/dev/disk3s6 1 1 1 1% 1 1 0% /System/Volumes/VM\n/dev/disk5s1 1 1 1 1% 1 1 0% /Volumes/My Photos\n')).toEqual(['/Volumes/My Photos']);
  });
  it('about processes, their memory and their ports', () => {
    const all = processesIn('    1     0     0   0.1 Tue Dec  1 08:00:00 2026     /sbin/launchd\n  612   1   501  12.5 Fri Dec 25 20:36:35 2026     /Applications/My Thing.app/Contents/MacOS/My Thing\n');
    expect(all.get(612)).toEqual({ pid: 612, parent: 1, user: 501, cpu: 12.5, began: 'Fri Dec 25 20:36:35 2026', file: '/Applications/My Thing.app/Contents/MacOS/My Thing' });
    expect(memoryIn('Processes: 3 total\nPID    MEM  \n12     1856K\n7*     1.5G+\n9      283M-\n5      0B\n')).toEqual(new Map([[12, 1856 * 1024], [7, 1.5 * 2 ** 30], [9, 283 * 2 ** 20], [5, 0]]));
    expect(listenersIn('p12\nf5\nn*:9000\nf6\nn[::1]:3000\nf7\nn127.0.0.1:3000\np13\nf1\n')).toEqual([{ pid: 12, ports: [3000, 9000] }]);
  });
});

describe('whose a program is', () => {
  const processes = processesIn([
    '1 0 0 1 X /sbin/launchd', '10 1 501 2 X /Applications/Browser.app/Contents/MacOS/Browser', '11 1 501 4 X /System/Library/Frameworks/WebKit.framework/Page',
    '12 10 501 8 X /Applications/Browser.app/Contents/Frameworks/Helper.app/Contents/MacOS/Helper', '20 1 501 16 X /opt/homebrew/bin/node', '21 20 501 32 X /usr/bin/git', '30 1 501 64 X /opt/homebrew/bin/redis',
    '40 1 501 1 X /System/Library/CoreServices/Finder.app/Contents/MacOS/Finder', '50 1 501 128 X /opt/homebrew/bin/node', '60 1 501 3 X /Applications/Tunnel.app/Contents/MacOS/Tunnel',
  ].join('\n').replaceAll(' X ', ' Fri Dec 25 20:36:35 2026 '));
  const app = (pid: number, place: string, id: string, policy = 0) => ({ pid, name: path.basename(place, '.app'), id, policy, place });
  const running = [app(10, '/Applications/Browser.app', 'net.example.browser'), app(60, '/Applications/Tunnel.app', 'io.tailscale.ipn.macsys'), app(40, '/System/Library/CoreServices/Finder.app', 'com.apple.finder'), app(70, '/Applications/Hidden.app', 'net.example.hidden', 2)];
  const world = {
    processes, of: new Map([[11, 10], [12, 10]]), user: 501, projects: new Map([[50, '/Users/me/Projects/shop']]), running,
    roots: new Map([[20, { id: 'app one', name: 'One', of: null, kind: 'own' as const, app: 'one' }]]),
  };
  it('goes by the app that is responsible, and by what began it', () => {
    expect([...processes.keys()].map((pid) => ownerOf(world, pid).name)).toEqual(['macOS itself', 'Browser', 'Browser', 'Browser', 'One', 'One', 'redis', 'macOS itself', 'shop', 'Tunnel']);
  });
  it('adds everything together, with macOS last, and offers to quit only what can be', () => {
    const list = grouped(world, new Map([...processes.values()].map((p) => [p.pid, p.cpu])));
    expect(list.map((p) => [p.name, p.amount, p.canQuit])).toEqual([['shop', 128, false], ['redis', 64, false], ['One', 48, false], ['Browser', 14, true], ['Tunnel', 3, false], ['macOS itself', 2, false]]);
  });
  it('tells Claude Code from the app Claude', () => {
    const files = ['/Applications/Claude.app/Contents/MacOS/Claude', '/Users/me/Library/Application Support/Claude/claude-code/2.1/x/claude.app/Contents/MacOS/claude', '/Users/me/.local/bin/claude', '/Users/me/.local/share/claude/versions/2.1.3', 'claude'];
    const all = processesIn(files.map((file, i) => `${i + 1} 0 501 1 Mon Dec 28 10:00:00 2026 ${file}`).join('\n'));
    const claude = { pid: 1, name: 'Claude', id: 'x', policy: 0, place: '/Applications/Claude.app' };
    const list = grouped({ processes: all, of: new Map(), user: 501, projects: new Map([[5, '/Users/me/Projects/shop']]), running: [claude], roots: new Map() }, new Map([...all.keys()].map((pid) => [pid, 1])));
    expect(list.map((p) => [p.name, p.amount, p.icon?.split('?')[0], p.canQuit])).toEqual([['Claude Code', 4, '/claude-code.svg', false], ['Claude', 1, '/api/computer/icon', true]]);
  });
  it('asks nobody to quit but apps that people opened', () => {
    expect(toQuit(world, '/Applications/Browser.app').map((a) => a.pid)).toEqual([10]);
    for (const none of ['/System/Library/CoreServices/Finder.app', '/Applications/Tunnel.app', '/Applications/Hidden.app', '/Applications/Other.app', 'mac', '']) expect([none, toQuit(world, none)]).toEqual([none, []]);
  });
  it('knows the files of macOS and the outer app', () => {
    expect(appOf('/Applications/A.app/Contents/Frameworks/B.app/Contents/MacOS/B')).toBe('/Applications/A.app');
    for (const none of ['/usr/bin/git', '/opt/homebrew/Frameworks/Python.framework/Versions/3.14/Resources/Python.app/Contents/MacOS/Python']) expect(appOf(none)).toBe(null);
    expect(ownerOf({ ...world, running: [] }, 10)).toEqual({ id: 'other Browser', name: 'Browser', of: null, kind: 'other', app: null });
    for (const yes of ['/usr/sbin/cupsd', '/System/Library/x', '/bin/zsh', '/Library/Apple/x']) expect([yes, isMac(yes)]).toEqual([yes, true]);
    for (const no of ['/usr/local/bin/node', '/opt/homebrew/bin/x', '/Applications/A.app/x', '/System/Applications/Notes.app/Contents/MacOS/Notes', '/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/Contents/MacOS/Safari']) expect([no, isMac(no)]).toEqual([no, false]);
  });
  it('names a script and not what runs it', () => {
    expect(nameOf('/opt/homebrew/bin/node', '/opt/homebrew/bin/node --watch src/server.ts --port 1')).toBe('server.ts');
    expect(nameOf('node', 'node /p/node_modules/.bin/../vite/bin/vite.js dev')).toBe('vite');
    expect(nameOf('node', 'node /p/node_modules/.bin/next dev')).toBe('next');
    expect(nameOf('node', 'node /p/node_modules/@scope/tool/x.js')).toBe('@scope/tool');
    expect(nameOf('/x/Python', '/x/Python -m http.server 8000')).toBe('http.server');
    expect(nameOf('/usr/bin/ruby', '/usr/bin/ruby')).toBe('ruby');
    expect(nameOf('node', 'node .')).toBe('node');
    expect(nameOf('/opt/homebrew/bin/redis-server', '/opt/homebrew/bin/redis-server *:6379')).toBe('redis-server');
  });
  it('finds the project of a folder', () => {
    fs.mkdirSync(path.join(home, 'code/shop/.git'), { recursive: true });
    fs.mkdirSync(path.join(home, 'code/shop/src/a'), { recursive: true });
    expect(projectOf(path.join(home, 'code/shop/src/a'), home)).toBe(path.join(home, 'code/shop'));
    expect(projectOf(path.join(home, 'loose'), home)).toBe(path.join(home, 'loose'));
    for (const none of [home, '/', path.join(home, '.cache/x'), path.join(home, 'Library/x')]) expect(projectOf(none, home)).toBe(null);
  });
});

describe('the past', () => {
  const at = 30_000_000 * 60_000;
  it('is kept in minutes, with holes where nobody measured', () => {
    const h = new History();
    h.add(at - 60_000 * 2, 0.2, 100, null, 10); h.add(at - 60_000 * 2 + 15_000, 0.4, 300, null, 30); h.add(at, 1, 50, 0.5, 0);
    const { cpu, memory, battery, network, step } = h.past('hour', at);
    expect([cpu.length, step]).toEqual([60, 60_000]);
    expect(cpu.slice(-4).map((v) => v && Math.round(v * 10) / 10)).toEqual([null, 0.3, null, 1]);
    expect([memory.at(-3), battery.at(-3), battery.at(-1), network.at(-3)]).toEqual([200, null, 0.5, 20]);
    const day = h.past('day', at);
    expect([day.cpu.length, day.step, day.cpu.filter((v) => v !== null).length]).toEqual([96, 900_000, 1]);
  });
  it('survives being written down, and forgets what is older than a day', () => {
    const h = new History();
    h.add(at - 86_400_000 * 2, 0.9, 1, 1, 1); h.add(at - 60_000, 0.5, 1, null, 1);
    const again = History.from([...(JSON.parse(JSON.stringify(h)) as unknown[]), 'x', [1, 2], [at / 60_000 + 99, 1, 1, 1, 1, 1]], at);
    expect(again.toJSON().length).toBe(1);
    expect(again.past('hour', at).cpu.at(-2)).toBe(0.5);
    expect(History.from({ not: 'a list' }).past('hour', at).cpu.every((v) => v === null)).toBe(true);
  });
  it('says how busy the processor was only after some minutes', () => {
    const h = new History();
    h.add(at, 1, 1, 1, 1);
    expect(h.busy(at)).toBe(null);
    for (let m = 4; m > 0; m--) for (let s = 0; s < 4; s++) h.add(at + (5 - m) * 60_000 + s * 15_000, 0.9, 1, 1, 1);
    expect(h.busy(at + 4 * 60_000)).toBeGreaterThan(0.89);
  });
});

describe('the sentence', () => {
  const battery = { level: 0.8, plugged: false, charging: false, minutes: 200, since: null };
  const fine = { cpu: 0.2, level: 1, drives: [{ name: 'This Mac', free: 100e9, total: 250e9 }], battery, up: 86400 * 12, most: null };
  it('says what is worst first', () => {
    expect(moodOf(fine)).toEqual({ fine: true, about: null, title: 'Everything is fine', more: 'On for 12 days, now on battery.' });
    expect(moodOf({ ...fine, battery: null, up: 3700 }).more).toBe('On for 1 hour.');
    expect(moodOf({ ...fine, level: 2, most: { name: 'Docker', amount: 2.9 * 2 ** 30 } })).toEqual({ fine: false, about: 'memory', title: 'Memory is almost full', more: 'Things may get slow. Docker uses the most, 2.9 GB.' });
    expect(moodOf({ ...fine, level: 4 }).title).toBe('Memory is full');
    expect(moodOf({ ...fine, drives: [{ name: 'This Mac', free: 4.2e9, total: 250e9 }] }).more).toBe('Only 4.2 GB are free.');
    expect(moodOf({ ...fine, cpu: 0.95, most: { name: 'Films', amount: 0.9 } }).more).toBe('It has been for some minutes. Films uses the most.');
    expect(moodOf({ ...fine, cpu: 0.95, level: 4, battery: { ...battery, level: 0.1, minutes: 20 } }).more).toBe('10%, about 20 minutes left. Without power, nothing here can be reached.');
    expect(moodOf({ ...fine, battery: { ...battery, level: 0.1, plugged: true } }).fine).toBe(true);
    expect([0.2, 1, 61, 1500, 2900].map(howLong)).toEqual(['1 minute', '1 minute', '1 hour', '1 day', '2 days']);
  });
});

/** The real computer is only looked at. The one program that is ended here is one that this test began. */
describe('the window about this computer', () => {
  let port = 0; let main: ChildProcess; let cookie = ''; let password = ''; let shop: ChildProcess; let shopPort = 0;
  const write = (more: string) => fs.writeFileSync(paths.config, `port: ${port}\ntailscale: false\n${more}\nadmin: { username: me, password: ${password} }\n`);
  const call = (what: string, more: RequestInit = {}) => fetch(`http://127.0.0.1:${port}/api/${what}`, { ...more, headers: { cookie, connection: 'close' } });
  const get = async <T>(what: string) => (await (await call(`computer/${what}`)).json()) as T;
  const post = async (what: string, body: object) => (await call(`computer/${what}`, { method: 'POST', body: JSON.stringify(body) })).status;
  const door = async () => ((await (await call('view')).json().catch(() => ({}))) as { computer?: string | null }).computer;
  const awake = async () => (await get<Look>('look')).awake;
  const listeners = async () => (await get<{ listeners: Listener[] }>('ports')).listeners;
  const past = path.join(home, 'run/past.json');

  beforeAll(async () => {
    ensureHome();
    [port, shopPort] = [await freePort(), await freePort()];
    password = await hashPassword('correct horse');
    write('');
    const folder = path.join(home, 'shop');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'counter.mjs'), `import http from 'node:http';\nhttp.createServer((_, r) => r.end('open')).listen(${shopPort}, '127.0.0.1');\n`);
    shop = spawn(process.execPath, ['counter.mjs'], { cwd: folder, stdio: 'ignore' });
    main = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src/server/main.ts')], { cwd: root, env: { ...process.env, HOMEPORT_HOME: home, HOME: home }, stdio: 'inherit' });
    await until(() => call('health').then((r) => r.ok, () => false), 'Homeport');
  });
  afterAll(async () => {
    shop.kill();
    const over = new Promise((r) => main.once('exit', r)); main.kill('SIGTERM'); await over;
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('is only there when the config turns it on, and only for the admin', async () => {
    expect(await door()).toBe(null);
    expect((await call('computer/look')).status).toBe(404);
    write('computer: true');
    await until(async () => (await door().catch(() => null)) === 'locked', 'the computer');
    for (const what of ['look', 'programs?by=cpu', 'ports', 'icon?of=/Applications/Nothing%20Here.app']) expect((await call(`computer/${what}`)).status).toBe(401);
    for (const what of ['quit', 'end', 'awake']) expect(await post(what, {})).toBe(401);
    cookie = (await call('login', { method: 'POST', body: JSON.stringify({ username: 'me', password: 'correct horse' }) })).headers.get('set-cookie')!.split(';')[0]!;
    expect(await door()).toBe('open');
  });
  it('says how the computer is doing', async () => {
    const look = await get<Look>('look?span=day');
    expect(look.mood.title).toBeTruthy();
    expect(look.memory.used).toBeGreaterThan(2 ** 28);
    expect(look.memory.used).toBeLessThan(look.memory.total);
    expect(look.drives[0]!.total).toBeGreaterThan(look.drives[0]!.free);
    expect([look.cpu >= 0 && look.cpu <= 1, look.hour.cpu.length, look.day!.cpu.length, look.awake]).toEqual([true, 60, 96, false]);
    await until(async () => (await get<Look>('look')).hour.memory.some((v) => v !== null), 'the first point');
  });
  it('knows what uses it', async () => {
    const { programs } = await get<{ programs: Program[] }>('programs?by=memory');
    expect(programs.at(-1)!.kind).toBe('mac');
    expect(programs.every((p) => p.amount > 0)).toBe(true);
    for (const by of ['cpu', 'network']) expect((await call(`computer/programs?by=${by}`)).status).toBe(200);
    expect((await call('computer/programs?by=else')).status).toBe(404);
  }, 20_000);
  it('gives no picture of a file, and says when there is nothing to quit', async () => {
    for (const of of ['', '/etc/passwd', '/Applications/Nothing Here.app', '/Applications']) expect((await call(`computer/icon?of=${encodeURIComponent(of)}`)).status).toBe(404);
    expect(await post('quit', { id: '/Applications/Nothing Here.app' })).toBe(409);
    expect(await post('quit', {})).toBe(400);
  }, 20_000);
  it('ends a forgotten server, but not itself, and not another one that got the same number', async () => {
    const all = await listeners();
    const own = all.find((l) => l.ports.includes(port))!;
    expect([own.name, own.canEnd]).toEqual(['Homeport', false]);
    const one = all.find((l) => l.ports.includes(shopPort))!;
    expect([one.name, one.canEnd, one.pid]).toEqual(['counter.mjs', true, shop.pid]);
    expect(one.of).toMatch(/shop$/);
    expect(Math.abs(Date.now() - one.since)).toBeLessThan(120_000);
    expect(await post('end', { pid: own.pid, began: own.began })).toBe(409);
    expect(await post('end', { pid: one.pid, began: 'Fri Dec 25 20:36:35 2020' })).toBe(409);
    expect(shop.signalCode).toBe(null);
    expect(await post('end', { pid: one.pid, began: one.began })).toBe(200);
    expect(shop.signalCode).toBe('SIGTERM');
    expect((await listeners()).some((l) => l.ports.includes(shopPort))).toBe(false);
  }, 20_000);
  it('stays awake only while somebody wants it, and remembers that', async () => {
    expect(await post('awake', { on: 'yes' })).toBe(400);
    expect(await post('awake', { on: true })).toBe(200);
    expect(await awake()).toBe(true);
    write('');
    await until(async () => (await door()) === null, 'the door to close');
    expect(fs.existsSync(past)).toBe(true);
    write('computer: true');
    await until(async () => (await door()) === 'open' && awake(), 'it to be awake again');
    expect(await post('awake', { on: false })).toBe(200);
    expect(await awake()).toBe(false);
  }, 20_000);
});
