// Linux: sharing sound links the picked app's sounds (or every app's) into the share
// sink, including ones started later, and nothing else. Checked by recording the
// share: each test player plays its own tone. Nothing is moved, the default output
// stays, and WirePlumber remembers nothing. Players are started detached so they don't
// count as this app; they play into run.sh's silent test sink.
// Also: the share's sound keeps the app's own level (captured 12 dB low, made up
// exactly by peak-worklet.js, which only holds down what would go past full scale).
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync, spawn } = require('child_process');
process.env.CHOOPA_TEST = '1'; // its own share device names, not the real app's
const la = require('../src/linux-audio');

let failed = 0;
const check = (name, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? '  ✓' : '  ✗'} ${name}${d ? `  (${d})` : ''}`); };

// peak-worklet.js, run here on made-up sound (the capture's quarter level)
{
  let Peak;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/peak-worklet.js'), 'utf8'),
    { sampleRate: 48000, AudioWorkletProcessor: class {}, registerProcessor: (_n, c) => { Peak = c; } });
  const run = (sig) => {
    const p = new Peak({ processorOptions: { gain: 4 } }), out = [];
    for (let o = 0; o < sig.length; o += 128) {
      const a = Float32Array.from(sig.slice(o, o + 128)), l = new Float32Array(128), r = new Float32Array(128);
      p.process([[a, a]], [[l, r]]);
      out.push(...l);
    }
    return out;
  };
  const N = 96000, D = 96; // 2 s; the worklet holds the sound back 2 ms
  const quiet = Array.from({ length: N }, (_, i) => 0.05 * Math.sin(i * 0.031) + 0.008 * Math.sin(i * 0.4));
  const q = run(quiet);
  check('Shared sound below full scale keeps the app\'s own level exactly', q.slice(D).every((v, i) => v === Math.fround(quiet[i]) * 4));
  const loud = Array.from({ length: N }, (_, i) => (i < 6000 ? 0.4 : 0.1) * Math.sin(i * 0.05)); // 60% past full scale, then normal
  const l = run(loud), top = Math.max(...l.map(Math.abs));
  check('…sound past full scale is held under it, not clipped', top <= Math.fround(0.97) && top > 0.9, top.toFixed(3));
  check('…and the level is back to the app\'s own a moment later', l.slice(78000 + D).every((v, i) => v === Math.fround(loud[78000 + i]) * 4));
}
const pactl = (...a) => execFileSync('pactl', a, { encoding: 'utf8' }).trim();
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000)); // not blocking: the app's stream watcher needs the event loop
const has = (cmd) => { try { execFileSync('which', [cmd], { stdio: 'ignore' }); return true; } catch { return false; } };

if (process.platform !== 'linux') { console.log('skipped (not Linux)'); process.exit(0); }
try { pactl('info'); } catch { console.log('skipped (no pactl)'); process.exit(0); }
if (!['paplay', 'pw-play', 'parec', 'setsid', 'pw-dump', 'pw-link'].every(has)) { console.log('skipped (needs paplay, pw-play, parec, setsid, pw-dump, pw-link)'); process.exit(0); }
// It plays tones: only into run.sh's silent sink, never the real speakers
if (!process.env.PULSE_SINK) { console.log('skipped (run it through tests/run.sh)'); process.exit(0); }

// 20 s tones at -26 dBFS
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'choopa-share-app-'));
const tone = (hz) => {
  const file = path.join(dir, `${hz}.wav`), rate = 48000, n = rate * 20, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(1600 * Math.sin(2 * Math.PI * hz * i / rate)), 44 + i * 2);
  fs.writeFileSync(file, b);
  return file;
};
const play = (cmd, hz) => execFileSync('setsid', ['-f', cmd, ...(cmd === 'pw-play' ? [`--target=${process.env.PULSE_SINK}`] : []), tone(hz)], { stdio: 'ignore' });

const streamsOf = (bin) => JSON.parse(pactl('-f', 'json', 'list', 'sink-inputs'))
  .filter((x) => (x.properties['application.process.binary'] || x.properties['application.name']) === bin);
const sinkName = (id) => (pactl('list', 'short', 'sinks').split('\n').find((l) => l.split('\t')[0] === String(id)) || '').split('\t')[1];
const waitFor = async (fn, s = 3) => { const end = Date.now() + s * 1000; while (Date.now() < end) { if (fn()) return true; await sleep(0.1); } return false; };

// What the share sounds like: 1 s from the capture source, and how loud each tone is in it
const record = () => new Promise((resolve) => {
  const p = spawn('parec', ['-d', la.SRC, '--raw', '--format=float32le', '--rate=48000', '--channels=1', '--latency-msec=20']);
  const bufs = [];
  p.stdout.on('data', (d) => bufs.push(d));
  setTimeout(() => p.kill(), 1300);
  p.on('close', () => {
    const b = Buffer.concat(bufs), n = Math.floor(b.length / 4), x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = b.readFloatLE(i * 4);
    resolve(x.subarray(Math.max(0, n - 48000)));
  });
});
const level = (x, hz) => { // Goertzel: amplitude of one frequency
  const k = 2 * Math.cos(2 * Math.PI * hz / 48000);
  let s1 = 0, s2 = 0;
  for (const v of x) { const s0 = v + k * s1 - s2; s2 = s1; s1 = s0; }
  return x.length ? 2 * Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - k * s1 * s2)) / x.length : 0;
};
const hear = async () => { const x = await record(); const r = {}; for (const hz of [440, 660, 1000]) r[hz] = level(x, hz); return r; };
const show = (r) => Object.entries(r).map(([hz, v]) => `${hz} Hz ${v.toFixed(4)}`).join(', ');
const IN = 0.005, OUT = 0.0003; // the tones arrive at about 0.012 (-26 dBFS, captured 12 dB low)

(async () => {
const defaultBefore = pactl('get-default-sink');
play('paplay', 440); play('pw-play', 1000);
check('Both test players are playing', await waitFor(() => streamsOf('pacat').length && streamsOf('pw-play').length));
const homeSink = sinkName(streamsOf('pacat')[0].sink);
const apps = (await la.apps()).map((a) => a.app);
check('Apps making sound are listed', apps.includes('pacat') && apps.includes('pw-play'), apps.join(', '));

let set = la.setup();
check('Setup', set.ok, set.error);
check('The share is captured 12 dB low, for the app to make up exactly', set.captureGain === 0.25 && /-12\.04 dB/.test(pactl('get-source-volume', la.SRC)),
  pactl('get-source-volume', la.SRC).split('\n')[0]);
check('…and the share sink is at full volume (its volume reaches the capture)', /\/ +0\.00 dB/.test(pactl('get-sink-volume', la.SINK)), pactl('get-sink-volume', la.SINK).split('\n')[0]);
check('Sharing paplay (its program is pacat)', (await la.activate('pacat')).ok);
let r = await hear();
check('…the share has its sound', r[440] > IN, show(r));
check('…and not the other app\'s', r[1000] < OUT, show(r));
check('…nothing was moved: both keep playing where they were', streamsOf('pacat').every((x) => sinkName(x.sink) === homeSink) && streamsOf('pw-play').every((x) => sinkName(x.sink) === homeSink));
check('…and the default output is the same', pactl('get-default-sink') === defaultBefore);
play('paplay', 660);
await waitFor(() => streamsOf('pacat').length === 2);
await sleep(0.6);
r = await hear();
check('A sound it starts later is shared too', r[660] > IN && r[440] > IN && r[1000] < OUT, show(r));

la.teardown();
check('Stopping leaves every sound where it was', streamsOf('pacat').every((x) => sinkName(x.sink) === homeSink) && streamsOf('pw-play').every((x) => sinkName(x.sink) === homeSink), homeSink);
check('No modules left behind', !pactl('list', 'short', 'modules').includes(la.SINK));

// Another running copy's share (the real app's, while tests run) survives a start's clean-up
const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)']);
const fake = pactl('load-module', 'module-null-sink', 'sink_name=choopa_share_fake', `sink_properties=device.description=Fake choopa.owner=${other.pid}`);
la.cleanupStale();
check('Clean-up leaves another running copy\'s share alone', pactl('list', 'short', 'modules').includes('choopa_share_fake'));
other.kill(); await sleep(0.3);
la.cleanupStale();
check('…and clears it once that copy is gone', !pactl('list', 'short', 'modules').includes('choopa_share_fake'));
try { pactl('unload-module', fake); } catch {}

set = la.setup();
check('Sharing everything', set.ok && (await la.activate(null)).ok);
r = await hear();
check('…the share has every app\'s sound', r[440] > IN && r[660] > IN && r[1000] > IN, show(r));
check('…without changing the default output or moving anything', pactl('get-default-sink') === defaultBefore
  && [...streamsOf('pacat'), ...streamsOf('pw-play')].every((x) => sinkName(x.sink) === homeSink));
la.teardown();
check('No modules left behind', !pactl('list', 'short', 'modules').includes(la.SINK));

// WirePlumber writes what it remembers a moment later
await sleep(1.5);
const wp = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'), 'wireplumber/stream-properties');
if (fs.existsSync(wp)) check('PipeWire remembers no app playing into the share', !fs.readFileSync(wp, 'utf8').includes(`"target":"${la.SINK}"`));

for (const bin of ['paplay', 'pw-play']) { try { execFileSync('pkill', ['-f', `${bin} .*${path.basename(dir)}`]); } catch {} }
console.log(`\n${failed ? failed + ' failed' : 'all passed'}`);
process.exit(failed ? 1 : 0);
})();
