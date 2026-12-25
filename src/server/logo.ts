import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Config } from './config.ts';
import { log } from './log.ts';
import { PACKAGE_ROOT, paths } from './paths.ts';

const ASSETS = path.join(PACKAGE_ROOT, 'assets');
const OWN = path.join(ASSETS, 'logo.svg');
const KINDS = ['.svg', '.png', '.jpg', '.jpeg', '.webp'];
/** What browsers, phones and links ask for. All are drawn from the logo by draw.ts. */
export const PICTURES = ['icon-48.png', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'share.jpg'];

/** A picture named in the config: a file inside the home folder, also after following links. */
export function pictureIn(name: string | undefined, kinds: string[]) {
  if (!name || !kinds.includes(path.extname(name).toLowerCase())) return null;
  try {
    const home = fs.realpathSync(paths.home);
    const file = fs.realpathSync(path.resolve(home, name));
    return file.startsWith(home + path.sep) && kinds.includes(path.extname(file).toLowerCase()) && fs.statSync(file).isFile() ? file : null;
  } catch { return null; }
}

type Named = Pick<Config, 'name' | 'logo'>;
const folder = () => path.join(paths.run, 'logo');
const drawing = new Map<string, Promise<string>>();
/** Logos that could not be drawn, by their version. */
const broken = new Map<string, string>();

function versionOf(file: string, name: string) {
  const { mtimeMs, size } = fs.statSync(file);
  const code = fs.statSync(path.join(import.meta.dirname, `draw${path.extname(import.meta.filename)}`)).mtimeMs; // an update may draw differently
  return createHash('sha256').update(JSON.stringify([file, mtimeMs, size, name, code])).digest('hex').slice(0, 12);
}
/** The logo in use, which is Homeport's own when there is no other or it does not work. */
function logoOf({ name, logo }: Named) {
  const file = pictureIn(logo, KINDS);
  if (file) { const version = versionOf(file, name); if (!broken.has(version)) return { file, version }; }
  return { file: OWN, version: versionOf(OWN, name) };
}
/** Changes with the logo and the name, so that browsers do not keep an old picture. */
export const logoVersion = (config: Named) => logoOf(config).version;

export function logoProblem({ name, logo }: Named) {
  if (logo === undefined) return null;
  if (!KINDS.includes(path.extname(logo).toLowerCase())) return `The logo has to be a picture that ends in ${KINDS.slice(0, -1).join(', ')} or ${KINDS.at(-1)}.`;
  const file = pictureIn(logo, KINDS);
  if (!file) return `There is no logo at ${path.resolve(paths.home, logo)}. It has to be a file in this folder.`;
  const why = broken.get(versionOf(file, name));
  return why ? `The logo ${logo} cannot be read as a picture: ${why}` : null;
}

async function draw(file: string, name: string, version: string) {
  const out = path.join(folder(), version);
  if (fs.existsSync(out)) return out;
  const partial = `${out}.part`;
  fs.rmSync(partial, { recursive: true, force: true });
  fs.mkdirSync(partial, { recursive: true });
  try {
    await promisify(execFile)(process.execPath, [...process.execArgv.filter((a) => !a.startsWith('--watch')), path.join(import.meta.dirname, `draw${path.extname(import.meta.filename)}`), file, name, partial, ASSETS], { timeout: 60_000 });
    fs.renameSync(partial, out);
  } catch (error) {
    fs.rmSync(partial, { recursive: true, force: true });
    throw error;
  }
  for (const old of fs.readdirSync(folder())) if (old !== version && old !== 'fonts' && !drawing.has(old.replace('.part', ''))) fs.rmSync(path.join(folder(), old), { recursive: true, force: true });
  return out;
}

/** The folder with all pictures for this config, drawn first if necessary. */
export async function drawnFor(config: Named): Promise<string> {
  const { file, version } = logoOf(config);
  let job = drawing.get(version);
  if (!job) drawing.set(version, (job = draw(file, config.name, version).finally(() => drawing.delete(version))));
  try { return await job; } catch (error) {
    if (file === OWN) throw error;
    if (!broken.has(version)) {
      broken.set(version, ((error as { stderr?: string }).stderr || (error as Error).message).trim().split('\n').at(-1)!);
      log.warn('logo.failed', { file, error });
    }
    return drawnFor(config);
  }
}
