// Draws the README pictures into docs/readme/ and the social preview into brand/.
//   node brand/art/render.mjs <cat-hero> <clone> [hero|proof|piece|og ...]
// <cat-hero> is the folder of the website's hero (hero.js + assets), <clone> what
// `parity clone https://mlabesss.vercel.app/themen` wrote. Needs ffmpeg.
// GitHub runs no script in a README image: the hero is an animated WebP, the rest is SVG moved with CSS.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, resolve, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '../..'), OUT = join(ROOT, 'docs/readme');
const [cat, clone, ...only] = process.argv.slice(2), want = n => !only.length || only.includes(n);
if (!cat || !clone) { console.error('node brand/art/render.mjs <cat-hero> <clone>'); process.exit(1); }
const LIVE = 'https://mlabesss.vercel.app/themen', BG = '#12110f', TEXT = '#ede6da', MUTED = '#a89e90';
const FONT = `@font-face{font-family:S;src:url(data:font/ttf;base64,${readFileSync(join(HERE, 'InstrumentSans.ttf')).toString('base64')});font-weight:400 700;font-stretch:75% 100%}*{box-sizing:border-box}body{margin:0;font-family:S;font-variation-settings:'wdth' 100;-webkit-font-smoothing:antialiased}`;

const T = Math.PI * 4;   // one loop: three breaths of the cat, one page each
// the hero as it is on the website, except that everything in it repeats after T seconds
const heroJs = readFileSync(join(cat, 'hero.js'), 'utf8').replace('t / 6. +', `t / ${T / 2} +`).replace('twitch(4, 9)', `twitch(4, ${T})`).replace('twitch(1, 13)', `twitch(1, ${T})`).replace('k = reducedMotion ? 0 : Math.min(1,', 'k = 0 * Math.min(1,').replace('HOLD = 6500', 'HOLD = 1e9').replace('const pace = ms => {', 'const pace = ms => { return;');
const MIME = { '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.html': 'text/html' };
const server = createServer((q, r) => { const f = q.url.slice(1).split('?')[0]; if (!f) return r.end('<!doctype html>'); r.setHeader('content-type', MIME[extname(f)] ?? 'text/plain'); try { r.end(f === 'hero.js' ? heroJs : readFileSync(join(cat, f))); } catch { r.statusCode = 404; r.end(); } }).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));

const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--enable-gpu'] }), tmp = mkdtempSync(join(tmpdir(), 'readme-'));
const open = async (w, h, dpr = 2) => browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
const ff = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a]);

// ── The cat ───────────────────────────────────────────────────────────────
const scene = async (w, h, css, dpr) => {
  const p = await open(w, h, dpr);
  // own clock, so every frame is exactly where it belongs
  await p.addInitScript(() => { let q = [], now = 0; performance.now = () => now; window.requestAnimationFrame = f => q.push(f); window.cancelAnimationFrame = () => { q = []; }; window.step = ms => { now += ms; const r = q; q = []; r.forEach(f => f(now)); }; });
  await p.goto(`http://127.0.0.1:${server.address().port}/`);
  await p.setContent(`<style>${FONT}html{background:none}main{position:relative;width:${w}px;height:${h}px;overflow:hidden;background:${BG};color:${TEXT}}canvas{position:absolute;inset:0;width:100%;height:100%}h1{position:relative;margin:0;font-weight:600;letter-spacing:-.045em;line-height:1.04}p{position:relative;margin:0;color:${MUTED}}${css}</style><main><canvas></canvas><h1>Reverse any website.<br>Prove it’s 1:1.</h1><p>Parity rebuilds the page on your PC <br>and measures both sides.</p></main>`);
  await p.evaluate(async () => {
    const { mountHero } = await import('/hero.js'), c = document.querySelector('canvas'), ok = new Promise(r => c.addEventListener('hero-ready', r));
    window.hero = mountHero(c, { screens: ['mlabesss', 'yup', 'hum'].map(n => ({ src: `/assets/screens/${n}.webp` })) }); await ok; await document.fonts.ready;
    const s = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
    let shown = 0;
    // t runs from 0 to T, one eye opens while the second page is on
    window.at = (t, ms, T) => { const i = Math.floor(t / T * 3) % 3; if (i !== shown) hero.setScreen(shown = i); hero._debug.eye(s(5.4, 5.8, t) * .45 + s(6.2, 6.5, t) * .55 - s(7.5, 8.2, t)); step(ms); };
  });
  return p;
};
const HERO = { hero: [838, 480, 'main{border-radius:14px}h1{padding:34px 0 0 38px;font-size:50px}p{padding:12px 0 0 40px;font-size:17px;line-height:1.4}'], 'hero-s': [390, 440, 'main{border-radius:12px}h1{padding:26px 0 0 22px;font-size:35px}p{padding:10px 0 0 23px;font-size:15px;line-height:1.4}'] };
const hero = async name => {
  const [w, h, css] = HERO[name], fps = 16, n = Math.round(T * fps), ms = T * 1000 / n, parts = name === 'hero' ? 4 : 2;
  await Promise.all([...Array(parts).keys()].map(async part => {   // several windows share the frames, each starts a few seconds early to settle
    const p = await scene(w, h, css), from = Math.round(n * part / parts), to = Math.round(n * (part + 1) / parts);
    await p.evaluate(([from, n, ms, T]) => { for (let i = from - n; i < from + 16; i++) at(((i + n) % n) * T / n, ms, T); }, [from, n, ms, T]);
    for (let i = from; i < to; i++) { await p.evaluate(([t, ms, T]) => at(t, ms, T), [((i + 16) % n) * T / n, ms, T]); await p.screenshot({ path: join(tmp, `${name}-${String(i).padStart(3, '0')}.png`), omitBackground: true }); }
    await p.close();
  }));
  ff('-framerate', String(n / T), '-i', join(tmp, name + '-%03d.png'), '-c:v', 'libwebp_anim', '-pix_fmt', 'yuva420p', '-quality', '72', '-compression_level', '4', '-loop', '0', join(OUT, name + '.webp'));
  ff('-i', join(tmp, name + '-030.png'), '-c:v', 'libwebp', '-quality', '86', join(OUT, name + '-still.webp'));
  console.log(`  ${name}.webp`);
};
const og = async () => { const p = await scene(1280, 640, 'canvas{height:658px}h1{padding:44px 0 0 56px;font-size:68px}p{padding:14px 0 0 59px;font-size:22px}p br{display:none}', 1); for (let i = 0; i < 40; i++) await p.evaluate(T => at(1, 50, T), T); await p.screenshot({ path: join(ROOT, 'brand/og-image.png') }); await p.close(); console.log('  og-image.png'); };

