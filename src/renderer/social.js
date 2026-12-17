'use strict';
/* Friends, presence, calling and ringing, the host's approval popups, settings
 * for hosting/connection, and startup. Loaded last; ends with init(). */

// ---------------------------------------------------------------- people
function userName(id) {
  if (id === 'me' || (id && id === S.me.id)) return S.me.name;
  const u = S.users.get(id);
  return u ? u.name : 'Someone';
}
function statusText(u) {
  if (!u.online) return u.seen ? 'Offline · seen ' + ago(u.seen) : 'Offline';
  if (u.call && u.call === S.call) return 'In your call';
  if (u.call) {
    const c = S.calls.get(u.call);
    const others = c ? c.members.filter((id) => id !== u.id).map(userName) : [];
    return others.length ? 'In a call with ' + others.join(', ') : 'In a call';
  }
  return 'Online';
}
const dotClass = (u) => (!u.online ? 'off' : u.call ? 'call' : 'on');
function ago(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : d + ' days ago';
}
const friends = () => [...S.users.values()].filter((u) => u.id !== S.me.id)
  .sort((a, b) => (b.online - a.online) || (!!b.call - !!a.call) || a.name.localeCompare(b.name));

// What the phone button next to someone does right now
function callAction(u) {
  if (!Net.online()) return { label: 'Offline', icon: I.phone, disabled: true };
  if (!u.online) return { label: `${u.name} is offline`, icon: I.phone, disabled: true };
  const c = S.call && S.calls.get(S.call);
  if (S.call && u.call === S.call) return { label: 'In your call', icon: I.phone, disabled: true };
  if (c && c.ringing.includes(u.id)) return { label: 'Ringing…', icon: I.phone, disabled: true, ringing: true };
  if (S.call) return { label: 'Invite to your call', icon: I.phoneAdd, fn: () => callUser(u.id) };
  if (u.call && S.knock === u.call) return { label: 'Asking to join…', icon: I.join, disabled: true, ringing: true };
  if (u.call) return { label: 'Ask to join their call', icon: I.join, fn: () => joinCallId(u.call) };
  return { label: 'Call', icon: I.phone, fn: () => callUser(u.id) };
}
function callButton(u, cls) {
  const a = callAction(u);
  const b = document.createElement('button');
  b.className = cls + (a.ringing ? ' ringing' : '') + (a.fn && u.call && !S.call ? ' join' : '');
  b.title = a.label;
  b.innerHTML = a.icon;
  b.disabled = !!a.disabled;
  b.onclick = (e) => { e.stopPropagation(); a.fn && a.fn(); };
  return b;
}

// ---------------------------------------------------------------- server messages
async function onNet(m, bin) {
  switch (m.t) {
    case 'welcome': {
      S.me.id = m.you.id;
      S.isOwner = !!m.you.owner;
      Net.retries = 0;
      const avatars = m.avatars || {};
      applyRoster(m, avatars);
      S.unreadDm = new Map(Object.entries(m.unread || {}));
      if (m.groupUnread > 0) S.unreadDm.set(GROUP, m.groupUnread);
      S.missed = new Map();
      const seen = store.get('missedSeen', {});
      for (const [id, x] of Object.entries(m.missed || {})) if (x && x.ts > (seen[id] || 0)) S.missed.set(id, { n: +x.n || 1, ts: +x.ts });
      Convs.clear(); // pick up whatever arrived while we were away
      Net.setStatus('online');
      // Keep the address that worked, so it doesn't depend on one built into the app
      if (!isHosting() && !store.get('server', '') && S.config.server) {
        store.set('server', builtInServer());
      }
      // Picture or name changed while we waited for approval: the server didn't take it then
      const mine = m.users.find((u) => u.id === S.me.id);
      if (mine && mine.name !== S.me.name) Net.send({ t: 'profile', name: S.me.name });
      if ((avatars[S.me.id] || null) !== (S.avatar || null)) Net.send({ t: 'profile', avatar: S.avatar || null });
      if (S.view === 'dm' && S.dm) openConversation(S.dm);
      updateBadge();
      if ($('#settings') && !$('#settings').classList.contains('hidden')) renderHostSettings();
      break;
    }
    case 'roster': applyRoster(m); break;
    case 'avatar': {
      const u = S.users.get(m.id);
      if (u) u.avatar = validAvatar(m.d);
      renderNav(); render();
      if (S.view === 'dm' && (S.dm === m.id || S.dm === GROUP)) refreshDmAvatars();
      break;
    }
    case 'pending': Net.setStatus('pending', m.code); break;
    case 'admin': onAdmin(m); break;

    case 'joined': await onJoined(m); break;
    case 'peer-joined': {
      if (m.call !== S.call) return;
      const p = addPeer(m.id, false);
      sendState(p.id);
      sysMsg(`${userName(m.id)} joined`);
      sound('join');
      updateRingback();
      break;
    }
    case 'peer-left': {
      const p = S.peers.get(m.id);
      if (p) { sysMsg(`${userName(m.id)} left`); removePeer(p.id); sound('leave'); }
      maybeEndLonelyCall();
      break;
    }
    case 'relay': case 'bcast': return onCallData(m.from, m.data);
    case 'call-fail':
      toast(m.error || "Couldn't join that call.", true);
      if (!S.call) releaseMic();
      break;
    case 'ring': onRing(m); break;
    case 'ring-end': onRingEnd(m); break;
    case 'knock': onKnock(m); break;
    case 'knock-end': onKnockEnd(m); break;

    case 'dm': case 'gm': return onDm(m.m);
    case 'history': case 'gm-history': return onHistory(m);
    case 'dm-del': case 'gm-del': return onDmDel(m);
    case 'react': return onReact(m);
    case 'dm-edit': case 'gm-edit': return onDmEdit(m.m);
    case 'typing': return onTyping(m);
    case 'unreact': return onUnreact(m);
    case 'up-done': case 'up-fail': case 'chunk': case 'get-fail': return Files.onMsg(m, bin);
    case 'profile-fail': { // that name is taken: keep the one the server has
      if (typeof m.name === 'string' && m.name) { S.me.name = m.name; store.set('name', m.name); if ($('#set-name')) $('#set-name').value = m.name; renderAvatarPickers(); renderNav(); render(); }
      if (m.error) toast(String(m.error), true);
      break;
    }
        case 'net-test': return runNetTest(m);
    case 'net-test-result': return onNetTestResult(m);
    case 'update': return Updater.onOffer(m.u);
    case 'upd-chunk': return Updater.onChunk(m, bin);
    case 'upd-fail': return Updater.offer && m.version === Updater.offer.version && Updater.fail("The host stopped offering that update.");
  }
}

