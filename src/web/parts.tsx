import { type FormEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clamp } from './motion.ts';

/** What the windows with files and notes have in common. */
export class Failed extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
/** Asks one part of the server, and passes on what it says is wrong. */
export const asker = (part: string) => async <T,>(what: string, json?: object): Promise<T> => {
  const answer = await fetch(`/api/${part}/${what}`, json && { method: 'POST', body: JSON.stringify(json), headers: { 'Content-Type': 'application/json' } }).catch(() => { throw new Failed(0, 'The computer cannot be reached.'); });
  if (!answer.ok) throw new Failed(answer.status, ((await answer.json().catch(() => ({}))) as { error?: string }).error ?? 'Something went wrong.');
  return (await answer.json()) as T;
};
/** Lets the browser save what is at an address. It would not say why that failed, so ask before. */
export function fetchFile(href: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
}
export const things = (n: number, what = 'item') => `${n} ${what}${n === 1 ? '' : 's'}`;
export const abc = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Slides up on a phone, and opens where the pointer is elsewhere. */
export function Sheet({ label, at, children, onClose }: { label: string; at: { x: number; y: number } | null; children: ReactNode; onClose: () => void }) {
  const el = useRef<HTMLDialogElement>(null);
  const [x, y] = [at?.x, at?.y];
  useLayoutEffect(() => {
    const d = el.current!;
    if (!d.open) d.showModal();
    if (x === undefined || y === undefined) return;
    d.style.left = `${clamp(x, 8, innerWidth - d.offsetWidth - 8)}px`;
    d.style.top = `${clamp(y, 8, innerHeight - d.offsetHeight - 8)}px`;
  }, [x, y]);
  return <dialog ref={el} className={at ? 'choices here' : 'choices'} aria-label={label} onClose={onClose} onClick={(e) => { if (e.target === el.current) onClose(); }}>{children}</dialog>;
}

/** A question with one answer that does something, and what went wrong with it. */
export function Doing({ title, does, off, children, onClose, onDo }: { title: string; does: string; off?: boolean; children: ReactNode; onClose: () => void; onDo: (form: HTMLFormElement) => Promise<void> }) {
  const el = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => { if (!el.current!.open) el.current!.showModal(); }, []);
  useEffect(() => { if (error) el.current?.querySelector('.failure')?.scrollIntoView({ block: 'nearest' }); }, [error]);
  const submit = async (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); setBusy(true); setError(null); try { await onDo(e.currentTarget); } catch (problem) { setError((problem as Error).message); setBusy(false); } };
  return (
    <dialog ref={el} className="doing" aria-label={title} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <h2 dir="auto">{title}</h2>
        {children}
        {error && <p role="alert" className="failure">{error}</p>}
        <div className="buttons"><button type="button" className="quiet" onClick={onClose}>Cancel</button><button className="main" disabled={busy || off}>{does}</button></div>
      </form>
    </dialog>
  );
}

/** A line with the words that were looked for. */
export const Marked = ({ line, marks }: { line: string; marks: [number, number][] }) => { let at = 0; const out: ReactNode[] = []; for (const [from, to] of marks) { out.push(line.slice(at, from), <mark key={from}>{line.slice(from, to)}</mark>); at = to; } return <>{out}{line.slice(at)}</>; };

/** Asks for a name. `upTo` is how much of the one before is chosen, to be written over. */
export function Naming({ title, does, value, upTo, onClose, onDone }: { title: string; does: string; value: string; upTo?: number; onClose: () => void; onDone: (name: string) => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current!.focus(); input.current!.setSelectionRange(0, upTo ?? value.length); }, [upTo, value]);
  return <Doing title={title} does={does} onClose={onClose} onDo={async () => { const name = input.current!.value.trim(); if (value && name === value) onClose(); else await onDone(name); }}><label>Name<input ref={input} defaultValue={value} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} dir="auto" required /></label></Doing>;
}
