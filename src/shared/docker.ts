/** What the page and the server say to each other about Docker. */
export type DockerState = 'missing' | 'stopped' | 'starting' | 'stopping' | 'running';
export interface Container {
  id: string; name: string; image: string;
  /** The Compose project it belongs to, and the file that describes it, when that is on this computer. */
  project: string | null; compose: string | null;
  /** `looping` is one that stops and is started by Docker again and again. */
  state: 'running' | 'stopped' | 'paused' | 'looping' | 'starting' | 'stopping';
  /** When it started or stopped. Null for one that never ran. */
  since: number | null;
  /** The code it stopped with, when that was a mistake and nobody stopped it. */
  failed: number | null;
  /** `near` can only be reached on the computer itself. */
  ports: { here: number; inside: number; near: boolean }[];
  /** The first port on which a website answers. */
  page: { port: number; near: boolean } | null;
  /** Percent of one core, or null until it was measured twice. */
  cpu: number | null; memory: number;
}
export interface Look { state: DockerState; /** Whether Homeport can start and stop Docker itself. */ control: boolean; problem: string | null; containers: Container[] }

/** What can be cleaned up. The first four can be had again at any time, or were never needed. */
export const WASTES = ['containers', 'leftovers', 'cache', 'networks', 'images', 'volumes'] as const;
export type Waste = (typeof WASTES)[number];
export const SAFE: readonly Waste[] = ['containers', 'leftovers', 'cache', 'networks'];
export type Heaps = Record<Waste, { bytes: number; items: { id: string; name: string; bytes: number }[] }>;
export interface Cleaned { bytes: number; /** What is used again by now, or could not be deleted. */ kept: string[] }

/** Images and volumes, and what is on its way here. */
export interface Image { id: string; /** Without its version. Empty for one that has no name at all. */ name: string; /** Its versions. Empty for an old one that was replaced. */ tag: string; bytes: number; /** The containers that use it. */ users: string[] }
export interface Volume { name: string; /** Null until it was measured. */ bytes: number | null; users: string[] }
export interface Download { name: string; step: 'waiting' | 'downloading' | 'unpacking'; done: number; /** Zero until Docker knows how much it is. */ total: number; /** How far it is, from 0 to 1. It never goes back. */ part: number; problem: string | null }
export interface Stock { images: Image[]; volumes: Volume[]; downloads: Download[] }

export interface Port { here: number; inside: number; kind: 'tcp' | 'udp' }
/** What an image says it needs, with answers that would work. */
export interface About { name: string; ports: Port[]; /** The folders inside in which it keeps what has to last. */ keeps: string[] }
/** A container that somebody wants to have. `near` is one that only this computer can reach. */
export interface Order { image: string; name: string; ports: Port[]; near: boolean; keeps: { volume: string; inside: string }[]; folder: string; to: string; settings: string; always: boolean }
/** What the volume of a container is called, unless somebody says otherwise. */
export const volumeOf = (name: string, inside: string, all: string[]) => `${name}-${all.length > 1 ? inside.split('/').filter(Boolean).at(-1) : 'data'}`;

export interface LogLine { /** As Docker writes it, to the billionth of a second. */ at: string; text: string; bad?: true }
const BAD = /\b(ERROR|FATAL|PANIC|CRITICAL|Traceback)\b|\b\w*(Error|Exception)\b|^\W*(error|fatal|panic)\b|\blevel"?\s*[=:]\s*"?(error|fatal|panic|critical)\b/;
/** Many programs write everything to the output for mistakes, so only the words themselves say whether it is one. */
export const isBad = (text: string) => BAD.test(text);

/** What is in a folder inside of a container or a volume. */
export interface Inner { name: string; kind: 'folder' | 'file' | 'other'; /** It only leads to something else. */ link: boolean; size: number; changed: number }
export interface Inside {
  /** Null for a file. */
  items: Inner[] | null;
  /** Null for a folder. `text` is null when it cannot be shown as one, and `cut` when that is only its beginning. */
  file: { size: number; changed: number; text: string | null; cut: boolean } | null;
  /** There was too much to go through all of it, so something may be missing. */
  part: boolean;
}
/** Pictures that every browser shows by itself, with their type. */
export const PICTURES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp' };
export const typeOf = (name: string) => PICTURES[/\.(\w+)$/.exec(name)?.[1]?.toLowerCase() ?? ''] ?? null;

/** How a container was made. */
export interface Facts {
  image: string; made: number; /** Null when there may be a password in it, until somebody asks for it. */ starts: string | null; user: string; folder: string;
  again: { name: 'no' | 'always' | 'unless-stopped' | 'on-failure'; tries: number };
  ports: { here: number | null; inside: number; kind: string; near: boolean }[];
  keeps: { kind: 'volume' | 'folder' | 'memory'; from: string; inside: string; reads: boolean }[];
  networks: string[]; /** The most memory it may use, when there is a limit. */ most: number | null;
  /** `own` is false for those that came with the image. The value is null when it may be a password. */
  settings: { name: string; value: string | null; own: boolean }[];
}
/** What a container used, minute by minute or in quarters of an hour. `null` stands for the time in which it was off or nobody measured. */
export interface Used { until: number; step: number; /** Percent of one core. */ cpu: (number | null)[]; memory: (number | null)[] }
export interface Usage { cpu: number | null; memory: number | null; hour: Used; day: Used }
const SECRET = /pass|pwd|secret|token|key|auth|credential|private|salt|cert|dsn|cookie|session|jwt|signature/i;
/** Rather hides one too many. An address with a password in it counts as well. */
export const isSecret = (name: string, value = '') => SECRET.test(name) || /:\/\/[^/\s@]*:[^/\s@]+@|-----BEGIN|\beyJ[\w-]{10,}\./.test(value);

/** One sentence about those that are not as they should be, or null when all is well. What stopped long ago is no news any more. */
export function troubleIn(all: Pick<Container, 'name' | 'state' | 'failed' | 'since'>[]): string | null {
  const bad = all.filter((c) => c.failed !== null && (c.state === 'looping' || Date.now() - (c.since ?? 0) < 86_400_000));
  return !bad.length ? null : bad.length > 1 ? `${bad.length} containers stopped with a mistake` : bad[0]!.state === 'looping' ? `${bad[0]!.name} keeps stopping` : `${bad[0]!.name} stopped with a mistake`;
}
