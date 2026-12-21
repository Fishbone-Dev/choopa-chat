// Linux (PipeWire) sound for screen sharing.
//
// While sharing, a virtual sink ("Choopa-Share") is what gets captured. Sounds aren't
// moved into it: each sound that should be shared gets an extra link into it, on top
// of the one to wherever it already plays. You keep hearing everything as before and
// nothing about your setup changes. What gets linked:
// - one app (picked in the share dialog): its sounds, including ones it starts later;
// - everything: every app's sounds except this app's own (the call).
// Moving sounds there instead (pactl move-sink-input, up to 2.7.3) made WirePlumber
// remember the share sink as that app's output for good: Firefox then went into every
// later share, whatever was picked. Links aren't remembered, and they go away with the
// share sink when sharing stops or the app quits.
const fs = require('fs');
const path = require('path');
const { execFileSync, execFile, spawn } = require('child_process');

// Not "choopa_share": WirePlumber still sends apps that 2.7.3 and older moved there
// to a sink of that name, so it's never made again. Tests use their own names, so a
// test run doesn't meet a real share.
const BASE = process.env.CHOOPA_TEST ? 'choopa_share_test' : 'choopa_share';
const SINK = `${BASE}_mix`;
const SRC = `${BASE}_src`;
const OURS = 'choopa_share'; // in the name of every module this makes, old ones included
const TAG = `choopa.owner=${process.pid}`; // which running copy made a module
const CAPTURE_GAIN = 0.25; // -12 dB, see setup()
let state = null; // { modules: [], app: undefined (not yet) | null (everything) | program, watcher, busy }

function pactl(...args) {
  return execFileSync('pactl', args, { encoding: 'utf8', timeout: 5000 }).trim();
}
// Not blocking: the host's server runs in this process too
function run(cmd, args) {
  return new Promise((resolve, reject) => execFile(cmd, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 64 << 20 },
    (err, out) => (err ? reject(err) : resolve(out))));
}
const has = (cmd) => (process.env.PATH || '').split(':').some((d) => { try { fs.accessSync(path.join(d, cmd), fs.constants.X_OK); return true; } catch { return false; } });

function available() {
  if (process.platform !== 'linux') return false;
  try { pactl('info'); return true; } catch { return false; }
}

