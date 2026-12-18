'use strict';
/* Choopa Chat renderer: calls (WebRTC mesh, mic chain, screen share, call UI).
 *
 * Topology: full mesh. Every participant has one RTCPeerConnection to every other
 * participant. Audio and video go directly between PCs (encrypted by WebRTC).
 * Signaling goes through the host's server over the encrypted channel in net.js.
 * Other renderer files: net.js (connection), chat.js (messages, files),
 * emoji.js (picker), social.js (friends, calling, settings, startup). They are
 * plain scripts sharing one global scope, loaded in that order after this one.
 */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
// STUN is answered by the group's own server (UDP, same port number).
// The host's app reaches its server over 127.0.0.1, which can't reveal the public
// address, so it asks through the public name instead (this needs NAT loopback on
// the router, like any device on the host's network using the public name).
function iceServers() {
  let addr;
  if (isHosting()) {
    const name = cleanAddress(store.get('publicAddr', '') || store.get('ddDomain', '') || S.config.server || '');
    addr = name ? `${name.replace(/:\d+$/, '')}:${hostPort()}` : null;
  } else {
    const u = Net.url || serverUrl();
    addr = u ? u.replace(/^wss?:\/\//, '') : null;
  }
  return addr ? [{ urls: `stun:${addr}` }] : [];
}
const DEFAULT_PORT = 47800;
const isHosting = () => store.get('hosting', false);
const hostPort = () => store.get('hostPort', S.config.port || DEFAULT_PORT);
// The server address built into this copy of the app (with its port if it isn't the usual one)
const builtInServer = () => (S.config.port && S.config.port !== DEFAULT_PORT ? `${S.config.server}:${S.config.port}` : S.config.server);
const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const stateIcon = (u) => (u.deafened ? I.headOff : u.muted ? I.micOff : '');

const QUALITY = {
  '720p30':  { w: 1280, h: 720,  fps: 30, bitrate: 2_500_000 },
  '1080p30': { w: 1920, h: 1080, fps: 30, bitrate: 4_500_000 },
  '1080p60': { w: 1920, h: 1080, fps: 60, bitrate: 8_000_000 },
  '1440p60': { w: 2560, h: 1440, fps: 60, bitrate: 12_000_000 },
};

// ---------------------------------------------------------------- icons
const I = {
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  micOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 9.3V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 4.6 2.5M5 11a7 7 0 0 0 11.5 5.4M19 11a7 7 0 0 1-.4 2.3M12 18v3M3 3l18 18"/></svg>',
  head: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="5" height="7" rx="2"/><rect x="16" y="14" width="5" height="7" rx="2"/></svg>',
  headOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 15v-3a8 8 0 0 1 13.5-5.8M20 12v3"/><rect x="3" y="14" width="5" height="7" rx="2"/><path d="M16 16v3a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3M3 3l18 18"/></svg>',
  screen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  leave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M3.5 13.5c4.7-4.7 12.3-4.7 17 0l-2.3 2.3-3-1.5v-2.4a10 10 0 0 0-6.4 0v2.4l-3 1.5z"/></svg>',
  full: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  focus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><rect x="7" y="7" width="10" height="10" rx="1"/></svg>',
  volOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M11 5 6 9H3v6h3l5 4zM22 9l-6 6M16 9l6 6"/></svg>',
  vol: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/></svg>',
  phoneMissed: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2M16 3l5 5M21 3l-5 5"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
  reply: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
  cross: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  phoneAdd: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2M18 2v6M15 5h6"/></svg>',
  join: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/></svg>',
  people: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.3-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4M18.5 14.9c1.7.8 2.7 2.5 3 5.1"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
  bellOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 5.5A6 6 0 0 1 18 11v4M6 11v5l-1.5 2H18"/><path d="M10 20.5a2 2 0 0 0 4 0M3 3l18 18"/></svg>',
  smile: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
  hideSide: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M16 10l-2 2 2 2"/></svg>',
  hideSideR: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16M8 10l2 2-2 2"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h6l-1 6 4 4H6l4-4zM12 14v7"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-2.6 3.5M6.6 6.6A17 17 0 0 0 2.5 12S6 19 12 19a9.4 9.4 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18"/></svg>',
  crown: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 7l4.5 4L12 4l4.5 7L21 7l-2 12H5z"/></svg>',
};

// ---------------------------------------------------------------- storage
const store = {
  get(k, d) { try { const v = localStorage.getItem('choopa.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('choopa.' + k, JSON.stringify(v)); },
};

// ---------------------------------------------------------------- state
const S = {
  env: null,
  config: { server: '', port: DEFAULT_PORT },
  me: { id: null, name: '' },
  isOwner: false,
  users: new Map(),   // everyone approved on the server: id -> { id, name, pub, online, call, owner, avatar }
  calls: new Map(),   // ongoing calls: id -> { id, members: [ids], ringing: [ids] }
  call: null,         // id of the call I'm in
  incoming: null,     // { call, from } while someone is ringing me
  view: 'empty',      // what the main area shows: 'empty' | 'dm' | 'call'
  dm: null,           // id of the open conversation
  unreadDm: new Map(),
  knock: null,       // call we're asking to join
  groupMuted: store.get('groupMuted', false), // group chat: no sound or notification
  missed: new Map(),   // person id -> { n, ts }: missed calls not yet seen
  admin: { requests: [], members: [] },
  peers: new Map(),
  micStream: null,
  screenStream: null,
  screenQuality: '1080p30',
  shareKind: 'video',
  muted: false,
  deafened: false,
  wasMutedBeforeDeafen: false,
  sinkOverride: null, // Linux: pin call audio to the real speakers while sharing system audio
  focusId: null,
  chatOpen: store.get('chatOpen', true),
  navHidden: store.get('navHidden', false),
  hidePreview: store.get('hidePreview', false), // never show my own screen back to me
  unread: 0,
  settings: {
    micId: store.get('micId', 'default'),
    outId: store.get('outId', 'default'),
    ns: (v => v === true ? 'standard' : v === false ? 'off' : v)(store.get('ns', 'standard')),
    floor: store.get('floor', -100),
    agc: store.get('agc', true),
    sounds: store.get('sounds', true),
  },
};

// ---------------------------------------------------------------- bytes
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

// ---------------------------------------------------------------- call signaling
// Relayed by the server to people in the same call. Incoming messages are handled
// strictly in order by net.js (an ICE candidate applied before its offer would be
// silently dropped).
function sendTo(id, data) { return Net.send({ t: 'relay', to: id, data }); }
function broadcast(data) { return Net.send({ t: 'bcast', data }); }

function onCallData(from, data) {
  const p = S.peers.get(from);
  if (!p || !data) return;
  if (data.k === 'sdp' || data.k === 'ice') return p.signal(data);
  if (data.k === 'state') { p.state = { ...p.state, ...data.s }; p.applyAudio(); p.applyBuffers(); render(); }
  else if (data.k === 'chat') addCallChat(from, data);
  else if (data.k === 'chat-del') onCallChatDel(from, data.mid);
}

function myState() {
  return {
    muted: S.muted, deafened: S.deafened,
    mic: S.micStream ? S.micStream.id : null,
    screen: S.screenStream ? S.screenStream.id : null,
  };
}
function sendState(to) { const d = { k: 'state', s: myState() }; to ? sendTo(to, d) : broadcast(d); }

// ---------------------------------------------------------------- peers
// Screen video starts at this rate. Left alone, Chromium starts near 300 kbps and picks
// a tiny picture size first.
const SHARE_START_KBPS = 3000;
function withShareStart(sdp) {
  const lines = sdp.split('\r\n'), video = new Set(), fmtp = new Set();
  let inVideo = false;
  for (const l of lines) {
    if (l.startsWith('m=')) inVideo = l.startsWith('m=video');
    const r = inVideo && l.match(/^a=rtpmap:(\d+) (VP8|VP9|AV1|H264)\//);
    if (r) video.add(r[1]);
    const f = l.match(/^a=fmtp:(\d+) /);
    if (f) fmtp.add(f[1]);
  }
  const extra = `x-google-start-bitrate=${SHARE_START_KBPS}`;
  const out = [];
  inVideo = false;
  for (const l of lines) {
    if (l.startsWith('m=')) inVideo = l.startsWith('m=video');
    const f = inVideo && l.match(/^a=fmtp:(\d+) /);
    if (f && video.has(f[1]) && !l.includes('x-google-start-bitrate')) { out.push(`${l};${extra}`); continue; }
    out.push(l);
    const r = inVideo && l.match(/^a=rtpmap:(\d+) /);
    if (r && video.has(r[1]) && !fmtp.has(r[1])) out.push(`a=fmtp:${r[1]} ${extra}`);
  }
  return out.join('\r\n');
}

// A share's sound goes out as stereo music at SHARE_AUDIO_KBPS. Left alone, WebRTC sends
// every sound as mono speech (Opus in its "VoIP" mode at 32 kbps), which is fine for
// voices and flattens films and music. The sending side reads this from the other
// side's description, so it's set there, on arrival. The first sound line of a
// connection is always the voice (each side's mic goes in first); it stays as it was.
// Every later one carries a share's sound. Arriving sound is decoded in stereo (main.js).
const SHARE_AUDIO_KBPS = 128;
function withShareAudio(sdp) {
  const parts = sdp.split(/\r\n(?=m=)/);
  let audio = 0;
  return parts.map((sec) => {
    if (!sec.startsWith('m=audio') || ++audio === 1) return sec;
    const pt = (sec.match(/^a=rtpmap:(\d+) opus\/48000\/2\r?$/im) || [])[1];
    if (!pt) return sec;
    const set = { stereo: '1', 'sprop-stereo': '1', maxaveragebitrate: String(SHARE_AUDIO_KBPS * 1000) };
    const fmtp = new RegExp(`^a=fmtp:${pt} (.*)$`, 'm');
    if (!fmtp.test(sec)) return sec.replace(new RegExp(`^(a=rtpmap:${pt} .*)$`, 'm'), `$1\r\na=fmtp:${pt} ${Object.entries(set).map(([k, v]) => `${k}=${v}`).join(';')}`);
    return sec.replace(fmtp, (_l, params) => {
      const kv = params.split(';').filter((x) => x && !(x.split('=')[0].trim() in set));
      return `a=fmtp:${pt} ${[...kv, ...Object.entries(set).map(([k, v]) => `${k}=${v}`)].join(';')}`;
    });
  }).join('\r\n');
}

// "Video" keeps the frame rate and softens the picture when the line is tight (films,
// games); "Text" keeps every frame sharp and skips frames instead (code, documents)
const shareHint = () => (S.shareKind === 'text' ? 'detail' : 'motion');

// A viewer holds screen shares this long before showing them, so packets lost on the
// way can be sent again in time instead of the picture stuttering. Voice isn't held.
const SHARE_BUFFER_MS = 300;

// Video as VP9: much better than VP8 at the bitrates a weak line allows.
// Sound as RED: each Opus packet also carries the one before, so a single lost
// packet doesn't leave a gap.
function preferCodecs(transceiver, kind) {
  try {
    const all = RTCRtpReceiver.getCapabilities(kind).codecs;
    const first = kind === 'video'
      ? all.filter((c) => c.mimeType === 'video/VP9' && (!/profile-id/.test(c.sdpFmtpLine || '') || /profile-id=0/.test(c.sdpFmtpLine)))
      : all.filter((c) => c.mimeType === 'audio/red');
    if (first.length) transceiver.setCodecPreferences([...first, ...all.filter((c) => !first.includes(c))]);
  } catch (e) { console.warn('codec preference', e); }
}

class Peer {
  // initiator: true for the person who just joined. Only they send the first
  // offer; the existing member adds their tracks when answering. If both sides
  // offered at once, the one that backs off can lose its ICE candidates and the
  // connection never starts.
  constructor(id, initiator) {
    this.id = id;
    this.polite = S.me.id > id;
    this.makingOffer = false;
    this.ignoreOffer = false;
    this.state = { muted: false, deafened: false, mic: null, screen: null };
    this.streams = new Map();     // streamId -> MediaStream
    this.audio = new Map();       // streamId -> { el, src, gain }
    this.volume = store.get('vol.' + id, 1);        // 0..2
    this.localMute = store.get('lmute.' + id, false);
    this.screenVolume = 1;
    this.screenSenders = [];
    this.conn = 'connecting';
    this.speaking = false;

    const pc = this.pc = new RTCPeerConnection({ iceServers: iceServers() });

    pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true;
        await pc.setLocalDescription();
        sendTo(this.id, { k: 'sdp', d: pc.localDescription });
      } catch (e) { console.warn('negotiation', e); }
      finally { this.makingOffer = false; }
    };
    pc.onicecandidate = ({ candidate }) => { if (candidate) sendTo(this.id, { k: 'ice', c: candidate }); };
    pc.oniceconnectionstatechange = () => { if (pc.iceConnectionState === 'failed') { logLine(`peer ${this.id}: connection failed, restarting it`); pc.restartIce(); } };
    pc.onconnectionstatechange = () => {
      if (this.conn !== pc.connectionState) {
        logLine(`peer ${this.id} (${this.name}): ${pc.connectionState}`);
        if (pc.connectionState === 'connected') { this.connectedAt = this.connectedAt || Date.now(); callStats(this, true); }
      }
      this.conn = pc.connectionState;
      if (this.conn === 'failed') toast(`Couldn't connect directly to ${this.name}. Their network may block peer-to-peer connections.`, true);
      render();
    };
    pc.onsignalingstatechange = () => { if (pc.signalingState === 'stable') this.applyScreenParams(); };
    pc.ontrack = (e) => {
      const stream = e.streams[0];
      if (!stream) return;
      if (!this.streams.has(stream.id)) {
        this.streams.set(stream.id, stream);
        stream.onremovetrack = () => { if (!stream.getTracks().length) this.dropStream(stream.id); render(); };
      }
      // One track per kind per stream: drop a stale one left over from a renegotiation
      for (const old of stream.getTracks()) {
        if (old !== e.track && old.kind === e.track.kind) stream.removeTrack(old);
      }
      if (!stream.getTracks().includes(e.track)) stream.addTrack(e.track);
      e.track.onunmute = () => render();
      e.track.onended = () => render();
      if (e.track.kind === 'audio') this.ensureAudio(stream, e.track);
      if (e.transceiver) preferCodecs(e.transceiver, e.track.kind);
      this.applyBuffers();
      render();
    };

    this.tracksAdded = false;
    if (initiator) this.addLocalTracks(true);

    // Safety net: if ICE hasn't got going after a few seconds, restart it
    this.iceRetries = 0;
    const watchdog = () => {
      if (pc.signalingState === 'closed' || pc.connectionState === 'connected') return;
      if (this.iceRetries++ >= 4) return;
      if (['new', 'checking', 'disconnected', 'failed'].includes(pc.iceConnectionState)) {
        // (a non-initiator that hasn't had an offer yet just keeps waiting)
        if (this.tracksAdded) { console.warn('ICE stuck in', pc.iceConnectionState, '- restarting'); pc.restartIce(); }
      }
      this.watchdog = setTimeout(watchdog, 5000);
    };
    this.watchdog = setTimeout(watchdog, 6000);
  }
  get name() { return userName(this.id); }
  get avatar() { const u = S.users.get(this.id); return u ? u.avatar : null; }

  async signal(m) {
    const pc = this.pc;
    try {
      if (m.k === 'sdp') {
        const d = m.d;
        const collision = d.type === 'offer' && (this.makingOffer || pc.signalingState !== 'stable');
        this.ignoreOffer = !this.polite && collision;
        if (this.ignoreOffer) return;
        await pc.setRemoteDescription({ type: d.type, sdp: withShareAudio(withShareStart(d.sdp)) });
        // Answering their first offer: add our mic/screen now, so they ride in
        // the answer (they reuse the transceivers the offer created).
        if (d.type === 'offer' && !this.tracksAdded) this.addLocalTracks();
        if (d.type === 'offer') {
          await pc.setLocalDescription();
          sendTo(this.id, { k: 'sdp', d: pc.localDescription });
        }
      } else if (m.k === 'ice') {
        try { await pc.addIceCandidate(m.c); }
        catch (e) { if (!this.ignoreOffer) throw e; }
      }
    } catch (e) { console.warn('signal error', e); }
  }

  addScreen(stream) {
    this.screenSenders = stream.getTracks().map((t) => this.pc.addTrack(t, stream));
    this.preferCodecs();
  }
  // Their screen share (picture and its sound) plays SHARE_BUFFER_MS late; everything else as soon as it arrives
  applyBuffers() {
    const screen = this.state.screen && this.streams.get(this.state.screen);
    for (const r of this.pc.getReceivers()) {
      if (!r.track || !('jitterBufferTarget' in r)) continue;
      const want = screen && screen.getTracks().includes(r.track) ? SHARE_BUFFER_MS : null;
      if (r.jitterBufferTarget !== want) { try { r.jitterBufferTarget = want; } catch {} }
    }
  }
  removeScreen() {
    // (only stop sending: the same slot can be bringing the other person's share in)
    for (const s of this.screenSenders) { try { this.pc.removeTrack(s); } catch {} }
    this.screenSenders = [];
  }
  // Every 2 s while sharing: probe for room, and get the picture back to full size
  async tuneShare() {
    const s = this.screenSenders.find((x) => x.track && x.track.kind === 'video');
    if (!s) return;
    const all = [...(await s.getStats()).values()], now = Date.now();
    this.probe(s, all, now);
    if (shareHint() === 'motion') await this.growBack(s, all, now);
  }
  // After a tight spell Chromium shrinks the shared picture and then never makes it
  // bigger again, even once there's room (it waits for an adaptation that never comes).
  // Switching the degradation preference away and back makes it look again. Only when
  // the picture has been small for 10 s, the rate has doubled since and is enough for a
  // full picture again; at most every 30 s.
  async growBack(s, all, now) {
    const full = s.track.getSettings().width || 0;
    const st = all.find((x) => x.type === 'outbound-rtp');
    if (!st || !full || !st.frameWidth) return;
    const rate = st.targetBitrate || 0;
    if (st.frameWidth >= full * 0.9) { this.small = null; return; }
    if (!this.small || this.small.w !== st.frameWidth) { this.small = { w: st.frameWidth, since: now, low: rate }; return; }
    this.small.low = Math.min(this.small.low, rate);
    if (now - this.small.since < 10000 || rate < this.small.low * 2 || rate < QUALITY[S.screenQuality].bitrate * 0.4 || now - (this.grewAt || 0) < 30000) return;
    this.grewAt = now; this.small = null;
    logLine(`peer ${this.id}: share picture stuck at ${st.frameWidth}/${full} wide with ${Math.round(rate / 1000)} kbps, asking for full size again`);
    try {
      const p = s.getParameters(); p.degradationPreference = 'maintain-resolution'; await s.setParameters(p);
      const q = s.getParameters(); q.degradationPreference = 'maintain-framerate'; await s.setParameters(q);
    } catch (e) { console.warn('grow back', e); }
  }
  // Coming back from a tight spell, Chromium raises its estimate about 8% a second:
  // nearly a minute from a few hundred kbps to a full picture. A change of the sender's
  // top rate makes it send a short test burst and jump up if that gets through, so
  // while the estimate is short of what the share wants and nothing is being lost,
  // nudge the top rate every 4 s. A sharp share that sends little needs this too: its
  // estimate can't grow past what it sends. When a burst doesn't raise the estimate
  // (the line really is that slow), the next one waits twice as long, up to 16 s.
  probe(s, all, now) {
    const q = QUALITY[S.screenQuality];
    const pair = all.find((x) => x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded');
    const back = all.find((x) => x.type === 'remote-inbound-rtp');
    const room = pair && pair.availableOutgoingBitrate;
    if (!room) return;
    if (room > q.bitrate * 0.8) { this.probedAt = 0; this.probeEvery = 4000; return; }
    if ((back && back.fractionLost > 0.05) || now - (this.probedAt || 0) < (this.probeEvery || 4000)) return;
    this.probeEvery = this.probedAt && room < this.probeRoom * 1.2 ? Math.min(16000, this.probeEvery * 2) : 4000;
    this.probedAt = now; this.probeRoom = room;
    this.probeFlip = !this.probeFlip;
    try {
      const p = s.getParameters();
      if (!p.encodings || !p.encodings.length) return;
      p.encodings[0].maxBitrate = q.bitrate + (this.probeFlip ? 1000 : 0);
      s.setParameters(p).catch(() => {});
    } catch {}
  }
  async applyScreenParams() {
    const q = QUALITY[S.screenQuality];
    for (const s of this.screenSenders) {
      if (!s.track || s.track.kind !== 'video') continue;
      try {
        const p = s.getParameters();
        if (!p.encodings || !p.encodings.length) continue;
        p.encodings[0].maxBitrate = q.bitrate;
        p.encodings[0].maxFramerate = q.fps;
        // 'balanced' even for sharp shares: with 'maintain-resolution', busy scenes
        // (fireworks, fast games) drop to a few frames per second instead of blurring briefly.
        p.degradationPreference = shareHint() === 'motion' ? 'maintain-framerate' : 'balanced';
        await s.setParameters(p);
      } catch (e) { /* not negotiated yet; retried on next stable */ }
    }
  }

  // Remote audio plays through Web Audio so each person can be boosted past 100%.
  // A muted <audio> element stays attached because Chromium only pulls remote
  // WebRTC audio into Web Audio while the track is attached to a media element.
  ensureAudio(stream, track) {
    // A renegotiation (e.g. both sides offering at once) can replace the track
    // inside the same stream, so the entry is keyed by stream but bound to a track.
    let entry = this.audio.get(stream.id);
    if (entry && entry.track === track) return;
    const ctx = audioCtx();
    if (!entry) {
      const el = new Audio();
      el.muted = true;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(ctx.destination);
      entry = { el, src: null, gain, track: null };
      this.audio.set(stream.id, entry);
    }
    if (entry.src) { try { entry.src.disconnect(); } catch {} entry.src = null; }
    if (entry.levelStop) { entry.levelStop(); entry.levelStop = null; }
    entry.track = track;
    const single = new MediaStream([track]);
    entry.el.srcObject = single;
    entry.el.play().catch(() => {});
    this.applyAudio();
    // Attach right away: Chromium only starts pulling a remote audio track once
    // something reads from it, so waiting for it to "unmute" would wait forever.
    entry.src = ctx.createMediaStreamSource(single);
    entry.src.connect(entry.gain);
    if (stream.id !== this.state.screen) entry.levelStop = watchLevel(single, (on) => {
      if (on !== this.speaking) { this.speaking = on; markSpeaking(this.id, on); }
    });
  }
  dropStream(id) {
    const a = this.audio.get(id);
    if (a) {
      try { a.src && a.src.disconnect(); a.gain.disconnect(); } catch {}
      if (a.levelStop) a.levelStop();
      a.el.srcObject = null;
      this.audio.delete(id);
    }
    this.streams.delete(id);
  }
  applyAudio() {
    for (const [id, a] of this.audio) {
      const isScreen = id === this.state.screen;
      const v = S.deafened ? 0 : isScreen ? this.screenVolume : this.localMute ? 0 : this.volume;
      a.gain.gain.setTargetAtTime(v, a.gain.context.currentTime, 0.015);
    }
  }
  screenStream() {
    const s = this.state.screen && this.streams.get(this.state.screen);
    return s && s.getVideoTracks().length ? s : null;
  }
  addLocalTracks(initiating) {
    this.tracksAdded = true;
    if (S.micStream) for (const t of S.micStream.getTracks()) this.pc.addTrack(t, S.micStream);
    else if (initiating) this.pc.addTransceiver('audio', { direction: 'recvonly' }); // no mic: still offer, to hear the others
    if (S.screenStream) this.addScreen(S.screenStream);
    this.preferCodecs();
  }
  preferCodecs() {
    for (const t of this.pc.getTransceivers()) {
      const kind = (t.sender.track && t.sender.track.kind) || (t.receiver.track && t.receiver.track.kind);
      if (kind && !t.stopped) preferCodecs(t, kind);
    }
  }
  close() {
    clearTimeout(this.watchdog);
    for (const id of [...this.streams.keys()]) this.dropStream(id);
    this.pc.close();
  }
}

function addPeer(id, initiator) {
  if (S.peers.has(id)) return S.peers.get(id);
  const p = new Peer(id, initiator);
  S.peers.set(id, p);
  render();
  return p;
}
function removePeer(id) {
  const p = S.peers.get(id);
  if (!p) return;
  p.close();
  S.peers.delete(id);
  if (S.focusId === id) setFocus(null);
  render();
}

// ---------------------------------------------------------------- audio helpers
let actx = null;
function audioCtx() {
  if (!actx) {
    actx = new AudioContext({ latencyHint: 'interactive' });
    applyCtxSink();
  }
  clearTimeout(idleTimer);
  // Always: a suspend still in progress reads 'running' but would leave it paused
  actx.resume().catch(() => {});
  return actx;
}
// Outside calls, rings and sounds nothing plays: let the audio device rest
let idleTimer = null;
function idleAudioSoon() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (actx && !S.call && !S.incoming && !Tones.kind && !S.screenStream) actx.suspend().catch(() => {});
  }, 5000);
}
function currentSinkId() {
  if (S.sinkOverride) return S.sinkOverride;
  return S.settings.outId === 'default' ? '' : S.settings.outId;
}
// All call audio goes through one AudioContext, so switching output = one setSinkId
async function applyCtxSink() { if (actx && actx.setSinkId) await actx.setSinkId(currentSinkId()).catch(() => {}); }

// Voice-activity detection for the speaking ring
function watchLevel(stream, cb) {
  try {
    const ctx = audioCtx();
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const buf = new Float32Array(an.fftSize);
    let hold = 0;
    const t = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      if (rms > 0.02) hold = 4; else if (hold > 0) hold--;
      cb(hold > 0);
    }, 80);
    return () => { clearInterval(t); try { src.disconnect(); } catch {} };
  } catch { return () => {}; }
}

