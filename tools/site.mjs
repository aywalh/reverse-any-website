// A website as one entry for another app (Inspo): fetched once, then everything is on disk.
// Usage: node tools/site.mjs <url> --out <dir> [--no-clone] [--json]
//
// Writes into <dir>:
//   desktop.jpg (1280×800, the cover)  desktop-full.jpg  mobile.jpg (390×844)
//   scroll.webm   the page scrolled top to bottom, recorded
//   frames/NN.jpg 12 small pictures along that scroll (hover previews)
//   clone/        an offline copy (parity localize + fetch), unless --no-clone
//   scan.json     what the copy is made of (parity scan --interact), unless --no-clone
//   entry.json    what it is: url, title, colours, fonts, the files above
// With --json every step is one line {ev:"step", msg} and the last one {ev:"done", entry}.
import { chromium, devices } from 'playwright';
import { writeFileSync, mkdirSync, renameSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { emit, JSON_MODE } from './_emit.mjs';

const args = process.argv.slice(2);
const URL_ = args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--out');
const OUT = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
if (!URL_ || !OUT) {
  console.error('usage: node tools/site.mjs <url> --out <dir> [--no-clone] [--json]');
  process.exit(2);
}
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const step = msg => { emit({ ev: 'step', msg }); if (!JSON_MODE) console.error(msg); };
mkdirSync(join(OUT, 'frames'), { recursive: true });

// In the page: what it says it is, and the colours and fonts it really shows, weighted by how much.
const probe = () => {
  const meta = n => document.querySelector(`meta[name="${n}"], meta[property="${n}"]`)?.content || '';
  const abs = u => { try { return u ? new URL(u, location.href).href : ''; } catch { return ''; } };
  const rgb = s => { const m = s && s.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/); return m && (m[4] === undefined || +m[4] > 0.5) ? [+m[1], +m[2], +m[3]] : null; };
  const colors = new Map(), fonts = new Map();
  const add = (map, k, w, extra) => { const e = map.get(k) || { w: 0, ...extra }; e.w += w; map.set(k, e); return e; };
  const vw = innerWidth, vh = innerHeight;
  const els = [...document.querySelectorAll('body, body *')].slice(0, 6000);
  for (const e of els) {
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const cs = getComputedStyle(e);
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
    const bg = rgb(cs.backgroundColor);
    if (bg) add(colors, bg.join(','), Math.min(r.width, vw) * Math.min(r.height, vh * 2));
    const own = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(' ');
    if (own.length) {
      const fs = parseFloat(cs.fontSize) || 16;
      const fg = rgb(cs.color);
      if (fg) add(colors, fg.join(','), own.length * fs * fs * 0.6);
      const fam = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
      const f = add(fonts, fam, own.length, { weights: new Set(), sizes: new Set() });
      f.weights.add(cs.fontWeight); f.sizes.add(Math.round(fs));
    }
  }
  const body = rgb(getComputedStyle(document.body).backgroundColor) || rgb(getComputedStyle(document.documentElement).backgroundColor);
  if (body) add(colors, body.join(','), vw * vh);
  const tot = m => [...m.values()].reduce((a, e) => a + e.w, 0) || 1;
  // close colours count as one (the strongest keeps its value)
  const merged = [];
  for (const [k, e] of [...colors].sort((a, b) => b[1].w - a[1].w)) {
    const c = k.split(',').map(Number);
    const near = merged.find(m => Math.hypot(m.c[0] - c[0], m.c[1] - c[1], m.c[2] - c[2]) < 18);
    if (near) near.w += e.w; else merged.push({ c, w: e.w });
  }
  const ct = tot(colors), ft = tot(fonts);
  const hex = c => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
  const loaded = [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/["']/g, ''));
  return {
    title: document.title, description: meta('description') || meta('og:description'),
    image: abs(meta('og:image')), icon: abs(document.querySelector('link[rel~="icon"]')?.getAttribute('href') || '/favicon.ico'),
    lang: document.documentElement.lang, scrollHeight: document.documentElement.scrollHeight,
    colors: merged.slice(0, 10).map(m => ({ hex: hex(m.c), share: +(m.w / ct).toFixed(4) })),
    fonts: [...fonts].sort((a, b) => b[1].w - a[1].w).slice(0, 6).map(([family, e]) => ({
      family, share: +(e.w / ft).toFixed(3), loaded: loaded.includes(family),
      weights: [...e.weights].sort(), sizes: [...e.sizes].sort((a, b) => a - b),
    })),
  };
};

const open = async (page, url) => {
  try { await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 }); }
  catch { await page.goto(url, { waitUntil: 'load', timeout: 45000 }); }
  await page.waitForTimeout(1500);
};

