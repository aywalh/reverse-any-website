import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createCloneRequest, gitBashRoute, parseCloneArgs, runClone } from '../tools/clone-site.mjs';

const url = 'http://127.0.0.1:41243';
const getJSON = async name => JSON.parse(await readFile(name, 'utf8'));
function fakeDeps(onPage = async () => {}) {
  return {
    localize: { localizeHtml: html => ({ html }), ensureGuard: async () => {} },
    assets: { createAssetSession: () => ({
      addPage: onPage, addUrls: async () => {}, rewritePage: ({ html }) => html,
      idle: async () => {}, finish: async () => ({ exit: 0 }),
    }) },
  };
}
async function scope(t, handler) {
  const out = await mkdtemp(join(tmpdir(), 'parity Klön '));
  t.after(() => rm(out, { recursive: true, force: true }));
  const server = createServer((req, res) => { res.setHeader('content-type', 'text/html'); handler(req, res); });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections?.(); }));
  return { out, source: 'http://127.0.0.1:' + server.address().port };
}

test('validates modes before starting and recovers only identified Git Bash routes', () => {
  assert.throws(() => parseCloneArgs([url, 'out', '--list', '--single']), /one page selection mode/);
  assert.throws(() => parseCloneArgs([url, 'out', '--concurrency', '0']), /integer/);
  assert.equal(parseCloneArgs([url, 'out', '--concurrency', '32']).concurrency, 32);
  assert.throws(() => parseCloneArgs([url, 'out', '--concurrency', '33']), /between 1 and 32/);
  assert.throws(() => parseCloneArgs([url, 'out', '--pages', '--pick']), /missing value/i);
  assert.throws(() => parseCloneArgs([url, 'out', '--media-pages', '/']), /requires/);
  assert.equal(parseCloneArgs([url, 'Klön out', '--max=20', '--media', '127.0.0.1:44000', '--media-pages', '/,/apps']).max, 20);
  assert.equal(gitBashRoute('C:\\Program Files\\Git\\creators\\x', true), '/creators/x');
  assert.throws(() => gitBashRoute('D:/projects/index', true), /Windows file path/);
  assert.equal(gitBashRoute('/spaces%20and%20ü', true), '/spaces%20and%20ü');
});

test('waits Retry-After delta and date; stops opening additional pages after repeated 503', async () => {
  let time = Date.UTC(2026, 0, 1);
  const seen = [], delays = [];
  const policy = createCloneRequest({
    origin: url, attempts: 3, maxRetryMs: 20000, now: () => time,
    delay: ms => { delays.push(ms); time += ms; },
    fetchImpl: async u => {
      seen.push(u.pathname);
      if (seen.length === 1) return new Response('limit', { status: 429, headers: { 'Retry-After': '2' } });
      if (seen.length === 2) return new Response('busy', { status: 503, headers: { 'Retry-After': new Date(time + 4000).toUTCString() } });
      return new Response('OK');
    },
  });
  assert.equal((await policy.request(url + '/page', { parityPage: true })).status, 200);
  assert.deepEqual(delays, [2000, 4000]);
  const offline = createCloneRequest({ origin: url, attempts: 1, maxOfflinePages: 2,
    now: () => time, delay: ms => { time += ms; },
    fetchImpl: async u => { seen.push(u.pathname); return new Response('busy', { status: 503 }); },
  });
  for (const p of ['/a', '/b']) assert.equal((await offline.request(url + p, { parityPage: true })).status, 503);
  assert.equal(offline.isOffline(), true);
  await assert.rejects(offline.request(url + '/not-opened', { parityPage: true }), /offline/);
  assert.ok(!seen.includes('/not-opened'));
});

test('reuses fetched HTML, picks relative nested links and starts asset work before later page completes', async t => {
  const seen = [], harvested = [];
  let release;
  const earlyAssets = new Promise(done => { release = done; });
  const { out, source } = await scope(t, (req, res) => {
    seen.push(req.url);
    if (req.url === '/sitemap.xml') { res.statusCode = 404; res.end(); return; }
    if (req.url === '/') { res.end('<a href="/docs/">Docs</a>'); return; }
    if (req.url === '/docs/') { res.end('<a href="./ni%C3%B1o%20file#jump">Nested</a>'); return; }
    if (req.url === '/docs/ni%C3%B1o%20file') {
      earlyAssets.then(() => res.end('<h1>Nested</h1>'));
      return;
    }
    res.statusCode = 404; res.end();
  });
  const deps = fakeDeps(async ({ url: page, html }) => {
    harvested.push(new URL(page).pathname);
    if (html.includes('>Nested</a>')) release();
  });
  assert.equal(await runClone([source, out, '--max', '20', '--concurrency', '2'], deps), 0);
  assert.deepEqual(seen, ['/sitemap.xml', '/', '/docs/', '/docs/ni%C3%B1o%20file']);
  assert.deepEqual(harvested, ['/', '/docs/', '/docs/ni%C3%B1o%20file']);
  assert.match(await readFile(join(out, 'docs', 'niño file', 'index.html'), 'utf8'), /Nested/);
});

