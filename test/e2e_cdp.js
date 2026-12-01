const { spawn } = require('child_process');
const crypto = require('crypto'), path = require('path'), fs = require('fs'), http = require('http');
const extPath = path.resolve(process.argv[2]); const startUrl = process.argv[3]; const mode = process.argv[4] || 'merge';
const extId = [...crypto.createHash('sha256').update(extPath).digest('hex').slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  const dl = path.join(__dirname, 'downloads'); fs.rmSync(dl, { recursive: true, force: true }); fs.mkdirSync(dl);
  const prof = path.join(__dirname, 'profile'); fs.rmSync(prof, { recursive: true, force: true }); fs.mkdirSync(path.join(prof, 'Default'), { recursive: true });
  fs.writeFileSync(path.join(prof, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: dl, prompt_for_download: false } }));
  const proc = spawn(process.env.CHROME, ['--no-sandbox', '--no-first-run', '--disable-gpu', `--user-data-dir=${prof}`, '--remote-debugging-port=9334', `--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`, startUrl], { stdio: 'ignore' });
  await sleep(3000);
  const ver = await new Promise((res) => http.get('http://127.0.0.1:9334/json/version', (r) => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(JSON.parse(b))); }));
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
  const send = (method, params = {}, sessionId) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const evalIn = async (targetId, expr) => {
    const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    return r.result && r.result.result ? r.result.result.value : r;
  };
  const targets = async () => (await send('Target.getTargets')).result.targetInfos;
  const { result: { targetId: pop } } = await send('Target.createTarget', { url: `chrome-extension://${extId}/popup.html?tabId=0` });
  await sleep(1500);
  const tabs = await evalIn(pop, `chrome.tabs.query({}).then(t => t.map(x => ({id: x.id, url: x.url})))`);
  const tabId = tabs.find(t => t.url && t.url.startsWith(startUrl.split('?')[0])).id;
  await evalIn(pop, `location.href = 'popup.html?tabId=${tabId}'`);
  await sleep(2500);
  console.log(await evalIn(pop, `(() => { const s = document.querySelector('select'); s.value = '${mode}'; s.dispatchEvent(new Event('change')); const b = [...document.querySelectorAll('button')].find(b => /Download/.test(b.textContent)); b.click(); return b.textContent; })()`));
  let mgr;
  for (let i = 0; i < 20 && !mgr; i++) { await sleep(500); mgr = (await targets()).find(t => t.url.includes('manager.html')); }
  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    const b = await evalIn(mgr.targetId, `document.getElementById('banner').innerText`);
    if (/All done|problems|failed/.test(b)) { console.log('MANAGER:', b); break; }
  }
  await sleep(2000);
  console.log(JSON.stringify(await evalIn(mgr.targetId, `chrome.downloads.search({}).then(a => a.map(d => [d.filename, d.state]))`)));
  proc.kill();
  process.exit(0);
})();
