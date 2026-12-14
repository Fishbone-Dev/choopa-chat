// Minimal Node client for the server tests: does the v2 handshake and
// sends/receives encrypted frames. Mirrors src/renderer/net.js.
const crypto = require('crypto');
const WebSocket = require('ws');
const P = require('../src/proto');

function identity() {
  const e = crypto.createECDH('prime256v1');
  e.generateKeys();
  return { ecdh: e, pub: e.getPublicKey(), b64: e.getPublicKey().toString('base64'), id: P.idOf(e.getPublicKey()) };
}

// Resolves once logged in (or when the server closes the connection)
function connect(port, me, name, { badProof = false, avatar, v, host = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${host}:${port}`);
    const c = { ws, msgs: [], me, sendSeq: 0, recvSeq: 0, closed: null, keys: null };
    c.send = (obj, bin) => c.ws.send(P.seal(c.keys.c2s, c.sendSeq++, obj, bin));
    c.wait = async (t, pred = () => true, ms = 2000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const m = c.msgs.find((x) => x.t === t && !x._seen && pred(x));
        if (m) { m._seen = true; return m; }
        await new Promise((r) => setTimeout(r, 15));
      }
      return null;
    };
    c.has = (t, pred = () => true) => c.msgs.some((x) => x.t === t && pred(x));
    const eph = crypto.createECDH('prime256v1'); eph.generateKeys();
    let th, keys;
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', v: 2, pub: me.b64, eph: eph.getPublicKey().toString('base64') })));
    ws.on('message', (raw, isBin) => {
      if (!isBin) {
        const m = JSON.parse(raw);
        if (m.t === 'challenge') {
          const sPub = Buffer.from(m.pub, 'base64'), sEph = Buffer.from(m.eph, 'base64');
          c.serverPub = sPub;
          th = P.transcript(me.pub, eph.getPublicKey(), sPub, sEph, Buffer.from(m.nonce, 'base64'));
          keys = P.sessionKeys(me.ecdh.computeSecret(sPub), eph.computeSecret(sEph), th);
          ws.send(JSON.stringify({ t: 'auth', proof: (badProof ? Buffer.alloc(32) : P.proof(keys.mac, 'client', th)).toString('base64') }));
        } else if (m.t === 'ok') {
          if (!P.proof(keys.mac, 'server', th).equals(Buffer.from(m.proof, 'base64'))) return reject(new Error('bad server proof'));
          c.keys = keys;
          c.send({ t: 'login', name, ...(avatar ? { avatar } : {}), ...(v ? { v } : {}) });
          resolve(c);
        }
        return;
      }
      const { msg, bin } = P.open(keys.s2c, c.recvSeq++, raw);
      if (bin.length) msg._bin = bin;
      c.msgs.push(msg);
    });
    ws.on('close', (code) => { c.closed = code; resolve(c); });
    ws.on('error', reject);
  });
}

module.exports = { identity, connect };