function sound(kind) {
  if (!S.settings.sounds) return;
  const ctx = audioCtx();
  const notes = { join: [523, 784], leave: [659, 440], msg: [880] }[kind];
  const t0 = ctx.currentTime;
  notes.forEach((f, i) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = f;
    const t = t0 + i * 0.09;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.08, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.18);
  });
  idleAudioSoon();
}

// ---------------------------------------------------------------- microphone
// Chain: raw mic → [AI denoiser] → gate (input floor) → MediaStreamDestination.
// The destination's stream is what peers receive; its id never changes, so
// switching mic / suppression level only swaps nodes inside the chain.
const NS_LEVELS = {
  off:      { label: 'Off',      builtin: false, ai: null },
  standard: { label: 'Standard', builtin: true,  ai: null },
  strong:   { label: 'Strong',   builtin: false, ai: 'rnnoise' },
  max:      { label: 'Max',      builtin: false, ai: 'gtcrn' },
};
const AI = {
  rnnoise: { module: 'vendor/rnnoise-worklet.js', wasm: 'vendor/rnnoise_simd.wasm', proc: '@sapphi-red/web-noise-suppressor/rnnoise' },
  gtcrn:   { module: 'vendor/gtcrn-worklet.js',   wasm: 'vendor/gtcrn.wasm',        proc: '@sapphi-red/web-noise-suppressor/gtcrn' },
};

