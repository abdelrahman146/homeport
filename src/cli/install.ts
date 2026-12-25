import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PACKAGE_ROOT, ensureHome, paths } from '../server/paths.ts';

export const npm = (args: string[], cwd: string) => spawnSync('npm', args, { cwd, stdio: 'inherit' });
/** Whether this is the copy that `install` made, not a clone or a downloaded release. */
export const isInstalledCopy = () => fs.existsSync(paths.app) && fs.realpathSync(PACKAGE_ROOT) === fs.realpathSync(paths.app);

/** Copies this build into `~/homeport/app` and puts the command on the PATH. `beforeSwap` runs once the new copy is complete. */
export async function installApp(beforeSwap: () => Promise<void>) {
  if (isInstalledCopy()) throw new Error('This is already the installed copy. Run "install" from a downloaded release or a clone.');
  ensureHome();
  const next = `${paths.app}.next`;
  fs.rmSync(next, { recursive: true, force: true });
  fs.mkdirSync(next, { recursive: true });
  const give = (message: string): never => { fs.rmSync(next, { recursive: true, force: true }); throw new Error(message); };
  for (const item of ['dist', 'assets', 'package.json']) fs.cpSync(path.join(PACKAGE_ROOT, item), path.join(next, item), { recursive: true });
  rememberReleases(next);

  console.log('Installing dependencies…');
  if (npm(['install', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], next).status !== 0) give('npm could not install the dependencies. The previous version, if any, was left as it was.');
  // The copy in use is only replaced by one that can start.
  const trial = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(path.join(next, 'dist', 'server', 'app.js')).href)}); await import('node-pty'); process.exit(0)`], { cwd: next, encoding: 'utf8' });
  if (trial.status !== 0) give(`The new copy cannot start, so the previous version was left as it was.\n${trial.stderr.trim().slice(-800)}`);
  await beforeSwap();
  const old = `${paths.app}.old`;
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(paths.app)) fs.renameSync(paths.app, old);
  fs.renameSync(next, paths.app);
  fs.rmSync(old, { recursive: true, force: true });

  const command = commandFile();
  const bin = path.dirname(command);
  fs.mkdirSync(bin, { recursive: true });
  // Node's own path can contain its version (Homebrew, nvm) and vanish on an upgrade, so fall back to the one on the PATH.
  fs.rmSync(command, { force: true });
  fs.writeFileSync(command, `#!/bin/sh\nnode="${process.execPath}"\n[ -x "$node" ] || node=node\nexec "$node" "${path.join(paths.app, 'dist', 'cli', 'index.js')}" "$@"\n`, { mode: 0o755 });
  return { command, bin, onPath: (process.env.PATH ?? '').split(path.delimiter).some((p) => path.resolve(p) === bin) };
}

/** Where npm puts global commands: on the PATH of everyone who has npm. */
export function commandFile() {
  const prefix = spawnSync('npm', ['prefix', '-g'], { encoding: 'utf8' }).stdout?.trim();
  if (!prefix) throw new Error('npm was not found. Install Node.js from nodejs.org first.');
  return path.join(process.env.HOMEPORT_BIN ?? path.join(prefix, 'bin'), 'homeport');
}

/** Published releases already say where the next ones will be. A clone is told by its Git remote. */
function rememberReleases(app: string) {
  const file = path.join(app, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as { releases?: string };
  if (pkg.releases || !fs.existsSync(path.join(PACKAGE_ROOT, '.git'))) return;
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: PACKAGE_ROOT, encoding: 'utf8' }).stdout?.trim() ?? '';
  const releases = releasesOf(remote);
  if (releases) fs.writeFileSync(file, JSON.stringify({ ...pkg, releases }, null, 2) + '\n');
}
export function releasesOf(remote: string) {
  const repository = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(remote)?.[1];
  return repository ? `https://github.com/${repository}/releases` : null;
}
