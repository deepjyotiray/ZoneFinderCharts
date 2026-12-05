"""Swing-touch zones (the user's rule):
  1. A swing candle's zone runs from its BODY edge to where the wicks of that swing reach on average
     (not the single longest wick).
  2. The zone counts only if price leaves it and a LATER swing (high or low) touches it again.
  3. The box runs from the first swing to the last swing that touched it.
Day = IST calendar day. Usage: swing_zones.py YYYY-MM-DD TF OUT.json [END-DATE] [--ny|--london|--lnny] [--all] [--zz]
  --ny   New York session only   --london  London session only   --all  keep small/choppy zones too   --zz  print the major turns
"""
import sys, sqlite3, json
import numpy as np, pandas as pd
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from charts_service.zone_finder import _rejection_band, _atr

ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
# session only (DST-aware), 08:00-17:00 local time on each date: --ny New York, --london London
# --lnny: London open to New York close (08:00 London - 17:00 New York), the user's 6 Dec "London + New York only"
LNNY = "--lnny" in sys.argv
SESSION = ("America/New_York" if "--ny" in sys.argv else "Europe/London" if "--london" in sys.argv or LNNY else None)
SNAME = "London+NY" if LNNY else {"America/New_York": "NY", "Europe/London": "London"}.get(SESSION)
NY = SESSION is not None
DATE, TF, OUT = ARGS[0], ARGS[1], ARGS[2]
END_DATE = ARGS[3] if len(ARGS) > 3 else DATE   # optional last IST date (inclusive) for a range
# H1 candles are about twice the size of M15 ones, so point-based sizes scale up with the timeframe
SCALE = {"M5": 1.0, "M15": 1.0, "M30": 1.4, "H1": 2.0, "H4": 4.0}.get(TF, 1.0)
MAIN = 2 if TF in ("H1", "H4") else 3   # candles on each side for a zone's first swing
TOUCH = 2                   # candles on each side for a later touching swing
MAX_W = 3.6                 # widest box in points (widths the user accepted)
RANGE_MAX = 15.0            # a "range" is two edge zones at most this far from the middle zone
MIN_W = 1.1               # thinnest box in points (the user's boxes are ~1.1-2 wide)
CLUSTER_H = 5.0            # a wick cluster's wicks must all fall within this many hours
AHEAD_H = 12.0              # hours into the next day a box may keep running
SHELF_MIN = 4               # same-side wicks needed for a "shelf" zone (repeated rejection from one side)
CHOP_SEP = 4.0             # two zones closer than this (points) in a choppy market: keep only the stronger
FLIP_GAP = 2.0              # support + resistance zones this close together merge into one flip zone
EXTEND_H = 24.0             # a box may run this long after its last touch until price closes through it
WEAK_SEP = 3.0             # a once-touched swing zone this close to a stronger zone is dropped          # wick-cluster flips must happen within this many hours
LOOKBACK_H = 6.0           # hours before the day searched for a zone's first swing
MIN_AWAY = 3.0             # price must move at least this far (points) away before a new touch counts
END_BARS = {"M5": 18, "M15": 16, "M30": 8, "H1": 4}.get(TF, 4)            # box runs ~1.5 h past the last touching swing, like the user's corrections
IST = pd.Timedelta(hours=5, minutes=30)
c = sqlite3.connect(str(ROOT / "data" / "charts.sqlite3"))
df = pd.DataFrame(c.execute("select t,o,h,l,c from candles where symbol='XAUUSD' and tf=? order by t", (TF,)).fetchall(),
                  columns=["t", "open", "high", "low", "close"])
df["time"] = pd.to_datetime(df.t, unit="s", utc=True)
start = pd.Timestamp(DATE, tz="UTC") - IST; end = pd.Timestamp(END_DATE, tz="UTC") - IST + pd.Timedelta(days=1)
if NY:   # the session's own window; swings before it still count as a zone's first swing (LOOKBACK_H)
    start = pd.Timestamp(DATE + " 08:00", tz=SESSION).tz_convert("UTC")
    end = pd.Timestamp(END_DATE + " 17:00", tz="America/New_York" if LNNY else SESSION).tz_convert("UTC")
# widest box per timeframe, from the user's boxes: M5/M15 up to ~3.6, H1 ~5.7, H4 ~6.7 (5 Dec H4 edits: 4190-4203
# trimmed to 4196.6-4203.25, new boxes 5.5-6.6 wide) - wider timeframes, but not in proportion to the candles
WSCALE = {"M5": 1.0, "M15": 1.0, "M30": 1.2, "H1": 1.6, "H4": 1.85}.get(TF, 1.0)
MAX_W, MIN_W, MIN_AWAY, WEAK_SEP, RANGE_MAX = (MAX_W * WSCALE, MIN_W * SCALE, MIN_AWAY * SCALE,
                                               WEAK_SEP * SCALE, RANGE_MAX * SCALE)
