// A clone, live, for another app (Inspo): one headless Chromium tab, driven over stdin/stdout,
// one JSON object per line. Lean by design:
//  - no server: the clone's files are served from disk through request routing,
//    everything that is not the clone is blocked (offline, nothing leaves the PC)
//  - in-memory profile, one tab, closes when stdin closes
//  - frames only when the page changes (CDP screencast), at most ~30 per second
//
// in:  {cmd:"open", dir, page, w, h} | {cmd:"open", url, w, h}   (a local server, e.g. HyperFrames Studio: the network is open then) {cmd:"size", w, h} {cmd:"move", x, y} {cmd:"wheel", x, y, dy}
//      {cmd:"click", x, y} {cmd:"pick", x, y | sel} {cmd:"up"} {cmd:"down"} {cmd:"hover", sel}
//      {cmd:"key", key} {cmd:"type", text} {cmd:"mdown", x, y} {cmd:"mup", x, y}   (typing and dragging, for an app like Studio)
//      {cmd:"marks", sels:[...]} {cmd:"candidates"} {cmd:"quit"}
//      {cmd:"seek", t, fast?} {cmd:"grab", t} -> {ev:"grab", t, data} {cmd:"play"} {cmd:"pause"}   a HyperFrames page: drives its window.__player
// out: {ev:"ready"} {ev:"frame", w, h, data(base64 jpeg)} {ev:"hover", path, rect}
//      {ev:"marks", rects:[[i,x,y,w,h]]} {ev:"comp", ...} {ev:"cands", list} {ev:"error", msg}
//      {ev:"time", t, playing}   (after seek, and ~10x a second while a HyperFrames page plays)
import { chromium } from 'playwright';
import { readFileSync, statSync } from 'node:fs';
import { join, normalize, extname } from 'node:path';
import { createInterface } from 'node:readline';
import { MIME } from './mime.mjs';

const ORIGIN = 'http://clone.local/';
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
const fail = e => out({ ev: 'error', msg: String(e?.message ?? e).split('\n')[0] });

let clock = null;
const ready = () => page.waitForFunction(() => window.__playerReady, null, { timeout: 8000 }).catch(() => {});
const player = async fn => { await ready(); return page.evaluate(fn).catch(fail); };
const tell = async () => { const s = await page.evaluate(() => window.__player ? [window.__player.getTime(), window.__player.isPlaying()] : null).catch(() => null); if (s) out({ ev: 'time', t: s[0], playing: s[1] }); return s; };
let remote = false, browser, ctx, page, cdp, dir = '', marks = [], lastFrame = 0, w = 1200, h = 800;
// after a grab the page stands somewhere else than the picture shown: no screencast frames until it is driven again
let quiet = false;
const sheets = new Map(); // styleSheetId -> { file, line }

// in the page: a short, readable path for an element, and a selector that finds only it
const PAGE_FNS = () => {
  const part = e => {
    let s = e.localName;
    if (e.id) return s + '#' + CSS.escape(e.id);
    const c = [...e.classList].slice(0, 2).map(x => '.' + CSS.escape(x)).join('');
    s += c;
    const sib = e.parentElement ? [...e.parentElement.children].filter(x => x.localName === e.localName) : [];
    if (sib.length > 1) s += `:nth-of-type(${sib.indexOf(e) + 1})`;
    return s;
  };
  window.__inspo = {
    sel(e) { const p = []; for (; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) { p.unshift(part(e)); if (e.id) break; } return p.join(' > '); },
    path(e) { const p = []; for (; e && e.nodeType === 1 && e.localName !== 'html' && e.localName !== 'body'; e = e.parentElement) p.unshift(part(e).replace(/:nth-of-type\(\d+\)/, '')); return p.slice(-4).join(' › '); },
    rect(e) { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); },
    info(e) { return e ? { sel: this.sel(e), path: this.path(e), rect: this.rect(e), tag: e.localName } : null; },
  };
};

async function frames() {
  await cdp.send('Page.stopScreencast').catch(() => {});
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: w, maxHeight: h, everyNthFrame: 1 });
}

