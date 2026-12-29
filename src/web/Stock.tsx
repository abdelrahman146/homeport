import { useEffect, useState } from 'react';
import { type About, type Download, type Image, type Port, type Volume, volumeOf } from '../shared/docker.ts';
import { ask, called, does, list, sized } from './docker.ts';
import { Draw } from './drawings.tsx';
import { Doing, things } from './parts.tsx';

/** What Docker keeps: images and volumes, and what is on its way here. */
export const calledImage = ({ name, tag }: Image) => (!name ? 'an image without a name' : tag ? `${name}:${tag.split(', ')[0]}` : `an old version of ${name}`);
export const usedBy = (users: string[]) => (users.length ? `Used by ${list(users)}` : 'Nothing uses it');

export function Images({ all, downloads, phone, onRun, onDownload, onStop, onDelete }: { all: Image[]; downloads: Download[]; phone: boolean; onRun: (i: Image) => void; onDownload: () => void; onStop: (name: string) => void; onDelete: (i: Image) => void }) {
  return (
    <>
      <div className="crew-head"><h4>{things(all.length, 'image')}</h4><button type="button" className="does" onClick={onDownload}>Download an image</button></div>
      <ul className="boxes stock">
        {downloads.map((d) => <li key={d.name}><Coming d={d} /><button type="button" className="tool" aria-label={d.problem ? `Hide what went wrong with ${d.name}` : `Stop downloading ${d.name}`} onClick={() => onStop(d.name)}><Draw it="close" /></button></li>)}
        {all.map((i) => <li key={i.id}>
          <span className="unit"><span><b title={i.name}>{i.name || 'Without a name'}</b><small>{phone && i.tag && `${i.tag}. `}{i.tag || i.users.length ? usedBy(i.users) : 'An old version'}</small></span></span>
          {!phone && <span className="door" title={i.tag}>{i.tag}</span>}<em>{sized(i.bytes)}</em>
          <button type="button" className="does" aria-label={`Run ${calledImage(i)}`} onClick={() => onRun(i)}>Run</button>
          <button type="button" className="tool" disabled={i.users.length > 0} aria-label={`Delete ${calledImage(i)}`} title={i.users.length ? 'It is in use' : undefined} onClick={() => onDelete(i)}><Draw it="bin" /></button>
        </li>)}
      </ul>
      {!all.length && !downloads.length && <p className="wait">There are no images yet. Download one, and you can run it from here.</p>}
    </>
  );
}
function Coming({ d: { name, step, done, total, part, problem } }: { d: Download }) {
  return (
    <div className="coming" data-failed={!!problem || undefined}>
      <b>{name}</b>
      <small role={problem ? 'alert' : undefined}>{problem ?? { waiting: 'Asking for it…', downloading: total ? `${sized(done)} of ${sized(total)}` : `${sized(done)} so far`, unpacking: 'Unpacking…' }[step]}</small>
      {!problem && <div className="meter" role="progressbar" aria-label={`Downloading ${name}`} aria-valuenow={step === 'downloading' ? Math.round(part * 100) : undefined} data-unsure={step !== 'downloading' || undefined}><i style={{ width: `${step === 'unpacking' ? 100 : part * 100}%` }} /></div>}
    </div>
  );
}

export function Volumes({ all, onOpen, onDelete }: { all: Volume[]; onOpen: (v: Volume) => void; onDelete: (v: Volume) => void }) {
  return (
    <>
      <div className="crew-head"><h4>{things(all.length, 'volume')}</h4></div>
      <ul className="boxes stock">{all.map((v) => <li key={v.name}>
        <button type="button" className="unit" onClick={() => onOpen(v)}><span><b title={v.name}>{called(v.name).replace(/^one w/, 'W')}</b><small>{usedBy(v.users)}</small></span></button><em>{v.bytes === null ? '' : sized(v.bytes)}</em>
        <button type="button" className="tool" disabled={v.users.length > 0} aria-label={`Delete ${called(v.name)}`} title={v.users.length ? 'It is in use' : undefined} onClick={() => onDelete(v)}><Draw it="bin" /></button>
      </li>)}</ul>
      <p className="hint">Volumes are where containers keep what has to last, such as a database. One that is in use cannot be deleted.</p>
    </>
  );
}

