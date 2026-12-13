// Choopa Chat wire protocol v2, Node side. The renderer has a WebCrypto twin in
// src/renderer/net.js; the two must stay byte-for-byte compatible.
//
// Every install has a long-term P-256 key pair; a person's id is the first 16 hex
// digits of SHA-256(raw public key). A connection does:
//   C→S  {t:'hello', v:2, pub, eph}          (static + ephemeral public keys, base64 raw)
//   S→C  {t:'challenge', pub, eph, nonce}
//   both: th  = SHA-256("choopa-v2" | cPub | cEph | sPub | sEph | nonce)
//         okm = HKDF-SHA256(ECDH(static,static) | ECDH(eph,eph), salt=th, info="choopa-v2 keys", 96)
//         → c2s key, s2c key, mac key
//   C→S  {t:'auth', proof: HMAC(mac, "client"|th)}
//   S→C  {t:'ok',   proof: HMAC(mac, "server"|th)}
// After that every frame is binary: AES-256-GCM(dir key, iv = 4 zero bytes + u64 counter,
// u32 jsonLength | json | optional raw bytes). A dropped, replayed or reordered frame
// fails to decrypt and the connection is closed.
const crypto = require('crypto');

const PROTO = 'choopa-v2';
const CHUNK = 256 * 1024; // plaintext bytes per file chunk (each encrypted chunk is +16)

const sha256 = (...parts) => crypto.createHash('sha256').update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();
const idOf = (pubRaw) => sha256(pubRaw).toString('hex').slice(0, 16);
// Short number both sides show while the host approves someone. A man-in-the-middle
// would have to swap a key, which changes the code on one side.
function codeOf(clientPub, serverPub) {
  const n = sha256('choopa-code', clientPub, serverPub).readUInt32BE(0) % 100000000;
  const s = String(n).padStart(8, '0');
  return s.slice(0, 4) + ' ' + s.slice(4);
}
const transcript = (cPub, cEph, sPub, sEph, nonce) => sha256(PROTO, cPub, cEph, sPub, sEph, nonce);
function sessionKeys(ss, ee, th) {
  const okm = Buffer.from(crypto.hkdfSync('sha256', Buffer.concat([ss, ee]), th, Buffer.from('choopa-v2 keys'), 96));
  return { c2s: okm.subarray(0, 32), s2c: okm.subarray(32, 64), mac: okm.subarray(64, 96) };
}
const proof = (mac, who, th) => crypto.createHmac('sha256', mac).update(who).update(th).digest();

function ivFor(seq) {
  const iv = Buffer.alloc(12);
  iv.writeBigUInt64BE(BigInt(seq), 4);
  return iv;
}
function seal(key, seq, obj, bin) {
  const json = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(json.length);
  const c = crypto.createCipheriv('aes-256-gcm', key, ivFor(seq));
  const parts = [c.update(head), c.update(json)];
  if (bin && bin.length) parts.push(c.update(bin));
  parts.push(c.final(), c.getAuthTag());
  return Buffer.concat(parts);
}
function open(key, seq, buf) {
  if (buf.length < 20) throw new Error('short frame');
  const d = crypto.createDecipheriv('aes-256-gcm', key, ivFor(seq));
  d.setAuthTag(buf.subarray(buf.length - 16));
  const pt = Buffer.concat([d.update(buf.subarray(0, buf.length - 16)), d.final()]);
  const n = pt.readUInt32BE(0);
  if (4 + n > pt.length) throw new Error('bad frame');
  return { msg: JSON.parse(pt.subarray(4, 4 + n).toString()), bin: pt.subarray(4 + n) };
}

// Raw uncompressed P-256 point: 65 bytes starting with 0x04
function rawKey(b64) {
  if (typeof b64 !== 'string' || b64.length > 200) return null;
  const b = Buffer.from(b64, 'base64');
  return b.length === 65 && b[0] === 4 ? b : null;
}

// What the server signs when it offers an app update (checked by the app before installing)
const updateManifest = (u) => u.platform === 'code'
  ? `choopa-code-v1|${u.electron}|${u.version}|${u.size}|${u.sha256}`
  : `choopa-update-v1|${u.platform}|${u.version}|${u.size}|${u.sha256}`;

module.exports = { PROTO, CHUNK, updateManifest, sha256, idOf, codeOf, transcript, sessionKeys, proof, seal, open, rawKey };
