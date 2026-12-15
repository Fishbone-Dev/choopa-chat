// Keeps test sound off the real speakers. Runs next to the tests (run.sh starts it):
// any sound from a test process (a child of run.sh) that shows up on one of the real
// outputs is moved back to the test sink at once, or muted if that sink is gone.
//   node tests/audio-guard.js <test sink name> <run.sh pid>
const fs = require('fs');
const { execFile, spawn } = require('child_process');

const [sinkName, rootPid] = process.argv.slice(2);
const ROOT = Number(rootPid);

function fromTests(pid) {
  for (let p = Number(pid), i = 0; p > 1 && i < 40; i++) {
    if (p === ROOT) return true;
    try { p = Number(fs.readFileSync(`/proc/${p}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ')[1]); } catch { return false; }
  }
  return false;
}

const pactl = (args) => new Promise((resolve) => execFile('pactl', args, { encoding: 'utf8', timeout: 3000 }, (err, out) => resolve(err ? null : out)));

// The real outputs: every sink there was before the tests made theirs
let real = null;
async function realSinks() {
  const out = await pactl(['list', 'short', 'sinks']);
  return new Map((out || '').split('\n').map((l) => l.split('\t')).filter((l) => l[1]).map((l) => [l[0], l[1]]));
}

let busy = false, again = false;
async function check() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    const [now, inputsOut] = await Promise.all([realSinks(), pactl(['-f', 'json', 'list', 'sink-inputs'])]);
    if (inputsOut && real) {
      const testSink = [...now].some(([, name]) => name === sinkName);
      for (const x of JSON.parse(inputsOut)) {
        const pid = (x.properties || {})['application.process.id'];
        if (!real.has(now.get(String(x.sink))) || !pid || !fromTests(pid)) continue;
        if (testSink) await pactl(['move-sink-input', String(x.index), sinkName]);
        else await pactl(['set-sink-input-mute', String(x.index), '1']);
      }
    }
  } catch {}
  busy = false;
  if (again) { again = false; check(); }
}

const sub = spawn('pactl', ['subscribe'], { stdio: ['ignore', 'pipe', 'ignore'] });
// A short wait gathers a burst of changes into one look (asking mid-move can upset a move)
let soon = null;
sub.stdout.on('data', (d) => { if (/on sink-input|on sink /.test(String(d)) && !soon) soon = setTimeout(() => { soon = null; check(); }, 60); });
sub.on('exit', () => process.exit(0));
process.on('SIGTERM', () => { sub.kill(); process.exit(0); });
realSinks().then((m) => { real = new Set([...m.values()].filter((n) => n !== sinkName)); check(); });
