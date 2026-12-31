# Research notes

Findings that shaped the code. Each was web-verified and then independently
adversarially reviewed; where the two disagreed the reviewer's correction is what
is recorded here. Items still uncertain are marked **[unverified]** — those are
the ones to check yourself before relying on them.

Gathered 2026-07-31.

---

## 1. TradingView prohibits UI automation

This is the reason this repo stops at the clipboard.

- TradingView's Help Center article *"Why is my account banned due to suspicious
  activity?"* states that use of "any data mining/extraction tools, **any kind of
  automation** and optimization via external software, tools, scripts, bots and
  extensions is not allowed" and, decisively, **"All of our features are for
  manual use only."**
- Terms of Service §3 adds a non-display-usage prohibition: content is "licensed
  for exclusive display-only use" and explicitly prohibits "algorithmic
  decision-making" and "any machine-driven processes that do not involve the
  direct, human-readable display of such data".
- Enforcement escalates: first offence temporary, "continued violations will lead
  to a permanent ban."
- Nothing found carves out an exception for your own account, your own script, or
  personal non-commercial use.
- Real bans exist for exactly this pattern. The maintainer of the most popular
  TradingView backtest-automation extension warns of it in his own README, and a
  filed issue records a user losing **two** accounts before their first backtest
  cycle finished (their load was ~10 concurrent windows, ~1 query/second).
- The trigger appears to be **volume and concurrency**. A few compiles a day looks
  nothing like a parameter sweep. It is still against the rules.

Note the §3 clause also reaches the *live bot* path, not just scraping — it names
"automated order generation" and "algorithmic trading". Worth deciding
deliberately before building an executor.

Sources: `tradingview.com/support/solutions/43000674726`, `tradingview.com/policies/`

## 2. Gold has no real volume, and that constrains "order flow"

The single most consequential finding for this project.

- TradingView's own volume documentation: FOREX.COM forex and CFDs carry **no
  volume at all**; TVC: CFDs have no calculated volume. Where a forex feed does
  report volume (OANDA, Capital.com) it is the broker's **tick count** — how many
  times price updated — not contracts transacted. Gold spot is OTC; there is no
  central tape.
- `request.footprint()` (shipped January 2026) is **Premium/Ultimate only**, allows
  exactly **one unique call per script**, counts against the request budget, and
  **takes no symbol or timeframe argument** — it operates on the chart's own
  dataset. COMEX footprint therefore **can never** be imported onto a gold CFD chart.
- TradingView documents the footprint study as **"repainting by design"**:
  historical rows are reconstructed from escalating intrabar intervals
  (1 tick → 1 second → 1 minute → 60 minutes) as finer history runs out. That is
  worse than returning `na` — it yields a backtest that looks clean and cannot be
  reproduced live.
- Real gold order flow lives on **COMEX:GC1! / MGC1!**, which requires charting the
  futures contract. Real-time CME data is a **separate add-on not bundled with any
  tier**: ~$7/month non-professional, **~$548/month professional** — and TradingView
  generally classifies an individual employed by a bank as a Securities Professional.
- `bid`/`ask` built-ins (Feb 2025) are populated **only on the 1T timeframe** and are
  realtime-only, so nothing built on them is backtestable. Native tick intervals
  additionally require Expert/Ultimate. Put spread guards in the executor, not Pine.

**Consequence:** v1 is deliberately volume-free. [src/70-orderflow.pine](../src/70-orderflow.pine)
provides a tick-count delta *proxy*, off by default, with the caveats in its header.

A crypto-exchange gold token (e.g. `BINANCE:PAXGUSDT`, 1 token = 1 troy oz) is the one
venue class that *does* have a real order book and real volume — but see §8 on fees.

Sources: `tradingview.com/support/solutions/43000726164`, `pine-script-docs/release-notes/`,
`tradingview.com/support/solutions/43000677382`

## 2b. The PAXGUSDT proxy decision

Chosen deliberately: **backtest on `BINANCE:PAXGUSDT`, trade on XAUUSD.** Worth recording
what that does and does not buy, because the asymmetry is easy to forget.

What it buys:

- A **real order book with real traded volume** — the only venue class where delta and
  `request.footprint()` function at all for gold. 1 PAXG = 1 fine troy ounce.
