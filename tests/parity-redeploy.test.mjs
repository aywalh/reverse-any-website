// The two things that went wrong on a real 26,000-page clone: the site shipped
// new versions during the crawl, so saved pages named script files that were
// already gone, and every image lived on a second host.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runClone } from '../tools/clone-site.mjs';

const listen = async (t, handler) => {
  const s = createServer(handler);
  await new Promise(done => s.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => { s.close(done); s.closeAllConnections(); }));
  return 'http://127.0.0.1:' + s.address().port;
};

test('a clone taken across redeploys ends with every page on files that exist, images from the second host included', { timeout: 60_000 }, async t => {
  const out = await mkdtemp(join(tmpdir(), 'parity-redeploy-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const PAGES = 60;
  let version = 1, served = 0, gone = 0;
  const media = await listen(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end('png ' + req.url);
  });
  const site = await listen(t, (req, res) => {
    const send = (type, body, status = 200) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
    const chunk = /^\/_next\/static\/chunks\/page-\w+-v(\d+)\.js$/.exec(req.url);
    // A deploy deletes the old build: only the current version answers.
    if (chunk) { if (Number(chunk[1]) === version) return setTimeout(send, 15, 'text/javascript', 'window.v=' + version); gone++; return send('text/plain', 'gone', 404); }
    const page = /^\/apps\/(\d+)$/.exec(req.url);
    if (req.url !== '/' && !page) return send('text/plain', 'no', 404);
    const v = version;
    if (++served % 25 === 0 && served <= PAGES) version++;
    const n = page?.[1] ?? 'home';
    send('text/html', `<!doctype html><title>${n}</title><script src="/_next/static/chunks/page-${n}-v${v}.js"></script>
      <img src="${media}/shots/${n}.png">` + (page ? '' : Array.from({ length: PAGES }, (_, i) => `<a href="/apps/${i}">${i}</a>`).join('')));
  });

  const code = await runClone([site, out, '--concurrency', '8', '--media', new URL(media).host]);
  const pages = JSON.parse(await readFile(join(out, 'pages.json'), 'utf8'));
  assert.ok(version > 1 && gone > 0, 'the fixture must really have lost files mid-crawl');
  assert.equal(pages.length, PAGES + 1);
  for (const p of pages) {
    const html = await readFile(p.file, 'utf8');
    const script = /src="(\/_next\/[^"]+)"/.exec(html)[1];
    assert.ok((await stat(join(out, script)).catch(() => null))?.size > 0, p.route + ' names a script that is not on disk: ' + script);
    const image = /<img src="([^"]+)"/.exec(html)[1];
    assert.match(image, /^\/\.parity-media\//, p.route + ' still loads its image live');
    assert.ok((await stat(join(out, image))).size > 0);
  }
  assert.deepEqual(JSON.parse(await readFile(join(out, 'failed.json'), 'utf8')).failed, []);
  assert.equal(code, 0);
});
