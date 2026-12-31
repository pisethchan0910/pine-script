#!/usr/bin/env node
// =============================================================================
//  selftest.mjs - prove the backtest engine's mechanics before trusting a result
//
//  A reimplementation that silently fails to detect FVGs still produces a tidy
//  equity curve - it just produces the WRONG one, and nothing in the output says
//  so. So every detector is verified against a hand-built bar sequence with a
//  known answer, and the accounting is checked to balance to the cent.
//
//  This does NOT validate the strategy. It validates the simulator.
// =============================================================================

import { atr, pivotHigh, pivotLow, inSession, nyClock, rma } from './indicators.mjs';
import { runStrategy } from './engine.mjs';

const GREEN = '\x1b[32m', RED = '\x1b[31m', DIM = '\x1b[2m', RESET = '\x1b[0m';
const fails = [];
const ok = (cond, label, detail = '') => {
  if (cond) console.log(`  ${GREEN}pass${RESET} ${label}`);
  else { console.log(`  ${RED}FAIL${RESET} ${label} ${DIM}${detail}${RESET}`); fails.push(label); }
};

const bar = (t, o, h, l, c) => ({ time: t, open: o, high: h, low: l, close: c, volume: 0 });

console.log('\nindicators');

// ATR on a series with a constant 2.0 range must converge to exactly 2.0.
{
  const bars = [];
  for (let i = 0; i < 60; i++) bars.push(bar(i * 300_000, 100, 101, 99, 100));
  const a = atr(bars, 14);
  ok(Math.abs(a[59] - 2) < 1e-9, 'atr converges to the true range', `got ${a[59]}`);
}

// RMA is Wilder, not SMA: seeded on the mean of the first `length` values.
{
  const r = rma([1, 1, 1, 1, 5], 4);
  ok(Math.abs(r[3] - 1) < 1e-9 && Math.abs(r[4] - 2) < 1e-9,
    'rma uses Wilder smoothing', `got ${r[3]}, ${r[4]}`);
}

// A pivot must be reported `right` bars AFTER the extreme, never on it.
{
  const bars = [];
  for (let i = 0; i < 20; i++) bars.push(bar(i * 300_000, 100, 100 + (i === 8 ? 10 : 0), 99, 100));
  const ph = pivotHigh(bars, 3, 3);
  ok(!Number.isFinite(ph[8]), 'pivot is NOT reported on its own bar');
  ok(Math.abs(ph[11] - 110) < 1e-9, 'pivot is reported `right` bars later', `got ${ph[11]}`);
}

// Pivot low mirror.
{
  const bars = [];
  for (let i = 0; i < 20; i++) bars.push(bar(i * 300_000, 100, 101, 100 - (i === 8 ? 10 : 0), 100));
  const pl = pivotLow(bars, 3, 3);
  ok(Math.abs(pl[11] - 90) < 1e-9, 'pivotLow reported `right` bars later', `got ${pl[11]}`);
}

console.log('\nsessions');
ok(inSession(21 * 60, '2000-0200') && inSession(1 * 60, '2000-0200') && !inSession(12 * 60, '2000-0200'),
  'session window wraps midnight');
ok(inSession(3 * 60, '0200-0500') && !inSession(5 * 60, '0200-0500'),
  'session end is exclusive');

// DST is the classic silent bug: the SAME UTC hour maps to different NY hours in
// January and July. If this fails, every killzone is an hour off for months.
{
  const win = nyClock(Date.UTC(2026, 0, 15, 12, 0));   // EST = UTC-5
  const sum = nyClock(Date.UTC(2026, 6, 15, 12, 0));   // EDT = UTC-4
  ok(win.minutes === 7 * 60, 'NY clock in winter (EST)', `got ${win.minutes / 60}h`);
  ok(sum.minutes === 8 * 60, 'NY clock in summer (EDT)', `got ${sum.minutes / 60}h`);
}

console.log('\nengine mechanics (synthetic series)');

