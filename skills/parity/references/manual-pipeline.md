# The single commands

`parity clone` runs all of this in one call. Read this when one step needs your
own hand: a patched bundle, a third-party service, a login, site-specific steps,
or a page that only makes sense measured alone. Every command prints a summary;
`--verbose` prints all of it, and the report files always hold everything.

## Phase 1 — Baseline the original

```bash
parity capture <TARGET-URL> capture/original
```

Writes to `capture/original/`:

| File | Contents |
|---|---|
| `baseline.json` | globals, console, failed requests, resource entries — in 3 phases (load / after scroll / mobile) |
| `resources.txt` | every unique resource URL |
| `original.html` | hydrated DOM — **for comparison only** |
| `*.png` | desktop and mobile screenshots |

Read `baseline.json` before doing anything else:

- **`globals`** — which runtime libraries sit on `window`? Frequently **none**;
  modern bundles are module-scoped. Then grep the JS bundle instead of trusting
  `window.gsap` and friends.
- **`responses`** — which hosts? Everything same-origin can be localized.
  Judge third parties one at a time.
- **`failedRequests`** — some failures belong to the original. Note them now, or
  you will chase ghosts later.

## Phase 2 — Localize

```bash
parity localize <TARGET-URL> clone
```

Fetches the raw server HTML, removes known trackers, and installs
`parity-guard.js`. The guard blocks or stubs common off-origin calls in the
page; it is not a browser-wide network sandbox. For offline testing, deny
outbound traffic other than the local clone in the test environment and verify
network traffic before entering data. When a third party genuinely needs
access (a video player, say):

```bash
parity localize <TARGET-URL> clone --allow player.vimeo.com
```

**Never build the clone on `page.content()` from Phase 1.** That serializes the
hydrated DOM including runtime classes; the runtime then starts against a state
it wanted to establish itself. Always take the raw HTML.

Check whether the page sets `<base href="/">`. If it does and all paths are
root-relative, no URL rewriting is needed as long as you serve from the clone
root — that removes half the error class before it appears.

### More than one page

`clone-site` does Phases 2 and 3 for several pages at once. It starts asset
discovery as each page is processed, reuses available files, and updates
`pages.json` and `ASSETS.json` without dropping unrelated entries:

| Flag | Pages |
|---|---|
| *(none)* | discover from sitemap and same-origin links up to `--max N` (default 300) |
| `--single` | only the given URL |
| `--pages '/a,/b'` or `--pages '@routes.txt'` | exact routes or same-origin URLs; one entry per line in the file |
| `--pick` | numbered list, the user types `all` or `1,3,5-7` |
| `--list` | discovery only → `pages-found.json` with `templates` (route pattern, count, sample) |
| `--retry-failed` | retry the URLs in `failed.json` without discovery |

Pick the pages as described in the skill's decision table: many pages of few
templates in one run, few pages with their own layout one by one.

`--concurrency` defaults to 8; use 1–32. Pages wait for their files: if a deploy
deletes build files mid-crawl, the affected pages are fetched again on their own.
Review the foreign image hosts in `ASSETS.json` before approving them with
`--media`. `--media-pages` limits approved image downloads to the named routes or
sections; `/` means the homepage only. In Git Bash, use full same-origin URLs or
`--pages '@routes.txt'` if route arguments are being converted to file paths.

`--verify` serves the clone on loopback, checks one selected page per route
type, retries eligible asset 404s, and prints a table of 404s, loaded images
and console errors. It does not compare the clone with the original.

## Phase 3 — Fetch the assets

```bash
parity fetch <TARGET-URL> clone clone/index.html
```

Follows paths recursively through HTML, CSS and JS bundles until nothing new
appears. Writes `clone/ASSETS.json` with `downloaded` / `notFound` / `failed`.
Extra entry points can be appended:

```bash
parity fetch <TARGET-URL> clone clone/index.html capture/original/resources.txt
```

## Phase 4 — Determine the technology

Do not guess, grep. In the main bundle:

```bash
grep -o "THREE" bundle.js | wc -l
```

Check at least: `THREE`, `WebGLRenderer`, `ShaderMaterial`, `gl_FragColor`,
`uniform`, `postprocessing`, `SMAA`, `SplitText`, `gsap`, `ScrollTrigger`,
`lenis`, `Swiper`, `lottie`, `rive-app`, `msdf`, `sog`, `InstancedMesh`,
`IntersectionObserver`, `lerp`, `damp`, `requestAnimationFrame`.

The negative result carries as much weight as the positive one. "Looks like
ScrollTrigger" and "contains ScrollTrigger" are different statements.

## Phase 5 — Handle third parties

