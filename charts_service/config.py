"""Runtime settings, all from environment variables (a .env file in the working directory is read if present)."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


def _load_dotenv(path: Path) -> None:
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        os.environ.setdefault(key.strip(), value)


@dataclass(frozen=True)
class Settings:
    host: str
    port: int
    data_dir: Path
    ingest_token: str          # bearer token for programs that push data and read zones
    view_password: str         # password for people using the web page and editing zones
    secret: str                # signs session cookies
    allow_anonymous: bool      # local development only: no login required
    session_offset_hours: float  # the daily session starts at 00:00 UTC + this offset (zone day-extreme box)
    secure_cookie: bool
    frame_ancestors: str       # space-separated origins allowed to embed the page in an iframe

    @property
    def db_path(self) -> Path:
        return self.data_dir / "charts.sqlite3"


def load_settings() -> Settings:
    _load_dotenv(Path(".env"))
    data_dir = Path(os.environ.get("CHARTS_DATA_DIR", "data")).resolve()
    data_dir.mkdir(parents=True, exist_ok=True)
    secret = os.environ.get("CHARTS_SECRET", "")
    if not secret:
        # Persist a generated secret so sessions survive restarts.
        secret_file = data_dir / ".secret"
        if secret_file.exists():
            secret = secret_file.read_text(encoding="utf-8").strip()
        else:
            import secrets
            secret = secrets.token_hex(32)
            secret_file.write_text(secret, encoding="utf-8")
    return Settings(
        host=os.environ.get("CHARTS_HOST", "127.0.0.1"),
        port=int(os.environ.get("CHARTS_PORT", "8780")),
        data_dir=data_dir,
        ingest_token=os.environ.get("CHARTS_INGEST_TOKEN", ""),
        view_password=os.environ.get("CHARTS_VIEW_PASSWORD", ""),
        secret=secret,
        allow_anonymous=os.environ.get("CHARTS_ALLOW_ANONYMOUS", "0") == "1",
        session_offset_hours=float(os.environ.get("CHARTS_SESSION_OFFSET_HOURS", "2")),
        secure_cookie=os.environ.get("CHARTS_SECURE_COOKIE", "1") != "0",
        frame_ancestors=os.environ.get("CHARTS_FRAME_ANCESTORS", "'self'"),
    )


def validate(settings: Settings) -> list[str]:
    """Problems that must stop the server from starting."""
    problems = []
    if not settings.ingest_token or len(settings.ingest_token) < 24:
        problems.append("CHARTS_INGEST_TOKEN must be set to at least 24 characters")
    if not settings.allow_anonymous and not settings.view_password:
        problems.append("CHARTS_VIEW_PASSWORD must be set (or CHARTS_ALLOW_ANONYMOUS=1 for local development)")
    return problems
