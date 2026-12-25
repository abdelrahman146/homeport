import { spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

const canListen = (port: number) => new Promise<boolean>((resolve) => {
  const server = net.createServer();
  server.once('error', () => resolve(false));
  server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
});
const answers = (port: number, host: string) => new Promise<boolean>((resolve) => {
  const socket = net.connect({ port, host, timeout: 500 });
  const done = (value: boolean) => { socket.destroy(); resolve(value); };
  socket.once('connect', () => done(true)).once('error', () => done(false)).once('timeout', () => done(false));
});
/** A program that only listens on ::1 does not stop us from listening, but browsers would open it for "localhost". */
export const isPortFree = async (port: number) => (await canListen(port)) && !(await answers(port, '127.0.0.1')) && !(await answers(port, '::1'));

export async function nextFreePort(from: number) {
  for (let port = from; port < Math.min(from + 200, 65535); port++) if (await isPortFree(port)) return port;
  throw new Error('No free port found.');
}

const output = (command: string, args: string[]) => spawnSync(command, args, { encoding: 'utf8', windowsHide: true }).stdout ?? '';

/** The process listening on a port, or null when it belongs to another user or cannot be found. */
export function portOwner(port: number): { pid: number; name: string } | null {
  if (process.platform === 'win32') {
    // The word LISTENING is translated, so look for a peer on port 0 instead.
    const line = output('netstat', ['-ano', '-p', 'TCP']).split('\n').map((l) => l.trim().split(/\s+/)).find((c) => c[1]?.endsWith(`:${port}`) && c[2]?.endsWith(':0'));
    const pid = Number(line?.[4]);
    if (!pid) return null;
    const name = /^"([^"]+)"/.exec(output('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']).trim())?.[1];
    return { pid, name: name ?? 'unknown' };
  }
  const pid = Number(output('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).split('\n')[0]);
  if (!pid) return null;
  const program = output('ps', ['-p', String(pid), '-o', 'comm=']).trim();
  const args = output('ps', ['-ww', '-p', String(pid), '-o', 'command=']).trim().slice(program.length).trim();
  return { pid, name: [path.basename(program) || 'unknown', args.length > 60 ? `${args.slice(0, 60)}…` : args].filter(Boolean).join(' ') };
}

export const isRunning = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

export async function killProcess(pid: number) {
  try { process.kill(pid, 'SIGTERM'); } catch { return !isRunning(pid); }
  for (let i = 0; i < 50; i++) {
    if (!isRunning(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  await new Promise((r) => setTimeout(r, 300));
  return !isRunning(pid);
}
