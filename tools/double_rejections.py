"""Double-rejection resistance zones (the user's rule, 6 Dec 2026): where price made 2 swing highs / 2 rejections
at the same level, mark a zone - even when it is small or near other zones (tools/swing_zones.py drops those).

  - swing high = a candle whose high is the highest of SIDE candles on each side
  - the 2nd swing's wick tip comes back into the 1st swing's area: at or above the 1st swing's body top and
    no more than MAX_W above it, after price moved at least AWAY points down in between
  - band: bottom = the higher body top of the two swing candles, top = the lower wick tip of the two,
    kept MIN_W..MAX_W wide (the user's 1 Dec zone 3621.82-3624.25 sat on swings 3627.59/3622.27 and 3624.80)
  - box: from the first swing to END_BARS candles past the second one
Day = IST calendar day. Usage: double_rejections.py YYYY-MM-DD TF OUT.json [END-DATE]
"""
import json
import sqlite3
import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
DATE, TF, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
END_DATE = sys.argv[4] if len(sys.argv) > 4 else DATE
WSCALE = {"M5": 1.0, "M15": 1.0, "M30": 1.2, "H1": 1.6, "H4": 1.85}.get(TF, 1.0)
SCALE = {"M5": 1.0, "M15": 1.0, "M30": 1.4, "H1": 2.0, "H4": 4.0}.get(TF, 1.0)
MAX_W, MIN_W, AWAY = 3.6 * WSCALE, 1.1 * SCALE, 3.0 * SCALE
SIDE = 2
SPREAD = 2.0 * SCALE        # wick tips this close: the top is their average
GAP = 1.0 * SCALE           # a wick this close under a body still rejects at that body
MAX_GAP_H = 12.0          # the two rejections must come within this many hours
END_BARS = {"M5": 18, "M15": 16, "M30": 8, "H1": 4}.get(TF, 4)
IST = pd.Timedelta(hours=5, minutes=30)

c = sqlite3.connect(str(ROOT / "data" / "charts.sqlite3"))
df = pd.DataFrame(c.execute("select t,o,h,l,c from candles where symbol='XAUUSD' and tf=? order by t", (TF,)).fetchall(),
                  columns=["t", "open", "high", "low", "close"])
df["time"] = pd.to_datetime(df.t, unit="s", utc=True)
start = pd.Timestamp(DATE, tz="UTC") - IST
end = pd.Timestamp(END_DATE, tz="UTC") - IST + pd.Timedelta(days=1)
df = df[(df.time >= start - pd.Timedelta(hours=6)) & (df.time < end + pd.Timedelta(hours=24))].reset_index(drop=True)
hi, lo = df.high.values, df.low.values
top = df[["open", "close"]].max(axis=1).values
swings = [i for i in range(SIDE, len(df) - SIDE) if hi[i] == max(hi[i - SIDE:i + SIDE + 1])]

zones = []
for a_i, a in enumerate(swings):
    for b in swings[a_i + 1:]:
        if (df.time[b] - df.time[a]).total_seconds() / 3600 > MAX_GAP_H:
            break
        if not (start <= df.time[b] < end):
            continue
        if min(hi[a], hi[b]) - min(lo[a + 1:b]) < AWAY: # price must leave the level between the rejections
            continue
        bottom, cap = max(top[a], top[b]), min(hi[a], hi[b])
        if bottom <= cap:
            # the wicks overlap above the bodies: top = average of the two wick tips, or the lower tip when the
            # other one sticks out (the user's 30 Nov 3642.20-3645.09 vs 1 Dec 3621.82-3624.25)
            if abs(hi[a] - hi[b]) > MAX_W + (hi[a] - top[a]):
                continue
            z_lo = bottom
            z_hi = (hi[a] + hi[b]) / 2 if abs(hi[a] - hi[b]) <= SPREAD else cap
            z_hi = min(z_hi, z_lo + MAX_W)
        elif bottom - cap <= GAP:
            # a later wick stops just under an earlier swing's body (the user's 30 Nov 3653.53-3655.21):
            # the zone joins that wick tip to the body
            z_lo, z_hi = cap, bottom
        else:
            continue
        if z_hi - z_lo < MIN_W:
            z_lo = z_hi - MIN_W
        e = min(b + END_BARS, len(df) - 1)
        zones.append({"low": round(z_lo, 2), "high": round(z_hi, 2), "side": "resistance",
                      "start": df.time[a].isoformat(), "end": df.time[e].isoformat(), "touches": 2,
                      "kinds": ["double"], "swings": [round(hi[a], 2), round(hi[b], 2)]})
        break

# overlapping double rejections at one level: keep the first (earliest) one
kept = []
for z in zones:
    if all(min(z["high"], k["high"]) - max(z["low"], k["low"]) <= 0 or z["start"] > k["end"] for k in kept):
        kept.append(z)
Path(OUT).write_text(json.dumps({"zones": kept}, indent=1), encoding="utf-8")
for z in kept:
    print(TF, z["low"], z["high"], z["start"][:16], z["end"][:16], "swings", z["swings"])
