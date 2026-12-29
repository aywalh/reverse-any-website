import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { inflateSync } from 'node:zlib';
import { createContext, runInContext } from 'node:vm';
import { once } from 'node:events';
import { test } from 'node:test';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TESTS = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(TESTS);
const temp = t => {
  const dir = mkdtempSync(join(TESTS, 'parity-w7-'));
  t.after(() => {
    assert.equal(dirname(dir), TESTS);
    assert.match(basename(dir), /^parity-w7-/);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
};
const run = (tool, args) => spawnSync(process.execPath, [join(ROOT, 'tools', tool + '.mjs'), ...args],
  { cwd: ROOT, encoding: 'utf8', timeout: 5000 });
const done = r => r.stdout.trim().split(/\r?\n/).filter(Boolean).map(x => JSON.parse(x)).find(x => x.ev === 'done');
const meta = (dir, extra = {}) => writeFileSync(join(dir, 'metadata.json'), JSON.stringify({
  slug: 'sample', title: 'Sample', source: 'http://127.0.0.1/', selector: '#x',
  isolatability: 'isolatable', triggers: ['hover'], ...extra,
}));

test('invalid repeat values fail before writing', t => {
  const dir = join(temp(t), 'not-created');
  for (const value of [[], ['NaN'], ['Infinity'], ['1.5'], ['0'], ['51']]) {
    const r = run('extract', ['http://127.0.0.1/', '--selector', '#x', '--out', dir, '--repeat', ...value]);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /repeat must be an integer/);
    assert.equal(existsSync(dir), false);
  }
});

test('rebuild preserves skew and uses self-closing void tags in JSX', t => {
  const dir = temp(t);
  meta(dir, {
    structure: { tag: 'div', children: [{ tag: 'img' }, { tag: 'input' }, { tag: 'wbr' }] },
    states: { transform: { from: 'matrix(1, 0, 0.5, 1, 0, 0)', to: 'none' } },
  });
  const r = run('rebuild', [dir]);
  assert.equal(r.status, 0, r.stderr);
  const jsx = readFileSync(join(dir, 'react/Component.jsx'), 'utf8');
  for (const tag of ['img', 'input', 'wbr']) assert.match(jsx, new RegExp('<' + tag + ' [^>]+ />'));
  assert.match(readFileSync(join(dir, 'rebuilt/style.css'), 'utf8'), /matrix\(1, 0, 0\.5, 1, 0, 0\)/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'metadata.json'), 'utf8')).rebuild.stateClass, null);
});

test('single exporter preserves literal replacement tokens', t => {
  const dir = temp(t);
  meta(dir);
  const vanilla = join(dir, 'vanilla');
  mkdirSync(vanilla);
  const css = '.sample::before { content: "$& $$ $\' $`"; }';
  const js = 'window.msg = "$& $$ $\' $`";';
  writeFileSync(join(vanilla, 'index.html'), '<link rel="stylesheet" href="style.css"><script src="script.js"></script>');
  writeFileSync(join(vanilla, 'style.css'), css);
  writeFileSync(join(vanilla, 'script.js'), js);
  const r = run('export', [dir, '--single', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(dir, 'sample.component.html'), 'utf8');
  assert.ok(html.includes(css));
  assert.ok(html.includes(js));
  assert.equal(done(r).single, 'sample.component.html');
});

test('export distinguishes missing preview and partial success', t => {
  const dir = temp(t);
  meta(dir, { code: { single: 'sample.component.html' } });
  writeFileSync(join(dir, 'sample.component.html'), 'previous file');
  const r = run('export', [dir, '--single', '--zip', '--json']);
  assert.equal(r.status, 1, r.stderr);
  const ev = done(r);
  assert.equal(ev.ok, false);
  assert.match(ev.errors.single, /preview missing/);
  assert.equal(ev.single, undefined);
  assert.equal(ev.zip, 'sample.zip');
  assert.equal(readFileSync(join(dir, 'sample.component.html'), 'utf8'), 'previous file');
});

test('showcase reads JSON glTF metadata without loading the browser viewer', t => {
  const dir = temp(t);
  meta(dir);
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets', 'mesh.gltf'), JSON.stringify({
    asset: { version: '2.0' }, meshes: [{ primitives: [] }, { primitives: [] }],
    extensionsUsed: ['KHR_draco_mesh_compression'],
  }));
  const r = run('showcase', [dir, '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(done(r).models, 1);
  assert.match(readFileSync(join(dir, 'showcase.html'), 'utf8'), /data-src="assets\/mesh\.gltf" data-draco="1"[^>]*>mesh\.gltf<span class="n">2<\/span>/);
});

test('showcase reports failure rather than ready on an occupied loopback port', async t => {
  const dir = temp(t);
  meta(dir);
  const listener = createServer(socket => socket.end());
  t.after(() => new Promise(resolve => listener.close(resolve)));
  listener.listen({ host: '127.0.0.1', port: 0, exclusive: true });
  await once(listener, 'listening');
  const child = spawn(process.execPath, [join(ROOT, 'tools/showcase.mjs'), dir, '--serve', String(listener.address().port), '--json'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000 });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', d => { stdout += d; });
  child.stderr.setEncoding('utf8').on('data', d => { stderr += d; });
  const [status] = await once(child, 'close');
  assert.equal(status, 1, stderr);
  const ev = done({ stdout });
  assert.equal(ev.ok, false);
  assert.equal(ev.url, undefined);
  assert.match(stderr, /EADDRINUSE/);
});

