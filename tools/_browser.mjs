// One way to get a browser for every probe. `parity clone` starts a single
// Chromium and hands its address down in PARITY_BROWSER_WS; a probe started on
// its own launches one itself. Each probe opens its own context either way, so
// cookies, cache and clock are never shared.
import { chromium } from 'playwright';
import { emit, VERBOSE } from './_emit.mjs';

export const LAUNCH = {
  args: ['--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  executablePath: process.env.PARITY_CHROMIUM_EXECUTABLE || undefined,
};
export const openBrowser = (args = []) => process.env.PARITY_BROWSER_WS && !args.length
  ? chromium.connect(process.env.PARITY_BROWSER_WS)
  : chromium.launch({ ...LAUNCH, args: [...LAUNCH.args, ...args] });

// Pin the page clock at a fixed moment. Installed an hour early on purpose: the
// clock runs between install() and pauseAt(), and pausing at the install time
// fails with "Cannot fast-forward to the past" whenever that takes over 0 ms.
const EPOCH = Date.UTC(2026, 0, 1);
export const freezeClock = async page => {
  await page.clock.install({ time: EPOCH - 3600000 });
  await page.clock.pauseAt(EPOCH);
};

// A probe that dies says why in one line instead of a Playwright stack trace.
export const failWith = cmd => process.on('uncaughtException', e => {
  const text = String(e?.message ?? e);
  const err = text.split('\n')[0].slice(0, 300)
    + (/Executable doesn't exist/.test(text) ? ' — run: npx playwright install chromium' : '');
  console.error(VERBOSE ? e : `✗ ${cmd}: ${err}`);
  emit({ ev: 'done', cmd, ok: false, err, exit: 1 });
  process.exit(1);
});
