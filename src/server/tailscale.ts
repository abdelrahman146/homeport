import { execFile } from 'node:child_process';
import { findProgram } from './nginx.ts';

export const findTailscale = () => findProgram('tailscale', []) ?? findProgram('Tailscale', ['/Applications/Tailscale.app/Contents/MacOS/Tailscale']);

export function tailscale(args: string[], timeout = 10_000) {
  return new Promise<{ ok: boolean; out: string }>((resolve) => {
    const program = findTailscale();
    if (!program) { resolve({ ok: false, out: 'Tailscale is not installed.' }); return; }
    execFile(program, args, { timeout, env: { ...process.env, TAILSCALE_BE_CLI: '1' } }, (error, stdout, stderr) => resolve({ ok: !error, out: error ? (stderr || stdout || error.message).trim() : stdout }));
  });
}

export interface Tailnet { state: 'missing' | 'signed-out' | 'off' | 'on'; name: string | null }
export async function readTailnet(): Promise<Tailnet> {
  if (!findTailscale()) return { state: 'missing', name: null };
  const { out } = await tailscale(['status', '--json']);
  return parseTailnet(out);
}
export function parseTailnet(json: string): Tailnet {
  try {
    const { BackendState, Self } = JSON.parse(json) as { BackendState: string; Self?: { DNSName?: string } };
    const name = Self?.DNSName?.replace(/\.$/, '').toLowerCase() || null;
    return { state: BackendState === 'Running' ? 'on' : BackendState === 'NeedsLogin' || BackendState === 'NoState' ? 'signed-out' : 'off', name };
  } catch { return { state: 'off', name: null }; }
}
/** This computer in the tailnet: laptop.example.ts.net, and laptop for short. */
export const namesOf = ({ name }: Tailnet) => (name ? [name, name.split('.')[0]!] : []);

export interface Serving { scheme: 'https' | 'http'; port: number; target: string }
/** What the plain address of this computer opens now, by port. Other paths and services are left out, and left alone. */
export function parseServing(json: string): Serving[] {
  try {
    const { TCP, Web } = JSON.parse(json || '{}') as { TCP?: Record<string, { HTTPS?: boolean }>; Web?: Record<string, { Handlers?: Record<string, { Proxy?: string; Path?: string; Text?: string }> }> };
    return Object.entries(Web ?? {}).flatMap(([where, { Handlers }]) => {
      const port = Number(where.split(':').at(-1));
      const root = Handlers?.['/'];
      return root ? [{ scheme: TCP?.[port]?.HTTPS ? 'https' as const : 'http' as const, port, target: root.Proxy ?? root.Path ?? 'a text' }] : [];
    });
  } catch { return []; }
}
export const readServing = async () => parseServing((await tailscale(['serve', 'status', '--json'])).out);

export const targetOf = (port: number) => `http://127.0.0.1:${port}`;
/** Stays after a restart of the computer. */
export const serve = (scheme: 'https' | 'http', on: number, port: number) => tailscale(['serve', '--bg', '--yes', `--${scheme}=${on}`, targetOf(port)], 30_000);
export const unserve = (scheme: 'https' | 'http', on: number) => tailscale(['serve', '--yes', `--${scheme}=${on}`, 'off'], 30_000);
