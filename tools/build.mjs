#!/usr/bin/env node
// =============================================================================
//  build.mjs - assemble module folders into pasteable scripts PER PROFILE
//
//  WHY A BUILD STEP EXISTS:
//  1. Pine Script has no #include, no local imports, and no filesystem
//     resolution. Its library() mechanism requires PUBLISHING to TradingView's
//     servers, uses mandatory integer version pins with no "latest", and forbids
//     input.*() calls and non-const globals inside library functions. None of
//     that suits a single private strategy, so modularity stays local: readable
//     modules on disk, concatenated in filename order.
//
//  2. strategy() parameters must be CONST. Pine will not accept input.*() for
//     commission_type, commission_value, slippage or margin_*. So trading two
//     different venues (a leveraged gold CFD vs a spot crypto pair with
//     percentage taker fees) is necessarily a COMPILE-TIME choice, not a UI
//     toggle. Each profile in profiles/*.json produces its own dist file.
//
//  BUNDLES: each module folder is an independent strategy. Every bundle is
//  emitted once per profile as dist/<prefix>-<profile>.pine:
//    src/        -> dist/strategy-<profile>.pine   ICT XAUUSD scalper
//    src-ictob/  -> dist/ictob-<profile>.pine      15m OB liquidity + 1m entry
//
//  Usage:
//    node tools/build.mjs                  # every profile
//    node tools/build.mjs --profile paxg   # just one
//
//  Zero dependencies - Node stdlib only.
// =============================================================================

import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Standalone scripts are NOT part of a strategy bundle - they are complete
// single-file programs. They still pass through dist so the linter sees them:
// a script that never gets linted is a script whose v6 traps nobody checks.
const STANDALONE = path.join(ROOT, 'src-highlighter');
const PROFILES = path.join(ROOT, 'profiles');
const OUT_DIR = path.join(ROOT, 'dist');

// Each bundle shares the cost model (profiles/*.json) and nothing else - no
// module crosses between folders.
const BUNDLES = [
  { dir: path.join(ROOT, 'src'), prefix: 'strategy' },
  { dir: path.join(ROOT, 'src-ictob'), prefix: 'ictob' },
];

const TOKEN_LIMIT = 100_000;

const RED = '\x1b[31m', GREEN = '\x1b[32m', YELLOW = '\x1b[33m', CYAN = '\x1b[36m', DIM = '\x1b[2m', RESET = '\x1b[0m';

function fail(msg) {
  console.error(`${RED}build error${RESET} ${msg}`);
  process.exit(1);
}

