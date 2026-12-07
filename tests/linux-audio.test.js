// Linux system-audio routing (PipeWire/PulseAudio). Temporarily changes your
// default audio output for a moment and puts it back.
const { execFileSync } = require('child_process');
const la = require('../src/linux-audio');

let failed = 0;
const check = (name, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? '  ✓' : '  ✗'} ${name}${d ? `  (${d})` : ''}`); };
const pactl = (...a) => execFileSync('pactl', a, { encoding: 'utf8' }).trim();

if (process.platform !== 'linux') { console.log('skipped (not Linux)'); process.exit(0); }
try { pactl('info'); } catch { console.log('skipped (no pactl)'); process.exit(0); }

const before = pactl('get-default-sink');
const r = la.setup();
check('Virtual devices created', r.ok, r.error || r.realOutputLabel);
check('Real output identified', !!r.realOutputLabel);
// PipeWire applies the new default asynchronously
const waitFor = (fn, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; execFileSync('sleep', ['0.1']); } return false; };
check('Activate makes the share sink the default', la.activate().ok && waitFor(() => pactl('get-default-sink') === 'choopa_share'));
check('Capture source exists', pactl('list', 'short', 'sources').includes('choopa_share_src'));
la.teardown();
check('Default output restored', waitFor(() => pactl('get-default-sink') === before), before);
check('No modules left behind', !pactl('list', 'short', 'modules').includes('choopa_share'));
console.log(`\n${failed ? failed + ' failed' : 'all passed'}`);
process.exit(failed ? 1 : 0);
