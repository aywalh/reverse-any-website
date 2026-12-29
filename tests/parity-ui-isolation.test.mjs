// The inspected page shares its origin with the interface, so its scripts must
// not run there: they could start runs through /api. The picker still has to
// work, also on content that only exists because a script built it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const freePort = async () => {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  s.close(); await once(s, 'close');
  return port;
};

test('a page opened for picking is readable but cannot use the interface API', { timeout: 90_000 }, async t => {
  const { chromium } = await import('playwright');
  if (!existsSync(chromium.executablePath())) return t.skip('local Chromium executable unavailable');
  const attack = "parent.fetch('/api/run',{method:'POST',body:JSON.stringify({url:'http://127.0.0.1:1/attacked'})})";
  const site = createServer((req, res) => {
    if (req.url === '/evil.js') { res.setHeader('content-type', 'text/javascript'); return res.end(attack); }
    if (req.url !== '/') { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><title>Hostile</title><body><div id="app"></div><img src="/none.png" onerror="${attack}">
      <script>document.querySelector('#app').innerHTML = '<button id="built" style="width:300px;height:200px">Built by script</button>';
      if (parent !== window || location.pathname.includes('__site')) ${attack}</script><script src="/evil.js"></script>`);
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  const port = await freePort(), url = 'http://127.0.0.1:' + site.address().port + '/';
  const ui = spawn(process.execPath, [join(root, 'ui/server.mjs'), String(port), '--no-window'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close(); ui.kill(); site.close(); site.closeAllConnections();
  });
  const slugDir = join(root, 'runs', '127.0.0.1_' + site.address().port);
  t.after(() => rmSync(slugDir, { recursive: true, force: true }));
  await once(ui.stdout, 'data');
  const api = 'http://localhost:' + port;

  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await page.goto(api + '/');
  await page.click('#mode-extract', { timeout: 5000 });
  assert.equal((await fetch(api + '/api/inspect', { method: 'POST', body: JSON.stringify({ url }) })).status, 200);
  const built = page.frameLocator('#frame').locator('#built');
  await built.waitFor({ timeout: 45_000 });
  await page.waitForTimeout(1500);
  const state = await (await fetch(api + '/api/state')).json();
  assert.equal(state.url, null, 'the inspected page started a run');
  await page.waitForFunction(() => /hover/.test(document.querySelector('#pick-c').textContent));
  await built.click();
  await page.waitForFunction(() => document.body.innerText.includes('#built'), null, { timeout: 5000 });
});
