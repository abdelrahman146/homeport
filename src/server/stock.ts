import net from 'node:net';
import os from 'node:os';
import type { About, Download, Image, Order, Port, Stock, Volume } from '../shared/docker.ts';
import { Refused, ask, drop, everything, get, nameOf, plain, usesImage, usesVolume } from './engine.ts';
import { log } from './log.ts';

// ---------- images and volumes
interface Pictured { Id: string; RepoTags: string[] | null; RepoDigests: string[] | null; Size: number }
const order = new Intl.Collator('en', { numeric: true });
/** "localhost:5000/web:2" is "localhost:5000/web" and "2". */
const split = (full: string) => { const at = full.lastIndexOf(':'); return at > full.lastIndexOf('/') ? [full.slice(0, at), full.slice(at + 1)] as const : [full, ''] as const; };
const isTag = (tag: string) => !tag.startsWith('<none>');
const kept = async () => (await get<{ Volumes: { Name: string }[] | null }>('/volumes')).Volumes ?? [];

/** Docker takes long to measure volumes, so this is only known from the last time. */
const weights = new Map<string, number>();
export function weighed(all: { Name: string; UsageData?: { Size: number } | null }[] | null) { weights.clear(); for (const v of all ?? []) if (v.UsageData && v.UsageData.Size >= 0) weights.set(v.Name, v.UsageData.Size); }

export async function stock(): Promise<Stock> {
  const [containers, pictures, volumes] = await Promise.all([everything(), get<Pictured[]>('/images/json'), kept()]);
  const images = pictures.map((p): Image => {
    const tags = (p.RepoTags ?? []).filter(isTag); const [name] = split(tags[0] ?? '');
    return { id: p.Id, name: name || (p.RepoDigests?.[0]?.split('@')[0] ?? '').replace('<none>', ''), tag: tags.map((t) => (split(t)[0] === name ? split(t)[1] : t)).join(', '), bytes: p.Size, users: containers.filter((c) => usesImage(c, p)).map(nameOf) };
  });
  return {
    images: images.sort((a, b) => Number(!a.name) - Number(!b.name) || order.compare(a.name, b.name) || Number(!a.tag) - Number(!b.tag) || order.compare(b.tag, a.tag)),
    volumes: volumes.map(({ Name }): Volume => ({ name: Name, bytes: weights.get(Name) ?? null, users: containers.filter((c) => usesVolume(c, Name)).map(nameOf) })).sort((a, b) => order.compare(a.name, b.name)),
    downloads: [...downloads.values()].map(({ stop: _, ...d }) => d),
  };
}

const safePath = (name: string) => name.split('/').map(encodeURIComponent).join('/');
export async function dropImage(id: string) {
  const { RepoTags } = await get<{ RepoTags: string[] | null }>(`/images/${id}/json`);
  // Never by force: Docker itself refuses when something uses it after all.
  for (const name of RepoTags?.length ? RepoTags : [id]) await drop(`/images/${safePath(name)}`);
}
/** Docker would take away all names but the last before it says that a container still needs the image. */
export async function removeImage(id: string) {
  const image = (await get<Pictured[]>('/images/json')).find((p) => p.Id === id);
  if (!image) throw new Error('It is not there any more.');
  const users = (await everything()).filter((c) => usesImage(c, image)).map(nameOf);
  if (users.length) throw new Error(`${users.join(', ')} still ${users.length === 1 ? 'uses' : 'use'} it.`);
  await dropImage(id);
  log.info('docker.image_deleted', { name: image.RepoTags?.[0] ?? id });
}
export async function removeVolume(name: string) {
  const users = (await everything()).filter((c) => usesVolume(c, name)).map(nameOf);
  if (users.length) throw new Error(`${users.join(', ')} still ${users.length === 1 ? 'uses' : 'use'} it.`);
  await drop(`/volumes/${encodeURIComponent(name)}`);
  log.info('docker.volume_deleted', { name });
}

