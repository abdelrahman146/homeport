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

export interface LogLine { /** As Docker writes it, to the billionth of a second. */ at: string; text: string; bad?: true }
const BAD = /\b(ERROR|FATAL|PANIC|CRITICAL|Traceback)\b|\b\w*(Error|Exception)\b|^\W*(error|fatal|panic)\b|\blevel"?\s*[=:]\s*"?(error|fatal|panic|critical)\b/;
/** Many programs write everything to the output for mistakes, so only the words themselves say whether it is one. */
export const isBad = (text: string) => BAD.test(text);
