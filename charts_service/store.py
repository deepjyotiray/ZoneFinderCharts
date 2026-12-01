"""SQLite storage for candles, quotes and position overlays.

The service never talks to a broker. A client pushes bars, quotes and positions; this module keeps them.
"""
from __future__ import annotations

import json
import math
import re
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TIMEFRAMES = ("M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1", "MN1")
# Bars served to the chart per timeframe.
SERVE = {"M1": 3000, "M5": 3000, "M15": 2000, "M30": 1500, "H1": 1500, "H4": 600, "D1": 400, "W1": 260, "MN1": 120}
# Bars kept per timeframe (the zone analysis needs more H1/H4 history than the chart shows).
RETAIN = {"M1": 10000, "M5": 10000, "M15": 6000, "M30": 4000, "H1": 3000, "H4": 1500, "D1": 600, "W1": 300, "MN1": 150}
MAX_BARS_PER_REQUEST = 5000
MAX_POSITIONS = 5000
SYMBOL_RE = re.compile(r"^[A-Za-z0-9._-]{1,24}$")
POSITION_STATUSES = ("OPEN", "PENDING", "CLOSED", "CANCELLED")


class ValidationError(ValueError):
    pass


def check_symbol(value: Any) -> str:
    symbol = str(value or "").strip().upper()
    if not SYMBOL_RE.fullmatch(symbol):
        raise ValidationError("symbol must be 1-24 letters, digits, '.', '_' or '-'")
    return symbol


def check_timeframe(value: Any) -> str:
    tf = str(value or "").strip().upper()
    if tf not in TIMEFRAMES:
        raise ValidationError(f"timeframe must be one of {', '.join(TIMEFRAMES)}")
    return tf


def parse_time(value: Any) -> int:
    """Unix seconds from epoch seconds/milliseconds or an ISO-8601 string with an offset (naive = UTC)."""
    if isinstance(value, bool):
        raise ValidationError("invalid time")
    if isinstance(value, (int, float)):
        seconds = float(value)
        if seconds > 1e12:
            seconds /= 1000.0
    else:
        text = str(value or "").strip()
        if not text:
            raise ValidationError("time is required")
        try:
            seconds = float(text)
            if seconds > 1e12:
                seconds /= 1000.0
        except ValueError:
            try:
                parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
            except ValueError as exc:
                raise ValidationError(f"invalid time {text!r}") from exc
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            seconds = parsed.timestamp()
    if not math.isfinite(seconds) or seconds < 0 or seconds > 4_102_444_800:
        raise ValidationError("time out of range")
    return int(seconds)


