# Commands

Every command, the full sequence by hand, the interface and the setup.

## Getting started

```bash
npm install
node bin/parity.mjs --install
```

Setup checks the environment and optionally installs the interface — see [Setup](#setup). Then the actual run:

```bash
node bin/parity.mjs clone https://target.tld out
```

Clones the page, serves it, runs the same probes on the original and the clone and prints one verdict. Exit code 0 means parity, 1 means differences (listed), 2 means no verdict. Run it again on the same directory after an edit: your changes and the source reports are kept, only the clone is measured again.

```
✓ parity: 13 checks equal
51s · 1 page(s) in out/clone · details out/parity.json, screenshots in out/capture
next: parity serve out/clone 4173
```

The same thing by hand, one command at a time:

```bash
node bin/parity.mjs capture   https://target.tld capture/orig
node bin/parity.mjs localize  https://target.tld clone
node bin/parity.mjs fetch     https://target.tld clone clone/index.html
node bin/parity.mjs serve     clone 4173
```

Then the counter-measurement, which is the entire point:

```bash
node bin/parity.mjs verify https://target.tld       capture/orig  --shots
node bin/parity.mjs verify http://localhost:4173/   capture/clone --shots
node bin/parity.mjs diff   capture/orig capture/clone
```

`diff` exits 1 when anything differs — ready for CI as it stands.

## Commands

**Full clone** — reconstruct a whole page and counter-measure it:

| | | |
|---|---|---|
| `clone` | `<url> [dir] [options]` | everything in one call: clone, serve, measure both sides, verdict. `--all`, `--pages`, `--freeze`, `--motion`, `--steps`, `--media` |
| `capture` | `<url> [out]` | baseline: resource entries across 3 load phases, console, failed requests, runtime globals, screenshots |
| `localize` | `<url> <out> [--allow h]` | fetch server HTML, remove known trackers, install the page-level guard |
| `clone-site` | `<url> <out> [options]` | discover, clone, resume and optionally verify several pages |
| `fetch` | `<origin> <out> [seed]` | recursive asset discovery through HTML, CSS and JS bundles |
| `serve` | `[root] [port]` | static server with MIME types for `.wasm`/`.buf`/`.sog`/`.riv` + range requests |
| `verify` | `<url> <out> [--shots] [--freeze[=ms]] [--local-only]` | metrics, per-canvas contrast, 404s, screenshots at 5 scroll marks |
| `interact` | `<url> <out> [--steps m]` | interaction matrix — generic, optionally with site steps |
| `responsive` | `<url> <out>` | sweep across 15 widths, **measuring** breakpoints instead of assuming them |
| `motion` | `<url> [out]` | measure the motion layer: curves, durations, libraries |
| `depth` | `<url> [out] [--step=px] [--max=n] [--quiet=n]` | report document height when the page moves, or wheel input that still changes the scene |
| `diff` | `<source> <clone> [--verbose]` | evaluate the counter-measurement — exit 1 on any difference. Prints only what differs; `--verbose` prints the full table |
| `pxdiff` | `<a.png> <b.png>` | compare a screenshot pair pixel by pixel — only meaningful with `--freeze` |

**Selective extraction** — one element instead of the whole page:

| | | |
|---|---|---|
| `extract` | `<url> --selector <css>` | measure and isolate a single element |
| `rebuild` | `<extraction-dir> [--shot]` | write an independent version from the measurement |
| `export` | `<extraction-dir> [--all]` | video, single file and ZIP of an extraction |
| `showcase` | `<extraction-dir> [--serve]` | a page showing what was found — and what was not |
| `scan` | `<url\|clone-dir> [--interact]` | list everything a page is made of, with file, code and line |
| `site` | `<url> --out <dir> [--no-clone]` | a website as one entry: pictures, scroll recording, colours, fonts, offline copy |

**Setup and interface:**

| | | |
|---|---|---|
| `install` | `[--ui\|--no-ui]` | check the environment, optionally install the interface |
| `ui` | `[port] [--no-window]` | interface: runs the sequence and shows it live |

Every command prints a short summary. `--verbose` prints everything, `--json` prints events, and the report files always hold the complete data. `parity <command> --help` shows how to use one command.

For a local-only measurement, use `parity verify http://127.0.0.1:4173/ capture/clone --local-only`. It accepts a literal HTTP loopback address (`127.0.0.1` or `[::1]`), supplies only `GET`/`HEAD` from that exact origin and blocks redirects, WebSockets and service workers. It is not an OS-level network sandbox.

Node 20 or newer, its standard library and Playwright. Nothing else.

## Multi-page clone

```bash
node bin/parity.mjs clone-site https://example.com clone --list
node bin/parity.mjs clone-site https://example.com clone --max 20 --concurrency 8 --verify
node bin/parity.mjs clone-site https://example.com clone --pages '@routes.txt'
node bin/parity.mjs clone-site https://example.com clone --retry-failed
```

- Select pages with one of `--single`, `--pages '/a,/b'`, `--pages '@routes.txt'`, `--pick`, `--list`, or `--retry-failed`. The route file takes one route or same-origin URL per line. `--list` writes `pages-found.json` without cloning. `--retry-failed` reuses `failed.json` without discovery.
- `--max` caps pages, not requests (default 300 for discovery). `--concurrency` controls workers (default 8; use 1–32 for clone runs). Asset discovery starts as each page is processed; subsequent runs reuse available files and update `pages.json` and `ASSETS.json` without dropping unrelated entries.
- Foreign image hosts are reported in `ASSETS.json`. To download images from an approved exact host, use `--media media.example.com`; `--media-pages '/,/apps'` limits that to the homepage and the `/apps` section. Without that filter, the approval applies to every selected page.
- `--verify` starts a loopback server and tests one selected page per route type. It may retry eligible missing assets and recheck the sample, then reports 404s, loaded images and console errors by type. This is a local smoke test, not a comparison with the live site.
- `parity clone <url> <dir> --all` clones the site and measures one page per page type against the original.
- If the site ships a new version during the crawl, the affected pages are fetched again so they match the files on disk. Pages you edited are never overwritten.


## Selective extraction

A full clone reconstructs the whole page. Sometimes you only want *one thing* — that text reveal, that hover effect, that card.

```bash
node bin/parity.mjs extract https://target.tld --selector ".hero-title"
node bin/parity.mjs extract https://target.tld --selector ".card" --trigger hover
node bin/parity.mjs extract https://target.tld --selector "nav" --scope section --repeat 5
```

The whole page stays the source of analysis; the result is a single element — and **nothing has to be cloned or exported for it.**

Measured, not guessed. The main probe is `element.getAnimations({subtree: true})`: CSS transitions, CSS keyframes and Web Animations API in one call, with duration, delay and easing straight out of the browser engine. Whatever slips past it — GSAP, rAF loops — is sampled per frame. Every value in the metadata records where it came from: `engine` is exact, `sampled` is a measurement carrying frame noise. Which properties get watched is decided by the target's own CSS, not by a fixed list — a button whose hover only changes `border-color` would otherwise pass as "no motion".

### Four levels of isolatability

| | |
|---|---|
| `isolatable` | DOM element, local CSS, clear trigger, few dependencies |
| `partial` | needs parent state, global scroll logic or an external library |
| `reference-only` | WebGL scene, canvas drawing, Rive — the runtime cannot be cut out |
| `not-analysable` | the selector matches nothing |

The grading is deliberately conservative: better to claim `partial` and be right than to promise `isolatable` and ship a broken preview.

### What `vanilla/` is — and what it is not

The isolated version contains **the source page's own markup and CSS**, reduced to the target. It is an analysis result, not a component of yours — it proves the isolation holds, and it is not for publishing. Foreign assets and fonts are linked, never copied along, and are listed in the warnings.

What may be published comes from the next step:

```bash
node bin/parity.mjs rebuild extractions/<slug> --shot
```

`rebuild` reads `metadata.json` and writes an **independent** version from it. That distinction is the entire point: the first proves what the original does, the second is yours.

`rebuild` covers one element with one trigger. A component with several states, presence or layout animation — something that looks right stopped and wrong in motion when copied — needs its state machine and motion model recovered and measured along the same timeline on both sides: [`skills/parity/references/component-motion-parity.md`](../../skills/parity/references/component-motion-parity.md).

## Interface

```bash
node bin/parity.mjs ui
```

Opens its own window — Chrome or Edge in app mode, no address bar, its own taskbar entry — and runs the whole sequence in one go: URL in, then `capture` through `diff` execute while showing their work.

You watch the **404 loop** — round 1 fetches what is written in HTML, CSS and JS; round 2 fetches what only the runtime ever asks for — the **counter-measurement** filling in row by row, and **screenshot pairs** at identical scroll marks with a blend slider.

The interface runs the same measurement commands and reads their `--json` output: one NDJSON event per line, streamed to the browser over SSE.

```bash
node bin/parity.mjs diff capture/orig capture/clone --json
```
```json
{"ev":"row","kind":"diff","label":"scrollHeight","source":"56691","clone":"56691","match":true}
{"ev":"done","cmd":"diff","ok":true,"mismatches":0,"checked":12,"exit":0}
```

Without running anything yourself, the *Evidence* dropdown replays `diff` against the reference pairs above.

It listens on `127.0.0.1` only and rejects requests from foreign origins. The run itself does go online: it has to load the page you want to measure.

### Setup

```bash
node bin/parity.mjs --install
```

```
  █▌▐█  parity

  Setup                                              parity

  Environment

  ✓  Node           v24.x
  ✓  Playwright     1.63.0
  !  Chromium       not downloaded
                    npx playwright install chromium
  ✓  App window     Chrome
  !  Agent skill    not installed
                    /plugin marketplace add aywalh/reverse-any-website

  What should be installed?

  ❯ CLI and interface  Start menu entry with window · recommended
    CLI only           no Start menu entry

  ↑↓ move · ⏎ confirm · esc cancel
```

| Choice | Result |
|---|---|
| **CLI and interface** | Start menu entry carrying the brand mark, pinnable to the taskbar. Starts Node minimised and opens the app window. Closing the window shuts everything down. |
| **CLI only** | Nothing is created. `parity ui` still works; only the shortcut is missing. |

Watching without measuring is a button inside the interface, not a mode you install: it replays the committed pairs from `evidence/` through the real `diff`. No Playwright, no downloads, no clone server.

For scripts and CI without a terminal, a flag replaces the prompt:

```bash
node bin/parity.mjs --install --ui        # with shortcut
node bin/parity.mjs --install --no-ui     # without
```

Chromium is never downloaded behind your back — the command is printed, the 150 MB are yours to pull. A web app manifest ships alongside, in case you prefer *Install this site as an app* in Edge or Chrome.

The agent skill is checked the same way: reported, never installed for you. `/plugin marketplace add` is a command inside Claude Code, not a shell command, so setup can only point at it — and stops pointing once the skill is there. Neither the skill nor the app window blocks anything; a measurement run needs Node, Playwright and Chromium, and nothing else.

Runs land in `runs/<host>/` and are permanently gitignored, for the same reason as `clone/`: they are someone else's content.

[Back to the README](../../README.md)
