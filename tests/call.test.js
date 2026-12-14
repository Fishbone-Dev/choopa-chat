// Three-person call: approval, ringing, connections, audio, chat, mute, volume,
// screen share, theater/fullscreen, talking overlay, avatars, joining late, leaving, denying.
const H = require('./harness');
H.setup({ fakeAudioFile: H.SPEECH });
const { check, run, sleep } = H;

H.app.whenReady().then(async () => {
  const p = H.nextPort();
  const sam = await H.mainWindow(), alex = await H.newWindow(), jordan = await H.newWindow();
  const [imgA, imgB] = H.testImages();

  console.log('Joining');
  await H.boot(sam, 'Sam', p, { host: true });
  await H.boot(alex, 'Alex', p);
  await H.setAvatarFromFile(alex, imgA); // picture set before being let in
  check('Alex is let in', await H.approve(sam, alex, 'Alex'));
  await H.boot(jordan, 'Jordan', p);
  check('Jordan is let in', await H.approve(sam, jordan, 'Jordan'));
  await sleep(500);
  await H.call(sam, 'Alex');
  check('Alex rings', await H.waitFor(alex, '!!S.incoming && !document.querySelector("#ring").classList.contains("hidden")'));
  await H.answer(alex, 1000);
  await H.call(sam, 'Jordan'); // invite into the same call
  await H.answer(jordan);
  for (const [w, n] of [[sam, 'Sam'], [alex, 'Alex'], [jordan, 'Jordan']]) {
    const c = await H.connections(w);
    check(`${n} connected to both others`, c.length === 2 && c.every((s) => s === 'connected'), c.join(','));
  }

  console.log('Audio');
  const rms = await H.heardRms(sam, 'Alex');
  check('Sam hears Alex', rms > 0.005, rms.toFixed(3));
  await run(sam, `(()=>{const li=[...document.querySelectorAll('.person')].find(l=>l.textContent.includes('Alex'));const r=li.querySelector('.vol input');r.value=150;r.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await sleep(300);
  check('Volume slider sets 150% gain', Math.abs(await run(sam, `[...[...S.peers.values()].find(p=>p.name==='Alex').audio.values()][0].gain.gain.value`) - 1.5) < 0.01);
  await run(sam, `[...document.querySelectorAll('.person')].find(l=>l.textContent.includes('Jordan')).querySelector('.vbtn').click()`);
  await sleep(300);
  check('"Mute for me" silences Jordan', (await H.heardRms(sam, 'Jordan')) < 0.0005);
  await run(sam, `[...document.querySelectorAll('.person')].find(l=>l.textContent.includes('Jordan')).querySelector('.vbtn').click()`);

  console.log('Mute & chat');
  await run(jordan, 'setMuted(true)'); await sleep(800);
  check('Others see Jordan muted', await run(sam, `[...S.peers.values()].find(p=>p.name==='Jordan').state.muted`) === true);
  await run(jordan, 'setMuted(false)');
  await run(alex, `document.querySelector('#chat-input').value='hello from alex'; document.querySelector('#chat-form').requestSubmit();`);
  await sleep(600);
  check('Chat message arrives', (await run(jordan, `[...document.querySelectorAll('.msg .body')].map(b=>b.textContent).join('|')`)).includes('hello from alex'));
  await run(alex, `deleteCallMsg(document.querySelector('#messages .msg.mine'))`);
  check('Deleted chat message disappears for others', await H.waitFor(jordan, `![...document.querySelectorAll('.msg .body')].some(b=>b.textContent.includes('hello from alex'))`, 3000));

  console.log('Avatars');
  check('Picture set before joining reaches everyone', await run(jordan, `!!(([...S.peers.values()].find(p=>p.name==='Alex')||{}).avatar)`));
  check('…and shows in the friends list', (await run(jordan, `document.querySelectorAll('#friends .avatar img').length`)) >= 1);
  await H.setAvatarFromFile(jordan, imgB); await sleep(800);
  check('Picture set mid-call reaches everyone', await run(sam, `!!(([...S.peers.values()].find(p=>p.name==='Jordan')||{}).avatar)`));
  check('Pictures drawn in the call list', (await run(sam, `document.querySelectorAll('#people .avatar img').length`)) === 2);
  check('Junk avatars rejected', await run(sam, `[validAvatar('javascript:alert(1)'), validAvatar('data:image/svg+xml;base64,AAAA'), validAvatar('data:image/png;base64,'+'A'.repeat(200000))].every(x=>x===null)`));

  console.log('Screen share');
  await H.share(alex);
  // Wait for frames rather than counting them in a fixed time: a still screen sends few, and a busy machine fewer
  const framesFrom = async (w, name) => { let x; for (let i = 0; i < 20; i++) { x = await H.videoIn(w, name); if (x.frames > 10) break; await sleep(250); } return x; };
  const v = await framesFrom(sam, 'Alex');
  check('Sam receives Alex\'s screen', v.frames > 10 && v.width >= 1280, `${v.frames} frames, ${v.width}px wide`);
  await run(alex, `Promise.all([...S.peers.values()].map((p) => callStats(p))).then(() => true)`);
  const statLine = require('fs').readFileSync(require('path').join(H.app.getPath('userData'), 'logs', 'choopa.log'), 'utf8').split('\n').filter((l) => l.includes('video out (')).pop() || '';
  check('The log says what the share is sent at', /room to send \d+ kbps/.test(statLine) && /video out \([A-Z0-9]+[^)]*\): \d+x\d+ \d+ fps, \d+ kbps/.test(statLine), statLine.replace(/^.*app: /, '').slice(0, 200));
  check('Screen tile shown', (await run(sam, `document.querySelectorAll('#stage video').length`)) === 1);
  check('Everyone shows as a bubble above the screen', await run(sam, `!document.querySelector('#bubbles').classList.contains('hidden') && document.querySelectorAll('#bubbles .bubble').length === 3`));
  check('Own preview pauses while the window isn\'t focused', await run(alex, `document.querySelector('.tile[data-id="me"]').classList.contains('paused') === !document.hasFocus()`));
  await run(alex, 'setHidePreview(true)');
  check('…and can be hidden for good', await run(alex, `(()=>{const t=document.querySelector('.tile[data-id="me"]');return t.classList.contains('paused') && !t.querySelector('video').srcObject})()`));
  const before = (await H.videoIn(sam, 'Alex')).frames;
  await sleep(1500);
  const v2 = await H.videoIn(sam, 'Alex');
  check('Hiding the preview doesn\'t stop the share', v2.frames > before, `${before} → ${v2.frames} frames`);
  await run(alex, 'setHidePreview(false)');
  await run(sam, 'S.navHidden = true; renderSides()'); await sleep(900);
  // (the real mouse pointer may be over this window's left edge, which slides it back out, so check the mode)
  check('Hidden sidebar slides away', await run(sam, `getComputedStyle(document.querySelector('#nav')).position==='absolute' && document.querySelector('#nav').matches('#main.nav-hidden #nav') && getComputedStyle(document.querySelector('#nav-edge')).display==='block'`));
  await run(sam, 'S.navHidden = false; renderSides()');
  await H.click(sam, '.tile .tools button[title^="Focus"]'); await sleep(2500);
  check('Theater mode hides the side panel', await run(sam, `getComputedStyle(document.querySelector('#nav')).display==='none'`));
  check('Talking overlay visible in theater', await run(sam, `getComputedStyle(document.querySelector('.tile.focused .talkers')).display==='flex'`));
  // (the fake mic clip has pauses, so give it a moment to catch two people at once)
  await H.waitFor(sam, `document.querySelectorAll('.tile.focused .talker:not(.out)').length >= 2`, 5000);
  const talkers = await run(sam, `[...document.querySelectorAll('.tile.focused .talker:not(.out) .tname')].map(t=>t.textContent)`);
  const dbg = talkers.length >= 2 ? '' : ' | ' + await run(sam, `JSON.stringify({talking:[...talking.keys()].map(talkerInfo).map(x=>x&&x.label), me:S.meSpeaking, open:Mic.open, db:Math.round(Mic.db), muted:S.muted, mic:!!S.micStream, ctx:Mic.ctx&&Mic.ctx.state, peers:[...S.peers.values()].map(p=>[p.name,p.speaking,p.localMute,p.volume])})`);
  check('Overlay lists people talking', talkers.length >= 2, talkers.join(', ') + dbg);
  await H.click(sam, '.tile .tools button[title^="Fullscreen"]'); await sleep(1500);
  const fsInfo = await run(sam, `(()=>{const f=document.fullscreenElement;if(!f)return null;const v=f.querySelector('video').getBoundingClientRect();return {w:Math.round(v.width),h:Math.round(v.height),vw:innerWidth,vh:innerHeight}})()`);
  check('Fullscreen video fits the screen', !!fsInfo && fsInfo.w <= fsInfo.vw && fsInfo.h <= fsInfo.vh, fsInfo && `${fsInfo.w}x${fsInfo.h} in ${fsInfo.vw}x${fsInfo.vh}`);
  await run(sam, 'document.exitFullscreen()'); await sleep(800);
  sam.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); await sleep(400);
  check('Esc leaves theater mode', await run(sam, `!document.querySelector('#main').classList.contains('theater')`));

  console.log('Late joiner & leaving');
  const lena = await H.newWindow();
  await H.boot(lena, 'Lena', p);
  await H.approve(sam, lena, 'Lena');
  await sleep(300);
  await H.joinCallOf(lena, 'Alex', 6000);
  const lv = await H.videoIn(lena, 'Alex');
  check('Late joiner sees the existing share', lv.frames > 10, `${lv.frames} frames`);
  check('Late joiner gets existing pictures', (await run(lena, `[...S.peers.values()].filter(p=>p.avatar).length`)) === 2);
  await run(lena, `document.querySelector('#btn-leave').click()`); await sleep(1200);
  check('Others drop the person who left', (await run(sam, 'S.peers.size')) === 2);
  check('Leaving goes back to the friends view', await run(lena, `S.view !== 'call' && !S.call`));

  console.log('Strangers');
  const bad = await H.newWindow();
  await H.boot(bad, 'Mallory', p);
  const code = await run(bad, 'Net.detail');
  await H.waitFor(sam, `S.admin.requests.some(r=>r.name==='Mallory')`);
  check('Host sees the same code as the stranger', (await run(sam, `S.admin.requests.find(r=>r.name==='Mallory').code`)) === code, code);
  await run(sam, `decide(S.admin.requests.find(r=>r.name==='Mallory').id, false)`);
  check('Denied stranger is shut out', await H.waitFor(bad, `Net.status === 'blocked'`));
  check('…and never shows up as a friend', !(await run(sam, `[...S.users.values()].some(u=>u.name==='Mallory')`)));

  H.finish();
});
