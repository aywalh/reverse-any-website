// parity ui — server. Spawns the CLI and streams its --json events over SSE.
//
// The stream only flows one way, hence SSE instead of WebSocket: one
// dependency fewer and half the class of bugs.
//
// Usage: node ui/server.mjs [port] [--no-window]
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, existsSync, statSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, extname, resolve, sep, dirname } from 'node:path';
import { MIME, typeOf } from '../tools/mime.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UI = join(ROOT, 'ui');
const RUNS = join(ROOT, 'runs');
const EXTRACTIONS = join(ROOT, 'extractions');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';
const PORT = Number(process.argv.slice(2).find(a => /^\d+$/.test(a)) ?? 4174);
const CLONE_PORT = 4173;
const NO_WINDOW = process.argv.includes('--no-window');
// Loopback by default. The /api routes below start runs and read what they
// produced, so a bare listen(PORT) — which binds every interface — would hand
// that to anyone on the same network, unauthenticated. Opening it up is a
// deliberate flag: --host 0.0.0.0
const HOST = (() => {
  const a = process.argv.slice(2);
  const i = a.indexOf('--host');
  if (i !== -1 && a[i + 1]) return a[i + 1];
  const eq = a.find(x => x.startsWith('--host='));
  return eq ? eq.slice('--host='.length) : '127.0.0.1';
})();



// ── Run state ───────────────────────────────────────────────────────────────
// Held server-side: a reload replays the whole run instead of losing it. One
// run at a time — a second start is rejected.
const run = { id: null, url: null, dir: null, events: [], active: false, child: null };
const clients = new Set();

// ── Inspect target ──────────────────────────────────────────────────────────
// The page the user is currently hovering over. It lives as a localized copy
// on THIS server and is therefore same-origin with the interface — only that
// way can the picker reach its DOM. A second port would be another origin and
// leave the iframe blind; embedding the original directly fails on most
// production sites because of X-Frame-Options.
//
// Deliberately NOT the whole page is fetched: localize loads only the HTML,
// everything else follows on first access through the proxy below. Selective
// extraction should not force a complete clone.
const site = { url: null, origin: null, dir: null, slug: null };

const push = e => {
  e.t = Date.now();
  e.i = run.events.length;
  run.events.push(e);
  const line = 'data: ' + JSON.stringify(e) + '\n\n';
  for (const c of clients) {
    // A tab that stopped reading would pile the whole run up in memory. Drop
    // it: EventSource reconnects by itself and the run is replayed.
    if (c.writableLength > 4 * 1024 * 1024) c.destroy(); else c.write(line);
  }
};

const webPath = p => {
  const a = resolve(ROOT, p);
  return a.startsWith(ROOT + sep) ? '/' + a.slice(ROOT.length + 1).split(sep).join('/') : p;
};

// Look for a truly free port instead of assuming 4173. Another parity serve on
// the same port makes ours fail silently — and then verify measures the other
// page and reports it as the clone. A wrong result is worse than none.
// Checked by connecting, not by binding: Windows allows a listen on 127.0.0.1
// while another server already sits on 0.0.0.0 — the port then looks free and
// is not.
const freePort = (from = CLONE_PORT) => new Promise(res => {
  const c = connect({ port: from, host: '127.0.0.1' });
  const free = () => { c.destroy(); res(from); };
  c.setTimeout(400);
  c.once('connect', () => { c.destroy(); res(freePort(from + 1)); });
  c.once('error', free);
  c.once('timeout', free);
});

let cloneServer = null;
const startCloneServer = async dir => {
  cloneServer?.kill();
  const port = await freePort();
  cloneServer = spawn(process.execPath, [join(ROOT, 'tools/serve.mjs'), dir, String(port)], { cwd: ROOT });
  cloneServer.stderr.on('data', d => push({ ev: 'stderr', cmd: 'serve', line: String(d).slice(0, 300) }));
  cloneServer.on('exit', () => { cloneServer = null; });
  push({ ev: 'serve', port, dir: webPath(dir) });
  return port;
};

