// Self-test for tools/scan.mjs against tests/scan-site/.
// Every feature of the fixture must show up in scan.json with its real file,
// the original code and the right file:line. Expected lines are looked up in the
// fixture itself, so editing the fixture does not silently break the test.
//
// Run: node tests/scan.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, 'tests/scan-site');
const OUT = join(ROOT, 'tests/.out/scan');

if (existsSync(OUT)) rmSync(OUT, { recursive: true, force: true });
await new Promise((res, rej) => {
  const c = spawn(process.execPath, [join(ROOT, 'tools/scan.mjs'), SITE, '--out', join(OUT, 'scan.json'), '--interact', '--deep'], { stdio: 'inherit' });
  c.on('exit', code => code === 0 ? res() : rej(new Error('scan exit ' + code)));
});

const scan = JSON.parse(readFileSync(join(OUT, 'scan.json'), 'utf8'));
const lineIn = (file, needle) => {
  const t = readFileSync(join(SITE, file), 'utf8'); const i = t.indexOf(needle);
  assert.ok(i > -1, `fixture ${file} lacks ${needle}`);
  return t.slice(0, i).split('\n').length;
};
const at = (file, needle) => `${file}:${lineIn(file, needle)}:`;
const find = (pred, what) => { const it = scan.items.find(pred); assert.ok(it, what + ' not found'); return it; };
const hasCode = (it, file, needle, snippet) => {
  assert.ok(it.source?.startsWith(at(file, needle)), `source ${it.source}, expected ${at(file, needle)}`);
  assert.ok(it.code?.includes(snippet), `code lacks ${snippet}:\n${it.code}`);
};
const savedOk = it => assert.ok(it.saved && existsSync(join(OUT, it.saved)), 'saved file missing: ' + it.saved);

let failed = 0;
const check = (name, fn) => { try { fn(); console.log('  ✓ ' + name); } catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + e.message); } };
console.log('\nscan-site');

