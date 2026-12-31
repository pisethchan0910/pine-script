---
name: run-pinescript
description: Build, lint, verify and ship the ICT XAUUSD Pine Script strategy. Use when asked to run, build, check, lint, compile, or test the strategy, to copy it into TradingView, to add an ICT concept, or to confirm a Pine change is correct.
---

# Run the ICT XAUUSD scalper

Pine Script does not run locally — **TradingView is the only Pine compiler and the only
runtime**. So "running" this project means: assemble the modules, check them against the
v6 traps, then hand the result to a human to paste.

All paths are relative to the project root (`C:\Chan.Piseth\PineScript`).

## Two profiles, two commands

This project targets **two instruments on purpose**:

| Profile | Symbol | Purpose |
|---|---|---|
| `xauusd` | `OANDA:XAUUSD` | **what you trade.** Spread-based cost, 1:20 leverage. No volume on the feed. |
| `paxg` | `BINANCE:PAXGUSDT` | **backtest/research only.** 0.1% taker fee, no leverage, but a real order book with real volume. |

```powershell
npm run copy:xauusd    # build + lint + selftest, then clipboard the traded build
npm run copy:paxg      # ... the research build
npm run copy           # alias for copy:xauusd
npm run copy:ictob     # second strategy (src-ictob/): 15m OB liquidity + 1m entry
```

**Two strategy bundles.** `src/` builds `dist/strategy-<profile>.pine` (the scalper);
`src-ictob/` builds `dist/ictob-<profile>.pine` ("15mn ICT Orderblock Liquidity" +
"1mn ICT Entry", run on a **1m chart**). Bundles are listed in `BUNDLES` in
`tools/build.mjs`; they share profiles and nothing else. `tools/copy.mjs <profile> <bundle>`
picks the file. Do not use `{{...}}` in Pine strings (e.g. `{{ticker}}` in alert
messages): the build treats it as a placeholder and fails.

Individual stages:

```powershell
npm run build                        # every profile -> dist/strategy-<profile>.pine
npm run build -- --profile paxg      # just one
npm run lint                         # v6 trap check on every dist/*.pine
npm run check                        # build + lint + linter selftest, no clipboard
npm run lint:selftest                # prove the linter still fires (asserts 12 findings; exits 0 when healthy)
```

Verified output of `npm run check` on Windows / Node v23.6.0:

```
built dist/strategy-paxg.pine    BINANCE:PAXGUSDT - BACKTEST / RESEARCH ONLY
  cost      strategy.commission.percent = 0.1, slippage 2 ticks
  lines     833
built dist/strategy-xauusd.pine  Gold CFD (OANDA:XAUUSD and similar) - LIVE / TRADING
  cost      strategy.commission.cash_per_contract = 0.15, slippage 3 ticks
  lines     818
  tokens~   3061 / 100000 (3.1%)   rough estimate
linting dist\strategy-paxg.pine (833 lines)    clean - no v6 traps detected
linting dist\strategy-xauusd.pine (818 lines)  clean - no v6 traps detected
selftest passed linter fired 12 expected findings on the trap fixture
```

### Why profiles are a build step and not an input

`strategy()` parameters must be **const** — Pine rejects `input.*()` for
`commission_type`, `commission_value`, `slippage` and `margin_*`. So switching venue is
necessarily a compile-time choice. [tools/build.mjs](../../../tools/build.mjs) substitutes
`{{PLACEHOLDER}}` tokens in [src/00-header.pine](../../../src/00-header.pine) from
[profiles/](../../../profiles/) and emits one file per profile. A leftover placeholder
fails the build, and rule `R14` catches it again at lint time in case `dist/` was
hand-edited.

To add a venue, drop a new JSON in `profiles/` — no code change.

## Do not automate TradingView

The paste is manual **on purpose**, not because it was too hard to script.

TradingView's Help Center states **"All of our features are for manual use only"** and
bans "any kind of automation … via external software, tools, scripts, bots and
extensions", escalating to a **permanent ban** — which takes the account's saved scripts,
layouts, alerts and subscription with it. There are filed reports of users losing
accounts for exactly this. The project owner reviewed this and chose the human-in-the-loop
design deliberately.

**So: do not write a Playwright/Puppeteer/CDP driver for this project, do not call
`pine-facade` endpoints, and do not suggest an unofficial TradingView client library.**
If faster iteration is wanted, improve `tools/lint.mjs` instead — that is where the
leverage is.

## Editing rules

**Edit `src/*.pine`. Never edit `dist/strategy.pine`** — it is generated and overwritten
on every build.

Modules concatenate in **filename order**, so a helper must live in a lower-numbered file
than its first use. Only `src/00-header.pine` may carry the `//@version=6` line; the build
fails if another module declares one.

