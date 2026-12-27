import { type ChildProcess, spawn } from 'node:child_process';

interface Message { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string } }
export class Unanswered extends Error { readonly code: number; constructor(code: number, message: string) { super(message); this.code = code; } }
const LONGEST = 30_000;

/** Talks to a program in the Language Server Protocol, which most languages have one for. */
export class Talk {
  private readonly child: ChildProcess;
  private readonly waiting = new Map<number, { done: (result: unknown) => void; failed: (error: Error) => void }>();
  private parts: Buffer[] = []; private size = 0; private wanted = 0; private count = 0;
  /** The last it said about itself, for the log. */
  said = '';
  over = false;
  constructor(command: string[], how: { cwd: string; env: NodeJS.ProcessEnv }, answer: (method: string, params: unknown) => unknown, ended: (code: number | null) => void) {
    this.child = spawn(command[0]!, command.slice(1), { ...how, stdio: 'pipe' });
    this.child.stdout!.on('data', (bytes: Buffer) => { this.parts.push(bytes); this.size += bytes.length; if (this.size >= this.wanted) this.read(answer); });
    this.child.stderr!.on('data', (bytes: Buffer) => { this.said = (this.said + String(bytes)).slice(-2000); });
    this.child.stdin!.on('error', () => {}); // it is gone, and 'close' says so
    const end = (code: number | null) => { if (this.over) return; this.over = true; for (const w of this.waiting.values()) w.failed(new Unanswered(0, 'It ended.')); this.waiting.clear(); ended(code); };
    this.child.on('error', (error) => { this.said = error.message; end(null); }).on('close', end);
  }
  private read(answer: (method: string, params: unknown) => unknown) {
    let all = Buffer.concat(this.parts);
    for (;;) {
      this.wanted = 0;
      const head = all.indexOf('\r\n\r\n');
      if (head < 0) break;
      const length = Number(/Content-Length: *(\d+)/i.exec(all.toString('latin1', 0, head))?.[1] ?? 0); const end = head + 4 + length;
      if (all.length < end) { this.wanted = end; break; }
      const text = all.toString('utf8', head + 4, end); all = all.subarray(end);
      try { this.heard(JSON.parse(text) as Message, answer); } catch { /* not for us */ }
    }
    this.parts = all.length ? [all] : []; this.size = all.length;
  }
  private heard(m: Message, answer: (method: string, params: unknown) => unknown) {
    if (m.method) { if (m.id !== undefined) this.send({ id: m.id, result: answer(m.method, m.params) ?? null }); return; }
    const w = this.waiting.get(Number(m.id));
    if (!w) return;
    this.waiting.delete(Number(m.id));
    if (m.error) w.failed(new Unanswered(m.error.code, m.error.message)); else w.done(m.result);
  }
  private send(message: Message) { const text = JSON.stringify({ jsonrpc: '2.0', ...message }); this.child.stdin!.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`); }
  tell(method: string, params: unknown) { if (!this.over) this.send({ method, params }); }
  /** Is sent at once, so that it is about what was told right before. */
  ask<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    if (this.over) return Promise.reject(new Unanswered(0, 'It ended.'));
    const id = ++this.count;
    return new Promise<T>((resolve, reject) => {
      const stop = (why: string) => { if (this.waiting.delete(id)) { this.tell('$/cancelRequest', { id }); clear(); reject(new Unanswered(0, why)); } };
      const timer = setTimeout(() => stop('It took too long.'), LONGEST); const left = () => stop('Nobody waits for it any more.');
      const clear = () => { clearTimeout(timer); signal?.removeEventListener('abort', left); };
      this.waiting.set(id, { done: (result) => { clear(); resolve(result as T); }, failed: (error) => { clear(); reject(error); } });
      signal?.addEventListener('abort', left);
      this.send({ id, method, params });
    });
  }
  /** Asks it to end, and ends it when it does not. */
  quit() {
    if (this.over) return;
    const kill = setTimeout(() => this.child.kill('SIGKILL'), 2000); this.child.once('close', () => clearTimeout(kill));
    this.ask('shutdown', null).catch(() => {}).finally(() => { this.tell('exit', null); this.child.stdin!.end(); });
  }
}
