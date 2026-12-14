// Choopa Chat server. Runs inside the host's app (main process).
// - Lets people in only after the host approves them (see proto.js for the handshake).
// - Tracks who is online and who is in which call, rings people, relays WebRTC signaling.
// - Stores direct messages and the group chat (end-to-end encrypted by the clients, so
//   only ciphertext here) and uploaded files (also encrypted by the clients) so they
//   reach people who were offline.
// Audio and video never pass through here: calls are peer-to-peer.
const { startStun } = require('./stun');
const { WebSocketServer } = require('ws');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const P = require('./proto');

const MAX_IN_CALL = 6;
const MAX_FRAME = 1024 * 1024;
const MAX_PENDING = 5;
const PENDING_PER_IP = 2;           // join requests waiting from one address
const PENDING_MS = 30 * 60 * 1000;  // a join request nobody answered closes after this (the app asks again)
const JOIN_TRIES = 6;               // join requests per address per 10 minutes
const PRELOGIN_PER_IP = 20;         // connections from one address that haven't logged in yet
const WRITES_PER_10S = 40;          // messages, edits, reactions, calls, name changes per person
const FILES_PER_PERSON = 1024 * 1024 * 1024; // past this a person's own oldest files make room
const RING_MS = 30000;
const MAX_FILE = 100 * 1024 * 1024;
const FILES_CAP = 5 * 1024 * 1024 * 1024; // oldest files are dropped past this
const DM_KEEP = 5000;                      // messages kept per conversation
const MAX_DM_CT = 96 * 1024;
const MAX_GROUP_KEYS = 64;
const MAX_REACTS = 60;      // per message
const MAX_MY_REACTS = 12;   // per person per message
const NAME_MAX = 32;

const validAvatar = (d) => (typeof d === 'string' && d.length < 150000 && /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(d) ? d : null);
// Invisible and direction-changing characters out, so a name can't hide what it really says
const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
  .replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) || 'Guest';
// What two names count as the same by: case, spaces and dots don't matter
const nameKey = (n) => String(n).normalize('NFKC').toLowerCase().replace(/[\s._\-]/g, '');
// Text from a stranger that goes in the log: one line, printable
const logText = (v, max) => String(v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '?').slice(0, max);
const isId = (s) => typeof s === 'string' && /^[0-9a-f]{16}$/.test(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- storage
function makeStore(dir) {
  fs.mkdirSync(path.join(dir, 'dms'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return d; } };
  const writeJson = (f, v) => {
    const file = path.join(dir, f), tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(v));
    fs.renameSync(tmp, file);
  };
  const timers = new Map();
  const later = (f, fn) => {
    if (timers.has(f)) return;
    timers.set(f, { fn, t: setTimeout(() => { timers.delete(f); try { writeJson(f, fn()); } catch (e) { console.error('save failed', f, e); } }, 400) });
  };

  const state = readJson('state.json', { members: {}, reads: {} });
  const files = readJson('files.json', {});
  // Uploads that never finished (app closed mid-upload) are useless
  for (const [fid, f] of Object.entries(files)) if (!f.done) { delete files[fid]; try { fs.unlinkSync(path.join(dir, 'files', fid)); } catch {} }
  const convs = new Map();
  for (const f of fs.readdirSync(path.join(dir, 'dms'))) {
    const m = f.match(/^([0-9a-f]{16}_[0-9a-f]{16})\.json$/);
    if (m) convs.set(m[1], readJson(path.join('dms', f), []));
  }
  const group = readJson('group.json', []);
  return {
    state, files, convs, group,
    saveState: () => later('state.json', () => state),
    saveGroup: () => later('group.json', () => group),
    saveFiles: () => later('files.json', () => files),
    saveConv: (k) => later(path.join('dms', k + '.json'), () => convs.get(k) || []),
    // Write whatever is still waiting (on shutdown)
    flush: () => { for (const [f, { fn, t }] of timers) { clearTimeout(t); try { writeJson(f, fn()); } catch (e) { console.error('save failed', f, e); } } timers.clear(); },
    filePath: (fid) => path.join(dir, 'files', fid),
  };
}

// ---------------------------------------------------------------- app updates
// The host picks a new installer, or sends the code its own app runs (a small update for
// every platform, 'code'). The server keeps one of each, signs its hash with the server
// key (the one every app has pinned) and offers it to everyone.
const UPDATE_MAX = 400 * 1024 * 1024;
const atLeast = (v, min) => {
  if (!isVersion(v)) return false;
  const a = v.split('.').map(Number), b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};
const NET_TEST_N = 200; // probes per connection test, 50 ms apart: about 10 s
const isVersion = (v) => typeof v === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v);
function signingKey(ecdh) {
  const pub = ecdh.getPublicKey(), b64u = (b) => Buffer.from(b).toString('base64url');
  return crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: b64u(ecdh.getPrivateKey()), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) } });
}
function loadUpdates(dir) {
  const out = {};
  for (const platform of ['win32', 'linux', 'code']) {
    try {
      const u = JSON.parse(fs.readFileSync(path.join(dir, platform + '.json'), 'utf8'));
      if (fs.statSync(path.join(dir, platform + '.bin')).size === u.size) out[platform] = u;
    } catch {}
  }
  return out;
}

function serverKey(dir) {
  const file = path.join(dir, 'server-key.json');
  const ecdh = crypto.createECDH('prime256v1');
  try { ecdh.setPrivateKey(Buffer.from(JSON.parse(fs.readFileSync(file, 'utf8')).priv, 'hex')); }
  catch {
    ecdh.generateKeys();
    fs.writeFileSync(file, JSON.stringify({ priv: ecdh.getPrivateKey('hex') }), { mode: 0o600 });
  }
  return ecdh;
}

