import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { createAssetSession } from '../tools/fetch-assets.mjs';

async function output(t) {
  const dir = await mkdtemp(join(tmpdir(), 'parity-fetch-test-'));
  t.after(() => {
    assert.equal(resolve(dirname(dir)), resolve(tmpdir()));
    assert.ok(basename(dir).startsWith('parity-fetch-test-'));
    return rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function fixture(t, handler) {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url);
    handler(req, res, calls);
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen({ port: 0, host: '127.0.0.1' }, done);
  });
  t.after(() => new Promise(done => {
    server.close(done);
    server.closeAllConnections?.();
  }));
  return { base: 'http://127.0.0.1:' + server.address().port, calls };
}

test('assets start before the next page, resolve tag and CSS bases, and deduplicate common files', async t => {
  const outDir = await output(t);
  const site = await fixture(t, (req, res) => {
    if (req.url === '/release/theme.css') {
      res.setHeader('content-type', 'text/css');
      res.end('body { background: url(glyph.png); }');
    } else res.end(req.url);
  });
  const s = createAssetSession({ origin: site.base, outDir, concurrency: 2 });
  s.addPage({ url: site.base + '/release/', html: '<link href="./theme.css"><img srcset="a.png 1x, b.png 2x"><script src="/_next/static/shared.js"></script>' });
  await s.idle();
  assert.ok(site.calls.includes('/_next/static/shared.js'), 'first page was not held for a batch');
  s.addPage({ url: site.base + '/other/', html: '<script src="/_next/static/shared.js"></script><img src="/picture.png?v=2"><img src="/picture.png?v=3">' });
  const report = await s.finish();
  assert.equal(site.calls.filter(p => p === '/_next/static/shared.js').length, 1);
  assert.deepEqual(report.missingStatic, []);
  assert.equal(await readFile(join(outDir, 'release', 'glyph.png'), 'utf8'), '/release/glyph.png');
  assert.ok(site.calls.includes('/release/a.png'));
  assert.ok(site.calls.includes('/release/b.png'));
  const variants = report.assets.filter(a => a.path === '/picture.png');
  assert.equal(variants.length, 2);
  assert.notEqual(variants[0].localPath, variants[1].localPath);
  for (const v of variants) assert.equal(await readFile(join(outDir, v.localPath), 'utf8'), new URL(v.url).pathname + new URL(v.url).search);
  assert.match(s.rewritePage({ url: site.base + '/other/', html: '<img src="/picture.png?v=3">' }), /parity-[a-z0-9]+\.png/);
});

test('transient limits retry with reported HTTP status; lost static includes its source page', async t => {
  const outDir = await output(t);
  const site = await fixture(t, (req, res, calls) => {
    if (req.url.endsWith('lost.js')) { res.writeHead(404).end(); return; }
    if (calls.filter(p => p === req.url).length === 1) { res.writeHead(429, { 'Retry-After': '0' }).end(); return; }
    res.end('eventually available');
  });
  const s = createAssetSession({ origin: site.base, outDir });
  s.addPage({ url: site.base + '/page', html: '<script src="/_next/static/first.js"></script><script src="/_next/static/lost.js"></script>' });
  const m = await s.finish();
  assert.equal(site.calls.filter(p => p.endsWith('first.js')).length, 2);
  assert.equal(m.notFound[0].status, 404);
  assert.deepEqual(m.missingStatic[0].pages, [site.base + '/page']);
  assert.equal(m.failed.length, 0);
});

test('preserves earlier successes and reconciles legacy failures without doubling totals', async t => {
  const outDir = await output(t);
  const site = await fixture(t, (req, res) => res.end('OK: ' + req.url));
  await writeFile(join(outDir, 'ASSETS.json'), JSON.stringify({ origin: site.base, known: 9, downloaded: 4,
    notFound: [{ path: '/old.css', status: 404 }], failed: [{ path: '/keep.js', err: 'legacy' }] }));
  const a = createAssetSession({ origin: site.base, outDir });
  a.addUrls(['/old.css', '/a.png']);
  await a.finish();
  const b = createAssetSession({ origin: site.base, outDir });
  b.addUrls(['/a.png', '/b.png']);
  const m = await b.finish();
  assert.equal(m.known, 4);
  assert.equal(m.downloaded, 1);
  assert.deepEqual(m.legacySummary, { known: 9, downloaded: 4 });
  assert.equal(m.notFound.length, 0);
  assert.deepEqual(m.failed.map(x => x.path), ['/keep.js']);
  assert.equal(site.calls.filter(p => p === '/a.png').length, 1);
});

test('reports foreign image hosts without contacting them; opts in by exact host and page scope', async t => {
  const outDir = await output(t);
  const base = await fixture(t, (_req, res) => res.writeHead(404).end());
  const media = await fixture(t, (_req, res) => res.writeHead(200, { 'content-type': 'image/png' }).end('fixture bytes'));
  const foreign = await fixture(t, (_req, res) => res.writeHead(200, { 'content-type': 'image/png' }).end('not selected'));
  const app = { url: base.base + '/apps/one', html: '<img src="' + media.base + '/extensionless"><img src="' + foreign.base + '/image.png">' };
  const home = { url: base.base + '/', html: '<img src="' + media.base + '/not-selected.png">' };
  const cached = createAssetSession({ origin: base.base, outDir });
  cached.addPage(app); cached.addPage(home);
  const inventory = await cached.finish();
  assert.equal(media.calls.length + foreign.calls.length, 0);
  assert.equal(inventory.externalMedia.reduce((acc, e) => acc + e.unknownSize, 0), 3);
  const allowed = createAssetSession({ origin: base.base, outDir, mediaHosts: [new URL(media.base).host], mediaPages: ['/apps'] });
  allowed.addPage(app); allowed.addPage(home);
  const m = await allowed.finish();
  assert.deepEqual(media.calls, ['/extensionless']);
  assert.equal(foreign.calls.length, 0);
  assert.match(allowed.rewritePage(app), /\/\.parity-media\/[a-z0-9]+\.png/);
  assert.equal(allowed.rewritePage(home), home.html);
  assert.equal(await readFile(join(outDir, m.assets[0].localPath), 'utf8'), 'fixture bytes');
  const replay = createAssetSession({ origin: base.base, outDir, mediaHosts: [new URL(media.base).host], mediaPages: ['/apps'] });
  replay.addPage(app);
  await replay.finish();
  assert.deepEqual(media.calls, ['/extensionless'], 'verified cached media must not be fetched twice');
});
