"""Touch-density rectangle zones (read-only).

Draws zones the way an analyst boxes them on a chart: a rectangle where the most candle wicks and extremes
touch, not a line through one swing point.

For one timeframe and a lookback window:
  1. Touch      confirmed turning points inside the band. Resistance candidates use swing highs; support candidates
                use swing lows. Candles passing through without turning do not count. Nearby touching bars count once.
  2. Candidates every bar high/low is tried as the bottom of a band of each width in `widths_atr` (x ATR).
  3. Score      touch excess over an even-spread baseline, adjusted for same-side rejection, tight equal-level
                clustering (resting liquidity) and recency.
  4. Pick       the best band keeps a small ATR buffer inside the rejection area; overlapping candidates are dropped.
                Strong single-visit pivots that launched a large move are retained separately as origin zones.
  5. Record     for each touch, how far price moved away from the band within `react_bars` bars, in ATR.
                `reactions` counts touches that moved at least `react_atr` away.
Role is relative to the latest close: support below, resistance above, "inside" when price is in the box.
Density zones describe repeated visits; origin zones describe a confirmed swing followed by a strong impulse.
Spike boxes: the window's lowest low and highest high also get a box (kind "spike") when price left them by
`spike_react_atr` ATR: from the extreme to the first pullback that held after the bounce, capped at `spike_max_atr`.
"""
from __future__ import annotations
from dataclasses import dataclass
import numpy as np
import pandas as pd


@dataclass
class FinderConfig:
    lookback: int = 400
    pivot_n: int = 2               # a turning point is the extreme of the bars within this distance
    widths_atr: tuple = (0.5, 0.75, 1.0, 1.25)
    zone_pad_atr: float = 0.0       # extend the reaction side of a pivot cluster into a practical price band
    max_zone_width: float = 24.0    # absolute XAUUSD price cap; wide price shelves remain separate zones
    min_touches: int = 3
    merge_gap: int = 2
    max_zones: int = 6
    near_atr: float = 12.0         # only boxes within this many ATR of the latest close
    sep_atr: float = 0.25          # boxes keep at least this gap between them
    react_bars: int = 12
    react_atr: float = 1.0
    atr_period: int = 14
    spike_react_atr: float = 1.5
    spike_bars: int = 12
    spike_max_atr: float = 3.5
    spike_base_atr: float = 1.5     # bars within this many ATR of the extreme form the box
    spike_window: int | None = None  # bars searched for the extreme (default: the whole lookback)
    spikes: bool = True            # also box the window's extreme low and high
    origin_react_atr: float = 1.8   # impulse distance required to keep a swing as a fresh supply/demand origin
    origin_max_width_atr: float = 0.55
    origin_base_bars: int = 3
    origin_max: int = 4


# default lookback per timeframe: about 2 days of M5, 1 week of M15, 1 month of H1, 4 months of H4, 1 year of D1
LOOKBACK = {"M5": 576, "M15": 480, "H1": 500, "H4": 480, "D1": 260}


def _atr(frame: pd.DataFrame, period: int) -> np.ndarray:
    prev = frame.close.shift()
    tr = pd.concat([frame.high - frame.low, (frame.high - prev).abs(), (frame.low - prev).abs()], axis=1).max(axis=1)
    return tr.rolling(period, min_periods=period).mean().to_numpy()


def _episodes(mask: np.ndarray, gap: int) -> list[list[int]]:
    """Group touching bar indices into touches; bars within `gap` of each other belong to one touch."""
    idx = np.flatnonzero(mask)
    groups: list[list[int]] = []
    for i in idx:
        if groups and i - groups[-1][-1] <= gap:
            groups[-1].append(int(i))
        else:
            groups.append([int(i)])
    return groups

def _spike(h, l, o, c, atr, cfg, low_side: bool):
    """Box around the window extreme: the extreme plus the bars that stayed within `spike_base_atr` of it (the base the
    move left from), capped at `spike_max_atr`. Needs a departure of `spike_react_atr` afterwards. Mirrored for highs."""
    if not low_side:
        h, l, o, c = -l, -h, -o, -c
    n = len(l)
    j = int(np.argmin(l))
    low = l[j]
    if not any(h[i] >= low + cfg.spike_react_atr * atr for i in range(j + 1, n)):
        return None
    a, b = max(0, j - cfg.spike_bars * 2), min(n, j + cfg.spike_bars * 2 + 1)
    base = [i for i in range(a, b) if l[i] <= low + cfg.spike_base_atr * atr]
    top = min(float(max(h[i] for i in base)), low + cfg.spike_max_atr * atr)
    lo, hi = (float(low), top) if low_side else (-top, float(-low))
    return lo, hi, j