// ---------- downloading
const PART = '[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*';
const NAME = new RegExp(`^(?:[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?(?::\\d+)?/)?${PART}(?:/${PART})*(?::\\w[\\w.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$`);
/** The whole name, also from the address of its page on Docker Hub or from a command that somebody copied. */
export function imageNamed(text: string) {
  let name = text.trim().replace(/^(?:\$\s*)?docker\s+(?:image\s+)?pull\s+/, '');
  const page = /^(?:https?:\/\/)?hub\.docker\.com\/(?:_\/([^/?#]+)|r\/([^/?#]+\/[^/?#]+))/.exec(name);
  name = page ? (page[1] ?? page[2])! : name.replace(/^https?:\/\//, '');
  if (!NAME.test(name)) throw new Error('This is not the name of an image. It looks like nginx, nginx:1.29 or ghcr.io/owner/name.');
  return name.includes('@') || split(name)[1] ? name : `${name}:latest`;
}
function whyNot(name: string, error: unknown) {
  const text = (error as Error).message; const [repo, tag] = split(name);
  if (/no matching manifest/.test(text)) return `There is no ${name} for this kind of computer.`;
  if (/toomanyrequests|rate limit/i.test(text)) return 'Docker Hub allows no more downloads for now. Try again in an hour or two.';
  if (/access denied|repository does not exist|unauthorized|authentication required|authorization failed|\bdenied\b/i.test(text)) return `There is no ${repo} that everybody can download. For one that needs an account, use “docker pull” in the terminal.`;
  if (/manifest unknown|not found/i.test(text)) return tag ? `There is no version ${tag} of ${repo}.` : `There is no ${name}.`;
  if (/no such host|dial tcp|i\/o timeout|TLS handshake|network is unreachable|deadline exceeded/i.test(text)) return 'The place it comes from cannot be reached. Is the computer online?';
  return plain(error);
}
interface Going extends Download { stop: AbortController }
const downloads = new Map<string, Going>();
interface Heard { id?: string; status?: string; error?: string; progressDetail?: { current?: number; total?: number } | null }

async function pull(it: Going, begun: () => void) {
  const at = split(it.name); const [repo, version] = it.name.includes('@') ? it.name.split('@') as [string, string] : at;
  const layers = new Map<string, { now: number; all: number; here: boolean; done: boolean }>();
  let wrong = '';
  const hear = (line: string) => {
    if (!line.trim()) return;
    const { id, status = '', error, progressDetail: p } = JSON.parse(line) as Heard;
    if (error) { wrong = error; return; }
    if (id && /^(Pulling fs layer|Waiting|Downloading|Verifying|Download complete|Extracting|Pull complete)/.test(status)) {
      const layer = layers.get(id) ?? { now: 0, all: 0, here: false, done: false };
      if (status === 'Downloading') { layer.all = Math.max(layer.all, p?.total ?? 0); layer.now = Math.max(layer.now, p?.current ?? 0); }
      if (/^(Verifying|Download complete|Extracting|Pull complete)/.test(status)) { layer.here = true; layer.now = layer.all; }
      if (status === 'Pull complete') layer.done = true;
      layers.set(id, layer);
      const all = [...layers.values()];
      it.done = all.reduce((n, l) => n + l.now, 0); // Docker only says how big a part is when it begins with it. Until then the parts themselves are counted.
      it.total = all.every((l) => l.all || l.here) ? all.reduce((n, l) => n + l.all, 0) : 0;
      it.part = Math.max(it.part, it.total ? it.done / it.total : all.reduce((n, l) => n + (l.here ? 1 : l.all ? l.now / l.all : 0), 0) / all.length);
      it.step = all.every((l) => l.here) ? 'unpacking' : it.done ? 'downloading' : 'waiting';
      begun();
    }
  };
  // A letter can lie across two pieces, so they are only read up to the end of a line.
  let bytes = Buffer.alloc(0);
  const each = (part: Buffer) => { bytes = Buffer.concat([bytes, part]); const end = bytes.lastIndexOf(10); if (end < 0) return; const lines = bytes.subarray(0, end).toString().split('\n'); bytes = bytes.subarray(end + 1); lines.forEach(hear); };
  await ask(`/images/create?fromImage=${encodeURIComponent(repo)}&tag=${encodeURIComponent(version)}`, { method: 'POST', timeout: 15 * 60_000, signal: it.stop.signal, each });
  hear(bytes.toString());
  if (wrong) throw new Refused(500, wrong);
}
/** Goes on by itself, also when nobody looks. What is wrong from the start is said at once. */
export async function download(text: string) {
  const name = imageNamed(text);
  const before = downloads.get(name);
  if (before && !before.problem) throw new Error(`${name} is on its way already.`);
  const it: Going = { name, step: 'waiting', done: 0, total: 0, part: 0, problem: null, stop: new AbortController() };
  downloads.set(name, it);
  log.info('docker.download', { name });
  let begun = () => {}; const begins = new Promise<void>((r) => { begun = r; });
  const whole = pull(it, begun).then(() => { downloads.delete(name); log.info('docker.downloaded', { name }); });
  whole.catch((error: Error) => {
    if (it.stop.signal.aborted) return;
    it.problem = whyNot(name, error); log.warn('docker.download_failed', { name, error });
  });
  try { await Promise.race([whole, begins, new Promise((r) => setTimeout(r, 6000).unref())]); } catch (error) {
    if (it.stop.signal.aborted) return;
    downloads.delete(name);
    throw new Error(whyNot(name, error));
  }
}
/** Ends a download, or takes one off the list that did not work. */
export async function forget(name: string) { const it = downloads.get(name); if (!it) return; downloads.delete(name); it.stop.abort(); log.info('docker.download_ended', { name }); }

// ---------- a new container
interface Details { Id: string; RepoTags: string[] | null; RepoDigests: string[] | null; Config: { ExposedPorts?: Record<string, object> | null; Volumes?: Record<string, object> | null } | null }
const answers = (port: number) => Promise.all(['127.0.0.1', '::1'].map((host) => new Promise<boolean>((resolve) => {
  const s = net.connect({ port, host }); const say = (is: boolean) => { s.destroy(); resolve(is); };
  s.setTimeout(400, () => say(false)).once('connect', () => say(true)).once('error', () => say(false));
}))).then((all) => all.includes(true));

export async function about(id: string): Promise<About> {
  const [image, containers] = await Promise.all([get<Details>(`/images/${id}/json`), everything()]);
  const names = new Set(containers.map(nameOf));
  const own = split((image.RepoTags ?? []).find(isTag) ?? image.RepoDigests?.[0]?.split('@')[0] ?? '')[0].split('/').at(-1) || 'container';
  const first = own.length > 1 ? own : `${own}-1`;
  let name = first; for (let n = 2; names.has(name); n++) name = `${first}-${n}`;
  const taken = new Set(containers.flatMap((c) => c.Ports?.map((p) => p.PublicPort) ?? []));
  const ports: Port[] = [];
  for (const [inside, kind] of Object.keys(image.Config?.ExposedPorts ?? {}).flatMap((p) => { const m = /^(\d+)(?:\/(tcp|udp))?$/.exec(p); return m ? [[Number(m[1]), (m[2] ?? 'tcp') as Port['kind']] as const] : []; }).sort((a, b) => a[0] - b[0])) {
    // The low ones are for the computer itself.
    let here = inside < 1024 ? inside + 8000 : inside;
    for (let tries = 0; tries < 50 && (taken.has(here) || (await answers(here))); tries++) here = here < 65_535 ? here + 1 : 8000;
    taken.add(here); ports.push({ here, inside, kind });
  }
  return { name, ports, keeps: Object.keys(image.Config?.Volumes ?? {}).sort() };
}

/** One NAME=value on each line, as in the .env files that people have already. */
export function settingsFrom(text: string) {
  return text.split('\n').flatMap((line, i) => {
    const said = line.trim().replace(/^export\s+/, '');
    if (!said || said.startsWith('#')) return [];
    if (!/^[^\s=]+=/.test(said)) throw new Error(`Line ${i + 1} of the settings is not NAME=value.`);
    return [said];
  });
}
const NAMED = /^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/;
export async function run({ image, name, ports, near, keeps, folder, to, settings, always }: Order) {
  if (!NAMED.test(name)) throw new Error('The name can only have letters, numbers, dots and dashes, and starts with a letter or a number.');
  const from = folder.trim().replace(/^~(?=\/|$)/, os.homedir()); const into = to.trim().replace(/(.)\/+$/, '$1');
  if (from && !from.startsWith('/')) throw new Error('Write the whole way to the folder, starting with / or ~.');
  if (from && !into.startsWith('/')) throw new Error('Say where it finds the folder inside, starting with /.');
  if (!from && into) throw new Error('Say which folder on this computer it may use.');
  const volumes = keeps.filter((k) => !from || k.inside !== into);
  const odd = volumes.find((k) => !NAMED.test(k.volume));
  if (odd) throw new Error(`“${odd.volume}” cannot be the name of a volume. It can only have letters, numbers, dots and dashes.`);
  const twice = ports.find((p, i) => ports.some((x, j) => j < i && x.here === p.here && x.kind === p.kind));
  if (twice) throw new Error(`Port ${twice.here} is there twice.`);
  const Env = settingsFrom(settings);

  const { RepoTags, Config } = await get<Details>(`/images/${image}/json`);
  const before = new Set((await kept()).map((v) => v.Name));
  const bindings: Record<string, { HostIp: string; HostPort: string }[]> = {};
  for (const p of ports) (bindings[`${p.inside}/${p.kind}`] ??= []).push({ HostIp: near ? '127.0.0.1' : '', HostPort: String(p.here) });
  const body = {
    Image: RepoTags?.find(isTag) ?? image, Env, ExposedPorts: Object.fromEntries(Object.keys(bindings).map((p) => [p, {}])),
    // Something like a shell or Python would end at once, because nobody types. With this it waits, and the terminal can be used.
    OpenStdin: !Object.keys(Config?.ExposedPorts ?? {}).length && !ports.length,
    HostConfig: { PortBindings: bindings, Mounts: [...volumes.map((k) => ({ Type: 'volume', Source: k.volume, Target: k.inside })), ...(from ? [{ Type: 'bind', Source: from, Target: into }] : [])], RestartPolicy: { Name: always ? 'unless-stopped' : 'no' } },
  };
  let id = '';
  try {
    id = (JSON.parse(String(await ask(`/containers/create?name=${encodeURIComponent(name)}`, { method: 'POST', body, timeout: 60_000 }))) as { Id: string }).Id;
    await ask(`/containers/${id}/start`, { method: 'POST', timeout: 60_000 });
  } catch (error) {
    // Nothing is left behind, but only what was made just now is taken away.
    if (id) await drop(`/containers/${id}`).catch(() => {});
    for (const k of volumes) if (!before.has(k.volume)) await drop(`/volumes/${encodeURIComponent(k.volume)}`).catch(() => {});
    throw error;
  }
  log.info('docker.run', { name, image: body.Image });
  return { id };
}
