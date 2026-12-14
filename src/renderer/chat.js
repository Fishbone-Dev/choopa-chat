'use strict';
/* Messages: direct messages, the in-call chat, and attachments.
 *
 * Direct messages are end-to-end encrypted between the two people: the key comes
 * from ECDH between their identity keys, so the host's server stores them but
 * can't read them. The in-call chat isn't stored anywhere.
 * Attachments (images, GIFs, video, any file up to 100 MB) are encrypted with a
 * random key, uploaded to the server in chunks, and the key travels inside the
 * message. Downloaded files are cached in IndexedDB.
 */

const MAX_FILE = 100 * 1024 * 1024;
const AUTO_LOAD = 30 * 1024 * 1024; // bigger videos wait for a click
const IMAGE_TYPES = /^image\/(png|jpeg|gif|webp|avif|bmp)$/;
const VIDEO_TYPES = /^video\/(mp4|webm|ogg|quicktime|x-matroska)$/;
const fmtSize = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
const kindOf = (mime) => (IMAGE_TYPES.test(mime) ? 'image' : VIDEO_TYPES.test(mime) ? 'video' : 'file');

// ---------------------------------------------------------------- file cache (IndexedDB)
const FileCache = {
  db: null,
  open() {
    if (this.db) return this.db;
    this.db = new Promise((resolve) => {
      const r = indexedDB.open('choopa-files', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    });
    return this.db;
  },
  async get(fid) {
    const db = await this.open();
    if (!db) return null;
    return new Promise((resolve) => {
      const r = db.transaction('files').objectStore('files').get(fid);
      r.onsuccess = () => resolve(r.result ? r.result.blob : null);
      r.onerror = () => resolve(null);
    });
  },
  async put(fid, blob) {
    const db = await this.open();
    if (!db || blob.size > 60 * 1024 * 1024) return;
    const tx = db.transaction('files', 'readwrite');
    tx.objectStore('files').put({ blob, at: Date.now() }, fid);
    tx.oncomplete = () => this.trim(db);
  },
  // At most 1 GB on disk: the oldest files go first (they can be downloaded again)
  trim(db) {
    const all = [];
    const store = db.transaction('files', 'readwrite').objectStore('files');
    store.openCursor().onsuccess = (e) => {
      const cur = e.target.result;
      if (cur) { all.push({ key: cur.key, at: cur.value.at || 0, size: cur.value.blob ? cur.value.blob.size : 0 }); return cur.continue(); }
      let total = all.reduce((n, x) => n + x.size, 0);
      for (const x of all.sort((a, b) => a.at - b.at)) {
        if (total <= 1024 * 1024 * 1024) break;
        store.delete(x.key);
        total -= x.size;
      }
    };
  },
  async del(fid) {
    const db = await this.open();
    if (db) db.transaction('files', 'readwrite').objectStore('files').delete(fid);
  },
};

// ---------------------------------------------------------------- upload / download
const Files = {
  uploads: new Map(),   // fid -> { resolve, reject }
  downloads: new Map(), // fid -> { key, n, parts, got, resolve, reject, progress }
  urls: new Map(),      // fid -> Promise<object URL>
  shown: new Map(),     // fid -> object URL, oldest first

  async upload(file, onProgress) {
    if (file.size > MAX_FILE) throw new Error(`${file.name} is bigger than 100 MB.`);
    if (!file.size) throw new Error(`${file.name} is empty.`);
    const fid = randHex(16);
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const key = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
    const n = Math.ceil(file.size / CHUNK);
    let failed = null; // set as soon as the server refuses, so we stop sending
    const done = new Promise((resolve, reject) => this.uploads.set(fid, { resolve, reject: (e) => { failed = e; reject(e); } }));
    done.catch(() => {});
    try {
      for (let i = 0; i < n; i++) {
        if (failed) throw failed;
        const pt = await file.slice(i * CHUNK, (i + 1) * CHUNK).arrayBuffer();
        const ct = await subtle.encrypt({ name: 'AES-GCM', iv: ivFor(i) }, key, pt);
        await Net.drain();
        if (!(await Net.send({ t: 'up', fid, i, n, size: file.size }, ct))) throw new Error('Lost the connection while sending.');
        onProgress && onProgress((i + 1) / n);
      }
      await Promise.race([done, sleep(120000).then(() => { throw new Error('The server didn\'t confirm the upload.'); })]);
    } finally { this.uploads.delete(fid); }
    this.keep(fid, URL.createObjectURL(file));
    FileCache.put(fid, file);
    const meta = { fid, key: b64(raw), n, size: file.size, name: String(file.name || 'file').slice(0, 200), mime: file.type || 'application/octet-stream' };
    if (kindOf(meta.mime) === 'image') {
      try { const bmp = await createImageBitmap(file); meta.w = bmp.width; meta.h = bmp.height; bmp.close(); } catch {}
    }
    return meta;
  },

  // Object URL for an attachment, downloading (and caching) it if needed
  get(meta, onProgress) {
    if (this.urls.has(meta.fid)) return this.urls.get(meta.fid);
    const p = (async () => {
      const cached = await FileCache.get(meta.fid);
      if (cached) return URL.createObjectURL(cached);
      const key = await subtle.importKey('raw', unb64(meta.key), 'AES-GCM', false, ['decrypt']);
      const blob = await new Promise((resolve, reject) => {
        this.downloads.set(meta.fid, { key, n: meta.n, parts: new Array(meta.n), got: 0, resolve, reject, progress: onProgress, mime: meta.mime });
        Net.send({ t: 'get', fid: meta.fid }).then((ok) => { if (!ok) { this.downloads.delete(meta.fid); reject(new Error('offline')); } });
      });
      FileCache.put(meta.fid, blob);
      return URL.createObjectURL(blob);
    })();
    this.urls.set(meta.fid, p);
    p.then((url) => this.keep(meta.fid, url), () => this.urls.delete(meta.fid)); // a failure allows a retry later
    return p;
  },
  // Downloaded files live in memory as long as their URL does. The app runs for days in
  // the tray, so only the newest 30 stay; older ones that aren't on screen are let go
  // (opening them again reads the disk cache).
  keep(fid, url) {
    this.urls.set(fid, Promise.resolve(url));
    this.shown.set(fid, url);
    for (const [f, u] of this.shown) {
      if (this.shown.size <= 30) break;
      if (f !== fid && !document.querySelector(`[src="${CSS.escape(u)}"]`)) this.drop(f);
    }
  },
  drop(fid) {
    const u = this.shown.get(fid);
    if (u) URL.revokeObjectURL(u);
    this.shown.delete(fid);
    this.urls.delete(fid);
  },

  async onMsg(m, bin) {
    if (m.t === 'up-done' || m.t === 'up-fail') {
      const u = this.uploads.get(m.fid);
      if (!u) return;
      if (m.t === 'up-done') u.resolve(); else u.reject(new Error(m.error && m.error.length > 12 ? m.error : 'The server refused the file.'));
    } else if (m.t === 'chunk') {
      const d = this.downloads.get(m.fid);
      if (!d || d.parts[m.i]) return;
      try { d.parts[m.i] = await subtle.decrypt({ name: 'AES-GCM', iv: ivFor(m.i) }, d.key, bin); }
      catch { this.downloads.delete(m.fid); return d.reject(new Error('corrupt')); }
      d.got++;
      d.progress && d.progress(d.got / d.n);
      if (d.got === d.n) { this.downloads.delete(m.fid); d.resolve(new Blob(d.parts, { type: d.mime })); }
    } else if (m.t === 'get-fail') {
      const d = this.downloads.get(m.fid);
      if (d) { this.downloads.delete(m.fid); d.reject(new Error('unavailable')); }
    }
  },

  // The message it belonged to was deleted
  forget(meta) {
    if (!meta || !meta.fid) return;
    this.drop(meta.fid);
    FileCache.del(meta.fid);
  },

  // Connection dropped: in-flight transfers can't finish
  failAll() {
    for (const d of this.downloads.values()) d.reject(new Error('offline'));
    this.downloads.clear();
    for (const u of this.uploads.values()) u.reject(new Error('Lost the connection while sending.'));
  },
};

// ---------------------------------------------------------------- message rendering
function linkify(el, text) {
  const parts = text.split(/(https?:\/\/[^\s<]+)/g);
  for (const part of parts) {
    if (/^https?:\/\//.test(part)) {
      const a = document.createElement('a');
      a.href = part; a.textContent = part; a.target = '_blank'; a.rel = 'noreferrer';
      el.appendChild(a);
    } else el.appendChild(document.createTextNode(part));
  }
}

function attachmentEl(file, { localUrl } = {}) {
  const box = document.createElement('div');
  const kind = kindOf(file.mime);
  box.className = 'att att-' + kind;
  const load = (el, onUrl) => {
    const prog = document.createElement('div');
    prog.className = 'att-progress';
    el.appendChild(prog);
    const src = localUrl ? Promise.resolve(localUrl) : file.fid ? Files.get(file, (p) => { prog.style.width = Math.round(p * 100) + '%'; }) : null;
    if (!src) return;
    src.then((url) => { prog.remove(); onUrl(url); })
      .catch(() => { prog.remove(); el.classList.add('att-missing'); el.title = 'This file is no longer available.'; });
  };
  if (kind === 'image') {
    const img = document.createElement('img');
    img.alt = file.name || '';
    img.draggable = false;
    if (file.w && file.h) {
      const scale = Math.min(1, 360 / file.w, 280 / file.h);
      box.style.width = Math.max(48, Math.round(file.w * scale)) + 'px';
      box.style.aspectRatio = `${file.w} / ${file.h}`;
    }
    box.appendChild(img);
    load(box, (url) => { img.src = url; box.classList.add('ready'); });
    img.onclick = () => img.src && openLightbox(img.src);
  } else if (kind === 'video') {
    const startVideo = () => {
      box.innerHTML = '';
      const v = document.createElement('video');
      v.controls = true; v.preload = 'metadata'; v.playsInline = true;
      v.volume = store.get('videoVol', 1); v.muted = store.get('videoMuted', false); // as the last video was left
      v.onvolumechange = () => { store.set('videoVol', v.volume); store.set('videoMuted', v.muted); };
      box.appendChild(v);
      load(box, (url) => { v.src = url; box.classList.add('ready'); });
    };
    if (localUrl || file.size <= AUTO_LOAD) startVideo();
    else {
      box.innerHTML = `<button class="att-play">${I.play}<span>Play video · ${fmtSize(file.size)}</span></button>`;
      box.querySelector('button').onclick = startVideo;
    }
  } else {
    box.innerHTML = `<div class="att-icon">${I.file}</div><div class="att-meta"><div class="att-name"></div><div class="att-size">${fmtSize(file.size || 0)}</div></div><button class="att-save" title="Save">${I.download}</button>`;
    box.querySelector('.att-name').textContent = file.name || 'file';
    box.querySelector('.att-save').onclick = async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      await saveAttachment(file, localUrl);
      b.disabled = false;
    };
  }
  return box;
}