// Read the terminal event and child status together. In particular, diff's
// exit 1 is a mismatch only when it produced a completed comparison.
const cli = (cmd, args, validate) => new Promise(res => {
  push({ ev: 'cmd', name: cmd, args, status: 'start' });
  const child = spawn(process.execPath, [join(ROOT, 'bin/parity.mjs'), cmd, ...args, '--json'],
    { cwd: ROOT });
  run.child = child;
  let buf = '', done;
  const line = l => {
    if (!l.trim()) return;
    try {
      const o = JSON.parse(l);
      // The tools write absolute paths. The client gets URLs under the repo
      // root — it can load them, and nothing leaks outside.
      for (const k of ['path', 'out']) if (o[k]) o[k] = webPath(o[k]);
      if (o.ev === 'done' && o.cmd === cmd) done = o;
      else push({ ...o, cmd });
    } catch { push({ ev: 'log', cmd, line: l.slice(0, 500) }); }
  };
  child.stdout.on('data', d => {
    buf += d;
    const lines = buf.split('\n');
    buf = lines.pop();
    lines.forEach(line);
  });
  child.stderr.on('data', d => String(d).split('\n').filter(Boolean)
    .forEach(l => push({ ev: 'stderr', cmd, line: l.slice(0, 500) })));
  child.on('error', e => push({ ev: 'stderr', cmd, line: String(e) }));
  // 'close' follows exit/error and waits for stdout/stderr to drain.
  child.on('close', code => {
    run.child = null;
    line(buf);
    let error;
    try { error = validate?.(code ?? 1, done); }
    catch (e) { error = e.message; }
    const exit = error ? 2 : (code ?? 1);
    if (error) push({ ev: 'stderr', cmd, line: error });
    else if (done) push(done);
    push({ ev: 'cmd', name: cmd, status: 'end', exit });
    res({ exit, error });
  });
});

const checkReport = file => (exit, done) => {
  if (exit !== 0) return `exit ${exit}`;
  if (done?.exit !== 0 || done.ok === false) return 'no successful completion event';
  if (file && !statSync(file, { throwIfNoEntry: false })?.isFile()) return `missing ${basename(file)}`;
};
const checkDiff = (exit, done) => {
  const comparable = done?.checked > 0 && done.exit === exit;
  if (comparable && exit === 0 && done.ok === true && done.mismatches === 0) return;
  if (comparable && exit === 1 && done.ok === false && done.mismatches > 0) return;
  return `no comparison verdict (exit ${exit})`;
};

const slugOf = u => {
  const { host, pathname } = new URL(u);
  return host.replace(/[^a-z0-9.-]/gi, '_')
    + (pathname.replace(/\/+$/, '').replace(/[^a-z0-9]+/gi, '-') || '');
};