def _rejection_band(bars, side: str, h, l, body_low, body_high, atr: float, max_width: float,
                    wick_pct: float = 20.0, min_width_atr: float = 0.1) -> tuple[float, float] | None:
    """Average rejection area of the candles that wicked into a swing, the way the user boxes it by hand:
    the outer edge is where most wicks reach (the 20th percentile of the lows for support, so one stray
    spike does not stretch the box), the inner edge is where the candle bodies stop (lowest body bottom
    still above that edge). Mirrored for resistance. Returns (low, high) or None when there are no bars."""
    idx = np.asarray(sorted(set(int(i) for i in bars)), int)
    if not len(idx):
        return None
    min_w = min_width_atr * atr
    if side == "support":
        outer = float(np.percentile(l[idx], wick_pct))
        bodies = body_low[idx][body_low[idx] > outer + min_w]
        inner = float(bodies.min()) if len(bodies) else outer + min_w
        return outer, min(inner, outer + max_width)
    outer = float(np.percentile(h[idx], 100.0 - wick_pct))
    bodies = body_high[idx][body_high[idx] < outer - min_w]
    inner = float(bodies.max()) if len(bodies) else outer - min_w
    return max(inner, outer - max_width), outer


def _wick_bars(episodes, side: str, h, l, reach: float, p: int) -> list[int]:
    """Bars around each touch whose wick reaches the rejection area: the pivot and its neighbours."""
    n, out = len(l), []
    for ep in episodes:
        for i in range(max(0, ep[0] - p), min(n, ep[-1] + p + 1)):
            if (l[i] <= reach) if side == "support" else (h[i] >= reach):
                out.append(i)
    return out


def count_touches(frame: pd.DataFrame, low: float, high: float, lookback: int = 576, pivot_n: int = 2,
                  merge_gap: int = 2) -> tuple[int, str | None]:
    """Touches of a given band, counted the way find_zones counts them: turning points inside it, consecutive bars once.
    Returns (touches, time of the first touch)."""
    f = frame.iloc[-lookback:].reset_index(drop=True)
    h, l = f.high.to_numpy(float), f.low.to_numpy(float)
    n = len(f)
    hp = np.zeros(n, bool); lp = np.zeros(n, bool)
    for i in range(pivot_n, n - pivot_n):
        hp[i] = h[i] >= h[i - pivot_n:i + pivot_n + 1].max()
        lp[i] = l[i] <= l[i - pivot_n:i + pivot_n + 1].min()
    mask = (hp & (h >= low) & (h <= high)) | (lp & (l >= low) & (l <= high))
    eps = _episodes(mask, merge_gap)
    first = pd.to_datetime(f.time.iloc[eps[0][0]], utc=True).isoformat() if eps else None
    return len(eps), first


