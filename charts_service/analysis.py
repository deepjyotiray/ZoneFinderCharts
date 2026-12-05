"""Zone analysis on the stored candles: touch-density rectangles and validated support/resistance zones."""
from __future__ import annotations

import math
import time
from datetime import datetime, timezone
from typing import Any

import numpy as np
import pandas as pd

from . import zone_store
from .store import Store, iso
from .zone_finder import FinderConfig, find_zones
from .zones import ZoneConfig, compute_zones, zone_report

FINDER_BARS = {"D1": 400, "H4": 600, "H1": 700, "M15": 6000, "M5": 800}
FINDER_PRICE_RADIUS = 500.0  # price units on either side of the live quote, scaled for high-priced symbols
# per timeframe: band widths (x ATR); M5 also boxes the session's extreme low and high
FINDER_PROFILE = {
    "D1": {"lookback": 400, "widths": (0.1, 0.2, 0.3, 0.4), "touches": 2, "pad": 0.25, "max_width": 22.0, "origins": 6, "origin_react": 0.7, "origin_width": 0.25},
    "H4": {"lookback": 600, "widths": (0.1, 0.2, 0.3, 0.4), "touches": 2, "pad": 0.22, "max_width": 18.0, "origins": 6, "origin_react": 1.2, "origin_width": 0.35},
    "H1": {"lookback": 700, "widths": (0.1, 0.2, 0.3, 0.4), "touches": 2, "pad": 0.20, "max_width": 14.0, "origins": 4, "origin_react": 1.5, "origin_width": 0.45},
    # M15 scans every bar since `since` (UTC date), so it boxes all swings from that date on, not just the last week.
    "M15": {"lookback": 6000, "since": "2026-11-01", "widths": (0.25, 0.4, 0.6, 0.8), "touches": 2, "pivot": 1, "pad": 0.16, "max_width": 12.0, "origins": 6, "origin_react": 1.8, "origin_width": 0.55, "keep_touches": 3, "keep_score": 0.8, "keep": 24},
    "M5": {"lookback": 800, "widths": (0.2, 0.3, 0.4, 0.5), "touches": 2, "pivot": 2, "pad": 0.14, "max_width": 10.0, "origins": 2, "origin_react": 1.8, "origin_width": 0.55, "keep_touches": 3, "keep_score": 1.2, "keep": 6},
}
VALIDATED_BARS = {"H1": 2500, "H4": 1200}


class NoData(LookupError):
    pass


def clean(value: Any) -> Any:
    """JSON-safe copy: numpy scalars become Python numbers, NaN/inf become None."""
    if isinstance(value, dict):
        return {str(k): clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, (np.floating, float)):
        value = float(value)
        return value if math.isfinite(value) else None
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.bool_):
        return bool(value)
    return value


def frame(store: Store, symbol: str, tf: str, count: int) -> pd.DataFrame:
    """Completed bars as a DataFrame with a UTC `time` column."""
    rows = store.bars(symbol, tf, count + 1, completed_only=True)[-count:]
    if not rows:
        raise NoData(f"no {tf} candles stored for {symbol}")
    df = pd.DataFrame(rows)
    df["time"] = pd.to_datetime(df["t"], unit="s", utc=True)
    return df[["time", "open", "high", "low", "close", "volume"]].rename(columns={"volume": "tick_volume"}).reset_index(drop=True)


def price_scale(price: float) -> float:
    """Zone widths are tuned for a ~3,500 price; higher-priced symbols scale them up."""
    return 5.0 if price >= 10000 else 1.0


def zones_payload(store: Store, symbol: str) -> dict[str, Any]:
    """Touch-density support/resistance zones per timeframe, split by breakout validation."""
    frames = {tf: frame(store, symbol, tf, n) for tf, n in VALIDATED_BARS.items()}
    price = store.price(symbol) or float(frames["H1"].close.iloc[-1])
    cfg = ZoneConfig()
    out: dict[str, Any] = {}
    for tf, df in frames.items():
        rows = zone_report(df, compute_zones(df, cfg), cfg, price)
        near = [r for r in rows if r["distance_atr"] is None or abs(r["distance_atr"]) <= 12]
        out[tf] = {"validated": [r for r in near if r["validated"]],
                   "not_validated": [r for r in near if r["status"] == "NOT_VALIDATED"],
                   "pending": [r for r in near if r["status"] == "BREAK_PENDING"],
                   "total_zones": len(rows), "last_bar": iso(int(df.time.iloc[-1].timestamp()))}
    return clean({"generated_at": iso(time.time()), "symbol": symbol, "price": price, "timeframes": out,
                  "method": "Swing highs/lows and wick rejections within 0.25 ATR cluster into zones; touches need a 0.75 ATR departure between them. "
                            "A close beyond a zone by 0.2 ATR held for 2 bars marks it NOT_VALIDATED until a retest closes back through it (flip) or fails (reclaim)."})


