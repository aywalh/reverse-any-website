// Generates the fixture's local assets, nothing is downloaded.
//   assets/model.glb   a tetrahedron (4 triangles, 1 material), written by hand below
//   assets/click.mp3   ffmpeg -f lavfi -i "sine=frequency=1400:duration=0.12" -af "afade=t=out:st=0.02:d=0.1" -ac 1 -b:a 64k assets/click.mp3
//   assets/inter-var.woff2  Inter Variable (SIL OFL 1.1), copied from a local project
//   dist/bundle.js(.map)  src/tilt.js minified onto one line + source map (below)
//   vendor/            gsap 3.14.2 + ScrollTrigger, three r185 + GLTFLoader, copied from local node_modules
// Run: node tests/scan-site/gen-assets.mjs
import { writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const pos = new Float32Array([0, 1, 0, -1, -0.6, 0.8, 1, -0.6, 0.8, 0, -0.6, -1]);
const idx = new Uint16Array([0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2]);
const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(idx.buffer)]);
const json = {
  asset: { version: '2.0', generator: 'parity scan fixture' },
  scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'Tetra' }],
  meshes: [{ name: 'Tetra', primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
  materials: [{ name: 'Gold', pbrMetallicRoughness: { baseColorFactor: [1, 0.75, 0.2, 1], metallicFactor: 0.6, roughnessFactor: 0.4 } }],
  buffers: [{ byteLength: bin.length }],
  bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 48, target: 34962 }, { buffer: 0, byteOffset: 48, byteLength: 24, target: 34963 }],
  accessors: [
    { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-1, -0.6, -1], max: [1, 1, 0.8] },
    { bufferView: 1, componentType: 5123, count: 12, type: 'SCALAR' },
  ],
};
const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4, fill)]);
const j = pad(Buffer.from(JSON.stringify(json)), 0x20), b = pad(bin, 0);
const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8);
const chunk = (data, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]); };
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'assets/model.glb'),
  Buffer.concat([head, chunk(j, 0x4e4f534a), chunk(b, 0x004e4942)]));
console.log('✓ assets/model.glb');

// dist/bundle.js + dist/bundle.js.map: src/tilt.js "minified" onto one line (indent
// stripped, lines joined) with a real v3 source map, one segment per source line.
// Proves that scan maps a find in minified code back to src/tilt.js:line.
const HERE = dirname(fileURLToPath(import.meta.url));
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const vlq = n => { let v = n < 0 ? (-n << 1) | 1 : n << 1, s = ''; do { let d = v & 31; v >>>= 5; if (v) d |= 32; s += B64[d]; } while (v); return s; };
const srcText = readFileSync(join(HERE, 'src/tilt.js'), 'utf8');
let out = '', segs = [], prev = [0, 0, 0, 0];
srcText.split('\n').forEach((l, i) => {
  if (!l.trim()) return;
  const ind = l.length - l.trimStart().length, cur = [out.length, 0, i, ind];
  segs.push(cur.map((v, k) => vlq(v - prev[k])).join('')); prev = cur;
  out += l.trim();
});
writeFileSync(join(HERE, 'dist/bundle.js'), out + '\n//# sourceMappingURL=bundle.js.map\n');
writeFileSync(join(HERE, 'dist/bundle.js.map'), JSON.stringify({ version: 3, file: 'bundle.js', sources: ['../src/tilt.js'], sourcesContent: [srcText], names: [], mappings: segs.join(',') }));
console.log('✓ dist/bundle.js (+ .map), ' + out.length + ' chars on one line');