function dayLabel(ts) {
  const d = new Date(ts), now = new Date();
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, now)) return 'Today';
  if (same(d, new Date(Date.now() - 86400000))) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

// One message bubble. m = { from, ts, text, file, pending, progress, localUrl }
const msgData = new WeakMap(); // bubble -> its message, for the right-click menu
function msgEl(m, prev) {
  const mine = m.from === S.me.id || m.from === 'me';
  const name = mine ? S.me.name : userName(m.from);
  const cont = prev && prev.from === m.from && m.ts - prev.ts < 5 * 60 * 1000 && !prev.system;
  const d = document.createElement('div');
  d.className = 'msg' + (mine ? ' mine' : '') + (cont ? ' cont' : '') + (m.pending ? ' pending' : '');
  if (m.mid) d.dataset.mid = m.mid;
  d.dataset.from = mine ? S.me.id : m.from;
  msgData.set(d, m);
  const time = fmtTime(m.ts);
  d.innerHTML = `<div class="meta"><b></b>${time}</div>`;
  d.querySelector('b').textContent = name;
  d.querySelector('b').style.color = colorFor(name);
  if (m.reply) d.appendChild(replyQuoteEl(m.reply));
  const bubble = document.createElement('div'); // text and attachment; the hover buttons sit on its corner
  bubble.className = 'msg-bubble';
  d.appendChild(bubble);
  if (m.text) {
    const body = document.createElement('div');
    body.className = 'body' + (Emoji.isJumbo(m.text) ? ' jumbo' : '');
    linkify(body, String(m.text).slice(0, 4000));
    if (m.mentions && m.mentions.length) markMentions(body, m.mentions);
    if (m.edited) body.insertAdjacentHTML('beforeend', ' <span class="edited">(edited)</span>');
    bubble.appendChild(body);
  }
  if (!mine && ((m.mentions && m.mentions.includes(S.me.id)) || (m.reply && m.reply.from === S.me.id && m.to === GROUP))) d.classList.add('mentioned');
  if (m.file) {
    bubble.appendChild(attachmentEl(m.file, { localUrl: m.localUrl }));
    if (m.pending) {
      const p = document.createElement('div');
      p.className = 'up-progress';
      p.innerHTML = '<i></i>';
      p.firstChild.style.width = Math.round((m.progress || 0) * 100) + '%';
      d.appendChild(p);
    }
  }
  return d;
}

function scrolledToBottom(box) { return box.scrollHeight - box.scrollTop - box.clientHeight < 60; }

