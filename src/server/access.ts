import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type { Config } from './config.ts';
import { paths, writeFileAtomic } from './paths.ts';

/** The server listens on this computer only, but a website could point its own name at it (DNS rebinding). So the name has to be a known one. */
export const isKnownHost = (host: string | undefined, known: string[]) => known.includes((host ?? '').toLowerCase().replace(/:\d+$/, ''));

/** Browsers send Origin with every request that can change something. */
export function isSameOrigin(origin: string | undefined, host: string | undefined) {
  if (origin === undefined) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number, options: object) => Promise<Buffer>;
const COST = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64url')}$${(await derive(password.normalize('NFKC'), salt, 32, COST)).toString('base64url')}`;
}
async function isPassword(password: string, stored: string) {
  const [, salt = '', hash = ''] = stored.split('$');
  const wanted = Buffer.from(hash, 'base64url');
  const got = await derive(password.normalize('NFKC'), Buffer.from(salt, 'base64url'), 32, COST);
  return wanted.length === got.length && timingSafeEqual(wanted, got);
}

/** After a few wrong passwords each further one has to wait, up to a minute. */
let wrong = 0;
let nextTry = 0;
export async function login(admin: Config['admin'], username: string, password: string): Promise<{ token: string } | { wait: number } | null> {
  if (!admin?.password) return null;
  const wait = Math.ceil((nextTry - Date.now()) / 1000);
  if (wait > 0) return { wait };
  if (++wrong > 4) nextTry = Date.now() + Math.min(60, 2 ** (wrong - 4)) * 1000; // counted before the slow part, so that many at once do not slip through
  if (!(await isPassword(password, admin.password)) || username.trim() !== admin.username) return null;
  wrong = 0;
  nextTry = 0;
  return { token: sign(admin.password, Date.now() + SESSION * 1000) };
}

/** What only the admin may open, if the config turns it on at all. */
export const doorFor = (on: boolean, admin: Config['admin'], token: string | undefined) => (!on ? null : isAdmin(admin, token) ? 'open' : 'locked');

export const SESSION = 30 * 24 * 60 * 60;
function secret() {
  try { return fs.readFileSync(paths.secret, 'utf8'); } catch {
    const fresh = randomBytes(32).toString('base64url');
    writeFileAtomic(paths.secret, fresh);
    return fresh;
  }
}
/** The password is part of the signature, so a new one signs everybody out. */
const sign = (password: string, until: number) => `${until}.${createHmac('sha256', secret()).update(`${until} ${password}`).digest('base64url')}`;
export function isAdmin(admin: Config['admin'], token: string | undefined) {
  const until = Number(token?.split('.')[0]);
  if (!admin?.password || !token || !(until > Date.now())) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(sign(admin.password, until));
  return a.length === b.length && timingSafeEqual(a, b);
}
