# When it goes wrong

| Symptom | Cause |
|---|---|
| Section stays empty, 404 on a wasm file | URL assembled at runtime; no static discovery finds it |
| A form "works" | It is sending real data to somebody's production service |
| Runtime behaves strangely at startup | `page.content()` used as the clone base instead of raw server HTML |
| "Finished" after the first load | Later load waves not triggered yet |
| Everything loads, nothing moves | The original JS aborts early — read the console, do not rebuild the animation |
| Page will not run over `file://` | Wrong MIME types for module JS, wasm, binary data |
| Clone names build files that return 404 | The site was redeployed after the clone. Run the same command again: affected pages are fetched anew, pages you edited are left alone |
| Images vanish when the site is offline | They load live from a second host. Add `--media <host>` |
| "unstable, equal on the second run" | Load or a live widget shifted one value. Not a defect |
| A difference stays although nothing is missing | The page itself changes between visits (A/B test, random hero). Run with `--fresh` and see whether the source moves too |
| Timing noise on a heavy WebGL page | `--jobs 1` measures one probe at a time |

Worked examples with root cause and proof:
`docs/case-studies/oryzo-ai/10-errors-and-fixes.md` (German).