const pipeline = async url => {
  const dir = join(RUNS, slugOf(url));
  const clone = join(dir, 'clone');
  const src = join(dir, 'capture/source');
  const cl = join(dir, 'capture/clone');
  const base = join(dir, 'capture/baseline');
  const origin = new URL(url).origin;
  run.dir = dir; run.url = url; run.id = String(Date.now());
  // Reports from an earlier run would let diff score an old clone against a new
  // source when a verify fails this time. The downloaded clone stays as a cache.
  rmSync(join(dir, 'capture'), { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const step = async (cmd, args, report) => {
    if (run.stopped) throw new Error('stopped');
    const { exit, error } = await cli(cmd, args, cmd === 'diff' ? checkDiff : checkReport(report));
    if (run.stopped) throw new Error('stopped');
    if (error) throw new Error(`${cmd}: ${error}`);
    return exit;
  };
  push({ ev: 'run', status: 'start', url, dir: dir.slice(ROOT.length + 1).split(sep).join('/'), id: run.id });

  await step('capture', [url, base], join(base, 'baseline.json'));
  await step('localize', [url, clone], join(clone, 'index.html'));

  // Round 1: static discovery through HTML/CSS/JS.
  const seeds = [join(clone, 'index.html')];
  if (existsSync(join(base, 'resources.txt'))) seeds.push(join(base, 'resources.txt'));
  push({ ev: 'loop', round: 1, status: 'start' });
  await step('fetch', [origin, clone, ...seeds], join(clone, 'ASSETS.json'));

  const port = await startCloneServer(clone);
  const cloneUrl = 'http://localhost:' + port + '/';
  run.clonePort = port;
  await new Promise(r => setTimeout(r, 600));

  await step('verify', [url, src, '--shots'], join(src, 'VERIFY.json'));
  await step('verify', [cloneUrl, cl, '--shots'], join(cl, 'VERIFY.json'));

  // Round 2: whatever was only requested at runtime is now in missing.txt.
  // Only fetch again if something really is missing — otherwise a second verify for nothing.
  const readMissing = () => existsSync(join(cl, 'missing.txt'))
    ? readFileSync(join(cl, 'missing.txt'), 'utf8').split('\n').filter(Boolean) : [];
  const missing = readMissing();
  push({ ev: 'loop', round: 1, status: 'end', missing: missing.length });
  if (missing.length) {
    push({ ev: 'loop', round: 2, status: 'start' });
    await step('fetch', [origin, clone, join(cl, 'missing.txt')], join(clone, 'ASSETS.json'));
    await step('verify', [cloneUrl, cl, '--shots'], join(cl, 'VERIFY.json'));
    push({ ev: 'loop', round: 2, status: 'end', missing: readMissing().length });
  }

  await step('interact', [url, src], join(src, 'INTERACTIONS.json'));
  await step('interact', [cloneUrl, cl], join(cl, 'INTERACTIONS.json'));
  await step('responsive', [url, src], join(src, 'RESPONSIVE.json'));
  await step('responsive', [cloneUrl, cl], join(cl, 'RESPONSIVE.json'));

  const exit = await step('diff', [src, cl]);
  push({ ev: 'run', status: 'end', exit });
};

// ── HTTP ────────────────────────────────────────────────────────────────────
// Foreign content is served from the same origin as this interface, because the
// picker has to read its DOM. So its scripts must not run here: they could call
// /api like the interface does. The page is rendered before it is stored (see
// localize --still); what arrives in the frame is a picture made of DOM.
const NO_SCRIPT = "script-src 'none'; object-src 'none'; base-uri 'none'";

const sendFile = (res, base, rel, csp) => {
  // Trust boundary: only serve files below base.
  const p = resolve(base, '.' + rel.replace(/\\/g, '/'));
  if (!p.startsWith(resolve(base) + sep) && p !== resolve(base)) { res.writeHead(403); return res.end('403'); }
  if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end('404'); }
  res.writeHead(200, {
    'content-type': MIME[extname(p).toLowerCase()] || 'application/octet-stream',
    'content-length': statSync(p).size, 'cache-control': 'no-cache',
    ...(csp ? { 'content-security-policy': csp } : {}),
  });
  createReadStream(p).pipe(res);
};

// Any page in any browser tab can POST to 127.0.0.1 without a preflight. Only
// the interface itself may start, stop or replay a run.
const OWN_ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);

const server = createServer((req, res) => handle(req, res).catch(e => {
  // One bad request must not take the whole interface down.
  if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ err: String(e?.message ?? e).slice(0, 200) }));
}));