function applyRoster(m, avatars) {
  const old = S.users;
  S.users = new Map(m.users.map((u) => [u.id, { ...u, avatar: avatars ? validAvatar(avatars[u.id]) : (old.get(u.id) || {}).avatar || null }]));
  if (S.users.has(S.me.id)) S.users.get(S.me.id).avatar = S.avatar;
  S.calls = new Map(m.calls.map((c) => [c.id, c]));
  if (S.dm && S.dm !== GROUP && !S.users.has(S.dm)) { S.dm = null; if (S.view === 'dm') showView(S.call ? 'call' : 'empty'); }
  if (S.incoming && !S.calls.has(S.incoming.call)) { S.incoming = null; renderRing(); }
  renderNav();
  if (S.view === 'dm' && S.dm) renderDmHead();
  if (S.call) renderStage();
  updateRingback();
}

function onNetStatus() {
  renderNav();
  if (S.view === 'dm' && S.dm) renderDmHead();
}
// The connection dropped: whatever was in flight is gone
function onNetClosed() {
  Files.failAll();
  if (Updater.state === 'downloading') Updater.fail('Lost the connection while downloading the update.');
  for (const u of S.users.values()) { u.online = false; u.call = null; }
  S.calls.clear();
  S.knock = null;
  if (S.call) { endCall(); toast('Lost the connection to the server, so the call ended.', true); }
  if (S.incoming) { S.incoming = null; renderRing(); }
  Tones.stop();
  renderNav();
}

// ---------------------------------------------------------------- calls
let micBusy = null;
async function prepareMic() {
  if (S.micStream) return;
  if (!micBusy) micBusy = (async () => {
    S.micStream = await startMic();
    if (S.micStream) for (const t of S.micStream.getAudioTracks()) t.enabled = micLive();
    audioCtx().resume();
  })().finally(() => { micBusy = null; });
  return micBusy;
}
function releaseMic() {
  Mic.stop();
  S.micStream = null;
}

async function callUser(id) {
  if (!Net.online()) return;
  if (!S.call) await prepareMic();
  Net.send({ t: 'call', to: id });
}
// Asks the people in that call to let us in (the mic starts once we're in)
function joinCallId(callId) {
  if (!Net.online() || !callId) return;
  S.knock = callId;
  Net.send({ t: 'join', call: callId });
  renderNav();
}
function cancelKnock() {
  if (!S.knock) return;
  S.knock = null;
  if (Net.online()) Net.send({ t: 'knock-cancel' });
  renderNav();
}
function onKnockEnd(m) {
  if (S.knock !== m.call) return;
  S.knock = null;
  const why = { declined: `${m.by ? userName(m.by) : 'They'} didn't let you in.`, timeout: 'Nobody answered your request to join.', ended: 'That call ended.' }[m.why];
  if (why) toast(why, m.why !== 'ended');
  renderNav();
}
// Someone in our call asks to join: the card is drawn from the roster, this adds the sound
function onKnock(m) {
  if (m.call !== S.call) return;
  sound('msg');
  notify(`${userName(m.from)} wants to join your call`, 'Let them in from Choopa Chat.', () => showView('call'));
  api().attention({});
}
function answerKnock(from, allow) {
  if (Net.online()) Net.send({ t: 'knock-answer', from, allow });
}
async function answerCall(accept) {
  const inc = S.incoming;
  if (!inc) return;
  S.incoming = null;
  renderRing();
  updateRingback();
  if (accept) await prepareMic();
  Net.send({ t: 'answer', call: inc.call, accept });
}
// The host gets it as a file in a DM (encrypted like any other); the host just opens the folder
async function sendLog() {
  if (isHosting() || S.isOwner) return api().logs.open();
  const host = [...S.users.values()].find((u) => u.owner && u.id !== S.me.id);
  if (!host || !Net.online()) return toast("Can't reach the host right now. Try again once you're connected.", true);
  logLine('sending this log to the host');
  const text = await api().logs.read();
  const name = `choopa-log-${(S.me.name || 'me').replace(/[^\w-]+/g, '_')}-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.txt`;
  $('#settings').classList.add('hidden');
  openConversation(host.id);
  await sendDmFiles([new File([text], name, { type: 'text/plain' })]);
}

function leaveCall() {
  if (!S.call) return;
  Net.send({ t: 'leave' });
  endCall();
  sound('leave');
}

async function onJoined(m) {
  S.knock = null;
  if (S.call && S.call !== m.call) await endCall({ keepMic: true }); // switched calls
  await prepareMic();
  S.call = m.call;
  logLine('joined a call');
  logAudioSetup('joined a call');
  if (S.incoming && S.incoming.call === m.call) { S.incoming = null; renderRing(); }
  S.unread = 0;
  $('#messages').innerHTML = '';
  callChat.last = null;
  sysMsg(m.peers.length ? 'You joined the call' : 'Call started');
  for (const id of m.peers) addPeer(id, true);
  sendState();
  showView('call');
  render();
  renderNav();
  updateRingback();
}

// Hang up locally (the server already knows, or the connection is gone)
async function endCall({ keepMic = false } = {}) {
  idleAudioSoon();
  if (S.call) logLine('left the call');
  S.call = null;
  await stopShare();
  for (const id of [...S.peers.keys()]) removePeer(id);
  if (!keepMic) releaseMic();
  S.unread = 0;
  for (const t of talking.values()) clearTimeout(t);
  talking.clear();
  S.meSpeaking = false;
  setFocus(null);
  if (S.view === 'call') showView(S.dm ? 'dm' : 'empty');
  updateRingback();
  renderNav();
  renderUpdate();
}

// Alone in a call nobody is being rung into: hang up instead of sitting there.
// `done` is someone whose ringing just ended (the updated list may not be here yet).
function maybeEndLonelyCall(done) {
  const lonely = () => {
    const c = S.call && S.calls.get(S.call);
    return S.call && S.peers.size === 0 && (!c || !c.ringing.some((id) => id !== done));
  };
  if (lonely()) setTimeout(() => { if (lonely()) leaveCall(); }, 600);
}

