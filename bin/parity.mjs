#!/usr/bin/env node
// parity — source-first frontend reconstruction with counter-measurement.
// Thin dispatcher: every subcommand forwards its arguments to the matching
// script in tools/, so each script stays runnable on its own.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const COMMANDS = {
  clone:      ['tools/clone.mjs',      '<url> [dir] [options]\n\n  --all | --pages /a,/b | --pages @file   more than one page; measures one per page type\n  --max N, --samples N                    pages to clone (300), page types to measure (5)\n  --media host, --media-pages /,/apps     also download images from this second host\n  --allow host                            let the clone reach this live service\n  --freeze[=ms]                           pin the clock and compare screenshots pixel by pixel\n  --motion                                also compare curves, durations and scroll reach\n  --steps file.mjs                        your own interaction steps, run on both sides\n  --fresh                                 measure the source again instead of reusing its reports\n  --retry-failed, --jobs N', 'Everything in one call: clone, serve, measure both sides, verdict'],
  capture:    ['tools/capture.mjs',    '<url> [outDir]',              'Baseline: 3 load phases, console, requests, screenshots'],
  localize:   ['tools/localize.mjs',   '<url> <outDir> [--allow h]',  'Fetch server HTML, strip tracking, install the guard'],
  'clone-site': ['tools/clone-site.mjs', '<url> <outDir> [--single | --pages <routes-or-@file> | --pick | --list | --retry-failed] [--max N] [--concurrency N] [--allow h,h] [--media h,h] [--media-pages /,/apps] [--verify]', 'Clone pages with incremental assets; optionally verify local samples'],
  fetch:      ['tools/fetch-assets.mjs','<origin> <outDir> [seed ...]','Recursive asset discovery through HTML/CSS/JS'],
  serve:      ['tools/serve.mjs',      '[root] [port]',               'Static server with correct MIME types + ranges'],
  verify:     ['tools/verify.mjs',     '<url> <out> [--shots] [--freeze[=ms]] [--local-only]', 'Metrics, canvas contrast, 404s, scroll marks'],
  interact:   ['tools/interact.mjs',   '<url> <outDir> [--steps m]',  'Interaction matrix, generic + optional site steps'],
  responsive: ['tools/responsive.mjs', '<url> <outDir>',              'Sweep across 15 widths, measures breakpoints'],
  motion:     ['tools/motion.mjs',     '<url> [outDir]',              'Measure the motion layer: curves, durations, libraries'],
  depth:      ['tools/depth.mjs',      '<url> [outDir] [--step=px] [--max=n] [--quiet=n]', 'Measure reach: how far the wheel drives the page'],
  diff:       ['tools/diff.mjs',       '<sourceDir> <cloneDir> [--verbose]', 'Evaluate the counter-measurement — exit 1 on any difference'],
  pxdiff:     ['tools/pxdiff.mjs',     '<a.png> <b.png>',             'Screenshot pair pixel by pixel — only meaningful with --freeze'],
  install:    ['tools/setup.mjs',      '[--ui|--no-ui]',              'Setup: check the environment, interface optional'],
  ui:         ['ui/server.mjs',        '[port] [--no-window]',        'Interface: runs the sequence and shows it live'],
  extract:    ['tools/extract.mjs',    '<url> --selector <css>',      'Measure and isolate one element instead of the whole page'],
  rebuild:    ['tools/rebuild.mjs',    '<extraction-dir> [--shot]',   'Write an independent version from the measurement'],
  export:     ['tools/export.mjs',     '<extraction-dir> [--all]',    'Video, single file and ZIP of an extraction'],
  scan:       ['tools/scan.mjs',       '<url|clone-dir> [--interact]', 'Find everything a page is made of: file + code + file:line'],
  site:       ['tools/site.mjs',       '<url> --out <dir> [--no-clone]', 'A website as one entry: pictures, scroll recording, colours, fonts, offline copy'],
  showcase:   ['tools/showcase.mjs',   '<extraction-dir> [--serve]',  'A page showing what was found — and what was not'],
};

// Which commands belong to which method. Help only — the
// dispatcher treats them all the same.
const GROUP = {
  'Full clone — reconstruct a whole page and counter-measure it':
    ['clone', 'capture', 'localize', 'clone-site', 'fetch', 'serve', 'verify', 'interact', 'responsive', 'motion', 'depth', 'diff', 'pxdiff'],
  'Selective extraction — single elements, animations and interactions':
    ['extract', 'rebuild', 'export', 'showcase', 'scan', 'site'],
  'Setup and interface':
    ['install', 'ui'],
};

const [arg0, ...rest] = process.argv.slice(2);
// parity --install reads more naturally than parity install; both work.
const cmd = arg0 === '--install' ? 'install' : arg0;

const isHelp = arg => arg === '-h' || arg === '--help';
const command = Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : null;

if (command && rest.some(isHelp)) {
  const [, usage, description] = command;
  console.log(`Usage: parity ${cmd} ${usage}\n\n${description}`);
} else if (!command) {
  if (cmd && !isHelp(cmd)) {
    console.error(`Unknown command: ${cmd}`);
    process.exitCode = 1;
  }
  const pad = Math.max(...Object.keys(COMMANDS).map(k => k.length));
  console.log(`parity — clone a website and prove the clone by running the same probes on both sides

  parity clone https://target.tld out     clone, serve, measure both sides, verdict (exit 0 = parity)
  Run it again on the same directory to check your edits.

${Object.entries(GROUP).map(([title, keys]) => `${title}:
${keys.map(k => `  ${k.padEnd(pad)}  ${COMMANDS[k][2]}`).join('\n')}`).join('\n\n')}

  parity <command> --help shows its arguments. --verbose prints everything,
  --json prints events; complete data is always in the report files.`);
} else {
  const child = spawn(process.execPath, [join(ROOT, command[0]), ...rest], { stdio: 'inherit' });
  child.on('error', e => { console.error(e.message); process.exitCode = 1; });
  // null = killed by a signal: never report that as success.
  child.on('exit', code => { process.exitCode = code ?? 1; });
}