const Mic = {
  ctx: null, dest: null, gate: null, src: null, ai: null, raw: null,
  loaded: new Set(), wasm: {},
  db: -100, open: false,

  async init() {
    if (this.ctx) return;
    this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    await this.ctx.audioWorklet.addModule('gate-worklet.js');
    this.gate = new AudioWorkletNode(this.ctx, 'choopa-gate', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      parameterData: { threshold: S.settings.floor },
    });
    this.dest = this.ctx.createMediaStreamDestination();
    this.dest.channelCount = 1;
    this.gate.connect(this.dest);
    this.gate.port.onmessage = ({ data }) => { this.db = data.db; this.open = data.open; onMicLevel(); };
  },

  async makeAi(kind) {
    const a = AI[kind];
    if (!this.loaded.has(kind)) { await this.ctx.audioWorklet.addModule(a.module); this.loaded.add(kind); }
    if (!this.wasm[kind]) this.wasm[kind] = await (await fetch(a.wasm)).arrayBuffer();
    return new AudioWorkletNode(this.ctx, a.proc, { processorOptions: { maxChannels: 1, wasmBinary: this.wasm[kind] } });
  },

  // (Re)acquire the mic and rebuild the front of the chain
  async start() {
    await this.init();
    const level = NS_LEVELS[S.settings.ns] || NS_LEVELS.standard;
    // Release the old mic first: while it's still open, Chromium reuses its
    // processing settings for the new stream and ignores the new constraints.
    this.stopInput();
    let raw;
    try {
      raw = await navigator.mediaDevices.getUserMedia({ audio: {
        deviceId: S.settings.micId === 'default' ? undefined : { exact: S.settings.micId },
        channelCount: 1,
        echoCancellation: S.settings.echoCancel !== false, // off in tests, where every window shares one fake mic
        noiseSuppression: level.builtin,
        autoGainControl: S.settings.agc,
      } });
    } catch (e) {
      if (S.settings.micId !== 'default') { S.settings.micId = 'default'; store.set('micId', 'default'); return this.start(); }
      toast('No microphone available. You can still listen and share.', true);
      return null;
    }
    let ai = null;
    if (level.ai) {
      try { ai = await this.makeAi(level.ai); }
      catch (e) { console.warn('denoiser failed', e); toast('AI noise suppression failed to load; using none.', true); }
    }
    this.raw = raw;
    this.src = this.ctx.createMediaStreamSource(raw);
    this.ai = ai;
    if (ai) this.src.connect(ai).connect(this.gate); else this.src.connect(this.gate);
    await this.ctx.resume();
    return this.dest.stream;
  },

  setFloor(db) { if (this.gate) this.gate.parameters.get('threshold').setValueAtTime(db, this.ctx.currentTime); },

  stopInput() {
    try { this.src && this.src.disconnect(); } catch {}
    if (this.ai) { try { this.ai.disconnect(); this.ai.port.postMessage('destroy'); } catch {} }
    if (this.raw) for (const t of this.raw.getTracks()) t.stop();
    this.src = this.ai = this.raw = null;
  },

  stop() {
    this.stopInput();
    this.db = -100; this.open = false;
    if (this.ctx) this.ctx.suspend().catch(() => {}); // start() resumes it
  },
};

