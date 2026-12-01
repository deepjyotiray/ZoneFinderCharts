# Charts

A standalone price-chart service: candlestick chart with drawing tools, indicators, computed support/resistance
zones, user-drawn zones, and optional position overlays. It has no broker connection and knows nothing about
who feeds it. Clients push candles, quotes and positions over HTTP and people view them in a browser.

Public address: https://charts.healthymealspot.com

## Run

    pip install -r requirements.txt
    cp .env.example .env        # set CHARTS_INGEST_TOKEN and CHARTS_VIEW_PASSWORD
    python -m charts_service    # listens on 127.0.0.1:8780

The server refuses to start without both secrets (`CHARTS_ALLOW_ANONYMOUS=1` skips the password, local use only).
Tests: `python -m unittest discover -s tests -t .`

## Publish at charts.healthymealspot.com

Run the service on a host and put TLS in front of it. With a Cloudflare tunnel, add an ingress rule
`hostname: charts.healthymealspot.com` -> `service: http://127.0.0.1:8780` and a CNAME to the tunnel.
Keep `CHARTS_SECURE_COOKIE=1`. To embed the page in another site, add that origin to `CHARTS_FRAME_ANCESTORS`.
`deploy/Dockerfile` builds an image that keeps its data in `/data`.

## API (`/api/v1`)

Writes use `Authorization: Bearer <CHARTS_INGEST_TOKEN>`. Reads accept the bearer token or the login cookie.
Times are ISO-8601 (UTC `Z` out; any offset in) or epoch seconds.

| Method | Path | Purpose |
|---|---|---|
| PUT | `/candles` | `{symbol, timeframe, bars:[{time,open,high,low,close,volume,forming}]}` upsert, at most 5000 bars. Timeframes M1 M5 M15 M30 H1 H4 D1 W1 MN1 |
| PUT | `/quote` | `{symbol, bid, ask, time, digits}` |
| PUT | `/positions` | `{source, positions:[{id,symbol,side,status,volume,entry,stop,target,exit_price,current,profit,opened_at,closed_at,label}]}` replaces everything from that source. Status OPEN, PENDING, CLOSED, CANCELLED |
| GET | `/chart?symbol=&tail=` | candles per timeframe plus the quote |
| GET | `/quote?symbol=` | latest quote, `stale` after 180 s |
| GET | `/zones?symbol=` | touch-density zones computed from the stored candles |
| GET | `/zones/validated?symbol=` | support/resistance zones with breakout validation |
| GET, POST | `/zones/edits?symbol=` | zones the user drew or removed. POST ops: add, update, delete, remove, replace, restore_removed, reset |
| GET | `/positions?symbol=` | positions overlay |
| POST | `/login`, `/logout`; GET `/session`, `/symbols`; `/healthz` | |

Zones need stored history. Push at least D1 400, H4 600, H1 700, M15 700 and M5 800 bars.

## Importing existing zone edits

Copy a `chart_zones.json` to `<data dir>/zones_<SYMBOL>.json` (same format).
