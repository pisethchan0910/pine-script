// =============================================================================
//  zonemodel.mjs - the fresh-zone entry model, mirroring src/68-zonemodel.pine
// =============================================================================
//  Kept in its own file because it is a genuinely different thesis from the ICT
//  stack, not a variation on it: wait for price to reach a FRESH higher-timeframe
//  zone, then ask the oscillators whether that zone will hold or break.
//
//  The Pine and this file must stay in step. Where they could drift:
//    * zone registry order and the cap-from-the-old-end rule
//    * the flip-before-touch ordering (a newly inverted FVG must not be consumed
//      by the same bar that inverted it)
//    * the four reversal votes and how they are counted
//  Anything changed in one belongs in the other.
// =============================================================================

import { ema, sma, rsi, stochRaw, htfOhlc } from './indicators.mjs';

export const ZONE_DEFAULTS = {
  obTf1: 60, obTf2: 30, fvgTf2: 15,
  freshOnly: true, zoneTtl: 500, maxZones: 24, zoneMinAtr: 0.15,
  emaFast: 4, emaMid: 13, emaSlow: 75,
  rsiLen: 14, rsiOs: 40, rsiOb: 60,
  stochLen: 14, stochK: 3, stochD: 3, stochOs: 25, stochOb: 75,
  minRevScore: 2,
  // How vote 4 reads momentum. See the note in step().
  momentumVote: "state",
};

/**
 * Precompute everything the zone model needs, then return a per-bar step()
 * that maintains the registry and answers "is there a signal on this bar?".
 *
 * Split this way so the registry is walked exactly once, in bar order, with no
 * ability to peek forward - the same constraint the Pine version lives under.
 */
