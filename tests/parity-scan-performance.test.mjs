import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));

function makeGlb(count, stamp) {
  const json = JSON.stringify({ asset: { version: '2.0' }, accessors: [{ count }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] });
  const j = Buffer.from(json.padEnd((json.length + 3) & ~3), 'utf8');
  const bin = Buffer.alloc(1024 * 1024, stamp);
  const header = Buffer.alloc(20), binaryHeader = Buffer.alloc(8);
  header.writeUInt32LE(0x46546c67);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + j.length + 8 + bin.length, 8);
  header.writeUInt32LE(j.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  binaryHeader.writeUInt32LE(bin.length);
  binaryHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, j, binaryHeader, bin]);
}

test('scan saves distinct same-name binaries and reports independent GLB metadata', { timeout: 45000 }, async t => {
  const outDir = await mkdtemp(join(tmpdir(), 'parity-scan-performance-'));
  t.after(() => {
    assert.equal(resolve(dirname(outDir)), resolve(tmpdir()));
    assert.ok(basename(outDir).startsWith('parity-scan-performance-'));
    return rm(outDir, { recursive: true, force: true });
  });
  const models = new Map([['/first/model.glb', makeGlb(3, 17)], ['/other/model.glb', makeGlb(6, 29)]]);
  const server = createServer((req, res) => {
    const glb = models.get(req.url);
    if (glb) res.writeHead(200, { 'content-type': 'model/gltf-binary' }).end(glb);
    else if (req.url === '/fixture.js') res.writeHead(200, { 'content-type': 'application/javascript' })
      .end('fetch("/first/model.glb");\nfetch("/other/model.glb");');
    else if (req.url === '/') res.writeHead(200, { 'content-type': 'text/html' })
      .end('<!doctype html><title>Local scan test</title><script defer src="/fixture.js"></script><p>Local</p>');
    else res.writeHead(404).end();
  });
  await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections?.(); }));
  const target = 'http://127.0.0.1:' + server.address().port + '/';
  const report = join(outDir, 'scan.json');
  await new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(root, 'tools', 'scan.mjs'), target, '--out', report, '--deep'], { timeout: 35000 });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdout.resume();
    child.on('error', fail);
    child.on('close', code => code === 0 ? done() : fail(new Error('scan exit ' + code + ': ' + stderr)));
  });
  const items = JSON.parse(await readFile(report, 'utf8')).items.filter(x => x.kind === 'model3d');
  assert.equal(items.length, 2);
  assert.equal(new Set(items.map(x => x.saved)).size, 2);
  for (const m of items) {
    assert.deepEqual(await readFile(join(outDir, m.saved)), models.get('/' + m.file));
    assert.equal(m.stats.triangles, m.file.startsWith('first/') ? 1 : 2);
  }
});