async function startMic() {
  try { return await Mic.start(); }
  catch (e) { console.warn('mic chain failed', e); toast('Microphone failed: ' + (e.message || e), true); return null; }
}
// Re-run after device / suppression / gain setting changes. Peers keep the same track.
async function switchMic() {
  const stream = await startMic();
  if (!stream) return;
  if (!S.micStream) {
    S.micStream = stream;
    for (const t of stream.getAudioTracks()) { t.enabled = micLive(); for (const p of S.peers.values()) if (p.tracksAdded) p.pc.addTrack(t, stream); }
    sendState();
  }
}

// Called ~20×/s by the gate: drives the speaking ring and the settings meter
function onMicLevel() {
  const active = Mic.open && micLive() && !!S.micStream;
  if (active !== S.meSpeaking) { S.meSpeaking = active; markSpeaking('me', active); }
  const m = $('#mic-meter');
  if (m && !$('#settings').classList.contains('hidden')) {
    m.style.width = Math.max(0, Math.min(100, Mic.db + 100)) + '%';
    m.classList.toggle('open', Mic.open);
  }
}

function setMuted(m) {
  S.muted = m;
  if (!m && S.deafened) { S.deafened = false; }
  updateMicTrack();
}
function setDeafened(d) {
  if (d) { S.wasMutedBeforeDeafen = S.muted; S.deafened = true; S.muted = true; }
  else { S.deafened = false; S.muted = S.wasMutedBeforeDeafen; }
  updateMicTrack();
}
// Whether the mic is being sent right now
const micLive = () => !S.muted && !S.deafened;
function updateMicTrack() {
  if (S.micStream) for (const t of S.micStream.getAudioTracks()) t.enabled = micLive();
  for (const p of S.peers.values()) p.applyAudio();
  sendState();
  render();
}

// ---------------------------------------------------------------- screen share
let pickerSel = null;
async function openPicker() {
  if (S.screenStream) return stopShare();
  const modal = $('#picker');
  pickerSel = null;
  $('#btn-share-go').disabled = true;
  $('#share-quality').value = S.screenQuality;
  $('#share-kind').value = S.shareKind;
  modal.classList.remove('hidden');
  if (S.env.platform === 'linux') pickShareApp(modal);
  const box = $('#sources');
  // Wayland: the system (portal) dialog does the picking after "Go live".
  $('#picker-tabs').classList.toggle('hidden', !!S.env.wayland);
  if (S.env.wayland) {
    box.innerHTML = '<div class="waiting">You\'ll pick a screen or window in the system dialog next.</div>';
    pickerSel = 'portal';
    $('#btn-share-go').disabled = false;
    return;
  }
  box.innerHTML = '<div class="waiting">Loading…</div>';
  const sources = await api().listSources();
  const kind = $('#picker-tabs .active').dataset.kind;
  const draw = (kind) => {
    box.innerHTML = '';
    for (const s of sources.filter((s) => s.isScreen === (kind === 'screen'))) {
      const b = document.createElement('button');
      b.className = 'source';
      b.innerHTML = (s.thumb ? `<img src="${s.thumb}">` : '<div class="noimg"></div>') + `<span></span>`;
      b.querySelector('span').textContent = s.name;
      b.onclick = () => { $$('.source', box).forEach((x) => x.classList.remove('sel')); b.classList.add('sel'); pickerSel = s.id; $('#btn-share-go').disabled = false; };
      b.ondblclick = () => { pickerSel = s.id; $('#btn-share-go').click(); };
      box.appendChild(b);
    }
    if (!box.children.length) box.innerHTML = '<div class="waiting">Nothing to show</div>';
  };
  draw(kind);
  $$('#picker-tabs .tab').forEach((t) => (t.onclick = () => {
    $$('#picker-tabs .tab').forEach((x) => x.classList.toggle('active', x === t));
    pickerSel = null; $('#btn-share-go').disabled = true; draw(t.dataset.kind);
  }));
}

// Linux: which sound goes with the share. '' = none, '*' = everything but the call,
// otherwise one app's program name. Kept up to date while the dialog is open.
let shareAppTimer = null;
async function pickShareApp(modal) {
  $('#share-audio-row').classList.add('hidden');
  $('#share-app-row').classList.remove('hidden');
  const sel = $('#share-app');
  const last = store.get('shareApp', null);
  let first = true;
  const fill = async () => {
    if (modal.classList.contains('hidden')) return clearInterval(shareAppTimer);
    const apps = await api().linuxAudio.apps();
    const keep = first ? (last !== null ? last : apps[0] ? apps[0].app : '') : sel.value;
    const opts = [['', 'No sound'], ['*', 'Everything (not the call)'], ...apps.map((a) => [a.app, a.name])];
    const lastName = store.get('shareAppName', keep);
    if (keep && keep !== '*' && !apps.some((a) => a.app === keep)) opts.push([keep, `${lastName} (not playing now)`]);
    const key = JSON.stringify(opts);
    if (sel.dataset.key !== key) { sel.dataset.key = key; sel.innerHTML = opts.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join(''); }
    sel.value = keep;
    first = false;
  };
  clearInterval(shareAppTimer);
  await fill();
  shareAppTimer = setInterval(fill, 1500);
}

async function startShare(sourceId) {
  const linux = S.env.platform === 'linux';
  const shareApp = linux ? $('#share-app').value : null;
  if (linux) {
    clearInterval(shareAppTimer);
    store.set('shareApp', shareApp);
    const o = $('#share-app').selectedOptions[0];
    if (o) store.set('shareAppName', o.textContent.replace(/ \(not playing now\)$/, ''));
  }
  const wantAudio = linux ? !!shareApp : $('#share-audio').checked;
  S.screenQuality = $('#share-quality').value;
  store.set('quality', S.screenQuality);
  S.shareKind = $('#share-kind').value;
  store.set('shareKind', S.shareKind);
  const q = QUALITY[S.screenQuality];
  const win = S.env.platform === 'win32';
  let linuxAudioTrack = null;

  try {
    // Linux: set up echo-free system-audio capture via PipeWire before grabbing the screen
    if (wantAudio && linux) linuxAudioTrack = await startLinuxAudio(shareApp === '*' ? null : shareApp);

    // Windows sound comes as it plays: Chromium would otherwise treat it like a mic
    // (echo cancelling, noise suppression and auto gain on films and music)
    const grab = () => navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: q.w }, height: { ideal: q.h }, frameRate: { ideal: q.fps } },
      audio: wantAudio && win ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true, suppressLocalAudioPlayback: false } : false,
      systemAudio: 'include',
    });
    await api().selectShare({ sourceId, audio: wantAudio && win });
    let disp;
    try { disp = await grab(); }
    catch (e) {
      // A window's own program couldn't be captured: share all sound but the call instead
      const mode = wantAudio && win && e.name !== 'NotAllowedError' && e.name !== 'AbortError' ? await api().shareAudioMode() : null;
      if (!mode || !mode.startsWith('app:')) throw e;
      logLine(`share: capturing just ${mode.slice(4)} failed (${e.name}: ${e.message}), sharing all sound instead`);
      await api().selectShare({ sourceId, audio: true, all: true });
      disp = await grab();
    }

    if (!S.call) { // the call ended while the dialog was open
      for (const t of disp.getTracks()) t.stop();
      if (linuxAudioTrack) linuxAudioTrack.stop();
      await stopLinuxAudio();
      return;
    }
    const video = disp.getVideoTracks()[0];
    video.contentHint = shareHint();
    try { await video.applyConstraints({ width: { max: q.w }, height: { max: q.h }, frameRate: { max: q.fps } }); } catch {}

    const tracks = [video];
    const winAudio = disp.getAudioTracks()[0];
    const winMode = winAudio ? await api().shareAudioMode() : null;
    if (winAudio) {
      // Older Windows can only capture everything, call included
      if (winMode === 'all+call') {
        toast('Heads-up: this version of Windows can\'t leave the call out of shared audio, so others may hear themselves. Windows 10 22H2 or newer fixes this.', true);
      }
      winAudio.contentHint = 'music';
      tracks.push(winAudio);
    }
    if (linuxAudioTrack) tracks.push(linuxAudioTrack);

    const sound = linuxAudioTrack ? (shareApp === '*' ? 'everything' : 'one app') : !winAudio ? 'none'
      : winMode && winMode.startsWith('app:') ? `only ${winMode.slice(4)}` : winMode === 'all' ? 'everything (not the call)' : 'everything';
    logLine(`sharing a screen: ${S.screenQuality} ${S.shareKind}, sound ${sound}`);
    S.screenStream = new MediaStream(tracks);
    video.onended = () => stopShare();
    for (const p of S.peers.values()) if (p.tracksAdded) p.addScreen(S.screenStream);
    sendState();
    render();
  } catch (e) {
    console.warn('share failed', e && e.name, e && e.message);
    if (linuxAudioTrack) linuxAudioTrack.stop();
    await stopLinuxAudio();
    if (e && e.name !== 'NotAllowedError' && e.name !== 'AbortError') toast('Screen share failed: ' + (e.message || e), true);
  }
}