CHOP_SEP, FLIP_GAP = CHOP_SEP * SCALE, FLIP_GAP * SCALE
BIG_SEP = (7.5 if TF == "M5" else 8.0) * SCALE       # zones closer than this (points), active together: keep only the bigger (wider) one
                            # (M5 7.5, not 8: the user kept 3764-3766 on 4 Dec M5, 7.5 points above 3757-3758)
AHEAD_H = max(AHEAD_H, 24.0)   # read far enough ahead for boxes to run into the next day
upto = df[df.time < end].reset_index(drop=True)
atr = float(_atr(upto, 14)[-1])
# the first swing of a zone may sit on the previous evening; zones still need a touch on the day itself.
# Candles up to AHEAD_H into the next day are read too, so a box can keep running while price keeps touching it.
full = df[df.time < end + pd.Timedelta(hours=AHEAD_H)]
day = full[full.time >= start - pd.Timedelta(hours=LOOKBACK_H)].reset_index(drop=True)
n = len(day)
day0 = int((day.time < start).sum())   # index of the first bar of the requested day
dayN = int((day.time < end).sum())     # first bar after the requested day
if dayN <= day0:   # weekend / holiday: no candles in the requested window
    print(f"{DATE} {TF}: no candles in this window (market closed)")
    json.dump({"atr": 0, "zones": []}, open(OUT, "w"), indent=1)
    sys.exit(0)
h, l, o, cl = (day[k].to_numpy(float) for k in ("high", "low", "open", "close"))
bl, bh = np.minimum(o, cl), np.maximum(o, cl)
print(f"{DATE} {str(SNAME) + ' session (IST ' + (start + IST).strftime('%H:%M') + '-' + (end + IST).strftime('%H:%M') + ')' if NY else 'IST'} {TF}: {n} bars, ATR {atr:.2f}, range {l.min():.2f}-{h.max():.2f}")


def pivots(p):
    lows = [i for i in range(p, n - p) if l[i] <= l[i-p:i+p+1].min()]
    highs = [i for i in range(p, n - p) if h[i] >= h[i-p:i+p+1].max()]
    return lows, highs


main_lows, main_highs = pivots(MAIN)
t_lows, t_highs = pivots(TOUCH)
tol = 0.15 * atr
zones = []
for side, origins in (("support", main_lows), ("resistance", main_highs)):
    for i in origins:
        if i >= dayN:
            continue
        reach = l[i] + 0.4 * atr if side == "support" else h[i] - 0.4 * atr
        bars = [j for j in range(max(0, i - 2), min(n, i + 3)) if (l[j] <= reach if side == "support" else h[j] >= reach)]
        # later swings are matched against the first swing's whole wick-to-body range (capped at 0.8 ATR)
        if side == "resistance":
            lo, hi = max(bh[i], h[i] - 0.8 * atr), h[i]
        else:
            lo, hi = l[i], min(bl[i], l[i] + 0.8 * atr)
        if hi - lo < 0.3:
            mid = (lo + hi) / 2; lo, hi = mid - 0.15, mid + 0.15
        touches, left = [], False
        tsec = day.t.to_numpy()
        for j in range(i + 1, n):
            # later swings anywhere in the rest of the day count (the user extends to the last one)
            # price must leave the zone before a later swing can count as a new touch
            away = max((0.35 if TF in ("H1", "H4") else 0.5) * atr, MIN_AWAY)
            if l[j] > hi + away or h[j] < lo - away:
                left = True
            if not left:
                continue
            if j in t_lows and lo - tol <= l[j] <= hi + tol and bl[j] >= lo - tol:
                touches.append((j, "low")); left = False
            elif j in t_highs and lo - tol <= h[j] <= hi + tol and bh[j] <= hi + tol:
                touches.append((j, "high")); left = False
        if not touches or touches[-1][0] < day0:
            continue
        last = touches[-1][0]
        # final box: covers the wick tips of the first swing and every touching swing, but never
        # reaches past the first swing's body (wick-to-body, as the user draws it)
        tips = [l[i] if side == "support" else h[i]] + [l[j] if k == "low" else h[j] for j, k in touches]
        # outer edge: where most wicks reach (80th/20th percentile), so one extreme wick is left out;
        # inner edge: down to the first swing's body if a later wick reached it, else the wick cluster
        p20, p80 = float(np.percentile(tips, 20)), float(np.percentile(tips, 80))
        if side == "resistance":
            zlo, zhi = min(max(min(tips), bh[i]), p20), p80
        else:
            zlo, zhi = p20, max(min(max(tips), bl[i]), p80)
        # inner edge reaches the BODY: where the candles that wicked into the zone actually closed
        # (support: their body bottoms, resistance: their body tops), averaged, within MAX_W of the wick edge
        near = sorted({k for j in [i] + [t for t, _ in touches] for k in range(max(0, j - 1), min(n, j + 2))})
        if side == "support":
            bodies = [bl[k] for k in near if zlo - tol <= l[k] <= zhi + tol and zlo < bl[k] <= zlo + MAX_W]
            if bodies: zhi = max(zhi, float(np.mean(bodies)))
        else:
            bodies = [bh[k] for k in near if zlo - tol <= h[k] <= zhi + tol and zhi - MAX_W <= bh[k] < zhi]
            if bodies: zlo = min(zlo, float(np.mean(bodies)))
        if zhi - zlo < MIN_W:
            mid = (zlo + zhi) / 2; zlo, zhi = mid - MIN_W / 2, mid + MIN_W / 2
        if zhi - zlo > MAX_W:   # keep the wick (outer) edge, trim toward the body
            if side == "resistance": zlo = zhi - MAX_W
            else: zhi = zlo + MAX_W
        zones.append({"low": round(zlo, 2), "high": round(zhi, 2), "side": side, "i": i, "last": last,
                      "touches": len(touches), "kinds": [k for _, k in touches],
                      "start": day.time[max(0, i - 1)].isoformat(),
                      "end": day.time[min(n - 1, last + END_BARS)].isoformat()})