def find_zones(frame: pd.DataFrame, cfg: FinderConfig | None = None) -> list[dict]:
    cfg = cfg or FinderConfig()
    full_atr = _atr(frame.reset_index(drop=True), cfg.atr_period)
    f = frame.iloc[-cfg.lookback:].reset_index(drop=True)
    atr = float(full_atr[-1])
    if len(f) < 20 or not np.isfinite(atr) or atr <= 0:
        return []
    h, l, c = (f[k].to_numpy(float) for k in ("high", "low", "close"))
    o = f["open"].to_numpy(float)
    body_low, body_high = np.minimum(o, c), np.maximum(o, c)
    times = pd.to_datetime(f.time, utc=True)
    n = len(f)
    span = float(h.max() - l.min()) or atr
    # only turning points count: a high that is the highest of its neighbours, a low that is the lowest
    hp = np.zeros(n, bool); lp = np.zeros(n, bool)
    p = cfg.pivot_n
    for i in range(p, n - p):
        a0, a1 = i - p, i + p + 1
        hp[i] = h[i] >= h[a0:a1].max()
        lp[i] = l[i] <= l[a0:a1].min()
    hv = np.where(hp, h, np.nan)
    lv = np.where(lp, l, np.nan)
    # Keep resistance highs and support lows in separate candidates; otherwise a band
    # can look strong by mixing unrelated supply and demand pivots.
    cands = []
    for side, pivots, levels in (("resistance", hp, h), ("support", lp, l)):
        bottoms = np.unique(levels[pivots])
        n_turns = int(pivots.sum())
        for w_atr in cfg.widths_atr:
            w = w_atr * atr
            for bottom in bottoms:
                lo, hi = float(bottom), float(bottom + w)
                if abs((lo + hi) / 2 - c[-1]) > cfg.near_atr * atr:
                    continue
                touch_mask = pivots & (levels >= lo) & (levels <= hi)
                episodes = _episodes(touch_mask, cfg.merge_gap)
                if len(episodes) < cfg.min_touches:
                    continue
                expected = n_turns * w / span
                reactions, touched_levels = [], []
                for ep in episodes:
                    end = ep[-1]
                    touched_levels.extend(float(levels[j]) for j in ep)
                    a, b = end + 1, min(n, end + 1 + cfg.react_bars)
                    if a < b:
                        away = ((lo - float(l[a:b].min())) if side == "resistance"
                                else (float(h[a:b].max()) - hi)) / atr
                        reactions.append(max(0.0, float(away)))
                reaction_count = sum(x >= cfg.react_atr for x in reactions)
                mean_reaction = float(np.mean(reactions)) if reactions else 0.0
                level_spread = (max(touched_levels) - min(touched_levels)) / max(w, 1e-9)
                liquidity = min(1.0, max(0.0, 1.0 - level_spread)) * min(len(episodes) - 1, 3) * 0.35
                reaction_quality = min(1.5, reaction_count * 0.35 + min(mean_reaction, 3.0) * 0.2)
                age = max(0, n - 1 - episodes[-1][-1])
                freshness = 1.0 / (1.0 + age / max(1.0, n * 0.25))
                score = len(episodes) - expected + liquidity + reaction_quality + freshness
                cands.append((float(score), lo, hi, len(episodes), side, reaction_count,
                              round(mean_reaction, 2), round(liquidity, 2), round(freshness, 2)))
    cands.sort(key=lambda t: -t[0])
    picked: list[dict] = []
    for score, lo, hi, touches, side, reaction_count, mean_reaction, liquidity, freshness in cands:
        if len(picked) >= cfg.max_zones or score <= 0:
            break
        sep = cfg.sep_atr * atr
        if any(lo <= z["high"] + sep and hi >= z["low"] - sep for z in picked):
            continue
        side_pivots, side_levels = (hp, h) if side == "resistance" else (lp, l)
        in_side = side_pivots & (side_levels >= lo) & (side_levels <= hi)
        pts = side_levels[in_side]
        if not len(pts):
            continue
        pivot_lo, pivot_hi = float(pts.min()), float(pts.max())
        pad = min(cfg.zone_pad_atr * atr, cfg.max_zone_width * 0.3)
        # An analyst marks the rejection area around a swing, not just the exact wick prices.
        # Keep the extreme edge anchored and extend into the zone: below resistance highs,
        # above support lows. This also gives isolated equal highs/lows a usable band.
        if side == "resistance":
            pivot_lo = max(pivot_lo, pivot_hi - cfg.max_zone_width + pad)
        else:
            pivot_hi = min(pivot_hi, pivot_lo + cfg.max_zone_width - pad)
        mask = side_pivots & (side_levels >= pivot_lo) & (side_levels <= pivot_hi)
        if len(_episodes(mask, cfg.merge_gap)) < cfg.min_touches:
            continue
        pts = side_levels[mask]
        pivot_lo, pivot_hi = float(pts.min()), float(pts.max())
        # Box the average rejection area: from where most wicks reach to where the bodies stop,
        # rather than anchoring on the single most extreme wick.
        reach = pivot_hi if side == "support" else pivot_lo
        wicks = _wick_bars(_episodes(mask, cfg.merge_gap), side, h, l, reach, p)
        zlo, zhi = _rejection_band(wicks, side, h, l, body_low, body_high, atr, cfg.max_zone_width)
        if any(zlo <= z["high"] + sep and zhi >= z["low"] - sep for z in picked):
            continue
        mask = side_pivots & (side_levels >= pivot_lo) & (side_levels <= pivot_hi)
        record = []
        for ep in _episodes(mask, cfg.merge_gap):
            a, b = ep[-1] + 1, min(n, ep[-1] + 1 + cfg.react_bars)
            if a >= b:
                record.append({"time": times.iloc[ep[0]].isoformat(), "away_atr": None})
                continue
            away = ((zlo - l[a:b].min()) if side == "resistance" else (h[a:b].max() - zhi)) / atr
            record.append({"time": times.iloc[ep[0]].isoformat(), "away_atr": round(max(0.0, float(away)), 2),
                           "side": "down" if side == "resistance" else "up"})
        last = float(c[-1])
        role = "inside" if zlo <= last <= zhi else side
        picked.append({"low": round(zlo, 2), "high": round(zhi, 2), "role": role, "side": side, "kind": "density", "touches": len(record),
                       "reactions": sum(1 for r in record if r["away_atr"] is not None and r["away_atr"] >= cfg.react_atr),
                       "reaction_atr": round(float(np.mean([r["away_atr"] for r in record if r["away_atr"] is not None])) if record else 0.0, 2),
                       "liquidity_score": liquidity, "freshness": freshness,
                       "score": round(score * len(record) / max(1, touches), 2), "width_atr": round((zhi - zlo) / atr, 2),
                       "first_touch": record[0]["time"], "last_touch": record[-1]["time"], "record": record})
    # Chartists also box the base that launched a decisive move, even when it has only
    # one confirmed visit. Keep these separate from repeated-touch zones so the chart
    # can show major supply/demand origins without pretending they are liquidity pools.
    origins = []
    for side, pivots, levels in (("resistance", hp, h), ("support", lp, l)):
        # Search compact bases before departures as well as exact swing pivots. This
        # catches a chartist's origin box when the base's final candle is not itself
        # the local high/low that the pivot-only model would require.
        base_bars = max(1, int(cfg.origin_base_bars))
        for j in range(base_bars - 1, n - cfg.react_bars):
            a, b = int(j) + 1, min(n, int(j) + 1 + cfg.react_bars)
            if a >= b:
                continue
            # Define the origin as the average rejection area of the base candles: from
            # where most of their wicks reach to where their bodies stop. The following
            # impulse validates the box.
            max_width = min(cfg.origin_max_width_atr * atr, cfg.max_zone_width)
            zlo, zhi = _rejection_band(range(max(0, int(j) - base_bars + 1), int(j) + 1), side,
                                       h, l, body_low, body_high, atr, max_width)
            if zhi - zlo > max_width:
                if side == "resistance":
                    zlo = zhi - max_width
                else:
                    zhi = zlo + max_width
            away = ((zlo - float(l[a:b].min())) if side == "resistance"
                    else (float(h[a:b].max()) - zhi)) / atr
            if away < cfg.origin_react_atr:
                continue
            retests = _episodes(pivots & (levels >= zlo) & (levels <= zhi), cfg.merge_gap)
            retests = [ep for ep in retests if ep[0] > j]
            age = max(0, n - 1 - int(j))
            freshness = 1.0 / (1.0 + age / max(1.0, n * 0.25))
            score = float(min(away, 3.5) + freshness + 0.35 * len(retests))
            origins.append((score, zlo, zhi, side, int(j), max(0.0, float(away)), freshness, len(retests)))
    origins.sort(key=lambda z: -z[0])
    origin_counts = {"support": 0, "resistance": 0}
    for score, zlo, zhi, side, j, away, freshness, retest_count in origins:
        if origin_counts[side] >= max(1, cfg.origin_max // 2) or len(picked) >= cfg.max_zones + cfg.origin_max:
            continue
        sep = cfg.sep_atr * atr
        if any(zlo <= z["high"] + sep and zhi >= z["low"] - sep for z in picked):
            continue
        last = float(c[-1])
        role = "inside" if zlo <= last <= zhi else side
        record = [{"time": times.iloc[j].isoformat(), "away_atr": round(away, 2),
                   "side": "down" if side == "resistance" else "up"}]
        record.extend({"time": times.iloc[ep[0]].isoformat(), "away_atr": None} for ep in retests)
        picked.append({"low": round(zlo, 2), "high": round(zhi, 2), "role": role, "side": side,
                       "kind": "origin", "touches": len(record), "reactions": 1,
                       "reaction_atr": round(away, 2), "liquidity_score": 0.0,
                       "freshness": round(freshness, 2), "score": round(score, 2),
                       "width_atr": round((zhi - zlo) / atr, 2), "first_touch": record[0]["time"],
                       "last_touch": record[-1]["time"],
                       "record": record})
        origin_counts[side] += 1
    for low_side in ((True, False) if cfg.spikes else ()):
        w = min(n, cfg.spike_window or n)
        sp = _spike(h[-w:], l[-w:], o[-w:], c[-w:], atr, cfg, low_side)
        if sp is None:
            continue
        zlo, zhi, j = sp[0], sp[1], sp[2] + n - w
        if abs((zlo + zhi) / 2 - c[-1]) > cfg.near_atr * atr:
            continue
        last = float(c[-1])
        role = "inside" if zlo <= last <= zhi else ("support" if last > zhi else "resistance")
        mask = ((h >= zlo) & (h <= zhi)) | ((l >= zlo) & (l <= zhi))
        eps = _episodes(mask, cfg.merge_gap)
        picked = [z for z in picked if not (z["low"] < zhi and z["high"] > zlo and z["high"] - z["low"] < zhi - zlo)]
        picked.append({"low": round(zlo, 2), "high": round(zhi, 2), "role": role, "kind": "spike", "touches": len(eps),
                       "reactions": 1, "score": None, "width_atr": round((zhi - zlo) / atr, 2),
                       "first_touch": times.iloc[j].isoformat(), "last_touch": times.iloc[eps[-1][0]].isoformat() if eps else None,
                       "record": [{"time": times.iloc[e[0]].isoformat()} for e in eps]})
    picked.sort(key=lambda z: -z["low"])
    return picked
