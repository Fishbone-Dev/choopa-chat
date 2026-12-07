// Group chat, reactions and asking to join a call, in the real app with real clicks.
const H = require('./harness');
H.setup({ fakeAudioFile: H.SPEECH });
const { check, run, sleep, waitFor } = H;

H.app.whenReady().then(async () => {
  const p = H.nextPort();
  const sam = await H.mainWindow(), alex = await H.newWindow(), jo = await H.newWindow();
  await H.boot(sam, 'Sam', p, { host: true });
  await H.boot(alex, 'Alex', p);
  await H.boot(jo, 'Jo', p);
  await H.approve(sam, alex, 'Alex');
  await H.approve(sam, jo, 'Jo');
  await sleep(600);

  const texts = (w) => run(w, `[...document.querySelectorAll('#dm-messages .msg .body')].map(b => b.textContent)`);
  const chips = (w, text) => run(w, `(() => { const m = [...document.querySelectorAll('#dm-messages .msg')].find(x => x.querySelector('.body')?.textContent === ${JSON.stringify(text)});
    return m ? [...m.querySelectorAll('.react')].map(r => r.textContent + (r.classList.contains('mine') ? '*' : '')).join(' ') : null; })()`);
  const send = (w, text) => run(w, `sendDmText(${JSON.stringify(text)})`);

  console.log('Group chat');
  check('Everyone has the group chat at the top of the list', await run(jo, `!document.querySelector('#group-row').classList.contains('hidden') && document.querySelector('#group-row .fname').textContent === 'Group chat'`));
  await H.click(alex, '#group-row'); await sleep(300);
  check('Clicking it opens the group chat', await run(alex, `S.view === 'dm' && S.dm === 'group' && document.querySelector('#dm-head .dm-name').textContent === 'Group chat'`));
  await send(alex, 'anyone up for a game?');
  check('Everyone gets the message, decrypted', await waitFor(sam, `S.unreadDm.get('group') === 1`) && await waitFor(jo, `S.unreadDm.get('group') === 1`));
  check('…and the group row shows it as unread', (await run(jo, `document.querySelector('#group-row .unread')?.textContent`)) === '1');
  await H.click(jo, '#group-row'); await sleep(500);
  check('Opening it shows the message and clears the count', (await texts(jo)).includes('anyone up for a game?') && !(await run(jo, `S.unreadDm.get('group')`)));
  await run(sam, `openConversation('group')`); await sleep(300);
  await send(sam, 'in 10');
  await send(jo, 'me too');
  check('Replies arrive for everyone', await waitFor(alex, `[...document.querySelectorAll('#dm-messages .body')].map(b=>b.textContent).join('|') === 'anyone up for a game?|in 10|me too'`), (await texts(alex)).join('|'));
  check('Names show who said what', (await run(alex, `[...document.querySelectorAll('#dm-messages .msg .meta b')].map(b=>b.textContent).join()`)) === 'Alex,Sam,Jo');
  await run(jo, `sendDmFiles([new File([new Uint8Array(3000).fill(7)], 'notes.txt', { type: 'text/plain' })])`);
  check('Files work in the group too', await waitFor(alex, `[...document.querySelectorAll('#dm-messages .att')].some(a => a.textContent.includes('notes.txt'))`, 8000));

  console.log('Muting the group chat');
  await run(jo, `showView('empty'); window.pings = 0; const s0 = sound, n0 = notify; sound = (k) => { pings++; s0(k); }; notify = (...a) => { pings++; n0(...a); }; true`);
  await H.click(jo, '#group-row'); await sleep(300); await run(jo, `showView('empty'); true`); await sleep(200);
  await run(jo, `document.querySelector('#group-row .fmute').id = 'gm'; true`);
  await H.click(jo, '#gm'); await sleep(300);
  check('The bell mutes it', await run(jo, `S.groupMuted && document.querySelector('#group-row').classList.contains('muted') && store.get('groupMuted') === true`));
  await send(alex, 'quiet one');
  await waitFor(jo, `S.unreadDm.get('group') === 1`); await sleep(300);
  check('Muted: still counted on the row, but no sound or notification', (await run(jo, 'pings')) === 0 && (await run(jo, `document.querySelector('#group-row .unread')?.textContent`)) === '1');

  console.log('@mentions');
  const type = async (w, str) => { for (const ch of str) { w.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await sleep(30); } };
  const key = (w, k) => { w.webContents.sendInputEvent({ type: 'keyDown', keyCode: k }); w.webContents.sendInputEvent({ type: 'keyUp', keyCode: k }); };
  await run(jo, `notify = ((n0) => (...a) => { window.lastNote = a[0]; return n0(...a); })(notify); true`);
  await H.click(alex, '#dm-input');
  await type(alex, 'dinner @J');
  check('Typing @ in the group chat lists people', await waitFor(alex, `!document.querySelector('#mention-pop').classList.contains('hidden') && document.querySelector('#mention-pop .mp-row.sel .mp-name').textContent === 'Jo'`));
  key(alex, 'Enter'); await sleep(200);
  check('Enter picks the name instead of sending', (await run(alex, `document.querySelector('#dm-input').value`)) === 'dinner @Jo ' && await run(alex, `document.querySelector('#mention-pop').classList.contains('hidden')`));
  await type(alex, 'ready?'); key(alex, 'Enter');
  check('A mention reaches Jo even with the group muted', await waitFor(jo, 'pings === 2') && (await run(jo, 'window.lastNote')) === 'Alex mentioned you', await run(jo, 'window.lastNote'));
  await run(jo, `openConversation('group')`); await sleep(400);
  check('…and the message is highlighted for Jo, with @Jo tagged', await run(jo, `(() => { const m = [...document.querySelectorAll('#dm-messages .msg')].find(x => x.querySelector('.body')?.textContent === 'dinner @Jo ready?');
    return !!m && m.classList.contains('mentioned') && m.querySelector('.mention')?.textContent === '@Jo'; })()`));
  check('Others see the tag but no highlight', await run(sam, `(() => { const m = [...document.querySelectorAll('#dm-messages .msg')].find(x => x.querySelector('.body')?.textContent === 'dinner @Jo ready?');
    return !!m && !m.classList.contains('mentioned') && !!m.querySelector('.mention'); })()`));
  await run(jo, `showView('empty'); window.pings = 0; true`);
  await run(jo, `document.querySelector('#group-row .fmute').id = 'gm'; true`);
  await H.click(jo, '#gm'); await sleep(300);
  await send(alex, 'loud one');
  check('Unmuted: sound and notification again', await waitFor(jo, 'pings === 2') && !(await run(jo, 'S.groupMuted')));
  await run(jo, `openConversation('group')`); await sleep(300);

  console.log('Reactions');
  // Hover button, emoji picker, real clicks
  const msgSel = (text) => `(() => [...document.querySelectorAll('#dm-messages .msg')].find(x => x.querySelector('.body')?.textContent === ${JSON.stringify(text)}))()`;
  await run(sam, `${msgSel('anyone up for a game?')}.querySelector('.react-add').id = 'ra'; true`);
  await H.click(sam, '#ra'); await sleep(300);
  check('The react button opens the emoji picker', await run(sam, `!document.querySelector('#emoji-pop').classList.contains('hidden')`));
  await run(sam, `document.querySelector('#emoji-pop .emoji-search').value = 'joy'; document.querySelector('#emoji-pop .emoji-search').dispatchEvent(new Event('input')); true`);
  await H.click(sam, '#emoji-pop .emoji-grid button'); await sleep(300);
  check('Picking an emoji reacts', await waitFor(alex, `${msgSel('anyone up for a game?')}?.querySelector('.react')?.textContent === '😂1'`), await chips(alex, 'anyone up for a game?'));
  check('…for everyone, marked as yours for you', (await chips(sam, 'anyone up for a game?')) === '😂1*' && await waitFor(jo, `${msgSel('anyone up for a game?')}?.querySelector('.react')`));
  await run(jo, `${msgSel('anyone up for a game?')}.querySelector('.react').id = 'rj'; true`);
  await H.click(jo, '#rj');
  check('Clicking a reaction adds yours', await waitFor(alex, `${msgSel('anyone up for a game?')}.querySelector('.react').textContent === '😂2'`));
  check('Hovering shows who reacted', (await run(alex, `${msgSel('anyone up for a game?')}.querySelector('.react').title`)) === 'Sam, Jo');
  await run(jo, `${msgSel('anyone up for a game?')}.querySelector('.react').id = 'rj'; true`);
  await H.click(jo, '#rj');
  check('Clicking it again takes yours back', await waitFor(alex, `${msgSel('anyone up for a game?')}.querySelector('.react').textContent === '😂1'`));
  const joMsg = await run(alex, `S.dm === 'group' && Convs.get('group').msgs.find(m => m.text === 'me too')`);
  await run(alex, `toggleReact('group', Convs.get('group').msgs.find(m => m.text === 'me too'), '❤️')`);
  await waitFor(jo, `${msgSel('me too')}?.querySelector('.react')`);
  check('A second reaction shows next to it', !!joMsg && (await chips(jo, 'me too')) === '❤️1');
  const loaded = new Promise((r) => jo.webContents.once('did-finish-load', r));
  jo.webContents.reload(); await loaded;
  await waitFor(jo, `Net.status === 'online'`); await run(jo, `openConversation('group')`);
  await waitFor(jo, `document.querySelectorAll('#dm-messages .msg .body').length === 3`);
  check('Messages and reactions are still there after a restart', (await chips(jo, 'anyone up for a game?')) === '😂1' && (await chips(jo, 'me too')) === '❤️1');

  console.log('Replies');
  const typeIn = async (w, str) => { for (const ch of str) { w.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await sleep(30); } };
  const press = (w, k) => { w.webContents.sendInputEvent({ type: 'keyDown', keyCode: k }); w.webContents.sendInputEvent({ type: 'keyUp', keyCode: k }); };
  await run(alex, `openConversation('group'); window.notes = []; notify = ((n0) => (...a) => { notes.push(a[0]); return n0(...a); })(notify); true`);
  await run(jo, `${msgSel('anyone up for a game?')}.querySelector('.reply-btn').id = 'rb'; true`);
  await H.click(jo, '#rb'); await sleep(200);
  check('The reply button opens a "Replying to" bar', (await run(jo, `document.querySelector('#dm-reply:not(.hidden) .rb-text')?.textContent`)) === 'Replying to Alex: anyone up for a game?');
  await typeIn(jo, 'count me in'); press(jo, 'Enter');
  const quote = (w, text) => run(w, `(() => { const m = ${msgSel(text)}; const q = m && m.querySelector('.reply-quote'); return q ? q.textContent : null; })()`);
  check('The reply shows a quote of the original for everyone', await waitFor(sam, `${msgSel('count me in')}?.querySelector('.reply-quote')`) && (await quote(sam, 'count me in')) === 'Alexanyone up for a game?', await quote(sam, 'count me in'));
  check('…the bar closes after sending', await run(jo, `document.querySelector('#dm-reply').classList.contains('hidden')`));
  check('Alex is told "Jo replied to you", and it\'s highlighted for Alex', await waitFor(alex, `notes.includes('Jo replied to you')`) && await waitFor(alex, `${msgSel('count me in')}?.classList.contains('mentioned')`), JSON.stringify(await run(alex, 'notes')));
  await run(sam, `${msgSel('count me in')}.querySelector('.reply-quote').id = 'rq'; true`);
  await H.click(sam, '#rq'); await sleep(200);
  check('Clicking the quote jumps to the original', await run(sam, `${msgSel('anyone up for a game?')}.classList.contains('flash')`));
  await run(sam, `${msgSel('in 10')}.querySelector('.reply-btn').click(); true`);
  await H.click(sam, '#dm-input'); press(sam, 'Escape'); await sleep(200);
  check('Esc cancels a reply', await run(sam, `document.querySelector('#dm-reply').classList.contains('hidden')`));

  console.log('Editing, typing, new messages');
  await H.click(alex, '#dm-input'); press(alex, 'Up'); await sleep(200);
  check('↑ in an empty box edits your last message', (await run(alex, `document.querySelector('#dm-input').value`)) === 'loud one' && await run(alex, `!document.querySelector('#dm-reply').classList.contains('hidden')`));
  press(alex, 'Escape'); await sleep(150);
  check('Esc cancels the edit', (await run(alex, `document.querySelector('#dm-input').value`)) === '' && await run(alex, `document.querySelector('#dm-reply').classList.contains('hidden')`));
  press(alex, 'Up'); await sleep(150);
  await typeIn(alex, ', sorry'); press(alex, 'Enter');
  const bodyOf = (text) => `[...document.querySelectorAll('#dm-messages .msg .body')].find(b => b.firstChild?.textContent === ${JSON.stringify(text)})`;
  check('The edit shows for everyone, marked (edited)', await waitFor(sam, `${bodyOf('loud one, sorry')}?.querySelector('.edited')?.textContent === '(edited)'`) &&
    !(await run(sam, `[...document.querySelectorAll('#dm-messages .body')].some(b => b.textContent === 'loud one')`)));
  await run(sam, `${bodyOf('loud one, sorry')}.closest('.msg').querySelector('.edit-btn') ? 'x' : ''`).then((x) => check('Only your own messages have the edit button', x === ''));
  await run(jo, `openConversation('group')`); await sleep(200);
  await H.click(jo, '#dm-input'); await typeIn(jo, 'hm');
  check('"Jo is typing…" shows for the others', await waitFor(sam, `document.querySelector('#dm-typing').textContent === 'Jo is typing…'`));
  press(jo, 'Enter');
  check('…and goes away when the message arrives', await waitFor(sam, `document.querySelector('#dm-typing').textContent === ''`));
  await run(sam, `markRead('group'); showView('empty'); true`); await sleep(200); // (test windows never have focus, so nothing was marked read)
  await send(alex, 'first unread'); await sleep(150); await send(alex, 'second unread');
  await waitFor(sam, `S.unreadDm.get('group') >= 2`);
  await run(sam, `openConversation('group')`); await sleep(300);
  check('A "New" line sits above the first unread message', await run(sam, `(() => { const l = document.querySelector('#dm-messages .new-line'); const next = l && l.nextElementSibling; return !!next && next.querySelector('.body')?.textContent === 'first unread'; })()`));
  await run(sam, `showView('empty'); openConversation('group')`); await sleep(200);
  check('…and is gone once read', await run(sam, `!document.querySelector('#dm-messages .new-line')`));

  // Reactions in a DM
  await run(alex, `openConversation(S.users.get ? [...S.users.values()].find(u => u.name === 'Jo').id : null)`); await sleep(300);
  await send(alex, 'psst');
  await run(jo, `openConversation([...S.users.values()].find(u => u.name === 'Alex').id)`);
  await waitFor(jo, `${msgSel('psst')}`);
  await run(jo, `toggleReact(S.dm, Convs.get(S.dm).msgs.find(m => m.text === 'psst'), '👍')`);
  check('Reactions work in direct messages', await waitFor(alex, `${msgSel('psst')}?.querySelector('.react')?.textContent === '👍1'`));
  await run(jo, `startReply(S.dm, Convs.get(S.dm).msgs.find(m => m.text === 'psst')); sendDmText('what?')`);
  check('Replies work in direct messages too', await waitFor(alex, `${msgSel('what?')}?.querySelector('.reply-quote .rq-text')?.textContent === 'psst'`));
  check('…and the host\'s server never sees the emoji', !JSON.stringify(require('fs').readdirSync(require('path').join(H.app.getPath('userData'), 'server', 'dms'))
    .map((f) => require('fs').readFileSync(require('path').join(H.app.getPath('userData'), 'server', 'dms', f), 'utf8'))).includes('👍')
    && !require('fs').readFileSync(require('path').join(H.app.getPath('userData'), 'server', 'group.json'), 'utf8').includes('😂'));

  console.log('People who join later');
  const lee = await H.newWindow();
  await H.boot(lee, 'Lee', p);
  await H.approve(sam, lee, 'Lee');
  await sleep(500);
  await run(lee, `openConversation('group')`);
  await waitFor(lee, `Convs.get('group')?.loaded`);
  check('A newcomer doesn\'t see what was said before', (await texts(lee)).length === 0 && (await run(lee, `document.querySelector('.dm-top p')?.textContent || ''`)).includes('only see what'));
  await run(alex, `openConversation('group')`); await sleep(300);
  await send(alex, 'welcome Lee!');
  check('…but gets everything from then on', await waitFor(lee, `[...document.querySelectorAll('#dm-messages .body')].some(b => b.textContent === 'welcome Lee!')`));
  await run(alex, `deleteDm('group', Convs.get('group').msgs.find(m => m.text === 'welcome Lee!'))`);
  check('Deleting a group message removes it for everyone', await waitFor(lee, `![...document.querySelectorAll('#dm-messages .body')].some(b => b.textContent === 'welcome Lee!')`));

  console.log('Asking to join a call');
  await H.call(alex, 'Sam'); await H.answer(sam, 2000);
  await run(jo, `showView('empty')`);
  const joBtn = `[...document.querySelectorAll('#friends .friend')].find(li => li.querySelector('.fname').textContent.startsWith('Alex')).querySelector('.fcall')`;
  check('The friend button asks to join', (await run(jo, `${joBtn}.title`)) === 'Ask to join their call');
  await run(jo, `${joBtn}.id = 'jb'; true`);
  await H.click(jo, '#jb');
  check('The people in the call are asked', await waitFor(sam, `document.querySelector('#knocks .knock-card .kc-text')?.textContent === 'Jo wants to join'`) &&
    await waitFor(alex, `document.querySelector('#knocks .knock-card')`));
  check('Jo waits, without joining yet', await run(jo, `!S.call && document.querySelector('#knocks .knock-card.waiting')?.textContent.includes('Asking to join')`));
  check('…and the mic isn\'t on while waiting', await run(jo, `!S.micStream`));
  check('People outside the call aren\'t asked', await run(lee, `document.querySelector('#knocks').classList.contains('hidden')`));
  await H.click(sam, '#knocks .kc-no'); await sleep(500);
  check('Decline: Jo is told and stays out', await waitFor(jo, `!S.knock && [...document.querySelectorAll('.toast')].some(t => t.textContent.includes("Sam didn't let you in"))`) && await run(jo, '!S.call'));
  check('…and the request is gone for everyone', await waitFor(alex, `document.querySelector('#knocks').classList.contains('hidden')`));
  await run(jo, `${joBtn}.id = 'jb'; true`);
  await H.click(jo, '#jb');
  await waitFor(alex, `document.querySelector('#knocks .kc-yes')`);
  await H.click(alex, '#knocks .kc-yes');
  check('Let in: Jo joins the call', await waitFor(jo, '!!S.call', 5000));
  await sleep(4000);
  const c = await H.connections(jo);
  check('…and connects to everyone', c.length === 2 && c.every((x) => x === 'connected'), c.join());
  await run(lee, `${joBtn.replace("'Alex'", "'Alex'")}.click()`);
  await waitFor(sam, `document.querySelector('#knocks .knock-card')`);
  await run(lee, `document.querySelector('#knocks .kc-no').click()`);
  check('Cancelling takes the request back', await waitFor(sam, `document.querySelector('#knocks').classList.contains('hidden')`));
  H.finish();
});
