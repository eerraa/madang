import {createHash,generateKeyPairSync,randomBytes,sign} from 'node:crypto';
const b64u = b => Buffer.from(b).toString('base64url');
// Minimal CBOR for attestation objects and COSE keys.
function cbor(v) {
  const head = (major, n) => n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n])
    : Buffer.from([major << 5 | 25, n >> 8, n & 255]);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  const entries = v instanceof Map ? [...v] : Object.entries(v);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

export function softwarePasskey(origin) {
  const rpId = new URL(origin).hostname;
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const id = randomBytes(16);
  let counter = 0;
  const rpHash = createHash('sha256').update(rpId).digest();
  const data = (type, challenge, o = origin) => Buffer.from(JSON.stringify({ type, challenge, origin: o, crossOrigin: false }));
  const flags = (n, at) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return Buffer.concat([rpHash, Buffer.from([at ? 0x45 : 0x05]), b]); };
  return {
    id: b64u(id),
    register(options, o) {
      const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
      const len = Buffer.from([id.length >> 8, id.length & 255]);
      const authData = Buffer.concat([flags(counter, true), Buffer.alloc(16), len, id, cose]);
      return { id: b64u(id), rawId: b64u(id), type: 'public-key', clientExtensionResults: {},
        response: { clientDataJSON: b64u(data('webauthn.create', options.challenge, o)),
          attestationObject: b64u(cbor({ fmt: 'none', attStmt: {}, authData })), transports: ['internal'] } };
    },
    login(options, { o, bump = 1 } = {}) {
      counter += bump;
      const authData = flags(counter, false);
      const client = data('webauthn.get', options.challenge, o);
      const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(client).digest()]), privateKey);
      return { id: b64u(id), rawId: b64u(id), type: 'public-key', clientExtensionResults: {},
        response: { clientDataJSON: b64u(client), authenticatorData: b64u(authData), signature: b64u(signature) } };
    },
  };
}
