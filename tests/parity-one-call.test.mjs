// `parity clone` end to end on a local site: verdict, exit code, the file only
// the runtime asks for, and a re-check that notices an edit to the clone.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startSite } from './one-call-site/server.mjs';

const cli = fileURLToPath(new URL('../bin/parity.mjs', import.meta.url));
const parity = args => new Promise(done => execFile(process.execPath, [cli, ...args], { timeout: 200_000 },
  (e, stdout, stderr) => done({ code: e?.code ?? 0, stdout, stderr })));

const ready = async t => {
  const { chromium } = await import('playwright');
  if (!existsSync(chromium.executablePath())) return t.skip('local Chromium executable unavailable');
  const dir = await mkdtemp(join(tmpdir(), 'parity one call '));
  const site = await startSite();
  t.after(async () => { site.close(); site.closeAllConnections(); await rm(dir, { recursive: true, force: true }); });
  return { dir, url: 'http://127.0.0.1:' + site.address().port + '/' };
};
const both = { concurrency: true };

test('one call', both, async t => {
  await Promise.all([
    t.test('clones, measures and judges; a second call reuses the source reports', { timeout: 300_000 }, async t => {
      const env = await ready(t); if (!env) return;
      const first = await parity(['clone', env.url, env.dir]);
      assert.equal(first.code, 0, first.stdout + first.stderr);
      assert.match(first.stdout, /✓ parity: \d+ checks equal/);
      assert.ok(first.stdout.length < 900, 'the verdict stays short, was ' + first.stdout.length);
      // Its address is assembled in the page's script; no static search finds it.
      assert.ok(existsSync(join(env.dir, 'clone/data/items.json')), 'runtime-only file must end up in the clone');
      assert.equal(JSON.parse(await readFile(join(env.dir, 'parity.json'), 'utf8')).lateFiles, 1);
      const second = await parity(['clone', env.url, env.dir]);
      assert.equal(second.code, 0, second.stdout + second.stderr);
      assert.match(second.stdout, /source reports from .* reused/);
    }),
    t.test('keeps an edited clone and reports what the edit changed', { timeout: 300_000 }, async t => {
      const env = await ready(t); if (!env) return;
      assert.equal((await parity(['clone-site', env.url, join(env.dir, 'clone'), '--single'])).code, 0);
      const page = join(env.dir, 'clone/index.html');
      await writeFile(page, (await readFile(page, 'utf8')).replace('id="reveal"', 'id="reveal" style="height:2400px"'));
      const { code, stdout, stderr } = await parity(['clone', env.url, env.dir]);
      assert.equal(code, 1, stdout + stderr);
      assert.match(stdout, /checks differ, seen in two runs/);
      assert.match(stdout, /scrollHeight: source \d+ · clone \d+/);
      assert.match(await readFile(page, 'utf8'), /height:2400px/);
    }),
  ]);
});

test('clone refuses unknown options and unreachable sites with one line and exit 2', async () => {
  const [bad, dead] = await Promise.all([parity(['clone', 'http://127.0.0.1:1/', 'x', '--nope']), parity(['clone', 'http://127.0.0.1:1/', join(tmpdir(), 'parity-never')])]);
  assert.equal(bad.code, 2); assert.match(bad.stderr, /Unknown option --nope/);
  assert.equal(dead.code, 2); assert.match(dead.stderr, /^Cannot reach http/);
});