// ---------------------------------------------------------------- call chat
const callChat = { last: null };
function addCallChat(from, data) {
  const box = $('#messages');
  const atBottom = scrolledToBottom(box);
  const local = from === 'me'; // only our own messages carry local-only fields
  const m = { from, ts: Number(data.ts) || Date.now(), text: typeof data.text === 'string' ? data.text : '', file: validFile(data.file) };
  if (local) Object.assign(m, { localUrl: data.localUrl, pending: data.pending, progress: data.progress, mid: data.mid });
  else if (typeof data.mid === 'string' && /^[0-9a-f]{16}$/.test(data.mid)) m.mid = data.mid;
  if (!m.text && !m.file) return;
  const el = msgEl(m, callChat.last);
  const old = local && m.mid && box.querySelector(`.msg.mine[data-mid="${m.mid}"]`);
  if (old) old.replaceWith(el); else { box.appendChild(el); callChat.last = m; }
  if (atBottom || from === 'me' || from === S.me.id) box.scrollTop = box.scrollHeight;
  if (from !== 'me' && from !== S.me.id) {
    if (!S.chatOpen || !document.hasFocus() || S.view !== 'call') { S.unread += S.chatOpen && S.view === 'call' ? 0 : 1; renderControls(); }
    sound('msg');
  }
}
function sysMsg(text) {
  const d = document.createElement('div');
  d.className = 'msg system';
  callChat.last = { system: true };
  d.textContent = text;
  $('#messages').appendChild(d);
  $('#messages').scrollTop = $('#messages').scrollHeight;
}
function sendCallText(text) {
  const ts = Date.now(), mid = randHex(8);
  broadcast({ k: 'chat', mid, text, ts });
  addCallChat('me', { mid, text, ts });
}
// Take a bubble out, and keep the name header on the message that followed it
function removeMsgEl(el) {
  const prev = el.previousElementSibling, next = el.nextElementSibling;
  el.remove();
  if (next && next.classList.contains('cont') && !(prev && prev.matches('.msg:not(.system)') && prev.dataset.from === next.dataset.from)) next.classList.remove('cont');
  // A day heading with nothing left under it
  if (prev && prev.classList.contains('day-sep') && (!next || next.classList.contains('day-sep'))) prev.remove();
}
function deleteCallMsg(el) {
  const m = msgData.get(el);
  if (!m || !m.mid) return;
  broadcast({ k: 'chat-del', mid: m.mid });
  if (m.file && m.file.fid) Net.send({ t: 'file-del', fid: m.file.fid });
  if (!el.nextElementSibling) callChat.last = null;
  removeMsgEl(el);
}
function onCallChatDel(from, mid) {
  if (typeof mid !== 'string' || !/^[0-9a-f]{16}$/.test(mid)) return;
  const el = $(`#messages .msg[data-mid="${mid}"][data-from="${from}"]`);
  if (!el) return;
  Files.forget((msgData.get(el) || {}).file);
  if (!el.nextElementSibling) callChat.last = null;
  removeMsgEl(el);
}
async function sendCallFiles(files) {
  for (const f of files) {
    const mid = randHex(8);
    const local = { mid, ts: Date.now(), file: { name: f.name, mime: f.type, size: f.size }, localUrl: URL.createObjectURL(f), pending: true, progress: 0 };
    addCallChat('me', local);
    try {
      const file = await Files.upload(f, (p) => { const bar = $(`#messages .msg[data-mid="${mid}"] .up-progress i`); if (bar) bar.style.width = Math.round(p * 100) + '%'; });
      const ts = Date.now();
      broadcast({ k: 'chat', mid, text: '', ts, file });
      addCallChat('me', { mid, ts, file, localUrl: local.localUrl });
    } catch (e) {
      $(`#messages .msg[data-mid="${mid}"]`)?.remove();
      toast(e.message || "Couldn't send that file.", true);
    }
  }
}

// Only accept attachment descriptions that look right
function validFile(f) {
  if (!f || typeof f !== 'object') return null;
  const ok = typeof f.name === 'string' && typeof f.mime === 'string' && Number.isSafeInteger(f.size) && f.size >= 0 &&
    (f.fid === undefined || (/^[0-9a-f]{32}$/.test(f.fid) && typeof f.key === 'string' && f.key.length === 44 && Number.isSafeInteger(f.n) && f.n === Math.ceil(f.size / CHUNK)));
  if (!ok) return null;
  const out = { name: f.name.slice(0, 200), mime: f.mime.slice(0, 100), size: f.size };
  if (f.fid) Object.assign(out, { fid: f.fid, key: f.key, n: f.n });
  if (Number.isSafeInteger(f.w) && Number.isSafeInteger(f.h) && f.w > 0 && f.h > 0 && f.w < 30000 && f.h < 30000) Object.assign(out, { w: f.w, h: f.h });
  return out;
}

// ---------------------------------------------------------------- direct messages
const Convs = new Map(); // peer id -> { msgs: [], loaded, more, loading }
const dmKeys = new Map();
function conv(id) {
  if (!Convs.has(id)) Convs.set(id, { msgs: [], loaded: false, more: false, loading: false });
  return Convs.get(id);
}
async function dmKey(peer) {
  if (dmKeys.has(peer)) return dmKeys.get(peer);
  const u = S.users.get(peer);
  if (!u || !u.pub) throw new Error('unknown person');
  const p = (async () => {
    const shared = await ecdh(Me.priv, unb64(u.pub));
    const base = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('choopa-dm-v1'), info: enc.encode([Me.id, peer].sort().join('|')) },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  })();
  dmKeys.set(peer, p);
  p.catch(() => dmKeys.delete(peer));
  return p;
}
// The sender and recipient are bound into the ciphertext, so the server can't
// pass off a message as coming from someone else.
const dmAad = (from, to) => enc.encode(`choopa-dm|${from}|${to}`);
async function sealDm(to, body) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: dmAad(Me.id, to) }, await dmKey(to), enc.encode(JSON.stringify(body)));
  return { iv: b64(iv), ct: b64(ct) };
}
async function openDm(m) {
  if (m.to === GROUP) return openGroupMsg(m);
  const peer = m.from === Me.id ? m.to : m.from;
  if (typeof m.mid !== 'string' || !/^[0-9a-f]{16,32}$/.test(m.mid)) m = { ...m, mid: randHex(8) };
  if (!Number.isFinite(m.ts)) m = { ...m, ts: Date.now() };
  // Written by the server, not encrypted: a call nobody answered
  if (m.call === 'missed') return { mid: m.mid, from: m.from, to: m.to, ts: m.ts, text: '', call: 'missed', system: true };
  try {
    const key = await dmKey(peer);
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(m.iv), additionalData: dmAad(m.from, m.to) }, key, unb64(m.ct));
    const body = JSON.parse(dec.decode(pt));
    return { mid: m.mid, from: m.from, ts: m.ts, text: typeof body.text === 'string' ? body.text.slice(0, 4000) : '', file: validFile(body.file), reply: validReply(body.reply), edited: !!m.edited, reacts: await openReacts(m, key) };
  } catch { return { mid: m.mid, from: m.from, ts: m.ts, text: '', broken: true }; }
}

// ---------------------------------------------------------------- group chat
// Everyone approved is in it. Each message gets its own key, which the sender
// wraps for every member with the key the two of them share (the one DMs use),
// so the server can't read it. People approved later can't read older messages.
const GROUP = 'group';
const isId = (s) => typeof s === 'string' && /^[0-9a-f]{16}$/.test(s);
const msgKeys = new Map(); // group message id -> its key (reactions use it too)
const gmAad = (mid, from) => enc.encode(`choopa-gm|${mid}|${from}`);
const gmKeyAad = (mid, from, to) => enc.encode(`choopa-gm-key|${mid}|${from}|${to}`);
const aesKey = (raw) => subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
async function sealGroup(mid, body) {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const key = await aesKey(raw);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: gmAad(mid, Me.id) }, key, enc.encode(JSON.stringify(body)));
  const keys = {};
  for (const u of S.users.values()) {
    try {
      const kiv = crypto.getRandomValues(new Uint8Array(12));
      const wk = await subtle.encrypt({ name: 'AES-GCM', iv: kiv, additionalData: gmKeyAad(mid, Me.id, u.id) }, await dmKey(u.id), raw);
      keys[u.id] = { iv: b64(kiv), k: b64(wk) };
    } catch {}
  }
  msgKeys.set(mid, key);
  return { iv: b64(iv), ct: b64(ct), keys };
}
async function openGroupMsg(m) {
  const base = { mid: m.mid, from: m.from, to: GROUP, ts: Number.isFinite(m.ts) ? m.ts : Date.now(), text: '' };
  if (typeof m.mid !== 'string' || !/^[0-9a-f]{16,32}$/.test(m.mid)) return { ...base, mid: randHex(8), broken: true };
  try {
    const raw = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(m.k.iv), additionalData: gmKeyAad(m.mid, m.from, Me.id) }, await dmKey(m.from), unb64(m.k.k));
    const key = await aesKey(raw);
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(m.iv), additionalData: gmAad(m.mid, m.from) }, key, unb64(m.ct));
    const body = JSON.parse(dec.decode(pt));
    msgKeys.set(m.mid, key);
    const mentions = Array.isArray(body.mentions) ? body.mentions.filter(isId).slice(0, 64) : [];
    return { ...base, text: typeof body.text === 'string' ? body.text.slice(0, 4000) : '', file: validFile(body.file), mentions, reply: validReply(body.reply), edited: !!m.edited, reacts: await openReacts(m, key) };
  } catch { return { ...base, broken: true }; }
}

