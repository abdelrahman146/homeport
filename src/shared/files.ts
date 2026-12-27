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

/** How a file can be shown without downloading it, by the end of its name. Null means that it cannot. */
export type Shows = 'picture' | 'movie' | 'sound' | 'pdf';
const SHOWS: [Shows, RegExp][] = [
  ['picture', /\.(jpe?g|jfif|png|gif|webp|avif|svg|hei[cf]|tiff?|bmp|ico|icns|psd|jp2|jxl|tga|exr|dng|raw|cr[23w]|crw|ne[fr]|nrw|arw|sr[2fw]|raf|orf|rw[2l]|pef|3fr|iiq)$/i],
  ['movie', /\.(mp4|m4v|mov|webm)$/i], ['sound', /\.(mp3|m4a|aac|wav|flac|aiff?|ogg|oga|opus)$/i], ['pdf', /\.pdf$/i],
];
export const showsAs = (name: string): Shows | null => SHOWS.find(([, which]) => which.test(name))?.[0] ?? null;
