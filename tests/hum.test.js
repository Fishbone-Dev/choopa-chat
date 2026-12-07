// Low background hum (aquarium pump, fan, fridge) between words isn't sent:
// the guest's mic plays a steady ~95 Hz hum with speech now and then, and the
// host should hear silence between the words, with any noise suppression level.
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('./harness');

// Fake mic: 3.5 s of hum, then speech over the hum; Chromium loops the file
function readWav(file) {
  const b = fs.readFileSync(file);
  let i = 12, fmt, data;
  while (i < b.length - 8) {
    const id = b.toString('ascii', i, i + 4), len = b.readUInt32LE(i + 4);
    if (id === 'fmt ') fmt = { ch: b.readUInt16LE(i + 10), rate: b.readUInt32LE(i + 12) };
    if (id === 'data') data = b.subarray(i + 8, i + 8 + len);
    i += 8 + len + (len & 1);
  }
  const n = data.length / 2 / fmt.ch, out = new Float32Array(n);
  for (let k = 0; k < n; k++) { let s = 0; for (let c = 0; c < fmt.ch; c++) s += data.readInt16LE((k * fmt.ch + c) * 2); out[k] = s / fmt.ch / 32768; }
  return { rate: fmt.rate, x: out };
}
function humFile() {
  const speech = readWav(H.SPEECH), rate = speech.rate;
  const gap = Math.round(rate * 3.5), n = gap + speech.x.length;
  const pcm = Buffer.alloc(44 + n * 2);
  pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + n * 2, 4); pcm.write('WAVEfmt ', 8);
  pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(rate, 24); pcm.writeUInt32LE(rate * 2, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34);
  pcm.write('data', 36); pcm.writeUInt32LE(n * 2, 40);
  const tones = [[84, 0.15], [94, 1], [97, 0.5], [105, 0.6], [120, 0.1], [180, 0.07]];
  for (let k = 0; k < n; k++) {
    const t = k / rate, wobble = 1 + 0.004 * Math.sin(2 * Math.PI * 0.7 * t);
    let h = 0; for (const [f, a] of tones) h += a * Math.sin(2 * Math.PI * f * wobble * t);
    const v = 0.004 * h + (k >= gap ? speech.x[k - gap] : 0); // hum about -48 dB, speech about -19 dB
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + k * 2);
  }
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'choopa-hum-')), 'hum.wav');
  fs.writeFileSync(f, pcm);
  return f;
}

H.setup({ fakeAudioFile: process.env.HUM_FILE || humFile() });
const { check, run, sleep } = H;

H.app.whenReady().then(async () => {
  const p = H.nextPort();
  const hostW = await H.mainWindow(), guest = await H.newWindow();
  await H.boot(hostW, 'Host', p, { host: true });
  await H.boot(guest, 'Guest', p);
  await H.approve(hostW, guest, 'Guest');
  await sleep(300);
  await H.call(hostW, 'Guest');
  await H.answer(guest);
  // One process plays and records, so echo cancellation would eat the guest's mic
  await run(guest, 'S.settings.agc = false; S.settings.echoCancel = false; true');

  // What the host hears from the guest, in 50 ms slices over ~10 s (two loops of the file)
  const listen = () => run(hostW, `new Promise(r=>{const p=[...S.peers.values()].find(p=>p.name==='Guest');
    const a=[...p.audio.values()][0];const an=actx.createAnalyser();an.fftSize=2048;a.gain.connect(an);
    const b=new Float32Array(2048);const out=[];const t=setInterval(()=>{an.getFloatTimeDomainData(b);let e=0;for(const v of b)e+=v*v;
    out.push(Math.sqrt(e/2048));if(out.length>=200){clearInterval(t);a.gain.disconnect(an);r(out)}},50)})`);
  const SILENT = 0.0005;
  const summary = (s) => ({ quiet: s.filter((v) => v < SILENT).length / s.length, loud: Math.max(...s) });
  const fmt = (r) => `${Math.round(r.quiet * 100)}% silent, loudest ${r.loud.toFixed(3)}`;
  const setFloor = (v) => run(guest, `{const f=document.querySelector('#set-floor'); f.value=${v}; f.dispatchEvent(new Event('input')); true}`);
  const withNs = async (ns) => {
    await run(guest, `(async()=>{S.settings.ns=${JSON.stringify(ns)};await switchMic();})()`);
    await sleep(1500);
    return summary(await listen());
  };

  check('Input floor starts on Auto', await run(guest, `S.settings.floor === -100 && document.querySelector('#floor-val').textContent === 'Auto'`));
  await setFloor(-95); // a manual floor this low lets everything through
  const open = await withNs('off');
  check('Without the automatic gate the hum gets through', open.quiet < 0.1, fmt(open));
  await setFloor(-100);
  for (const ns of ['strong', 'max', 'off']) {
    const r = await withNs(ns);
    // The file is 70% hum alone; allow for the gate's hold after each word
    check(`Auto, suppression ${ns}: silence between words`, r.quiet > 0.5, fmt(r));
    check(`Auto, suppression ${ns}: the words still come through`, r.loud > 0.02, fmt(r));
  }
  H.finish();
});