Three rules the linter enforces, and the reasons they exist:

1. **Every `ta.*` call goes in `src/20-context.pine` at global scope**, assigned to a
   variable. v6 evaluates `and`/`or` lazily, so a `ta.*` call on the right of an `and`
   gets skipped on some bars — and `ta.*` functions carry per-bar internal state, so
   skipping bars silently corrupts the indicator with no error.
2. **No `bool` tri-state.** In v6 a bool can never be `na`. Use `int` (1/-1/0).
3. **`strategy.exit()` takes `stop=`/`limit=` only** — never a throwaway `profit=0`
   alongside them, which in v6 exits instantly.

Full reasoning with sources: [docs/RESEARCH.md](../../../docs/RESEARCH.md).

## Verifying a change actually works

The linter is a **trap checker, not a compiler**. A clean run does not mean the script
compiles. To truly verify, a human must paste once:

1. `npm run copy`
2. In TradingView: open the gold chart → Pine Editor (side panel) → click in, `Ctrl+A`,
   `Ctrl+V` → `Ctrl+S` → **Add to chart**.
3. Read the **Console** panel: red = compile error, orange = warning (non-blocking).
4. Check the chart's **status line for a red `!`** — that is a *runtime* error
   (e.g. array index out of range on bar 4372) and is a separate failure surface from a
   compile error. A script can compile cleanly and still die at runtime.
5. Paste any error text back; it can then be fixed offline and re-linted.

**Current status: one compile attempt has been made.** It failed with CE10156
(`end of line without line continuation`) at the `alertJson` function; that is fixed, and
lint rule `R15` now catches the whole class. **The current build has not yet been
re-pasted**, so treat compilation as still unverified and expect further errors — an
800-line Pine script rarely clears the compiler in one or two passes.

## Too few trades? Read the funnel, don't guess

The on-chart **SIGNAL FUNNEL** table (bottom right, `Show signal funnel table`) counts how
many bars survive each gate cumulatively, long and short. The row where the number
collapses is the filter to interrogate.

```
bars total       150000
+ session/week    37000   <- killzones cost 75% by design
+ HTF bias        18000
+ sweep            1200
+ CHoCH             140   <- if it dies here, sweep and CHoCH rarely co-occur
+ FVG live           60
+ discount/prem      55
orders placed        40
closed trades        12   <- gap vs orders = limits that never filled
```

Rows 10 vs 11 are the **fill rate**: a large gap means limit orders at the FVG midpoint
are expiring unfilled (`Cancel unfilled entry after`) or the FVG is being invalidated
before price returns to it.

Every restrictive gate has an off switch under **Filters** (`Require a liquidity sweep`,
`Require a structure shift`, `Require a fair value gap`, `Require entry in
discount/premium`), plus `Trade only inside killzones` and `Require HTF bias agreement`.
Turn **one** off, re-run, compare — that measures a filter's cost in trades instead of
guessing at it.

**Interpreting small samples:** with fewer than ~30 trades the win rate carries almost no
information. At the default 2R target, breakeven is a 33% win rate, so 3 losses in 4 is
not evidence of a broken edge — it is evidence of an insufficient sample. Fix trade
frequency first, then judge the edge.

## Backtest settings that change the answer

When reading Strategy Tester results, confirm in the **Properties** tab — it can silently
override the `strategy()` declaration once a script is saved to a chart:

- **Bar detalization** (was "Using bar magnifier") must be on. Premium+ only. Without it
  the emulator guesses intrabar path from bar geometry and systematically favours the
  target when stop and target share a bar.
- **Limit order execution** (was "Verify price for limit orders") — the main anti-optimism
  knob for this strategy, which enters on limits.
- **Deep Backtesting** is required for any 1m conclusion. A Premium chart holds ~20,000
  bars ≈ **14 trading days** of 1m gold, which cannot validate a scalper. Deep results
  appear only in the Strategy Report tab, never on the chart.

## Gotchas

- **Pine has no line-continuation character — indent alone decides.** A wrapped
  expression's continuation lines must be indented **more than the line that started the
  statement**. Dedent back to the statement's own level and Pine reads a new statement
  while the previous line's trailing operator is still waiting for an operand:
  `end of line without line continuation (CE10156)`. This bit the first build — a JSON
  string whose closing `'}'` was aligned to the function-body indent. Rules `R15` (error,
  dedent) and `R16` (warn, continuation offset by a multiple of 4, which reads as a block)
  now catch it. **When wrapping gets awkward, split into complete statements with `:=`
  instead of fighting the indent rules** — see `alertJson` in `src/90-entries.pine`.
