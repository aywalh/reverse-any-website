// Same-origin asset download with bounded, incremental discovery.
import { createHash } from 'node:crypto';
import { createWriteStream, readFileSync, existsSync } from 'node:fs';
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { emit, family } from './_emit.mjs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';
const TEXT = /\.(html|css|m?js|json|webmanifest|svg)$/i;
const IMAGE = /\.(avif|jpe?g|png|webp|gif|svg|ico|bmp)$/i;
const TYPE_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/avif': '.avif', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/x-icon': '.ico', 'image/bmp': '.bmp' };
// Hashed build output: a page names one exact version, and a redeploy deletes it.
// Next, Nuxt, Astro and SvelteKit.
const BUILD_DIR = String.raw`\/(?:_next\/static|_nuxt|_astro|_app\/immutable)\/`;
const STATIC = new RegExp(BUILD_DIR);
export const BUILD_FILES = new RegExp(String.raw`(?<![\w/.:-])(?:\/[A-Za-z0-9_@%.~-]+)*` + BUILD_DIR + String.raw`[A-Za-z0-9_@%./~-]+\.[a-z\d]{2,12}`, 'gi');
const literal = /["'\x60(\\]((?:https?:\\?\/\\?\/|\/|\.{1,2}\/)[\w.%/+@~:=&?;\\-]+\.[a-z\d]{2,12}(?:\?[\w.%/+@~:=&?;\\-]*)?)(?=["'\x60)\\])/gi;
const cssRef = /(url\(\s*|@import\s+)(?:(["'])(.*?)\2|([^\s)"';]+))(\s*\))?/gi;
const htmlTag = /<(script|link|img|source|video|audio|image|use|object|embed|input)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const htmlAttr = /(\s(?:srcset|src|href|poster|data)\s*=\s*)(?:(["'])(.*?)\2|([^\s>]+))/gi;
const verifyDecode = s => s.replace(/\\\//g, '/').replace(/&amp;/gi, '&');
const hash = s => createHash('sha256').update(s).digest('hex').slice(0, 24);
const inside = (parent, path) => {
  const part = relative(parent, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
};
const meta = async path => stat(path).catch(e => {
  if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
  throw e;
});

function webUrl(input, base) {
  try {
    const url = new URL(verifyDecode(String(input)), base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    return url;
  } catch { return null; }
}

function assetRefs(text, type, handle) {
  if (type === 'html' || type === 'css') {
    text = text.replace(cssRef, (all, pre, quote, value, bare, suffix = '') => {
      const input = quote ? value : bare;
      const output = handle(input, false, true);
      return output === input ? all : pre + (quote || '') + output + (quote || '') + suffix;
    });
  }
  if (type === 'html') {
    text = text.replace(htmlTag, (tag, name) => tag.replace(htmlAttr, (all, key, quote, value, bare) => {
      const input = quote ? value : bare;
      const attr = key.trim().split(/\s|=/)[0].toLowerCase();
      const isImage = /^(img|image)$/i.test(name) || attr === 'srcset' || attr === 'poster';
      const output = attr === 'srcset' && !/\bdata:/i.test(input)
        ? input.split(',').map(p => p.replace(/^(\s*)(\S+)/, (_, ws, url) => ws + handle(url, true, true))).join(',')
        : attr === 'srcset' ? input : handle(input, isImage, true);
      return output === input ? all : key + (quote || '') + output + (quote || '');
    }));
  }
  if (type !== 'css') {
    for (const m of text.matchAll(literal)) handle(m[1], false, false);
  }
  return text;
}

async function atomic(path, data) {
  const tmp = path + '.parity-' + process.pid + '-' + hash(Math.random().toString()).slice(0, 8) + '.tmp';
  try {
    await writeFile(tmp, data, { flag: 'wx' });
    await rename(tmp, path);
  } finally { await unlink(tmp).catch(() => {}); }
}

function routeSegments(path) {
  const names = path.split('/').slice(1).map(decodeURIComponent);
  if (!names.length || names.some(part =>
    !part || part === '.' || part === '..' || /[<>:"/\\|?*\u0000-\u001f]|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error('asset path is not portable');
  }
  return names;
}

const toAssetPath = local => local.split('/').map(encodeURIComponent).join('/');
const retryDelay = (header, attempt) => {
  if (header && /^\d+(?:\.\d+)?$/.test(header)) return Number(header) * 1000;
  const at = header ? Date.parse(header) : NaN;
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 300 * (2 ** attempt);
};
async function defaultRequest(url, init) {
  for (let i = 0; ; i++) {
    const response = await fetch(url, init);
    if (i === 2 || (response.status !== 429 && response.status !== 503)) return response;
    const delay = retryDelay(response.headers.get('retry-after'), i);
    if (delay > 30000) return response;
    await response.body?.cancel().catch(() => {});
    await wait(delay, undefined, { signal: init.signal });
    if (init.signal.aborted) throw init.signal.reason;
  }
}

export function createAssetSession({
  origin, outDir, concurrency = 4, mediaHosts = [], mediaPages = [],
  request = defaultRequest, onAsset = emit, timeoutMs = 45000,
} = {}) {
  const root = resolve(outDir);
  const source = webUrl(origin);
  if (!source) throw new Error('origin must be an HTTP(S) URL');
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) throw new Error('asset concurrency must be between 1 and 32');
  const media = new Set(mediaHosts.map(v => v.trim().toLowerCase()).filter(Boolean));
  const allowed = url => url.origin === source.origin || media.has(url.host);
  const eligible = (p, type) => !mediaPages.length || mediaPages.some(s =>
    s === type || s === p || (s !== '/' && p.startsWith(s.replace(/\/$/, '') + '/')));
  const manifestPath = resolve(root, 'ASSETS.json');
  const hadManifest = existsSync(manifestPath);
  const prev = hadManifest ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
  if (!prev || typeof prev !== 'object' || Array.isArray(prev) || (prev.origin && prev.origin !== source.origin)
      || (prev.assets !== undefined && !Array.isArray(prev.assets))) {
    throw new Error('ASSETS.json does not belong to this origin or is invalid');
  }
  const records = new Map();
  for (const entry of prev.assets ?? []) if (entry?.url) records.set(entry.url, entry);
  for (const [group, status] of [['notFound', 404], ['failed', 0]]) {
    for (const entry of Array.isArray(prev[group]) ? prev[group] : []) {
      const url = entry && webUrl(entry.url ?? entry.path, source.origin);
      if (url && !records.has(url.href)) records.set(url.href, { ...entry, url: url.href, status: entry.status ?? status });
    }
  }
  const legacySummary = prev.legacySummary ?? (!prev.assets && prev.origin
    ? { downloaded: prev.downloaded, known: prev.known } : undefined);
  const seen = new Map(), external = new Map(), claimed = new Map(), rewrites = new Map(), css = new Map();
  const missingStatic = new Map(), staticReferences = new Map(), pending = new Set(), waiters = [];
  for (const entry of records.values()) {
    if (entry.status === 200 && entry.localPath) {
      claimed.set(entry.localPath.toLowerCase(), entry.url);
      rewrites.set(entry.url, toAssetPath(entry.localPath));
    }
  }
  const rootReady = mkdir(root, { recursive: true }).then(() => realpath(root));
  // Construction alone should not create an unhandled rejection.
  rootReady.catch(() => {});
  let queue = [], head = 0, active = 0, downloaded = 0;
  // Pages may only run this far ahead of their files. On a site that redeploys,
  // every file still waiting here is one that can vanish before its turn.
  const BACKLOG = concurrency * 2, room = [];
  const record = (item, result) => {
    const value = { url: item.url.href, path: item.url.pathname, ...result };
    records.set(value.url, value);
    if (STATIC.test(item.url.pathname)) {
      if (result.status === 200) missingStatic.delete(value.url);
      else missingStatic.set(value.url, result.err ?? ('HTTP ' + result.status));
    }
    onAsset({ ev: 'asset', path: value.path, family: family(value.path), ...result });
  };
  function consider(input, base, hint = false, context = {}) {
    if (!input || /^[#]/.test(input)) return;
    const url = webUrl(input, base);
    if (!url || (url.origin === source.origin && url.pathname.startsWith('/.parity-media/'))) return;
    if (context.verifyOrigin && url.origin === context.verifyOrigin) {
      return consider(url.pathname + url.search, source.origin, hint, { ...context, verifyOrigin: undefined });
    }
    const foreign = url.origin !== source.origin;
    if (foreign) {
      if (!hint && !IMAGE.test(url.pathname)) return;
      external.set(url.href, url);
      if (!context.mediaEligible || !media.has(url.host)) return;
    }
    if (STATIC.test(url.pathname)) {
      const refs = staticReferences.get(url.href) ?? new Set();
      if (context.page) refs.add(context.page);
      staticReferences.set(url.href, refs);
    }
    let item = seen.get(url.href);
    if (item) {
      if (context.mediaEligible && !item.context.mediaEligible) {
        item.context.mediaEligible = true;
        if (item.cssSource) scan(item.cssSource, item.finalUrl ?? item.url.href, 'css', item.context);
      }
      if (!(context.retry && records.has(url.href) && records.get(url.href).status !== 200 && !pending.has(item) && !item.running)) return;
    } else {
      item = { url, context: { ...context } };
      seen.set(url.href, item);
    }
    pending.add(item);
    queue.push(item);
    pump();
  }
  function scan(text, base, type, context) {
    assetRefs(text, type, (input, hint) => { consider(input, base, hint, context); return input; });
  }
  function localPath(item, contentType = '') {
    const { url } = item;
    if (url.origin !== source.origin) {
      const ext = IMAGE.test(url.pathname) ? extname(url.pathname).toLowerCase() : TYPE_EXT[contentType] || '.img';
      return '/.parity-media/' + hash(url.href) + ext;
    }
    const names = routeSegments(url.pathname);
    let path = '/' + names.join('/');
    const owner = claimed.get(path.toLowerCase());
    if (owner && owner !== url.href) {
      const ext = extname(names.at(-1));
      path = path.slice(0, path.length - ext.length) + '.parity-' + hash(url.href) + ext;
    }
    claimed.set(path.toLowerCase(), url.href);
    return path;
  }
  async function destination(path) {
    const physicalRoot = await rootReady;
    const target = resolve(root, '.' + path);
    if (!inside(root, target) || target === root) throw new Error('asset path outside output');
    let parent = dirname(target);
    while (!await meta(parent)) parent = dirname(parent);
    if (!inside(physicalRoot, await realpath(parent))) throw new Error('asset directory outside output');
    return target;
  }
  async function grab(item) {
    const signal = AbortSignal.timeout(timeoutMs);
    let url = item.url;
    for (let i = 0; i <= 5; i++) {
      const res = await request(url.href, { signal, redirect: 'manual', headers: { 'user-agent': UA, accept: '*/*' } });
      if (![301, 302, 303, 307, 308].includes(res.status)) return { res, url, signal };
      const location = res.headers.get('location');
      const next = location && webUrl(location, url.href);
      await res.body?.cancel().catch(() => {});
      // A permitted image host never authorizes other assets or more hosts.
      if (!next || !allowed(next) || (next.origin !== source.origin &&
        (!item.context.mediaEligible || (!IMAGE.test(item.url.pathname) && item.url.origin === source.origin)))) {
        throw new Error('asset redirect outside permitted hosts');
      }
      url = next;
    }
    throw new Error('too many asset redirects');
  }
  function runText(item, text, contentType, dest) {
    const path = item.url.pathname;
    const type = /\.css$/i.test(path) || /text\/css/i.test(contentType) ? 'css' :
      /\.(html?|svg)$/i.test(path) || /text\/html/i.test(contentType) ? 'html' : 'code';
    if (type === 'css') {
      item.cssSource = text;
      css.set(dest, item);
    }
    scan(text, item.finalUrl ?? item.url.href, type, item.context);
  }
  async function processItem(item) {
    let savePath = records.get(item.url.href)?.localPath;
    if (savePath) {
      // Only trust a saved mapping if it could be a generated alias; otherwise derive it.
      const path = savePath;
      const mediaPath = item.url.origin !== source.origin && path === '/.parity-media/' + hash(item.url.href) + extname(path);
      if (!mediaPath && path !== localPath(item) && !path.endsWith('.parity-' + hash(item.url.href) + extname(path))) savePath = undefined;
    }
    savePath ??= localPath(item);
    let dest = await destination(savePath);
    const existing = await meta(dest);
    if (existing?.isDirectory()) {
      if (STATIC.test(item.url.pathname)) record(item, { status: 0, err: 'static asset path is a directory' });
      return;
    }
    if (existing?.isFile() && existing.size > 0 && inside(await rootReady, await realpath(dest))) {
      rewrites.set(item.url.href, toAssetPath(savePath));
      record(item, { status: 200, bytes: existing.size, cached: true, localPath: savePath });
      if (TEXT.test(item.url.pathname)) runText(item, await readFile(dest, 'utf8'), '', dest);
      return;
    }
    const { res, url, signal } = await grab(item);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      record(item, { status: res.status, err: 'HTTP ' + res.status });
      return;
    }
    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (item.url.origin !== source.origin) {
      if (!contentType.startsWith('image/')) {
        await res.body?.cancel().catch(() => {});
        record(item, { status: 0, err: 'not an image' });
        return;
      }
      savePath = localPath(item, contentType);
      dest = await destination(savePath);
    }
    const isText = item.url.origin === source.origin && (TEXT.test(item.url.pathname) || /text|javascript|json/.test(contentType));
    item.finalUrl = url.href;
    await mkdir(dirname(dest), { recursive: true });
    await destination(savePath);
    let content, bytes;
    if (isText) {
      const body = Buffer.from(await res.arrayBuffer());
      bytes = body.length;
      content = body.toString('utf8');
      await atomic(dest, body);
    } else if (res.body) {
      const tmp = dest + '.parity-' + process.pid + '-' + hash(Math.random().toString()).slice(0, 8) + '.tmp';
      try {
        await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp, { flags: 'wx' }), { signal });
        bytes = (await stat(tmp)).size;
        await rename(tmp, dest);
      } finally { await unlink(tmp).catch(() => {}); }
    } else {
      bytes = 0;
      await atomic(dest, Buffer.alloc(0));
    }
    rewrites.set(item.url.href, toAssetPath(savePath));
    downloaded++;
    record(item, { status: 200, bytes, localPath: savePath });
    if (content !== undefined) runText(item, content, contentType, dest);
  }
  function pump() {
    while (active < concurrency && pending.size) {
      const item = queue[head++];
      if (head >= 1024 && head * 2 >= queue.length) { queue = queue.slice(head); head = 0; }
      pending.delete(item);
      active++;
      item.running = true;
      void processItem(item).catch(e => record(item, { status: 0, err: e.message })).finally(() => {
        item.running = false;
        active--;
        pump();
        if (pending.size <= BACKLOG) while (room.length) room.shift()();
        if (!active && !pending.size) while (waiters.length) waiters.shift()();
      });
    }
  }
  const idle = () => active || pending.size ? new Promise(r => waiters.push(r)) : Promise.resolve();
  function htmlBase(url, html) {
    const base = /<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(html);
    return base ? webUrl(base[1] ?? base[2] ?? base[3], url)?.href ?? url : url;
  }
  function rewrite(text, base, type, mediaEligible) {
    return assetRefs(text, type, (input, hint, canRewrite) => {
      if (!canRewrite) return input;
      const url = webUrl(input, base);
      if (!url || (url.origin !== source.origin && !mediaEligible)) return input;
      const target = rewrites.get(url.href);
      if (!target || (url.origin === source.origin && target === url.pathname && !url.search)) return input;
      const fragment = input.includes('#') ? input.slice(input.indexOf('#')) : '';
      return target + fragment;
    });
  }
  return {
    addPage({ url, html, pageType }) {
      const sourcePage = webUrl(url, source.origin);
      if (!sourcePage || sourcePage.origin !== source.origin) throw new Error('page outside asset origin');
      // A page fetched again speaks for itself: what only its old version named
      // is no longer missing from anything.
      for (const [ref, users] of staticReferences) {
        if (users.delete(sourcePage.href) && !users.size) { staticReferences.delete(ref); missingStatic.delete(ref); }
      }
      scan(html, htmlBase(sourcePage.href, html), 'html', {
        page: sourcePage.href, mediaEligible: eligible(sourcePage.pathname, pageType),
      });
      return pending.size <= BACKLOG ? undefined : new Promise(r => room.push(r));
    },
    addUrls(urls, { base = source.origin, verifyOrigin, retry = false } = {}) {
      for (const url of urls) consider(url, base, false, { verifyOrigin, retry });
    },
    idle,
    rewritePage({ url, html, pageType }) {
      const page = new URL(url, source.origin);
      return rewrite(html, htmlBase(page.href, html), 'html', eligible(page.pathname, pageType));
    },
    async finish() {
      await idle();
      for (const [target, item] of css) {
        const before = item.cssSource;
        const after = rewrite(before, item.finalUrl ?? item.url.href, 'css', item.context.mediaEligible);
        if (before !== after) {
          await destination(records.get(item.url.href).localPath);
          await atomic(target, after);
          item.cssSource = after;
        }
      }
      const mediaReport = new Map();
      for (const url of external.values()) {
        const host = url.host;
        const e = mediaReport.get(host) ?? { host, files: 0, downloaded: 0, knownBytes: 0, unknownSize: 0 };
        const bytes = records.get(url.href)?.bytes;
        e.files++;
        if (typeof bytes === 'number') { e.downloaded++; e.knownBytes += bytes; }
        else e.unknownSize++;
        mediaReport.set(host, e);
      }
      // A later session that never saw those pages must not erase their hosts.
      for (const e of prev.externalMedia ?? []) if (!mediaReport.has(e.host)) mediaReport.set(e.host, e);
      const assets = [...records.values()].sort((a, b) => a.url.localeCompare(b.url));
      const summary = { origin: source.origin, downloaded, known: assets.length, ...(legacySummary ? { legacySummary } : {}),
        notFound: assets.filter(e => e.status === 404), failed: assets.filter(e => e.status !== 200 && e.status !== 404), assets,
        externalMedia: [...mediaReport.values()].sort((a, b) => a.host.localeCompare(b.host)),
        missingStatic: [...missingStatic].map(([url, err]) => ({ url, err, pages: [...staticReferences.get(url) ?? []] })) };
      await destination('/ASSETS.json');
      await atomic(manifestPath, JSON.stringify(summary, null, 2));
      return summary;
    },
  };
}

async function cli() {
  const [, , origin, outDir, ...seeds] = process.argv;
  if (!origin || !outDir || !seeds.length) throw new Error('usage: node tools/fetch-assets.mjs <origin> <outDir> [seedFile ...]');
  const downloader = createAssetSession({ origin, outDir });
  const files = seeds.flatMap(s => s.startsWith('@') ? readFileSync(s.slice(1), 'utf8').split(/\r?\n/).map(x => x.trim()).filter(Boolean) : [s]);
  let opened = 0;
  emit({ ev: 'phase', name: 'fetch', status: 'start' });
  for (const f of files) {
    const text = await readFile(f, 'utf8').catch(e => {
      if (e.code === 'ENOENT') { console.warn('seed not found, skipping: ' + f); return null; }
      throw e;
    });
    if (text === null) continue;
    opened++;
    const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const asList = lines.length > 0 && lines.every(l => l.startsWith('/') || /^https?:\/\//i.test(l));
    if (asList) {
      // Existing CLI clients feed missing.txt from their own local serve instance.
      const url = webUrl(lines[0], origin);
      const verifyOrigin = /^missing\.txt$/i.test(f.split(/[\\/]/).at(-1)) &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url?.hostname) ? url.origin : undefined;
      downloader.addUrls(lines, { verifyOrigin });
    } else downloader.addPage({ url: new URL('/', origin).href, html: text });
  }
  if (!opened) throw new Error('no readable seed files');
  const m = await downloader.finish();
  emit({ ev: 'done', cmd: 'fetch', downloaded: m.downloaded, known: m.known, notFound: m.notFound.length, failed: m.failed.length, exit: 0 });
  console.log(m.downloaded + ' new / ' + m.known + ' known; 404: ' + m.notFound.length + '; failed: ' + m.failed.length);
  for (const h of m.externalMedia) console.log('  media host: ' + h.host + ' — ' + h.files + ' files, ' + h.knownBytes + ' known bytes, ' + h.unknownSize + ' unknown');
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await cli().catch(e => { console.error('fetch-assets: ' + e.message); process.exitCode = 1; });
}
