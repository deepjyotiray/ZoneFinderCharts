"""Chart zones edited by the user.

The computed touch zones (zone_finder.py) are rebuilt from price on every refresh. This store keeps what the user
did on the chart so it survives those rebuilds and restarts:
  zones    zones the user drew, or computed zones the user moved or resized (stored as the user's own zone);
           a zone with "group": "important" belongs to the separate "Important zones" overlay;
           start_time/end_time are the box's left and right edges (no end_time: runs to the chart's right edge)
  removed  price ranges of computed zones the user deleted; any computed zone mostly inside one stays hidden
File: <data dir>/zones_<SYMBOL>.json, written atomically.
"""
from __future__ import annotations

import json
import math
import os
import re
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MAX_ZONES = 200
MAX_WIDTH_FRACTION = 0.03  # a zone taller than this share of the price is a mistake (100 points on a 3,500 price)
GROUPS = (None, "important")
TIMEFRAMES = ("M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1", "MN1")  # a zone with "tf" shows on that chart timeframe only  # None: the user's own zones ("My zones"); "important": the "Important zones" overlay
OVERLAP_HIDE = 0.5        # a computed zone is hidden when this share of it lies inside a removed range
_LOCK = threading.Lock()
_DIR = Path("data")


def configure(data_dir: Path) -> None:
    global _DIR
    _DIR = Path(data_dir)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _path(symbol: str) -> Path:
    return _DIR / f"zones_{symbol.upper()}.json"


def load(symbol: str) -> dict[str, Any]:
    try:
        data = json.loads(_path(symbol).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    return {"zones": list(data.get("zones") or []), "removed": list(data.get("removed") or [])}


def _save(data: dict[str, Any], symbol: str) -> None:
    path = _path(symbol)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def _range(low: Any, high: Any, price: float | None) -> tuple[float, float]:
    try:
        lo, hi = float(low), float(high)
    except (TypeError, ValueError):
        raise ValueError("low and high must be numbers")
    if not (math.isfinite(lo) and math.isfinite(hi)):
        raise ValueError("low and high must be finite")
    lo, hi = min(lo, hi), max(lo, hi)
    max_width = (price or 4000.0) * MAX_WIDTH_FRACTION
    if lo <= 0 or hi - lo < 0.05 or hi - lo > max_width:
        raise ValueError(f"zone must be positive and 0.05 to {max_width:g} points tall")
    return round(lo, 2), round(hi, 2)


def _time(value: Any) -> str | None:
    if value in (None, ""):
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).astimezone(timezone.utc).isoformat(timespec="seconds")
    except ValueError:
        raise ValueError("start_time must be an ISO time")


def _span(start: Any, end: Any) -> tuple[str | None, str | None]:
    """Start and end of a zone box. No end means the zone runs to the right edge of the chart."""
    start, end = _time(start), _time(end)
    if start and end and end < start:
        start, end = end, start
    return start, end


def _overlap_share(lo: float, hi: float, rlo: float, rhi: float) -> float:
    """Shared height over the taller of the two, so a big deleted box does not hide the small zones inside it."""
    inter = min(hi, rhi) - max(lo, rlo)
    return max(0.0, inter) / max(hi - lo, rhi - rlo, 1e-9)


