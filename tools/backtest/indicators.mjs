// =============================================================================
//  indicators.mjs - the Pine primitives this strategy depends on
//
//  Deliberately mirrors Pine's SEMANTICS, not just the maths, because the
//  differences are where a reimplementation silently diverges:
//
//   * ta.atr uses RMA (Wilder), not SMA. Using SMA would make every ATR-derived
//     stop and displacement threshold subtly wrong.
//   * ta.pivothigh(l, r) cannot confirm a pivot until r bars have ELAPSED, so
//     the value is returned on the DETECTION bar and describes the bar r bars
//     earlier - the same lag the live strategy has to live with.
//   * Series are plain arrays in time order. Pine's `x[1]` is `series[i - 1]`.
//
//  Zero dependencies.
// =============================================================================

/** Wilder's RMA - what Pine's ta.atr and ta.rma use. */
export function rma(values, length) {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  let prev = NaN;
  let seeded = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (!Number.isFinite(prev)) {
      sum += v;
      seeded++;
      if (seeded === length) {
        prev = sum / length;
        out[i] = prev;
      }
    } else {
      prev = (prev * (length - 1) + v) / length;
      out[i] = prev;
    }
  }
  return out;
}

export function ema(values, length) {
  const out = new Array(values.length).fill(NaN);
  const k = 2 / (length + 1);
  let prev = NaN;
  let sum = 0;
  let seeded = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (!Number.isFinite(prev)) {
      sum += v;
      seeded++;
      if (seeded === length) {
        prev = sum / length;
        out[i] = prev;
      }
    } else {
      prev = v * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

export function sma(values, length) {
  const out = new Array(values.length).fill(NaN);
  for (let i = length - 1; i < values.length; i++) {
    let sum = 0;
    let ok = true;
    for (let j = i - length + 1; j <= i; j++) {
      if (!Number.isFinite(values[j])) { ok = false; break; }
      sum += values[j];
    }
    if (ok) out[i] = sum / length;
  }
  return out;
}

/** True Range. First bar is NaN, matching Pine. */
export function trueRange(bars) {
  const out = new Array(bars.length).fill(NaN);
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].high, l = bars[i].low, pc = bars[i - 1].close;
    out[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }
  return out;
}

export function atr(bars, length) {
  return rma(trueRange(bars), length);
}

/**
 * ta.pivothigh(left, right) equivalent.
 *
 * out[i] holds the pivot VALUE when a pivot is CONFIRMED on bar i, meaning the
 * actual extreme sits at bar i - right. That lag is not an implementation
 * artifact - you cannot know a swing is a swing until enough bars have passed,
 * and pretending otherwise is how backtests leak future information.
 */
export function pivotHigh(bars, left, right) {
  const out = new Array(bars.length).fill(NaN);
  for (let i = left + right; i < bars.length; i++) {
    const c = i - right;
    const v = bars[c].high;
    let isPivot = true;
    for (let j = c - left; j <= c + right; j++) {
      if (j === c) continue;
      if (bars[j].high >= v) { isPivot = false; break; }
    }
    if (isPivot) out[i] = v;
  }
  return out;
}

export function pivotLow(bars, left, right) {
  const out = new Array(bars.length).fill(NaN);
  for (let i = left + right; i < bars.length; i++) {
    const c = i - right;
    const v = bars[c].low;
    let isPivot = true;
    for (let j = c - left; j <= c + right; j++) {
      if (j === c) continue;
      if (bars[j].low <= v) { isPivot = false; break; }
    }
    if (isPivot) out[i] = v;
  }
  return out;
}

export function highest(values, length) {
  const out = new Array(values.length).fill(NaN);
  for (let i = length - 1; i < values.length; i++) {
    let m = -Infinity;
    for (let j = i - length + 1; j <= i; j++) if (values[j] > m) m = values[j];
    out[i] = m;
  }
  return out;
}

export function lowest(values, length) {
  const out = new Array(values.length).fill(NaN);
  for (let i = length - 1; i < values.length; i++) {
    let m = Infinity;
    for (let j = i - length + 1; j <= i; j++) if (values[j] < m) m = values[j];
    out[i] = m;
  }
  return out;
}

// --- New York wall clock -----------------------------------------------------
// ICT killzones are defined in NY local time and must survive US DST. Node's
// Intl API carries the full tz database, so this needs no dependency and no
// hand-rolled offset table - the same reason the Pine side passes an explicit
// "America/New_York" to time() instead of adding hours to UTC.
const NY_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour12: false,
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Returns { dow: 0-6 with Sunday 0, minutes: minutes since NY midnight }. */
export function nyClock(msEpoch) {
  const parts = NY_FMT.formatToParts(new Date(msEpoch));
  let wd = 'Sun', hh = 0, mm = 0;
  for (const p of parts) {
    if (p.type === 'weekday') wd = p.value;
    else if (p.type === 'hour') hh = parseInt(p.value, 10) % 24;
    else if (p.type === 'minute') mm = parseInt(p.value, 10);
  }
  return { dow: DOW[wd] ?? 0, minutes: hh * 60 + mm };
}

/** Is a NY minute-of-day inside a Pine-style "HHMM-HHMM" session? Wraps midnight. */
export function inSession(minutes, session) {
  const [a, b] = session.split('-');
  const start = parseInt(a.slice(0, 2), 10) * 60 + parseInt(a.slice(2), 10);
  const end = parseInt(b.slice(0, 2), 10) * 60 + parseInt(b.slice(2), 10);
  return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/**
 * Wilder RSI - the same smoothing ta.rsi uses. An SMA-based RSI would sit a few
 * points away from TradingView at exactly the thresholds the model tests on.
 */
export function rsi(values, length) {
  const gains = new Array(values.length).fill(NaN);
  const losses = new Array(values.length).fill(NaN);
  for (let i = 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    gains[i] = d > 0 ? d : 0;
    losses[i] = d < 0 ? -d : 0;
  }
  const ag = rma(gains, length);
  const al = rma(losses, length);
  const out = new Array(values.length).fill(NaN);
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(ag[i]) || !Number.isFinite(al[i])) continue;
    out[i] = al[i] === 0 ? 100 : 100 - 100 / (1 + ag[i] / al[i]);
  }
  return out;
}

