// The whole path in one call: clone, serve, measure both sides, compare, verdict.
// Files whose address only the runtime knows are fetched the moment the clone
// asks for them, so there is no 404 round to repeat.
//
// It adds no measurement of its own: every step is the same command you can run
// by hand. Probes share one Chromium and run side by side. Because load can
// shift a timing, a difference only counts once a second, quiet run repeats it.
//
// Running it again on the same directory keeps the clone (including your edits)
// and the source reports, so a re-check only measures the clone side.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { emit, detail, JSON_MODE, VERBOSE } from './_emit.mjs';
import { LAUNCH, failWith } from './_browser.mjs';
import { gitBashRoute, pageType } from './clone-site.mjs';
import { createAssetSession } from './fetch-assets.mjs';
import { startServer } from './serve.mjs';

failWith('clone');
const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT = { verify: 'VERIFY.json', interact: 'INTERACTIONS.json', responsive: 'RESPONSIVE.json', motion: 'MOTION.json', depth: 'DEPTH.json' };
const USAGE = 'usage: parity clone <url> [dir] [--all | --pages /a,/b | --pages @file] [--max N] [--samples N] [--media host] [--allow host] [--freeze[=ms]] [--motion] [--steps m.mjs] [--fresh] [--jobs N]';
const started = Date.now();
const stop = message => { console.error(message); emit({ ev: 'done', cmd: 'clone', ok: false, err: message, exit: 2 }); process.exit(2); };

// ── Arguments ───────────────────────────────────────────────────────────────
const flags = new Map(), pos = [];
const SWITCH = ['all', 'motion', 'fresh', 'freeze', 'retry-failed'];
const VALUE = ['pages', 'max', 'samples', 'media', 'media-pages', 'allow', 'concurrency', 'steps', 'jobs'];
for (let argv = process.argv.slice(2), i = 0; i < argv.length; i++) {
  const [, key, val] = /^--([^=]+)(?:=(.*))?$/s.exec(argv[i]) ?? [];
  if (!key) pos.push(argv[i]);
  else if (SWITCH.includes(key)) flags.set(key, val ?? true);
  else if (VALUE.includes(key)) {
    const v = val ?? argv[++i];
    if (!v || v.startsWith('--')) stop('Missing value for --' + key);
    flags.set(key, v);
  } else stop(`Unknown option --${key}\n${USAGE}`);
}
if (!pos[0] || pos.length > 2) stop(USAGE);
const count = (key, fallback) => {
  const n = Number(flags.get(key) ?? fallback);
  if (!Number.isInteger(n) || n < 1) stop(`--${key} needs a whole number from 1`);
  return n;
};
const jobs = count('jobs', Math.min(6, Math.max(2, availableParallelism() >> 1)));
const samples = count('samples', 5);

// Follow the front-door redirect (http → https, bare → www, / → /en) once, so
// both sides are measured at the address the page really lives at.
const asked = new URL(/^https?:\/\//i.test(pos[0]) ? pos[0] : 'https://' + pos[0]);
const front = await fetch(asked, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/153.0.0.0 Safari/537.36' }, signal: AbortSignal.timeout(30000) })
  .catch(e => stop(`Cannot reach ${asked.href}: ${e.cause?.code ?? e.message}`));
await front.body?.cancel().catch(() => {});
const target = new URL(front.url || asked);
const bare = u => u.hostname.replace(/^www\./, '');
if (bare(target) !== bare(asked)) stop(`${asked.href} redirects to another site: ${target.origin}. Run it with that address if that is the page you want.`);

const DIR = resolve(pos[1] ?? target.hostname);
const CLONE = join(DIR, 'clone');
const rel = p => relative(process.cwd(), p).replace(/\\/g, '/') || '.';
mkdirSync(DIR, { recursive: true });

// ── Running the commands ────────────────────────────────────────────────────
const readJson = p => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
let ws;
const tool = (name, args) => new Promise((done, reject) => {
  const child = spawn(process.execPath, [join(HERE, name + '.mjs'), ...args, '--json'],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(ws ? { PARITY_BROWSER_WS: ws } : {}) } });
  const events = [];
  let buf = '', err = '';
  const line = l => { try { events.push(JSON.parse(l)); } catch { /* not an event */ } };
  child.stdout.on('data', d => { const lines = (buf + d).split('\n'); buf = lines.pop(); lines.forEach(line); });
  child.stderr.on('data', d => { err = (err + d).slice(-4000); });
  child.on('error', reject);
  child.on('close', code => {
    line(buf);
    detail(`  ${name} ${args[0]} → exit ${code}`);
    done({ code, events, end: events.findLast(e => e.ev === 'done') ?? {}, err: err.trim() });
  });
});
// At most `jobs` probes at a time.
let running = 0;
const queue = [];
const slot = async work => {
  if (running >= jobs) await new Promise(r => queue.push(r)); else running++;
  try { return await work(); }
  finally { const next = queue.shift(); if (next) next(); else running--; }
};

