import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const cli = (name, ...args) => {
  const script = fileURLToPath(new URL(`../tools/${name}.mjs`, import.meta.url));
  const r = spawnSync(process.execPath, [script, ...args, '--json'], { encoding: 'utf8', timeout: 30000 });
  assert.ifError(r.error);
  return { ...r, events: r.stdout.trim().split('\n').filter(Boolean).map(JSON.parse) };
};

const temp = t => {
  const d = mkdtempSync(join(tmpdir(), 'parity-measure-compare-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const pair = t => {
  const d = temp(t), a = join(d, 'source'), b = join(d, 'clone');
  mkdirSync(a); mkdirSync(b);
  return [a, b];
};
const put = (dir, name, data) => writeFileSync(join(dir, name), JSON.stringify(data));

test('diff reports invalid JSON, invalid report shape and absent report as input outcomes', t => {
  const [a, b] = pair(t);
  const filename = join(a, 'VERIFY.json');
  let r = cli('diff', a, b);
  assert.equal(r.status, 2);
  assert.equal(r.events.at(-1).reason, 'no-comparable-report');
  for (const bad of ['{', '{}']) {
    writeFileSync(filename, bad);
    r = cli('diff', a, b);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /VERIFY\.json/);
    assert.equal(r.events.at(-1).reason, 'input');
  }
});

test('diff detects extra clone widths even when shared rows are identical', t => {
  const [a, b] = pair(t);
  const common = { w: 480, scrollHeight: 900, overflowX: 0 };
  put(a, 'RESPONSIVE.json', { rows: [common] });
  put(b, 'RESPONSIVE.json', { rows: [common, { ...common, w: 820 }] });
  const r = cli('diff', a, b);
  assert.equal(r.status, 1);
  assert.deepEqual(r.events.find(x => x.ev === 'row').detail, ['820px measured only in the clone run']);
});

test('diff treats concise visible text as evidence and distinguishes equal counts with different failed URLs', t => {
  const [a, b] = pair(t);
  const v = (origin, failure) => {
    const state = { title: 'Hi', scrollHeight: 900, scrollY: 0, canvases: [], fonts: [],
      canvasNonBlank: [], nodes: 5, textLength: 2, imagesTotal: 0, imagesLoaded: 0 };
    return { url: origin + '/', initial: state, afterScroll: state, errors: [],
      notFound: [{ url: origin + failure, status: 404 }] };
  };
  const left = 'http://127.0.0.1:8001', right = 'http://127.0.0.1:8002';
  put(a, 'VERIFY.json', v(left, '/same.png'));
  put(b, 'VERIFY.json', v(right, '/same.png'));
  assert.equal(cli('diff', a, b).status, 0);
  put(b, 'VERIFY.json', v(right, '/changed.png'));
  const r = cli('diff', a, b);
  assert.equal(r.status, 1);
  assert.equal(r.events.find(x => x.label === 'http failure details').match, false);
});

test('pxdiff rejects empty tolerance and unreadable input without starting a browser', t => {
  const a = join(temp(t), 'missing-a.png'), b = join(a, 'missing-b.png');
  const invalid = cli('pxdiff', a, b, '--tolerance=');
  assert.equal(invalid.status, 2);
  assert.equal(invalid.events.at(-1).reason, 'usage');
  const unreadable = cli('pxdiff', a, b, '--tolerance', '0');
  assert.equal(unreadable.status, 2);
  assert.equal(unreadable.events.at(-1).reason, 'input');
});

const uint32 = value => { const b = Buffer.alloc(4); b.writeUInt32BE(value >>> 0); return b; };
const crc32 = bytes => {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc;
};
const chunk = (tag, data = Buffer.alloc(0)) => {
  const payload = Buffer.concat([Buffer.from(tag), data]);
  return Buffer.concat([uint32(data.length), payload, uint32(crc32(payload))]);
};
const blackPng = alpha => Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  chunk('IHDR', Buffer.concat([uint32(1), uint32(1), Buffer.from([8, 6, 0, 0, 0])])),
  chunk('IDAT', deflateSync(Buffer.from([0, 0, 0, 0, alpha]))), chunk('IEND'),
]);
test('pxdiff counts alpha-only differences and returns exit 2 for a broken image', async t => {
  const pw = await import('playwright').catch(() => null);
  if (!pw || !existsSync(pw.chromium.executablePath())) return t.skip('local Chromium executable unavailable');
  const d = temp(t), a = join(d, 'opaque.png'), b = join(d, 'transparent.png');
  writeFileSync(a, blackPng(255));
  writeFileSync(b, blackPng(0));
  const changed = cli('pxdiff', a, b, '--tolerance=0');
  assert.equal(changed.status, 1);
  assert.equal(changed.events.at(-1).worst, 255);
  assert.equal(changed.events.at(-1).differing, 1);
  writeFileSync(b, 'not an image');
  const bad = cli('pxdiff', a, b);
  assert.equal(bad.status, 2);
  assert.equal(bad.events.at(-1).reason, 'comparison');
});
