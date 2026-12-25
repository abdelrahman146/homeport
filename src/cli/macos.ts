import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LABEL, paths } from '../server/paths.ts';

/**
 * Starting at login, the way macOS does it. Everything the rest of Homeport needs to know about the system is in this file,
 * so that another system only needs another one like it.
 */
const agent = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const domain = `gui/${process.getuid?.() ?? 501}`;
const launchctl = (...args: string[]) => spawnSync('launchctl', args, { encoding: 'utf8' });
const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const isLoaded = () => launchctl('print', `${domain}/${LABEL}`).status === 0;

/** Starts Homeport now, and from now on at every login. */
export function startService(main: string) {
  // Apps are started with the PATH of the terminal this is run from: at login macOS knows neither Homebrew nor nvm.
  const folders = (process.env.PATH ?? '').split(path.delimiter).filter((dir) => dir && !dir.includes('node_modules')); // npm adds its own while it runs a script
  const env = { PATH: folders.join(path.delimiter), ...(process.env.LANG && { LANG: process.env.LANG }), ...(process.env.HOMEPORT_HOME && { HOMEPORT_HOME: paths.home }) };
  // The path of Node can contain its version and vanish with an upgrade, so fall back to the one on the PATH.
  const program = ['/bin/sh', '-c', 'node="$1"; [ -x "$node" ] || node=node; exec "$node" "$2"', 'homeport', process.execPath, main];
  const text = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${program.map((p) => `<string>${xml(p)}</string>`).join('')}</array>
  <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict>
  <key>WorkingDirectory</key><string>${xml(paths.home)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>${xml(path.join(paths.logs, 'startup.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(path.join(paths.logs, 'startup.log'))}</string>
</dict>
</plist>
`;
  fs.mkdirSync(path.dirname(agent), { recursive: true });
  fs.writeFileSync(agent, text, { mode: 0o600 });
  launchctl('enable', `${domain}/${LABEL}`);
  const { status, stderr } = launchctl('bootstrap', domain, agent);
  if (status !== 0) throw new Error(`macOS did not start Homeport: ${stderr.trim()}`);
}

/** Stops it. It starts again at the next login, unless `forGood`. */
export async function stopService(forGood = false) {
  launchctl('bootout', `${domain}/${LABEL}`);
  for (let i = 0; i < 100 && isLoaded(); i++) await new Promise((r) => setTimeout(r, 100));
  if (forGood) fs.rmSync(agent, { force: true });
}

export const openInBrowser = (what: string) => spawnSync('open', [what]);
export const computerName = () => spawnSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).stdout?.trim() || os.hostname();
