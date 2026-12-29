import fs from 'node:fs';
import type { Server } from 'node:http';
import { createAdaptorServer } from '@hono/node-server';
import path from 'node:path';
import { createApp } from './app.ts';
import { tellThrough } from './apps.ts';
import { closeComputer, watchComputer } from './computer.ts';
import { type Config, parseConfig, readConfig } from './config.ts';
import { log, pruneLogs } from './log.ts';
import { drawnFor, logoProblem } from './logo.ts';
import { tell, watchForNews } from './news.ts';
import { Gateway, dashboardPort, render } from './nginx.ts';
import { PACKAGE_ROOT, ensureHome, paths, writeFileAtomic } from './paths.ts';
import { namesOf, readTailnet } from './tailscale.ts';
import { serveTerminal } from './terminal.ts';
import { closeDocker, watchDocker } from './watch.ts';

process.on('uncaughtException', (error) => { log.error('uncaught', { error }); });
process.on('unhandledRejection', (error) => { log.error('unhandled', { error }); });

const { version } = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { version: string };
ensureHome();
pruneLogs();

/** The config in use. A file with a mistake in it changes nothing, not even after a restart. */
let config: Config = (() => {
  const good = readConfig(paths.lastGood);
  const now = readConfig();
  return 'config' in now ? now.config : 'config' in good ? good.config : (parseConfig('') as { config: Config }).config;
})();
const { port } = config; // stays until a restart
let problem: string | null = null;
const gateway = new Gateway();

/** The names of this computer in the tailnet. Remembered, because at login Homeport can be up before Tailscale. */
let names: string[] = (() => { try { return JSON.parse(fs.readFileSync(paths.names, 'utf8')) as string[]; } catch { return []; } })();
const hosts = () => [...new Set(['localhost', '127.0.0.1', ...(config.tailscale ? names : []), ...config.hosts])];

let queue = Promise.resolve();
/** Reads the config and brings nginx in line with it, one change at a time. */
const refresh = () => (queue = queue.then(async () => {
  const read = readConfig();
  let found = 'problem' in read ? read.problem : null;
  if ('config' in read) config = { ...read.config, port };
  terminal.check();
  watchComputer(config.computer);
  if (config.docker) watchDocker((what) => tell({ by: 'docker', to: '/#docker', ...what }, () => config)); else closeDocker();
  let wrong = await gateway.apply(render(config, hosts()));
  if (wrong?.includes(`${path.sep}extra${path.sep}`)) {
    // A mistake in the user's own rules must not take everything else down.
    found ??= `Your rules in nginx/extra are not used: ${wrong}`;
    wrong = await gateway.apply(render(config, hosts(), false));
  }
  found ??= wrong;
  if (!found && 'config' in read) {
    fs.copyFileSync(paths.config, paths.lastGood);
    if (read.config.port !== port) found = `The port changes from ${port} to ${read.config.port} with: homeport restart`;
  }
  void drawnFor(config).catch((error: unknown) => log.error('logo.failed', { error })); // so that nobody has to wait for it
  if (found !== problem) log[found ? 'warn' : 'info']('config', { problem: found });
  problem = found;
}).catch((error: unknown) => { log.error('config.failed', { error }); problem = 'The config could not be used. The details are in the log.'; }));

async function learnNames() {
  if (!config.tailscale) return;
  const found = namesOf(await readTailnet());
  if (!found.length || found.join() === names.join()) return;
  names = found;
  writeFileAtomic(paths.names, JSON.stringify(names));
  await refresh();
}

const app = createApp({ version, config: () => config, problem: () => problem ?? gateway.problem ?? logoProblem(config), hosts });
const server = createAdaptorServer({ fetch: app.fetch }) as Server;
server.requestTimeout = 0; // a large upload may take as long as it takes
const terminal = serveTerminal(server, () => config, hosts);
try {
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(dashboardPort(config), '127.0.0.1', resolve); });
} catch (error) {
  log.error('server.listen_failed', { error });
  console.error(`Could not listen on port ${dashboardPort(config)}: ${(error as Error).message}`);
  process.exit(1);
}
await refresh();
writeFileAtomic(paths.state, JSON.stringify({ pid: process.pid, port, version }));
log.info('started', { port, version, pid: process.pid });
void learnNames();
tellThrough(`http://127.0.0.1:${dashboardPort(config)}/api/tell`);
watchForNews(() => config);
setInterval(() => { void learnNames(); terminal.check(); }, 60_000);

// Editors save by replacing the file, so the folder is watched and not the file itself.
let soon: ReturnType<typeof setTimeout>;
const later = () => { clearTimeout(soon); soon = setTimeout(() => void refresh(), 200); };
fs.watch(paths.home, (_, file) => { if (file === path.basename(paths.config)) later(); });
fs.watch(paths.extra, later);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  server.closeAllConnections();
  terminal.close();
  closeComputer();
  closeDocker();
  await gateway.stop();
  fs.rmSync(paths.state, { force: true });
  log.info('stopped');
  process.exit(0);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void stop());