def finder_payload(store: Store, symbol: str, session_offset_hours: float = 2.0) -> dict[str, Any]:
    """Touch-density rectangles for D1, H4, H1, M15 and M5, rebuilt from the latest completed bars."""
    frames = {tf: frame(store, symbol, tf, n) for tf, n in FINDER_BARS.items()}
    price = store.price(symbol) or float(frames["M5"].close.iloc[-1])
    m5 = frames["M5"]
    # The M5 extreme box follows the current session day; zone discovery itself spans the full price radius below.
    offset_ns = int(session_offset_hours * 3600 * 10**9)
    day_ns = 86400 * 10**9
    m5_ns = m5.time.astype("int64").to_numpy()
    day_start = ((int(m5_ns[-1]) + offset_ns) // day_ns) * day_ns - offset_ns
    day_bars = int((m5_ns >= day_start).sum())
    scale = price_scale(price)
    radius = FINDER_PRICE_RADIUS * (3.0 if scale > 1 else 1.0)
    range_low, range_high = price - radius, price + radius
    out: dict[str, Any] = {}
    for tf, df in frames.items():
        prof = FINDER_PROFILE[tf]
        lookback = prof["lookback"]
        if prof.get("since"):
            lookback = max(20, int((df.time >= pd.Timestamp(prof["since"], tz="UTC")).sum()))
        cfg = FinderConfig(lookback=lookback, spike_window=day_bars, widths_atr=prof["widths"], min_touches=prof["touches"],
                           pivot_n=prof.get("pivot", 2), zone_pad_atr=prof["pad"], max_zone_width=prof["max_width"] * scale,
                           origin_max=prof["origins"], origin_react_atr=prof["origin_react"],
                           origin_max_width_atr=prof["origin_width"], sep_atr=0.1, max_zones=64, near_atr=1000.0, spikes=tf == "M5")
        zones = [z for z in find_zones(df, cfg) if z["high"] >= range_low and z["low"] <= range_high]
        # only the important zones: strong touch count and score, best few per timeframe (day extreme spike boxes always stay)
        strong = [z for z in zones if z.get("kind") != "density" or (z["touches"] >= prof.get("keep_touches", 0) and z["score"] >= prof.get("keep_score", 0))]
        if "keep" in prof:
            density = sorted((z for z in strong if z.get("kind") == "density"), key=lambda z: -z["score"])
            # Keep structure on both sides of price instead of spending every slot on one side's recent noise.
            below = [z for z in density if z["high"] < price]
            above = [z for z in density if z["low"] > price]
            inside = [z for z in density if z["low"] <= price <= z["high"]]
            quota = max(1, prof["keep"] // 2)
            top = below[:quota] + above[:quota]
            if len(top) < prof["keep"]:
                top.extend(inside[:1])
            top_ids = {id(z) for z in top}
            top.extend(z for z in density if id(z) not in top_ids and len(top) < prof["keep"])
            strong = [z for z in strong if z.get("kind") != "density" or z in top]
        zones = strong
        for z in zones:
            z["role"] = "inside" if z["low"] <= price <= z["high"] else ("support" if price > z["high"] else "resistance")
        out[tf] = {"zones": zones, "last_bar": iso(int(df.time.iloc[-1].timestamp())), "lookback": cfg.lookback,
                   "range_low": round(range_low, 2), "range_high": round(range_high, 2)}
    manual = zone_store.merge_into(out, m5, price, symbol)
    return clean({"generated_at": iso(time.time()), "price": price, "symbol": symbol, "timeframes": out, "manual": manual,
                  "method": "Resistance zones come from repeated confirmed swing highs and support zones from repeated confirmed swing lows, "
                            "ranked by rejection, equal-high/low clustering and recency. A limited number of strong single-visit impulse origins "
                            "are marked separately, bands extend slightly into reaction areas, and selected lower-timeframe zones are kept on "
                            "both sides of price. Nearby bars count as one visit. M5 also shows a departed-from session extreme box."})