async function startLinuxAudio(app) {
  const res = await api().linuxAudio.setup();
  if (!res.ok) { toast('System audio unavailable: ' + (res.error || 'unknown error'), true); return null; }
  try {
    // 1. Sharing everything: pin our call audio to the real speakers so it doesn't get captured
    if (!app && S.settings.outId === 'default') {
      const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
      const real = outs.find((d) => d.label === res.realOutputLabel);
      if (real) { S.sinkOverride = real.deviceId; await applyCtxSink(); }
      else console.warn('could not match real output device', res.realOutputLabel, outs.map((o) => o.label));
    }
    // 2. Point the picked app (or every other app) at the share sink
    await api().linuxAudio.activate(app);
    // 3. Capture the share sink
    let dev = null;
    for (let i = 0; i < 10 && !dev; i++) {
      dev = (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'audioinput' && d.label === res.captureLabel);
      if (!dev) await sleep(200);
    }
    if (!dev) throw new Error('virtual audio device not found');
    const s = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: dev.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 },
    });
    // Captured 12 dB low (linux-audio.js): back to the app's own level exactly, with
    // only peaks past full scale held down (peak-worklet.js)
    const ctx = audioCtx();
    if (!peakLoaded) peakLoaded = ctx.audioWorklet.addModule('peak-worklet.js').catch((e) => { peakLoaded = null; throw e; });
    await peakLoaded;
    const src = ctx.createMediaStreamSource(s);
    const peak = new AudioWorkletNode(ctx, 'choopa-peak', {
      channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2], processorOptions: { gain: 1 / res.captureGain },
    });
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 2;
    src.connect(peak).connect(dest);
    shareChain = { s, src, peak };
    const t = dest.stream.getAudioTracks()[0];
    t.contentHint = 'music';
    return t;
  } catch (e) {
    console.warn('linux audio failed', e && e.name, e && e.message); toast('System audio unavailable: ' + (e.message || e), true);
    await stopLinuxAudio();
    return null;
  }
}
let shareChain = null, peakLoaded = null;
async function stopLinuxAudio() {
  if (S.env.platform !== 'linux') return;
  if (shareChain) {
    try { shareChain.src.disconnect(); shareChain.peak.disconnect(); } catch {}
    for (const t of shareChain.s.getTracks()) t.stop();
    shareChain = null;
  }
  await api().linuxAudio.teardown();
  if (S.sinkOverride) { S.sinkOverride = null; await applyCtxSink(); }
}

async function stopShare() {
  if (!S.screenStream) return;
  const s = S.screenStream;
  S.screenStream = null;
  logLine('stopped sharing');
  for (const p of S.peers.values()) p.removeScreen();
  for (const t of s.getTracks()) t.stop();
  if (S.focusId === 'me') setFocus(null);
  await stopLinuxAudio();
  sendState();
  render();
}

// ---------------------------------------------------------------- rendering
const COLORS = ['#f472b6', '#34d399', '#fbbf24', '#fb923c', '#38bdf8', '#f87171', '#a3e635', '#2dd4bf'];
function colorFor(name) { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; }
// Fill an .avatar element with the person's picture, or initials on a colour
function fillAvatar(el, name, avatar) {
  const key = avatar ? 'img:' + avatar.length + ':' + avatar.slice(-24) : 'txt:' + name;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.textContent = '';
  if (avatar) {
    el.style.background = 'var(--s3)';
    const img = document.createElement('img');
    img.src = avatar; img.alt = ''; img.draggable = false;
    el.appendChild(img);
  } else {
    el.style.background = avatarBg(name);
    el.textContent = initials(name);
  }
}
function avatarBg(name) { const c = colorFor(name); return `linear-gradient(135deg, ${c}, color-mix(in srgb, ${c} 55%, var(--avatar-shade)))`; }
// Paint the filled part of a range slider
function paintRange(r) { r.style.setProperty('--p', ((r.value - r.min) / (r.max - r.min)) * 100 + '%'); }
document.addEventListener('input', (e) => { if (e.target.type === 'range') paintRange(e.target); });
function initials(name) {
  return name.trim().split(/\s+/).map((w) => (w.match(/[\p{L}\p{N}]/u) || [''])[0]).join('').slice(0, 2).toUpperCase() || '?';
}
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }

function everyone() {
  const list = [{ id: 'me', name: S.me.name + ' (you)', rawName: S.me.name, muted: S.muted, deafened: S.deafened, sharing: !!S.screenStream, me: true, avatar: S.avatar }];
  for (const p of S.peers.values()) list.push({ id: p.id, name: p.name, rawName: p.name, muted: p.state.muted, deafened: p.state.deafened, sharing: !!p.state.screen, peer: p, avatar: p.avatar });
  return list;
}

function render() {
  renderControls();
  renderPeople();
  renderStage();
  if (typeof renderUpdate === 'function') renderUpdate(); // "Restart now" waits until the call ends
}

function renderControls() {
  const mic = $('#btn-mic'), deaf = $('#btn-deafen'), share = $('#btn-share'), chat = $('#btn-chat');
  mic.innerHTML = S.muted ? I.micOff : I.mic;
  mic.classList.toggle('off', S.muted);
  deaf.innerHTML = S.deafened ? I.headOff : I.head;
  deaf.classList.toggle('off', S.deafened);
  share.innerHTML = I.screen + `<span>${S.screenStream ? 'Stop sharing' : 'Share screen'}</span>`;
  share.classList.toggle('on', !!S.screenStream);
  const badge = $('#chat-badge');
  chat.innerHTML = I.chat; chat.appendChild(badge);
  chat.classList.toggle('on', S.chatOpen);
  badge.textContent = S.unread > 9 ? '9+' : S.unread;
  badge.classList.toggle('hidden', !S.unread);
  $('#btn-settings').innerHTML = I.gear;
  $('#btn-leave').innerHTML = I.leave;
  $('#chat').classList.toggle('closed', !S.chatOpen);
  const cc = $('#chat-close');
  cc.innerHTML = S.chatOpen ? I.hideSideR : I.pin;
  cc.title = S.chatOpen ? 'Hide chat (it slides out when you point at the right edge)' : 'Keep chat open';
  renderSides();
  renderMeBar();
}

function volRow(peer) {
  const vol = document.createElement('div');
  vol.className = 'vol';
  vol.innerHTML = `<button class="vbtn" title="Mute for me"></button><input type="range" class="boost" min="0" max="200" step="1" title="Volume (double-click resets)"><span class="pct"></span>`;
  const btn = vol.querySelector('.vbtn'), r = vol.querySelector('input'), pct = vol.querySelector('.pct');
  const sync = () => {
    r.value = Math.round(peer.volume * 100);
    paintRange(r);
    pct.textContent = peer.localMute ? 'off' : r.value + '%';
    btn.innerHTML = peer.localMute ? I.volOff : I.vol;
    btn.classList.toggle('muted', peer.localMute);
    r.style.opacity = peer.localMute ? .4 : 1;
  };
  r.oninput = () => {
    peer.volume = r.value / 100;
    if (peer.localMute) { peer.localMute = false; store.set('lmute.' + peer.id, false); }
    store.set('vol.' + peer.id, peer.volume);
    peer.applyAudio(); sync(); renderPeopleIcons();
  };
  r.ondblclick = () => { r.value = 100; r.oninput(); };
  btn.onclick = () => {
    peer.localMute = !peer.localMute;
    store.set('lmute.' + peer.id, peer.localMute);
    peer.applyAudio(); sync(); renderPeopleIcons();
  };
  sync();
  return vol;
}

function renderPeople() {
  const ul = $('#people');
  const list = everyone();
  $('#count').textContent = list.length;
  // keep DOM nodes stable so sliders don't lose their drag
  const existing = new Map($$('.person', ul).map((li) => [li.dataset.id, li]));
  for (const [id, li] of existing) if (!list.find((x) => x.id === id)) li.remove();
  for (const u of list) {
    let li = existing.get(u.id);
    if (!li) {
      li = document.createElement('li');
      li.className = 'person';
      li.dataset.id = u.id;
      li.innerHTML = `<div class="person-row"><div class="avatar"></div><div class="pname"></div><div class="picons"></div></div>`;
      if (u.peer) li.appendChild(volRow(u.peer));
      ul.appendChild(li);
    }
    fillAvatar(li.querySelector('.avatar'), u.rawName, u.avatar);
    li.querySelector('.pname').innerHTML = `<div class="n">${esc(u.rawName)}${u.me ? ' <span class="you">(you)</span>' : ''}</div>` +
      (u.peer && u.peer.conn !== 'connected' ? `<div class="conn">${esc(u.peer.conn)}…</div>` : '');
  }
  renderPeopleIcons();
}
function renderPeopleIcons() {
  for (const u of everyone()) {
    const li = $(`.person[data-id="${u.id}"]`);
    if (!li) continue;
    li.querySelector('.picons').innerHTML =
      (u.sharing ? '<span class="live">LIVE</span>' : '') +
      stateIcon(u);
  }
}

// The friends list can be tucked away; pointing at the left edge slides it back out
function renderSides() {
  $('#main').classList.toggle('nav-hidden', S.navHidden);
  const b = $('#nav-pin');
  b.innerHTML = S.navHidden ? I.pin : I.hideSide;
  b.title = S.navHidden ? 'Keep the sidebar open' : 'Hide the sidebar (it slides out when you point at the left edge)';
}

