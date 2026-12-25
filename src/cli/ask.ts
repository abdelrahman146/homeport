import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

export const canAsk = () => !!process.stdin.isTTY && !!process.stdout.isTTY;

/** The answer, or null when the input ended without one. What is typed for a secret does not show. */
export async function ask(question: string, secret = false) {
  let quiet = false;
  const output = new Writable({ write(chunk, _, done) { if (!quiet) process.stdout.write(chunk); done(); } });
  const input = createInterface({ input: process.stdin, output, terminal: true });
  input.on('SIGINT', () => { console.log(); process.exit(130); });
  try {
    const answer = Promise.race([input.question(question), new Promise<null>((resolve) => input.once('close', () => resolve(null)))]);
    quiet = secret;
    return await answer;
  } finally { input.close(); if (secret) console.log(); }
}
export async function yes(question: string) {
  return ['', 'y', 'yes'].includes((await ask(`${question} [Y/n] `))?.trim().toLowerCase() ?? 'n');
}
