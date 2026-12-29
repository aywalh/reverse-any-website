// Draws the README graphics and the social preview into docs/readme/ and brand/.
//   node brand/fur/render.mjs
// The fur is painted once (scene.html), stored as WebP inside each SVG and moved with CSS,
// because GitHub shows a README image without running any script in it.
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '../..'), OUT = join(ROOT, 'docs/readme');
mkdirSync(OUT, { recursive: true });
const BG = '#1b1a18', TEXT = '#ede6da', MUTED = '#a89e90', GOLD = '#d69654', DARK = '#2c1b13';
const FONT = `font-family="'Segoe UI Variable Display','Segoe UI',-apple-system,'SF Pro Display',Inter,Roboto,sans-serif"`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
await page.goto(pathToFileURL(join(HERE, 'scene.html')).href);
// name → { w, h, big, small } as data URIs
const P = await page.evaluate(() => Object.fromEntries(Object.entries(parts).map(([k, paint]) => {
  const c = paint(), at = s => { const t = canvas(c.width * s, c.height * s), g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, t.width, t.height); return t.toDataURL('image/webp', .8); };
  return [k, { w: c.width, h: c.height, big: at(1), small: at(.6) }];
})));

const img = (k, x, y, size = 'big', cls = '') => `<image${cls && ` class="${cls}"`} x="${x}" y="${y}" width="${P[k].w}" height="${P[k].h}" href="${P[k][size]}"/>`;
const svg = (name, w, h, shown, title, css, body) => {
  // Without motion (or with "reduce motion" on) every picture rests in its finished state.
  writeFileSync(join(OUT, name), `<svg xmlns="http://www.w3.org/2000/svg" width="${shown}" height="${Math.round(shown * h / w)}" viewBox="0 0 ${w} ${h}" role="img"><title>${title}</title><style>${css}</style><defs><clipPath id="p"><rect width="${w}" height="${h}" rx="${Math.round(14 * w / shown)}"/></clipPath></defs><g clip-path="url(#p)"><rect width="${w}" height="${h}" fill="${BG}"/>${body}</g></svg>\n`);
  console.log(`  ${name}  ${w}×${h}`);
};
const motion = css => `@media(prefers-reduced-motion:no-preference){${css}}`;
const LIFE = `.t{animation:t 3.4s ease-in-out infinite alternate;transform-box:fill-box;transform-origin:43% 98%}.e{animation:e 7s infinite;transform-box:fill-box;transform-origin:50% 100%}@keyframes t{from{transform:rotate(-7deg)}to{transform:rotate(9deg)}}@keyframes e{0%,60%,66%,to{transform:none}62%{transform:rotate(9deg) scaleY(.96)}64%{transform:rotate(-3deg)}}`;

// ── Hero: the halves drift apart, line up and snap together ───────────────
const hero = (name, w, h, shown, size, font) => {
  const ox = (w - 1200) / 2 - 10, oy = 330, base = oy + 420 + font * 2;
  svg(name, w, h, shown, 'Two halves of a striped cat cushion slide together and read parity.', `.m{opacity:0}` + motion(`${LIFE}
.l{animation:l 9s infinite}.r{animation:r 9s infinite;transform-origin:${ox + 900}px ${oy + 210}px}.n{animation:n 9s infinite}.m{animation:m 9s infinite}.s{animation:s 9s infinite}
@keyframes l{0%{transform:translateX(-62px);animation-timing-function:ease-in-out}20%{transform:translateX(-54px);animation-timing-function:cubic-bezier(.6,0,.9,.4)}25%{transform:translateX(9px)}28%{transform:translateX(-4px)}31%,86%{transform:none;animation-timing-function:cubic-bezier(.5,0,.3,1)}to{transform:translateX(-62px)}}
@keyframes r{0%{transform:translate(62px,44px) rotate(2.2deg);animation-timing-function:cubic-bezier(.4,0,.2,1)}9%{transform:translate(58px,-22px) rotate(-1deg);animation-timing-function:cubic-bezier(.4,0,.2,1)}16%,20%{transform:translateX(54px);animation-timing-function:cubic-bezier(.6,0,.9,.4)}25%{transform:translateX(-9px)}28%{transform:translateX(4px)}31%,86%{transform:none;animation-timing-function:cubic-bezier(.5,0,.3,1)}to{transform:translate(62px,44px) rotate(2.2deg)}}
@keyframes n{0%,24%{opacity:1}26%,88%{opacity:0}94%,to{opacity:1}}@keyframes m{0%,25%{opacity:0}28%,85%{opacity:1}88%,to{opacity:0}}
@keyframes s{0%,20%{opacity:.55}26%,86%{opacity:1}to{opacity:.55}}`).replace(/\n/g, '') + `@media(prefers-reduced-motion:reduce){.n{opacity:0}.m{opacity:1}}`,
  `<defs><radialGradient id="g"><stop offset="0" stop-color="#000" stop-opacity=".6"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient><radialGradient id="w"><stop offset="0" stop-color="#5a4430" stop-opacity=".5"/><stop offset="1" stop-color="${BG}" stop-opacity="0"/></radialGradient></defs>
<ellipse cx="${w / 2}" cy="${oy + 80}" rx="${w * .56}" ry="${h * .6}" fill="url(#w)"/><ellipse class="s" cx="${w / 2}" cy="${oy + 424}" rx="640" ry="46" fill="url(#g)"/>
<g class="r">${img('tail', ox + 1000, oy - 318, size, 't')}${img('earR', ox + 860, oy - 186, size, 'e')}${img('right', ox + 540, oy - 60, size)}</g><g class="l">${img('earL', ox + 80, oy - 186, size, 'e')}${img('left', ox - 60, oy - 60, size)}</g>
<g ${FONT} font-size="${font}" font-weight="600" fill="${MUTED}" text-anchor="middle"><g class="n"><text x="${ox + 300}" y="${base}">original</text><text x="${ox + 900}" y="${base}">clone</text></g><text class="m" x="${w / 2 - 10}" y="${base}" fill="${TEXT}">1:1</text></g>`);
};
hero('hero.svg', 1600, 880, 838, 'big', 40);
hero('hero-s.svg', 1430, 920, 400, 'small', 62);

