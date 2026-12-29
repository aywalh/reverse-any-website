import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Script } from 'node:vm';
import { ensureGuard, fetchLocalizedPage, localizeHtml } from '../tools/localize.mjs';
import { startServer } from '../tools/serve.mjs';

const fixture = async t => {
  const root = await mkdtemp(join(tmpdir(), 'parity-serve-localize-'));
  const files = [];
  const dirs = [root];
  t.after(async () => {
    for (const path of files.reverse()) await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    for (const path of dirs.reverse()) await rmdir(path);
  });
  return {
    root,
    async dir(...parts) {
      const path = join(root, ...parts);
      await mkdir(path);
      dirs.push(path);
      return path;
    },
    file(...parts) {
      const path = join(root, ...parts);
      files.push(path);
      return path;
    },
  };
};

const get = (port, path, { method = 'GET', headers } = {}) => new Promise((resolve, reject) => {
  const req = request({ hostname: '127.0.0.1', port, path, method, headers, agent: false }, res => {
    const chunks = [];
    res.on('data', c => chunks.push(c));
    res.on('error', reject);
    res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }));
  });
  req.setTimeout(5000, () => req.destroy(new Error('local fixture timed out')));
  req.on('error', reject);
  req.end();
});

test('serves ordinary files, clean routes, MIME and valid byte ranges on its actual loopback port', async t => {
  const fs = await fixture(t);
  await fs.dir('api');
  const root = await fs.dir('api', 'clone');
  await fs.dir('api', 'clone', 'api');
  await fs.dir('api', 'clone', 'articles');
  await fs.dir('api', 'clone', 'no-representation');
  await fs.dir('api', 'clone', 'no-representation', 'index.html');
  await writeFile(fs.file('api', 'clone', 'plain'), 'plain');
  await writeFile(fs.file('api', 'clone', 'api', 'status'), '{"ok":true}');
  await writeFile(fs.file('api', 'clone', 'articles', 'index.html'), '<h1>Articles</h1>');
  await writeFile(fs.file('api', 'clone', 'Clip Grüße.mp4'), '0123456789');
  const server = await startServer({ root, port: 0 });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const { port, address } = server.address();
  assert.ok(port > 0);
  assert.equal(address, '127.0.0.1');

  assert.equal((await get(port, '/plain')).headers['content-type'], 'application/octet-stream');
  assert.equal((await get(port, '/api/status')).headers['content-type'], 'application/json');
  assert.match((await get(port, '/articles')).headers['content-type'], /^text\/html\b/);
  assert.equal((await get(port, '/articles/')).text, '<h1>Articles</h1>');
  assert.equal((await get(port, '/no-representation/')).code, 404);

  const clip = '/' + encodeURIComponent('Clip Grüße.mp4');
  for (const [range, expected, contentRange] of [
    ['bytes=2-4', '234', 'bytes 2-4/10'],
    ['bytes=7-', '789', 'bytes 7-9/10'],
    ['bytes=-2', '89', 'bytes 8-9/10'],
  ]) {
    const response = await get(port, clip, { headers: { Range: range } });
    assert.equal(response.code, 206);
    assert.equal(response.text, expected);
    assert.equal(response.headers['content-range'], contentRange);
    assert.equal(response.headers['content-length'], String(expected.length));
    assert.equal(response.headers['content-type'], 'video/mp4');
  }

  const outsideRange = await get(port, clip, { headers: { Range: 'bytes=11-' } });
  assert.equal(outsideRange.code, 416);
  assert.equal(outsideRange.headers['content-range'], 'bytes */10');
  const head = await get(port, clip, { method: 'HEAD', headers: { Range: 'bytes=2-4' } });
  assert.equal(head.code, 200);
  assert.equal(head.headers['content-length'], '10');
  assert.equal(head.headers['content-range'], undefined);
  assert.equal(head.text, '');
  assert.equal((await get(port, clip)).text, '0123456789');
});

const upstream = 'https://fixture.example.invalid/nested/';
const local = html => localizeHtml(html, { url: upstream });

