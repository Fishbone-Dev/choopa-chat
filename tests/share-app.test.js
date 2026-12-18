// Linux: sharing one app's sound moves only that app's streams into the share
// sink (and ones it starts later), and puts them back afterwards. Doesn't touch the
// default output. Players are started detached so they don't count as this app.
// Also: the share's sound keeps the app's own level (captured 12 dB low, made up
// exactly by peak-worklet.js, which only holds down what would go past full scale).
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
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
if (!has('paplay') || !has('pw-play') || !has('setsid')) { console.log('skipped (needs paplay, pw-play, setsid)'); process.exit(0); }

// 20 s of near-silence, played into the test sink (run.sh sets PULSE_SINK)
const wav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'choopa-share-app-')), 'quiet.wav');
const rate = 8000, n = rate * 20, b = Buffer.alloc(44 + n * 2);
b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20);
b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
b.write('data', 36); b.writeUInt32LE(n * 2, 40);
for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(20 * Math.sin(i / 3)), 44 + i * 2);
fs.writeFileSync(wav, b);
const sinkArg = process.env.PULSE_SINK ? [`--target=${process.env.PULSE_SINK}`] : [];
const play = (cmd) => execFileSync('setsid', ['-f', cmd, ...(cmd === 'pw-play' ? sinkArg : []), wav], { stdio: 'ignore' });

const streamsOf = (bin) => JSON.parse(pactl('-f', 'json', 'list', 'sink-inputs'))
  .filter((x) => (x.properties['application.process.binary'] || x.properties['application.name']) === bin);
const sinkName = (id) => (pactl('list', 'short', 'sinks').split('\n').find((l) => l.split('\t')[0] === String(id)) || '').split('\t')[1];
const waitFor = async (fn, s = 3) => { const end = Date.now() + s * 1000; while (Date.now() < end) { if (fn()) return true; await sleep(0.1); } return false; };

(async () => {
const defaultBefore = pactl('get-default-sink');
play('paplay'); play('pw-play');
check('Both test players are playing', await waitFor(() => streamsOf('pacat').length && streamsOf('pw-play').length));
const homeSink = sinkName(streamsOf('pacat')[0].sink);
const apps = (await la.apps()).map((a) => a.app);
check('Apps making sound are listed', apps.includes('pacat') && apps.includes('pw-play'), apps.join(', '));

const set = la.setup();
check('Setup', set.ok);
check('The share is captured 12 dB low, for the app to make up exactly', set.captureGain === 0.25 && /-12\.04 dB/.test(pactl('get-source-volume', 'choopa_share_src')),
  pactl('get-source-volume', 'choopa_share_src').split('\n')[0]);
check('Sharing paplay (its program is pacat)', la.activate('pacat').ok);
check('…moves its sound into the share', await waitFor(() => streamsOf('pacat').every((x) => sinkName(x.sink) === 'choopa_share')));
check('…and leaves the other app alone', streamsOf('pw-play').every((x) => sinkName(x.sink) !== 'choopa_share'));
check('…without changing the default output', pactl('get-default-sink') === defaultBefore);
play('paplay');
check('A sound it starts later follows it in', await waitFor(() => streamsOf('pacat').length === 2 && streamsOf('pacat').every((x) => sinkName(x.sink) === 'choopa_share')));

la.teardown();
check('Stopping puts its sounds back where they were', await waitFor(() => streamsOf('pacat').every((x) => sinkName(x.sink) === homeSink)), homeSink);
check('No modules left behind', !pactl('list', 'short', 'modules').includes('choopa_share'));

for (const bin of ['paplay', 'pw-play']) { try { execFileSync('pkill', ['-f', `${bin} .*${path.basename(path.dirname(wav))}`]); } catch {} }
console.log(`\n${failed ? failed + ' failed' : 'all passed'}`);
process.exit(failed ? 1 : 0);
})();
