# ZoneFinderCharts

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

## Process

### How it works

    data source (any program)                    charts service                         browser
    ------------------------                    --------------                         -------
    PUT /candles   (bars per timeframe)  --->    SQLite: candles, quotes, positions
    PUT /quote     (bid/ask/time)        --->            |
    PUT /positions (overlay snapshot)    --->            +--> zone analysis (touch density, breakout validation)
    GET /zones/edits (reads drawn zones) <---            +--> GET /chart, /zones, /positions  --->  chart page
                                                         +--> POST /zones/edits (zones drawn/moved/deleted on the chart)

The service never connects to a broker. Whatever feeds it decides what symbols exist: a symbol appears in the
page's selector once candles for it have been pushed.

### Setup (first time)

1. Install Python 3.11 or newer and run `pip install -r requirements.txt`.
2. Copy `.env.example` to `.env`. Set `CHARTS_INGEST_TOKEN` (at least 24 random characters) and `CHARTS_VIEW_PASSWORD`.
3. Start it: `python -m charts_service`. Check `http://127.0.0.1:8780/healthz` returns `{"ok":true}`.
4. Put TLS in front and publish it (see below), then give the data source the same token.

### Publishing at charts.healthymealspot.com

- Cloudflare Tunnel: add an ingress rule `hostname: charts.healthymealspot.com`, `service: http://127.0.0.1:8780`, and a DNS CNAME to the tunnel.
- Or build the image in `deploy/Dockerfile`, mount a volume at `/data`, pass the `.env` values, and route the hostname to port 8780.
- Keep `CHARTS_SECURE_COOKIE=1`. To embed the page in another site, list that origin in `CHARTS_FRAME_ANCESTORS`.

### Connecting a data source

A client needs the base URL and the bearer token, then:

1. Backfill once: `PUT /api/v1/candles` per symbol and timeframe, with at least D1 400, H4 600, H1 700, M15 700 and M5 800 bars. Mark the newest bar `"forming": true` while it is open.
2. Keep it live: send `PUT /api/v1/quote` about every second and the last few bars of each timeframe every few seconds.
3. Optional overlays: `PUT /api/v1/positions` with a full snapshot per `source`; each push replaces that source's previous positions.
4. Resend history if the service was unreachable or its data directory was lost.

The quote is reported `stale` after 180 seconds without an update.

### Daily operation

- Data lives in `CHARTS_DATA_DIR`: `charts.sqlite3` (candles, quotes, positions) and `zones_<SYMBOL>.json` (drawn zones). Back up the zone files; candles can be re-pushed.
- Logs go to stdout. Failed logins are limited to 5 per minute per IP.
- Update: pull, `pip install -r requirements.txt`, restart. There are no migrations.
- Importing zones from an older setup: copy its `chart_zones.json` to `<data dir>/zones_<SYMBOL>.json`.

### Troubleshooting

| Symptom | Check |
|---|---|
| Server exits at start | `.env` is missing the token or the password |
| Page shows the login box again | session expired or `CHARTS_SECURE_COOKIE=1` over plain http |
| Symbol list is empty | nothing has pushed candles yet |
| "Quote stale" badge | the data source stopped sending quotes, or the market is closed |
| 404 on `/zones` | not enough history stored for D1, H4, H1, M15 and M5 |
| Embedded page is blank | the embedding origin is missing from `CHARTS_FRAME_ANCESTORS` |

### Security

- Writes need the bearer token; the page needs the password. Anonymous mode exists for local development only.
- Cookie-authenticated writes are refused when the `Origin` header is another site.
- Inputs are validated (symbol format, finite prices, high/low containing open/close, bar and body size limits).

### Tests

    python -m unittest discover -s tests -t .