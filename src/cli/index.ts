#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Homeport needs Node.js 22.13 or newer. You have ${process.versions.node}.`);
  process.exit(1);
}

const { PACKAGE_ROOT, ensureHome, paths } = await import('../server/paths.ts');
const { changeConfig, needConfig, readConfig } = await import('../server/config.ts');
const { dashboardPort, endLeftover, findNginx } = await import('../server/nginx.ts');
const { logFile } = await import('../server/log.ts');
const { startApp, stateOf, stopApp, tellThrough } = await import('../server/apps.ts');
const { readServing, readTailnet, targetOf } = await import('../server/tailscale.ts');
const { quitTerminals } = await import('../server/terminal.ts');
const { isPortFree, portOwner } = await import('./ports.ts');
const { findUpdate, installUpdate, readPackage } = await import('./update.ts');
const { commandFile, installApp, isInstalledCopy } = await import('./install.ts');
const { ask, canAsk, yes } = await import('./ask.ts');
const { choosePassword, connect, disconnect, getNginx } = await import('./setup.ts');
const { computerName, isLoaded, openInBrowser, startService, stopService } = await import('./macos.ts');

const HELP = `Homeport: one address for the apps on this computer

  homeport setup                 Get everything ready, one step at a time
  homeport start                 Start it now, and from now on at every login
  homeport stop                  Stop it until the next login
  homeport restart               Restart it
  homeport status                Show Homeport, its address and your apps
  homeport open                  Open the dashboard in the browser
  homeport connect [--replace]   Send your Tailscale address to Homeport
  homeport password              Set the admin of the dashboard
  homeport app list              Show your apps
  homeport app start <app>       Start an app
  homeport app stop <app>        Stop an app
  homeport tell <text>           Show a message on the dashboard and on your devices
                                 --title <title>, and --app <app> to say whose it is
  homeport logs [-n N]           Show today's log
  homeport doctor                Check that everything needed is there
  homeport install               Install or update from this copy
  homeport uninstall             Remove Homeport, but keep your config

Your apps are in ${paths.config}
`;
const installedCli = path.join(paths.app, 'dist', 'cli', 'index.js');
const fail = (message: string): never => { console.error(message); process.exit(1); };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Homeport itself, or with `front` nginx in front of it. */
async function answers(port: number, front = false) {
  try {
    const r = await fetch(`http://127.0.0.1:${front ? port : dashboardPort({ port })}/api/health`, { signal: AbortSignal.timeout(1500) });
    return ((await r.json()) as { app: string }).app === 'homeport';
  } catch { return false; }
}
async function runningPort() {
  try { const { port } = JSON.parse(fs.readFileSync(paths.state, 'utf8')) as { port: number }; return (await answers(port)) ? port : null; } catch { return null; }
}
async function problemOf(port: number) {
  try { return ((await (await fetch(`http://127.0.0.1:${dashboardPort({ port })}/api/problem`, { signal: AbortSignal.timeout(1500) })).json()) as { problem: string | null }).problem; } catch { return null; }
}

async function start() {
  const running = await runningPort();
  if (running) { console.log(`Already running at http://localhost:${running}`); return running; }
  ensureHome();
  const { port } = needConfig();
  await getNginx();
  await stopService(); // left over from a start that did not work
  await endLeftover();
  for (const p of [port, dashboardPort({ port })]) {
    if (await isPortFree(p)) continue;
    const owner = portOwner(p);
    fail(`Port ${p} is already used by ${owner ? `${owner.name} (process ${owner.pid})` : 'another program'}. Choose another "port" in ${paths.config}.`);
  }
  startService(path.join(PACKAGE_ROOT, 'dist', 'server', 'main.js'));
  for (let i = 0; i < 100; i++) {
    if (await answers(port, true)) {
      console.log(`Homeport is running at http://localhost:${port}`);
      const problem = await problemOf(port);
      if (problem) console.log(`But: ${problem}`);
      return port;
    }
    await pause(100);
  }
  const problem = await problemOf(port);
  return fail(`It did not start.${problem ? `\n${problem}` : ''}\nMore details: ${logFile()} and ${path.join(paths.logs, 'nginx.log')}`);
}
async function stop() {
  const was = isLoaded();
  await stopService();
  console.log(was ? 'Stopped. Your apps go on running. Homeport starts again at the next login.' : 'Not running.');
}