def apply(op: dict[str, Any], user: str, symbol: str, price: float | None = None) -> dict[str, Any]:
    """One chart edit. ops: add, update (user zone), delete (user zone), remove (computed zone),
    replace (computed zone moved), restore_removed, reset."""
    kind = op.get("op")
    with _LOCK:
        data = load(symbol)
        if kind in ("add", "replace"):
            if len(data["zones"]) >= MAX_ZONES:
                raise ValueError(f"at most {MAX_ZONES} zones")
            lo, hi = _range(op.get("low"), op.get("high"), price)
            if kind == "replace":
                flo, fhi = _range((op.get("from") or {}).get("low"), (op.get("from") or {}).get("high"), price)
                data["removed"].append({"low": flo, "high": fhi, "removed_at": _now(), "by": user, "reason": "moved"})
            group = op.get("group") or None
            if group not in GROUPS:
                raise ValueError("group must be one of: " + ", ".join(g for g in GROUPS if g))
            start, end = _span(op.get("start_time"), op.get("end_time"))
            zone = {"id": uuid.uuid4().hex[:12], "low": lo, "high": hi, "start_time": start, "end_time": end,
                    "color": "#e0b83f", "opacity": 0.16, "locked": False, "hidden": False,
                    "created_at": _now(), "updated_at": _now(), "by": user}
            if group:
                zone["group"] = group
            tf = op.get("tf") or None
            if tf is not None:
                if tf not in TIMEFRAMES:
                    raise ValueError("tf must be one of: " + ", ".join(TIMEFRAMES))
                zone["tf"] = tf
            if op.get("side") in ("support", "resistance"):
                zone["side"] = op["side"]
            if op.get("source") == "algo":   # made by tools/swing_zones.py, now the user's to edit
                zone["source"] = "algo"
            if "color" in op:
                color = str(op["color"]).strip()
                if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
                    raise ValueError("color must be a six-digit hex value")
                zone["color"] = color.lower()
            if "opacity" in op:
                opacity = float(op["opacity"])
                if not math.isfinite(opacity) or not 0 <= opacity <= 1:
                    raise ValueError("opacity must be between 0 and 1")
                zone["opacity"] = opacity
            data["zones"].append(zone)
        elif kind == "update":
            zone = next((z for z in data["zones"] if z["id"] == op.get("id")), None)
            if zone is None:
                raise KeyError("zone not found")
            if "low" in op or "high" in op:
                zone["low"], zone["high"] = _range(op.get("low", zone["low"]), op.get("high", zone["high"]), price)
            if "start_time" in op or "end_time" in op:
                zone["start_time"], zone["end_time"] = _span(op.get("start_time", zone.get("start_time")),
                                                             op.get("end_time", zone.get("end_time")))
            if "color" in op:
                color = str(op["color"]).strip()
                if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
                    raise ValueError("color must be a six-digit hex value")
                zone["color"] = color.lower()
            if "tf" in op:   # null: show on every timeframe
                if op["tf"] is not None and op["tf"] not in TIMEFRAMES:
                    raise ValueError("tf must be one of: " + ", ".join(TIMEFRAMES))
                if op["tf"] is None:
                    zone.pop("tf", None)
                else:
                    zone["tf"] = op["tf"]
            for flag in ("locked", "hidden"):
                if flag in op:
                    if not isinstance(op[flag], bool):
                        raise ValueError(f"{flag} must be true or false")
                    zone[flag] = op[flag]
            if "opacity" in op:
                try:
                    opacity = float(op["opacity"])
                except (TypeError, ValueError) as exc:
                    raise ValueError("opacity must be between 0 and 1") from exc
                if not math.isfinite(opacity) or not 0 <= opacity <= 1:
                    raise ValueError("opacity must be between 0 and 1")
                zone["opacity"] = opacity
            zone["updated_at"], zone["by"] = _now(), user
        elif kind == "delete":
            before = len(data["zones"])
            data["zones"] = [z for z in data["zones"] if z["id"] != op.get("id")]
            if len(data["zones"]) == before:
                raise KeyError("zone not found")
        elif kind == "remove":
            lo, hi = _range(op.get("low"), op.get("high"), price)
            data["removed"].append({"low": lo, "high": hi, "removed_at": _now(), "by": user, "reason": "deleted"})
        elif kind == "restore_removed":
            data["removed"] = []
        elif kind == "reset":   # back to the computed zones only
            data = {"zones": [], "removed": []}
        else:
            raise ValueError("unknown op")
        _save(data, symbol)
        return data


def hidden(zone: dict[str, Any], removed: list[dict[str, Any]]) -> bool:
    """True when a computed zone lies mostly inside a range the user deleted or moved away."""
    return any(_overlap_share(zone["low"], zone["high"], r["low"], r["high"]) >= OVERLAP_HIDE for r in removed)


def merge_into(timeframes: dict[str, Any], frame, price: float, symbol: str) -> list[dict[str, Any]]:
    """Hide deleted computed zones in `timeframes` (in place) and return the user's zones with touches counted on `frame`."""
    from .zone_finder import count_touches
    data = load(symbol)
    for block in timeframes.values():
        block["zones"] = [z for z in block.get("zones", []) if not hidden(z, data["removed"])]
    out = []
    for z in data["zones"]:
        touches, first = count_touches(frame, z["low"], z["high"])
        role = "inside" if z["low"] <= price <= z["high"] else ("support" if price > z["high"] else "resistance")
        out.append({**z, "kind": "manual", "role": role, "touches": touches,
                    "first_touch": z.get("start_time") or first})
    return out
