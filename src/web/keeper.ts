import type { Opened, Text } from '../shared/notes.ts';
import { Failed, asker } from './parts.tsx';

const ask = asker('notes');
/** What was written and is not on the computer yet. It outlives the page, because a phone may close that at any time. */
interface Draft { path: string; text: string; was: string; at: number }
const KEY = 'homeport note';
const drafts = {
  all(): Record<string, Draft> { try { return (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as Record<string, Draft>; } catch { return {}; } },
  put(path: string, draft: Draft | null) { const all = drafts.all(); if (draft) all[path] = draft; else if (all[path]) delete all[path]; else return; try { if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all)); else localStorage.removeItem(KEY); } catch { /* no room: it is still on the screen */ } },
};

export interface State {
  path: string;
  /** Notes with a link to this one. */
  from: string[];
  /** Why it is not saved yet. */
  trouble: string | null;
  /** What somebody else wrote meanwhile; `now` is null when the note is gone. */
  clash: { now: Text | null } | null;
}
export interface Calls { text(): string; replace(text: string): void; told(state: State): void; signedOut(): void; /** The note is not there any more, and nothing of it was lost. */ gone(): void }

/** Keeps one note and its file the same: saves what is written, and shows what others write. */
export class Keeper {
  private state: State;
  private version = '';
  /** Lines end in the way they did before. */
  private windows = false;
  private dirty = false;
  private over = false;
  /** While nobody sees the note, it is not asked for either. */
  resting = false;
  private busy: Promise<unknown> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly look: ReturnType<typeof setInterval>;
  private readonly calls: Calls;
  constructor(path: string, calls: Calls) { this.calls = calls; this.state = { path, from: [], trouble: null, clash: null }; this.look = setInterval(() => { if (!document.hidden && !this.resting) void this.watch(); }, 3000); }
  get path() { return this.state.path; }
  get waiting() { return this.dirty || this.busy !== null; }
  private tell(part: Partial<State>) { this.state = { ...this.state, ...part }; if (!this.over) this.calls.told(this.state); }
  private get text() { const text = this.calls.text(); return this.windows ? text.replace(/\n/g, '\r\n') : text; }

  /** Reads the note. What was written before and never arrived goes on from there. */
  async open(): Promise<string> {
    const { text = '', version, from } = await ask<Opened>(`text?${new URLSearchParams({ path: this.path })}`);
    this.version = version; this.windows = text.includes('\r\n');
    this.tell({ from });
    const draft = drafts.all()[this.path];
    if (!draft || draft.text === text) { drafts.put(this.path, null); return text; }
    this.dirty = true;
    if (draft.was === version) this.later(0); else { this.version = draft.was; this.tell({ clash: { now: { text, version } } }); }
    return draft.text;
  }
  changed() { this.dirty = true; this.later(600); }
  private later(ms: number) { clearTimeout(this.timer); this.timer = setTimeout(() => void this.save(), ms); }

  /** `last` lets the browser finish it even when the page goes away. */
  async save(last = false): Promise<void> {
    clearTimeout(this.timer);
    if (!this.dirty) { await this.busy; return; }
    drafts.put(this.path, { path: this.path, text: this.text, was: this.version, at: Date.now() });
    if (this.busy) { await this.busy; if (!last) return this.save(); }
    if (this.state.clash) return;
    const mine = this.send(this.text, last).finally(() => { if (this.busy === mine) this.busy = null; });
    this.busy = mine;
    await mine;
  }
  private async send(text: string, last: boolean) {
    this.dirty = false;
    const { path } = this;
    try {
      const answer = await fetch('/api/notes/text', { method: 'POST', body: JSON.stringify({ path, text, was: this.version }), headers: { 'Content-Type': 'application/json' }, keepalive: last && text.length < 15_000 }).catch(() => { throw new Failed(0, 'The computer cannot be reached.'); });
      const said = (await answer.json().catch(() => ({}))) as { version?: string; error?: string; now?: Text | null };
      if (answer.status === 409) { this.dirty = true; this.tell({ clash: { now: said.now ?? null }, trouble: null }); return; }
      if (!answer.ok || !said.version) throw new Failed(answer.status, said.error ?? 'Something went wrong.');
      this.version = said.version;
      if (!this.dirty) drafts.put(path, null);
      if (this.state.trouble) this.tell({ trouble: null });
    } catch (error) {
      this.dirty = true;
      if ((error as Failed).status === 401) { this.calls.signedOut(); return; }
      this.tell({ trouble: (error as Error).message });
      if (!this.over) this.later(3000);
    }
  }
  /** Shows what changed in the file, unless something was just written here. */
  private async watch() {
    if (this.waiting || this.state.clash || !this.version) return;
    const { path, version } = this;
    try {
      const now = await ask<Opened>(`text?${new URLSearchParams({ path, have: version })}`);
      if (this.over || this.waiting || path !== this.path || version !== this.version) return;
      if (now.text !== undefined) { this.version = now.version; this.windows = now.text.includes('\r\n'); this.calls.replace(now.text); }
      if (now.from.join('\n') !== this.state.from.join('\n')) this.tell({ from: now.from });
    } catch (error) { if (this.over || this.waiting || path !== this.path) return; const { status } = error as Failed; if (status === 401) this.calls.signedOut(); else if (status === 404) this.calls.gone(); }
  }
  /** Does something with the file while nothing is being saved, and goes on with its new place. */
  async during(act: (path: string) => Promise<string>) {
    await this.save();
    if (this.dirty) throw new Error('This note is not saved yet.');
    const mine = act(this.path).finally(() => { if (this.busy === mine) this.busy = null; });
    this.busy = mine;
    const path = await mine;
    if (path !== this.path) this.tell({ path });
    return path;
  }
  /** Ends a clash: with what is written here, or with what the other one wrote. */
  async settle(whose: 'mine' | 'theirs') {
    const { clash } = this.state;
    if (!clash) return;
    if (whose === 'theirs') { this.dirty = false; drafts.put(this.path, null); if (clash.now) { this.version = clash.now.version; this.windows = clash.now.text.includes('\r\n'); this.calls.replace(clash.now.text); this.tell({ clash: null }); } else this.calls.gone(); return; }
    if (clash.now) { this.version = clash.now.version; this.tell({ clash: null }); this.dirty = true; await this.save(); }
  }
  /** For a note that is gone: its words, which then belong to a new one. */
  release() { const { text } = this; this.dirty = false; drafts.put(this.path, null); return text; }
  /** Saves what is left, and lets go. */
  end() { clearInterval(this.look); this.over = true; if (this.dirty) void this.save(true); clearTimeout(this.timer); }
}
/** Sends what never arrived on an earlier visit. What somebody else changed meanwhile stays here, and is asked about when the note is opened. */
export async function sendDrafts(except: string | undefined) {
  for (const { path, text, was, at } of Object.values(drafts.all())) if (path !== except && Date.now() - at > 10_000) await ask('text', { path, text, was }).then(() => drafts.put(path, null), () => {});
}