# Wick-cluster flips: small local highs and lows (1 candle each side) whose wicks keep stopping at the
# same price, first from one side then from the other (>= 2 highs and >= 2 lows within CLUSTER_H hours).
# every candle that leaves a visible wick counts: its high (body below) or its low (body above)
loc_hi = [j for j in range(n) if h[j] - bh[j] >= 0.2]
loc_lo = [j for j in range(n) if bl[j] - l[j] >= 0.2]
tipsall = sorted([(j, h[j], "high") for j in loc_hi] + [(j, l[j], "low") for j in loc_lo])
w = min(2.0 * SCALE, max(1.0 * SCALE, 0.35 * atr))
tsec = day.t.to_numpy()
for j0, p0, k0 in tipsall:
    if j0 >= dayN:
        continue
    grp = [(j, p, k) for j, p, k in tipsall if j >= j0 and abs(p - p0) <= w / 2 and tsec[j] - tsec[j0] <= CLUSTER_H * 3600]
    highs = [g for g in grp if g[2] == "high"]; lows = [g for g in grp if g[2] == "low"]
    first_side = grp[0][2]
    kind = None
    if len(highs) >= 2 and len(lows) >= 2:
        # a flip: the first side's wicks come before the other side's wicks
        other = lows if first_side == "high" else highs
        same = highs if first_side == "high" else lows
        if min(g[0] for g in other) >= sorted(g[0] for g in same)[1]:
            kind = "cluster"
    if kind is None:
        # a shelf: one side's wicks keep stopping at the same price (>= SHELF_MIN), and no candle closes through it
        # shelves may be taller (up to MAX_W): regroup this side's wicks with the wider band
        same = [(j, p, k) for j, p, k in tipsall if k == first_side and j >= j0 and abs(p - p0) <= MAX_W / 2
                and tsec[j] - tsec[j0] <= CLUSTER_H * 3600]
        if len(same) >= SHELF_MIN:
            grp = same
            lo_s, hi_s = min(p for _, p, _ in same), max(p for _, p, _ in same)
            span = range(j0, max(g[0] for g in same) + 1)
            through = any(cl[j] > hi_s for j in span) if first_side == "high" else any(cl[j] < lo_s for j in span)
            if not through:
                kind = "shelf"
    if kind is None or len(grp) > 9:   # 10+ wicks at one price in a few hours = price just ranging there
        continue
    prices = [p for _, p, _ in grp]
    # the user widens cluster/shelf boxes to cover nearly all their wicks (10th-90th percentile)
    zlo, zhi = float(np.percentile(prices, 10)), float(np.percentile(prices, 90))
    if zhi - zlo < MIN_W:
        mid = (zlo + zhi) / 2; zlo, zhi = mid - MIN_W / 2, mid + MIN_W / 2
    last = max(g[0] for g in grp)
    if last < day0:
        continue
    zones.append({"low": round(zlo, 2), "high": round(zhi, 2), "side": "resistance" if first_side == "high" else "support",
                  "i": j0, "last": last, "touches": len(grp) - 1, "kinds": [kind],
                  "start": day.time[max(0, j0 - 1)].isoformat(), "end": day.time[min(n - 1, last + END_BARS)].isoformat()})

# same price and same time -> keep the one with more later touches (then the earlier origin)
# The day's extreme high/low touched only once gives way to a shelf of repeated wicks just inside it
# (the user moved the day-high zone down onto the shelf).
tsec = day.t.to_numpy()
dh, dl = h[day0:dayN].max(), l[day0:dayN].min()
shelves = [z for z in zones if z["kinds"] == ["shelf"]]
def _extreme_once(z):
    if z["touches"] > 1 or z["kinds"][0] in ("cluster", "shelf"):
        return False
    if not (z["high"] >= dh - 3.0 or z["low"] <= dl + 3.0):
        return False
    return any(abs((z["low"] + z["high"]) / 2 - (s["low"] + s["high"]) / 2) <= 8 and s["side"] == z["side"] for s in shelves)
zones = [z for z in zones if not _extreme_once(z)]
zones.sort(key=lambda z: (z["kinds"][0] in ("cluster", "shelf"), -z["touches"], z["i"]))  # swing zones first, clusters fill gaps
picked = []
for z in zones:
    sep = 0.25 * atr  # near-duplicates (almost touching, same time) collapse into the stronger zone
    if any(z["low"] <= p["high"] + sep and z["high"] >= p["low"] - sep and z["i"] <= p["last"] and z["last"] >= p["i"] for p in picked):
        continue
    picked.append(z)
