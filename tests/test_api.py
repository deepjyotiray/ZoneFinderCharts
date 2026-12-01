import json
import math
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from dataclasses import replace
from pathlib import Path

from charts_service import server
from charts_service.config import Settings, validate
from charts_service.store import SERVE, Store, ValidationError, parse_time

TOKEN = "t" * 32
STEP = {"M1": 60, "M5": 300, "M15": 900, "M30": 1800, "H1": 3600, "H4": 14400, "D1": 86400, "W1": 604800, "MN1": 2592000}


def synthetic(tf, count, end):
    """Deterministic wavy prices around 3,700 so swing zones exist."""
    step = STEP[tf]
    bars = []
    for i in range(count):
        t = end - (count - 1 - i) * step
        mid = 3700 + 25 * math.sin(i / 9.0) + 8 * math.sin(i / 3.1)
        bars.append({"time": t, "open": mid - 1, "high": mid + 3, "low": mid - 3, "close": mid + 1, "volume": 100})
    return bars


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        data = Path(self.tmp.name)
        self.settings = Settings(host="127.0.0.1", port=0, data_dir=data, ingest_token=TOKEN, view_password="open sesame",
                                 secret="s" * 32, allow_anonymous=False, session_offset_hours=2.0, secure_cookie=False,
                                 frame_ancestors="'self'")
        self.store = Store(data / "t.sqlite3")
        self.httpd = server.build_server(self.settings, self.store)
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        server._cache.clear()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.store.close()
        self.tmp.cleanup()

    def call(self, method, path, body=None, token=None, cookie=None, headers=None):
        req = urllib.request.Request(self.base + path, method=method, data=None if body is None else json.dumps(body).encode())
        if body is not None:
            req.add_header("Content-Type", "application/json")
        if token:
            req.add_header("Authorization", f"Bearer {token}")
        if cookie:
            req.add_header("Cookie", cookie)
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=20) as res:
                return res.status, json.loads(res.read() or b"{}"), res.headers
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read() or b"{}"), err.headers

    def seed(self, symbol="GOLD", tfs=("M1", "M5", "M15", "H1", "H4", "D1")):
        end = int(time.time()) // 60 * 60
        counts = {"M1": 400, "M5": 900, "M15": 800, "M30": 100, "H1": 800, "H4": 700, "D1": 450, "W1": 60, "MN1": 20}
        for tf in tfs:
            bars = synthetic(tf, counts[tf], end - end % STEP[tf])
            bars[-1]["forming"] = True
            status, _, _ = self.call("PUT", "/api/v1/candles", {"symbol": symbol, "timeframe": tf, "bars": bars}, token=TOKEN)
            self.assertEqual(status, 200)
        self.call("PUT", "/api/v1/quote", {"symbol": symbol, "bid": 3701.5, "ask": 3701.9, "time": time.time()}, token=TOKEN)


class AuthTests(Base):
    def test_everything_but_health_and_session_needs_auth(self):
        self.assertEqual(self.call("GET", "/healthz")[0], 200)
        self.assertEqual(self.call("GET", "/api/v1/session")[1]["authenticated"], False)
        for path in ("/api/v1/symbols", "/api/v1/chart?symbol=GOLD", "/api/v1/zones?symbol=GOLD", "/api/v1/positions"):
            self.assertEqual(self.call("GET", path)[0], 401, path)
        self.assertEqual(self.call("POST", "/api/v1/zones/edits?symbol=GOLD", {"op": "reset"})[0], 401)

    def test_ingest_needs_the_bearer_token_not_a_login(self):
        status, _, headers = self.call("POST", "/api/v1/login", {"password": "open sesame"})
        self.assertEqual(status, 200)
        cookie = headers["Set-Cookie"].split(";")[0]
        body = {"symbol": "GOLD", "bid": 1, "ask": 1}
        self.assertEqual(self.call("PUT", "/api/v1/quote", body, cookie=cookie)[0], 401)
        self.assertEqual(self.call("PUT", "/api/v1/quote", body, token="wrong")[0], 401)
        self.assertEqual(self.call("GET", "/api/v1/symbols", cookie=cookie)[0], 200)

    def test_wrong_password_and_lockout(self):
        server._failed_logins.clear()
        for _ in range(5):
            self.assertEqual(self.call("POST", "/api/v1/login", {"password": "nope"})[0], 401)
        self.assertEqual(self.call("POST", "/api/v1/login", {"password": "open sesame"})[0], 429)
        server._failed_logins.clear()

    def test_cross_site_cookie_write_refused(self):
        _, _, headers = self.call("POST", "/api/v1/login", {"password": "open sesame"})
        cookie = headers["Set-Cookie"].split(";")[0]
        status, out, _ = self.call("POST", "/api/v1/zones/edits?symbol=GOLD", {"op": "reset"}, cookie=cookie,
                                   headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 403, out)
        self.assertEqual(self.call("POST", "/api/v1/zones/edits?symbol=GOLD", {"op": "reset"}, cookie=cookie)[0], 200)

    def test_refuses_to_start_without_secrets(self):
        self.assertEqual(validate(self.settings), [])
        self.assertEqual(len(validate(replace(self.settings, ingest_token="short", view_password=""))), 2)
        self.assertEqual(len(validate(replace(self.settings, view_password="", allow_anonymous=True))), 0)


