export type AppState = 'running' | 'stopped' | 'starting' | 'stopping';
export interface AppView {
  id: string; name: string; description: string;
  /** Address of its picture, or null when it has none. */
  icon: string | null;
  state: AppState;
  /** Only for the admin: whether the config says how, and what went wrong the last time. */
  canStart: boolean; canStop: boolean; error: string | null;
}
export interface View {
  name: string; version: string;
  admin: boolean;
  /** Whether an admin password was set. */
  canLogin: boolean;
  /** Only for the admin: a mistake in the config that keeps the latest changes from being used. */
  problem: string | null;
  /** The command line of this computer: `locked` until the admin signs in, and null when the config does not turn it on. */
  terminal: 'open' | 'locked' | null;
  /** The files of this computer, in the same way. */
  files: 'open' | 'locked' | null;
  notes: 'open' | 'locked' | null;
  code: 'open' | 'locked' | null;
  computer: 'open' | 'locked' | null;
  apps: AppView[];
}
