import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Battery, Drive } from '../shared/computer.ts';

/** What a program of macOS says, or nothing when it cannot be asked. */
export const tell = (program: string, args: string[], seconds = 8) => new Promise<string>((resolve) => {
  execFile(program, args, { timeout: seconds * 1000, maxBuffer: 3e7, env: { ...process.env, LC_ALL: 'C' } }, (_, out) => resolve(out)); // some say what they know and end with an error
});

/** How long the processor has worked, and how long it could have. */
export function worked() {
  let [busy, all] = [0, 0];
  for (const { times: t } of os.cpus()) { const work = t.user + t.nice + t.sys + t.irq; busy += work; all += work + t.idle; }
  return { busy, all };
}

const pages = (text: string, name: string) => Number(new RegExp(`^"?${name}"?:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0);
/** Memory that programs hold, as the Activity Monitor counts it: not what macOS only keeps because nobody else needs the room. */
export function usedIn(vmStat: string) {
  const size = Number(/page size of (\d+)/.exec(vmStat)?.[1] ?? 4096);
  return Math.max(0, pages(vmStat, 'Anonymous pages') - pages(vmStat, 'Pages purgeable') + pages(vmStat, 'Pages wired down') + pages(vmStat, 'Pages occupied by compressor')) * size;
}
/** `level` is how short of memory macOS itself says it is: 1 is fine, 2 is tight, 4 is bad. */
export async function readMemory() {
  const [stat, more] = await Promise.all([tell('/usr/bin/vm_stat', []), tell('/usr/sbin/sysctl', ['vm.swapusage', 'kern.memorystatus_vm_pressure_level'])]);
  return { used: usedIn(stat), total: os.totalmem(), swapped: Number(/used = ([\d.]+)M/.exec(more)?.[1] ?? 0) * 2 ** 20, level: Number(/pressure_level: (\d)/.exec(more)?.[1] ?? 1) };
}

export function batteryIn(pmset: string): Omit<Battery, 'since'> | null {
  const line = /InternalBattery.*?(\d+)%;\s*([^;]+);?(.*)/.exec(pmset);
  if (!line) return null;
  const left = /(\d+):(\d\d) remaining/.exec(line[3]!);
  const minutes = left ? Number(left[1]) * 60 + Number(left[2]) : 0;
  return { level: Number(line[1]) / 100, plugged: /'AC Power'/.test(pmset), charging: /^(charging|finishing charge)/.test(line[2]!), minutes: minutes || null };
}
export const readBattery = async () => batteryIn(await tell('/usr/bin/pmset', ['-g', 'batt']));

/** Bytes that came and went over Wi-Fi and cables. What goes through a tunnel, such as Tailscale's, goes over one of them too. */
export function trafficIn(netstat: string) {
  let [came, went] = [0, 0];
  for (const line of netstat.split('\n')) {
    if (!/^en\d+\s.*<Link#/.test(line)) continue;
    const end = line.trim().split(/\s+/).slice(-7).map(Number); // an address can be missing in the middle, so it is counted from the end
    came += end[2]!; went += end[5]!;
  }
  return { in: came, out: went };
}
export const readTraffic = async () => trafficIn(await tell('/usr/sbin/netstat', ['-ibn']));

/** Drives somebody plugged in, without those that macOS keeps for itself. */
export const drivesIn = (df: string) => df.split('\n').slice(1).flatMap((line) => { const place = /%\s+(\/Volumes\/.+)$/.exec(line)?.[1]; return place ? [place] : []; });
export async function readDrives(): Promise<Drive[]> {
  const others = drivesIn(await tell('/bin/df', ['-kl'], 3));
  const read = async (place: string, name: string) => { try { const s = await statfs(place); return [{ name, free: s.bavail * s.bsize, total: s.blocks * s.bsize }]; } catch { return []; } };
  return (await Promise.all([read(os.homedir(), 'This Mac'), ...others.map((place) => read(place, path.basename(place)))])).flat();
}
