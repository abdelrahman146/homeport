/** What the page and the server say to each other about the meaning of code. Lines and columns are counted from 0. */
export interface Spot { line: number; column: number }
export interface Span { from: Spot; to: Spot }
/** A text as the page has it, which may not be saved. Once the server knows it, only what changed is sent. */
export interface Sent { path: string; stamp: number; /** The stamp of the text that the change is about. */ was?: number; change?: { from: number; to: number; insert: string }; text?: string }
export interface Asking {
  /** Tells one open page from another, because each has its own unsaved texts. */
  page: string;
  path: string; project: string | null;
  /** The file itself, and all that are not saved. */
  texts: Sent[];
  at?: Spot;
}
export interface Problem extends Span { how: 'wrong' | 'careful' | 'unused' | 'old'; text: string }
export interface Place extends Span { path: string }
export type Words = { code: boolean; text: string }[];
export interface About { words: Words; places: Place[] }
export interface Offer { id: number; label: string; kind: string; /** Where it is imported from when it is chosen. */ source?: string; text: string; span: Span }
export interface Offers { list: number; offers: Offer[] }
/** More about one offer, and what else has to change when it is chosen, such as a new import. */
export interface Extra { words: Words; edits: (Span & { text: string })[] }
/** What a function expects, and the part of it that is being written. */
export interface Expects { label: string; now: [number, number] | null; words: string }

/** Whether the program that understands a language is there. */
export interface Helped {
  state: 'missing' | 'installing' | 'ready';
  name: string; by: string;
  /** What has to be on the computer before it can be installed. */
  needs?: string;
  /** Why it could not be installed. */
  why?: string;
}