const handle = async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const path = decodeURIComponent(u.pathname);   // URIError lands in the catch above

  if (req.method === 'POST' && path.startsWith('/api/')
      && req.headers.origin && !OWN_ORIGINS.has(req.headers.origin)) {
    res.writeHead(403, { 'content-type': 'application/json' });
    return res.end('{"err":"foreign origin"}');
  }

  if (path === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    for (const e of run.events) res.write('data: ' + JSON.stringify(e) + '\n\n');   // a reload replays
    if (!run.active) res.write('data: ' + JSON.stringify({ ev: 'idle' }) + '\n\n');
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
    return;
  }

  if (path === '/api/run' && req.method === 'POST') {
    let body = ''; for await (const c of req) body += c;
    let url;
    try { url = new URL(JSON.parse(body).url).href; }
    catch { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"err":"invalid URL"}'); }
    if (run.active) { res.writeHead(409, { 'content-type': 'application/json' }); return res.end('{"err":"A run is already in progress"}'); }
    run.active = true; run.stopped = false; run.events = [];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, url }));
    pipeline(url)
      .catch(e => push({ ev: 'run', status: 'error', err: String(e) }))
      .finally(() => { run.active = false; });
    return;
  }

  // Evidence mode: the diff run against the bundled reference pairs.
  // Needs no Playwright and no three minutes — for developing and showing.
  if (path === '/api/demo' && req.method === 'POST') {
    let body = ''; for await (const c of req) body += c;
    const t = (JSON.parse(body || '{}').target || '').replace(/[^a-z0-9.-]/gi, '');
    const dir = join(ROOT, 'evidence', t);
    if (!t || !existsSync(dir)) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"err":"unknown target"}'); }
    if (run.active) { res.writeHead(409, { 'content-type': 'application/json' }); return res.end('{"err":"A run is already in progress"}'); }
    run.active = true; run.stopped = false; run.events = []; run.url = t; run.dir = dir;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
    push({ ev: 'run', status: 'start', url: t, dir: 'evidence/' + t, demo: true });
    cli('diff', [join(dir, 'source'), join(dir, 'clone')], checkDiff)
      .then(({ exit, error }) => push(error
        ? { ev: 'run', status: 'error', err: `diff: ${error}` }
        : { ev: 'run', status: 'end', exit }))
      .finally(() => { run.active = false; });
    return;
  }

  if (path === '/api/stop' && req.method === 'POST') {
    run.stopped = true;   // pipeline() checks this between steps
    run.child?.kill();
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end('{"ok":true}');
  }

  if (path === '/api/state') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({
      active: run.active, url: run.url, id: run.id,
      events: run.events.length, clonePort: run.clonePort ?? null,
    }));
  }

  // ── Selective Extraction ──────────────────────────────────────────────────

  // Open a target: fetch only the HTML (localize), not the whole page. The
  // assets follow on first access through the proxy further down.
  if (path === '/api/inspect' && req.method === 'POST') {
    let body = ''; for await (const c of req) body += c;
    let url;
    try { url = new URL(JSON.parse(body).url).href; }
    catch { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"err":"invalid URL"}'); }
    if (run.active) { res.writeHead(409, { 'content-type': 'application/json' }); return res.end('{"err":"A run is already in progress"}'); }

    const slug = slugOf(url);
    const dir = join(RUNS, slug, 'site');
    run.active = true; run.stopped = false; run.events = [];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, url, slug, frame: '/__site/' }));

    push({ ev: 'inspect', status: 'start', url, slug });
    mkdirSync(dir, { recursive: true });
    cli('localize', [url, dir, '--still'])
      .then(({ exit }) => {
        site.url = url; site.origin = new URL(url).origin; site.dir = dir; site.slug = slug;
        push({ ev: 'inspect', status: exit === 0 ? 'ready' : 'error', url, slug, frame: '/__site/', exit });
      })
      .finally(() => { run.active = false; });
    return;
  }

  // Measure a target. Runs against the ORIGINAL URL, not the copy — the real
  // runtime is measured; the copy was only used for picking.
  if (path === '/api/extract' && req.method === 'POST') {
    let body = ''; for await (const c of req) body += c;
    let o;
    try { o = JSON.parse(body); new URL(o.url); } catch { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"err":"invalid request"}'); }
    if (!o.selector) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"err":"no selector"}'); }
    if (run.active) { res.writeHead(409, { 'content-type': 'application/json' }); return res.end('{"err":"A run is already in progress"}'); }

    const slug = (o.title || o.selector).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'element';
    const out = join('extractions', slug);
    const args = [o.url, '--selector', o.selector, '--out', out];
    if (o.trigger && o.trigger !== 'auto') args.push('--trigger', o.trigger);
    if (o.scope) args.push('--scope', o.scope);
    if (o.title) args.push('--title', o.title);
    if (o.repeat) args.push('--repeat', String(Number(o.repeat) || 3));

    run.active = true; run.stopped = false; run.events = [];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, slug, out: '/' + out.split(sep).join('/') }));

    push({ ev: 'extract', status: 'start', url: o.url, selector: o.selector, slug, out: '/' + out.split(sep).join('/') });
    // Measure, then write the independent version from it. rebuild stays its
    // own command — it only reads metadata.json and can therefore be repeated
    // without measuring again.
    cli('extract', args)
      .then(async ({ exit }) => {
        if (exit === 0) {
          await cli('rebuild', [out, '--shot']);
          await cli('export', [out, '--all']);
        }
        push({ ev: 'extract', status: exit === 0 ? 'end' : 'error', slug, exit, out: '/' + out.split(sep).join('/') });
      })
      .finally(() => { run.active = false; });
    return;
  }

  // What has already been extracted — for the candidate list in the UI.
  if (path === '/api/extractions') {
    const list = [];
    if (existsSync(EXTRACTIONS)) {
      for (const name of readdirSync(EXTRACTIONS)) {
        const f = join(EXTRACTIONS, name, 'metadata.json');
        if (!existsSync(f)) continue;
        try {
          const m = JSON.parse(readFileSync(f, 'utf8'));
          list.push({ slug: name, title: m.title, category: m.category, triggers: m.triggers,
                      isolatability: m.isolatability, confidence: m.confidence, status: m.status,
                      source: m.source, createdAt: m.createdAt, warnings: (m.warnings || []).length,
                      // Preview image and exports, so the results area can show
                      // more than one line of text per result.
                      previews: m.previews ?? {}, code: m.code ?? {},
                      duration: m.timing?.durationMs ?? null, techniques: m.techniques ?? [] });
        } catch { /* half-written file — try again next time */ }
      }
    }
    list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(list));
  }

  if (path.startsWith('/extractions/')) {
    // Our own script.js runs; markup copied from the source page cannot bring
    // its own. A file with inline script is ours too, but gets an origin of its own.
    const inline = /\.html$/i.test(path) && !/\/index\.html$/i.test(path);
    return sendFile(res, EXTRACTIONS, path.slice(12), inline ? 'sandbox allow-scripts'
      : `script-src http://${req.headers.host}/extractions/; object-src 'none'; base-uri 'none'`);
  }
  if (path.startsWith('/runs/'))         return sendFile(res, RUNS, path.slice(5), 'sandbox');
  if (path.startsWith('/evidence/'))     return sendFile(res, join(ROOT, 'evidence'), path.slice(9));
  if (path.startsWith('/__parity/brand/')) return sendFile(res, join(ROOT, 'brand'), path.slice(15));
  if (path.startsWith('/__parity/'))     return sendFile(res, UI, path.slice(9));
  if (path === '/')                      return sendFile(res, UI, '/index.html');
  if (path === '/__site' || path === '/__site/') return serveSite(res, '/index.html', u.search);

  // Everything else belongs to the inspected page. localize rewrites its
  // absolute origin URLs to root-relative, so its assets land right here — and
  // that is why the interface's own files live under /__parity/.
  if (site.dir) return serveSite(res, path, u.search);
  res.writeHead(404); res.end('404');
};