// ---------------------------------------------------------------- ringing
function onRing(m) {
  if (!S.users.has(m.from)) return;
  S.incoming = { call: m.call, from: m.from };
  renderRing();
  updateRingback();
  api().attention({ show: true });
  notify(`${userName(m.from)} is calling`, 'Open Choopa Chat to answer.', () => {});
}
function onRingEnd(m) {
  if (m.from) { // I was being rung
    if (S.incoming && S.incoming.call === m.call) { S.incoming = null; renderRing(); }
    if (m.why === 'missed') { toast(`Missed call from ${userName(m.from)}`); notify('Missed call', `${userName(m.from)} tried to call you.`, () => openConversation(m.from)); }
  } else if (m.to) { // someone I rang
    const name = userName(m.to);
    toast({ declined: `${name} declined.`, timeout: `${name} didn't answer.`, offline: `${name} is offline.` }[m.why] || `${name} can't talk right now.`);
    if (!S.call) releaseMic(); // the call never started
    else maybeEndLonelyCall(m.to);
  }
  updateRingback();
}
function renderRing() {
  const box = $('#ring');
  const inc = S.incoming;
  box.classList.toggle('hidden', !inc);
  if (!inc) return;
  const u = S.users.get(inc.from) || { name: 'Someone' };
  fillAvatar(box.querySelector('.avatar'), u.name, u.avatar);
  box.querySelector('b').textContent = u.name;
  box.querySelector('.ring-sub').textContent = S.call ? 'is calling you. Answering leaves your current call.' : 'is calling you…';
}

// Ringtone for incoming calls, quieter ringback while I wait for someone to answer
const Tones = {
  kind: null, timer: null,
  start(kind) {
    if (this.kind === kind) return;
    this.stop();
    this.kind = kind;
    const play = () => {
      const ctx = audioCtx();
      ctx.resume();
      const t0 = ctx.currentTime + 0.02;
      const notes = kind === 'ring'
        ? [[784, 0], [988, 0.16], [784, 0.32], [988, 0.48], [784, 0.9], [988, 1.06], [784, 1.22], [988, 1.38]]
        : [[440, 0], [440, 0.45]];
      const vol = kind === 'ring' ? 0.11 : 0.05, len = kind === 'ring' ? 0.14 : 0.36;
      for (const [f, at] of notes) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0, t0 + at);
        g.gain.linearRampToValueAtTime(vol, t0 + at + 0.015);
        g.gain.setValueAtTime(vol, t0 + at + len - 0.03);
        g.gain.linearRampToValueAtTime(0, t0 + at + len);
        o.connect(g).connect(ctx.destination);
        o.start(t0 + at); o.stop(t0 + at + len + 0.02);
      }
    };
    play();
    this.timer = setInterval(play, kind === 'ring' ? 3000 : 3200);
  },
  stop() { clearInterval(this.timer); this.timer = null; this.kind = null; idleAudioSoon(); },
};
function updateRingback() {
  const c = S.call && S.calls.get(S.call);
  if (S.incoming) Tones.start('ring');
  else if (c && c.ringing.length && S.peers.size === 0) Tones.start('back');
  else Tones.stop();
}

// ---------------------------------------------------------------- host: approving people
const seenRequests = new Set();
function onAdmin(m) {
  S.admin = m;
  const fresh = m.requests.filter((r) => !seenRequests.has(r.id));
  for (const r of fresh) seenRequests.add(r.id);
  if (fresh.length) {
    sound('join');
    api().attention({ show: true });
    notify(`${fresh[0].name} wants to join`, 'Open Choopa Chat to let them in.', () => showApproval());
    showApproval();
  } else if (!$('#approve').classList.contains('hidden')) showApproval();
  renderNav();
  if (!$('#settings').classList.contains('hidden')) renderHostSettings();
}
function showApproval(id) {
  const box = $('#approve');
  const r = S.admin.requests.find((x) => x.id === id) || S.admin.requests[0];
  if (!r) return box.classList.add('hidden');
  box.dataset.id = r.id;
  fillAvatar(box.querySelector('.avatar'), r.name, validAvatar(r.avatar));
  box.querySelector('.ap-name').textContent = r.name;
  box.querySelector('.ap-code').textContent = r.code;
  box.querySelector('.ap-more').textContent = S.admin.requests.length > 1 ? `${S.admin.requests.length - 1} more waiting` : '';
  box.classList.remove('hidden');
}
function decide(id, allow) {
  Net.send({ t: 'approve', id, allow });
  S.admin.requests = S.admin.requests.filter((r) => r.id !== id);
  $('#approve').classList.add('hidden');
  if (S.admin.requests.length) setTimeout(() => showApproval(), 250);
  renderNav();
}

// ---------------------------------------------------------------- views
function showView(v) {
  S.view = v;
  $('#pane-empty').classList.toggle('active', v === 'empty');
  $('#pane-dm').classList.toggle('active', v === 'dm');
  $('#call').classList.toggle('active', v === 'call');
  if (v !== 'call') setFocus(null);
  else { S.unread = 0; render(); }
  renderNav();
}

function renderNav() {
  renderBanner();
  renderRequests();
  renderMissed();
  renderCallbox();
  renderFriends();
  renderMeBar();
}

