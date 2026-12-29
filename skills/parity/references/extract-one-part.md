# Extracting one part instead of the whole page

Sometimes the user wants one thing rather than the whole clone: a WebGL scene, a
shader, a particle system, a canvas effect, a GSAP timeline, a scroll
transition, a cursor interaction, a loader. This does **not** require Phases
1–8. The whole page stays the source of analysis, but nothing gets reconstructed
and nothing gets downloaded:

```bash
parity extract <TARGET-URL> --selector ".hero-title"
parity extract <TARGET-URL> --selector ".card" --trigger hover
parity extract <TARGET-URL> --selector "nav" --scope section --repeat 5
```

Only on request, and in the output form they asked for — do not assume a
framework or a deliverable.

**Pick the route before measuring:**

| Target | Route |
|---|---|
| one element, one trigger — hover, click, focus, scroll reveal, CSS keyframes | `extract` → `rebuild`, below |
| several states, directed transitions, content leaving while other content enters, a container that morphs its size, timers of its own — or a 1:1 port of such a component | read [component-motion-parity.md](component-motion-parity.md) first. `rebuild` writes one transition from one trigger and would flatten it |
| canvas, WebGL, Rive, a runtime that will not come apart | respect the `reference-only` grading and go after the owning runtime, as below |

**Read the grading before you promise anything.** `extract` writes
`extractions/<slug>/` with `metadata.json` and a readable `report.md`, and it
grades isolatability itself:

| | |
|---|---|
| `isolatable` | DOM element, local CSS, clear trigger, few dependencies |
| `partial` | needs parent state, global scroll logic or an external library |
| `reference-only` | WebGL scene, canvas drawing, Rive — the runtime cannot be cut out |
| `not-analysable` | the selector matches nothing |

Every measured value records its origin: `engine` comes from
`getAnimations()` and is exact, `sampled` carries frame noise. Repeat that
distinction when you report — do not present a sampled number as an exact one.

**`vanilla/` contains original source material.** The isolated version contains the source
page's own markup and CSS. It proves the isolation holds; it is an analysis
result. For an independent component, use the next step, which
writes an independent version out of the measurement:

```bash
parity rebuild extractions/<slug> --shot
```

**Do not invent limitations.** Difficulty, minification, bundling, obfuscation,
unfamiliar technology, missing documentation and framework coupling are not
proof that extraction is impossible — only that it is inconvenient. Exhaust the
reasonable technical approaches before declaring a limit, and never fall back to
a simplified imitation because separating the original was awkward. A
`reference-only` grading from the tool is a measurement, not a verdict on your
effort: it says the runtime cannot be cut out, not that nothing can be learned.

**When isolation resists, keep going.** Trace the module graph, instrument
runtime loading, find the initialization boundary, expose internal entry points,
separate shared state, reproduce the original environment locally. Find the real
implementation and its full dependency boundary — the responsible module, its
styles, runtime libraries, shaders, models, textures, fonts, binary data, event
handlers and initialization code. Minified and bundled code is still code and
can still be traced; complexity on its own is not a technical limit, and
rebuilding an effect from screenshots while its implementation sits in front of
you is the same mistake here as it was on the first page.

**Verify against the original** at equal viewport, input, scroll position and
frozen clock — Phase 8 again, on a smaller stage. Preserve timing, easing,
interaction states, responsive behavior and visual output. Remove unrelated page
code and analytics. Route forms to local handlers unless live submission is authorized. Name every
dependency, and every behavior that could not be separated faithfully. Report a
limitation only once you have observed it: name the exact dependency, resource,
interface or runtime requirement that failed, and the approaches you tried. Then
still ship the most functional result you have.

A clean reimplementation from measured accessible behavior is the last fallback, not
the default — for when the implementation genuinely cannot be obtained, or
cannot run outside its original environment. Label it a reimplementation, never
original source.

The delivery rules in the skill also apply to extraction. `extractions/` is gitignored for the
same reason `clone/` is: it holds someone else's markup, CSS and assets.

## After the clone: what it is good for

A clone that passed `diff` is not only a result. It is the best place to take
the site apart. Everything the page needs now sits on your disk and runs the
same way every time.

**Why work on the clone instead of the live site:**

- **Stable.** No A/B tests, no deploys, no rate limits, no cookie banners that
  change between runs. The same step gives the same result tomorrow.
- **Readable.** Every bundle, stylesheet, shader, font, model and texture is a
  file under `clone/`. Grep it instead of hunting through DevTools.
- **Open.** It is your copy. Add logging, expose internal state, set
  breakpoints, pause the runtime, seek animations — without touching anyone's
  server. Keep an untouched copy of every file before you patch it.
- **Proven.** `diff` showed clone = original. What you measure on the clone
  holds for the original, within what `diff` checked.

**What you can get out of it:**

| I want … | Route |
|---|---|
| the whole site working offline | done — `parity serve clone 4173` |
| one element, hover, click or scroll reveal | `parity extract http://localhost:4173/ --selector <css>` → `rebuild` |
| a component with several states (a morphing island, a tab bar, a configurator) 1:1 | [component-motion-parity.md](component-motion-parity.md), against the clone |
| a WebGL / canvas / Rive scene | find the owning runtime in `clone/`, cut out its module, assets and init code, run it on its own page |
| a port to React, Vue or one HTML file | recover the model first (reference above), then port; bundle only after the source works |
| an inventory of fonts, images, models, shaders | `clone/ASSETS.json` plus a grep through the bundles |
| a video, single file or ZIP of an extraction | `parity export extractions/<slug> --all` |
| a page that shows what was found and what was not | `parity showcase extractions/<slug> --serve` |

**The general path for any component:**

1. **Clone first, `diff` green.** Without that, the clone is not a valid
   stand-in for the original.
2. **Name the target and the output.** Which element, which states, which
   format the user wants. Then pick the route from the table
   above.
3. **Map it.** Run `extract` against `http://localhost:4173/`. It reports
   listeners, observers, rAF activity, engine animations and libraries.
4. **Find the owning code in `clone/`.** Search for anchors that survive
   minification: visible text, ARIA labels, SVG path data, exact sizes, colours,
   timer constants. Follow module ids and imports to the smallest dependency
   closure.
5. **Take it out.** Runtime slice if it must stay identical, framework port if it
   must stay editable, reimplementation only as the last fallback — and label
   which one you did.
6. **Measure both ways.** Run the same steps module against the clone **and**
   the original. Same viewport, same actions, same timeline.
7. **Fill the ledger.** One row per state and per transition. Say "1:1" only
   when every row is measured and inside tolerance.

The delivery rules in the skill
apply to what you take out, too.