async function open({ dir: d = '', page: p = 'index.html', url, w: W = 1200, h: H = 800 }) {
  dir = d; w = W; h = H;
  // only a server on this PC; it may load what it needs from the web (Studio's compositions load GSAP)
  remote = !!url && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url);
  if (url && !remote) return fail('only a local address');
  if (!browser) {
    // a local app (Studio) keeps its sound; a clone stays muted
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', ...(remote ? [] : ['--mute-audio'])] });
    ctx = await browser.newContext({ viewport: { width: w, height: h }, serviceWorkers: 'block' });
    await ctx.addInitScript(PAGE_FNS);
    await ctx.route('**/*', async route => {
      const url = route.request().url();
      if (remote) return route.continue();
      if (!url.startsWith(ORIGIN)) return route.abort('blockedbyclient');
      let rel = decodeURIComponent(url.slice(ORIGIN.length).split(/[?#]/)[0]);
      let f = join(dir, normalize(rel).replace(/^(\.\.[/\\])+/, ''));
      try { if (statSync(f).isDirectory()) f = join(f, 'index.html'); } catch { return route.fulfill({ status: 404, body: '404' }); }
      const type = MIME[extname(f).toLowerCase()] ?? 'application/octet-stream';
      // video and sound seek by asking for a part of the file
      const range = /bytes=(\d*)-(\d*)/.exec(route.request().headers()['range'] ?? '');
      try {
        const body = readFileSync(f);
        if (!range) return route.fulfill({ status: 200, body, contentType: type, headers: { 'accept-ranges': 'bytes' } });
        const a = range[1] ? +range[1] : Math.max(0, body.length - +range[2]);
        const b = range[1] && range[2] ? Math.min(+range[2], body.length - 1) : body.length - 1;
        route.fulfill({ status: 206, body: body.subarray(a, b + 1), contentType: type, headers: { 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${body.length}` } });
      }
      catch { route.fulfill({ status: 404, body: '404' }); }
    });
    page = await ctx.newPage();
    cdp = await ctx.newCDPSession(page);
    cdp.on('Page.screencastFrame', f => {
      cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
      const now = Date.now();
      if (quiet) return;
      if (now - lastFrame < 33) return; // ponytail: drop to ~30 fps; the next change sends a new frame
      lastFrame = now;
      out({ ev: 'frame', w: f.metadata.deviceWidth, h: f.metadata.deviceHeight, data: f.data });
    });
    cdp.on('CSS.styleSheetAdded', ({ header }) => sheets.set(header.styleSheetId, { file: header.sourceURL?.startsWith(ORIGIN) ? header.sourceURL.slice(ORIGIN.length) : (header.sourceURL || 'inline'), line: header.startLine ?? 0 }));
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
  }
  if (page.viewportSize()?.width !== w || page.viewportSize()?.height !== h) await page.setViewportSize({ width: w, height: h });
  await page.goto(remote ? url : ORIGIN + p, { waitUntil: 'load' }).catch(fail);
  await frames();
  out({ ev: 'ready', page: p });
  await sendMarks();
}

async function sendMarks() {
  if (!marks.length) return;
  const rects = await page.evaluate(sels => sels.flatMap((s, i) => { try { return [...document.querySelectorAll(s)].slice(0, 12).map(e => [i, ...window.__inspo.rect(e)]); } catch { return []; } }), marks).catch(() => []);
  out({ ev: 'marks', rects });
}

const picked = () => page.evaluateHandle(() => window.__inspoPick);

async function pick(how) {
  const info = await page.evaluate(how => {
    let e = window.__inspoPick;
    if (how.sel) { try { e = document.querySelector(how.sel); } catch { e = null; } }
    else if (how.x != null) e = document.elementFromPoint(how.x, how.y);
    else if (how.dir === 'up' && e?.parentElement && e.parentElement !== document.body) e = e.parentElement;
    else if (how.dir === 'down' && e?.firstElementChild) e = e.firstElementChild;
    window.__inspoPick = e;
    if (e && how.sel) e.scrollIntoView({ block: 'center' });
    return window.__inspo.info(e);
  }, how);
  if (!info) return out({ ev: 'comp', none: true });
  await new Promise(r => setTimeout(r, 120));
  info.rect = await page.evaluate(() => window.__inspo.rect(window.__inspoPick));
  const el = (await picked()).asElement();
  const shot = async () => (await el.screenshot({ animations: 'disabled' }).catch(() => null))?.toString('base64') ?? null;
  const tr = await page.evaluate(() => getComputedStyle(window.__inspoPick).transition);
  const ms = Math.min(1500, Math.max(0, ...[...tr.matchAll(/([\d.]+)(m?s)/g)].map(m => parseFloat(m[1]) * (m[2] === 's' ? 1000 : 1))) || 0);
  // at rest means the pointer is not on it: you clicked it, so it is hovered right now
  await page.mouse.move(0, 0);
  await new Promise(r => setTimeout(r, ms + 80));
  // the page's own floating things (custom cursor, badges) stay out of the pictures
  await page.evaluate(() => { const p = window.__inspoPick; window.__inspoHid = [...document.querySelectorAll('body *')].filter(e => getComputedStyle(e).position === 'fixed' && !e.contains(p) && !p.contains(e)).map(e => [e, e.style.visibility]); window.__inspoHid.forEach(([e]) => { e.style.visibility = 'hidden'; }); });
  const rest = await shot();
  // the rules that style it, with the file and line they are in
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: info.sel }).catch(() => ({ nodeId: 0 }));
  const rules = async () => {
    if (!nodeId) return [];
    const m = await cdp.send('CSS.getMatchedStylesForNode', { nodeId }).catch(() => ({ matchedCSSRules: [] }));
    return (m.matchedCSSRules ?? []).filter(r => r.rule.origin === 'regular').map(({ rule }) => {
      const s = sheets.get(rule.styleSheetId) ?? { file: 'inline', line: 0 };
      const line = s.line + (rule.style.range?.startLine ?? 0) + 1;
      return { selector: rule.selectorList.text, source: `${s.file}:${line}`, text: rule.style.cssText?.trim() ?? '' };
    });
  };
  const base = await rules();
  if (nodeId) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] }).catch(() => {});
  const box = await el.boundingBox();
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await new Promise(r => setTimeout(r, ms + 80));
  const hover = await shot();
  await page.evaluate(() => (window.__inspoHid ?? []).forEach(([e, v]) => { e.style.visibility = v; }));
  const hoverRules = (await rules()).filter(r => r.selector.includes(':hover') && !base.some(b => b.selector === r.selector));
  if (nodeId) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] }).catch(() => {});
  await page.mouse.move(0, 0);
  const html = await page.evaluate(() => window.__inspoPick.outerHTML);
  const anims = await page.evaluate(() => window.__inspoPick.getAnimations({ subtree: true }).slice(0, 8).map(a => ({ name: a.animationName ?? a.transitionProperty ?? a.constructor.name, duration: a.effect?.getTiming().duration, easing: a.effect?.getTiming().easing })));
  await sendMarks();   // picking may have scrolled: the outlines follow
  out({ ev: 'comp', ...info, html: html.length > 60000 ? html.slice(0, 60000) + '\n<!-- … cut at 60 000 characters -->' : html, rules: base, hoverRules, transition: tr, transitionMs: ms, anims, rest, hover, sameHover: rest === hover });
}

async function candidates() {
  const list = await page.evaluate(() => {
    const seen = new Set(), out = [];
    const add = e => { if (!e || seen.has(e)) return; const r = e.getBoundingClientRect(); if (r.width < 24 || r.height < 16) return; seen.add(e); out.push({ ...window.__inspo.info(e), text: (e.innerText || e.getAttribute('aria-label') || e.alt || '').replace(/\s+/g, ' ').trim().slice(0, 90), kids: e.children.length, bg: getComputedStyle(e).backgroundColor }); };
    document.querySelectorAll('header,nav,main,section,footer,article,aside,form,button,a,img,canvas,video,h1,h2,h3,[class*=card],[class*=hero],[class*=price]').forEach(add);
    // repeated siblings: three of the same card are one building block
    document.querySelectorAll('*').forEach(p => { const k = [...p.children]; if (k.length >= 3 && k.every(c => c.className && c.className === k[0].className)) k.forEach(add); });
    return out.slice(0, 250);
  }).catch(() => []);
  out({ ev: 'cands', list });
}

const rl = createInterface({ input: process.stdin });
let queue = Promise.resolve();
rl.on('line', line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  queue = queue.then(async () => {
    try {
      switch (m.cmd) {
        case 'open': return await open(m);
        case 'size': w = m.w; h = m.h; await page?.setViewportSize({ width: w, height: h }); await frames(); return await sendMarks();
        case 'move': {
          await page.mouse.move(m.x, m.y);
          const hv = await page.evaluate(([x, y]) => window.__inspo.info(document.elementFromPoint(x, y)), [m.x, m.y]);
          return out({ ev: 'hover', ...(hv ?? {}) });
        }
        case 'wheel': await page.mouse.move(m.x, m.y); await page.mouse.wheel(0, m.dy); await new Promise(r => setTimeout(r, 150)); return await sendMarks();
        case 'click': await page.mouse.click(m.x, m.y); return;
        case 'mdown': await page.mouse.move(m.x, m.y); await page.mouse.down(); return;
        case 'mup': await page.mouse.move(m.x, m.y); await page.mouse.up(); return;
        case 'key': await page.keyboard.press(m.key); return;
        case 'type': await page.keyboard.type(m.text); return;
        case 'pick': return await pick(m.sel ? { sel: m.sel } : { x: m.x, y: m.y });
        case 'up': case 'down': return await pick({ dir: m.cmd });
        case 'hover': {
          const box = await page.locator(m.sel).first().boundingBox().catch(() => null);
          if (!box) return;
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
          await new Promise(r => setTimeout(r, 1400));
          return await page.mouse.move(2, 2, { steps: 4 });
        }
        case 'marks': {
          marks = m.sels ?? [];
          await sendMarks();
          // again once the page's entrance animations (gsap.from …) have put things where they stay
          setTimeout(() => { queue = queue.then(sendMarks).catch(() => {}); }, 1800);
          return;
        }
        case 'candidates': return await candidates();
        case 'grab': {
          // one moment of a HyperFrames page as a picture, for scrubbing without waiting
          clearInterval(clock); clock = null; quiet = true; await ready();
          await page.evaluate(async t => { window.__player?.pause(); window.__player?.seek(t); await window.__hfWaitForSeekCompletion?.(); }, m.t).catch(fail);
          const shot = await page.screenshot({ type: 'jpeg', quality: 60 }).catch(() => null);
          return out({ ev: 'grab', t: m.t, data: shot?.toString('base64') ?? null });
        }
        case 'seek': {
          quiet = false;
          clearInterval(clock); clock = null; await ready();
          await page.evaluate(async t => { window.__player?.pause(); window.__player?.seek(t); await window.__hfWaitForSeekCompletion?.(); }, m.t).catch(fail);
          // while the playhead is dragged ("fast") the screencast's frames are enough; the next seek is already waiting
          if (m.fast) return await tell();
          // the screencast may have dropped the last change: send the settled picture itself
          await new Promise(r => setTimeout(r, 60));
          const shot = await page.screenshot({ type: 'jpeg', quality: 70 }).catch(() => null);
          if (shot) out({ ev: 'frame', w, h, data: shot.toString('base64') });
          return await tell();
        }
        case 'play':
          quiet = false;
          await player(() => window.__player?.play());
          clearInterval(clock);
          clock = setInterval(async () => { const s = await tell(); if (s && !s[1]) { clearInterval(clock); clock = null; } }, 100);
          return;
        case 'pause': clearInterval(clock); clock = null; await player(() => window.__player?.pause()); return await tell();
        case 'quit': await browser?.close(); process.exit(0);
      }
    } catch (e) { fail(e); }
  });
});
rl.on('close', async () => { await browser?.close().catch(() => {}); process.exit(0); });