export function makeZoneModel(bars, o, atr14) {
  const closes = bars.map((b) => b.close);
  const emaF = ema(closes, o.emaFast);
  const emaM = ema(closes, o.emaMid);
  const emaS = ema(closes, o.emaSlow);
  const rsiV = rsi(closes, o.rsiLen);
  const kRaw = stochRaw(bars, o.stochLen);
  const stK = sma(kRaw, o.stochK);
  const stD = sma(stK, o.stochD);

  const tfA = htfOhlc(bars, o.obTf1);   // order blocks + FVG
  const tfB = htfOhlc(bars, o.obTf2);   // order blocks only
  const tfC = htfOhlc(bars, o.fvgTf2);  // FVG only

  /** @type {Array<{top:number,bot:number,born:number,bull:boolean,fresh:boolean,kind:number}>} */
  let zones = [];
  const stats = { ob: 0, fvg: 0, ifvg: 0, touched: 0 };

  const addZone = (top, bot, bull, kind, i, a) => {
    const height = top - bot;
    if (!(height > 0) || height < a * o.zoneMinAtr) return;
    zones.push({ top, bot, born: i, bull, fresh: true, kind });
    if (kind === 0) stats.ob++; else stats.fvg++;
    // Cap from the OLD end so the newest zones always survive.
    if (zones.length > o.maxZones) zones.shift();
  };

  const scan = (slot, i, a, wantOb, wantFvg) => {
    if (!slot.isNew || !slot.b2 || !slot.b3) return;
    const { b1, b2, b3 } = slot;
    if (wantOb) {
      // A CLOSE beyond the prior candle extreme is the displacement test:
      // unambiguous, and unlike an ATR multiple it adds no parameter to fit.
      if (b2.c < b2.o && b1.c > b1.o && b1.c > b2.h) addZone(b2.h, b2.l, true, 0, i, a);
      if (b2.c > b2.o && b1.c < b1.o && b1.c < b2.l) addZone(b2.h, b2.l, false, 0, i, a);
    }
    if (wantFvg) {
      // Bars are (3, 2, 1) oldest to newest; bar 2 is the displacement between.
      if (b1.l > b3.h && b2.c > b2.o) addZone(b1.l, b3.h, true, 1, i, a);
      if (b3.l > b1.h && b2.c < b2.o) addZone(b3.l, b1.h, false, 1, i, a);
    }
  };

  return {
    stats,
    zonesRef: () => zones,
    step(i) {
      const b = bars[i];
      const a = atr14[i];
      if (!Number.isFinite(a)) return { long: false, short: false, bullBot: NaN, bearTop: NaN };

      scan(tfA[i], i, a, true, true);
      scan(tfB[i], i, a, true, false);
      scan(tfC[i], i, a, false, true);

      // --- Maintenance: flip, then touch, then expiry ------------------------
      const kept = [];
      for (const z of zones) {
        const inside = b.high >= z.bot && b.low <= z.top;

        // A close beyond the far side flips an FVG into an inverse FVG - the
        // level is rejected, so it changes sides rather than simply dying.
        let flipped = false;
        if (z.kind === 1) {
          if (z.bull && b.close < z.bot) { z.bull = false; z.kind = 2; z.fresh = true; flipped = true; stats.ifvg++; }
          else if (!z.bull && b.close > z.top) { z.bull = true; z.kind = 2; z.fresh = true; flipped = true; stats.ifvg++; }
        }

        // First touch consumes the zone. AFTER the flip, so a newly inverted zone
        // is not instantly eaten by the very bar that inverted it.
        if (inside && !flipped && z.fresh) { z.fresh = false; stats.touched++; }

        if (i - z.born <= o.zoneTtl) kept.push(z);
      }
      zones = kept;

      // --- Which zone is price testing? The NEAREST (tightest) one wins -------
      let bullTop = NaN, bullBot = NaN, bearTop = NaN, bearBot = NaN;
      for (const z of zones) {
        const usable = z.fresh || !o.freshOnly;
        if (!usable) continue;
        if (!(b.low <= z.top && b.high >= z.bot)) continue;
        if (z.bull) {
          if (!Number.isFinite(bullBot) || (z.top - z.bot) < (bullTop - bullBot)) { bullTop = z.top; bullBot = z.bot; }
        } else {
          if (!Number.isFinite(bearBot) || (z.top - z.bot) < (bearTop - bearBot)) { bearTop = z.top; bearBot = z.bot; }
        }
      }

      // --- Break or reverse: four independent votes --------------------------
      // The inverse reading is the useful half - oversold and STILL FALLING into
      // a demand zone is a level about to break, and that is a trade to skip.
      const rPrev = i > 0 ? rsiV[i - 1] : NaN;
      const rsiUp = rsiV[i] < o.rsiOs && rsiV[i] > rPrev;
      const rsiDn = rsiV[i] > o.rsiOb && rsiV[i] < rPrev;
      const stUp = stK[i] < o.stochOs && stK[i] > stD[i];
      const stDn = stK[i] > o.stochOb && stK[i] < stD[i];

      // VOTE 4 - and a design tension worth naming. Votes 1 and 2 say the move
      // INTO the zone is exhausted; a state test like emaFast > emaMid says the
      // move is already going the other way. At a pullback entry those are
      // contradictory by construction, which is why minRevScore 3 and 4 produce
      // zero trades. The turn reading asks whether the fast EMA has begun to
      // curl back, which is compatible with exhaustion rather than opposed to it.
      const turnL = o.momentumVote === "turn" ? emaF[i] > emaF[i - 1] : emaF[i] > emaM[i];
      const turnS = o.momentumVote === "turn" ? emaF[i] < emaF[i - 1] : emaF[i] < emaM[i];

      const scoreL = (rsiUp ? 1 : 0) + (stUp ? 1 : 0) + (b.close > emaS[i] ? 1 : 0) + (turnL ? 1 : 0);
      const scoreS = (rsiDn ? 1 : 0) + (stDn ? 1 : 0) + (b.close < emaS[i] ? 1 : 0) + (turnS ? 1 : 0);

      return {
        long: Number.isFinite(bullBot) && scoreL >= o.minRevScore,
        short: Number.isFinite(bearTop) && scoreS >= o.minRevScore,
        bullBot, bearTop,
      };
    },
  };
}
