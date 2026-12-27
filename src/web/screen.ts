import '@xterm/xterm/css/xterm.css';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal as Screen } from '@xterm/xterm';
import { FOREGROUND, HISTORY } from '../shared/terminal.ts';

/** How the text of programs looks, in the terminal and in what Code runs. */
export const FONT = "'JetBrains Mono Variable', ui-monospace, Menlo, monospace";
export const SIZES: Record<string, [wide: number, phone: number]> = { small: [12, 11], medium: [13.5, 12.5], large: [16, 15] };
export const COLORS = {
  background: 'rgba(0,0,0,0)', foreground: FOREGROUND, cursorAccent: '#160e20', selectionBackground: 'rgba(190,150,255,0.36)',
  black: '#3b3048', red: '#ff7a8a', green: '#7fd8a4', yellow: '#f2c879', blue: '#82b4ff', magenta: '#d3a0ff', cyan: '#74d6dc', white: '#e6dcec',
  brightBlack: '#9a8eae', brightRed: '#ff9aa6', brightGreen: '#a0e8bd', brightYellow: '#ffdc9c', brightBlue: '#a6caff', brightMagenta: '#e2bfff', brightCyan: '#9ae8ec', brightWhite: '#ffffff',
};

export function newScreen() {
  const screen = new Screen({ allowProposedApi: true, allowTransparency: true, scrollback: HISTORY, fontFamily: FONT, lineHeight: 1.18, theme: COLORS, minimumContrastRatio: 3, macOptionClickForcesSelection: true, cursorInactiveStyle: 'outline' });
  screen.loadAddon(new Unicode11Addon()); screen.unicode.activeVersion = '11';
  // Questions of programs are answered on the computer. A second answer from here would end up in the prompt.
  for (const id of [{ final: 'c' }, { prefix: '>', final: 'c' }, { prefix: '>', final: 'q' }, { final: 'n' }, { prefix: '?', final: 'n' }, { intermediates: '$', final: 'p' }, { prefix: '?', intermediates: '$', final: 'p' }]) screen.parser.registerCsiHandler(id, () => true);
  screen.parser.registerDcsHandler({ intermediates: '$', final: 'q' }, () => true);
  for (const code of [4, 10, 11, 12]) screen.parser.registerOscHandler(code, (text) => text.includes('?'));
  return screen;
}

export function scrollWithFingers(place: HTMLElement, screen: Screen, signal: AbortSignal) {
  let last = { y: 0, at: 0 }; let speed = 0; let glide = 0; let moved = false; let rest = 0;
  const wheel = (dy: number, x: number, y: number) => {
    const lines = place.querySelector('.xterm-screen')!;
    rest += dy / (lines.clientHeight / screen.rows);
    const whole = Math.trunc(rest);
    if (!whole) return;
    rest -= whole;
    if (screen.buffer.active.type === 'normal' && screen.modes.mouseTrackingMode === 'none') { screen.scrollLines(whole); return; }
    // A program that fills the screen scrolls by itself, when it hears of a wheel.
    for (let i = 0; i < Math.abs(whole); i++) lines.dispatchEvent(new WheelEvent('wheel', { deltaY: Math.sign(whole), deltaMode: 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  };
  place.addEventListener('touchstart', (e) => { cancelAnimationFrame(glide); last = { y: e.touches[0]!.clientY, at: e.timeStamp }; speed = 0; rest = 0; moved = false; }, { signal, passive: true });
  place.addEventListener('touchmove', (e) => {
    const t = e.touches[0]!; const dy = last.y - t.clientY;
    if (e.touches.length > 1 || (!moved && Math.abs(dy) < 6)) return;
    moved = true; e.preventDefault();
    speed = 0.7 * (dy / Math.max(1, e.timeStamp - last.at)) + 0.3 * speed; last = { y: t.clientY, at: e.timeStamp };
    wheel(dy, t.clientX, t.clientY);
  }, { signal, passive: false });
  place.addEventListener('touchend', (e) => {
    if (!moved || e.timeStamp - last.at > 60) return;
    const x = e.changedTouches[0]!.clientX; const { y } = last; let before = performance.now();
    const step = (now: number) => { const dt = now - before; before = now; speed *= Math.exp(-dt / 320); if (Math.abs(speed) < 0.04) return; wheel(speed * dt, x, y); glide = requestAnimationFrame(step); };
    glide = requestAnimationFrame(step);
  }, { signal, passive: true });
}
