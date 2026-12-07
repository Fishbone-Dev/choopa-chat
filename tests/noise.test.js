// Noise suppression levels and the input floor, using a recorded noise sample
// as the guest's microphone and measuring what the host actually hears.
const H = require('./harness');
H.setup({ fakeAudioFile: H.NOISE });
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
  // Auto-gain keeps changing the mic level, which would swamp the comparison
  // In tests both windows are one process, so echo cancellation would treat
  // the host playing the guest's noise as echo and cancel it.
  await run(guest, 'S.settings.agc = false; S.settings.echoCancel = false');
  const setFloor = (v) => run(guest, `{const f=document.querySelector('#set-floor'); f.value=${v}; f.dispatchEvent(new Event('input')); true}`);
  // The automatic gate would cut this steady noise by itself; open it all the
  // way so the checks below measure the denoisers alone
  await setFloor(-95);
  // Measures, at the same moment, the mic before any filtering and what
  // goes out after the denoiser, so the ratio doesn't depend on timing.
  const measure = `new Promise(r=>{const c=Mic.ctx;const raw=c.createMediaStreamSource(Mic.raw);const a1=c.createAnalyser(),a2=c.createAnalyser();
    raw.connect(a1);(Mic.ai||Mic.src).connect(a2);const b=new Float32Array(2048);let e1=0,e2=0,n=0;
    const t=setInterval(()=>{a1.getFloatTimeDomainData(b);for(const v of b)e1+=v*v;a2.getFloatTimeDomainData(b);for(const v of b)e2+=v*v;
    if(++n>=40){clearInterval(t);raw.disconnect();r({raw:Math.sqrt(e1/(n*2048)),out:Math.sqrt(e2/(n*2048))})}},50)})`;
  const level = async (ns) => {
    await run(guest, `(async()=>{S.settings.ns=${JSON.stringify(ns)};await switchMic();})()`);
    await sleep(2000); // let the denoiser settle
    const m = await run(guest, measure);
    return { ...m, heard: await H.heardRms(hostW, 'Guest') };
  };
  const off = await level('off');
  const std = await level('standard');
  const offAgain = await level('off');
  const strong = await level('strong');
  const max = await level('max');
  const f = (x) => x.toFixed(4);
  check('Noise passes with suppression off', off.heard > 0.01 && off.out > off.raw * 0.9, `heard ${f(off.heard)}`);
  check('Standard (built-in) reduces noise', std.raw < off.raw / 3, `mic ${f(off.raw)} → ${f(std.raw)}`);
  check('Switching back to Off really turns the filter off', offAgain.raw > std.raw * 3, `mic ${f(offAgain.raw)}`);
  check('Strong (RNNoise) nearly removes noise', strong.out < strong.raw / 20 && strong.heard < off.heard / 10, `${f(strong.raw)} → ${f(strong.out)}, heard ${f(strong.heard)}`);
  check('Max (GTCRN) nearly removes noise', max.out < max.raw / 20 && max.heard < off.heard / 10, `${f(max.raw)} → ${f(max.out)}, heard ${f(max.heard)}`);

  await level('off');
  await setFloor(-3);
  await sleep(1000);
  check('Input floor blocks sound below it', (await H.heardRms(hostW, 'Guest')) < 0.0005);
  await setFloor(-100);
  await sleep(1500);
  check('Auto input floor leaves out steady noise', (await H.heardRms(hostW, 'Guest')) < 0.0005);
  await setFloor(-95);
  console.log('Push to talk');
  const key = (type, k) => guest.webContents.sendInputEvent({ type, keyCode: k });
  await run(guest, `openSettings(); true`); await sleep(300);
  await run(guest, `document.querySelector('#set-ptt').scrollIntoView({ block: 'center' }); true`); await sleep(200);
  await H.click(guest, '#set-ptt [data-ptt="1"]'); await sleep(200);
  check('Choosing push to talk asks for a key', (await run(guest, `document.querySelector('#ptt-key').textContent`)).startsWith('Press a key'));
  key('keyDown', 'T'); key('keyUp', 'T'); await sleep(200);
  check('…and takes the next one pressed', (await run(guest, `JSON.stringify(S.settings.pttKey)`)) === '{"code":"KeyT","label":"T"}' && (await run(guest, `document.querySelector('#ptt-key').textContent`)) === 'T');
  await run(guest, `document.querySelector('#settings').classList.add('hidden'); true`);
  await sleep(800);
  check('Nothing is sent while the key is up', (await H.heardRms(hostW, 'Guest')) < 0.0005);
  key('keyDown', 'T'); await sleep(600);
  const held = await H.heardRms(hostW, 'Guest');
  check('Holding it sends', held > 0.005, held.toFixed(4));
  check('…without showing as unmuting to the others', await run(hostW, `![...S.peers.values()][0].state.muted`));
  key('keyUp', 'T'); await sleep(800);
  check('Letting go stops it', (await H.heardRms(hostW, 'Guest')) < 0.0005);
  await run(guest, `S.settings.ptt = false; applyPtt(); true`); await sleep(600);
  check('Back to voice activity, it sends again', (await H.heardRms(hostW, 'Guest')) > 0.005);
  await run(guest, 'setMuted(true)'); await sleep(800);
  check('Mute sends silence', (await H.heardRms(hostW, 'Guest')) < 0.0005);
  H.finish();
});