// ---------------------------------------------------------------- reactions
// Encrypted with the key of the message they're on, so whoever can read the
// message can see them, and the server can't.
const reactAad = (mid, by) => enc.encode(`choopa-react|${mid}|${by}`);
const isEmoji = (e) => typeof e === 'string' && e.length <= 32 && /\p{Extended_Pictographic}/u.test(e) && !/[\p{L}\p{N}<>]/u.test(e.replace(/[#*0-9]\uFE0F?\u20E3/g, ''));
async function openReact(r, mid, key) {
  try {
    if (!r || typeof r.rid !== 'string' || !isId(r.by)) return null;
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(r.iv), additionalData: reactAad(mid, r.by) }, key, unb64(r.ct));
    const e = dec.decode(pt);
    return isEmoji(e) ? { rid: r.rid, by: r.by, e } : null;
  } catch { return null; }
}
async function openReacts(m, key) {
  const all = await Promise.all((Array.isArray(m.reacts) ? m.reacts : []).map((r) => openReact(r, m.mid, key)));
  return all.filter(Boolean);
}
const reactKey = (convId, mid) => (convId === GROUP ? msgKeys.get(mid) : dmKey(convId));
async function toggleReact(convId, m, e) {
  if (!Net.online()) return toast("You're offline right now.", true);
  if (!m.mid || m.pending || m.broken || m.call) return;
  const mine = (m.reacts || []).find((r) => r.by === Me.id && r.e === e);
  if (mine) return Net.send({ t: 'unreact', conv: convId, mid: m.mid, rid: mine.rid });
  const key = await reactKey(convId, m.mid);
  if (!key) return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: reactAad(m.mid, Me.id) }, key, enc.encode(e));
  Net.send({ t: 'react', conv: convId, mid: m.mid, rid: randHex(8), iv: b64(iv), ct: b64(ct) });
}
async function onReact(msg) {
  const m = conv(msg.conv).msgs.find((x) => x.mid === msg.mid);
  if (!m) return;
  const key = await reactKey(msg.conv, msg.mid);
  const r = key && await openReact(msg.r, msg.mid, key);
  if (!r) return;
  m.reacts = (m.reacts || []).filter((x) => x.rid !== r.rid).concat(r);
  refreshReacts(msg.conv, m);
}
function onUnreact(msg) {
  const m = conv(msg.conv).msgs.find((x) => x.mid === msg.mid);
  if (!m || !m.reacts) return;
  m.reacts = m.reacts.filter((x) => x.rid !== msg.rid);
  refreshReacts(msg.conv, m);
}
function refreshReacts(convId, m) {
  if (S.view !== 'dm' || S.dm !== convId) return;
  const el = $(`#dm-messages .msg[data-mid="${m.mid}"]`);
  if (!el) return;
  const box = $('#dm-messages'), atBottom = scrolledToBottom(box);
  drawReacts(el, convId, m);
  if (atBottom) box.scrollTop = box.scrollHeight;
}
// Chips under a message (😂 2) and the button that adds one
function drawReacts(el, convId, m) {
  el.querySelector('.reacts')?.remove();
  if (m.pending || m.broken || m.call || !m.mid) return;
  if (!el.querySelector('.msg-tools')) {
    const tools = document.createElement('div');
    tools.className = 'msg-tools';
    const reply = document.createElement('button');
    reply.className = 'reply-btn';
    reply.title = 'Reply';
    reply.innerHTML = I.reply;
    reply.onclick = (e) => { e.stopPropagation(); startReply(convId, m); };
    const add = document.createElement('button');
    add.className = 'react-add';
    add.title = 'Add reaction';
    add.innerHTML = I.smile;
    add.onclick = (e) => { e.stopPropagation(); Emoji.open(add, (ch) => toggleReact(convId, m, ch)); };
    tools.append(reply, add);
    if (m.from === Me.id && m.text && !m.file) {
      const pen = document.createElement('button');
      pen.className = 'edit-btn';
      pen.title = 'Edit';
      pen.innerHTML = I.pencil;
      pen.onclick = (e) => { e.stopPropagation(); startEdit(convId, m); };
      tools.prepend(pen);
    }
    (el.querySelector('.msg-bubble') || el).appendChild(tools);
  }
  if (!m.reacts || !m.reacts.length) return;
  const groups = new Map();
  for (const r of m.reacts) { if (!groups.has(r.e)) groups.set(r.e, []); groups.get(r.e).push(r.by); }
  const row = document.createElement('div');
  row.className = 'reacts';
  for (const [e, by] of groups) {
    const b = document.createElement('button');
    b.className = 'react' + (by.includes(Me.id) ? ' mine' : '');
    b.title = [...new Set(by)].map((id) => (id === Me.id ? 'You' : userName(id))).join(', ');
    b.innerHTML = '<span class="re"></span><span class="rn"></span>';
    b.querySelector('.re').textContent = e;
    b.querySelector('.rn').textContent = new Set(by).size;
    b.onclick = () => toggleReact(convId, m, e);
    row.appendChild(b);
  }
  el.appendChild(row);
}