| Kind | What to do |
|---|---|
| Analytics / tracking | Remove. |
| CDN runtime (wasm) | Localize. URLs are often assembled at runtime — then patch the bundle, after saving the original: `cp bundle.js capture/bundle.orig.js`. |
| **Forms** | Use a local handler or mock by default; use an authorized endpoint when live integration is part of the task. |
| Video / maps / SSO | Configure authorized access and allowed domains, localize available assets, or build a local fallback. |

A clone that connects forms to their original endpoints sends **real data to a live production
service**. When live submission is outside the task, override `appendChild`, `insertBefore`, `append`, `prepend`, `fetch`
**and** `XMLHttpRequest.open` — JSONP libraries use `insertBefore`, not
`appendChild`. Then **prove** with `page.on('request')` that nothing leaves. Do
not assume it. Test it.

## Phase 6 — Serve locally

```bash
parity serve clone 4173
```

`file://` is not a valid test path once module JS, wasm, workers or binary scene
data are involved. `serve` sends the right MIME types (`.wasm`, `.buf`, `.sog`,
`.riv`, `.webmanifest`) plus range requests for video.

## Phase 7 — The 404 loop

Repeat until nothing is missing:

```bash
parity verify http://localhost:4173/ capture/run
```

Read `capture/run/missing.txt`, fetch exactly those files, repeat. On 3D sites
this is normal: the first wave is hero assets, later waves arrive only once a
scene initializes or you have scrolled far enough. Being finished after the
first load is the exception, not the rule.

## Phase 8 — Counter-measurement

This is the actual test. Run **every** script against **both** sides:

```bash
parity verify     <TARGET-URL>           capture/orig  --shots
parity verify     http://localhost:4173/ capture/clone --shots
parity interact   <TARGET-URL>           capture/orig
parity interact   http://localhost:4173/ capture/clone
parity responsive <TARGET-URL>           capture/orig
parity responsive http://localhost:4173/ capture/clone
parity motion     <TARGET-URL>           capture/orig
parity motion     http://localhost:4173/ capture/clone
parity depth      <TARGET-URL>           capture/orig
parity depth      http://localhost:4173/ capture/clone
```

For a confined clone-only probe, run `parity verify http://127.0.0.1:4173/ capture/clone --local-only`.
This is the mode used by `clone-site --verify`: browser requests are confined
to `GET`/`HEAD` on the exact literal HTTP loopback origin, with redirects,
WebSockets and service workers blocked. This is not an OS-level network
sandbox or a restriction on the preceding downloader.

`motion` measures the motion layer — curves, durations, libraries. `depth`
measures reach: how far the wheel still changes the picture. Both matter on a
page whose movement is the product; on a static page they cost a run and tell
you little.

Then evaluate:

```bash
parity diff capture/orig capture/clone
```

Exit code 0 = parity, 1 = deviation. What `diff` checks:

- **`scrollHeight`** — the single most telling value. It is the sum of every
  section height and pin distance. One missing section or one uninitialized
  module moves it immediately.
- **`canvasNonBlank`** — per canvas: rendering content, or blank?
- **Interaction steps** — same count passing? the same steps failing?
- **Motion and scroll reach** — shown when they differ, not counted.
- **Responsive** — every width identical? `overflowX` zero everywhere?
- **Screenshots** at 0 / 25 / 50 / 75 / 100 % — actually look at them, do not
  merely count them.

An animated page needs a frozen clock so both sides are photographed at the same
moment: add `--freeze`, or `--freeze=30000` for an intro that takes 30 virtual
seconds to settle. A page waiting behind a start gate cannot be advanced by time
at all; its loaded state is what you get.

With a frozen clock the screenshot pair also becomes comparable pixel by pixel:

```bash
parity pxdiff capture/orig/scroll-50.png capture/clone/scroll-50.png
```

Without `--freeze` this measures the animation phase, not the reconstruction —
do not report such a number.

The clock pins `Date`, timers and `requestAnimationFrame` — not CSS
transitions, CSS keyframes or Web Animations. Those run on the document
timeline in real time, so a frame caught in the middle of one is not pinned by
`--freeze`. Seek them through `getAnimations()` instead; the helper is in
[component-motion-parity.md](component-motion-parity.md).

When the site needs interactions of its own (configurator, slider, modal), write
a steps module and attach it:

```bash
parity interact <URL> <out> --steps my-steps.mjs
```

```js
// my-steps.mjs
export default async ({ page, step, shot }) => {
  await step('variant-2', async () => {
    await page.click('#option-2');
    await page.waitForTimeout(2000);
    return page.$$eval('.option', e => e.map(x => x.className));
  });
  await shot('variant-2');
};
```

Template: `case-studies/oryzo-ai/steps.mjs`.
