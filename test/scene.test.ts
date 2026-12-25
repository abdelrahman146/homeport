import { expect, test } from 'vitest';
import { edgeOf, lightAt as at } from '../src/web/scene.ts';
import { FIRST, readSettings } from '../src/web/settings.ts';
import { WALLPAPERS } from '../src/web/wallpapers.ts';

const lightAt = (hour: number, place = WALLPAPERS[0]!) => at(hour, place.mood);

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

test('the light changes slowly, through midnight too', () => {
  for (const place of WALLPAPERS) for (let minute = 0; minute < 1440; minute++) {
    const [a, b] = [lightAt(minute / 60, place), lightAt((minute + 1) / 60, place)];
    for (const name of ['--top', '--middle', '--low', '--far', '--near']) {
      const [x, y] = [channels(a.colors[name]!), channels(b.colors[name]!)];
      expect(Math.max(...x.map((v, i) => Math.abs(v - y[i]!))), `${place.id} ${name} at minute ${minute}`).toBeLessThanOrEqual(4);
    }
  }
  expect(lightAt(-1)).toEqual(lightAt(23)); // the light of the last hours, just after midnight
});

test('the sun is up by day and the moon by night', () => {
  expect(lightAt(12).sun.y).toBeLessThan(50);
  expect(lightAt(12).moon.y).toBeGreaterThan(69);
  expect(lightAt(0).moon.y).toBeLessThan(50);
  expect(lightAt(0).sun.y).toBeGreaterThan(69);
});

test('white words stay readable on the sky where the clock stands', () => {
  const light = (rgb: number[]) => rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
  for (const place of WALLPAPERS) for (let hour = 0; hour < 24; hour += 0.25) {
    const { colors } = lightAt(hour, place);
    expect(1.05 / (light(channels(colors['--top']!)) + 0.05), `${place.id} top at ${hour}`).toBeGreaterThan(4.5);
    expect(1.05 / (light(channels(edgeOf(colors['--top']!))) + 0.05), `${place.id} behind the clock of a phone at ${hour}`).toBeGreaterThan(4.5);
    expect(1.05 / (light(channels(colors['--middle']!)) + 0.05), `${place.id} middle at ${hour}`).toBeGreaterThan(3); // only the large clock and date reach this far down
  }
});

test('saved settings are read, and anything unknown falls back', () => {
  expect(readSettings(null)).toEqual(FIRST);
  expect(FIRST.font).toBe('urbanist');
  expect(readSettings('not json')).toEqual(FIRST);
  expect(readSettings('[1]')).toEqual(FIRST);
  expect(readSettings(JSON.stringify({ font: 'inter', wallpaper: 'gone', motion: 'yes', swell: false, other: 1 }))).toEqual({ ...FIRST, font: 'inter', swell: false });
});