# The user marks range edges, not levels inside a range: drop a zone that sits between a stronger swing
# zone below and one above (each touched >= 2 times) that are active at the same time, within RANGE_MAX points.
def overlap_t(a, b):
    return a["i"] <= b["last"] and a["last"] >= b["i"]


def clean_flip(z):
    """True when the zone rejected from one side (>= 2) and then held from the other side (>= 2), once."""
    lo, hi, roles = z["low"], z["high"], []
    for j in range(z["i"], z["last"] + 1):
        if lo - 0.5 <= l[j] <= hi and bl[j] > hi: roles.append("S")
        elif lo <= h[j] <= hi + 0.5 and bh[j] < lo: roles.append("R")
    blocks = [r for k, r in enumerate(roles) if k == 0 or roles[k-1] != r]
    return len(blocks) == 2 and roles.count(blocks[0]) >= 2 and roles.count(blocks[1]) >= 1
strong = [p for p in picked if p["kinds"][0] not in ("cluster", "shelf") and p["touches"] >= 2]
keep = []
for z in picked:
    below = [p for p in strong if p is not z and p["high"] < z["low"] and overlap_t(p, z) and z["low"] - p["high"] <= RANGE_MAX]
    above = [p for p in strong if p is not z and p["low"] > z["high"] and overlap_t(p, z) and p["low"] - z["high"] <= RANGE_MAX]
    if below and above and z not in strong and not clean_flip(z):
        print(f"  (dropped mid-range {z['low']:.2f}-{z['high']:.2f})")
        continue
    keep.append(z)
picked = keep
# a swing zone touched only once, right next to a stronger zone (>= 3 touches) active within ~4 h, is noise
slack = 4 * 3600
def near_t(a, b):
    return tsec[a["i"]] <= tsec[b["last"]] + slack and tsec[a["last"]] + slack >= tsec[b["i"]]
picked = [z for z in picked if not (z["touches"] <= 1 and z["kinds"][0] not in ("cluster", "shelf") and any(
    p is not z and p["kinds"][0] != "shelf" and p["touches"] >= 3 and near_t(z, p)
    and z["low"] <= p["high"] + WEAK_SEP and z["high"] >= p["low"] - WEAK_SEP for p in picked))]
# Same price, one box right after another (gap <= 2 h): the user draws that as ONE zone. Merge them,
# keeping the price band of the most-touched box and the combined time span.
def _share(a, b):
    inter = min(a["high"], b["high"]) - max(a["low"], b["low"])
    return inter / max(1e-9, min(a["high"] - a["low"], b["high"] - b["low"]))
merged = True
while merged:
    merged = False
    for a in picked:
        for b in picked:
            if a is b or _share(a, b) < 0.25 or a["side"] != b["side"]:
                continue
            gap = max(tsec[a["i"]], tsec[b["i"]]) - min(tsec[a["last"]], tsec[b["last"]])
            if gap > 2 * 3600 and not overlap_t(a, b):
                continue
            keep_band = a if a["touches"] >= b["touches"] else b
            a.update(low=keep_band["low"], high=keep_band["high"], side=keep_band["side"],
                     i=min(a["i"], b["i"]), last=max(a["last"], b["last"]), touches=a["touches"] + b["touches"],
                     kinds=keep_band["kinds"], start=min(a["start"], b["start"]), end=max(a["end"], b["end"]))
            picked.remove(b); merged = True
            break
        if merged:
            break
# Choppy-market cleanup (the user's 23 Nov deletions):
#  - a support zone and a resistance zone almost touching (gap <= FLIP_GAP) and active together = ONE flip zone
#  - otherwise, of two zones within CHOP_SEP points and active together, keep only the stronger (more touches)
def _gap(a, b):
    return max(a["low"], b["low"]) - min(a["high"], b["high"])


def _boxes_meet(a, b):
    """The two drawn boxes overlap in time (support box running into the resistance box = a flip)."""
    return a["start"] <= b["end"] and b["start"] <= a["end"]
changed = True
while changed:
    changed = False
    for a in sorted(picked, key=lambda z: -z["touches"]):
        for b in picked:
            if a is b or not (near_t(a, b) or _boxes_meet(a, b)) or _gap(a, b) > CHOP_SEP:
                continue
            if a["side"] != b["side"] and _gap(a, b) <= FLIP_GAP:
                a.update(low=min(a["low"], b["low"]), high=max(a["high"], b["high"]), i=min(a["i"], b["i"]),
                         last=max(a["last"], b["last"]), touches=a["touches"] + b["touches"],
                         start=min(a["start"], b["start"]), end=max(a["end"], b["end"]), kinds=["flip"])
                if a["high"] - a["low"] > MAX_W * 1.1:   # keep the flip box no taller than ~MAX_W, centred on the meet
                    mid = (a["low"] + a["high"]) / 2; a["low"], a["high"] = mid - MAX_W * 0.55, mid + MAX_W * 0.55
            picked.remove(b); changed = True
            break
        if changed:
            break
