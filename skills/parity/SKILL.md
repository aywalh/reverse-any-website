---
name: parity
description: Clone any website's frontend locally and prove the clone is 1:1 by running the same probes on original and clone, or pull one element, animation or interaction out of a page and measure it. Use to clone, rebuild, mirror, copy or reverse-engineer a site, to get just one effect from it (a hover, scroll reveal, canvas animation, card), to rebuild a multi-state animated component 1:1 or port it to a framework, and to verify, measure or diff a clone with numbers. Handles WebGL, Three.js, canvas, wasm, Rive, Lottie, GSAP, and pages behind access the user has authorized. Not for scraping page text or data.
---

# parity

If `parity` is not on PATH, run `node bin/parity.mjs` from the repository root
(`npm install && npx playwright install chromium` once).

## Which command

| The user wants | Do |
|---|---|
| a page cloned | `parity clone <url> <dir>` |
| several pages, or "the whole site" | `parity clone-site <url> <dir>/clone --list` first, then decide (below) |
| one element, hover, click, scroll reveal | `parity extract <url> --selector "<css>"`, then `parity rebuild extractions/<slug> --shot`. Read [extract-one-part.md](references/extract-one-part.md) |
| a component with several states or directed transitions, 1:1 or as a port | [component-motion-parity.md](references/component-motion-parity.md) first |
| a WebGL, canvas or Rive scene on its own | clone the page, then [extract-one-part.md](references/extract-one-part.md) |
| an existing clone checked | `parity clone <url> <dir>` again on the same directory |
| a single step by hand, a login, a third-party service | [manual-pipeline.md](references/manual-pipeline.md) |

## The common path: one call

```bash
parity clone https://target.tld out
```

Clones the raw server HTML and its files, serves it, runs the same probes on
original and clone, fetches files only the runtime asks for, and prints the
verdict. Takes about a minute per measured page, about two if something
differs, because a difference is measured a second time before it counts. Set
your shell timeout to 5 minutes, or run it in the background.

- **Exit 0** parity · **1** differences, listed with the clone's own 404s and
  errors · **2** no verdict, with the reason. Exit 2 is never a result.
- A line starting with `!` names something left to do and the flag that does it.
- Read `out/parity.json` or the reports in `out/capture/` only if the printed
  lines are not enough. Look at a few screenshot pairs there before you report.

**When it differs:** fix the cause in `out/clone/` (keep a copy of every file you
patch), run the same command again. It keeps your edits and the source reports
and only measures the clone. Start with the 404s and the first console error:
one of them usually explains the rest. `scrollHeight` is the most telling value,
the sum of every section. More causes: [troubleshooting.md](references/troubleshooting.md).

Useful flags: `--freeze` for animated pages (pins the clock, compares screenshots
pixel by pixel), `--motion` when movement is the product (curves, durations,
scroll reach), `--steps file.mjs` for the site's own interactions, `--media host`
for images on a second host, `--allow host` for a live service the clone needs.

## More than one page

If the user named the pages or said "all", do that. Otherwise read what `--list`
prints and decide yourself; say in one line which way you chose and why.

- **Few templates, many pages:** `parity clone <url> <dir> --all --max <n>`. It
  measures one page per template, which is enough.
- **Few pages, each its own layout:** `parity clone <url> <dir> --pages '/a,/b'`,
  or one after the other if each needs its own fixes.
- Interrupted or rate-limited: same command plus `--retry-failed`. For a new
  version of the site use a new directory.

## Rules

- **Source first, runtime second, picture third.** Get the original code running;
  never rebuild from a screenshot what the code already does. Minified,
  bundled or unfamiliar is inconvenient, not impossible.
- A probe that fails on **both** sides is a limit of the measurement, not a
  defect. Say so; do not hide it and do not count it.
- **Forms:** the guard in the clone blocks common off-origin calls, but it is no
  network sandbox. Before anything is typed into the clone, prove with
  `page.on('request')` that nothing leaves. Live submission only when the user
  asked for it.
- **Access:** use what the user has authorized (session, login, export). Keep
  credentials out of files and reports. If something stays closed, finish the
  rest and name exactly what is missing. No bypassing of access checks or DRM.
- **Delivery:** clones, captures and extractions hold someone else's material.
  Keep them local unless the user owns it or is authorized to publish.
- Finished means exit 0, or every remaining difference named and explained. A
  page that loads is not a result.
