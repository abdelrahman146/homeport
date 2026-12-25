import { describe, expect, it } from 'vitest';
import { namesOf, parseServing, parseTailnet } from '../src/server/tailscale.ts';
import { releasesOf } from '../src/cli/install.ts';
import { isNewer } from '../src/cli/update.ts';

describe('Tailscale', () => {
  it('is understood in each of its states', () => {
    const say = (BackendState: string) => JSON.stringify({ BackendState, Self: { DNSName: 'Laptop.tail1.ts.net.' } });
    expect(parseTailnet(say('Running'))).toEqual({ state: 'on', name: 'laptop.tail1.ts.net' });
    expect(parseTailnet(say('NeedsLogin')).state).toBe('signed-out');
    expect(parseTailnet(say('Stopped')).state).toBe('off');
    expect(parseTailnet('failed to connect')).toEqual({ state: 'off', name: null });
    expect(namesOf(parseTailnet(say('Running')))).toEqual(['laptop.tail1.ts.net', 'laptop']);
    expect(namesOf({ state: 'off', name: null })).toEqual([]);
  });
  it('tells what the address opens now, and leaves other paths out', () => {
    const json = JSON.stringify({ TCP: { 443: { HTTPS: true }, 80: { HTTP: true }, 8443: { HTTPS: true } }, Web: {
      'm.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4747' }, '/other': { Proxy: 'http://127.0.0.1:1' } } }, 'm.ts.net:80': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4747' } } }, 'm.ts.net:8443': { Handlers: { '/only': { Path: '/x' } } },
    } });
    expect(parseServing(json)).toEqual([{ scheme: 'https', port: 443, target: 'http://127.0.0.1:4747' }, { scheme: 'http', port: 80, target: 'http://127.0.0.1:4747' }]);
    for (const nothing of ['', '{}', 'null', 'no serve config']) expect(parseServing(nothing)).toEqual([]);
  });
});
describe('updates', () => {
  it('compare versions as numbers', () => {
    expect(isNewer('v0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('v0.1.0', '0.1.0')).toBe(false);
    expect(isNewer('v2.0.0-beta', '0.1.0')).toBe(false);
  });
  it('find the releases of a clone', () => {
    for (const remote of ['https://github.com/me/app.git', 'git@github.com:me/app.git']) expect(releasesOf(remote)).toBe('https://github.com/me/app/releases');
    expect(releasesOf('https://gitlab.com/me/app.git')).toBeNull();
  });
});
