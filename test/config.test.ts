import fs from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { freshHome } from './helpers.ts';

const home = freshHome();
const { changeConfig, parseConfig, readConfig } = await import('../src/server/config.ts');
const { ensureHome, paths } = await import('../src/server/paths.ts');
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const problem = (text: string) => { const r = parseConfig(text); return 'problem' in r ? r.problem : 'fine'; };

describe('the config', () => {
  it('is complete from the start, and only the user can read it', () => {
    ensureHome();
    expect(readConfig()).toEqual({ config: { name: 'Homeport', port: 4700, tailscale: true, hosts: [], terminal: false, files: false, notes: false, code: false, computer: false, docker: false, admin: { username: 'admin' }, apps: {} } });
    expect(fs.statSync(paths.config).mode & 0o077).toBe(0);
  });
  it('fills in what was left out', () => {
    expect(parseConfig('name: Studio\napps:\n  notes:\n    name: Notes\n    port: 5000\n')).toMatchObject({ config: { name: 'Studio', port: 4700, apps: { notes: { name: 'Notes', description: '', health: '/', port: 5000 } } } });
    expect(problem('')).toBe('fine');
    expect(problem('apps:\n')).toBe('fine');
  });
  it('names the line of a mistake', () => {
    expect(problem('name: A\napps:\n  notes:\n    name: Notes\n    prot: 5000\n    port: 5000\n')).toBe('config.yaml, line 5, apps.notes.prot: Homeport does not know this setting.');
    expect(problem('apps:\n  notes:\n    name: Notes\n')).toBe('config.yaml, line 2, apps.notes.port: This is missing.');
    expect(problem('apps:\n  notes:\n    name: Notes\n    port: 80\n')).toMatch(/line 4, apps\.notes\.port: A port is/);
    expect(problem('apps:\n  My Notes:\n    name: Notes\n    port: 5000\n')).toMatch(/line 2, .*becomes its address/);
    expect(problem('port: 5000\napps:\n  a:\n    name: A\n    port: 5001\n')).toMatch(/line 5, .*Homeport itself uses port 5001/);
    expect(problem('name: A\n  port: 1\n')).toMatch(/^config\.yaml, line \d/);
    expect(problem('admin:\n  username: me\n  password: plain\n')).toMatch(/homeport password/);
  });
  it('never lets a value become a rule for nginx', () => {
    for (const bad of ['a;b', 'a b', 'a{', '"a"']) expect(problem(`hosts: [${JSON.stringify(bad)}]`)).not.toBe('fine');
    for (const bad of ['a/b', '../a', 'a;', 'A']) expect(problem(`apps:\n  ${JSON.stringify(bad)}:\n    name: A\n    port: 5000\n`)).not.toBe('fine');
  });
  it('keeps comments when a command changes a value', () => {
    fs.writeFileSync(paths.config, '# mine\nname: A # short\napps:\n  # the best one\n  notes: { name: Notes, port: 5000 }\n');
    changeConfig([[['admin', 'username'], 'me'], [['name'], 'B']]);
    const text = fs.readFileSync(paths.config, 'utf8');
    for (const kept of ['# mine', 'name: B # short', '# the best one', 'username: me']) expect(text).toContain(kept);
    expect(fs.statSync(paths.config).mode & 0o077).toBe(0);
    expect(() => changeConfig([[['port'], 1]])).toThrow('port');
    expect(fs.readFileSync(paths.config, 'utf8')).toBe(text);
  });
});
