// Starting up (src/boot.js): the built-in code, or a newer code update from <userData>/code/.
// Runs tiny stand-in apps in Electron (no windows), so it takes a few seconds.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const asar = require('@electron/asar');

let failed = 0;
const check = (name, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? '  ✓' : '  ✗'} ${name}${d ? `  (${d})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ELECTRON = require('electron'); // path to the binary
const MAJOR = require('electron/package.json').version.split('.')[0];
// A restart goes to APPIMAGE when it's set (it is in a terminal Choopa Chat opened):
// that would start the installed app instead of the stand-in
const CLEAN_ENV = { ...process.env };
for (const k of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD', 'PORTABLE_EXECUTABLE_FILE']) delete CLEAN_ENV[k];

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'choopa-boot-'));
const ud = path.join(root, 'userdata'), codeDir = path.join(ud, 'code'), out = path.join(root, 'out.txt');
// What a stand-in main.js does: say which code ran and as which version, then quit
const mainJs = (label, extra = '') => `const { app } = require('electron');
${extra}
require('fs').appendFileSync(${JSON.stringify(out)}, ${JSON.stringify(label)} + ' ' + global.choopaBoot.version + '\\n');
app.whenReady().then(() => { if (!process.env.NO_START) global.choopaBoot.started(); app.quit(); });`;

// The installed app: version 2.0.0 with the real boot.js
const appDir = path.join(root, 'app');
fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'choopa-boot-test', version: '2.0.0', main: 'start.js' }));
fs.writeFileSync(path.join(appDir, 'start.js'), `require('electron').app.setPath('userData', ${JSON.stringify(ud)}); require('./src/boot.js');`);
fs.copyFileSync(path.join(__dirname, '..', 'src', 'boot.js'), path.join(appDir, 'src', 'boot.js'));
fs.writeFileSync(path.join(appDir, 'src', 'main.js'), mainJs('built-in'));

async function makePack(version, electron, js) {
  const dir = path.join(root, 'pack-' + version);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }));
  fs.writeFileSync(path.join(dir, 'src', 'main.js'), js || mainJs('update'));
  fs.mkdirSync(codeDir, { recursive: true });
  await asar.createPackage(dir, path.join(codeDir, `${version}.asar`));
  fs.writeFileSync(path.join(codeDir, 'current.json'), JSON.stringify({ version, electron }));
}
// Starts the app; returns what ran (a failed code update restarts it, so wait for `lines`)
async function start(env = {}, lines = 1) {
  fs.rmSync(out, { force: true });
  const p = spawn(ELECTRON, ['--ozone-platform=x11', appDir], { env: { ...CLEAN_ENV, CHOOPA_TEST_UPDATES: '1', ...env }, stdio: 'ignore' });
  await new Promise((r) => p.on('exit', r));
  for (let i = 0; i < 100; i++) {
    const t = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim() : '';
    if (t && t.split('\n').length >= lines) return t;
    await sleep(100);
  }
  return '';
}
const has = (f) => fs.existsSync(path.join(codeDir, f));

(async () => {
  console.log('Starting up');
  check('Without a code update, the built-in code runs', (await start()) === 'built-in 2.0.0');
  await makePack('2.1.0', MAJOR);
  check('A newer code update for this Electron runs instead, with its own version', (await start()) === 'update 2.1.0');
  check('…and it keeps being used', (await start()) === 'update 2.1.0' && has('2.1.0.asar') && !has('starting'));

  await makePack('2.2.0', String(Number(MAJOR) + 1));
  check('One made for another Electron isn\'t used', (await start()) === 'built-in 2.0.0');
  check('…and is cleared away', !has('2.2.0.asar') && !has('2.1.0.asar') && !has('current.json'));

  await makePack('1.9.0', MAJOR);
  check('One older than the built-in code isn\'t used', (await start()) === 'built-in 2.0.0' && !has('1.9.0.asar'));

  await makePack('2.3.0', MAJOR, 'throw new Error("broken")');
  const r = await start({}, 1);
  check('One that fails to load falls back to the built-in code', r === 'built-in 2.0.0', r);
  check('…and is remembered as bad', JSON.parse(fs.readFileSync(path.join(codeDir, 'bad.json'), 'utf8')).version === '2.3.0' && !has('2.3.0.asar'));

  await makePack('2.4.0', MAJOR);
  check('One that loads but never finishes starting…', (await start({ NO_START: '1' })) === 'update 2.4.0');
  check('…isn\'t used the next time', (await start()) === 'built-in 2.0.0' && JSON.parse(fs.readFileSync(path.join(codeDir, 'bad.json'), 'utf8')).version === '2.4.0');

  fs.rmSync(root, { recursive: true, force: true });
  console.log(failed ? `\n${failed} FAILED` : '\nall passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('test crashed', e); process.exit(1); });
