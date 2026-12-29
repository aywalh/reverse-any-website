<picture>
  <source media="(max-width: 543px)" srcset="docs/readme/hero-s.svg">
  <img width="100%" src="docs/readme/hero.svg" alt="A website cut in the middle: the original on the left, the clone on the right. The scattered tiles of the clone slide into place and the picture reads Parity. Both halves show the same numbers.">
</picture>

# Parity

Rebuild any website on your own PC, then prove the clone matches the original.

Free and open source. For Claude Code and any command line.

**[Start](#start)** · [Proof](#same-questions-both-sides) · [Take one piece](#take-just-one-piece) · [Limits](#limits) · [Website](https://reverse-any-website.vercel.app)

## Start

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
git clone https://github.com/aywalh/reverse-any-website
cd reverse-any-website
npm install
npx playwright install chromium
node bin/parity.mjs ui
```

A window opens. Paste an address and watch it clone and measure.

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
  <source media="(max-width: 543px)" srcset="docs/readme/widths-s.svg">
  <img width="100%" src="docs/readme/widths.svg" alt="Pairs of bars filled with a desert sunset: the page height of rust-lang.org at 15 screen widths. Original and clone are equally tall every time.">
</picture>

## Same questions, both sides

Parity asks the original and the clone the same questions and compares the answers. In the picture, the left half of each bar is the original and the right half is the clone.

| Site | Height (px) | Images | 15 widths |
|---|---:|---:|:---:|
| [oryzo.ai](evidence/oryzo.ai/) | 56,691 | 39/39 | equal |
| [rust-lang.org](evidence/rust-lang.org/) | 3,490 | 9/9 | equal |
| [dogstudio.co](evidence/dogstudio.co/) | 3,800 | 13/13 | equal |

Every number is the same for the original and the clone. The ones in the title picture are from oryzo.ai. Check it without going online:

```bash
node bin/parity.mjs diff evidence/oryzo.ai/source evidence/oryzo.ai/clone
```

If nothing could be measured, Parity says so. [igloo.inc](evidence/igloo.inc/) showed nothing on either side, so it counts as "no result" and not as a match. [All runs](docs/readme/EVIDENCE.md)

<br>

<picture>
  <source media="(max-width: 543px)" srcset="docs/readme/piece-s.svg">
  <img width="100%" src="docs/readme/piece.svg" alt="A button lifts out of a web page and grows. A pointer moves over it and it turns orange.">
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
- **Works in scripts:** `diff` fails when anything is different.

[All commands](docs/readme/COMMANDS.md) · [How it works](docs/readme/HOW-IT-WORKS.md) · [Case study: oryzo.ai](docs/case-studies/oryzo-ai/)

## Limits

- **1:1 means every measurement agrees, not every pixel.** On oryzo.ai, 67% of the pixels in one screenshot pair differ, by up to 36 of 255. [Pixel results](docs/readme/EVIDENCE.md#pixels)
- It rebuilds what your browser gets. Servers, databases and logins stay where they are.
- Maps, Vimeo and similar services stay online or get a stand-in.
- The block on forms works inside the page and is not a firewall. Don't type real data into a clone.
- **Don't put clones online.** Pictures, fonts and brands belong to their owners. [More](NOTICE.md)

<br>

[Report a bug](https://github.com/aywalh/reverse-any-website/issues) · [MIT License](LICENSE) · [parity-ui.vercel.app](https://parity-ui.vercel.app) · Made by [aywalh](https://github.com/aywalh) · [@mlabesss](https://x.com/mlabesss)
