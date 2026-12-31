#!/usr/bin/env node
// =============================================================================
//  selftest.mjs - prove the linter actually fires.
//
//  A linter that silently stops detecting anything is worse than no linter,
//  because it converts "unchecked" into "reported clean". This runs lint.mjs
//  against tools/fixtures/traps.pine, which contains one real violation per rule
//  PLUS innocent mentions of the same constructs inside comments, and asserts:
//
//    * the lint run FAILS (non-zero exit),
//    * every expected rule id fires,
//    * the comment-masking pass did not produce false positives.
//
//  Exits 0 when the linter is healthy, so it can sit in a normal check chain.
// =============================================================================

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GREEN = '\x1b[32m', RED = '\x1b[31m', DIM = '\x1b[2m', RESET = '\x1b[0m';

const FIXTURE = path.join(ROOT, 'tools', 'fixtures', 'traps.pine');

const res = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'lint.mjs'), FIXTURE], {
  encoding: 'utf8',
});

const out = (res.stdout ?? '') + (res.stderr ?? '');
const problems = [];

if (res.status === 0) {
  problems.push('lint.mjs exited 0 on the trap fixture - it should have failed');
}

// Each rule must fire, and on the line where the violation actually is. The line
// numbers are asserted because a regression in the multi-line call scanner
// previously collapsed every finding onto line 1 while still "detecting" them.
const EXPECT = [
  ['R2-lazy-ta', 14],
  ['R2-lazy-ta', 17],
  ['R3-when', 20],
  ['R4-exit-mix', 23],
  ['R5-lookahead', 26],
  ['R6-repaint', 29],
  ['R6-repaint', 30],
  ['R7-transp', 33],
  ['R8-bool-na', 36],
  ['R9-strategy-decl', 11],
  ['R12-drawings', 11],
  ['R14-placeholder', 43],
  // The real CE10156 TradingView rejected on the first paste: a wrapped
  // expression whose closing line dedents back to the statement's own indent.
  ['R15-continuation', 51],
  // Pine only allows function declarations at global scope.
  ['R17-nested-fn', 55],
  // The real CE10272: a funnel row referencing a counter never declared.
  ['R18-undeclared', 60],
  // The real CE10088: a function writing to a global. Pine forbids it because a
  // function is instantiated per call site, so the write has no one meaning.
  ['R19-global-write', 67],
  // The real RE10052: request.* hands back na, not an empty array, until that
  // context has a bar. The fixture also mentions na(gapList) in a COMMENT on
  // line 71 - if masking regressed that would read as a guard and this would
  // stop firing, so this assertion doubles as a masking check.
  ['R20-na-array', 74],
  // Pine has no hoisting, so a global used above its declaration line is an
  // Undeclared identifier error. R18 cannot see it - the name IS assigned,
  // just too late - which is why this needs its own rule and its own trap.
  ['R21-use-before-decl', 79],
];

for (const [rule, line] of EXPECT) {
  const re = new RegExp(`${rule}\\S*\\s+line ${line}:`);
  if (!re.test(out)) problems.push(`expected ${rule} to fire on line ${line}`);
}

// The fixture's comment header mentions varip / transp= / when= in prose. If the
// masking pass regresses, findings appear on those comment lines (2-9).
// Line 87 is `acc += k` inside a helper, with a global-scope `for k` further
// down the file. R21 briefly read that loop counter as a global declaration and
// flagged every earlier k as a forward reference, so the negative case is
// asserted alongside the positive one.
for (const badLine of [2, 3, 4, 5, 6, 7, 8, 9, 64, 87]) {
  if (new RegExp(`line ${badLine}:`).test(out)) {
    problems.push(`false positive on comment line ${badLine} - comment masking regressed`);
  }
}

if (problems.length > 0) {
  console.error(`${RED}selftest FAILED${RESET}`);
  for (const p of problems) console.error(`  - ${p}`);
  console.error(`\n${DIM}--- lint output ---${RESET}\n${out}`);
  process.exit(1);
}

console.log(`${GREEN}selftest passed${RESET} linter fired ${EXPECT.length} expected findings on the trap fixture`);
console.log(`${DIM}  and produced no false positives on commented mentions${RESET}`);
