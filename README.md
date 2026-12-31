# ICT XAUUSD Scalper

An ICT / Smart Money Concepts scalping strategy for gold, written in **Pine Script v6**,
with a Node toolchain that catches the mistakes Pine can't catch for you.

```
npm run check          # build + lint + linter selftest
npm run copy:xauusd    # the above, then clipboard the build you TRADE
npm run copy:paxg      # ... the build you BACKTEST
```

There are no dependencies. Node 20+ and nothing else.

---

## Two instruments, on purpose

| Profile | Symbol | Cost model | Volume? | Use |
|---|---|---|---|---|
| `xauusd` | `OANDA:XAUUSD` | 0.15 USD/oz per side, 1:20 leverage | **none** | **trade this** |
| `paxg` | `BINANCE:PAXGUSDT` | 0.1% taker, no leverage | **real order book** | research only |

Gold CFDs have no traded volume, so the order-flow half of an ICT strategy is
unstudyable on them. PAX Gold is a token where 1 PAXG = 1 fine troy ounce and it trades
on a real exchange book — the one venue class where delta and `request.footprint()`
actually work for gold.

Three things follow, and they matter:

1. **Volume findings don't transfer.** PAXG's order flow is that of a small crypto-native
   market, not the gold market that prices XAUUSD — and the XAUUSD feed carries no volume
   at all, so a volume filter validated on PAXG *cannot be executed* on the chart you
   trade. Price-action structure transfers; volume does not.
2. **A `paxg` backtest will look terrible, correctly.** 0.1% taker at ~4,076 USD/oz is
   ~4.08 USD per side — ~8.16 USD round turn per ounce, several times a scalp target.
   To ask *"does the price-action edge exist?"*, build the **`xauusd`** profile and run it
   on the PAXGUSDT chart: same price action, CFD costs.
3. **PAXG never closes.** The `Mimic gold trading hours` input (default on) clips to
   Sunday 18:05 → Friday 16:59 New York, so weekend crypto bars don't pollute a sample
   meant to describe XAUUSD. No-op on a real gold feed.

The strategy detects its own venue at runtime (`syminfo.type`, plus a 50-bar volume probe)
and reports it in an on-chart diagnostics table, so a profile/chart mismatch is visible
rather than silent.

---

## Why there is a build step

Pine Script has no `#include`, no local imports, and no filesystem resolution. Its
`library()` mechanism requires **publishing to TradingView's servers**, uses mandatory
integer version pins with no "latest", and forbids `input.*()` calls and non-const
globals inside library functions. None of that suits a single private strategy.

So modularity is a purely local concern: readable modules live in [src/](src/), and
[tools/build.mjs](tools/build.mjs) concatenates them in filename order into
`dist/strategy-<profile>.pine`.

The build also does **placeholder substitution**, because `strategy()` parameters must be
`const` — Pine rejects `input.*()` for `commission_type`, `commission_value`, `slippage`
and `margin_*`. Switching venue therefore *cannot* be a UI toggle; it has to happen at
build time. Profiles live in [profiles/](profiles/) as JSON, and adding a venue needs no
code change. An unresolved placeholder fails the build, and lint rule `R14` catches it
again in case `dist/` was hand-edited.

**Edit `src/*.pine` or `profiles/*.json`. Never edit `dist/`** — it is generated and
overwritten on every build.

## Why there is a linter

There is no local Pine compiler. The only compiler is inside TradingView's editor, so
every syntax slip normally costs a browser round trip.

But syntax errors are the *cheap* failures. [tools/lint.mjs](tools/lint.mjs) targets the
expensive ones: the Pine **v6 semantic traps that compile cleanly, run without complaint,
and silently produce a different strategy than the one you wrote.** The worst offender:

```pine
longOk = close > open and ta.rsi(close, 14) > 50   // WRONG in v6
```

v6 evaluates `and`/`or` **lazily**. When `close > open` is false the `ta.rsi` call never
runs on that bar — and `ta.*` functions carry per-bar internal state, so skipping bars
corrupts the indicator with no error at all. The v5→v6 auto-converter does not catch it.
Every `ta.*` call in this repo is therefore hoisted to global scope in
[src/20-context.pine](src/20-context.pine) and referenced only by variable.

Prove the linter works:

```
npm run lint:selftest    # asserts 11 findings fire on tools/fixtures/traps.pine
```

That fixture holds one real violation per rule **plus innocent mentions of the same
constructs in comments**, so it catches both a dead rule and a regressed
comment-masking pass. It also asserts the reported line numbers, because a bug in the
multi-line call scanner once collapsed every finding onto line 1 while still "detecting"
them.

## Why you paste by hand

TradingView's Help Center states **"All of our features are for manual use only"** and
bans "any kind of automation … via external software, tools, scripts, bots and
extensions". Enforcement escalates to a permanent ban, which would also take your saved
scripts, layouts, alerts and subscription. So this repo deliberately stops at the
clipboard. See [docs/RESEARCH.md](docs/RESEARCH.md).

