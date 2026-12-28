import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';

/** Web Push: how a server reaches a browser that is closed. The message is sealed for that browser, so the service of Apple, Google or Mozilla in between cannot read it. */
export interface Address { endpoint: string; p256dh: string; auth: string }
export interface Keys { public: string; private: string }

const CURVE = 'prime256v1';
const text = (b: Buffer) => b.toString('base64url');
const bytes = (s: string) => Buffer.from(s, 'base64url');
export function newKeys(): Keys { const pair = createECDH(CURVE); const open = pair.generateKeys(); const own = pair.getPrivateKey(); return { public: text(open), private: text(Buffer.concat([Buffer.alloc(32 - own.length), own])) }; }

/** Only the services that browsers use, so that nobody can make this computer send requests to anywhere else. */
const SERVICES = [/(^|\.)push\.apple\.com$/, /^(fcm|jmt17)\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
export function addressFrom(given: unknown): Address | null {
  const { endpoint, keys } = (given ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== 'string' || endpoint.length > 2000 || typeof keys?.p256dh !== 'string' || typeof keys.auth !== 'string') return null;
  try { const url = new URL(endpoint); if (url.protocol !== 'https:' || url.port || !SERVICES.some((s) => s.test(url.hostname))) return null; } catch { return null; }
  const open = bytes(keys.p256dh);
  return open.length === 65 && open[0] === 4 && bytes(keys.auth).length === 16 ? { endpoint, p256dh: keys.p256dh, auth: keys.auth } : null;
}

/** Seals a message as RFC 8291 says. The last two are only given by the test, which uses the example from there. */
export function seal(message: Buffer, to: Pick<Address, 'p256dh' | 'auth'>, mine = createECDH(CURVE), salt = randomBytes(16)) {
  let open: Buffer;
  try { open = mine.getPublicKey(); } catch { open = mine.generateKeys(); }
  const theirs = bytes(to.p256dh);
  const derive = (from: Buffer, with_: Buffer, info: Buffer | string, length: number) => Buffer.from(hkdfSync('sha256', from, with_, info, length));
  const secret = derive(mine.computeSecret(theirs), bytes(to.auth), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, open]), 32);
  const cipher = createCipheriv('aes-128-gcm', derive(secret, salt, 'Content-Encoding: aes128gcm\0', 16), derive(secret, salt, 'Content-Encoding: nonce\0', 12));
  const size = Buffer.alloc(5); size.writeUInt32BE(4096); size[4] = open.length;
  return Buffer.concat([salt, size, open, cipher.update(Buffer.concat([message, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
}
/** Says who sends it. The service only lets the server in that the browser was told about. */
export function permit(endpoint: string, keys: Keys, now = Date.now()) {
  const open = bytes(keys.public);
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: text(open.subarray(1, 33)), y: text(open.subarray(33)), d: keys.private } });
  const part = (json: object) => text(Buffer.from(JSON.stringify(json)));
  // Whoever runs such a service can look up what sends these messages.
  const said = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'https://github.com/abdelrahman146/homeport' })}`;
  return `vapid t=${said}.${text(sign('sha256', Buffer.from(said), { key, dsaEncoding: 'ieee-p1363' }))}, k=${keys.public}`;
}
/** `gone` when the browser does not want them any more, `later` when it is worth another try. */
export async function push(to: Address, keys: Keys, message: object): Promise<'sent' | 'gone' | 'later' | 'refused'> {
  try {
    const answer = await fetch(to.endpoint, { method: 'POST', body: new Uint8Array(seal(Buffer.from(JSON.stringify(message)), to)), redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Authorization: permit(to.endpoint, keys), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '43200', Urgency: 'high' } });
    void answer.body?.cancel();
    return answer.ok ? 'sent' : answer.status === 404 || answer.status === 410 ? 'gone' : answer.status === 429 || answer.status >= 500 ? 'later' : 'refused';
  } catch { return 'later'; }
}
