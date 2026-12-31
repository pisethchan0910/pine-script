// =============================================================================
//  engine.mjs - local reimplementation of the ICT XAUUSD strategy
// =============================================================================
//  WHAT THIS IS FOR, AND WHAT IT IS NOT
//
//  It exists to answer RELATIVE questions quickly and across several date
//  windows: does DXY smt help, which runner R is best, does the trail earn its
//  keep. Those are the questions the manual paste loop answers one at a time.
//
//  It will NOT reproduce TradingView's Strategy Tester numbers, and any claim
//  built on its absolute P&L is wrong. Known divergences:
//    * no Bar Magnifier - intrabar path is the emulator's OHLC heuristic only
//    * HTF series are aggregated from the chart bars, not fetched from TV
//    * TradingView's own feed differs bar-to-bar from any CSV export
//  Treat the sign and the ordering of results as signal; treat the magnitudes
//  as indicative.
//
//  Fidelity choices that DO matter and are implemented deliberately:
//    * signal at bar close, order active from the NEXT bar (Pine's default)
//    * limit fills require price to trade THROUGH by limitAssumptionTicks,
//      matching backtest_fill_limits_assumption - without this, entries fill on
//      an exact wick touch and every result is optimistic
//    * stop fills take adverse slippage; limit fills take none
//    * when stop and target both sit inside one bar, the traversal order is the
//      emulator's documented rule: from the open toward whichever extreme is
//      nearer, then to the other. This is the single biggest source of
//      optimistic bias in a 5m scalper and is NOT resolved favourably here.
// =============================================================================

import { atr, ema, sma, pivotHigh, pivotLow, highest, lowest, nyClock, inSession } from './indicators.mjs';
import { makeZoneModel, ZONE_DEFAULTS } from './zonemodel.mjs';

export const DEFAULTS = {
  // structure
  swingLen: 5, requireDisp: false, dispBodyAtr: 0.5,
  // htf bias
  useHtfBias: true, htfMinutes: 15, htfEmaLen: 50,
  // sessions (New York)
  useKillzones: true, useLondonKz: true, londonKz: '0200-0500',
  useNyAmKz: true, nyAmKz: '0700-1000', asiaRange: '2000-0200',
  avoidBreak: true, breakWindow: '1655-1815', mimicGoldHours: true,
  // liquidity
  sweepLookback: 12,
  // fvg
  fvgMinTicks: 10, fvgTtlBars: 20, requireContig: true,
  useIfvg: true, ifvgTtlBars: 30,
  // risk
  riskPct: 0.5, rr: 3.0, stopAnchor: 'zone', stopBufAtr: 0.25,
  direction: 'both', orderTtlBars: 20, entryLevel: 'mid',
  maxTradesDay: 6, cooldownBars: 5,
  // exits
  usePartial: false, partialPct: 50, partialR: 1.0, moveBeAfter: true,
  runnerR: 2.0, trailMode: 'off', trailAtr: 1.5, maxBarsInTrade: 0,
  // filters
  usePdFilter: true, requireSweep: true, requireChoch: true, requireFvg: true,
  volRegime: 'both', dxyMode: 'off', dxyEmaLen: 50, smtLen: 20,
  // costs / venue
  tick: 0.01, commissionPerSide: 0.15, slippageTicks: 3,
  limitAssumptionTicks: 1, initialCapital: 10000,
  // Skip setups whose stop would be tighter than this. Guards the degenerate
  // entryLevel=distal geometry where entry and stop anchor coincide.
  minStopAtr: 0.3,
  // Entry model: 'ict' = sweep + CHoCH + FVG + discount with a resting limit;
  // 'zones' = price tests a fresh HTF zone and the oscillators say it holds.
  entryModel: 'ict',
  ...ZONE_DEFAULTS,
};

/**
 * Aggregate chart bars into higher-timeframe buckets and return, per chart bar,
 * the last CONFIRMED HTF close and EMA. Confirmed is the point: using the
 * forming HTF bar is the classic MTF repaint, so each chart bar sees only
 * buckets that have already closed.
 */
