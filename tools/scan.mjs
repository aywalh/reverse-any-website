// Scan a page or a local clone and list everything it is made of: animations,
// hovers, cursor, sounds, 3D models, shaders, fonts, images, look, tech stack.
// Every find carries evidence, certainty and — where code exists — the original
// code with its file:line:col in the clone.
//
// Usage: node tools/scan.mjs <url | clone-dir> [--out scan.json] [--interact] [--deep]
//   --interact  hover + click every interactive candidate; in a clone dir also follow
//               same-origin links (one level) and scan those pages, then go back
//   --deep      add model stats (triangles, materials, animations)
// Writes scan.json and scan/ (previews, saved files, WebAudio .wav) next to it.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createWriteStream, existsSync, statSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { open, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { join, dirname, resolve, basename, extname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emit } from './_emit.mjs';
import { GLOBALS } from './globals.mjs';

const ARGS = process.argv.slice(2);
const flagVal = n => { const i = ARGS.indexOf(n); return i > -1 ? ARGS[i + 1] : undefined; };
const TARGET = ARGS.find((a, i) => !a.startsWith('--') && ARGS[i - 1] !== '--out');
const INTERACT = ARGS.includes('--interact');
const DEEP = ARGS.includes('--deep');
if (!TARGET) {
  console.error('usage: node tools/scan.mjs <url | clone-dir> [--out scan.json] [--interact] [--deep]');
  process.exit(1);
}
const CLONE = existsSync(TARGET) && statSync(TARGET).isDirectory() ? resolve(TARGET) : null;
const OUT = resolve(flagVal('--out') ?? join(CLONE ?? '.', 'scan.json'));
const SCAN_DIR = join(dirname(OUT), 'scan');
mkdirSync(join(SCAN_DIR, 'files'), { recursive: true });
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ── Hooks: run before the page's first script ──────────────────────────────
// Every hooked call records the active trigger and its call stack.
const INIT = () => {
  Error.stackTraceLimit = 50;
  const S = window.__scan = { trigger: { on: 'load' }, events: [], raf: {}, pcm: [], sampleRate: 0 };
  const frames = () => (new Error().stack || '').split('\n').map(l => {
    const m = /((?:https?|file):\/\/[^\s()]+):(\d+):(\d+)\)?\s*$/.exec(l);
    return m && { url: m[1], line: +m[2], col: +m[3] };
  }).filter(Boolean);
  const desc = S.desc = el => {
    if (el == null) return null;
    if (typeof el === 'string') return el;
    if (el === window) return 'window';
    if (el === document) return 'document';
    if (el.length !== undefined && !el.tagName) return el.length ? desc(el[0]) + (el.length > 1 ? ` ×${el.length}` : '') : null;
    if (!el.tagName) return String(el.constructor?.name ?? el);
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(c => c && !/^is-/.test(c)).slice(0, 2) : [];
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + cls.map(c => '.' + c).join('');
  };
  const safe = (v, d = 0) => {
    if (v == null || typeof v !== 'object') return typeof v === 'function' ? 'fn' : v;
    if (v.nodeType || v === window) return desc(v);
    if (d > 2) return '…';
    if (Array.isArray(v)) return v.slice(0, 20).map(x => safe(x, d + 1));
    const o = {}; for (const k of Object.keys(v).slice(0, 40)) o[k] = safe(v[k], d + 1); return o;
  };
  const rec = (type, data) => { const e = { type, ...data, trigger: { ...S.trigger }, stack: frames() }; S.events.push(e); return e; };

  // Sound: media elements, Howler, WebAudio (+ a tap that records the output as PCM)
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...a) {
    const e = rec('media.play', { src: this.currentSrc || this.src, tag: this.tagName.toLowerCase() });
    const dur = () => { if (isFinite(this.duration)) e.durationMs = Math.round(this.duration * 1000); };
    dur(); this.addEventListener('loadedmetadata', dur, { once: true });
    return play.apply(this, a);
  };
  const taps = new WeakMap();
  const tapFor = ctx => {
    if (taps.has(ctx) || !ctx.createScriptProcessor) return taps.get(ctx);
    const sp = ctx.createScriptProcessor(4096, 1, 1);
    S.sampleRate = ctx.sampleRate;
    sp.onaudioprocess = ev => {
      const d = ev.inputBuffer.getChannelData(0);
      if (d.some(s => Math.abs(s) > 1e-4)) S.pcm.push({ key: S.trigger.selector || S.trigger.on, data: Array.from(d) });
    };
    connect.call(sp, ctx.destination);
    taps.set(ctx, sp); return sp;
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...a) {
    if (dest instanceof AudioDestinationNode) { const t = tapFor(this.context); if (t && t !== this) connect.call(this, t); }
    return connect.call(this, dest, ...a);
  };
  for (const name of ['AudioContext', 'webkitAudioContext']) {
    const AC = window[name]; if (!AC) continue;
    const W = function (...a) { const c = new AC(...a); rec('audio.context', {}); return c; };
    W.prototype = AC.prototype; window[name] = W;
  }
  const start = AudioScheduledSourceNode.prototype.start;
  AudioScheduledSourceNode.prototype.start = function (...a) {
    rec('audio.start', { node: this.constructor.name, wave: this.type, freq: this.frequency?.value });
    return start.apply(this, a);
  };

  // WebGL shaders
  for (const P of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!P) continue;
    const ss = P.prototype.shaderSource;
    P.prototype.shaderSource = function (sh, src) {
      rec('gl.shader', { src, stage: this.getShaderParameter(sh, this.SHADER_TYPE) === this.FRAGMENT_SHADER ? 'fragment' : 'vertex' });
      return ss.call(this, sh, src);
    };
  }

  // Network: who asked for which file
  const f = window.fetch;
  window.fetch = function (input, ...a) { rec('net.fetch', { url: new URL(String(input?.url ?? input), location.href).href }); return f.call(this, input, ...a); };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, url, ...a) { rec('net.xhr', { url: new URL(String(url), location.href).href }); return open.call(this, m, url, ...a); };

  // Render loops: count rAF calls per call site (stack only once per site)
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = function (cb) {
    const fr = frames()[0]; const k = fr ? `${fr.url}:${fr.line}:${fr.col}` : '?';
    (S.raf[k] ??= { n: 0, stack: frames() }).n++;
    return raf.call(window, cb);
  };

  // Listener registrations (handlers themselves come from CDP, this adds the call site)
  const ael = EventTarget.prototype.addEventListener;
  const WATCH = /^(mouse|pointer|click|dblclick|wheel|scroll|key|touch|focus|blur)/;
  EventTarget.prototype.addEventListener = function (type, fn, ...a) {
    if (WATCH.test(type)) rec('listen', { evt: type, target: desc(this) });
    return ael.call(this, type, fn, ...a);
  };
  if (window.CSS?.registerProperty) {
    const rp = CSS.registerProperty;
    CSS.registerProperty = function (def) { rec('css.registerProperty', { name: def?.name }); return rp.call(this, def); };
  }

  // Libraries that land on window later: wrap them the moment they are assigned
  const wrapLib = {
    gsap: g => {
      if (g.__scanWrapped) return g; // gsap assigns itself to window twice
      g.__scanWrapped = true;
      for (const m of ['to', 'from', 'fromTo', 'set']) {
        const o = g[m]; if (typeof o !== 'function') continue;
        g[m] = function (...a) { rec('gsap.' + m, { targets: desc(a[0]), vars: safe(a[m === 'fromTo' ? 2 : 1]), fromVars: m === 'fromTo' ? safe(a[1]) : undefined }); return o.apply(this, a); };
      }
      return g;
    },
    Howl: H => {
      const p = H?.prototype?.play;
      if (p) H.prototype.play = function (...a) { rec('howl.play', { src: [].concat(this._src)[0] }); return p.apply(this, a); };
      return H;
    },
    ScrollTrigger: T => {
      const c = T?.create;
      if (c) T.create = function (vars, ...a) { rec('st.create', { vars: safe(vars) }); return c.call(this, vars, ...a); };
      return T;
    },
  };
  for (const [name, wrap] of Object.entries(wrapLib)) {
    let v;
    Object.defineProperty(window, name, { configurable: true, enumerable: true, get: () => v, set: x => { v = x && wrap(x); } });
  }
};

