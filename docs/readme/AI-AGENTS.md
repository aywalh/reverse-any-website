# For AI agents

As a Claude Code skill, or as a prompt for any other agent.

## For AI agents

This is the intended working mode: hand over a page, say what you need, the agent does the rest — because through `capture` and `verify` it actually *sees* what the page does instead of guessing.

### As an installed skill

This repository is its own plugin marketplace, so Claude Code installs the brief straight from it:

```bash
/plugin marketplace add aywalh/reverse-any-website
/plugin install parity@parity
```

From then on the agent reaches for it by itself whenever a frontend has to be reconstructed, or a clone defended with numbers rather than a screenshot. What it reads is [`skills/parity/SKILL.md`](../../skills/parity/SKILL.md) — the eight phases with exact commands, the traps, the stop conditions, and the optional pass for extracting a single scene or effect out of the finished clone.

The skill drives this CLI; it does not replace it. Clone the repository and run `npm install`, or the commands it issues have nothing to run.

### As a prompt

For an agent without plugin support, copy the block below. It is the short form; [**PROMPT.md**](../../PROMPT.md) is the full eight-phase version with exact commands, pitfalls and stop conditions.

```markdown
Reconstruct and verify the publicly served frontend of <TARGET-URL> locally.
Use parity (bin/parity.mjs).

<YOUR SCOPE: everything / layout only / animations only / desktop only /
 one section / ignore forms / ...>
If nothing is specified, reconstruct everything.

RULE — SOURCE FIRST → RUNTIME SECOND → VISUAL VALIDATION THIRD.
Do not look at a screenshot and guess HTML/CSS. A screenshot is an
instrument, not the source. If the original runtime runs locally, timing
and easing are correct by definition.

WORK THROUGH:
  1. capture    baseline the original across three load phases
  2. localize   pristine server HTML, strip tracking, install the guard
  3. fetch      pull assets recursively from HTML, CSS and JS
  4. identify   determine the stack from bundle evidence, never by guessing
  5. third-party  leave external or give it a local fallback
  6. serve      run it locally with correct MIME types
  7. 404 loop   re-fetch what only the runtime requests, until nothing is missing
  8. diff       counter-measure until it exits 0

DONE means `parity diff` exits 0. A step that fails on BOTH sides is a limit
of the measurement, not a clone defect — do not chase it. Never claim
fidelity you have not measured.
```

Drop it in as an agent file:

```bash
cp PROMPT.md AGENTS.md      # Codex, Cursor and others
```

[Back to the README](../../README.md)
