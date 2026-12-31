#!/usr/bin/env node
// =============================================================================
//  copy.mjs - put a built profile on the Windows clipboard
//
//  This is the handoff point between the offline toolchain and TradingView.
//  Everything up to here is automated and safe; the paste itself is manual, by
//  design - TradingView's Help Center states "All of our features are for manual
//  use only" and bans automation "via external software, tools, scripts, bots and
//  extensions", with escalation to a permanent ban that would also take your
//  saved scripts and subscription with it.
//
//  Piping through PowerShell's Set-Clipboard via STDIN rather than building a
//  -Command string avoids every quoting and escaping problem a 40KB Pine file
//  would otherwise cause.
//
//  Usage: node tools/copy.mjs [profile] [bundle]   (defaults: xauusd strategy)
//    node tools/copy.mjs xauusd ictob   -> dist/ictob-xauusd.pine
// =============================================================================

import { readFile, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const PROFILES = path.join(ROOT, 'profiles');

const GREEN = '\x1b[32m', RED = '\x1b[31m', CYAN = '\x1b[36m', YELLOW = '\x1b[33m', DIM = '\x1b[2m', RESET = '\x1b[0m';

const profileName = (process.argv[2] ?? 'xauusd').replace(/^--?/, '');
// A standalone script is addressed by its own filename rather than a profile,
// because it has no cost model to substitute and no profile to belong to.
const isStandalone = profileName.endsWith('.pine');
// Which strategy bundle: `strategy` (src/) or `ictob` (src-ictob/).
const bundle = (process.argv[3] ?? 'strategy').replace(/^--?/, '');
const target = isStandalone
  ? path.join(DIST, profileName)
  : path.join(DIST, `${bundle}-${profileName}.pine`);

const code = await readFile(target, 'utf8').catch(async () => {
  const avail = (await readdir(DIST).catch(() => []))
    .filter((f) => f.startsWith(`${bundle}-`) && f.endsWith('.pine'))
    .map((f) => f.slice(bundle.length + 1).replace(/\.pine$/, ''));
  console.error(`${RED}error${RESET} ${path.relative(ROOT, target)} not found`);
  console.error(avail.length ? `  built profiles: ${avail.join(', ')}` : '  run `npm run build` first');
  process.exit(1);
});

// Read the profile for the reminder text, but don't hard-fail if it's missing.
const profile = isStandalone ? null : await readFile(path.join(PROFILES, `${profileName}.json`), 'utf8')
  .then(JSON.parse)
  .catch(() => null);

if (process.platform !== 'win32') {
  console.error(`${RED}error${RESET} this helper is Windows-only (uses PowerShell Set-Clipboard)`);
  process.exit(1);
}

// Pine is whitespace-significant. Send LF exactly as built; the Windows clipboard
// normalises to CRLF on read-back, which the editor re-normalises harmlessly.
const payload = code.replace(/\r\n/g, '\n');

const res = spawnSync(
  'powershell.exe',
  ['-NoProfile', '-NonInteractive', '-Command', '$input | Set-Clipboard'],
  { input: payload, encoding: 'utf8' }
);

if (res.status !== 0) {
  console.error(`${RED}error${RESET} Set-Clipboard failed (exit ${res.status})`);
  if (res.stderr) console.error(res.stderr.trim());
  process.exit(1);
}

const symbol = profile?.reference_symbol ?? (isStandalone ? 'any chart' : 'your chart');
const isResearch = /BACKTEST|RESEARCH/i.test(profile?.label ?? '');

console.log(`${GREEN}copied${RESET} ${path.relative(ROOT, target).replace(/\\/g, '/')} to clipboard  ${DIM}(${payload.split('\n').length} lines, ${Buffer.byteLength(payload, 'utf8')} bytes)${RESET}`);
console.log(`  profile   ${CYAN}${profileName}${RESET}  ${DIM}${profile?.label ?? ''}${RESET}`);
console.log(`  paste on  ${CYAN}${symbol}${RESET}`);
if (isResearch) {
  console.log(`  ${YELLOW}research profile - do not trade this build${RESET}`);
}
console.log('');
console.log(`${CYAN}Next, by hand in TradingView:${RESET}`);
console.log(`  1. Open the ${symbol} chart, then the Pine Editor (side panel).`);
console.log('  2. Click into the editor, Ctrl+A, then Ctrl+V.');
console.log('  3. Save (Ctrl+S), then "Add to chart".');
console.log(`  4. Read the ${DIM}Console${RESET} panel: red = compile error, orange = warning.`);
console.log('  5. Check the chart\'s status line for a red "!" - that is a RUNTIME');
console.log('     error (e.g. array index out of range) and is separate from a');
console.log('     compile error. A script can compile and still fail at runtime.');
console.log(`  6. Confirm the on-chart ${DIM}diagnostics table${RESET} agrees with this profile:`);
console.log('     venue / volume presence, mintick, and gold-week state.');
console.log('');
console.log(`${DIM}If it fails, paste the error text back and it can be fixed offline.${RESET}`);