function htfConfirmed(bars, htfMinutes, emaLen) {
  const bucketMs = htfMinutes * 60_000;
  const closes = [];
  const bucketIds = [];
  let currentId = null;
  for (const b of bars) {
    const id = Math.floor(b.time / bucketMs);
    if (id !== currentId) { bucketIds.push(id); closes.push(b.close); currentId = id; }
    else closes[closes.length - 1] = b.close;
  }
  const htfEma = ema(closes, emaLen);
  const idIndex = new Map(bucketIds.map((id, i) => [id, i]));

  const outClose = new Array(bars.length).fill(NaN);
  const outEma = new Array(bars.length).fill(NaN);
  for (let i = 0; i < bars.length; i++) {
    const id = Math.floor(bars[i].time / bucketMs);
    const k = idIndex.get(id);
    if (k === undefined || k < 1) continue;
    outClose[i] = closes[k - 1];   // [1] offset = last confirmed bucket
    outEma[i] = htfEma[k - 1];
  }
  return { close: outClose, ema: outEma };
}

export function runStrategy(bars, userOpts = {}, dxyBars = null) {
  const o = { ...DEFAULTS, ...userOpts };
  const n = bars.length;
  if (n < 300) throw new Error(`need at least 300 bars, got ${n}`);

  // --- Precomputed series (Pine's 20-context) --------------------------------
  const atr14 = atr(bars, 14);
  const atrAvg = sma(atr14, 100);
  const pHi = pivotHigh(bars, o.swingLen, o.swingLen);
  const pLo = pivotLow(bars, o.swingLen, o.swingLen);
  const htf = htfConfirmed(bars, o.htfMinutes, o.htfEmaLen);

  const highs = bars.map((b) => b.high);
  const lows = bars.map((b) => b.low);
  const goldHH = highest(highs, o.smtLen);
  const goldLL = lowest(lows, o.smtLen);

  // DXY is optional. Without it the smt/trend modes cannot be evaluated, so the
  // gate is forced open rather than silently blocking every trade.
  let dxyC = null, dxyEmaS = null, dxyHH = null, dxyLL = null;
  const haveDxy = Array.isArray(dxyBars) && dxyBars.length > 0;
  if (haveDxy) {
    const byTime = new Map(dxyBars.map((b) => [b.time, b]));
    const cl = bars.map((b) => byTime.get(b.time)?.close ?? NaN);
    const hi = bars.map((b) => byTime.get(b.time)?.high ?? NaN);
    const lo = bars.map((b) => byTime.get(b.time)?.low ?? NaN);
    dxyC = cl;
    dxyEmaS = ema(cl, o.dxyEmaLen);
    dxyHH = highest(hi, o.smtLen);
    dxyLL = lowest(lo, o.smtLen);
  }

  const useZones = o.entryModel === 'zones';
  const zoneModel = useZones ? makeZoneModel(bars, o, atr14) : null;

  const tfMs = n > 1 ? bars[1].time - bars[0].time : 300_000;

  // --- State ----------------------------------------------------------------
  let lastSwingHi = NaN, lastSwingLo = NaN;
  let hiBroken = true, loBroken = true, trend = 0;
  let barsSinceSweepLo = 1e6, barsSinceSweepHi = 1e6;
  let sweepLoPrice = NaN, sweepHiPrice = NaN;
  let sweepLoWasAsia = false, sweepHiWasAsia = false;
  let barsSinceChochUp = 1e6, barsSinceChochDn = 1e6;

  let fvgU = null, fvgD = null, ifvgU = null, ifvgD = null; // {top,bot,ce,bar}
  let dlLo = NaN, dlHi = NaN, dsHi = NaN, dsLo = NaN;
  let asiaHi = NaN, asiaLo = NaN, asiaHiF = NaN, asiaLoF = NaN;
  let prevInAsia = false;

  let equity = o.initialCapital;
  let tradesToday = 0, lastDay = null, lastTradeBar = -1e6;

  let pending = null;   // { side, limit, stop, risk, placedBar, ctx }
  let pos = null;       // { side, qty, entry, stop, tp1, tp2, partialDone, bar, mfeR, risk, ctx, eq0 }

  const trades = [];
  // Event counters. Not decoration - they are how the engine's mechanics get
  // verified against hand-built bar sequences, so a silent detector regression
  // shows up as a zero here instead of as a mysteriously flat equity curve.
  const debug = { fvgUp: 0, fvgDn: 0, ifvgUp: 0, ifvgDn: 0, sweepLo: 0, sweepHi: 0, chochUp: 0, chochDn: 0, fills: 0, partials: 0 };
  const funnel = { bars: 0, L: new Array(12).fill(0), S: new Array(12).fill(0), ordersL: 0, ordersS: 0 };
  const mfe = { count: 0, hit1: 0, hit2: 0, hit3: 0, sum: 0, stopSum: 0 };
  const buckets = {};
  const bump = (k, pnl) => {
    buckets[k] ??= { n: 0, wins: 0, net: 0 };
    buckets[k].n++; buckets[k].net += pnl; if (pnl > 0) buckets[k].wins++;
  };

  const closePosition = (exitPrice, qty, reasonTag) => {
    const dir = pos.side === 'long' ? 1 : -1;
    const gross = (exitPrice - pos.entry) * dir * qty;
    const comm = o.commissionPerSide * qty;
    equity += gross - comm;
    pos.qty -= qty;
    pos.commPaid += comm;
    pos.realised += gross;
    if (pos.qty <= 1e-9) {
      const pnl = equity - pos.eq0;
      trades.push({
        side: pos.side, entry: pos.entry, exit: exitPrice, pnl,
        mfeR: pos.mfeR, bars: pos.lastBar - pos.bar, reason: reasonTag, ctx: pos.ctx,
      });
      mfe.count++; mfe.sum += pos.mfeR; mfe.stopSum += pos.risk;
      if (pos.mfeR >= 1) mfe.hit1++;
      if (pos.mfeR >= 2) mfe.hit2++;
      if (pos.mfeR >= 3) mfe.hit3++;
      bump(pos.side, pnl);
      bump(pos.ctx.session, pnl);
      bump(pos.ctx.zone, pnl);
      bump(pos.ctx.sweep, pnl);
      bump(pos.ctx.vol, pnl);
      pos = null;
    }
  };

  for (let i = 1; i < n; i++) {
    const b = bars[i];
    const { dow, minutes } = nyClock(b.time);
    funnel.bars++;

    // --- Sessions ----------------------------------------------------------
    const inLdn = inSession(minutes, o.londonKz);
    const inNy = inSession(minutes, o.nyAmKz);
    const inAsia = inSession(minutes, o.asiaRange);
    const inBrk = inSession(minutes, o.breakWindow);
    const goldClosed = dow === 6 || (dow === 5 && minutes >= 17 * 60) || (dow === 0 && minutes < 18 * 60 + 5);

    const kzOk = !o.useKillzones || (o.useLondonKz && inLdn) || (o.useNyAmKz && inNy);
    const breakOk = !o.avoidBreak || !inBrk;
    const weekOk = !o.mimicGoldHours || !goldClosed;

    // Asian range
    if (inAsia && !prevInAsia) { asiaHi = b.high; asiaLo = b.low; }
    else if (inAsia) { asiaHi = Math.max(asiaHi, b.high); asiaLo = Math.min(asiaLo, b.low); }
    if (!inAsia && prevInAsia) { asiaHiF = asiaHi; asiaLoF = asiaLo; }
    prevInAsia = inAsia;

    // Daily counter, rolled on the NY date
    const dayKey = Math.floor((b.time - 18 * 3600_000) / 86_400_000);
    if (dayKey !== lastDay) { tradesToday = 0; lastDay = dayKey; }

    const a = atr14[i];
    const hiVol = Number.isFinite(atrAvg[i]) && a > atrAvg[i];

    // --- Structure (mirrors 40-structure ordering exactly) -----------------
    const bosUp = !hiBroken && Number.isFinite(lastSwingHi) && b.close > lastSwingHi;
    const bosDn = !loBroken && Number.isFinite(lastSwingLo) && b.close < lastSwingLo;
    const bodyOk = !o.requireDisp || Math.abs(b.close - b.open) >= a * o.dispBodyAtr;
    const chochUp = bosUp && trend === -1 && bodyOk;
    const chochDn = bosDn && trend === 1 && bodyOk;
    if (chochUp) debug.chochUp++;
    if (chochDn) debug.chochDn++;
    if (bosUp) { hiBroken = true; trend = 1; }
    if (bosDn) { loBroken = true; trend = -1; }
    if (Number.isFinite(pHi[i])) { lastSwingHi = pHi[i]; hiBroken = false; }
    if (Number.isFinite(pLo[i])) { lastSwingLo = pLo[i]; loBroken = false; }

    // --- Sweeps -------------------------------------------------------------
    const swLo = Number.isFinite(lastSwingLo) && b.low < lastSwingLo && b.close > lastSwingLo;
    const swHi = Number.isFinite(lastSwingHi) && b.high > lastSwingHi && b.close < lastSwingHi;
    const swALo = Number.isFinite(asiaLoF) && b.low < asiaLoF && b.close > asiaLoF;
    const swAHi = Number.isFinite(asiaHiF) && b.high > asiaHiF && b.close < asiaHiF;
    const sweptLow = swLo || swALo, sweptHigh = swHi || swAHi;
    barsSinceSweepLo = sweptLow ? 0 : barsSinceSweepLo + 1;
    barsSinceSweepHi = sweptHigh ? 0 : barsSinceSweepHi + 1;
    if (sweptLow) { debug.sweepLo++; sweepLoPrice = b.low; sweepLoWasAsia = swALo; }
    if (sweptHigh) { debug.sweepHi++; sweepHiPrice = b.high; sweepHiWasAsia = swAHi; }

    barsSinceChochUp = chochUp ? 0 : barsSinceChochUp + 1;
    barsSinceChochDn = chochDn ? 0 : barsSinceChochDn + 1;

    // --- Dealing range -----------------------------------------------------
    if (chochUp) { dlLo = Number.isFinite(sweepLoPrice) ? sweepLoPrice : b.low; dlHi = b.high; }
    else if (Number.isFinite(dlHi)) dlHi = Math.max(dlHi, b.high);
    if (chochDn) { dsHi = Number.isFinite(sweepHiPrice) ? sweepHiPrice : b.high; dsLo = b.low; }
    else if (Number.isFinite(dsLo)) dsLo = Math.min(dsLo, b.low);
    const dlEq = Number.isFinite(dlHi) && Number.isFinite(dlLo) ? (dlHi + dlLo) / 2 : NaN;
    const dsEq = Number.isFinite(dsHi) && Number.isFinite(dsLo) ? (dsHi + dsLo) / 2 : NaN;

    // --- FVG / IFVG --------------------------------------------------------
    if (i >= 2) {
      const contig = (b.time - bars[i - 2].time) <= tfMs * 2.5;
      const contigOk = !o.requireContig || contig;
      const gapUp = b.low - bars[i - 2].high;
      const gapDn = bars[i - 2].low - b.high;
      if (gapUp > 0 && bars[i - 1].close > bars[i - 1].open && gapUp >= o.fvgMinTicks * o.tick && contigOk) {
        fvgU = { top: b.low, bot: bars[i - 2].high, ce: (b.low + bars[i - 2].high) / 2, bar: i }; debug.fvgUp++;
      }
      if (gapDn > 0 && bars[i - 1].close < bars[i - 1].open && gapDn >= o.fvgMinTicks * o.tick && contigOk) {
        fvgD = { top: bars[i - 2].low, bot: b.high, ce: (bars[i - 2].low + b.high) / 2, bar: i }; debug.fvgDn++;
      }
    }
    // Violation flips polarity; expiry simply discards. Keeping these branches
    // separate is what makes IFVG exist at all.
    if (fvgU) {
      if (b.close < fvgU.bot) { ifvgD = { ...fvgU, bar: i }; fvgU = null; debug.ifvgDn++; }
      else if (i - fvgU.bar > o.fvgTtlBars) fvgU = null;
    }
    if (fvgD) {
      if (b.close > fvgD.top) { ifvgU = { ...fvgD, bar: i }; fvgD = null; debug.ifvgUp++; }
      else if (i - fvgD.bar > o.fvgTtlBars) fvgD = null;
    }
    if (ifvgU && (b.close < ifvgU.bot || i - ifvgU.bar > o.ifvgTtlBars)) ifvgU = null;
    if (ifvgD && (b.close > ifvgD.top || i - ifvgD.bar > o.ifvgTtlBars)) ifvgD = null;

    // --- Manage an open position (before new signals) -----------------------
    if (pos) {
      pos.lastBar = i;
      const dir = pos.side === 'long' ? 1 : -1;
      const fav = pos.side === 'long' ? b.high - pos.entry : pos.entry - b.low;
      pos.mfeR = Math.max(pos.mfeR, fav / pos.risk);

      // Emulator traversal: from the open toward the NEARER extreme first.
      const nearHighFirst = Math.abs(b.open - b.high) < Math.abs(b.open - b.low);
      const order = nearHighFirst ? ['high', 'low'] : ['low', 'high'];

      for (const leg of order) {
        if (!pos) break;
        const hitStop = pos.side === 'long' ? (leg === 'low' && b.low <= pos.stop) : (leg === 'high' && b.high >= pos.stop);
        const hitTp1 = !pos.partialDone && o.usePartial && pos.tp1 != null &&
          (pos.side === 'long' ? (leg === 'high' && b.high >= pos.tp1) : (leg === 'low' && b.low <= pos.tp1));
        const hitTp2 = pos.tp2 != null &&
          (pos.side === 'long' ? (leg === 'high' && b.high >= pos.tp2) : (leg === 'low' && b.low <= pos.tp2));

        if (hitStop) {
          closePosition(pos.stop - dir * o.slippageTicks * o.tick, pos.qty, 'stop');
          break;
        }
        if (hitTp1) {
          const part = pos.qty * (o.partialPct / 100);
          debug.partials++;
          closePosition(pos.tp1, part, 'partial');
          if (pos) {
            pos.partialDone = true;
            if (o.moveBeAfter) pos.stop = pos.entry;
          }
        }
        if (pos && hitTp2) { closePosition(pos.tp2, pos.qty, 'target'); break; }
      }

      // Trail, after the partial only, ratcheting one way
      if (pos && o.trailMode !== 'off' && (pos.partialDone || !o.usePartial)) {
        if (pos.side === 'long') {
          const cand = o.trailMode === 'atr' ? b.high - a * o.trailAtr : lastSwingLo;
          if (Number.isFinite(cand)) pos.stop = Math.max(pos.stop, cand);
          pos.tp2 = null;
        } else {
          const cand = o.trailMode === 'atr' ? b.low + a * o.trailAtr : lastSwingHi;
          if (Number.isFinite(cand)) pos.stop = Math.min(pos.stop, cand);
          pos.tp2 = null;
        }
      }
      if (pos && o.maxBarsInTrade > 0 && i - pos.bar >= o.maxBarsInTrade) {
        closePosition(b.close, pos.qty, 'time');
      }
    }

    // --- Fill a resting order ----------------------------------------------
    if (pending && !pos && i > pending.placedBar) {
      const thru = o.limitAssumptionTicks * o.tick;
      // A market order fills at the NEXT bar open, which is Pine's behaviour and
      // is why the signal bar close is only a sizing reference, never the fill.
      const filled = pending.market
        ? true
        : pending.side === 'long' ? b.low <= pending.limit - thru : b.high >= pending.limit + thru;
      if (filled) {
        if (pending.market) pending.limit = b.open;
        const risk = Math.abs(pending.limit - pending.stop);
        const qty = (equity * (o.riskPct / 100)) / risk;
        pos = {
          side: pending.side, qty, entry: pending.limit, stop: pending.stop, risk,
          tp1: o.usePartial ? pending.limit + (pending.side === 'long' ? 1 : -1) * risk * o.partialR : null,
          tp2: pending.limit + (pending.side === 'long' ? 1 : -1) * risk * (o.usePartial ? o.runnerR : o.rr),
          partialDone: false, bar: i, lastBar: i, mfeR: 0, ctx: pending.ctx,
          eq0: equity, commPaid: 0, realised: 0,
        };
        equity -= o.commissionPerSide * qty;   // entry side commission
        debug.fills++;
        tradesToday++;
        lastTradeBar = i;
        pending = null;
      } else if (i - pending.placedBar > o.orderTtlBars) {
        pending = null;
      }
    }

    // --- Signal evaluation --------------------------------------------------
    const zU = fvgU || (o.useIfvg ? ifvgU : null);
    const zD = fvgD || (o.useIfvg ? ifvgD : null);
    const useIU = o.useIfvg && ifvgU && (!fvgU || ifvgU.bar > fvgU.bar);
    const useID = o.useIfvg && ifvgD && (!fvgD || ifvgD.bar > fvgD.bar);
    const zoneU = useIU ? ifvgU : fvgU;
    const zoneD = useID ? ifvgD : fvgD;

    const entL = zoneU ? (o.entryLevel === 'proximal' ? zoneU.top : o.entryLevel === 'distal' ? zoneU.bot : zoneU.ce) : NaN;
    const entS = zoneD ? (o.entryLevel === 'proximal' ? zoneD.bot : o.entryLevel === 'distal' ? zoneD.top : zoneD.ce) : NaN;

    const htfBias = Number.isFinite(htf.close[i]) && Number.isFinite(htf.ema[i])
      ? (htf.close[i] > htf.ema[i] ? 1 : htf.close[i] < htf.ema[i] ? -1 : 0) : 0;

    let dxyL = true, dxyS = true;
    if (haveDxy && o.dxyMode !== 'off') {
      if (o.dxyMode === 'trend') {
        const bias = Number.isFinite(dxyC[i]) && Number.isFinite(dxyEmaS[i])
          ? (dxyC[i] > dxyEmaS[i] ? 1 : dxyC[i] < dxyEmaS[i] ? -1 : 0) : 0;
        dxyL = bias <= 0; dxyS = bias >= 0;
      } else {
        const k = i - o.smtLen;
        const gLL = k >= 0 && goldLL[i] < goldLL[k];
        const gHH = k >= 0 && goldHH[i] > goldHH[k];
        const dHH = k >= 0 && dxyHH[i] > dxyHH[k];
        const dLL = k >= 0 && dxyLL[i] < dxyLL[k];
        dxyL = gLL && !dHH; dxyS = gHH && !dLL;
      }
    }

    const volOk = o.volRegime === 'both' || (o.volRegime === 'high only' && hiVol) || (o.volRegime === 'low only' && !hiVol);
    const cooldownOk = i - lastTradeBar >= o.cooldownBars;
    const dailyOk = tradesToday < o.maxTradesDay;

    const gate = (isLong) => {
      const g = [];
      g[0] = kzOk && breakOk && weekOk;
      g[1] = g[0] && cooldownOk && dailyOk;
      g[2] = g[1] && (!o.useHtfBias || htfBias === (isLong ? 1 : -1));
      g[3] = g[2] && (!o.requireSweep || (isLong ? barsSinceSweepLo : barsSinceSweepHi) <= o.sweepLookback);
      g[4] = g[3] && (!o.requireChoch || (isLong ? barsSinceChochUp : barsSinceChochDn) <= o.sweepLookback);
      g[5] = g[4] && (!o.requireFvg || (isLong ? !!zU : !!zD));
      g[6] = g[5];
      const ent = isLong ? entL : entS;
      const eq = isLong ? dlEq : dsEq;
      const pdOk = !o.usePdFilter || (Number.isFinite(eq) && Number.isFinite(ent) && (isLong ? ent <= eq : ent >= eq));
      g[7] = g[6] && pdOk;
      g[8] = g[7];
      g[9] = g[8] && volOk;
      g[10] = g[9] && (isLong ? dxyL : dxyS);
      return g;
    };

    const gl = gate(true), gs = gate(false);
    for (let k = 0; k < 11; k++) { if (gl[k]) funnel.L[k]++; if (gs[k]) funnel.S[k]++; }

    const dirL = o.direction !== 'short only', dirS = o.direction !== 'long only';
    const usableL = !!zoneU && Number.isFinite(entL);
    const usableS = !!zoneD && Number.isFinite(entS);

    // The zone model shares sessions, throttle and direction but NOT the ICT
    // gates - inheriting those would make it the same strategy in a new coat,
    // with nothing to compare.
    const zs = zoneModel ? zoneModel.step(i) : null;
    const baseOk = kzOk && breakOk && weekOk && cooldownOk && dailyOk;

    const wantLong = useZones
      ? (!pos && !pending && baseOk && dirL && zs.long)
      : (!pos && !pending && gl[10] && dirL && usableL);
    const wantShort = useZones
      ? (!pos && !pending && baseOk && dirS && zs.short)
      : (!pos && !pending && gs[10] && dirS && usableS);

    const ctxOf = (isLong) => ({
      session: inLdn ? 'LDN' : inNy ? 'NY' : 'other',
      zone: (isLong ? useIU : useID) ? 'IFVG' : 'FVG',
      sweep: (isLong ? sweepLoWasAsia : sweepHiWasAsia) ? 'asian' : 'swing',
      vol: hiVol ? 'hiVol' : 'loVol',
    });

    if (wantLong) {
      const anchor = useZones ? zs.bullBot
        : o.stopAnchor === 'zone' ? zoneU.bot
        : o.stopAnchor === 'sweep' ? (Number.isFinite(sweepLoPrice) ? sweepLoPrice : zoneU.bot)
        : Math.min(Number.isFinite(sweepLoPrice) ? sweepLoPrice : zoneU.bot, zoneU.bot);
      const stop = anchor - a * o.stopBufAtr;
      const ref = useZones ? b.close : entL;
      if (ref - stop > 0 && ref - stop >= a * o.minStopAtr) {
        pending = { side: 'long', limit: ref, stop, placedBar: i, market: useZones, ctx: ctxOf(true) };
        funnel.ordersL++;
      }
    } else if (wantShort) {
      const anchor = useZones ? zs.bearTop
        : o.stopAnchor === 'zone' ? zoneD.top
        : o.stopAnchor === 'sweep' ? (Number.isFinite(sweepHiPrice) ? sweepHiPrice : zoneD.top)
        : Math.max(Number.isFinite(sweepHiPrice) ? sweepHiPrice : zoneD.top, zoneD.top);
      const stop = anchor + a * o.stopBufAtr;
      const ref = useZones ? b.close : entS;
      if (stop - ref > 0 && stop - ref >= a * o.minStopAtr) {
        pending = { side: 'short', limit: ref, stop, placedBar: i, market: useZones, ctx: ctxOf(false) };
        funnel.ordersS++;
      }
    }
  }

  // --- Summary --------------------------------------------------------------
  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl <= 0);
  const gp = wins.reduce((s, t) => s + t.pnl, 0);
  const gl2 = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));

  let peak = o.initialCapital, dd = 0, eq = o.initialCapital;
  for (const t of trades) {
    eq += t.pnl;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }

  return {
    trades: trades.length,
    wins: wins.length,
    winRate: trades.length ? wins.length / trades.length : 0,
    netProfit: equity - o.initialCapital,
    profitFactor: gl2 > 0 ? gp / gl2 : Infinity,
    maxDrawdown: dd,
    expectancyR: trades.length && mfe.stopSum
      ? trades.reduce((s, t) => s + t.pnl, 0) / (o.initialCapital * (o.riskPct / 100) * trades.length)
      : 0,
    mfe: {
      avg: mfe.count ? mfe.sum / mfe.count : 0,
      hit1: mfe.count ? mfe.hit1 / mfe.count : 0,
      hit2: mfe.count ? mfe.hit2 / mfe.count : 0,
      hit3: mfe.count ? mfe.hit3 / mfe.count : 0,
      avgStop: mfe.count ? mfe.stopSum / mfe.count : 0,
    },
    funnel,
    debug,
    zoneStats: zoneModel ? zoneModel.stats : null,
    buckets,
    tradeList: trades,
  };
}
