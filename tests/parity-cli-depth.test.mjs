import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';

const cli = fileURLToPath(new URL('../bin/parity.mjs', import.meta.url));
const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args], { timeout: 45_000 });

test('top-level and command help succeed without running a command', async () => {
  for (const args of [[], ['--help'], ['-h']]) {
    const { stdout } = await run(...args);
    assert.match(stdout, /Full clone/);
  }
  const { stdout, stderr } = await run('depth', '--help');
  assert.match(stdout, /Usage: parity depth/);
  assert.match(stdout, /--step=px/);
  assert.equal(stderr, '');
  for (const unknown of ['not-a-command', 'constructor']) {
    await assert.rejects(run(unknown), e => e.code === 1 && e.stderr.includes('Unknown command: ' + unknown));
  }
});

test('depth reports real scroll or wheel-driven paint, including each changed row', async () => {
  const tall = '<style>body { margin: 0; min-height: 2000px }</style>';
  const locked = `${tall}<style>html { overflow: hidden } canvas { position: fixed }</style>
    <canvas width="24" height="24"></canvas>
    <script>
      const ctx = document.querySelector('canvas').getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 24, 24);
      window.addEventListener('wheel', () => {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 24, 24);
      });
    </script>`;
  const depth = async html => {
    const url = 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
    const { stdout } = await run('depth', url, '--max=2', '--json');
    const events = stdout.trim().split(/\r?\n/).map(JSON.parse);
    const rows = events.filter(e => e.ev === 'row');
    const done = events.find(e => e.ev === 'done');
    assert.equal(done.changes, rows.filter(e => e.clone === 'changed').length);
    return { done, rows };
  };
  const [document, scene] = await Promise.all([depth(tall), depth(locked)]);
  assert.equal(document.done.scrolls, true);
  assert.equal(document.done.unit, 'document px');
  assert.equal(document.done.reach, 2000);
  assert.equal(document.rows[0].clone, 'changed');
  assert.equal(scene.done.scrollLocked, true);
  assert.equal(scene.done.docHeight, 2000);
  assert.equal(scene.done.scrolls, false);
  assert.equal(scene.done.unit, 'wheel px');
  assert.equal(scene.done.reach, 600);
  assert.deepEqual(scene.rows.map(e => e.clone), ['changed', 'same']);
});
