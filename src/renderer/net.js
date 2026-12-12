'use strict';
/* Connection to the group's server. The protocol is described in src/proto.js;
 * this is its WebCrypto twin and must stay byte-for-byte compatible with it.
 * - Identity: a P-256 key pair made on first run, kept in localStorage. Your id is
 *   derived from the public key, so the host approves a key, not a name.
 * - The server's key is pinned on first connect (like SSH); if it changes later we
 *   stop and ask instead of connecting.
 * - Incoming frames are decrypted and handled strictly in order (one promise chain),
 *   which call signaling depends on.
 */

const PROTO = 'choopa-v2';
const CHUNK = 256 * 1024; // must match proto.js
const P256 = { name: 'ECDH', namedCurve: 'P-256' };
const subtle = crypto.subtle;

function cat(...parts) {
  const arrs = parts.map((p) => (typeof p === 'string' ? enc.encode(p) : new Uint8Array(p)));
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}
const sha256 = async (...parts) => new Uint8Array(await subtle.digest('SHA-256', cat(...parts)));
function ivFor(seq) {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, BigInt(seq));
  return iv;
}
const randHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
async function ecdh(priv, pubRaw) {
  const pub = await subtle.importKey('raw', pubRaw, P256, false, []);
  return new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- identity
const Me = { priv: null, pubRaw: null, pub: '', id: '' };
async function loadIdentity() {
  let saved = store.get('identity', null);
  if (!saved) {
    const kp = await subtle.generateKey(P256, true, ['deriveBits']);
    saved = { priv: await subtle.exportKey('jwk', kp.privateKey), pub: b64(await subtle.exportKey('raw', kp.publicKey)) };
    store.set('identity', saved);
  }
  Me.priv = await subtle.importKey('jwk', saved.priv, P256, false, ['deriveBits']);
  Me.pubRaw = unb64(saved.pub);
  Me.pub = saved.pub;
  Me.id = hex(await sha256(Me.pubRaw)).slice(0, 16);
}

// ---------------------------------------------------------------- frames
async function sealFrame(key, seq, obj, bin) {
  const json = enc.encode(JSON.stringify(obj));
  const extra = bin ? new Uint8Array(bin) : null;
  const pt = new Uint8Array(4 + json.length + (extra ? extra.length : 0));
  new DataView(pt.buffer).setUint32(0, json.length);
  pt.set(json, 4);
  if (extra) pt.set(extra, 4 + json.length);
  return subtle.encrypt({ name: 'AES-GCM', iv: ivFor(seq) }, key, pt);
}
async function openFrame(key, seq, buf) {
  const pt = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: ivFor(seq) }, key, buf));
  const n = new DataView(pt.buffer).getUint32(0);
  return { msg: JSON.parse(dec.decode(pt.subarray(4, 4 + n))), bin: pt.subarray(4 + n) };
}

// Where to connect: the host connects to its own server on this PC
function serverUrl() {
  if (store.get('hosting', false)) return `ws://127.0.0.1:${store.get('hostPort', S.config.port || DEFAULT_PORT)}`;
  const a = (store.get('server', '') || S.config.server || '').trim();
  return a ? parseAddress(a, S.config.port || DEFAULT_PORT) : null;
}