# Support shelves and flips sit on the LOWEST band of wicks where price held (the user's 4 Dec M5 edits:
# shelf 3781-3783 moved down to 3779-3780.5, flip 3754-3758 trimmed to 3756.8-3758.4). Read the candle lows
# from the zone's first swing to its last touch, down to MAX_W below the box; the zone is the lowest
# HOLD_W-point band holding >= HOLD_N lows, from its 20th percentile up to its highest low.
# A lone deeper spike is not a band, so it is left out.
HOLD_W, HOLD_N = 2.0 * SCALE, 5
def snap_support(z):
    L = sorted(l[j] for j in range(max(0, z["i"] - MAIN), z["last"] + 1) if z["low"] - MAX_W <= l[j] <= z["high"])
    for s0 in L:
        band = [x for x in L if s0 <= x <= s0 + HOLD_W]
        if len(band) >= HOLD_N:
            lo, hi = float(np.percentile(band, 20)), max(band)
            if hi - lo < MIN_W:
                mid = (lo + hi) / 2; lo, hi = mid - MIN_W / 2, mid + MIN_W / 2
            z["low"], z["high"] = round(lo, 2), round(hi, 2)
            return
for z in picked:
    if z["side"] == "support" and z["kinds"][0] in ("shelf", "flip"):
        snap_support(z)
# Flip zones where support and resistance MEET (the user's 30 Nov / 2 Dec M15 edits: 3629-3630 moved to 3623.8-3626.6,
# 3663.9-3665.4 moved to 3660.1-3663.1, both run on through the retests). Near each zone, find the MAX_W-tall band
# where highs rejected (body below the band top) and, later, lows held (body above the band bottom) -
# or the other way round. The zone becomes that band: from the support lows (20th percentile) to the resistance
# highs (average), and runs to the last touch on either side.
FLIP_R, FLIP_S = 1, 2   # touches needed on the first side and on the side that took over
# a touch: a local high/low (1 candle each side) or a long rejection wick (>= 0.4 ATR)
lh1 = [j for j in range(n) if h[j] >= h[max(0, j - 1):j + 2].max() or h[j] - bh[j] >= 0.4 * atr]
ll1 = [j for j in range(n) if l[j] <= l[max(0, j - 1):j + 2].min() or bl[j] - l[j] >= 0.4 * atr]
def meet(z):
    """A flip: touches on one side, then a CLOSE clearly through the band (breakout), then touches on the other side."""
    a, b = max(0, z["i"] - MAIN), min(n - 1, z["last"] + int(EXTEND_H * 3600 / (tsec[1] - tsec[0])))
    best = None
    for L in np.arange(z["low"] - 2 * MAX_W, z["high"] + 0.01, 0.25):
        top = L + MAX_W
        R = [j for j in lh1 if a <= j <= b and L <= h[j] <= top and bh[j] <= top]
        S = [j for j in ll1 if a <= j <= b and L <= l[j] <= top and bl[j] >= L]
        for first, second, up in ((R, S, True), (S, R, False)):
            if not first or len(second) < FLIP_S:
                continue
            # the breakout: after the first side's first touch, a close beyond the band on the far side
            k0 = first[0]
            brk = next((j for j in range(k0 + 1, b + 1) if (cl[j] > top + MIN_W if up else cl[j] < L - MIN_W)), None)
            if brk is None:
                continue
            f = [j for j in first if j < brk]; s2 = [j for j in second if j > brk]
            sc = (min(len(f), len(s2)), len(f) + len(s2))   # the 24 Nov edit: a clean 6-lows / 4-highs flip wins
            if len(f) >= FLIP_R and len(s2) >= FLIP_S and (best is None or sc > best[0]):
                best = (sc, f if up else s2, s2 if up else f)
    return best
for z in picked:
    # a level 3+ later swings hit from the same side is not moved (the H4 4196.6-4203.25 resistance, 3 highs, was
    # dragged 10 points down onto a 2-highs/1-low flip)
    if z["touches"] >= 3 and len(set(z["kinds"]) & {"high", "low"}) == 1 and set(z["kinds"]) <= {"high", "low"}:
        continue
    m = meet(z)
    if not m:
        continue
    _, R, S = m
    # bottom: where the lows reached (10th percentile); top: the resistance highs, or up to the support
    # candles' bodies if those sit higher (the user's 30 Nov box ran from 3623.8 up to the bodies at 3626.6)
    lo = float(np.percentile([l[j] for j in S], 10))
    hi = max(float(np.mean([h[j] for j in R])), float(np.percentile([bl[j] for j in S], 25)))
    lo, hi = min(lo, hi), max(lo, hi)
    if hi - lo < MIN_W:
        mid = (lo + hi) / 2; lo, hi = mid - MIN_W / 2, mid + MIN_W / 2
    if hi - lo > MAX_W:
        mid = (lo + hi) / 2; lo, hi = mid - MAX_W / 2, mid + MAX_W / 2
    if hi < z["low"] - MAX_W or lo > z["high"] + MAX_W:   # a flip band that far away is another level, not this zone
        continue
    print(f"  (meet {z['low']:.2f}-{z['high']:.2f} -> {lo:.2f}-{hi:.2f}: {len(R)} highs, {len(S)} lows)")
    z.update(low=round(lo, 2), high=round(hi, 2), i=min(z["i"], R[0], S[0]), last=max(z["last"], R[-1], S[-1]))
    if "flip" not in z["kinds"]:
        z["kinds"] = z["kinds"] + ["flip"]
