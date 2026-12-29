# How it works

Why the original code is kept, what the guard does, and what usually goes wrong when cloning.

## The approach

**The original runtime is adopted, not rebuilt.**

No screenshot guessing, no "looks about right". If the original JavaScript runs locally, then timing, easing and stagger are correct by definition — you only have to make it run, not reconstruct it.

```
SOURCE FIRST   →   RUNTIME SECOND   →   VISUAL VALIDATION THIRD
```

A screenshot is an instrument, not the source.

## Works on any site

There is no target configuration, no site profile, nothing to fill in. The procedure is identical for a shader demo and for a marketing site: **URL in, clone out, measurements alongside.**

What lives in `evidence/` is measurement only — titles, scroll heights, counters, error lists. No third-party images, no third-party code. The generated clones themselves are permanently gitignored, and [Limits](../../README.md#limits) explains why that stays.

## What `localize` protects

A clone that lets a form through sends real data to someone else's production service. The installed guard therefore blocks the usual ways a page talks to other servers: JSONP script injection across five DOM insertion paths, `fetch`, `XHR`, `sendBeacon` and off-origin form submits. It answers JSONP callbacks locally so the UI still reaches its success state.

It works inside the page. It is not a network sandbox, so check the traffic before you type real data into a clone.

If you genuinely need a third-party script:

```bash
node bin/parity.mjs localize https://target.tld clone --allow player.vimeo.com
```

This is not a theoretical protection. During the oryzo case study an earlier, incomplete version really did post to a live Mailchimp list — the JSONP library used `insertBefore`, and only `appendChild` had been overridden. That is why [PROMPT.md](../../PROMPT.md) tells you to prove it rather than assume it.

The interface deliberately does **not** offer `--allow`. What that switch opens up should be typed deliberately.

## Four things that hurt when cloning

**Some assets appear nowhere in the HTML.** Rive builds its wasm URL at runtime from a package name and version. No static discovery finds it — it only shows up as a 404 once the CDN fetch fails. That is why `capture` collects resource entries across three load phases, not just at load.

**`page.content()` is not the server HTML.** It serialises the hydrated DOM. Used as a clone base, the runtime then meets a state it was going to build itself. `localize` always fetches the raw document.

**`file://` is not a test path.** Module JS, wasm, workers and binary scene data need HTTP with correct MIME types. A clone can look completely broken purely because `.buf` was served as `text/html`.

**Screenshots of an animated page are worthless.** Two captures land at different moments of the same animation. Not a fidelity problem, a measurement problem. `verify --freeze` pins the page clock: `Date`, `setTimeout` and `requestAnimationFrame` come from a paused clock that only advances when the measurement script advances it — by exactly the same amount on both sides.

```bash
node bin/parity.mjs verify https://target.tld     capture/orig  --shots --freeze
node bin/parity.mjs verify http://localhost:4173/ capture/clone --shots --freeze
```

Only then are two screenshots comparable at all. On the three.js ocean the worst channel is then off by **2 of 255**, which nobody can see.

The clock does not reach CSS transitions, CSS keyframes or Web Animations — they run on the document timeline in real time. Where those carry the motion, seek them through `getAnimations()` instead.

[Back to the README](../../README.md)