// every same-origin file the browser really loaded: the offline copy fetches these too
const loaded = new Set();
const watch = (pg) => pg.on('requestfinished', r => { try { const u = new URL(r.url()); if (u.origin === new URL(URL_).origin) loaded.add(u.pathname); } catch {} });
const entry = { kind: 'website', url: URL_, at: new Date().toISOString(), cover: 'desktop.jpg', shots: {}, frames: [] };
const browser = await chromium.launch();
try {
  // desktop: the cover, the whole page, then the scroll, recorded
  step('Opening the page');
  const vdir = join(OUT, '.video');
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, recordVideo: { dir: vdir, size: { width: 1280, height: 800 } } });
  const page = await ctx.newPage();
  watch(page);
  await open(page, URL_);
  Object.assign(entry, await page.evaluate(probe));
  entry.url = page.url();
  step('Pictures');
  await page.screenshot({ path: join(OUT, 'desktop.jpg'), type: 'jpeg', quality: 85 });
  entry.shots.desktop = 'desktop.jpg';
  const full = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.screenshot({ path: join(OUT, 'desktop-full.jpg'), type: 'jpeg', quality: 80, fullPage: true, clip: { x: 0, y: 0, width: 1280, height: Math.min(full, 16000) } }).catch(() => {});
  if (existsSync(join(OUT, 'desktop-full.jpg'))) entry.shots.desktopFull = 'desktop-full.jpg';
  step('Scrolling through it');
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(600);
  const max = Math.max(0, full - 800);
  const secs = Math.min(14, Math.max(4, max / 800 * 1.1));
  const steps = Math.round(secs * 30);
  for (let i = 1, next = 0; i <= steps; i++) {
    const t = i / steps, e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    await page.evaluate(y => scrollTo(0, y), Math.round(max * e));
    await page.waitForTimeout(1000 / 30);
    if (t >= next / 11 && entry.frames.length < 12) {
      const f = `frames/${String(entry.frames.length).padStart(2, '0')}.jpg`;
      await page.screenshot({ path: join(OUT, f), type: 'jpeg', quality: 70, scale: 'css' });
      entry.frames.push(f);
      next++;
    }
  }
  await page.waitForTimeout(800);
  await ctx.close();
  const vid = readdirSync(vdir).find(f => f.endsWith('.webm'));
  if (vid) { renameSync(join(vdir, vid), join(OUT, 'scroll.webm')); entry.recording = 'scroll.webm'; }
  rmSync(vdir, { recursive: true, force: true });
  // a phone
  step('On a phone');
  const mctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await mctx.newPage();
  watch(m);
  await open(m, URL_);
  await m.screenshot({ path: join(OUT, 'mobile.jpg'), type: 'jpeg', quality: 85 });
  entry.shots.mobile = 'mobile.jpg';
  await mctx.close();
} catch (e) {
  entry.error = String(e?.message ?? e).split('\n')[0];
} finally {
  await browser.close();
}

// the offline copy: later studies and Inside run on it, nothing goes online again
if (!entry.error && !args.includes('--no-clone')) {
  step('Keeping an offline copy');
  const parity = join(ROOT, 'bin', 'parity.mjs');
  const run = (...a) => spawnSync(process.execPath, [parity, ...a], { encoding: 'utf8', timeout: 300000 });
  const clone = join(OUT, 'clone');
  const l = run('localize', entry.url, clone);
  const origin = new URL(entry.url).origin;
  const list = join(OUT, '.loaded.txt');
  writeFileSync(list, [...loaded].join('\n'));
  const f = l.status === 0 ? run('fetch', origin, clone, join(clone, 'index.html'), list) : null;
  rmSync(list, { force: true });
  if (l.status === 0 && existsSync(join(clone, 'index.html'))) {
    entry.clone = 'clone';
    if (f && f.status !== 0) entry.cloneNote = (f.stderr || f.stdout || '').trim().split('\n').pop();
    // what the page is made of, read from the offline copy (Inspo's "Inside" and "Page")
    step('Looking inside');
    const sc = run('scan', clone, '--out', join(OUT, 'scan.json'), '--interact');
    if (sc.status === 0 && existsSync(join(OUT, 'scan.json'))) entry.scan = 'scan.json';
    else entry.scanNote = (sc.stderr || sc.stdout || 'scan failed').trim().split('\n').pop();
  } else {
    entry.cloneError = ((l.stderr || l.stdout || 'localize failed').trim().split('\n').pop());
  }
}

writeFileSync(join(OUT, 'entry.json'), JSON.stringify(entry, null, 2));
emit({ ev: 'done', entry: join(OUT, 'entry.json') });
if (!JSON_MODE) console.log(JSON.stringify({ entry: join(OUT, 'entry.json'), error: entry.error ?? null }));
process.exit(entry.error ? 1 : 0);