def iso(seconds: int | float | None) -> str | None:
    if seconds is None:
        return None
    return datetime.fromtimestamp(float(seconds), tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _number(value: Any, name: str, *, positive: bool = False, allow_none: bool = False) -> float | None:
    if value is None or value == "":
        if allow_none:
            return None
        raise ValidationError(f"{name} is required")
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValidationError(f"{name} must be a number") from exc
    if not math.isfinite(number) or (positive and number <= 0):
        raise ValidationError(f"{name} must be a finite number" + (" above zero" if positive else ""))
    return number


class Store:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._db = sqlite3.connect(str(path), check_same_thread=False)
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("PRAGMA synchronous=NORMAL")
        self._db.executescript("""
            CREATE TABLE IF NOT EXISTS candles (
                symbol TEXT NOT NULL, tf TEXT NOT NULL, t INTEGER NOT NULL,
                o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL,
                v REAL NOT NULL DEFAULT 0, forming INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (symbol, tf, t)
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS quotes (
                symbol TEXT PRIMARY KEY, bid REAL, ask REAL, t INTEGER, received REAL, digits INTEGER
            );
            CREATE TABLE IF NOT EXISTS positions (
                source TEXT PRIMARY KEY, body TEXT NOT NULL, updated REAL NOT NULL
            );
        """)
        self.revision = 0   # bumped on every write; used for ETags and cache keys

    def close(self) -> None:
        with self._lock:
            self._db.close()

    # ------------------------------------------------------------------ candles
    def upsert_bars(self, symbol: str, tf: str, bars: list[dict[str, Any]]) -> int:
        if not isinstance(bars, list) or not bars:
            raise ValidationError("bars must be a non-empty list")
        if len(bars) > MAX_BARS_PER_REQUEST:
            raise ValidationError(f"at most {MAX_BARS_PER_REQUEST} bars per request")
        rows = []
        for bar in bars:
            if not isinstance(bar, dict):
                raise ValidationError("each bar must be an object")
            o, h, l, c = (_number(bar.get(k), k, positive=True) for k in ("open", "high", "low", "close"))
            if h < max(o, c, l) or l > min(o, c, h):
                raise ValidationError("bar high/low must contain open and close")
            v = _number(bar.get("volume", 0), "volume", allow_none=True) or 0.0
            rows.append((symbol, tf, parse_time(bar.get("time")), o, h, l, c, max(0.0, v), 1 if bar.get("forming") else 0))
        with self._lock, self._db:
            self._db.executemany(
                "INSERT INTO candles(symbol, tf, t, o, h, l, c, v, forming) VALUES (?,?,?,?,?,?,?,?,?) "
                "ON CONFLICT(symbol, tf, t) DO UPDATE SET o=excluded.o, h=excluded.h, l=excluded.l, "
                "c=excluded.c, v=excluded.v, forming=excluded.forming", rows)
            # Only the newest bar of a series can still be forming.
            newest = self._db.execute("SELECT MAX(t) FROM candles WHERE symbol=? AND tf=?", (symbol, tf)).fetchone()[0]
            self._db.execute("UPDATE candles SET forming=0 WHERE symbol=? AND tf=? AND t<? AND forming=1", (symbol, tf, newest))
            self._db.execute(
                "DELETE FROM candles WHERE symbol=? AND tf=? AND t <= "
                "(SELECT t FROM candles WHERE symbol=? AND tf=? ORDER BY t DESC LIMIT 1 OFFSET ?)",
                (symbol, tf, symbol, tf, RETAIN[tf]))
            self.revision += 1
        return len(rows)

    def bars(self, symbol: str, tf: str, count: int, completed_only: bool = False) -> list[dict[str, Any]]:
        sql = "SELECT t, o, h, l, c, v, forming FROM candles WHERE symbol=? AND tf=?"
        if completed_only:
            sql += " AND forming=0"
        with self._lock:
            rows = self._db.execute(sql + " ORDER BY t DESC LIMIT ?", (symbol, tf, int(count))).fetchall()
        rows.reverse()
        return [{"t": t, "open": o, "high": h, "low": l, "close": c, "volume": v, "forming": bool(f)}
                for t, o, h, l, c, v, f in rows]

    def last_bar_time(self, symbol: str, tf: str) -> int | None:
        with self._lock:
            row = self._db.execute("SELECT MAX(t) FROM candles WHERE symbol=? AND tf=?", (symbol, tf)).fetchone()
        return row[0]

    def symbols(self) -> list[str]:
        with self._lock:
            rows = self._db.execute("SELECT DISTINCT symbol FROM candles UNION SELECT symbol FROM quotes ORDER BY 1").fetchall()
        return [r[0] for r in rows]

    # ------------------------------------------------------------------ quotes
    def set_quote(self, symbol: str, bid: Any, ask: Any, when: Any, digits: Any = None) -> None:
        bid = _number(bid, "bid", positive=True)
        ask = _number(ask, "ask", positive=True, allow_none=True) or bid
        t = parse_time(when) if when not in (None, "") else int(time.time())
        digits = int(digits) if digits not in (None, "") and 0 <= int(digits) <= 8 else None
        with self._lock, self._db:
            self._db.execute(
                "INSERT INTO quotes(symbol, bid, ask, t, received, digits) VALUES (?,?,?,?,?,?) "
                "ON CONFLICT(symbol) DO UPDATE SET bid=excluded.bid, ask=excluded.ask, t=excluded.t, "
                "received=excluded.received, digits=excluded.digits", (symbol, bid, ask, t, time.time(), digits))
            self.revision += 1

    def quote(self, symbol: str, stale_after: float = 180.0) -> dict[str, Any] | None:
        with self._lock:
            row = self._db.execute("SELECT bid, ask, t, received, digits FROM quotes WHERE symbol=?", (symbol,)).fetchone()
        if row is None:
            return None
        bid, ask, t, received, digits = row
        age = max(0.0, time.time() - t)
        return {"symbol": symbol, "bid": bid, "ask": ask, "spread": round(ask - bid, 5), "tick_time": iso(t),
                "stale": age > stale_after, "stale_seconds": round(age), "digits": digits,
                "received_at": iso(received)}

    def price(self, symbol: str) -> float | None:
        with self._lock:
            row = self._db.execute("SELECT bid FROM quotes WHERE symbol=?", (symbol,)).fetchone()
            if row:
                return float(row[0])
            row = self._db.execute("SELECT c FROM candles WHERE symbol=? ORDER BY t DESC LIMIT 1", (symbol,)).fetchone()
        return float(row[0]) if row else None

    # ------------------------------------------------------------------ positions
    def set_positions(self, source: str, positions: list[dict[str, Any]]) -> int:
        if not re.fullmatch(r"[A-Za-z0-9._-]{1,40}", source or ""):
            raise ValidationError("source must be 1-40 letters, digits, '.', '_' or '-'")
        if not isinstance(positions, list) or len(positions) > MAX_POSITIONS:
            raise ValidationError(f"positions must be a list of at most {MAX_POSITIONS}")
        clean = [self._position(p) for p in positions]
        with self._lock, self._db:
            self._db.execute(
                "INSERT INTO positions(source, body, updated) VALUES (?,?,?) "
                "ON CONFLICT(source) DO UPDATE SET body=excluded.body, updated=excluded.updated",
                (source, json.dumps(clean, separators=(",", ":")), time.time()))
            self.revision += 1
        return len(clean)

    @staticmethod
    def _position(raw: Any) -> dict[str, Any]:
        if not isinstance(raw, dict):
            raise ValidationError("each position must be an object")
        side = str(raw.get("side", "")).upper()
        status = str(raw.get("status", "")).upper()
        if side not in ("BUY", "SELL"):
            raise ValidationError("position side must be BUY or SELL")
        if status not in POSITION_STATUSES:
            raise ValidationError(f"position status must be one of {', '.join(POSITION_STATUSES)}")
        out: dict[str, Any] = {
            "id": str(raw.get("id", ""))[:80], "symbol": check_symbol(raw.get("symbol")), "side": side, "status": status,
            "volume": _number(raw.get("volume", 0), "volume", allow_none=True) or 0.0,
            "entry": _number(raw.get("entry"), "entry", positive=True, allow_none=True),
            "stop": _number(raw.get("stop"), "stop", positive=True, allow_none=True),
            "target": _number(raw.get("target"), "target", positive=True, allow_none=True),
            "exit_price": _number(raw.get("exit_price"), "exit_price", positive=True, allow_none=True),
            "current": _number(raw.get("current"), "current", positive=True, allow_none=True),
            "profit": _number(raw.get("profit"), "profit", allow_none=True),
            "label": str(raw.get("label", ""))[:60],
        }
        for key in ("opened_at", "closed_at"):
            out[key] = iso(parse_time(raw[key])) if raw.get(key) not in (None, "") else None
        return out

    def positions(self, symbol: str | None = None) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._db.execute("SELECT body FROM positions ORDER BY source").fetchall()
        out: list[dict[str, Any]] = []
        for (body,) in rows:
            out.extend(p for p in json.loads(body) if symbol is None or p["symbol"] == symbol)
        return out
