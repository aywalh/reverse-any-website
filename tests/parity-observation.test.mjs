import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const html = `<!doctype html><title>Observe, do not mutate</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
 #menu-button { display:none; }
 @media (max-width:620px) { #primary { display:none; } #menu-button { display:block; } }
 #motion-rules {
   transition-property:opacity,color,transform,background-color;
   transition-duration:80ms,140ms;
   transition-timing-function:linear,ease-in,steps(4,jump-none);
   animation-name:first,second,third;
   animation-duration:380ms,920ms;
   animation-timing-function:steps(2,end),cubic-bezier(.2,.6,.3,1);
 }
 #no-animation { animation-duration:1234ms; }
 @keyframes first { to { opacity:0.8; } }
 @keyframes second { to { opacity:0.9; } }
 @keyframes third { to { opacity:1; } }
</style>
<header><nav id="primary"><a href="#main">Main</a></nav>
<button id="menu-button" aria-expanded="false" aria-controls="drawer">Sections</button>
<div id="drawer" hidden><nav><a href="#main">Main</a></nav></div></header>
<main id="main"><canvas id="late-canvas"></canvas><div id="motion-rules">Motion profile</div><div id="no-animation"></div></main>
<script>
 const canvas = document.getElementById('late-canvas');
 const real = canvas.getContext.bind(canvas);
 canvas.getContext = (type, ...args) => {
   if (type !== '2d') console.warn('unexpected canvas context query: ' + type);
   return real(type, ...args);
 };
 window.addEventListener('resize', () => {
   if (innerWidth < 500 && canvas.getContext('2d')) document.title = 'Canvas ready';
 });
</script>`;

test('measurement probes leave canvas context alone and read generic nav and CSS lists', { timeout: 100000 }, async t => {
  const pw = await import('playwright').catch(() => null);
  if (!pw || !existsSync(pw.chromium.executablePath())) return t.skip('local Chromium executable unavailable');
  const tmp = mkdtempSync(join(tmpdir(), 'parity-observation-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const server = createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end(html); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const prefix = 'http://127.0.0.1:' + server.address().port;
  const run = async (name, filename) => {
    const out = join(tmp, name);
    const script = fileURLToPath(new URL(`../tools/${name}.mjs`, import.meta.url));
    await exec(process.execPath, [script, prefix + '/', out, '--json'], { timeout: 85000, encoding: 'utf8' });
    return JSON.parse(readFileSync(join(out, filename), 'utf8'));
  };
  const [capture, responsive, motion] = await Promise.all([
    run('capture', 'baseline.json'), run('responsive', 'RESPONSIVE.json'), run('motion', 'MOTION.json'),
  ]);

  assert.equal(capture.phases.load.probe.canvases[0].ctx, '?');
  assert.equal(capture.phases.mobile.probe.title, 'Canvas ready');
  assert.ok(!capture.console.some(x => x.text.includes('unexpected canvas context query')));
  const desktop = responsive.rows.find(row => row.w === 1440);
  const mobile = responsive.rows.find(row => row.w === 390);
  assert.deepEqual([desktop.desktopNav, desktop.burger], [true, false]);
  assert.deepEqual([mobile.desktopNav, mobile.burger], [false, true]);
  const count = (kind, ms, ease) => motion.entries.find(x =>
    x.kind === kind && x.ms === ms && x.ease.startsWith(ease))?.count;
  assert.equal(count('transition', 80, 'linear'), 1);
  assert.equal(count('transition', 80, 'steps(4'), 1);
  assert.equal(count('transition', 140, 'ease-in'), 1);
  assert.equal(count('transition', 140, 'linear'), 1);
  assert.equal(count('animation', 380, 'steps(2'), 2);
  assert.equal(count('animation', 920, 'cubic-bezier('), 1);
  assert.ok(!motion.entries.some(x => x.ms === 1234));
});
