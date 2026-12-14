// Minimal STUN server (RFC 5389 Binding only): tells a client the public
// address and port its UDP packet came from, so WebRTC can find a direct path
// through home routers. Runs on the host next to the main server (same port
// number, UDP), so calls don't rely on any outside service.
const dgram = require('dgram');
const net = require('net');

const COOKIE = 0x2112a442;
const BINDING_REQUEST = 0x0001, BINDING_SUCCESS = 0x0101;
const XOR_MAPPED_ADDRESS = 0x0020;

// Answer for one request, or null if it isn't a valid Binding request
function response(msg, address, port) {
  if (msg.length < 20 || msg.length > 1024) return null;
  if (msg.readUInt16BE(0) !== BINDING_REQUEST || msg.readUInt32BE(4) !== COOKIE) return null;
  if (msg.readUInt16BE(2) !== msg.length - 20 || (msg.length - 20) % 4) return null;
  const txid = msg.subarray(8, 20);
  const v4 = net.isIPv4(address) ? address : (address.startsWith('::ffff:') && net.isIPv4(address.slice(7)) ? address.slice(7) : null);
  let value;
  if (v4) {
    value = Buffer.alloc(8);
    value[1] = 0x01;
    value.writeUInt16BE(port ^ (COOKIE >>> 16), 2);
    const ip = Buffer.from(v4.split('.').map(Number));
    const key = Buffer.alloc(4); key.writeUInt32BE(COOKIE);
    for (let i = 0; i < 4; i++) value[4 + i] = ip[i] ^ key[i];
  } else if (net.isIPv6(address)) {
    value = Buffer.alloc(20);
    value[1] = 0x02;
    value.writeUInt16BE(port ^ (COOKIE >>> 16), 2);
    const ip = ipv6Bytes(address);
    const key = Buffer.concat([Buffer.from([0x21, 0x12, 0xa4, 0x42]), txid]);
    for (let i = 0; i < 16; i++) value[4 + i] = ip[i] ^ key[i];
  } else return null;
  const out = Buffer.alloc(20 + 4 + value.length);
  out.writeUInt16BE(BINDING_SUCCESS, 0);
  out.writeUInt16BE(4 + value.length, 2);
  out.writeUInt32BE(COOKIE, 4);
  txid.copy(out, 8);
  out.writeUInt16BE(XOR_MAPPED_ADDRESS, 20);
  out.writeUInt16BE(value.length, 22);
  value.copy(out, 24);
  return out;
}

function ipv6Bytes(a) {
  a = a.replace(/%.*$/, '');
  let [head, tail] = a.split('::');
  const part = (s) => (s ? s.split(':') : []);
  let groups = part(head), rest = tail === undefined ? [] : part(tail);
  const last = (rest.length ? rest : groups)[(rest.length ? rest : groups).length - 1] || '';
  const extra = [];
  if (net.isIPv4(last)) { // ::ffff:1.2.3.4 style
    (rest.length ? rest : groups).pop();
    const b = last.split('.').map(Number);
    extra.push(((b[0] << 8) | b[1]).toString(16), ((b[2] << 8) | b[3]).toString(16));
  }
  if (rest.length) rest = rest.concat(extra); else groups = groups.concat(extra);
  const fill = tail === undefined ? [] : Array(8 - groups.length - rest.length).fill('0');
  const all = [...groups, ...fill, ...rest];
  const buf = Buffer.alloc(16);
  all.forEach((g, i) => buf.writeUInt16BE(parseInt(g, 16) || 0, i * 2));
  return buf;
}

// Listens on UDP `port` (IPv4 and IPv6). Never throws: if the port can't be
// opened, calls just fall back to direct LAN paths and onError says why.
// onRequest gets each valid request's transaction id (the connection test counts them).
function startStun(port, onError = () => {}, onRequest = () => {}) {
  const open = (type) => new Promise((resolve) => {
    const sock = dgram.createSocket({ type, reuseAddr: false });
    sock.on('message', (msg, rinfo) => {
      const out = response(msg, rinfo.address, rinfo.port);
      if (!out) return;
      onRequest(msg.subarray(8, 20));
      sock.send(out, rinfo.port, rinfo.address);
    });
    sock.once('error', (e) => { try { sock.close(); } catch {} resolve({ error: e }); });
    sock.bind(port, type === 'udp6' ? '::' : '0.0.0.0', () => resolve({ sock }));
  });
  return (async () => {
    let r = await open('udp6'); // dual-stack on Linux and Windows
    if (r.error) r = await open('udp4');
    if (r.error) { onError(r.error); return { close() {} }; }
    // Errors after start (e.g. ICMP unreachable on send) mustn't crash the app
    r.sock.on('error', () => {});
    return { close: () => { try { r.sock.close(); } catch {} } };
  })();
}

module.exports = { startStun, response };
