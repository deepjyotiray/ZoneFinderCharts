"""Save zones made by swing_zones.py onto the chart as "Important zones" (through the running charts server).

Usage: python tools/save_zones.py ZONES.json [--replace]
  --replace   delete every saved zone first (the chart then shows only these)
Zones that overlap (or sit within NEAR points of) an existing zone in both price and time are skipped, so the user's own edits win.
Resistance is drawn dark red, support dark green.
"""
import json
import sys
import urllib.request

NEAR = 2.5   # a zone within this many points of one already on the chart (same time) counts as covered
URL = "http://127.0.0.1:8780/api/v1/zones/edits?symbol=XAUUSD"


def call(op=None):
    req = urllib.request.Request(URL, data=json.dumps(op).encode() if op else None,
                                 headers={"Content-Type": "application/json"}, method="POST" if op else "GET")
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())


def main():
    path, replace = sys.argv[1], "--replace" in sys.argv[2:]
    if replace:
        call({"op": "reset"})
    have = call()["zones"]
    added = 0
    # strongest first, and each zone added counts as "on the chart" for the ones after it (no near-duplicates)
    for z in sorted(json.load(open(path))["zones"], key=lambda z: -z.get("touches", 0)):
        if any(z["low"] <= k["high"] + NEAR and z["high"] >= k["low"] - NEAR and z["start"] <= (k.get("end_time") or "9")
               and z["end"] >= (k.get("start_time") or "") for k in have):
            print(f"skip {z['low']}-{z['high']}: an existing zone already covers it")
            continue
        new = call({"op": "add", "group": "important", "low": z["low"], "high": z["high"],
                    "start_time": z["start"], "end_time": z["end"]})["zones"][-1]
        call({"op": "update", "id": new["id"], "color": "#b71c1c" if z["side"] == "resistance" else "#00695c",
              "opacity": 0.28})
        have.append(new)
        added += 1
    print(f"added {added}; total zones on the chart: {len(call()['zones'])}")


if __name__ == "__main__":
    main()