// ── Pictures made of the real pages ───────────────────────────────────────
const webp = (png, q = 82, vf = 'null') => { const f = join(tmp, Math.random().toString(36).slice(2)); writeFileSync(f + '.png', png); ff('-i', f + '.png', '-vf', vf, '-c:v', 'libwebp', '-quality', String(q), '-compression_level', '6', f + '.webp'); return 'data:image/webp;base64,' + readFileSync(f + '.webp').toString('base64'); };
const text = async (w, h, html) => { const p = await open(w, h, 1); await p.setContent(`<style>${FONT}div{position:absolute;white-space:nowrap;color:${MUTED}}b{font-weight:600;color:${TEXT}}</style>${html}`); await p.evaluate(() => document.fonts.ready); const s = await p.screenshot({ omitBackground: true }); await p.close(); return webp(s, 92); };
const svg = (name, w, h, shown, bg, title, css, body, defs = '') => { writeFileSync(join(OUT, name), `<svg xmlns="http://www.w3.org/2000/svg" width="${shown}" height="${Math.round(shown * h / w)}" viewBox="0 0 ${w} ${h}" role="img"><title>${title}</title><style>${css}</style><defs><clipPath id="p"><rect width="${w}" height="${h}" rx="${Math.round(14 * w / shown)}"/></clipPath>${defs}</defs><g clip-path="url(#p)"><rect width="${w}" height="${h}" fill="${bg}"/>${body}</g></svg>\n`); console.log('  ' + name); };
const motion = css => `@media(prefers-reduced-motion:no-preference){${css}}`;
const visit = async (url, w, h, dpr) => { const p = await open(w, h, dpr); await p.goto(url, { waitUntil: 'load' }); await p.waitForTimeout(4000); return p; };

// Original and clone scroll together. The numbers come from evidence/.
const proof = async (name, w, h, shown, vw, vh, win, font) => {
  const [a, b] = await Promise.all([LIVE, local].map(async u => { const p = await visit(u, vw, vh, 1.5); const s = await p.screenshot(); await p.close(); return webp(s, 78, `scale=${win.w}:-2:flags=lanczos`); }));
  const H = ['source', 'clone'].map(s => JSON.parse(readFileSync(join(ROOT, `evidence/mlabesss.vercel.app/${s}/VERIFY.json`)))[vw < 500 ? 'mobile' : 'afterScroll'].scrollHeight.toLocaleString('en-US'));
  const x2 = w - win.x - win.w, long = win.w * vh / vw, move = long - win.h, y = win.y + win.h + font * .75;
  const t = await text(w, h, [['Original', win.x], ['Clone', x2]].map(([n, x], i) => `<div style="left:${x}px;top:${y}px;font-size:${font}px"><b>${n}</b>&ensp;${H[i]} px tall</div>`).join(''));
  svg(name, w, h, shown, BG, 'The same web page twice, the original on the left and its clone on the right. Both scroll together and look the same.',
    motion(`.s{animation:s 16s cubic-bezier(.6,0,.3,1) infinite}@keyframes s{0%,8%{transform:none}28%,38%{transform:translateY(${(-move / 2).toFixed(0)}px)}58%,72%{transform:translateY(${(-move).toFixed(0)}px)}94%,to{transform:none}}`),
    [[a, win.x], [b, x2]].map(([d, x]) => `<svg x="${x}" y="${win.y}" width="${win.w}" height="${win.h}"><g clip-path="url(#w)"><image class="s" width="${win.w}" height="${long.toFixed(0)}" href="${d}"/></g></svg>`).join('') + `<image width="${w}" height="${h}" href="${t}"/>`,
    `<clipPath id="w"><rect width="${win.w}" height="${win.h}" rx="${win.r}"/></clipPath>`);
};

