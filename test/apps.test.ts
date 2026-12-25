import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, freshHome } from './helpers.ts';

const home = freshHome();
const { canStop, errorOf, isUp, startApp, stateOf, stopApp } = await import('../src/server/apps.ts');
const { ensureHome } = await import('../src/server/paths.ts');
beforeAll(ensureHome);
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const node = `"${process.execPath}" "${path.join(import.meta.dirname, 'fake-app.mjs')}"`;
const make = async (more: (port: number) => object) => { const port = await freePort(); return { name: 'Fake', description: '', port, health: '/', ...more(port) }; };

describe('apps', () => {
  it('that stay in the foreground are started, and ended with everything they began', async () => {
    const app = await make((port) => ({ start: `${node} ${port} & ${node} ${port + 1}; wait` }));
    process.env.LEAK = 'secret';
    expect(await stateOf('front', app)).toBe('stopped');
    const starting = startApp('front', app);
    expect(await stateOf('front', app)).toBe('starting');
    await expect(startApp('front', app)).rejects.toThrow('already starting');
    await starting;
    expect(await stateOf('front', app)).toBe('running');
    expect(((await (await fetch(`http://127.0.0.1:${app.port}/`)).json()) as { secret: unknown }).secret).toBeNull();
    expect(canStop('front', app)).toBe(true);
    await startApp('front', app); // already up: nothing happens
    await stopApp('front', app);
    expect(await isUp(app)).toBe(false);
    expect(await isUp({ ...app, port: app.port + 1 })).toBe(false);
    expect(canStop('front', app)).toBe(false);
  });
  it('that go to the background are stopped the way the config says', async () => {
    const app = await make((port) => ({ start: `${node} ${port} away`, stop: `curl -s http://127.0.0.1:${port}/quit` }));
    await startApp('back', app);
    expect(await isUp(app)).toBe(true);
    await stopApp('back', app);
    expect(await isUp(app)).toBe(false);
  });
  it('that fail say why', async () => {
    const app = await make(() => ({ start: 'echo no database >&2; exit 3' }));
    await expect(startApp('bad', app)).rejects.toThrow(/did not start[^]*no database/);
    expect(errorOf('bad')).toContain('no database');
    await expect(startApp('silent', await make(() => ({ start: 'sleep 5' })), 1)).rejects.toThrow('does not answer');
    await expect(startApp('none', await make(() => ({})))).rejects.toThrow('does not say how to start');
  });
  it('that somebody else started are left alone without a stop command', async () => {
    const app = await make((port) => ({ start: `${node} ${port} away` }));
    await startApp('other', app);
    fs.rmSync(path.join(home, 'run', 'app-other.json'));
    await expect(stopApp('other', app)).rejects.toThrow('not started by Homeport');
    expect(await isUp(app)).toBe(true);
    await fetch(`http://127.0.0.1:${app.port}/quit`);
  });
});
