/** What the page and the server say to each other about the computer itself. */
export const MEASURES = ['cpu', 'memory', 'storage', 'battery', 'network', 'ports'] as const;
export type Measure = (typeof MEASURES)[number];
export type Span = 'hour' | 'day';
/** One number for every part of the time, the oldest first, and null where the computer slept or Homeport did not run. */
export type Line = (number | null)[];
/** Processor and battery go from 0 to 1, memory is in bytes, and the network in bytes a second, both ways together. */
export interface Past { until: number; /** Milliseconds from one number to the next. */ step: number; cpu: Line; memory: Line; battery: Line; network: Line }

export interface Mood { fine: boolean; /** What it is about, when something is not fine. */ about: Measure | null; title: string; more: string }
export interface Battery { level: number; plugged: boolean; charging: boolean; /** Until it is empty, or full. */ minutes: number | null; /** When it was plugged in or out, if somebody was there to see it. */ since: number | null }
export interface Drive { name: string; free: number; total: number }
export interface Look {
  mood: Mood;
  cpu: number;
  memory: { used: number; total: number; /** Moved to the disk, because there was no room. */ swapped: number };
  drives: Drive[];
  battery: Battery | null;
  network: { in: number; out: number };
  ports: number;
  awake: boolean;
  hour: Past;
  day: Past | null;
}

/** A program with everything that belongs to it, however many processes that are. */
export interface Program {
  id: string; name: string;
  /** The folder of a project, when it is what its programs have in common. */
  of: string | null;
  kind: 'app' | 'own' | 'terminals' | 'homeport' | 'other' | 'mac';
  amount: number;
  /** An own app of the dashboard. */
  app: string | null;
  icon: string | null;
  canQuit: boolean;
}
export interface Listener { pid: number; began: string; ports: number[]; name: string; /** The folder it was started in, or the program it is a part of. */ of: string | null; since: number; app: string | null; canEnd: boolean }