function openConversation(id) {
  if (id !== GROUP && (!S.users.has(id) || id === S.me.id)) return;
  S.dm = id;
  showView('dm');
  const c = conv(id);
  c.newCount = S.unreadDm.get(id) || 0; // where the "New" line goes (counted back from the end)
  if (editing && editing.conv !== id) cancelEdit();
  renderDm(true);
  renderReplyBar();
  renderTyping();
  if (!c.loaded && !c.loading) loadHistory(id);
  markRead(id);
  setTimeout(() => $('#dm-input').focus(), 0);
}
function loadHistory(id) {
  const c = conv(id);
  if (c.loading || !Net.online()) return;
  c.loading = true;
  const oldest = c.msgs.find((m) => !m.pending);
  Net.send({ t: 'history', with: id, limit: 60, before: c.loaded && oldest ? oldest.ts : undefined });
}
async function onHistory(msg) {
  if (msg.t === 'gm-history') msg = { ...msg, with: GROUP };
  const c = conv(msg.with);
  const got = await Promise.all(msg.msgs.map(openDm));
  const known = new Set(c.msgs.map((m) => m.mid));
  c.msgs = [...got.filter((m) => !known.has(m.mid)), ...c.msgs].sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0) || a.ts - b.ts);
  const first = !c.loaded;
  c.loaded = true;
  c.loading = false;
  c.more = msg.more;
  if (S.view === 'dm' && S.dm === msg.with) {
    const box = $('#dm-messages');
    const fromBottom = box.scrollHeight - box.scrollTop;
    renderDm(first);
    if (!first) box.scrollTop = box.scrollHeight - fromBottom; // keep the reading position after loading older messages
    markRead(msg.with);
  }
}
async function onDm(raw) {
  const peer = raw.to === GROUP ? GROUP : raw.from === Me.id ? raw.to : raw.from;
  stopTyping(peer, raw.from);
  const m = await openDm(raw);
  const c = conv(peer);
  const i = c.msgs.findIndex((x) => x.mid === m.mid);
  if (i >= 0 && c.msgs[i].from !== m.from) return; // someone reusing another person's message id
  if (i >= 0) { m.localUrl = c.msgs[i].localUrl; c.msgs[i] = m; } // our own message, now stored
  else if (c.loaded) c.msgs.push(m);
  const viewing = S.view === 'dm' && S.dm === peer;
  if (viewing) appendOrReplaceDm(m);
  if (raw.from !== Me.id) {
    if (viewing && document.hasFocus()) markRead(peer, m.ts);
    else if (m.call) { // the ringing already made a sound and a notification
      S.unreadDm.set(peer, (S.unreadDm.get(peer) || 0) + 1);
      const x = S.missed.get(peer);
      S.missed.set(peer, { n: (x ? x.n : 0) + 1, ts: m.ts });
      renderNav();
      updateBadge();
    } else {
      S.unreadDm.set(peer, (S.unreadDm.get(peer) || 0) + 1);
      renderNav();
      updateBadge();
      const repliedTo = peer === GROUP && m.reply && m.reply.from === Me.id;
      const mentioned = peer === GROUP && ((m.mentions || []).includes(Me.id) || repliedTo);
      if (peer === GROUP && S.groupMuted && !mentioned) return; // counted, but quietly
      sound('msg');
      const what = m.text || (m.file ? attachmentLabel(m.file) : 'New message');
      if (mentioned) notify(`${userName(m.from)} ${repliedTo ? 'replied to you' : 'mentioned you'}`, what, () => openConversation(GROUP));
      else if (peer === GROUP) notify('Group chat', `${userName(m.from)}: ${what}`, () => openConversation(GROUP));
      else notify(userName(peer), what, () => openConversation(peer));
      api().attention({});
    }
  }
}
function deleteDm(peer, m) {
  if (!Net.online()) return toast("You're offline right now.", true);
  if (peer === GROUP) Net.send({ t: 'gm-del', mid: m.mid });
  else Net.send({ t: 'dm-del', with: peer, mid: m.mid });
}
function onDmDel(msg) {
  if (msg.t === 'gm-del') msg = { ...msg, with: GROUP };
  const c = conv(msg.with);
  const i = c.msgs.findIndex((x) => x.mid === msg.mid);
  if (i < 0) return;
  const [m] = c.msgs.splice(i, 1);
  Files.forget(m.file);
  if (S.view === 'dm' && S.dm === msg.with) {
    const el = $(`#dm-messages [data-mid="${m.mid}"]`);
    if (el) removeMsgEl(el); // just that one, so a playing video elsewhere keeps playing
  }
}
// Someone changed their picture: only the header and the big picture at the top show it
function refreshDmAvatars() {
  renderDmHead();
  const a = $('#dm-messages .dm-top .avatar');
  if (!a) return;
  if (S.dm === GROUP) groupAvatar(a);
  else { const u = S.users.get(S.dm); if (u) fillAvatar(a, u.name, u.avatar); }
}
const attachmentLabel = (f) => ({ image: f.mime === 'image/gif' ? 'Sent a GIF' : 'Sent a picture', video: 'Sent a video', file: 'Sent a file' })[kindOf(f.mime)];

function markRead(peer, ts) {
  const c = conv(peer);
  // Only server timestamps: a pending message carries this PC's clock, which may be off
  const stored = c.msgs.filter((m) => !m.pending);
  const last = ts || (stored.length ? stored[stored.length - 1].ts : 0);
  if (S.unreadDm.get(peer) || S.missed.has(peer)) { S.unreadDm.delete(peer); S.missed.delete(peer); renderNav(); updateBadge(); }
  if (last && Net.online()) Net.send({ t: 'read', with: peer, ts: last });
}

function renderDm(scrollDown) {
  const id = S.dm;
  const group = id === GROUP;
  const u = group ? null : S.users.get(id);
  if (!group && !u) return;
  renderDmHead();
  const c = conv(id);
  const box = $('#dm-messages');
  box.innerHTML = '';
  const top = document.createElement('div');
  top.className = 'dm-top';
  if (c.loaded && !c.more) {
    top.innerHTML = `<div class="avatar big"></div><h3></h3><p></p>`;
    top.querySelector('p').textContent = group
      ? 'This is the start of the group chat. Everyone here can read it, and nobody else (not even the server). People who join later only see what\'s sent after they arrive.'
      : `This is the start of your messages with ${u.name}. Only the two of you can read them.`;
  } else if (c.more) top.innerHTML = '<button class="ghost load-more">Load older messages</button>';
  else top.innerHTML = '<div class="waiting">Loading…</div>';
  if (top.querySelector('.avatar')) {
    if (group) groupAvatar(top.querySelector('.avatar'));
    else fillAvatar(top.querySelector('.avatar'), u.name, u.avatar);
    top.querySelector('h3').textContent = group ? 'Group chat' : u.name;
  }
  if (top.querySelector('.load-more')) top.querySelector('.load-more').onclick = () => loadHistory(id);
  box.appendChild(top);
  let prev = null;
  const firstNew = newLineMid(c);
  for (const m of c.msgs) {
    if (m.mid === firstNew) {
      const line = document.createElement('div');
      line.className = 'new-line';
      line.innerHTML = '<span>New</span>';
      box.appendChild(line);
    }
    appendDmEl(box, m, prev); prev = m;
  }
  if (firstNew && scrollDown) { // start at the first unread message rather than the very bottom
    const line = box.querySelector('.new-line');
    if (line && line.offsetTop > box.clientHeight / 2) { box.scrollTop = line.offsetTop - 80; scrollDown = false; }
  }
  if (scrollDown) box.scrollTop = box.scrollHeight;
}
function appendDmEl(box, m, prev) {
  if (!prev || new Date(prev.ts).toDateString() !== new Date(m.ts).toDateString()) {
    const sep = document.createElement('div');
    sep.className = 'day-sep';
    sep.textContent = dayLabel(m.ts);
    box.appendChild(sep);
    prev = null;
  }
  const el = m.call ? callEntryEl(m) : m.broken ? Object.assign(document.createElement('div'), { className: 'msg system', textContent: "A message couldn't be decrypted." }) : dmMsgEl(m, prev);
  box.appendChild(el);
  return el;
}
function dmMsgEl(m, prev) {
  const el = msgEl(m, prev);
  drawReacts(el, S.dm, m);
  return el;
}
// "Missed call" line in a conversation
function callEntryEl(m) {
  const mine = m.from === Me.id;
  const d = document.createElement('div');
  d.className = 'msg call-entry' + (mine ? '' : ' missed');
  d.dataset.mid = m.mid;
  const time = fmtTime(m.ts);
  d.innerHTML = `<span class="ce-icon">${I.phoneMissed}</span><span class="ce-text"></span><span class="ce-time">${time}</span>`;
  d.querySelector('.ce-text').textContent = mine ? `You called ${userName(m.to)}. No answer.` : `Missed call from ${userName(m.from)}`;
  if (!mine) {
    const b = document.createElement('button');
    b.className = 'ghost small';
    b.textContent = 'Call back';
    b.onclick = () => callBack(m.from);
    d.appendChild(b);
  }
  return d;
}
function appendOrReplaceDm(m) {
  const box = $('#dm-messages');
  const atBottom = scrolledToBottom(box);
  const old = m.mid && box.querySelector(`.msg[data-mid="${m.mid}"]`);
  if (old) {
    const c = conv(S.dm);
    const i = c.msgs.findIndex((x) => x.mid === m.mid);
    old.replaceWith(m.broken || m.call ? appendDmEl(document.createDocumentFragment(), m, i > 0 ? c.msgs[i - 1] : null) : dmMsgEl(m, i > 0 ? c.msgs[i - 1] : null));
  } else {
    const c = conv(S.dm);
    const i = c.msgs.indexOf(m);
    appendDmEl(box, m, i > 0 ? c.msgs[i - 1] : null);
  }
  if (atBottom || m.from === Me.id) box.scrollTop = box.scrollHeight;
}

