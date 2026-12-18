// Screen share quality: VP9, voice with redundancy, the viewer's share buffer, picture and
// sound of a share staying together, two people sharing at once, and on a simulated line
// (see tests/run.sh): LOSS=15 keeps its rate on a line that loses packets, SQUEEZE=1 comes
// back after a squeeze, with SLOW / WANDER / COMPETE / JITTER for other kinds of trouble.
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

  // Linux shares go through peak-worklet.js (captured 12 dB low, made up x4): it loads,
  // keeps both sides, and gives back the app's own level
  const peak = await H.run(alex, `(async () => {
    const oc = new OfflineAudioContext(2, 24000, 48000);
    await oc.audioWorklet.addModule('peak-worklet.js');
    const node = new AudioWorkletNode(oc, 'choopa-peak', { channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2], processorOptions: { gain: 4 } });
    const lr = oc.createChannelMerger(2), o = oc.createOscillator(), g = oc.createGain();
    g.gain.value = 0.1; o.connect(g); g.connect(lr, 0, 0); lr.connect(node); node.connect(oc.destination); o.start();
    const buf = await oc.startRendering(), top = (ch) => Math.max(...buf.getChannelData(ch).map(Math.abs));
    return { left: top(0), right: top(1) };
  })()`);
  check('Linux share sound comes out at the app\'s own level, in stereo', Math.abs(peak.left - 0.4) < 0.01 && peak.right === 0, `left ${peak.left.toFixed(3)}, right ${peak.right}`);

  // Alex shares a test picture: busy noise (so it needs a real bitrate) with a white
  // flash every 2 s, and a beep at the same moment as each flash (on the left only)
  await H.run(alex, `(() => {
    const cv = document.createElement('canvas'); cv.width = 1280; cv.height = 720;
    const g = cv.getContext('2d');
    const ac = new AudioContext(), osc = ac.createOscillator(), gain = ac.createGain(), dst = ac.createMediaStreamDestination();
    const lr = ac.createChannelMerger(2);
    osc.frequency.value = 1000; gain.gain.value = 0; osc.connect(gain); gain.connect(lr, 0, 0); lr.connect(dst); osc.start();
    const t0 = performance.now(); let was = false;
    setInterval(() => {
      const on = (performance.now() - t0) % 2000 < 250;
      for (let i = 0; i < 60; i++) { g.fillStyle = 'hsl(' + (Math.random() * 360) + ',60%,' + (20 + Math.random() * 30) + '%)'; g.fillRect(Math.random() * 1280, Math.random() * 720, 90, 90); }
      if (on) { g.fillStyle = '#fff'; g.fillRect(440, 160, 400, 400); }
      if (on !== was) { gain.gain.setValueAtTime(on ? 0.5 : 0, ac.currentTime); was = on; }
    }, 16);
    // CHOOPA_TEST_SHARE_KIND=text: share as "Text · sharp"
    S.shareKind = ${JSON.stringify(process.env.CHOOPA_TEST_SHARE_KIND || 'video')};
    const v = cv.captureStream(30).getVideoTracks()[0]; v.contentHint = shareHint();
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
    // What Opus is told to aim for, for the voice and for the share's sound
    const tr = p.pc.getTransceivers(), midOf = (t) => (tr.find((x) => t && x.sender.track === t) || {}).mid;
    const aim = (t) => { const o = all.find((x) => x.type === 'outbound-rtp' && x.kind === 'audio' && x.mid === midOf(t)); return o && o.targetBitrate; };
    const rate = { voice: aim(S.micStream && S.micStream.getAudioTracks()[0]), share: aim(S.screenStream.getAudioTracks()[0]) };
    return { video: v && codec(v.codecId), audio: a, rate, fps: v && v.framesPerSecond, room: pair && Math.round((pair.availableOutgoingBitrate || 0) / 1000) };
  })()`);
  check('The share is sent as VP9', sent.video === 'video/VP9', sent.video);
  check('The share\'s sound is sent as stereo music at 128 kbps, the voice as before (32)', sent.rate.share === 128000 && sent.rate.voice === 32000, JSON.stringify(sent.rate));
  const logged = await H.run(alex, `new Promise((done) => { const was = logLine; logLine = (t) => { was(t); if (/share out:/.test(t)) { logLine = was; done(t); } }; setTimeout(() => { logLine = was; done(''); }, 7000); })`);
  check('Sharing writes a short status line every few seconds', /room \d+, \d+ kbps \(\d+ resent\), \d+x\d+ \d+ fps/.test(logged), logged.replace(/^.*?: /, ''));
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

  // The beep is on the left only: so it must arrive (WebRTC would fold it into both sides)
  const sides = await H.run(sam, `new Promise((done) => {
    const p = [...S.peers.values()][0], a = p.audio.get(p.screenStream().id);
    const sp = actx.createChannelSplitter(2), l = actx.createAnalyser(), r = actx.createAnalyser();
    a.gain.connect(sp); sp.connect(l, 0); sp.connect(r, 1);
    const bl = new Float32Array(l.fftSize), br = new Float32Array(r.fftSize); let pl = 0, pr = 0;
    const t = setInterval(() => {
      l.getFloatTimeDomainData(bl); r.getFloatTimeDomainData(br);
      for (const v of bl) pl = Math.max(pl, Math.abs(v)); for (const v of br) pr = Math.max(pr, Math.abs(v));
    }, 10);
    setTimeout(() => { clearInterval(t); a.gain.disconnect(sp); done({ left: pl, right: pr }); }, 4500);
  })`);
  check('The share\'s sound arrives in stereo', sides.left > 0.2 && sides.right < sides.left * 0.2, `loudest left ${sides.left.toFixed(2)}, right ${sides.right.toFixed(2)}`);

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

  // Both share at once, then each stops in turn: the other's share must keep coming.
  // (Sam's slots for sending can be the same ones that bring Alex's share in.)
  if (!LOSS && !process.env.CHOOPA_NETCTL && !process.env.JITTER_SLOT) {
    const framesOf = (w) => H.run(w, `(async () => {
      const p = [...S.peers.values()][0], screen = p.screenStream(), t = screen && screen.getVideoTracks()[0];
      if (!t) return -1;
      const v = [...(await p.pc.getStats()).values()].find((x) => x.type === 'inbound-rtp' && x.trackIdentifier === t.id);
      return v ? v.framesDecoded : -1;
    })()`);
    const moving = async (w) => { const a = await framesOf(w); await sleep(1500); const b = await framesOf(w); return a >= 0 && b > a + 5 ? b - a : 0; };
    const startSam = `(() => {
      const cv = document.createElement('canvas'); cv.width = 640; cv.height = 360; const g = cv.getContext('2d');
      window.samTimer = setInterval(() => { g.fillStyle = 'hsl(' + (Math.random() * 360) + ',60%,40%)'; g.fillRect(Math.random() * 640, Math.random() * 360, 60, 60); }, 33);
      const v = cv.captureStream(30).getVideoTracks()[0]; v.contentHint = shareHint();
      S.screenStream = new MediaStream([v]);
      for (const p of S.peers.values()) if (p.tracksAdded) p.addScreen(S.screenStream);
      sendState(); render(); return true;
    })()`;
    await H.run(sam, startSam);
    await H.waitFor(alex, `[...S.peers.values()][0].screenStream() != null`, 8000); await sleep(2500);
    check('With both sharing, each sees the other', (await moving(alex)) > 0 && (await moving(sam)) > 0);
    await H.run(sam, `stopShare().then(() => true)`); await sleep(2500);
    check('Sam stops: Sam still sees Alex\'s share', (await moving(sam)) > 0);
    check('…and Alex no longer gets Sam\'s', await H.run(alex, `[...S.peers.values()][0].screenStream() == null`));
    await H.run(sam, startSam);
    await H.waitFor(alex, `[...S.peers.values()][0].screenStream() != null`, 8000); await sleep(2500);
    check('Sam shares again: Alex sees it', (await moving(alex)) > 0);
    await H.run(alex, `stopShare().then(() => true)`); await sleep(2500);
    check('Alex stops: Alex still sees Sam\'s share', (await moving(alex)) > 0);
    check('…and Sam no longer gets Alex\'s', await H.run(sam, `[...S.peers.values()][0].screenStream() == null`));
  }

  // SQUEEZE=1: the line is squeezed to 250 kbps for 30 s, then freed. The share has to
  // come back by itself, at full size and frame rate, within a few seconds.
  const NETCTL = process.env.CHOOPA_NETCTL, JITTER = process.env.JITTER_SLOT;
  if (NETCTL || JITTER) {
    const fs = require('fs');
    const sample = async () => {
      const s = await H.run(alex, `(async () => {
        const p = [...S.peers.values()][0], all = [...(await p.pc.getStats()).values()];
        const v = all.filter((x) => x.type === 'outbound-rtp' && x.kind === 'video').sort((a, b) => (b.bytesSent || 0) - (a.bytesSent || 0))[0];
        const pair = all.find((x) => x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded');
        return { room: pair ? Math.round((pair.availableOutgoingBitrate || 0) / 1000) : 0, fps: Math.round(v.framesPerSecond || 0), h: v.frameHeight || 0, bytes: v.bytesSent, again: v.retransmittedBytesSent || 0, nacks: v.nackCount || 0, wire: pair ? pair.bytesSent : 0 };
      })()`);
      const g = await H.run(sam, `(async () => {
        const p = [...S.peers.values()][0];
        const v = [...(await p.pc.getStats()).values()].filter((x) => x.type === 'inbound-rtp' && x.kind === 'video').sort((a, b) => (b.bytesReceived || 0) - (a.bytesReceived || 0))[0];
        return { fps: v ? Math.round(v.framesPerSecond || 0) : 0 };
      })()`);
      return { ...s, seen: g.fps };
    };
    // Tell the line which RTP payload types are the picture's (those only used for video)
    const pts = await H.run(alex, `(() => {
      const pc = [...S.peers.values()][0].pc, sdp = pc.currentLocalDescription.sdp + pc.currentRemoteDescription.sdp;
      const kind = (k) => new Set(sdp.split(/^m=/m).filter((x) => x.startsWith(k)).flatMap((x) => [...x.matchAll(/^a=rtpmap:(\\d+) /gm)].map((m) => m[1])));
      const audio = kind('audio');
      return [...kind('video')].filter((x) => !audio.has(x));
    })()`);
    fs.writeFileSync(`${NETCTL}/pts`, pts.join(' '));
    await sleep(1000);
    const line = [];
    let last = await sample(), t = 0;
    const tick = async (label) => {
      await sleep(5000); t += 5;
      const s = await sample();
      const kbps = Math.round((s.bytes - last.bytes) * 8 / 5000), again = Math.round((s.again - last.again) * 8 / 5000), wire = Math.round((s.wire - last.wire) * 8 / 5000);
      const nacks = s.nacks - last.nacks;
      last = s;
      line.push(`${label}${t}s: room ${s.room}, sent ${kbps} kbps (${again} of it again, ${nacks} asked; ${wire} kbps on the wire) ${s.h}p ${s.fps} fps, seen ${s.seen} fps`);
      return { ...s, kbps };
    };
    await tick('before ');
    if (!NETCTL) {
      // JITTER=1 alone: packets arrive unevenly but none are lost. Does the rate hold?
      const got = [];
      for (let i = 0; i < 8; i++) got.push(await tick('bursty '));
      for (const l of line) console.log('    ' + l);
      const low = Math.min(...got.map((x) => x.room));
      check('Uneven arrival alone doesn\'t make the share back off', low > 2000, `lowest room ${low} kbps`);
      check('…and the picture keeps moving', got.every((x) => x.seen >= 20), got.map((x) => x.seen).join(' '));
      return H.finish();
    }
    if (process.env.SLOW) {
      fs.writeFileSync(`${NETCTL}/slow`, '');
      const got = [];
      for (let i = 0; i < 4; i++) got.push(await tick('slowed '));
      for (const l of line) console.log('    ' + l);
      const end = got[got.length - 1].room;
      check('A line that fills up without losing anything still slows the share down', end < 1500, got.map((x) => x.room).join(' ') + ' kbps');
      return H.finish();
    }
    if (process.env.WANDER) {
      // The delay drifts like a busy line's queue, but nothing is lost and there's plenty of room
      fs.writeFileSync(`${NETCTL}/wander`, '');
      const got = [];
      for (let i = 0; i < 8; i++) got.push(await tick('drifting '));
      for (const l of line) console.log('    ' + l);
      check('A drifting delay doesn\'t make the share back off', Math.min(...got.map((x) => x.room)) > 2500, got.map((x) => x.room).join(' ') + ' kbps');
      check('…and the picture keeps moving at full size', got.every((x) => x.seen >= 20 && x.h >= 700), got.map((x) => `${x.h}p${x.seen}`).join(' '));
      return H.finish();
    }
    if (process.env.COMPETE) {
      // A download shares an 8 Mbps line with the call for 30 s
      fs.writeFileSync(`${NETCTL}/compete`, '');
      const during = [];
      for (let i = 0; i < 6; i++) during.push(await tick('download '));
      const after = [];
      for (let i = 0; i < 6; i++) after.push(await tick('done '));
      for (const l of line) console.log('    ' + l);
      const avg = during.reduce((n, x) => n + x.seen, 0) / during.length;
      check('A download on the line leaves the share a moving picture', avg >= 15, during.map((x) => x.seen).join(' ') + ' fps');
      check('…and a real rate', Math.min(...during.map((x) => x.kbps)) > 1000, during.map((x) => x.kbps).join(' ') + ' kbps');
      return H.finish();
    }
    fs.writeFileSync(`${NETCTL}/squeeze`, '');
    for (let i = 0; i < 6; i++) await tick('squeezed ');
    fs.writeFileSync(`${NETCTL}/free`, '');
    const after = [];
    for (let i = 0; i < 12; i++) after.push(await tick('freed '));
    for (const l of line) console.log('    ' + l);
    const end = after[after.length - 1], back = after.findIndex((s) => s.room > 1500 && s.seen >= 20);
    check('After a squeeze the share comes back by itself', back >= 0, back >= 0 ? `within ${(back + 1) * 5} s` : 'not within 60 s');
    check('…to a moving picture at a real rate', end.seen >= 20 && end.kbps > 1000, `${end.seen} fps, ${end.kbps} kbps`);
    check('…at full size again', end.h >= 700, `${end.h}p`);
  }
  H.finish();
});
