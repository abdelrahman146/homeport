import { useLayoutEffect, useRef } from 'react';
import type { Helped, Place } from '../shared/help.ts';
import { type Assist, type Marked, explain, mistakesIn } from './assist.ts';
import type { Bench } from './bench.ts';
import { Draw } from './drawings.tsx';
import { things } from './parts.tsx';

/** "2 mistakes, 1 warning" */
export function countOf(all: Marked[]) {
  const wrong = all.filter((m) => m.how === 'wrong').length; const careful = all.length - wrong;
  return [wrong && things(wrong, 'mistake'), careful && things(careful, 'warning')].filter(Boolean).join(', ');
}
/** How many mistakes are in the file. Nothing when there are none. */
export function Mistakes({ bench, onOpen }: { bench: Bench; onOpen: (e: React.MouseEvent) => void }) {
  const all = mistakesIn(bench.view.state);
  if (!all.length) return null;
  const what = countOf(all);
  return <button type="button" className="tool mistakes" data-how={all.some((m) => m.how === 'wrong') ? 'wrong' : 'careful'} aria-label={what} title={what} onClick={onOpen}><Draw it="alert" /><span>{all.length}</span></button>;
}
export const MistakeList = ({ bench, onChoose }: { bench: Bench; onChoose: (to: Marked) => void }) => (
  <div className="mistake-list">{mistakesIn(bench.view.state).slice(0, 100).map((m, i) => <button key={i} type="button" data-how={m.how} onClick={() => onChoose(m)}><Draw it="alert" /><span className="name"><b dir="auto">{m.text}</b><small>Line {bench.view.state.doc.lineAt(m.at).number}</small></span></button>)}</div>
);

/** What was tapped, below the text. */
export function Tapped({ bench, onGo }: { bench: Bench; onGo: (to: Place) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const { peek } = bench.assist;
  const go = useRef(onGo);
  go.current = onGo;
  useLayoutEffect(() => { if (!peek) return; el.current!.replaceChildren(explain(bench.view.state, peek.problems, peek.about, null)); el.current!.scrollTop = 0; }, [bench, peek]);
  if (!peek) return null;
  const { leads } = peek;
  return (
    <section className="tapped" aria-label="What this is">
      <div ref={el} className="scrolls" />
      <div className="acts">{leads && <button type="button" className="strong" onClick={() => go.current(leads)}><Draw it="leap" />Go to definition</button>}<button type="button" onClick={() => bench.assist.close()}>Close</button></div>
    </section>
  );
}

/** Offers the program that finds mistakes and suggests, when it is not there. It is never installed without asking. */
export function Need({ helped, assist, id, onLater, onFail }: { helped: Helped; assist: Assist; id: Parameters<Assist['install']>[0]; onLater: () => void; onFail: (error: unknown) => void }) {
  const { state, name, by, why, needs } = helped;
  if (state === 'ready' || (state === 'missing' && needs)) return null;
  if (state === 'installing') return <div role="status" className="said"><span>Installing {name}. This can take a minute or two…</span></div>;
  return (
    <div role={why ? 'alert' : 'note'} className="said asks">
      <span>{why ? `${name} could not be installed: ${why}` : `To see mistakes and suggestions here, this computer needs ${name}, a free program by ${by}.`}</span>
      <button type="button" className="strong" onClick={() => void assist.install(id).catch(onFail)}>{why ? 'Try again' : 'Install'}</button><button type="button" onClick={onLater}>Not now</button>
    </div>
  );
}
