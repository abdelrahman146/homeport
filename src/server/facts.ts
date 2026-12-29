import { type Facts, isSecret } from '../shared/docker.ts';
import { get } from './engine.ts';

/** How a container was made. What may be a password stays here until somebody asks for it. */
interface Made {
  Created: string; Image: string; Path: string; Args: string[] | null;
  Config: { Image: string; Env: string[] | null; User: string; WorkingDir: string; ExposedPorts?: Record<string, object> | null };
  HostConfig: { RestartPolicy?: { Name: string; MaximumRetryCount: number } | null; PortBindings?: Record<string, Bound[] | null> | null; Tmpfs?: Record<string, string> | null; Memory?: number };
  NetworkSettings?: { Ports?: Record<string, Bound[] | null> | null; Networks?: Record<string, object> | null } | null;
  Mounts?: { Type: string; Name?: string; Source?: string; Destination: string; RW: boolean }[] | null;
}
interface Bound { HostIp: string; HostPort: string }
const made = (id: string) => get<Made>(`/containers/${id}/json`);
/** Each part as it would be typed, so that one with spaces in it still reads as one. */
const typed = (m: Made) => [m.Path, ...(m.Args ?? [])].map((part) => (part === '' || /[\s"'$\\]/.test(part) ? `'${part.replaceAll("'", `'\\''`)}'` : part)).join(' ');
const split = (setting: string): [string, string] => { const at = setting.indexOf('='); return at < 0 ? [setting, ''] : [setting.slice(0, at), setting.slice(at + 1)]; };
const abc = new Intl.Collator('en', { numeric: true });

export async function factsOf(id: string): Promise<Facts> {
  const m = await made(id);
  const image = await get<{ Config?: { Env?: string[] | null } | null }>(`/images/${m.Image}/json`).catch(() => null);
  const came = new Set(image?.Config?.Env ?? []);
  const { RestartPolicy: again, PortBindings: wanted, Tmpfs, Memory } = m.HostConfig;
  const live = m.NetworkSettings?.Ports ?? {};
  const ports: Facts['ports'] = [];
  for (const key of new Set([...Object.keys(wanted ?? {}), ...Object.keys(live), ...Object.keys(m.Config.ExposedPorts ?? {})])) {
    const [inside = '', kind = 'tcp'] = key.split('/');
    // Docker writes it down twice, for the old and the new kind of address.
    const bound = live[key]?.length ? live[key] : (wanted?.[key] ?? []);
    const here = [...new Set(bound.map((b) => Number(b.HostPort) || null))];
    for (const one of here.length ? here : [null]) ports.push({ here: one, inside: Number(inside), kind, near: one !== null && bound.filter((b) => Number(b.HostPort) === one).every((b) => /^(127\.|::1$)/.test(b.HostIp)) });
  }
  const starts = typed(m);
  return {
    image: m.Config.Image, made: Date.parse(m.Created) || 0, starts: isSecret(starts, starts) ? null : starts, user: m.Config.User, folder: m.Config.WorkingDir,
    again: { name: (['always', 'unless-stopped', 'on-failure'] as const).find((n) => n === again?.Name) ?? 'no', tries: again?.MaximumRetryCount ?? 0 },
    ports: ports.sort((a, b) => a.inside - b.inside || (a.here ?? 0) - (b.here ?? 0)),
    keeps: [...(m.Mounts ?? []).map((k) => ({ kind: k.Type === 'volume' ? ('volume' as const) : k.Type === 'tmpfs' ? ('memory' as const) : ('folder' as const), from: (k.Type === 'volume' ? k.Name : k.Source) ?? '', inside: k.Destination, reads: !k.RW })), ...Object.keys(Tmpfs ?? {}).map((inside) => ({ kind: 'memory' as const, from: '', inside, reads: false }))],
    networks: Object.keys(m.NetworkSettings?.Networks ?? {}), most: Memory || null,
    settings: (m.Config.Env ?? []).map((s) => { const [name, value] = split(s); return { name, value: isSecret(name, value) ? null : value, own: !came.has(s) }; }).sort((a, b) => Number(b.own) - Number(a.own) || abc.compare(a.name, b.name)),
  };
}
/** One value that was kept back, or with null how it starts. */
export async function hidden(id: string, name: string | null): Promise<{ value: string }> {
  const m = await made(id);
  const value = name === null ? typed(m) : (m.Config.Env ?? []).map(split).find(([n]) => n === name)?.[1];
  if (value === undefined) throw new Error('It is not there any more.');
  return { value };
}