- **Volume findings do not transfer from `paxg` to `xauusd`.** PAXG has a real order book,
  so delta and `request.footprint()` work there — but that is the order flow of a small
  crypto-native tokenised-gold market, *not* of the gold market that prices XAUUSD. And the
  XAUUSD feed has no volume at all, so a volume filter validated on PAXG **cannot be
  executed** on the chart you trade. Price-action structure (sweeps, FVG, CHoCH) transfers;
  volume does not. `src/70-orderflow.pine` auto-detects this and shows
  `ON but NO VOLUME` in red in the on-chart diagnostics table rather than silently passing.
- **A `paxg` backtest will look terrible, and that is correct.** 0.1% taker fee at
  ~4,076 USD/oz is ~4.08 USD per side — roughly 8.16 USD round turn per ounce, several
  times a scalp target. To ask "does the price-action edge exist" instead, build the
  **`xauusd`** profile and run it on the PAXGUSDT chart: same price action, CFD costs.
- **PAXG trades 24/7; gold does not.** The `Mimic gold trading hours` input (default on)
  clips the series to Sunday 18:05 → Friday 16:59 New York so weekend crypto bars don't
  enter a sample meant to describe XAUUSD. It is a no-op on a real gold feed.
- **`npm run lint` alone lints the last build, not your edits.** It reads `dist/`.
  Always `npm run check` (or a `copy:*` script) after editing `src/`.
- **The linter masks comments and strings before analysis.** That is why prose mentioning
  `varip` or `transp=` doesn't trip its own rules — and why a rule change must be
  re-tested against `tools/fixtures/traps.pine`, which deliberately contains both real
  violations and innocent mentions of them.
- **`na` is both a value and a function.** `bool ok = na(x) or …` is a legitimate nil test;
  `bool ok = na` is the v6 error. Rule `R8` uses a negative lookahead to tell them apart —
  a naive `na\b` regex flags the wrong one (it did, on first run).
- **`tools/copy.mjs` is Windows-only** — it pipes through PowerShell `Set-Clipboard` via
  stdin, which sidesteps every quoting problem a 40 KB file would cause. The Windows
  clipboard normalises LF to CRLF on read-back; that is harmless, the editor re-normalises.
- **Order flow is largely unavailable for gold.** `src/70-orderflow.pine` is off by default
  and its header explains why in detail. Do not enable it and treat the result as order
  flow — spot gold has no real traded volume, only broker tick count.
- **Killzone times are inputs, not constants**, because ICT sources genuinely disagree on
  the Asian window and the NY AM end time. Don't "fix" them to hardcoded values.
- The empty `.github/skills/{core,execution,smc}/SKILL.md` stubs predate this work and are
  inert — Claude Code discovers skills from `.claude/skills/`, not `.github/skills/`.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `no .pine files in dist/` | Lint or copy ran before any build. `npm run check`. |
| `dist/strategy-<x>.pine not found` | Wrong profile name. The error lists the built profiles. |
| `unknown profile "x" - available: …` | `--profile` value has no matching `profiles/*.json`. |
| `profile "x" does not define {{VAR}}` | A placeholder was added to `src/` but not to every profile JSON. Add it to all of them. |
| Lint reports `R14-placeholder` | `dist/` was hand-edited, or a build was skipped. Never edit `dist/`; run `npm run build`. |
| `//@version must live in the first module` | A module other than `00-header.pine` declared `//@version`. Remove it. |
| `conflicting //@version in <file>` | Two modules declare different versions. Keep one, in `00-header.pine`. |
| Lint reports `R2-lazy-ta` | A `ta.*` call reached a conditional. Hoist it to `src/20-context.pine` and reference the variable. |
| Lint reports `R13-brackets` | Unbalanced `(` or `[` across the whole file — usually a half-finished edit in `src/`. |
| `npm run lint:selftest` fails | A rule or the masking pass regressed. It prints exactly which expected finding went missing, plus the full lint output. Fix the rule, not the fixture. |
| TradingView: `end of line without line continuation` (CE10156) | A wrapped expression dedented back to its statement's indent. Run `npm run lint` — `R15` reports the exact line. Prefer splitting into complete `:=` statements. |
| TradingView: `Undeclared identifier "x"` (CE10272) | `R18` catches this offline. Usually a funnel counter or gate added in one module and referenced from another without a `var` declaration. |
| Lint reports `R17-nested-fn` | A function was declared inside an `if`/`for`. Pine requires global scope — move it to column 0. |
| TradingView: "Pine cannot determine the referencing length of series" | Raise `max_bars_back` in `src/00-header.pine`. |
| TradingView: script compiles but draws nothing after a while | Drawing budget exhausted. Objects must be recycled — see the pattern in `src/95-plots.pine`. |