# Clean flips anywhere in the session (the user's 24 Nov edit: support 3560-3562.5 - six lows held, price broke down,
# four highs came back to it - where the finder had no zone). Scan every MAX_W band over the session's prices; a band
# with >= FLIP_MIN touches on EACH side around a breakout becomes a flip zone, if no zone already sits there.
FLIP_MIN = 3
def flip_at(L, a, b):
    top = L + MAX_W
    R = [j for j in lh1 if a <= j <= b and L <= h[j] <= top and bh[j] <= top]
    S = [j for j in ll1 if a <= j <= b and L <= l[j] <= top and bl[j] >= L]
    best = None
    for first, second, up in ((R, S, True), (S, R, False)):
        if not first or not second:
            continue
        brk = next((j for j in range(first[0] + 1, b + 1) if (cl[j] > top + MIN_W if up else cl[j] < L - MIN_W)), None)
        if brk is None or not (day0 <= first[0] < dayN):
            continue
        f = [j for j in first if j < brk]; s2 = [j for j in second if j > brk]
        sc = (min(len(f), len(s2)), len(f) + len(s2))
        if sc[0] >= FLIP_MIN and (best is None or sc > best[0]):
            best = (sc, f if up else s2, s2 if up else f, "support" if up else "resistance")
    return best
fa, fb = max(0, day0 - MAIN), min(n - 1, dayN + int(EXTEND_H * 3600 / (tsec[1] - tsec[0])))
cands = []
for L in np.arange(float(l[day0:dayN].min()), float(h[day0:dayN].max()), 0.25):
    m = flip_at(L, fa, fb)
    if m:
        cands.append((m[0], L, m))
for sc, L, (_, R, S, side) in sorted(cands, key=lambda c: c[0], reverse=True):
    lo = float(np.percentile([l[j] for j in S], 10))
    hi = max(float(np.mean([h[j] for j in R])), float(np.percentile([bl[j] for j in S], 25)))
    lo, hi = min(lo, hi), max(lo, hi)
    if hi - lo < MIN_W:
        mid = (lo + hi) / 2; lo, hi = mid - MIN_W / 2, mid + MIN_W / 2
    if hi - lo > MAX_W:
        mid = (lo + hi) / 2; lo, hi = mid - MAX_W / 2, mid + MAX_W / 2
    i0, last = min(R + S), max(R + S)
    if any(lo <= p["high"] + MIN_W and hi >= p["low"] - MIN_W and i0 <= p["last"] and last >= p["i"] for p in picked):
        continue
    print(f"  (clean flip {lo:.2f}-{hi:.2f}: {len(R)} highs, {len(S)} lows)")
    picked.append({"low": round(lo, 2), "high": round(hi, 2), "side": side, "i": i0, "last": last,
                   "touches": len(R) + len(S), "kinds": ["flip", "clean"], "start": day.time[max(0, i0 - 1)].isoformat(),
                   "end": day.time[min(n - 1, last + END_BARS)].isoformat()})
# Zone edges from the wicks (the user's 5 Dec H4 edits). For a resistance: the outer edge (top) is the AVERAGE of
# the biggest wicks into it (its 3 highest highs: 4207.5, 4202.0, 4200.4 -> 4203.25), the inner edge is where that
# wick cluster starts (its lowest high), joined to the candle bodies if they sit just below it. Support mirrors this.
# The box is no taller than MAX_W, trimmed from the inner side.
def wick_edges(z):
    a, b = max(0, z["i"] - MAIN), min(n - 1, z["last"])
    if z["side"] == "resistance":
        ks = [j for j in range(a, b + 1) if z["low"] - MAX_W <= h[j] <= z["high"] + MAX_W and bh[j] <= z["high"] + tol]
        if len(ks) < 2: return
        tips = sorted((h[j] for j in ks), reverse=True)
        out = float(np.mean(tips[:3])); inner = float(min(t for t in tips if t >= out - 1.25 * MAX_W))
        body = max((bh[j] for j in ks if bh[j] <= inner), default=None)
        if body is not None and inner - body <= MAX_W / 4: inner = body
        lo, hi = inner, out
        if hi - lo > MAX_W: lo = hi - MAX_W
    else:
        ks = [j for j in range(a, b + 1) if z["low"] - MAX_W <= l[j] <= z["high"] + MAX_W and bl[j] >= z["low"] - tol]
        if len(ks) < 2: return
        tips = sorted(l[j] for j in ks)
        out = float(np.mean(tips[:3])); inner = float(max(t for t in tips if t <= out + 1.25 * MAX_W))
        body = min((bl[j] for j in ks if bl[j] >= inner), default=None)
        if body is not None and body - inner <= MAX_W / 4: inner = body
        lo, hi = out, inner
        if hi - lo > MAX_W: hi = lo + MAX_W
    if hi - lo < MIN_W:
        mid = (lo + hi) / 2; lo, hi = mid - MIN_W / 2, mid + MIN_W / 2
    if hi < z["low"] - MAX_W / 2 or lo > z["high"] + MAX_W / 2:   # the wicks lead to another level: keep this one
        return
    z["low"], z["high"] = round(lo, 2), round(hi, 2)
