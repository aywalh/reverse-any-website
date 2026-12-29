import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const cli = `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [cmd, , out] = process.argv.slice(2);
const argv = process.argv.join(' ');
const report = {
  capture: 'baseline.json', localize: 'index.html', fetch: 'ASSETS.json',
  verify: 'VERIFY.json', interact: 'INTERACTIONS.json', responsive: 'RESPONSIVE.json',
}[cmd];
if (cmd === 'interact' && argv.includes('probe-crash')) process.exit(1);
if (cmd === 'diff') {
  if (argv.includes('diff-crash')) process.exit(1);
  const mismatch = argv.includes('difference');
  process.exitCode = mismatch ? 1 : 0;
  console.log(JSON.stringify({ ev: 'done', cmd, exit: process.exitCode,
    ok: !mismatch, checked: 10, mismatches: mismatch ? 1 : 0 }));
} else {
  if (!(cmd === 'responsive' && argv.includes('missing-report'))) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, report), '{}');
  }
  console.log(JSON.stringify({ ev: 'done', cmd, exit: 0 }));
}
`;

test('UI pipeline distinguishes incomplete probes, difference and real parity', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'parity-pipeline-test-'));
  let server, closed;
  t.after(async () => {
    if (server) { server.kill(); await closed; }
    await rm(root, { force: true, recursive: true });
  });
  await Promise.all(['ui', 'tools', 'bin'].map(dir => mkdir(join(root, dir))));
  await Promise.all([
    copyFile(new URL('../ui/server.mjs', import.meta.url), join(root, 'ui/server.mjs')),
    copyFile(new URL('../tools/mime.mjs', import.meta.url), join(root, 'tools/mime.mjs')),
    writeFile(join(root, 'bin/parity.mjs'), cli),
    // Commands are stubs and never contact a clone or an original site.
    writeFile(join(root, 'tools/serve.mjs'), 'process.exit(0);'),
    writeFile(join(root, 'start.mjs'), `
      import { Server } from 'node:net';
      const listen = Server.prototype.listen;
      Server.prototype.listen = function (...args) {
        this.once('listening', () => console.log('test port ' + this.address().port));
        return listen.apply(this, args);
      };
      await import('./ui/server.mjs');
    `),
  ]);

  server = spawn(process.execPath, [join(root, 'start.mjs'), '0', '--no-window'],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  closed = once(server, 'close');
  const port = await Promise.race([new Promise(resolve => {
    let stdout = '';
    server.stdout.on('data', d => {
      const port = (stdout += d).match(/test port (\d+)\r?\n/)?.[1];
      if (port) resolve(port);
    });
  }), closed.then(([code]) => { throw new Error('Test server exited: ' + code); })]);
  const api = 'http://127.0.0.1:' + port;

  async function run(scenario) {
    const start = await fetch(api + '/api/run', { method: 'POST', signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ url: 'http://127.0.0.1/' + scenario }) });
    assert.equal(start.status, 200);
    await start.text();
    const stream = await fetch(api + '/api/events', { signal: AbortSignal.timeout(8000) });
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    const events = [];
    let buf = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) throw new Error('Event stream ended without a verdict');
        const lines = (buf + decoder.decode(value, { stream: true })).split('\n');
        buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const event = JSON.parse(line.slice(6));
          events.push(event);
          if (event.ev === 'run' && ['error', 'end'].includes(event.status)) return { event, events };
        }
      }
    } finally { await reader.cancel(); }
  }

  for (const [scenario, message] of [['probe-crash', /interact: exit 1/], ['missing-report', /responsive: missing RESPONSIVE.json/]]) {
    await t.test(scenario, async () => {
      const { event, events } = await run(scenario);
      assert.equal(event.status, 'error');
      assert.match(event.err, message);
      assert.ok(!events.some(e => e.ev === 'cmd' && e.name === 'diff'), 'incomplete probes cannot start diff');
    });
  }
  await t.test('a technical diff exit 1 is not a difference', async () => {
    const { event, events } = await run('diff-crash');
    assert.equal(event.status, 'error');
    assert.match(event.err, /diff: no comparison verdict/);
    assert.ok(!events.some(e => e.ev === 'done' && e.cmd === 'diff'));
  });
  for (const [scenario, exit] of [['difference', 1], ['matching', 0]]) {
    await t.test(scenario, async () => {
      const { event, events } = await run(scenario);
      assert.equal(event.status, 'end');
      assert.equal(event.exit, exit);
      assert.equal(events.find(e => e.ev === 'done' && e.cmd === 'diff')?.ok, exit === 0);
    });
  }
});