test('tracks only matching external hosts and never swallows neighboring application scripts', () => {
  const html = [
    '<!doctype html><html><head>',
    '<script>window.before = 1;</script>',
    '<script>function gtag(){dataLayer.push(arguments);} gtag("config","G-TEST");</script>',
    '<script>gtag("config","G-TEST");window.keep = 1;</script>',
    '<script src="https://www.googletagmanager.com/gtag.js"></script>',
    '<script src="/app.js?label=googletagmanager.com"></script>',
    '<script>window.after = 1;</script>',
    '</head></html>',
  ].join('');
  const out = local(html);
  assert.deepEqual(out.stripped, ['inline GTM/GA (1)', 'googletagmanager.com (1)']);
  assert.match(out.html, /window\.before = 1/);
  assert.match(out.html, /window\.keep = 1/);
  assert.match(out.html, /window\.after = 1/);
  assert.match(out.html, /src="\/app\.js\?label=googletagmanager\.com"/);
  assert.doesNotMatch(out.html, /src="https:\/\/www\.googletagmanager\.com/);
  assert.deepEqual(localizeHtml(html, { url: upstream, keepAnalytics: true }).stripped, []);
});

test('inserts one guard before scripts and base without mistaking mentions or comments for installation', () => {
  const input = '<!doctype html><html><head><title>parity-guard.js</title><!-- <script>example</script> -->'
    + '<base href="/"><script src="/app.js"></script></head></html>';
  const out = local(input).html;
  assert.match(out, /^<!doctype html>/i);
  const guard = '<script src="/parity-guard.js"></script>';
  assert.ok(out.indexOf(guard) > out.indexOf('</title>'));
  assert.ok(out.indexOf(guard) < out.indexOf('<base'));
  assert.equal(out.split(guard).length, 2);
  assert.equal(local(out).html, out);
});

test('uses the effective response URL and preserves bare home, query and fragment links', async () => {
  let calls = 0;
  const result = await fetchLocalizedPage('https://before.example.invalid/', {
    fetchPage: async (url, options) => {
      calls++;
      assert.equal(url, 'https://before.example.invalid/');
      assert.match(options.headers['user-agent'], /Mozilla/);
      return { ok: true, url: upstream, text: async () => [
        '<a href="https://fixture.example.invalid">home</a>',
        '<a href="https://FIXTURE.example.invalid?q=x#y">search</a>',
        '<a href="//fixture.example.invalid/items">items</a>',
        '<a href="https://other.example.invalid">other</a>',
      ].join('') };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.url, upstream);
  assert.match(result.html, /href="\/">home/);
  assert.match(result.html, /href="\/\?q=x#y">search/);
  assert.match(result.html, /href="\/items">items/);
  assert.match(result.html, /href="https:\/\/other\.example\.invalid">other/);
  await assert.rejects(fetchLocalizedPage(upstream, {
    fetchPage: async () => ({ ok: false, status: 503 }),
  }), { status: 503 });
});

test('writes a valid owned guard, updates allowlist, never replaces an unrelated file', async t => {
  const fs = await fixture(t);
  const expected = fs.file('parity-guard.js');
  assert.equal(ensureGuard(fs.root, { allow: ['EXAMPLE.INVALID'] }), expected);
  const first = await readFile(expected, 'utf8');
  assert.match(first, /ALLOW = \["example\.invalid"\];/);
  assert.doesNotThrow(() => new Script(first));
  ensureGuard(fs.root, { allow: ['second.example.invalid'] });
  assert.match(await readFile(expected, 'utf8'), /ALLOW = \["second\.example\.invalid"\];/);
  await writeFile(expected, '// Different project mentions parity guard.\n');
  assert.throws(() => ensureGuard(fs.root), /left untouched/);
  assert.equal(await readFile(expected, 'utf8'), '// Different project mentions parity guard.\n');
});

test('localize CLI still writes the fixture and emits NDJSON in --json mode', async t => {
  const fs = await fixture(t);
  const source = await fs.dir('source');
  const result = await fs.dir('result');
  fs.file('result', 'parity-guard.js');
  const localized = fs.file('result', 'index.html');
  await writeFile(fs.file('source', 'index.html'), '<!doctype html><h1>Loopback fixture</h1>');
  const server = await startServer({ root: source, port: 0 });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const script = fileURLToPath(new URL('../tools/localize.mjs', import.meta.url));
  const target = 'http://127.0.0.1:' + server.address().port + '/';
  const { stdout } = await promisify(execFile)(process.execPath, [script, target, result, '--json'], { timeout: 10000 });
  const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(events[0].ev, 'phase');
  assert.equal(events.at(-1).ev, 'done');
  assert.equal(events.at(-1).exit, 0);
  assert.match(await readFile(localized, 'utf8'), /<script src="\/parity-guard\.js"><\/script>/);
});
