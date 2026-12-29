// Pixel counter-measurement for screenshots taken under equal conditions.
// Freeze or seek animated pages before both captures; a delta is not a cause.
// Usage: node tools/pxdiff.mjs <source.png> <clone.png> [--tolerance n]
import { readFileSync } from 'node:fs';
import { emit } from './_emit.mjs';

const invalid = (reason, message) => {
  console.error(message);
  emit({ ev: 'done', cmd: 'pxdiff', ok: false, reason, err: message, exit: 2 });
  process.exitCode = 2;
};
const image = f => 'data:image/png;base64,' + readFileSync(f).toString('base64');

const compare = async (files, tolerance) => {
  let urls;
  try { urls = files.map(image); }
  catch (e) { return invalid('input', String(e.message)); }

  let browser, r;
  try {
    const { openBrowser } = await import('./_browser.mjs');
    browser = await openBrowser();
    const page = await browser.newPage();
    r = await page.evaluate(async ([sa, sb]) => {
      const load = async s => { const i = new Image(); i.src = s; await i.decode(); return i; };
      const [ia, ib] = await Promise.all([load(sa), load(sb)]);
      if (ia.width !== ib.width || ia.height !== ib.height)
        return { sizeMismatch: [ia.width, ia.height, ib.width, ib.height] };
      const px = im => {
        const c = Object.assign(document.createElement('canvas'), { width: im.width, height: im.height });
        const ctx = c.getContext('2d');
        ctx.drawImage(im, 0, 0);
        return ctx.getImageData(0, 0, im.width, im.height).data;
      };
      const a = px(ia), b = px(ib);
      let n = 0, worst = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      for (let i = 0; i < a.length; i += 4) {
        const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]),
          Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3]));
        if (!d) continue;
        n++;
        if (d > worst) worst = d;
        const q = i / 4, x = q % ia.width, y = (q / ia.width) | 0;
        if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
      }
      return { w: ia.width, h: ia.height, differing: n, total: a.length / 4, worst, box: x1 < 0 ? null : [x0, y0, x1, y1] };
    }, urls);
  } catch (e) {
    return invalid('comparison', String(e?.message ?? e));
  } finally {
    await browser?.close().catch(() => {});
  }

  if (r.sizeMismatch) {
    const [aw, ah, bw, bh] = r.sizeMismatch;
    emit({ ev: 'done', cmd: 'pxdiff', ok: false, reason: 'size', exit: 1 });
    console.error(`✗ Sizes differ: ${aw}×${ah} vs ${bw}×${bh}`);
    process.exitCode = 1;
    return;
  }

  const pct = (100 * r.differing / r.total).toFixed(3);
  const ok = r.worst <= tolerance;
  emit({ ev: 'row', kind: 'pxdiff', label: 'worst channel delta', source: '0', clone: String(r.worst), match: ok });
  emit({ ev: 'done', cmd: 'pxdiff', ok, differing: r.differing, pct: Number(pct), worst: r.worst, tolerance, exit: ok ? 0 : 1 });
  console.log(`\n  ${r.w}×${r.h}  ·  ${r.differing} of ${r.total} pixels differ (${pct} %)
  worst RGBA channel deviation: ${r.worst} of 255   (tolerance ${tolerance})
${ok ? '\n\x1b[32m✓ Images match within tolerance\x1b[0m\n'
     : `\n\x1b[31m✗ Difference exceeds tolerance\x1b[0m  region ${JSON.stringify(r.box)}\n`}`);
  process.exitCode = ok ? 0 : 1;
};

const [, , a, b, ...opts] = process.argv;
const byEquals = opts.find(x => x.startsWith('--tolerance='));
const i = opts.indexOf('--tolerance');
const raw = byEquals !== undefined ? byEquals.slice('--tolerance='.length) : i < 0 ? '8' : opts[i + 1];
const tolerance = Number(raw);
if (!a || !b || a.startsWith('--') || b.startsWith('--'))
  invalid('usage', 'usage: node tools/pxdiff.mjs <a.png> <b.png> [--tolerance n]');
else if (!raw?.trim() || !Number.isFinite(tolerance) || tolerance < 0)
  invalid('usage', '--tolerance must be a finite number >= 0');
else await compare([a, b], tolerance);
