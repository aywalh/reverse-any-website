# Evidence

Every run in this repository, probe by probe. Each number comes from a file in [`evidence/`](../../evidence/).

## The runs

Seven targets reached parity. One did not produce a result at all, and that one is in here on purpose.

Every number below comes from a file you can open. Nothing is summarised by hand.

### mlabesss.vercel.app — the page in the pictures

My own page: a glossary where every topic is a flower, drawn with WebGL. Measured on 2026-12-29 at `/themen`.

| Probe | Original | Clone | |
|---|---|---|---|
| Scroll height | 4930 px | 4930 px | ✓ |
| Canvas elements | 2 | 2 | ✓ |
| …actually rendering | the 1st | the 1st | ✓ |
| Images loaded | 1 / 1 | 1 / 1 | ✓ |
| Font faces | 1 | 1 | ✓ |
| Console errors | 0 | 0 | ✓ |
| Interaction steps | 9 / 9 | 9 / 9 | ✓ |
| Responsive widths | 15 measured | all identical | ✓ |

→ [`evidence/mlabesss.vercel.app/`](../../evidence/mlabesss.vercel.app/)

### oryzo.ai — Three.js, Rive/wasm, Gaussian splats

The hard case. 161 assets, shaders with 607 uniforms, 25 animation buffers, MSDF text, and a 56 691-pixel scroll axis.

| Probe | Original | Clone | |
|---|---|---|---|
| Scroll height | 56 691 px | 56 691 px | ✓ |
| Canvas elements | 6 | 6 | ✓ |
| …actually rendering | 2 of 6 | the same 2 | ✓ |
| Images loaded | 39 / 39 | 39 / 39 | ✓ |
| Font faces | 3 | 3 | ✓ |
| Console errors | 0 | 0 | ✓ |
| HTTP ≥ 400 | 0 | 0 | ✓ |
| Interaction steps | 19 / 20 | 19 / 20 | ✓ |
| Responsive widths | 15 measured | all identical | ✓ |

The one step that did not pass — `encryption-flip` — failed on **both** sides. That is a limit of the measurement harness, not a defect of the clone, and `diff` does not count it as one. This is precisely what counter-measurement buys you.

→ [`evidence/oryzo.ai/`](../../evidence/oryzo.ai/) · [full case study](../../docs/case-studies/oryzo-ai/)

### dogstudio.co — a real production site

| Probe | Original | Clone | |
|---|---|---|---|
| Scroll height | 3800 px | 3800 px | ✓ |
| Scroll position reached | 2900 px | 2900 px | ✓ |
| Images loaded | 13 / 13 | 13 / 13 | ✓ |
| Font faces | 8 | 8 | ✓ |
| Console errors | 0 | 0 | ✓ |
| Responsive widths | 15 measured | all identical | ✓ |

→ [`evidence/dogstudio.co/`](../../evidence/dogstudio.co/)

### threejs-ocean — a continuously animating WebGL scene

| Probe | Original | Clone | |
|---|---|---|---|
| Canvas elements | 4 | 4 | ✓ |
| …actually rendering | the 4th | the 4th | ✓ |
| Font faces | 1 | 1 | ✓ |
| Console errors | 0 | 0 | ✓ |
| Responsive widths | 15 measured | all identical | ✓ |

With the page clock frozen (`verify --freeze`), the worst channel deviation between the two screenshots is **2 of 255**.

→ [`evidence/threejs-ocean/`](../../evidence/threejs-ocean/)

### bruno-simon.com — a WebGL portfolio

| Probe | Original | Clone | |
|---|---|---|---|
| Canvas elements | 1 | 1 | ✓ |
| Images loaded | 1 / 44 | 1 / 44 | ✓ |
| Font faces | 4 | 4 | ✓ |
| Responsive widths | 15 measured | all identical | ✓ |

`1 / 44` is not a fault. The site defers 43 images until they are needed, and it does so identically on both sides — which is the whole point of comparing rather than counting.

→ [`evidence/bruno-simon.com/`](../../evidence/bruno-simon.com/)

### rust-lang.org — a production site with five fonts

| Probe | Original | Clone | |
|---|---|---|---|
| Scroll height | 3490 px | 3490 px | ✓ |
| Images loaded | 9 / 9 | 9 / 9 | ✓ |
| Font faces | 5 | 5 | ✓ |
| Console errors | 0 | 0 | ✓ |
| Responsive widths | 15 measured | all identical | ✓ |

→ [`evidence/rust-lang.org/`](../../evidence/rust-lang.org/)

### example.com — the lower bound

Plain HTML, no images, no fonts. It shows that nothing is wired to one particular site.

→ [`evidence/example.com/`](../../evidence/example.com/)

### igloo.inc — no result

```
✗ No result — there was nothing to compare
```

The page never rendered far enough for the probes to observe anything: no canvases, no images, no fonts, a document that does not scroll. Both sides agreed on that emptiness, and `diff` **refuses to call it parity.**

This row is in the README on purpose. A tool that measures fidelity has to be able to say *I don't know*. If it cannot, its green checkmarks are worth nothing.

→ [`evidence/igloo.inc/`](../../evidence/igloo.inc/)

## Pixels

`diff` compares probes, not pixels. `pxdiff` compares one pair of screenshots and passes when no channel is off by more than 8 of 255:

| Target | Pixels that differ | Worst channel | |
|---|---:|---:|---|
| threejs-ocean | 3.9 % | 2 of 255 | passes |
| oryzo.ai | 67.2 % | 36 of 255 | fails |
| dogstudio.co | 6.1 % | 137 of 255 | fails |
| igloo.inc | 13.5 % | 64 of 255 | fails |

So "parity reached" means that every probe agrees. It doesn't mean that two screenshots are the same picture. The raw results are the `PXDIFF.json` files next to each run.

One more detail from oryzo.ai: the newsletter step passes on both sides but shows different text. The original answered "Something went wrong, please try again", the clone "Almost there! Check your inbox", because the clone answers the form locally.

## Check it yourself

```bash
node bin/parity.mjs diff evidence/rust-lang.org/source evidence/rust-lang.org/clone
```

## Case study

**[oryzo.ai](../../docs/case-studies/oryzo-ai/)** — the hard one. Twelve documents: stack identification from bundle evidence, asset architecture, animation system, interaction matrix, every measurement series, five problems traced to root cause, final assessment. Result 9.6/10.

Reproduce it:

```bash
node bin/parity.mjs interact https://oryzo.ai/ capture/orig \
  --steps case-studies/oryzo-ai/steps.mjs
```

[Back to the README](../../README.md)
