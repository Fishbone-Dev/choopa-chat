// First run: a new person has to give a server address (or, to host, this PC's
// public address) before the app starts; typos are caught.
const H = require('./harness');
H.setup({ fakeAudioFile: H.SPEECH });
const { check, run, sleep } = H;

H.app.whenReady().then(async () => {
  const p = H.nextPort();
  const host = await H.mainWindow();
  await H.boot(host, 'Sam', p, { host: true });
  const w = await H.newWindow();
  await H.waitFor(w, `document.querySelector('#setup').classList.contains('active')`);
  check('A new install opens the setup screen', await run(w, `document.querySelector('#setup').classList.contains('active')`));
  // As a build without a built-in address
  await run(w, `S.config.server = ''; document.querySelector('#setup-server').value = ''; document.querySelector('#setup-public').value = ''; true`);
  const go = async (fields) => {
    await run(w, `${Object.entries(fields).map(([k, v]) => `document.querySelector('#${k}').value = ${JSON.stringify(v)};`).join('')} finishSetup(); true`);
    await sleep(200);
    return run(w, `document.querySelector('#setup').classList.contains('active') ? document.querySelector('#setup-error').textContent : 'started'`);
  };

  console.log('Joining');
  check('Joining needs an address', (await go({ 'setup-name': 'Alex', 'setup-server': '' })).includes("host's address"));
  check('A typo is caught', (await go({ 'setup-server': 'bad address!' })).includes("doesn't look like"));
  check('…and so is a broken IP', (await go({ 'setup-server': '256.1.1' })).includes("doesn't look like"));
  await run(w, `document.querySelector('#setup-server').value = 'choopa'; true`);
  check('A bare DuckDNS name is accepted as name.duckdns.org', await run(w, `cleanAddress(document.querySelector('#setup-server').value) === 'choopa.duckdns.org'`));
  check('A good address starts the app', (await go({ 'setup-server': `127.0.0.1:${p}` })) === 'started');
  check('…and is saved', await run(w, `store.get('server') === '127.0.0.1:${p}' && store.get('hosting') === false`));
  check('It connects and waits to be let in', await H.waitFor(w, `Net.status === 'pending'`));

  console.log('Hosting');
  const h2 = await H.newWindow();
  await H.waitFor(h2, `document.querySelector('#setup').classList.contains('active')`);
  await run(h2, `S.config.server = ''; document.querySelector('#setup-public').value = ''; document.querySelector('#setup-mode [data-mode=host]').click(); true`);
  check('Host mode asks for the public address instead', await run(h2, `document.querySelector('#setup-join').classList.contains('hidden') && !document.querySelector('#setup-hosting').classList.contains('hidden')`));
  await run(h2, `document.querySelector('#setup-name').value = 'Jo'; finishSetup(); true`);
  check('Hosting needs a public address', (await run(h2, `document.querySelector('#setup-error').textContent`)).includes('public address'));
  // (not started: a second host on this machine isn't needed for the check)
  await run(h2, `start = () => {}; document.querySelector('#setup-public').value = 'JoHouse'; finishSetup(); true`);
  check('A DuckDNS name is saved as the public address and DuckDNS domain',
    await run(h2, `store.get('hosting') === true && store.get('publicAddr') === 'johouse.duckdns.org' && store.get('ddDomain') === 'johouse.duckdns.org'`));
  check('…and used for STUN', await run(h2, `iceServers()[0].urls.startsWith('stun:johouse.duckdns.org:')`));

  console.log('Built-in address');
  const b = await H.newWindow();
  await H.waitFor(b, `document.querySelector('#setup').classList.contains('active')`);
  await run(b, `S.config = { ...S.config, server: '127.0.0.1', port: ${p} }; document.querySelector('#setup-server').value = ''; showSetup(); true`);
  check('A built-in address is filled in', (await run(b, `document.querySelector('#setup-server').value`)) === `127.0.0.1:${p}`);
  await run(b, `store.set('server', ''); store.set('name', 'Lee'); store.set('hosting', false); S.me.name = 'Lee'; start(); true`);
  await H.approve(host, b, 'Lee');
  check('The built-in address is remembered once it works', await H.waitFor(b, `store.get('server') === '127.0.0.1:${p}'`));

  H.finish();
});
