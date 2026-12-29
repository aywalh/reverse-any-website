// Counter-measurement: compare a source report directory against a clone one.
// This is the point of the whole tool — a clone measured only against itself
// proves nothing.
//
// Usage: node tools/diff.mjs <sourceDir> <cloneDir> [--verbose]
//
// Auto-detects VERIFY.json / INTERACTIONS.json / RESPONSIVE.json in both dirs,
// plus MOTION.json / DEPTH.json as uncounted hints. Prints only what differs;
// --verbose prints the full table.
// Exit code 1 if anything meaningful differs, so it works in CI.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, VERBOSE } from './_emit.mjs';

const [, , A, B] = process.argv;
const invalid = async (reason, err) => {
  console.error(err);
  emit({ ev: 'done', cmd: 'diff', ok: false, mismatches: 0, checked: 0, reason, err, exit: 2 });
  await new Promise(resolve => process.stdout.write('', resolve));
  process.exit(2);
};
if (!A || !B || A.startsWith('--') || B.startsWith('--'))
  await invalid('usage', 'usage: node tools/diff.mjs <sourceDir> <cloneDir>');

const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const list = (x, check) => Array.isArray(x) && x.every(check);
const number = x => Number.isFinite(x);
const string = x => typeof x === 'string';
const issue = x => obj(x) && string(x.url);
const schemas = {
  'VERIFY.json': x => obj(x) && string(x.url) && obj(x.initial) && obj(x.afterScroll) &&
    string(x.initial.title) && number(x.initial.scrollHeight) &&
    Array.isArray(x.initial.canvases) && Array.isArray(x.initial.fonts) &&
    number(x.afterScroll.scrollY) && number(x.afterScroll.imagesLoaded) && number(x.afterScroll.imagesTotal) &&
    (x.afterScroll.canvasNonBlank === undefined || list(x.afterScroll.canvasNonBlank, number)) &&
    list(x.errors ?? [], string) && list(x.failed ?? [], issue) && list(x.notFound ?? [], issue),
  'INTERACTIONS.json': x => obj(x) && number(x.passed) && number(x.total) &&
    list(x.results, r => obj(r) && string(r.name) && typeof r.ok === 'boolean'),
  'RESPONSIVE.json': x => obj(x) &&
    list(x.rows, r => obj(r) && number(r.w) && number(r.scrollHeight) && number(r.overflowX)),
  'MOTION.json': x => obj(x) && list(x.entries, e => obj(e) && string(e.kind) && string(e.ease) && number(e.ms)),
  'DEPTH.json': x => obj(x) && number(x.reach) && string(x.unit),
};
const read = (d, f) => {
  const p = join(d, f);
  let raw;
  try { raw = readFileSync(p, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try {
    const data = JSON.parse(raw);
    if (!schemas[f](data)) throw new Error('unexpected report format');
    return data;
  } catch (e) { throw new Error(p + ': ' + e.message); }
};
let va, vb, ia, ib, ra_, rb_, ma, mb, da, db;
try {
  [va, vb] = [read(A, 'VERIFY.json'), read(B, 'VERIFY.json')];
  [ia, ib] = [read(A, 'INTERACTIONS.json'), read(B, 'INTERACTIONS.json')];
  [ra_, rb_] = [read(A, 'RESPONSIVE.json'), read(B, 'RESPONSIVE.json')];
  [ma, mb] = [read(A, 'MOTION.json'), read(B, 'MOTION.json')];
  [da, db] = [read(A, 'DEPTH.json'), read(B, 'DEPTH.json')];
} catch (e) { await invalid('input', e.message); }
// Colour codes are noise for anything that is not a terminal.
const [G, R, Y, D, X] = process.stdout.isTTY ? ['\x1b[32m', '\x1b[31m', '\x1b[33m', '\x1b[2m', '\x1b[0m'] : ['', '', '', '', ''];
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fmt = v => v === undefined ? '—' : (typeof v === 'object' ? JSON.stringify(v) : String(v));

let rows = [], mismatches = 0, checked = 0, offOrigin = null;
const cmp = (label, a, b, { soft = false, probe = 'verify' } = {}) => {
  if (!soft) checked++;
  const same = eq(a, b);
  if (!same && !soft) mismatches++;
  rows.push({ label, a: fmt(a), b: fmt(b), same, soft });
  emit({ ev: 'row', kind: 'diff', probe, label, source: fmt(a), clone: fmt(b), match: same, soft });
};

// ── verify ────────────────────────────────────────────────────────────────
const canvasStates = values => values?.map(n => n < 0 ? 'unreadable' : n > 8);
if (va && vb) {
  cmp('title', va.initial.title, vb.initial.title);
  cmp('canvas count', va.initial.canvases.length, vb.initial.canvases.length);
  cmp('canvas rendering', canvasStates(va.afterScroll.canvasNonBlank), canvasStates(vb.afterScroll.canvasNonBlank));
  cmp('scrollHeight', va.initial.scrollHeight, vb.initial.scrollHeight);
  // Only meaningful once both reports carry it; older evidence predates the field.
  if (va.initial.scrollLocked !== undefined && vb.initial.scrollLocked !== undefined)
    cmp('document scrolls', !va.initial.scrollLocked, !vb.initial.scrollLocked);
  cmp('scrollY reached', va.afterScroll.scrollY, vb.afterScroll.scrollY);
  cmp('images loaded', `${va.afterScroll.imagesLoaded}/${va.afterScroll.imagesTotal}`,
                       `${vb.afterScroll.imagesLoaded}/${vb.afterScroll.imagesTotal}`);
  cmp('fonts loaded', va.initial.fonts.length, vb.initial.fonts.length);
  // Off-origin noise is not a clone defect. localize strips trackers and the
  // guard blocks the rest, so a tracked original will always show requests,
  // statuses and errors a clone structurally cannot have. Counting them means
  // no real site can ever reach parity — the fix has to cover all three places
  // they show up, not just the first one that was noticed.
  const originOf = u => { try { return new URL(u).origin; } catch { return ''; } };
  const hostOf = u => { try { return new URL(u).host; } catch { return ''; } };
  const split = (r, list) => {
    const origin = originOf(r.url), inn = [], out = [];
    for (const x of list ?? []) (originOf(x.url) === origin ? inn : out).push(x);
    return { inn, out };
  };

  const fa = split(va, va.failed), fb = split(vb, vb.failed);
  const na = split(va, va.notFound), nb = split(vb, vb.notFound);

  // Foreign hosts the clone was never going to reach. Console messages that name
  // one of them describe a request that was removed on purpose.
  const foreign = new Set([...fa.out, ...fb.out, ...na.out, ...nb.out].map(x => hostOf(x.url)).filter(Boolean));
  // Every blocked request also prints one "Failed to load resource" line, and
  // that line carries no host — so it cannot be matched by name. It can be
  // accounted for by number: at most as many of them are dropped as the side
  // actually had off-origin failures. Bounded, so it can never hide a real one.
  const ownErrors = (r, offCount) => {
    const named = (r.errors ?? []).filter(e => e.startsWith('PAGEERROR: ') || ![...foreign].some(h => e.includes(h)));
    let budget = offCount;
    return named.filter(e => {
      if (budget > 0 && /Failed to load resource/i.test(e)) { budget--; return false; }
      return true;
    });
  };

  const offA = fa.out.length + na.out.length, offB = fb.out.length + nb.out.length;
  cmp('console errors', ownErrors(va, offA).length, ownErrors(vb, offB).length);
  cmp('http >= 400', na.inn.length, nb.inn.length);
  cmp('failed requests', fa.inn.length, fb.inn.length);
  // Equal counts alone cannot tell a changed local response/failure from a match.
  const fingerprint = (items, kind) => items.map(item => {
    let route = item.url;
    try { const u = new URL(route); route = u.pathname + u.search; } catch {}
    return [route, item[kind] ?? null];
  }).map(item => JSON.stringify(item)).sort();
  if (na.inn.length && na.inn.length === nb.inn.length)
    cmp('http failure details', fingerprint(na.inn, 'status'), fingerprint(nb.inn, 'status'));
  if (fa.inn.length && fa.inn.length === fb.inn.length)
    cmp('failed request details', fingerprint(fa.inn, 'err'), fingerprint(fb.inn, 'err'));

  if (offA || offB) offOrigin = { source: offA, clone: offB, hosts: [...foreign] };
}

// ── did either side render at all? ────────────────────────────────────────
// Two blank pages match perfectly. Without this the strongest possible result
// and the most worthless one look the same from the outside.
let emptyNote = null;
if (va && vb && va.initial.nodes !== undefined && vb.initial.nodes !== undefined) {
  const blank = r => [r.initial, r.afterScroll].every(s =>
    s.nodes < 60 && s.textLength === 0 && s.canvases?.length === 0 && s.imagesTotal === 0);
  const [ba, bb] = [blank(va), blank(vb)];
  if (ba && bb) emptyNote = 'neither side rendered anything → the run proves nothing';
  else if (ba !== bb) { checked++; mismatches++;
    rows.push({ label: 'page rendered', a: ba ? 'nothing' : 'yes', b: bb ? 'nothing' : 'yes', same: false });
    emit({ ev: 'row', kind: 'diff', probe: 'verify', label: 'page rendered', source: ba ? 'nothing' : 'yes', clone: bb ? 'nothing' : 'yes', match: false });
  }
}

// ── interactions ──────────────────────────────────────────────────────────
let stepNotes = [];
if (ia && ib) {
  cmp('interaction steps passed', `${ia.passed}/${ia.total}`, `${ib.passed}/${ib.total}`, { probe: 'interact' });
  const mapA = new Map(ia.results.map(r => [r.name, r]));
  const mapB = new Map(ib.results.map(r => [r.name, r]));
  for (const [name, ra] of mapA) {
    const rb = mapB.get(name);
    if (!rb) { stepNotes.push({ name, note: 'only present in source', bad: true }); mismatches++; continue; }
    if (ra.ok !== rb.ok) {
      stepNotes.push({ name, note: `source ${ra.ok ? 'ok' : 'fail'} · clone ${rb.ok ? 'ok' : 'fail'}`, bad: true });
      mismatches++;
    } else if (!ra.ok && !rb.ok) {
      // Same failure on both sides = harness limit, not a clone defect.
      stepNotes.push({ name, note: 'failed on both sides → limit of the measurement', bad: false });
    } else if (!eq(ra.value, rb.value)) {
      stepNotes.push({ name, note: `value differs: ${fmt(ra.value).slice(0, 60)} vs ${fmt(rb.value).slice(0, 60)}`, bad: null });
    }
  }
}

// ── responsive ────────────────────────────────────────────────────────────
let respBad = [];
if (ra_ && rb_) {
  const byW = new Map(rb_.rows.map(r => [r.w, r]));
  const sourceWidths = new Set(ra_.rows.map(r => r.w));
  for (const w of byW.keys()) if (!sourceWidths.has(w)) respBad.push(`${w}px measured only in the clone run`);
  for (const row of ra_.rows) {
    const o = byW.get(row.w);
    if (!o) { respBad.push(`${row.w}px missing from the clone run`); continue; }
    if (row.scrollHeight !== o.scrollHeight) respBad.push(`${row.w}px: scrollHeight ${row.scrollHeight} vs ${o.scrollHeight}`);
    if (row.desktopNav !== o.desktopNav || row.burger !== o.burger) respBad.push(`${row.w}px: nav mode differs`);
    if (o.overflowX > 0) respBad.push(`${row.w}px: clone has ${o.overflowX}px horizontal overflow`);
  }
  checked++;
  if (respBad.length) mismatches++;
  rows.push({ label: `responsive (${ra_.rows.length} widths)`, a: `${ra_.rows.length} measured`,
              b: respBad.length ? `${respBad.length} differences` : 'all identical', same: !respBad.length });
  emit({ ev: 'row', kind: 'diff', probe: 'responsive', label: `responsive (${ra_.rows.length} widths)`,
         source: `${ra_.rows.length} measured`, clone: respBad.length ? `${respBad.length} differences` : 'all identical',
         match: !respBad.length, detail: respBad });
}

// ── motion and depth: hints, not counted ──────────────────────────────────
// Both sample a moving page at one moment, and a stripped tracker can carry
// styles of its own. Worth reading, not worth failing a clone over.
if (ma && mb) {
  const sig = m => [...new Set(m.entries.map(e => `${e.kind} ${e.ms}ms ${e.ease}`))].sort();
  const [sa, sb] = [sig(ma), sig(mb)];
  const only = (x, y) => x.filter(s => !y.includes(s));
  const [gone, added] = [only(sa, sb), only(sb, sa)];
  cmp('motion signatures', gone.length || added.length ? `${sa.length}, only here: ${gone.join('; ') || '—'}` : sa.length,
    gone.length || added.length ? `${sb.length}, only here: ${added.join('; ') || '—'}` : sb.length, { soft: true, probe: 'motion' });
}
if (da && db) cmp('scroll reach', `${da.reach} ${da.unit}`, `${db.reach} ${db.unit}`, { soft: true, probe: 'depth' });

// ── a report on one side only ─────────────────────────────────────────────
// Usually the clone-side run crashed before writing. Skipping it silently would
// declare parity on whatever subset happened to survive.
for (const [file, a, b] of [['VERIFY.json', va, vb], ['INTERACTIONS.json', ia, ib], ['RESPONSIVE.json', ra_, rb_]]) {
  if (!a === !b) continue;
  checked++; mismatches++;
  rows.push({ label: file, a: a ? 'present' : 'missing', b: b ? 'present' : 'missing', same: false });
  emit({ ev: 'row', kind: 'diff', label: file, source: a ? 'present' : 'missing', clone: b ? 'present' : 'missing', match: false });
}

// ── output ────────────────────────────────────────────────────────────────
if (!rows.length) await invalid('no-comparable-report',
  `No comparable reports found in ${A} and ${B}. Expected VERIFY.json, INTERACTIONS.json or RESPONSIVE.json.`);

const w = Math.max(...rows.map(r => r.label.length), 12);
const wa = Math.max(...rows.map(r => r.a.length), 6, A.length);
if (VERBOSE) {
  console.log(`\n${D}Source:${X} ${A}\n${D}Clone: ${X} ${B}\n`);
  console.log(`  ${'Metric'.padEnd(w)}  ${'Source'.padEnd(wa)}  Clone`);
  console.log(`  ${'─'.repeat(w)}  ${'─'.repeat(wa)}  ${'─'.repeat(20)}`);
}
for (const r of rows) {
  if (!VERBOSE && r.same) continue;
  const mark = r.same ? `${G}✓${X}` : r.soft ? `${Y}~${X}` : `${R}✗${X}`;
  if (VERBOSE) console.log(`${mark} ${r.label.padEnd(w)}  ${r.a.padEnd(wa)}  ${r.same ? r.b : R + r.b + X}`);
  else console.log(`${mark} ${r.label}: source ${r.a} · clone ${r.b}${r.soft ? ' (not counted)' : ''}`);
}

if (offOrigin) {
  const note = `source ${offOrigin.source} · clone ${offOrigin.clone} — ${offOrigin.hosts.join(', ')}`;
  emit({ ev: 'note', kind: 'offOrigin', name: 'off-origin requests', note, bad: false });
  if (VERBOSE) console.log(`
  ${D}Off-origin requests (not counted):${X} ${note}`);
}

for (const s of stepNotes) emit({ ev: 'note', kind: 'step', name: s.name, note: s.note, bad: s.bad });
const shownSteps = VERBOSE ? stepNotes : stepNotes.filter(s => s.bad !== false);
if (shownSteps.length) {
  if (VERBOSE) console.log(`\n  ${D}Interaction steps:${X}`);
  for (const s of shownSteps) {
    const c = s.bad === true ? R : s.bad === false ? Y : D;
    console.log(`  ${c}·${X} ${s.name}: ${c}${s.note}${X}`);
  }
}
if (respBad.length) {
  if (VERBOSE) console.log(`\n  ${R}Responsive differences:${X}`);
  respBad.slice(0, VERBOSE ? 20 : 5).forEach(s => console.log(`  · ${s}`));
  if (!VERBOSE && respBad.length > 5) console.log(`  · … ${respBad.length - 5} more (--verbose)`);
}

if (emptyNote) {
  emit({ ev: 'note', kind: 'empty', name: 'page rendered', note: emptyNote, bad: true });
  console.log(`
  ${R}⚠ ${emptyNote}${X}`);
}

const ok = mismatches === 0 && !emptyNote;
emit({ ev: 'done', cmd: 'diff', ok, mismatches, checked, ...(!mismatches && emptyNote ? { reason: 'no-result' } : {}), exit: ok ? 0 : 1 });
const verdict = ok ? `✓ Parity reached: ${checked} checks equal`
  : mismatches ? `✗ ${mismatches} of ${checked} checks differ`
  : '✗ No result — there was nothing to compare';
console.log(`${ok ? G : R}${verdict}${X}`);
process.exitCode = ok ? 0 : 1;