# Box ends (the user's 12-16 Nov M15 edits: 3871-3873 run on from 14 Nov 01:00 to the Monday retests, 16 Nov 13:15):
# a box keeps running while price keeps coming back into it - each return within GAP_H of trading time of the
# previous one, at most EXT_H of trading time - and ends END_H after the last return. Read from all candles
# (weekends have no bars, so a Friday zone runs on into Monday's retests).
GAP_H, EXT_H, END_H = 8.0 * SCALE, 72.0 * SCALE, 2.0 * SCALE   # longer on H1/H4
bar_s = float(df.t.iloc[1] - df.t.iloc[0]) if len(df) > 1 else 900.0
gap_b, ext_b, end_b = (int(x * 3600 / bar_s) for x in (GAP_H, EXT_H, END_H))
DH, DL, DT = df.high.to_numpy(float), df.low.to_numpy(float), df.time
kpos = {t: k for k, t in enumerate(DT)}
for z in picked:
    k0 = kpos[day.time[z["last"]]]
    last_ov = k0
    for k in range(k0 + 1, min(len(df), k0 + ext_b + 1)):
        if DL[k] <= z["high"] and DH[k] >= z["low"]:
            last_ov = k
        elif k - last_ov > gap_b:
            break
    # ... or, if later, where price first closed clearly through it (the earlier rule), at least END_BARS after the last touch
    stop = min(n - 1, z["last"] + int(EXTEND_H * 3600 / bar_s)); endj = stop
    for j in range(z["last"] + 1, stop + 1):
        if cl[j] > z["high"] + MIN_W and z["side"] == "resistance" or cl[j] < z["low"] - MIN_W and z["side"] == "support":
            endj = j; break
    endj = max(endj, min(n - 1, z["last"] + END_BARS))
    z["end"] = max(DT[min(len(df) - 1, last_ov + end_b)], day.time[endj]).isoformat()
# Big zones only (the user's 4 Dec deletions): of zones whose (final) boxes are active at the same time and lie
# within BIG_SEP points of each other, keep the WIDER one. Kept anyway: the zone at the day's own high/low,
# and a resistance sitting right on top of a support (the two edges of a bounce/range, not a duplicate).
def _is_extreme(z):
    return z["high"] >= dh - 5.0 * SCALE or z["low"] <= dl + 5.0 * SCALE
def _edges(z, k):
    lower, upper = (z, k) if z["low"] < k["low"] else (k, z)
    return lower["side"] == "support" and upper["side"] == "resistance" and "flip" not in z["kinds"] + k["kinds"]
kept = []   # (without --all the big-zone filter below decides between close zones, by the size of their turn)
for z in (sorted(picked, key=lambda z: (-(z["high"] - z["low"]), -z["touches"])) if "--all" in sys.argv else picked):
    clash = [k for k in kept if _boxes_meet(z, k) and _gap(z, k) < BIG_SEP and not _edges(z, k)] if "--all" in sys.argv else []
    if clash and not (_is_extreme(z) and all(z["touches"] > k["touches"] for k in clash)):
        print(f"  (dropped small {z['low']:.2f}-{z['high']:.2f}: near bigger {clash[0]['low']:.2f}-{clash[0]['high']:.2f})")
        continue
    kept.append(z)
picked = kept
# Big zones only, nothing inside choppy ranges (the user, 5 Dec: "only big zones; no small zones near big
# ones; no zones in a choppy range"). A big zone holds a MAJOR turn: a zigzag swing that reversed at least
# ZIG_ATR x ATR. Moves smaller than that (the chop inside a range) make no zigzag swing, so their zones go.
# Of big zones within SPACE_ATR x ATR of each other and active together, the one with the bigger turn stays.
ZIG_ATR, SPACE_ATR = 3.0, 2.0
fmt0 = lambda t: (pd.Timestamp(t) + IST).strftime("%d %H:%M")
def zigzag(th):
    piv, kind, ext, k_ext = [], 0, None, 0   # kind +1: tracking a high, -1: tracking a low
    lo_i = hi_i = 0
    for j in range(n):
        if kind >= 0 and h[j] >= h[hi_i]: hi_i = j
        if kind <= 0 and l[j] <= l[lo_i]: lo_i = j
        if kind == 0:
            if h[hi_i] - l[j] >= th and hi_i < j: piv.append((hi_i, h[hi_i], "high")); kind, lo_i = -1, j
            elif h[j] - l[lo_i] >= th and lo_i < j: piv.append((lo_i, l[lo_i], "low")); kind, hi_i = 1, j
        elif kind == 1 and h[hi_i] - l[j] >= th:
            piv.append((hi_i, h[hi_i], "high")); kind, lo_i = -1, j
        elif kind == -1 and h[j] - l[lo_i] >= th:
            piv.append((lo_i, l[lo_i], "low")); kind, hi_i = 1, j
    # size of each turn: the bigger of the legs into and out of it
    out = []
    for k, (j, p, t) in enumerate(piv):
        legs = [abs(p - piv[m][1]) for m in (k - 1, k + 1) if 0 <= m < len(piv)]
        out.append((j, p, t, max(legs) if legs else th))
    return out
