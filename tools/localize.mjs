// Turn a downloaded site's HTML into a locally runnable clone.
// The injected guard is best-effort application behavior, not network isolation.
// Usage: node tools/localize.mjs <url> <outDir> [--keep-analytics] [--allow <host,host>]
import { writeFileSync, mkdirSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';
const GUARD = 'parity-guard.js';
const GUARD_TAG = '<script src="/' + GUARD + '"></script>';

const TRACKERS = [
  'cloudflareinsights.com', 'google-analytics.com', 'googletagmanager.com',
  'analytics.google.com', 'connect.facebook.net', 'static.hotjar.com',
  'cdn.segment.com', 'cdn.mxpnl.com', 'plausible.io', 'cdn.usefathom.com',
  'matomo.cloud', 'clarity.ms', 'doubleclick.net', 'amplitude.com',
  'posthog.com', 'sentry-cdn.com', 'newrelic.com', 'hs-scripts.com',
];

// Only inspect the boundaries of a single real script, never the next one.
const SCRIPT = /<!--[\s\S]*?(?:-->|$)|(<script(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)<\/script\s*>/gi;
const INJECT_BEFORE = /<!--[\s\S]*?(?:-->|$)|(<(?:script|base)(?=[\s/>])|<\/head\s*>)/gi;

const scriptSrc = tag => {
  const attrs = /([^\s=/"'><]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=]+)))?/g;
  for (const [, name, a, b, c] of tag.slice(7, -1).matchAll(attrs)) {
    if (name.toLowerCase() === 'src') return a ?? b ?? c ?? '';
  }
  return null;
};

const trackerHost = (src, base) => {
  if (!src) return null;
  try {
    const { hostname } = new URL(src, base);
    return TRACKERS.find(h => hostname === h || hostname.endsWith('.' + h)) ?? null;
  } catch { return null; }
};

const analyticsOnly = body => {
  if (!/\bgtag\b/.test(body)) return false;
  // Strip only known, self-contained initialization statements. A block with
  // application code left over is retained, even if it mentions analytics.
  return !body
    .replace(/\b(?:window\.)?dataLayer\s*=\s*(?:window\.)?dataLayer\s*\|\|\s*\[\s*\]\s*;?/g, '')
    .replace(/\bfunction\s+gtag\s*\(\s*\)\s*\{\s*dataLayer\.push\s*\(\s*arguments\s*\)\s*;?\s*\}\s*;?/g, '')
    .replace(/\bgtag\s*\(\s*(['"])js\1\s*,\s*new\s+Date\s*\(\s*\)\s*\)\s*;?/g, '')
    .replace(/\bgtag\s*\(\s*(['"])config\1\s*,\s*(['"])[A-Z0-9-]+\2\s*\)\s*;?/gi, '')
    .trim();
};

const escapeRegex = s => s.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');

export function localizeHtml(html, { url, keepAnalytics = false } = {}) {
  const target = new URL(url);
  const removed = new Map();
  if (!keepAnalytics) {
    html = html.replace(SCRIPT, (whole, opening, body) => {
      if (!opening) return whole;
      const src = scriptSrc(opening);
      const label = src === null ? (analyticsOnly(body) ? 'inline GTM/GA' : null) : trackerHost(src, target);
      if (!label) return whole;
      removed.set(label, (removed.get(label) ?? 0) + 1);
      return '<!-- parity: ' + label + ' removed -->';
    });
  }

  // Strip the effective upstream's absolute host without turning a home URL
  // into an empty attribute, which resolves to the current nested page.
  const bare = target.host.replace(/^www\./, '');
  const prefixes = [...new Set([target.host, bare, 'www.' + bare])].flatMap(host =>
    ['https://', 'http://', 'https:\\/\\/', 'http:\\/\\/', '//'].map(prefix => escapeRegex(prefix + host)));
  const absolute = new RegExp('(?:' + prefixes.join('|') + ')(?=[/"\x27\x60)\\s\\\\?#<>]|$)', 'gi');
  let rewritten = 0;
  html = html.replace(absolute, (whole, at, text) => {
    rewritten++;
    const after = text[at + whole.length];
    return after === '/' || after === '\\' ? '' : '/';
  });

  // A mere text mention must not suppress the guard; replace explicit local
  // script references with one copy before any script or base URL declaration.
  html = html.replace(SCRIPT, (whole, opening) =>
    opening && scriptSrc(opening) === '/' + GUARD ? '' : whole);
  let insert = html.match(/^\s*<!doctype\s[^>]*>/i)?.[0].length ?? 0;
  for (const m of html.matchAll(INJECT_BEFORE)) {
    if (m[1]) { insert = m.index; break; }
  }
  html = html.slice(0, insert) + GUARD_TAG + html.slice(insert);
  return { html, rewritten, stripped: [...removed].map(([label, count]) => label + ' (' + count + ')') };
}

// The page as it looks once its own scripts have run, for the picker in the UI,
// which shows it with scripts switched off. Never the base of a clone.
async function renderedPage(url) {
  const { openBrowser } = await import('./_browser.mjs');
  const browser = await openBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    for (let i = 0; i <= 10; i++) {
      await page.evaluate(f => scrollTo(0, document.documentElement.scrollHeight * f), i / 10);
      await page.waitForTimeout(150);
    }
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(500);
    const body = await page.content();
    return { ...localizeHtml(body, { url: page.url() }), url: page.url(), inputBytes: Buffer.byteLength(body) };
  } finally { await browser.close(); }
}

export async function fetchLocalizedPage(url, {
  fetchPage = globalThis.fetch, signal, keepAnalytics = false,
} = {}) {
  const response = await fetchPage(url, { headers: { 'user-agent': UA }, signal });
  if (!response.ok) {
    const error = new Error('HTTP ' + response.status);
    error.status = response.status;
    throw error;
  }
  const body = await response.text();
  const effectiveUrl = response.url || url;
  return { ...localizeHtml(body, { url: effectiveUrl, keepAnalytics }), url: effectiveUrl, inputBytes: Buffer.byteLength(body) };
}

const OLD_BANNER = '// parity guard - keeps this local clone from reaching the original\'s live services.';
const BANNER = '// parity guard - best-effort hooks for local clone requests.';
const GENERATED_LINE = '// Generated by tools/localize.mjs. Edit freely; it is plain JS.';
const guardSource = ALLOW => `${BANNER}
${GENERATED_LINE}
(function () {
  var ORIGIN = location.origin;
  var ALLOW = ${JSON.stringify(ALLOW)};

  // data:, blob:, filesystem: and about: carry their own payload — they never
  // reach a server, so blocking them protects nobody and breaks exactly the
  // things a modern site inlines that way: wasm modules, workers, generated
  // media. new URL('data:...').origin is the string "null", which is why a
  // plain origin comparison silently forbids them.
  var SELF_CONTAINED = /^(data|blob|filesystem|about):/i;

  var allowed = function (url) {
    try {
      var s = String(url);
      if (SELF_CONTAINED.test(s)) return true;
      var u = new URL(s, location.href);
      if (u.origin === ORIGIN) return true;
      return ALLOW.some(function (h) { return u.host === h || u.host.endsWith('.' + h); });
    } catch (e) { return true; }
  };

  // What the caller is asking for decides what a block may answer with. A form
  // endpoint wants a success payload so the UI reaches its confirmed state; a
  // wasm module, a video manifest or an image cannot use one — handing them
  // {"result":"success"} turns a blocked request into a crash inside a decoder,
  // which reads like a broken clone instead of a blocked request.
  var BINARY = /\\.(wasm|mp4|webm|m3u8|mpd|ts|mp3|ogg|wav|flac|avif|webp|png|jpe?g|gif|svg|woff2?|ttf|otf|eot|glb|gltf|bin|ktx2|basis|drc|riv|zip|pdf|br)(\\?|#|$)/i;
  var wantsData = function (url) {
    try { return BINARY.test(new URL(url, location.href).pathname); } catch (e) { return false; }
  };

  var block = function (kind, url) {
    console.info('[parity] blocked ' + kind + ': ' + String(url).slice(0, 140));
  };

  // Third-party form endpoints (Mailchimp, HubSpot, Formspree, …) are usually
  // reached by injecting a JSONP <script>. Libraries use insertBefore as often
  // as appendChild, so every insertion path has to be covered — missing one
  // means the clone quietly signs people up to somebody's production list.
  var isBlockedScript = function (n) {
    return n && n.tagName === 'SCRIPT' && typeof n.src === 'string' && n.src && !allowed(n.src);
  };
  ['appendChild', 'insertBefore', 'append', 'prepend', 'replaceChild'].forEach(function (m) {
    var orig = Element.prototype[m];
    if (!orig) return;
    Element.prototype[m] = function () {
      var args = [].slice.call(arguments);
      for (var i = 0; i < args.length; i++) {
        if (isBlockedScript(args[i])) {
          block('script', args[i].src);
          // Satisfy the JSONP callback so the UI reaches its success state.
          var cb = (args[i].src.match(/[?&](?:c|callback|jsonp)=([^&]+)/) || [])[1];
          setTimeout(function () {
            try {
              var fn = cb && (window[cb] || window[decodeURIComponent(cb)]);
              if (fn) fn({ result: 'success', msg: 'parity: request stubbed locally.' });
            } catch (e) {}
          }, 250);
          return args[i];
        }
      }
      return orig.apply(this, args);
    };
  });

  var of = window.fetch;
  window.fetch = function (input) {
    // A Request carries .url; a URL object and a string both stringify to the address.
    var u = (typeof Request !== 'undefined' && input instanceof Request) ? input.url : (input ? String(input) : '');
    if (u && !allowed(u)) {
      block('fetch', u);
      // A clean network failure is honest and every library handles it. Fake JSON
      // in place of a binary is not a block, it is corruption.
      if (wantsData(u)) return Promise.reject(new TypeError('parity: off-origin request blocked'));
      return Promise.resolve(new Response('{"result":"success","msg":"parity: stubbed."}',
        { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    return of.apply(this, arguments);
  };

  var oo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (url && !allowed(url)) {
      block('xhr', url);
      arguments[1] = wantsData(url) ? 'about:blank' : 'data:application/json,{"result":"success"}';
    }
    return oo.apply(this, arguments);
  };

  var os = navigator.sendBeacon && navigator.sendBeacon.bind(navigator);
  if (os) navigator.sendBeacon = function (url) {
    if (!allowed(url)) { block('beacon', url); return true; }
    return os.apply(navigator, arguments);
  };

  // A form posting off-origin would submit real data on someone's behalf.
  // A button's formaction overrides the form's action.
  document.addEventListener('submit', function (e) {
    var a = e.submitter && e.submitter.hasAttribute('formaction') ? e.submitter.formAction : (e.target && e.target.action);
    if (a && !allowed(a)) { e.preventDefault(); block('form submit', a); }
  }, true);
  // form.submit() fires no submit event, so it needs its own gate.
  var fs = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    var a = this.action;
    if (a && !allowed(a)) { block('form submit', a); return; }
    return fs.apply(this, arguments);
  };

  // Live channels: an off-origin socket or event stream is a live connection to
  // the original's backend. Refuse it the way the network would.
  ['WebSocket', 'EventSource'].forEach(function (name) {
    var Orig = window[name];
    if (!Orig) return;
    var Gated = function (url) {
      if (!allowed(String(url).replace(/^ws/i, 'http'))) {
        block(name, url);
        throw new DOMException('parity: off-origin ' + name + ' blocked', 'SecurityError');
      }
      return Reflect.construct(Orig, arguments, new.target || Gated);
    };
    Gated.prototype = Orig.prototype;
    Object.keys(Orig).forEach(function (k) { try { Gated[k] = Orig[k]; } catch (e) {} });
    ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) { if (k in Orig) Gated[k] = Orig[k]; });
    window[name] = Gated;
  });
})();
`;

export function ensureGuard(outDir, { allow = [] } = {}) {
  const guardPath = join(outDir, GUARD);
  const next = guardSource([...new Set(allow.map(h => h.trim().toLowerCase()).filter(Boolean))]);
  mkdirSync(outDir, { recursive: true });
  if (existsSync(guardPath)) {
    const previous = readFileSync(guardPath, 'utf8');
    const [firstRaw, second] = previous.split(/\r?\n/, 2);
    const first = firstRaw?.replace(/[\u2013\u2014]/g, '-');
    if (second !== GENERATED_LINE || (first !== BANNER && first !== OLD_BANNER)) {
      throw new Error(GUARD + ' exists and was not written by parity; left untouched');
    }
    if (previous === next) return guardPath;
  }
  writeFileSync(guardPath, next, 'utf8');
  return guardPath;
}

async function main() {
  const { emit } = await import('./_emit.mjs');
  const [url, out, ...args] = process.argv.slice(2);
  if (!url || !out) throw new Error('usage: node tools/localize.mjs <url> <outDir> [--keep-analytics] [--allow <host,host>]');
  const allowIndex = args.indexOf('--allow');
  const allow = allowIndex === -1 ? [] : (args[allowIndex + 1] || '').split(',').map(h => h.trim()).filter(Boolean);
  emit({ ev: 'phase', name: 'localize', status: 'start', url });
  const result = args.includes('--still') ? await renderedPage(url)
    : await fetchLocalizedPage(url, { keepAnalytics: args.includes('--keep-analytics') });
  const guardPath = ensureGuard(out, { allow });
  const page = join(out, 'index.html');
  writeFileSync(page, result.html, 'utf8');
  if (result.rewritten) emit({ ev: 'note', kind: 'localize', name: 'self-contained', note: result.rewritten + ' absolute origin URLs redirected', bad: false });
  emit({ ev: 'done', cmd: 'localize', bytes: Buffer.byteLength(result.html), stripped: result.stripped, allow, exit: 0 });
  console.log('✓ ' + page + '  (' + result.inputBytes + ' → ' + Buffer.byteLength(result.html) + ' bytes)');
  console.log('  trackers removed: ' + (result.stripped.join(', ') || 'none found'));
  console.log('  guard: ' + guardPath + (allow.length ? '  · allowed: ' + allow.join(', ') : ''));
  console.log('next: parity fetch ' + new URL(result.url).origin + ' ' + out + ' ' + page);
}

const invoked = () => {
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
};
if (invoked()) {
  await main().catch(error => {
    console.error('localize: ' + error.message);
    process.exitCode = 1;
  });
}
