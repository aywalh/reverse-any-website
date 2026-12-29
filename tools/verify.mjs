// Verification pass: drives a page, records 404s/console errors/runtime state, shoots screenshots.
// Usage: node tools/verify.mjs <url> <outDir> [--shots] [--freeze[=ms]]
//
// --freeze pins the page clock: Date, setTimeout and requestAnimationFrame all
// come from a fake clock that only moves when we move it. An animated scene then
// renders the same frame on both sides, so screenshots become comparable at all —
// without it, source and clone are photographed at different moments of the same
// animation and differ for a reason that has nothing to do with fidelity.
// Browser loading is deferred until after validating CLI arguments.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { emit, VERBOSE } from './_emit.mjs';

const URL_ = process.argv[2];
const OUT = process.argv[3];
const SHOTS = process.argv.includes('--shots');
const FREEZE_ARG = process.argv.find(a => a === '--freeze' || a.startsWith('--freeze='));
const FREEZE = FREEZE_ARG ? Number(FREEZE_ARG.split('=')[1] ?? 3000) : 0;
const LOCAL_ONLY = process.argv.includes('--local-only');
const inputError = message => {
  console.error(message);
  emit({ ev: 'done', cmd: 'verify', ok: false, err: message, exit: 2 });
  process.exitCode = 2;
};
if (!URL_ || !OUT || OUT.startsWith('--')) {
  inputError('usage: node tools/verify.mjs <url> <outDir> [--shots] [--freeze[=ms]] [--local-only]');
} else if (FREEZE_ARG && (!Number.isFinite(FREEZE) || FREEZE <= 0)) {
  inputError('--freeze needs a finite positive number of ms');
}
let localOrigin;
if (LOCAL_ONLY && !process.exitCode) {
  try {
    const u = new URL(URL_);
    if (u.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(u.hostname) || u.username || u.password)
      throw new Error('not a literal loopback HTTP URL');
    localOrigin = u.origin;
  } catch {
    inputError('--local-only requires an HTTP URL on 127.0.0.1 or [::1]');
  }
}
const sameLocalOrigin = url => {
  try { return new URL(url).origin === localOrigin; } catch { return false; }
};
const mayRead = r => ['GET', 'HEAD'].includes(r.method()) && sameLocalOrigin(r.url());
const repairTypes = new Set(['image', 'font', 'stylesheet', 'script', 'media', 'manifest']);

const state = () => ({
  title: document.title,
  htmlClass: document.documentElement.className,
  scrollHeight: document.documentElement.scrollHeight,
  // A page whose html/body cannot overflow does not scroll at all — what looks
  // like scrolling is the page driving a canvas from wheel events. Without this
  // flag a scrollHeight equal to the viewport reads as "a short page", and the
  // 21-step scroll walk below silently measures the same frame 21 times.
  scrollLocked: ['hidden', 'clip'].includes(getComputedStyle(document.documentElement).overflowY)
             || ['hidden', 'clip'].includes(getComputedStyle(document.body).overflowY)
             || getComputedStyle(document.body).position === 'fixed',
  scrollY: Math.round(window.scrollY),
  canvases: [...document.querySelectorAll('canvas')].map(c => ({ w: c.width, h: c.height, cls: c.className })),
  // Is the WebGL scene actually drawing, or is it a blank canvas?
  canvasNonBlank: [...document.querySelectorAll('canvas')].map(c => {
    try {
      const t = document.createElement('canvas'); t.width = 40; t.height = 40;
      t.getContext('2d').drawImage(c, 0, 0, 40, 40);
      const d = t.getContext('2d').getImageData(0, 0, 40, 40).data;
      const lo = [255, 255, 255, 255], hi = [0, 0, 0, 0];
      for (let i = 0; i < d.length; i += 4) {
        for (let ch = 0; ch < 4; ch++) {
          const v = d[i + ch];
          if (v < lo[ch]) lo[ch] = v;
          if (v > hi[ch]) hi[ch] = v;
        }
      }
      return Math.max(...hi.map((v, ch) => v - lo[ch])); // 0 = flat, not proof of blank
    } catch { return -1; }
  }),
  // Did the page build anything at all? An app that never boots reports zero
  // canvases, zero images and zero fonts — indistinguishable from a page that
  // simply has none, unless the emptiness itself is recorded.
  nodes: document.querySelectorAll('*').length,
  textLength: (document.body.innerText || '').replace(/\s+/g, '').length,
  imagesTotal: document.images.length,
  imagesLoaded: [...document.images].filter(i => i.complete && i.naturalWidth > 0).length,
  videos: [...document.querySelectorAll('video')].map(v => ({ src: v.currentSrc, ready: v.readyState })),
  sections: [...document.querySelectorAll('.section, section, [id]')].filter(e => e.id).map(e => e.id).slice(0, 60),
  fonts: [...(document.fonts || [])].filter(f => f.status === 'loaded').map(f => f.family),
});

