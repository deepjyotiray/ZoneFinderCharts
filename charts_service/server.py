"""HTTP server: the chart web page and its JSON API. Standard library only (plus pandas/numpy for zone analysis).

Endpoints (all JSON; `Authorization: Bearer <CHARTS_INGEST_TOKEN>` or a login cookie unless noted):
  GET  /healthz                                   no auth
  POST /api/v1/login            {password}        sets the session cookie
  POST /api/v1/logout
  GET  /api/v1/session                            {authenticated, anonymous}
  GET  /api/v1/symbols
  GET  /api/v1/chart?symbol=&tail=                candles for every timeframe plus the latest quote
  GET  /api/v1/quote?symbol=
  GET  /api/v1/zones?symbol=                      touch-density zones (computed from the stored candles)
  GET  /api/v1/zones/validated?symbol=            support/resistance zones with breakout validation
  GET  /api/v1/zones/algo?symbol=&tf=             zones from tools/swing_zones.py for that timeframe (recomputed per new candle)
  GET  /api/v1/zones/edits?symbol=                the user's drawn / removed zones
  POST /api/v1/zones/edits?symbol=                {op: add|update|delete|remove|replace|restore_removed|reset, ...}
  GET  /api/v1/positions?symbol=
  PUT  /api/v1/candles          bearer only       {symbol, timeframe, bars: [{time, open, high, low, close, volume, forming}]}
  PUT  /api/v1/quote            bearer only       {symbol, bid, ask, time, digits}
  PUT  /api/v1/positions        bearer only       {source, positions: [...]}  (replaces everything from that source)
"""
from __future__ import annotations

import gzip
import hashlib
import hmac
import json
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import analysis, zone_store
from .config import Settings, load_settings, validate
from .store import SERVE, TIMEFRAMES, Store, ValidationError, check_symbol, check_timeframe, iso

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
MAX_BODY = 8 * 1024 * 1024
SESSION_SECONDS = 14 * 24 * 3600
COOKIE = "charts_session"

_cache: dict[tuple, tuple[float, bytes]] = {}
_cache_lock = threading.Lock()
_failed_logins: dict[str, list[float]] = {}


def cached(key: tuple, ttl: float, producer) -> bytes:
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    body = json.dumps(producer(), separators=(",", ":")).encode("utf-8")
    with _cache_lock:
        _cache[key] = (now, body)
        if len(_cache) > 64:
            for stale in sorted(_cache, key=lambda k: _cache[k][0])[:16]:
                _cache.pop(stale, None)
    return body


# Algo zones: chart timeframe -> the timeframe the finder runs on, and how many days back it reads.
ALGO_TF = {"M1": "M5", "M5": "M5", "M15": "M15", "M30": "M30", "H1": "H1", "H4": "H4"}
ALGO_DAYS = {"M5": 5, "M15": 10, "M30": 20, "H1": 30, "H4": 60}
ALGO_DATES = ("2026-11-25", "2026-11-25")   # the user, 6 Dec: only 25 Nov resistance zones; None = last ALGO_DAYS
ALGO_SESSION = []   # whole day (the user draws zones outside London+NY too, 26 Nov); ["--lnny"] = London+NY only
ALGO_SIDES = {"resistance"}   # the user, 6 Dec: "only make resistance" - add "support" to bring support zones back
FINDER = Path(__file__).resolve().parent.parent / "tools" / "swing_zones.py"
_algo_locks: dict[tuple, threading.Lock] = {}


def algo_zone_payload(symbol: str, tf: str, last_t: int) -> dict:
    """Run tools/swing_zones.py over the last ALGO_DAYS[tf] days (IST calendar days, the finder's own unit)."""
    import subprocess
    import sys
    import tempfile
    from datetime import datetime, timedelta, timezone
    if symbol.upper() != "XAUUSD":   # the finder reads XAUUSD candles only
        return {"symbol": symbol, "tf": tf, "zones": []}
    with _cache_lock:
        lock = _algo_locks.setdefault((symbol, tf), threading.Lock())
    with lock:
        end = (datetime.fromtimestamp(last_t, timezone.utc) + timedelta(hours=5, minutes=30)).date()
        start = end - timedelta(days=ALGO_DAYS[tf] - 1)
        if ALGO_DATES:   # a fixed IST date range instead of the rolling window
            start, end = (datetime.fromisoformat(d).date() for d in ALGO_DATES)
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "zones.json"
            run = subprocess.run([sys.executable, str(FINDER), start.isoformat(), tf, str(out), end.isoformat(), *ALGO_SESSION],
                                 cwd=str(FINDER.parent.parent), capture_output=True, text=True, timeout=180)
            if run.returncode != 0 or not out.exists():
                raise ApiError(500, f"zone finder failed: {(run.stderr or run.stdout).strip()[-300:]}")
            found = json.loads(out.read_text(encoding="utf-8"))
    zones = [{"low": z["low"], "high": z["high"], "side": z["side"], "start": z["start"], "end": z["end"],
              "touches": z.get("touches", 0), "flip": "flip" in z.get("kinds", [])} for z in found.get("zones", [])
             if z["side"] in ALGO_SIDES]
    return {"symbol": symbol, "tf": tf, "from": start.isoformat(), "to": end.isoformat(), "zones": zones}


