import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

/** A Docker that only pretends, so that no test ever reaches the real one. It answers as Docker 29 does. */
export interface Box { id: string; name: string; image: string; project?: string; service?: string; needs?: string; file?: string; state: 'running' | 'exited' | 'paused' | 'created' | 'restarting'; code: number; since: number; port?: [here: number, inside: number, ip?: string]; cpu: number; memory: number; volumes?: string[]; network?: string; size: number; tty?: boolean; shell?: boolean; /** Ends with this code when it is told to stop. */ ends?: number; logs: [at: number, text: string, stream?: 1 | 2][]; /** What it was made with. */ made?: Made }
export interface Pic { id: string; tags: string[]; size: number; ports?: string[]; keeps?: string[]; /** Where an old one came from. */ from?: string; /** Others are built on it. */ under?: boolean }
export interface Made { Image: string; Env: string[]; OpenStdin: boolean; ExposedPorts: Record<string, object>; HostConfig: { PortBindings: Record<string, { HostIp: string; HostPort: string }[]>; Mounts: { Type: string; Source: string; Target: string }[]; RestartPolicy: { Name: string } } }
/** What can be downloaded: its layers, and what goes wrong with it. */
export interface Afar { layers: number[]; ports?: string[]; keeps?: string[]; status?: number; error?: string }
const hash = (text: string) => Buffer.from(text.padEnd(32, '.')).toString('hex').slice(0, 64);
const M = 2 ** 20;
export const box = (name: string, more: Partial<Box> = {}): Box => ({ id: hash(name), name, image: 'web:1', state: 'running', code: 0, since: Date.now() - 3 * 3_600_000, cpu: 2, memory: 60 * M, size: 1000, shell: true, logs: [], ...more });
export const picture = (name: string, tags: string[], size: number, more: Partial<Pic> = {}): Pic => ({ id: `sha256:${hash(name)}`, tags, size, ...more });
const textOf = async (req: http.IncomingMessage) => { let text = ''; for await (const part of req) text += String(part); return text; };
const nano = (at: number) => new Date(at).toISOString().replace('Z', '000000Z');
const ago = (ms: number) => { const m = Math.floor(ms / 60_000); return m < 1 ? 'Less than a second' : m < 60 ? `${m} minutes` : `${Math.floor(m / 60)} hours`; };