const BANNERS = {
  connecting: () => ['Connecting…'],
  offline: (d) => [`Can't reach ${serverLabel()}. Trying again in ${d || 1}s.`,
    isHosting() ? '' : "Is the host's PC on, with Choopa Chat open? If the address is wrong, change it in Settings.",
    ['Settings', () => openSettings()]],
  pending: (code) => ['Waiting for the host to let you in.', `Your code: <b>${esc(code || '')}</b>. The host sees the same code.`],
  blocked: () => ["The host didn't let you in."],
  removed: () => ['The host removed you from the group.', '', ['Ask again', () => Net.connect()]],
  replaced: () => ['Choopa Chat was opened somewhere else with your identity.', '', ['Use it here', () => Net.connect()]],
  busy: () => ['The server is busy. Trying again soon.'],
  keychanged: () => ["The server's identity changed.", "That's expected if the host reinstalled Choopa Chat. Otherwise someone may be pretending to be the server, so check with the host first.", ['Trust the new server', () => Net.trustNewServer()]],
  noserver: () => ['No server address set.', '', ['Settings', () => openSettings()]],
  hostfail: (d) => ["Couldn't start the server.", esc(d || ''), ['Settings', () => openSettings()]],
};
function serverLabel() {
  const u = Net.url || serverUrl() || '';
  return isHosting() ? 'your own server' : u.replace(/^ws:\/\//, '').replace(new RegExp(`:${DEFAULT_PORT}$`), '');
}
function renderBanner() {
  const el = $('#banner');
  const b = Net.status !== 'online' && BANNERS[Net.status];
  el.classList.toggle('hidden', !b);
  if (!b) return;
  const [title, sub, action] = b(Net.detail);
  el.className = 'banner' + (['blocked', 'removed', 'keychanged', 'hostfail'].includes(Net.status) ? ' bad' : Net.status === 'pending' ? ' wait' : '');
  el.innerHTML = `<div class="bt">${esc(title)}</div>${sub ? `<div class="bs">${sub}</div>` : ''}${action ? '<button></button>' : ''}`;
  if (action) { el.querySelector('button').textContent = action[0]; el.querySelector('button').onclick = action[1]; }
}
// ---------------------------------------------------------------- app updates
// The host's server offers new versions: full installers per platform, and code updates
// ('code', only the app's own code) for apps on the same Electron. The best one is offered;
// one click downloads it over the normal connection and checks it against the server's signature. The app then waits for
// the person to restart (in a call, that leaves the call); quitting also installs it.
const Updater = {
  info: null,      // { version, platform, electron, can, canCode, bad }
  offer: null,     // what the server offers
  state: 'idle',   // idle | offered | downloading | ready | installing
  progress: 0,
  async init() {
    this.info = await api().update.info();
    $('#app-version').textContent = 'version ' + this.info.version;
    if (this.info.failed) logLine(`update to ${this.info.failed} didn't install; still ${this.info.version}`);
    if (this.info.failed) toast(`The update to ${this.info.failed} didn't install. Download it again from the update bar, or ask the host for the installer.`, true);
  },
  newer(a, b) {
    const x = a.split('.').map(Number), y = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
    return false;
  },
  installable(u) { return u.platform === 'code' ? this.info.canCode : this.info.can; },
  usable(u) {
    if (!this.info || !u || typeof u.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(u.version) || !this.newer(u.version, this.info.version)) return false;
    if (u.platform === 'code') return String(u.electron) === this.info.electron && u.version !== this.info.bad;
    return u.platform === this.info.platform;
  },
  // One that installs here beats one that can't; then the newer; then the smaller (code)
  better(a, b) {
    if (this.installable(a) !== this.installable(b)) return this.installable(a);
    if (a.version !== b.version) return this.newer(a.version, b.version);
    return a.platform === 'code' && b.platform !== 'code';
  },
  onOffer(u) {
    if (!this.usable(u) || this.state === 'installing') return;
    if (this.offer && this.state !== 'idle' && !this.better(u, this.offer)) return;
    if (this.state === 'downloading' || this.state === 'ready') {
      // A newer one replaces what's downloading or waiting, so a restart goes straight to it
      if (!this.newer(u.version, this.offer.version)) return;
      api().update.drop();
    }
    logLine(`update offered: ${u.version}${u.platform === 'code' ? ' (code update)' : ''} (have ${this.info.version})`);
    this.offer = u;
    this.state = 'offered';
    renderUpdate();
  },
  async start() {
    const u = this.offer;
    if (!u || this.state !== 'offered' || !Net.online()) return;
    try { await api().update.begin(u); } catch { return this.fail("Couldn't start the update."); }
    this.state = 'downloading';
    this.progress = 0;
    renderUpdate();
    Net.send({ t: 'upd-get', platform: u.platform, version: u.version });
  },
  async onChunk(m, bin) {
    if (this.state !== 'downloading' || !this.offer || m.version !== this.offer.version) return;
    try { await api().update.chunk(m.i, bin); } catch { return this.fail('The update download went wrong. Try again.'); }
    const pct = Math.floor(((m.i + 1) / m.n) * 100);
    if (pct !== Math.floor(this.progress * 100)) { this.progress = (m.i + 1) / m.n; renderUpdate(); }
    if (m.i + 1 < m.n) return;
    const r = await api().update.finish(Net.serverPub);
    if (!r.ok) return this.fail(r.error);
    logLine(`update ${this.offer.version} downloaded and verified`);
    this.state = 'ready';
    this.later = false;
    renderUpdate();
  },
  async restart() {
    if (this.state !== 'ready') return;
    if (S.call) leaveCall(); // tells the others, so they aren't left waiting
    logLine(`restarting into update ${this.offer.version}`);
    this.state = 'installing';
    renderUpdate();
    if (!(await api().update.install())) {
      this.state = 'ready';
      renderUpdate();
      toast("The update couldn't be installed. Try again, or ask the host for the installer.", true);
    }
  },
  fail(msg) {
    if (this.state !== 'downloading') return;
    this.state = 'offered';
    renderUpdate();
    toast(msg, true);
  },
};
function renderUpdate() {
  const el = $('#update-bar');
  const u = Updater.offer, st = Updater.state;
  // Called on every call change too; rebuilding only when needed keeps clicks working
  const key = [u && u.version, st, Math.floor(Updater.progress * 100), !!S.call, !!Updater.later].join('|');
  if (key === Updater.shown) return;
  Updater.shown = key;
  el.classList.toggle('hidden', !u || st === 'idle' || (st === 'ready' && Updater.later));
  if (!u) return;
  const can = Updater.installable(u);
  let title, sub = '';
  const btns = [];
  if (st === 'offered') {
    title = `Choopa Chat ${u.version} is out`;
    if (can) { sub = `You have ${Updater.info.version}. It downloads in the background (${fmtSize(u.size)}); you choose when to restart.`; btns.push(['Download', () => Updater.start(), true]); }
    else sub = 'This copy can\'t update itself. Ask the host for the new installer.';
  } else if (st === 'downloading') title = `Downloading the update… ${Math.floor(Updater.progress * 100)}%`;
  else if (st === 'ready') {
    title = `Update ${u.version} is ready`;
    if (S.call) {
      sub = 'Restarting now takes you out of the call. Or just quit Choopa Chat later; it installs then.';
      btns.push(['Leave call & restart', () => Updater.restart(), true]);
    } else {
      sub = 'Restarting takes a few seconds. Or just quit Choopa Chat later; it installs then.';
      btns.push(['Restart now', () => Updater.restart(), true]);
    }
    btns.push(['Later', () => { Updater.later = true; renderUpdate(); }, false]);
  } else title = 'Installing… Choopa Chat will restart.';
  el.innerHTML = `<div class="bt">${esc(title)}</div>${sub ? `<div class="bs">${esc(sub)}</div>` : ''}` +
    (st === 'downloading' ? `<div class="up-progress"><i style="width:${Math.floor(Updater.progress * 100)}%"></i></div>` : '') +
    (btns.length ? `<div class="up-btns">${btns.map(([, , main]) => `<button class="${main ? 'primary' : 'ghost'}"></button>`).join('')}</div>` : '');
  el.querySelectorAll('.up-btns button').forEach((b, i) => { b.textContent = btns[i][0]; b.onclick = btns[i][1]; });
}
async function publishUpdate(code) {
  const r = await (code ? api().update.publishCode() : api().update.publish());
  if (r.ok) toast(`Version ${r.u.version} is now offered to everyone.`);
  else if (r.error) toast(r.error, true);
  renderHostSettings();
}

function renderRequests() {
  const el = $('#requests');
  const n = S.isOwner && Net.online() ? S.admin.requests.length : 0;
  el.classList.toggle('hidden', !n);
  if (!n) return;
  el.innerHTML = `<span class="req-dot"></span>${n === 1 ? `${esc(S.admin.requests[0].name)} wants to join` : `${n} people want to join`}<span class="grow"></span><b>Review</b>`;
  el.onclick = () => showApproval();
}
// Missed calls stay here until you open that conversation, call back or dismiss them
let missedKey = '';
function renderMissed() {
  const box = $('#missed');
  const list = [...S.missed].filter(([id]) => S.users.has(id)).sort((a, b) => b[1].ts - a[1].ts);
  box.classList.toggle('hidden', !list.length);
  // Only rebuild when something shown changed: presence updates arrive often, and
  // replacing the buttons between mouse-down and mouse-up would swallow the click
  const key = JSON.stringify(list.map(([id, x]) => { const u = S.users.get(id); return [id, x.n, x.ts, u.name, !!u.avatar, u.online, Net.online()]; }));
  if (key === missedKey && box.childElementCount) return;
  missedKey = key;
  box.innerHTML = '';
  for (const [id, x] of list) {
    const u = S.users.get(id);
    const d = new Date(x.ts);
    const when = (d.toDateString() === new Date().toDateString() ? '' : dayLabel(x.ts) + ', ') + fmtTime(x.ts);
    const el = document.createElement('div');
    el.className = 'missed-card';
    el.innerHTML = `<span class="mc-icon">${I.phoneMissed}</span><div class="avatar"></div>
      <div class="mc-meta"><div class="mc-title"></div><div class="mc-sub"></div></div>
      <button class="mc-back"></button><button class="mc-x" title="Dismiss">${I.cross}</button>`;
    const back = el.querySelector('.mc-back');
    back.innerHTML = I.phone;
    const canCall = u.online && Net.online();
    back.classList.toggle('off', !canCall);
    back.title = canCall ? `Call ${u.name} back` : `${u.name} is offline right now`;
    fillAvatar(el.querySelector('.avatar'), u.name, u.avatar);
    el.querySelector('.mc-title').textContent = x.n > 1 ? `${x.n} missed calls` : 'Missed call';
    el.querySelector('.mc-sub').textContent = `${u.name} · ${when}`;
    el.onclick = () => openConversation(id);
    el.querySelector('.mc-back').onclick = (e) => { e.stopPropagation(); callBack(id); };
    el.querySelector('.mc-x').onclick = (e) => { e.stopPropagation(); dismissMissed(id); };
    box.appendChild(el);
  }
}
function dismissMissed(id) {
  const x = S.missed.get(id);
  if (!x) return;
  const seen = store.get('missedSeen', {});
  seen[id] = x.ts;
  store.set('missedSeen', seen);
  S.missed.delete(id);
  renderNav();
}
// Only clears the missed call once a call is actually placed
function callBack(id) {
  const u = S.users.get(id);
  if (!u) return;
  if (!Net.online()) return toast("You're offline right now.", true);
  if (!u.online) return toast(`${u.name} is offline right now. Try again when they're back.`);
  if (S.call && u.call === S.call) { dismissMissed(id); return showView('call'); } // already talking
  dismissMissed(id);
  if (u.call) return joinCallId(u.call); // in another call: join them
  callUser(id);
}
function renderCallbox() {
  const box = $('#callbox');
  box.classList.toggle('hidden', !S.call);
  renderKnocks();
  if (!S.call) return;
  $('#callbox-open').classList.toggle('hidden', S.view === 'call');
  $('#callbox-leave').innerHTML = I.leave;
}
// "Alex wants to join" cards for the people in a call, and "Asking to join…" for the one asking
function renderKnocks() {
  const c = S.call && S.calls.get(S.call);
  const asking = (c && c.knocking || []).filter((id) => S.users.has(id));
  const waiting = S.knock && S.calls.has(S.knock) ? S.knock : null;
  if (S.knock && !waiting && Net.online()) S.knock = null; // the call is gone
  const key = asking.join() + '|' + (waiting || '') + '|' + (waiting ? callLabel(waiting) : '');
  const el = $('#knocks');
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.innerHTML = '';
  el.classList.toggle('hidden', !asking.length && !waiting);
  for (const id of asking) {
    const u = S.users.get(id);
    const card = document.createElement('div');
    card.className = 'knock-card';
    card.innerHTML = `<div class="avatar"></div><div class="kc-text"><b></b> wants to join</div>
      <button class="kc-no ghost small">Decline</button><button class="kc-yes primary small">Let in</button>`;
    fillAvatar(card.querySelector('.avatar'), u.name, u.avatar);
    card.querySelector('b').textContent = u.name;
    card.querySelector('.kc-yes').onclick = () => answerKnock(id, true);
    card.querySelector('.kc-no').onclick = () => answerKnock(id, false);
    el.appendChild(card);
  }
  if (waiting) {
    const card = document.createElement('div');
    card.className = 'knock-card waiting';
    card.innerHTML = `<span class="live-dot"></span><div class="kc-text">Asking to join <b></b>…</div><button class="kc-no ghost small">Cancel</button>`;
    card.querySelector('b').textContent = callLabel(waiting);
    card.querySelector('.kc-no').onclick = cancelKnock;
    el.appendChild(card);
  }
}
// "Alex's call" / "Alex and Jo's call"
function callLabel(callId) {
  const c = S.calls.get(callId);
  const names = (c ? c.members : []).filter((id) => id !== S.me.id).map(userName);
  if (!names.length) return 'the call';
  return (names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(' and ')) + "'s call";
}
// The group chat's row, above the friends
function renderGroupRow() {
  const li = $('#group-row');
  const unread = S.unreadDm.get(GROUP) || 0;
  const on = friends().filter((u) => u.online).length;
  li.className = 'friend group-row' + (S.view === 'dm' && S.dm === GROUP ? ' sel' : '') + (S.groupMuted ? ' muted' : '');
  li.classList.toggle('hidden', Net.status !== 'online' && !S.users.size);
  li.innerHTML = `<div class="av-wrap"><div class="avatar"></div></div>
    <div class="fmeta"><div class="fname">Group chat</div><div class="fstatus"></div></div>
    ${unread ? `<span class="unread">${unread > 99 ? '99+' : unread}</span>` : ''}`;
  groupAvatar(li.querySelector('.avatar'));
  li.querySelector('.fstatus').textContent = groupStatus(on);
  const mute = document.createElement('button');
  mute.className = 'fcall fmute';
  mute.title = S.groupMuted ? 'Unmute the group chat' : 'Mute the group chat (no sounds or notifications)';
  mute.innerHTML = S.groupMuted ? I.bellOff : I.bell;
  mute.onclick = (e) => { e.stopPropagation(); setGroupMuted(!S.groupMuted); };
  li.appendChild(mute);
  li.onclick = () => openConversation(GROUP);
}
function setGroupMuted(on) {
  S.groupMuted = on;
  store.set('groupMuted', on);
  renderNav();
  updateBadge();
}
const groupStatus = (on = friends().filter((u) => u.online).length) => `Everyone · ${on + (Net.online() ? 1 : 0)} online`;
function groupAvatar(el) {
  el.classList.add('group-av');
  if (el.dataset.key === 'group') return;
  el.dataset.key = 'group';
  el.style.background = '';
  el.innerHTML = I.people;
}

function renderFriends() {
  renderGroupRow();
  const ul = $('#friends');
  const list = friends();
  ul.innerHTML = '';
  $('#friends-empty').classList.toggle('hidden', list.length > 0 || Net.status !== 'online');
  if (!list.length && Net.status === 'online') $('#friends-empty').textContent = S.isOwner
    ? 'No friends yet. When someone opens Choopa Chat for the first time, you\'ll get a popup to let them in.'
    : 'Nobody else is here yet.';
  for (const u of list) {
    const li = document.createElement('li');
    li.className = 'friend' + (S.view === 'dm' && S.dm === u.id ? ' sel' : '') + (u.online ? '' : ' offline');
    li.dataset.id = u.id;
    const unread = S.unreadDm.get(u.id) || 0;
    if (S.missed.has(u.id)) li.classList.add('has-missed');
    li.innerHTML = `<div class="av-wrap"><div class="avatar"></div><span class="dot ${dotClass(u)}"></span></div>
      <div class="fmeta"><div class="fname"></div><div class="fstatus"></div></div>
      ${unread ? `<span class="unread">${unread > 99 ? '99+' : unread}</span>` : ''}`;
    fillAvatar(li.querySelector('.avatar'), u.name, u.avatar);
    li.querySelector('.fname').textContent = u.name;
    if (u.owner) li.querySelector('.fname').insertAdjacentHTML('beforeend', `<span class="host-tag" title="Runs the server">${I.crown}</span>`);
    li.querySelector('.fstatus').textContent = statusText(u);
    if (S.missed.has(u.id)) li.querySelector('.fstatus').insertAdjacentHTML('afterbegin', `<span class="f-missed" title="Missed call">${I.phoneMissed}</span>`);
    const a = callAction(u);
    if (!(S.call && u.call === S.call)) li.appendChild(callButton(u, 'fcall' + (a.disabled ? '' : ' live')));
    li.onclick = () => openConversation(u.id);
    ul.appendChild(li);
  }
}
function renderMeBar() {
  const bar = $('#me-bar');
  if (!bar) return;
  fillAvatar(bar.querySelector('.avatar'), S.me.name || '?', S.avatar);
  bar.querySelector('.me-name').textContent = S.me.name;
  const st = Net.status === 'online' ? (S.call ? 'In a call' : 'Online') : Net.status === 'pending' ? 'Waiting for approval' : Net.status === 'connecting' ? 'Connecting…' : 'Offline';
  bar.querySelector('.me-status').textContent = st;
  bar.querySelector('.dot').className = 'dot ' + (Net.status === 'online' ? (S.call ? 'call' : 'on') : 'off');
  const mic = $('#me-mic'), deaf = $('#me-deafen');
  mic.innerHTML = S.muted ? I.micOff : I.mic;
  mic.classList.toggle('off', S.muted);
  deaf.innerHTML = S.deafened ? I.headOff : I.head;
  deaf.classList.toggle('off', S.deafened);
  $('#me-settings').innerHTML = I.gear;
}
function renderDmHead() {
  $('#dm-head .avatar').classList.remove('group-av');
  if (S.dm === GROUP) {
    groupAvatar($('#dm-head .avatar'));
    $('#dm-head .dm-name').textContent = 'Group chat';
    $('#dm-head .dm-status').textContent = groupStatus();
    $('#dm-head .dot').className = 'dot hidden';
    $('#dm-call').innerHTML = '';
    return;
  }
  const u = S.users.get(S.dm);
  if (!u) return;
  fillAvatar($('#dm-head .avatar'), u.name, u.avatar);
  $('#dm-head .dm-name').textContent = u.name;
  $('#dm-head .dm-status').textContent = statusText(u);
  $('#dm-head .dot').className = 'dot ' + dotClass(u);
  renderDmCallButton();
}
function renderDmCallButton() {
  const u = S.users.get(S.dm);
  const slot = $('#dm-call');
  slot.innerHTML = '';
  if (!u) return;
  const a = callAction(u);
  if (S.call && u.call === S.call) {
    const b = document.createElement('button');
    b.className = 'dm-callbtn';
    b.innerHTML = I.phone + '<span>Open call</span>';
    b.onclick = () => showView('call');
    return slot.appendChild(b);
  }
  const b = callButton(u, 'dm-callbtn');
  b.insertAdjacentHTML('beforeend', `<span>${esc(a.label)}</span>`);
  slot.appendChild(b);
}

// ---------------------------------------------------------------- notifications
function notify(title, body, onClick) {
  if (document.hasFocus()) return;
  try {
    const n = new Notification(title, { body, icon: 'logo.png', silent: true });
    n.onclick = () => { api().showWindow(); onClick && onClick(); };
  } catch {}
}
function updateBadge() {
  let n = 0;
  for (const [id, v] of S.unreadDm) if (!(id === GROUP && S.groupMuted)) n += v;
  api().setBadge(n);
}

// ---------------------------------------------------------------- settings: profile, connection, hosting, friends
async function openSettings() {
  $('#set-name').value = S.me.name;
  renderAvatarPickers();
  $('#set-tray').checked = store.get('closeToTray', true);
  $('#set-autostart').checked = !!S.config.autostart;
  renderHostSettings();
  await fillDevices();
  $('#settings').classList.remove('hidden');
}
async function renderHostSettings() {
  const hosting = isHosting();
  $('#set-hosting').checked = hosting;
  $('#host-fields').classList.toggle('hidden', !hosting);
  $('#server-fields').classList.toggle('hidden', hosting);
  $('#send-log').textContent = hosting ? 'Open the log folder' : 'Send my log to the host';
  $('#log-hint').textContent = hosting ? 'What this app has been doing, in case something goes wrong. Logs friends send you arrive as files in their DM.' : 'If something goes wrong, this tells the host what happened. It has no messages in it.';
  $('#set-server').placeholder = S.config.server || 'name.duckdns.org';
  $('#set-server').value = store.get('server', '');
  $('#server-hint').textContent = S.config.server
    ? `Leave empty to use ${S.config.server} (built in, port ${S.config.port || DEFAULT_PORT}). If the host uses another port, enter address:port.`
    : "The IP address or DuckDNS name of the host's PC. Add :port if it isn't 47800.";
  $('#set-port').value = hostPort();
  $('#set-public').value = store.get('publicAddr', '');
  $('#set-public').placeholder = S.config.server || 'name.duckdns.org or your public IP';
  $('#set-dd-domain').value = store.get('ddDomain', '');
  $('#set-dd-domain').placeholder = S.config.server ? `${S.config.server} (built in)` : 'name.duckdns.org';
  $('#set-dd-token').value = store.get('ddToken', '');
  const st = await api().hostStatus();
  const dd = st.duckdns || {};
  const lines = [];
  if (hosting) {
    lines.push(st.running ? `Server running on port ${st.port}. Forward port ${st.port} (TCP and UDP) on your router to this PC.` : 'Server not running.');
    if (dd.state === 'ok') lines.push(`DuckDNS updated: points to ${dd.ip || 'this PC'} (${fmtTime(dd.at)}).`);
    else if (dd.state === 'error') lines.push('DuckDNS: ' + dd.error);
    else if (dd.state === 'updating') lines.push('DuckDNS: updating…');
    else lines.push('DuckDNS: not set up.');
  }
  $('#host-status').textContent = lines.join('\n');
  const where = { win32: 'for Windows', linux: 'for Linux', code: '(small update)' };
  const offered = Object.values(st.updates || {}).map((u) => `${u.version} ${where[u.platform]}`);
  $('#update-status').textContent = offered.length ? `Offering ${offered.join(', ')}.` : 'No update offered yet.';
  $('#update-publish').disabled = !st.running;
  const code = st.updates && st.updates.code;
  $('#update-code').textContent = st.ownCode ? `Send out ${st.ownCode}` : 'Send out this version';
  $('#update-code').disabled = !st.running || !st.ownCode || !!(code && code.version === st.ownCode && code.electron === (Updater.info && Updater.info.electron));
  // Friends (host only)
  const box = $('#members');
  $('#members-group').classList.toggle('hidden', !S.isOwner);
  if (!S.isOwner) return;
  box.innerHTML = '';
  const reqs = S.admin.requests, mems = S.admin.members.filter((m) => !m.owner);
  if (!reqs.length && !mems.length) box.innerHTML = '<div class="hint2">Nobody yet.</div>';
  for (const r of reqs) box.appendChild(memberRow(r.name, `Wants to join · code ${r.code}`, [['Allow', () => decide(r.id, true), 'primary'], ['Deny', () => decide(r.id, false)]], validAvatar(r.avatar)));
  for (const m of mems) {
    const u = S.users.get(m.id);
    if (m.status === 'blocked') box.appendChild(memberRow(m.name, 'Denied', [['Unblock', () => Net.send({ t: 'remove', id: m.id })]]));
    else {
      const test = NetTests.get(m.id), online = u && u.online;
      const actions = online ? [[test && test.running ? 'Testing…' : 'Test connection', () => startNetTest(m.id)]] : [];
      actions.push(['Remove', () => { if (confirm(`Remove ${m.name}? They'll have to ask to join again.`)) Net.send({ t: 'remove', id: m.id }); }]);
      const row = memberRow(m.name, (online ? 'Online' : m.seen ? 'Seen ' + ago(m.seen) : 'Never connected') + (test ? ' · ' + netTestText(test) : ''), actions, u && u.avatar);
      if (test && test.running) row.querySelector('button').disabled = true;
      box.appendChild(row);
    }
  }
}
// ---------------------------------------------------------------- connection test
// Host: "Test connection" on a friend. Their app sends about 200 small UDP packets to the
// server's port (the kind calls use); the result splits the loss by direction.
const NetTests = new Map(); // id -> { running } or the result
function startNetTest(id) {
  NetTests.set(id, { running: true });
  Net.send({ t: 'net-test', id });
  renderHostSettings();
}
function netTestText(r) {
  if (r.running) return 'testing the connection (about 10 s)…';
  if (r.error) return 'test: ' + r.error;
  const pct = (a, b) => (b ? `${Math.round((1000 * (b - a)) / b) / 10}%` : '?');
  if (!r.received) return 'test: nothing reached this PC over UDP (blocked on the way?)';
  return `to you ${pct(r.received, r.sent)} lost, to them ${pct(r.got, r.received)} lost, ping ${r.min ?? '?'}–${r.max ?? '?'} ms (avg ${r.avg ?? '?'}), jitter ${r.jitter ?? '?'} ms`;
}
function onNetTestResult(m) {
  NetTests.set(m.id, m);
  toast(`Connection test with ${userName(m.id)}: ${netTestText(m)}`, !!m.error);
  renderHostSettings();
}
// Friend: the host asked for a test
async function runNetTest(m) {
  const a = (Net.url || '').match(/^wss?:\/\/(\[[^\]]+\]|[^:/]+):(\d+)/);
  let r;
  try {
    if (!a) throw new Error('no server address');
    r = await api().netTest({ host: a[1].replace(/^\[|\]$/g, ''), port: +a[2], nonce: m.nonce, n: m.n, gap: m.gap });
  } catch (e) { r = { error: "Couldn't run the test on their PC: " + e.message }; }
  logLine(`connection test for the host: ${r.error || `${r.got} of ${r.sent} answered, ping ${r.min ?? '?'}–${r.max ?? '?'} ms, jitter ${r.jitter ?? '?'} ms`}`);
  Net.send({ t: 'net-test-done', nonce: m.nonce, ...r });
}

