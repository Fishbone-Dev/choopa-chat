// Choopa Chat main process
const { app, BrowserWindow, ipcMain, desktopCapturer, session, shell, protocol, net, Tray, Menu, nativeImage, clipboard, dialog } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { updateManifest } = require('./proto');
const { startServer } = require('./server');
const linuxAudio = require('./linux-audio');
const duckdns = require('./duckdns');
// Built-in server address. config.local.json (not in git) overrides it, so a
// group can build its own copy with its own address.
// boot.js picks the code to run (built in, or a code update the host sent out)
const BOOT = global.choopaBoot || { version: app.getVersion(), builtIn: app.getVersion(), electron: process.versions.electron.split('.')[0], source: null, codeDir: path.join(app.getPath('userData'), 'code'), bad: null, note: '', started() {} };
const VERSION = BOOT.version;
const CONFIG = { ...require('./config.json'), ...(() => { try { return require('./config.local.json'); } catch { return {}; } })() };

// Wayland screen capture via PipeWire portal
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
}

// Calls: a line that loses packets without being full (Wi-Fi, a faulty link at the
// provider) shouldn't make the stream back off to a trickle, so the loss-based
// slowdown only starts at 40% loss. The delay-based one, which catches a line that
// is really full, stays as it is.
// Sound is decoded in stereo: a share's sound is sent in stereo (app.js
// withShareAudio), and WebRTC would otherwise fold it down to mono on arrival.
app.commandLine.appendSwitch('force-fieldtrials',
  'WebRTC-Bwe-LossBasedBweV2/Enabled:false/WebRTC-BweLossExperiment/Enabled-0.4,0.6,0/WebRTC-Audio-OpusDecodeStereoByDefault/Enabled/');

// Serve the UI from app://choopa/ so fetch() and AudioWorklets work (they don't on file://)
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);
const RENDERER_DIR = path.join(__dirname, 'renderer');
const ICON = path.join(__dirname, 'icon.png');

let win = null;
let tray = null;
const TEST = !!process.env.CHOOPA_TEST; // set by tests/harness.js

