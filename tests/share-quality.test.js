// Screen share quality: VP9, voice with redundancy, the viewer's share buffer, picture and
// sound of a share staying together, and (run with LOSS=15 tests/run.sh share-quality)
// the stream keeping its rate and frame rate on a line that loses packets.
const H = require('./harness');
const { check, sleep } = H;
H.setup({ fakeAudioFile: H.SPEECH });
const LOSS = Number(process.env.CHOOPA_TEST_LOSS) || 0;

H.app.whenReady().then(async () => {
  const p = H.nextPort();
  const sam = await H.mainWindow(), alex = await H.newWindow();
  await H.boot(sam, 'Sam', p, { host: true });
  await H.boot(alex, 'Alex', p);
  check('Alex is let in', await H.approve(sam, alex, 'Alex'));
  await H.call(sam, 'Alex');
  await H.answer(alex, 1000);
  const connected = `[...S.peers.values()].some((p) => p.pc.connectionState === 'connected')`;
  check('The call connects', await H.waitFor(sam, connected, 30000) && await H.waitFor(alex, connected, 10000));

  // Alex shares a test picture: busy noise (so it needs a real bitrate) with a white
  // flash every 2 s, and a beep at the same moment as each flash
  await H.run(alex, `(() => {
    const cv = document.createElement('canvas'); cv.width = 1280; cv.height = 720;
    const g = cv.getContext('2d');
    const ac = new AudioContext(), osc = ac.createOscillator(), gain = ac.createGain(), dst = ac.createMediaStreamDestination();
    osc.frequency.value = 1000; gain.gain.value = 0; osc.connect(gain); gain.connect(dst); osc.start();
    const t0 = performance.now(); let was = false;
    setInterval(() => {
      const on = (performance.now() - t0) % 2000 < 250;
      for (let i = 0; i < 60; i++) { g.fillStyle = 'hsl(' + (Math.random() * 360) + ',60%,' + (20 + Math.random() * 30) + '%)'; g.fillRect(Math.random() * 1280, Math.random() * 720, 90, 90); }
      if (on) { g.fillStyle = '#fff'; g.fillRect(440, 160, 400, 400); }
      if (on !== was) { gain.gain.setValueAtTime(on ? 0.5 : 0, ac.currentTime); was = on; }
    }, 16);
    const v = cv.captureStream(30).getVideoTracks()[0]; v.contentHint = 'detail';
    S.screenStream = new MediaStream([v, dst.stream.getAudioTracks()[0]]);
    for (const p of S.peers.values()) if (p.tracksAdded) p.addScreen(S.screenStream);
    sendState(); render();
    return true;
  })()`);
  await sleep(LOSS ? 20000 : 8000);

  const sent = await H.run(alex, `(async () => {
    const p = [...S.peers.values()][0], st = await p.pc.getStats(), all = [...st.values()];
    const codec = (id) => (st.get(id) || {}).mimeType || '';
    const v = all.find((x) => x.type === 'outbound-rtp' && x.kind === 'video');
    // getStats names the Opus inside RED, so look at what was agreed: the first format of each sound line
    const sdp = p.pc.currentRemoteDescription.sdp, red = (sdp.match(/a=rtpmap:(\\d+) red\\//) || [])[1];
    const a = [...sdp.matchAll(/^m=audio \\S+ \\S+ (\\d+)/gm)].map((m) => m[1] === red ? 'audio/red' : 'payload ' + m[1]);
    const pair = all.find((x) => x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded');
    return { video: v && codec(v.codecId), audio: a, fps: v && v.framesPerSecond, room: pair && Math.round((pair.availableOutgoingBitrate || 0) / 1000) };
  })()`);
  check('The share is sent as VP9', sent.video === 'video/VP9', sent.video);
  check('Sound is sent with redundancy', sent.audio.length > 0 && sent.audio.every((c) => c === 'audio/red'), sent.audio.join(', '));

  const held = await H.run(sam, `(() => {
    const p = [...S.peers.values()][0], screen = p.screenStream();
    return p.pc.getReceivers().filter((r) => r.track).map((r) => ({ kind: r.track.kind, screen: !!screen && screen.getTracks().includes(r.track), target: r.jitterBufferTarget }));
  })()`);
  const shareHeld = held.filter((r) => r.screen), voice = held.filter((r) => !r.screen && r.kind === 'audio');
  check('The viewer holds the share\'s picture and sound 300 ms', shareHeld.length === 2 && shareHeld.every((r) => r.target === 300), JSON.stringify(held));
  check('…but not the voice', voice.length >= 1 && voice.every((r) => r.target == null));

  // When does Sam see each flash and hear each beep?
  const sync = await H.run(sam, `new Promise((done) => {
    const p = [...S.peers.values()][0], screen = p.screenStream();
    const vid = document.createElement('video'); vid.muted = true; vid.srcObject = new MediaStream(screen.getVideoTracks()); vid.play();
    const cv = document.createElement('canvas'); cv.width = 32; cv.height = 18; const g = cv.getContext('2d', { willReadFrequently: true });
    const flashes = [], beeps = []; let lit = false, loud = false;
    const frame = (now) => {
      g.drawImage(vid, 0, 0, 32, 18); const d = g.getImageData(13, 6, 6, 6).data;
      let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      const on = sum / (d.length / 4) / 3 > 235;
      if (on && !lit) flashes.push(now); lit = on;
      vid.requestVideoFrameCallback(frame);
    };
    vid.requestVideoFrameCallback(frame);
    const a = p.audio.get(screen.id), an = actx.createAnalyser(); an.fftSize = 256; a.gain.connect(an);
    const buf = new Float32Array(256);
    const t = setInterval(() => {
      an.getFloatTimeDomainData(buf); let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v));
      const on = peak > 0.1; if (on && !loud) beeps.push(performance.now()); loud = on;
    }, 4);
    setTimeout(() => {
      clearInterval(t); a.gain.disconnect(an);
      const offs = beeps.map((b) => { const f = flashes.reduce((x, y) => Math.abs(y - b) < Math.abs(x - b) ? y : x, Infinity); return b - f; }).filter((x) => Math.abs(x) < 1000);
      offs.sort((x, y) => x - y);
      done({ flashes: flashes.length, beeps: beeps.length, offset: offs.length ? Math.round(offs[offs.length >> 1]) : null });
    }, 9000);
  })`);
  check('Picture and sound of the share stay together', sync.flashes >= 3 && sync.beeps >= 3 && Math.abs(sync.offset) <= 100,
    `${sync.flashes} flashes, ${sync.beeps} beeps, sound ${sync.offset} ms ${sync.offset >= 0 ? 'after' : 'before'} picture`);

  if (LOSS) {
    const got = await H.run(sam, `(async () => {
      const p = [...S.peers.values()][0], st = [...(await p.pc.getStats()).values()];
      const v = st.find((x) => x.type === 'inbound-rtp' && x.kind === 'video');
      return { fps: v.framesPerSecond, freezes: v.freezeCount, lost: v.packetsLost, nacks: v.nackCount, held: Math.round(1000 * v.jitterBufferDelay / v.jitterBufferEmittedCount) };
    })()`);
    console.log(`  with ${LOSS}% of the picture's packets lost: room to send ${sent.room} kbps, sent at ${sent.fps} fps; viewer gets ${got.fps} fps, ${got.freezes} freezes, ${got.lost} packets lost, ${got.nacks} asked again, held ${got.held} ms`);
    check('The sender keeps a real rate despite the loss', sent.room > 1500, `${sent.room} kbps`);
    check('The viewer gets a moving picture', got.fps >= 15, `${got.fps} fps`);
  }
  H.finish();
});