async function listApps() {
  const { apps } = needConfig();
  const rows = await Promise.all(Object.entries(apps).map(async ([id, app]) => ({ id, app, state: await stateOf(id, app) })));
  if (!rows.length) { console.log(`No apps yet. Add them in ${paths.config}`); return; }
  const wide = Math.max(...rows.map((r) => r.id.length));
  for (const { id, app, state } of rows) console.log(`${state === 'running' ? '●' : '○'} ${id.padEnd(wide)}  ${state.padEnd(8)} /apps/${id}/  (port ${app.port})`);
}
const addressOf = async (port: number) => {
  const { name } = await readTailnet();
  const serving = (await readServing()).find((s) => s.scheme === 'https' && s.port === 443 && s.target === targetOf(port));
  return name && serving ? `https://${name}` : null;
};
async function status() {
  const port = await runningPort();
  if (!port) console.log('Not running. Start it with: homeport start');
  else {
    console.log(`Running at http://localhost:${port}`);
    const read = readConfig();
    if ('problem' in read || read.config.tailscale) { const address = await addressOf(port); console.log(address ? `From your devices: ${address}` : 'Not reachable from your devices. Change that with: homeport connect'); }
    const problem = await problemOf(port);
    if (problem) console.log(`Problem: ${problem}`);
  }
  console.log();
  await listApps();
}
async function controlApp(what: string | undefined, id: string | undefined) {
  if (what === undefined || what === 'list') return listApps();
  if (what !== 'start' && what !== 'stop') return fail(`Unknown command "app ${what}".\n\n${HELP}`);
  const { apps } = needConfig();
  if (!id || !Object.hasOwn(apps, id)) return fail(`${id ? `There is no app "${id}"` : 'Which app?'} Your apps: ${Object.keys(apps).join(', ') || 'none yet'}`);
  const app = apps[id]!;
  const up = (await stateOf(id, app)) === 'running';
  if (up === (what === 'start')) { console.log(`${app.name} is ${up ? 'already running' : 'not running'}.`); return; }
  tellThrough(`http://127.0.0.1:${dashboardPort(needConfig())}/api/tell`);
  console.log(`${what === 'start' ? 'Starting' : 'Stopping'} ${app.name}…`);
  await (what === 'start' ? startApp : stopApp)(id, app);
  console.log(what === 'start' ? 'Running.' : 'Stopped.');
}

async function tell(text: string, title: string | undefined, app: string | undefined) {
  if (!text && !title) fail('Say what to show, for example: homeport tell "The film is ready"');
  const port = (await runningPort()) ?? fail('Not running. Start it with: homeport start');
  const answer = await fetch(`http://127.0.0.1:${dashboardPort({ port })}/api/tell`, { method: 'POST', body: JSON.stringify({ text, title, app }), signal: AbortSignal.timeout(5000) });
  if (!answer.ok) fail(((await answer.json().catch(() => ({}))) as { error?: string }).error ?? 'It did not work. The details are in the log.');
}

async function doctor() {
  let ok = true;
  const line = (good: boolean, name: string, text: string) => { ok &&= good; console.log(`${good ? '✓' : '✗'} ${name.padEnd(10)} ${text}`); };
  line(true, 'Node.js', process.versions.node);
  const nginx = findNginx();
  line(!!nginx, 'nginx', nginx ?? 'missing. Run: homeport setup');
  const read = readConfig();
  line('config' in read, 'Config', 'config' in read ? paths.config : read.problem);
  const port = await runningPort();
  line(!!port, 'Homeport', port ? `running at http://localhost:${port}` : 'not running. Run: homeport start');
  const problem = port && (await problemOf(port));
  if (problem) line(false, 'Problem', problem);
  if (!('config' in read) || read.config.tailscale) {
    const { state, name } = await readTailnet();
    line(state === 'on', 'Tailscale', state === 'on' ? `connected as ${name}` : state === 'missing' ? 'not installed' : state === 'off' ? 'turned off' : 'not signed in');
    if (state === 'on' && port) { const address = await addressOf(port); line(!!address, 'Address', address ?? 'does not lead to Homeport. Run: homeport connect'); }
  }
  if ('config' in read) line(!!read.config.admin?.password, 'Admin', read.config.admin?.password ? read.config.admin.username : 'no password yet, so nobody can start and stop apps on the dashboard. Run: homeport password');
  if ('config' in read && read.config.terminal) line(!!read.config.admin?.password, 'Terminal', read.config.admin?.password ? 'on, for the admin' : 'on, but nobody can open it before there is a password. Run: homeport password');
  if ('config' in read && read.config.files) line(!!read.config.admin?.password, 'Files', read.config.admin?.password ? 'on, for the admin' : 'on, but nobody can open them before there is a password. Run: homeport password');
  if ('config' in read && read.config.notes) line(!!read.config.admin?.password, 'Notes', read.config.admin?.password ? 'on, for the admin' : 'on, but nobody can open them before there is a password. Run: homeport password');
  if ('config' in read && read.config.code) line(!!read.config.admin?.password, 'Code', read.config.admin?.password ? 'on, for the admin' : 'on, but nobody can open it before there is a password. Run: homeport password');
  if ('config' in read && read.config.computer) line(!!read.config.admin?.password, 'Computer', read.config.admin?.password ? 'on, for the admin' : 'on, but nobody can open it before there is a password. Run: homeport password');
  if (!ok) process.exitCode = 1;
}