// ---------- log file ----------
// <userData>/logs/choopa.log (about 1 MB, then it moves to choopa.old.log). People can send it to
// the host from Settings. Never put message text, keys or tokens in it.
const LOG_DIR = path.join(app.getPath('userData'), 'logs');
const LOG_FILE = path.join(LOG_DIR, 'choopa.log');
const LOG_OLD = path.join(LOG_DIR, 'choopa.old.log');
function fmtLog(x) {
  if (x instanceof Error) return x.stack || x.message;
  if (typeof x === 'string') return x;
  try { return JSON.stringify(x); } catch { return String(x); }
}
let logWrites = 0;
function writeLog(level, text) {
  try {
    if (logWrites++ % 50 === 0) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
      try { if (fs.statSync(LOG_FILE).size > 1024 * 1024) fs.renameSync(LOG_FILE, LOG_OLD); } catch {}
    }
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${level.padEnd(5)} ${String(text).slice(0, 4000)}\n`);
  } catch {}
}
for (const level of ['log', 'warn', 'error']) {
  const orig = console[level].bind(console);
  console[level] = (...a) => { orig(...a); writeLog(level === 'log' ? 'info' : level, a.map(fmtLog).join(' ')); };
}
writeLog('info', `--- Choopa Chat ${VERSION} starting (${process.platform} ${os.release()}, Electron ${process.versions.electron}${VERSION !== BOOT.builtIn ? `, code update over ${BOOT.builtIn}` : ''})`);
if (BOOT.note) writeLog('warn', BOOT.note);
app.on('render-process-gone', (_e, _wc, d) => writeLog('error', `window process gone: ${d.reason} (${d.exitCode})`));
app.on('child-process-gone', (_e, d) => writeLog('error', `${d.type} process gone: ${d.reason} (${d.exitCode})`));
let server = null;
let quitting = false;
let sessionEnding = false;
let prefs = { closeToTray: true };
let pendingShare = null; // { sourceId, audio, all }
let shareAudioMode = null; // how the last share's sound was captured: 'app:<name>', 'all' or 'all+call'
// Windows 10 22H2 (build 19045) and later can capture the sound of one app, or all
// sound without this app's own (so people in the call don't hear themselves in a
// share). Chromium calls these devices "applicationLoopback:<process id>" and
// "loopbackWithoutChrome"; Electron passes them on but doesn't document them.
const WIN_PROCESS_LOOPBACK = process.platform === 'win32' && Number(os.release().split('.').pop()) >= 19045;
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Windows: which program each window in the share dialog belongs to, so sharing a
// window shares only that program's sound (and its child processes': a browser
// plays sound from one of those). Electron doesn't say, so a hidden PowerShell asks
// Windows while the dialog is open. Store apps draw inside a frame window owned by
// ApplicationFrameHost; the app itself owns the CoreWindow inside it.
let windowApps = Promise.resolve(new Map()); // window handle -> { pid, name }
function lookupWindowApps(ids) {
  const hwnds = ids.map((id) => /^window:(-?\d+):/.exec(id)).filter(Boolean).map((m) => m[1]);
  if (!WIN_PROCESS_LOOPBACK || !hwnds.length) return Promise.resolve(new Map());
  const script = `Add-Type -Namespace Choopa -Name Win -MemberDefinition '
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, IntPtr title);'
foreach ($h in @(${hwnds.join(',')})) {
  $w = [IntPtr]$h
  $c = [Choopa.Win]::FindWindowEx($w, [IntPtr]::Zero, 'Windows.UI.Core.CoreWindow', [IntPtr]::Zero)
  if ($c -ne [IntPtr]::Zero) { $w = $c }
  $p = [uint32]0
  [void][Choopa.Win]::GetWindowThreadProcessId($w, [ref]$p)
  $n = ''; try { $n = (Get-Process -Id $p -ErrorAction Stop).ProcessName } catch {}
  "$h $p $n"
}`;
  return new Promise((resolve) => {
    const map = new Map();
    let out = '', ps;
    try {
      ps = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) { console.warn('window lookup failed', e.message); return resolve(map); }
    const timer = setTimeout(() => { try { ps.kill(); } catch {} }, 15000);
    ps.stdout.on('data', (d) => { out += d; });
    ps.on('error', (e) => { console.warn('window lookup failed', e.message); clearTimeout(timer); resolve(map); });
    ps.on('close', () => {
      clearTimeout(timer);
      for (const line of out.split(/\r?\n/)) {
        const m = /^(-?\d+) (\d+) ?(.*)$/.exec(line.trim());
        if (m && Number(m[2]) > 0) map.set(m[1], { pid: Number(m[2]), name: m[3] || `process ${m[2]}` });
      }
      resolve(map);
    });
  });
}
// The program behind a window source, or null (then all sound but the call is shared)
async function windowApp(sourceId) {
  const hwnd = (/^window:(-?\d+):/.exec(sourceId) || [])[1];
  if (!hwnd) return null;
  let map = await Promise.race([windowApps, new Promise((r) => setTimeout(() => r(null), 15000))]);
  if (map && !map.has(hwnd)) map = await lookupWindowApps([sourceId]); // not in the list the dialog showed
  const a = map && map.get(hwnd);
  // Not this app's own window (that would share the call back into the call), nor
  // a Store app's bare frame (its CoreWindow wasn't found)
  return a && a.pid !== process.pid && a.name !== 'ApplicationFrameHost' ? a : null;
}
const startHidden = process.argv.includes('--hidden');

// One copy at a time: opening it again just shows the running one
if (!app.requestSingleInstanceLock()) { BOOT.started(); app.exit(0); }
app.on('second-instance', () => showWindow());

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 760,
    minWidth: 820,
    minHeight: 520,
    show: !startHidden,
    backgroundColor: '#0a0a0a',
    autoHideMenuBar: true,
    title: 'Choopa Chat',
    icon: ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  // Warnings and errors from the page go in the log file too
  win.webContents.on('console-message', (e) => {
    if (e.level === 'warning' || e.level === 'error') writeLog(e.level === 'warning' ? 'warn' : 'error', `page: ${e.message} (${String(e.sourceId || '').split('/').pop()}:${e.lineNumber})`);
  });
  win.setMenu(null);
  win.loadURL('app://choopa/index.html');
  win.webContents.once('did-finish-load', () => BOOT.started());

  // Closing the window keeps the app running in the tray, so friends can still call
  // Windows is shutting down: no time to run an installer (see before-quit)
  win.on('query-session-end', () => { sessionEnding = true; });
  win.on('close', (e) => {
    if (!quitting && prefs.closeToTray && tray) { e.preventDefault(); win.hide(); }
  });
  win.on('focus', () => win.flashFrame(false));
}

// Every window only ever shows the app: external links open in the real browser,
// and a file dropped in the wrong place or a stray link can't replace the page
// (that page would also get the preload API).
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => { if (!url.startsWith('app://choopa/')) e.preventDefault(); });
});

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 32, height: 32 }));
  } catch (e) { console.warn('no tray available', e); tray = null; return; }
  tray.setToolTip('Choopa Chat');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Choopa Chat', click: showWindow },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}

// Serves the UI and answers permission / screen-share requests for a session.
// Exported so the tests can give each test window its own session.
function setupSession(ses) {
  ses.protocol.handle('app', (req) => {
    const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '');
    const file = path.normalize(path.join(RENDERER_DIR, rel));
    if (!file.startsWith(RENDERER_DIR + path.sep)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });

  // Allow mic / screen / notification permissions for our own page only
  ses.setPermissionRequestHandler((wc, permission, cb) => {
    cb(['media', 'display-capture', 'notifications', 'fullscreen'].includes(permission));
  });

  // getDisplayMedia() in the renderer lands here; we answer with the source
  // the user picked in our own picker.
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const choice = pendingShare;
      pendingShare = null;
      let source = choice && sources.find((s) => s.id === choice.sourceId);
      if (!source) source = sources[0]; // Wayland portal: single source chosen by the system dialog
      if (!source) return callback({});
      const result = { video: source };
      // Windows: a window shares its program's sound, a screen all sound but the call.
      // On Linux we use our own PipeWire routing instead (see linux-audio.js).
      shareAudioMode = null;
      if (choice && choice.audio && process.platform === 'win32') {
        const own = !choice.all && WIN_PROCESS_LOOPBACK && await windowApp(source.id);
        result.audio = own ? `applicationLoopback:${own.pid}` : WIN_PROCESS_LOOPBACK ? 'loopbackWithoutChrome' : 'loopback';
        shareAudioMode = own ? `app:${own.name}` : WIN_PROCESS_LOOPBACK ? 'all' : 'all+call';
      }
      callback(result);
    } catch (e) {
      console.error('display media handler failed', e);
      callback({});
    }
  });
}

app.whenReady().then(() => {
  setupSession(session.defaultSession);
  linuxAudio.cleanupStale();
  createWindow();
  if (!TEST) createTray(); // tests run in the background and shouldn't show up in the real tray
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  quitting = true;
  // A downloaded update nobody restarted for. Not while Windows shuts down: a
  // half-run installer would break the install; it's offered again next time.
  if (!sessionEnding) applyUpdate(false);
  linuxAudio.teardown();
  duckdns.stop();
  if (server) server.close();
});

// ---------- start with the computer ----------
const AUTOSTART_FILE = path.join(os.homedir(), '.config', 'autostart', 'choopa-chat.desktop');
function setAutostart(on) {
  if (process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] });
    return { ok: true };
  }
  if (process.platform !== 'linux') return { ok: false, error: 'Not supported here.' };
  try {
    if (!on) { fs.rmSync(AUTOSTART_FILE, { force: true }); return { ok: true }; }
    const exe = process.env.APPIMAGE || (app.isPackaged ? process.execPath : null);
    if (!exe) return { ok: false, error: 'Only works in the installed app, not when run from source.' };
    fs.mkdirSync(path.dirname(AUTOSTART_FILE), { recursive: true });
    fs.writeFileSync(AUTOSTART_FILE, `[Desktop Entry]\nType=Application\nName=Choopa Chat\nExec="${exe}" --hidden\nIcon=choopa-chat\nStartupWMClass=choopa-chat\nX-GNOME-Autostart-enabled=true\n`);
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
}
function autostartOn() {
  if (process.platform === 'win32') return app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
  return fs.existsSync(AUTOSTART_FILE);
}

// ---------- IPC ----------

ipcMain.handle('platform', () => ({
  platform: process.platform,
  version: VERSION,
  os: `${process.platform} ${os.release()}`,
  wayland: process.platform === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY),
}));
ipcMain.handle('config', () => ({ ...CONFIG, autostart: autostartOn() }));

// The host's app runs the server; its own window connects to it like everyone else.
ipcMain.handle('host:start', async (_e, { port, ownerPub, duckdns: dd }) => {
  if (server && server.port === port) server.setOwner(ownerPub);
  else {
    if (server) { server.close(); server = null; }
    server = await startServer({ port, dir: path.join(app.getPath('userData'), 'server'), ownerPub, log: (t) => writeLog('info', 'server: ' + t) });
    writeLog('info', `server: started on port ${server.port}`);
  }
  duckdns.start({ ...(dd || {}), log: (t) => writeLog('info', t) });
  return { port: server.port };
});
ipcMain.handle('host:stop', () => {
  duckdns.stop();
  if (server) { server.close(); writeLog('info', 'server: stopped'); }
  server = null;
});
ipcMain.handle('host:status', () => ({ updates: server ? server.updates() : {}, ownCode: BOOT.source ? VERSION : null, running: !!server, port: server && server.port, duckdns: duckdns.status(), addresses: localAddresses() }));

// ---------- app updates ----------
// Host: pick a freshly built installer and offer it to everyone.
ipcMain.handle('update:publish', async () => {
  if (!server) return { ok: false, error: 'The server isn\'t running.' };
  const r = await dialog.showOpenDialog(win, {
    title: 'Pick the new version to send out',
    defaultPath: app.isPackaged ? app.getPath('home') : path.join(__dirname, '..', 'dist'),
    filters: [{ name: 'Choopa Chat installer', extensions: ['exe', 'AppImage'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  try { return { ok: true, u: await server.publishUpdate(r.filePaths[0]) }; }
  catch (e) { return { ok: false, error: e.message }; }
});

// Host: send out the code this app is running now (a small update; see canCodeUpdate)
ipcMain.handle('update:publish-code', async () => {
  if (!server) return { ok: false, error: 'The server isn\'t running.' };
  if (!BOOT.source) return { ok: false, error: 'Only the installed app can send out its own version.' };
  const tmp = path.join(app.getPath('temp'), `ChoopaChat-${VERSION}-${process.pid}.pack`);
  try {
    require('original-fs').copyFileSync(BOOT.source, tmp);
    return { ok: true, u: await server.publishCode(tmp, VERSION, BOOT.electron) };
  } catch (e) { return { ok: false, error: e.message }; }
  finally { fs.rmSync(tmp, { force: true }); }
});

// Everyone: download (chunks come from the page, which holds the connection),
// check the hash and the server's signature. The person restarts into it when it
// suits them; if they never do, it's put in place when the app quits.
// The installed app, not the portable exe or a run from source, can update itself.
function canSelfUpdate() {
  if (process.env.CHOOPA_TEST_UPDATES) return true;
  if (process.platform === 'win32') return app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE;
  if (process.platform === 'linux') return !!process.env.APPIMAGE;
  return false;
}
// A code update replaces only the app's own code (about 1 MB, not the 120 MB installer).
// boot.js loads it on the next start; it needs the same Electron, so the host still sends
// a full installer when Electron changes. Works in the portable exe too.
function canCodeUpdate() {
  return process.env.CHOOPA_TEST_UPDATES ? true : !!global.choopaBoot && app.isPackaged;
}
let upd = null; // { u, file, fd, hash, next, ready }
function dropUpdate() {
  if (!upd) return;
  try { if (upd.fd !== null) fs.closeSync(upd.fd); } catch {}
  if (!upd.ready) fs.rmSync(upd.file, { force: true });
  upd = null;
}
// A newer version came out before this one was installed
ipcMain.handle('update:drop', () => {
  if (!upd) return;
  const { file } = upd;
  dropUpdate();
  fs.rmSync(file, { force: true });
});
const PENDING_UPDATE = path.join(app.getPath('userData'), 'pending-update.json');
// An update installed last time that didn't change the version
function updateDidntTake() {
  try {
    const p = JSON.parse(fs.readFileSync(PENDING_UPDATE, 'utf8'));
    fs.rmSync(PENDING_UPDATE, { force: true });
    return p.from === VERSION ? p.to : null;
  } catch { return null; }
}
ipcMain.handle('update:info', () => ({ version: VERSION, platform: process.platform, electron: BOOT.electron, can: canSelfUpdate(), canCode: canCodeUpdate(), bad: BOOT.bad, failed: updateDidntTake() }));
ipcMain.handle('update:begin', (_e, u) => {
  dropUpdate();
  const code = u && u.platform === 'code';
  if (!u || (code ? !canCodeUpdate() || String(u.electron) !== BOOT.electron : u.platform !== process.platform) ||
    !/^\d+\.\d+\.\d+$/.test(u.version) || !/^[0-9a-f]{64}$/.test(u.sha256) || !Number.isSafeInteger(u.size)) throw new Error('bad update');
  const file = path.join(app.getPath('temp'), `ChoopaChat-update-${u.version}${code ? '.pack' : u.platform === 'win32' ? '.exe' : '.AppImage'}`);
  upd = { u, file, fd: fs.openSync(file, 'w'), hash: crypto.createHash('sha256'), next: 0, got: 0, ready: false };
});
ipcMain.handle('update:chunk', (_e, i, data) => {
  if (!upd || upd.fd === null || i !== upd.next) throw new Error('out of order');
  const b = Buffer.from(data);
  if (upd.got + b.length > upd.u.size) throw new Error('too big');
  fs.writeSync(upd.fd, b);
  upd.hash.update(b);
  upd.got += b.length;
  upd.next++;
});
ipcMain.handle('update:finish', (_e, serverPub) => {
  if (!upd || upd.fd === null) return { ok: false, error: 'No update in progress.' };
  fs.closeSync(upd.fd); upd.fd = null;
  const { u } = upd;
  let ok = upd.got === u.size && upd.hash.digest('hex') === u.sha256;
  if (ok) {
    try {
      const pub = Buffer.from(String(serverPub), 'base64');
      const b64u = (b) => b.toString('base64url');
      const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) } });
      ok = pub.length === 65 && crypto.verify('sha256', Buffer.from(updateManifest(u)), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(String(u.sig), 'base64'));
    } catch { ok = false; }
  }
  if (!ok) { dropUpdate(); return { ok: false, error: "The update didn't match what the host signed, so it wasn't installed." }; }
  upd.ready = true;
  return { ok: true, file: upd.file };
});
// Puts the downloaded update in place; with `restart` the new version starts right away
// Puts a code update where boot.js finds it on the next start
function installCode(file, version, electron) {
  const ofs = require('original-fs');
  const dir = BOOT.codeDir;
  ofs.mkdirSync(dir, { recursive: true });
  const asar = path.join(dir, `${version}.asar`);
  ofs.copyFileSync(file, asar + '.tmp');
  ofs.renameSync(asar + '.tmp', asar);
  ofs.writeFileSync(path.join(dir, 'current.json.tmp'), JSON.stringify({ version, electron }));
  ofs.renameSync(path.join(dir, 'current.json.tmp'), path.join(dir, 'current.json'));
  ofs.rmSync(path.join(dir, 'bad.json'), { force: true });
  ofs.rmSync(file, { force: true });
}
function applyUpdate(restart) {
  if (!upd || !upd.ready || process.env.CHOOPA_TEST_UPDATES) return false;
  const code = upd.u.platform === 'code';
  if (!(code ? canCodeUpdate() : canSelfUpdate())) return false;
  const { file, u: upd0 } = upd;
  upd = null;
  try {
    if (code) {
      installCode(file, upd0.version, upd0.electron);
      if (restart) {
        const exe = process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_FILE;
        app.relaunch(exe ? { execPath: exe, args: process.argv.slice(1) } : undefined);
      }
    } else if (process.platform === 'win32') {
      // Silent install over this one, started only once this app has fully closed:
      // a silent installer that still finds it running gives up without a word.
      const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
      const args = ['/S', '--updated', ...(restart ? ['--force-run'] : [])].map(q).join(',');
      const ps = `Wait-Process -Id ${process.pid} -Timeout 60 -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1; Start-Process -FilePath ${q(file)} -ArgumentList ${args}`;
      spawn(POWERSHELL,
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps],
        { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else {
      const target = process.env.APPIMAGE;
      fs.copyFileSync(file, target + '.new');
      fs.chmodSync(target + '.new', 0o755);
      fs.renameSync(target + '.new', target);
      fs.rmSync(file, { force: true });
      if (restart) app.relaunch({ execPath: target, args: process.argv.slice(1) });
    }
  } catch (e) { console.error('update failed', e); return false; }
  // Checked on the next start, to tell the person if it didn't take
  try { fs.writeFileSync(PENDING_UPDATE, JSON.stringify({ from: VERSION, to: upd0.version })); } catch {}
  return true;
}
ipcMain.handle('update:install', () => {
  if (!applyUpdate(true)) return false;
  quitting = true;
  setTimeout(() => app.quit(), 300);
  return true;
});

ipcMain.on('log:write', (_e, level, text) => writeLog(['info', 'warn', 'error'].includes(level) ? level : 'info', 'app: ' + String(text).slice(0, 2000)));
// The newest part of the log, to send to the host
ipcMain.handle('log:read', () => {
  const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  return (read(LOG_OLD) + read(LOG_FILE)).slice(-1024 * 1024);
});
// Connection test the host asked for: UDP probes to the host's port (see nettest.js)
ipcMain.handle('net:test', (_e, o) => {
  const ok = o && typeof o.host === 'string' && o.host.length < 256 && Number.isInteger(o.port) && o.port > 0 && o.port < 65536 &&
    /^[0-9a-f]{12}$/.test(o.nonce) && Number.isInteger(o.n) && o.n > 0 && o.n <= 500 && Number.isInteger(o.gap) && o.gap >= 20 && o.gap <= 200;
  if (!ok) throw new Error('bad test');
  return require('./nettest').probe(o);
});
ipcMain.handle('log:open', () => { fs.mkdirSync(LOG_DIR, { recursive: true }); return shell.openPath(LOG_DIR); });

ipcMain.handle('win:show', () => showWindow());
// Something needs the person's attention (a call, a join request, a message)
ipcMain.handle('win:attention', (_e, { show } = {}) => {
  if (!win) return;
  if (show && (!win.isVisible() || win.isMinimized())) win.showInactive();
  if (!win.isFocused()) win.flashFrame(true);
});
ipcMain.handle('win:badge', (_e, n) => {
  n = Math.max(0, n | 0);
  if (!TEST) try { app.setBadgeCount(n); } catch {}
  if (tray) tray.setToolTip(n ? `Choopa Chat: ${n} unread` : 'Choopa Chat');
});
ipcMain.handle('app:prefs', (_e, p) => {
  prefs = { ...prefs, ...p };
  if ('autostart' in p) return setAutostart(p.autostart);
  return { ok: true };
});

ipcMain.handle('sources:list', async () => {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: false,
  });
  if (process.platform === 'win32') windowApps = lookupWindowApps(sources.map((s) => s.id));
  return sources.map((s) => ({
    id: s.id,
    name: s.name,
    thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : null,
    isScreen: s.id.startsWith('screen:'),
  }));
});

ipcMain.handle('share:select', (_e, sel) => {
  pendingShare = sel;
});
ipcMain.handle('share:audio-mode', () => shareAudioMode);

// Right-click menu. The page says what to show; edit actions use Chromium's own
// cut/copy/paste, everything else is either done here or handed back to the page.
const MENU_ROLES = ['cut', 'copy', 'paste', 'selectAll'];
ipcMain.on('menu', (e, { items, x, y } = {}) => {
  if (!Array.isArray(items) || !items.length) return;
  const wc = e.sender;
  const tpl = items.slice(0, 20).map((it) => {
    if (it.sep) return { type: 'separator' };
    const base = { label: String(it.label || ''), enabled: it.enabled !== false };
    if (MENU_ROLES.includes(it.role)) return { ...base, role: it.role };
    return { ...base, click: () => {
      if (typeof it.copyText === 'string') clipboard.writeText(it.copyText);
      else if (it.copyImage) wc.copyImageAt(Math.round(x) || 0, Math.round(y) || 0);
      else wc.send('menu-pick', String(it.id));
    } };
  });
  Menu.buildFromTemplate(tpl).popup({ window: BrowserWindow.fromWebContents(wc) || undefined });
});

ipcMain.handle('linuxAudio:setup', () => linuxAudio.setup());
ipcMain.handle('linuxAudio:activate', (_e, app) => linuxAudio.activate(typeof app === 'string' ? app : null));
ipcMain.handle('linuxAudio:apps', () => linuxAudio.apps());
ipcMain.handle('linuxAudio:teardown', () => linuxAudio.teardown());

function localAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
    }
  }
  return out;
}

module.exports = { setupSession, hostServer: () => server, installCode }; // the last two: for the tests
