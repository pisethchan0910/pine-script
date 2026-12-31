#!/usr/bin/env node
// =============================================================================
//  run.mjs - run the local engine over exported bars
//
//  Usage:
//    node tools/backtest/run.mjs data/xauusd-5m.csv
//    node tools/backtest/run.mjs data/xauusd-5m.csv --dxy data/dxy-5m.csv
//    node tools/backtest/run.mjs data/xauusd-5m.csv --set dxyMode=smt --set runnerR=2.5
//
//  Accepts TradingView's chart export (ISO timestamps) or plain unix seconds/ms.
//  Column names are matched case-insensitively; extra columns are ignored.
// =============================================================================

import { readFile } from 'node:fs/promises';
import { runStrategy, DEFAULTS } from './engine.mjs';

const GREEN = '\x1b[32m', RED = '\x1b[31m', CYAN = '\x1b[36m', DIM = '\x1b[2m', RESET = '\x1b[0m';

function parseCsv(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (lines.length < 2) throw new Error('csv has no data rows');
  const head = lines[0].split(',').map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ''));

  const col = (...names) => {
    for (const nm of names) {
      const i = head.indexOf(nm);
      if (i !== -1) return i;
    }
    return -1;
  };
  const iT = col('time', 'date', 'datetime', 'timestamp', 'unix');
  const iO = col('open'), iH = col('high'), iL = col('low'), iC = col('close');
  if (iT < 0 || iO < 0 || iH < 0 || iL < 0 || iC < 0) {
    throw new Error(`csv needs time/open/high/low/close columns, saw: ${head.join(', ')}`);
  }
  const iV = col('volume', 'vol');

  const bars = [];
  for (let k = 1; k < lines.length; k++) {
    const f = lines[k].split(',');
    const raw = (f[iT] ?? '').trim().replace(/^"|"$/g, '');
    let t;
    if (/^\d+$/.test(raw)) {
      const num = Number(raw);
      t = num > 1e12 ? num : num * 1000;     // ms vs seconds
    } else {
      t = Date.parse(raw);
    }
    const o = Number(f[iO]), h = Number(f[iH]), l = Number(f[iL]), c = Number(f[iC]);
    if (!Number.isFinite(t) || !Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
    bars.push({ time: t, open: o, high: h, low: l, close: c, volume: iV >= 0 ? Number(f[iV]) || 0 : 0 });
  }
  bars.sort((a, b) => a.time - b.time);
  return bars;
}

// --- Args -------------------------------------------------------------------
const argv = process.argv.slice(2);
const files = argv.filter((a) => !a.startsWith('--') && !/^\w+=/.test(a));
const opts = {};
let dxyPath = null;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--dxy') dxyPath = argv[++i];
  else if (argv[i] === '--set') {
    const [k, v] = (argv[++i] ?? '').split('=');
    if (!(k in DEFAULTS)) {
      console.error(`${RED}unknown option${RESET} ${k}\n  valid: ${Object.keys(DEFAULTS).join(', ')}`);
      process.exit(1);
    }
    opts[k] = v === 'true' ? true : v === 'false' ? false : (Number.isFinite(Number(v)) ? Number(v) : v);
  }
}

if (files.length === 0) {
  console.error('usage: node tools/backtest/run.mjs <bars.csv> [--dxy <dxy.csv>] [--set key=value ...]');
  process.exit(1);
}

const bars = parseCsv(await readFile(files[0], 'utf8'));
const dxy = dxyPath ? parseCsv(await readFile(dxyPath, 'utf8')) : null;

const first = new Date(bars[0].time).toISOString().slice(0, 16).replace('T', ' ');
const last = new Date(bars[bars.length - 1].time).toISOString().slice(0, 16).replace('T', ' ');
const tfMin = bars.length > 1 ? (bars[1].time - bars[0].time) / 60000 : 0;

console.log(`${CYAN}${files[0]}${RESET}`);
console.log(`  bars ${bars.length}  ${tfMin}m  ${first} -> ${last} UTC`);
if (dxy) console.log(`  dxy  ${dxy.length} bars from ${dxyPath}`);
if (Object.keys(opts).length) console.log(`  overrides ${JSON.stringify(opts)}`);
console.log('');

const r = runStrategy(bars, opts, dxy);

const pct = (x) => (x * 100).toFixed(1) + '%';
const money = (x) => (x >= 0 ? '+' : '') + x.toFixed(2);

console.log(`${CYAN}RESULT${RESET}`);
console.log(`  trades        ${r.trades}`);
console.log(`  win rate      ${pct(r.winRate)}  ${DIM}(distorted by partials - judge on PF)${RESET}`);
console.log(`  net profit    ${r.netProfit >= 0 ? GREEN : RED}${money(r.netProfit)}${RESET}`);
console.log(`  profit factor ${r.profitFactor >= 1 ? GREEN : RED}${r.profitFactor.toFixed(3)}${RESET}`);
console.log(`  max drawdown  ${r.maxDrawdown.toFixed(2)}`);
console.log(`  expectancy    ${r.expectancyR >= 0 ? GREEN : RED}${r.expectancyR.toFixed(3)}R${RESET} per trade`);
console.log('');

console.log(`${CYAN}TARGET GEOMETRY${RESET}`);
console.log(`  reached 1R    ${pct(r.mfe.hit1)}`);
console.log(`  reached 2R    ${pct(r.mfe.hit2)}`);
console.log(`  reached 3R    ${pct(r.mfe.hit3)}`);
console.log(`  avg MFE       ${r.mfe.avg.toFixed(2)}R    avg 1R = ${r.mfe.avgStop.toFixed(2)}`);
console.log('');

const LABELS = ['session/week', 'cooldown/cap', 'HTF bias', 'sweep', 'CHoCH', 'FVG live', 'order flow', 'discount/prem', 'HTF zone', 'vol regime', 'DXY'];
console.log(`${CYAN}FUNNEL${RESET}  ${DIM}bars surviving each gate (long / short)${RESET}`);
console.log(`  ${'total'.padEnd(15)} ${String(r.funnel.bars).padStart(7)} ${String(r.funnel.bars).padStart(7)}`);
for (let k = 0; k < LABELS.length; k++) {
  console.log(`  ${('+ ' + LABELS[k]).padEnd(15)} ${String(r.funnel.L[k]).padStart(7)} ${String(r.funnel.S[k]).padStart(7)}`);
}
console.log(`  ${'orders placed'.padEnd(15)} ${String(r.funnel.ordersL).padStart(7)} ${String(r.funnel.ordersS).padStart(7)}`);
console.log('');

console.log(`${CYAN}ATTRIBUTION${RESET}  ${DIM}same trades, split by context${RESET}`);
for (const [k, v] of Object.entries(r.buckets).sort()) {
  const c = v.net > 0 ? GREEN : RED;
  console.log(`  ${k.padEnd(10)} n=${String(v.n).padStart(4)}  win ${pct(v.n ? v.wins / v.n : 0).padStart(6)}  net ${c}${money(v.net).padStart(10)}${RESET}`);
}
console.log('');
console.log(`${DIM}events: ${JSON.stringify(r.debug)}${RESET}`);
console.log(`${DIM}This engine does not reproduce TradingView's numbers. Use it for RELATIVE`);
console.log(`comparisons between variants, and calibrate trade count against a known`);
console.log(`TradingView run before trusting any conclusion.${RESET}`);
