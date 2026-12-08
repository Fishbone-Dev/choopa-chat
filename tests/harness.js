// Shared helpers for the Electron end-to-end tests.
// Each test runs the real app (src/main.js) inside Electron with fake
// camera/mic devices, opens extra windows as other participants, and drives
// them with executeJavaScript. Run through tests/run.sh, not directly.
const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const SPEECH = '/usr/share/sounds/alsa/Front_Center.wav';
const NOISE = '/usr/share/sounds/alsa/Noise.wav';

// Must run before the app is required: fake devices + a throwaway profile
function setup({ fakeAudioFile } = {}) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  if (fakeAudioFile && fs.existsSync(fakeAudioFile)) app.commandLine.appendSwitch('use-file-for-fake-audio-capture', fakeAudioFile);
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'choopa-test-')));
  process.env.CHOOPA_TEST = '1'; // no tray icon or taskbar badge on the real desktop
  // No desktop notifications from tests either
  app.on('web-contents-created', (_e, wc) => wc.on('dom-ready', () => wc.executeJavaScript(
    'window.Notification = class { constructor() {} close() {} static requestPermission() { return Promise.resolve("granted"); } }; window.Notification.permission = "granted"; true',
  ).catch(() => {})));
  mainExports = require(path.join(ROOT, 'src', 'main.js'));
  // A test step that throws should fail the run, not hang it until the timeout
  process.on('unhandledRejection', (e) => { console.log('  ✗ test crashed:', e && e.message || e); app.exit(1); });
}
let mainExports = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port = Number(process.env.CHOOPA_TEST_PORT) || 48000 + Math.floor(Math.random() * 1500);
const nextPort = () => port++;

