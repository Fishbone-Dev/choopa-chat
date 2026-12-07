// Linux (PipeWire / PulseAudio) system-audio capture for screen sharing.
//
// Capturing everything you hear would also capture the other people in the call,
// so they'd hear themselves echoed back. Instead, while sharing, a virtual sink
// ("Choopa Share") becomes the default output. Other apps (games, videos, music)
// play into it, and a loopback forwards it to the real speakers so you still hear
// them. Choopa Chat plays the call itself straight to the real speakers
// (setSinkId), skipping the virtual sink, and only the virtual sink is captured.
// Everything is undone when sharing stops or the app quits.
const { execFileSync } = require('child_process');

const SINK = 'choopa_share';
const SRC = 'choopa_share_src';
let state = null; // { origDefault, origDescription, modules: [] }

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
    modules.push(pactl('load-module', 'module-loopback', `source=${SINK}.monitor`, `sink=${origDefault}`,
      'latency_msec=30', 'source_dont_move=true', 'sink_dont_move=true'));
    // Chromium hides monitor sources, so expose it as a regular input
    modules.push(pactl('load-module', 'module-remap-source', `master=${SINK}.monitor`, `source_name=${SRC}`,
      'source_properties=device.description=Choopa-Share-Audio'));
    return { ok: true, realOutputLabel: origDescription, captureLabel: 'Choopa-Share-Audio' };
  } catch (e) {
    teardown();
    return { ok: false, error: String(e.message || e) };
  }
}

// Step 2: after the call audio is pinned to the real speakers, redirect everything else.
function activate() {
  if (!state) return { ok: false };
  try { pactl('set-default-sink', SINK); return { ok: true }; }
  catch (e) { return { ok: false, error: String(e.message || e) }; }
}

function teardown() {
  if (!state) return;
  const { origDefault, modules } = state;
  state = null;
  try { pactl('set-default-sink', origDefault); } catch {}
  for (const id of modules.reverse()) { try { pactl('unload-module', id); } catch {} }
}

module.exports = { setup, activate, teardown, cleanupStale };