function memberRow(name, sub, actions, avatar) {
  const row = document.createElement('div');
  row.className = 'member';
  row.innerHTML = '<div class="avatar"></div><div class="mm"><div class="mn"></div><div class="ms"></div></div>';
  fillAvatar(row.querySelector('.avatar'), name, avatar);
  row.querySelector('.mn').textContent = name;
  row.querySelector('.ms').textContent = sub;
  for (const [label, fn, cls] of actions) {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = fn;
    row.appendChild(b);
  }
  return row;
}

async function startHosting() {
  const port = +hostPort();
  try {
    await api().startHost({ port, ownerPub: Me.pub, duckdns: { domain: store.get('ddDomain', '') || S.config.server || '', token: store.get('ddToken', '') } });
    return true;
  } catch (e) {
    Net.drop();
    Net.setStatus('hostfail', `Port ${port} might be in use by another program.`);
    return false;
  }
}
async function applyConnection() {
  if (isHosting()) { if (!(await startHosting())) return; }
  else await api().stopHost();
  Net.connect();
  setTimeout(renderHostSettings, 1500);
}

// ---------------------------------------------------------------- first run
let setupMode = 'join';
function showSetup() {
  $('#setup').classList.add('active');
  $('#main').classList.remove('active');
  $('#setup-name').value = S.me.name;
  // A build with an address built in fills it in; otherwise it has to be typed
  if (S.config.server) {
    $('#setup-server').value ||= builtInServer();
    $('#setup-public').value ||= S.config.server;
  }
  setSetupMode(setupMode);
  renderAvatarPickers();
  setTimeout(() => $('#setup-name').focus(), 0);
}
function setSetupMode(mode) {
  setupMode = mode;
  $$('#setup-mode .tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === mode));
  $('#setup-join').classList.toggle('hidden', mode !== 'join');
  $('#setup-hosting').classList.toggle('hidden', mode !== 'host');
  $('#setup-error').textContent = '';
}
function finishSetup() {
  const name = $('#setup-name').value.trim();
  const err = $('#setup-error');
  if (!name) return (err.textContent = 'Enter your name.');
  const host = setupMode === 'host';
  const input = host ? $('#setup-public') : $('#setup-server');
  const addr = cleanAddress(input.value);
  if (!input.value.trim()) return (err.textContent = host ? "Enter this PC's public address (a DuckDNS name or IP)." : "Enter the host's address (a DuckDNS name or IP).");
  if (!addr) return (err.textContent = "That doesn't look like an IP address or a DuckDNS name.");
  input.value = addr;
  store.set('name', name);
  store.set('hosting', host);
  if (host) {
    store.set('publicAddr', addr);
    if (/\.duckdns\.org$/i.test(addr.replace(/:\d+$/, ''))) store.set('ddDomain', addr.replace(/:\d+$/, ''));
  } else store.set('server', addr);
  S.me.name = name;
  start();
}

async function start() {
  $('#setup').classList.remove('active');
  $('#main').classList.add('active');
  showView('empty');
  render();
  if (isHosting() && !(await startHosting())) return renderNav();
  Net.connect();
}

// ---------------------------------------------------------------- wiring
function wireSocial() {
  $('#setup-go').onclick = finishSetup;
  $$('#setup-mode .tab').forEach((t) => (t.onclick = () => setSetupMode(t.dataset.mode)));
  $$('#setup input').forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') finishSetup(); }));
  $('#setup-name').addEventListener('input', renderAvatarPickers);

  $('#me-mic').onclick = () => setMuted(!S.muted);
  $('#me-deafen').onclick = () => setDeafened(!S.deafened);
  $('#me-settings').onclick = openSettings;
  $('#callbox-open').onclick = () => showView('call');
  $('#callbox-head').onclick = (e) => { if (!e.target.closest('button')) showView('call'); };
  $('#callbox-leave').onclick = () => leaveCall();

  $('#ring-yes').innerHTML = I.phone;
  $('#ring-no').innerHTML = I.leave;
  $('#ring-yes').onclick = () => answerCall(true);
  $('#ring-no').onclick = () => answerCall(false);

  $('#ap-allow').onclick = () => decide($('#approve').dataset.id, true);
  $('#ap-deny').onclick = () => decide($('#approve').dataset.id, false);

  // settings
  $('#set-name').addEventListener('change', () => {
    const name = $('#set-name').value.trim().slice(0, 32);
    if (!name) { $('#set-name').value = S.me.name; return; }
    S.me.name = name;
    store.set('name', name);
    Net.send({ t: 'profile', name });
    renderAvatarPickers(); renderNav(); render();
  });
  $('#set-tray').onchange = (e) => { store.set('closeToTray', e.target.checked); api().setPrefs({ closeToTray: e.target.checked }); };
  $('#set-autostart').onchange = async (e) => {
    const r = await api().setPrefs({ autostart: e.target.checked });
    if (!r.ok) { toast(r.error, true); e.target.checked = !e.target.checked; }
    S.config.autostart = e.target.checked;
  };
  $('#set-hosting').onchange = (e) => {
    if (e.target.checked && !confirm('Make this PC the server? Everyone connects to it, so it needs to be on (with Choopa Chat open or in the tray) for anyone to chat or call.')) { e.target.checked = false; return; }
    store.set('hosting', e.target.checked);
    renderHostSettings();
    applyConnection();
  };
  $('#update-publish').onclick = () => publishUpdate(false);
  $('#update-code').onclick = () => publishUpdate(true);
  $('#send-log').onclick = sendLog;
  $('#host-apply').onclick = () => {
    const port = +$('#set-port').value;
    if (!(port >= 1024 && port <= 65535)) return toast('Pick a port between 1024 and 65535.', true);
    const pub = $('#set-public').value.trim();
    if (pub && !cleanAddress(pub)) return toast("The public address doesn't look like an IP address or a DuckDNS name.", true);
    store.set('hostPort', port);
    store.set('publicAddr', pub ? cleanAddress(pub) : '');
    store.set('ddDomain', $('#set-dd-domain').value.trim());
    store.set('ddToken', $('#set-dd-token').value.trim());
    applyConnection();
  };
  $('#server-apply').onclick = () => {
    const v = $('#set-server').value.trim();
    if (v && !cleanAddress(v)) return toast("That doesn't look like an IP address or a DuckDNS name.", true);
    store.set('server', v ? cleanAddress(v) : '');
    applyConnection();
  };
  $('#set-server').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#server-apply').click(); });
}

(async function init() {
  S.env = await api().platform();
  S.config = { ...S.config, ...(await api().config()) };
  await Updater.init();
  await loadIdentity();
  S.me.name = store.get('name', '');
  wireCall();
  wireChat();
  wireSocial();
  api().setPrefs({ closeToTray: store.get('closeToTray', true) });
  if (!S.me.name) showSetup(); else start();
})();