function renderStage() {
  const stage = $('#stage');
  const screens = [];
  if (S.screenStream) screens.push({ id: 'me', name: 'Your screen', stream: S.screenStream, me: true });
  for (const p of S.peers.values()) {
    if (!p.state.screen) continue;
    screens.push({ id: p.id, name: p.name, stream: p.screenStream(), peer: p });
  }
  if (S.focusId && !screens.find((s) => s.id === S.focusId)) setFocus(null);

  stage.classList.toggle('screens', screens.length > 0);
  stage.classList.toggle('focus', !!S.focusId);
  $('#main').classList.toggle('theater', !!S.focusId);

  // people being rung into this call get a "Ringing…" card
  const c = S.call && S.calls.get(S.call);
  const ringing = c ? c.ringing.filter((id) => !S.peers.has(id) && S.users.has(id)) : [];
  const want = screens.length
    ? screens.map((s) => 'screen:' + s.id + ':' + (s.stream ? s.stream.id : 'wait'))
    : [...everyone().map((u) => 'card:' + u.id), ...ringing.map((id) => 'ring:' + id)];
  const have = $$('.tile', stage).map((t) => t.dataset.key);
  if (want.join('|') !== have.join('|')) {
    stage.innerHTML = '';
    if (screens.length) for (const s of screens) stage.appendChild(screenTile(s));
    else {
      for (const u of everyone()) stage.appendChild(cardTile(u));
      for (const id of ringing) stage.appendChild(ringTile(id));
    }
  }
  // columns
  const n = screens.length || everyone().length + ringing.length;
  stage.style.gridTemplateColumns = screens.length
    ? `repeat(${n <= 1 ? 1 : n <= 4 ? 2 : 3}, minmax(0, 1fr))`
    : `repeat(${Math.min(n, 3)}, minmax(160px, 340px))`;
  $$('.tile', stage).forEach((t) => t.classList.toggle('focused', t.dataset.id === S.focusId));
  for (const id of [...talking.keys()]) if (id !== 'me' && !S.peers.has(id)) { clearTimeout(talking.get(id)); talking.delete(id); }
  if (screens.length) renderTalkers();
  renderBubbles(screens.length > 0);
  // mute / deafen badges on cards
  if (!screens.length) for (const u of everyone()) {
    const st = $(`.tile.card[data-id="${u.id}"] .state`);
    if (st) st.innerHTML = stateIcon(u);
  }
  // avatars on cards (pictures can arrive after the card was built)
  if (!screens.length) for (const u of everyone()) {
    const av = $(`.tile.card[data-id="${u.id}"] .avatar`);
    if (av) fillAvatar(av, u.rawName, u.avatar);
  }
  // speaking state on cards and bubbles
  markSpeaking('me', !!S.meSpeaking);
  for (const p of S.peers.values()) markSpeaking(p.id, p.speaking);
  applySelfPreview();
}

// While screens fill the stage, everyone in the call is still shown as a row of
// avatars above them that light up when they talk.
function renderBubbles(show) {
  const box = $('#bubbles');
  box.classList.toggle('hidden', !show);
  if (!show) { box.innerHTML = ''; return; }
  const list = everyone();
  if ($$('.bubble', box).map((b) => b.dataset.id).join('|') !== list.map((u) => u.id).join('|')) {
    box.innerHTML = '';
    for (const u of list) {
      const b = document.createElement('div');
      b.className = 'bubble';
      b.dataset.id = u.id;
      b.innerHTML = '<div class="avatar"></div><span class="bstate"></span><span class="bname"></span>';
      box.appendChild(b);
    }
  }
  for (const u of list) {
    const b = $(`.bubble[data-id="${u.id}"]`, box);
    fillAvatar(b.querySelector('.avatar'), u.rawName, u.avatar);
    b.querySelector('.bname').textContent = u.me ? 'You' : u.rawName;
    b.title = u.rawName;
    b.querySelector('.bstate').innerHTML = stateIcon(u);
  }
}

// My own screen shows back to me only while this window has focus (and not at all
// if I've hidden it), so a shared game doesn't appear twice on my monitor.
function applySelfPreview() {
  const t = $('.tile[data-id="me"]');
  if (!t || !S.screenStream) return;
  const v = t.querySelector('video');
  const paused = S.hidePreview || !document.hasFocus() || document.hidden;
  t.classList.toggle('paused', paused);
  if (v && paused && v.srcObject) v.srcObject = null;
  if (v && !paused && !v.srcObject) v.srcObject = S.screenStream;
  const note = t.querySelector('.self-note');
  if (note) {
    note.querySelector('.why').textContent = S.hidePreview ? 'Your preview is hidden' : 'Preview paused while you\'re in another window';
    note.querySelector('button').textContent = S.hidePreview ? 'Show preview' : 'Always hide preview';
  }
}
function setHidePreview(on) {
  S.hidePreview = on;
  store.set('hidePreview', on);
  applySelfPreview();
}

function cardTile(u) {
  const t = document.createElement('div');
  t.className = 'tile card';
  t.dataset.key = 'card:' + u.id;
  t.dataset.id = u.id;
  t.style.setProperty('--tint', `color-mix(in srgb, ${colorFor(u.rawName)} 14%, transparent)`);
  t.innerHTML = `<div class="avatar"></div><div class="cname">${esc(u.rawName)}${u.me ? ' <span class="you">(you)</span>' : ''}</div><div class="state"></div>`;
  return t;
}

function ringTile(id) {
  const name = userName(id);
  const t = document.createElement('div');
  t.className = 'tile card ringing';
  t.dataset.key = 'ring:' + id;
  t.dataset.id = 'ring:' + id;
  t.innerHTML = `<div class="avatar"></div><div class="cname">${esc(name)}</div><div class="ring-label">Ringing…</div>`;
  fillAvatar(t.querySelector('.avatar'), name, (S.users.get(id) || {}).avatar);
  return t;
}

function screenTile(s) {
  const t = document.createElement('div');
  t.className = 'tile';
  t.dataset.key = 'screen:' + s.id + ':' + (s.stream ? s.stream.id : 'wait');
  t.dataset.id = s.id;
  if (!s.stream) {
    t.innerHTML = `<div class="waiting">Waiting for ${esc(s.name)}'s screen…</div>`;
    return t;
  }
  const v = document.createElement('video');
  v.autoplay = true; v.playsInline = true; v.muted = true; // audio plays via the peer's <audio> element
  v.srcObject = s.stream;
  t.appendChild(v);
  if (s.me) {
    const note = document.createElement('div');
    note.className = 'self-note';
    note.innerHTML = '<b><span class="dot"></span>You\'re sharing your screen</b><span class="why"></span><button class="ghost"></button>';
    note.querySelector('button').onclick = (e) => { e.stopPropagation(); setHidePreview(!S.hidePreview); };
    note.ondblclick = (e) => e.stopPropagation();
    t.appendChild(note);
  }
  const label = document.createElement('div');
  label.className = 'label';
  label.innerHTML = '<span class="dot"></span><span></span>';
  label.lastChild.textContent = s.me ? 'Your screen' : `${s.name}'s screen`;
  t.appendChild(label);

  const tools = document.createElement('div');
  tools.className = 'tools';
  if (s.peer && s.stream.getAudioTracks().length) {
    const vb = document.createElement('div');
    vb.className = 'tvol';
    vb.title = 'Screen audio volume';
    vb.innerHTML = I.vol + '<input type="range" class="boost" min="0" max="200">';
    const r = vb.querySelector('input');
    r.value = Math.round(s.peer.screenVolume * 100);
    paintRange(r);
    r.oninput = () => { s.peer.screenVolume = r.value / 100; s.peer.applyAudio(); };
    r.ondblclick = (e) => { e.stopPropagation(); r.value = 100; paintRange(r); r.oninput(); };
    vb.onclick = vb.ondblclick = (e) => e.stopPropagation();
    tools.appendChild(vb);
  }
  const fb = document.createElement('button');
  fb.innerHTML = I.focus; fb.title = 'Focus (Esc to exit)';
  fb.onclick = (e) => { e.stopPropagation(); setFocus(S.focusId === s.id ? null : s.id); };
  const fs = document.createElement('button');
  fs.innerHTML = I.full; fs.title = 'Fullscreen (double-click)';
  fs.onclick = (e) => { e.stopPropagation(); toggleFullscreen(t); };
  if (s.me) {
    const hb = document.createElement('button');
    hb.innerHTML = I.eyeOff; hb.title = 'Hide my preview';
    hb.onclick = (e) => { e.stopPropagation(); setHidePreview(true); };
    tools.appendChild(hb);
  }
  tools.append(fb, fs);
  t.appendChild(tools);
  t.ondblclick = () => toggleFullscreen(t);
  // "who's talking" overlay, shown in theater mode and fullscreen
  const talkers = document.createElement('div');
  talkers.className = 'talkers';
  t.appendChild(talkers);
  return t;
}
// Focus = theater mode: one screen fills the window, sidebar and chat get out of the way
function setFocus(id) {
  if (id === S.focusId) return;
  if (id && !S.focusId) { S.chatBeforeFocus = S.chatOpen; S.chatOpen = false; }
  if (!id && S.focusId) { S.chatOpen = !!S.chatBeforeFocus; }
  S.focusId = id;
  renderControls();
  renderStage();
}
function toggleFullscreen(el) {
  if (document.fullscreenElement) document.exitFullscreen(); else el.requestFullscreen().catch(() => {});
}

function markSpeaking(id, on) {
  const li = $(`.person[data-id="${id}"]`);
  if (li) li.classList.toggle('speaking', on);
  const card = $(`.tile.card[data-id="${id}"]`);
  if (card) card.classList.toggle('speaking', on);
  const bubble = $(`.bubble[data-id="${id}"]`);
  if (bubble) bubble.classList.toggle('speaking', on);
  setTalking(id, on);
}

