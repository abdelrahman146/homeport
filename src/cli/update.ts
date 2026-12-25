import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PACKAGE_ROOT, paths } from '../server/paths.ts';
import { npm } from './install.ts';

export interface Release { version: string; page: string; file: string }
interface Package { version: string; releases?: string }

export const readPackage = (root = PACKAGE_ROOT) => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Package;

/** `null` for anything that is not a plain release number, such as 1.2.0-beta. */
const parse = (version: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number) ?? null;
export function isNewer(candidate: string, current: string) {
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return false;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i]! > b[i]!;
}

/**
 * The latest release when it is newer than this copy. Being offline, a copy that does not know where
 * its releases are, or a project without releases all mean "nothing to offer", never an error.
 */
export async function findUpdate({ version, releases } = readPackage()): Promise<Release | null> {
  if (!releases) return null;
  try {
    // GitHub answers with a redirect to the newest tag. Unlike its API, this link has no hourly limit.
    const answer = await fetch(`${releases}/latest`, { redirect: 'manual', signal: AbortSignal.timeout(2000) });
    const tag = /\/releases\/tag\/([^/?#]+)$/.exec(answer.headers.get('location') ?? '')?.[1];
    if (!tag || !isNewer(tag, version)) return null;
    const file = `${releases}/download/${tag}/homeport.tgz`;
    // A release made on the website has no file until the workflow has built it.
    if ((await fetch(file, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(2000) })).status >= 400) return null;
    return { version: tag.replace(/^v/, ''), page: `${releases}/tag/${tag}`, file };
  } catch { return null; }
}

/** Downloads a release and lets its own installer replace this copy, so a release can change how it is installed. */
export function installUpdate(release: Release) {
  const folder = path.join(paths.run, 'update');
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  try {
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ private: true, dependencies: { 'homeport': release.file } }));
    console.log(`Downloading version ${release.version}…`);
    if (npm(['install', '--omit=optional', '--no-audit', '--no-fund', '--loglevel=error'], folder).status !== 0) return false;
    const entry = path.join(folder, 'node_modules', 'homeport', 'dist', 'cli', 'index.js');
    return spawnSync(process.execPath, [entry, 'install'], { stdio: 'inherit' }).status === 0;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