async function setup() {
  if (!canAsk()) fail('Run this in a terminal, so that it can ask you things.');
  ensureHome();
  const config = needConfig();
  await getNginx();
  console.log('✓ nginx\n');
  const suggested = config.name === 'Homeport' ? computerName() : config.name;
  const name = (await ask(`Name of your dashboard [${suggested}]: `))?.trim() || suggested;
  if (name !== config.name) changeConfig([[['name'], name]]);
  if (!config.admin?.password) { console.log('\nChoose who may start and stop apps on the dashboard.'); await choosePassword(); }
  console.log();
  const port = (await runningPort()) ?? (await start());
  if (config.tailscale) { const address = await connect(port); if (address) console.log(`\n${name} is at ${address}`); }
  console.log(`\nYour apps go into ${paths.config}`);
}

function logs(count: number) {
  const file = logFile();
  if (!fs.existsSync(file)) { console.log('Nothing logged today.'); return; }
  console.log(fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(-count).join('\n'));
  console.log(`\n${file}`);
}

async function uninstall() {
  if (!canAsk() || !(await yes('Remove Homeport from this computer? Your apps, config and icons stay.'))) return;
  const read = readConfig();
  const port = (await runningPort()) ?? ('config' in read ? read.config.port : null);
  if (port) await disconnect(port);
  await stopService(true);
  await quitTerminals();
  for (const file of [commandFile(), paths.app, paths.helpers, paths.run]) fs.rmSync(file, { recursive: true, force: true });
  console.log(`Removed. What is left is in ${paths.home}`);
}

/** Offers a newer release to the installed app. After updating, the new version carries out the command. */
async function offerUpdate() {
  if (process.env.HOMEPORT_NO_UPDATE || !canAsk() || !isInstalledCopy()) return;
  const release = await findUpdate();
  if (!release) return;
  console.log(`Homeport ${release.version} is available. You have ${readPackage().version}.\nWhat's new: ${release.page}`);
  if (!(await yes('Update now?'))) { console.log(); return; }
  process.env.HOMEPORT_NO_UPDATE = '1';
  if (!installUpdate(release)) { console.error(`\nThe update did not work. You still have version ${readPackage().version}.\n`); return; }
  console.log();
  process.exit(spawnSync(process.execPath, [installedCli, ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1);
}

const { values, positionals } = (() => {
  try {
    return parseArgs({ allowPositionals: true, options: { replace: { type: 'boolean' }, lines: { type: 'string', short: 'n' }, title: { type: 'string' }, app: { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } } });
  } catch (e) { return fail(`${(e as Error).message}\n\n${HELP}`); }
})();

try {
  if (process.platform !== 'darwin' && !values.version && !values.help) fail('Homeport runs on macOS for now.');
  if (!values.version && !values.help && positionals[0] !== 'install') await offerUpdate();
  if (values.version) console.log(readPackage().version);
  else if (values.help) console.log(HELP);
  else switch (positionals[0]) {
    case 'setup': await setup(); break;
    case 'start': await start(); break;
    case 'stop': await stop(); break;
    case 'restart': await stopService(); await start(); break;
    case 'status': await status(); break;
    case 'open': openInBrowser(`http://localhost:${(await runningPort()) ?? fail('Not running. Start it with: homeport start')}`); break;
    case 'connect': {
      const address = await connect((await runningPort()) ?? fail('Start Homeport first: homeport start'), values.replace);
      console.log(address ? `Homeport is at ${address}` : 'Nothing was changed.');
      break;
    }
    case 'password': ensureHome(); await choosePassword(); break;
    case 'app': case 'apps': await controlApp(positionals[1], positionals[2]); break;
    case 'tell': await tell(positionals.slice(1).join(' '), values.title, values.app); break;
    case 'logs': logs(Number(values.lines) || 50); break;
    case 'doctor': await doctor(); break;
    case 'uninstall': await uninstall(); break;
    case 'install': {
      const before = fs.existsSync(paths.app) ? readPackage(paths.app).version : null;
      let wasRunning = false;
      const { command, bin, onPath } = await installApp(async () => { wasRunning = isLoaded(); if (wasRunning) await stopService(); });
      console.log(before ? `\nUpdated from ${before} to ${readPackage().version}.` : `\nInstalled. The command is ${command}`);
      if (!onPath) console.log(`Add ${bin} to your PATH to use it from anywhere.`);
      if (wasRunning) spawnSync(process.execPath, [installedCli, 'start'], { stdio: 'inherit', env: { ...process.env, HOMEPORT_NO_UPDATE: '1' } });
      else if (!before) console.log('Next: homeport setup');
      break;
    }
    case undefined: console.log(HELP); break;
    default: fail(`Unknown command "${positionals[0]}".\n\n${HELP}`);
  }
} catch (e) {
  fail((e as Error).message);
}
