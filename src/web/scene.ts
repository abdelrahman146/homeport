/**
 * The light of the hour. A few moments of the day are described here, and what lies between them is mixed. The backgrounds draw with these colours.
 */
interface Tones { top: string; middle: string; low: string; /** What is far away, and what is nearest. */ far: string; near: string }
/** How a place looks at noon and at night. Sunrise and sunset are the same everywhere. */
export interface Mood { day: Tones; night: Tones }
interface Moment extends Tones { at: number; stars: number }
const course = ({ day, night }: Mood): Moment[] => {
  const morning = Object.fromEntries(Object.entries(day).map(([k, v]) => [k, mix(v, '#ffd9b0', 0.07)])) as unknown as Tones;
  return [
    { at: 0, ...night, stars: 1 },
    { at: 4.5, ...night, stars: 1 },
    { at: 5.6, top: '#2a1a45', middle: '#7a4066', low: '#e58f78', far: '#8a4f6a', near: '#1f1130', stars: 0.25 },
    { at: 6.8, top: '#474676', middle: '#a26b7e', low: '#ffd2a1', far: '#c58d8c', near: '#3b2440', stars: 0 },
    { at: 9, ...morning, stars: 0 },
    { at: 13, ...day, stars: 0 },
    { at: 16.3, top: mix(day.top, '#2f4a6a', 0.6), middle: '#7d7678', low: '#fbd9a0', far: '#bd9c80', near: '#38373a', stars: 0 },
    { at: 17.8, top: '#43285a', middle: '#99506c', low: '#f8ab74', far: '#ad5c6b', near: '#351c41', stars: 0 },
    { at: 18.7, top: '#2a1a3e', middle: '#7d3f63', low: '#ee9474', far: '#94496a', near: '#2a1536', stars: 0.1 },
    { at: 20, top: mix('#170c28', night.top, 0.5), middle: mix('#3f2149', night.middle, 0.35), low: mix('#8f4c63', night.low, 0.35), far: mix('#5b3053', night.far, 0.4), near: mix('#160b22', night.near, 0.5), stars: 0.6 },
    { at: 21.5, ...night, stars: 1 },
    { at: 24, ...night, stars: 1 },
  ];
};
const courses = new Map<Mood, Moment[]>();
const RISE = 5.9;
const SET = 18.5;

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const ease = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };
const mix = (a: string, b: string, t: number) => `#${channels(a).map((v, i) => Math.round(v + (channels(b)[i]! - v) * t).toString(16).padStart(2, '0')).join('')}`;

/** The sky at its upper edge as it is seen, with the strength that glass.ts gives to colours. `dim` is how much darker it is, from 0 to 1. */
export const edgeOf = (top: string, dim = 0) => {
  const c = channels(top); const grey = c[0]! * 0.3 + c[1]! * 0.59 + c[2]! * 0.11;
  return `#${c.map((v) => Math.round(Math.min(255, Math.max(0, grey + (v - grey) * 1.2)) * (1 - dim)).toString(16).padStart(2, '0')).join('')}`;
};

export interface Light {
  colors: Record<string, string>;
  /** In percent of the screen. */
  sun: { x: number; y: number }; moon: { x: number; y: number };
  /** 0 to 1. */
  stars: number; night: number;
  dark: boolean;
}
/** The light at an hour from 0 to 24. */
export function lightAt(hour: number, mood: Mood): Light {
  let day = courses.get(mood);
  if (!day) courses.set(mood, (day = course(mood)));
  const h = ((hour % 24) + 24) % 24;
  const next = day.findIndex((m) => m.at > h);
  const [a, b] = [day[next - 1]!, day[next]!];
  const t = (h - a.at) / (b.at - a.at);
  const at = (key: 'top' | 'middle' | 'low' | 'far' | 'near') => mix(a[key], b[key], t);
  // Both rise on one side, stay below the clock, and go down on the other side.
  const path = (done: number) => ({ x: 10 + 80 * done, y: 70 - Math.sin(Math.PI * Math.min(1, Math.max(0, done))) * 21 });
  const night = 24 - SET + RISE;
  return {
    colors: { '--top': at('top'), '--middle': at('middle'), '--low': at('low'), '--far': at('far'), '--near': at('near') },
    stars: a.stars + (b.stars - a.stars) * t,
    night: h < 12 ? 1 - ease((h - 5.4) / 1.6) : ease((h - 18.1) / 1.6),
    sun: path((h - RISE) / (SET - RISE)),
    moon: path(((h - SET + 24) % 24) / night),
    dark: h < 6.3 || h > 18.9,
  };
}
