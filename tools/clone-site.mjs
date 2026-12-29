// Clone, resume and verify a multi-page site. Only the selected origin and
// explicitly approved media hosts may be contacted by the downloader.
import { mkdir, lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { emit, detail, VERBOSE } from './_emit.mjs';
import { BUILD_FILES } from './fetch-assets.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const USAGE = 'usage: parity clone-site <url> <outDir> [--single | --pages /a,/b | --pick | --list | --retry-failed] [--max N] [--concurrency 1..32] [--allow h,h] [--media h,h] [--media-pages /,/apps] [--verify]';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/153.0.0.0 Safari/537.36';
const ASSET_EXT = /\.(png|jpe?g|gif|webp|avif|svg|ico|pdf|zip|mp4|webm|mp3|wav|woff2?|ttf|otf|css|js|json|xml|txt|webmanifest)$/i;
const wait = ms => new Promise(done => setTimeout(done, ms));
const csv = str => str.split(',').map(s => s.trim()).filter(Boolean);
const note = e => e instanceof Error ? e.message : String(e);
const stat = path => lstat(path).catch(e => { if (e.code === 'ENOENT') return null; throw e; });

export function parseCloneArgs(argv) {
  const flags = new Set(['single', 'pick', 'list', 'retry-failed', 'verify', 'help']);
  const values = new Set(['pages', 'max', 'concurrency', 'allow', 'media', 'media-pages']);
  const options = new Map(), positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { options.set('help', true); continue; }
    if (!a.startsWith('--')) { positional.push(a); continue; }
    const [, key, raw] = /^--([^=]+)(?:=(.*))?$/.exec(a) ?? [];
    if (options.has(key)) throw Error('Repeated option: ' + a);
    if (flags.has(key) && raw === undefined) { options.set(key, true); continue; }
    if (!values.has(key)) throw Error('Unknown or invalid option: ' + a);
    const val = raw ?? argv[++i];
    if (!val?.trim() || val.startsWith('--')) throw Error('Missing value for --' + key);
    options.set(key, val);
  }
  if (options.has('help')) return { help: true };
  if (positional.length !== 2) throw Error(USAGE);
  const start = new URL(positional[0]);
  if (!['https:', 'http:'].includes(start.protocol) || start.username || start.password) throw Error('URL must be HTTP(S), without credentials');
  const modes = ['single', 'pages', 'pick', 'list', 'retry-failed'].filter(x => options.has(x));
  if (modes.length > 1) throw Error('Use at most one page selection mode');
  const mode = modes[0] ?? 'all';
  if (mode === 'list' && (options.has('verify') || options.has('media'))) throw Error('--list cannot clone, download media or verify');
  if (options.has('media-pages') && !options.has('media')) throw Error('--media-pages requires --media');
  const integer = (key, fallback, limit) => {
    const raw = options.get(key);
    const num = raw === undefined ? fallback : Number(raw);
    if (!Number.isSafeInteger(num) || num < 1 || num > limit) throw Error('--' + key + ' requires an integer between 1 and ' + limit);
    return num;
  };
  const mediaHosts = csv(options.get('media') ?? '').map(h => {
    const url = new URL('http://' + h);
    if (url.host !== h.toLowerCase() || url.username || url.password || url.pathname !== '/' || url.search || url.hash || /[/?#]/.test(h))
      throw Error('--media accepts exact hostnames, optionally with port: ' + h);
    return url.host;
  });
  const mediaPages = csv(options.get('media-pages') ?? '').map(p => {
    p = gitBashRoute(p);
    if (!p.startsWith('/') || p.startsWith('//') || /[?#]/.test(p)) throw Error('--media-pages needs route prefixes: ' + p);
    return p.replace(/\/+$/, '') || '/';
  });
  return { start, out: resolve(positional[1]), mode, pagesArg: options.get('pages'), verify: options.has('verify'),
    max: integer('max', 300, 1000000), explicitMax: options.has('max'), concurrency: integer('concurrency', 8, 32),
    allow: csv(options.get('allow') ?? ''), mediaHosts, mediaPages };
}

export function gitBashRoute(value, windows = process.platform === 'win32') {
  if (!windows) return value;
  const path = value.replace(/\\/g, '/');
  const git = /^(?:[a-z]:\/Program Files(?: \(x86\))?\/Git)(\/.*)?$/i.exec(path);
  if (git) return git[1] || '/';
  if (/^[a-z]:\//i.test(path)) throw Error('A Windows file path was passed as a page route; use a full page URL or MSYS2_ARG_CONV_EXCL="*": ' + value);
  return value;
}

function selection(value, length) {
  if (/^\s*(?:all|alle|\*)?\s*$/i.test(value)) return Array.from({ length }, (_, i) => i);
  const out = new Set();
  for (const part of value.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) continue;
    const a = Math.max(1, Number(m[1])), b = Math.min(length, Number(m[2] ?? m[1]));
    for (let i = a; i <= b; i++) out.add(i - 1);
  }
  return [...out].sort((a, b) => a - b);
}

function pageFor(input, base, origin, explicit = false) {
  let u;
  try { u = new URL(input, base); } catch { return null; }
  if (u.origin !== origin || u.username || u.password) return null;
  if (!explicit && (ASSET_EXT.test(u.pathname) || /^\/(?:api|_next|assets|static)(?:\/|$)/i.test(u.pathname))) return null;
  u.hash = ''; u.search = '';
  const route = u.pathname.replace(/\/index\.html?$/i, '/').replace(/\/+$/, '') || '/';
  return { url: u.href, route };
}
export const pageType = route => {
  const parts = route.split('/').filter(Boolean);
  return parts.length ? '/' + [parts[0], ...parts.slice(1).map(() => '*')].join('/') : '/';
};
function pageFile(root, route, windows = process.platform === 'win32') {
  const parts = route.split('/').filter(Boolean).map(s => {
    const value = decodeURIComponent(s);
    if (!value || /^[.]{1,2}$/.test(value) || /[/\\\u0000-\u001f]/.test(value)) throw Error('Unrepresentable route segment: ' + s);
    if (windows && (/[<>:"|?*]|[. ]$/.test(value) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value)))
      throw Error('Route segment cannot be represented on Windows: ' + s);
    return value;
  });
  return join(root, ...parts, 'index.html');
}

async function ensureParents(root, file) {
  const parts = relative(root, dirname(file)).split(sep).filter(Boolean);
  if (parts[0] === '..') throw Error('Page output is outside clone root');
  let base = root;
  for (const name of parts) {
    base = join(base, name);
    await mkdir(base).catch(e => { if (e.code !== 'EEXIST') throw e; });
    const entry = await stat(base);
    if (!entry?.isDirectory() || entry.isSymbolicLink()) throw Error('Page output directory is not a regular directory: ' + base);
  }
}

async function atomic(file, text) {
  const tmp = join(dirname(file), '.parity-' + randomUUID() + '.tmp');
  let created = false;
  try {
    await writeFile(tmp, text, { flag: 'wx', encoding: 'utf8' });
    created = true;
    await rename(tmp, file);
  } finally {
    if (created) await rm(tmp, { force: true }).catch(() => {});
  }
}
const sha = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
const jsonWrite = (file, value) => atomic(file, JSON.stringify(value, null, 2) + '\n');
async function jsonRead(file, fallback) {
  const entry = await stat(file);
  if (!entry) return fallback;
  if (!entry.isFile() || entry.isSymbolicLink()) throw Error('Expected a regular manifest: ' + file);
  return JSON.parse(await readFile(file, 'utf8'));
}

function retryAfterMs(header, now) {
  if (!header) return 0;
  if (/^\d+$/.test(header.trim())) return Number(header.trim()) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}
export function createCloneRequest({ origin, mediaHosts = [], attempts = 3, timeout = 15000,
  maxRetryMs = 30000, maxOfflinePages = 3, fetchImpl = fetch, delay = wait, now = Date.now } = {}) {
  const allowed = new Set(mediaHosts);
  const hosts = new Map(), unavailable = new Set();
  let offline = false;
  const approve = url => {
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || (url.origin !== origin && !allowed.has(url.host)))
      throw Error('Outside authorized clone origins: ' + url.origin);
  };
  async function one(input, init, sameOriginOnly = false) {
    let url = new URL(input);
    for (let hops = 0; hops <= 5; hops++) {
      approve(url);
      if (sameOriginOnly && url.origin !== origin) throw Error('Outside authorized page origin: ' + url.origin);
      const r = await fetchImpl(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
      if (![301, 302, 303, 307, 308].includes(r.status) || !r.headers.get('location')) return r;
      await r.body?.cancel().catch(() => {});
      url = new URL(r.headers.get('location'), url);
    }
    throw Error('Too many redirects');
  }
  const request = async (input, init = {}) => {
    const { parityPage = false, paritySitemap = false, ...opts } = init;
    const url = new URL(input);
    approve(url);
    const key = url.origin;
    let response;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (offline && key === origin) throw Object.assign(Error('Seite offline (mehrere Seiten antworten dauerhaft mit 503)'), { status: 503 });
      const until = hosts.get(key) ?? 0;
      if (until > now()) {
        if (until - now() > maxRetryMs) {
          if (response) return response;
          throw Object.assign(Error('Retry-After exceeds the wait budget for ' + key), { status: 429 });
        }
        await delay(Math.max(0, until - now()));
        if ((hosts.get(key) ?? 0) > until) { attempt--; continue; }
      }
      try {
        response = await one(url, { ...opts, headers: { 'user-agent': UA, ...Object.fromEntries(new Headers(opts.headers)) } }, parityPage || paritySitemap);
      } catch (e) {
        if (attempt + 1 === attempts || /Outside authorized|Too many redirects/.test(note(e))) throw e;
        await delay(300 * 2 ** attempt);
        continue;
      }
      if (response.status !== 429 && response.status !== 503) {
        if (key === origin && parityPage && response.ok) unavailable.clear();
        return response;
      }
      const nowMs = now();
      const cooldown = Math.max(retryAfterMs(response.headers.get('retry-after'), nowMs), 300 * 2 ** attempt);
      hosts.set(key, Math.max(hosts.get(key) ?? 0, nowMs + cooldown));
      if (attempt + 1 === attempts || cooldown > maxRetryMs) break;
      await response.body?.cancel().catch(() => {});
    }
    if (key === origin && parityPage && response?.status === 503) {
      unavailable.add(url.pathname);
      if (unavailable.size >= maxOfflinePages) offline = true;
    }
    return response;
  };
  return { request, isOffline: () => offline };
}

const entity = s => s.replace(/&amp;/gi, '&');
const locs = text => [...text.matchAll(/<loc(?:\s[^>]*)?>\s*([^<]+?)\s*<\/loc>/gi)].map(m => entity(m[1].trim()));
function links(html, source) {
  let base = source;
  const b = /<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>'"]+))/i.exec(html);
  if (b) { try { base = new URL(entity(b[1] ?? b[2] ?? b[3]), source).href; } catch {} }
  return [...html.matchAll(/<(?:a|area)\b[^>]*\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>'"]+))/gi)]
    .map(m => entity(m[1] ?? m[2] ?? m[3])).filter(s => s && !s.startsWith('#'))
    .flatMap(link => { try { return [new URL(link, base).href]; } catch { return []; } });
}

export async function runClone(argv, deps = {}) {
  const o = parseCloneArgs(argv);
  if (o.help) { console.log(USAGE); return 0; }
  const { start, out, mode, concurrency } = o;
  const { origin } = start;
  const policy = createCloneRequest({ origin, mediaHosts: o.mediaHosts, ...deps.policy });
  const getPage = async url => {
    const response = await policy.request(url, { parityPage: true, headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Object.assign(Error('HTTP ' + response.status), { status: response.status });
    }
    const effective = response.url || url;
    if (new URL(effective).origin !== origin) {
      await response.body?.cancel().catch(() => {});
      throw Error('Page ended outside its authorized origin');
    }
    const type = response.headers.get('content-type');
    if (type && !/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(type)) {
      await response.body?.cancel().catch(() => {});
      throw Error('Expected HTML, received ' + type);
    }
    return { html: await response.text(), url: effective };
  };
  const getSitemap = async url => {
    try {
      const response = await policy.request(url, { paritySitemap: true });
      if (response.ok) return await response.text();
      await response.body?.cancel().catch(() => {});
    } catch (e) {
      console.warn('sitemap not readable: ' + note(e));
    }
    return null;
  };

  await mkdir(out, { recursive: true });
  const rootEntry = await stat(out);
  if (!rootEntry?.isDirectory() || rootEntry.isSymbolicLink()) throw Error('Expected a regular clone output directory');
  const pagesPath = join(out, 'pages.json'), failedPath = join(out, 'failed.json');
  const oldPages = mode === 'list' ? [] : await jsonRead(pagesPath, []);
  const oldFailure = mode === 'list' ? [] : await jsonRead(failedPath, []);
  if (!Array.isArray(oldPages) || !(Array.isArray(oldFailure) || Array.isArray(oldFailure?.failed))) throw Error('Unsupported clone manifest schema');
  if (oldFailure.origin && oldFailure.origin !== origin) throw Error('failed.json belongs to another origin');
  if (oldPages.some(x => !x?.url || new URL(x.url).origin !== origin)) throw Error('pages.json belongs to another origin or contains an invalid entry');
  const pages = new Map(oldPages.map(p => [p.route, p]));
  const failures = new Map((Array.isArray(oldFailure) ? oldFailure : oldFailure.failed).map(p => [p.route, p]));
  const selectionMode = mode === 'single' || mode === 'pages' || mode === 'retry-failed';
  const limit = selectionMode && !o.explicitMax ? Infinity : o.max;
  let discovered = [];
  const seen = new Set();
  let limitHit = false;
  const add = (p, base = origin, explicit = false) => {
    const page = pageFor(p, base, origin, explicit);
    if (!page || seen.has(page.route)) return !!page;
    if (discovered.length >= limit) { limitHit = true; return true; }
    seen.add(page.route); discovered.push(page); return true;
  };
  if (mode === 'single') add(start.href, origin, true);
  if (mode === 'pages') {
    const entries = o.pagesArg.startsWith('@')
      ? (await readFile(o.pagesArg.slice(1), 'utf8')).replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      : csv(o.pagesArg);
    if (!entries.length) throw Error('--pages selected no routes');
    for (const entry of entries) {
      const p = gitBashRoute(entry);
      if (!(/^(?:\/(?!\/)|https?:\/\/)/i.test(p)) || !add(p, origin, true)) throw Error('Invalid or off-origin page route: ' + entry);
    }
  }
  if (mode === 'retry-failed') {
    for (const item of failures.values()) if (item?.url) add(item.url, origin, true);
    if (!discovered.length) { console.log('No failed pages to retry.'); return 0; }
  }
  if (!selectionMode) {
    add(start.href, origin, true);
    const sitemap = await getSitemap(origin + '/sitemap.xml');
    if (sitemap) {
      const isIndex = /<sitemapindex\b/i.test(sitemap);
      for (const loc of locs(sitemap)) {
        let u;
        try { u = new URL(loc, origin); } catch { continue; }
        if (u.origin !== origin) continue;
        if (isIndex || /\.xml(?:$|\?)/i.test(u.href)) {
          if (discovered.length >= limit) { limitHit = true; break; }
          const sub = await getSitemap(u.href);
          if (sub) for (const child of locs(sub)) add(child);
        } else add(u.href);
      }
    }
  }

  // Only current workers, not every HTML document in a large site, are retained.
  async function pump(list, worker, n = concurrency) {
    let next = 0;
    const active = new Set();
    let failure;
    while (!failure && (next < list.length || active.size)) {
      while (next < list.length && active.size < n) {
        const page = list[next++];
        const work = Promise.resolve().then(() => worker(page))
          .catch(e => { failure ??= e; }).finally(() => active.delete(work));
        active.add(work);
      }
      if (active.size) await Promise.race(active);
    }
    await Promise.all(active);
    if (failure) throw failure;
  }
  const pickedBodies = new Map();
  if (mode === 'list' || mode === 'pick') {
    await pump(discovered, async p => {
      try {
        const loaded = await getPage(p.url);
        for (const url of links(loaded.html, loaded.url)) add(url);
        if (mode === 'pick') {
          if (pickedBodies.size >= concurrency * 2) pickedBodies.delete(pickedBodies.keys().next().value);
          pickedBodies.set(p.route, loaded);
        }
      } catch (e) {
        console.warn('Discovery could not read ' + p.route + ': ' + note(e));
      }
    });
    (mode === 'pick' ? console.log : detail)(discovered.map((p, i) => String(i + 1).padStart(3) + '  ' + p.route).join('\n'));
    if (mode === 'list') {
      const groups = new Map();
      for (const p of discovered) {
        const type = pageType(p.route);
        const g = groups.get(type) ?? { template: type, count: 0, sample: p.route };
        g.count++; groups.set(type, g);
      }
      const templates = [...groups.values()].sort((a, b) => b.count - a.count);
      await jsonWrite(join(out, 'pages-found.json'), { total: discovered.length, limitHit, templates, pages: discovered.map(p => p.url) });
      console.log(discovered.length + ' pages, ' + templates.length + ' page types' + (limitHit ? ' (limit ' + limit + ' reached, raise --max)' : ''));
      for (const t of templates.slice(0, 20)) console.log('  ' + t.count + '× ' + t.template + (t.count > 1 ? '  e.g. ' + t.sample : ''));
      if (templates.length > 20) console.log('  … ' + (templates.length - 20) + ' more');
      console.log('Full list: ' + join(out, 'pages-found.json'));
      return policy.isOffline() ? 1 : 0;
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answer;
    try { answer = await rl.question('\nWhich pages? all | 1,3,5-7 : '); }
    finally { rl.close(); }
    const picked = selection(answer, discovered.length).map(i => discovered[i]);
    if (!picked.length) throw Error('Nothing selected');
    discovered = picked;
  }

  const { localizeHtml, ensureGuard } = deps.localize ?? await import('./localize.mjs');
  const { createAssetSession } = deps.assets ?? await import('./fetch-assets.mjs');
  await ensureGuard(out, { allow: o.allow });
  const session = await createAssetSession({ origin, outDir: out, concurrency, mediaHosts: o.mediaHosts, mediaPages: o.mediaPages, request: policy.request });
  const selected = new Map(), fileRoutes = new Map(), runFailures = new Set();
  function identify(p) {
    const file = pageFile(out, p.route);
    const key = process.platform === 'win32' ? file.toLowerCase() : file;
    const existing = fileRoutes.get(key);
    if (existing && existing !== p.route) throw Error('Routes map to the same local file: ' + existing + ' and ' + p.route);
    fileRoutes.set(key, p.route);
    return file;
  }
  for (const old of pages.values()) identify(old);
  function failed(p, stage, e) {
    failures.set(p.route, { url: p.url, route: p.route, stage, ...(e?.status ? { status: e.status } : {}), error: note(e) });
    if (!runFailures.has(p.route) && (VERBOSE || runFailures.size < 5)) console.warn('× ' + p.route + ' (' + stage + '): ' + note(e));
    runFailures.add(p.route);
  }

  const take = async (p, again = false) => {
    let file;
    try {
      file = identify(p);
      await ensureParents(out, file);
      const entry = await stat(file);
      if (entry && (!entry.isFile() || entry.isSymbolicLink())) throw Error('Expected a regular page output file');
      const old = pages.get(p.route);
      // A page changed since parity wrote it carries somebody's work. Nothing
      // may download over it, not even a retry.
      const edited = entry?.size > 0 && old?.sha && !(again && !selected.get(p.route)?.edited) && sha(await readFile(file, 'utf8')) !== old.sha;
      const reuse = edited || entry?.size > 0 && mode !== 'retry-failed' && !again && !failures.has(p.route);
      const loaded = reuse ? { html: await readFile(file, 'utf8'), url: pages.get(p.route)?.sourceUrl ?? p.url }
        : pickedBodies.get(p.route) ?? await getPage(p.url);
      pickedBodies.delete(p.route);
      if (mode === 'all') for (const url of links(loaded.html, loaded.url)) add(url);
      const { html } = reuse ? loaded : await localizeHtml(loaded.html, { url: loaded.url });
      await session.addPage({ url: loaded.url, html, pageType: pageType(p.route) });
      if (!reuse) await atomic(file, html);
      selected.set(p.route, { ...p, file, sourceUrl: loaded.url, ...(edited ? { edited, sha: old.sha } : {}) });
      detail((reuse ? '= ' : '✓ ') + p.route);
    } catch (e) { failed(p, 'clone', e); }
  };
  await pump(discovered, p => take(p));

  let assetStatus = 0;
  try {
    // A deploy can fall between a page and its files, or between two runs. The
    // page on disk then names files nobody will ever serve again, so take the
    // current version of exactly those pages. Twice, in case it happens again.
    for (let round = 0; round < 2 && !policy.isOffline(); round++) {
      const lost = new Set(((await session.finish())?.missingStatic ?? []).flatMap(m => m.pages));
      const stale = [...selected.values()].filter(p => !p.edited && (lost.has(p.url) || lost.has(p.sourceUrl)));
      if (!stale.length) break;
      console.log(stale.length + ' pages name build files that are gone (new version online?), fetching them again');
      await pump(stale, p => take(p, true));
    }
    await session.idle();
  } catch (e) { assetStatus = 1; console.error('Asset queue failed: ' + note(e)); }
  const rewritten = async record => {
    const html = await readFile(record.file, 'utf8');
    const value = !o.mediaHosts.length ? html : await session.rewritePage({ url: record.sourceUrl, html, pageType: pageType(record.route) });
    const output = typeof value === 'string' ? value : value?.html ?? html;
    if (output !== html) await atomic(record.file, output);
    return output;
  };
  for (const record of selected.values()) {
    try { await rewritten(record); }
    catch (e) { failed(record, 'media', e); }
    pages.set(record.route, record);
  }

  let verifyStatus = 0;
  try {
    if (o.verify && selected.size && !policy.isOffline()) {
      await session.finish();
      verifyStatus = await verifyClone({ out, selected, session, deps, origin, rewritten });
    }
  } catch (e) {
    verifyStatus = 1;
    console.error('Verification failed: ' + note(e));
  }
  let media = [];
  try {
    const report = await session.finish();
    media = report?.externalMedia ?? [];
    assetStatus = assetStatus || report?.exitCode || report?.exit || 0;
    const byUrl = new Map([...selected.values()].flatMap(p => [[p.url, p], [p.sourceUrl, p]]));
    for (const missing of report?.missingStatic ?? []) {
      for (const url of missing.pages ?? []) { const p = byUrl.get(url); if (p) failed(p, 'assets', Error(missing.err ?? 'Missing referenced asset: ' + missing.url)); }
    }
  } catch (e) {
    assetStatus = 1;
    console.error('Asset session failed: ' + note(e));
  }

  // Persist page and failure state even when optional verification fails.
  for (const record of selected.values()) {
    try {
      const html = await readFile(record.file, 'utf8');
      record.sha ??= sha(html);
      if (runFailures.has(record.route)) continue;
      const refs = new Set(html.replace(/\\\//g, '/').match(BUILD_FILES) ?? []);
      for (const ref of refs) {
        const file = dirname(pageFile(out, ref));
        if (!(await stat(file))?.isFile()) throw Error('Missing referenced asset: ' + ref);
      }
      failures.delete(record.route);
    } catch (e) { failed(record, 'assets', e); }
  }
  const sort = entries => [...entries].sort((a, b) => a.route.localeCompare(b.route));
  await jsonWrite(pagesPath, sort(pages.values()));
  await jsonWrite(failedPath, { origin, failed: sort(failures.values()) });
  if (policy.isOffline()) console.error('Seite offline: weitere Seitenabrufe wurden angehalten.');
  console.log(selected.size + ' pages ready for local serving / ' + runFailures.size + ' failed'
    + (limitHit ? ' (page limit reached, raise --max)' : '') + '. Manifest: ' + pagesPath);
  if (runFailures.size) console.log('Failures: ' + failedPath + ' → run again with --retry-failed');
  for (const h of media.filter(h => h.downloaded < h.files)) console.log('Images still live from ' + h.host + ': ' + (h.files - h.downloaded) + ' → --media ' + h.host);
  const exit = runFailures.size || policy.isOffline() || assetStatus || verifyStatus ? 1 : 0;
  emit({ ev: 'done', cmd: 'clone-site', pages: selected.size, failed: runFailures.size, limitHit, exit });
  return exit;
}

function runVerifyProcess(url, out) {
  return new Promise((resolveCode, reject) => {
    const child = spawn(process.execPath, [join(HERE, 'verify.mjs'), url, out, '--local-only'], { stdio: ['ignore', VERBOSE ? 'inherit' : 'ignore', 'inherit'] });
    const timer = setTimeout(() => { child.kill(); reject(Error('verify timed out')); }, 240000);
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.once('close', code => { clearTimeout(timer); resolveCode(code ?? 1); });
  });
}

async function verifyClone({ out, selected, session, deps, origin, rewritten }) {
  const { startServer } = deps.serve ?? await import('./serve.mjs');
  const server = await startServer({ root: out, port: 0, host: '127.0.0.1' });
  const verifyOrigin = 'http://127.0.0.1:' + server.address().port;
  const verify = deps.verify ?? runVerifyProcess;
  const dir = join(out, '.parity-verify-' + randomUUID());
  const kinds = new Map();
  for (const p of selected.values()) {
    const type = pageType(p.route);
    if (!kinds.has(type)) kinds.set(type, p);
  }
  let failed = false, i = 0;
  console.log('type\t404\timages\tconsole errors');
  try {
    for (const [type, p] of kinds) {
      const sampleDir = join(dir, String(++i));
      await mkdir(sampleDir, { recursive: true });
      const url = verifyOrigin + p.route;
      const sample = async () => {
        if (await verify(url, sampleDir) !== 0) throw Error('Could not verify ' + p.route);
        return jsonRead(join(sampleDir, 'VERIFY.json'), null);
      };
      let report = await sample();
      if (!report?.localOnly || !Array.isArray(report.repairCandidates)) throw Error('No confined verification report for ' + p.route);
      const missing = report.repairCandidates.filter(x => x.status === 404)
        .map(x => x.url).filter(s => { try { return new URL(s).origin === verifyOrigin && new URL(s).pathname !== p.route; } catch { return false; } });
      if (missing.length) {
        await session.addUrls(missing, { base: origin, verifyOrigin, retry: true });
        await session.idle();
        await session.finish();
        await rewritten(p);
        report = await sample();
        if (!report?.localOnly) throw Error('No confined follow-up verification report for ' + p.route);
      }
      const n404 = (report.notFound ?? []).filter(x => x.status === 404).length;
      const images = report.afterScroll ?? report.initial ?? {};
      const errors = report.counts?.errors ?? (report.errors ?? []).length;
      const remaining = (report.notFound ?? []).length + (report.failed ?? []).length;
      if (remaining || errors || (images.imagesLoaded ?? 0) < (images.imagesTotal ?? 0)) failed = true;
      console.log([type, n404, (images.imagesLoaded ?? '?') + '/' + (images.imagesTotal ?? '?'), errors].join('\t'));
    }
  } finally {
    await new Promise(done => { server.close(done); server.closeAllConnections?.(); });
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = await runClone(process.argv.slice(2)); }
  catch (e) { console.error(note(e)); process.exitCode = 1; }
}