// ── 15 widths: every pair is one screen width, original left, clone right ─
const read = side => JSON.parse(readFileSync(join(ROOT, `evidence/rust-lang.org/${side}/RESPONSIVE.json`))).rows;
const ALL = [read('source'), read('clone')];
const chart = async (name, w, h, shown, font, every = 1) => {
  const [A, B] = ALL.map(rows => rows.filter((_, i) => i % every === 0));
  const what = every === 1 ? `${A.length} screen widths` : `${A.length} of ${ALL[0].length} widths`;
  const m = w * .05, top = font * 3.6, bottom = h - font * 2.6, max = Math.max(...A.map(r => r.scrollHeight)), slot = (w - 2 * m) / A.length, bar = slot * .29, gap = 2;
  const x = i => m + slot * (i + .5);
  const set = (rows, k) => rows.map((v, i) => { const H = (bottom - top) * v.scrollHeight / max; return [x(i) + (k ? gap / 2 : -gap / 2 - bar), bottom - H, bar, H]; });
  const [orig, clone] = await page.evaluate(([w, h, a, b]) => [bars(w, h, a, 41), bars(w, h, b, 42)], [w, h, set(A, 0), set(B, 1)]);
  const labels = A.map((r, i) => `<text x="${x(i).toFixed(1)}" y="${bottom + font * 1.5}" text-anchor="middle" fill="${MUTED}">${r.w}</text>`).join('');
  svg(name, w, h, shown, `Page height of rust-lang.org at ${what}. Original and clone are equal at every one.`,
    motion(`.b{animation:b 2.2s .5s cubic-bezier(.5,0,.2,1) both}@keyframes b{from{transform:translateX(-${w}px)}}`),
    `<defs><clipPath id="c"><rect class="b" width="${w}" height="${h}"/></clipPath></defs>
<image width="${w}" height="${h}" href="${orig}"/><g clip-path="url(#c)"><image width="${w}" height="${h}" href="${clone}"/></g>
<g ${FONT} font-size="${font}"><text x="${m}" y="${font * 2}" fill="${TEXT}" font-weight="600">rust-lang.org, page height at ${what}</text>${labels}</g>`);
};
await chart('widths.svg', 1600, 620, 838, 30);
await chart('widths-s.svg', 800, 620, 400, 29, 2);

// ── One piece lifted out of a page ────────────────────────────────────────
const piece = (name, w, h, shown, size) => {
  const ox = (w - 1080) / 2;
  svg(name, w, h, shown, 'A page made of fur cards. One card lifts out and leaves its outline behind.',
    `.k{transform:translate(150px,-34px) rotate(5deg)}` + motion(`.k{animation:k 7s infinite;transform-box:fill-box;transform-origin:center}@keyframes k{0%,12%{transform:none;animation-timing-function:cubic-bezier(.3,1.4,.6,1)}26%,80%{transform:translate(150px,-34px) rotate(5deg);animation-timing-function:cubic-bezier(.5,0,.3,1)}92%,to{transform:none}}`),
    `<g transform="translate(${ox} 70)">${img('bar', -30, -30, size)}${img('card', -30, 110, size)}${img('foot', 490, 340, size)}<rect x="528" y="148" width="404" height="176" rx="34" fill="none" stroke="${MUTED}" stroke-width="4" stroke-dasharray="4 14" stroke-linecap="round"/><g class="k">${img('chip', 490, 110, size)}</g></g>`);
};
piece('piece.svg', 1600, 620, 838, 'big');
piece('piece-s.svg', 1270, 620, 400, 'small');

// ── End: someone is behind the edge ───────────────────────────────────────
svg('end.svg', 1600, 270, 838, 'Two striped ears and a tail look over the edge.', motion(LIFE),
  `<g transform="translate(590 40)">${img('tail', 370, -10, 'small', 't')}${img('earL', 0, 0, 'small', 'e')}${img('earR', 160, 0, 'small', 'e')}${img('head', -20, 130, 'small')}</g>`);

// ── Social preview, 1280×640 ──────────────────────────────────────────────
const still = readFileSync(join(OUT, 'hero.svg'), 'utf8').replace('<style>', '<style>*{animation:none!important}.n{opacity:0}').replace(/<text class="m".*?<\/text>/, '').replace(/rx="\d+"/, 'rx="0"');
await page.setContent(`<style>html{background:${BG}}</style><body style="margin:0;background:${BG};width:1280px;height:640px;overflow:hidden;font-family:'Segoe UI Variable Display','Segoe UI',sans-serif;text-align:center">
<div style="height:520px;overflow:hidden"><img style="width:980px;margin-top:6px" src="data:image/svg+xml;base64,${Buffer.from(still).toString('base64')}"></div>
<div style="font-size:46px;font-weight:600;color:${TEXT};letter-spacing:-.5px">Rebuild any website. Prove it’s 1:1.</div></body>`);
await page.waitForTimeout(500);
await page.screenshot({ path: join(ROOT, 'brand/og-image.png') });
console.log('  og-image.png  1280×640');
await browser.close();