// ── Serve the inspected page ────────────────────────────────────────────────
// Locally if already there. Otherwise fetch it once from the origin and store
// it. That way nothing has to be downloaded completely beforehand, and what
// was fetched once costs nothing the second time.
const serveSite = async (res, rel, search = '') => {
  if (!site.dir) { res.writeHead(503); return res.end('no inspect target open'); }
  const clean = rel.split('?')[0];
  const p = resolve(site.dir, '.' + clean);
  if (!p.startsWith(resolve(site.dir) + sep) && p !== resolve(site.dir)) { res.writeHead(403); return res.end('403'); }

  if (existsSync(p) && statSync(p).isFile()) return sendFile(res, site.dir, clean, NO_SCRIPT);

  // Not there — ask the origin.
  let upstream;
  try {
    upstream = await fetch(site.origin + clean + search, { headers: { 'user-agent': UA, referer: site.url } });
  } catch (e) {
    push({ ev: 'stderr', cmd: 'proxy', line: clean + ' → ' + String(e).slice(0, 120) });
    res.writeHead(502); return res.end('502');
  }
  if (!upstream.ok) { res.writeHead(upstream.status); return res.end(String(upstream.status)); }

  const buf = Buffer.from(await upstream.arrayBuffer());
  const type = upstream.headers.get('content-type') || typeOf(clean);
  // Only store when the path is unambiguous without a query — otherwise two
  // variants of the same file overwrite each other.
  if (!search) {
    try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, buf); } catch { /* the cache is optional */ }
  }
  push({ ev: 'asset', cmd: 'proxy', path: clean, status: upstream.status, bytes: buf.length });
  res.writeHead(200, { 'content-type': type, 'content-length': buf.length, 'cache-control': 'no-cache', 'content-security-policy': NO_SCRIPT });
  res.end(buf);
};

