/** What the page and the server say to each other about files. Paths are always whole ones. */
export interface Item {
  name: string; folder: boolean; size: number;
  /** When it was changed the last time, in milliseconds. */
  changed: number;
  /** How many things are in a folder, or null when that is not known. */
  count: number | null;
  hidden: boolean;
}
export interface Listing { path: string; items: Item[] }
export interface Place { kind: 'home' | 'desktop' | 'documents' | 'downloads' | 'pictures' | 'movies' | 'music' | 'cloud' | 'drive' | 'computer'; name: string; path: string }
/** Where to start from. The first one is the home folder. */
export interface Places { places: Place[] }
