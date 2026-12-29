// Draws the README pictures into docs/readme/ and the social preview into brand/.
//   node brand/art/render.mjs
// Each picture is painted once in scene.html, stored inside an SVG and moved with CSS,
// because GitHub runs no script in a README image. Numbers are read from evidence/.
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '../..'), OUT = join(ROOT, 'docs/readme');
mkdirSync(OUT, { recursive: true });
const json = f => JSON.parse(readFileSync(join(ROOT, 'evidence', f)));
const BG = '#1b1a18', TEXT = '#ede6da', MUTED = '#a89e90';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto(pathToFileURL(join(HERE, 'scene.html')).href);
// both sides of the hero show their own measurement
const [a, b] = ['source', 'clone'].map(s => json(`oryzo.ai/${s}/VERIFY.json`).afterScroll);
const show = m => ({ height: m.scrollHeight.toLocaleString('en-US'), images: `${m.imagesLoaded} of ${m.imagesTotal}` });
await page.evaluate(([o, c]) => document.querySelectorAll('[data-v]').forEach(e => { e.textContent = (e.parentNode.textContent.startsWith('Clone') ? c : o)[e.dataset.v]; }), [show(a), show(b)]);
await page.evaluate(() => document.fonts.ready);
const webp = (png, q = .86) => page.evaluate(async ([s, q]) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = Object.assign(document.createElement('canvas'), { width: i.width, height: i.height }); c.getContext('2d').drawImage(i, 0, 0); return c.toDataURL('image/webp', q); }, [png.toString('base64'), q]);
const shot = sel => page.locator(sel).screenshot();
// small texts are set in the page font and stored as pictures too, so they look the same everywhere
const layer = async (w, h, html) => { const p = await browser.newPage({ viewport: { width: w, height: h } }); await p.setContent(`<style>@font-face{font-family:S;src:url(data:font/ttf;base64,${readFileSync(join(HERE, 'InstrumentSans.ttf')).toString('base64')});font-weight:400 700;font-stretch:75% 100%}body{margin:0;font-family:S;font-variation-settings:'wdth' 100}</style>${html}`); await p.evaluate(() => document.fonts.ready); const png = await p.screenshot({ omitBackground: true }); await p.close(); return webp(png); };

const svg = (name, w, h, shown, title, css, body, defs = '') => {
  // Without motion every picture rests in its finished state.
  writeFileSync(join(OUT, name), `<svg xmlns="http://www.w3.org/2000/svg" width="${shown}" height="${Math.round(shown * h / w)}" viewBox="0 0 ${w} ${h}" role="img"><title>${title}</title><style>${css}</style><defs><clipPath id="p"><rect width="${w}" height="${h}" rx="${Math.round(14 * w / shown)}"/></clipPath>${defs}</defs><g clip-path="url(#p)"><rect width="${w}" height="${h}" fill="${BG}"/>${body}</g></svg>\n`);
  console.log(`  ${name}  ${w}×${h}`);
};
const motion = css => `@media(prefers-reduced-motion:no-preference){${css}}`;
const rand = (s => () => (s = (s * 16807) % 2147483647) / 2147483647)(4711);

// ── Hero: left is the original, right is the clone. Its tiles find their place ──
const hero = async (name, w, h, shown, cols, rows) => {
  const pic = await webp(await shot('#' + name)), tw = w / 2 / cols, th = h / rows, tiles = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const far = .35 + .65 * (c + 1) / cols, x = w / 2 + c * tw, y = r * th, v = k => ((rand() - .5) * 2 * k * far).toFixed(0);
    tiles.push(`<g class="t" style="--m:translate(${+v(60) + 14 * far | 0}px,${v(80)}px) rotate(${v(13)}deg);--o:${rand() < .2 * far ? 0 : 1};animation-delay:${(c * .09 + rand() * .45).toFixed(2)}s"><svg x="${x}" y="${y}" width="${tw}" height="${th}" viewBox="${x} ${y} ${tw} ${th}"><use href="#i"/></svg></g>`);
  }
  svg(name + '.svg', w, h, shown, 'A website cut in the middle. The left half is the original, the right half is the clone. Its scattered tiles slide into place until both halves make one picture that reads Parity.',
    motion(`.t{animation:t 11s cubic-bezier(.22,1,.36,1) infinite both;transform-box:fill-box;transform-origin:center}.f{animation:f 11s linear infinite both}@keyframes t{0%,9%{transform:var(--m);opacity:var(--o)}22%,88%{transform:none;opacity:1}to{transform:var(--m);opacity:var(--o)}}@keyframes f{0%,27%{opacity:0}29%,86%{opacity:1}87%,to{opacity:0}}`),
    `<rect width="${w}" height="${h}" fill="#12110f"/><svg width="${w / 2}" height="${h}" viewBox="0 0 ${w / 2} ${h}"><use href="#i"/></svg>${tiles.join('')}<g class="f"><use href="#i"/></g>`,
    `<image id="i" width="${w}" height="${h}" href="${pic}"/>`);
};
await hero('hero', 1600, 900, 838, 8, 9);
await hero('hero-s', 900, 860, 400, 5, 9);

