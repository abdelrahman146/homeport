import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const usual = path.join(os.homedir(), 'homeport');
export const HOME = path.resolve(process.env.HOMEPORT_HOME ?? usual);
/** Where this copy of the program lies: the folder with package.json. */
export const PACKAGE_ROOT = path.resolve(import.meta.dirname, '../..');
/** Names this installation to the system. A second home, such as one for tests, gets a name of its own. */
export const LABEL = HOME === usual ? 'homeport' : `homeport.${createHash('sha256').update(HOME).digest('hex').slice(0, 8)}`;

const at = (...parts: string[]) => path.join(HOME, ...parts);
export const paths = {
  home: HOME, config: at('config.yaml'), app: at('app'), icons: at('icons'), logs: at('logs'), favourites: at('favourites.json'),
  /** What was chosen in the window about this computer. */
  computer: at('computer.json'),
  /** What was told, who may tell, and the devices that asked for it. */
  news: at('news.json'),
  /** Programs that understand languages, installed from the dashboard. */
  helpers: at('helpers'),
  nginx: at('nginx'), nginxConfig: at('nginx', 'nginx.conf'), extra: at('nginx', 'extra'),
  /** What Homeport remembers while it runs. Nothing in here has to be kept. */
  run: at('run'), state: at('run', 'state.json'), secret: at('run', 'secret'), lastGood: at('run', 'last-good.yaml'), names: at('run', 'names.json'), nginxPid: at('run', 'nginx.pid'), past: at('run', 'past.json'), containers: at('run', 'containers.json'),
};

export function writeFileAtomic(file: string, text: string, mode = 0o600) {
  const partial = `${file}.${process.pid}.part`;
  fs.writeFileSync(partial, text, { mode });
  fs.renameSync(partial, file);
}

const FIRST_CONFIG = `# Homeport uses changes as soon as you save this file.

# The name of the dashboard.
name: Homeport

# Your own logo, as SVG, PNG, JPEG or WebP: a file in this folder. It becomes the icon in the browser and on
# the home screen, and is on the picture that chats show for a link. Without it, Homeport's own is used.
# logo: icons/logo.svg

# Homeport listens here, and on the port after it. Run "homeport restart" after changing it.
port: 4700

# Makes the dashboard reachable from your other devices.
tailscale: true

# Who may start and stop apps on the dashboard. Set the password with: homeport password
admin:
  username: admin

# A command line on the dashboard, that can do everything you can do on this computer. Only the admin can open it.
# Set the password with: homeport password
# terminal: true

# Your files on the dashboard, to find, look around, download and upload. Only the admin can open them.
# files: true

# Notes to write and read on every device, kept as Markdown files in Documents/Notes. Only the admin can open them.
# notes: true

# Projects and scripts, to read, edit and run on this computer. It can do everything you can do on this computer. Only
# the admin can open it.
# code: true

# How this computer is doing: processor, memory, storage, battery, network, and what uses them. Only the admin can
# open it, and quit programs from there.
# computer: true

# Docker, when it is on this computer: containers, their logs and files, a command line inside of them, and cleaning
# up. Only the admin can open it.
# docker: true

# Each app is served at /apps/<its key>/. For example:
#
#   recipes:
#     name: Recipes
#     description: What we like to cook
#     icon: icons/recipes.svg        # a file in this folder
#     port: 5000                     # where it listens on 127.0.0.1
#     health: /                      # answers when the app is up
#     widget: /widget                # what it shows on the desktop, see the README
#     start: recipes start
#     stop: recipes stop             # without it, Homeport ends what "start" began
apps: {}
`;

export function ensureHome() {
  for (const dir of [paths.home, paths.icons, paths.logs, paths.extra, path.join(paths.run, 'tmp')]) fs.mkdirSync(dir, { recursive: true });
  fs.chmodSync(paths.run, 0o700);
  if (!fs.existsSync(paths.config)) fs.writeFileSync(paths.config, FIRST_CONFIG, { mode: 0o600, flag: 'wx' });
}
