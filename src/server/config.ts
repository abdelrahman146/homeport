import fs from 'node:fs';
import { LineCounter, parseDocument } from 'yaml';
import { z } from 'zod';
import { paths, writeFileAtomic } from './paths.ts';

const port = z.number().int().min(1024, 'A port is a number from 1024 to 65535.').max(65534, 'A port is a number from 1024 to 65535.');
const webPath = z.string().regex(/^\/[^\s"'\\]*$/, 'This has to be a path that starts with "/".');
const appSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200).default(''),
  icon: z.string().optional(),
  port,
  health: webPath.default('/'),
  /** Where the app says what its widget on the desktop shows, as JSON. */
  widget: webPath.optional(),
  start: z.string().trim().min(1).optional(),
  stop: z.string().trim().min(1).optional(),
});
const configSchema = z.strictObject({
  name: z.string().trim().min(1).max(40).default('Homeport'),
  /** A picture in the home folder that takes the place of Homeport's own logo. */
  logo: z.string().optional(),
  port: port.default(4700),
  tailscale: z.boolean().default(true),
  /** Other names this computer is reached by. Those from Tailscale are added by themselves. */
  hosts: z.array(z.string().toLowerCase().regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/, 'Write only the name, such as studio.example.net.')).default([]),
  admin: z.strictObject({ username: z.string().trim().min(1), password: z.string().startsWith('scrypt$', 'Set the password with: homeport password').optional() }).optional(),
  /** A command line on the dashboard, with everything the user of this computer may do. */
  terminal: z.boolean().default(false),
  /** The files of this computer on the dashboard, as far as its user may see and change them. */
  files: z.boolean().default(false),
  /** Notes on the dashboard: Markdown files in the folder Documents/Notes. */
  notes: z.boolean().default(false),
  /** Projects and scripts on the dashboard, to edit and to run. */
  code: z.boolean().default(false),
  /** How this computer is doing, and quitting what runs on it. */
  computer: z.boolean().default(false),
  /** Docker on the dashboard: its containers, and Docker itself. */
  docker: z.boolean().default(false),
  apps: z.record(z.string(), appSchema).nullish().transform((apps) => apps ?? {}),
}).superRefine((c, ctx) => {
  for (const [id, app] of Object.entries(c.apps)) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(id)) ctx.addIssue({ code: 'custom', path: ['apps', id], message: 'The key of an app becomes its address. Use small letters, numbers and "-".' });
    if (app.port === c.port || app.port === c.port + 1) ctx.addIssue({ code: 'custom', path: ['apps', id, 'port'], message: `Homeport itself uses port ${app.port}.` });
  }
});

export type AppConfig = z.output<typeof appSchema>;
export type Config = z.output<typeof configSchema>;

/** The config, or a sentence about the first mistake in it, with its line. */
export function parseConfig(text: string): { config: Config } | { problem: string } {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines });
  const wrong = doc.errors[0];
  if (wrong) return { problem: `config.yaml, line ${wrong.linePos?.[0].line ?? 1}: ${wrong.message.split('\n')[0]!.replace(/ at line \d+.*$/, '')}` };
  const parsed = configSchema.safeParse(doc.toJS() ?? {});
  if (parsed.success) return { config: parsed.data };
  const { issues } = parsed.error;
  const issue = issues.find((i) => i.code === 'unrecognized_keys') ?? issues[0]!; // a misspelled setting also makes the right one missing
  const place = [...issue.path, ...(issue.code === 'unrecognized_keys' ? [issue.keys[0]!] : [])] as string[];
  // The deepest part that is in the file: something missing has no line of its own.
  let line = 1;
  for (let n = place.length; n > 0; n--) {
    const parent = doc.getIn(place.slice(0, n - 1), true) as { items?: { key?: { value?: unknown; range?: [number, number, number] } }[] } | undefined;
    const key = (n === 1 ? (doc.contents as typeof parent) : parent)?.items?.find((i) => String(i.key?.value) === String(place[n - 1]))?.key;
    if (key?.range) { line = lines.linePos(key.range[0]).line; break; }
  }
  const message = issue.code === 'unrecognized_keys' ? 'Homeport does not know this setting.' : /received undefined$/.test(issue.message) ? 'This is missing.' : issue.message;
  return { problem: `config.yaml, line ${line}, ${place.join('.') || 'top'}: ${message}` };
}

export function readConfig(file = paths.config) {
  try { return parseConfig(fs.readFileSync(file, 'utf8')); } catch { return { problem: `${file} cannot be read.` }; }
}

/** For commands, which cannot go on without it. */
export function needConfig(): Config {
  const read = readConfig();
  if ('problem' in read) throw new Error(read.problem);
  return read.config;
}

/** Changes single values and leaves the rest of the file, with its comments, as the user wrote it. */
export function changeConfig(changes: [path: string[], value: unknown][]) {
  const doc = parseDocument(fs.readFileSync(paths.config, 'utf8'));
  for (const [place, value] of changes) doc.setIn(place, value);
  const text = doc.toString({ lineWidth: 0 });
  const parsed = parseConfig(text);
  if ('problem' in parsed) throw new Error(parsed.problem);
  writeFileAtomic(paths.config, text);
}
