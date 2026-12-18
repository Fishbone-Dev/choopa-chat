// Linux (PipeWire / PulseAudio) system-audio capture for screen sharing.
//
// While sharing, a virtual sink ("Choopa Share") is what gets captured, and a
// loopback forwards it to the real speakers so you still hear it. What plays into it:
// - one app (picked in the share dialog): its sounds are moved there, including
//   ones it starts later; everything else stays private;
// - everything: the virtual sink becomes the default output, and Choopa Chat plays
//   the call straight to the real speakers (setSinkId) so nobody hears themselves.
// Everything is undone when sharing stops or the app quits.
const fs = require('fs');
const { execFileSync, execFile, spawn } = require('child_process');

const SINK = 'choopa_share';
const SRC = 'choopa_share_src';
const CAPTURE_GAIN = 0.25; // -12 dB, see setup()
let state = null; // { origDefault, origDescription, modules: [], app, moved: Map(stream -> its own sink), watcher }

function pactl(...args) {
  return execFileSync('pactl', args, { encoding: 'utf8', timeout: 5000 }).trim();
}

function available() {
  if (process.platform !== 'linux') return false;
  try { pactl('info'); return true; } catch { return false; }
}

function sinkDescription(name) {
  try {
    const out = pactl('list', 'sinks');
    const blocks = out.split(/\n(?=Sink #)/);
    for (const b of blocks) {
      if (new RegExp(`^\\s*Name: ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm').test(b)) {
        const m = b.match(/^\s*Description: (.*)$/m);
        if (m) return m[1].trim();
      }
    }
  } catch {}
  return null;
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
function streams(json = pactl('-f', 'json', 'list', 'sink-inputs')) {
  const list = JSON.parse(json);
  return list.map((x) => ({ index: x.index, sink: x.sink, p: x.properties || {} }))
    .filter((x) => (x.p['application.process.binary'] || x.p['application.name']) && !(x.p['application.process.id'] && isOurs(x.p['application.process.id'])))
    .map((x) => ({ index: x.index, sink: x.sink, app: x.p['application.process.binary'] || x.p['application.name'], name: x.p['application.name'] || x.p['application.process.binary'] }));
}

// Apps making sound right now: [{ app, name }]. Asked every 1.5 s while the share
// dialog is open, so it doesn't block (the host's server runs in this process too).
function apps() {
  if (process.platform !== 'linux') return Promise.resolve([]);
  return new Promise((resolve) => execFile('pactl', ['-f', 'json', 'list', 'sink-inputs'], { encoding: 'utf8', timeout: 5000 }, (err, out) => {
    try {
      if (err) return resolve([]);
      const seen = new Map();
      for (const s of streams(out)) if (s.app && !seen.has(s.app)) seen.set(s.app, { app: s.app, name: s.name });
      resolve([...seen.values()]);
    } catch { resolve([]); }
  }));
}

// Move the picked app's sounds into the share sink
function moveApp() {
  if (!state || !state.app) return;
  try {
    for (const s of streams()) {
      if (s.app !== state.app || state.moved.has(s.index)) continue;
      try { pactl('move-sink-input', String(s.index), SINK); state.moved.set(s.index, s.sink); } catch {}
    }
  } catch {}
}

// Remove modules left behind by a crash
function cleanupStale() {
  if (!available()) return;
  try {
    const mods = pactl('list', 'short', 'modules').split('\n');
    for (const line of mods) {
      if (line.includes(SINK)) {
        const id = line.split('\t')[0];
        try { pactl('unload-module', id); } catch {}
      }
    }
  } catch {}
}

// Step 1: create the virtual devices (not yet default).
function setup() {
  if (!available()) return { ok: false, error: 'pactl not available' };
  teardown();
  cleanupStale();
  try {
    const origDefault = pactl('get-default-sink');
    const origDescription = sinkDescription(origDefault);
    const modules = [];
    // Set before loading, so a failure half-way still unloads what did load
    state = { origDefault, origDescription, modules };
    modules.push(pactl('load-module', 'module-null-sink', `sink_name=${SINK}`,
      'sink_properties=device.description=Choopa-Share'));
    // PULSE_SINK (set by the tests) names the output to use instead of the default
    modules.push(pactl('load-module', 'module-loopback', `source=${SINK}.monitor`, `sink=${process.env.PULSE_SINK || origDefault}`,
      'latency_msec=30', 'source_dont_move=true', 'sink_dont_move=true'));
    // Chromium hides monitor sources, so expose it as a regular input
    modules.push(pactl('load-module', 'module-remap-source', `master=${SINK}.monitor`, `source_name=${SRC}`,
      'source_properties=device.description=Choopa-Share-Audio'));
    // Films often peak above full scale and Chromium clips the capture hard. Capture
    // 12 dB lower; the app multiplies by 4 again, so the level is the app's own, and
    // holds down only what would still go past full scale (peak-worklet.js).
    let captureGain = 1;
    try { pactl('set-source-volume', SRC, String(CAPTURE_GAIN)); captureGain = CAPTURE_GAIN; } catch {}
    return { ok: true, realOutputLabel: origDescription, captureLabel: 'Choopa-Share-Audio', captureGain };
  } catch (e) {
    teardown();
    return { ok: false, error: String(e.message || e) };
  }
}

// Step 2: send one app's sounds (app = its program name) or, with no app, everything
// (only after the call audio is pinned to the real speakers).
function activate(app) {
  if (!state) return { ok: false };
  try {
    if (!app) { pactl('set-default-sink', SINK); return { ok: true }; }
    state.app = app;
    state.moved = new Map();
    moveApp();
    // Sounds the app starts later (next video, new tab) follow it in
    const w = spawn('pactl', ['subscribe'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let t = null;
    w.stdout.on('data', (d) => {
      if (!/'new' on sink-input/.test(String(d))) return;
      clearTimeout(t); t = setTimeout(moveApp, 100);
    });
    w.on('error', () => {});
    state.watcher = w;
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

function teardown() {
  if (!state) return;
  const { origDefault, modules, moved, watcher } = state;
  state = null;
  if (watcher) watcher.kill();
  for (const [i, sink] of moved || []) { try { pactl('move-sink-input', String(i), String(sink)); } catch {} } // back where each was playing
  try { pactl('set-default-sink', origDefault); } catch {}
  for (const id of modules.reverse()) { try { pactl('unload-module', id); } catch {} }
}

module.exports = { setup, activate, teardown, cleanupStale, apps };
