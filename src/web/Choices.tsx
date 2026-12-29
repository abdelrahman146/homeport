import { useEffect, useRef, useState } from 'react';
import type { Place, Places } from '../shared/files.ts';
import { type Note, type Shelf, baseOf, folderOf, titleOf } from '../shared/notes.ts';
import type { AppView } from '../shared/types.ts';
import { partsOf } from '../shared/widgets.ts';
import { Switch } from './Settings.tsx';
import { putWidget, takeWidget, useArrangement, useWithoutRoom } from './arrangement.ts';
import { Draw } from './drawings.tsx';
import { asker } from './parts.tsx';

/** What can be put on the desktop, as far as it is turned on. */
export interface Offers { computer: boolean; docker: boolean; notes: boolean; files: boolean; apps: AppView[] }

interface Choice { id: string; name: string; sub: string }
async function choicesOf(what: 'note' | 'folder'): Promise<Choice[]> {
  if (what === 'note') {
    const { notes, root } = await asker('notes')<Shelf>('all');
    return notes.toSorted((a: Note, b: Note) => b.changed - a.changed).map((n) => ({ id: `note:${n.path}`, name: titleOf(n.path), sub: folderOf(n.path) === root ? n.begins : baseOf(folderOf(n.path)) }));
  }
  const { favourites, places } = await asker('files')<Places>('places');
  const seen = new Set<string>();
  return [...favourites, ...places].filter((p: Place) => p.kind !== 'computer' && !seen.has(p.path) && seen.add(p.path)).map((p) => ({ id: `folder:${p.path}`, name: p.name, sub: p.kind === 'favourite' ? 'Favourite' : '' }));
}

function Choosing({ what, onClose }: { what: 'note' | 'folder'; onClose: () => void }) {
  const el = useRef<HTMLDialogElement>(null);
  const [all, setAll] = useState<Choice[] | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [words, setWords] = useState('');
  useEffect(() => { if (!el.current!.open) el.current!.showModal(); let gone = false; choicesOf(what).then((found) => { if (!gone) setAll(found); }, (error: Error) => { if (!gone) setWrong(error.message); }); return () => { gone = true; }; }, [what]);
  const found = all?.filter((c) => c.name.toLowerCase().includes(words.trim().toLowerCase())).slice(0, 60);
  return (
    <dialog ref={el} className="choosing" aria-labelledby="choosing" onClose={onClose} onClick={(e) => { if (e.target === el.current) onClose(); }}>
      <h2 id="choosing">{what === 'note' ? 'Choose a note' : 'Choose a folder'}</h2>
      {what === 'note' && (all?.length ?? 0) > 8 && <input type="search" aria-label="Search by title" placeholder="Search" value={words} onChange={(e) => setWords(e.target.value)} />}
      <div className="offered">
        {found?.map((c) => <button key={c.id} type="button" onClick={() => { putWidget(c.id); onClose(); }}><b dir="auto">{c.name}</b>{c.sub && <small dir="auto">{c.sub}</small>}</button>)}
        {found?.length === 0 && <p>{what === 'note' && !words ? 'There are no notes yet. Write one in Notes first.' : 'Nothing found.'}</p>}
        {wrong && <p role="alert">{wrong}</p>}
      </div>
      {what === 'folder' && <p><small>For any other folder, open its menu in Files and choose “Put on the desktop”.</small></p>}
      <div className="buttons"><button type="button" className="quiet" onClick={onClose}>Cancel</button></div>
    </dialog>
  );
}

/** The part of the settings that says which widgets are on the desktop. */
export function WidgetChoices({ offers }: { offers: Offers }) {
  const chosen = useArrangement();
  const without = useWithoutRoom();
  const [asking, setAsking] = useState<'note' | 'folder' | null>(null);
  const own = chosen.flatMap((id) => { const it = partsOf(id)!; return it.kind === 'note' && offers.notes ? [{ id, name: titleOf(it.of), about: 'Note' }] : it.kind === 'folder' && offers.files ? [{ id, name: baseOf(it.of) || it.of, about: 'Folder' }] : []; });
  const rows = [...(offers.computer ? [{ id: 'computer', name: 'Computer', about: 'Whether everything is fine, battery and memory' }] : []), ...(offers.docker ? [{ id: 'docker', name: 'Docker', about: 'How many containers run, and what they use' }] : []), ...offers.apps.filter((a) => a.widget).map((a) => ({ id: `app:${a.id}`, name: a.name, about: a.description || 'Brings its own' })), ...own];
  return (
    <>
      {rows.map(({ id, name, about }) => {
        const on = chosen.includes(id);
        return <div key={id} className="setting"><div><b dir="auto">{name}</b><small>{on && without.includes(id) ? 'There is no room for it on this screen.' : about}</small></div><Switch on={on} label={name} onChange={() => (on ? takeWidget(id) : putWidget(id))} /></div>;
      })}
      {(offers.notes || offers.files) && <div className="adding">{offers.notes && <button type="button" className="quiet" onClick={() => setAsking('note')}><Draw it="more" />A note</button>}{offers.files && <button type="button" className="quiet" onClick={() => setAsking('folder')}><Draw it="more" />A folder</button>}</div>}
      <p><small>Hold a widget to move it. Let it go over the dock to take it away.</small></p>
      {asking && <Choosing what={asking} onClose={() => setAsking(null)} />}
    </>
  );
}
