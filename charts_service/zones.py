"""Touch-density support/resistance zones with breakout validation (read-only, causal).

A zone is a price band where several swing extremes and wick rejections cluster.
Its strength is the number of separate touches. Walking bars forward, each zone
moves through this lifecycle (resistance shown, support is the mirror):

  ACTIVE   price has not closed beyond the zone, or a break was rejected.
  PENDING  a bar closed above the zone by `break_buffer_atr`; waiting for acceptance.
  BROKEN   `accept_bars` consecutive closes held above the zone. The zone is NOT
           validated as resistance any more.
  flipped  after BROKEN, price retested the zone from above and closed back above
           it: the zone is now support (role reversal validated).
  reclaim  after BROKEN, price retested and closed back below the zone: the
           breakout failed, the zone is resistance again.
A close back inside during PENDING is a false break (sweep); the zone stays valid.

Everything uses information available at each bar's close; nothing looks ahead.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd


@dataclass
class ZoneConfig:
    swing_n: int = 3               # bars on each side of a fractal swing
    cluster_atr: float = 0.25      # swing/touch within this many ATR joins a zone
    min_touches: int = 2           # touches needed before a zone is reported
    min_gap_bars: int = 6          # touches closer than this count once
    depart_atr: float = 0.75       # price must close this far away between two touches
    max_width_atr: float = 1.0     # a zone never grows wider than this
    touch_atr: float = 0.10        # wick must come within this of the zone to count
    break_buffer_atr: float = 0.20  # close must clear the zone by this much to start a break
    accept_bars: int = 2           # consecutive closes beyond the zone = accepted breakout
    atr_period: int = 14


@dataclass
class Zone:
    id: int
    role: str                      # "resistance" or "support" (current role)
    origin_role: str
    lo: float
    hi: float
    formed_idx: int
    touches: int = 1
    last_touch_idx: int = 0
    state: str = "ACTIVE"          # ACTIVE | PENDING | BROKEN
    pend_count: int = 0
    broke_idx: int | None = None
    broke_dir: str | None = None   # "UP" | "DOWN"
    flipped: bool = False
    false_breaks: int = 0
    reclaims: int = 0
    touch_idx: list = field(default_factory=list)


def _atr(frame: pd.DataFrame, period: int) -> np.ndarray:
    prev = frame.close.shift()
    tr = pd.concat([frame.high - frame.low, (frame.high - prev).abs(), (frame.low - prev).abs()], axis=1).max(axis=1)
    return tr.rolling(period, min_periods=period).mean().to_numpy()


def compute_zones(frame: pd.DataFrame, cfg: ZoneConfig | None = None) -> list[Zone]:
    cfg = cfg or ZoneConfig()
    o, h, l, c = (frame[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    atr = _atr(frame, cfg.atr_period)
    n = cfg.swing_n
    zones: list[Zone] = []

    def join(role: str, price: float, a: float) -> Zone | None:
        tol = cfg.cluster_atr * a
        best, best_d = None, None
        for z in zones:
            if z.role != role or z.state != "ACTIVE":
                continue
            d = 0.0 if z.lo <= price <= z.hi else min(abs(price - z.lo), abs(price - z.hi))
            width = max(z.hi, price) - min(z.lo, price)
            if d <= tol and width <= cfg.max_width_atr * a and (best_d is None or d < best_d):
                best, best_d = z, d
        return best

    def touch(z: Zone, i: int, a: float) -> None:
        seg = c[z.last_touch_idx + 1:i]
        gone = len(seg) > 0 and (seg.min() <= z.lo - cfg.depart_atr * a if z.role == "resistance" else seg.max() >= z.hi + cfg.depart_atr * a)
        if i - z.last_touch_idx >= cfg.min_gap_bars and gone:
            z.touches += 1
            z.touch_idx.append(i)
            z.last_touch_idx = i

    for i in range(len(frame)):
        a = atr[i]
        if np.isnan(a):
            continue
        # 1. advance every existing zone with bar i
        for z in zones:
            if i <= z.formed_idx:
                continue
            buf = cfg.break_buffer_atr * a
            res = z.role == "resistance"
            if z.state == "ACTIVE":
                beyond = c[i] > z.hi + buf if res else c[i] < z.lo - buf
                if beyond:
                    z.state, z.pend_count = "PENDING", 1
                    if z.pend_count >= cfg.accept_bars:
                        z.state, z.broke_idx, z.broke_dir = "BROKEN", i, "UP" if res else "DOWN"
                else:
                    near = h[i] >= z.lo - cfg.touch_atr * a and c[i] <= z.hi if res else l[i] <= z.hi + cfg.touch_atr * a and c[i] >= z.lo
                    if near:
                        touch(z, i, a)
            elif z.state == "PENDING":
                held = c[i] > z.hi if res else c[i] < z.lo
                if held:
                    z.pend_count += 1
                    if z.pend_count >= cfg.accept_bars:
                        z.state, z.broke_idx, z.broke_dir = "BROKEN", i, "UP" if res else "DOWN"
                else:
                    z.state, z.pend_count = "ACTIVE", 0
                    z.false_breaks += 1
            elif z.state == "BROKEN" and i > z.broke_idx:
                # retest from the far side of the broken zone
                if z.broke_dir == "UP" and l[i] <= z.hi:
                    if c[i] > z.hi:
                        z.role, z.state, z.flipped = "support", "ACTIVE", True
                        z.broke_idx, z.broke_dir, z.pend_count = z.broke_idx, None, 0
                        touch(z, i, a)
                    elif c[i] < z.lo:
                        z.state, z.reclaims = "ACTIVE", z.reclaims + 1
                        z.broke_dir = None
                elif z.broke_dir == "DOWN" and h[i] >= z.lo:
                    if c[i] < z.lo:
                        z.role, z.state, z.flipped = "resistance", "ACTIVE", True
                        z.broke_dir, z.pend_count = None, 0
                        touch(z, i, a)
                    elif c[i] > z.hi:
                        z.state, z.reclaims = "ACTIVE", z.reclaims + 1
                        z.broke_dir = None
        # 2. a swing confirmed at bar i (extreme was bar i-n)
        j = i - n
        if j >= n:
            for role, series, is_swing in (
                ("resistance", h, h[j] > h[j - n:j].max() and h[j] >= h[j + 1:i + 1].max()),
                ("support", l, l[j] < l[j - n:j].min() and l[j] <= l[j + 1:i + 1].min()),
            ):
                if not is_swing:
                    continue
                price = float(series[j])
                z = join(role, price, a)
                if z is None:
                    zones.append(Zone(id=len(zones), role=role, origin_role=role, lo=price, hi=price,
                                      formed_idx=i, touch_idx=[j], last_touch_idx=j))
                else:
                    z.lo, z.hi = min(z.lo, price), max(z.hi, price)
                    touch(z, j, a)
    # zones with a single touch carry no density evidence
    return [z for z in zones if z.touches >= cfg.min_touches]


def zone_report(frame: pd.DataFrame, zones: list[Zone], cfg: ZoneConfig | None = None, price: float | None = None) -> list[dict]:
    cfg = cfg or ZoneConfig()
    atr = _atr(frame, cfg.atr_period)
    times = frame.time.reset_index(drop=True)
    last = len(frame) - 1
    price = float(frame.close.iloc[-1]) if price is None else price
    a = float(atr[last]) if not np.isnan(atr[last]) else None

    def stamp(idx: int | None) -> str | None:
        return None if idx is None else pd.Timestamp(times.iloc[idx]).isoformat()

    rows = []
    for z in zones:
        if z.state == "BROKEN":
            status = "NOT_VALIDATED"
            note = (f"Closed {'above' if z.broke_dir == 'UP' else 'below'} the zone and held {cfg.accept_bars} bars; "
                    f"no retest has confirmed a {'support' if z.broke_dir == 'UP' else 'resistance'} flip yet.")
        elif z.state == "PENDING":
            status = "BREAK_PENDING"
            note = "Closed beyond the zone; waiting for the next close to accept or reject the break."
        elif z.flipped:
            status = "VALIDATED_FLIP"
            note = f"Broke and retested; now {z.role}."
        else:
            status = "VALIDATED"
            note = "Not closed through since it formed."
        if z.reclaims or z.false_breaks:
            note += f" {z.false_breaks} rejected break(s), {z.reclaims} failed breakout(s)."
        mid = (z.lo + z.hi) / 2
        rows.append({
            "id": z.id, "status": status, "validated": status.startswith("VALIDATED"), "role": z.role,
            "origin_role": z.origin_role, "low": round(z.lo, 2), "high": round(z.hi, 2),
            "touches": z.touches, "false_breaks": z.false_breaks, "failed_breakouts": z.reclaims,
            "first_touch": stamp(min(z.touch_idx)), "last_touch": stamp(z.last_touch_idx),
            "broke_at": stamp(z.broke_idx) if z.state == "BROKEN" else None,
            "broke_dir": z.broke_dir if z.state == "BROKEN" else None,
            "distance": round(price - mid, 2), "distance_atr": round((price - mid) / a, 2) if a else None,
            "note": note,
        })
    rows.sort(key=lambda r: (-r["touches"], abs(r["distance"])))
    return rows
