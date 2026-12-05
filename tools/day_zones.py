"""One day's resistance zones for every timeframe, the way the user asked for them (6 Dec 2026):
  1. tools/swing_zones.py resistance zones (the code's swing-touch zones)
  2. plus tools/double_rejections.py zones (2 swing highs / 2 rejections at one level), except
     - one overlapping in price a kept zone that runs within 3 h of it (the same level twice), or
     - one within 4 pts (x timeframe scale) of a kept zone running within 1 h of it (no small zones crowded
       into a choppy patch; code zones and earlier zones win)
Usage: day_zones.py YYYY-MM-DD OUT.json    (OUT: [[tf, zone], ...] with zone low/high/start/end/kind)
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import pandas as pd

TOOLS = Path(__file__).resolve().parent
TFS = ("M5", "M15", "M30", "H1", "H4")
SCALE = {"M5": 1.0, "M15": 1.0, "M30": 1.4, "H1": 2.0, "H4": 4.0}


def together(a, b, slack_min):
    """True when the two boxes overlap in time, or come within slack_min minutes of each other
    (a negative slack demands at least that much overlap)."""
    start = max(pd.Timestamp(a["start"]), pd.Timestamp(b["start"]))
    end = min(pd.Timestamp(a["end"]), pd.Timestamp(b["end"]))
    return (end - start).total_seconds() >= -slack_min * 60


def pick(tf, code, doubles):
    keep = [dict(z, kind="code") for z in code]
    for z in sorted(doubles, key=lambda z: z["start"]):
        if any(min(z["high"], k["high"]) > max(z["low"], k["low"]) and together(z, k, 180) for k in keep):
            continue
        sep = 4.0 * SCALE[tf]
        if any(together(z, k, 60) and max(0.0, max(z["low"], k["low"]) - min(z["high"], k["high"])) < sep
               for k in keep):
            continue
        keep.append(dict(z, kind="double"))
    return keep


def main():
    day, out = sys.argv[1], sys.argv[2]
    plan = []
    with tempfile.TemporaryDirectory() as tmp:
        for tf in TFS:
            code_out, dbl_out = Path(tmp) / f"code_{tf}.json", Path(tmp) / f"dbl_{tf}.json"
            subprocess.run([sys.executable, str(TOOLS / "swing_zones.py"), day, tf, str(code_out), day],
                           check=True, capture_output=True)
            subprocess.run([sys.executable, str(TOOLS / "double_rejections.py"), day, tf, str(dbl_out), day],
                           check=True, capture_output=True)
            code = [z for z in json.loads(code_out.read_text())["zones"] if z["side"] == "resistance"]
            for z in pick(tf, code, json.loads(dbl_out.read_text())["zones"]):
                plan.append([tf, {k: z[k] for k in ("low", "high", "start", "end", "kind")}])
                print(tf, z["kind"], z["low"], z["high"], z["start"][:16], z["end"][:16])
    Path(out).write_text(json.dumps(plan, indent=1), encoding="utf-8")
    print("total", len(plan))


if __name__ == "__main__":
    main()