// ---------------------------------------------------------------- talking overlay
// People stay listed for a moment after they stop, so the overlay doesn't
// flicker between words.
const TALK_LINGER_MS = 700;
const talking = new Map(); // id -> timeout handle (null while actively talking)
function setTalking(id, on) {
  const cur = talking.get(id);
  if (on) {
    if (cur) clearTimeout(cur);
    talking.set(id, null);
    if (cur === undefined) renderTalkers();
  } else if (cur === null) {
    talking.set(id, setTimeout(() => { talking.delete(id); renderTalkers(); }, TALK_LINGER_MS));
  }
}
function talkerInfo(id) {
  if (id === 'me') return S.call ? { name: S.me.name, label: 'You', avatar: S.avatar } : null;
  const p = S.peers.get(id);
  return p ? { name: p.name, label: p.name, avatar: p.avatar } : null;
}
function renderTalkers() {
  const ids = [...talking.keys()].filter((id) => talkerInfo(id));
  for (const box of $$('.tile .talkers')) {
    const have = new Map($$('.talker', box).map((el) => [el.dataset.id, el]));
    for (const [id, el] of have) {
      if (!ids.includes(id) && !el.classList.contains('out')) {
        el.classList.add('out');
        setTimeout(() => el.remove(), 220);
      }
    }
    for (const id of ids) {
      let el = have.get(id);
      if (el && el.classList.contains('out')) { el.classList.remove('out'); }
      if (!el) {
        const info = talkerInfo(id);
        el = document.createElement('div');
        el.className = 'talker';
        el.dataset.id = id;
        el.innerHTML = '<div class="avatar"></div><span class="tname"></span><span class="bars"><i></i><i></i><i></i></span>';
        fillAvatar(el.querySelector('.avatar'), info.name, info.avatar);
        el.querySelector('.tname').textContent = info.label;
        box.appendChild(el);
      }
    }
  }
}

// ---------------------------------------------------------------- avatar picture
const AVATAR_PX = 160;
// Only accept small inline images from peers
function validAvatar(d) {
  return typeof d === 'string' && d.length < 150000 && /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(d) ? d : null;
}
// Center-crop to a square and shrink, so it's a few KB to send
async function makeAvatar(file) {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const c = document.createElement('canvas');
  c.width = c.height = AVATAR_PX;
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, AVATAR_PX, AVATAR_PX);
  bmp.close();
  let url = c.toDataURL('image/webp', 0.86);
  if (!url.startsWith('data:image/webp')) url = c.toDataURL('image/jpeg', 0.86);
  return url;
}
function setMyAvatar(url) {
  S.avatar = url;
  store.set('avatar', url);
  renderAvatarPickers();
  Net.send({ t: 'profile', avatar: url });
  if (S.me.id && S.users.has(S.me.id)) S.users.get(S.me.id).avatar = url;
  render();
  renderNav();
}
function pickAvatar() {
  const input = $('#avatar-file');
  input.value = '';
  input.onchange = async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    try { setMyAvatar(await makeAvatar(f)); }
    catch (e) { toast("Couldn't read that image. Try a PNG or JPG.", true); }
  };
  input.click();
}
function renderAvatarPickers() {
  const name = (($('#setup-name') && $('#setup-name').value) || S.me.name || '').trim() || '?';
  for (const el of $$('.avatar-pick .avatar')) fillAvatar(el, name, S.avatar);
  for (const b of $$('.avatar-remove')) b.classList.toggle('hidden', !S.avatar);
}

// ---------------------------------------------------------------- toasts
// A line in the log file (Settings → "Send my log to the host")
function logLine(...a) {
  try { api().log('info', a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); } catch {}
}
// Call quality, in the log every 30 s per person (and the path once on connecting):
// round trip, loss, jitter, how much of their audio was filled in, video frames dropped, bitrates.
// Counters are compared with the previous reading, so each line covers the time since then.
async function callStats(p, pathOnly) {
  let r;
  try { r = await p.pc.getStats(); } catch { return; }
  const all = [...r.values()];
  const pair = all.find((x) => x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded');
  const cand = (id) => all.find((x) => x.id === id) || {};
  const kind = (c) => ({ host: 'home network', srflx: 'internet', prflx: 'internet', relay: 'relay' }[c.candidateType] || '?');
  const path = pair ? `${kind(cand(pair.localCandidateId))}/${kind(cand(pair.remoteCandidateId))} ${cand(pair.localCandidateId).protocol || ''}` : 'no path';
  if (pathOnly) return logLine(`peer ${p.id}: connected via ${path}`);
  const prev = p.lastStats || {};
  const now = { t: Date.now() };
  const ms = Math.max(1000, now.t - (prev.t || p.connectedAt || now.t - 30000));
  const kbps = (bytes) => Math.round(bytes * 8 / ms);
  const parts = [];
  if (pair && pair.currentRoundTripTime != null) parts.push(`ping ${Math.round(pair.currentRoundTripTime * 1000)} ms`);
  // What the connection thinks it can send to them; video is held under this
  if (pair && pair.availableOutgoingBitrate) parts.push(`room to send ${Math.round(pair.availableOutgoingBitrate / 1000)} kbps`);
  for (const x of all) {
    if (x.type === 'inbound-rtp' && x.kind === 'audio') {
      const k = 'a' + x.ssrc;
      now[k] = { lost: x.packetsLost || 0, got: x.packetsReceived || 0, con: x.concealedSamples || 0, tot: x.totalSamplesReceived || 0, bytes: x.bytesReceived || 0 };
      const o = prev[k] || { lost: 0, got: 0, con: 0, tot: 0, bytes: 0 }, n = now[k];
      const pk = (n.lost - o.lost) + (n.got - o.got);
      parts.push(`audio in: loss ${pk ? (100 * (n.lost - o.lost) / pk).toFixed(1) : 0}%, jitter ${Math.round((x.jitter || 0) * 1000)} ms, filled in ${n.tot > o.tot ? (100 * (n.con - o.con) / (n.tot - o.tot)).toFixed(1) : 0}%, ${kbps(n.bytes - o.bytes)} kbps`);
    } else if (x.type === 'inbound-rtp' && x.kind === 'video') {
      const k = 'v' + x.ssrc;
      now[k] = { drop: x.framesDropped || 0, dec: x.framesDecoded || 0, bytes: x.bytesReceived || 0, lost: x.packetsLost || 0, got: x.packetsReceived || 0 };
      const o = prev[k] || { drop: 0, dec: 0, bytes: 0, lost: 0, got: 0 }, n = now[k];
      const pk = (n.lost - o.lost) + (n.got - o.got);
      parts.push(`video in: ${x.frameWidth || 0}x${x.frameHeight || 0} ${Math.round(x.framesPerSecond || 0)} fps, dropped ${n.drop - o.drop}/${n.dec - o.dec}, loss ${pk ? (100 * (n.lost - o.lost) / pk).toFixed(1) : 0}%, ${kbps(n.bytes - o.bytes)} kbps`);
    } else if (x.type === 'outbound-rtp') {
      const k = 'o' + x.ssrc;
      now[k] = { bytes: x.bytesSent || 0, pli: x.pliCount || 0 };
      const o = prev[k] || { bytes: 0, pli: 0 };
      const limit = x.qualityLimitationReason && x.qualityLimitationReason !== 'none' ? ` (limited by ${x.qualityLimitationReason})` : '';
      if (x.kind === 'video') {
        const codec = (cand(x.codecId).mimeType || '').replace('video/', '');
        const back = all.find((y) => y.type === 'remote-inbound-rtp' && y.localId === x.id);
        parts.push(`video out (${codec}${x.encoderImplementation ? ', ' + x.encoderImplementation : ''}): ${x.frameWidth || 0}x${x.frameHeight || 0} ${Math.round(x.framesPerSecond || 0)} fps, ${kbps(now[k].bytes - o.bytes)} kbps${limit}` +
          (back ? `, they lost ${((back.fractionLost || 0) * 100).toFixed(1)}%` : '') + (now[k].pli > o.pli ? `, ${now[k].pli - o.pli} fresh-picture requests` : ''));
      } else parts.push(`audio out: ${kbps(now[k].bytes - o.bytes)} kbps${limit}`);
    }
  }
  p.lastStats = now;
  logLine(`peer ${p.id}: ${path}; ${parts.join('; ')}`);
}
setInterval(() => { if (S.call) for (const p of S.peers.values()) if (p.conn === 'connected') callStats(p); }, 30000);
setInterval(() => { if (S.call && S.screenStream) for (const p of S.peers.values()) if (p.conn === 'connected') p.tuneShare().catch(() => {}); }, 2000);

// While a screen is shared, one short line every 5 s per person on how it's going
// (callStats covers the rest every 30 s)
async function shareStats(p) {
  const last = p.shareLast || {}, now = Date.now();
  const secs = last.at ? (now - last.at) / 1000 : 0, kbps = (b, a) => Math.round((b - a) * 8 / secs / 1000);
  const parts = [], next = { at: now };
  // (stats of this share's own sender and receiver: a stopped share's slot stays around)
  const sender = S.screenStream && p.screenSenders.find((x) => x.track && x.track.kind === 'video');
  const all = sender ? [...(await sender.getStats()).values()] : [];
  const out = all.find((x) => x.type === 'outbound-rtp');
  if (out) {
    const pair = all.find((x) => x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded');
    const back = all.find((x) => x.type === 'remote-inbound-rtp' && x.kind === 'video');
    next.out = out.bytesSent; next.again = out.retransmittedBytesSent || 0;
    if (last.out != null) parts.push(`share out: room ${pair ? Math.round((pair.availableOutgoingBitrate || 0) / 1000) : '?'}, ${kbps(next.out, last.out)} kbps (${kbps(next.again, last.again)} resent), ` +
      `${out.frameWidth || 0}x${out.frameHeight || 0} ${Math.round(out.framesPerSecond || 0)} fps, ` +
      `ping ${pair && pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : '?'} ms, loss ${back ? (100 * (back.fractionLost || 0)).toFixed(1) : '?'}%, ` +
      `limited by ${out.qualityLimitationReason || '?'}`);
  }
  const screen = p.screenStream(), track = screen && screen.getVideoTracks()[0];
  const receiver = track && p.pc.getReceivers().find((r) => r.track === track);
  const inn = receiver && [...(await receiver.getStats()).values()].find((x) => x.type === 'inbound-rtp');
  if (inn) {
    next.in = inn.bytesReceived; next.lost = inn.packetsLost || 0; next.got = inn.packetsReceived || 0; next.freezes = inn.freezeCount || 0;
    const lost = next.lost - last.lost, got = next.got - last.got;
    if (last.in != null) parts.push(`share in: ${kbps(next.in, last.in)} kbps, ${inn.frameWidth || 0}x${inn.frameHeight || 0} ${Math.round(inn.framesPerSecond || 0)} fps, ` +
      `lost ${got + lost > 0 ? (100 * lost / (got + lost)).toFixed(1) : '0.0'}%, ${next.freezes - last.freezes} freezes`);
  }
  p.shareLast = next;
  if (parts.length) logLine(`peer ${p.id}: ${parts.join('; ')}`);
}
setInterval(() => {
  if (!S.call) return;
  for (const p of S.peers.values()) if (p.conn === 'connected' && (S.screenStream || p.screenStream())) shareStats(p).catch(() => {}); else p.shareLast = null;
}, 5000);

// What the mic and speakers are set to, when joining a call and when devices change
async function logAudioSetup(why) {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const label = (kind, id) => (devs.find((d) => d.kind === kind && d.deviceId === id) || devs.find((d) => d.kind === kind && d.deviceId === 'default') || {}).label || id;
    const t = S.micStream && Mic.raw && Mic.raw.getAudioTracks()[0];
    const set = S.settings;
    logLine(`audio (${why}): mic "${t ? t.label : label('audioinput', set.micId)}", out "${label('audiooutput', set.outId)}", noise suppression ${set.ns}, floor ${set.floor <= -100 ? 'off' : set.floor + ' dB'}, auto gain ${set.agc ? 'on' : 'off'}; ${devs.filter((d) => d.kind === 'audioinput').length} mics, ${devs.filter((d) => d.kind === 'audiooutput').length} outputs`);
  } catch {}
}
let devTimer = null; // plugging something in fires several events at once
if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', () => { clearTimeout(devTimer); devTimer = setTimeout(() => logAudioSetup('devices changed'), 1500); });

function toast(text, err) {
  if (err) try { api().log('warn', 'shown: ' + text); } catch {}
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = text;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), err ? 7000 : 3500);
}

