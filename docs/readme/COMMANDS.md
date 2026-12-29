# Commands

Every command, the full sequence by hand, the interface and the setup.

## Getting started

```bash
npm install
node bin/parity.mjs --install
```

Setup checks the environment and optionally installs the interface — see [Setup](#setup). Then the actual run:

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
| `capture` | `<url> [out]` | baseline: resource entries across 3 load phases, console, failed requests, runtime globals, screenshots |
| `localize` | `<url> <out>` | fetch the pristine server HTML, strip tracking, install the guard |
| `fetch` | `<origin> <out> [seed]` | recursive asset discovery through HTML, CSS and JS bundles |
| `serve` | `[root] [port]` | static server with MIME types for `.wasm`/`.buf`/`.sog`/`.riv` + range requests |
| `verify` | `<url> <out> [--shots] [--freeze]` | metrics, per-canvas contrast, 404s, screenshots at 5 scroll marks |
| `interact` | `<url> <out> [--steps m]` | interaction matrix — generic, optionally with site steps |
| `responsive` | `<url> <out>` | sweep across 15 widths, **measuring** breakpoints instead of assuming them |
| `motion` | `<url> [out]` | measure the motion layer: curves, durations, libraries |
| `depth` | `<url> [out]` | measure reach: how far the wheel still drives the page |
| `diff` | `<source> <clone>` | evaluate the counter-measurement — exit 1 on any difference |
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

Measuring commands also accept `--json` and then write NDJSON instead of text.

Node standard library plus Playwright. Nothing else.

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

The interface adds nothing to the engine. It starts the same commands and reads their `--json` output: one NDJSON event per line, streamed to the browser over SSE. Without the flag, terminal behaviour is unchanged.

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
