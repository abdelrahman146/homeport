import { type FormEvent, type RefObject, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { type PDFDocumentProxy, type PDFPageProxy, GlobalWorkerOptions, PasswordResponses, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { clamp } from './motion.ts';
import { LARGEST, type Zoomable } from './zoom.ts';

GlobalWorkerOptions.workerSrc = worker;
/** A phone gives up on drawings that are larger than this. */
const MOST = 12e6;
/** The size of a sheet of paper, until the page itself is known. */
const PAPER = { width: 595, height: 842 };

/** One page. It is only drawn while it is near what is seen, and drawn anew when its size changes. */
function Leaf({ pdf, n, width, usual, scroller }: { pdf: PDFDocumentProxy; n: number; width: number; usual: { width: number; height: number }; scroller: RefObject<HTMLElement | null> }) {
  const el = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  useEffect(() => {
    const seen = new IntersectionObserver((all) => setNear(all.at(-1)!.isIntersecting), { root: scroller.current, rootMargin: '80% 0px' });
    seen.observe(el.current!);
    return () => seen.disconnect();
  }, [scroller]);
  useEffect(() => { if (!near || page) return; let gone = false; pdf.getPage(n).then((p) => { if (!gone) setPage(p); }, () => {}); return () => { gone = true; }; }, [near, page, pdf, n]);
  const size = page ? page.getViewport({ scale: 1 }) : usual;
  useEffect(() => {
    const box = el.current!;
    if (!near) { const old = box.querySelector('canvas'); if (old) { old.width = 0; old.remove(); } return; }
    if (!page) return;
    let gone = false; let job: ReturnType<PDFPageProxy['render']> | null = null;
    const timer = setTimeout(() => {
      const plain = page.getViewport({ scale: 1 });
      const scale = Math.min((width * Math.min(devicePixelRatio, 3)) / plain.width, Math.sqrt(MOST / (plain.width * plain.height)));
      const canvas = document.createElement('canvas'); const viewport = page.getViewport({ scale });
      canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
      job = page.render({ canvas, viewport });
      job.promise.then(() => { if (gone) { canvas.width = 0; return; } const old = box.querySelector('canvas'); box.replaceChildren(canvas); if (old) old.width = 0; }, () => {});
    }, box.childElementCount ? 180 : 0);
    return () => { gone = true; clearTimeout(timer); job?.cancel(); };
  }, [near, page, width]);
  return <div ref={el} className="leaf" data-page={n} style={{ width, height: (width * size.height) / size.width }} />;
}

interface Told { onPages: (count: number) => void; onZoom: (zoom: number) => void; onBad: () => void }
/** All pages of a document, one below the other. */
export default function Pdf({ src, name, phone, zoomable, onPages, onZoom, onBad }: { src: string; name: string; phone: boolean; zoomable: RefObject<Zoomable | null> } & Told) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [locked, setLocked] = useState<{ again: boolean; open: (password: string) => void } | null>(null);
  const [usual, setUsual] = useState(PAPER);
  const [room, setRoom] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [at, setAt] = useState(1);
  const scroller = useRef<HTMLDivElement>(null); const side = useRef<HTMLDivElement>(null);
  const told = useRef<Told>({ onPages, onZoom, onBad });
  told.current = { onPages, onZoom, onBad };
  useEffect(() => {
    let gone = false;
    // In parts, as they are needed: a long document would take a while on the way.
    const task = getDocument({ url: src, disableAutoFetch: true, disableStream: true, rangeChunkSize: 262_144, cMapUrl: '/pdf/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdf/standard_fonts/', wasmUrl: '/pdf/wasm/', iccUrl: '/pdf/iccs/' });
    task.onPassword = (open: (password: string) => void, why: number) => { if (!gone) setLocked({ again: why === PasswordResponses.INCORRECT_PASSWORD, open }); };
    task.promise.then(async (found) => {
      const first = (await found.getPage(1)).getViewport({ scale: 1 });
      if (gone) return;
      setUsual({ width: first.width, height: first.height }); setLocked(null); setPdf(found); told.current.onPages(found.numPages);
    }).catch(() => { if (!gone) told.current.onBad(); });
    return () => { gone = true; void task.destroy(); };
  }, [src]);
  useEffect(() => {
    const el = scroller.current!;
    const box = new ResizeObserver(() => setRoom(el.clientWidth));
    box.observe(el);
    return () => box.disconnect();
  }, []);
  const fit = room ? Math.max(120, Math.min(room - (phone ? 20 : 132), Math.max(usual.width * 1.34, 560))) : 0;

  /** The place that has to stay where it is while the pages change their size around it. */
  const keep = useRef<{ x: number; y: number; left: number; top: number; by: number } | null>(null);
  const now = useRef(1);
  useImperativeHandle(zoomable, () => ({
    now: () => now.current,
    to: (wanted, x, y) => {
      const el = scroller.current!; const b = el.getBoundingClientRect(); const next = clamp(wanted, 1, LARGEST / 2);
      const [px, py] = [(x ?? b.left + b.width / 2) - b.left, (y ?? b.top + b.height / 2) - b.top];
      const old = keep.current;
      keep.current = old ? { ...old, x: px, y: py, by: old.by * (next / now.current) } : { x: px, y: py, left: el.scrollLeft + px, top: el.scrollTop + py, by: next / now.current };
      now.current = next; setZoom(next); told.current.onZoom(next);
    },
    settle: () => {},
  }), []);
  useLayoutEffect(() => {
    const el = scroller.current!; const k = keep.current;
    if (!k) return;
    keep.current = null;
    el.scrollLeft = k.left * k.by - k.x; el.scrollTop = k.top * k.by - k.y;
  }, [zoom]);

  const count = pdf?.numPages ?? 0; const numbers = Array.from({ length: count }, (_, i) => i + 1);
  const scrolled = () => {
    const el = scroller.current!; const middle = el.scrollTop + el.clientHeight * 0.4; let which = 1;
    for (const leaf of el.querySelectorAll<HTMLElement>('.leaf')) { if (leaf.offsetTop > middle) break; which = Number(leaf.dataset.page); }
    if (which !== at) setAt(which);
  };
  const beside = !phone && count > 1;
  useEffect(() => { side.current?.querySelector(`[data-to="${at}"]`)?.scrollIntoView({ block: 'nearest' }); }, [at]);
  const unlock = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const text = new FormData(e.currentTarget).get('secret'); if (locked && typeof text === 'string' && text) { setLocked(null); locked.open(text); } };
  return (
    <div className="pdf" data-beside={beside || undefined}>
      {beside && <nav ref={side} className="beside" aria-label="Pages">{numbers.map((n) => <button key={n} type="button" data-to={n} aria-current={n === at || undefined} aria-label={`Page ${n}`} onClick={() => { const to = scroller.current!.querySelector<HTMLElement>(`[data-page="${n}"]`); if (to) scroller.current!.scrollTop = to.offsetTop - parseFloat(getComputedStyle(scroller.current!).paddingTop); }}><Leaf pdf={pdf!} n={n} width={88} usual={usual} scroller={side} /><span>{n}</span></button>)}</nav>}
      <div ref={scroller} className="pages" data-large={zoom > 1.01 || undefined} tabIndex={0} aria-label={name} onScroll={scrolled}>
        {pdf && fit > 0 && <div className="sheets">{numbers.map((n) => <Leaf key={n} pdf={pdf} n={n} width={Math.round(fit * zoom)} usual={usual} scroller={scroller} />)}</div>}
      </div>
      {locked && (
        <form className="locked" onSubmit={unlock}>
          <h3>This document is locked</h3>
          <label>Its password<input name="secret" type="password" autoComplete="off" required /></label>
          {locked.again && <p role="alert">This is not the right password.</p>}
          <button className="strong">Open</button>
        </form>
      )}
      {!pdf && !locked && <p className="opening">Opening…</p>}
      {phone && count > 1 && <p className="of">{at} of {count}</p>}
    </div>
  );
}
