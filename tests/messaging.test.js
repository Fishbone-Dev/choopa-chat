// Direct messages (end-to-end encrypted, delivered later if someone is offline,
// kept across restarts), pictures / GIFs / files, emoji, call chat attachments,
// declining and missed calls, removing a friend.
process.env.CHOOPA_TEST_UPDATES = '1'; // updates download and verify, but don't install
const H = require('./harness');
H.setup({ fakeAudioFile: H.SPEECH });
const { check, run, sleep, waitFor } = H;
const fs = require('fs');
const path = require('path');

// Bytes → `new File(...)` inside a window
const fileJs = (bytes, name, type) => `new File([new Uint8Array(${JSON.stringify([...bytes])})], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} })`;
const GIF = Buffer.from('R0lGODlhAgACAIAAAP8AAAAA/ywAAAAAAgACAAACAoRRADs=', 'base64');

H.app.whenReady().then(async () => {
  const p = H.nextPort();
  const sam = await H.mainWindow(), alex = await H.newWindow(), jo = await H.newWindow();
  const [imgA] = H.testImages();
  await H.boot(sam, 'Sam', p, { host: true });
  check('Host starts its server and connects to it', await run(sam, `store.get('hosting') === true && Net.status === 'online'`));
  await run(sam, `location.href = 'file:///etc/hostname'`); await sleep(500);
  check('The window can\'t be navigated away from the app', await run(sam, `location.href.startsWith('app://choopa/')`));
  await H.boot(alex, 'Alex', p); await H.approve(sam, alex, 'Alex');
  await H.boot(jo, 'Jo', p); await H.approve(sam, jo, 'Jo');
  await sleep(500);
  const joId = await H.idOf(alex, 'Jo'), alexId = await H.idOf(jo, 'Alex');
  const lastBodies = (w) => run(w, `[...document.querySelectorAll('#dm-messages .msg .body')].map(b=>b.textContent)`);

  console.log('Direct messages');
  await run(alex, `openConversation(${JSON.stringify(joId)}); sendDmText('the secret word is pineapple 🍍')`);
  check('Jo gets an unread count', await waitFor(jo, `S.unreadDm.get(${JSON.stringify(alexId)}) === 1`));
  check('…shown in the friends list', await waitFor(jo, `document.querySelector('#friends .unread')?.textContent === '1'`));
  await run(jo, `openConversation(${JSON.stringify(alexId)})`);
  check('Jo reads the message', await waitFor(jo, `[...document.querySelectorAll('#dm-messages .body')].some(b=>b.textContent.includes('pineapple'))`));
  check('Opening it clears the count', await run(jo, `!S.unreadDm.get(${JSON.stringify(alexId)})`));
  check('Sender sees it delivered', await waitFor(alex, `!document.querySelector('#dm-messages .msg.pending')`));
  await sleep(800); // let the server save
  const dmDir = path.join(H.app.getPath('userData'), 'server', 'dms');
  const stored = fs.readdirSync(dmDir).map((f) => fs.readFileSync(path.join(dmDir, f), 'utf8')).join('');
  check('Server only stores ciphertext', stored.length > 0 && !stored.includes('pineapple'));

  console.log('Offline delivery');
  await run(jo, `Net.drop(); Net.setStatus('offline', 99)`);
  await waitFor(alex, `S.users.get(${JSON.stringify(joId)}).online === false`);
  check('Alex sees Jo go offline', await run(alex, `document.querySelector('#dm-head .dm-status').textContent.startsWith('Offline')`));
  await run(alex, `sendDmText('are you there?')`);
  await run(alex, `callUser(${JSON.stringify(joId)})`); // also leaves Jo a missed call (counted below)
  check('Calling someone offline says so', await waitFor(alex, `[...document.querySelectorAll('.toast')].some(t=>t.textContent.includes('Jo is offline'))`, 3000));
  check('…and lets go of the microphone', await waitFor(alex, '!S.micStream && !Mic.raw && !S.call', 3000));
  await sleep(500);
  await run(jo, `showView('empty'); Net.connect()`);
  check('Message and missed call wait for Jo and are counted', await waitFor(jo, `S.unreadDm.get(${JSON.stringify(alexId)}) === 2 && S.missed.has(${JSON.stringify(alexId)})`));
  await run(jo, `openConversation(${JSON.stringify(alexId)})`);
  await waitFor(jo, `document.querySelectorAll('#dm-messages .msg .body').length >= 2`);
  check('…and shows up in order', JSON.stringify((await lastBodies(jo)).slice(-2)) === JSON.stringify(['the secret word is pineapple 🍍', 'are you there?']));

  console.log('Pictures, GIFs, files');
  await run(alex, `sendDmFiles([${fileJs(fs.readFileSync(imgA), 'photo.png', 'image/png')}])`);
  check('Picture arrives and loads', await waitFor(jo, `[...document.querySelectorAll('#dm-messages .att-image img')].some(i=>i.naturalWidth>0)`, 10000));
  await run(alex, `sendDmFiles([${fileJs(GIF, 'party.gif', 'image/gif')}])`);
  check('GIF arrives and loads', await waitFor(jo, `[...document.querySelectorAll('#dm-messages .att-image img')].filter(i=>i.naturalWidth>0).length === 2`, 10000));
  const big = require('crypto').randomBytes(600 * 1024); // more than one chunk
  await run(alex, `sendDmFiles([new File([new Uint8Array(${JSON.stringify([...big])})], 'notes.bin', { type: 'application/octet-stream' })])`);
  check('File card shown', await waitFor(jo, `[...document.querySelectorAll('#dm-messages .att-file .att-name')].some(n=>n.textContent==='notes.bin')`, 15000));
  const got = await run(jo, `(async()=>{const m=conv(${JSON.stringify(alexId)}).msgs.find(m=>m.file&&m.file.name==='notes.bin');Files.urls.delete(m.file.fid);await FileCache.open();
    const u=await Files.get(m.file);const b=new Uint8Array(await (await fetch(u)).arrayBuffer());let h=0;for(const x of b)h=(h*31+x)>>>0;return {n:b.length,h}})()`);
  let h = 0; for (const x of big) h = (h * 31 + x) >>> 0;
  check('Multi-chunk file arrives intact', got.n === big.length && got.h === h, `${got.n} bytes`);
  const onDisk = fs.readdirSync(path.join(H.app.getPath('userData'), 'server', 'files'));
  check('Server holds the files encrypted', onDisk.length === 3 && !fs.readFileSync(path.join(H.app.getPath('userData'), 'server', 'files', onDisk[0])).includes(Buffer.from('GIF89a')));

  console.log('Emoji');
  await H.click(jo, '#dm-form .emoji-btn'); await sleep(300);
  check('Picker opens', await run(jo, 'Emoji.isOpen()'));
  await run(jo, `const s=document.querySelector('.emoji-search');s.value='pizza';s.dispatchEvent(new Event('input'))`); await sleep(100);
  await H.click(jo, '.emoji-grid button');
  check('Search + click inserts the emoji', (await run(jo, `document.querySelector('#dm-input').value`)) === '🍕');
  await run(jo, `document.querySelector('#dm-form').requestSubmit()`);
  check('Emoji-only message is shown big', await waitFor(alex, `[...document.querySelectorAll('#dm-messages .body.jumbo')].some(b=>b.textContent==='🍕')`));

  console.log('History');
  const loaded = new Promise((r) => jo.webContents.once('did-finish-load', r));
  jo.webContents.reload(); await loaded;
  await waitFor(jo, `Net.status === 'online'`);
  await run(jo, `openConversation(${JSON.stringify(alexId)})`);
  check('Messages are still there after restarting', await waitFor(jo, `document.querySelectorAll('#dm-messages .msg').length === 7`), await run(jo, `document.querySelectorAll('#dm-messages .msg').length`));
  check('Pictures come from the local cache', await waitFor(jo, `[...document.querySelectorAll('#dm-messages .att-image img')].filter(i=>i.naturalWidth>0).length === 2`, 5000));

  console.log('Deleting messages');
  const filesDir = path.join(H.app.getPath('userData'), 'server', 'files');
  const jid = JSON.stringify(joId), aid = JSON.stringify(alexId);
  await run(jo, `Net.send({ t: 'dm-del', with: ${aid}, mid: conv(${aid}).msgs.find(m=>m.text.includes('pineapple')).mid })`); await sleep(600);
  check('Nobody can delete someone else\'s message', await run(jo, `conv(${aid}).msgs.some(m=>m.text.includes('pineapple'))`));
  await run(alex, `deleteDm(${jid}, conv(${jid}).msgs.find(m=>m.text.includes('pineapple')))`);
  check('Deleting a message removes it for both', await waitFor(jo, `![...document.querySelectorAll('#dm-messages .body')].some(b=>b.textContent.includes('pineapple'))`) &&
    await waitFor(alex, `!conv(${jid}).msgs.some(m=>m.text.includes('pineapple'))`));
  await run(alex, `deleteDm(${jid}, conv(${jid}).msgs.find(m=>m.file&&m.file.name==='photo.png'))`);
  check('Deleting a picture deletes the file on the server', await waitFor(jo, `document.querySelectorAll('#dm-messages .att-image').length === 1`) && (await sleep(800), fs.readdirSync(filesDir).length === 2));
  const jo2 = new Promise((r) => jo.webContents.once('did-finish-load', r));
  jo.webContents.reload(); await jo2;
  await waitFor(jo, `Net.status === 'online'`);
  await run(jo, `openConversation(${aid})`);
  check('…and it stays deleted', await waitFor(jo, `document.querySelectorAll('#dm-messages .msg').length === 5`), await run(jo, `document.querySelectorAll('#dm-messages .msg').length`));

  console.log('Calls: decline, missed, call chat');
  await H.call(alex, 'Jo');
  await waitFor(jo, '!!S.incoming');
  await run(jo, 'answerCall(false)');
  check('…with a note', await waitFor(alex, `[...document.querySelectorAll('.toast')].some(t=>t.textContent.includes('Jo declined'))`, 3000));
  check('Declining ends the caller\'s lonely call', await waitFor(alex, '!S.call', 4000));
  await H.call(alex, 'Jo');
  await waitFor(jo, '!!S.incoming');
  await run(alex, 'leaveCall()');
  check('Hanging up stops the ringing', await waitFor(jo, '!S.incoming', 3000));
  check('…and Jo sees a missed call', await waitFor(jo, `[...document.querySelectorAll('.toast')].some(t=>t.textContent.includes('Missed call from Alex'))`, 3000));
  await H.call(alex, 'Jo');
  await waitFor(jo, '!!S.incoming');
  await H.joinCallOf(jo, 'Alex', 1500); // "Join their call" instead of Answer
  check('Joining instead of answering stops the ringing', await run(jo, `!S.incoming && Tones.kind !== 'ring' && document.querySelector('#ring').classList.contains('hidden')`));
  await run(jo, 'leaveCall()'); await sleep(1500);
  await run(jo, `startMic = async () => null; true`); // a PC without a microphone
  await H.call(alex, 'Jo');
  await H.answer(jo, 5000);
  check('Someone without a mic still connects', (await H.connections(jo)).join() === 'connected', (await H.connections(jo)).join());
  const rms = await H.heardRms(jo, 'Alex');
  check('…and hears the others', rms > 0.005, rms.toFixed(3));
  await run(alex, `sendCallFiles([${fileJs(fs.readFileSync(imgA), 'shot.png', 'image/png')}])`);
  check('Picture in call chat arrives', await waitFor(jo, `[...document.querySelectorAll('#messages .att-image img')].some(i=>i.naturalWidth>0)`, 10000));
  await run(alex, `(async()=>{const c=document.createElement('canvas');c.width=1600;c.height=700;const b=await new Promise(r=>c.toBlob(r));await sendCallFiles([new File([b],'wide.png',{type:'image/png'})]);})()`);
  await waitFor(jo, `document.querySelectorAll('#messages .att-image').length === 2`, 10000);
  check('A wide picture fits inside the call chat', await run(jo, `(()=>{const m=document.querySelector('#messages'), a=[...document.querySelectorAll('#messages .att-image')].pop();
    return a.getBoundingClientRect().right <= m.getBoundingClientRect().right && m.scrollWidth <= m.clientWidth})()`));
  const before = fs.readdirSync(filesDir).length;
  await run(alex, `deleteCallMsg([...document.querySelectorAll('#messages .msg.mine')].pop())`);
  check('Deleting a call chat message removes it for others', await waitFor(jo, `document.querySelectorAll('#messages .att-image').length === 1`));
  check('…along with its file', (await sleep(800), fs.readdirSync(filesDir).length === before - 1));
  await run(alex, 'leaveCall()');
  await sleep(1000);

  console.log('App updates');
  const os = require('os');
  const pkgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'choopa-upd-'));
  const fake = require('crypto').randomBytes(700 * 1024);
  fs.writeFileSync(path.join(pkgDir, 'ChoopaChat-99.0.0.AppImage'), fake);
  const srv = H.main().hostServer();
  await srv.publishUpdate(path.join(pkgDir, 'ChoopaChat-99.0.0.AppImage'));
  check('Everyone is offered the new version', await waitFor(alex, `Updater.state === 'offered' && !document.querySelector('#update-bar').classList.contains('hidden')`) &&
    await waitFor(jo, `Updater.state === 'offered'`));
  await run(alex, 'Updater.start()');
  check('Update downloads and passes the signature check', await waitFor(alex, `Updater.state === 'ready'`, 15000));
  const dl = path.join(os.tmpdir(), 'ChoopaChat-update-99.0.0.AppImage');
  check('…and arrives intact', fs.existsSync(dl) && fs.readFileSync(dl).equals(fake));
  const bar = (w) => run(w, `(() => { const b = document.querySelector('#update-bar'); return b.classList.contains('hidden') ? 'hidden' : b.textContent + ' [' + [...b.querySelectorAll('button')].map(x => x.textContent).join(',') + ']'; })()`);
  check('It waits for a restart instead of restarting by itself', (await bar(alex)).includes('Restart now') && await run(alex, `Updater.state === 'ready'`), await bar(alex));
  await H.call(alex, 'Sam'); await H.answer(sam);
  await sleep(300);
  await waitFor(alex, `[...S.peers.values()].some(p => p.conn === 'connected')`);
  await sleep(1500);
  await run(alex, `callStats([...S.peers.values()][0]).then(() => true)`);
  check('During a call, restarting says it leaves the call', (await bar(alex)).includes('[Leave call & restart,Later]') && (await bar(alex)).includes('takes you out of the call'), await bar(alex));
  await H.click(alex, '#update-bar .up-btns button.primary');
  check('…and pressing it leaves the call before restarting', await waitFor(alex, '!S.call') && await waitFor(sam, '!S.call'));
  await waitFor(alex, `Updater.state === 'ready'`); // tests don't really install, so it's back to ready
  check('Outside a call it\'s a plain restart again', await waitFor(alex, `document.querySelector('#update-bar').textContent.includes('Restart now')`), await bar(alex));
  await H.click(alex, '#update-bar .up-btns button.ghost'); await sleep(300);
  check('"Later" hides it', (await bar(alex)) === 'hidden');
  // A newer version comes out before the waiting one was installed
  fs.writeFileSync(path.join(pkgDir, 'ChoopaChat-99.0.1.AppImage'), fake);
  await srv.publishUpdate(path.join(pkgDir, 'ChoopaChat-99.0.1.AppImage'));
  check('A newer version replaces the one waiting to install', await waitFor(alex, `Updater.state === 'offered' && Updater.offer.version === '99.0.1' && !document.querySelector('#update-bar').classList.contains('hidden')`));
  check('…and the old download is thrown away', !fs.existsSync(dl));
  fs.rmSync(dl, { force: true });
  const dl2 = path.join(os.tmpdir(), 'ChoopaChat-update-99.0.1.AppImage');
  // Someone swaps the file and its hash, but can't sign it
  const updBin = path.join(H.app.getPath('userData'), 'server', 'updates', 'linux.bin');
  const evil = Buffer.from(fake); evil[1000] ^= 0xff; fs.writeFileSync(updBin, evil);
  srv.updates().linux.sha256 = require('crypto').createHash('sha256').update(evil).digest('hex');
  await run(jo, `Updater.onOffer(${JSON.stringify(srv.updates().linux)}); Updater.start()`);
  check('A tampered update is refused', await waitFor(jo, `Updater.state === 'offered' && [...document.querySelectorAll('.toast')].some(t=>t.textContent.includes("didn't match"))`, 15000));
  check('…and thrown away', !fs.existsSync(dl2));
  fs.writeFileSync(path.join(pkgDir, 'ChoopaChat-0.0.1.AppImage'), fake);
  await srv.publishUpdate(path.join(pkgDir, 'ChoopaChat-0.0.1.AppImage'));
  await sleep(800);
  const fresh = await H.newWindow(); await H.boot(fresh, 'Kim', p); await H.approve(sam, fresh, 'Kim'); await sleep(800);
  check('Older versions aren\'t offered', await run(fresh, `Updater.state === 'idle' && document.querySelector('#update-bar').classList.contains('hidden')`));
  check('Files that aren\'t installers are refused', await srv.publishUpdate(path.join(pkgDir, 'x')).then(() => false, () => true));
  // Code updates: just the app's own code, for apps on the same Electron
  const major = process.versions.electron.split('.')[0];
  const packBytes = require('crypto').randomBytes(300 * 1024);
  const pack = path.join(pkgDir, 'code.pack');
  fs.writeFileSync(pack, packBytes);
  await srv.publishCode(pack, '99.5.0', String(Number(major) + 1));
  await sleep(800);
  check('A code update for another Electron isn\'t offered', await run(alex, `Updater.offer.version !== '99.5.0'`));
  await srv.publishCode(pack, '99.5.0', major);
  check('A code update for this Electron is offered, with its size', await waitFor(alex, `Updater.state === 'offered' && Updater.offer.platform === 'code' && Updater.offer.version === '99.5.0'`) &&
    (await bar(alex)).includes('300 KB'), await bar(alex));
  await run(alex, 'Updater.start()');
  check('…downloads and passes the signature check', await waitFor(alex, `Updater.state === 'ready'`, 15000));
  const dlCode = path.join(os.tmpdir(), 'ChoopaChat-update-99.5.0.pack');
  check('…and arrives intact', fs.existsSync(dlCode) && fs.readFileSync(dlCode).equals(packBytes));
  H.main().installCode(dlCode, '99.5.0', major);
  const codeDir = path.join(H.app.getPath('userData'), 'code');
  check('Installing it puts it where the app starts it from', require('original-fs').readFileSync(path.join(codeDir, '99.5.0.asar')).equals(packBytes) &&
    JSON.parse(fs.readFileSync(path.join(codeDir, 'current.json'), 'utf8')).version === '99.5.0' && !fs.existsSync(dlCode));
  require('original-fs').rmSync(codeDir, { recursive: true, force: true });
  fs.writeFileSync(path.join(pkgDir, 'ChoopaChat-99.6.0.AppImage'), fake);
  await srv.publishUpdate(path.join(pkgDir, 'ChoopaChat-99.6.0.AppImage'));
  await waitFor(fresh, `Updater.offer && Updater.offer.version === '99.6.0'`);
  await srv.publishCode(pack, '99.6.0', major);
  check('Of the same version, the small code update is the one offered', await waitFor(fresh, `Updater.offer.version === '99.6.0' && Updater.offer.platform === 'code'`));

  console.log('Log file');
  const logFile = path.join(H.app.getPath('userData'), 'logs', 'choopa.log');
  const logText = fs.readFileSync(logFile, 'utf8');
  check('The app keeps a log file', logText.includes('starting'));
  check('The host\'s log says who connected, with their version', /server: Alex \([0-9a-f]{16}\) connected from this PC: Choopa Chat \d+\.\d+\.\d+ on linux/.test(logText) && /server: join request from this PC: Jo/.test(logText));
  check('Calls log how people connected and the audio setup', /peer [0-9a-f]{16}: connected via /.test(logText) && /audio \(joined a call\): mic "/.test(logText));
  check('Update downloads are in the host\'s log', /server: sending update 99\.0\.0 to Alex .*MB/.test(logText) && /server: sent update 99\.0\.0 to Alex in \d+ s/.test(logText) && /server: sent update 99\.5\.0 \(small\) to Alex/.test(logText));
  check('…and call quality', /peer [0-9a-f]{16}: .*ping \d+ ms.*audio in: loss [\d.]+%, jitter \d+ ms, filled in [\d.]+%/.test(logText));
  const aliceId = await H.idOf(sam, 'Alex');
  await run(alex, "document.querySelector('#send-log').click(); true");
  await sleep(1000);
  await run(sam, `openConversation(${JSON.stringify(aliceId)}); true`);
  const sent = `conv(${JSON.stringify(aliceId)}).msgs.find(m=>m.file&&/^choopa-log-Alex-.*\\.txt$/.test(m.file.name))`;
  check('"Send my log to the host" arrives as a file in the host\'s DM', await waitFor(sam, `!!${sent}`, 10000));
  check('…with the log in it', await run(sam, `(async()=>{const m=${sent};const t=await (await fetch(await Files.get(m.file))).text();return t.includes('connection: online')||t.includes('starting')})()`));
  await run(sam, 'openSettings()');
  check('The host\'s button opens the folder instead', await run(sam, `document.querySelector('#send-log').textContent`) === 'Open the log folder');
  console.log('Connection test');
  const rowOf = (name) => `[...document.querySelectorAll('#members .member')].find(r => r.querySelector('.mn').textContent === ${JSON.stringify(name)})`;
  await run(sam, `${rowOf('Alex')}.querySelector('button').click(); true`);
  check('The host can test a friend\'s connection from Settings', await waitFor(sam, `${rowOf('Alex')}.querySelector('.ms').textContent.includes('testing')`, 3000));
  check('…and sees the loss each way and the ping', await waitFor(sam, `/to you 0% lost, to them 0% lost, ping \\d+–\\d+ ms/.test(${rowOf('Alex')}.querySelector('.ms').textContent)`, 25000),
    await run(sam, `${rowOf('Alex')}.querySelector('.ms').textContent`));
  check('…which also goes in the log', /server: connection test with Alex: to this PC 0\.0% lost \(200 of 200\)/.test(fs.readFileSync(logFile, 'utf8')));
  await run(sam, "document.querySelector('#settings').classList.add('hidden'); true");

  console.log('Removing a friend');
  await run(sam, `Net.send({ t: 'remove', id: ${JSON.stringify(joId)} })`);
  check('Removed friend is told', await waitFor(jo, `Net.status === 'removed'`));
  check('…and disappears from everyone\'s list', await waitFor(alex, `!S.users.has(${JSON.stringify(joId)})`));
  H.finish();
});