// ---------------------------------------------------------------- server
function startServer({ port = 47800, dir, ownerPub, log = () => {} }) {
  const db = makeStore(dir);
  const S = db.state;
  const skey = serverKey(dir);
  const sPub = skey.getPublicKey();
  const updDir = path.join(dir, 'updates');
  fs.mkdirSync(updDir, { recursive: true });
  const updates = loadUpdates(updDir);
  let ownerId = null;

  const sessions = new Map(); // id -> session (pending or online)
  const calls = new Map();    // callId -> { id, members: Set<id> }
  const rings = new Map();    // `${call}|${to}` -> { call, from, to, timer }
  const knocks = new Map();   // `${call}|${from}` -> { call, from, timer }: asking to join

  return new Promise((resolve, reject) => {
    const wss = new WebSocketServer({ port, maxPayload: MAX_FRAME });

    // ---- sending
    const send = (s, msg, bin) => {
      if (!s || s.ws.readyState !== 1 || !s.keys) return false;
      s.ws.send(P.seal(s.keys.s2c, s.sendSeq++, msg, bin));
      return true;
    };
    const online = () => [...sessions.values()].filter((s) => s.state === 'ok');
    const sendTo = (id, msg) => { const s = sessions.get(id); if (s && s.state === 'ok') send(s, msg); };

    function roster() {
      const users = Object.values(S.members).filter((m) => m.status === 'approved').map((m) => {
        const s = sessions.get(m.id);
        const on = !!s && s.state === 'ok';
        return { id: m.id, name: m.name, pub: m.pub, owner: !!m.owner, online: on, call: on ? s.call : null, seen: m.seen || 0 };
      });
      const callList = [...calls.values()].map((c) => ({
        id: c.id, members: [...c.members],
        ringing: [...rings.values()].filter((r) => r.call === c.id).map((r) => r.to),
        knocking: [...knocks.values()].filter((k) => k.call === c.id).map((k) => k.from),
      }));
      return { t: 'roster', users, calls: callList };
    }
    let rosterTimer = null;
    const pushRoster = () => {
      if (rosterTimer) return;
      rosterTimer = setImmediate(() => { rosterTimer = null; const r = roster(); for (const s of online()) send(s, r); });
    };

    function adminInfo() {
      const requests = [...sessions.values()].filter((s) => s.state === 'pending')
        .map((s) => ({ id: s.id, name: s.name, avatar: s.avatar, code: s.code }));
      const members = Object.values(S.members).map((m) => ({ id: m.id, name: m.name, status: m.status, owner: !!m.owner, seen: m.seen || 0, added: m.added || 0 }));
      return { t: 'admin', requests, members };
    }
    const pushAdmin = () => { if (ownerId) sendTo(ownerId, adminInfo()); };

    function setOwner(pubB64) {
      const raw = P.rawKey(pubB64);
      if (!raw) return;
      ownerId = P.idOf(raw);
      for (const m of Object.values(S.members)) if (m.owner && m.id !== ownerId) m.owner = false;
      const m = S.members[ownerId] || (S.members[ownerId] = { id: ownerId, pub: pubB64, name: 'Host', added: Date.now() });
      Object.assign(m, { pub: pubB64, status: 'approved', owner: true });
      db.saveState();
      pushRoster();
    }
    setOwner(ownerPub);

    // ---- names: nobody can take a name someone else already has
    function nameTaken(id, name) {
      const k = nameKey(name);
      return Object.values(S.members).some((x) => x.id !== id && x.status !== 'blocked' && nameKey(x.name || '') === k) ||
        [...sessions.values()].some((x) => x.id !== id && x.state === 'pending' && nameKey(x.name || '') === k);
    }
    function freeName(id, wanted, fallback) {
      if (!nameTaken(id, wanted)) return wanted;
      if (fallback && !nameTaken(id, fallback)) return fallback;
      for (let i = 2; ; i++) { const n = `${wanted.slice(0, NAME_MAX - 4)} ${i}`; if (!nameTaken(id, n)) return n; }
    }

    // ---- conversations
    const convKey = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
    // Calls fn(otherId, msg) for each message from the other person this one hasn't read yet, newest first
    function eachUnread(id, fn) {
      const reads = S.reads[id] || {};
      for (const [k, list] of db.convs) {
        const [a, b] = k.split('_');
        if (a !== id && b !== id) continue;
        const other = a === id ? b : a;
        const since = reads[other] || 0;
        for (let i = list.length - 1; i >= 0 && list[i].ts > since; i--) if (list[i].from === other) fn(other, list[i]);
      }
    }
    function unreadFor(id) {
      const out = {};
      eachUnread(id, (other) => { out[other] = (out[other] || 0) + 1; });
      return out;
    }
    // Missed calls since this person last read each conversation: { otherId: { n, ts } }
    function missedFor(id) {
      const out = {};
      eachUnread(id, (other, x) => {
        if (x.call !== 'missed') return;
        const o = out[other] || (out[other] = { n: 0, ts: x.ts });
        o.n++;
      });
      return out;
    }
    // Messages get increasing times (so paging by time never skips one) and only the newest are kept
    function appendMsg(list, msg) {
      const last = list.length ? list[list.length - 1].ts : 0;
      msg.ts = Math.max(Date.now(), last + 1);
      list.push(msg);
      if (list.length > DM_KEEP) list.splice(0, list.length - DM_KEEP);
      return msg;
    }
    const validSealed = (m) => typeof m.ct === 'string' && m.ct.length <= MAX_DM_CT && typeof m.iv === 'string' && m.iv.length <= 32
      && typeof m.mid === 'string' && /^[0-9a-f]{16,32}$/.test(m.mid);
    // One page of history, older than `before` if given
    function page(list, m) {
      let end = list.length;
      if (m.before) while (end > 0 && list[end - 1].ts >= m.before) end--;
      const start = Math.max(0, end - Math.min(Math.max(+m.limit || 50, 1), 200));
      return { msgs: list.slice(start, end), more: start > 0, before: m.before || null };
    }
    function storeDm(msg) {
      const k = convKey(msg.from, msg.to);
      if (!db.convs.has(k)) db.convs.set(k, []);
      appendMsg(db.convs.get(k), msg);
      db.saveConv(k);
      return msg;
    }
    // A call nobody picked up goes into the two people's conversation, so it's
    // still there (and counts as unread) after the toast and notification are gone.
    // The server knows who called whom anyway, so this entry isn't encrypted.
    function logMissedCall(from, to) {
      if (!approvedMember(from) || !approvedMember(to) || from === to) return;
      const msg = storeDm({ mid: crypto.randomBytes(8).toString('hex'), from, to, ts: 0, call: 'missed' });
      sendTo(from, { t: 'dm', m: msg });
      sendTo(to, { t: 'dm', m: msg });
    }

    // ---- group chat
    // Everyone approved is in it. Each message has its own key, wrapped by the sender
    // for every member (`keys`: id -> wrapped key); each person only gets their own
    // copy (`k`). People approved later can't read what was sent before.
    const forMember = (x, id) => {
      const k = x.keys && Object.hasOwn(x.keys, id) ? x.keys[id] : null;
      if (!k) return null;
      const { keys, ...rest } = x;
      return { ...rest, to: 'group', k };
    };
    function groupUnread(id) {
      const since = (S.reads[id] || {}).group || 0;
      let n = 0;
      for (let i = db.group.length - 1; i >= 0 && db.group[i].ts > since; i--) if (db.group[i].from !== id && forMember(db.group[i], id)) n++;
      return n;
    }
    function groupMsg(s, m) {
      if (!validSealed(m) || !m.keys || typeof m.keys !== 'object' || Array.isArray(m.keys)) return;
      const keys = {};
      for (const [id, k] of Object.entries(m.keys).slice(0, MAX_GROUP_KEYS)) {
        if (!approvedMember(id) || !k || typeof k.iv !== 'string' || typeof k.k !== 'string' || k.iv.length > 32 || k.k.length > 128) continue;
        keys[id] = { iv: k.iv, k: k.k };
      }
      if (!keys[s.id]) return;
      if (db.group.some((g) => g.mid === m.mid)) return; // ids are how apps find a message: never two the same
      const ids = Object.keys(keys);
      if (m.fid) grant(m.fid, s.id, ids.filter((id) => id !== s.id));
      const msg = { mid: m.mid, from: s.id, ts: 0, iv: m.iv, ct: m.ct, keys };
      if (m.fid && (fileOf(m.fid) || {}).owner === s.id) msg.fid = m.fid;
      appendMsg(db.group, msg);
      db.saveGroup();
      for (const id of ids) sendTo(id, { t: 'gm', m: forMember(msg, id) });
    }

    // ---- reactions (encrypted with the message's key, so just stored and passed on)
    // Finds the message and who may see it; for a DM, `conv` is the other person.
    function reactTarget(s, convId, mid) {
      if (typeof mid !== 'string') return null;
      if (convId === 'group') {
        const x = db.group.find((g) => g.mid === mid);
        if (!x || !forMember(x, s.id)) return null;
        return { x, save: db.saveGroup, out: Object.keys(x.keys).map((id) => [id, 'group']) };
      }
      if (!approvedMember(convId) || convId === s.id) return null;
      const k = convKey(s.id, convId);
      const x = (db.convs.get(k) || []).find((d) => d.mid === mid);
      if (!x || x.call) return null;
      return { x, save: () => db.saveConv(k), out: [[s.id, convId], [convId, s.id]] };
    }
    function react(s, m) {
      const t = reactTarget(s, m.conv, m.mid);
      if (!t || typeof m.rid !== 'string' || !/^[0-9a-f]{16}$/.test(m.rid)) return;
      const list = t.x.reacts || (t.x.reacts = []);
      if (m.t === 'react') {
        if (typeof m.iv !== 'string' || m.iv.length > 32 || typeof m.ct !== 'string' || m.ct.length > 200) return;
        if (list.length >= MAX_REACTS || list.filter((r) => r.by === s.id).length >= MAX_MY_REACTS || list.some((r) => r.rid === m.rid)) return;
        const r = { rid: m.rid, by: s.id, iv: m.iv, ct: m.ct };
        list.push(r);
        t.save();
        for (const [id, conv] of t.out) sendTo(id, { t: 'react', conv, mid: m.mid, r });
      } else {
        const i = list.findIndex((r) => r.rid === m.rid && r.by === s.id);
        if (i < 0) return;
        list.splice(i, 1);
        if (!list.length) delete t.x.reacts;
        t.save();
        for (const [id, conv] of t.out) sendTo(id, { t: 'unreact', conv, mid: m.mid, rid: m.rid });
      }
    }

    // ---- files
    const fileOf = (fid) => (typeof fid === 'string' && Object.hasOwn(db.files, fid) ? db.files[fid] : null);
    function grant(fid, by, ids) {
      const f = fileOf(fid);
      if (!f || f.owner !== by) return;
      for (const id of ids) if (!f.allowed.includes(id)) f.allowed.push(id);
      db.saveFiles();
    }
    function dropFile(fid) {
      delete db.files[fid];
      try { fs.unlinkSync(db.filePath(fid)); } catch {}
      db.saveFiles();
    }
    function makeRoom(bytes) {
      const done = Object.entries(db.files).filter(([, f]) => f.done).sort((a, b) => a[1].created - b[1].created);
      let total = Object.values(db.files).reduce((n, f) => n + (f.bytes || 0), 0);
      while (total + bytes > FILES_CAP && done.length) { const [fid, f] = done.shift(); total -= f.bytes || 0; dropFile(fid); }
    }
    // Stored size of encrypted file chunk i (each carries a 16-byte tag)
    const encLen = (f, i) => (i < f.n - 1 ? P.CHUNK : f.size - (f.n - 1) * P.CHUNK) + 16;
    // Don't flood the socket: calls' signaling shares it. False once this person is gone.
    async function roomToSend(s) {
      // Kept small so messages for this person (call setup, pings) don't wait behind a download
      while (s.ws.readyState === 1 && s.ws.bufferedAmount > 1024 * 1024) await sleep(15);
      return s.ws.readyState === 1 && sessions.get(s.id) === s;
    }
    async function streamFile(s, fid) {
      const f = fileOf(fid);
      if (!f || !f.done || (f.owner !== s.id && !f.allowed.includes(s.id))) return send(s, { t: 'get-fail', fid });
      let fd;
      try { fd = fs.openSync(db.filePath(fid), 'r'); } catch { return send(s, { t: 'get-fail', fid }); }
      try {
        for (let i = 0; i < f.n; i++) {
          const buf = Buffer.alloc(encLen(f, i));
          fs.readSync(fd, buf, 0, buf.length, i * (P.CHUNK + 16));
          if (!(await roomToSend(s))) return;
          send(s, { t: 'chunk', fid, i, n: f.n }, buf);
        }
      } catch (e) { send(s, { t: 'get-fail', fid }); }
      finally { fs.closeSync(fd); }
    }
    // ---- app updates
    // Copied and hashed as a stream: installers are 100+ MB and the server shares the app's main process.
    // One at a time, so picking a second file quickly can't mix the two.
    let publishing = Promise.resolve();
    function queue(fn) {
      const run = publishing.then(fn);
      publishing = run.catch(() => {});
      return run;
    }
    // An installer: the platform and version come from its name
    function publishUpdate(file) {
      return queue(() => {
        const name = path.basename(String(file));
        const platform = /\.exe$/i.test(name) ? 'win32' : /\.AppImage$/i.test(name) ? 'linux' : null;
        if (!platform) throw new Error('Pick the Windows installer (ChoopaChat-Setup-….exe) or a Linux .AppImage.');
        if (/portable/i.test(name)) throw new Error("That's the portable exe. Pick ChoopaChat-Setup-….exe instead.");
        const version = (name.match(/\d+\.\d+\.\d+/) || [])[0];
        if (!isVersion(version)) throw new Error('The file name needs the version in it, like ChoopaChat-Setup-2.2.0.exe.');
        return publishOne(file, { platform, version });
      });
    }
    // The app's own code (its app.asar), for apps on the same Electron major version
    function publishCode(file, version, electron) {
      return queue(() => {
        if (!isVersion(version) || !/^\d{1,4}$/.test(String(electron))) throw new Error('Bad version.');
        return publishOne(file, { platform: 'code', version, electron: String(electron) });
      });
    }
    async function publishOne(file, info) {
      const { platform } = info;
      const bin = path.join(updDir, platform + '.bin');
      const tmp = `${bin}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      let size = 0;
      const hash = crypto.createHash('sha256');
      try {
        await fs.promises.copyFile(file, tmp);
        // Size and hash both from the copy, which is what gets sent
        for await (const chunk of fs.createReadStream(tmp)) { size += chunk.length; hash.update(chunk); }
        if (!size || size > UPDATE_MAX) throw new Error('That file is empty or too big.');
      } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
      const u = { ...info, size, sha256: hash.digest('hex'), n: Math.ceil(size / P.CHUNK) };
      u.sig = crypto.sign('sha256', Buffer.from(P.updateManifest(u)), { key: signingKey(skey), dsaEncoding: 'ieee-p1363' }).toString('base64');
      fs.renameSync(tmp, bin);
      fs.writeFileSync(path.join(updDir, platform + '.json'), JSON.stringify(u));
      updates[platform] = u;
      for (const o of online()) send(o, { t: 'update', u });
      return u;
    }
    async function streamUpdate(s, platform, version) {
      const u = Object.hasOwn(updates, platform) ? updates[platform] : null;
      if (!u || u.version !== version || s.updating) return send(s, { t: 'upd-fail', version });
      s.updating = true;
      const what = `update ${version}${platform === 'code' ? ' (small)' : ''}`;
      const t0 = Date.now();
      log(`sending ${what} to ${s.name} (${s.id}), ${(u.size / 1048576).toFixed(1)} MB`);
      let fd, i = 0;
      try {
        fd = fs.openSync(path.join(updDir, platform + '.bin'), 'r');
        for (; i < u.n; i++) {
          if (updates[platform] !== u) { log(`stopped sending ${what} to ${s.name}: a newer one replaced it`); return send(s, { t: 'upd-fail', version }); }
          const buf = Buffer.alloc(Math.min(P.CHUNK, u.size - i * P.CHUNK));
          fs.readSync(fd, buf, 0, buf.length, i * P.CHUNK);
          if (!(await roomToSend(s))) { log(`stopped sending ${what} to ${s.name} at ${Math.floor(100 * i / u.n)}%: they went offline`); return; }
          send(s, { t: 'upd-chunk', version, i, n: u.n }, buf);
        }
        const secs = Math.max(1, (Date.now() - t0) / 1000);
        log(`sent ${what} to ${s.name} in ${Math.round(secs)} s (${Math.round(u.size * 8 / secs / 1000)} kbps)`);
      } catch (e) { log(`sending ${what} to ${s.name} failed at ${Math.floor(100 * i / u.n)}%: ${e.message}`); send(s, { t: 'upd-fail', version }); }
      finally { s.updating = false; if (fd !== undefined) fs.closeSync(fd); }
    }

    function upload(s, m, bin) {
      const { fid, i, n, size } = m;
      if (typeof fid !== 'string' || !/^[0-9a-f]{32}$/.test(fid)) return;
      const fail = (error) => {
        const f = fileOf(fid);
        if (f && f.owner === s.id && !f.done) dropFile(fid);
        send(s, { t: 'up-fail', fid, error });
      };
      let f = fileOf(fid);
      if (i === 0) {
        if (f) return send(s, { t: 'up-fail', fid, error: 'duplicate' });
        if (!Number.isSafeInteger(size) || size < 1 || size > MAX_FILE) return fail('File is too big (100 MB max).');
        if (n !== Math.ceil(size / P.CHUNK)) return fail('bad chunking');
        // Someone over their share makes room from their own oldest files first
        const mine = Object.entries(db.files).filter(([, x]) => x.owner === s.id && x.done).sort((a, b) => a[1].created - b[1].created);
        let used = mine.reduce((t, [, x]) => t + (x.bytes || 0), 0);
        while (used + size > FILES_PER_PERSON && mine.length) { const [old, x] = mine.shift(); used -= x.bytes || 0; dropFile(old); }
        makeRoom(size + n * 16);
        f = db.files[fid] = { owner: s.id, size, n, bytes: 0, got: 0, done: false, created: Date.now(), allowed: [] };
        try { fs.writeFileSync(db.filePath(fid), Buffer.alloc(0)); } catch { return fail("The host's disk refused the file."); }
      }
      if (!f || f.owner !== s.id || f.done || i !== f.got || n !== f.n) return fail('out of order');
      if (bin.length !== encLen(f, i)) return fail('bad chunk');
      try { fs.appendFileSync(db.filePath(fid), bin); } catch { return fail("The host's disk refused the file."); }
      f.got++; f.bytes += bin.length;
      if (f.got === f.n) { f.done = true; db.saveFiles(); send(s, { t: 'up-done', fid }); }
    }

    // ---- calls and ringing
    function endRing(key, why) {
      const r = rings.get(key);
      if (!r) return;
      clearTimeout(r.timer);
      rings.delete(key);
      if (why === 'declined' || why === 'timeout' || why === 'offline') sendTo(r.from, { t: 'ring-end', call: r.call, to: r.to, why });
      if (why === 'timeout' || why === 'ended') sendTo(r.to, { t: 'ring-end', call: r.call, from: r.from, why: 'missed' });
      if (why === 'timeout' || why === 'ended' || why === 'offline') logMissedCall(r.from, r.to);
      pushRoster();
    }
    function ring(callId, from, to) {
      const key = `${callId}|${to}`;
      if (rings.has(key)) return;
      rings.set(key, { call: callId, from, to, timer: setTimeout(() => endRing(key, 'timeout'), RING_MS) });
      sendTo(to, { t: 'ring', call: callId, from });
      pushRoster();
    }
    // Joining someone else's call means asking: anyone already in it can let you in.
    // Being rung (called or invited) is already an invitation, so that joins directly.
    function knock(s, c) {
      if (s.call === c.id) return;
      if (rings.has(`${c.id}|${s.id}`)) return joinCall(s, c);
      if (c.members.size >= MAX_IN_CALL) return send(s, { t: 'call-fail', error: 'That call is full (6 people max).' });
      for (const k of [...knocks.keys()]) if (knocks.get(k).from === s.id) endKnock(k, 'cancelled'); // one at a time
      const key = `${c.id}|${s.id}`;
      knocks.set(key, { call: c.id, from: s.id, timer: setTimeout(() => endKnock(key, 'timeout'), RING_MS) });
      for (const id of c.members) sendTo(id, { t: 'knock', call: c.id, from: s.id });
      pushRoster();
    }
    // why: allowed | declined | timeout | cancelled | ended
    function endKnock(key, why, by) {
      const k = knocks.get(key);
      if (!k) return;
      clearTimeout(k.timer);
      knocks.delete(key);
      if (why !== 'cancelled') sendTo(k.from, { t: 'knock-end', call: k.call, why, by });
      const c = calls.get(k.call);
      if (why === 'allowed' && c) { const s = sessions.get(k.from); if (s && s.state === 'ok') joinCall(s, c); }
      pushRoster();
    }
    function joinCall(s, c) {
      if (s.call === c.id) return;
      if (c.members.size >= MAX_IN_CALL) return send(s, { t: 'call-fail', error: 'That call is full (6 people max).' });
      if (s.call) leaveCall(s);
      const key = `${c.id}|${s.id}`;
      if (rings.has(key)) { clearTimeout(rings.get(key).timer); rings.delete(key); }
      const peers = [...c.members];
      c.members.add(s.id);
      s.call = c.id;
      send(s, { t: 'joined', call: c.id, peers });
      for (const id of peers) sendTo(id, { t: 'peer-joined', call: c.id, id: s.id });
      pushRoster();
    }
    function leaveCall(s) {
      const c = s.call && calls.get(s.call);
      s.call = null;
      if (!c) return;
      c.members.delete(s.id);
      for (const id of c.members) sendTo(id, { t: 'peer-left', call: c.id, id: s.id });
      if (!c.members.size) {
        calls.delete(c.id);
        for (const [k, r] of [...rings]) if (r.call === c.id) endRing(k, 'ended');
        for (const [k, x] of [...knocks]) if (x.call === c.id) endKnock(k, 'ended');
      }
      pushRoster();
    }
    function newCall() {
      const c = { id: crypto.randomBytes(8).toString('hex'), members: new Set() };
      calls.set(c.id, c);
      return c;
    }

    // ---- session lifecycle
    function dropSession(s) {
      clearTimeout(s.pendingTimer);
      if (!s.id || sessions.get(s.id) !== s) return;
      sessions.delete(s.id);
      const was = s.state;
      s.state = 'closed';
      if (s.call) leaveCall(s);
      for (const [k, r] of [...rings]) if (r.to === s.id) endRing(k, 'offline');
      for (const [k, x] of [...knocks]) if (x.from === s.id) endKnock(k, 'cancelled');
      for (const [fid, f] of Object.entries(db.files)) if (f.owner === s.id && !f.done) dropFile(fid);
      const m = S.members[s.id];
      const why = stopping ? 'server stopped' : { 1000: 'closed the app', 1001: 'closed the app', 1005: 'closed the connection', 1006: 'connection dropped', 4009: 'connected again elsewhere', 4010: 'join request expired', 4008: 'turned away (too many requests)' }[s.closeCode] || (s.closeCode ? `code ${s.closeCode}` : 'disconnected by the server');
      log(`${s.name} (${s.id}) went offline: ${why}`);
      if (m && was === 'ok') { m.seen = Date.now(); db.saveState(); }
      if (was === 'pending') pushAdmin();
      pushRoster();
    }
    function goOnline(s) {
      s.state = 'ok';
      log(`${s.name} (${s.id}) connected from ${s.ip}: Choopa Chat ${s.ver} on ${s.os}`);
      const m = S.members[s.id];
      m.name = s.name;
      if (s.avatarSet) m.avatar = s.avatar;
      m.seen = Date.now();
      db.saveState();
      const avatars = {};
      for (const x of Object.values(S.members)) if (x.status === 'approved' && x.avatar) avatars[x.id] = x.avatar;
      send(s, { ...roster(), t: 'welcome', you: { id: s.id, owner: s.id === ownerId }, unread: unreadFor(s.id), groupUnread: groupUnread(s.id), missed: missedFor(s.id), avatars });
      pushRoster();
      // After the roster that introduces them, or others would drop the picture of an unknown person
      setImmediate(() => { for (const o of online()) if (o !== s) send(o, { t: 'avatar', id: s.id, d: m.avatar || null }); });
      if (s.id === ownerId) send(s, adminInfo());
      for (const u of Object.values(updates)) send(s, { t: 'update', u });
    }
    function login(s, m) {
      s.id = P.idOf(s.pub);
      s.name = freeName(P.idOf(s.pub), cleanName(m.name), (S.members[P.idOf(s.pub)] || {}).name);
      s.avatarSet = 'avatar' in m;
      s.avatar = validAvatar(m.avatar);
      s.code = P.codeOf(s.pub, sPub);
      s.ver = typeof m.v === 'string' ? logText(m.v, 20) : 'unknown version';
      s.os = typeof m.os === 'string' ? logText(m.os, 40) : 'unknown system';
      const mem = S.members[s.id];
      if (mem && mem.status === 'blocked') { log(`blocked person tried to connect from ${s.ip}: ${s.name} (${s.id})`); send(s, { t: 'blocked' }); return s.ws.close(4005, 'blocked'); }
      const old = sessions.get(s.id);
      if (old) { old.ws.close(4009, 'replaced'); dropSession(old); }
      if (mem && mem.status === 'approved') { sessions.set(s.id, s); return goOnline(s); }
      const waiting = [...sessions.values()].filter((x) => x.state === 'pending');
      if (waiting.length >= MAX_PENDING || (!s.local && (waiting.filter((x) => x.ip === s.ip).length >= PENDING_PER_IP || !joinTry(s.ip)))) {
        send(s, { t: 'busy' });
        return s.ws.close(4008, 'busy');
      }
      sessions.set(s.id, s);
      s.state = 'pending';
      s.pendingTimer = setTimeout(() => { if (s.state === 'pending') s.ws.close(4010, 'request expired'); }, PENDING_MS);
      log(`join request from ${s.ip}: ${s.name} (${s.id}), Choopa Chat ${s.ver} on ${s.os}`);
      send(s, { t: 'pending', code: s.code });
      pushAdmin();
    }

    // ---- messages from an approved, online person
    const approvedMember = (id) => isId(id) && Object.hasOwn(S.members, id) && S.members[id].status === 'approved';
    // A friend gone bad can't spam the group's history away or flood someone with calls
    const LIMITED = new Set(['profile', 'call', 'dm', 'gm', 'dm-edit', 'gm-edit', 'react', 'unreact', 'join', 'net-test']);
    function overLimit(s) {
      const now = Date.now();
      if (now - (s.winAt || 0) > 10000) { s.winAt = now; s.writes = 0; s.warned = false; }
      if (++s.writes <= WRITES_PER_10S) return false;
      if (!s.warned) { s.warned = true; log(`${s.name} (${s.id}) is sending too fast; ignoring them for a few seconds`); }
      return true;
    }
    function handle(s, m, bin) {
      if (LIMITED.has(m.t) && overLimit(s)) return;
      switch (m.t) {
        case 'profile': {
          const mem = S.members[s.id];
          if ('name' in m) {
            const name = cleanName(m.name);
            if (nameTaken(s.id, name)) send(s, { t: 'profile-fail', name: mem.name, error: `Someone here is already called ${name}.` });
            else { mem.name = s.name = name; pushRoster(); }
          }
          if ('avatar' in m) {
            mem.avatar = validAvatar(m.avatar);
            for (const o of online()) send(o, { t: 'avatar', id: s.id, d: mem.avatar });
          }
          db.saveState();
          break;
        }
        case 'call': { // ring someone, starting a call if we're not in one
          const to = m.to;
          if (to === s.id || !approvedMember(to)) return send(s, { t: 'ring-end', to, why: 'offline' });
          const target = sessions.get(to);
          if (!target || target.state !== 'ok') { logMissedCall(s.id, to); return send(s, { t: 'ring-end', to, why: 'offline' }); }
          if (!s.call) joinCall(s, newCall());
          if (target.call === s.call) return;
          ring(s.call, s.id, to);
          break;
        }
        case 'join': {
          const c = calls.get(m.call);
          if (!c) return send(s, { t: 'call-fail', error: 'That call has ended.' });
          knock(s, c);
          break;
        }
        case 'knock-cancel': {
          for (const [k, x] of [...knocks]) if (x.from === s.id) endKnock(k, 'cancelled');
          break;
        }
        case 'knock-answer': { // someone in the call lets them in, or not
          const key = `${s.call}|${m.from}`;
          if (!s.call || !knocks.has(key)) return;
          endKnock(key, m.allow ? 'allowed' : 'declined', s.id);
          break;
        }
        case 'answer': {
          const key = `${m.call}|${s.id}`;
          const r = rings.get(key);
          if (!r) { if (m.accept) send(s, { t: 'call-fail', error: 'That call has ended.' }); return; }
          if (!m.accept) return endRing(key, 'declined');
          const c = calls.get(r.call);
          if (c) joinCall(s, c);
          break;
        }
        case 'cancel-ring': {
          const key = `${s.call}|${m.to}`;
          if (rings.has(key)) endRing(key, 'ended');
          break;
        }
        case 'leave': leaveCall(s); break;
        case 'relay': {
          const t = sessions.get(m.to);
          if (t && t.state === 'ok' && s.call && t.call === s.call) send(t, { t: 'relay', from: s.id, data: m.data });
          break;
        }
        case 'bcast': {
          const c = s.call && calls.get(s.call);
          if (!c) return;
          const fid = m.data && m.data.k === 'chat' && m.data.file && m.data.file.fid;
          if (fid) grant(fid, s.id, [...c.members]);
          for (const id of c.members) if (id !== s.id) sendTo(id, { t: 'bcast', from: s.id, data: m.data });
          break;
        }
        case 'dm': {
          const to = m.to;
          if (to === s.id || !approvedMember(to)) return;
          if (!validSealed(m)) return;
          if ((db.convs.get(convKey(s.id, to)) || []).some((x) => x.mid === m.mid)) return; // never two the same id
          if (m.fid) grant(m.fid, s.id, [to]);
          const msg = { mid: m.mid, from: s.id, to, ts: 0, iv: m.iv, ct: m.ct };
          // remembered so deleting the message also deletes its file
          if (m.fid && (fileOf(m.fid) || {}).owner === s.id) msg.fid = m.fid;
          storeDm(msg);
          send(s, { t: 'dm', m: msg });
          sendTo(to, { t: 'dm', m: msg });
          break;
        }
        case 'gm': groupMsg(s, m); break;
        case 'dm-edit': case 'gm-edit': { // people can edit their own messages (re-encrypted by them)
          if (!validSealed(m)) return;
          if (m.t === 'gm-edit') {
            const x = db.group.find((g) => g.mid === m.mid && g.from === s.id);
            if (!x) return;
            Object.assign(x, { iv: m.iv, ct: m.ct, edited: Date.now() });
            db.saveGroup();
            for (const id of Object.keys(x.keys)) sendTo(id, { t: 'gm-edit', m: forMember(x, id) });
          } else {
            if (!approvedMember(m.with) || m.with === s.id) return;
            const k = convKey(s.id, m.with);
            const x = (db.convs.get(k) || []).find((d) => d.mid === m.mid && d.from === s.id && !d.call);
            if (!x) return;
            Object.assign(x, { iv: m.iv, ct: m.ct, edited: Date.now() });
            db.saveConv(k);
            send(s, { t: 'dm-edit', m: x });
            sendTo(m.with, { t: 'dm-edit', m: x });
          }
          break;
        }
        case 'typing': { // "Alex is typing…", passed on, never stored
          const now = Date.now();
          if (now - (s.typingAt || 0) < 1000) return;
          s.typingAt = now;
          if (m.conv === 'group') { for (const o of online()) if (o !== s) send(o, { t: 'typing', conv: 'group', from: s.id }); }
          else if (approvedMember(m.conv) && m.conv !== s.id) sendTo(m.conv, { t: 'typing', conv: s.id, from: s.id });
          break;
        }
        case 'react': case 'unreact': react(s, m); break;
        case 'gm-del': { // people can delete their own group messages
          if (typeof m.mid !== 'string') return;
          const i = db.group.findIndex((x) => x.mid === m.mid && x.from === s.id);
          if (i < 0) return;
          const [gone] = db.group.splice(i, 1);
          db.saveGroup();
          if (gone.fid && (fileOf(gone.fid) || {}).owner === s.id) dropFile(gone.fid);
          for (const id of Object.keys(gone.keys)) sendTo(id, { t: 'gm-del', mid: m.mid });
          break;
        }
        case 'dm-del': { // people can delete their own messages, for both sides
          if (!isId(m.with) || typeof m.mid !== 'string') return;
          const k = convKey(s.id, m.with);
          const list = db.convs.get(k) || [];
          const i = list.findIndex((x) => x.mid === m.mid && x.from === s.id);
          if (i < 0) return;
          const [gone] = list.splice(i, 1);
          db.saveConv(k);
          if (gone.fid && (fileOf(gone.fid) || {}).owner === s.id) dropFile(gone.fid);
          send(s, { t: 'dm-del', with: m.with, mid: m.mid });
          sendTo(m.with, { t: 'dm-del', with: s.id, mid: m.mid });
          break;
        }
        case 'file-del': { // a deleted call chat message takes its file with it
          const f = fileOf(m.fid);
          if (f && f.owner === s.id && f.done) dropFile(m.fid);
          break;
        }
        case 'history': {
          if (m.with === 'group') {
            const p = page(db.group.filter((x) => forMember(x, s.id)), m);
            return send(s, { t: 'gm-history', ...p, msgs: p.msgs.map((x) => forMember(x, s.id)) });
          }
          if (!isId(m.with)) return;
          send(s, { t: 'history', with: m.with, ...page(db.convs.get(convKey(s.id, m.with)) || [], m) });
          break;
        }
        case 'read': {
          if ((!isId(m.with) && m.with !== 'group') || !Number.isFinite(m.ts)) return;
          const r = S.reads[s.id] || (S.reads[s.id] = {});
          if (!(r[m.with] >= m.ts)) { r[m.with] = m.ts; db.saveState(); }
          break;
        }
        case 'up': upload(s, m, bin); break;
        case 'upd-get': streamUpdate(s, m.platform, m.version); break;
        case 'get': streamFile(s, m.fid); break;

        case 'net-test-done': {
          const t = netTests.get(String(m.nonce));
          if (!t || t.id !== s.id) return;
          finishNetTest(t, m);
          break;
        }

        // ---- host only
        case 'net-test': {
          if (s.id !== ownerId || !isId(m.id) || m.id === ownerId) return;
          const p = sessions.get(m.id);
          const fail = (error) => send(s, { t: 'net-test-result', id: m.id, error });
          if (!p || p.state !== 'ok') return fail("They're not online.");
          if (!atLeast(p.ver, '2.6.9')) return fail(`Their app (${p.ver}) is too old for this; it needs 2.6.9 or newer.`);
          if ([...netTests.values()].some((t) => t.id === p.id)) return fail('A test with them is already running.');
          const nonce = crypto.randomBytes(6).toString('hex');
          const t = { nonce, id: p.id, name: p.name, owner: s, received: 0 };
          t.timer = setTimeout(() => finishNetTest(t, { error: 'Their app didn\'t answer.' }), 40000);
          netTests.set(nonce, t);
          log(`connection test with ${p.name} (${p.id}) started`);
          send(p, { t: 'net-test', nonce, n: NET_TEST_N, gap: 50 });
          break;
        }
        case 'approve': {
          if (s.id !== ownerId || !isId(m.id)) return;
          const p = sessions.get(m.id);
          if (!p || p.state !== 'pending') return;
          log(`${m.allow ? 'allowed' : 'denied'}: ${p.name} (${p.id})`);
          if (m.allow) {
            S.members[p.id] = { id: p.id, pub: p.pubB64, name: p.name, avatar: p.avatar, status: 'approved', added: Date.now() };
            goOnline(p);
          } else {
            S.members[p.id] = { id: p.id, pub: p.pubB64, name: p.name, status: 'blocked', added: Date.now() };
            send(p, { t: 'blocked' });
            p.ws.close(4005, 'blocked');
            dropSession(p);
          }
          db.saveState();
          pushAdmin();
          break;
        }
        case 'remove': { // also used to unblock: a removed person can ask again
          if (s.id !== ownerId || !isId(m.id) || m.id === ownerId || !Object.hasOwn(S.members, m.id)) return;
          log(`removed: ${S.members[m.id].name} (${m.id})`);
          delete S.members[m.id];
          db.saveState();
          const p = sessions.get(m.id);
          if (p) { send(p, { t: 'removed' }); p.ws.close(4006, 'removed'); dropSession(p); }
          pushAdmin();
          pushRoster();
          break;
        }
      }
    }

    // ---- connection test (nettest.js): the friend's app sends UDP probes to this port;
    // the STUN server counts the ones that arrive, which splits the loss by direction
    const netTests = new Map(); // nonce -> { id, name, owner, received, timer }
    function finishNetTest(t, m) {
      clearTimeout(t.timer);
      netTests.delete(t.nonce);
      const num = (x) => (Number.isFinite(x) && x >= 0 && x < 1e6 ? Math.round(x) : null);
      const r = { t: 'net-test-result', id: t.id };
      if (m.error) r.error = String(m.error).slice(0, 200);
      else {
        Object.assign(r, { sent: Math.min(num(m.sent) || 0, NET_TEST_N), received: t.received, got: Math.min(num(m.got) || 0, t.received) });
        for (const k of ['min', 'avg', 'max', 'jitter']) r[k] = num(m[k]);
        const pct = (a, b) => (b ? (100 * (b - a) / b).toFixed(1) : '?');
        log(`connection test with ${t.name}: to this PC ${pct(r.received, r.sent)}% lost (${r.received} of ${r.sent}), back to them ${pct(r.got, r.received)}% lost (${r.got} of ${r.received}), ping ${r.min ?? '?'}–${r.max ?? '?'} ms (avg ${r.avg ?? '?'}), jitter ${r.jitter ?? '?'} ms`);
      }
      if (r.error) log(`connection test with ${t.name}: ${r.error}`);
      if (t.owner.state === 'ok') send(t.owner, r);
    }

    // Join requests per address (a stranger with endless new keys can't flood the host's screen)
    const joinTries = new Map(); // ip -> times
    function joinTry(ip) {
      const now = Date.now();
      const t = (joinTries.get(ip) || []).filter((x) => now - x < 600000);
      if (joinTries.size > 500) for (const [k, v] of joinTries) if (!v.some((x) => now - x < 600000)) joinTries.delete(k);
      if (t.length >= JOIN_TRIES) { joinTries.set(ip, t); return false; }
      t.push(now);
      joinTries.set(ip, t);
      return true;
    }
    const preLogin = new Map(); // ip -> connections that haven't logged in yet

    // ---- connections
    // Every incoming connection goes in the host's log with its address, at most once a
    // minute per address so someone knocking over and over can't fill it
    const seenIps = new Map(); // ip -> { at, more }
    function logIncoming(ip) {
      const now = Date.now(), e = seenIps.get(ip);
      if (e && now - e.at < 60000) { e.more++; return false; }
      if (seenIps.size > 500) for (const [k, v] of seenIps) if (now - v.at >= 60000) seenIps.delete(k);
      log(`incoming connection from ${ip}${e && e.more ? ` (and ${e.more} more in the minute before)` : ''}`);
      seenIps.set(ip, { at: now, more: 0 });
      return true;
    }
    wss.on('connection', (ws, req) => {
      const raw = String((req && req.socket.remoteAddress) || 'unknown').replace(/^::ffff:/, '');
      const local = raw === '127.0.0.1' || raw === '::1';
      const s = { ws, state: 'hello', id: null, keys: null, sendSeq: 0, recvSeq: 0, call: null, ip: local ? 'this PC' : raw, local };
      const logged = !local && logIncoming(raw);
      // Until it has logged in, a connection counts against its address
      preLogin.set(raw, (preLogin.get(raw) || 0) + 1);
      let counted = true;
      s.loggedIn = () => { if (counted) { counted = false; const n = preLogin.get(raw) - 1; if (n > 0) preLogin.set(raw, n); else preLogin.delete(raw); } };
      ws.on('close', () => s.loggedIn());
      if (preLogin.get(raw) > PRELOGIN_PER_IP) { ws.terminate(); return; }
      ws.on('close', (code) => { if (logged && !s.id) log(`${raw} left without logging in (${code === 4001 ? 'no handshake' : code === 4003 ? 'wrong key proof' : code === 4002 ? 'not speaking Choopa Chat' : `code ${code}`})`); });
      ws.isAlive = true;
      ws.netSocket = req && req.socket;
      ws.on('pong', () => (ws.isAlive = true));
      const authTimer = setTimeout(() => { if (!s.keys) ws.close(4001, 'handshake timeout'); }, 10000);

      ws.on('message', (raw, isBinary) => {
        try {
          if (s.state === 'hello' || s.state === 'auth') {
            if (isBinary) return ws.close(4002, 'protocol');
            const m = JSON.parse(raw);
            if (s.state === 'hello' && m.t === 'hello') {
              s.pub = P.rawKey(m.pub); s.cEph = P.rawKey(m.eph);
              if (!s.pub || !s.cEph) return ws.close(4002, 'bad key');
              s.pubB64 = s.pub.toString('base64');
              const eph = crypto.createECDH('prime256v1');
              eph.generateKeys();
              const nonce = crypto.randomBytes(32);
              const sEph = eph.getPublicKey();
              const ss = skey.computeSecret(s.pub), ee = eph.computeSecret(s.cEph);
              s.th = P.transcript(s.pub, s.cEph, sPub, sEph, nonce);
              s.pendingKeys = P.sessionKeys(ss, ee, s.th);
              s.state = 'auth';
              ws.send(JSON.stringify({ t: 'challenge', v: 2, pub: sPub.toString('base64'), eph: sEph.toString('base64'), nonce: nonce.toString('base64') }));
            } else if (s.state === 'auth' && m.t === 'auth') {
              const want = P.proof(s.pendingKeys.mac, 'client', s.th);
              const got = Buffer.from(String(m.proof || ''), 'base64');
              if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return ws.close(4003, 'bad proof');
              s.keys = s.pendingKeys;
              s.state = 'login';
              clearTimeout(authTimer);
              ws.send(JSON.stringify({ t: 'ok', proof: P.proof(s.keys.mac, 'server', s.th).toString('base64') }));
            } else ws.close(4002, 'protocol');
            return;
          }
          if (!isBinary || !s.keys) return ws.close(4002, 'protocol');
          let frame;
          try { frame = P.open(s.keys.c2s, s.recvSeq++, raw); } catch { return ws.close(4007, 'bad frame'); }
          const { msg, bin } = frame;
          if (s.state === 'login') { if (msg.t === 'login') { s.loggedIn(); login(s, msg); } return; }
          if (s.state === 'ok') handle(s, msg, bin);
        } catch (e) {
          // Junk before the handshake is someone else knocking (logged once above), not a bug
          if (s.keys) console.error('server: message failed', e);
          ws.close(4002, 'protocol');
        }
      });
      ws.on('close', (code) => { clearTimeout(authTimer); s.closeCode = code; dropSession(s); });
      ws.on('error', () => {});
    });

    let stopping = false; // the host's app is quitting or restarting the server
    const heartbeat = setInterval(() => {
      for (const ws of wss.clients) {
        // A slow download can hold the pong back for longer than this: data still
        // leaving the PC counts as alive too (a dead connection stops taking any)
        const sock = ws.netSocket;
        const sent = sock ? sock.bytesWritten - sock.writableLength : 0;
        // (over 64 KB since the last check, more than ordinary chatter that the PC's own buffers would take)
        const flowing = sent - (ws.lastSent || 0) > 64 * 1024;
        ws.lastSent = sent;
        if (!ws.isAlive && !flowing) { ws.terminate(); continue; }
        ws.isAlive = false;
        ws.ping();
      }
    }, 15000);

    // STUN on the same port number (UDP), see stun.js
    const stun = startStun(port, (e) => console.warn(`STUN on UDP ${port} unavailable:`, e.message), (txid) => {
      const t = netTests.get(txid.subarray(0, 6).toString('hex'));
      if (t) t.received++;
    });
    wss.on('listening', () => resolve({
      port,
      setOwner,
      publishUpdate,
      publishCode,
      updates: () => ({ ...updates }),
      close: () => {
        stopping = true;
        clearInterval(heartbeat);
        for (const r of rings.values()) clearTimeout(r.timer);
        for (const k of knocks.values()) clearTimeout(k.timer);
        for (const t of netTests.values()) clearTimeout(t.timer);
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        stun.then((x) => x.close());
        db.flush();
      },
    }));
    wss.on('error', reject);
  });
}

module.exports = { startServer };
