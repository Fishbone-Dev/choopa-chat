// Calls repeatedly and checks it connects with audio every time.
// This guards against negotiation races (only the joiner makes the first offer, plus the ICE watchdog).
// RUNS=20 tests/run.sh join-reliability   to do more rounds.
const H = require('./harness');
H.setup({ fakeAudioFile: H.NOISE });
const { check, run, sleep } = H;
const ROUNDS = Number(process.env.RUNS || 8);

H.app.whenReady().then(async () => {
  const a = await H.mainWindow(), b = await H.newWindow();
  const p = H.nextPort();
  await H.boot(a, 'Host', p, { host: true });
  await H.boot(b, 'Guest', p);
  await H.approve(a, b, 'Guest');
  // The fake mic is steady noise, which the automatic input floor would learn and cut
  await run(b, `S.settings.floor = -95; Mic.setFloor(-95); true`);
  await sleep(300);
  for (let i = 1; i <= ROUNDS; i++) {
    await H.call(a, 'Guest');
    await H.answer(b, 5000);
    const ca = await H.connections(a), cb = await H.connections(b);
    // (the fake mic only gives the first window a weak signal, so audio is checked one way)
    const heard = await H.heardRms(a, 'Guest');
    check(`round ${i}: connected and audio flowing`, ca[0] === 'connected' && cb[0] === 'connected' && heard > 0.005,
      `${ca[0]}/${cb[0]}, rms ${heard.toFixed(3)}`);
    await run(b, `document.querySelector('#btn-leave').click()`);
    await sleep(300);
    await run(a, `S.call && document.querySelector('#btn-leave').click()`);
    await sleep(1200);
  }
  H.finish();
});