// ── Page-side collectors ────────────────────────────────────────────────────
const COLLECT = (GLOBALS) => {
  const S = window.__scan, desc = S.desc;
  const rules = { hover: [], fontFace: [], keyframes: [] };
  let blocked = 0;
  const walk = (list, href) => {
    for (const r of list) {
      if (r.type === 1 && /:hover\b/.test(r.selectorText)) rules.hover.push({ selector: r.selectorText, css: r.cssText, href });
      else if (r.type === 5) rules.fontFace.push({ family: r.style.getPropertyValue('font-family').replace(/["']/g, '').trim(), src: r.style.getPropertyValue('src'), weight: r.style.getPropertyValue('font-weight'), href });
      else if (r.type === 7) rules.keyframes.push({ name: r.name, css: r.cssText, href });
      else if (r.cssRules) walk(r.cssRules, href);
    }
  };
  for (const s of document.styleSheets) { try { walk(s.cssRules, s.href || location.href); } catch { blocked++; } }
  for (const h of rules.hover) {
    const base = h.selector.split(',')[0].replace(/:hover\b/g, '').trim();
    let els = []; try { els = [...document.querySelectorAll(base)]; } catch {}
    h.base = base; h.count = els.length;
    h.transition = els[0] ? getComputedStyle(els[0]).transition : null;
  }
  const visible = [...document.body.querySelectorAll('*')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.height; });
  for (const f of rules.fontFace) {
    const used = visible.filter(e => getComputedStyle(e).fontFamily.replace(/["']/g, '').split(',')[0].trim() === f.family);
    f.usedBy = [...new Set(used.map(desc))].slice(0, 12); f.usedCount = used.length;
    f.loaded = [...document.fonts].filter(x => x.family.replace(/["']/g, '') === f.family).map(x => `${x.weight} ${x.style} ${x.status}`);
  }
  // Look: palette by painted area, radii, shadows, gradients
  const bg = {}, fg = {}, radii = {}, shadows = new Set(), grads = new Set();
  for (const e of visible) {
    const cs = getComputedStyle(e), r = e.getBoundingClientRect(), a = r.width * r.height;
    if (!/rgba\(.*, 0\)|transparent/.test(cs.backgroundColor)) bg[cs.backgroundColor] = (bg[cs.backgroundColor] || 0) + a;
    if (e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) fg[cs.color] = (fg[cs.color] || 0) + 1;
    if (cs.borderRadius !== '0px') radii[cs.borderRadius] = (radii[cs.borderRadius] || 0) + 1;
    if (cs.boxShadow !== 'none') shadows.add(cs.boxShadow);
    if (/gradient/.test(cs.backgroundImage)) grads.add(cs.backgroundImage);
  }
  const top = (o, n) => { const t = Object.values(o).reduce((a, b) => a + b, 0) || 1; return Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => ({ value: k, share: +(v / t).toFixed(3) })); };
  const versions = { gsap: window.gsap?.version, THREE: window.THREE?.REVISION, React: window.React?.version, Vue: window.Vue?.version, PIXI: window.PIXI?.VERSION, ScrollTrigger: window.ScrollTrigger?.version };
  return {
    title: document.title,
    generator: document.querySelector('meta[name=generator]')?.content ?? null,
    globals: GLOBALS.filter(k => window[k] !== undefined).map(k => ({ name: k, version: versions[k] ?? null })),
    scrollTriggers: (window.ScrollTrigger?.getAll?.() ?? []).map(st => ({ trigger: desc(st.trigger), start: st.vars?.start, end: st.vars?.end, scrub: st.vars?.scrub ?? null, pin: !!st.vars?.pin })),
    rules, blockedSheets: blocked,
    canvases: [...document.querySelectorAll('canvas')].map(c => ({ sel: desc(c), w: c.width, h: c.height })),
    images: [...document.images].map(i => ({ src: i.currentSrc || i.src, sel: desc(i), w: i.naturalWidth, h: i.naturalHeight })),
    videos: [...document.querySelectorAll('video')].map(v => ({ src: v.currentSrc || v.src, sel: desc(v) })),
    bgImages: visible.map(e => [desc(e), getComputedStyle(e).backgroundImage]).filter(([, b]) => /url\(/.test(b)).map(([sel, b]) => ({ sel, src: /url\(["']?([^"')]+)/.exec(b)[1] })),
    cursorNone: ['html', 'body'].some(t => getComputedStyle(document.querySelector(t)).cursor === 'none'),
    fixed: visible.filter(e => getComputedStyle(e).position === 'fixed').map(e => { const r = e.getBoundingClientRect(); return { sel: desc(e), x: r.x + r.width / 2, y: r.y + r.height / 2, transform: getComputedStyle(e).transform }; }),
    look: { palette: top(bg, 8), text: top(fg, 5), radii: top(radii, 6), shadows: [...shadows].slice(0, 6), gradients: [...grads].slice(0, 6) },
  };
};

// ── Helpers on the node side ────────────────────────────────────────────────
const freePort = () => new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const wait = ms => new Promise(r => setTimeout(r, ms));
// ponytail: library detection by path/name; a bundled app that inlines a library
// into its own chunk counts as site code. Upgrade: fingerprint file contents.
const isLib = url => /\/(vendor|node_modules|libs?|cdn)\/|three(\.module|\.core)?(\.min)?\.js|gsap|ScrollTrigger|howler|pixi|babylon|lottie|\.min\.js(\?|$)/i.test(url);
const EXT = {
  sound: /\.(mp3|wav|ogg|m4a|aac|flac|opus)(\?|$)/i,
  model3d: /\.(glb|gltf|fbx|obj|usdz|splat|ply|drc)(\?|$)/i,
  font: /\.(woff2?|ttf|otf)(\?|$)/i,
  video: /\.(mp4|webm|mov|m3u8)(\?|$)/i,
  lottie: /\.(lottie)(\?|$)|lottie.*\.json(\?|$)/i,
  rive: /\.riv(\?|$)/i,
};

let BASE; // page URL
const fileOf = url => {
  try {
    const u = new URL(url, BASE);
    if (u.origin !== new URL(BASE).origin) return u.href;
    let p = decodeURIComponent(u.pathname);
    if (p.endsWith('/')) p += 'index.html';
    return p.replace(/^\//, '');
  } catch { return url; }
};
const texts = new Map();
const textOf = async url => {
  const k = url.split('#')[0];
  if (!texts.has(k)) texts.set(k, fetch(k).then(r => r.ok ? r.text() : null).catch(() => null));
  return texts.get(k);
};
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;

const dedent = lines => {
  const ind = Math.min(...lines.filter(l => l.trim()).map(l => /^\s*/.exec(l)[0].length));
  return lines.map(l => l.slice(ind)).join('\n').trimEnd();
};
// Minified code: take the balanced expression starting at col, then break it into
// indented lines after { and ; and before }. Strings and template literals stay whole.
// ponytail: line-breaker, not a formatter; prettier is exact but a new dependency
// (waits for the user's yes).
const unminify = (row, col) => {
  let out = '', depth = 0, q = null, ind = 0;
  const nl = () => { out = out.trimEnd() + '\n' + '  '.repeat(Math.max(0, ind)); };
  // Back up to the start of the enclosing statement: a stack col points at "to" in
  // "gsap.to(", a listener col at "() =>" inside "el.addEventListener(…".
  let start = Math.max(0, col - 1);
  for (let d = 0; start > 0; start--) {
    const c = row[start - 1];
    if (')]'.includes(c)) d++; else if ('(['.includes(c)) d--;
    else if (d <= 0 && ';{}'.includes(c)) break;
  }
  for (let i = start; i < row.length && out.length < 4000; i++) {
    const ch = row[i];
    if (!q && ch === ' ' && /\n *$/.test(out)) continue;
    out += ch;
    if (q) { if (ch === '\\') out += row[++i] ?? ''; else if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === '{') { ind++; nl(); }
    else if (ch === ';' && row[i + 1] !== '}') nl();
    if (row[i + 1] === '}') { ind--; nl(); }
    if (depth <= 0 && /[;)}\],]/.test(ch) && i > start) break;
  }
  return out.replace(/\n\s*\n/g, '\n').trim();
};

// The statement or block that starts at line:col, ended where brackets balance.
const snippetAt = (text, line, col = 1) => {
  const L = text.split('\n');
  const row = L[line - 1] ?? '';
  if (row.length > 400) return { code: unminify(row, col), minified: true };
  let depth = 0; const out = [];
  for (let i = line - 1; i < L.length && out.length < 60; i++) {
    out.push(L[i]);
    for (const ch of L[i].replace(/(["'])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '')) {
      if ('{(['.includes(ch)) depth++; else if ('})]'.includes(ch)) depth--;
    }
    if (depth <= 0 && L[i].trim()) break;
  }
  return { code: dedent(out) };
};
// Walk up from a line to the function that contains it (render loops).
const enclosingFn = (text, line) => {
  const L = text.split('\n');
  for (let i = line - 1; i >= Math.max(0, line - 40); i--) if (/\bfunction\b|=>\s*\{/.test(L[i])) return i + 1;
  return line;
};

// ── Source maps (v3, own VLQ decoder) ───────────────────────────────────────
// Found via "//# sourceMappingURL=" (file or data: URL) or, in a clone, a .map
// file next to the script. Maps a generated line:col back to the original.
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const decodeMappings = str => str.split(';').map(line => line.split(',').filter(Boolean).map(seg => {
  const v = []; let n = 0, shift = 0;
  for (const ch of seg) {
    const d = B64.indexOf(ch); n += (d & 31) << shift;
    if (d & 32) shift += 5; else { v.push(n & 1 ? -(n >>> 1) : n >>> 1); n = 0; shift = 0; }
  }
  return v;
}));
const maps = new Map();
const mapOf = url => {
  if (maps.has(url)) return maps.get(url);
  const p = (async () => {
    const text = await textOf(url); if (!text) return null;
    const ref = /\/\/[#@]\s*sourceMappingURL=(\S+)\s*$/m.exec(text.slice(-4000))?.[1];
    if (!ref && !CLONE) return null; // live site: only maps the site itself points to
    const mapUrl = ref ? new URL(ref, url).href : url.split(/[?#]/)[0] + '.map';
    const inline = mapUrl.startsWith('data:');
    const json = inline
      ? JSON.parse(Buffer.from(mapUrl.slice(mapUrl.indexOf(',') + 1), /;base64,/.test(mapUrl) ? 'base64' : 'utf8').toString())
      : await fetch(mapUrl).then(r => r.ok ? r.json() : null).catch(() => null);
    if (!json?.mappings) return null;
    // absolute [genCol, src, origLine, origCol] per generated line (src/line/col carry across lines)
    let src = 0, ol = 0, oc = 0;
    const lines = decodeMappings(json.mappings).map(segs => {
      let gc = 0;
      return segs.map(v => { gc += v[0]; if (v.length < 4) return null; src += v[1]; ol += v[2]; oc += v[3]; return [gc, src, ol, oc]; }).filter(Boolean);
    });
    const base = new URL(json.sourceRoot ? json.sourceRoot.replace(/\/?$/, '/') : './', inline ? url : mapUrl).href;
    return { lines, sources: json.sources.map(s => new URL(s, base).href), content: json.sourcesContent ?? [], mapFile: inline ? 'inline' : fileOf(mapUrl) };
  })().catch(() => null);
  maps.set(url, p); return p;
};
const originalAt = async (url, line, col) => {
  const m = await mapOf(url); if (!m) return null;
  const segs = m.lines[line - 1]; if (!segs?.length) return null;
  let seg = segs[0]; for (const s of segs) { if (s[0] <= col - 1) seg = s; else break; }
  const oLine = seg[2] + 1, oCol = seg[3] + 1 + Math.max(0, col - 1 - seg[0]);
  const srcUrl = m.sources[seg[1]];
  const text = m.content[seg[1]] ?? await textOf(srcUrl);
  return { file: fileOf(srcUrl), source: `${fileOf(srcUrl)}:${oLine}:${oCol}`, map: m.mapFile, ...(text ? { code: snippetAt(text, oLine, oCol).code } : {}) };
};

const codeAt = async (url, line, col, opts = {}) => {
  const text = await textOf(url);
  if (!text) return {};
  const start = opts.fn ? enclosingFn(text, line) : line;
  const sn = snippetAt(text, start, start === line ? col : 1);
  const original = /\.(m?js|cjs)(\?|$)/.test(url) ? await originalAt(url, line, col) : null;
  return { code: sn.code, ...(sn.minified ? { minified: true } : {}), source: `${fileOf(url)}:${start}:${start === line ? col : 1}`, file: fileOf(url), ...(original ? { original } : {}) };
};

const saved = new Map(), savedNames = new Set(), nextSuffix = new Map();
const saveFile = async input => {
  const url = new URL(input, BASE);
  url.hash = '';
  if (saved.has(url.href)) return saved.get(url.href);
  const base = basename(url.pathname) || 'file';
  const key = base.toLowerCase();
  const ext = extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  let name = base, suffix = nextSuffix.get(key) ?? 1;
  while (savedNames.has(name.toLowerCase())) name = stem + '-' + ++suffix + ext;
  nextSuffix.set(key, suffix);
  savedNames.add(name.toLowerCase());
  const rel = 'scan/files/' + name;
  const dest = join(SCAN_DIR, 'files', name);
  const tmp = dest + '.' + randomUUID() + '.partial';
  const p = (async () => {
    try {
      const signal = AbortSignal.timeout(45000);
      const response = await fetch(url, { signal });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); return null; }
      if (response.body) await pipeline(Readable.fromWeb(response.body), createWriteStream(tmp, { flags: 'wx' }), { signal });
      else await writeFile(tmp, '', { flag: 'wx' });
      const bytes = (await stat(tmp)).size;
      const stats = DEEP && EXT.model3d.test(url.href) ? await glbFileStats(tmp, bytes) : undefined;
      await rename(tmp, dest);
      return { rel, bytes, stats };
    } catch { return null; }
    finally { await unlink(tmp).catch(() => {}); }
  })();
  saved.set(url.href, p);
  return p;
};

const glbFileStats = async (path, bytes) => {
  if (bytes < 20) return null;
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(20);
    if ((await file.read(header, 0, 20, 0)).bytesRead !== 20 || header.readUInt32LE(0) !== 0x46546c67) return null;
    const size = header.readUInt32LE(12);
    if (!size || size > bytes - 20 || size > 64 * 1024 * 1024) return null;
    const info = Buffer.alloc(20 + size);
    header.copy(info);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(info, 20 + offset, size - offset, 20 + offset);
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    return glbStats(info);
  } catch { return null; }
  finally { await file.close(); }
};

const glbStats = buf => {
  try {
    if (buf.readUInt32LE(0) !== 0x46546c67) return null;
    const len = buf.readUInt32LE(12), j = JSON.parse(buf.slice(20, 20 + len).toString());
    let tris = 0;
    for (const m of j.meshes ?? []) for (const p of m.primitives ?? []) {
      const a = j.accessors[p.indices ?? p.attributes.POSITION]; if (a && (p.mode ?? 4) === 4) tris += a.count / 3;
    }
    return { meshes: (j.meshes ?? []).length, triangles: Math.round(tris), materials: (j.materials ?? []).map(m => m.name ?? '?'), animations: (j.animations ?? []).map(a => a.name ?? '?'), textures: (j.textures ?? []).length };
  } catch { return null; }
};

const wav = (samples, rate) => {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => b.writeInt16LE(Math.max(-1, Math.min(1, s)) * 32767 | 0, 44 + i * 2));
  return b;
};

const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x';
const site = stack => stack?.find(f => !isLib(f.url));

// ── Run ─────────────────────────────────────────────────────────────────────
const run = async () => {
  let server;
  if (CLONE) {
    const port = await freePort();
    server = spawn(process.execPath, [join(ROOT, 'tools/serve.mjs'), CLONE, String(port)], { stdio: 'ignore' });
    process.on('exit', () => server.kill());
    BASE = `http://127.0.0.1:${port}/`;
    for (let i = 0; i < 50 && !(await fetch(BASE).then(() => true).catch(() => false)); i++) await wait(100);
  } else BASE = TARGET;

  emit({ ev: 'phase', name: 'scan', status: 'start', url: BASE });
  console.log('→ scan', CLONE ?? BASE);
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(INIT);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const scripts = new Map();
  cdp.on('Debugger.scriptParsed', e => scripts.set(e.scriptId, e.url));
  await cdp.send('Debugger.enable');
  const responses = new Map();
  page.on('response', r => responses.set(r.url(), { status: r.status(), ct: r.headers()['content-type'] ?? '' }));

  const HOVER = /^(mouseenter|mouseover|pointerenter|pointerover|mouseleave|mouseout|pointerleave)$/;
  const WATCH = /^(mouse|pointer|click|dblclick|wheel|scroll|key|touch)/;

  // One pass over the page that is currently loaded: listeners, scroll, cursor,
  // optional interaction, then everything the hooks recorded. `sub` = a page
  // reached through a link (no screenshot, no cursor sweep, no further links).
  const pass = async (sub = false) => {
    const pageFile = fileOf(page.url());
    const setTrigger = t => page.evaluate(t => { window.__scan.trigger = t; }, { ...t, page: pageFile });
    await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
    await wait(1500);
    await setTrigger({ on: 'load' });
    if (!sub) await page.screenshot({ path: join(SCAN_DIR, 'page.png') }).catch(() => {});

    // CDP: every listener on window, document and each element
    const listeners = [];
    const { result: n } = await cdp.send('Runtime.evaluate', { expression: 'window.__scanEls=[window,document,...document.querySelectorAll("*")].slice(0,4000);__scanEls.length', returnByValue: true });
    const { result: descs } = await cdp.send('Runtime.evaluate', { expression: '__scanEls.map(__scan.desc)', returnByValue: true });
    for (let i = 0; i < n.value; i++) {
      const { result } = await cdp.send('Runtime.evaluate', { expression: `__scanEls[${i}]`, objectGroup: 'scan' });
      const { listeners: ls } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
      for (const l of ls) if (WATCH.test(l.type) && scripts.get(l.scriptId)) {
        listeners.push({ el: descs.value[i], page: pageFile, type: l.type, url: scripts.get(l.scriptId), line: l.lineNumber + 1, col: l.columnNumber + 1 });
      }
    }
    await cdp.send('Runtime.releaseObjectGroup', { objectGroup: 'scan' });

    // Scroll through (scroll reveals, lazy loads)
    await setTrigger({ on: 'scroll' });
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y <= h; y += 600) { await page.evaluate(v => window.scrollTo(0, v), y); await wait(250); }
    await wait(800);
    await page.evaluate(() => window.scrollTo(0, 0)); await wait(500);

    // Custom cursor: sweep the mouse, see which fixed element follows it
    const follow = [];
    if (!sub) {
      await setTrigger({ on: 'mousemove' });
      await page.mouse.move(300, 300, { steps: 4 }); await wait(150);
      const a = (await page.evaluate(COLLECT, GLOBALS)).fixed;
      await page.mouse.move(900, 600, { steps: 6 }); await wait(150);
      const b = (await page.evaluate(COLLECT, GLOBALS)).fixed;
      for (const f of b) {
        const o = a.find(x => x.sel === f.sel);
        if (o && Math.abs((f.x - o.x) - 600) < 30 && Math.abs((f.y - o.y) - 300) < 30) follow.push(f.sel);
      }
    }

    // --interact: hover and click every candidate; same-origin links are only
    // collected here and followed after this pass (navigating wipes the hook log)
    const links = [];
    if (INTERACT) {
      const cands = await page.evaluate(() => {
        const els = new Set([...document.querySelectorAll('a,button,[role=button],[onclick],input,select,summary,label')]);
        for (const s of document.styleSheets) { try { for (const r of s.cssRules) if (r.selectorText && /:hover/.test(r.selectorText)) for (const e of document.querySelectorAll(r.selectorText.split(',')[0].replace(/:hover/g, ''))) els.add(e); } catch {} }
        window.__scanCands = [...els].slice(0, 80);
        return window.__scanCands.map(e => ({ sel: window.__scan.desc(e), tag: e.tagName.toLowerCase(), href: e.href || null }));
      });
      const clickable = new Set(listeners.filter(l => /click|pointerdown|mousedown/.test(l.type)).map(l => l.el));
      for (let i = 0; i < cands.length; i++) {
        const c = cands[i];
        const r = await page.evaluate(i => { const e = window.__scanCands[i]; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return b.width && b.height ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null; }, i);
        if (!r) continue;
        await setTrigger({ on: 'hover', selector: c.sel });
        await page.mouse.move(r.x, r.y, { steps: 3 }); await wait(350);
        if (c.tag === 'a') {
          const u = c.href && new URL(c.href);
          if (u && u.origin === new URL(BASE).origin && u.href.split('#')[0] !== page.url().split('#')[0]) links.push({ sel: c.sel, href: u.href.split('#')[0] });
        } else if (c.tag === 'button' || clickable.has(c.sel)) {
          await setTrigger({ on: 'click', selector: c.sel });
          await page.mouse.click(r.x, r.y); await wait(600);
        }
        await page.mouse.move(2, 2); await wait(100);
      }
    }

    await wait(500);
    const D = await page.evaluate(COLLECT, GLOBALS);
    const S = await page.evaluate(() => ({ events: window.__scan.events, raf: window.__scan.raf, pcm: window.__scan.pcm, sampleRate: window.__scan.sampleRate }));
    return { page: pageFile, D, S, listeners, follow, links: [...new Map(links.map(l => [l.href, l])).values()] };
  };

  await page.goto(BASE, { waitUntil: 'load', timeout: 90000 });
  BASE = page.url();
  const pages = [await pass()];

  // Follow same-origin links, only in a local clone (never navigate around a live site).
  // ponytail: one level deep; links on the followed pages are not followed again.
  if (INTERACT && CLONE) for (const l of pages[0].links) {
    console.log('  → follow', fileOf(l.href));
    await page.goto(l.href, { waitUntil: 'load', timeout: 30000, referer: BASE }).catch(() => {});
    if (page.url().split('#')[0] !== l.href) continue;
    const p = await pass(true); p.via = l.sel; pages.push(p);
    await page.goBack({ waitUntil: 'load' }).catch(() => {});
  }

  // Merge: the main page leads (look, cursor, globals), the rest adds what it found
  const [main] = pages;
  const D = { ...main.D, rules: { hover: [], fontFace: [], keyframes: [] }, images: [], videos: [], bgImages: [], scrollTriggers: [] };
  for (const p of pages) {
    for (const k of Object.keys(D.rules)) D.rules[k].push(...p.D.rules[k].map(r => ({ ...r, page: p.page })));
    for (const k of ['images', 'videos', 'bgImages', 'scrollTriggers']) D[k].push(...p.D[k]);
  }
  const S = { events: pages.flatMap(p => p.S.events), raf: Object.assign({}, ...pages.map(p => p.S.raf)), pcm: pages.flatMap(p => p.S.pcm), sampleRate: Math.max(...pages.map(p => p.S.sampleRate)) };
  const listeners = pages.flatMap(p => p.listeners);
  const follow = main.follow;

  // ── Detectors → items ──────────────────────────────────────────────────────
  const items = [], itemByKey = new Map();
  const add = it => {
    const key = [it.kind, it.name, it.source ?? it.file ?? ''].join('|');
    const prev = itemByKey.get(key);
    if (prev) { prev.count++; if (it.selector && !prev.selectors.includes(it.selector)) prev.selectors.push(it.selector); return prev; }
    it._key = key; it.count = 1; it.selectors = it.selector ? [it.selector] : [];
    items.push(it); itemByKey.set(key, it); return it;
  };
  const firstClick = new Map(), firstClickOnPage = new Map();
  for (const l of listeners) if (/click|pointerdown|mousedown/.test(l.type)) {
    if (!firstClick.has(l.el)) firstClick.set(l.el, l);
    const key = JSON.stringify([l.el, l.page]);
    if (!firstClickOnPage.has(key)) firstClickOnPage.set(key, l);
  }
  const clickHandler = (sel, pg) => pg ? firstClickOnPage.get(JSON.stringify([sel, pg])) : firstClick.get(sel);

  // Animations: GSAP calls (hook), ScrollTrigger list (runtime), @keyframes (css)
  for (const e of S.events.filter(e => e.type.startsWith('gsap.'))) {
    const f = site(e.stack); if (!f) continue;
    const st = e.vars?.scrollTrigger;
    const trig = st ? { on: 'scroll', selector: typeof st === 'object' ? st.trigger : st, start: st.start, end: st.end, scrub: st.scrub } : { on: e.trigger.on, selector: e.trigger.selector, page: e.trigger.page };
    add({
      kind: 'animation', name: `${e.type}(${JSON.stringify(e.targets)})`, trigger: trig, selector: e.targets,
      values: e.vars, ...(e.fromVars ? { fromValues: e.fromVars } : {}),
      evidence: ['hook:' + e.type, ...(st ? ['runtime:ScrollTrigger.getAll'] : [])], certainty: 'exact',
      ...(await codeAt(f.url, f.line, f.col)),
    });
  }
  for (const k of D.rules.keyframes) {
    const text = await textOf(k.href); const idx = text?.indexOf('@keyframes ' + k.name) ?? -1;
    add({ kind: 'animation', name: '@keyframes ' + k.name, evidence: ['css:@keyframes'], certainty: 'exact', file: fileOf(k.href),
      ...(idx > -1 ? { source: `${fileOf(k.href)}:${lineOf(text, idx)}:1`, code: snippetAt(text, lineOf(text, idx)).code } : { code: k.css }) });
  }
  // Render loops
  for (const [, r] of Object.entries(S.raf)) {
    const f = site(r.stack); if (!f) continue;
    add({ kind: 'loop', name: 'requestAnimationFrame loop', calls: r.n, evidence: ['hook:requestAnimationFrame'], certainty: 'exact', ...(await codeAt(f.url, f.line, f.col, { fn: true })) });
  }

  // Hover: CSS rules + JS listeners (CDP)
  for (const hr of D.rules.hover) {
    const text = await textOf(hr.href);
    const idx = text?.indexOf(hr.selector.split(',')[0]) ?? -1;
    add({ kind: 'hover', name: hr.selector, trigger: { on: 'hover', selector: hr.base, page: hr.page }, selector: hr.base, elements: hr.count, transition: hr.transition,
      evidence: ['css:rule'], certainty: 'exact', file: fileOf(hr.href),
      ...(idx > -1 ? { source: `${fileOf(hr.href)}:${lineOf(text, idx)}:1`, code: snippetAt(text, lineOf(text, idx)).code } : { code: hr.css }) });
  }
  const regs = new Map();
  for (const e of S.events) if (e.type === 'listen') {
    const key = JSON.stringify([e.evt, e.target, e.trigger.page]);
    if (!regs.has(key)) regs.set(key, e);
  }
  for (const l of listeners) {
    const reg = regs.get(JSON.stringify([l.type, l.el, l.page]));
    const rf = site(reg?.stack);
    if (isLib(l.url) && (!reg || isLib(reg.stack[0]?.url ?? ''))) continue; // a library's own plumbing (ScrollTrigger's wheel/touch handlers)
    const base = { evidence: ['cdp:DOMDebugger.getEventListeners', ...(reg ? ['hook:addEventListener'] : [])], certainty: 'exact',
      ...(await codeAt(l.url, l.line, l.col)), ...(rf ? { registeredAt: `${fileOf(rf.url)}:${rf.line}:${rf.col}` } : {}) };
    if (HOVER.test(l.type) && !/^(window|document)$/.test(l.el)) add({ kind: 'hover', name: `${l.el} · ${l.type} (JS)`, trigger: { on: 'hover', selector: l.el, event: l.type, page: l.page }, selector: l.el, ...base });
    else if (/move/.test(l.type) && follow.length && /^(window|document|html|body)/.test(l.el)) add({ kind: 'cursor', name: `custom cursor (${follow.join(', ')})`, trigger: { on: 'mousemove', selector: l.el, event: l.type, page: l.page }, selector: follow[0], follows: follow, cursorNone: D.cursorNone, ...base, evidence: [...base.evidence, 'sampled:follows-mouse', ...(D.cursorNone ? ['css:cursor:none'] : [])] });
    else add({ kind: 'interaction', name: `${l.el} · ${l.type}`, trigger: { on: l.type, selector: l.el, page: l.page }, selector: /^(window|document)$/.test(l.el) ? undefined : l.el, ...base });
  }
  if (follow.length && !items.some(i => i.kind === 'cursor')) add({ kind: 'cursor', name: `custom cursor (${follow.join(', ')})`, selector: follow[0], follows: follow, cursorNone: D.cursorNone, evidence: ['sampled:follows-mouse'], certainty: 'likely' });

  // Sound: media.play / Howl.play (hook), WebAudio (hook + recorded .wav), audio files (network)
  const pcmBy = {};
  for (const c of S.pcm) (pcmBy[c.key] ??= []).push(...c.data);
  for (const e of S.events.filter(e => e.type === 'media.play' || e.type === 'howl.play')) {
    const f = site(e.stack);
    const h = e.trigger.selector && clickHandler(e.trigger.selector, e.trigger.page);
    const code = h && f && h.url === f.url && h.line <= f.line ? await codeAt(h.url, h.line, h.col) : f ? await codeAt(f.url, f.line, f.col) : {};
    const sv = await saveFile(e.src);
    add({ kind: 'sound', name: basename(new URL(e.src, BASE).pathname), trigger: e.trigger, selector: e.trigger.selector, durationMs: e.durationMs,
      evidence: ['hook:' + (e.type === 'howl.play' ? 'Howl.play' : 'HTMLMediaElement.play'), ...(responses.has(new URL(e.src, BASE).href) ? ['network:' + fileOf(e.src)] : [])],
      certainty: 'exact', ...code, ...(f ? { callSite: `${fileOf(f.url)}:${f.line}:${f.col}` } : {}),
      file: fileOf(e.src), ...(sv ? { saved: sv.rel, bytes: sv.bytes } : {}) });
  }
  for (const e of S.events.filter(e => e.type === 'audio.start')) {
    const f = site(e.stack); if (!f) continue;
    const h = e.trigger.selector && clickHandler(e.trigger.selector, e.trigger.page);
    const code = h && h.url === f.url && h.line <= f.line ? await codeAt(h.url, h.line, h.col) : await codeAt(f.url, f.line, f.col);
    const it = add({ kind: 'sound', name: `WebAudio ${e.node}${e.wave ? ' (' + e.wave + ')' : ''}`, trigger: e.trigger, selector: e.trigger.selector,
      synth: { node: e.node, wave: e.wave, freq: e.freq }, evidence: ['hook:AudioScheduledSourceNode.start'], certainty: 'exact',
      ...code, callSite: `${fileOf(f.url)}:${f.line}:${f.col}` });
    const pcm = pcmBy[e.trigger.selector || e.trigger.on];
    if (pcm?.length && !it.wav) {
      it.wav = `scan/${slug(it.name)}-${items.indexOf(it)}.wav`;
      writeFileSync(join(dirname(OUT), it.wav), wav(pcm.slice(0, S.sampleRate * 10), S.sampleRate));
      it.durationMs = Math.round(pcm.length / S.sampleRate * 1000);
      it.evidence.push('recorded:webaudio-output');
    }
  }
  const firstNetworkEvent = new Map();
  for (const e of S.events) if (/^net\./.test(e.type) && !firstNetworkEvent.has(e.url)) firstNetworkEvent.set(e.url, e);
  for (const [url, r] of responses) {
    if (r.status >= 400) continue;
    const kind = Object.keys(EXT).find(k => EXT[k].test(url)); if (!kind || kind === 'font') continue;
    if (kind === 'sound' && items.some(i => i.kind === 'sound' && i.file === fileOf(url))) continue;
    const event = firstNetworkEvent.get(url), f = site(event?.stack), sv = await saveFile(url);
    add({ kind: kind === 'lottie' || kind === 'rive' ? 'animation' : kind, name: basename(new URL(url).pathname), file: fileOf(url),
      ...(sv ? { saved: sv.rel, bytes: sv.bytes } : {}),
      ...(kind === 'model3d' && DEEP && sv ? { stats: sv.stats ?? null } : {}),
      ...(kind === 'model3d' && D.canvases[0] ? { selector: D.canvases[0].sel } : {}),
      evidence: ['network:' + fileOf(url), ...(f ? ['hook:' + (event.type === 'net.xhr' ? 'XMLHttpRequest' : 'fetch')] : [])],
      certainty: 'exact', ...(f ? { ...(await codeAt(f.url, f.line, f.col)), file: fileOf(url) } : {}) });
  }

  // Shaders: source from the hook, location by finding its lines in the page's code
  const codeUrls = [...responses].filter(([u, r]) => /javascript|html/.test(r.ct) && r.status < 400).map(([u]) => u);
  const seenSrc = new Set();
  for (const e of S.events.filter(e => e.type === 'gl.shader')) {
    if (seenSrc.has(e.src)) continue; seenSrc.add(e.src);
    const lines = e.src.split('\n').map(l => l.trim()).filter(l => l.length > 12 && !/^(#|precision)/.test(l));
    // three prefixes every ShaderMaterial with its own lines, and its built-in shaders
    // share lines with site code. A site file matches when it holds ≥2 lines no
    // library has, or ≥3 hits sitting together (one template literal).
    // ponytail: line matching; a shader built by string concatenation at runtime is
    // reported with its full source but without file:line.
    const libText = (await Promise.all(codeUrls.filter(isLib).map(textOf))).join('\n');
    let best = null;
    for (const u of codeUrls) {
      const t = await textOf(u); if (!t) continue;
      const hits = lines.filter(l => t.includes(l));
      let ok = hits.length >= 2, score = hits.length;
      if (!isLib(u)) {
        const uniq = hits.filter(l => !libText.includes(l)).length;
        const at = hits.map(l => lineOf(t, t.indexOf(l)));
        ok = uniq >= 2 || (hits.length >= 3 && Math.max(...at) - Math.min(...at) <= hits.length * 3);
        score = 1e6 + uniq * 1000 + hits.length;
      }
      if (ok && (!best || score > best.score)) best = { u, t, hits, score };
    }
    const lib = !best || isLib(best.u);
    let code = e.src, source, uniforms = [...e.src.matchAll(/uniform\s+\w+\s+(\w+)/g)].map(m => m[1]);
    if (best && !lib) {
      const L = best.t.split('\n'); let i = lineOf(best.t, best.t.indexOf(best.hits[0])) - 1;
      let s = i; while (s > 0 && !L[s].includes('`') && i - s < 80) s--;
      let end = i; while (end < L.length - 1 && !L[end].includes('`')) end++;
      code = dedent(L.slice(s, end + 1)); source = `${fileOf(best.u)}:${s + 1}:1`;
      uniforms = [...code.matchAll(/uniform\s+\w+\s+(\w+)/g)].map(m => m[1]); // declared by the site, not three's prefix
    }
    add({ kind: 'shader', name: lib ? `built-in ${e.stage} shaders${best ? ' (' + basename(new URL(best.u).pathname) + ')' : ''}` : `${e.stage} shader`,
      stage: e.stage, origin: lib ? 'library' : 'site', uniforms: lib ? undefined : uniforms, selector: D.canvases[0]?.sel,
      evidence: ['hook:shaderSource'], certainty: 'exact', file: best ? fileOf(best.u) : undefined, ...(source ? { source } : {}), code: lib ? undefined : code,
      ...(lib ? {} : { fullSource: e.src }) });
  }

  // Fonts: @font-face (css) + document.fonts (runtime), file saved
  for (const ff of D.rules.fontFace) {
    const m = /url\(["']?([^"')]+)/.exec(ff.src);
    const fileUrl = m ? new URL(m[1], ff.href).href : null;
    const text = await textOf(ff.href);
    let idx = -1;
    if (text) for (let i = text.indexOf('@font-face'); i > -1; i = text.indexOf('@font-face', i + 1)) if (text.slice(i, i + 400).includes(ff.family)) { idx = i; break; }
    const sv = fileUrl && await saveFile(fileUrl);
    add({ kind: 'font', name: ff.family, weight: ff.weight, loaded: ff.loaded, usedBy: ff.usedBy, usedCount: ff.usedCount,
      file: fileUrl ? fileOf(fileUrl) : undefined, ...(sv ? { saved: sv.rel, bytes: sv.bytes } : {}),
      evidence: ['css:@font-face', ...(ff.loaded.length ? ['runtime:document.fonts'] : []), ...(fileUrl && responses.has(fileUrl) ? ['network:' + fileOf(fileUrl)] : [])],
      certainty: 'exact', license: 'check the foundry license before reuse',
      ...(idx > -1 ? { source: `${fileOf(ff.href)}:${lineOf(text, idx)}:1`, code: snippetAt(text, lineOf(text, idx)).code } : {}) });
  }

  // Images & video (dom + network)
  for (const im of [...D.images, ...D.bgImages]) if (im.src && !im.src.startsWith('data:')) {
    const sv = await saveFile(im.src);
    add({ kind: 'image', name: basename(new URL(im.src, BASE).pathname), selector: im.sel, file: fileOf(im.src), ...(sv ? { saved: sv.rel, bytes: sv.bytes } : {}), evidence: ['dom'], certainty: 'exact' });
  }
  for (const v of D.videos) if (v.src) {
    const sv = await saveFile(v.src);
    add({ kind: 'video', name: basename(new URL(v.src, BASE).pathname), selector: v.sel, file: fileOf(v.src), ...(sv ? { saved: sv.rel, bytes: sv.bytes } : {}), evidence: ['dom'], certainty: 'exact' });
  }
  add({ kind: 'look', name: 'palette, radii, shadows', ...D.look, evidence: ['css:computed'], certainty: 'likely' });

  // Built with: globals (runtime), banners in loaded code (network), generator
  const builtWith = D.globals.filter(g => !g.name.startsWith('__')).map(g => ({ name: g.name, version: g.version, evidence: `runtime:window.${g.name}`, certainty: 'exact' }));
  const FP = [
    ['three.js', /REVISION\s*=\s*["'](\d+)/], ['GSAP', /GSAP ([\d.]+)/], ['ScrollTrigger', /ScrollTrigger ([\d.]+)/], ['Howler', /howler\.js v([\d.]+)/i],
    ['PixiJS', /pixi\.js - v([\d.]+)/i], ['Lottie', /lottie[-\w]*\s*v?([\d.]+)/i], ['React', /react(?:-dom)?\.production[^\n]{0,60}?v?([\d.]+)?/],
  ];
  for (const u of codeUrls) {
    const t = await textOf(u); if (!t) continue;
    for (const [name, re] of FP) {
      let m = re.exec(t.slice(0, 400000));
      // minified three: "t as REVISION" in the exports, t="185" further up
      const rv = name === 'three.js' && !m && /([\w$]+) as REVISION\b/.exec(t);
      if (rv) m = new RegExp('(?:^|[^\\w$])' + rv[1].replace(/\$/g, '\\$') + '="(\\d+)"').exec(t);
      if (!m) continue;
      const have = builtWith.find(b => b.name.toLowerCase().replace(/\W/g, '') === name.toLowerCase().replace(/\W|js$/g, '') || b.name === name);
      if (have) { have.version ??= m[1] ?? null; continue; }
      builtWith.push({ name, version: m[1] ?? null, evidence: 'network:' + fileOf(u), certainty: 'exact' });
    }
  }
  if (D.generator) builtWith.push({ name: D.generator, evidence: 'meta:generator', certainty: 'exact' });
  if ([...responses.keys()].some(u => /\/_next\//.test(u))) builtWith.push({ name: 'Next.js', evidence: 'network:/_next/', certainty: 'likely' });
  if ([...responses.keys()].some(u => /webflow/.test(u))) builtWith.push({ name: 'Webflow', evidence: 'network:webflow', certainty: 'likely' });
  if ([...responses.keys()].some(u => /framer(usercontent|\.com)/.test(u))) builtWith.push({ name: 'Framer', evidence: 'network:framer', certainty: 'likely' });

  // ids + previews
  const ids = new Set();
  for (const it of items) {
    let id = `${it.kind.slice(0, 4)}-${slug(it.name)}`;
    while (ids.has(id)) id += '-2';
    ids.add(id); it.id = id;
    if (!it.selectors.length) delete it.selectors;
    const sel = it.selector?.replace(/ ×\d+$/, '');
    if (sel && !/^(window|document)$/.test(sel)) {
      const ok = await page.locator(sel).first().screenshot({ path: join(SCAN_DIR, id + '.png'), timeout: 3000 }).then(() => true).catch(() => false);
      if (ok) it.preview = `scan/${id}.png`;
    }
    delete it._key;
  }

  const order = ['id', 'kind', 'name', 'trigger', 'file', 'source', 'code', 'evidence', 'certainty', 'count'];
  const out = {
    url: BASE, clone: CLONE, scannedAt: new Date().toISOString(),
    parity: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version,
    title: D.title, pages: pages.map(p => ({ page: p.page, ...(p.via ? { via: p.via } : {}) })), builtWith,
    items: items.map(it => Object.fromEntries([...order.filter(k => k in it).map(k => [k, it[k]]), ...Object.entries(it).filter(([k]) => !order.includes(k))])),
    scrollTriggers: D.scrollTriggers,
    notes: D.blockedSheets ? [`${D.blockedSheets} stylesheet(s) not readable (cross-origin)`] : [],
  };
  writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8');
  const by = items.reduce((a, i) => (a[i.kind] = (a[i.kind] || 0) + 1, a), {});
  console.log(`✓ ${items.length} items → ${OUT}\n  ${Object.entries(by).map(([k, v]) => `${k} ${v}`).join(' · ')}\n  built with: ${builtWith.map(b => b.name + (b.version ? ' ' + b.version : '')).join(', ')}`);
  emit({ ev: 'done', cmd: 'scan', items: items.length, out: OUT, exit: 0 });
  await browser.close();
  server?.kill();
};
run().catch(e => {
  console.error('✗ ' + (e?.stack ?? e));
  emit({ ev: 'done', cmd: 'scan', ok: false, err: String(e?.message ?? e).slice(0, 300), exit: 1 });
  process.exit(1);
});
