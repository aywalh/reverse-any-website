import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../tools/verify.mjs', import.meta.url));
const exec = promisify(execFile);
const events = stdout => stdout.trim().split('\n').filter(Boolean).map(JSON.parse);

test('verify invalid scope or duration fails before touching disk or launching Chromium', () => {
  const badArgs = ['https://127.0.0.1:1', 'out', '--local-only'];
  const badFreeze = ['http://127.0.0.1:1', 'out', '--freeze=Infinity'];
  for (const args of [badArgs, badFreeze]) {
    assert.throws(() => execFileSync(process.execPath, [cli, ...args, '--json'], { encoding: 'utf8', stdio: 'pipe' }),
      e => e.status === 2 && events(e.stdout).at(-1).exit === 2);
  }
});

const fixture = async (t, handler, onUpgrade) => {
  const server = createServer(handler);
  server.on('upgrade', (req, socket) => { onUpgrade?.(req); socket.destroy(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return 'http://127.0.0.1:' + server.address().port;
};

test('verify brokers local reads and only marks proven static 404s as repairable', { timeout: 110000 }, async t => {
  const pw = await import('playwright').catch(() => null);
  if (!pw || !existsSync(process.env.PARITY_CHROMIUM_EXECUTABLE || pw.chromium.executablePath()))
    return t.skip('local Chromium executable unavailable');
  const dir = mkdtempSync(join(tmpdir(), 'parity-measure-verify-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scroll-25.png')); // deterministic screenshot write failure
  const unrelated = [];
  const other = await fixture(t, (req, res) => { unrelated.push(req.url); res.end(); },
    req => unrelated.push(req.url));
  const own = [];
  const origin = await fixture(t, (req, res) => {
    own.push(req.method + ' ' + req.url);
    if (req.url === '/') {
      res.setHeader('content-type', 'text/html');
      res.end(`<!doctype html><title>Local fixture</title><main>Allowed fixture
        <canvas width="40" height="40"></canvas>
        <img src="/missing.png"><img src="/redirect.png"><img src="${other}/foreign.png">
        <script>
          const c = document.querySelector('canvas').getContext('2d');
          c.fillStyle = '#000'; c.fillRect(0, 0, 40, 40);
          c.fillStyle = '#00ff00'; c.fillRect(0, 0, 20, 40);
          fetch('/write', { method:'POST', body:'fixture' }).catch(() => {});
          fetch('/dynamic.json').catch(() => {});
          navigator.serviceWorker?.register('/worker.js').catch(() => {});
          new WebSocket(location.origin.replace('http:', 'ws:') + '/socket').onerror = () => {};
        </script></main>`);
    } else if (req.url === '/redirect.png') {
      res.writeHead(302, { location: other + '/after-redirect.png' });
      res.end();
    } else {
      res.writeHead(404).end();
    }
  }, req => own.push('UPGRADE ' + req.url));
  const { stdout } = await exec(process.execPath, [cli, origin + '/', dir, '--local-only', '--shots', '--json'],
    { timeout: 100000, encoding: 'utf8' });
  const report = JSON.parse(readFileSync(join(dir, 'VERIFY.json'), 'utf8'));
  const runEvents = events(stdout);
  assert.equal(runEvents.at(-1).exit, 0);
  assert.equal(report.localOnly, true);
  assert.ok(report.errors.some(e => e.startsWith('shot: 25:')));
  assert.ok(!runEvents.some(e => e.ev === 'shot' && e.mark === '25'));
  assert.ok(runEvents.some(e => e.ev === 'shot' && e.mark === 'desktop-top' && existsSync(e.path)));
  assert.equal(report.initial.title, 'Local fixture');
  assert.ok(report.initial.canvasNonBlank[0] > 8, 'green-only contrast should register');
  assert.deepEqual(report.repairCandidates, [{ url: origin + '/missing.png', status: 404 }]);
  assert.ok(report.notFound.some(f => f.url === origin + '/dynamic.json'), 'dynamic 404 stays in diagnostics');
  assert.ok(own.includes('GET /missing.png'));
  assert.ok(own.includes('GET /redirect.png'));
  assert.ok(own.includes('GET /dynamic.json'));
  assert.ok(!own.some(s => s.includes('/write') || s.includes('/worker.js') || s.includes('/socket')));
  assert.deepEqual(unrelated, []);
});