// ── Shortcut ────────────────────────────────────────────────────────────────
// Start menu entry with the brand mark as icon. Target is node.exe directly
// rather than the .cmd, so no console window sits in the foreground — it runs
// along minimised, visible enough to quit.
if (process.argv.includes('--install')) {
  if (process.platform !== 'win32') {
    console.error('--install is only available on Windows so far.');
    process.exit(1);
  }
  const lnk = join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs/parity.lnk');
  // Single-quote in PowerShell: backslashes are literal there. And go through
  // a file with BOM instead of -Command, otherwise the console code page
  // mangles umlauts in the path — this repo lives under "pläne".
  const q = s => "'" + s.replace(/'/g, "''") + "'";
  const ps = [
    '$s = (New-Object -ComObject WScript.Shell).CreateShortcut(' + q(lnk) + ')',
    '$s.TargetPath = ' + q(process.execPath),
    '$s.Arguments = ' + q('"' + join(ROOT, 'bin/parity.mjs') + '" ui'),
    '$s.WorkingDirectory = ' + q(ROOT),
    '$s.IconLocation = ' + q(join(ROOT, 'brand/app.ico')),
    '$s.Description = ' + q('parity'),
    '$s.WindowStyle = 7',
    '$s.Save()',
  ].join('\n');
  const script = join(tmpdir(), 'parity-shortcut.ps1');
  writeFileSync(script, '﻿' + ps, 'utf8');
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-File', script], { encoding: 'utf8' });
  rmSync(script, { force: true });
  if (r.status !== 0) { console.error(r.stderr || 'Creating the shortcut failed'); process.exit(1); }
  console.log('✓ Start menu: parity');
  console.log('  ' + lnk);
  console.log('  To pin it: right-click in the Start menu → Pin to taskbar');
  process.exit(0);
}

// A second click on the shortcut while an instance is already running is not
// an error but the normal case for an app. Open a window on the running
// instance instead of dying with a stack trace in a minimised console window
// nobody sees.
server.on('error', e => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.log('parity is already running on ' + PORT);
  if (NO_WINDOW) process.exit(1);
  openWindow('http://localhost:' + PORT + '/');
});

server.listen(PORT, HOST, () => {
  const url = 'http://localhost:' + PORT + '/';
  console.log('parity → ' + url);
  if (!NO_WINDOW) openWindow(url);
});

// ── App window ──────────────────────────────────────────────────────────────
// Chrome/Edge in app mode: its own window without address bar, its own
// taskbar entry. No framework, no package — just a launch flag.
// A separate profile directory is mandatory: otherwise the new process hands
// the window to a running browser instance and exits immediately.
function openWindow(url) {
  const L = process.env.LOCALAPPDATA || '';
  const PF = process.env.ProgramFiles || 'C:\\Program Files';
  const P86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const candidates = [
    join(P86, 'Microsoft/Edge/Application/msedge.exe'),
    join(PF, 'Microsoft/Edge/Application/msedge.exe'),
    join(PF, 'Google/Chrome/Application/chrome.exe'),
    join(P86, 'Google/Chrome/Application/chrome.exe'),
    join(L, 'Google/Chrome/Application/chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
  ];
  const bin = candidates.find(p => existsSync(p));
  if (!bin) return console.log('  (no Chrome/Edge found — open it in a browser)');

  const profile = join(RUNS, '.window-profile');
  mkdirSync(profile, { recursive: true });
  const win = spawn(bin, ['--app=' + url, '--user-data-dir=' + profile,
    '--window-size=1600,1000', '--no-first-run', '--no-default-browser-check'], { stdio: 'ignore' });
  // Window closed = program ends. Otherwise a Node process would be left behind.
  win.on('exit', () => { cloneServer?.kill(); run.child?.kill(); process.exit(0); });
  win.on('error', () => console.log('  (window could not be opened — open it in a browser)'));
}

process.on('SIGINT', () => { cloneServer?.kill(); run.child?.kill(); process.exit(0); });
