import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, freshHome, until } from './helpers.ts';

/** Homeport as it runs for real: its own process, a real nginx, and apps behind it. */
const home = freshHome();
const { hashPassword } = await import('../src/server/access.ts');
const { ensureHome, paths } = await import('../src/server/paths.ts');
const root = path.join(import.meta.dirname, '..');
const node = `"${process.execPath}" "${path.join(import.meta.dirname, 'fake-app.mjs')}"`;
let port = 0;
let up = 0;
let down = 0;
let main: ChildProcess;
let password = '';
const write = (more = '') => fs.writeFileSync(paths.config, `name: Test <OS>
port: ${port}
tailscale: false
hosts: [studio.example.net]
admin: { username: me, password: ${password} }
apps:
  up: { name: Up, description: It runs, icon: icons/up.svg, port: ${up} }
  down: { name: Down, port: ${down}, start: '${node} ${down}' }
${more}`);
const launch = async () => {
  main = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src/server/main.ts')], { cwd: root, env: { ...process.env, HOMEPORT_HOME: home }, stdio: 'inherit' });
  // In this order: after a crash, the nginx from before still answers until the new one takes its place.
  await until(() => { try { return JSON.parse(fs.readFileSync(paths.state, 'utf8')).pid === main.pid; } catch { return false; } }, 'its own nginx');
  await until(() => call('/api/health').then((r) => r.status === 200, () => false), 'Homeport');
};
/** With a Host header of its own, which fetch does not allow. */
const call = (url: string, { method = 'GET', headers = {}, body = '' as string | Buffer, host = `localhost:${port}`, at = port } = {}) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string; json: any }>((resolve, reject) => {
  // A connection for each request: nginx closes the open ones when the config changes.
  const req = http.request({ agent: false, host: '127.0.0.1', port: at, path: url, method, headers: { host, ...(method !== 'GET' && { origin: `http://${host}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }), ...headers } }, (res) => {
    let text = '';
    res.on('data', (d) => { text += d; });
    res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text, get json() { return JSON.parse(text); } }));
  });
  req.once('error', reject);
  req.end(body);
});
const signIn = async (pass: string, headers = {}) => call('/api/login', { method: 'POST', body: JSON.stringify({ username: 'me', password: pass }), headers });
let app: ChildProcess;

beforeAll(async () => {
  ensureHome();
  [port, up, down] = [await freePort(), await freePort(), await freePort()];
  password = await hashPassword('correct horse');
  fs.writeFileSync(path.join(paths.icons, 'up.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  write();
  app = spawn(process.execPath, [path.join(import.meta.dirname, 'fake-app.mjs'), String(up)]);
  await launch();
  await until(() => call('/apps/up/').then((r) => r.status === 200), 'the app');
});
afterAll(async () => {
  const over = new Promise((r) => main.once('exit', r));
  main.kill('SIGTERM');
  await over;
  app.kill();
  expect(fs.existsSync(paths.nginxPid)).toBe(false); // nginx went with it
  fs.rmSync(home, { recursive: true, force: true });
});

describe('an app behind Homeport', () => {
  it('sees its own paths, and is told where it lives', async () => {
    const { json } = await call('/apps/up/a%20b/c?d=1&e=%2F', { headers: { 'x-forwarded-prefix': '/evil', 'x-forwarded-proto': 'https' } });
    expect(json).toMatchObject({ url: '/a%20b/c?d=1&e=%2F', headers: { host: `localhost:${port}`, 'x-forwarded-prefix': '/apps/up', 'x-forwarded-proto': 'https', 'x-forwarded-for': '127.0.0.1' } });
    expect(await call('/apps/up?x=1')).toMatchObject({ status: 308, headers: { location: '/apps/up/?x=1' } });
  });
  it('gets large uploads, live answers and live connections as they come', async () => {
    expect((await call('/apps/up/', { method: 'POST', body: Buffer.alloc(20_000_000) })).json).toMatchObject({ method: 'POST', size: 20_000_000 });
    const first = await new Promise((resolve) => http.get({ port, host: '127.0.0.1', path: '/apps/up/live', headers: { host: 'localhost' } }, (res) => res.once('data', (d) => { resolve(String(d)); res.destroy(); })));
    expect(first).toBe('data: first\n\n');
    const upgraded = await new Promise((resolve) => http.request({ port, host: '127.0.0.1', path: '/apps/up/ws', headers: { host: 'localhost', connection: 'Upgrade', upgrade: 'test' } }).once('upgrade', (_, socket, head) => { if (head.length) resolve(String(head)); else socket.once('data', (d) => resolve(String(d))); }).end());
    expect(upgraded).toBe('hello');
  });
  it('that is down shows the page of Homeport, while the errors of an app stay its own', async () => {
    for (const method of ['GET', 'POST']) expect(await call('/apps/down/some/page.html', { method, body: method === 'POST' ? 'x' : '' })).toMatchObject({ status: 502, text: expect.stringMatching(/<div id="root">|has not been built/) });
    expect(await call('/apps/up/broken')).toMatchObject({ status: 502, text: 'the own error of the app' });
  });
});

describe('the logo', () => {
  const head = async () => (await call('/')).text;
  const built = fs.existsSync(path.join(root, 'dist/web/index.html'));
  it("is Homeport's own at first, and is in the page, the app and the link", async () => {
    const { icons } = (await call('/app.webmanifest')).json;
    for (const url of [...icons.map((i: { src: string }) => i.src), '/share.jpg', '/favicon.ico']) expect(await call(url), url).toMatchObject({ status: 200, headers: { 'content-type': url.startsWith('/share') ? 'image/jpeg' : 'image/png' } });
    expect((await call(icons[0].src)).headers['cache-control']).toMatch(/immutable/);
    expect((await call('/icon-192.png')).headers['cache-control']).toBe('no-cache');
    if (built) expect(await head()).toContain('<meta property="og:title" content="Test &#60;OS&#62;" />');
  });
  it('can be replaced, and a wrong one is reported and not used', async () => {
    const version = async () => (await call('/app.webmanifest')).json.icons[0].src as string;
    const problem = async () => (await call('/api/problem', { at: port + 1 })).json.problem as string | null;
    const own = await version();
    const first = (await call(own)).text;
    fs.writeFileSync(path.join(paths.icons, 'mine.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="red"/></svg>');
    write('logo: icons/mine.svg');
    await until(async () => (await version()) !== own, 'the new logo');
    expect((await call(await version())).text).not.toBe(first);
    expect(await problem()).toBeNull();
    fs.writeFileSync(path.join(paths.icons, 'bad.png'), 'not a picture');
    write('logo: icons/bad.png');
    await until(async () => /bad\.png cannot be read/.test((await problem()) ?? ''), 'the report');
    expect(await version()).toBe(own);
    write('logo: ../secret.png');
    await until(async () => /There is no logo at/.test((await problem()) ?? ''), 'the report');
    expect((await call(await version())).text).toBe(first);
    write();
    await until(async () => (await problem()) === null, 'no problem');
  });
});

describe('who may do what', () => {
  it('only known names are answered', async () => {
    expect((await call('/api/view', { host: 'studio.example.net' })).status).toBe(200);
    for (const host of ['evil.example', 'localhost.evil.example']) for (const url of ['/', '/apps/up/', '/api/view']) expect((await call(url, { host })).status, host + url).toBe(403);
    expect((await call('/api/view', { host: 'evil.example', at: port + 1 })).status).toBe(403); // past nginx
  });
  it('everybody sees the apps, and only the admin more', async () => {
    const { json } = await call('/api/view');
    expect(json).toMatchObject({ name: 'Test <OS>', admin: false, canLogin: true, apps: [{ id: 'up', state: 'running', canStart: false }, { id: 'down', state: 'stopped', canStart: false }] });
    expect((await call(json.apps[0].icon)).headers['content-type']).toBe('image/svg+xml');
    expect((await call('/api/apps/down/start', { method: 'POST' })).status).toBe(401);
    expect((await call('/api/apps/down/start', { method: 'POST', headers: { cookie: `homeport=${Date.now() + 9e9}.abc` } })).status).toBe(401);
    expect((await call('/api/problem')).status).toBe(404);
  });
  it('the admin starts and stops apps', async () => {
    expect((await signIn('correct horse', { origin: 'https://evil.example' })).status).toBe(403);
    const { status, headers } = await signIn('correct horse');
    expect(status).toBe(200);
    const [cookie] = headers['set-cookie']!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Path=\/api;/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).not.toMatch(/Secure/);
    expect((await signIn('correct horse', { 'x-forwarded-proto': 'https' })).headers['set-cookie']![0]).toMatch(/Secure/);
    const me = { cookie: cookie!.split(';')[0]! };
    const state = async () => (await call('/api/view', { headers: me })).json.apps[1];
    expect(await state()).toMatchObject({ canStart: true, canStop: false });
    expect((await call('/api/apps/down/start', { method: 'POST', headers: me })).json).toEqual({ ok: true });
    expect((await call('/apps/down/')).status).toBe(200);
    expect(await state()).toMatchObject({ state: 'running', canStop: true });
    expect((await call('/api/apps/down/stop', { method: 'POST', headers: { ...me, origin: 'https://evil.example' } })).status).toBe(403);
    expect((await call('/api/apps/down/stop', { method: 'POST', headers: me })).json).toEqual({ ok: true });
    expect((await call('/apps/down/')).status).toBe(502);
    for (const id of ['nope', '__proto__', 'constructor']) expect((await call(`/api/apps/${id}/start`, { method: 'POST', headers: me })).status, id).toBe(404);
    password = await hashPassword('another one');
    write();
    await until(async () => (await state()).canStart === false, 'the new password to sign everybody out');
  });
  it('guessing the password gets slow', async () => {
    const answers = [];
    for (let i = 0; i < 6; i++) answers.push((await signIn('guess')).status);
    expect(answers).toEqual([401, 401, 401, 401, 401, 429]);
    expect((await signIn('another one')).status).toBe(429);
  });
});

describe('the config', () => {
  const problem = async () => (await call('/api/problem', { at: port + 1 })).json.problem as string | null;
  it('is used as soon as it is saved, and a mistake changes nothing', async () => {
    write(`  more: { name: More, port: ${up} }\n`);
    await until(async () => (await call('/apps/more/')).status === 200, 'the new app');
    write('  more: { nme: More }\n');
    await until(async () => !!(await problem()), 'the problem');
    expect(await problem()).toMatch(/line 9, apps\.more\.nme: Homeport does not know/);
    expect((await call('/apps/more/')).status).toBe(200);
    write();
    await until(async () => (await problem()) === null, 'the problem to go');
    await until(async () => !(await call('/apps/more/')).text.includes('"url"'), 'the app to go');
  });
  it('goes together with rules of the user, and works without them when they are wrong', async () => {
    const rules = path.join(paths.extra, 'mine.conf');
    fs.writeFileSync(rules, 'location = /mine { return 200 "mine"; }\n');
    await until(async () => (await call('/mine')).text === 'mine', 'the rule');
    fs.writeFileSync(rules, 'location = /mine { retrun 200 "mine"; }\n');
    await until(async () => !!(await problem())?.includes('retrun'), 'the problem');
    expect((await call('/apps/up/')).status).toBe(200);
    fs.rmSync(rules);
    await until(async () => (await problem()) === null, 'the problem to go');
  });
  it('survives a crash of Homeport, with the last good one when the file is broken', async () => {
    write('  more: [\n');
    await until(async () => !!(await problem()), 'the problem');
    main.kill('SIGKILL');
    await new Promise((r) => main.once('exit', r));
    expect((await call('/apps/up/')).status).toBe(200); // nginx is still there, left behind
    await launch();
    expect((await call('/api/view')).json.apps).toHaveLength(2);
    expect(await problem()).toMatch(/config\.yaml, line/);
    write();
    await until(async () => (await problem()) === null, 'the problem to go');
  });
});