function stripCommentsAndStrings(code) {
  let out = '';
  let inS = false, inD = false;
  for (let i = 0; i < code.length; i++) {
    const c = code[i], n = code[i + 1];
    if (!inS && !inD && c === '/' && n === '/') {
      while (i < code.length && code[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (!inD && c === "'") { inS = !inS; out += ' '; continue; }
    if (!inS && c === '"') { inD = !inD; out += ' '; continue; }
    out += (inS || inD) ? ' ' : c;
  }
  return out;
}

/**
 * Rough compiled-token estimate. Pine's real tokeniser is not public, so this
 * counts identifiers, numbers and operators after stripping comments and string
 * literals. Useful only as a trend line against TOKEN_LIMIT.
 */
function estimateTokens(code) {
  const m = stripCommentsAndStrings(code).match(/[A-Za-z_][A-Za-z0-9_.]*|\d+\.?\d*|[^\s\w]/g);
  return m ? m.length : 0;
}

// --- Args -------------------------------------------------------------------
const argv = process.argv.slice(2);
const only = (() => {
  const i = argv.findIndex((a) => a === '--profile' || a === '-p');
  if (i === -1) return null;
  const v = argv[i + 1];
  if (!v) fail('--profile needs a value');
  return v;
})();

// --- Load profiles ----------------------------------------------------------
const profileFiles = (await readdir(PROFILES).catch(() => {
  fail(`no profiles directory at ${PROFILES}`);
})).filter((f) => f.endsWith('.json')).sort();

if (profileFiles.length === 0) fail(`no *.json profiles in ${PROFILES}`);

const profiles = [];
for (const f of profileFiles) {
  const p = JSON.parse(await readFile(path.join(PROFILES, f), 'utf8'));
  if (!p.name) fail(`${f} has no "name"`);
  if (!p.vars || typeof p.vars !== 'object') fail(`${f} has no "vars" object`);
  profiles.push(p);
}

const selected = only ? profiles.filter((p) => p.name === only) : profiles;
if (selected.length === 0) {
  fail(`unknown profile "${only}" - available: ${profiles.map((p) => p.name).join(', ')}`);
}

await mkdir(OUT_DIR, { recursive: true });

const versionRe = /^\s*\/\/@version\s*=\s*(\d+)\s*$/;

for (const bundle of BUNDLES) {
  const SRC = bundle.dir;
  const rel = path.relative(ROOT, SRC).replace(/\\/g, '/');

  // --- Concatenate this bundle's modules once --------------------------------
  const files = (await readdir(SRC).catch(() => fail(`missing module folder ${rel}/`)))
    .filter((f) => f.endsWith('.pine')).sort();
  if (files.length === 0) fail(`no .pine modules found in ${SRC}`);

  const parts = [];
  let versionLine = null;
  let versionOwner = null;

  for (const f of files) {
    const raw = await readFile(path.join(SRC, f), 'utf8');
    const lines = raw.replace(/\r\n/g, '\n').split('\n');
    const kept = [];
    for (const [idx, line] of lines.entries()) {
      const m = line.match(versionRe);
      if (m) {
        if (versionLine && m[0].trim() !== versionLine) {
          fail(`conflicting //@version in ${rel}/${f}:${idx + 1} (${m[0].trim()}) vs ${versionOwner} (${versionLine})`);
        }
        if (!versionLine) {
          versionLine = m[0].trim();
          versionOwner = f;
          if (f !== files[0]) fail(`//@version must live in the first module (${rel}/${files[0]}), found it in ${f}`);
        }
        continue; // re-emitted exactly once at the top
      }
      kept.push(line);
    }
    parts.push({ file: f, body: kept.join('\n').replace(/\s+$/, '') });
  }

  if (!versionLine) fail(`no //@version=N line found in any module of ${rel}/`);
  if (versionLine !== '//@version=6') {
    console.warn(`${YELLOW}warning${RESET} expected //@version=6, got ${versionLine} in ${rel}/`);
  }

  const bodyTemplate = parts
    .map((p) => `\n// ----- ${rel}/${p.file} ${'-'.repeat(Math.max(0, 60 - p.file.length))}\n${p.body}`)
    .join('\n');

  // --- Emit one file per profile ---------------------------------------------
  for (const profile of selected) {
    const vars = {
      ...profile.vars,
      PROFILE_NAME: profile.name,
      PROFILE_LABEL: profile.label ?? profile.name,
      REFERENCE_SYMBOL: profile.reference_symbol ?? 'n/a',
    };

    const noteBlock = (profile.notes ?? []).map((l) => (l ? `//  ${l}` : '//')).join('\n');

    const banner = [
      versionLine,
      '// ===========================================================================',
      '//  GENERATED FILE - DO NOT EDIT.',
      `//  Built by tools/build.mjs from ${files.length} modules in ${rel}/.`,
      `//  Edit ${rel}/*.pine (or profiles/*.json) and re-run \`npm run build\`.`,
      '//',
      `//  PROFILE: ${vars.PROFILE_NAME}  -  ${vars.PROFILE_LABEL}`,
      `//  Intended symbol: ${vars.REFERENCE_SYMBOL}`,
      ...(noteBlock ? ['//', noteBlock] : []),
      '// ===========================================================================',
      '',
    ].join('\n');

    let outCode = banner + bodyTemplate + '\n';

    // Substitute {{VAR}} placeholders.
    outCode = outCode.replace(/\{\{(\w+)\}\}/g, (whole, key) => {
      if (!(key in vars)) fail(`profile "${profile.name}" does not define {{${key}}}`);
      return String(vars[key]);
    });

    // A leftover placeholder would reach TradingView as a syntax error, so fail loudly.
    const leftover = outCode.match(/\{\{[^}]*\}\}/g);
    if (leftover) fail(`unresolved placeholders in ${bundle.prefix}-${profile.name}: ${[...new Set(leftover)].join(', ')}`);

    const outName = `${bundle.prefix}-${profile.name}.pine`;
    await writeFile(path.join(OUT_DIR, outName), outCode, 'utf8');

    const tokens = estimateTokens(outCode);
    const pct = ((tokens / TOKEN_LIMIT) * 100).toFixed(1);

    console.log(`${GREEN}built${RESET} dist/${outName}  ${DIM}${vars.PROFILE_LABEL}${RESET}`);
    console.log(`  symbol    ${CYAN}${vars.REFERENCE_SYMBOL}${RESET}`);
    console.log(`  cost      ${vars.COMMISSION_TYPE ?? '?'} = ${vars.COMMISSION_VALUE ?? '?'}, slippage ${vars.SLIPPAGE ?? '?'} ticks`);
    console.log(`  lines     ${outCode.split('\n').length}`);
    console.log(`  tokens~   ${tokens} / ${TOKEN_LIMIT} (${pct}%) ${DIM}rough estimate${RESET}`);

    if (tokens > TOKEN_LIMIT * 0.8) {
      console.warn(`${YELLOW}warning${RESET} estimated tokens above 80% of the limit`);
    }
  }

  console.log(`${DIM}${rel}/ modules: ${files.join(', ')}${RESET}`);
}

// --- Standalone scripts ------------------------------------------------------
// Copied verbatim: no concatenation, no placeholder substitution. They declare
// their own //@version and are self-contained by design.
const standalone = await readdir(STANDALONE).catch(() => []);
for (const f of standalone.filter((x) => x.endsWith('.pine'))) {
  const src = await readFile(path.join(STANDALONE, f), 'utf8');
  await writeFile(path.join(OUT_DIR, f), src, 'utf8');
  const tokens = estimateTokens(src);
  console.log(`${GREEN}built${RESET} dist/${f}  ${DIM}standalone${RESET}`);
  console.log(`  lines     ${src.split('\n').length}`);
  console.log(`  tokens~   ${tokens} / ${TOKEN_LIMIT} (${((tokens / TOKEN_LIMIT) * 100).toFixed(1)}%)`);
}
