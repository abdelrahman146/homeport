import fs from 'node:fs';
import path from 'node:path';

/**
 * Draws every picture that stands for this dashboard, from one logo and its name.
 * Runs as a process of its own (see logo.ts): it needs settings for the drawing of text that no app should inherit, and its memory is free again afterwards.
 */
process.on('uncaughtException', (error) => { console.error(error.message); process.exit(1); });
const [logo, name, out, assets] = process.argv.slice(2) as [string, string, string, string];

// On macOS the text engine would otherwise only know installed fonts. The folders of the system are for names in other scripts.
const conf = path.join(out, 'fonts.conf');
fs.writeFileSync(conf, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>${[path.join(assets, 'fonts'), '/System/Library/Fonts', '/Library/Fonts', '/usr/share/fonts'].map((d) => `<dir>${d.replace(/[&<]/g, (c) => `&#${c.charCodeAt(0)};`)}</dir>`).join('')}<cachedir>${path.join(path.dirname(out), 'fonts').replace(/[&<]/g, (c) => `&#${c.charCodeAt(0)};`)}</cachedir></fontconfig>`);
process.env.PANGOCAIRO_BACKEND = 'fontconfig';
process.env.FONTCONFIG_FILE = conf;
const { default: sharp } = await import('sharp');

const S = 1024;
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
const svg = (inside: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}">${inside}</svg>`);
const fit = (picture: Buffer, size: number) => sharp(picture).resize(size, size, { fit: 'contain', background: CLEAR }).png().toBuffer();

async function read() {
  const { width = S, height = S, format } = await sharp(logo).metadata();
  const density = format === 'svg' ? Math.min(20_000, Math.max(1, (72 * S) / Math.max(width, height))) : undefined;
  const picture = await sharp(logo, { density }).rotate().ensureAlpha().resize(S, S, { fit: 'inside' }).png().toBuffer();
  // An empty border would make the logo smaller than it has to be.
  const { data, info } = await sharp(picture).raw().toBuffer({ resolveWithObject: true });
  let [left, top, right, bottom] = [info.width, info.height, -1, -1];
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) if (data[(y * info.width + x) * 4 + 3]! > 12) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  if (right < 0) throw new Error('The picture is empty.');
  return fit(await sharp(picture).extract({ left, top, width: right - left + 1, height: bottom - top + 1 }).png().toBuffer(), S);
}

/** A finished tile covers its square except for round corners. Anything else is a sign that needs a tile to stand on. */
async function look(picture: Buffer) {
  const data = await sharp(picture).raw().toBuffer();
  const solid = (x: number, y: number) => data[(Math.round(y * (S - 1)) * S + Math.round(x * (S - 1))) * 4 + 3]! > 240;
  const [n, m] = [0.015, 0.13];
  let [light, all] = [0, 0];
  for (let i = 0; i < data.length; i += 4) { const a = data[i + 3]!; light += a * (0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!); all += a * 255; }
  return { tile: solid(0.5, n) && solid(0.5, 1 - n) && solid(n, 0.5) && solid(1 - n, 0.5) && solid(m, m) && solid(1 - m, m) && solid(m, 1 - m) && solid(1 - m, 1 - m), light: light / all };
}

const picture = await read();
const { tile, light } = await look(picture);
/** The logo on a square without holes, for phones, which cut a shape of their own. `part` is how much of it a sign fills. */
async function square(part: number) {
  if (tile) {
    // Round corners take the colours at their edge, from the side and from above or below.
    const data = await sharp(picture).raw().toBuffer();
    const at = (x: number, y: number) => (y * S + x) * 4;
    const solid = (i: number) => data[i + 3]! > 250;
    const filled = Buffer.from(data);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const here = at(x, y);
      if (solid(here)) continue;
      const [stepX, stepY] = [x < S / 2 ? 1 : -1, y < S / 2 ? 1 : -1];
      let [dx, dy] = [0, 0];
      while (dx < S / 2 && !solid(at(x + dx * stepX, y))) dx++;
      while (dy < S / 2 && !solid(at(x, y + dy * stepY))) dy++;
      const [beside, along] = [at(x + dx * stepX, y), at(x, y + dy * stepY)];
      for (let i = 0; i < 3; i++) filled[here + i] = Math.round((data[beside + i]! * dy + data[along + i]! * dx) / (dx + dy));
      filled[here + 3] = 255;
    }
    return sharp(filled, { raw: { width: S, height: S, channels: 4 } }).removeAlpha().png().toBuffer();
  }
  const [from, to] = light > 0.45 ? ['#33214f', '#10081f'] : ['#ffffff', '#e9e1f0'];
  const ground = svg(`<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="${S}" height="${S}" fill="url(#g)"/>`);
  const side = Math.round(S * part);
  return sharp(ground).composite([{ input: await fit(picture, side), left: (S - side) >> 1, top: (S - side) >> 1 }]).png().toBuffer();
}
const flat = await square(0.66);
const round = await sharp(flat).ensureAlpha().composite([{ input: svg(`<rect width="${S}" height="${S}" rx="${S * 0.24}"/>`), blend: 'dest-in' }]).png().toBuffer();

async function share() {
  const [W, H, side] = [1200, 630, 220];
  const drawn = sharp({ text: { text: `<span foreground="white" weight="600">${name.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}</span>`, font: 'Urbanist 88', rgba: true, dpi: 72 } });
  const { data: words, info } = await sharp(await drawn.png().toBuffer()).resize({ width: 1000, height: 130, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
  const top = Math.round((H - side - 44 - info.height) / 2) - 8;
  const shadow = await sharp({ create: { width: 400, height: 400, channels: 4, background: CLEAR } }).composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}"><rect width="${side}" height="${side}" rx="${side * 0.24}" fill="#0c0414" opacity=".6"/></svg>`) }]).png().toBuffer();
  await sharp(path.join(assets, 'evening.jpg'))
    .composite([{ input: await sharp(shadow).blur(22).png().toBuffer(), left: (W - 400) / 2, top: top - 90 + 14 }, { input: await sharp(round).resize(side, side).png().toBuffer(), left: (W - side) / 2, top }, { input: words, left: Math.round((W - info.width) / 2), top: top + side + 44 }])
    .jpeg({ quality: 88, chromaSubsampling: '4:4:4' }).toFile(path.join(out, 'share.jpg'));
}
const png = (from: Buffer, size: number, file: string) => sharp(from).resize(size, size).png({ palette: size > 100 }).toFile(path.join(out, file));
await Promise.all([png(round, 48, 'icon-48.png'), png(flat, 180, 'icon-180.png'), png(round, 192, 'icon-192.png'), png(round, 512, 'icon-512.png'), png(tile ? flat : await square(0.54), 512, 'icon-maskable-512.png'), share()]);
fs.rmSync(conf);
