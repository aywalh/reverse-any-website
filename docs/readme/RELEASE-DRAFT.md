# Release draft

Nothing here is live. Every step below changes the public page and waits for a yes.

## Description

> Parity: rebuild any website on your own PC and prove the clone matches. Works with WebGL, Three.js, Rive and GSAP. CLI and Claude Code skill.

## Topics

`ai-agent` `animation` `claude-code` `claude-skill` `cli` `clone-website` `gsap` `playwright` `reverse-any-website` `reverse-engineering` `rive` `threejs` `verification` `visual-regression` `webgl` `website-cloner`

One change against today: `website-cloner` replaces `website-clone`.

## Social preview

[`brand/og-image.png`](../../brand/og-image.png), 1280×640. GitHub takes it only by hand: Settings → General → Social preview → Edit.

## Release

- Tag: `v1.0.0`, the version already in `package.json`, on `main` after this branch and the code changes are merged
- Title: `Parity 1.0.0`

```markdown
Rebuild any website on your own PC, then prove the clone matches the original.

**What you get**

- Whole pages: Parity downloads the page with its original code and runs it locally.
- One command: `node bin/parity.mjs clone <url> out` clones, measures both sides and gives a verdict.
- Several pages at once with `--all`.
- The proof: the same checks run on the original and the clone, and `diff` fails when anything is different.
- Single pieces: take one card, hover or text effect out of a page and measure its timing.
- A window for all of it: `node bin/parity.mjs ui`
- A Claude Code skill, so you can just ask for it.

**Measured**

mlabesss, oryzo.ai (Three.js, Rive, 56,691 px tall), rust-lang.org and dogstudio.co give the same answers as their clones, also at all 15 screen widths. The raw data is in `evidence/`.

**Good to know**

- 1:1 means every measurement agrees, not every pixel.
- Clones are for your own PC. Don't put other people's pictures, fonts and brands online.

**Start**

    git clone https://github.com/aywalh/reverse-any-website
    cd reverse-any-website
    npm install
    npx playwright install chromium
    node bin/parity.mjs ui

Claude Code: `/plugin marketplace add aywalh/reverse-any-website`, then `/plugin install parity@parity`
```

## Commands, once there is a yes

```bash
gh repo edit aywalh/reverse-any-website --description "Parity: rebuild any website on your own PC and prove the clone matches. Works with WebGL, Three.js, Rive and GSAP. CLI and Claude Code skill." --add-topic website-cloner --remove-topic website-clone
gh release create v1.0.0 --repo aywalh/reverse-any-website --target main --title "Parity 1.0.0" --notes-file notes.md
```

`notes.md` is the text block above.
