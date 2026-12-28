import { type ReactNode, useEffect, useRef } from 'react';
import { type Offers, WidgetChoices } from './Choices.tsx';
import { chooseDock, unhide, useDock } from './dock.ts';
import { Glass } from './glass.ts';
import { lightAt } from './scene.ts';
import { ACCENTS, FONTS, HOURS, type Settings as Choices, change, reset, useSettings } from './settings.ts';
import { WALLPAPERS } from './wallpapers.ts';

const Group = ({ title, children }: { title: string; children: ReactNode }) => <section><h3>{title}</h3>{children}</section>;

/** A choice between a few things, as radio buttons, so that the arrow keys work. */
function Pick({ of, value, options, className = 'segments', label }: { of: keyof Choices; value: string; options: { id: string; look: ReactNode; name?: string }[]; className?: string; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={className}>
      {options.map((o) => <label key={o.id}><input type="radio" name={of} checked={value === o.id} aria-label={o.name} onChange={() => change({ [of]: o.id })} /><span>{o.look}</span></label>)}
    </div>
  );
}
const Row = ({ name, about, children }: { name: string; about?: string; children: ReactNode }) => <div className="setting"><div><b>{name}</b>{about && <small>{about}</small>}</div>{children}</div>;
export const Switch = ({ on, label, busy, disabled, onChange }: { on: boolean; label: string; busy?: boolean; disabled?: boolean; onChange: () => void }) => <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch ${busy ? 'busy' : ''}`} disabled={disabled || busy} onClick={onChange}><i /></button>;

/** Every background as it looks at this hour, drawn once by the same code as the real one. */
function useThumbnails(light: string, visible: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const drawn = useRef('');
  useEffect(() => {
    if (!visible) return;
    const d = new Date();
    const hour = HOURS[light] ?? d.getHours() + Math.round(d.getMinutes() / 15) / 4;
    if (drawn.current === String(hour)) return;
    const left = [...WALLPAPERS];
    let frame = 0;
    let glass: Glass | undefined;
    const next = () => {
      glass ??= new Glass(document.createElement('canvas'));
      const w = left.shift();
      const to = w && box.current?.querySelector<HTMLCanvasElement>(`canvas[data-id="${w.id}"]`);
      if (!w || !to || !glass.works) { if (!w) drawn.current = String(hour); glass.end(); return; }
      glass.draw(w.id, { width: 900, height: 600, time: 24, camera: { x: 0, y: 0 }, light: lightAt(hour, w.mood), calm: 0, fade: 0, dark: 0, panes: [] }, 0.5);
      to.getContext('2d')?.drawImage(glass.canvas, 0, 0, to.width, to.height);
      frame = requestAnimationFrame(next);
    };
    // Once the settings have slid in: preparing seven backgrounds would make that stutter.
    const timer = setTimeout(next, 500);
    return () => { clearTimeout(timer); cancelAnimationFrame(frame); glass?.end(); };
  }, [light, visible]);
  return box;
}

export function SettingsPanel({ open, hidden, terminal, widgets, onOpen, onClose }: { open: boolean; /** What was hidden, and is still there. */ hidden: { id: string; name: string; picture: ReactNode }[]; onOpen: (id: string) => void; terminal: boolean; /** Null for anybody who may not have any. */ widgets: Offers | null; onClose: () => void }) {
  const s = useSettings();
  const own = useDock() !== null;
  const pictures = useThumbnails(s.light, open);
  const canTilt = matchMedia('(hover: none)').matches && 'DeviceOrientationEvent' in window && 'requestPermission' in window.DeviceOrientationEvent;
  return (
    <section data-part="settings" data-panel role="dialog" aria-labelledby="settings" inert={!open} className="sheet">
      <header><h2 id="settings" tabIndex={-1}>Settings</h2><button type="button" className="close" aria-label="Close settings" onClick={onClose}><svg viewBox="0 0 20 20"><path d="M5 5l10 10M15 5L5 15" /></svg></button></header>
      <div className="scroll">
        <Group title="Background">
          <div ref={pictures}><Pick of="wallpaper" label="Background" className="pictures" value={s.wallpaper} options={WALLPAPERS.map((w) => ({ id: w.id, look: <><canvas data-id={w.id} width={300} height={200} />{w.name}</> }))} /></div>
          <Row name="Light" about={s.light === 'auto' ? 'Goes from sunrise to night with your day.' : 'Always stays like this.'}>{null}</Row>
          <Pick of="light" label="Light" className="chips" value={s.light} options={[{ id: 'auto', look: 'Follows the day' }, { id: 'sunrise', look: 'Sunrise' }, { id: 'day', look: 'Day' }, { id: 'sunset', look: 'Sunset' }, { id: 'night', look: 'Night' }]} />
        </Group>
        {widgets && <Group title="Widgets"><WidgetChoices offers={widgets} /></Group>}
        <Group title="Theme">
          <Pick of="theme" label="Theme" value={s.theme} options={[{ id: 'auto', look: 'Automatic' }, { id: 'light', look: 'Light' }, { id: 'dark', look: 'Dark' }]} />
          <Row name="Accent"><Pick of="accent" label="Accent" className="colors" value={s.accent} options={ACCENTS.map((a) => ({ id: a.id, name: a.name, look: <i style={{ background: a.color }} /> }))} /></Row>
        </Group>
        <Group title="Font">
          <Pick of="font" label="Font" className="fonts" value={s.font} options={FONTS.map((f) => ({ id: f.id, name: f.name, look: <span style={{ fontFamily: `'${f.family}', system-ui, sans-serif` }}><b>18:24</b>{f.name}</span> }))} />
        </Group>
        <Group title="Clock">
          <Pick of="weight" label="Thickness of the clock" value={s.weight} options={[{ id: 'light', look: <span style={{ fontWeight: 300 }}>Thin</span> }, { id: 'regular', look: 'Regular' }, { id: 'bold', look: <span style={{ fontWeight: 800 }}>Bold</span> }]} />
          <Pick of="clock" label="Hours" value={s.clock} options={[{ id: 'auto', look: 'Like this device' }, { id: '24', look: '24 hours' }, { id: '12', look: '12 hours' }]} />
        </Group>
        <Group title="Dock and motion">
          <Pick of="dock" label="Size of the dock" value={s.dock} options={[{ id: 'small', look: 'Small' }, { id: 'medium', look: 'Medium' }, { id: 'large', look: 'Large' }]} />
          <Row name="What is in it" about="Hold an icon, here or in All apps, to add it, take it out or hide it. Move it to change the order.">{own && <button type="button" className="quiet" onClick={() => chooseDock(null)}>As at first</button>}</Row>
          <Row name="Icons grow when you touch them"><Switch on={s.swell} label="Icons grow when you touch them" onChange={() => change({ swell: !s.swell })} /></Row>
          <Row name="Motion" about="The background moves, and things glide into place."><Switch on={s.motion} label="Motion" onChange={() => change({ motion: !s.motion })} /></Row>
          {canTilt && s.motion && <Row name="Depth when you tilt the phone" about="Your phone asks for permission."><Switch on={s.tilt} label="Depth when you tilt the phone" onChange={() => change({ tilt: !s.tilt })} /></Row>}
        </Group>
        {hidden.length > 0 && <Group title="Hidden">{hidden.map(({ id, name, picture }) => <div key={id} className="hidden-app"><button type="button" className="opens" aria-label={`Open ${name}`} onClick={() => onOpen(id)}>{picture}<span className="words"><b dir="auto">{name}</b><small>Tap to open</small></span></button><button type="button" className="quiet" onClick={() => unhide(id)}>Show again</button></div>)}</Group>}
        {terminal && <Group title="Terminal"><Pick of="mono" label="Size of the text in the terminal" value={s.mono} options={[{ id: 'small', look: 'Small' }, { id: 'medium', look: 'Medium' }, { id: 'large', look: 'Large' }]} /></Group>}
        <footer><p>These settings are saved on this device only.</p><button type="button" className="quiet" onClick={reset}>Reset all</button></footer>
      </div>
    </section>
  );
}