async function sendDmText(text) {
  const to = S.dm;
  if (!to || !Net.online()) return toast("You're offline right now.", true);
  if (editing && editing.conv === to) return saveEdit(text);
  typingSent.delete(to);
  const mid = randHex(8);
  const mentions = to === GROUP ? mentionsIn(text) : [];
  const reply = takeReply(to);
  const m = { mid, from: Me.id, ts: Date.now(), text, mentions, reply, pending: true };
  const c = conv(to);
  c.msgs.push(m);
  appendOrReplaceDm(m);
  const body = { text };
  if (mentions.length) body.mentions = mentions;
  if (reply) body.reply = reply;
  try {
    if (to === GROUP) Net.send({ t: 'gm', mid, ...(await sealGroup(mid, body)) });
    else Net.send({ t: 'dm', to, mid, ...(await sealDm(to, body)) });
  } catch (e) { toast("Couldn't send that message.", true); }
}
async function sendDmFiles(files) {
  const to = S.dm;
  if (!to || !Net.online()) return toast("You're offline right now.", true);
  let reply = takeReply(to); // goes with the first file
  for (const f of files) {
    const mid = randHex(8);
    const m = { mid, from: Me.id, ts: Date.now(), text: '', file: { name: f.name, mime: f.type || 'application/octet-stream', size: f.size }, localUrl: URL.createObjectURL(f), reply, pending: true, progress: 0 };
    const extra = reply ? { reply } : {};
    reply = null;
    const c = conv(to);
    c.msgs.push(m);
    if (S.dm === to) appendOrReplaceDm(m);
    try {
      const file = await Files.upload(f, (p) => { const bar = $(`#dm-messages .msg[data-mid="${mid}"] .up-progress i`); if (bar) bar.style.width = Math.round(p * 100) + '%'; });
      m.file = file;
      if (to === GROUP) Net.send({ t: 'gm', mid, fid: file.fid, ...(await sealGroup(mid, { text: '', file, ...extra })) });
      else Net.send({ t: 'dm', to, mid, fid: file.fid, ...(await sealDm(to, { text: '', file, ...extra })) });
    } catch (e) {
      c.msgs.splice(c.msgs.indexOf(m), 1);
      $(`#dm-messages .msg[data-mid="${mid}"]`)?.remove();
      toast(e.message || "Couldn't send that file.", true);
    }
  }
}

// ---------------------------------------------------------------- composers
// A message box: Enter sends, Shift+Enter adds a line, paste or drop files to send them.
// ---------------------------------------------------------------- replies
// A reply carries a short quote of the original inside the (encrypted) message,
// so it shows even when the original isn't loaded or was deleted.
let replying = null; // { conv, reply: { mid, from, text } }
const quoteOf = (m) => (m.text ? m.text.replace(/\s+/g, ' ').slice(0, 140) : m.file ? attachmentLabel(m.file) : '');
function validReply(r) {
  if (!r || typeof r !== 'object' || typeof r.mid !== 'string' || !/^[0-9a-f]{16,32}$/.test(r.mid) || !isId(r.from)) return null;
  return { mid: r.mid, from: r.from, text: typeof r.text === 'string' ? r.text.slice(0, 140) : '' };
}
function startReply(convId, m) {
  if (!m.mid || m.pending || m.broken || m.call) return;
  if (editing) cancelEdit();
  replying = { conv: convId, reply: { mid: m.mid, from: m.from === 'me' ? Me.id : m.from, text: quoteOf(m) } };
  renderReplyBar();
  $('#dm-input').focus();
}
function cancelReply() { replying = null; renderReplyBar(); }
function takeReply(convId) {
  const r = replying && replying.conv === convId ? replying.reply : null;
  cancelReply();
  return r;
}
function renderReplyBar() {
  const bar = $('#dm-reply');
  if (editing && S.view === 'dm' && editing.conv === S.dm) {
    bar.classList.remove('hidden');
    bar.innerHTML = `<span class="rb-icon">${I.pencil}</span><span class="rb-text"><b>Editing message</b> · Enter to save, Esc to cancel</span><button type="button" class="rb-x" title="Cancel (Esc)">${I.cross}</button>`;
    bar.querySelector('.rb-x').onclick = cancelEdit;
    return;
  }
  const r = replying && S.view === 'dm' && replying.conv === S.dm ? replying.reply : null;
  bar.classList.toggle('hidden', !r);
  if (!r) return;
  bar.innerHTML = `<span class="rb-icon">${I.reply}</span><span class="rb-text">Replying to <b></b><span class="rb-quote"></span></span><button type="button" class="rb-x" title="Cancel reply (Esc)">${I.cross}</button>`;
  bar.querySelector('b').textContent = r.from === Me.id ? 'yourself' : userName(r.from);
  bar.querySelector('.rb-quote').textContent = r.text ? ': ' + r.text : '';
  bar.querySelector('.rb-x').onclick = cancelReply;
}
// The quote above a reply; clicking it jumps to the original if it's loaded
function replyQuoteEl(r) {
  const q = document.createElement('div');
  q.className = 'reply-quote';
  q.innerHTML = `<span class="rq-icon">${I.reply}</span><b></b><span class="rq-text"></span>`;
  const name = r.from === S.me.id ? S.me.name : userName(r.from);
  q.querySelector('b').textContent = name;
  q.querySelector('b').style.color = colorFor(name);
  q.querySelector('.rq-text').textContent = r.text || 'a message';
  q.onclick = () => {
    const orig = document.querySelector(`#dm-messages .msg[data-mid="${r.mid}"]`);
    if (!orig) return toast("That message isn't loaded (or was deleted).");
    orig.scrollIntoView({ block: 'center', behavior: 'smooth' });
    orig.classList.remove('flash'); void orig.offsetWidth; orig.classList.add('flash');
  };
  return q;
}