let browser;
const run = async () => {
  emit({ ev: 'phase', name: 'verify', status: 'start', url: URL_ });
  mkdirSync(OUT, { recursive: true });
  const { openBrowser, freezeClock } = await import('./_browser.mjs');
  const args = [];
  // Extra flags mean a browser of its own, never the shared one.
  if (LOCAL_ONLY) args.push('--disable-background-networking', '--dns-prefetch-disable',
    '--no-pings', '--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
  browser = await openBrowser(args);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 },
    ...(LOCAL_ONLY ? { offline: true, serviceWorkers: 'block' } : {}) });
  const errors = [], warnings = [], failed = [], notFound = [], blocked = [];
  const repairCandidates = new Map(), policyBlocked = [];
  if (LOCAL_ONLY) {
    // The browsing context is offline; only this broker supplies requested local
    // resources. A redirect must never escape the broker into a browser follow.
    // This constrains observed page traffic, not the operating system as a whole.
    await ctx.routeWebSocket('**/*', ws => ws.close({ code: 1008, reason: 'Local-only verification' }));
    await ctx.route('**/*', async route => {
      const request = route.request();
      let response;
      try {
        if (!mayRead(request)) {
          policyBlocked.push({ url: request.url(), reason: 'origin-or-method' });
          return await route.abort('blockedbyclient');
        }
        response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15000 });
        if (response.status() >= 300 && response.status() < 400) {
          policyBlocked.push({ url: request.url(), reason: 'redirect' });
          return await route.abort('blockedbyclient');
        }
        await route.fulfill({ response });
      } catch {
        await route.abort('failed').catch(() => {});
      } finally {
        await response?.dispose().catch(() => {});
      }
    });
  }
  const page = await ctx.newPage();
  page.on('console', m => {
    const t = m.text().slice(0, 400);
    // The guard reports every off-origin request it stopped. Without capturing it
    // here you cannot tell a clone that is missing an asset from one that was
    // forbidden to load it — the two look identical from the outside.
    if (t.startsWith('[parity] blocked ')) { blocked.push(t.slice(17)); return; }
    if (m.type() === 'error') errors.push(t);
    else if (m.type() === 'warning') warnings.push(t);
  });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + String(e).slice(0, 400)));
  page.on('requestfailed', r => failed.push({ url: r.url(), err: r.failure()?.errorText }));
  page.on('response', r => {
    if (r.status() < 400) return;
    const finding = { url: r.url(), status: r.status() };
    notFound.push(finding);
    const req = r.request();
    if (LOCAL_ONLY && finding.status === 404 && mayRead(req) && !req.isNavigationRequest() &&
        repairTypes.has(req.resourceType())) repairCandidates.set(finding.url, finding);
  });
  const screenshot = async (mark, pct) => {
    const path = join(OUT, pct === undefined ? `${mark}.png` : `scroll-${pct}.png`);
    try {
      await page.screenshot({ path, timeout: 90000 });
      emit({ ev: 'shot', mark, ...(pct !== undefined ? { pct } : {}), path });
    } catch (e) {
      errors.push(`shot: ${mark}: ${e.message}`);
    }
  };

  // The only time that passes under a frozen clock is the time handed out here,
  // so every wait after a change has to hand out some or nothing repaints.
  if (FREEZE) await freezeClock(page);
  const settle = async (ms, virtual = 300) => {
    await page.waitForTimeout(ms);
    if (FREEZE) await page.clock.runFor(virtual);
  };

  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => {});
  await settle(8000, FREEZE);
  const initial = await page.evaluate(state);
  emit({ ev: 'phase', name: 'verify', status: 'loaded', title: initial.title, scrollHeight: initial.scrollHeight, canvases: initial.canvases.length });
  if (SHOTS) await screenshot('desktop-top');

  // Walk the whole page so late preload phases fire and expose their own 404s.
  const marks = [];
  for (let i = 0; i <= 20; i++) {
    await page.mouse.move(700 + (i * 13) % 300, 400 + (i * 7) % 200);
    // The current height, not the one at load: a page that grows while scrolling
    // would otherwise never be walked to its end.
    await page.evaluate(f => window.scrollTo(0, Math.round((document.documentElement.scrollHeight - innerHeight) * f)), i / 20);
    await settle(700);
    if (i % 5 === 0) {
      marks.push({ pct: i * 5, ...(await page.evaluate(state)) });
      if (SHOTS) await screenshot(String(i * 5), i * 5);
    }
  }
  await settle(3000);
  const afterScroll = await page.evaluate(state);

  await page.evaluate(() => window.scrollTo(0, 0));
  await settle(2000);
  await page.setViewportSize({ width: 390, height: 844 });
  await settle(4000, 1000);
  if (SHOTS) await screenshot('mobile-top');
  const mh = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y <= mh; y += 1200) { await page.evaluate(v => window.scrollTo(0, v), y); await settle(500); }
  await settle(2000);
  const mobile = await page.evaluate(state);

  const report = {
    url: URL_, at: new Date().toISOString(), freeze: FREEZE || null,
    initial, afterScroll, mobile, marks,
    counts: { errors: errors.length, warnings: warnings.length, failed: failed.length, http4xx5xx: notFound.length, blocked: blocked.length },
    blocked: [...new Set(blocked)],
    errors: [...new Set(errors)], failed, notFound: [...new Map(notFound.map(n => [n.url, n])).values()],
    ...(LOCAL_ONLY ? { localOnly: true, policyBlocked, repairCandidates: [...repairCandidates.values()] } : {}),
  };
  writeFileSync(join(OUT, 'missing.txt'), report.notFound.concat(failed.map(f => ({ url: f.url }))).map(n => n.url).join('\n'), 'utf8');
  writeFileSync(join(OUT, 'VERIFY.json'), JSON.stringify(report, null, 2), 'utf8');
  emit({ ev: 'done', cmd: 'verify', out: OUT, counts: report.counts,
         notFound: report.notFound.length, scrollHeight: initial.scrollHeight, exit: 0 });
  console.log(`verify: scrollHeight ${initial.scrollHeight} · images ${afterScroll.imagesLoaded}/${afterScroll.imagesTotal} · canvases ${initial.canvases.length} ${JSON.stringify(afterScroll.canvasNonBlank)} · fonts ${initial.fonts.length} · errors ${errors.length} · failed ${failed.length} · http>=400 ${report.notFound.length}`);
  const top = (list, label) => {
    const n = VERBOSE ? 50 : 3;
    for (const line of list.slice(0, n)) console.log('  ' + label + ' ' + (VERBOSE ? line : line.slice(0, 160)));
    if (list.length > n) console.log(`  … ${list.length - n} more in ${join(OUT, 'VERIFY.json')}`);
  };
  top(report.notFound.map(n => n.status + ' ' + n.url), 'missing');
  top(report.errors, 'error');
};
if (!process.exitCode) await run().catch(e => {
  const message = String(e?.message ?? e).split('\n')[0];
  console.error('✗ verify: ' + message);
  emit({ ev: 'done', cmd: 'verify', ok: false, err: message.slice(0, 300), exit: 1 });
  process.exitCode = 1;
}).finally(async () => {
  await browser?.close().catch(() => {});
});
