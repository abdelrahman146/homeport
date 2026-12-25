import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/** Points Homeport at an empty home folder. Must run before any server module is imported. */
export function freshHome() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'homeport-test-')));
  process.env.HOMEPORT_HOME = home;
  return home;
}
export async function until(check: () => boolean | Promise<boolean>, what: string, ms = 6_000) {
  for (const end = Date.now() + ms; !(await check());) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}
/** A free port with a free one after it. */
export async function freePort(): Promise<number> {
  const listen = (port: number) => new Promise<net.Server | null>((resolve) => { const s = net.createServer(); s.once('error', () => resolve(null)); s.listen(port, '127.0.0.1', () => resolve(s)); });
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 28_000); // the system hands out the ones above in order, which would give the next app the port after this one
    const taken = await Promise.all([listen(port), listen(port + 1)]);
    await Promise.all(taken.map((s) => s && new Promise((r) => s.close(r))));
    if (taken.every(Boolean)) return port;
  }
}