---

## The v1 strategy

Five concepts, one trigger. Long side (short is the mirror):

1. Inside a **killzone**, away from the daily break.
2. **HTF bias** bullish (15m, non-repainting).
3. **Sellside liquidity swept** — a wick took out a swing low or the Asian low and closed back above.
4. Market structure then **shifted** bullish (CHoCH) within the arming window.
5. That displacement leg left a bullish **fair value gap**.
6. Price is in **discount** (below the dealing-range midpoint).

→ limit buy at the FVG's **consequent encroachment** (midpoint), stop below the sweep,
target at a fixed R multiple.

Held deliberately small. Every extra confluence condition on a 1m gold chart shrinks the
sample faster than it improves the edge, and gold scalping backtests overfit by default.

**Deliberately excluded from v1:** order blocks (contested definitions), breaker and
mitigation blocks, inverse FVG, SMT divergence, OTE fib zones, and true order flow.

| Module | Contents |
|---|---|
| [00-header](src/00-header.pine) | `strategy()` declaration and the cost model |
| [10-inputs](src/10-inputs.pine) | every input, grouped |
| [20-context](src/20-context.pine) | **all** `ta.*` and `request.*` calls, hoisted |
| [30-sessions](src/30-sessions.pine) | killzones, Asian range, daily break guard |
| [40-structure](src/40-structure.pine) | swings, latched BOS/CHoCH, premium/discount |
| [50-liquidity](src/50-liquidity.pine) | sweeps and arming latches |
| [60-fvg](src/60-fvg.pine) | FVG detection, CE, invalidation |
| [70-orderflow](src/70-orderflow.pine) | tick-delta proxy — **off by default**, read the header |
| [80-risk](src/80-risk.pine) | position sizing, trade-rate governors |
| [90-entries](src/90-entries.pine) | entries, exits, webhook payload |
| [95-plots](src/95-plots.pine) | visuals with drawing recycling |

## Second strategy: 15mn ICT OB Liquidity + 1mn ICT Entry

A separate top-down model in [src-ictob/](src-ictob/), built per profile into
`dist/ictob-<profile>.pine`. It shares only the cost model with the scalper.
**Run it on a 1-minute chart**; the 15m logic is fetched with `request.security`.

```
npm run copy:ictob        # build + lint, clipboard dist/ictob-xauusd.pine
npm run copy:ictob:paxg   # ... the research build
```

| Step | Timeframe | What it does |
|---|---|---|
| 1 | 15m | A liquidity **sweep** (wick through a BSL/SSL level, close back) opens an OB candidate: the last opposing candle of the sweep leg. **No sweep, no OB.** Label shows buy vs sell % from tick volume |
| 2 | 15m | The OB becomes valid only on a 15m **close-based BOS** past the last swing within N bars |
| 3 | 15m | **BSL / SSL** lines on unswept 15m swings (EQH/EQL tagged), plus PDH/PDL |
| entry | 1m | Price taps a valid OB → 1m **MSS** → 1m **FVG** → limit at the FVG **50% line** |
| exit | — | Stop beyond the 15m OB (and sweep wick), target the opposite 15m liquidity, skipped below min R:R |

| Module | Responsibility |
|---|---|
| [30-htf15](src-ictob/30-htf15.pine) | 15m sweeps, OB candidates, BOS validation, liquidity pools |
| [40-ltf1m](src-ictob/40-ltf1m.pine) | 1m OB tap → MSS → FVG state machine |
| [50-orders](src-ictob/50-orders.pine) | sizing, limit entry, stop/target, cancel |
| [95-diagnostics](src-ictob/95-diagnostics.pine) | signal funnel table + alerts |

The buy/sell % is a split of **tick volume** on OANDA:XAUUSD (broker tick counts, not
traded contracts). It is not order flow. On a feed with no volume the label reads `vol n/a`.

## Status

Built and verified offline: both profiles build, lint clean, and reach the clipboard;
the linter self-test asserts 12 findings on the trap fixture. All on Windows, Node v23.6.0.

**Compilation: one attempt so far, and it found a real bug.** TradingView rejected the
first paste with `end of line without line continuation` (CE10156) — a wrapped JSON
expression in `alertJson` whose closing `'}'` dedented back to the function-body indent,
which Pine reads as a new statement while the previous line's trailing `+` is still
waiting for an operand. Fixed by splitting into complete `:=` statements, and lint rules
`R15`/`R16` now catch the class. **The fixed build has not been re-pasted yet**, so treat
compilation as still unverified — the linter is a trap checker, not a compiler, and says
so on every run.

Also not built yet: the Node CSV backtester, and the webhook executor (`execution` in the
original scaffold). See [docs/RESEARCH.md §6](docs/RESEARCH.md) for the alert constraints
that will shape the latter — particularly that **a running alert is a frozen snapshot of
the compiled script** and must be recreated after every edit.