// ---------------------------------------------------------------- editing
// Your own text messages. The new text is encrypted with the same key as the
// original (so its reactions still open) and replaces it for everyone.
let editing = null; // { conv, m }
function startEdit(convId, m) {
  if (m.from !== Me.id || !m.text || m.file || m.pending || !m.mid) return;
  if (replying) cancelReply();
  editing = { conv: convId, m };
  const input = $('#dm-input');
  input.value = m.text;
  input.dispatchEvent(new Event('input'));
  renderReplyBar();
  input.focus();
  input.selectionStart = input.selectionEnd = input.value.length;
}
function cancelEdit() {
  if (!editing) return;
  editing = null;
  const input = $('#dm-input');
  input.value = '';
  input.dispatchEvent(new Event('input'));
  renderReplyBar();
}
async function saveEdit(text) {
  const { conv: to, m } = editing;
  cancelEdit();
  if (text === m.text) return;
  try {
    const body = { text };
    const mentions = to === GROUP ? mentionsIn(text) : [];
    if (mentions.length) body.mentions = mentions;
    if (m.reply) body.reply = m.reply;
    if (to === GROUP) {
      const key = msgKeys.get(m.mid);
      if (!key) throw new Error('no key');
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: gmAad(m.mid, Me.id) }, key, enc.encode(JSON.stringify(body)));
      Net.send({ t: 'gm-edit', mid: m.mid, iv: b64(iv), ct: b64(ct) });
    } else Net.send({ t: 'dm-edit', with: to, mid: m.mid, ...(await sealDm(to, body)) });
  } catch { toast("Couldn't save that edit.", true); }
}
async function onDmEdit(raw) {
  const id = raw.to === GROUP ? GROUP : raw.from === Me.id ? raw.to : raw.from;
  const c = conv(id);
  const i = c.msgs.findIndex((x) => x.mid === raw.mid);
  if (i < 0 || c.msgs[i].from !== raw.from) return; // only the person who wrote it can change it
  const m = await openDm(raw);
  if (m.broken) return;
  m.localUrl = c.msgs[i].localUrl;
  c.msgs[i] = m;
  if (S.view !== 'dm' || S.dm !== id) return;
  const box = $('#dm-messages'), top = box.scrollTop, atBottom = scrolledToBottom(box);
  appendOrReplaceDm(m);
  box.scrollTop = atBottom ? box.scrollHeight : top; // an edit up the page shouldn't jump to the bottom
}

// ---------------------------------------------------------------- "… is typing"
const typingSent = new Map(); // conv -> when we last said so
const typingNow = new Map();  // conv -> Map(person -> until)
let typingTimer = null;
function sendTyping(convId) {
  if (!convId || !Net.online()) return;
  const now = Date.now();
  if (now - (typingSent.get(convId) || 0) < 3000) return;
  typingSent.set(convId, now);
  Net.send({ t: 'typing', conv: convId });
}
function onTyping(msg) {
  if (!msg.from || msg.from === Me.id) return;
  if (!typingNow.has(msg.conv)) typingNow.set(msg.conv, new Map());
  typingNow.get(msg.conv).set(msg.from, Date.now() + 5000);
  renderTyping();
}
function stopTyping(convId, from) {
  const t = typingNow.get(convId);
  if (t && t.delete(from)) renderTyping();
}
function renderTyping() {
  const el = $('#dm-typing');
  const t = S.view === 'dm' && typingNow.get(S.dm);
  const now = Date.now();
  if (t) for (const [id, until] of t) if (until < now) t.delete(id);
  const names = t ? [...t.keys()].map(userName) : [];
  el.textContent = !names.length ? '' : names.length === 1 ? `${names[0]} is typing…` : names.length === 2 ? `${names[0]} and ${names[1]} are typing…` : 'Several people are typing…';
  el.classList.toggle('on', names.length > 0);
  clearTimeout(typingTimer);
  if ([...typingNow.values()].some((m) => m.size)) typingTimer = setTimeout(renderTyping, 1000);
}

// ---------------------------------------------------------------- "New" line
// Counted back from the end: the n-th last message from someone else is the first unread
function newLineMid(c) {
  let n = c.newCount || 0;
  if (!n) return null;
  for (let i = c.msgs.length - 1; i >= 0; i--) {
    const m = c.msgs[i];
    if (m.from === Me.id || m.pending) continue;
    if (--n === 0) return i > 0 || !c.more ? m.mid : null;
  }
  return null;
}

// ---------------------------------------------------------------- @mentions (group chat)
// Who's tagged travels inside the encrypted message; a mention reaches people
// even when they've muted the group chat.
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentionRe = (name) => new RegExp(`(^|[\\s(])@${reEscape(name)}(?=$|[\\s.,!?:;)'"])`, 'i');
function mentionsIn(text) {
  return [...S.users.values()].filter((u) => u.id !== Me.id && mentionRe(u.name).test(text)).map((u) => u.id);
}
// Turns "@Name" into a highlighted tag, in the text parts of a message body (not links)
function markMentions(body, ids) {
  const names = ids.map((id) => (id === S.me.id ? S.me.name : userName(id))).filter(Boolean)
    .sort((a, b) => b.length - a.length).map(reEscape);
  if (!names.length) return;
  const re = new RegExp(`@(?:${names.join('|')})(?=$|[\\s.,!?:;)'"])`, 'gi');
  for (const node of [...body.childNodes]) {
    if (node.nodeType !== Node.TEXT_NODE) continue;
    const text = node.textContent;
    let last = 0, hit;
    const frag = document.createDocumentFragment();
    re.lastIndex = 0;
    while ((hit = re.exec(text))) {
      if (hit.index > 0 && !/[\s(]/.test(text[hit.index - 1])) continue;
      frag.append(text.slice(last, hit.index));
      const tag = document.createElement('span');
      tag.className = 'mention';
      tag.textContent = hit[0];
      frag.append(tag);
      last = hit.index + hit[0].length;
    }
    if (!last) continue;
    frag.append(text.slice(last));
    node.replaceWith(frag);
  }
}
// The list that pops up while typing "@na…" in the group chat
const MentionPick = {
  pop: null, list: [], sel: 0, at: -1, input: null,
  update(input) {
    this.input = input;
    const pos = input.selectionStart, before = input.value.slice(0, pos);
    const hit = S.dm === GROUP && before.match(/(^|[\s(])@([^\s@]{0,32})$/);
    if (!hit) return this.close();
    const q = hit[2].toLowerCase();
    this.at = pos - hit[2].length - 1;
    this.list = friends().filter((u) => u.name.toLowerCase().includes(q))
      .sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)) || a.name.localeCompare(b.name)).slice(0, 8);
    if (!this.list.length) return this.close();
    this.sel = Math.min(this.sel, this.list.length - 1);
    this.draw();
  },
  draw() {
    if (!this.pop) {
      this.pop = document.createElement('div');
      this.pop.id = 'mention-pop';
      this.pop.addEventListener('mousedown', (e) => e.preventDefault()); // keep the text box focused
      document.body.appendChild(this.pop);
    }
    this.pop.innerHTML = '';
    this.list.forEach((u, i) => {
      const row = document.createElement('div');
      row.className = 'mp-row' + (i === this.sel ? ' sel' : '');
      row.innerHTML = '<div class="avatar"></div><span class="mp-name"></span>';
      fillAvatar(row.querySelector('.avatar'), u.name, u.avatar);
      row.querySelector('.mp-name').textContent = u.name;
      row.onclick = () => this.pick(u);
      row.onmouseenter = () => { this.sel = i; this.pop.querySelectorAll('.mp-row').forEach((r, j) => r.classList.toggle('sel', j === i)); };
      this.pop.appendChild(row);
    });
    const r = this.input.closest('form').getBoundingClientRect();
    this.pop.style.left = r.left + 'px';
    this.pop.style.bottom = (innerHeight - r.top + 6) + 'px';
    this.pop.classList.remove('hidden');
  },
  pick(u) {
    const input = this.input, pos = input.selectionStart;
    const ins = '@' + u.name + ' ';
    input.value = input.value.slice(0, this.at) + ins + input.value.slice(pos);
    input.selectionStart = input.selectionEnd = this.at + ins.length;
    this.close();
    input.focus();
    input.dispatchEvent(new Event('input'));
  },
  close() { this.list = []; this.sel = 0; if (this.pop) this.pop.classList.add('hidden'); },
  get open() { return !!this.list.length; },
  // Runs before the composer's own keys, so Enter picks a name instead of sending
  key(e) {
    if (!this.open) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      this.sel = (this.sel + (e.key === 'ArrowDown' ? 1 : -1) + this.list.length) % this.list.length;
      this.draw();
    } else if (e.key === 'Enter' || e.key === 'Tab') this.pick(this.list[this.sel]);
    else if (e.key === 'Escape') this.close();
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },
};