- 24/7 bars, so more samples per calendar week (though see the caveat below).

What it does **not** buy, and this is the important half:

- **The order flow is the wrong market's.** PAXG's book is a small crypto-native
  tokenised-gold market. The participants who actually price gold — bullion banks, COMEX
  futures, central banks, ETF flows — are not in it. Delta on PAXG describes PAXG.
- **Volume signals cannot be executed on XAUUSD**, which has no volume at all. So any
  volume filter validated on PAXG is research output, never a live gate — unless the live
  script also runs on PAXG.
- **Fees invert the conclusion.** At 0.1% taker and ~4,076 USD/oz, round turn is ~8.16 USD
  per ounce. A strategy that is profitable on XAUUSD costs can be deeply negative on PAXG
  costs and vice versa. To isolate the *price-action* question, build the `xauusd` profile
  and run it on the PAXGUSDT chart.
- **PAXG tracks gold at a premium/discount** and is far less liquid, so its wicks — which
  is precisely what sweep detection reads — differ from gold's. Sweep levels and FVG
  boundaries computed on PAXG are not the ones that will exist on XAUUSD.
- **24/7 vs a closed week.** Gold runs Sunday 18:05 → Friday 16:59 ET. Weekend PAXG bars
  have no XAUUSD counterpart and are thin and crypto-driven; leaving them in inflates the
  sample with price action that was never tradeable. Hence the `Mimic gold trading hours`
  input, on by default.

**Net:** PAXG is a defensible *price-action* proxy with a cost-model asterisk, and a poor
*order-flow* proxy for XAUUSD. Structure findings transfer; volume findings do not.

## 3. Plan tiers and limits that actually bite

Consumer ladder is Basic / Essential / Plus / Premium / Ultimate. (Expert is a
*Professional* plan for users registered with financial regulators, not a normal
retail upgrade step.)

| Limit | Value |
|---|---|
| Intraday chart bars | 5,000 Basic / 10,000 Essential+Plus / 20,000 Premium / 25,000 Expert / 40,000 Ultimate |
| Deep Backtesting | **Premium+** only; up to 2,000,000 bars and 1,000,000 trades |
| Bar Magnifier (`use_bar_magnifier`) | **Premium+** only |
| `request.footprint()` | **Premium+** only, 1 unique call |
| Intrabars via `request.security_lower_tf` | 100,000 (Basic–Premium) / 125,000 Expert / 200,000 Ultimate |
| Compiled tokens per script | 100,000 |
| Orders retained | 9,000 standard; 1,000,000 deep |
| Drawings | 500 lines / boxes / labels, 100 polylines, 64 plots |
| Active alerts | 20 Essential / 100 Plus / 400 Premium / 1,000 Ultimate |

Two traps in that table:

- **1m gold on a normal chart is ~14 trading days at Premium** (20,000 bars ÷ ~1,380
  bars/day). Nowhere near enough to validate a scalper. Deep Backtesting is a hard
  prerequisite, not an optimisation. Its results appear **only in the Strategy Report
  tab, not plotted on the chart**.
- Past 9,000 orders v6 **silently trims the oldest** instead of erroring, and
  `strategy.closedtrades.*` then returns `na` for them. Custom in-Pine analytics
  quietly compute on a truncated sample.
- The 2,000,000-bar figure is a **ceiling, not an entitlement** — actual 1m depth is
  whatever the feed supplies. Measure it by reading the first-bar timestamp off the
  Strategy Report.

## 4. Pine v6 breaking changes → the coding rules in this repo

v6 (released Dec 2024) is current as of mid-2026; there is no v7, and all new
features ship to v6 only. Annotation must be exactly `//@version=6`.

The three rules the linter enforces hardest:

1. **`and`/`or` are now lazy.** If the left operand decides the result, the right is
   never evaluated. Any `ta.*` on the right therefore skips bars and silently
   corrupts its own series state. The auto-converter does *not* catch this.
   → hoist every `ta.*` to global scope. Rule `R2-lazy-ta`.
2. **`bool` can no longer be `na`.** The v5 three-state `bool x = na` idiom is gone;
   `na()`, `nz()`, `fixnan()` reject bool arguments. → use `int` (1/-1/0).
   Rule `R8-bool-na`.