// ── 15 widths: each pair of bars is one screen width ──────────────────────
const ALL = ['source', 'clone'].map(s => json(`rust-lang.org/${s}/RESPONSIVE.json`).rows), dusk = await webp(await shot('#dusk'));
const chart = async (name, w, h, shown, font, every = 1) => {
  const [A, B] = ALL.map(rows => rows.filter((_, i) => i % every === 0));
  const what = every === 1 ? `${A.length} screen widths` : `${A.length} of ${ALL[0].length} widths`;
  const m = w * .05, top = font * 4.4, bottom = h - font * 2.8, max = Math.max(...A.map(r => r.scrollHeight)), slot = (w - 2 * m) / A.length, bar = slot * .33, mid = i => m + slot * (i + .5);
  const set = (rows, k) => rows.map((v, i) => { const H = (bottom - top) * v.scrollHeight / max; return `<rect ${k ? `class="b" style="animation-delay:${(.5 + i * .07).toFixed(2)}s" ` : ''}x="${(mid(i) + (k ? 1.5 : -1.5 - bar)).toFixed(1)}" y="${(bottom - H).toFixed(1)}" width="${bar.toFixed(1)}" height="${H.toFixed(1)}"/>`; }).join('');
  const text = await layer(w, h, `<div style="position:absolute;left:${m}px;top:${font * 1.4}px;font-size:${font * 1.1}px;font-weight:600;color:${TEXT}">Page height of rust-lang.org <span style="font-weight:400;color:${MUTED}">at ${what}</span></div>` + A.map((r, i) => `<div style="position:absolute;top:${bottom + font * .55}px;left:${mid(i) - slot / 2}px;width:${slot}px;text-align:center;font-size:${font}px;color:${MUTED}">${r.w}</div>`).join(''));
  svg(name, w, h, shown, `Page height of rust-lang.org at ${what}. Original and clone are equal at every one.`,
    motion(`.b{animation:b 1s cubic-bezier(.22,1,.36,1) both;transform-box:fill-box;transform-origin:50% 100%}@keyframes b{from{transform:scaleY(0)}}`),
    `<g clip-path="url(#b)"><image width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" href="${dusk}"/></g><image width="${w}" height="${h}" href="${text}"/>`,
    `<clipPath id="b">${set(A, 0)}${set(B, 1)}</clipPath>`);
};
await chart('widths.svg', 1600, 640, 838, 28);
await chart('widths-s.svg', 800, 640, 400, 29, 2);