// ---------------------------------------------------------------- settings
async function fillDevices() {
  const devs = await navigator.mediaDevices.enumerateDevices();
  const fill = (sel, kind, cur) => {
    sel.innerHTML = '';
    const list = devs.filter((d) => d.kind === kind && d.deviceId !== 'default' && d.deviceId !== 'communications' && !/^Choopa-Share/.test(d.label));
    sel.add(new Option('System default', 'default'));
    for (const d of list) sel.add(new Option(d.label || kind, d.deviceId));
    sel.value = [...sel.options].some((o) => o.value === cur) ? cur : 'default';
  };
  fill($('#set-mic'), 'audioinput', S.settings.micId);
  fill($('#set-out'), 'audiooutput', S.settings.outId);
}

// ---------------------------------------------------------------- addresses
// "host", "host:port", "[ipv6]:port" or a ws:// URL → ws://host:port
// What people type as a server address: an IPv4/IPv6 address or a host name,
// optionally with :port. A bare name like "choopa" means choopa.duckdns.org.
// Returns the tidied address, or null if it isn't one.
function cleanAddress(a) {
  a = String(a || '').trim().toLowerCase().replace(/^(wss?|https?):\/\//, '').replace(/\/.*$/, '');
  if (!a) return null;
  let host = a, port = '';
  const m6 = a.match(/^\[([0-9a-f:.]+)\](?::(\d+))?$/);
  if (m6) { host = m6[1]; port = m6[2] || ''; }
  else if (/^[0-9a-f:]+$/.test(a) && (a.match(/:/g) || []).length >= 2) host = a; // bare IPv6
  else { const m = a.match(/^([^:]+)(?::(\d+))?$/); if (!m) return null; host = m[1]; port = m[2] || ''; }
  if (port && !(+port >= 1 && +port <= 65535)) return null;
  const label = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';
  const ipv4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  let out;
  if (host.includes(':')) { if (!/^[0-9a-f:.]+$/.test(host) || (host.match(/::/g) || []).length > 1) return null; out = `[${host}]`; }
  else if (ipv4.test(host)) out = host;
  else if (/^\d+(\.\d+)*$/.test(host)) return null; // looks like a broken IP
  else if (new RegExp(`^${label}$`).test(host)) out = host === 'localhost' ? host : `${host}.duckdns.org`;
  else if (new RegExp(`^(${label}\\.)+[a-z]{2,63}$`).test(host)) out = host;
  else return null;
  return port ? `${out}:${port}` : out;
}

function parseAddress(a, defPort = DEFAULT_PORT) {
  a = String(a || '').trim().replace(/^wss?:\/\//, '').replace(/\/.*$/, '');
  if (!a) return null;
  let host = a, port = defPort;
  const m6 = a.match(/^\[(.+)\](?::(\d+))?$/);
  if (m6) { host = `[${m6[1]}]`; if (m6[2]) port = +m6[2]; }
  else if ((a.match(/:/g) || []).length === 1) { const [h, p] = a.split(':'); host = h; port = +p || defPort; }
  return `ws://${host}:${port}`;
}

// ---------------------------------------------------------------- wiring (call pane, settings, shortcuts)
function api() { return window.choopa; }

function wireCall() {
  S.screenQuality = store.get('quality', '1080p30');
  S.shareKind = store.get('shareKind', 'video');
  S.avatar = validAvatar(store.get('avatar', null));
  for (const b of $$('.avatar-pick, .avatar-pick-btn')) b.onclick = pickAvatar;
  for (const b of $$('.avatar-remove')) b.onclick = () => setMyAvatar(null);

  // controls
  $('#btn-mic').onclick = () => setMuted(!S.muted);
  $('#btn-deafen').onclick = () => setDeafened(!S.deafened);
  $('#btn-share').onclick = openPicker;
  $('#btn-chat').onclick = () => {
    S.chatOpen = !S.chatOpen; if (!S.focusId) store.set('chatOpen', S.chatOpen);
    if (S.chatOpen) { S.unread = 0; setTimeout(() => $('#chat-input').focus(), 0); }
    renderControls();
  };
  $('#chat-close').onclick = () => $('#btn-chat').click();
  $('#nav-pin').onclick = () => { S.navHidden = !S.navHidden; store.set('navHidden', S.navHidden); renderSides(); };
  renderSides();
  for (const ev of ['focus', 'blur']) window.addEventListener(ev, applySelfPreview);
  document.addEventListener('visibilitychange', applySelfPreview);
  $('#btn-settings').onclick = openSettings;
  $('#btn-leave').onclick = () => leaveCall();

  // modals
  $$('.modal').forEach((m) => {
    m.addEventListener('mousedown', (e) => { if (e.target === m && !m.dataset.sticky) m.classList.add('hidden'); });
    $$('[data-close]', m).forEach((b) => (b.onclick = () => m.classList.add('hidden')));
  });
  $('#btn-share-go').onclick = () => {
    if (!pickerSel) return;
    $('#picker').classList.add('hidden');
    startShare(pickerSel);
  };

  // settings: devices and voice
  $('#set-mic').onchange = async (e) => { S.settings.micId = e.target.value; store.set('micId', S.settings.micId); if (S.call) await switchMic(); };
  $('#set-out').onchange = async (e) => { S.settings.outId = e.target.value; store.set('outId', S.settings.outId); await applyCtxSink(); };
  $$('#set-ns .tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.ns === S.settings.ns);
    b.onclick = async () => {
      S.settings.ns = b.dataset.ns; store.set('ns', S.settings.ns);
      $$('#set-ns .tab').forEach((x) => x.classList.toggle('active', x === b));
      if (S.call) await switchMic();
    };
  });
  const floor = $('#set-floor');
  const floorLabel = () => {
    const v = +floor.value;
    $('#floor-val').textContent = v <= -100 ? 'Off' : v + ' dB';
    $('#floor-mark').style.left = (v + 100) + '%';
    $('#floor-mark').classList.toggle('hidden', v <= -100);
  };
  floor.value = S.settings.floor; floorLabel();
  floor.oninput = () => { S.settings.floor = +floor.value; store.set('floor', S.settings.floor); Mic.setFloor(S.settings.floor); floorLabel(); };
  $('#set-agc').checked = S.settings.agc;
  $('#set-agc').onchange = async (e) => { S.settings.agc = e.target.checked; store.set('agc', S.settings.agc); if (S.call) await switchMic(); };
  $('#set-sounds').checked = S.settings.sounds;
  $('#set-sounds').onchange = (e) => { S.settings.sounds = e.target.checked; store.set('sounds', S.settings.sounds); };

  // shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const open = $$('.modal').filter((m) => !m.classList.contains('hidden') && !m.dataset.sticky);
      if (Emoji.isOpen()) Emoji.close();
      else if (open.length) open.forEach((m) => m.classList.add('hidden'));
      else if (!document.fullscreenElement && S.focusId) setFocus(null);
    }
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyM') { e.preventDefault(); setMuted(!S.muted); }
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyD') { e.preventDefault(); setDeafened(!S.deafened); }
  });
}