function wireComposer(form, input, { onText, onFiles, dropZone }) {
  const grow = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; };
  input.addEventListener('input', grow);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });
  form.onsubmit = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    onText(text);
    input.value = '';
    grow();
  };
  input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData && e.clipboardData.files || [])];
    if (files.length) { e.preventDefault(); onFiles(files); }
  });
  form.querySelector('.emoji-btn').onclick = (e) => { e.preventDefault(); Emoji.open(e.currentTarget, input); };
  const picker = form.querySelector('input[type=file]');
  form.querySelector('.attach-btn').onclick = (e) => { e.preventDefault(); picker.value = ''; picker.click(); };
  picker.onchange = () => { const files = [...picker.files]; if (files.length) onFiles(files); };
  let depth = 0;
  dropZone.addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files')) { depth++; dropZone.classList.add('dropping'); } });
  dropZone.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; dropZone.classList.remove('dropping'); } });
  dropZone.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  dropZone.addEventListener('drop', (e) => {
    depth = 0; dropZone.classList.remove('dropping');
    const files = [...e.dataTransfer.files];
    if (files.length) { e.preventDefault(); onFiles(files); }
  });
}

function openLightbox(url) {
  const lb = $('#lightbox');
  lb.querySelector('img').src = url;
  lb.classList.remove('hidden');
}

function wireChat() {
  // Files dropped anywhere else are ignored (Chromium would otherwise open them in the window)
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());
  wireComposer($('#chat-form'), $('#chat-input'), { onText: sendCallText, onFiles: sendCallFiles, dropZone: $('#chat') });
  const dmInput = $('#dm-input');
  dmInput.addEventListener('keydown', (e) => MentionPick.key(e), true);
  dmInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && editing) { cancelEdit(); e.preventDefault(); }
    else if (e.key === 'Escape' && replying) { cancelReply(); e.preventDefault(); }
    else if (e.key === 'ArrowUp' && !dmInput.value && !editing && S.dm) {
      const last = [...conv(S.dm).msgs].reverse().find((m) => m.from === Me.id && m.text && !m.file && !m.pending);
      if (last) { e.preventDefault(); startEdit(S.dm, last); }
    }
  });
  dmInput.addEventListener('input', () => { if (dmInput.value.trim() && !editing) sendTyping(S.dm); });
  dmInput.addEventListener('input', () => MentionPick.update(dmInput));
  dmInput.addEventListener('click', () => MentionPick.update(dmInput));
  dmInput.addEventListener('blur', () => setTimeout(() => MentionPick.close(), 150));
  wireComposer($('#dm-form'), dmInput, { onText: sendDmText, onFiles: sendDmFiles, dropZone: $('#pane-dm') });
  $('#dm-messages').addEventListener('scroll', (e) => {
    const c = S.dm && conv(S.dm);
    if (c && c.more && !c.loading && e.target.scrollTop < 60) loadHistory(S.dm);
  });
  $('#lightbox').onclick = () => $('#lightbox').classList.add('hidden');
  wireContextMenu();
  window.addEventListener('focus', () => {
    if (S.view === 'dm' && S.dm) markRead(S.dm);
    if (S.chatOpen && S.unread && S.view === 'call') { S.unread = 0; renderControls(); }
  });
}

// ---------------------------------------------------------------- right-click menu
// Built here from whatever was clicked, shown by the main process as a native menu.
function wireContextMenu() {
  let actions = new Map();
  api().onMenuPick((id) => { const fn = actions.get(id); actions = new Map(); if (fn) fn(); });
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const t = e.target;
    const items = [];
    actions = new Map();
    const add = (label, extra) => {
      const it = { id: String(items.length), label, ...(typeof extra === 'function' ? {} : extra) };
      if (typeof extra === 'function') actions.set(it.id, extra);
      items.push(it);
    };
    const sep = () => { if (items.length && !items[items.length - 1].sep) items.push({ sep: true }); };

    const field = t.closest('textarea, input:not([type=checkbox]):not([type=range]):not([type=file]):not([type=number])');
    if (field) {
      const has = field.selectionEnd > field.selectionStart, secret = field.type === 'password';
      items.push({ role: 'cut', label: 'Cut', enabled: has && !secret && !field.readOnly });
      items.push({ role: 'copy', label: 'Copy', enabled: has && !secret });
      items.push({ role: 'paste', label: 'Paste', enabled: !field.readOnly });
      sep();
      items.push({ role: 'selectAll', label: 'Select all' });
      return api().contextMenu(items, e.clientX, e.clientY);
    }

    if (String(getSelection()).trim()) items.push({ role: 'copy', label: 'Copy' });
    const link = t.closest('a[href^="http"]');
    if (link) {
      sep();
      add('Open link', () => window.open(link.href));
      add('Copy link', { copyText: link.href });
    }
    const bubble = t.closest('.msg[data-mid]');
    const m = bubble && msgData.get(bubble);
    if (m) {
      const img = t.closest('.att-image.ready img');
      if (m.file) {
        sep();
        if (img) add('Copy image', { copyImage: true });
        const url = m.localUrl;
        if (url || m.file.fid) add(kindOf(m.file.mime) === 'file' ? 'Save file' : `Save ${kindOf(m.file.mime)}`, () => saveAttachment(m.file, url));
      }
      if (m.text && !String(getSelection()).trim()) { sep(); add('Copy text', { copyText: m.text }); }
      if (bubble.closest('#dm-messages') && !m.pending && m.mid) {
        sep();
        add('Reply', () => startReply(S.dm, m));
        if (m.from === Me.id && m.text && !m.file) add('Edit message', () => startEdit(S.dm, m));
        add('Add reaction', () => Emoji.open(bubble.querySelector('.react-add') || bubble, (ch) => toggleReact(S.dm, m, ch)));
      }
      const mine = bubble.dataset.from === S.me.id;
      if (mine && !m.pending && m.mid) {
        sep();
        if (bubble.closest('#dm-messages')) add('Delete message', () => deleteDm(S.dm, m));
        else add('Delete message', () => deleteCallMsg(bubble));
      }
    }
    if (items.length) api().contextMenu(items, e.clientX, e.clientY);
  });
}
async function saveAttachment(file, localUrl) {
  try {
    const url = localUrl || await Files.get(file);
    const a = document.createElement('a');
    a.href = url; a.download = file.name || 'file';
    document.body.appendChild(a); a.click(); a.remove();
  } catch { toast('That file is no longer available.', true); }
}