// ---------------------------------------------------------------- connection
const RETRY = [1, 2, 4, 8, 15, 30];
const Net = {
  ws: null,
  status: 'offline', // offline | connecting | pending | online | blocked | removed | replaced | busy | keychanged | noserver | hostfail
  detail: null,
  url: null,
  secure: false,
  retries: 0,
  retryTimer: null,
  newKey: null,

  setStatus(status, detail = null) {
    if (status !== this.status) logLine(`connection: ${status}${detail ? ' (' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) + ')' : ''}`);
    this.status = status;
    this.detail = detail;
    onNetStatus();
  },

  connect() {
    clearTimeout(this.retryTimer);
    this.drop();
    const url = serverUrl();
    if (!url) return this.setStatus('noserver');
    this.url = url;
    this.setStatus('connecting');
    let ws;
    try { ws = new WebSocket(url); } catch { return this.retry(); }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.secure = false;
    let phase = 'hello', eph, ephRaw, th, keys, chain = Promise.resolve();
    const timeout = setTimeout(() => { if (phase !== 'secure') ws.close(); }, 12000);

    const step = async (data) => {
      if (phase === 'secure') {
        const { msg, bin } = await openFrame(this.kRecv, this.recvSeq++, data);
        return onNet(msg, bin);
      }
      if (typeof data !== 'string') throw new Error('unexpected binary frame');
      const m = JSON.parse(data);
      if (phase === 'hello' && m.t === 'challenge') {
        const pins = store.get('pins', {});
        if (pins[url] && pins[url] !== m.pub) {
          this.newKey = m.pub;
          phase = 'keychanged';
          ws.close();
          return;
        }
        const sPub = unb64(m.pub), sEph = unb64(m.eph);
        this.serverPub = m.pub;
        th = await sha256(PROTO, Me.pubRaw, ephRaw, sPub, sEph, unb64(m.nonce));
        const ikm = cat(await ecdh(Me.priv, sPub), await ecdh(eph.privateKey, sEph));
        const base = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
        const okm = new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: th, info: enc.encode('choopa-v2 keys') }, base, 96 * 8));
        keys = {
          send: await subtle.importKey('raw', okm.slice(0, 32), 'AES-GCM', false, ['encrypt']),
          recv: await subtle.importKey('raw', okm.slice(32, 64), 'AES-GCM', false, ['decrypt']),
          mac: await subtle.importKey('raw', okm.slice(64, 96), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']),
        };
        const proof = await subtle.sign('HMAC', keys.mac, cat('client', th));
        phase = 'auth';
        ws.send(JSON.stringify({ t: 'auth', proof: b64(proof) }));
      } else if (phase === 'auth' && m.t === 'ok') {
        if (!(await subtle.verify('HMAC', keys.mac, unb64(m.proof), cat('server', th)))) throw new Error('server proof failed');
        const pins = store.get('pins', {});
        if (!pins[url]) { pins[url] = this.serverPub; store.set('pins', pins); } // trust on first use
        this.kSend = keys.send; this.kRecv = keys.recv;
        this.sendSeq = 0; this.recvSeq = 0;
        this.sendChain = Promise.resolve();
        phase = 'secure';
        this.secure = true;
        clearTimeout(timeout);
        const login = { t: 'login', name: S.me.name };
        if (S.env) { login.v = S.env.version; login.os = S.env.os; } // shows up in the host's log
        if (S.avatar !== undefined) login.avatar = S.avatar;
        this.send(login);
      } else throw new Error('unexpected ' + m.t);
    };

    ws.onopen = () => {
      chain = chain.then(async () => {
        eph = await subtle.generateKey(P256, false, ['deriveBits']);
        ephRaw = new Uint8Array(await subtle.exportKey('raw', eph.publicKey));
        ws.send(JSON.stringify({ t: 'hello', v: 2, pub: Me.pub, eph: b64(ephRaw) }));
      });
    };
    ws.onmessage = (ev) => {
      chain = chain.then(() => (this.ws === ws ? step(ev.data) : null)).catch((e) => {
        console.warn('connection error', e);
        try { ws.close(); } catch {}
      });
    };
    ws.onclose = (ev) => {
      clearTimeout(timeout);
      if (this.ws !== ws) return;
      this.ws = null;
      this.secure = false;
      onNetClosed();
      if (phase === 'keychanged') return this.setStatus('keychanged');
      if (ev.code === 4005) return this.setStatus('blocked');
      if (ev.code === 4006) return this.setStatus('removed');
      if (ev.code === 4009) return this.setStatus('replaced');
      if (ev.code === 4008) { this.setStatus('busy'); this.retryTimer = setTimeout(() => this.connect(), 30000); return; }
      this.retry();
    };
  },

  retry() {
    const s = RETRY[Math.min(this.retries++, RETRY.length - 1)];
    this.setStatus('offline', s);
    this.retryTimer = setTimeout(() => this.connect(), s * 1000);
  },

  drop() {
    clearTimeout(this.retryTimer);
    if (!this.ws) return;
    const ws = this.ws;
    this.ws = null;
    this.secure = false;
    ws.onclose = null;
    try { ws.close(); } catch {}
    onNetClosed();
  },

  // Encrypted send. Frames are numbered when queued and sent in that order.
  send(obj, bin) {
    const ws = this.ws;
    if (!ws || !this.secure) return Promise.resolve(false);
    const frame = sealFrame(this.kSend, this.sendSeq++, obj, bin);
    this.sendChain = this.sendChain.then(async () => {
      const ct = await frame;
      if (ws.readyState !== 1) return false;
      ws.send(ct);
      return true;
    });
    return this.sendChain;
  },

  // Wait until the socket has room (big uploads shouldn't delay call signaling for long)
  async drain(limit = 2 * 1024 * 1024) {
    while (this.ws && this.ws.readyState === 1 && this.ws.bufferedAmount > limit) await sleep(25);
  },

  online() { return this.status === 'online'; },

  trustNewServer() {
    const pins = store.get('pins', {});
    if (this.url && this.newKey) { pins[this.url] = this.newKey; store.set('pins', pins); }
    this.newKey = null;
    this.connect();
  },
};