test('scroll extraction preserves unscrolled viewport evidence and serializes the target once', async t => {
  const dir = temp(t);
  const server = createHttpServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<!DOCTYPE html><html style="background:#ff0000"><body style="margin:0">
      <div style="height:1600px"></div><div id="target" style="background:green;width:100px;height:70px">Target</div>
      <div style="height:800px"></div><script>
      addEventListener('scroll', () => { if (scrollY > 500) document.documentElement.style.backgroundColor = '#0000ff'; });
      const prop = Object.getOwnPropertyDescriptor(Element.prototype, 'outerHTML');
      let reads = 0;
      Object.defineProperty(Element.prototype, 'outerHTML', { ...prop, get() {
        if (this.id === 'target' && ++reads > 1) throw Error('target serialized twice');
        return prop.get.call(this);
      } });
      </script>`);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = spawn(process.execPath, [join(ROOT, 'tools/extract.mjs'), `http://127.0.0.1:${server.address().port}/`,
    '--selector', '#target', '--trigger', 'scroll', '--repeat', '1', '--out', dir],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000 });
  let stderr = '';
  child.stdout.resume();
  child.stderr.setEncoding('utf8').on('data', d => { stderr += d; });
  assert.equal((await once(child, 'close'))[0], 0, stderr);
  const data = JSON.parse(readFileSync(join(dir, 'metadata.json'), 'utf8'));
  assert.equal(data.previews.original, null);
  assert.match(data.previews.originalBeforeReason, /not fully visible/);
  assert.equal(data.previews.originalAfter, 'preview-original-after.png');
  assert.equal(existsSync(join(dir, 'preview-original.png')), false);
  assert.equal(existsSync(join(dir, data.previews.originalAfter)), true);
  const png = readFileSync(join(dir, data.previews.originalBeforeViewport));
  const idat = [];
  for (let off = 8; off + 12 <= png.length;) {
    const n = png.readUInt32BE(off);
    if (png.toString('ascii', off + 4, off + 8) === 'IDAT') idat.push(png.subarray(off + 8, off + 8 + n));
    off += n + 12;
  }
  // A PNG scanline starts with its filter byte. At (0,0) every predictor is zero.
  assert.equal(png[24], 8);
  assert.ok([2, 6].includes(png[25]));
  assert.deepEqual([...inflateSync(Buffer.concat(idat)).subarray(1, 4)], [255, 0, 0]);
});

test('a stale model success or failure cannot replace the latest selection', async t => {
  const dir = temp(t);
  meta(dir);
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets', 'mesh.gltf'), '{"asset":{"version":"2.0"}}');
  const r = run('showcase', [dir]);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(dir, 'showcase.html'), 'utf8');
  const start = html.indexOf('let current = null, latestLoad');
  const end = html.indexOf('for (const b of document.querySelectorAll(\'.models button\')) b.onclick', start);
  assert.ok(start > 0 && end > start);
  const pending = new Map(), added = [], removed = [], disposed = [];
  const root = name => {
    const geometry = { dispose: () => disposed.push(name) };
    return { name, traverse(fn) { fn({ geometry }); fn({ geometry }); } };
  };
  const position = { copy() { return this; }, add() { return this; } };
  const ctx = createContext({
    msg: { style: {}, textContent: '' }, document: { querySelectorAll: () => [] },
    loader: { loadAsync: src => new Promise((resolve, reject) => pending.set(src, { resolve, reject })) },
    scene: { add: model => added.push(model.name), remove: model => removed.push(model.name) },
    controls: { target: position, update() {} }, camera: { position, updateProjectionMatrix() {} },
    THREE: { Vector3: class { length() { return 1; } }, Box3: class { setFromObject() { return this; } getSize(v) { return v; } getCenter(v) { return v; } } },
  });
  runInContext(html.slice(start, end), ctx);
  const select = file => runInContext('load(' + JSON.stringify(file) + ')', ctx);
  const a = select('a.gltf'), b = select('b.gltf');
  pending.get('b.gltf').resolve({ scene: root('b') });
  await b;
  pending.get('a.gltf').resolve({ scene: root('a') });
  await a;
  assert.deepEqual(added, ['b']);
  assert.deepEqual(disposed, ['a']);
  const c = select('c.gltf'), d = select('d.gltf');
  pending.get('d.gltf').resolve({ scene: root('d') });
  await d;
  pending.get('c.gltf').reject(new Error('stale failure'));
  await c;
  assert.deepEqual(added, ['b', 'd']);
  assert.deepEqual(removed, ['b']);
  assert.equal(ctx.msg.style.display, 'none');
  assert.doesNotMatch(ctx.msg.textContent, /stale failure/);
});