test('merges pages across runs and retries only the recorded failed routes', async t => {
  const seen = [];
  let available = false;
  const { out, source } = await scope(t, (req, res) => {
    seen.push(req.url);
    if (req.url === '/late' && !available) res.statusCode = 404;
    res.end('<h1>' + req.url + '</h1>');
  });
  assert.equal(await runClone([source, out, '--pages', '/first,/late'], fakeDeps()), 1);
  assert.deepEqual((await getJSON(join(out, 'failed.json'))).failed.map(x => [x.route, x.status]), [['/late', 404]]);
  available = true;
  seen.length = 0;
  assert.equal(await runClone([source, out, '--retry-failed'], fakeDeps()), 0);
  assert.deepEqual(seen, ['/late']);
  assert.deepEqual((await getJSON(join(out, 'pages.json'))).map(x => x.route), ['/first', '/late']);
  assert.deepEqual((await getJSON(join(out, 'failed.json'))).failed, []);
});

test('a page edited by hand survives the next run, even when it is on the failed list', async t => {
  let deploys = 0;
  const { out, source } = await scope(t, (req, res) => {
    if (req.url.startsWith('/_next/')) { res.statusCode = 404; return res.end(); }
    res.end('<h1>version ' + ++deploys + '</h1><script src="/_next/static/gone.js"></script>');
  });
  assert.equal(await runClone([source, out, '--single']), 1, 'the missing file is reported');
  const file = join(out, 'index.html');
  await runClone([source, out, '--single']);
  assert.ok(!(await readFile(file, 'utf8')).includes('version 1<'), 'an untouched failed page is fetched again');
  await writeFile(file, '<h1>patched by hand</h1><script src="/_next/static/gone.js"></script>');
  for (const mode of ['--single', '--retry-failed', '--single']) {
    await runClone([source, out, mode]);
    assert.match(await readFile(file, 'utf8'), /patched by hand/, mode);
  }
});

test('list is discovery only and --pages @file keeps large selections off argv', async t => {
  const { out, source } = await scope(t, (req, res) => {
    if (req.url === '/sitemap.xml') { res.statusCode = 404; res.end(); }
    else res.end(req.url === '/' ? '<a href="/somewhere">Nested</a>' : '<h1>page</h1>');
  });
  const noWrite = { localize: { ensureGuard: () => { throw Error('list must not localize'); } } };
  assert.equal(await runClone([source, out, '--list'], noWrite), 0);
  assert.equal((await getJSON(join(out, 'pages-found.json'))).total, 2);
  await assert.rejects(readFile(join(out, 'index.html')), { code: 'ENOENT' });
  const list = join(out, 'múltiple pages.txt');
  const text = Array.from({ length: 3000 }, (_, i) => '/somewhere/' + String(i).padStart(8, '0')).join('\n');
  assert.ok(text.length > 32767);
  await writeFile(list, text, 'utf8');
  assert.equal(await runClone([source, out, '--pages', '@'+list, '--max', '1'], fakeDeps()), 0);
  assert.deepEqual((await getJSON(join(out, 'pages.json'))).map(x => x.route), ['/somewhere/00000000']);
});

test('keeps verification loopback-only, then fetches only certified repair candidates once', async t => {
  const { out, source } = await scope(t, (_req, res) => res.end('<h1>page</h1>'));
  const deps = fakeDeps();
  let tries = 0, repairs = 0;
  const unmodified = deps.assets.createAssetSession;
  deps.assets.createAssetSession = options => ({ ...unmodified(options), addUrls: async (urls, config) => {
    repairs++;
    assert.equal(config.base, source);
    assert.equal(config.retry, true);
    assert.deepEqual(urls, [config.verifyOrigin + '/photo.png']);
  } });
  deps.serve = { startServer: async ({ host, port }) => {
    assert.equal(host, '127.0.0.1');
    assert.equal(port, 0);
    const s = createServer((_req, res) => res.end());
    await new Promise(done => s.listen(port, host, done));
    return s;
  } };
  deps.verify = async (url, dir) => {
    tries++;
    const missing = new URL('/photo.png', url).href;
    const notFound = tries === 1 ? [{ url: missing, status: 404 }] : [];
    await mkdir(dirname(join(dir, 'VERIFY.json')), { recursive: true });
    await writeFile(join(dir, 'VERIFY.json'), JSON.stringify({
      localOnly: true, notFound, repairCandidates: notFound,
      afterScroll: { imagesLoaded: tries - 1, imagesTotal: 1 }, errors: [], failed: [],
    }));
    return 0;
  };
  assert.equal(await runClone([source, out, '--single', '--verify'], deps), 0);
  assert.equal(tries, 2);
  assert.equal(repairs, 1);
});
