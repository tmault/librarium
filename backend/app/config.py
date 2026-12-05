"""Environment-driven settings for the Librarium backend.

All values are read from the environment at ``load_settings()`` time so tests
(and the Docker entrypoint) can configure the app without import-time side
effects.
"""

from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass
from pathlib import Path

_TRUE_VALUES = {"1", "true", "yes", "on", "demo"}
_FALSE_VALUES = {"0", "false", "no", "off", "calibre", "real"}


def _env_str(name: str, default: str) -> str:
    value = os.environ.get(name)
    return default if value is None else value


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    lowered = raw.strip().lower()
    if lowered in _TRUE_VALUES:
        return True
    if lowered in _FALSE_VALUES:
        return False
    return default


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw.strip())
    except ValueError:
        return default


def _writable_dir(path: Path) -> bool:
    """Return True if *path* exists (or can be created) and is writable."""
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / ".librarium-write-probe"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
        return True
    except OSError:
        return False


@dataclass(frozen=True)
class Settings:
    calibre_library_path: Path
    cwa_app_db_path: Path
    cwa_public_url: str
    cache_dir: Path
    static_dir: Path
    demo_mode: str  # "auto" | "true" | "false"
    allow_direct_download: bool
    reload_check_seconds: int
    db_snapshot_dir: Path

    @property
    def metadata_db_path(self) -> Path:
        return self.calibre_library_path / "metadata.db"

    def resolve_mode(self) -> str:
        """Resolve DEMO_MODE=auto against the real library on disk."""
        mode = self.demo_mode.strip().lower()
        if mode in _TRUE_VALUES:
            return "demo"
        if mode in _FALSE_VALUES:
            return "calibre"
        # auto: use the real Calibre DB when it exists, else fall back to demo.
        return "calibre" if self.metadata_db_path.is_file() else "demo"


def load_settings() -> Settings:
    library_path = Path(_env_str("CALIBRE_LIBRARY_PATH", "/calibre-library")).expanduser()
    app_db_path = Path(_env_str("CWA_APP_DB_PATH", "/cwa/app.db")).expanduser()
    public_url = _env_str("CWA_PUBLIC_URL", "").strip().rstrip("/")

    cache_dir = Path(_env_str("CACHE_DIR", "/data/cache")).expanduser()
    if not _writable_dir(cache_dir):
        cache_dir = Path("./data/cache").resolve()
        _writable_dir(cache_dir)

    static_dir = Path(_env_str("STATIC_DIR", "/app/static")).expanduser()

    demo_raw = _env_str("DEMO_MODE", "auto").strip().lower()
    if demo_raw in _TRUE_VALUES:
        demo_mode = "true"
    elif demo_raw in _FALSE_VALUES:
        demo_mode = "false"
    else:
        demo_mode = "auto"

    snapshot_dir = Path(
        _env_str("DB_SNAPSHOT_DIR", str(Path(tempfile.gettempdir()) / "librarium-db"))
    ).expanduser()
    _writable_dir(snapshot_dir)

    return Settings(
        calibre_library_path=library_path,
        cwa_app_db_path=app_db_path,
        cwa_public_url=public_url,
        cache_dir=cache_dir,
        static_dir=static_dir,
        demo_mode=demo_mode,
        allow_direct_download=_env_bool("ALLOW_DIRECT_DOWNLOAD", True),
        reload_check_seconds=max(0, _env_int("RELOAD_CHECK_SECONDS", 30)),
        db_snapshot_dir=snapshot_dir,
    )