// ── 1. Clone ────────────────────────────────────────────────────────────────
const pass = ['pages', 'max', 'media', 'media-pages', 'allow', 'concurrency'].flatMap(k => flags.has(k) ? ['--' + k, flags.get(k)] : []);
const many = flags.has('all') || flags.has('pages') || flags.has('retry-failed');
const cloned = await tool('clone-site', [target.href, CLONE, ...pass, ...(flags.has('retry-failed') ? ['--retry-failed'] : many ? [] : ['--single'])]);
const pages = readJson(join(CLONE, 'pages.json')) ?? [];
const route = target.pathname.replace(/\/index\.html?$/i, '/').replace(/\/+$/, '') || '/';
// One page per template: 2,000 pages of one layout are one measurement.
const wanted = flags.has('pages') && !flags.get('pages').startsWith('@')
  ? new Set(flags.get('pages').split(',').map(s => new URL(gitBashRoute(s.trim()), target).pathname.replace(/\/+$/, '') || '/')) : null;
const templates = new Map();
for (const p of pages) {
  if (many ? wanted && !wanted.has(p.route) : p.route !== route) continue;
  if (!templates.has(pageType(p.route))) templates.set(pageType(p.route), p);
}
const picked = [...templates.values()].slice(0, samples);
if (!picked.length) stop(`Nothing was cloned from ${target.href}\n${cloned.err.split('\n').slice(-5).join('\n')}`);

// ── 2. Measure ──────────────────────────────────────────────────────────────
// The clone's own request is what reveals a runtime-assembled address. Fetch the
// file then, keep it on disk, answer with it. A file the source does not have
// either is asked for once and stays a 404.
const late = createAssetSession({ origin: target.origin, outDir: CLONE, onAsset: () => {} });
const server = await startServer({ root: CLONE, port: 0, onMissing: url => { late.addUrls([url]); return late.idle(); } });
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launchServer(LAUNCH);
ws = browser.wsEndpoint();
const PROBES = ['verify', 'interact', 'responsive', ...(flags.has('motion') ? ['motion', 'depth'] : [])];
const freeze = flags.has('freeze') ? ['--freeze' + (flags.get('freeze') === true ? '' : '=' + flags.get('freeze'))] : [];
const extra = { verify: ['--shots', ...freeze], interact: flags.has('steps') ? ['--steps', resolve(flags.get('steps'))] : [] };

const measure = (url, out, probes) => Promise.all(probes.map(p => slot(async () => {
  // Never let an older report stand in for a probe that failed this time.
  rmSync(join(out, REPORT[p]), { force: true });
  const r = await tool(p, [url, out, ...(extra[p] ?? [])]);
  if (r.code || !existsSync(join(out, REPORT[p]))) throw new Error(`${p} failed on ${url}: ${r.end.err ?? (r.err.split('\n')[0] || 'exit ' + r.code)}`);
})));

const measurePage = async page => {
  const slug = page.route === '/' ? 'home' : page.route.slice(1).replace(/[^a-z0-9]+/gi, '-');
  const src = join(DIR, 'capture', slug, 'orig'), cl = join(DIR, 'capture', slug, 'clone');
  const sourceUrl = page.sourceUrl ?? page.url, cloneUrl = base + new URL(page.url).pathname;
  const setup = JSON.stringify({ sourceUrl, PROBES, extra });
  const known = readJson(join(src, 'setup.json'));
  const reused = !flags.has('fresh') && known?.setup === setup && PROBES.every(p => existsSync(join(src, REPORT[p])));
  mkdirSync(src, { recursive: true }); mkdirSync(cl, { recursive: true });
  // allSettled: a failing side must not leave the other one running behind the exit.
  const sides = await Promise.allSettled([reused ? null : measure(sourceUrl, src, PROBES), measure(cloneUrl, cl, PROBES)]);
  const broken = sides.find(s => s.status === 'rejected');
  if (broken) throw broken.reason;
  if (!reused) writeFileSync(join(src, 'setup.json'), JSON.stringify({ setup, at: new Date().toISOString() }));

  const compare = async () => {
    const { events, end, err } = await tool('diff', [src, cl]);
    if (!(end.checked > 0)) throw new Error('diff gave no verdict: ' + (end.err ?? err));
    return { end, notes: events.filter(e => e.ev === 'note'),
      bad: [...events.filter(e => e.ev === 'row' && !e.match && !e.soft),
        ...events.filter(e => e.ev === 'note' && e.kind === 'step' && e.bad).map(e => ({ probe: 'interact', label: 'step ' + e.name, note: e.note }))],
      soft: events.filter(e => e.ev === 'row' && !e.match && e.soft) };
  };
  let result = await compare(), unstable = [];
  if (result.bad.length) {
    const before = result.bad.map(b => b.label);
    for (const p of new Set(result.bad.map(b => b.probe)))
      await Promise.all([reused ? null : measure(sourceUrl, src, [p]), measure(cloneUrl, cl, [p])]);
    result = await compare();
    unstable = before.filter(l => !result.bad.some(b => b.label === l));
  }
  const pixels = [];
  if (freeze.length) {
    await Promise.all(['desktop-top', 'scroll-0', 'scroll-25', 'scroll-50', 'scroll-75', 'scroll-100', 'mobile-top'].map(n => slot(async () => {
      const { end } = await tool('pxdiff', [join(src, n + '.png'), join(cl, n + '.png')]);
      if (!end.ok) pixels.push(`${n} ${end.pct !== undefined ? end.pct + '%' : end.reason}`);
    })));
  }
  const report = readJson(join(cl, 'VERIFY.json'));
  return { route: page.route, ok: result.end.ok, checked: result.end.checked, mismatches: result.end.mismatches,
    differences: result.bad.map(({ label, source, clone, detail: more, note }) => ({ label, source, clone, detail: more, note })),
    hints: result.soft.map(s => `${s.label}: source ${s.source} · clone ${s.clone}`), unstable, pixels: pixels.sort(),
    empty: result.notes.find(n => n.kind === 'empty')?.note, sourceReused: reused ? known.at : null, reports: rel(dirname(src)),
    cloneErrors: report.errors, cloneMissing: report.notFound.map(n => n.status + ' ' + n.url.replace(base, '')), cloneBlocked: report.blocked };
};

