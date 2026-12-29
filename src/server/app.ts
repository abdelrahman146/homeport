import fs from 'node:fs';
import path from 'node:path';
import { type Context, Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { View } from '../shared/types.ts';
import { SESSION, doorFor, isAdmin, isKnownHost, isSameOrigin, login } from './access.ts';
import { canStop, errorOf, startApp, stateOf, stopApp } from './apps.ts';
import { codeApi } from './code.ts';
import { computerApi } from './computer.ts';
import type { Config } from './config.ts';
import { dockerApi } from './docker.ts';
import { filesApi } from './files.ts';
import { log } from './log.ts';
import { hear, newest, newsApi, seenOn } from './news.ts';
import { PICTURES as LOGO, drawnFor, logoVersion, pictureIn } from './logo.ts';
import { notesApi } from './notes.ts';
import { PACKAGE_ROOT } from './paths.ts';
import { COOKIE, terminalFor } from './terminal.ts';
import { widgetsApi } from './widgets.ts';

export interface Controls {
  version: string;
  config(): Config;
  /** What keeps Homeport from working as the config says. */
  problem(): string | null;
  /** Every name this computer is known by. */
  hosts(): string[];
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};
const PICTURES = ['.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico'];
/** Some browsers do not count WebSockets to the own address as 'self'. */
const policy = (host = '') => `connect-src 'self' ws://${host} wss://${host}; ${PAGE_POLICY}`;
const PAGE_POLICY = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function createApp(controls: Controls) {
  const app = new Hono();
  const WEB = path.join(PACKAGE_ROOT, 'dist', 'web');
  const door = (what: 'files' | 'notes' | 'code' | 'computer' | 'docker') => (c: Context) => { const config = controls.config(); return doorFor(config[what], config.admin, getCookie(c, COOKIE)); };
  const [files, notes, code, computer, docker] = [door('files'), door('notes'), door('code'), door('computer'), door('docker')];
  const admin = (c: Context) => isAdmin(controls.config().admin, getCookie(c, COOKIE));
  /** The cookie goes to Homeport's own API and never to the apps, which share the address. */
  const remember = (c: Context, token: string, maxAge: number) => setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Strict', path: '/api', maxAge, secure: c.req.header('x-forwarded-proto') === 'https' });

  /** Puts in the name, the icons, and what a chat shows when somebody sends the address. */
  const page = (c: Context, html: string) => {
    const config = controls.config();
    const v = `?v=${logoVersion(config)}`;
    const share = `${c.req.header('x-forwarded-proto') === 'https' ? 'https' : 'http'}://${c.req.header('host')}/share.jpg${v}`; // only a whole address works here
    const meta = { 'og:type': 'website', 'og:title': config.name, 'og:description': 'Your apps, all in one place.', 'og:image': share, 'og:image:type': 'image/jpeg', 'og:image:width': '1200', 'og:image:height': '630', 'og:image:alt': config.name };
    const head = [
      `<link rel="icon" href="/icon-48.png${v}" type="image/png" sizes="48x48" />`, `<link rel="icon" href="/icon-192.png${v}" type="image/png" sizes="192x192" />`, `<link rel="apple-touch-icon" href="/icon-180.png${v}" />`,
      `<meta name="description" content="${meta['og:description']}" />`, ...Object.entries(meta).map(([k, text]) => `<meta property="${k}" content="${escape(text)}" />`), '<meta name="twitter:card" content="summary_large_image" />',
    ];
    return html.replace('<!-- logo -->', () => head.join('\n    ')).replaceAll('%NAME%', () => escape(config.name));
  };

  app.onError((error, c) => { log.error('request.failed', { path: c.req.path, error }); return c.json({ error: 'Something went wrong. The details are in the log.' }, 500); });
  app.use('*', async (c, next) => {
    const host = c.req.header('host');
    if (!isKnownHost(host, controls.hosts())) return c.text('Homeport does not know this address.', 403);
    if (!['GET', 'HEAD'].includes(c.req.method) && !isSameOrigin(c.req.header('origin'), host)) return c.json({ error: 'Cross-site request refused.' }, 403);
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
  });

  app.get('/api/health', (c) => c.json({ app: 'homeport', version: controls.version }));
  /** For the commands on this computer, which ask directly and not through nginx. */
  app.get('/api/problem', (c) => (c.req.header('x-forwarded-for') ? c.json({ error: 'Not found.' }, 404) : c.json({ problem: controls.problem() })));

  /** Only for programs on this computer. A website in its browser always says where it comes from, and is refused. */
  app.post('/api/tell', async (c) => {
    if (c.req.header('x-forwarded-for') || c.req.header('origin') !== undefined) return c.json({ error: 'Not found.' }, 404);
    const wrong = hear(((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>, controls.config);
    return wrong ? c.json({ error: wrong.error }, wrong.status) : c.json({ ok: true });
  });

  app.get('/api/view', async (c) => {
    const config = controls.config();
    const isBoss = admin(c);
    if (isBoss) seenOn(c.req.header('x-device'));
    return c.json({
      name: config.name, version: controls.version, admin: isBoss, canLogin: !!config.admin?.password, problem: isBoss ? controls.problem() : null, terminal: terminalFor(config, getCookie(c, COOKIE)), files: files(c), notes: notes(c), code: code(c), computer: computer(c), docker: docker(c), news: isBoss ? newest() : 0,
      apps: await Promise.all(Object.entries(config.apps).map(async ([id, a]) => {
        const icon = pictureIn(a.icon, PICTURES);
        return {
          id, name: a.name, description: a.description, icon: icon && `/api/icons/${id}?v=${Math.round(fs.statSync(icon).mtimeMs)}`, state: await stateOf(id, a),
          canStart: isBoss && !!a.start, canStop: isBoss && canStop(id, a), widget: isBoss && !!a.widget, error: isBoss ? errorOf(id) : null,
        };
      })),
    } satisfies View, 200, { 'Cache-Control': 'no-store' });
  });

  app.get('/api/icons/:id', (c) => {
    const { apps } = controls.config();
    const id = c.req.param('id');
    const file = pictureIn(Object.hasOwn(apps, id) ? apps[id]!.icon : undefined, PICTURES);
    if (!file) return c.json({ error: 'Not found.' }, 404);
    // Scripts inside an SVG stay without effect when somebody opens it directly.
    return new Response(fs.readFileSync(file), { headers: { 'Content-Type': TYPES[path.extname(file).toLowerCase()]!, 'Cache-Control': 'max-age=86400', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" } });
  });

  app.post('/api/login', async (c) => {
    const { username, password } = (await c.req.json().catch(() => ({}))) as { username?: unknown; password?: unknown };
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > 1000) return c.json({ error: 'Write a username and a password.' }, 400);
    const result = await login(controls.config().admin, username, password);
    if (result && 'token' in result) { remember(c, result.token, SESSION); log.info('admin.login'); return c.json({ ok: true }); }
    if (result) return c.json({ error: `Too many tries. Wait ${result.wait === 1 ? 'a second' : `${result.wait} seconds`}, then try again.` }, 429);
    log.warn('admin.login_refused');
    return c.json({ error: 'The username or password is wrong.' }, 401);
  });
  app.post('/api/logout', (c) => { remember(c, '', 0); return c.json({ ok: true }); });

  // Only the id of an app comes from the browser. What is run stands in the config.
  app.post('/api/apps/:id/:what{start|stop}', async (c) => {
    if (!admin(c)) return c.json({ error: 'Sign in first.' }, 401);
    const { apps } = controls.config();
    const id = c.req.param('id');
    if (!Object.hasOwn(apps, id)) return c.json({ error: 'There is no such app.' }, 404);
    try { await (c.req.param('what') === 'start' ? startApp : stopApp)(id, apps[id]!); return c.json({ ok: true }); } catch (error) { return c.json({ error: (error as Error).message }, 409); }
  });
  app.route('/api/files', filesApi(files));
  app.route('/api/notes', notesApi(notes, files));
  app.route('/api/code', codeApi(code));
  app.route('/api/computer', computerApi(computer, controls.config));
  app.route('/api/docker', dockerApi(docker));
  app.route('/api/news', newsApi(admin, controls.config));
  app.route('/api/widgets', widgetsApi((c) => (admin(c) ? 'open' : 'locked'), { computer, docker, notes, files }, controls.config));
  app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404));

  for (const file of [...LOGO, 'favicon.ico']) app.get(`/${file}`, async (c) => {
    const config = controls.config();
    const picture = fs.readFileSync(path.join(await drawnFor(config), file === 'favicon.ico' ? 'icon-48.png' : file));
    return new Response(picture, { headers: { 'Content-Type': file.endsWith('.jpg') ? 'image/jpeg' : 'image/png', 'Cache-Control': c.req.query('v') === logoVersion(config) ? 'public, max-age=31536000, immutable' : 'no-cache' } });
  });
  app.get('/app.webmanifest', (c) => {
    const { name } = controls.config();
    const v = `?v=${logoVersion(controls.config())}`;
    return c.body(JSON.stringify({
      name, short_name: name, start_url: '/', scope: '/', display: 'standalone', background_color: '#2a1a3e', theme_color: '#2a1a3e',
      icons: [{ src: `/icon-192.png${v}`, type: 'image/png', sizes: '192x192' }, { src: `/icon-512.png${v}`, type: 'image/png', sizes: '512x512' }, { src: `/icon-maskable-512.png${v}`, type: 'image/png', sizes: '512x512', purpose: 'maskable' }],
    }), 200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-cache' });
  });
  app.get('*', (c) => {
    const wanted = path.join(WEB, path.posix.normalize(c.req.path));
    const isFile = wanted.startsWith(WEB + path.sep) && !c.req.path.startsWith('/apps/') && fs.statSync(wanted, { throwIfNoEntry: false })?.isFile();
    const file = isFile ? wanted : path.join(WEB, 'index.html');
    if (!isFile && /\.\w+$/.test(c.req.path) && !c.req.path.startsWith('/apps/')) return c.text('Not found.', 404);
    if (!fs.existsSync(file)) return c.text('The dashboard has not been built. Run "npm run build".', 500);
    const html = file.endsWith('.html');
    return new Response(html ? page(c, fs.readFileSync(file, 'utf8')) : fs.readFileSync(file), {
      headers: { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': c.req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache', ...(html && { 'Content-Security-Policy': policy(c.req.header('host')) }) },
    });
  });
  return app;
}
