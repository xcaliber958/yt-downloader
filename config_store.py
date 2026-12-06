"""Persistent settings and export history storage for Media Studio."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime
import json
from pathlib import Path
from typing import Any


DEFAULT_CONFIG_DIR = Path.home() / ".media_studio"


@dataclass
class AppSettings:
    """User preferences persisted across desktop launches."""

    output_dir: str = str(Path("downloads").resolve())
    mode: str = "video"
    quality: str = "best"
    video_container: str = "mp4"
    audio_format: str = "mp3"
    audio_bitrate: str = "192"
    browser_cookies: str = "None"
    cookies_file: str = ""
    rate_limit: str = "Unlimited"
    filename_template: str = "%(title).120B [%(id)s].%(ext)s"
    embed_metadata: bool = True
    embed_thumbnail: bool = False
    save_thumbnail: bool = False
    download_subtitles: bool = False
    embed_subtitles: bool = False
    subtitle_langs: str = "en"
    sponsorblock: bool = False
    impersonate: bool = False
    skip_archive: bool = False
    clipboard_watch: bool = False


@dataclass(frozen=True)
class HistoryEntry:
    """Single exported file record saved to history."""

    label: str
    path: str
    title: str
    platform: str
    url: str
    created_at: str


def load_settings(config_dir: Path | None = None) -> AppSettings:
    """Load persisted settings or return defaults if missing/corrupt."""
    base = config_dir or DEFAULT_CONFIG_DIR
    path = base / "settings.json"
    if not path.is_file():
        return AppSettings()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        valid_fields = AppSettings.__dataclass_fields__.keys()
        filtered = {k: v for k, v in raw.items() if k in valid_fields}
        return AppSettings(**filtered)
    except Exception:
        return AppSettings()


def save_settings(settings: AppSettings, config_dir: Path | None = None) -> Path:
    """Persist settings to disk as formatted JSON."""
    base = config_dir or DEFAULT_CONFIG_DIR
    base.mkdir(parents=True, exist_ok=True)
    path = base / "settings.json"
    path.write_text(json.dumps(asdict(settings), indent=2), encoding="utf-8")
    return path


def load_history(config_dir: Path | None = None, limit: int = 100) -> list[HistoryEntry]:
    """Load recent export history entries (newest first)."""
    base = config_dir or DEFAULT_CONFIG_DIR
    path = base / "history.json"
    if not path.is_file():
        return []
    try:
        items: list[dict[str, Any]] = json.loads(path.read_text(encoding="utf-8"))
        entries = [HistoryEntry(**item) for item in items if isinstance(item, dict)]
        return entries[:limit]
    except Exception:
        return []


def append_history(
    label: str,
    file_path: str | Path,
    title: str = "",
    platform: str = "",
    url: str = "",
    config_dir: Path | None = None,
    max_entries: int = 100,
) -> HistoryEntry:
    """Prepend a new history entry and trim to max_entries."""
    base = config_dir or DEFAULT_CONFIG_DIR
    base.mkdir(parents=True, exist_ok=True)
    entry = HistoryEntry(
        label=label,
        path=str(file_path),
        title=title,
        platform=platform,
        url=url,
        created_at=datetime.now().strftime("%Y-%m-%d %H:%M"),
    )
    existing = load_history(base, limit=max_entries - 1)
    updated = [entry, *existing][:max_entries]
    (base / "history.json").write_text(
        json.dumps([asdict(item) for item in updated], indent=2),
        encoding="utf-8",
    )
    return entry


def clear_history(config_dir: Path | None = None) -> None:
    """Clear persisted export history."""
    base = config_dir or DEFAULT_CONFIG_DIR
    path = base / "history.json"
    if path.exists():
        path.unlink()
