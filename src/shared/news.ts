/** What the page and the server say to each other about notifications. */
export interface Told {
  id: number; at: number;
  /** Who told it, as in the rules: `computer`, `apps`, `command` or `app:<id>`. */
  by: string;
  /** The app it is about, for its picture. */
  app: string | null;
  title: string; text: string;
  /** Where it leads: a path on this address. */
  to: string;
}
/** Who may tell something, on the open dashboard and on the devices that asked for it. */
export interface Rule { by: string; here: boolean; phone: boolean }
export interface Device { id: string; name: string; since: number }
export interface News {
  told: Told[]; rules: Rule[]; devices: Device[];
  /** Whether the devices are left alone at night. */
  quiet: boolean;
  /** What a browser needs to let this computer reach it. */
  key: string;
}
/** From when until when it is night. */
export const NIGHT = [22, 7] as const;
export const isNight = (hour: number) => hour >= NIGHT[0] || hour < NIGHT[1];
