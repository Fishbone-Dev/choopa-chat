// Connection test: sends small STUN Binding requests over UDP to the host's port (the same
// kind of traffic calls use) and times the answers. The host's server counts how many
// arrived, so loss can be told apart in each direction.
// Transaction id: 6 bytes test nonce, 4 bytes sequence number, 2 random bytes.
const dgram = require('dgram');
const dns = require('dns');
const crypto = require('crypto');

const COOKIE = 0x2112a442;

async function probe({ host, port, nonce, n = 200, gap = 50, wait = 1500 }) {
  const tag = Buffer.from(nonce, 'hex');
  if (tag.length !== 6) throw new Error('bad nonce');
  const { address, family } = await dns.promises.lookup(host);
  const sock = dgram.createSocket(family === 6 ? 'udp6' : 'udp4');
  const sentAt = new Array(n).fill(0), rtt = new Array(n).fill(null);
  sock.on('message', (msg) => {
    if (msg.length < 20 || msg.readUInt16BE(0) !== 0x0101 || msg.readUInt32BE(4) !== COOKIE || !msg.subarray(8, 14).equals(tag)) return;
    const i = msg.readUInt32BE(14);
    if (i < n && sentAt[i] && rtt[i] === null) rtt[i] = Number(process.hrtime.bigint() / 1000n) / 1000 - sentAt[i];
  });
  sock.on('error', () => {}); // e.g. ICMP unreachable: those just count as lost
  await new Promise((r) => sock.bind(0, r));
  for (let i = 0; i < n; i++) {
    const req = Buffer.alloc(20);
    req.writeUInt16BE(0x0001, 0);
    req.writeUInt32BE(COOKIE, 4);
    tag.copy(req, 8);
    req.writeUInt32BE(i, 14);
    crypto.randomBytes(2).copy(req, 18);
    sentAt[i] = Number(process.hrtime.bigint() / 1000n) / 1000;
    sock.send(req, port, address);
    await new Promise((r) => setTimeout(r, gap));
  }
  await new Promise((r) => setTimeout(r, wait));
  sock.close();
  const got = rtt.filter((x) => x !== null);
  // Jitter: how much the time changes from one packet to the next, on average
  let jit = 0, pairs = 0;
  for (let i = 1; i < n; i++) if (rtt[i] !== null && rtt[i - 1] !== null) { jit += Math.abs(rtt[i] - rtt[i - 1]); pairs++; }
  const r = (x) => Math.round(x);
  return {
    sent: n,
    got: got.length,
    min: got.length ? r(Math.min(...got)) : null,
    avg: got.length ? r(got.reduce((a, b) => a + b, 0) / got.length) : null,
    max: got.length ? r(Math.max(...got)) : null,
    jitter: pairs ? r(jit / pairs) : null,
  };
}

module.exports = { probe };
