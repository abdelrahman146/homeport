import { useSyncExternalStore } from 'react';

interface Job { file: File; into: string; why: string | null }
/** `at` is the file on its way, counted from 1. `share` is how much of everything has arrived, from 0 to 1. */
export interface Progress { at: number; of: number; name: string; share: number; over: boolean; failed: number; why: string | null; into: string }

/** Sends files one after another, and goes on while the window is closed. */
class Uploads {
  now: Progress | null = null;
  /** Called with the folder whenever something arrived in it. */
  arrived = new Set<(folder: string) => void>();
  private jobs: Job[] = []; private next = 0; private request: XMLHttpRequest | null = null; private awake: { release(): Promise<void> } | null = null;
  private readonly listeners = new Set<() => void>();
  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };

  add(files: File[], into: string) {
    if (!files.length) return;
    if (!this.busy) { this.jobs = []; this.next = 0; }
    this.jobs.push(...files.map((file) => ({ file, into, why: null })));
    if (this.busy) this.tell(0); else void this.run();
  }
  /** What has arrived stays there. */
  cancel() { this.jobs.length = Math.min(this.jobs.length, this.next); this.request?.abort(); this.now = null; this.listeners.forEach((l) => l()); }
  again() { const failed = this.jobs.filter((j) => j.why !== null); this.clear(); for (const j of failed) this.add([j.file], j.into); }
  clear() { if (this.busy) return; this.jobs = []; this.next = 0; this.now = null; this.listeners.forEach((l) => l()); }

  private busy = false;
  private async run() {
    this.busy = true;
    addEventListener('beforeunload', this.warn);
    // A phone that goes to sleep ends the upload.
    this.awake = await (navigator as { wakeLock?: { request(what: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').catch(() => null) ?? null;
    for (; this.next < this.jobs.length; this.next++) {
      const job = this.jobs[this.next]!;
      this.tell(0);
      job.why = await this.send(job);
      if (job.why === null) for (const l of this.arrived) l(job.into);
    }
    this.busy = false;
    removeEventListener('beforeunload', this.warn);
    void this.awake?.release().catch(() => {});
    if (this.jobs.length) this.tell(0);
  }
  private warn = (e: BeforeUnloadEvent) => e.preventDefault();
  /** Returns what went wrong. fetch() does not say how much was sent, so this is the older way. */
  private send({ file, into }: Job) {
    return new Promise<string | null>((resolve) => {
      const r = (this.request = new XMLHttpRequest());
      r.open('POST', `/api/files/upload?${new URLSearchParams({ into, name: file.name })}`);
      r.upload.onprogress = (e) => this.tell(e.loaded);
      r.onload = () => { if (r.status === 200) { resolve(null); return; } let why = 'Something went wrong.'; try { why = (JSON.parse(r.responseText) as { error: string }).error; } catch { /* not from Homeport */ } resolve(why); };
      r.onerror = () => resolve('The connection was lost.');
      r.onabort = () => resolve('Cancelled.');
      r.setRequestHeader('Content-Type', 'application/octet-stream');
      r.send(file);
    });
  }
  private tell(sent: number) {
    const { jobs, next } = this;
    if (!jobs.length) return;
    const sum = (all: Job[]) => all.reduce((n, j) => n + j.file.size, 0);
    const over = next >= jobs.length; const failed = jobs.filter((j) => j.why !== null); const job = jobs[Math.min(next, jobs.length - 1)]!;
    this.now = { at: Math.min(next + 1, jobs.length), of: jobs.length, name: job.file.name, share: over ? 1 : Math.min(1, (sum(jobs.slice(0, next)) + sent) / (sum(jobs) || 1)), over, failed: failed.length, why: failed.at(-1)?.why ?? null, into: job.into };
    this.listeners.forEach((l) => l());
  }
}
export const uploads = new Uploads();
export const useUploads = () => useSyncExternalStore(uploads.subscribe, () => uploads.now);