// ── One piece: a button leaves its page, and its hover comes along ────────
const whole = await shot('#page'), [pageBig, pageSmall] = [await webp(whole), await webp(whole, .7)];
const box = await page.evaluate(() => { const p = document.querySelector('#page').getBoundingClientRect(), r = document.querySelector('#page i').getBoundingClientRect(); return { x: r.x - p.x, y: r.y - p.y, w: r.width, h: r.height }; });
const big = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 4 });
await big.setContent(`<style>@font-face{font-family:S;src:url(data:font/ttf;base64,${readFileSync(join(HERE, 'InstrumentSans.ttf')).toString('base64')})}body{margin:0}i{position:absolute;left:0;font:normal 23px S;padding:13px 0;width:${box.w}px;height:${box.h}px;text-align:center;border-radius:30px;box-sizing:border-box}</style><i id="a" style="background:#ede6da;color:#1b1a18">Book a night</i><i id="b" style="top:100px;background:#d9743f;color:#fff7ec">Book a night</i>`);
await big.evaluate(() => document.fonts.ready);
const [rest, over] = await Promise.all(['#a', '#b'].map(async s => webp(await big.locator(s).screenshot({ omitBackground: true }), .92)));
const piece = (name, w, h, shown, s, ox, oy, cx, cy, grow, pic) => {
  // the button ends up centred on (cx, cy) of the picture, grown by `grow`
  const mx = (cx - ox) / s - (box.x + box.w / 2), my = (cy - oy) / s - (box.y + box.h / 2), to = `translate(${mx.toFixed(0)}px,${my.toFixed(0)}px) scale(${grow})`;
  const at = `x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}"`, tip = `${box.x + box.w * .7}px,${box.y + box.h * .62}px`;
  svg(name, w, h, shown, 'A button lifts out of a web page and grows. A pointer moves over it and it turns orange, just like on the page.',
    `.k{transform:${to};transform-origin:${box.x + box.w / 2}px ${box.y + box.h / 2}px}.d{opacity:.5}.c{transform:translate(${tip})}` + motion(`.k{animation:k 9s infinite}.d{animation:d 9s infinite}.o{animation:o 9s infinite}.c{animation:c 9s infinite}@keyframes k{0%,8%{transform:none;animation-timing-function:cubic-bezier(.3,1.2,.5,1)}20%,86%{transform:${to};animation-timing-function:cubic-bezier(.5,0,.2,1)}95%,to{transform:none}}@keyframes d{0%,8%{opacity:0}18%,86%{opacity:.5}95%,to{opacity:0}}@keyframes o{0%,37%{opacity:0}41%,68%{opacity:1}73%,to{opacity:0}}@keyframes c{0%,24%{opacity:0;transform:translate(${box.x + box.w * 1.05}px,${box.y + box.h * 2.1}px);animation-timing-function:cubic-bezier(.4,0,.2,1)}28%{opacity:1}38%,64%{opacity:1;transform:translate(${tip});animation-timing-function:cubic-bezier(.4,0,.6,1)}76%,to{opacity:0;transform:translate(${box.x + box.w * 1.05}px,${box.y + box.h * 2.1}px)}}`),
    `<g transform="translate(${ox} ${oy}) scale(${s})"><g clip-path="url(#r)"><image width="1600" height="1000" href="${pic}"/><g class="d"><rect width="1600" height="1000" fill="#12110f"/></g><rect ${at} rx="27" fill="#2b2220" stroke="${TEXT}" stroke-opacity=".6" stroke-width="2.5" stroke-dasharray="2 8" stroke-linecap="round"/></g><g class="k"><image ${at} href="${rest}"/><image class="o" ${at} href="${over}"/><path class="c" d="M0 0l15 11-7 1-4 7z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></g></g>`,
    `<clipPath id="r"><rect width="1600" height="1000" rx="26"/></clipPath>`);
};
piece('piece.svg', 1600, 760, 838, .82, 80, 80, 1240, 420, 3.1, pageBig);
piece('piece-s.svg', 1000, 860, 400, .82, 60, 60, 765, 530, 2.8, pageSmall);

// ── Social preview, 1280×640 ──────────────────────────────────────────────
const font = f => readFileSync(join(HERE, f)).toString('base64');
const og = await browser.newPage({ viewport: { width: 1280, height: 640 } });
await og.setContent(`<style>@font-face{font-family:S;src:url(data:font/ttf;base64,${font('InstrumentSans.ttf')})}html{background:#12110f}body{margin:0;text-align:center;font:600 44px S;color:${TEXT};letter-spacing:-.02em}img{display:block;width:872px;margin:36px auto 28px;border-radius:16px}</style><img src="data:image/png;base64,${(await shot('#hero')).toString('base64')}">Reverse any website. Prove it’s 1:1.`);
await og.evaluate(() => document.fonts.ready);
await og.screenshot({ path: join(ROOT, 'brand/og-image.png') });
console.log('  og-image.png  1280×640');
await browser.close();