// Is this process Choopa Chat or one of its helpers (the audio service plays the call)?
function isOurs(pid) {
  for (let p = Number(pid), i = 0; p > 1 && i < 20; i++) {
    if (p === process.pid) return true;
    try { p = Number(fs.readFileSync(`/proc/${p}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ')[1]); } catch { return false; }
  }
  return false;
}

// Sounds playing now, from real apps (not filters, loopbacks or this app)
function streams(json) {
  const list = JSON.parse(json);
  return list.map((x) => ({ index: x.index, sink: x.sink, p: x.properties || {} }))
    .filter((x) => (x.p['application.process.binary'] || x.p['application.name']) && !(x.p['application.process.id'] && isOurs(x.p['application.process.id'])))
    .map((x) => ({ index: x.index, sink: x.sink, node: Number(x.p['object.id']), app: x.p['application.process.binary'] || x.p['application.name'], name: x.p['application.name'] || x.p['application.process.binary'] }));
}

// Apps making sound right now: [{ app, name }]. Asked every 1.5 s while the share
// dialog is open.
function apps() {
  if (process.platform !== 'linux') return Promise.resolve([]);
  return run('pactl', ['-f', 'json', 'list', 'sink-inputs']).then((out) => {
    const seen = new Map();
    for (const s of streams(out)) if (s.app && !seen.has(s.app)) seen.set(s.app, { app: s.app, name: s.name });
    return [...seen.values()];
  }).catch(() => []);
}

// Which of the share sink's two sides a sound's channel goes to
const SIDES = { FL: ['FL'], FR: ['FR'], RL: ['FL'], RR: ['FR'], SL: ['FL'], SR: ['FR'], MONO: ['FL', 'FR'], FC: ['FL', 'FR'], RC: ['FL', 'FR'] };

// Link every channel of the sounds to share into the share sink (ones already linked
// are left alone, so this can run as often as sounds come and go)
async function linkStreams(tries = 20) {
  if (!state || state.app === undefined) return;
  const want = new Set(streams(await run('pactl', ['-f', 'json', 'list', 'sink-inputs']))
    .filter((s) => state && (state.app === null || s.app === state.app) && s.node).map((s) => s.node));
  if (!want.size || !state) return;
  const objs = JSON.parse(await run('pw-dump', []));
  const sink = objs.find((o) => o.type === 'PipeWire:Interface:Node' && o.info && o.info.props['node.name'] === SINK);
  const ports = objs.filter((o) => o.type === 'PipeWire:Interface:Port' && o.info);
  const inputs = {};
  for (const p of ports) if (sink && p.info.props['node.id'] === sink.id && p.info.direction === 'input') inputs[p.info.props['audio.channel']] = p.id;
  if (!inputs.FL || !inputs.FR) { // the sink is still being made
    if (tries > 0) { await new Promise((r) => setTimeout(r, 100)); return linkStreams(tries - 1); }
    return;
  }
  const linked = new Set(objs.filter((o) => o.type === 'PipeWire:Interface:Link' && o.info && o.info['input-node-id'] === sink.id)
    .map((o) => `${o.info['output-port-id']}>${o.info['input-port-id']}`));
  for (const p of ports) {
    const pp = p.info.props;
    if (!want.has(pp['node.id']) || p.info.direction !== 'output' || pp['port.monitor']) continue;
    for (const side of SIDES[pp['audio.channel']] || []) {
      if (!state || linked.has(`${p.id}>${inputs[side]}`)) continue;
      try { await run('pw-link', [String(p.id), String(inputs[side])]); } catch (e) { console.warn('share sound: link failed', String(e.message || e).split('\n')[0]); }
    }
  }
}
function relink() {
  if (!state) return Promise.resolve();
  state.busy = state.busy.then(() => linkStreams()).catch((e) => console.warn('share sound:', e.message || e));
  return state.busy;
}

// Remove modules left behind by a crash (this version's and older ones), but not
// those of another copy that's still running and sharing (a test run next to the
// real app took the sound out of a live share)
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function cleanupStale() {
  if (!available()) return;
  try {
    const mods = pactl('list', 'short', 'modules').split('\n');
    for (const line of mods) {
      if (!line.includes(OURS)) continue;
      const owner = Number((/choopa\.owner=(\d+)/.exec(line) || [])[1]);
      if (owner && owner !== process.pid && alive(owner)) continue;
      try { pactl('unload-module', line.split('\t')[0]); } catch {}
    }
  } catch {}
}

// Step 1: create the virtual devices.
function setup() {
  if (!available()) return { ok: false, error: 'pactl not available' };
  if (!has('pw-link') || !has('pw-dump')) return { ok: false, error: 'needs PipeWire (pw-link and pw-dump)' };
  teardown();
  cleanupStale();
  try {
    const modules = [];
    // Set before loading, so a failure half-way still unloads what did load
    state = { modules, app: undefined, watcher: null, busy: Promise.resolve() };
    modules.push(pactl('load-module', 'module-null-sink', `sink_name=${SINK}`,
      `sink_properties=device.description=Choopa-Share ${TAG}`));
    // Chromium hides monitor sources, so expose it as a regular input
    modules.push(pactl('load-module', 'module-remap-source', `master=${SINK}.monitor`, `source_name=${SRC}`,
      `source_properties=device.description=Choopa-Share-Audio ${TAG}`));
    // The sink's own volume reaches the capture, and WirePlumber would bring back
    // whatever it was last set to: always full
    try { pactl('set-sink-volume', SINK, '100%'); pactl('set-sink-mute', SINK, '0'); } catch {}
    // Films often peak above full scale and Chromium clips the capture hard. Capture
    // 12 dB lower; the app multiplies by 4 again, so the level is the app's own, and
    // holds down only what would still go past full scale (peak-worklet.js).
    let captureGain = 1;
    try { pactl('set-source-volume', SRC, String(CAPTURE_GAIN)); pactl('set-source-mute', SRC, '0'); captureGain = CAPTURE_GAIN; } catch {}
    return { ok: true, captureLabel: 'Choopa-Share-Audio', captureGain };
  } catch (e) {
    teardown();
    return { ok: false, error: String(e.message || e) };
  }
}

// Step 2: share one app's sounds (app = its program name) or, with no app, every
// app's but this one's. Sounds that start later follow.
async function activate(app) {
  if (!state) return { ok: false };
  try {
    state.app = app || null;
    const w = spawn('pactl', ['subscribe'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let t = null;
    w.stdout.on('data', (d) => {
      if (!/'(new|change)' on sink-input/.test(String(d))) return;
      clearTimeout(t); t = setTimeout(relink, 150);
    });
    w.on('error', () => {});
    state.watcher = w;
    await relink();
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

function teardown() {
  if (!state) return;
  const { modules, watcher } = state;
  state = null;
  if (watcher) watcher.kill();
  // (its links go with the sink)
  for (const id of modules.reverse()) { try { pactl('unload-module', id); } catch {} }
}

module.exports = { setup, activate, teardown, cleanupStale, apps, SINK, SRC };
