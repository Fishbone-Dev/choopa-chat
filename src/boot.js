// Starts the app. Uses the code built into this install, unless the host has sent out
// a newer code update (kept in <userData>/code/) made for this same Electron.
// This file itself only changes with a full install, so it stays small and careful.
const { app } = require('electron');
const path = require('path');
const fs = require('original-fs'); // plain file access: .asar files are opened as archives otherwise

const BUILT_IN = app.getVersion();
const ELECTRON = process.versions.electron.split('.')[0];
const DIR = path.join(app.getPath('userData'), 'code');
const CURRENT = path.join(DIR, 'current.json'); // { version, electron }
const STARTING = path.join(DIR, 'starting');    // there until a code update has started up properly
const BAD = path.join(DIR, 'bad.json');         // { version } that failed to start; not used again

const newer = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function markBad(version) {
  try { fs.writeFileSync(BAD, JSON.stringify({ version })); } catch {}
  fs.rmSync(CURRENT, { force: true });
  fs.rmSync(STARTING, { force: true });
}
function relaunch() {
  const exe = process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_FILE;
  app.relaunch(exe ? { execPath: exe, args: process.argv.slice(1) } : undefined);
  app.exit(0);
}

let note = '';
function pick() {
  if (!app.isPackaged && !process.env.CHOOPA_TEST_UPDATES) return null; // running from source
  const c = readJson(CURRENT);
  if (!c) return null;
  const file = path.join(DIR, `${c.version}.asar`);
  if (!/^\d+\.\d+\.\d+$/.test(c.version) || !fs.existsSync(file)) { note = 'code update missing'; return null; }
  if (String(c.electron) !== ELECTRON) { note = `code update ${c.version} is for Electron ${c.electron}`; return null; }
  if (!newer(c.version, BUILT_IN)) { note = `built-in ${BUILT_IN} is newer than code update ${c.version}`; return null; }
  if (fs.existsSync(STARTING)) {
    note = `code update ${c.version} didn't start last time; using the built-in ${BUILT_IN}`;
    markBad(c.version);
    return null;
  }
  return { version: c.version, file };
}

let use = null;
try { use = pick(); } catch (e) { note = 'code update check failed: ' + e.message; }
// Old code updates go; the one in use stays (on Windows it's locked while open anyway)
try {
  for (const f of fs.readdirSync(DIR)) {
    if (/\.(asar|pack)$/.test(f) && !(use && f === `${use.version}.asar`)) fs.rmSync(path.join(DIR, f), { force: true });
  }
  if (!use) fs.rmSync(CURRENT, { force: true });
} catch {}

global.choopaBoot = {
  version: use ? use.version : BUILT_IN,
  builtIn: BUILT_IN,
  electron: ELECTRON,
  // The running code as one file, so the host can send it out
  source: use ? use.file : app.isPackaged ? path.join(process.resourcesPath, 'app.asar') : null,
  codeDir: DIR,
  bad: (readJson(BAD) || {}).version || null,
  note,
  // Called once the window has loaded: this code update works
  started() { if (use) fs.rmSync(STARTING, { force: true }); },
};

if (use) {
  try {
    fs.writeFileSync(STARTING, use.version);
    require(path.join(use.file, 'src', 'main.js'));
  } catch (e) {
    console.error(`code update ${use.version} failed to load`, e);
    markBad(use.version);
    relaunch();
  }
} else {
  require('./main.js');
}