def make_session(secret: str, ttl: int = SESSION_SECONDS) -> str:
    expires = str(int(time.time()) + ttl)
    sig = hmac.new(secret.encode(), expires.encode(), hashlib.sha256).hexdigest()
    return f"{expires}.{sig}"


def read_session(secret: str, token: str | None) -> bool:
    try:
        expires, sig = (token or "").split(".", 1)
        good = hmac.new(secret.encode(), expires.encode(), hashlib.sha256).hexdigest()
        return hmac.compare_digest(sig, good) and int(expires) > time.time()
    except ValueError:
        return False


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


class Handler(SimpleHTTPRequestHandler):
    settings: Settings
    store: Store

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def log_message(self, fmt, *args):  # keep request noise out of the service log
        pass

    def end_headers(self) -> None:
        # Apply browser security policy to static chart assets as well as API
        # responses. SimpleHTTPRequestHandler serves the page without going
        # through _send(), so this must live at the common header boundary.
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", f"frame-ancestors {self.settings.frame_ancestors}")
        if not self.path.startswith("/api/"):
            # the page and its scripts: browsers must re-check (cheap 304) so chart changes show without a hard reload
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    # ------------------------------------------------------------------ helpers
    def _client_ip(self) -> str:
        return self.headers.get("CF-Connecting-IP") or self.client_address[0]

    def _send(self, status: int, body: bytes, content_type: str = "application/json", headers: dict[str, str] | None = None) -> None:
        if len(body) > 1024 and "gzip" in self.headers.get("Accept-Encoding", "") and content_type.startswith(("application/json", "text/", "application/javascript")):
            body = gzip.compress(body, 5)
            headers = {**(headers or {}), "Content-Encoding": "gzip"}
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        if self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status: int, payload, headers: dict[str, str] | None = None) -> None:
        self._send(status, json.dumps(payload, separators=(",", ":")).encode("utf-8"), headers=headers)

    def _bearer(self) -> bool:
        header = self.headers.get("Authorization", "")
        token = header[7:] if header.startswith("Bearer ") else ""
        return bool(token) and bool(self.settings.ingest_token) and hmac.compare_digest(token, self.settings.ingest_token)

    def _cookie_session(self) -> bool:
        cookies = self.headers.get("Cookie", "")
        for part in cookies.split(";"):
            name, _, value = part.strip().partition("=")
            if name == COOKIE:
                return read_session(self.settings.secret, value)
        return False

    def _can_read(self) -> bool:
        return self.settings.allow_anonymous or self._bearer() or self._cookie_session()

    def _same_origin(self) -> bool:
        """Cookie-authenticated writes must come from this site (SameSite=None cookies allow embedding)."""
        origin = self.headers.get("Origin")
        if not origin:
            return True
        return urlparse(origin).netloc == self.headers.get("Host", "")

    def _require_read(self) -> None:
        if not self._can_read():
            raise ApiError(401, "authentication required")

    def _require_edit(self) -> str:
        if self._bearer():
            return "api"
        if self.settings.allow_anonymous:
            return "web"
        if self._cookie_session():
            if not self._same_origin():
                raise ApiError(403, "cross-site request refused")
            return "web"
        raise ApiError(401, "authentication required")

    def _require_ingest(self) -> None:
        if not self._bearer():
            raise ApiError(401, "bearer token required")

    def _body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ApiError(400, "bad Content-Length")
        if length <= 0 or length > MAX_BODY:
            raise ApiError(400 if length <= 0 else 413, "request body missing or too large")
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise ApiError(400, "body must be JSON")
        if not isinstance(body, dict):
            raise ApiError(400, "body must be a JSON object")
        return body

    @staticmethod
    def _symbol(query: dict) -> str:
        try:
            return check_symbol((query.get("symbol") or [""])[0])
        except ValidationError as exc:
            raise ApiError(400, str(exc))

    def _dispatch(self, method: str) -> None:
        parsed = urlparse(self.path)
        path, query = parsed.path, parse_qs(parsed.query)
        try:
            if path == "/healthz" and method == "GET":
                return self._json(200, {"ok": True})
            if not path.startswith("/api/v1/"):
                if method == "GET" or method == "HEAD":
                    return SimpleHTTPRequestHandler.do_GET(self)
                raise ApiError(405, "method not allowed")
            route = (method, path[len("/api/v1"):])
            handler = self._routes().get(route)
            if handler is None:
                raise ApiError(404, "not found")
            return handler(query)
        except ApiError as exc:
            self._json(exc.status, {"error": exc.message})
        except analysis.NoData as exc:
            self._json(404, {"error": str(exc)})
        except (ValidationError, ValueError, KeyError) as exc:
            self._json(400, {"error": str(exc).strip("'")})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:  # noqa: BLE001 - never leak internals to a client
            import traceback
            traceback.print_exc()
            self._json(500, {"error": "internal error"})

    def do_GET(self):
        self._dispatch("GET")

    def do_HEAD(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PUT(self):
        self._dispatch("PUT")

    # ------------------------------------------------------------------ routes
    def _routes(self):
        return {
            ("POST", "/login"): self.login, ("POST", "/logout"): self.logout, ("GET", "/session"): self.session,
            ("GET", "/symbols"): self.symbols, ("GET", "/chart"): self.chart, ("GET", "/quote"): self.quote,
            ("GET", "/zones"): self.zones, ("GET", "/zones/validated"): self.validated_zones, ("GET", "/zones/algo"): self.algo_zones,
            ("GET", "/zones/edits"): self.zone_edits_get, ("POST", "/zones/edits"): self.zone_edits_post,
            ("GET", "/positions"): self.positions_get,
            ("PUT", "/candles"): self.put_candles, ("PUT", "/quote"): self.put_quote, ("PUT", "/positions"): self.put_positions,
        }

    def login(self, query):
        ip = self._client_ip()
        now = time.time()
        recent = [t for t in _failed_logins.get(ip, []) if now - t < 60]
        if len(recent) >= 5:
            raise ApiError(429, "too many attempts, wait a minute")
        password = str(self._body().get("password", ""))
        expected = self.settings.view_password
        if not expected or not hmac.compare_digest(password.encode(), expected.encode()):
            recent.append(now)
            _failed_logins[ip] = recent
            raise ApiError(401, "wrong password")
        _failed_logins.pop(ip, None)
        flags = "; Secure; SameSite=None" if self.settings.secure_cookie else "; SameSite=Lax"
        cookie = f"{COOKIE}={make_session(self.settings.secret)}; Path=/; Max-Age={SESSION_SECONDS}; HttpOnly{flags}"
        self._json(200, {"authenticated": True}, headers={"Set-Cookie": cookie})

    def logout(self, query):
        flags = "; Secure; SameSite=None" if self.settings.secure_cookie else "; SameSite=Lax"
        self._json(200, {"authenticated": False}, headers={"Set-Cookie": f"{COOKIE}=; Path=/; Max-Age=0; HttpOnly{flags}"})

    def session(self, query):
        self._json(200, {"authenticated": self._can_read(), "anonymous": self.settings.allow_anonymous})

    def symbols(self, query):
        self._require_read()
        self._json(200, {"symbols": self.store.symbols()})

    def _feed(self, symbol: str) -> dict:
        quote = self.store.quote(symbol)
        if quote:
            return quote
        last = self.store.bars(symbol, "M1", 1)
        if not last:
            return {"symbol": symbol, "bid": None, "ask": None, "tick_time": None, "stale": True}
        return {"symbol": symbol, "bid": last[0]["close"], "ask": last[0]["close"], "tick_time": iso(last[0]["t"]),
                "stale": True, "stale_seconds": round(time.time() - last[0]["t"])}

    def chart(self, query):
        self._require_read()
        symbol = self._symbol(query)
        tail = (query.get("tail") or [""])[0]
        tail_n = int(tail) if tail.isdigit() else 0
        if tail_n > 500:
            raise ApiError(400, "tail must be at most 500")
        etag = f'"{self.store.revision}-{symbol}-{tail_n}"'
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.end_headers()
            return
        charts = {}
        for tf in TIMEFRAMES:
            rows = self.store.bars(symbol, tf, tail_n or SERVE[tf])
            if rows:
                charts[tf] = [{"time": iso(r["t"]), "open": r["open"], "high": r["high"], "low": r["low"], "close": r["close"],
                               "volume": r["volume"], **({"forming": True} if r["forming"] else {})} for r in rows]
        if not charts:
            raise ApiError(404, f"no candles stored for {symbol}")
        self._json(200, {"symbol": symbol, "generated_at": iso(time.time()), "feed": self._feed(symbol), "charts": charts,
                         "tail": tail_n or None}, headers={"ETag": etag})

    def quote(self, query):
        self._require_read()
        symbol = self._symbol(query)
        self._json(200, self._feed(symbol))

    def zones(self, query):
        self._require_read()
        symbol = self._symbol(query)
        edits = json.dumps(zone_store.load(symbol), sort_keys=True)
        body = cached(("zones", symbol, hashlib.sha1(edits.encode()).hexdigest()), 30,
                      lambda: analysis.finder_payload(self.store, symbol, self.settings.session_offset_hours))
        self._send(200, body)

    def validated_zones(self, query):
        self._require_read()
        symbol = self._symbol(query)
        self._send(200, cached(("validated", symbol), 60, lambda: analysis.zones_payload(self.store, symbol)))

    def algo_zones(self, query):
        """Zones made by the swing-zone finder (tools/swing_zones.py) for the chart's timeframe, recomputed when a new
        candle of that timeframe closes. The user wants every zone on the chart to come from this code."""
        self._require_read()
        symbol = self._symbol(query)
        tf = (query.get("tf") or ["M15"])[0].upper()
        check_timeframe(tf)
        use_tf = ALGO_TF.get(tf, "H4")
        last = self.store.bars(symbol, use_tf, 1)
        if not last:
            raise ApiError(404, f"no {use_tf} candles stored for {symbol}")
        key = ("algo", symbol, use_tf, int(last[0]["t"]))
        self._send(200, cached(key, 3600, lambda: algo_zone_payload(symbol, use_tf, int(last[0]["t"]))))

    def zone_edits_get(self, query):
        self._require_read()
        self._json(200, zone_store.load(self._symbol(query)))

    def zone_edits_post(self, query):
        user = self._require_edit()
        symbol = self._symbol(query)
        try:
            data = zone_store.apply(self._body(), user, symbol, self.store.price(symbol))
        except KeyError as exc:
            raise ApiError(404, str(exc).strip("'"))
        with _cache_lock:
            for key in [k for k in _cache if k[0] == "zones" and k[1] == symbol]:
                _cache.pop(key, None)
        self._json(200, data)

    def positions_get(self, query):
        self._require_read()
        symbol = (query.get("symbol") or [None])[0]
        self._json(200, {"positions": self.store.positions(check_symbol(symbol) if symbol else None)})

    def put_candles(self, query):
        self._require_ingest()
        body = self._body()
        count = self.store.upsert_bars(check_symbol(body.get("symbol")), check_timeframe(body.get("timeframe")), body.get("bars"))
        self._json(200, {"stored": count})

    def put_quote(self, query):
        self._require_ingest()
        body = self._body()
        self.store.set_quote(check_symbol(body.get("symbol")), body.get("bid"), body.get("ask"), body.get("time"), body.get("digits"))
        self._json(200, {"ok": True})

    def put_positions(self, query):
        self._require_ingest()
        body = self._body()
        count = self.store.set_positions(str(body.get("source", "default")), body.get("positions"))
        self._json(200, {"stored": count})


class ChartsServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def build_server(settings: Settings, store: Store | None = None) -> ChartsServer:
    zone_store.configure(settings.data_dir)
    handler = type("BoundHandler", (Handler,), {"settings": settings, "store": store or Store(settings.db_path)})
    return ChartsServer((settings.host, settings.port), handler)


def main() -> None:
    settings = load_settings()
    problems = validate(settings)
    if problems:
        raise SystemExit("Refusing to start:\n  " + "\n  ".join(problems))
    server = build_server(settings)
    print(f"charts listening on http://{settings.host}:{settings.port}  data={settings.data_dir}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
