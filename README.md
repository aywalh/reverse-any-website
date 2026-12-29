<picture>
  <source media="(max-width: 543px) and (prefers-reduced-motion: reduce)" srcset="docs/readme/hero-s-still.webp">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/hero-still.webp">
  <source media="(max-width: 543px)" srcset="docs/readme/hero-s.webp">
  <img width="100%" src="docs/readme/hero.webp" alt="Reverse any website. Prove it's 1:1. A Bengal cat sleeps with its head on a laptop. The pages on the screen change and colour its fur, and once it opens an eye.">
</picture>

# Parity

Rebuild any website on your own PC, then prove the clone matches the original.

Free and open source. For Claude Code and any command line.

**[Start](#start)** · [Proof](#same-questions-both-sides) · [Take one piece](#take-just-one-piece) · [Limits](#limits) · [Website](https://reverse-any-website.vercel.app)

https://github.com/user-attachments/assets/fd7c82ab-f110-494d-8a27-8b187a43663f

## Start

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
git clone https://github.com/aywalh/reverse-any-website
cd reverse-any-website
npm install
npx playwright install chromium
node bin/parity.mjs ui
```

A window opens. Paste an address, press **Start run** and watch it clone and measure. On Windows you can also double-click `parity-ui.cmd`.

<img width="100%" src="docs/readme/window.webp" alt="The Parity window after a run on mlabesss.vercel.app: every step is done, the measurements of original and clone match and it says Parity reached. The page itself is shown below.">

**In the terminal** it is one command:

```bash
node bin/parity.mjs clone https://example.com out
```

It clones the page, measures the original and the clone and gives one verdict.

**With Claude Code**, add the skill too:

```
/plugin marketplace add aywalh/reverse-any-website
/plugin install parity@parity
```

Then just say it:

> Clone https://example.com and prove it.

Another agent? Give it [PROMPT.md](PROMPT.md).

<br>

<picture>
  <source media="(max-width: 543px)" srcset="docs/readme/proof-s.svg">
  <img width="100%" src="docs/readme/proof.svg" alt="The same web page twice: the original on the left, its clone on the right. Both scroll together past rows of coloured flowers and look the same. Both are equally tall.">
</picture>

## Same questions, both sides

Parity asks the original and the clone the same questions and compares the answers. The picture shows my own page [mlabesss](https://mlabesss.vercel.app/themen) next to its clone.

| Site | Height (px) | Images | 15 widths |
|---|---:|---:|:---:|
| [mlabesss](evidence/mlabesss.vercel.app/) | 4,930 | 1/1 | equal |
| [oryzo.ai](evidence/oryzo.ai/) | 56,691 | 39/39 | equal |
| [rust-lang.org](evidence/rust-lang.org/) | 3,490 | 9/9 | equal |
| [dogstudio.co](evidence/dogstudio.co/) | 3,800 | 13/13 | equal |

Every number is the same for the original and the clone. Check it without going online:

```bash
node bin/parity.mjs diff evidence/oryzo.ai/source evidence/oryzo.ai/clone
```

If nothing could be measured, Parity says so. [igloo.inc](evidence/igloo.inc/) showed nothing on either side, so it counts as "no result" and not as a match. [All runs](docs/readme/EVIDENCE.md)

<br>

<picture>
  <source media="(max-width: 543px)" srcset="docs/readme/piece-s.svg">
  <img width="100%" src="docs/readme/piece.svg" alt="A pink flower lifts out of the page and grows. A pointer moves over it and its label turns gold.">
</picture>

## Take just one piece

You only want that hover, that card, that text effect? Name it, and Parity measures its timing and pulls it out.

```bash
node bin/parity.mjs extract https://example.com --selector ".card" --trigger hover
```

`rebuild` then writes your own version from the measurements. [How that works](docs/readme/COMMANDS.md#selective-extraction)

## What it can do

- **Keeps the original code running**, so timing and motion come from the source and not from a guess.
- **Handles heavy pages:** Three.js, WebGL, Rive, Lottie, GSAP, canvas.
- **Finds hidden files** that only load once the page runs.
- **Blocks forms and trackers** in the clone from calling the real servers.
- **Clones whole sites:** `clone <url> <dir> --all` takes every page it finds, up to 300 unless you raise it.
- **Works in scripts:** exit code 0 means everything matches, 1 means it doesn't, 2 means no verdict.

[All commands](docs/readme/COMMANDS.md) · [How it works](docs/readme/HOW-IT-WORKS.md) · [Case study: oryzo.ai](docs/case-studies/oryzo-ai/)

## Limits

- **1:1 means every measurement agrees, not every pixel.** On oryzo.ai, 67% of the pixels in one screenshot pair differ, by up to 36 of 255. [Pixel results](docs/readme/EVIDENCE.md#pixels)
- It rebuilds what your browser gets. Servers, databases and logins stay where they are.
- Maps, Vimeo and similar services stay online or get a stand-in.
- The block on forms works inside the page and is not a firewall. Don't type real data into a clone.
- **Don't put clones online.** Pictures, fonts and brands belong to their owners. [More](NOTICE.md)

<br>

[Report a bug](https://github.com/aywalh/reverse-any-website/issues) · [MIT License](LICENSE) · [Website](https://reverse-any-website.vercel.app) · Made by [aywalh](https://github.com/aywalh) · [@mlabesss](https://x.com/mlabesss)
