// Responsive sweep across widths incl. intermediate sizes, for source or clone.
// Usage: node tools/responsive.mjs <url> <outDir>
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { emit, detail } from './_emit.mjs';
import { openBrowser, failWith } from './_browser.mjs';

failWith('responsive');

const URL_ = process.argv[2], OUT = process.argv[3];
if (!URL_ || !OUT) { console.error('usage: node tools/responsive.mjs <url> <outDir>'); process.exit(2); }
mkdirSync(OUT, { recursive: true });
const WIDTHS = [1920, 1600, 1440, 1280, 1024, 900, 834, 768, 700, 600, 500, 430, 390, 375, 320];

const probe = () => {
  const de = document.documentElement;
  const banner = 'header, [role~="banner"]';
  const navigation = 'nav, [role~="navigation"]';
  const nav = document.querySelector('#site-header-nav');
  const burger = document.querySelector('#site-header-mobile-btn');
  const semanticNavs = nav ? [] : [...document.querySelectorAll(navigation)];
  const headerNavs = semanticNavs.filter(e => e.closest(banner));
  const navs = nav ? [nav] : headerNavs.length ? headerNavs : semanticNavs;
  const menus = burger ? [burger] : [...document.querySelectorAll(
    'button[aria-controls], [role~="button"][aria-controls], button[aria-expanded][aria-label], [role~="button"][aria-expanded][aria-label]',
  )].filter(e => {
    const targets = (e.getAttribute('aria-controls') ?? '').trim().split(/\s+/);
    if (targets.some(id => {
      const node = id && document.getElementById(id);
      return node && (node.matches(navigation + ', [role~="menu"]') || node.querySelector(navigation));
    })) return true;
    return !!e.closest(banner) && e.hasAttribute('aria-expanded') &&
      /\b(menu|navigation|nav)\b/i.test(e.getAttribute('aria-label') ?? '');
  });
  const vis = e => {
    const style = getComputedStyle(e);
    return style.display !== 'none' && !['hidden', 'collapse'].includes(style.visibility) &&
      e.getBoundingClientRect().width > 0;
  };
  // Null means no identifiable semantic candidate, rather than "known hidden".
  const visible = nodes => nodes.length ? nodes.some(vis) : null;
  return {
    scrollHeight: de.scrollHeight,
    overflowX: de.scrollWidth > de.clientWidth ? de.scrollWidth - de.clientWidth : 0,
    htmlClass: de.className,
    desktopNav: visible(navs), burger: visible(menus),
    heroTitleSize: (() => { const e = document.querySelector('#hero-logo-ref, #hero-top-tagline');
      return e ? getComputedStyle(e).fontSize : null; })(),
    vh: getComputedStyle(de).getPropertyValue('--vh').trim(),
  };
};

const b = await openBrowser();
const page = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errs = [];
page.on('pageerror', e => errs.push(String(e).slice(0, 120)));
await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => {});
await page.waitForTimeout(8000);

emit({ ev: 'phase', name: 'responsive', status: 'start', widths: WIDTHS });
const rows = [];
for (const w of WIDTHS) {
  await page.setViewportSize({ width: w, height: 900 });
  await page.waitForTimeout(2200);
  const r = await page.evaluate(probe);
  rows.push({ w, ...r });
  emit({ ev: 'row', kind: 'responsive', w, ...r });
  detail(`  ${String(w).padStart(4)}  h=${String(r.scrollHeight).padStart(6)}  overflowX=${r.overflowX}  nav=${r.desktopNav ? 'desktop' : '-'} burger=${r.burger ? 'yes' : '-'}  hero=${r.heroTitleSize}`);
}
writeFileSync(join(OUT, 'RESPONSIVE.json'), JSON.stringify({ url: URL_, rows, errors: errs }, null, 2), 'utf8');
emit({ ev: 'done', cmd: 'responsive', rows: rows.length, overflow: rows.filter(r => r.overflowX > 0).length, errors: errs.length, exit: 0 });
const over = rows.filter(r => r.overflowX > 0);
console.log(`responsive: ${rows.length} widths · overflow: ${over.map(r => `${r.w}px (+${r.overflowX})`).join(', ') || 'none'} · page errors: ${errs.length}`);
await b.close();