/** Raw %K, matching ta.stoch(close, high, low, length). Smoothing is applied separately. */
export function stochRaw(bars, length) {
  const highs = bars.map((b) => b.high);
  const lows = bars.map((b) => b.low);
  const hh = highest(highs, length);
  const ll = lowest(lows, length);
  const out = new Array(bars.length).fill(NaN);
  for (let i = 0; i < bars.length; i++) {
    if (!Number.isFinite(hh[i]) || !Number.isFinite(ll[i])) continue;
    const range = hh[i] - ll[i];
    out[i] = range === 0 ? 50 : (100 * (bars[i].close - ll[i])) / range;
  }
  return out;
}

/**
 * Per chart bar, the three most recently CLOSED higher-timeframe candles.
 *
 * Closed is the whole point: building a zone from a forming HTF candle means the
 * zone moves as that candle develops, which is the multi-timeframe repaint that
 * makes an MTF backtest meaningless. b1 is the last completed bucket, b2 the one
 * before it, b3 the one before that - matching the Pine side exactly.
 */
export function htfOhlc(bars, tfMinutes) {
  const ms = tfMinutes * 60_000;
  const completed = [];
  let cur = null;
  let prevCount = 0;
  const out = new Array(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const id = Math.floor(bars[i].time / ms);
    if (!cur || cur.id !== id) {
      if (cur) completed.push(cur);
      cur = { id, o: bars[i].open, h: bars[i].high, l: bars[i].low, c: bars[i].close };
    } else {
      if (bars[i].high > cur.h) cur.h = bars[i].high;
      if (bars[i].low < cur.l) cur.l = bars[i].low;
      cur.c = bars[i].close;
    }
    const n = completed.length;
    out[i] = {
      isNew: n !== prevCount,
      b1: n >= 1 ? completed[n - 1] : null,
      b2: n >= 2 ? completed[n - 2] : null,
      b3: n >= 3 ? completed[n - 3] : null,
    };
    prevCount = n;
  }
  return out;
}