const results = [];
let error;
try { for (const p of picked) results.push(await measurePage(p)); }
catch (e) { error = e.message; }
await browser.close();
server.close(); server.closeAllConnections();
const assets = await late.finish();
if (error) stop('✗ no verdict — ' + error);

// ── 3. Verdict ──────────────────────────────────────────────────────────────
const live = assets.externalMedia.filter(m => m.downloaded < m.files);
const failed = readJson(join(CLONE, 'failed.json'))?.failed ?? [];
const ok = results.every(r => r.ok);
const summary = { url: target.href, ok, seconds: Math.round((Date.now() - started) / 1000), clone: rel(CLONE), pages: pages.length,
  failedPages: failed.length, templates: templates.size, lateFiles: assets.downloaded, liveMedia: live.map(m => ({ host: m.host, files: m.files - m.downloaded })), results };
writeFileSync(join(DIR, 'parity.json'), JSON.stringify(summary, null, 2));
emit({ ev: 'done', cmd: 'clone', ...summary, exit: ok ? 0 : 1 });

if (!JSON_MODE) {
  const short = s => VERBOSE ? String(s) : String(s).slice(0, 140);
  const some = (label, list, n = VERBOSE ? 50 : 3) => {
    if (list.length) console.log(`  ${label}: ${list.slice(0, n).map(short).join(' | ')}${list.length > n ? ` | … ${list.length - n} more` : ''}`);
  };
  for (const r of results) {
    const name = results.length > 1 ? r.route + '  ' : '';
    console.log(r.ok ? `✓ ${name}parity: ${r.checked} checks equal`
      : r.mismatches ? `✗ ${name}${r.mismatches} of ${r.checked} checks differ, seen in two runs` : `✗ ${name}no result: ${r.empty}`);
    for (const d of r.differences) {
      if (d.note) console.log(`  ${d.label}: ${short(d.note)}`);
      else if (d.detail?.length) some(d.label, d.detail);
      else console.log(`  ${d.label}: source ${short(d.source)} · clone ${short(d.clone)}`);
    }
    if (!r.ok) { some('clone 404', r.cloneMissing); some('clone errors', r.cloneErrors); some('blocked by guard', r.cloneBlocked); }
    some('not counted', r.hints);
    some('unstable, equal on the second run', r.unstable);
    if (freeze.length) console.log(`  pixels: ${r.pixels.length ? r.pixels.join(', ') : 'all 7 screenshots match'}`);
    if (r.sourceReused) console.log(`  source reports from ${r.sourceReused.slice(0, 16)} reused (--fresh measures again)`);
  }
  if (templates.size > picked.length) console.log(`! ${templates.size - picked.length} more page types not measured (--samples ${templates.size})`);
  if (live.length) console.log(`! images still load live from ${live.map(m => `${m.host} (${m.files - m.downloaded})`).join(', ')} → add --media ${live.map(m => m.host).join(',')}`);
  if (failed.length) console.log(`! ${failed.length} pages incomplete, see ${rel(join(CLONE, 'failed.json'))} → --retry-failed`);
  console.log(`${summary.seconds}s · ${pages.length} page(s) in ${rel(CLONE)} · details ${rel(join(DIR, 'parity.json'))}, screenshots in ${rel(join(DIR, 'capture'))}`);
  console.log(`next: parity serve ${rel(CLONE)} 4173`);
}
process.exitCode = ok ? 0 : 1;