zz = zigzag(ZIG_ATR * atr)
if "--zz" in sys.argv:
    for j, p, t, size in zz: print(f"  zz {t:4} {p:.2f} turn {size:.0f} IST {fmt0(day.time[j])}")
tpos = {t.isoformat(): k for k, t in enumerate(day.time)}
for z in picked:
    # any major turn at the zone's price (within MAX_W: the turn is the extreme wick, the zone the average one)
    # up to the box's end counts: an old major low that later holds as resistance is a big level too
    b = tpos.get(z["end"], n - 1)
    turns = [size for j, p, t, size in zz if j <= b and z["low"] - MAX_W <= p <= z["high"] + MAX_W]
    z["react"] = max(turns) if turns else 0.0
big = []
# a clean flip (>= FLIP_MIN touches each side) wins over a nearby zone: the user kept 3560-3562.5 over 3552-3555.5
for z in ([] if "--all" in sys.argv else sorted(picked, key=lambda z: ("clean" not in z["kinds"], -z["react"], -z["touches"]))):
    why = None
    # flips (resistance became support or support became resistance) stay even without a major turn: the user
    # re-drew the H1 flips the filter had dropped (4074-4082, 3864-3874, 3551-3558, 5-24 Nov)
    if z["react"] <= 0 and "flip" not in z["kinds"]:
        why = "no major turn"
    else:
        # flips are never dropped for being near another zone, and never push one out (the user kept 3869-3874
        # next to 3850-3853 and 3551-3556 next to 3562-3566 on H1); spacing applies between other zones only
        near = [] if "flip" in z["kinds"] else [k for k in big if "flip" not in k["kinds"] and _boxes_meet(z, k)
                                                 and _gap(z, k) < min(SPACE_ATR * atr, 2 * MAX_W)]
        if near:
            why = f"near bigger {near[0]['low']:.2f}-{near[0]['high']:.2f}"
    if why:
        print(f"  (not big {z['low']:.2f}-{z['high']:.2f} {z['side']} {z['kinds']}: {why})")
        continue
    big.append(z)
picked = picked if "--all" in sys.argv else big   # --all: every zone, as before 5 Dec
# wick edges last, after the big-zone filter has judged the zones where the swings put them
for z in picked:
    wick_edges(z)   # flips too, on the side they hold now (the 4196.6-4203.25 flip -> 4196.65-4203.31)
    if z["high"] - z["low"] > MAX_W:
        mid = (z["low"] + z["high"]) / 2; z["low"], z["high"] = round(mid - MAX_W / 2, 2), round(mid + MAX_W / 2, 2)
picked.sort(key=lambda z: -z["low"])
# Box starts (the user's 13 Nov / 25 Nov edits: 3904.8 back to 03:15, 3535.2 back to 02:45, before the session):
# the box starts at the EARLIEST swing high/low (TOUCH candles each side) at the zone's price within BACK_H before it.
BACK_H = 18.0   # real hours (not bars: no reaching across a weekend)
for z in picked:
    k1 = kpos[pd.Timestamp(z["start"])] if pd.Timestamp(z["start"]) in kpos else None
    if k1 is None:
        continue
    t0 = pd.Timestamp(z["start"]) - pd.Timedelta(hours=BACK_H)
    for k in range(max(TOUCH, k1 - int(BACK_H * 3600 / bar_s)), k1):
        if DT[k] < t0:
            continue
        hi_sw = DH[k] >= DH[k - TOUCH:k + TOUCH + 1].max() and z["low"] - tol <= DH[k] <= z["high"] + tol
        lo_sw = DL[k] <= DL[k - TOUCH:k + TOUCH + 1].min() and z["low"] - tol <= DL[k] <= z["high"] + tol
        if hi_sw or lo_sw:
            z["start"] = DT[k].isoformat(); break
fmt =lambda s: (pd.Timestamp(s) + IST).strftime("%d %H:%M")
for z in picked:
    print(f'{z["low"]:.2f}-{z["high"]:.2f} w {z["high"]-z["low"]:.2f} {z["side"]:10} touches {z["touches"]} {z["kinds"]} turn {z["react"]:.0f}  IST {fmt(z["start"])} -> {fmt(z["end"])}')
json.dump({"atr": atr, "zones": picked}, open(OUT, "w"), indent=1)
