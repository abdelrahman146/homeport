import type { Run } from './code.ts';

/** What the page and the terminals say to each other, as JSON over one WebSocket. A page looks at one terminal at a time. */
export interface Tab { id: string; title: string }
export type ToTerminal =
  /** Begins in the home folder, or in another one. */
  | { do: 'new'; cols: number; rows: number; folder?: string }
  /** Shows a terminal, and gives it the size of this screen. */
  | { do: 'show'; id: string; cols: number; rows: number }
  | { do: 'size'; cols: number; rows: number }
  | { do: 'type'; text: string }
  /** So many characters were drawn. Whoever falls behind gets the screen as it is, instead of everything that led there. */
  | { do: 'drawn'; count: number }
  /** Without `sure`, a terminal in which something still runs says so and stays. */
  | { do: 'end'; id: string; sure: boolean }
  /** Runs one command and keeps what it said. The same task of the same folder is not run twice: it begins again. */
  | { do: 'run'; folder: string; task: string; command: string; cols: number; rows: number }
  | { do: 'stop'; id: string }
  /** Lets go of what a command said, once it has ended. */
  | { do: 'forget'; id: string };
export type FromTerminal =
  | { is: 'tabs'; tabs: Tab[] }
  | { is: 'runs'; runs: Run[] }
  /** Everything on the screen, and what was there before it. */
  | { is: 'screen'; id: string; cols: number; rows: number; text: string }
  | { is: 'text'; text: string }
  /** Another device that shows the same terminal gave it another size. */
  | { is: 'size'; cols: number; rows: number }
  | { is: 'busy'; id: string; program: string }
  | { is: 'gone'; id: string; /** Set when it ended at once, which a mistake in the setup of the shell can do. */ code: number | null }
  | { is: 'failed'; why: string };

export const BACKGROUND = '#160e20';
export const FOREGROUND = '#f1eaf5';
/** How many lines above the screen are kept. */
export const HISTORY = 5000;