const PLAIN = { autoComplete: 'off', autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } as const;
export function Downloading({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [name, setName] = useState('');
  return (
    <Doing title="Download an image" does="Download" off={!name.trim()} onClose={onClose} onDo={async () => { await does('download', { name }); await onDone(); }}>
      <label>Its name<input {...PLAIN} value={name} placeholder="nginx" onChange={(e) => setName(e.target.value)} /></label>
      <small>As on Docker Hub, with a version if you like, such as postgres:18. From elsewhere with its whole address.</small>
    </Doing>
  );
}

interface Row { here: string; inside: string; kind: Port['kind'] }
/** Everything is filled in as far as the image says what it needs, so that most can just be run. */
export function Running({ image, volumes, onClose, onDone }: { image: Image; volumes: Volume[]; onClose: () => void; onDone: (id: string) => Promise<void> }) {
  const [about, setAbout] = useState<About | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [ports, setPorts] = useState<Row[]>([]);
  /** The names of volumes that somebody wrote. The others follow the name of the container. */
  const [own, setOwn] = useState<Record<string, string>>({});
  const [more, setMore] = useState({ folder: '', to: '', settings: '', others: false, always: false });
  useEffect(() => {
    ask<About>(`image?id=${image.id}`).then((a) => { setAbout(a); setName(a.name); setPorts(a.ports.length ? a.ports.map((p) => ({ here: String(p.here), inside: String(p.inside), kind: p.kind })) : [{ here: '', inside: '', kind: 'tcp' }]); }, (error: Error) => setWrong(error.message));
  }, [image.id]);
  const put = (what: Partial<typeof more>) => setMore((had) => ({ ...had, ...what }));
  const keeps = (about?.keeps ?? []).map((inside) => ({ inside, volume: own[inside] ?? volumeOf(name, inside, about!.keeps) }));
  const run = async () => {
    const said = ports.filter((p) => p.here.trim());
    for (const p of said) if (![p.here, p.inside].every((n) => /^\d{1,5}$/.test(n.trim()) && Number(n) > 0 && Number(n) < 65_536)) throw new Error(p.inside.trim() ? 'A port is a number from 1 to 65535.' : `Say which port inside belongs to ${p.here}.`);
    const { others, ...rest } = more;
    const { id } = await does<{ id: string }>('run', { ...rest, image: image.id, name: name.trim(), near: !others, keeps: keeps.map((k) => ({ ...k, volume: k.volume.trim() })), ports: said.map((p) => ({ here: Number(p.here), inside: Number(p.inside), kind: p.kind })) });
    await onDone(id);
  };
  const tick = (key: 'others' | 'always', title: string, small: string) => <li><label><input type="checkbox" checked={more[key]} onChange={(e) => put({ [key]: e.target.checked })} /><i><Draw it="tick" /></i><span><b>{title}</b><small>{small}</small></span></label></li>;
  return (
    <Doing title={`Run ${calledImage(image)}`} does="Run" off={!about} onClose={onClose} onDo={run}>
      {!about ? <p role={wrong ? 'alert' : undefined} className={wrong ? 'failure' : undefined}>{wrong ?? 'Looking at what it needs…'}</p> : <>
        <label>Name<input {...PLAIN} value={name} required onChange={(e) => setName(e.target.value)} /></label>
        <fieldset className="pairs">
          {ports.map((p, i) => { const set = (what: Partial<Row>) => setPorts(ports.map((x, j) => (j === i ? { ...x, ...what } : x))); const udp = p.kind === 'udp' ? ' (UDP)' : ''; return [
            <label key={`here ${i}`}>{i === 0 || udp ? `Port here${udp}` : ''}<input {...PLAIN} inputMode="numeric" placeholder="None" aria-label={`Port on this computer${udp}`} value={p.here} onChange={(e) => set({ here: e.target.value })} /></label>,
            <label key={`inside ${i}`}>{i === 0 || udp ? 'Port inside' : ''}<input {...PLAIN} inputMode="numeric" placeholder="None" aria-label={`Port inside${udp}`} value={p.inside} onChange={(e) => set({ inside: e.target.value })} /></label>,
          ]; })}
          <small>Leave the first one empty if nothing has to reach it.</small>
        </fieldset>
        {keeps.map(({ inside, volume }) => { const there = volumes.find((v) => v.name === volume.trim()); return (
          <label key={inside}>Volume for {inside}<input {...PLAIN} value={volume} required onChange={(e) => setOwn({ ...own, [inside]: e.target.value })} />
            <small>{!there ? 'What it saves there is kept, also when the container is deleted.' : there.users.length ? <strong>{list(there.users)} {there.users.length === 1 ? 'uses' : 'use'} this one too. Two databases in one volume destroy each other.</strong> : 'It is there already. The container goes on with what is in it.'}</small></label>
        ); })}
        <fieldset className="pairs">
          <label>Folder here<input {...PLAIN} placeholder="None" value={more.folder} onChange={(e) => put({ folder: e.target.value })} /></label>
          <label>Folder inside<input {...PLAIN} placeholder="None" value={more.to} onChange={(e) => put({ to: e.target.value })} /></label>
          <small>A folder of this computer that it may read and change, such as ~/Projects/site.</small>
        </fieldset>
        <label>Settings<textarea {...PLAIN} rows={2} placeholder={'NAME=value, one on each line'} value={more.settings} onChange={(e) => put({ settings: e.target.value })} /></label>
        <ul className="ticks">
          {tick('others', 'Other devices may reach it', 'Everybody in the same network can open its ports.')}
          {tick('always', 'Keep it running', 'It starts again with Docker, and after a mistake.')}
        </ul>
      </>}
    </Doing>
  );
}
