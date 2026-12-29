// Motion probe: reads the animation layer a page actually ships, instead of
// eyeballing it. Same rule as everything else here — measure, do not assume.
//
// Usage: node tools/motion.mjs <url> [outDir]
//
// Reports the transition and animation timing functions in use with their
// durations and how often each pair occurs, plus which motion libraries are
// present. Runs against any URL, including a local clone, so the motion layer
// can be counter-measured like everything else.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { emit, VERBOSE } from './_emit.mjs';
import { openBrowser, failWith } from './_browser.mjs';

failWith('motion');

const URL_ = process.argv[2];
const OUT = process.argv[3];
if (!URL_) { console.error('usage: node tools/motion.mjs <url> [outDir]'); process.exit(2); }

const probe = () => {
  const seen = new Map();
  const bump = (kind, ease, ms) => {
    // Zero durations are default declarations, not timed motion.
    if (!Number.isFinite(ms) || ms <= 0) return;
    const k = `${kind}|${ease}|${ms}`;
    seen.set(k, (seen.get(k) ?? 0) + 1);
  };
  const cssList = value => {
    const entries = [];
    let start = 0, depth = 0, quote = '';
    for (let i = 0; i < value.length; i++) {
      const ch = value[i];
      if (ch === '\\') { i++; continue; }
      if (quote) { if (ch === quote) quote = ''; continue; }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === ',' && depth === 0) {
        entries.push(value.slice(start, i).trim());
        start = i + 1;
      }
    }
    if (value.trim()) entries.push(value.slice(start).trim());
    return entries;
  };
  const millis = token => {
    const amount = parseFloat(token);
    return Math.round(amount * (token?.endsWith('ms') ? 1 : 1000) * 1000) / 1000;
  };
  const collect = (kind, controllers, durations, eases) => {
    const ds = cssList(durations), es = cssList(eases);
    cssList(controllers).forEach((entry, i) => {
      if (entry !== 'none') bump(kind, es[i % es.length] ?? 'ease', millis(ds[i % ds.length]));
    });
  };

  for (const el of document.querySelectorAll('*')) {
    const c = getComputedStyle(el);
    collect('transition', c.transitionProperty, c.transitionDuration, c.transitionTimingFunction);
    collect('animation', c.animationName, c.animationDuration, c.animationTimingFunction);
  }

  const libs = [];
  const has = (k, label) => { try { if (k()) libs.push(label); } catch {} };
  has(() => window.gsap, 'gsap');
  has(() => window.ScrollTrigger || window.gsap?.core?.globals?.().ScrollTrigger, 'ScrollTrigger');
  has(() => window.Lenis || window.lenis, 'lenis');
  has(() => window.LocomotiveScroll, 'locomotive');
  has(() => window.THREE, 'three');
  has(() => window.Rive || window.rive, 'rive');
  has(() => window.anime, 'anime');
  has(() => window.Motion || window.motion, 'motion');

  return {
    entries: [...seen].map(([k, n]) => {
      const [kind, ease, ms] = k.split('|');
      return { kind, ease, ms: Number(ms), count: n };
    }).sort((a, b) => b.count - a.count),
    libs,
    scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
    reducedMotionRules: [...document.styleSheets].reduce((n, s) => {
      try { return n + [...s.cssRules].filter(r => String(r.conditionText ?? '').includes('prefers-reduced-motion')).length; }
      catch { return n; }
    }, 0),
    elements: document.querySelectorAll('*').length,
  };
};

const browser = await openBrowser();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => {});
await page.waitForTimeout(6000);
// Scroll once: reveal styles only exist on elements the page has already touched.
await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 3));
await page.waitForTimeout(2500);
const r = await page.evaluate(probe);
await browser.close();

const report = { url: URL_, at: new Date().toISOString(), ...r };
if (OUT) { mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, 'MOTION.json'), JSON.stringify(report, null, 2), 'utf8'); }
for (const e of r.entries.slice(0, 40)) emit({ ev: 'row', kind: 'motion', label: e.kind, source: `${e.ms}ms ${e.ease}`, clone: String(e.count), match: true });
emit({ ev: 'done', cmd: 'motion', out: OUT ?? null, distinct: r.entries.length, libs: r.libs, exit: 0 });

console.log(`motion: ${r.entries.length} distinct signatures on ${r.elements} elements · libs: ${r.libs.join(', ') || 'none on window'} · reduced-motion rules: ${r.reducedMotionRules}`);
for (const e of r.entries.slice(0, VERBOSE ? 40 : 5)) console.log(`  ${e.count}× ${e.kind} ${e.ms}ms ${e.ease}`);
