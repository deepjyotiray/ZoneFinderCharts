"""Feed live gold prices from a local MetaTrader 5 terminal into ZoneFinderCharts.

Read-only towards MT5: it reads ticks and candles and never places or changes orders.
Run from the repo folder (it reads the token and port from .env), with MT5 open and logged in.

    python mt5_gold_feed.py                          # auto-detect the gold symbol and server time offset
    python mt5_gold_feed.py --mt5-symbol XAUUSD-ECN  # name exactly as shown in Market Watch
    python mt5_gold_feed.py --utc-offset 2           # set the broker server offset by hand
"""
import argparse
import json
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

import MetaTrader5 as mt5

CHART_SYMBOL = "XAUUSD"
HISTORY = {"M1": 3000, "M5": 3000, "M15": 3500, "M30": 1500, "H1": 1500,
           "H4": 600, "D1": 400, "W1": 260, "MN1": 120}


def read_env():
    values = {}
    with open(".env", encoding="utf-8-sig") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip().strip("\"'")
    return values


ENV = read_env()
BASE = f"http://127.0.0.1:{ENV.get('CHARTS_PORT', '8780')}/api/v1"


def put(path, body):
    request = urllib.request.Request(
        BASE + path, json.dumps(body).encode(), method="PUT",
        headers={"Authorization": "Bearer " + ENV["CHARTS_INGEST_TOKEN"], "Content-Type": "application/json"})
    try:
        urllib.request.urlopen(request, timeout=15).read()
    except urllib.error.HTTPError as exc:
        raise SystemExit(f"Chart server refused {path}: {exc.code} {exc.read().decode(errors='replace')}")


def find_symbol(requested):
    if requested:
        names = [requested]
    else:
        found = [s.name for s in (mt5.symbols_get() or [])
                 if s.name.upper().startswith(("XAUUSD", "GOLD")) and "247" not in s.name]
        # Prefer a symbol already in Market Watch, then the shortest name.
        names = sorted(found, key=lambda n: (not mt5.symbol_info(n).visible, not n.upper().startswith("XAUUSD"), len(n)))
        if len(names) > 1:
            print("Gold symbols found:", ", ".join(names), "(use --mt5-symbol to pick another)")
    for name in names:
        if mt5.symbol_select(name, True):
            return name
    raise SystemExit("No gold symbol found. Pass --mt5-symbol with the name shown in Market Watch.")


def detect_offset(symbol):
    """Hours the broker server clock is ahead of UTC. MT5 timestamps are in server time."""
    first = mt5.symbol_info_tick(symbol)
    deadline = time.time() + 60
    while time.time() < deadline:
        tick = mt5.symbol_info_tick(symbol)
        if first and tick and tick.time_msc != first.time_msc:  # a fresh tick, not an old one
            return round((tick.time_msc / 1000 - time.time()) / 1800) / 2
        first = first or tick
        time.sleep(0.2)
    raise SystemExit("No new tick in 60 s (market closed?). Pass --utc-offset, e.g. --utc-offset 2")


def push_candles(symbol, offset, count=None):
    """count=None sends the full history, otherwise the newest `count` bars of each timeframe."""
    for tf, history in HISTORY.items():
        rates = mt5.copy_rates_from_pos(symbol, getattr(mt5, "TIMEFRAME_" + tf), 0, count or history)
        if rates is None or len(rates) == 0:
            print(f"No {tf} bars from MT5: {mt5.last_error()}")
            continue
        bars = [{"time": int(r["time"]) - int(offset * 3600),
                 "open": float(r["open"]), "high": float(r["high"]), "low": float(r["low"]),
                 "close": float(r["close"]), "volume": int(r["tick_volume"]),
                 "forming": i == len(rates) - 1} for i, r in enumerate(rates)]
        put("/candles", {"symbol": CHART_SYMBOL, "timeframe": tf, "bars": bars})
        if count is None:
            print(f"Loaded {len(bars)} {tf} bars")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--mt5-symbol", help="gold symbol name in your terminal")
    parser.add_argument("--utc-offset", type=float, help="broker server time minus UTC, in hours")
    parser.add_argument("--terminal", help=r"path to terminal64.exe, if the wrong or no terminal is picked up")
    args = parser.parse_args()

    if not (mt5.initialize(args.terminal) if args.terminal else mt5.initialize()):
        raise SystemExit(f"Could not connect to MT5: {mt5.last_error()}. Open the terminal and log in first.")
    try:
        symbol = find_symbol(args.mt5_symbol)
        offset = args.utc_offset if args.utc_offset is not None else detect_offset(symbol)
        digits = mt5.symbol_info(symbol).digits
        print(f"Feeding {symbol} as {CHART_SYMBOL}, server time UTC{offset:+g}. Ctrl+C to stop.")

        need_history, last_msc, last_candles = True, None, 0.0
        while True:
            try:
                if need_history:
                    push_candles(symbol, offset)
                    need_history, last_candles = False, time.time()
                tick = mt5.symbol_info_tick(symbol)
                if tick and tick.bid > 0 and tick.time_msc != last_msc:
                    when = tick.time_msc / 1000 - offset * 3600
                    put("/quote", {"symbol": CHART_SYMBOL, "bid": tick.bid, "ask": tick.ask,
                                   "time": when, "digits": digits})
                    last_msc = tick.time_msc
                    stamp = datetime.fromtimestamp(when, tz=timezone.utc).astimezone().strftime("%H:%M:%S")
                    print(f"\r{stamp}  bid {tick.bid:.{digits}f}  ask {tick.ask:.{digits}f}   ", end="", flush=True)
                if time.time() - last_candles >= 5:
                    push_candles(symbol, offset, count=3)
                    last_candles = time.time()
                time.sleep(1)
            except (urllib.error.URLError, ConnectionError, TimeoutError) as exc:
                print(f"\nChart server unreachable ({exc}). Retrying in 5 s...")
                need_history, last_msc = True, None
                time.sleep(5)
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        mt5.shutdown()


if __name__ == "__main__":
    main()