export class FakeDocker {
  readonly dir: string; readonly cli: string;
  boxes: Box[] = []; pictures: Pic[] = []; volumes: { name: string; size: number }[] = []; networks: { id: string; name: string; labels?: Record<string, string> }[] = []; cache: { size: number; used?: boolean }[] = [];
  /** How long starting and stopping takes, and what was asked for, in order. */
  slow = 0; afar: Record<string, Afar> = {}; asked: string[] = []; problem: string | null = null; /** Says that it started, and did not. */ idle = false;
  private socket: http.Server | null = null; private readonly control: http.Server; private ticks = 1e12;
  constructor(dir: string) {
    this.dir = dir; this.cli = path.join(dir, 'docker');
    fs.mkdirSync(path.join(dir, '.docker/run'), { recursive: true });
    fs.writeFileSync(this.cli, `#!/bin/sh\nexec '${process.execPath}' '${path.join(import.meta.dirname, 'fake-docker-cli.mjs')}' '${dir}' "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'status'), 'stopped');
    this.control = http.createServer((req, res) => void this.move(req.url!.slice(1)).then(() => res.end('ok'), (e: Error) => { res.statusCode = 500; res.end(e.message); })).listen(path.join(dir, 'control.sock'));
  }
  private get file() { return path.join(this.dir, '.docker/run/docker.sock'); }
  private async move(what: string) {
    this.asked.push(`desktop ${what}`);
    if (this.problem) throw new Error(this.problem);
    if (this.idle) return;
    if (what !== 'start') await this.sleep();
    if (what !== 'stop') { await new Promise((r) => setTimeout(r, this.slow)); await this.wake(); }
  }
  async wake() { this.keep(); this.socket = http.createServer((req, res) => void this.answer(req, res)); await new Promise<void>((r) => this.socket!.listen(this.file, r)); fs.writeFileSync(path.join(this.dir, 'status'), 'running'); }
  async sleep() { const s = this.socket; if (!s) return; await new Promise((r) => setTimeout(r, this.slow)); for (const b of this.boxes) if (b.state === 'running') Object.assign(b, { state: 'exited', code: 0, since: Date.now() }); this.socket = null; s.closeAllConnections(); await new Promise((r) => s.close(r)); fs.writeFileSync(path.join(this.dir, 'status'), 'stopped'); }
  async quit() { await this.sleep(); this.control.closeAllConnections(); this.control.close(); }
  /** What Docker Desktop says about itself, and how long it takes to say so. */
  says(status: string, after = 0) { fs.writeFileSync(path.join(this.dir, 'status'), status); fs.writeFileSync(path.join(this.dir, 'think'), String(after)); }
  keep() { fs.writeFileSync(path.join(this.dir, 'names'), JSON.stringify(Object.fromEntries(this.boxes.map((b) => [b.id, { name: b.name, shell: b.shell }])))); }

  /** Sends what a real one says while it downloads: a line for each step of each layer. */
  private async pull(name: string, req: http.IncomingMessage, res: http.ServerResponse) {
    const it = this.afar[name]; let gone = false; res.once('close', () => { gone = !res.writableEnded; });
    const line = async (json: object, wait = this.slow / 10) => { res.write(`${JSON.stringify(json)}\r\n`); if (wait) await new Promise((r) => setTimeout(r, wait)); };
    res.setHeader('Content-Type', 'application/json');
    if (!it || it.status) { res.statusCode = it?.status ?? 404; res.end(JSON.stringify({ message: it?.error ?? `pull access denied for ${name.split(':')[0]}, repository does not exist or may require 'docker login'` })); return; }
    await line({ status: `Pulling from ${name}`, id: name.split(':').at(-1) });
    const id = (i: number) => `layer${i}`;
    await line({ status: 'Already exists', progressDetail: {}, id: 'old' });
    for (const [i] of it.layers.entries()) await line({ status: 'Pulling fs layer', progressDetail: {}, id: id(i) }, 0);
    for (const [i, total] of it.layers.entries()) { for (let n = 1; n <= 8 && !gone; n++) await line({ status: 'Downloading', progressDetail: { current: Math.round((total * n) / 8), total }, id: id(i) }); if (i === 0 && it.error) { await line({ errorDetail: { message: it.error }, error: it.error }); res.end(); return; } await line({ status: 'Download complete', progressDetail: { hidecounts: true }, id: id(i) }, 0); }
    for (const [i, total] of it.layers.entries()) { if (gone) { this.asked.push(`${name} was given up`); return; } await line({ status: 'Extracting', progressDetail: { current: total, total }, id: id(i) }, this.slow / 2); await line({ status: 'Pull complete', progressDetail: {}, id: id(i) }, 0); }
    for (const p of this.pictures) if (p.tags.includes(name)) { p.tags = p.tags.filter((t) => t !== name); p.from = name.split(':')[0]; }
    this.pictures.push(picture(`${name} ${this.asked.length}`, [name], it.layers.reduce((n, l) => n + l, 0) * 3, { ports: it.ports, keeps: it.keeps }));
    await line({ status: `Status: Downloaded newer image for ${name}` }, 0); res.end();
  }
  private listed(b: Box) {
    const status = { running: `Up ${ago(Date.now() - b.since)}`, paused: `Up ${ago(Date.now() - b.since)} (Paused)`, exited: `Exited (${b.code}) ${ago(Date.now() - b.since)} ago`, created: 'Created', restarting: `Restarting (${b.code}) 2 seconds ago` }[b.state];
    const label = (name: string, value: string | undefined) => (value === undefined ? {} : { [`com.docker.compose.${name}`]: value });
    return { Id: b.id, Names: [`/${b.name}`], Image: b.image, ImageID: this.pictures.find((p) => p.tags.includes(b.image))?.id ?? `sha256:${hash(b.image)}`, State: b.state, Status: status, SizeRw: b.size, Labels: { ...label('project', b.project), ...label('service', b.service), ...label('depends_on', b.needs), ...label('project.config_files', b.file) }, Ports: b.port && b.state === 'running' ? [b.port[2] ?? '0.0.0.0', '::'].slice(0, b.port[2] ? 1 : 2).map((IP) => ({ IP, PrivatePort: b.port![1], PublicPort: b.port![0], Type: 'tcp' })) : null, Mounts: b.volumes?.map((Name) => ({ Type: 'volume', Name })) ?? null, NetworkSettings: { Networks: { [b.network ?? 'bridge']: { NetworkID: b.state === 'running' ? hash(b.network ?? 'bridge') : '' } } } };
  }
  private async answer(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url!, 'http://docker'); const at = url.pathname.replace(/^\/v[\d.]+/, ''); const { method } = req; const q = url.searchParams;
    if (method !== 'GET') this.asked.push(`${method} ${at}`);
    const say = (json: unknown, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(json)); };
    const no = (status: number, message: string) => say({ message }, status);
    const done = () => { res.statusCode = 204; res.end(); };
    const users = (id: string) => this.boxes.filter((b) => this.listed(b).ImageID === id);
    if (at === '/version') return say({ Version: '29.8.2', ApiVersion: '1.56', MinAPIVersion: '1.40' });
    if (at === '/containers/json') return say(this.boxes.map((b) => this.listed(b)));
    if (at === '/networks') return say([{ Id: hash('bridge'), Name: 'bridge', Labels: {} }, { Id: hash('host'), Name: 'host', Labels: {} }, { Id: hash('none'), Name: 'none', Labels: {} }, ...this.networks.map((n) => ({ Id: n.id, Name: n.name, Labels: n.labels ?? {} }))]);
    if (at === '/images/json') return say(this.pictures.filter((p) => !q.has('filters') || !p.tags.length).map((p) => ({ Id: p.id, RepoTags: p.tags.length ? p.tags : null, RepoDigests: p.from ? [`${p.from}@sha256:${hash('digest')}`] : null, Size: p.size, SharedSize: -1, Containers: -1 })));
    if (at === '/images/create') return this.pull(`${q.get('fromImage')}${q.get('tag')!.startsWith('sha256:') ? '@' : ':'}${q.get('tag')}`, req, res);
    if (at === '/volumes') return say({ Volumes: this.volumes.length ? this.volumes.map((v) => ({ Name: v.name, Driver: 'local' })) : null, Warnings: null });
    if (at === '/containers/create') {
      const made = JSON.parse(await textOf(req)) as Made; const called = q.get('name')!; const old = this.boxes.find((b) => b.name === called);
      const p = this.pictures.find((x) => x.id === made.Image || x.tags.includes(made.Image));
      if (!p) return no(404, `No such image: ${made.Image}`);
      if (old) return no(409, `Conflict. The container name "/${called}" is already in use by container "${old.id}". You have to remove (or rename) that container to be able to reuse that name.`);
      for (const m of made.HostConfig.Mounts) if (m.Type === 'bind' && !fs.existsSync(m.Source)) return no(400, `invalid mount config for type "bind": bind source path does not exist: ${m.Source}`);
      const volumes = made.HostConfig.Mounts.filter((m) => m.Type === 'volume').map((m) => m.Source);
      for (const v of volumes) if (!this.volumes.some((x) => x.name === v)) this.volumes.push({ name: v, size: 0 });
      const [[inside, here] = []] = Object.entries(made.HostConfig.PortBindings).map(([k, v]) => [parseInt(k, 10), v[0]!] as const);
      const b = box(called, { image: made.Image, state: 'created', volumes, size: 0, made, logs: [[Date.now(), `${called} is ready`]], ...(here && { port: [Number(here.HostPort), inside!, here.HostIp || undefined] }) });
      this.boxes.push(b); this.keep();
      return say({ Id: b.id, Warnings: [] }, 201);
    }
    if (at === '/system/df') return say({ LayersSize: 0, Images: this.pictures.map((p) => ({ Id: p.id, RepoTags: p.tags.length ? p.tags : null, RepoDigests: null, Size: p.size, SharedSize: 0, Containers: users(p.id).length })), Containers: this.boxes.map((b) => ({ Id: b.id, SizeRw: b.size })), Volumes: this.volumes.map((v) => ({ Name: v.name, UsageData: { Size: v.size, RefCount: this.boxes.filter((b) => b.volumes?.includes(v.name)).length } })), BuildCache: this.cache.map((c, i) => ({ ID: `c${i}`, Description: 'RUN npm ci', Size: c.size, InUse: !!c.used, Shared: false })) });
    if (at === '/build/prune') { const SpaceReclaimed = this.cache.reduce((n, c) => n + (c.used ? 0 : c.size), 0); this.cache = this.cache.filter((c) => c.used); return say({ SpaceReclaimed }); }
    const [, kind, name_ = '', what] = /^\/(containers|images|volumes|networks)\/(.+?)(?:\/(json|stats|logs|start|stop|restart|unpause))?$/.exec(at) ?? [];
    const name = decodeURIComponent(name_);
    if (kind === 'volumes') { if (this.boxes.some((b) => b.volumes?.includes(name))) return no(409, `remove ${name}: volume is in use`); this.volumes = this.volumes.filter((v) => v.name !== name); return done(); }
    if (kind === 'networks') { this.networks = this.networks.filter((n) => n.id !== name); return done(); }
    if (kind === 'images') {
      const p = this.pictures.find((x) => x.id === name || x.tags.includes(name));
      if (!p) return no(404, `No such image: ${name}`);
      if (what === 'json') return say({ Id: p.id, RepoTags: p.tags, RepoDigests: null, Config: { ExposedPorts: p.ports && Object.fromEntries(p.ports.map((x) => [x, {}])), Volumes: p.keeps ? Object.fromEntries(p.keeps.map((x) => [x, {}])) : null } });
      if (p.under) return no(409, `conflict: unable to delete ${name} (cannot be forced) - image has dependent child images`);
      if (users(p.id).length) return no(409, `conflict: unable to delete ${name} (must be forced) - image is being used by stopped container`);
      p.tags = p.tags.filter((t) => t !== name); if (!p.tags.length) this.pictures = this.pictures.filter((x) => x !== p);
      return say([{ Deleted: p.id }]);
    }
    const b = this.boxes.find((x) => x.id === name);
    if (!b) return no(404, `No such container: ${name}`);
    const wait = () => new Promise((r) => setTimeout(r, this.slow));
    if (method === 'DELETE') { if (b.state === 'running') return no(409, `cannot remove container "/${b.name}": container is running: stop the container before removing or force remove`); await wait(); this.boxes = this.boxes.filter((x) => x !== b); this.keep(); return done(); }
    if (what === 'json') return say({ Id: b.id, State: { ExitCode: b.code, OOMKilled: false, Error: '', StartedAt: b.state === 'created' ? '0001-01-01T00:00:00Z' : nano(b.since), FinishedAt: b.state === 'created' ? '0001-01-01T00:00:00Z' : nano(b.since) } });
    if (what === 'stats') { this.ticks += 1e9; const p = this.ticks; return say({ cpu_stats: { cpu_usage: { total_usage: Math.round((p / 8) * (b.cpu / 100)) }, system_cpu_usage: p, online_cpus: 8 }, memory_stats: { usage: b.memory + 5 * M, limit: 8 * 2 ** 30, stats: { inactive_file: 5 * M } } }); }
    if (what === 'logs') {
      const [since, until] = [Number(q.get('since') ?? 0) * 1000, Number(q.get('until') ?? Infinity) * 1000];
      const lines = b.logs.filter(([t]) => t >= Math.floor(since) && t <= until).slice(-Number(q.get('tail')));
      res.setHeader('Content-Type', b.tty ? 'application/vnd.docker.raw-stream' : 'application/vnd.docker.multiplexed-stream');
      for (const [t, text, stream = 1] of lines) { const body = Buffer.from(`${nano(t)} ${text}${b.tty ? '\r' : ''}\n`); const head = Buffer.from([stream, 0, 0, 0, 0, 0, 0, 0]); head.writeUInt32BE(body.length, 4); res.write(b.tty ? body : Buffer.concat([head, body])); }
      res.end();
      return;
    }
    await wait();
    if (what === 'start' && b.port && this.boxes.some((x) => x !== b && x.state === 'running' && x.port?.[0] === b.port![0])) return no(500, `failed to set up container networking: driver failed programming external connectivity on endpoint ${b.name}: Bind for 0.0.0.0:${b.port[0]} failed: port is already allocated`);
    if (what === 'stop') Object.assign(b, { state: 'exited', code: b.ends ?? 143, since: Date.now() }); else Object.assign(b, { state: 'running', code: 0, since: Date.now() });
    done();
  }
}
