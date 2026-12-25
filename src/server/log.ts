import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.ts';

type Level = 'info' | 'warn' | 'error';

function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const logFile = (date = localDate()) => path.join(paths.logs, `${date}.jsonl`);

function serialize(fields: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v instanceof Error ? { message: v.message, stack: v.stack } : v]));
}

function write(level: Level, event: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ time: new Date().toISOString(), level, event, ...serialize(fields) });
  try {
    fs.appendFileSync(logFile(), line + '\n');
  } catch {
    console.error(line);
  }
  if (process.env.HOMEPORT_DEV) console.log(line);
}

export const log = {
  info: (event: string, fields?: Record<string, unknown>) => write('info', event, fields),
  warn: (event: string, fields?: Record<string, unknown>) => write('warn', event, fields),
  error: (event: string, fields?: Record<string, unknown>) => write('error', event, fields),
};

export function pruneLogs(keepDays = 30) {
  const oldest = localDate(new Date(Date.now() - keepDays * 86_400_000));
  for (const f of fs.readdirSync(paths.logs)) {
    if (/^\d{4}-\d\d-\d\d\.jsonl$/.test(f) && f.slice(0, 10) < oldest) fs.rmSync(path.join(paths.logs, f));
  }
}