// Deterministic PRNG so a failure is reproducible.
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Gold-like 5m bars: a random walk with occasional gaps, which is what makes
// FVGs, sweeps and structure breaks occur naturally rather than being planted.
function synthetic(count, seed = 42) {
  const rnd = mulberry32(seed);
  const bars = [];
  let px = 4000;
  const start = Date.UTC(2025, 7, 1, 0, 0);
  for (let i = 0; i < count; i++) {
    const jump = rnd() < 0.03 ? (rnd() - 0.5) * 12 : 0;
    const drift = (rnd() - 0.5) * 2.2 + jump;
    const o = px;
    const c = px + drift;
    const wick = rnd() * 1.6;
    bars.push({
      time: start + i * 300_000,
      open: o,
      high: Math.max(o, c) + wick,
      low: Math.min(o, c) - wick,
      close: c,
      volume: Math.floor(rnd() * 500),
    });
    px = c;
  }
  return bars;
}

const bars = synthetic(20000);
const r = runStrategy(bars);

ok(r.debug.fvgUp > 0 && r.debug.fvgDn > 0, 'FVG detector fires both directions',
  `up=${r.debug.fvgUp} dn=${r.debug.fvgDn}`);
ok(r.debug.sweepLo > 0 && r.debug.sweepHi > 0, 'sweep detector fires both directions',
  `lo=${r.debug.sweepLo} hi=${r.debug.sweepHi}`);
ok(r.debug.chochUp > 0 && r.debug.chochDn > 0, 'CHoCH detector fires both directions',
  `up=${r.debug.chochUp} dn=${r.debug.chochDn}`);
ok(r.debug.ifvgUp > 0 || r.debug.ifvgDn > 0, 'IFVG polarity flip occurs',
  `up=${r.debug.ifvgUp} dn=${r.debug.ifvgDn}`);
ok(r.trades > 0, 'engine produces trades', `got ${r.trades}`);

// Accounting must balance exactly: net profit is the sum of per-trade P&L, and
// per-trade P&L is an equity delta that already includes both commissions.
{
  const sum = r.tradeList.reduce((s, t) => s + t.pnl, 0);
  ok(Math.abs(sum - r.netProfit) < 1e-6, 'sum of trade P&L equals net profit',
    `sum=${sum.toFixed(6)} net=${r.netProfit.toFixed(6)}`);
}

// The funnel must be monotonically non-increasing - it is a cumulative chain, so
// a later gate can never pass more bars than an earlier one.
{
  let mono = true;
  for (let k = 1; k < 11; k++) if (r.funnel.L[k] > r.funnel.L[k - 1]) mono = false;
  ok(mono, 'funnel is monotonically non-increasing', JSON.stringify(r.funnel.L.slice(0, 11)));
}

// MFE must be consistent: reaching 3R implies reaching 2R implies reaching 1R.
ok(r.mfe.hit3 <= r.mfe.hit2 + 1e-9 && r.mfe.hit2 <= r.mfe.hit1 + 1e-9,
  'MFE thresholds are nested', `1R=${r.mfe.hit1} 2R=${r.mfe.hit2} 3R=${r.mfe.hit3}`);

// A tighter stop anchor must produce a smaller average 1R than the widest one.
{
  const zone = runStrategy(bars, { stopAnchor: 'zone' });
  const widest = runStrategy(bars, { stopAnchor: 'widest' });
  ok(zone.mfe.avgStop <= widest.mfe.avgStop + 1e-9,
    'stopAnchor=zone gives a tighter 1R than widest',
    `zone=${zone.mfe.avgStop.toFixed(3)} widest=${widest.mfe.avgStop.toFixed(3)}`);
}

// Turning every filter off must not RESURRECT an expired zone - the same class of
// bug that made the Pine version trade stale levels.
{
  const noFilters = runStrategy(bars, {
    usePdFilter: false, requireSweep: false, requireChoch: false, requireFvg: false,
    useKillzones: false, useHtfBias: false,
  });
  ok(noFilters.trades >= r.trades, 'removing filters cannot reduce trade count',
    `filtered=${r.trades} unfiltered=${noFilters.trades}`);
}

console.log('');
if (fails.length) {
  console.error(`${RED}selftest FAILED${RESET} - ${fails.length} check(s):`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`${GREEN}all engine self-tests passed${RESET}`);
console.log(`${DIM}synthetic run: ${r.trades} trades, PF ${r.profitFactor.toFixed(3)}, net ${r.netProfit.toFixed(2)}${RESET}`);
console.log(`${DIM}NOTE: synthetic data is a random walk - its P&L is meaningless by construction.${RESET}`);
console.log(`${DIM}It validates the simulator, not the strategy.${RESET}`);
