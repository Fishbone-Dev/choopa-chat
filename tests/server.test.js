// Server on its own (plain Node, no Electron): approval, presence, calls,
// ringing, relaying, direct messages and file transfer.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { startServer } = require('../src/server');
const P = require('../src/proto');
const { identity, connect } = require('./proto-client');

let failed = 0;
const check = (name, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? '  ✓' : '  ✗'} ${name}${d ? `  (${d})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const port = 47990;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'choopa-srv-'));
  const host = identity(), alex = identity(), jo = identity(), eve = identity();
  let srv = await startServer({ port, dir, ownerPub: host.b64 });

  console.log('STUN');
  {
    const dgram = require('dgram');
    const c = dgram.createSocket('udp4');
    await new Promise((r) => c.bind(0, '127.0.0.1', r));
    const req = Buffer.alloc(20); req.writeUInt16BE(1, 0); req.writeUInt32BE(0x2112a442, 4); crypto.randomBytes(12).copy(req, 8);
    const got = new Promise((r) => { c.once('message', r); setTimeout(() => r(null), 1500); });
    c.send(req, port, '127.0.0.1');
    const res = await got;
    const mapped = res && [0, 1, 2, 3].map((i) => res[28 + i] ^ [0x21, 0x12, 0xa4, 0x42][i]).join('.') + ':' + (res.readUInt16BE(26) ^ 0x2112);
    check('Server answers STUN on the same port (UDP)', !!res && res.readUInt16BE(0) === 0x0101 && res.subarray(8, 20).equals(req.subarray(8, 20)) && mapped === `127.0.0.1:${c.address().port}`, mapped);
    c.close();
  }

  console.log('Joining');
  const bad = await connect(port, eve, 'Eve', { badProof: true });
  await sleep(150);
  check('Wrong key proof is refused', bad.closed === 4003);

  let h = await connect(port, host, 'Hostie');
  check('Host gets straight in', !!(await h.wait('welcome', (m) => m.you.owner)));
  const a = await connect(port, alex, 'Alex');
  const pend = await a.wait('pending');
  check('Unknown person waits for approval', !!pend);
  const adm = await h.wait('admin', (m) => m.requests.length === 1);
  check('Host sees the request with the same code', adm && adm.requests[0].name === 'Alex' && adm.requests[0].code === pend.code, pend && pend.code);
  check('Code matches both keys', pend.code === P.codeOf(alex.pub, a.serverPub));
  a.send({ t: 'roster' }); a.send({ t: 'dm', to: host.id, mid: 'ab'.repeat(8), iv: 'x', ct: 'y' });
  await sleep(100);
  check('Pending person can\'t do anything', !a.has('dm') && !a.has('roster'));
  h.send({ t: 'approve', id: alex.id, allow: true });
  const w = await a.wait('welcome');
  check('Approved person is let in', !!w && w.you.id === alex.id);
  check('Roster shows both online', w && w.users.filter((u) => u.online).length === 2);

  const e = await connect(port, eve, 'Eve');
  await e.wait('pending');
  h.send({ t: 'approve', id: eve.id, allow: false });
  await sleep(200);
  check('Denied person is disconnected', e.closed === 4005);
  const e2 = await connect(port, eve, 'Eve');
  await sleep(200);
  check('…and stays blocked', e2.closed === 4005 && e2.has('blocked'));

  const pic = 'data:image/png;base64,iVBORw0KGgo=';
  const j = await connect(port, jo, 'Jo', { avatar: pic });
  await j.wait('pending');
  h.send({ t: 'approve', id: jo.id, allow: true });
  await j.wait('welcome');
  await sleep(150);
  const iRoster = h.msgs.findIndex((m) => m.t === 'roster' && m.users.some((u) => u.id === jo.id));
  const iAvatar = h.msgs.findIndex((m) => m.t === 'avatar' && m.id === jo.id);
  check('A newcomer\'s picture arrives after the list that introduces them', iRoster >= 0 && iAvatar > iRoster && h.msgs[iAvatar].d === pic, `${iRoster} < ${iAvatar}`);

  console.log('Calls');
  a.send({ t: 'call', to: eve.id });
  check('Calling someone who isn\'t a member is answered', !!(await a.wait('ring-end', (m) => m.to === eve.id && m.why === 'offline')));
  check('…and starts no call', !a.has('joined'));
  a.send({ t: 'call', to: jo.id });
  const joined = await a.wait('joined');
  check('Calling starts a call', !!joined && joined.peers.length === 0);
  const rg = await j.wait('ring');
  check('Callee rings', !!rg && rg.from === alex.id);
  const r1 = await h.wait('roster', (m) => m.calls.length === 1 && m.calls[0].ringing.includes(jo.id));
  check('Everyone sees who is ringing', !!r1);
  j.send({ t: 'answer', call: rg.call, accept: true });
  const jj = await j.wait('joined');
  check('Answering joins the call', jj && jj.peers[0] === alex.id);
  check('Caller told about the new peer', !!(await a.wait('peer-joined', (m) => m.id === jo.id)));
  j.send({ t: 'relay', to: alex.id, data: { k: 'sdp', d: 'x' } });
  check('Signaling relayed within a call', !!(await a.wait('relay', (m) => m.from === jo.id && m.data.d === 'x')));
  h.send({ t: 'relay', to: alex.id, data: { k: 'sdp', d: 'sneaky' } });
  await sleep(150);
  check('…but not from outside the call', !a.has('relay', (m) => m.data.d === 'sneaky'));

  a.send({ t: 'call', to: host.id });
  const hr = await h.wait('ring');
  h.send({ t: 'answer', call: hr.call, accept: false });
  check('Declining tells the caller', !!(await a.wait('ring-end', (m) => m.why === 'declined' && m.to === host.id)));
  h.send({ t: 'join', call: hr.call });
  const kn = await a.wait('knock', (m) => m.from === host.id);
  check('Joining an ongoing call asks the people in it', !!kn && !h.has('joined'));
  check('…and everyone sees the request', !!(await j.wait('roster', (m) => m.calls.some((c) => c.knocking.includes(host.id)))));
  h.send({ t: 'knock-answer', from: host.id, allow: true }); // the host isn't in that call
  await sleep(150);
  check('Someone outside the call can\'t let anyone in', !h.has('joined'));
  j.send({ t: 'knock-answer', from: host.id, allow: false });
  check('Declining tells the person asking', !!(await h.wait('knock-end', (m) => m.why === 'declined' && m.by === jo.id)) && !h.has('joined'));
  h.send({ t: 'join', call: hr.call });
  await a.wait('knock', (m) => m.from === host.id && m !== kn);
  a.send({ t: 'knock-answer', from: host.id, allow: true });
  check('Letting them in joins the call', (await h.wait('joined'))?.peers.length === 2);
  h.send({ t: 'leave' });
  check('Leaving is announced', !!(await a.wait('peer-left', (m) => m.id === host.id)));
  a.send({ t: 'leave' }); j.send({ t: 'leave' });
  await sleep(100);
  check('Empty call disappears', (await h.wait('roster', (m) => m.calls.length === 0)) !== null);

  console.log('Missed calls');
  check('A declined call isn\'t logged as missed', !h.has('dm', (m) => m.m.call));
  a.send({ t: 'call', to: host.id });
  await h.wait('ring');
  a.send({ t: 'leave' }); // caller gives up before an answer
  const mc = await h.wait('dm', (m) => m.m.call === 'missed');
  check('Unanswered call is logged in the conversation', mc && mc.m.from === alex.id && mc.m.to === host.id);
  check('…the caller gets the entry too', !!(await a.wait('dm', (m) => m.m.call === 'missed')));
  h.ws.close(); await sleep(150);
  a.send({ t: 'call', to: host.id }); // host offline now
  await a.wait('ring-end', (m) => m.why === 'offline' && m.to === host.id);
  await sleep(100);
  h = await connect(port, host, 'Hostie');
  const hw = await h.wait('welcome');
  check('Missed calls (also while offline) are listed on reconnect', hw && hw.missed[alex.id] && hw.missed[alex.id].n === 2, JSON.stringify(hw && hw.missed));
  check('…and count as unread', hw && hw.unread[alex.id] === 2);
  h.send({ t: 'read', with: alex.id, ts: Date.now() + 1000 });
  await sleep(100);
  const h2 = await connect(port, host, 'Hostie');
  const hw2 = await h2.wait('welcome');
  check('Reading the conversation clears them', hw2 && !hw2.missed[alex.id]);
  h = h2;

  console.log('Direct messages');
  a.send({ t: 'dm', to: jo.id, mid: '0123456789abcdef', iv: 'aXY=', ct: 'Y2lwaGVy' });
  const d1 = await j.wait('dm');
  check('DM delivered', d1 && d1.m.from === alex.id && d1.m.ct === 'Y2lwaGVy');
  check('Sender gets the stored copy', !!(await a.wait('dm', (m) => m.m.mid === '0123456789abcdef')));
  j.ws.close(); await sleep(150);
  a.send({ t: 'dm', to: jo.id, mid: '0123456789abcde0', iv: 'aXY=', ct: 'b2ZmbGluZQ==' });
  await sleep(100);
  const j2 = await connect(port, jo, 'Jo');
  const w2 = await j2.wait('welcome');
  check('Offline person sees unread count', w2 && w2.unread[alex.id] === 2, JSON.stringify(w2 && w2.unread));
  j2.send({ t: 'history', with: alex.id, limit: 50 });
  const hist = await j2.wait('history');
  check('History has both messages', hist && hist.msgs.length === 2);
  j2.send({ t: 'read', with: alex.id, ts: hist.msgs[1].ts });

  console.log('Group chat');
  const wk = (x) => ({ iv: 'aXY=', k: 'key-for-' + x });
  a.send({ t: 'gm', mid: 'aa'.repeat(8), iv: 'aXY=', ct: 'Z3JvdXA=', keys: { [alex.id]: wk('a'), [jo.id]: wk('j'), [host.id]: wk('h'), [eve.id]: wk('e') } });
  const g1 = await j2.wait('gm');
  check('Group message reaches everyone', !!g1 && !!(await h.wait('gm')) && !!(await a.wait('gm')));
  check('…each with only their own copy of the key', g1 && g1.m.k.k === 'key-for-j' && !g1.m.keys && g1.m.to === 'group', JSON.stringify(g1 && g1.m));
  a.send({ t: 'gm', mid: 'ab'.repeat(8), iv: 'aXY=', ct: 'bm9ib2R5', keys: { [jo.id]: wk('j') } });
  await sleep(150);
  check('A message the sender can\'t read themselves is refused', !j2.has('gm', (m) => m.m.mid === 'ab'.repeat(8)));
  a.send({ t: 'gm', mid: 'ac'.repeat(8), iv: 'aXY=', ct: 'b25seWpv', keys: { [alex.id]: wk('a'), [jo.id]: wk('j') } });
  await j2.wait('gm', (m) => m.m.mid === 'ac'.repeat(8));
  await sleep(100);
  check('People not given a key don\'t get the message', !h.has('gm', (m) => m.m.mid === 'ac'.repeat(8)));
  const hg = await connect(port, host, 'Hostie');
  const hgw = await hg.wait('welcome');
  check('Unread group messages are counted on connect', hgw && hgw.groupUnread === 1, hgw && hgw.groupUnread);
  h = hg;
  h.send({ t: 'history', with: 'group' });
  const gh = await h.wait('gm-history');
  check('Group history only has what you can read', gh && gh.msgs.length === 1 && gh.msgs[0].k.k === 'key-for-h');

  console.log('Reactions');
  const rid = (n) => String(n).padStart(16, '0');
  j2.send({ t: 'react', conv: 'group', mid: 'aa'.repeat(8), rid: rid(1), iv: 'aXY=', ct: 'ZW1vamk=' });
  const re1 = await a.wait('react', (m) => m.conv === 'group');
  check('A group reaction reaches everyone', re1 && re1.r.by === jo.id && !!(await h.wait('react')));
  h.send({ t: 'react', conv: 'group', mid: 'ac'.repeat(8), rid: rid(2), iv: 'aXY=', ct: 'ZW1vamk=' });
  await sleep(150);
  check('…but nobody can react to a message they can\'t read', !a.has('react', (m) => m.mid === 'ac'.repeat(8)));
  j2.send({ t: 'react', conv: alex.id, mid: '0123456789abcdef', rid: rid(3), iv: 'aXY=', ct: 'ZW1vamk=' });
  const re2 = await a.wait('react', (m) => m.mid === '0123456789abcdef');
  check('A DM reaction reaches the other person, filed under the sender', re2 && re2.conv === jo.id && !!(await j2.wait('react', (m) => m.conv === alex.id)));
  h.send({ t: 'react', conv: alex.id, mid: '0123456789abcdef', rid: rid(4), iv: 'aXY=', ct: 'ZW1vamk=' });
  await sleep(150);
  check('…and outsiders can\'t react to it', !a.has('react', (m) => m.r.rid === rid(4)));
  for (let i = 10; i < 30; i++) j2.send({ t: 'react', conv: 'group', mid: 'aa'.repeat(8), rid: rid(i), iv: 'aXY=', ct: 'ZW1vamk=' });
  j2.send({ t: 'history', with: 'group' });
  const rh = await j2.wait('gm-history');
  check('Reactions are kept with the message, a limited number per person', rh && rh.msgs[0].reacts.length === 12, rh && rh.msgs[0].reacts.length);
  a.send({ t: 'unreact', conv: 'group', mid: 'aa'.repeat(8), rid: rid(1) });
  await sleep(150);
  check('Nobody can remove someone else\'s reaction', !j2.has('unreact'));
  j2.send({ t: 'unreact', conv: 'group', mid: 'aa'.repeat(8), rid: rid(1) });
  check('Removing your own reaction tells everyone', !!(await a.wait('unreact', (m) => m.rid === rid(1))));
  j2.send({ t: 'gm-del', mid: 'aa'.repeat(8) });
  await sleep(150);
  check('Nobody can delete someone else\'s group message', !a.has('gm-del'));
  a.send({ t: 'gm-del', mid: 'aa'.repeat(8) });
  check('Deleting your own group message removes it for everyone', !!(await j2.wait('gm-del', (m) => m.mid === 'aa'.repeat(8))));

  console.log('Files');
  const data = crypto.randomBytes(P.CHUNK + 5000);
  const fid = crypto.randomBytes(16).toString('hex');
  const n = Math.ceil(data.length / P.CHUNK);
  for (let i = 0; i < n; i++) {
    const pt = data.subarray(i * P.CHUNK, (i + 1) * P.CHUNK);
    a.send({ t: 'up', fid, i, n, size: data.length }, Buffer.concat([pt, Buffer.alloc(16)])); // (server only checks sizes)
  }
  check('Upload completes', !!(await a.wait('up-done', (m) => m.fid === fid)));
  j2.send({ t: 'get', fid });
  check('Can\'t download a file nobody shared with you', !!(await j2.wait('get-fail')));
  a.send({ t: 'dm', to: jo.id, mid: '0123456789abcde1', iv: 'aXY=', ct: 'Zg==', fid });
  await j2.wait('dm');
  j2.send({ t: 'get', fid });
  const chunks = [];
  for (let i = 0; i < n; i++) chunks.push(await j2.wait('chunk', (m) => m.fid === fid && m.i === i));
  const got = Buffer.concat(chunks.map((c) => c && c._bin ? c._bin.subarray(0, c._bin.length - 16) : Buffer.alloc(0)));
  check('Recipient downloads it intact', got.equals(data), `${got.length}/${data.length} bytes`);
  a.send({ t: 'up', fid: crypto.randomBytes(16).toString('hex'), i: 0, n: 401, size: 401 * P.CHUNK }, Buffer.alloc(P.CHUNK + 16));
  check('Files over 100 MB refused', !!(await a.wait('up-fail')));

  console.log('Host tools');
  h.send({ t: 'remove', id: jo.id });
  await sleep(200);
  check('Removed person is disconnected', j2.closed === 4006);
  const j3 = await connect(port, jo, 'Jo');
  check('…and has to ask again', !!(await j3.wait('pending')));
  const a2 = await connect(port, alex, 'Alex');
  await a2.wait('welcome'); await sleep(100);
  check('Opening a second copy replaces the first', a.closed === 4009);

  srv.close();
  await sleep(600);
  srv = await startServer({ port, dir, ownerPub: host.b64 });
  const a3 = await connect(port, alex, 'Alex');
  const w3 = await a3.wait('welcome');
  check('Members and messages survive a restart', !!w3 && w3.users.some((u) => u.id === host.id));
  a3.send({ t: 'history', with: jo.id });
  const h3 = await a3.wait('history');
  check('…history too', h3 && h3.msgs.length === 3, h3 && h3.msgs.length);
  srv.close();
  await sleep(600);

  console.log('Host log');
  const lines = [];
  srv = await startServer({ port, dir, ownerPub: host.b64, log: (t) => lines.push(t) });
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);
  if (lan) {
    const WebSocket = require('ws');
    const knock = () => new Promise((r) => { const ws = new WebSocket(`ws://${lan.address}:${port}`); ws.on('open', () => ws.send('hi')); ws.on('close', r); ws.on('error', r); });
    await knock(); await knock(); await sleep(200);
    check('Incoming connections are logged with their address', lines.filter((l) => l === `incoming connection from ${lan.address}`).length === 1, lines.join(' | '));
    check('…and ones that don\'t log in say why', lines.includes(`${lan.address} left without logging in (not speaking Choopa Chat)`));
  } else console.log('  (no network address to test from)');
  await connect(port, alex, 'Alex').then((c) => c.wait('welcome'));
  await sleep(100);
  check('The host\'s own PC isn\'t logged as incoming; people show where they connected from', !lines.some((l) => l.includes('incoming connection from 127.0.0.1')) && lines.some((l) => l.includes('connected from this PC: Choopa Chat')), lines.join(' | '));
  console.log('Connection test');
  {
    const { probe } = require('../src/nettest');
    const h = await connect(port, host, 'Host'); await h.wait('welcome');
    const old = await connect(port, alex, 'Alex'); await old.wait('welcome');
    h.send({ t: 'net-test', id: alex.id });
    const tooOld = await h.wait('net-test-result');
    check('Apps too old for the test are told apart', tooOld && /too old/.test(tooOld.error), tooOld && tooOld.error);
    old.ws.close(); await sleep(200);
    const a4 = await connect(port, alex, 'Alex', { v: '2.6.9' }); await a4.wait('welcome');
    h.send({ t: 'net-test', id: alex.id });
    const ask = await a4.wait('net-test');
    check('The friend\'s app is asked to run it', !!ask && /^[0-9a-f]{12}$/.test(ask.nonce), JSON.stringify(ask));
    const r = await probe({ host: '127.0.0.1', port, nonce: ask.nonce, n: 40, gap: 20, wait: 500 });
    a4.send({ t: 'net-test-done', nonce: ask.nonce, ...r });
    const res = await h.wait('net-test-result', () => true, 3000);
    check('The host gets the result, split by direction', res && res.id === alex.id && res.sent === 40 && res.received === 40 && res.got === 40 && res.min !== null, JSON.stringify(res));
    check('Only the host can start one', await (async () => { a4.send({ t: 'net-test', id: host.id }); return !(await a4.wait('net-test', () => true, 500)); })());
    h.ws.close(); a4.ws.close();
  }
  console.log('Abuse');
  {
    const WebSocket = require('ws');
    const lines2 = [];
    srv.close(); await sleep(600);
    srv = await startServer({ port, dir, ownerPub: host.b64, log: (t) => lines2.push(t) });
    const h = await connect(port, host, 'Host'); await h.wait('welcome');
    const A = await connect(port, alex, 'Alex'); await A.wait('welcome');
    const J = await connect(port, jo, 'Jo');
    if (await J.wait('pending', () => true, 500)) h.send({ t: 'approve', id: jo.id, allow: true }); // removed earlier
    await J.wait('welcome');
    const key = { iv: 'AAAA', k: 'AAAA' }, keys = { [alex.id]: key, [jo.id]: key, [host.id]: key };
    const mid = crypto.randomBytes(8).toString('hex');
    A.send({ t: 'gm', mid, iv: 'AA', ct: 'real', keys }); await J.wait('gm', (m) => m.m.mid === mid);
    J.send({ t: 'gm', mid, iv: 'AA', ct: 'fake', keys });
    check('Nobody can reuse someone else\'s group message id', !(await h.wait('gm', (m) => m.m.mid === mid && m.m.from === jo.id, 500)));
    const dmid = crypto.randomBytes(8).toString('hex');
    A.send({ t: 'dm', to: jo.id, mid: dmid, iv: 'AA', ct: 'real' }); await J.wait('dm', (m) => m.m.mid === dmid);
    J.send({ t: 'dm', to: alex.id, mid: dmid, iv: 'AA', ct: 'fake' });
    check('…or a DM\'s id', !(await A.wait('dm', (m) => m.m.mid === dmid && m.m.from === jo.id, 500)));
    J.send({ t: 'profile', name: ' ALEX ' });
    const pf = await J.wait('profile-fail', () => true, 1000);
    check('Nobody can rename themselves to a friend\'s name (any case or spacing)', pf && pf.name === 'Jo', JSON.stringify(pf));
    J.send({ t: 'profile', name: 'Jo\u202eA' }); await sleep(200);
    check('Invisible and direction-changing characters are taken out of names', (await h.wait('roster', (m) => m.users.some((u) => u.name === 'JoA'), 1000)) !== null);
    const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);
    const nb = identity();
    const newbie = await connect(port, nb, 'alex', { v: 'x\ninjected', host: lan ? lan.address : '127.0.0.1' });
    const pend = await h.wait('admin', (m) => m.requests.some((r) => r.id === nb.id), 1000);
    check('A newcomer with a taken name gets a different one', pend && pend.requests.find((r) => r.id === nb.id).name === 'alex 2', pend && JSON.stringify(pend.requests.map((r) => r.name)));
    check('Text from strangers can\'t add lines to the log', lines2.some((l) => l.includes('x?injected')) && !lines2.some((l) => l.includes('\n')));
    newbie.ws.close();
    if (lan) {
      const two = [];
      for (let i = 0; i < 3; i++) { const c = await connect(port, identity(), 'w' + i, { host: lan.address }); two.push(c); await sleep(50); }
      check('One address can only have 2 join requests waiting', !!(await two[2].wait('busy', () => true, 800)) && !two[0].has('busy'));
      for (const c of two) c.ws.close();
      await sleep(200);
      const more = [];
      for (let i = 0; i < 4; i++) { const c = await connect(port, identity(), 'r' + i, { host: lan.address }); more.push(c); await sleep(30); c.ws.close(); await sleep(30); }
      check('…and only a few join requests every 10 minutes', more.some((c) => c.has('busy')));
    }
    const socks = await Promise.all(Array.from({ length: 30 }, () => new Promise((r) => { const w = new WebSocket(`ws://127.0.0.1:${port}`); w.on('open', () => r(w)); w.on('error', () => r(w)); })));
    await sleep(300);
    check('One address can\'t hold more than 20 connections that never log in', socks.filter((w) => w.readyState === 1).length <= 20, `${socks.filter((w) => w.readyState === 1).length} open`);
    for (const w of socks) w.terminate();
    await sleep(200);
    for (let i = 0; i < 60; i++) J.send({ t: 'gm', mid: crypto.randomBytes(8).toString('hex'), iv: 'AA', ct: 'spam', keys });
    await sleep(500);
    check('Someone sending too fast is slowed down', A.msgs.filter((m) => m.t === 'gm' && m.m.ct === 'spam').length <= 40 && lines2.some((l) => l.includes('sending too fast')));
    h.ws.close(); A.ws.close(); J.ws.close();
  }
  srv.close();
  console.log(`\n${failed ? failed + ' failed' : 'all passed'}`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
