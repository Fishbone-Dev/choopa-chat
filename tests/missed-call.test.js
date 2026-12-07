// Missed calls stay visible in the app: a card in the left panel, a marker on the
// friend, an entry in the conversation; they survive a restart and clear when seen.
const H = require('./harness');
H.setup({ fakeAudioFile: H.SPEECH });
const { check, run, sleep } = H;

H.app.whenReady().then(async () => {
  const p = H.nextPort();
  const sam = await H.mainWindow(), alex = await H.newWindow();
  await H.boot(sam, 'Sam', p, { host: true });
  await H.boot(alex, 'Alex', p);
  await H.approve(sam, alex, 'Alex');
  await sleep(500);

  const reload = async (w) => {
    const loaded = new Promise((r) => w.webContents.once('did-finish-load', r));
    w.webContents.reload();
    await loaded;
    await H.waitFor(w, `typeof Net !== 'undefined' && Net.status === 'online'`);
    await sleep(300);
  };
  const card = (w) => run(w, `[...document.querySelectorAll('#missed .missed-card')].map(c => c.querySelector('.mc-title').textContent + ' | ' + c.querySelector('.mc-sub').textContent)`);

  console.log('Ringing nobody answers');
  await H.call(alex, 'Sam');
  check('Sam rings', await H.waitFor(sam, '!!S.incoming'));
  await H.leave(alex); // Alex gives up
  check('Card appears for Sam', await H.waitFor(sam, `document.querySelectorAll('#missed .missed-card').length === 1`), (await card(sam)).join());
  check('Friend row shows the missed-call marker', await run(sam, `!!document.querySelector('.friend.has-missed .f-missed')`));
  check('Unread badge counts it', await run(sam, `S.unreadDm.get([...S.users.values()].find(u=>u.name==='Alex').id) === 1`));
  check('Alex (the caller) gets no card', await run(alex, `document.querySelector('#missed').classList.contains('hidden')`));

  console.log('Persisting');
  await H.call(alex, 'Sam'); await H.waitFor(sam, '!!S.incoming'); await H.leave(alex);
  await sleep(600);
  await reload(sam);
  const after = await card(sam);
  check('Card survives a restart and counts both calls', after.length === 1 && after[0].startsWith('2 missed calls'), after.join());

  console.log('In the conversation');
  await run(sam, `openConversation([...S.users.values()].find(u=>u.name==='Alex').id)`);
  await H.waitFor(sam, `document.querySelectorAll('#dm-messages .call-entry').length === 2`);
  const entries = await run(sam, `[...document.querySelectorAll('#dm-messages .call-entry .ce-text')].map(e => e.textContent)`);
  check('Conversation shows both missed calls', entries.length === 2 && entries.every((t) => t === 'Missed call from Alex'), entries.join(' / '));
  check('Each has a Call back button', await run(sam, `document.querySelectorAll('#dm-messages .call-entry button').length === 2`));
  check('Opening the conversation clears the card', await H.waitFor(sam, `document.querySelector('#missed').classList.contains('hidden')`));
  await run(alex, `openConversation([...S.users.values()].find(u=>u.name==='Sam').id)`);
  await H.waitFor(alex, `document.querySelectorAll('#dm-messages .call-entry').length === 2`);
  check('Caller sees "No answer" entries', (await run(alex, `document.querySelector('#dm-messages .call-entry .ce-text').textContent`)) === 'You called Sam. No answer.');
  await reload(sam);
  check('…and it stays cleared after a restart', await run(sam, `document.querySelector('#missed').classList.contains('hidden')`));

  console.log('Dismiss and call back');
  await run(sam, `showView('empty')`); // not looking at Alex's messages any more
  await H.call(alex, 'Sam'); await H.waitFor(sam, '!!S.incoming'); await H.leave(alex);
  await H.waitFor(sam, `document.querySelectorAll('#missed .missed-card').length === 1`);
  // Buttons must be drawn properly: icon inside the button, not squeezed by the general button padding
  const layout = await run(sam, `[...document.querySelectorAll('#missed .mc-back, #missed .mc-x')].map(b => {
    const r = b.getBoundingClientRect(), i = b.querySelector('svg').getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), iconW: Math.round(i.width),
      inside: i.left >= r.left && i.right <= r.right && i.top >= r.top && i.bottom <= r.bottom, pad: getComputedStyle(b).paddingLeft };
  })`);
  check('Card buttons are round with their icons inside', layout.length === 2 && layout.every((b) => b.w === b.h && b.inside && b.iconW >= 10 && b.pad === '0px'), JSON.stringify(layout));
  await H.click(sam, '#missed .mc-x'); await sleep(300); // real mouse clicks from here on
  check('Dismiss hides the card', await run(sam, `document.querySelector('#missed').classList.contains('hidden')`));
  await reload(sam);
  check('…and it stays dismissed after a restart', await run(sam, `document.querySelector('#missed').classList.contains('hidden')`));

  console.log('Calling back');
  await H.call(alex, 'Sam'); await H.waitFor(sam, '!!S.incoming'); await H.leave(alex);
  await H.waitFor(sam, `document.querySelectorAll('#missed .missed-card').length === 1`);
  await run(alex, 'Net.ws && Net.ws.close()'); // Alex goes offline
  check('Call back button greys out while the caller is offline', await H.waitFor(sam, `document.querySelector('#missed .mc-back.off')`));
  await H.click(sam, '#missed .mc-back'); await sleep(500);
  check('…and pressing it keeps the card', await run(sam, `document.querySelectorAll('#missed .missed-card').length === 1 && !S.call`));
  await run(alex, 'Net.connect()');
  check('Button comes back when they do', await H.waitFor(sam, `document.querySelector('#missed .mc-back:not(.off)')`));
  await H.click(sam, '#missed .mc-back');
  check('Call back rings the caller', await H.waitFor(alex, '!!S.incoming'));
  check('…and removes the card', await run(sam, `document.querySelector('#missed').classList.contains('hidden')`));
  await H.answer(alex, 3000);
  const c = await H.connections(sam);
  check('Call back connects', c[0] === 'connected', c.join());

  H.finish();
});