check('GSAP tween: gsap.from(.hero-title) with code + app.js line', () => {
  const it = find(i => i.kind === 'animation' && i.name.includes('.hero-title'), 'tween');
  assert.equal(it.certainty, 'exact'); assert.equal(it.values.duration, 1.2);
  hasCode(it, 'app.js', "gsap.from('.hero-title'", "ease: 'power3.out'");
});
check('ScrollTrigger reveal: trigger scroll, start "top 85%"', () => {
  const it = find(i => i.kind === 'animation' && i.trigger?.on === 'scroll', 'scroll reveal');
  assert.equal(it.trigger.start, 'top 85%');
  assert.ok(it.evidence.includes('runtime:ScrollTrigger.getAll'));
  hasCode(it, 'app.js', "gsap.from('.reveal h2'", 'scrollTrigger');
  assert.ok(scan.scrollTriggers.some(s => s.trigger.includes('reveal')), 'ScrollTrigger.getAll() list');
});
check('CSS hover: .card:hover rule ×4 elements (3 + tilt card) with style.css line', () => {
  const it = find(i => i.kind === 'hover' && i.name === '.card:hover', 'css hover');
  assert.equal(it.elements, 4); assert.equal(it.file, 'style.css');
  hasCode(it, 'style.css', '.card:hover', 'translateY(-8px)');
});
check('JS hover: mouseenter listener via CDP with app.js line', () => {
  const it = find(i => i.kind === 'hover' && i.trigger?.event === 'mouseenter' && i.selector?.includes('#glow'), 'js hover');
  assert.ok(it.evidence.includes('cdp:DOMDebugger.getEventListeners'));
  hasCode(it, 'app.js', "glow.addEventListener('mouseenter'", "classList.add('is-glowing')");
});
check('custom cursor: cursor:none + #cursor follows the mouse, mousemove code', () => {
  const it = find(i => i.kind === 'cursor', 'cursor');
  assert.ok(it.follows.some(s => s.includes('#cursor'))); assert.equal(it.cursorNone, true);
  hasCode(it, 'app.js', "window.addEventListener('mousemove'", 'cursor.style.transform');
});
check('mp3 click sound: file saved, click trigger, handler code, play() call site', () => {
  const it = find(i => i.kind === 'sound' && i.name === 'click.mp3', 'mp3');
  assert.equal(it.file, 'assets/click.mp3'); savedOk(it);
  assert.equal(it.trigger.on, 'click'); assert.ok(it.trigger.selector.includes('#click-sound'));
  assert.ok(it.durationMs > 50 && it.durationMs < 400, 'duration ' + it.durationMs);
  hasCode(it, 'app.js', "getElementById('click-sound')", "new Audio('assets/click.mp3')");
  assert.ok(it.callSite.startsWith(at('app.js', 'sfx.play()')), 'callSite ' + it.callSite);
});
check('WebAudio oscillator: code + start() call site + recorded .wav', () => {
  const it = find(i => i.kind === 'sound' && i.synth?.node === 'OscillatorNode', 'webaudio');
  assert.equal(it.synth.wave, 'triangle');
  hasCode(it, 'app.js', "getElementById('synth-sound')", 'createOscillator');
  assert.ok(it.callSite.startsWith(at('app.js', 'osc.start()')), 'callSite ' + it.callSite);
  const w = readFileSync(join(OUT, it.wav));
  assert.equal(w.toString('ascii', 0, 4), 'RIFF');
  let peak = 0; for (let o = 44; o < w.length; o += 2) peak = Math.max(peak, Math.abs(w.readInt16LE(o)));
  assert.ok(peak > 1000, 'wav is silent, peak ' + peak);
});
check('.glb model: file saved, 4 triangles, loader code in scene.js', () => {
  const it = find(i => i.kind === 'model3d', 'glb');
  assert.equal(it.file, 'assets/model.glb'); savedOk(it);
  assert.equal(it.stats.triangles, 4); assert.deepEqual(it.stats.materials, ['Gold']);
  hasCode(it, 'scene.js', 'new GLTFLoader().load', "'assets/model.glb'");
});
check('fragment shader: site origin, uniforms uTime + uMouse, scene.js line', () => {
  const it = find(i => i.kind === 'shader' && i.origin === 'site' && i.stage === 'fragment', 'shader');
  assert.deepEqual(it.uniforms, ['uTime', 'uMouse']);
  hasCode(it, 'scene.js', 'fragmentShader: `', 'uniform float uTime');
});
check('render loop: rAF tick function in scene.js', () => {
  const it = find(i => i.kind === 'loop', 'loop');
  hasCode(it, 'scene.js', 'function tick', 'renderer.render');
});
check('font: Inter Scan, woff2 saved, @font-face code, used on the page', () => {
  const it = find(i => i.kind === 'font' && i.name === 'Inter Scan', 'font');
  assert.equal(it.file, 'assets/inter-var.woff2'); savedOk(it);
  assert.ok(it.usedCount > 0);
  hasCode(it, 'style.css', '@font-face', 'inter-var.woff2');
});
check('source map: minified JS hover in dist/bundle.js maps back to src/tilt.js', () => {
  const it = find(i => i.kind === 'hover' && i.selector?.includes('tilt') && i.trigger?.event === 'mouseenter', 'tilt hover');
  assert.ok(it.source.startsWith('dist/bundle.js:1:'), 'source ' + it.source);
  assert.equal(it.minified, true);
  assert.ok(it.code.split('\n').length > 3, 'minified snippet not broken into lines:\n' + it.code);
  assert.equal(it.original?.map, 'dist/bundle.js.map');
  assert.ok(it.original.source.startsWith(at('src/tilt.js', "card.addEventListener('mouseenter'")), 'original ' + it.original.source);
  assert.ok(it.original.code.includes("card.addEventListener('mouseenter'") && it.original.code.includes('maxRotateX'), it.original.code);
});
check('source map: gsap.to inside the bundle → src/tilt.js line, snippet starts at gsap.to', () => {
  const it = find(i => i.kind === 'animation' && i.file === 'dist/bundle.js' && i.values?.rotateX === 12, 'bundle tween');
  assert.ok(it.code.startsWith('gsap.to(card'), it.code);
  assert.ok(it.original.source.startsWith(at('src/tilt.js', 'gsap.to(card, { rotateX: tiltConfig')), 'original ' + it.original.source);
  assert.ok(it.original.code.startsWith('gsap.to(card'), it.original.code);
});
check('--interact on a clone follows the same-origin link to about.html', () => {
  assert.ok(scan.pages.some(p => p.page === 'about.html'), 'pages ' + JSON.stringify(scan.pages));
  const js = find(i => i.kind === 'hover' && i.trigger?.page === 'about.html' && i.file === 'about.js', 'about.js hover');
  hasCode(js, 'about.js', "ping.addEventListener('mouseenter'", 'letterSpacing');
  const css = find(i => i.kind === 'hover' && i.name === '.about-card:hover', 'about.html css hover');
  assert.equal(css.trigger.page, 'about.html');
  hasCode(css, 'about.html', '.about-card:hover', 'outline-color');
});
check('built with: GSAP 3.14.2, ScrollTrigger, three.js 185', () => {
  const v = n => scan.builtWith.find(b => b.name.toLowerCase() === n)?.version;
  assert.equal(v('gsap'), '3.14.2'); assert.ok(v('scrolltrigger')); assert.equal(v('three.js'), '185');
});
check('every find with code has file + source file:line:col', () => {
  for (const it of scan.items) if (it.code) {
    assert.ok(it.file, it.id + ' has no file');
    assert.match(it.source ?? '', /^[^:]+:\d+:\d+$/, it.id + ' source ' + it.source);
    assert.ok(['exact', 'likely', 'guess'].includes(it.certainty) && it.evidence.length, it.id + ' evidence');
  }
});

console.log(failed ? `\n✗ ${failed} check(s) failed` : '\n✓ all scan checks passed');
process.exit(failed ? 1 : 0);