3. **`strategy.exit()` now evaluates relative AND absolute parameters.** The v5 idiom
   `strategy.exit(..., profit=0, limit=tp)` now exits **immediately**, because
   `profit=0` means zero ticks. Rule `R4-exit-mix`.

Also changed and worth knowing while writing fresh code:

- `when=` removed from all `strategy.*()` functions → use an `if` block. Rule `R3-when`.
- **Default margin is now 100** (was 0). Unset means backtesting at 1:1 leverage,
  silently truncating oversized orders.
- Const int division is now fractional: `5/2` was `2`, is now `2.5`. Position-size
  math that relied on truncation silently changes.
- `transp=` removed everywhere → `color.new(c, t)`. Rule `R7-transp`.
- `timeframe.period` always carries a multiplier now: `"D"` → `"1D"`.
- `for` loop end boundary is re-evaluated before every iteration.
- `pyramiding` default is documented as **0** in the reference manual while the
  Properties UI shows "1 order". Never rely on it — set it explicitly.

Source: `tradingview.com/pine-script-docs/migration-guides/to-pine-version-6/`

## 4b. Line continuation — confirmed the hard way

**[verified by the compiler]**, not by docs. TradingView rejected the first build with:

```
Syntax error at input "end of line without line continuation" (CE10156)
```

Pine has **no line-continuation character**. A wrapped expression is recognised purely by
**indent**: continuation lines must be indented *more than the line that started the
statement*. The offending code closed a wrapped JSON string like this:

```pine
alertJson(...) =>
    '{"v":1,...' +        <- statement starts at indent 4
      ',"action":"' + ... +   <- continuation at 6, fine
    '}'                   <- back to 4: Pine reads a NEW statement, but the
                          <- previous line's trailing "+" still wants an operand
```

Two consequences worth generalising:

1. Closing a wrapped expression with a bracket or literal *aligned to the opening line* —
   the habit every other language rewards — is exactly what breaks Pine.
2. A continuation offset by a **multiple of four** is ambiguous with a nested block. The
   convention adopted here is 5 spaces at top level, 9 inside a block.

**The robust answer is to not wrap at all.** Sequential complete statements using `:=`
have no indent sensitivity:

```pine
string s = '{"v":1'
s := s + ',"action":"' + action + '"'
s := s + '}'
s
```

Lint rules `R15` (error) and `R16` (warn) encode both points, and the trap fixture carries
the original failing snippet as a regression test.

## 5. Repainting vectors

The one this repo actively guards:

```pine
request.security(sym, tf, expression[1], lookahead = barmerge.lookahead_on)
```

The `[1]` offset **together with** `lookahead_on` is the canonical non-repainting
pattern — it always returns the last *confirmed* HTF value, identically on
historical and realtime bars. `lookahead_on` **without** `[1]` leaks future data on
historical bars and manufactures a spectacular fake edge. Neither, and the value
updates on the still-forming HTF bar so bias flips mid-bar. Rule `R5-lookahead`.

Others that matter here:

- **Pivots inherently look forward.** `ta.pivothigh(l, r)` cannot confirm a pivot
  until `r` bars have elapsed, so the value describes a bar `r` bars ago. Act on the
  **detection bar**; never assume the pivot was actionable when it printed. This
  affects every ICT construct — swings, liquidity pools, structure shifts.
- **The developing bar.** Historical data holds only OHLC, so a mid-bar condition the
  backtest never saw can be true live. Gate on `barstate.isconfirmed`.
- `varip`, `timenow`, `barstate.isnew` are not backtestable at all. Rule `R6-repaint`.
- **Broker emulator intrabar assumption** — documented and deterministic, not random:
  if a bar's open is nearer its high the emulator walks open→high→low→close, otherwise
  open→low→high→close. So when stop and target share a bar, the traversal order is a
  known function of bar geometry. For a long entered on a bar whose open is near the
  high, the emulator reaches the target first and **the result is optimistic**. That
  bucket is what inflates gold scalping backtests, and it can be isolated and
  re-priced rather than haircut blindly.

## 6. Alerts and webhooks (for the eventual executor)

Not built yet, but these constrain the design:

- Use `strategy()`, not `indicator()`: only strategies emit **order fill events**,
  which give exactly one alert per executed order with a per-order payload via
  `alert_message` + the `{{strategy.order.alert_message}}` placeholder.
- Other placeholders exist and are worth sending as an independent, TradingView-
  generated view of state for reconciliation: `{{strategy.market_position}}`,
  `{{strategy.market_position_size}}`, `{{strategy.prev_market_position_size}}`,
  `{{strategy.order.price}}`, `{{strategy.order.id}}`.
- **An alert fires no more than 15 times in 3 minutes or TradingView stops it.**
  Entry + exit is two order-fill events, so ~7 round trips in 3 minutes kills it, and
  it is not documented whether it auto-restarts. This is why
  [src/80-risk.pine](../src/80-risk.pine) has trade-rate governors.
- Webhook transport: POST only, **ports 80/443 only**, no IPv6, **3-second timeout**,
  at-most-once with no documented retry. Source IPs 52.89.214.238, 34.212.75.30,
  54.218.53.128, 52.32.178.7. The executor must ACK in well under 3s (enqueue and
  return) and be **idempotent**.
- Webhooks require a paid plan **and 2FA enabled** on the account.
- **A running alert is a frozen snapshot of the compiled script.** Editing the chart's
  strategy has no effect on the server-side copy — you must delete the alert and
  create a new one after every edit. There is no API to create alerts.
- Alerts **expire after two months** unless "open-ended" is explicitly enabled
  (Premium+).
- Pine strings can be ~40,960 chars but the **alert dialog message field caps at
  4,000** — and that is the field the webhook body comes from.

## 7. Sessions and killzones

- ICT killzones are **New York wall-clock**. Passing `"America/New_York"` explicitly to
  `time()` makes DST correct automatically; hardcoded UTC offsets break twice a year
  and break differently again during the ~3 weeks US and UK DST are desynced.
- Confirmed consistently: **London 02:00–05:00 NY**, **London Close 10:00–12:00 NY**,
  and all three Silver Bullet hours (03–04, 10–11, 14–15 NY).
- **Disputed, so left as inputs:** the Asian killzone window (19:00–22:00 NY per
  innercircletrader.net vs 20:00–00:00 elsewhere) and the **NY AM end time**
  (07:00–09:00 vs 07:00–10:00).
- The **Asian range** is a different, wider object than the Asian killzone —
  practitioners commonly use ~20:00 NY through the London open. Every liquidity level
  derived from it moves when this changes, so it is its own explicit input.
- OANDA's own hours page lists XAU/USD as **Sun–Fri 18:05–16:59 New York**, i.e. a
  weekly open at 18:05 ET and a daily hole of ~66 minutes. The guard window here is
  deliberately wider. **[unverified for your feed]** — confirm from actual bar
  timestamps, since feeds differ.

## 8. Cost model

- Gold CFD: a 0.20–0.40 USD round-turn spread against a 1–3 USD scalp target is
  **10–30% of gross edge** before slippage. Many ICT scalping backtests that look
  profitable are net-negative once honestly costed.
- Crypto-exchange gold token at 0.1% taker fee, gold ~4,076 USD/oz: **~4.08 USD per
  side, ~8.16 USD round turn per ounce** — several times a typical scalp target. Real
  volume, but the fee structure makes scalping arithmetically unprofitable there.
- `slippage` is in **ticks** and applies to market and stop orders only, never limit
  orders. Verify `syminfo.mintick` at runtime — gold feeds differ in decimal places,
  and every stop, slippage and gap-size figure depends on it.
- `backtest_fill_limits_assumption` (UI: now **"Limit order execution"**) requires price
  to trade *through* a limit before filling, so entries aren't filled on an exact wick
  touch. The single most important anti-optimism knob for a limit-entry scalper.

**July 2026 UI renames** worth knowing if you read older guides: "Verify price for limit
orders" → **"Limit order execution"**; "Using bar magnifier" → **"Bar detalization"**;
"Margin for long/short positions" → **"Long/Short leverage"**; and a new numeric
**"Order execution delay"** replaced the fill-immediately checkbox. The Pine parameter
names are unchanged.

**Properties can silently override the `strategy()` declaration** once a script is saved
to a chart. Two people running "the same" script can get different backtests. Check the
Properties tab rather than assuming the source wins.
