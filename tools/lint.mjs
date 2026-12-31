#!/usr/bin/env node
// =============================================================================
//  lint.mjs - offline Pine Script v6 trap checker
//
//  WHY THIS EXISTS: there is no local Pine compiler. The only compiler is inside
//  TradingView's editor, so every syntax slip normally costs a browser round
//  trip. But syntax errors are the CHEAP failures. This targets the expensive
//  ones - the v6 semantic traps that compile cleanly, run without complaint, and
//  silently produce a different strategy than the one you wrote.
//
//  Every rule traces to a documented v5->v6 behaviour change or a documented
//  platform limit. This is NOT a parser and does not validate syntax; a clean
//  run does not mean the script compiles.
//
//  Comments and string literals are masked before analysis, so prose that merely
//  MENTIONS a banned construct does not trip its own rule.
//
//  Usage:
//    node tools/lint.mjs                 # every dist/*.pine
//    node tools/lint.mjs path/to/x.pine  # one file
//
//  Zero dependencies.
// =============================================================================

import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const RED = '\x1b[31m', GREEN = '\x1b[32m', YELLOW = '\x1b[33m', DIM = '\x1b[2m', RESET = '\x1b[0m';

/**
 * Neutralise comments and string literals, preserving line count and column
 * positions so reported line numbers stay accurate.
 *
 * Comments become spaces. String literals keep their QUOTE characters and have
 * their contents replaced with 'x'. Keeping the quotes matters: a line ending in
 * a string must still look like it ends in a VALUE. Blanking the quotes too
 * turned `g_struct = "Market structure"` into `g_struct =`, which R15 then read
 * as an unfinished statement - 30 false positives on the first run.
 */
function maskCommentsAndStrings(code) {
  const out = [];
  let inS = false, inD = false;
  for (let i = 0; i < code.length; i++) {
    const c = code[i], n = code[i + 1];
    if (!inS && !inD && c === '/' && n === '/') {
      while (i < code.length && code[i] !== '\n') { out.push(' '); i++; }
      out.push('\n');
      continue;
    }
    if (!inD && c === "'") { inS = !inS; out.push("'"); continue; }
    if (!inS && c === '"') { inD = !inD; out.push('"'); continue; }
    if (c === '\n') { out.push('\n'); continue; }
    out.push(inS || inD ? 'x' : c);
  }
  return out.join('');
}

/**
 * Locate every call to `fnName`, returning its start offset and full argument
 * text with nested parentheses balanced. Needed because Pine calls routinely wrap
 * across many lines - naively joining continuations would collapse the file and
 * report every finding on line 1 (which it did, before this existed).
 */
function findCalls(src, fnName) {
  const out = [];
  const re = new RegExp(`\\b${fnName.replace(/\./g, '\\.')}\\s*\\(`, 'g');
  let m;
  while ((m = re.exec(src)) !== null) {
    const start = m.index + m[0].length;
    let i = start, depth = 1;
    while (i < src.length) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')') { depth--; if (depth === 0) break; }
      i++;
    }
    out.push({ index: m.index, args: src.slice(start, i) });
    re.lastIndex = Math.max(i, start);
  }
  return out;
}

/** 1-indexed line number containing a character offset. */
function lineOf(src, index) {
  let line = 1;
  for (let i = 0; i < index && i < src.length; i++) if (src[i] === '\n') line++;
  return line;
}