class DataTests(Base):
    def test_chart_roundtrip_tail_and_forming(self):
        self.seed()
        status, out, headers = self.call("GET", "/api/v1/chart?symbol=GOLD", token=TOKEN)
        self.assertEqual(status, 200)
        self.assertEqual(set(out["charts"]), {"M1", "M5", "M15", "H1", "H4", "D1"})
        self.assertTrue(out["charts"]["M5"][-1]["forming"])
        self.assertNotIn("forming", out["charts"]["M5"][-2])
        self.assertEqual(out["feed"]["bid"], 3701.5)
        self.assertFalse(out["feed"]["stale"])
        self.assertLessEqual(len(out["charts"]["M1"]), SERVE["M1"])
        self.assertTrue(out["charts"]["M5"][0]["time"].endswith("Z"))
        status, tail, _ = self.call("GET", "/api/v1/chart?symbol=GOLD&tail=3", token=TOKEN)
        self.assertEqual(len(tail["charts"]["M5"]), 3)
        self.assertEqual(tail["charts"]["M5"][-1], out["charts"]["M5"][-1])
        self.assertEqual(self.call("GET", "/api/v1/chart?symbol=GOLD&tail=9999", token=TOKEN)[0], 400)
        self.assertEqual(self.call("GET", "/api/v1/chart?symbol=NOPE", token=TOKEN)[0], 404)
        self.assertEqual(self.call("GET", "/api/v1/symbols", token=TOKEN)[1]["symbols"], ["GOLD"])

    def test_new_bar_closes_the_previous_forming_bar(self):
        t = int(time.time()) // 60 * 60
        bar = lambda ts, forming: {"time": ts, "open": 10, "high": 12, "low": 9, "close": 11, "forming": forming}
        self.call("PUT", "/api/v1/candles", {"symbol": "X", "timeframe": "M1", "bars": [bar(t, True)]}, token=TOKEN)
        self.call("PUT", "/api/v1/candles", {"symbol": "X", "timeframe": "M1", "bars": [bar(t, False), bar(t + 60, True)]}, token=TOKEN)
        rows = self.store.bars("X", "M1", 10)
        self.assertEqual([r["forming"] for r in rows], [False, True])

    def test_bad_input_is_rejected(self):
        t = int(time.time())
        good = {"time": t, "open": 10, "high": 12, "low": 9, "close": 11}
        cases = [
            {"symbol": "bad symbol!", "timeframe": "M1", "bars": [good]},
            {"symbol": "X", "timeframe": "M2", "bars": [good]},
            {"symbol": "X", "timeframe": "M1", "bars": []},
            {"symbol": "X", "timeframe": "M1", "bars": [{**good, "high": 5}]},
            {"symbol": "X", "timeframe": "M1", "bars": [{**good, "close": "nan"}]},
            {"symbol": "X", "timeframe": "M1", "bars": [{**good, "time": "yesterday"}]},
        ]
        for body in cases:
            self.assertEqual(self.call("PUT", "/api/v1/candles", body, token=TOKEN)[0], 400, body)
        self.assertEqual(self.call("PUT", "/api/v1/quote", {"symbol": "X", "bid": -1}, token=TOKEN)[0], 400)

    def test_quote_goes_stale(self):
        self.call("PUT", "/api/v1/quote", {"symbol": "X", "bid": 5, "ask": 5.1, "time": time.time() - 600}, token=TOKEN)
        self.assertTrue(self.call("GET", "/api/v1/quote?symbol=X", token=TOKEN)[1]["stale"])

    def test_positions_snapshot_replaces_and_carries_only_a_label(self):
        pos = {"id": "1", "symbol": "GOLD", "side": "buy", "status": "open", "volume": 0.1, "entry": 3700, "stop": 3690,
               "target": 3720, "opened_at": "2026-11-27T09:00:00+05:30", "profit": 12.5, "label": "A1"}
        self.assertEqual(self.call("PUT", "/api/v1/positions", {"source": "main", "positions": [pos, {**pos, "id": "2"}]}, token=TOKEN)[1]["stored"], 2)
        self.assertEqual(self.call("PUT", "/api/v1/positions", {"source": "main", "positions": [pos]}, token=TOKEN)[1]["stored"], 1)
        out = self.call("GET", "/api/v1/positions?symbol=GOLD", token=TOKEN)[1]["positions"]
        self.assertEqual(len(out), 1)
        self.assertEqual((out[0]["side"], out[0]["status"], out[0]["opened_at"]), ("BUY", "OPEN", "2026-11-27T03:30:00Z"))
        self.assertEqual(self.call("GET", "/api/v1/positions?symbol=NAS100", token=TOKEN)[1]["positions"], [])
        self.assertEqual(self.call("PUT", "/api/v1/positions", {"source": "main", "positions": [{**pos, "side": "HOLD"}]}, token=TOKEN)[0], 400)

    def test_zones_computed_from_stored_candles(self):
        self.seed()
        status, out, _ = self.call("GET", "/api/v1/zones?symbol=GOLD", token=TOKEN)
        self.assertEqual(status, 200, out)
        self.assertEqual(set(out["timeframes"]), {"D1", "H4", "H1", "M15", "M5"})
        self.assertEqual(out["manual"], [])
        status, out, _ = self.call("GET", "/api/v1/zones/validated?symbol=GOLD", token=TOKEN)
        self.assertEqual(status, 200, out)
        self.assertEqual(set(out["timeframes"]), {"H1", "H4"})
        self.assertEqual(self.call("GET", "/api/v1/zones?symbol=EMPTY", token=TOKEN)[0], 404)

    def test_zone_edits_persist_and_reach_the_zone_payload(self):
        self.seed()
        status, out, _ = self.call("POST", "/api/v1/zones/edits?symbol=GOLD", {"op": "add", "low": 3690, "high": 3695}, token=TOKEN)
        self.assertEqual(status, 200, out)
        zone_id = out["zones"][0]["id"]
        manual = self.call("GET", "/api/v1/zones?symbol=GOLD", token=TOKEN)[1]["manual"]
        self.assertEqual([(z["id"], z["kind"]) for z in manual], [(zone_id, "manual")])
        self.assertEqual(self.call("POST", "/api/v1/zones/edits?symbol=GOLD", {"op": "update", "id": zone_id, "locked": True}, token=TOKEN)[1]["zones"][0]["locked"], True)
        self.assertEqual(self.call("POST", "/api/v1/zones/edits?symbol=GOLD", {"op": "add", "low": 3000, "high": 3600}, token=TOKEN)[0], 400)
        self.assertEqual(self.call("POST", "/api/v1/zones/edits?symbol=GOLD", {"op": "delete", "id": "nope"}, token=TOKEN)[0], 404)
        self.assertEqual(self.call("GET", "/api/v1/zones/edits?symbol=GOLD", token=TOKEN)[1]["zones"][0]["id"], zone_id)
        self.assertEqual(self.call("POST", "/api/v1/zones/edits?symbol=GOLD", {"op": "delete", "id": zone_id}, token=TOKEN)[1]["zones"], [])


class UnitTests(unittest.TestCase):
    def test_parse_time(self):
        self.assertEqual(parse_time("2026-11-27T10:00:00Z"), 1795773600)
        self.assertEqual(parse_time(1795773600000), 1795773600)
        self.assertEqual(parse_time("2026-11-27T15:30:00+05:30"), parse_time("2026-11-27T10:00:00Z"))
        for bad in (None, "", "x", float("nan"), -5, True):
            with self.assertRaises(ValidationError):
                parse_time(bad)

    def test_retention_prunes_old_bars(self):
        from charts_service import store as store_module
        with tempfile.TemporaryDirectory() as tmp:
            s = Store(Path(tmp) / "r.sqlite3")
            old = store_module.RETAIN["MN1"]
            store_module.RETAIN["MN1"] = 5
            try:
                s.upsert_bars("X", "MN1", [{"time": 1_700_000_000 + i * 2_600_000, "open": 1, "high": 2, "low": 1, "close": 1} for i in range(9)])
                self.assertEqual(len(s.bars("X", "MN1", 100)), 5)
            finally:
                store_module.RETAIN["MN1"] = old
                s.close()


if __name__ == "__main__":
    unittest.main()