// ---- results ----
let failed = 0, passed = 0;
function check(name, ok, detail = '') {
  if (ok) passed++; else failed++;
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail !== '' ? `  (${detail})` : ''}`);
}
function finish() {
  console.log(`\n${passed} passed, ${failed} failed`);
  app.exit(failed ? 1 : 0);
}

// ---- windows ----
async function mainWindow() {
  await sleep(1200);
  const [w] = BrowserWindow.getAllWindows();
  w.setSize(1280, 800);
  return w;
}
// Every extra window gets its own session, so its own storage and identity:
// to the server it's a different person on a different PC.
let winCount = 0;
async function newWindow() {
  const partition = 'test-' + (++winCount);
  mainExports.setupSession(session.fromPartition(partition));
  const w = new BrowserWindow({ width: 1280, height: 800, webPreferences: { preload: path.join(ROOT, 'src', 'preload.js'), contextIsolation: true, partition, backgroundThrottling: false } });
  await w.loadURL('app://choopa/index.html');
  return w;
}
const run = (w, js) => w.webContents.executeJavaScript(js, true);
async function waitFor(w, expr, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (await run(w, `!!(${expr})`)) return true; } catch {}
    await sleep(100);
  }
  return false;
}

// Real mouse click (counts as a user gesture, e.g. for fullscreen)
async function click(w, sel) {
  const r = await run(w, `(()=>{const b=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return {x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)}})()`);
  w.webContents.sendInputEvent({ type: 'mouseMove', x: r.x, y: r.y });
  w.webContents.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  w.webContents.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 });
}

// ---- people & calls ----
// Start the app in window w as `name`. The host runs the server on `port`;
// everyone else connects to it.
async function boot(w, name, port, { host = false, ns = 'off' } = {}) {
  const set = { name, ns, agc: true, sounds: true, closeToTray: false };
  if (host) Object.assign(set, { hosting: true, hostPort: port });
  else set.server = '127.0.0.1:' + port;
  await run(w, `localStorage.clear();${Object.entries(set).map(([k, v]) => `localStorage.setItem('choopa.${k}', ${JSON.stringify(JSON.stringify(v))});`).join('')}`);
  const loaded = new Promise((r) => w.webContents.once('did-finish-load', r));
  w.webContents.reload();
  await loaded;
  await waitFor(w, `typeof Net !== 'undefined' && (Net.status === 'online' || Net.status === 'pending')`);
}
// Host lets `name` in (they must already be waiting)
async function approve(hostW, w, name) {
  await waitFor(hostW, `S.admin.requests.some(r => r.name === ${JSON.stringify(name)})`);
  await run(hostW, `decide(S.admin.requests.find(r => r.name === ${JSON.stringify(name)}).id, true)`);
  return waitFor(w, `Net.status === 'online'`);
}
const idOf = (w, name) => run(w, `[...S.users.values()].find(u => u.name === ${JSON.stringify(name)})?.id`);
async function call(w, name) { await run(w, `callUser(${JSON.stringify(await idOf(w, name))})`); }
async function answer(w, wait = 4000) {
  await waitFor(w, '!!S.incoming');
  await run(w, 'answerCall(true)');
  await sleep(wait);
}
// Asks to join `name`'s call; someone in it lets them in (a rung person joins directly)
async function joinCallOf(w, name, wait = 4000) {
  const callId = await run(w, `S.users.get(${JSON.stringify(await idOf(w, name))}).call`);
  await run(w, `joinCallId(${JSON.stringify(callId)})`);
  await sleep(500);
  if (await run(w, '!!S.knock')) {
    const me = await run(w, 'S.me.id');
    for (const o of BrowserWindow.getAllWindows()) {
      if (o === w || !(await run(o, `S.call === ${JSON.stringify(callId)}`))) continue;
      await run(o, `answerKnock(${JSON.stringify(me)}, true)`);
      break;
    }
  }
  await sleep(wait);
}
const leave = (w) => run(w, 'leaveCall()');
async function share(w) {
  await run(w, `document.querySelector('#btn-share').click()`);
  await sleep(1800);
  await run(w, `document.querySelector('#share-audio').checked=false; document.querySelector('.source').click(); document.querySelector('#btn-share-go').click();`);
  await sleep(3500);
}
async function setAvatarFromFile(w, file) {
  const bytes = JSON.stringify([...fs.readFileSync(file)]);
  return run(w, `(async()=>{const b=new Blob([new Uint8Array(${bytes})]);setMyAvatar(await makeAvatar(b));return S.avatar.length})()`);
}

// ---- measurements (run inside a window) ----
// RMS of what this window actually plays for peer #i (after the volume gain)
const heardRms = (w, peerName) => run(w, `new Promise(r=>{const p=[...S.peers.values()].find(p=>p.name===${JSON.stringify(peerName)});
  if(!p)return r(-1);const a=[...p.audio.values()][0];if(!a)return r(-1);const an=actx.createAnalyser();an.fftSize=2048;a.gain.connect(an);
  const b=new Float32Array(2048);let e=0,n=0;const t=setInterval(()=>{an.getFloatTimeDomainData(b);for(const v of b)e+=v*v;
  if(++n>=30){clearInterval(t);a.gain.disconnect(an);r(Math.sqrt(e/(n*2048)))}},50)})`);
const videoIn = (w, peerName) => run(w, `(async()=>{const p=[...S.peers.values()].find(p=>p.name===${JSON.stringify(peerName)});
  const st=await p.pc.getStats();let f=0,wd=0;st.forEach(r=>{if(r.type==='inbound-rtp'&&r.kind==='video'){f+=r.framesDecoded;wd=Math.max(wd,r.frameWidth||0)}});return {frames:f,width:wd}})()`);
const connections = (w) => run(w, `[...S.peers.values()].map(p=>p.pc.connectionState)`);

// Tiny test images for avatars, written once
function testImages() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'choopa-img-'));
  // 1x1 PNGs are enough for the pipeline; makeAvatar scales them up
  const png = (r, g, b) => {
    const zlib = require('zlib');
    const crc = (buf) => { let c, crcTable = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; } let x = 0xffffffff; for (const v of buf) x = crcTable[(x ^ v) & 0xff] ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; };
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(4, 0); ihdr.writeUInt32BE(3, 4); ihdr[8] = 8; ihdr[9] = 2;
    const rows = []; for (let y = 0; y < 3; y++) rows.push(Buffer.from([0, ...Array(4).fill([r, g, b]).flat()]));
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
  };
  const a = path.join(dir, 'a.png'), b = path.join(dir, 'b.png');
  fs.writeFileSync(a, png(255, 140, 90)); fs.writeFileSync(b, png(80, 200, 240));
  return [a, b];
}

module.exports = { main: () => mainExports, setup, sleep, nextPort, check, finish, mainWindow, newWindow, run, waitFor, click, boot, approve, idOf, call, answer, joinCallOf, leave, share, setAvatarFromFile, heardRms, videoIn, connections, testImages, SPEECH, NOISE, app };