function lintSource(code) {
  const findings = [];
  const report = (sev, rule, line, msg, why) => findings.push({ sev, rule, line, msg, why });

  const masked = maskCommentsAndStrings(code);
  const lines = code.split('\n');
  const mLines = masked.split('\n');

  // --- R1: exactly one //@version, on line 1, and it must be 6 ---------------
  {
    const hits = [];
    lines.forEach((l, i) => { if (/^\s*\/\/@version\s*=/.test(l)) hits.push(i + 1); });
    if (hits.length === 0) {
      report('error', 'R1-version', 1, 'no //@version annotation', 'Pine requires //@version=6 as the first line.');
    } else if (hits.length > 1) {
      report('error', 'R1-version', hits[1], `${hits.length} //@version lines (${hits.join(', ')})`, 'Only the first line may declare the version.');
    } else if (hits[0] !== 1) {
      report('error', 'R1-version', hits[0], '//@version is not on line 1', 'It must be the very first line, before any comment.');
    } else if (!/^\s*\/\/@version\s*=\s*6\s*$/.test(lines[0])) {
      report('error', 'R1-version', 1, `expected //@version=6, got "${lines[0].trim()}"`, 'v6 is the current GA version; v5 receives no new features.');
    }
  }

  // --- R2: ta.* must not appear inside a lazily-evaluated expression ---------
  mLines.forEach((l, i) => {
    if (!/\bta\.\w+\s*\(/.test(l)) return;
    const isCond = /^\s*(if|else if|while)\b/.test(l);
    const hasLogic = /\b(and|or)\b/.test(l);
    const hasTernary = /\?/.test(l);
    if (isCond || hasLogic || hasTernary) {
      report(
        'error', 'R2-lazy-ta', i + 1,
        `ta.* call inside a conditional/logical expression: ${l.trim().slice(0, 90)}`,
        'v6 evaluates and/or lazily and skips the right operand. ta.* functions carry per-bar state, so skipped bars corrupt them silently. Hoist the call to global scope and reference the variable.'
      );
    }
  });

  // --- R3: `when=` was removed from all strategy.* functions in v6 -----------
  mLines.forEach((l, i) => {
    if (/\bstrategy\.\w+\s*\([^)]*\bwhen\s*=/.test(l)) {
      report('error', 'R3-when', i + 1, 'strategy.*() called with when=', 'The when parameter was removed in v6. Wrap the call in an if block instead.');
    }
  });

  // --- R4: strategy.exit() with profit=/loss= next to limit=/stop= ----------
  for (const call of findCalls(masked, 'strategy.exit')) {
    const hasAbs = /\b(limit|stop)\s*=/.test(call.args);
    const relMatch = call.args.match(/\b(profit|loss)\s*=\s*([^,)]+)/);
    if (hasAbs && relMatch) {
      const val = relMatch[2].trim();
      const sev = /^0+(\.0+)?$/.test(val) ? 'error' : 'warn';
      report(
        sev, 'R4-exit-mix', lineOf(masked, call.index),
        `strategy.exit() mixes ${relMatch[1]}=${val} with an absolute limit=/stop=`,
        'v6 evaluates relative AND absolute exit parameters. profit=0 or loss=0 means zero ticks and exits instantly.'
      );
    }
  }

  // --- R5: lookahead_on without a [1] offset leaks future data ---------------
  for (const call of findCalls(masked, 'request.security')) {
    if (!/lookahead\s*=\s*barmerge\.lookahead_on/.test(call.args)) continue;
    if (!/\[\s*1\s*\]/.test(call.args)) {
      report(
        'error', 'R5-lookahead', lineOf(masked, call.index),
        'request.security(..., lookahead_on) with no [1] offset on the expression',
        'lookahead_on without [1] returns FUTURE higher-timeframe values on historical bars. It manufactures a fake edge that vanishes live. Use expression[1] together with lookahead_on.'
      );
    }
  }

  // --- R6: constructs that cannot be backtested -----------------------------
  const NON_BACKTESTABLE = [
    ['varip', 'varip values persist across realtime ticks and cannot be reproduced on historical bars.'],
    ['timenow', 'timenow cannot behave consistently between historical and realtime bars, so any script using it repaints.'],
    ['barstate.isnew', 'barstate.isnew fires at bar CLOSE historically but at bar OPEN in realtime. Use barstate.isconfirmed.'],
  ];
  mLines.forEach((l, i) => {
    for (const [tok, why] of NON_BACKTESTABLE) {
      if (new RegExp(`\\b${tok.replace('.', '\\.')}\\b`).test(l)) {
        report('warn', 'R6-repaint', i + 1, `uses ${tok}`, why);
      }
    }
  });

  // --- R7: v6 removed transp= everywhere ------------------------------------
  mLines.forEach((l, i) => {
    if (/\btransp\s*=/.test(l)) {
      report('error', 'R7-transp', i + 1, 'transp= was removed in v6', 'Use color.new(col, transparency) instead.');
    }
  });

  // --- R8: bool can no longer be na in v6 -----------------------------------
  // The negative lookahead matters: `bool ok = na(x) or ...` is the na() FUNCTION
  // (a legitimate nil test) and must not be confused with assigning the na VALUE.
  mLines.forEach((l, i) => {
    if (/\bbool\s+\w+\s*=\s*na\s*(?![(\w])/.test(l)) {
      report('error', 'R8-bool-na', i + 1, 'bool initialised to na', 'In v6 bool is strictly two-state and can never be na. Use an int (1/-1/0) for tri-state.');
    }
  });

  // --- R9 / R12 need the strategy() declaration -----------------------------
  // A script declares itself with EITHER strategy() or indicator(), and the
  // drawing-budget parameters are valid on both. Reading only strategy() meant a
  // standalone indicator that correctly declared max_boxes_count was reported as
  // if it had not - a false positive that would teach people to ignore the rule.
  const strategyDecl = findCalls(masked, 'strategy')[0] ?? null;
  const indicatorDecl = findCalls(masked, 'indicator')[0] ?? null;
  const decl = strategyDecl ?? indicatorDecl;
  const isStrategy = strategyDecl !== null;
  const declText = decl ? decl.args : '';
  const declLine = decl ? lineOf(masked, decl.index) : 1;

  {
    const required = [
      ['margin_long', 'v6 changed the default margin from 0 to 100. Unset means backtesting at 1:1 leverage, silently truncating oversized orders.'],
      ['margin_short', 'Same as margin_long.'],
      ['pyramiding', 'The reference manual documents the default as 0 while the Properties UI shows "1 order". Never rely on it - set it.'],
      ['max_bars_back', 'ICT logic reads history conditionally off var levels, which otherwise throws "Pine cannot determine the referencing length of series".'],
    ];
    if (declText && isStrategy) {
      for (const [p, why] of required) {
        if (!new RegExp(`\\b${p}\\s*=`).test(declText)) {
          report('warn', 'R9-strategy-decl', declLine, `strategy() does not set ${p}`, why);
        }
      }
    } else if (!/\bindicator\s*\(/.test(masked)) {
      report('warn', 'R9-strategy-decl', 1, 'no strategy() or indicator() declaration found', 'A script must declare one.');
    }
  }

  // --- R10: tabs break Pine's whitespace-significant blocks -----------------
  lines.forEach((l, i) => {
    if (/^ *\t/.test(l)) {
      report('error', 'R10-tabs', i + 1, 'leading tab character', 'Pine blocks are whitespace-significant. Mixing tabs and spaces produces confusing "end of line without line continuation" errors. Use spaces only.');
    }
  });

  // --- R11: input.* must be global (never inside an indented block) ---------
  mLines.forEach((l, i) => {
    if (/^\s+/.test(l) && /\binput\.\w+\s*\(/.test(l)) {
      const prev = (mLines[i - 1] ?? '').trimEnd();
      const isContinuation = prev.endsWith(',') || prev.endsWith('(') || prev.endsWith('+');
      if (!isContinuation) {
        report('warn', 'R11-input-scope', i + 1, 'input.*() call appears inside an indented block', 'Inputs must be evaluated once at global scope. Conditional inputs behave unpredictably.');
      }
    }
  });

  // --- R12: drawing-object budget ------------------------------------------
  {
    const check = (used, param, deleter) => {
      if (!used) return;
      if (!new RegExp(`\\b${param}\\s*=`).test(declText)) {
        report('warn', 'R12-drawings', declLine, `creates drawings but ${isStrategy ? 'strategy' : 'indicator'}() does not set ${param}`, 'Defaults to 50, hard ceiling 500. On a 1m chart an ICT script exhausts this within a session and then silently stops drawing.');
      }
      if (!new RegExp(`\\b${deleter}\\s*\\(`).test(masked)) {
        report('warn', 'R12-drawings', declLine, `creates drawings but never calls ${deleter}()`, 'Drawing objects must be recycled, not accumulated.');
      }
    };
    check(/\bbox\.new\s*\(/.test(masked), 'max_boxes_count', 'box.delete');
    check(/\bline\.new\s*\(/.test(masked), 'max_lines_count', 'line.delete');
    // Labels are the exception to the recycling rule. Once max_labels_count is
    // reached Pine drops the oldest automatically, so a rolling label.new is
    // self-limiting in a way box.new is not - demanding label.delete() here was
    // a false positive, and a rule that cries wolf is a rule people switch off.
    if (/\blabel\.new\s*\(/.test(masked) && !/\bmax_labels_count\s*=/.test(declText)) {
      report('warn', 'R12-drawings', declLine, 'creates labels but does not set max_labels_count',
        'Defaults to 50, and Pine recycles the oldest beyond the cap - so this is a sizing choice rather than a leak, but 50 is usually too few to be useful.');
    }
  }

  // --- R13: balanced brackets over the whole file ---------------------------
  {
    const counts = { paren: 0, square: 0 };
    for (const ch of masked) {
      if (ch === '(') counts.paren++;
      else if (ch === ')') counts.paren--;
      else if (ch === '[') counts.square++;
      else if (ch === ']') counts.square--;
    }
    if (counts.paren !== 0) report('error', 'R13-brackets', lines.length, `unbalanced parentheses (net ${counts.paren})`, 'Count of ( does not match ).');
    if (counts.square !== 0) report('error', 'R13-brackets', lines.length, `unbalanced square brackets (net ${counts.square})`, 'Count of [ does not match ].');
  }

  // --- R15: continuation line dedented back to the statement's own indent ---
  // Pine has no line-continuation character. A wrapped expression is recognised
  // purely by INDENT: continuation lines must be indented MORE than the line that
  // started the statement. Dedent back to the statement's own level and Pine reads
  // a brand new statement while the previous line's trailing operator is still
  // waiting for an operand -> "end of line without line continuation" (CE10156).
  //
  // This is easy to write by accident when closing a wrapped expression with a
  // bracket or a final string literal aligned to the opening line.
  {
    const code = [];
    mLines.forEach((l, i) => {
      if (l.trim() === '') return;
      code.push({ line: i + 1, indent: l.match(/^ */)[0].length, text: l.trimEnd() });
    });

    // Trailing tokens that leave an expression unfinished. `=>` is excluded: it
    // opens a BLOCK, where a deeper indent is expected and correct.
    const NEEDS_CONT = /(?:[+\-*/%,?:=<>([]|\b(?:and|or|not)\b)$/;

    let stmtIndent = code.length ? code[0].indent : 0;
    for (let i = 1; i < code.length; i++) {
      const prev = code[i - 1];
      const cur = code[i];
      const prevContinues = !/=>$/.test(prev.text) && NEEDS_CONT.test(prev.text);
      if (prevContinues) {
        if (cur.indent <= stmtIndent) {
          report(
            'error', 'R15-continuation', cur.line,
            `line dedented to indent ${cur.indent} while the statement starting at indent ${stmtIndent} (line ${prev.line}) is unfinished`,
            'Pine detects wrapped expressions by indent alone. A continuation must be indented MORE than the line that started the statement, otherwise you get "end of line without line continuation" (CE10156). Either indent this line further, or split the expression into complete statements.'
          );
        } else if ((cur.indent - stmtIndent) % 4 === 0) {
          // R16: Pine distinguishes a CONTINUATION from a nested BLOCK by indent
          // width. A continuation offset by a multiple of four reads as a block
          // opener and can be misparsed. Warn rather than error - this is a
          // style-adjacent constraint and the exact tolerance is less
          // well-documented than the dedent rule above.
          report(
            'warn', 'R16-cont-indent', cur.line,
            `continuation indented ${cur.indent - stmtIndent} spaces past the statement (a multiple of 4)`,
            'Pine tells a wrapped line apart from a nested block by indent width, so a continuation offset by a multiple of four can be misread as a block. Use an odd offset - the convention in this repo is 5 for top-level and 9 inside a block.'
          );
        }
        // statement continues - stmtIndent unchanged
      } else {
        stmtIndent = cur.indent;
      }
    }
  }

  // --- R18: identifier used but never declared ------------------------------
  // Catches "Undeclared identifier X" (CE10272) offline. Pine's most common
  // authoring error: add a funnel row referencing a counter you forgot to
  // declare, and it compiles nowhere but fails only in TradingView.
  //
  // Deliberately conservative - an unknown BARE identifier is only reported when
  // it is assigned nowhere in the file and is not a known built-in. Namespaced
  // names (color.red, ta.sma, syminfo.tickerid) are skipped entirely, which is
  // what keeps the built-in allowlist small enough to be trustworthy.
  {
    const BUILTIN = new Set([
      // series and bar state
      'open', 'high', 'low', 'close', 'volume', 'time', 'time_close', 'time_tradingday',
      'hl2', 'hlc3', 'ohlc4', 'hlcc4', 'bar_index', 'last_bar_index', 'last_bar_time',
      'na', 'timenow', 'tr', 'bid', 'ask',
      // date/time functions (also namespace roots, hence listed)
      'dayofmonth', 'dayofweek', 'month', 'year', 'hour', 'minute', 'second',
      'weekofyear', 'timestamp',
      // core functions
      'nz', 'fixnan', 'max_bars_back', 'alert', 'alertcondition',
      // declaration + plotting
      'indicator', 'strategy', 'library', 'plot', 'plotshape', 'plotchar', 'plotarrow',
      'plotcandle', 'plotbar', 'bgcolor', 'barcolor', 'fill', 'hline',
      // types (also namespace roots)
      'float', 'int', 'bool', 'string', 'color', 'line', 'label', 'box', 'table',
      'array', 'matrix', 'map', 'polyline', 'linefill', 'input', 'void', 'chart',
      // keywords
      'if', 'else', 'for', 'to', 'by', 'while', 'switch', 'and', 'or', 'not',
      'var', 'varip', 'true', 'false', 'in', 'continue', 'break',
      'import', 'export', 'type', 'enum', 'method', 'series', 'simple', 'const',
    ]);

    // maskCommentsAndStrings fills string CONTENTS with 'x' so that R15 still
    // sees a line ending in a value. For identifier scanning that is wrong - the
    // filler reads as an identifier - so blank the quoted spans entirely here.
    const noStr = masked.replace(/'[^'\n]*'|"[^"\n]*"/g, (s) => ' '.repeat(s.length));

    const TYPE_WORDS = 'float|int|bool|string|color|line|linefill|box|label|table|polyline|array<[^>]*>|matrix<[^>]*>|map<[^>]*>';
    const declared = new Set();

    // Typed declarations: `var float x =`, `int n =`, `array<box> b =`
    for (const m of noStr.matchAll(new RegExp(`\\b(?:var|varip)?\\s*(?:${TYPE_WORDS})\\s+(\\w+)\\s*(?::=|=)`, 'g'))) {
      declared.add(m[1]);
    }
    // Bare assignment or re-assignment at the start of a logical line
    for (const m of noStr.matchAll(/(?:^|\n)[ ]*(\w+)[ ]*(?::=|\+=|-=|\*=|\/=|%=|=)(?!=)/g)) {
      declared.add(m[1]);
    }
    // Function declarations, plus their parameter names
    for (const m of noStr.matchAll(/(?:^|\n)(\w+)\s*\(([^)]*)\)\s*=>/g)) {
      declared.add(m[1]);
      for (const raw of m[2].split(',')) {
        const name = raw.replace(/=.*$/, '').trim().split(/\s+/).pop();
        if (name) declared.add(name);
      }
    }
    // Tuple destructuring: `[a, b, c] = request.security(...)`
    for (const m of noStr.matchAll(/\[([^\]\n]+)\]\s*=[^=]/g)) {
      for (const n of m[1].split(',')) {
        const name = n.trim();
        if (/^\w+$/.test(name)) declared.add(name);
      }
    }
    // Loop variables
    for (const m of noStr.matchAll(/\bfor\s+(\w+)\s*(?:=|\bin\b)/g)) declared.add(m[1]);

    // User-defined types (Pine v6). A UDT declares three kinds of name and none
    // of them look like an assignment:
    //   1. the type name itself
    //   2. every FIELD name in the indented block under it
    //   3. any variable declared with that type, e.g. `Zone z = array.get(...)`
    // Without this a perfectly valid type body reads as a wall of undeclared
    // identifiers - which is exactly what it did on first run.
    const userTypes = new Set();
    {
      const tl = noStr.split('\n');
      let inType = false;
      for (const line of tl) {
        const head = line.match(/^type\s+(\w+)/);
        if (head) { userTypes.add(head[1]); declared.add(head[1]); inType = true; continue; }
        if (inType) {
          if (/^\s+\S/.test(line)) {
            const field = line.trim().match(/^\S+\s+(\w+)/);
            if (field) declared.add(field[1]);
            continue;
          }
          if (line.trim() !== '') inType = false;
        }
      }
      for (const t of userTypes) {
        const re = new RegExp('\\b' + t + '\\s+(\\w+)\\s*(?::=|=)', 'g');
        for (const m of noStr.matchAll(re)) declared.add(m[1]);
      }
    }

    // Uses. Strip assignment / named-argument left-hand sides first, since those
    // are targets rather than reads - otherwise every `style =` named argument
    // reads as an unknown identifier.
    const useSrc = noStr.replace(/\b\w+\s*=(?!=)/g, (s) => ' '.repeat(s.length));
    const firstSeen = new Map();
    // The `(?!\w)` after the capture is load-bearing. Without it the greedy \w*
    // BACKTRACKS when the trailing `(?!\s*\.)` fails, so `strategy.commission`
    // matched the truncated `strateg` (next char `y` is not a dot) and reported a
    // phantom undeclared identifier. Anchoring the end forces all-or-nothing.
    // The # in the lookbehind matters: a Pine colour literal such as #f2364660
    // is not an identifier, but its tail parses as one the moment the hash is
    // ignored - so every hex colour beginning with a letter read as undeclared.
    for (const m of useSrc.matchAll(/(?<![.\w#])([A-Za-z_]\w*)(?!\w)(?!\s*\.)/g)) {
      const name = m[1];
      if (BUILTIN.has(name) || declared.has(name)) continue;
      if (!firstSeen.has(name)) firstSeen.set(name, lineOf(useSrc, m.index));
    }
    for (const [name, line] of firstSeen) {
      report(
        'error', 'R18-undeclared', line,
        `identifier "${name}" is used but never assigned anywhere in the file`,
        'TradingView will reject this with Undeclared identifier (CE10272). Usually a typo, or a variable added in one module and referenced from another without being declared.'
      );
    }
  }

  // --- R17: function declared inside an indented block ----------------------
  // Pine requires function declarations at global scope. Nesting one inside an
  // `if` (e.g. declaring a table-rendering helper next to its call site inside
  // `if barstate.islast`) is rejected by the compiler.
  mLines.forEach((l, i) => {
    if (!/^\s+/.test(l)) return;
    // A declaration looks like `name(args) =>` at the end of the line.
    if (/^\s+\w+\s*\([^)]*\)\s*=>\s*$/.test(l)) {
      report(
        'error', 'R17-nested-fn', i + 1,
        `function declaration inside an indented block: ${l.trim().slice(0, 70)}`,
        'Pine only allows function declarations at global scope. Move it to column 0, outside any if/for block.'
      );
    }
  });

  // --- R19: a function assigning to a global variable ------------------------
  // "Cannot modify global variable X in function" (CE10088). Pine instantiates a
  // function separately per call site, each with its own local series, so a write
  // to a global from inside one has no single well-defined meaning and is simply
  // forbidden. The fix always has the same shape: RETURN the value and assign it
  // at global scope.
  //
  // Field writes (z.top := x) and array mutation (array.push(g, x)) are NOT this.
  // They change an object the global POINTS AT rather than rebinding the global
  // itself, and Pine allows both. Only a bare `name :=` is reported.
  {
    const globals = new Set();
    mLines.forEach((l) => {
      if (/^\s/.test(l)) return; // global scope only
      const m = l.match(/^(?:var(?:ip)?\s+)?(?:[A-Za-z_][\w.<>]*\s+)?([A-Za-z_]\w*)\s*:?=(?!=)/);
      if (m) globals.add(m[1]);
    });

    const flagGlobalWrite = (fnName, varName, line) => report(
      'error', 'R19-global-write', line,
      `function "${fnName}" assigns to the global "${varName}"`,
      'TradingView rejects this with Cannot modify global variable (CE10088). Return the value from the function and assign it at global scope instead.'
    );

    for (let i = 0; i < mLines.length; i++) {
      const head = mLines[i].match(/^(?:method\s+)?([A-Za-z_]\w*)\s*\(([^)]*)\)\s*=>(.*)$/);
      if (!head) continue;
      const [, fnName, params, trailing] = head;
      // Parameters shadow globals of the same name.
      const locals = new Set(
        params.split(',')
          .map((x) => (x.trim().match(/([A-Za-z_]\w*)\s*(?:=|$)/) ?? [])[1])
          .filter(Boolean)
      );
      // A one-line function body sits after the arrow, not on following lines.
      if (trailing.trim() !== '') {
        const a = trailing.match(/^\s*([A-Za-z_]\w*)\s*:=/);
        if (a && globals.has(a[1]) && !locals.has(a[1])) flagGlobalWrite(fnName, a[1], i + 1);
        continue;
      }
      for (let j = i + 1; j < mLines.length; j++) {
        const l = mLines[j];
        if (l.trim() === '') continue; // blank lines do not end a body
        if (!/^\s/.test(l)) break;     // a dedent to column 0 does
        // A declaration inside the body shadows a global of the same name, so it
        // has to be tracked or every local reassignment reads as a global write.
        const d = l.match(/^\s+(?:var(?:ip)?\s+)?(?:[A-Za-z_][\w.<>]*\s+)?([A-Za-z_]\w*)\s*=(?!=)/);
        if (d) locals.add(d[1]);
        const a = l.match(/^\s+([A-Za-z_]\w*)\s*:=/);
        if (a && globals.has(a[1]) && !locals.has(a[1])) flagGlobalWrite(fnName, a[1], j + 1);
      }
    }
  }

  // --- R20: array method called on a possibly-na collection ------------------
  // RE10052 "cannot call array methods when id of array is na". request.security
  // and request.security_lower_tf return NA - not an empty array - until the
  // requested context has produced a bar, so an unguarded array.size() on bar 0
  // is a runtime error that compiles perfectly and only shows on the chart.
  //
  // Two sources are treated as risky: a parameter declared array<T> (the caller
  // may hand it anything) and a variable assigned directly from a request.* call.
  // The guard is only looked for FILE-WIDE, not per scope - deliberately loose,
  // because a stricter reading would flag the second of two functions that share
  // a parameter name. The point is to catch a MISSING guard, not to audit it.
  {
    const risky = new Map(); // name -> line where it became risky

    mLines.forEach((l, i) => {
      const fn = l.match(/^(?:method\s+)?[A-Za-z_]\w*\s*\(([^)]*)\)\s*=>/);
      if (fn) {
        for (const p of fn[1].split(',')) {
          const m = p.trim().match(/^array\s*<[^>]*>\s+([A-Za-z_]\w*)/);
          if (m && !risky.has(m[1])) risky.set(m[1], i + 1);
        }
      }
      const asg = l.match(/^\s*(?:var(?:ip)?\s+)?array\s*<[^>]*>\s+([A-Za-z_]\w*)\s*=\s*request\./);
      if (asg && !risky.has(asg[1])) risky.set(asg[1], i + 1);
    });

    if (risky.size > 0) {
      const guarded = new Set();
      for (const name of risky.keys()) {
        if (new RegExp(`\\bna\\s*\\(\\s*${name}\\s*\\)`).test(masked)) guarded.add(name);
      }
      const seen = new Set();
      mLines.forEach((l, i) => {
        const re = /\barray\.\w+\s*\(\s*([A-Za-z_]\w*)/g;
        let m;
        while ((m = re.exec(l)) !== null) {
          const name = m[1];
          if (!risky.has(name) || guarded.has(name) || seen.has(name)) continue;
          seen.add(name);
          report(
            'warn', 'R20-na-array', i + 1,
            `array method called on "${name}", which may be na and is never na-checked`,
            'A collection from request.security/request.security_lower_tf is na until that context has a bar, and an array<T> parameter is whatever the caller passes. Guard with `not na(' + name + ') and array.size(' + name + ') > 0` or TradingView fails at runtime with RE10052.'
          );
        }
      });
    }
  }

  // --- R21: global used before it is declared --------------------------------
  // Pine resolves identifiers in SOURCE ORDER at global scope. There is no
  // hoisting and no late binding: a name used above the line that declares it is
  // an "Undeclared identifier" error, even though the name plainly exists in the
  // file - which is exactly what makes it hard to spot by eye, and what makes
  // R18 (used but never assigned ANYWHERE) blind to it.
  //
  // Only column-0 declarations count as declaration points, because anything
  // indented may be a function local that legitimately shadows nothing.
  {
    const declLine = new Map();
    const note = (name, line) => {
      if (name && !declLine.has(name)) declLine.set(name, line);
    };

    mLines.forEach((l, i) => {
      if (/^\s/.test(l) || l.trim() === '') return;
      const ln = i + 1;
      let m;
      if ((m = l.match(/^(?:method\s+)?([A-Za-z_]\w*)\s*\([^)]*\)\s*=>/))) { note(m[1], ln); return; }
      if ((m = l.match(/^type\s+([A-Za-z_]\w*)/))) { note(m[1], ln); return; }
      // A control-flow keyword is not a type name. Without this, a global-scope
      // `for k = 0 to n` registers "k" as a global declared on that line, and
      // every k inside an EARLIER function's loop then reads as a forward
      // reference - 200 lines of false positives from one loop counter.
      if (/^(?:for|while|if|else|switch|import|export|break|continue)\b/.test(l)) return;
      if ((m = l.match(/^\[([^\]]+)\]\s*=(?!=)/))) {
        for (const p of m[1].split(',')) note(p.trim().split(/\s+/).pop(), ln);
        return;
      }
      if ((m = l.match(/^(?:var(?:ip)?\s+)?(?:const\s+)?(?:[A-Za-z_][\w.<>]*\s+)?([A-Za-z_]\w*)\s*:?=(?!=)/))) note(m[1], ln);
    });

    if (declLine.size > 0) {
      const seen = new Set();
      mLines.forEach((l, i) => {
        const ln = i + 1;
        const re = /(?<![.\w#])([A-Za-z_]\w*)/g;
        let m;
        while ((m = re.exec(l)) !== null) {
          const name = m[1];
          const d = declLine.get(name);
          if (d === undefined || d <= ln || seen.has(name)) continue;
          seen.add(name);
          report(
            'error', 'R21-use-before-decl', ln,
            `"${name}" is used here but not declared until line ${d}`,
            'Pine has no hoisting - globals resolve in source order, so this is an Undeclared identifier error at compile time. Move the declaration above its first use.'
          );
        }
      });
    }
  }

  // --- R14: unresolved build-time placeholders ------------------------------
  // A leftover {{VAR}} would reach TradingView as a syntax error. build.mjs also
  // checks this, but linting dist independently catches a hand-edited dist file.
  lines.forEach((l, i) => {
    const m = l.match(/\{\{[^}]*\}\}/);
    if (m) {
      report('error', 'R14-placeholder', i + 1, `unresolved build placeholder ${m[0]}`, 'profiles/*.json does not define this variable, or dist was edited by hand. Run npm run build.');
    }
  });

  return findings;
}

// --- Resolve targets --------------------------------------------------------
let targets = process.argv.slice(2).filter((a) => !a.startsWith('-'));
if (targets.length === 0) {
  const dist = await readdir(DIST).catch(() => null);
  if (!dist) {
    console.error(`${RED}lint error${RESET} no dist/ directory - run \`npm run build\` first`);
    process.exit(1);
  }
  targets = dist.filter((f) => f.endsWith('.pine')).sort().map((f) => path.join(DIST, f));
  if (targets.length === 0) {
    console.error(`${RED}lint error${RESET} no .pine files in dist/ - run \`npm run build\` first`);
    process.exit(1);
  }
}

let totalErrors = 0, totalWarns = 0;

for (const target of targets) {
  const raw = await readFile(target, 'utf8').catch(() => null);
  if (raw === null) {
    console.error(`${RED}lint error${RESET} cannot read ${target}`);
    process.exit(1);
  }
  const code = raw.replace(/\r\n/g, '\n');
  const findings = lintSource(code);
  const errors = findings.filter((f) => f.sev === 'error');
  const warns = findings.filter((f) => f.sev === 'warn');
  totalErrors += errors.length;
  totalWarns += warns.length;

  const rel = path.relative(ROOT, target);
  console.log(`${DIM}linting ${rel} (${code.split('\n').length} lines)${RESET}`);

  for (const f of findings.sort((a, b) => a.line - b.line)) {
    const tag = f.sev === 'error' ? `${RED}error${RESET}` : `${YELLOW}warn ${RESET}`;
    console.log(`${tag} ${DIM}${f.rule}${RESET} line ${f.line}: ${f.msg}`);
    console.log(`      ${DIM}${f.why}${RESET}`);
  }

  if (findings.length === 0) console.log(`${GREEN}clean${RESET} - no v6 traps detected`);
  console.log('');
}

if (totalErrors + totalWarns > 0) {
  console.log(`${totalErrors} error(s), ${totalWarns} warning(s) across ${targets.length} file(s)`);
}
console.log(`${DIM}note: this is a trap checker, not a compiler. A clean run does not guarantee the script compiles.${RESET}`);

process.exit(totalErrors > 0 ? 1 : 0);
