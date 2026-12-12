// Keeps a DuckDNS name (e.g. choopa.duckdns.org) pointing at this PC's public IP.
// Runs in the host's app; friends' apps connect to that name.
const { net } = require('electron');

const EVERY_MS = 5 * 60 * 1000;
let timer = null;
let status = { state: 'off' };
let log = () => {};
let last = '';

const subdomain = (d) => String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.duckdns\.org$/, '');

async function update(domain, token) {
  const url = `https://www.duckdns.org/update?domains=${encodeURIComponent(domain)}&token=${encodeURIComponent(token)}&verbose=true`;
  try {
    const res = await net.fetch(url);
    const lines = (await res.text()).trim().split('\n');
    status = lines[0] === 'OK'
      ? { state: 'ok', ip: lines[1] || '', at: Date.now() }
      : { state: 'error', error: 'DuckDNS said no. Check the domain and token.', at: Date.now() };
  } catch (e) {
    status = { state: 'error', error: "Couldn't reach DuckDNS: " + (e.message || e), at: Date.now() };
  }
  // Only changes, not every 5 minutes
  const now = status.state === 'ok' ? `DuckDNS: points at ${status.ip}` : `DuckDNS: ${status.error}`;
  if (now !== last) { last = now; log(now); }
}

function start({ domain, token, log: logTo }) {
  stop();
  log = logTo || (() => {});
  last = '';
  const sub = subdomain(domain);
  token = String(token || '').trim();
  if (!sub || !token) { status = { state: 'off' }; return; }
  if (!/^[a-z0-9-]+$/.test(sub) || !/^[0-9a-f-]{36}$/i.test(token)) { status = { state: 'error', error: 'That domain or token looks wrong.' }; return; }
  status = { state: 'updating' };
  update(sub, token);
  timer = setInterval(() => update(sub, token), EVERY_MS);
}
function stop() { if (timer) clearInterval(timer); timer = null; status = { state: 'off' }; }

module.exports = { start, stop, status: () => status, subdomain };