// One flower leaves the page and takes its hover along.
const piece = async () => {
  const p = await visit(LIVE, 1280, 800, 4), link = p.locator('a:has-text("Blender")').first(), box = await link.boundingBox(), clip = { x: box.x, y: box.y, width: box.width, height: box.height };
  const bg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor), page = await p.screenshot(), rest = webp(await p.screenshot({ clip }), 88);
  await link.hover(); await p.waitForTimeout(900); const over = webp(await p.screenshot({ clip }), 88); await p.close();
  for (const [name, w, h, shown, s, ox, oy, cx, cy, grow, veil] of [['piece.svg', 1676, 860, 838, 1.31, 0, 0, 1290, 430, 2.9, [.62, .4, .58]], ['piece-s.svg', 780, 860, 390, 1.31, -330, -330, 470, 420, 2.7, [1, 0, 1]]]) {
    const mx = (cx - ox) / s - (box.x + box.width / 2), my = (cy - oy) / s - (box.y + box.height / 2), to = `translate(${mx.toFixed(0)}px,${my.toFixed(0)}px) scale(${grow})`;
    const at = `x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}"`, tip = `${box.x + box.width * .56}px,${box.y + box.height * .5}px`, far = `${box.x + box.width * 1.1}px,${box.y + box.height * 1.1}px`;
    svg(name, w, h, shown, bg, 'A pink flower lifts out of a web page and grows. A pointer moves over it and its label turns gold, just like on the page.',
      `.k{transform:${to};transform-origin:${box.x + box.width / 2}px ${box.y + box.height / 2}px}.d{opacity:1}.c{transform:translate(${tip})}` + motion(`.k{animation:k 10s infinite}.d{animation:d 10s infinite}.o{animation:o 10s infinite}.c{animation:c 10s infinite}@keyframes k{0%,7%{transform:none;animation-timing-function:cubic-bezier(.3,1.15,.5,1)}21%,86%{transform:${to};animation-timing-function:cubic-bezier(.5,0,.2,1)}95%,to{transform:none}}@keyframes d{0%,7%{opacity:0}18%,86%{opacity:1}95%,to{opacity:0}}@keyframes o{0%,37%{opacity:0}40%,70%{opacity:1}74%,to{opacity:0}}@keyframes c{0%,25%{opacity:0;transform:translate(${far});animation-timing-function:cubic-bezier(.4,0,.2,1)}29%{opacity:1}39%,66%{opacity:1;transform:translate(${tip});animation-timing-function:cubic-bezier(.4,0,.6,1)}78%,to{opacity:0;transform:translate(${far})}}`),
      `<g transform="translate(${ox} ${oy}) scale(${s})"><image width="1280" height="800" href="${webp(page, 80, 'scale=1676:-2:flags=lanczos')}"/><rect ${at} fill="${bg}"/><rect class="d" width="1280" height="800" fill="url(#v)"/><g class="k"><image ${at} href="${rest}"/><image class="o" ${at} href="${over}"/><path class="c" d="M0 0l11 8-5 1-3 5z" fill="#111" stroke="#fff" stroke-linejoin="round"/></g></g>`,
      `<linearGradient id="v"><stop offset="${veil[1]}" stop-color="${bg}" stop-opacity="${veil[0]}"/><stop offset="${veil[2]}" stop-color="${bg}"/></linearGradient>`);
  }
};

let local, stop = () => {};
if (want('proof')) {
  const port = 4391, s = spawn(process.execPath, [join(ROOT, 'bin/parity.mjs'), 'serve', resolve(clone), String(port)], { stdio: 'ignore' });
  stop = () => s.kill(); local = `http://127.0.0.1:${port}/themen`; await new Promise(r => setTimeout(r, 1500));
}
await Promise.all([
  want('hero') && hero('hero'), want('hero') && hero('hero-s'), want('og') && og(),
  want('proof') && proof('proof.svg', 1676, 1010, 838, 900, 2400, { x: 44, y: 44, w: 776, h: 850, r: 16 }, 34),
  want('proof') && proof('proof-s.svg', 780, 860, 390, 390, 1700, { x: 24, y: 24, w: 356, h: 750, r: 14 }, 28),
  want('piece') && piece(),
]);
stop(); server.close(); await browser.close(); rmSync(tmp, { recursive: true, force: true });
