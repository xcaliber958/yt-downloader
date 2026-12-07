"""Media Studio — All-in-one PyQt6 multi-platform media downloader & extractor."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import ctypes
from dataclasses import asdict, dataclass
from datetime import datetime
from functools import lru_cache
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
from typing import Any, Callable, Literal
from urllib.parse import parse_qs, unquote, urlparse, urlunparse
import urllib.request

from PyQt6.QtCore import (
    QEasingCurve,
    QEvent,
    QObject,
    QPoint,
    QPointF,
    QPropertyAnimation,
    QRectF,
    Qt,
    QThread,
    QTimer,
    pyqtSignal,
)
from PyQt6.QtGui import (
    QColor,
    QDragEnterEvent,
    QDropEvent,
    QGuiApplication,
    QIcon,
    QKeySequence,
    QLinearGradient,
    QMouseEvent,
    QPainter,
    QPainterPath,
    QPen,
    QPixmap,
    QShortcut,
)
from PyQt6.QtWidgets import (
    QApplication,
    QButtonGroup,
    QCheckBox,
    QComboBox,
    QDialog,
    QFileDialog,
    QFrame,
    QGraphicsOpacityEffect,
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QMainWindow,
    QMessageBox,
    QPlainTextEdit,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSizeGrip,
    QStackedWidget,
    QVBoxLayout,
    QWidget,
)
import yt_dlp
from yt_dlp.utils import download_range_func, parse_duration
import yt_dlp.version

# ---------------------------------------------------------------------------
# Persistent Settings & History Storage
# ---------------------------------------------------------------------------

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


# ---------------------------------------------------------------------------
# Multi-Platform Download & FFmpeg Extraction Engine
# ---------------------------------------------------------------------------

DownloadMode = Literal["video", "audio", "video-only", "both"]
AudioFormat = Literal["mp3", "m4a", "wav", "flac", "opus", "aac", "ogg"]
VideoContainer = Literal["mp4", "mkv", "webm"]
Platform = Literal[
    "youtube",
    "instagram",
    "facebook",
    "tiktok",
    "twitter",
    "reddit",
    "vimeo",
    "twitch",
    "dailymotion",
    "soundcloud",
    "pinterest",
    "threads",
    "bilibili",
    "linkedin",
    "snapchat",
    "rumble",
    "kick",
    "streamable",
    "vk",
    "bluesky",
    "other",
]

SUPPORTED_AUDIO_FORMATS: tuple[str, ...] = ("mp3", "m4a", "wav", "flac", "opus", "aac", "ogg")
SUPPORTED_VIDEO_CONTAINERS: tuple[str, ...] = ("mp4", "mkv", "webm")

FILENAME_TEMPLATES: dict[str, str] = {
    "Title + ID": "%(title).120B [%(id)s].%(ext)s",
    "Uploader - Title": "%(uploader).60B - %(title).100B [%(id)s].%(ext)s",
    "Playlist Index - Title": "%(playlist_index|00)s - %(title).100B [%(id)s].%(ext)s",
    "Title Only": "%(title).140B.%(ext)s",
}

PLATFORM_DOMAIN_RULES: tuple[tuple[Platform, tuple[str, ...]], ...] = (
    ("youtube", ("youtube.com", "youtu.be", "youtube-nocookie.com", "music.youtube.com", "m.youtube.com", "yt.be", "y2u.be")),
    ("instagram", ("instagram.com", "instagr.am", "ig.me")),
    ("facebook", ("facebook.com", "fb.watch", "fb.com", "fb.me", "fb.gg", "m.facebook.com", "web.facebook.com")),
    ("tiktok", ("tiktok.com", "vm.tiktok.com", "vt.tiktok.com", "m.tiktok.com")),
    ("twitter", ("twitter.com", "x.com", "t.co", "fxtwitter.com", "vxtwitter.com", "fixupx.com")),
    ("reddit", ("reddit.com", "redd.it", "v.redd.it", "old.reddit.com", "redd.tube")),
    ("vimeo", ("vimeo.com", "player.vimeo.com", "vimeopro.com")),
    ("twitch", ("twitch.tv", "clips.twitch.tv", "m.twitch.tv")),
    ("dailymotion", ("dailymotion.com", "dai.ly")),
    ("soundcloud", ("soundcloud.com", "on.soundcloud.com", "snd.sc", "m.soundcloud.com")),
    ("pinterest", ("pinterest.com", "pin.it", "pinterest.co.uk", "pinterest.ca", "pinterest.de", "pinterest.fr")),
    ("threads", ("threads.net", "threads.com")),
    ("bilibili", ("bilibili.com", "b23.tv", "bili.im")),
    ("linkedin", ("linkedin.com", "lnkd.in")),
    ("snapchat", ("snapchat.com", "t.snapchat.com", "share.snapchat.com", "story.snapchat.com")),
    ("rumble", ("rumble.com",)),
    ("kick", ("kick.com",)),
    ("streamable", ("streamable.com",)),
    ("vk", ("vk.com", "vk.video", "vkvideo.ru")),
    ("bluesky", ("bsky.app",)),
)

_HOST_REWRITES: dict[str, str] = {
    "yt.be": "youtu.be",
    "y2u.be": "youtu.be",
    "fxtwitter.com": "x.com",
    "vxtwitter.com": "x.com",
    "fixupx.com": "x.com",
}

AUDIO_CODEC_MAP: dict[str, list[str]] = {
    "mp3": ["-c:a", "libmp3lame"],
    "m4a": ["-c:a", "aac"],
    "aac": ["-c:a", "aac"],
    "wav": ["-c:a", "pcm_s16le"],
    "flac": ["-c:a", "flac"],
    "opus": ["-c:a", "libopus"],
    "ogg": ["-c:a", "libvorbis"],
}


@dataclass(frozen=True)
class FormatOption:
    """Selectable stream format discovered from a remote video."""

    format_id: str
    ext: str
    resolution: str
    fps: int | None
    vcodec: str
    acodec: str
    filesize_mb: float | None
    note: str

    def display_label(self) -> str:
        size_txt = f" • {self.filesize_mb:.1f} MB" if self.filesize_mb else ""
        fps_txt = f" {self.fps}fps" if self.fps else ""
        kind = (
            "video+audio"
            if (self.vcodec != "none" and self.acodec != "none")
            else ("video" if self.vcodec != "none" else "audio")
        )
        return f"{self.format_id} — {self.ext} ({self.resolution}{fps_txt}, {kind}){size_txt}"


@dataclass(frozen=True)
class MediaInfo:
    """Metadata and available formats inspected from a URL without downloading."""

    url: str
    platform: Platform
    title: str
    uploader: str
    duration_seconds: float | None
    duration_text: str
    is_playlist: bool
    entry_count: int
    thumbnail_url: str | None
    available_resolutions: tuple[str, ...]
    formats: tuple[FormatOption, ...]
    playlist_entries: tuple[SearchResult, ...] = ()


@dataclass(frozen=True)
class SearchResult:
    """Single YouTube search hit."""

    title: str
    url: str
    channel: str
    duration_text: str
    video_id: str


@dataclass(frozen=True)
class DownloadResult:
    """Paths produced by a download or extraction operation."""

    platform: Platform
    title: str
    video_path: Path | None = None
    audio_path: Path | None = None
    video_only_path: Path | None = None
    extra_files: tuple[Path, ...] = ()


@dataclass(frozen=True)
class BatchItemResult:
    """Outcome for a single URL inside a batch download."""

    url: str
    success: bool
    result: DownloadResult | None = None
    error: str | None = None


def normalize_url(url: str) -> str:
    """Trim whitespace, unwrap FB/IG redirect links, normalize short aliases & scheme."""
    cleaned = url.strip()
    if not cleaned:
        return ""
    if "://" not in cleaned and not cleaned.startswith(("ytsearch", "scsearch")):
        cleaned = f"https://{cleaned}"
    if cleaned.startswith(("ytsearch", "scsearch")):
        return cleaned

    parsed = urlparse(cleaned)
    host = (parsed.hostname or "").lower()

    if host in ("l.facebook.com", "lm.facebook.com", "l.instagram.com"):
        qs = parse_qs(parsed.query)
        if "u" in qs and qs["u"]:
            return normalize_url(unquote(qs["u"][0]))

    bare_host = host.removeprefix("www.")
    if bare_host in _HOST_REWRITES:
        netloc = _HOST_REWRITES[bare_host]
        if parsed.port:
            netloc = f"{netloc}:{parsed.port}"
        return urlunparse(parsed._replace(netloc=netloc))

    return cleaned


def detect_platform(url: str) -> Platform:
    """Identify the platform from a URL across YouTube, Instagram, Facebook, TikTok, etc."""
    normalized = normalize_url(url)
    host = (urlparse(normalized).hostname or "").lower()
    for platform, domains in PLATFORM_DOMAIN_RULES:
        if any(host == d or host.endswith(f".{d}") for d in domains):
            return platform
    return "other"


@lru_cache(maxsize=1)
def _all_extractor_names() -> tuple[str, ...]:
    from yt_dlp.extractor import list_extractor_classes

    names = [cls.IE_NAME for cls in list_extractor_classes() if getattr(cls, "IE_NAME", None)]
    return tuple(sorted(set(names), key=str.lower))


@lru_cache(maxsize=1)
def get_supported_platform_count() -> int:
    """Return the total number of site extractors registered in yt-dlp."""
    from yt_dlp.extractor import list_extractor_classes

    return sum(1 for _ in list_extractor_classes())


def list_supported_sites(query: str = "") -> list[str]:
    """List yt-dlp extractor names, optionally filtered by substring."""
    q = query.strip().lower()
    names = _all_extractor_names()
    if q:
        return [name for name in names if q in name.lower()]
    return list(names)


def format_duration(seconds: float | int | None) -> str:
    """Format seconds into HH:MM:SS or MM:SS."""
    if seconds is None:
        return "Unknown"
    total = int(max(0, round(float(seconds))))
    hrs, rem = divmod(total, 3600)
    mins, secs = divmod(rem, 60)
    if hrs:
        return f"{hrs:02d}:{mins:02d}:{secs:02d}"
    return f"{mins:02d}:{secs:02d}"


@lru_cache(maxsize=1)
def get_ffmpeg_path() -> str:
    """Locate an ffmpeg binary from bundled exe dirs, PATH, or imageio-ffmpeg."""
    candidate_dirs: list[Path] = []
    if getattr(sys, "frozen", False):
        candidate_dirs.append(Path(sys.executable).resolve().parent)
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidate_dirs.append(Path(meipass))

    for folder in candidate_dirs:
        for exe_name in ("ffmpeg.exe", "ffmpeg"):
            candidate = folder / exe_name
            if candidate.is_file():
                return str(candidate)

    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg:
        return system_ffmpeg

    try:
        import imageio_ffmpeg

        bundled = imageio_ffmpeg.get_ffmpeg_exe()
        if bundled and Path(bundled).exists():
            return bundled
    except ImportError:
        pass

    raise RuntimeError(
        "ffmpeg not found. Install ffmpeg on PATH or install 'imageio-ffmpeg' via pip."
    )


def _run_ffmpeg(args: list[str]) -> None:
    """Run ffmpeg with the given arguments and raise a helpful error on failure."""
    ffmpeg_exe = get_ffmpeg_path()
    cmd = [ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "error", *args]
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    result = subprocess.run(cmd, capture_output=True, text=True, check=False, creationflags=creationflags)
    if result.returncode != 0:
        stderr = result.stderr.strip() or f"exit code {result.returncode}"
        raise RuntimeError(f"ffmpeg failed: {stderr}")


def _parse_rate_limit(value: str | int) -> int | None:
    if isinstance(value, int):
        return value if value > 0 else None
    raw = value.strip().upper()
    if not raw:
        return None
    multipliers = {"K": 1024, "KB": 1024, "M": 1024 * 1024, "MB": 1024 * 1024}
    for suffix, mult in sorted(multipliers.items(), key=lambda x: -len(x[0])):
        if raw.endswith(suffix):
            num = raw[: -len(suffix)].strip()
            return int(float(num) * mult)
    return int(float(raw))


def _resolve_impersonate_target(target: str | None) -> Any | None:
    if not target:
        return None
    try:
        from yt_dlp.networking.impersonate import ImpersonateTarget

        return ImpersonateTarget(target)
    except Exception:
        return None


def _apply_auth_and_network_opts(
    ydl_opts: dict[str, Any],
    *,
    cookies_file: str | Path | None = None,
    cookies_from_browser: str | None = None,
    proxy: str | None = None,
    rate_limit: str | None = None,
    retries: int = 3,
    concurrent_fragments: int = 4,
    impersonate: str | None = None,
) -> None:
    if cookies_file:
        ydl_opts["cookiefile"] = str(cookies_file)
    if cookies_from_browser:
        ydl_opts["cookiesfrombrowser"] = (cookies_from_browser,)
    if proxy:
        ydl_opts["proxy"] = proxy
    if rate_limit:
        ydl_opts["ratelimit"] = _parse_rate_limit(rate_limit)
    if impersonate:
        imp_obj = _resolve_impersonate_target(impersonate)
        if imp_obj is not None:
            ydl_opts["impersonate"] = imp_obj
    ydl_opts["http_headers"] = {"Accept-Language": "en-US,en;q=0.9"}
    ydl_opts["retries"] = max(0, retries)
    ydl_opts["fragment_retries"] = max(0, retries)
    ydl_opts["concurrent_fragment_downloads"] = max(1, concurrent_fragments)


def _build_video_format_selector(quality: str, format_id: str | None = None) -> str:
    if format_id and format_id.strip():
        chosen = format_id.strip()
        return f"{chosen}+ba/{chosen}" if "+" not in chosen else chosen
    normalized = quality.strip().lower().rstrip("p")
    if normalized in ("", "best", "highest"):
        return "bv*+ba/b"
    if normalized.isdigit():
        height = int(normalized)
        return f"bv*[height<={height}]+ba/b[height<={height}]/bv*+ba/b"
    return quality


def _build_video_only_selector(quality: str, format_id: str | None = None) -> str:
    if format_id and format_id.strip():
        return format_id.strip()
    normalized = quality.strip().lower().rstrip("p")
    if normalized.isdigit():
        height = int(normalized)
        return f"bv*[height<={height}]/b[height<={height}]/bv*/b"
    return "bv*/b"


def _make_progress_hook(
    on_progress: Callable[[dict[str, Any]], None] | None,
    cancel_event: threading.Event | None = None,
) -> list[Callable[[dict[str, Any]], None]]:
    def _hook(status: dict[str, Any]) -> None:
        if cancel_event and cancel_event.is_set():
            raise RuntimeError("Download cancelled by user.")
        if on_progress is not None:
            on_progress(status)

    return [_hook]


def _collect_entry_paths(ydl: yt_dlp.YoutubeDL, info: dict[str, Any]) -> list[Path]:
    entries = info.get("entries") if "entries" in info else None
    items = [e for e in (entries or [info]) if e]
    paths: list[Path] = []
    for entry in items:
        requested = entry.get("requested_downloads") or []
        if requested and requested[0].get("filepath"):
            paths.append(Path(requested[0]["filepath"]))
        elif entry.get("_filename"):
            paths.append(Path(entry["_filename"]))
        else:
            prepared = ydl.prepare_filename(entry)
            if prepared:
                paths.append(Path(prepared))
    return paths


def _should_retry_with_impersonate(exc: Exception) -> bool:
    msg = str(exc).lower()
    return any(
        token in msg
        for token in ("403", "forbidden", "cloudflare", "impersonate", "unable to extract", "429")
    )


def _extract_with_optional_impersonate_retry(
    url: str,
    ydl_opts: dict[str, Any],
    download: bool,
    auto_retry_impersonate: bool = True,
) -> tuple[dict[str, Any], list[Path]]:
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=download)
            if not info:
                raise RuntimeError(f"Failed to retrieve media info for: {url}")
            paths = _collect_entry_paths(ydl, info) if download else []
            return info, paths
    except Exception as exc:
        if (
            auto_retry_impersonate
            and "impersonate" not in ydl_opts
            and _should_retry_with_impersonate(exc)
        ):
            imp = _resolve_impersonate_target("chrome")
            if imp is not None:
                retry_opts = {**ydl_opts, "impersonate": imp}
                with yt_dlp.YoutubeDL(retry_opts) as ydl:
                    info = ydl.extract_info(url, download=download)
                    if not info:
                        raise RuntimeError(f"Failed to retrieve media info for: {url}")
                    paths = _collect_entry_paths(ydl, info) if download else []
                    return info, paths
        raise


def fetch_media_info(
    url: str,
    cookies_file: str | Path | None = None,
    cookies_from_browser: str | None = None,
    proxy: str | None = None,
    impersonate: str | None = None,
) -> MediaInfo:
    """Inspect metadata and available formats for a URL without downloading."""
    target_url = normalize_url(url)
    ydl_opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "extract_flat": "in_playlist",
    }
    _apply_auth_and_network_opts(
        ydl_opts,
        cookies_file=cookies_file,
        cookies_from_browser=cookies_from_browser,
        proxy=proxy,
        impersonate=impersonate,
    )
    info, _ = _extract_with_optional_impersonate_retry(target_url, ydl_opts, download=False)

    is_playlist = "entries" in info and info.get("_type") == "playlist"
    entries = list(info.get("entries") or [])
    target = (
        entries[0]
        if (is_playlist and entries and isinstance(entries[0], dict) and entries[0].get("formats"))
        else info
    )

    raw_formats = target.get("formats") or []
    ranked_formats: list[tuple[int, int, FormatOption]] = []
    heights: set[int] = set()
    for fmt in raw_formats:
        fmt_id = str(fmt.get("format_id") or "")
        ext = str(fmt.get("ext") or "")
        if not fmt_id or ext.lower() == "mhtml":
            continue
        height = fmt.get("height")
        width = fmt.get("width")
        vcodec = str(fmt.get("vcodec") or "none")
        acodec = str(fmt.get("acodec") or "none")
        if vcodec == "none" and acodec == "none":
            continue
        if isinstance(height, int) and height > 0:
            heights.add(height)
            res = f"{width}x{height}" if width else f"{height}p"
            sort_h = height
        else:
            res = str(fmt.get("resolution") or "audio only")
            sort_h = 0
        has_both = 1 if (vcodec != "none" and acodec != "none") else 0
        size_bytes = fmt.get("filesize") or fmt.get("filesize_approx")
        size_mb = round(size_bytes / (1024 * 1024), 2) if size_bytes else None
        opt = FormatOption(
            format_id=fmt_id,
            ext=ext,
            resolution=res,
            fps=int(fmt["fps"]) if fmt.get("fps") else None,
            vcodec=vcodec,
            acodec=acodec,
            filesize_mb=size_mb,
            note=str(fmt.get("format_note") or ""),
        )
        ranked_formats.append((sort_h, has_both, opt))

    ranked_formats.sort(key=lambda item: (item[0], item[1]), reverse=True)
    formats = [item[2] for item in ranked_formats]

    resolutions = tuple(f"{h}p" for h in sorted(heights, reverse=True))
    duration_sec = info.get("duration")

    pl_entries: list[SearchResult] = []
    if is_playlist:
        for item in entries[:50]:
            if not isinstance(item, dict):
                continue
            vid_id = str(item.get("id") or "")
            item_url = str(
                item.get("webpage_url")
                or item.get("url")
                or (f"https://www.youtube.com/watch?v={vid_id}" if vid_id else "")
            )
            if not item_url:
                continue
            pl_entries.append(
                SearchResult(
                    title=str(item.get("title") or vid_id or "Untitled"),
                    url=item_url,
                    channel=str(item.get("uploader") or item.get("channel") or ""),
                    duration_text=format_duration(item.get("duration")),
                    video_id=vid_id,
                )
            )

    return MediaInfo(
        url=target_url,
        platform=detect_platform(target_url),
        title=str(info.get("title") or info.get("id") or "Untitled"),
        uploader=str(info.get("uploader") or info.get("channel") or "Unknown"),
        duration_seconds=float(duration_sec) if duration_sec is not None else None,
        duration_text=format_duration(duration_sec),
        is_playlist=is_playlist,
        entry_count=len(entries) if is_playlist else 1,
        thumbnail_url=info.get("thumbnail"),
        available_resolutions=resolutions,
        formats=tuple(formats),
        playlist_entries=tuple(pl_entries),
    )


def search_youtube(
    query: str,
    limit: int = 8,
    proxy: str | None = None,
) -> list[SearchResult]:
    """Search YouTube for videos matching a text query without downloading."""
    cleaned = query.strip()
    if not cleaned:
        raise ValueError("Search query cannot be empty.")

    ydl_opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "extract_flat": True,
    }
    if proxy:
        ydl_opts["proxy"] = proxy

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(f"ytsearch{max(1, limit)}:{cleaned}", download=False)
        if not info:
            return []

    results: list[SearchResult] = []
    for entry in info.get("entries") or []:
        if not entry:
            continue
        vid = str(entry.get("id") or "")
        url = str(
            entry.get("webpage_url")
            or entry.get("url")
            or (f"https://www.youtube.com/watch?v={vid}" if vid else "")
        )
        if not url:
            continue
        results.append(
            SearchResult(
                title=str(entry.get("title") or "Untitled"),
                url=url,
                channel=str(entry.get("uploader") or entry.get("channel") or "Unknown"),
                duration_text=format_duration(entry.get("duration")),
                video_id=vid,
            )
        )
    return results


def extract_audio_from_file(
    input_path: str | Path,
    output_path: str | Path | None = None,
    audio_format: AudioFormat = "mp3",
    bitrate: str = "192k",
    normalize_audio: bool = False,
    start_time: str | None = None,
    duration: str | None = None,
) -> Path:
    """Extract the audio track (optionally trimmed/normalized) from a local media file."""
    src = Path(input_path)
    if not src.exists():
        raise FileNotFoundError(f"Input file not found: {src}")

    fmt = audio_format.lower()
    if fmt not in AUDIO_CODEC_MAP:
        raise ValueError(
            f"Unsupported audio format '{audio_format}'. Choose from: {', '.join(SUPPORTED_AUDIO_FORMATS)}"
        )

    dst = Path(output_path) if output_path else src.with_suffix(f".{fmt}")
    dst.parent.mkdir(parents=True, exist_ok=True)

    args: list[str] = []
    if start_time:
        args.extend(["-ss", start_time])
    args.extend(["-i", str(src)])
    if duration:
        args.extend(["-t", duration])
    args.append("-vn")
    if normalize_audio:
        args.extend(["-af", "loudnorm"])
    args.extend(AUDIO_CODEC_MAP[fmt])
    if fmt not in ("wav", "flac") and bitrate:
        args.extend(["-b:a", bitrate])
    args.append(str(dst))

    _run_ffmpeg(args)
    return dst


def convert_media_file(
    input_path: str | Path,
    output_format: VideoContainer = "mp4",
    output_path: str | Path | None = None,
    crf: int = 23,
    max_height: int | None = None,
) -> Path:
    """Transcode/convert a local video to mp4, mkv, or webm with optional resolution scaling."""
    src = Path(input_path)
    if not src.exists():
        raise FileNotFoundError(f"Input file not found: {src}")

    container = output_format.lower()
    if container not in SUPPORTED_VIDEO_CONTAINERS:
        raise ValueError(
            f"Unsupported video container '{output_format}'. Choose from: {', '.join(SUPPORTED_VIDEO_CONTAINERS)}"
        )

    dst = Path(output_path) if output_path else src.with_name(f"{src.stem}_converted.{container}")
    dst.parent.mkdir(parents=True, exist_ok=True)

    args = ["-i", str(src)]
    if max_height and max_height > 0:
        args.extend(["-vf", f"scale=-2:'min({max_height},ih)'"])

    if container == "webm":
        args.extend(["-c:v", "libvpx-vp9", "-crf", str(crf), "-b:v", "0", "-c:a", "libopus"])
    else:
        args.extend(["-c:v", "libx264", "-crf", str(crf), "-pix_fmt", "yuv420p", "-c:a", "aac"])

    args.append(str(dst))
    _run_ffmpeg(args)
    return dst


def merge_video_audio(
    video_path: str | Path,
    audio_path: str | Path,
    output_path: str | Path | None = None,
) -> Path:
    """Mux a separate video file and audio file into a single container."""
    v_src = Path(video_path)
    a_src = Path(audio_path)
    if not v_src.exists():
        raise FileNotFoundError(f"Video file not found: {v_src}")
    if not a_src.exists():
        raise FileNotFoundError(f"Audio file not found: {a_src}")

    dst = Path(output_path) if output_path else v_src.with_name(f"{v_src.stem}_merged.mp4")
    dst.parent.mkdir(parents=True, exist_ok=True)

    audio_codec = "aac" if dst.suffix.lower() in (".mp4", ".m4v", ".mov") else "copy"
    _run_ffmpeg(
        [
            "-i",
            str(v_src),
            "-i",
            str(a_src),
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "copy",
            "-c:a",
            audio_codec,
            "-shortest",
            str(dst),
        ]
    )
    return dst


def extract_video_from_file(
    input_path: str | Path,
    output_path: str | Path | None = None,
    strip_audio: bool = True,
    start_time: str | None = None,
    duration: str | None = None,
) -> Path:
    """Extract a video-only (muted) stream or time-trimmed clip from a local video file."""
    src = Path(input_path)
    if not src.exists():
        raise FileNotFoundError(f"Input file not found: {src}")

    if output_path:
        dst = Path(output_path)
    else:
        suffix = "_video_only" if strip_audio else "_clip"
        dst = src.with_name(f"{src.stem}{suffix}{src.suffix}")

    dst.parent.mkdir(parents=True, exist_ok=True)

    args: list[str] = []
    if start_time:
        args.extend(["-ss", start_time])
    args.extend(["-i", str(src)])
    if duration:
        args.extend(["-t", duration])

    args.extend(["-c:v", "copy"])
    if strip_audio:
        args.append("-an")
    else:
        args.extend(["-c:a", "copy"])
    args.append(str(dst))

    _run_ffmpeg(args)
    return dst


def extract_thumbnail_from_file(
    input_path: str | Path,
    output_path: str | Path | None = None,
    timestamp: str = "00:00:01",
) -> Path:
    """Extract a single frame image (.jpg/.png) from a local video file."""
    src = Path(input_path)
    if not src.exists():
        raise FileNotFoundError(f"Input file not found: {src}")

    dst = Path(output_path) if output_path else src.with_name(f"{src.stem}_thumb.jpg")
    dst.parent.mkdir(parents=True, exist_ok=True)

    _run_ffmpeg(
        ["-ss", timestamp, "-i", str(src), "-frames:v", "1", "-strict", "unofficial", "-q:v", "2", str(dst)]
    )
    if (not dst.is_file() or dst.stat().st_size == 0) and timestamp != "00:00:00":
        _run_ffmpeg(
            ["-ss", "00:00:00", "-i", str(src), "-frames:v", "1", "-strict", "unofficial", "-q:v", "2", str(dst)]
        )
    if not dst.is_file() or dst.stat().st_size == 0:
        raise RuntimeError(f"Could not extract thumbnail frame from: {src.name}")
    return dst


def split_audio_video(
    input_path: str | Path,
    output_dir: str | Path | None = None,
    audio_format: AudioFormat = "mp3",
    bitrate: str = "192k",
) -> tuple[Path, Path]:
    """Split a local video file into separate muted video and audio files."""
    src = Path(input_path)
    target_dir = Path(output_dir) if output_dir else src.parent
    target_dir.mkdir(parents=True, exist_ok=True)

    video_out = extract_video_from_file(
        src,
        output_path=target_dir / f"{src.stem}_video_only{src.suffix}",
        strip_audio=True,
    )
    audio_out = extract_audio_from_file(
        src,
        output_path=target_dir / f"{src.stem}_audio.{audio_format.lower()}",
        audio_format=audio_format,
        bitrate=bitrate,
    )
    return video_out, audio_out


def _resolve_output_file(raw_path: Path, target_ext: str) -> Path:
    candidate = raw_path.with_suffix(f".{target_ext.lstrip('.')}")
    if candidate.exists():
        return candidate
    return raw_path


def download_media(
    url: str,
    output_dir: str | Path = "downloads",
    mode: DownloadMode = "video",
    quality: str = "best",
    format_id: str | None = None,
    video_container: VideoContainer = "mp4",
    audio_format: AudioFormat = "mp3",
    audio_bitrate: str = "192",
    cookies_file: str | Path | None = None,
    cookies_from_browser: str | None = None,
    allow_playlist: bool = False,
    playlist_items: str | None = None,
    clip_start: str | None = None,
    clip_end: str | None = None,
    download_subtitles: bool = False,
    subtitle_langs: str = "en",
    embed_subtitles: bool = False,
    embed_thumbnail: bool = False,
    embed_metadata: bool = True,
    download_thumbnail: bool = False,
    archive_file: str | Path | None = None,
    rate_limit: str | None = None,
    proxy: str | None = None,
    concurrent_fragments: int = 4,
    impersonate: str | None = None,
    filename_template: str = "%(title).120B [%(id)s].%(ext)s",
    sponsorblock_remove: bool = False,
    cancel_event: threading.Event | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> DownloadResult:
    """Download media from YouTube, Instagram, Facebook, TikTok, X, and 1700+ sites."""
    fmt_audio = audio_format.lower()
    if fmt_audio not in AUDIO_CODEC_MAP:
        raise ValueError(
            f"Unsupported audio format '{audio_format}'. Choose from: {', '.join(SUPPORTED_AUDIO_FORMATS)}"
        )
    container = video_container.lower()
    if container not in SUPPORTED_VIDEO_CONTAINERS:
        raise ValueError(
            f"Unsupported video container '{video_container}'. Choose from: {', '.join(SUPPORTED_VIDEO_CONTAINERS)}"
        )

    target_url = normalize_url(url)
    if not target_url:
        raise ValueError("URL cannot be empty.")

    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    platform = detect_platform(target_url)
    ffmpeg_path = get_ffmpeg_path()

    tmpl = filename_template.strip() or "%(title).120B [%(id)s].%(ext)s"
    ydl_opts: dict[str, Any] = {
        "outtmpl": str(out_dir / tmpl),
        "ffmpeg_location": ffmpeg_path,
        "noplaylist": not allow_playlist,
        "windowsfilenames": True,
        "quiet": True,
        "no_warnings": True,
        "progress_hooks": _make_progress_hook(on_progress, cancel_event=cancel_event),
    }
    _apply_auth_and_network_opts(
        ydl_opts,
        cookies_file=cookies_file,
        cookies_from_browser=cookies_from_browser,
        proxy=proxy,
        rate_limit=rate_limit,
        concurrent_fragments=concurrent_fragments,
        impersonate=impersonate,
    )

    if allow_playlist and playlist_items:
        ydl_opts["playlist_items"] = playlist_items
    if archive_file:
        ydl_opts["download_archive"] = str(archive_file)
    if download_thumbnail or embed_thumbnail:
        ydl_opts["writethumbnail"] = True

    if clip_start or clip_end:
        start_sec = parse_duration(clip_start) if clip_start else 0
        end_sec = parse_duration(clip_end) if clip_end else float("inf")
        if start_sec is None or end_sec is None:
            raise ValueError("Invalid clip timestamp. Use HH:MM:SS, MM:SS, or seconds.")
        ydl_opts["download_ranges"] = download_range_func(None, [(float(start_sec), float(end_sec))])
        ydl_opts["force_keyframes_at_cuts"] = True

    if download_subtitles or embed_subtitles:
        langs = [lang.strip() for lang in subtitle_langs.split(",") if lang.strip()] or ["en"]
        ydl_opts["writesubtitles"] = True
        ydl_opts["writeautomaticsub"] = True
        ydl_opts["subtitleslangs"] = langs

    postprocessors: list[dict[str, Any]] = []
    if mode == "audio":
        ydl_opts["format"] = format_id.strip() if (format_id and format_id.strip()) else "bestaudio/best"
        postprocessors.append(
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": fmt_audio,
                "preferredquality": str(audio_bitrate).rstrip("kK"),
            }
        )
    elif mode == "video-only":
        ydl_opts["format"] = _build_video_only_selector(quality, format_id=format_id)
        postprocessors.append({"key": "FFmpegVideoConvertor", "preferedformat": container})
    else:
        ydl_opts["format"] = _build_video_format_selector(quality, format_id=format_id)
        ydl_opts["merge_output_format"] = container

    if sponsorblock_remove:
        postprocessors.append(
            {
                "key": "SponsorBlock",
                "categories": ("sponsor", "selfpromo", "interaction"),
                "when": "after_filter",
            }
        )
        postprocessors.append(
            {
                "key": "ModifyChapters",
                "remove_sponsor_segments": ("sponsor", "selfpromo", "interaction"),
            }
        )
    if embed_subtitles and mode != "audio":
        postprocessors.append({"key": "FFmpegEmbedSubtitle"})
    if embed_metadata:
        postprocessors.append({"key": "FFmpegMetadata", "add_metadata": True})
    if (embed_thumbnail and fmt_audio in ("mp3", "m4a", "opus", "flac")) or (embed_thumbnail and mode != "audio"):
        postprocessors.append({"key": "EmbedThumbnail"})

    if postprocessors:
        ydl_opts["postprocessors"] = postprocessors

    info, raw_paths = _extract_with_optional_impersonate_retry(target_url, ydl_opts, download=True)
    title = str(info.get("title") or info.get("id") or "media")
    if not raw_paths:
        return DownloadResult(platform=platform, title=title)

    if mode == "audio":
        resolved = [_resolve_output_file(p, fmt_audio) for p in raw_paths]
        return DownloadResult(
            platform=platform,
            title=title,
            audio_path=resolved[0],
            extra_files=tuple(resolved[1:]),
        )

    if mode == "video-only":
        resolved_vo: list[Path] = []
        for raw_p in raw_paths:
            vo_path = _resolve_output_file(raw_p, container)
            if vo_path.exists():
                muted = extract_video_from_file(
                    vo_path,
                    output_path=vo_path.with_name(f"{vo_path.stem}_video_only{vo_path.suffix}"),
                    strip_audio=True,
                )
                vo_path.unlink(missing_ok=True)
                muted.replace(vo_path)
            resolved_vo.append(vo_path)
        return DownloadResult(
            platform=platform,
            title=title,
            video_only_path=resolved_vo[0],
            extra_files=tuple(resolved_vo[1:]),
        )

    resolved_videos = [_resolve_output_file(p, container) for p in raw_paths]
    if mode == "both":
        bitrate_str = f"{str(audio_bitrate).rstrip('kK')}k"
        primary_vo: Path | None = None
        primary_au: Path | None = None
        extras: list[Path] = []
        for idx, vid in enumerate(resolved_videos):
            if not vid.exists():
                continue
            vo_p, au_p = split_audio_video(vid, output_dir=out_dir, audio_format=fmt_audio, bitrate=bitrate_str)
            if idx == 0:
                primary_vo, primary_au = vo_p, au_p
            else:
                extras.extend([vid, vo_p, au_p])
        return DownloadResult(
            platform=platform,
            title=title,
            video_path=resolved_videos[0],
            audio_path=primary_au,
            video_only_path=primary_vo,
            extra_files=tuple(extras),
        )

    return DownloadResult(
        platform=platform,
        title=title,
        video_path=resolved_videos[0],
        extra_files=tuple(resolved_videos[1:]),
    )


def download_batch(
    urls: list[str],
    max_workers: int = 1,
    on_item_done: Callable[[BatchItemResult], None] | None = None,
    **download_kwargs: Any,
) -> list[BatchItemResult]:
    """Download multiple URLs across any supported platform sequentially or in parallel."""
    cleaned = [u.strip() for u in urls if u.strip()]
    if not cleaned:
        return []

    def _run_one(target_url: str) -> BatchItemResult:
        try:
            res = download_media(target_url, **download_kwargs)
            item = BatchItemResult(url=target_url, success=True, result=res)
        except Exception as exc:
            item = BatchItemResult(url=target_url, success=False, error=str(exc))
        if on_item_done is not None:
            on_item_done(item)
        return item

    if max_workers <= 1:
        return [_run_one(u) for u in cleaned]

    results_by_url: dict[str, BatchItemResult] = {}
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futures = {pool.submit(_run_one, u): u for u in cleaned}
        for future in as_completed(futures):
            u = futures[future]
            results_by_url[u] = future.result()
    return [results_by_url[u] for u in cleaned]


# ---------------------------------------------------------------------------
# PyQt6 Desktop Studio UI
# ---------------------------------------------------------------------------

PLATFORM_BADGE_STYLES: dict[str, tuple[str, str, str]] = {
    "youtube": ("YouTube", "#7f1d1d", "#fecaca"),
    "instagram": ("Instagram", "#831843", "#fbcfe8"),
    "facebook": ("Facebook", "#1d4ed8", "#dbeafe"),
    "tiktok": ("TikTok", "#115e59", "#99f6e4"),
    "twitter": ("X / Twitter", "#1e293b", "#f1f5f9"),
    "reddit": ("Reddit", "#9a3412", "#fed7aa"),
    "vimeo": ("Vimeo", "#0369a1", "#bae6fd"),
    "twitch": ("Twitch", "#581c87", "#e9d5ff"),
    "dailymotion": ("Dailymotion", "#1e3a8a", "#bfdbfe"),
    "soundcloud": ("SoundCloud", "#9a3412", "#ffedd5"),
    "pinterest": ("Pinterest", "#991b1b", "#fecaca"),
    "threads": ("Threads", "#27272a", "#f4f4f5"),
    "bilibili": ("Bilibili", "#0369a1", "#e0f2fe"),
    "linkedin": ("LinkedIn", "#1e40af", "#dbeafe"),
    "snapchat": ("Snapchat", "#854d0e", "#fef08a"),
    "rumble": ("Rumble", "#166534", "#dcfce7"),
    "kick": ("Kick", "#15803d", "#bbf7d0"),
    "streamable": ("Streamable", "#1d4ed8", "#dbeafe"),
    "vk": ("VK Video", "#1e3a8a", "#dbeafe"),
    "bluesky": ("Bluesky", "#0284c7", "#e0f2fe"),
    "other": ("Supported URL", "#1e3a8a", "#bfdbfe"),
}

MODERN_STYLESHEET = """
QMainWindow, QScrollArea, QWidget#scrollContent {
    background-color: #090b10;
    color: #e5e9f2;
    font-family: "Segoe UI", Arial, sans-serif;
    font-size: 10pt;
}
QFrame#rootFrame {
    background-color: #090b10;
    border: 1px solid #263047;
}

/* Custom Title Bar */
QFrame#titleBar {
    background-color: #0d1018;
    border-bottom: 1px solid #1b2233;
}
QLabel#titleBarText {
    color: #f8fafc;
    font-size: 10pt;
    font-weight: 700;
    letter-spacing: 0.3px;
}
QLabel#proPill {
    background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #2563eb, stop:1 #7c3aed);
    color: #ffffff;
    border-radius: 7px;
    padding: 2px 7px;
    font-size: 7.5pt;
    font-weight: 800;
    letter-spacing: 0.8px;
}
QPushButton#winControlBtn, QPushButton#winCloseBtn {
    background-color: transparent;
    border: none;
    border-radius: 6px;
    color: #94a3b8;
    font-size: 10.5pt;
    font-weight: 600;
    padding: 0px;
}
QPushButton#winControlBtn:hover {
    background-color: #1e2638;
    color: #ffffff;
}
QPushButton#winCloseBtn:hover {
    background-color: #dc2626;
    color: #ffffff;
}

/* Custom Scrollbars */
QScrollBar:vertical {
    background: transparent;
    width: 7px;
    margin: 4px 2px 4px 0px;
}
QScrollBar::handle:vertical {
    background: #273045;
    border-radius: 3px;
    min-height: 28px;
}
QScrollBar::handle:vertical:hover {
    background: #3b4b6e;
}
QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical {
    height: 0px;
}

/* Sidebar */
QFrame#sidebar {
    background-color: #0c0f17;
    border-right: 1px solid #1a2132;
}
QLabel#brandTitle {
    font-size: 12pt;
    font-weight: 800;
    color: #ffffff;
    letter-spacing: 0.5px;
}
QLabel#brandSubtitle {
    font-size: 8.5pt;
    color: #7c869e;
}
QPushButton#navButton {
    text-align: left;
    padding: 10px 14px;
    border-radius: 8px;
    border: 1px solid transparent;
    border-left: 3px solid transparent;
    background-color: transparent;
    color: #94a3b8;
    font-weight: 600;
}
QPushButton#navButton:hover {
    background-color: #141a28;
    color: #f1f5f9;
}
QPushButton#navButton:checked {
    background-color: #161f33;
    border: 1px solid #263554;
    border-left: 3px solid #60a5fa;
    color: #ffffff;
}
QFrame#envCard {
    background-color: #111622;
    border: 1px solid #1e2638;
    border-radius: 10px;
}

/* Cards & Typography */
QFrame#card {
    background-color: #0f131d;
    border: 1px solid #1d2536;
    border-radius: 12px;
}
QFrame#dropCard {
    background-color: #0e121c;
    border: 2px dashed #2e3b59;
    border-radius: 12px;
}
QFrame#dropCard:hover {
    border-color: #60a5fa;
}
QLabel#pageTitle {
    font-size: 15pt;
    font-weight: 800;
    color: #ffffff;
}
QLabel#pageSubtitle {
    font-size: 9.5pt;
    color: #8490a8;
}
QLabel#cardTitle {
    font-size: 10pt;
    font-weight: 700;
    color: #cbd5e1;
}
QLabel#fieldLabel {
    font-size: 9pt;
    font-weight: 600;
    color: #8b95ad;
}

/* Mode Segmented Cards */
QPushButton#modeCard {
    background-color: #121724;
    border: 1px solid #222b40;
    border-radius: 10px;
    padding: 10px 12px;
    text-align: left;
    color: #b7c1d6;
    font-weight: 600;
}
QPushButton#modeCard:hover {
    background-color: #182032;
    border-color: #364566;
}
QPushButton#modeCard:checked {
    background: qlineargradient(x1:0, y1:0, x2:1, y2:1, stop:0 #172544, stop:1 #1e1b4b);
    border: 1.5px solid #60a5fa;
    color: #ffffff;
}

/* Inputs */
QLineEdit, QComboBox, QPlainTextEdit, QListWidget {
    background-color: #090b12;
    border: 1px solid #232c40;
    border-radius: 8px;
    padding: 7px 11px;
    color: #f1f5f9;
    selection-background-color: #3b82f6;
}
QLineEdit:focus, QComboBox:focus, QPlainTextEdit:focus, QListWidget:focus {
    border-color: #60a5fa;
}
QLineEdit:disabled, QComboBox:disabled {
    background-color: #0d1018;
    color: #515a6e;
    border-color: #181e2c;
}
QListWidget::item {
    padding: 7px 10px;
    border-radius: 6px;
    margin: 2px 0px;
}
QListWidget::item:hover {
    background-color: #161d2e;
}
QListWidget::item:selected {
    background-color: #1d2c4d;
    color: #ffffff;
}
QFrame#toastBanner {
    background-color: #102a22;
    border: 1px solid #34d399;
    border-radius: 10px;
}
QLabel#toastLabel {
    color: #ecfdf5;
    font-weight: 600;
    font-size: 9.5pt;
}
QCheckBox {
    color: #cbd5e1;
    spacing: 8px;
}
QCheckBox::indicator {
    width: 16px;
    height: 16px;
    border-radius: 4px;
    border: 1px solid #37435e;
    background-color: #090b12;
}
QCheckBox::indicator:checked {
    background-color: #4f7cff;
    border-color: #4f7cff;
}

/* Buttons */
QPushButton {
    background-color: #182032;
    border: 1px solid #2b354d;
    border-radius: 8px;
    padding: 7px 14px;
    color: #e2e8f0;
    font-weight: 600;
}
QPushButton:hover {
    background-color: #222d45;
}
QPushButton:disabled {
    background-color: #121622;
    border-color: #1b2232;
    color: #555f75;
}
QPushButton#primaryButton {
    background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #2563eb, stop:1 #6366f1);
    border: 1px solid #60a5fa;
    border-radius: 9px;
    padding: 10px 22px;
    color: #ffffff;
    font-size: 10.5pt;
    font-weight: 700;
}
QPushButton#primaryButton:hover {
    background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #1d4ed8, stop:1 #4f46e5);
}
QPushButton#primaryButton:disabled {
    background: #1b2d5c;
    border-color: #273c73;
    color: #7d96d6;
}
QPushButton#dangerButton {
    background-color: #7f1d1d;
    border: 1px solid #991b1b;
    color: #fecaca;
}
QPushButton#dangerButton:hover {
    background-color: #991b1b;
}

/* Footer Dock & Progress */
QFrame#footerDock {
    background-color: #0d1018;
    border-top: 1px solid #1b2233;
}
QProgressBar {
    background-color: #171d2c;
    border: none;
    border-radius: 4px;
    height: 8px;
    text-align: center;
}
QProgressBar::chunk {
    background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #3b82f6, stop:1 #8b5cf6);
    border-radius: 4px;
}
QLabel#platformBadge {
    padding: 4px 12px;
    border-radius: 12px;
    font-weight: 700;
    font-size: 8.5pt;
    background-color: #1b2232;
    color: #8b95ad;
}
"""

MODE_CARDS: tuple[tuple[DownloadMode, str], ...] = (
    ("video", "Full Video\nVideo + Audio"),
    ("audio", "Audio Only\nMP3 / WAV / FLAC"),
    ("video-only", "Video Only\nMuted Video"),
    ("both", "Split Both\nVideo + Audio + Muted"),
)

LOCAL_ACTION_CARDS: tuple[tuple[str, str], ...] = (
    ("audio", "Extract Audio\nMP3 / WAV / Loudnorm"),
    ("video", "Video Only / Clip\nMute or Trim"),
    ("split", "Split Both\nAudio + Muted"),
    ("convert", "Convert / Resize\nMP4 / MKV / WEBM"),
    ("merge", "Merge Tracks\nVideo + Audio"),
    ("thumbnail", "Thumbnail\n.JPG Frame"),
)


def _open_folder(folder: Path) -> None:
    """Open a directory in the OS file explorer (or the parent folder of a file path)."""
    if folder.is_dir():
        target = folder
    elif folder.is_file() or (not folder.exists() and folder.suffix != ""):
        target = folder.parent
    else:
        target = folder
    target.mkdir(parents=True, exist_ok=True)
    if sys.platform == "win32":
        os.startfile(str(target))  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(target)])
    else:
        subprocess.Popen(["xdg-open", str(target)])


def _open_file(path: Path) -> None:
    """Open a specific file with the OS default player/application."""
    if not path.exists():
        return
    if sys.platform == "win32":
        os.startfile(str(path))  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(path)])
    else:
        subprocess.Popen(["xdg-open", str(path)])


class InfoWorker(QThread):
    """Background worker to fetch URL metadata, exact format IDs & thumbnail preview."""

    succeeded = pyqtSignal(object, bytes)
    failed = pyqtSignal(str)

    def __init__(
        self,
        url: str,
        cookies_file: Path | None,
        cookies_from_browser: str | None,
        proxy: str | None,
    ) -> None:
        super().__init__()
        self.url = url
        self.cookies_file = cookies_file
        self.cookies_from_browser = cookies_from_browser
        self.proxy = proxy

    def run(self) -> None:
        try:
            info = fetch_media_info(
                self.url,
                cookies_file=self.cookies_file,
                cookies_from_browser=self.cookies_from_browser,
                proxy=self.proxy,
            )
            thumb_bytes = b""
            if info.thumbnail_url and info.thumbnail_url.startswith(("http://", "https://")):
                try:
                    req = urllib.request.Request(
                        info.thumbnail_url,
                        headers={"User-Agent": "Mozilla/5.0"},
                    )
                    with urllib.request.urlopen(req, timeout=5) as resp:
                        thumb_bytes = resp.read(2 * 1024 * 1024)
                except Exception:
                    thumb_bytes = b""
            self.succeeded.emit(info, thumb_bytes)
        except Exception as exc:
            self.failed.emit(str(exc))


class SearchWorker(QThread):
    """Background worker to search YouTube without downloading."""

    succeeded = pyqtSignal(list)
    failed = pyqtSignal(str)

    def __init__(self, query: str, limit: int = 10, proxy: str | None = None) -> None:
        super().__init__()
        self.query = query
        self.limit = limit
        self.proxy = proxy

    def run(self) -> None:
        try:
            self.succeeded.emit(search_youtube(self.query, limit=self.limit, proxy=self.proxy))
        except Exception as exc:
            self.failed.emit(str(exc))


class DownloadWorker(QThread):
    """Background worker for single URL downloads via yt-dlp."""

    progress = pyqtSignal(int, str)
    log = pyqtSignal(str)
    succeeded = pyqtSignal(object, Path)
    failed = pyqtSignal(str)

    def __init__(self, url: str, output_dir: Path, cancel_event: threading.Event, **kwargs: Any) -> None:
        super().__init__()
        self.url = url
        self.output_dir = output_dir
        self.cancel_event = cancel_event
        self.kwargs = kwargs
        self._last_emit_ts = 0.0

    def _on_progress(self, status: dict[str, Any]) -> None:
        state = status.get("status")
        if state == "downloading":
            total = status.get("total_bytes") or status.get("total_bytes_estimate") or 0
            downloaded = status.get("downloaded_bytes") or 0
            pct = int(downloaded * 100 / total) if total > 0 else 0
            now = time.monotonic()
            if pct < 99 and (now - self._last_emit_ts) < 0.06:
                return
            self._last_emit_ts = now
            speed = status.get("speed")
            speed_txt = f" • {speed / (1024 * 1024):.2f} MB/s" if speed else ""
            eta = status.get("eta")
            eta_txt = f" • ETA {eta}s" if eta is not None else ""
            self.progress.emit(min(pct, 99), f"Downloading... {pct}%{speed_txt}{eta_txt}")
        elif state == "finished":
            filename = Path(str(status.get("filename", "stream"))).name
            self.progress.emit(-1, "Processing / merging with FFmpeg...")
            self.log.emit(f"Downloaded stream: {filename}")

    def run(self) -> None:
        try:
            self.log.emit(f"Starting {self.kwargs.get('mode', 'video')} download: {self.url}")
            result = download_media(
                url=self.url,
                output_dir=self.output_dir,
                cancel_event=self.cancel_event,
                on_progress=self._on_progress,
                **self.kwargs,
            )
            self.progress.emit(100, "Completed")
            self.succeeded.emit(result, self.output_dir)
        except Exception as exc:
            self.progress.emit(0, "Failed")
            self.failed.emit(str(exc))


class BatchWorker(QThread):
    """Background worker for multi-URL batch downloads."""

    progress = pyqtSignal(int, str)
    log = pyqtSignal(str)
    item_done = pyqtSignal(object)
    succeeded = pyqtSignal(list, Path)
    failed = pyqtSignal(str)

    def __init__(
        self,
        urls: list[str],
        output_dir: Path,
        max_workers: int,
        cancel_event: threading.Event,
        **kwargs: Any,
    ) -> None:
        super().__init__()
        self.urls = urls
        self.output_dir = output_dir
        self.max_workers = max_workers
        self.cancel_event = cancel_event
        self.kwargs = kwargs
        self._done_count = 0

    def _on_item(self, item: BatchItemResult) -> None:
        self._done_count += 1
        pct = int(self._done_count * 100 / max(1, len(self.urls)))
        status_word = "OK" if item.success else f"FAIL ({item.error})"
        self.log.emit(f"[{self._done_count}/{len(self.urls)}] {status_word}: {item.url}")
        self.progress.emit(pct, f"Batch: {self._done_count}/{len(self.urls)} completed")
        self.item_done.emit(item)

    def run(self) -> None:
        try:
            self.log.emit(f"Starting batch of {len(self.urls)} URL(s) (workers={self.max_workers})...")
            results = download_batch(
                self.urls,
                max_workers=self.max_workers,
                on_item_done=self._on_item,
                output_dir=self.output_dir,
                cancel_event=self.cancel_event,
                **self.kwargs,
            )
            if self.cancel_event.is_set():
                self.progress.emit(0, "Batch Cancelled")
            else:
                self.progress.emit(100, "Batch Completed")
            self.succeeded.emit(results, self.output_dir)
        except Exception as exc:
            self.progress.emit(0, "Batch Failed")
            self.failed.emit(str(exc))


class LocalExtractWorker(QThread):
    """Background worker for local FFmpeg audio/video/thumbnail extraction."""

    progress = pyqtSignal(int, str)
    log = pyqtSignal(str)
    succeeded = pyqtSignal(list, Path)
    failed = pyqtSignal(str)

    def __init__(
        self,
        action: str,
        input_file: Path,
        output_dir: Path,
        audio_format: AudioFormat,
        bitrate: str,
        keep_audio: bool,
        start_time: str | None,
        duration: str | None,
        thumb_timestamp: str = "00:00:01",
        normalize_audio: bool = False,
        convert_container: VideoContainer = "mp4",
        convert_max_height: int | None = None,
        merge_audio_file: Path | None = None,
    ) -> None:
        super().__init__()
        self.action = action
        self.input_file = input_file
        self.output_dir = output_dir
        self.audio_format = audio_format
        self.bitrate = bitrate
        self.keep_audio = keep_audio
        self.start_time = start_time
        self.duration = duration
        self.thumb_timestamp = thumb_timestamp
        self.normalize_audio = normalize_audio
        self.convert_container = convert_container
        self.convert_max_height = convert_max_height
        self.merge_audio_file = merge_audio_file

    def run(self) -> None:
        try:
            self.progress.emit(-1, "Processing with FFmpeg...")
            self.output_dir.mkdir(parents=True, exist_ok=True)
            produced: list[Path] = []

            if self.action == "audio":
                out_file = self.output_dir / f"{self.input_file.stem}.{self.audio_format}"
                self.log.emit(f"Extracting {self.audio_format.upper()} audio from {self.input_file.name}...")
                produced.append(
                    extract_audio_from_file(
                        self.input_file,
                        output_path=out_file,
                        audio_format=self.audio_format,
                        bitrate=self.bitrate,
                        normalize_audio=self.normalize_audio,
                        start_time=self.start_time,
                        duration=self.duration,
                    )
                )
            elif self.action == "video":
                suffix = "_clip" if self.keep_audio else "_video_only"
                out_file = self.output_dir / f"{self.input_file.stem}{suffix}{self.input_file.suffix}"
                self.log.emit(f"Extracting video from {self.input_file.name}...")
                produced.append(
                    extract_video_from_file(
                        self.input_file,
                        output_path=out_file,
                        strip_audio=not self.keep_audio,
                        start_time=self.start_time or None,
                        duration=self.duration or None,
                    )
                )
            elif self.action == "convert":
                out_file = self.output_dir / f"{self.input_file.stem}_converted.{self.convert_container}"
                self.log.emit(f"Converting {self.input_file.name} to {self.convert_container.upper()}...")
                produced.append(
                    convert_media_file(
                        self.input_file,
                        output_format=self.convert_container,
                        output_path=out_file,
                        max_height=self.convert_max_height,
                    )
                )
            elif self.action == "merge":
                if not self.merge_audio_file or not self.merge_audio_file.is_file():
                    raise FileNotFoundError("Please select a valid audio track to merge.")
                out_file = self.output_dir / f"{self.input_file.stem}_merged.mp4"
                self.log.emit(f"Merging {self.input_file.name} + {self.merge_audio_file.name}...")
                produced.append(merge_video_audio(self.input_file, self.merge_audio_file, output_path=out_file))
            elif self.action == "thumbnail":
                out_file = self.output_dir / f"{self.input_file.stem}_thumb.jpg"
                self.log.emit(f"Capturing thumbnail at {self.thumb_timestamp} from {self.input_file.name}...")
                produced.append(
                    extract_thumbnail_from_file(
                        self.input_file,
                        output_path=out_file,
                        timestamp=self.thumb_timestamp or "00:00:01",
                    )
                )
            else:
                self.log.emit(f"Splitting audio & muted video from {self.input_file.name}...")
                vid_out, aud_out = split_audio_video(
                    self.input_file,
                    output_dir=self.output_dir,
                    audio_format=self.audio_format,
                    bitrate=self.bitrate,
                )
                produced.extend([vid_out, aud_out])

            self.progress.emit(100, "Completed")
            self.succeeded.emit(produced, self.output_dir)
        except Exception as exc:
            self.progress.emit(0, "Failed")
            self.failed.emit(str(exc))


def create_downloader_pixmap(size: int = 64) -> QPixmap:
    """Render a crisp gradient downloader icon pixmap via QPainter."""
    pm = QPixmap(size, size)
    pm.fill(Qt.GlobalColor.transparent)
    p = QPainter(pm)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)

    pad = size * 0.06
    rect = QRectF(pad, pad, size - 2 * pad, size - 2 * pad)
    grad = QLinearGradient(rect.topLeft(), rect.bottomRight())
    grad.setColorAt(0.0, QColor("#2563eb"))
    grad.setColorAt(0.55, QColor("#4f46e5"))
    grad.setColorAt(1.0, QColor("#7c3aed"))

    p.setPen(QPen(QColor("#93c5fd"), max(1.0, size * 0.03)))
    p.setBrush(grad)
    p.drawRoundedRect(rect, size * 0.24, size * 0.24)

    cx = size * 0.5
    pen = QPen(
        QColor("#ffffff"),
        max(1.6, size * 0.095),
        Qt.PenStyle.SolidLine,
        Qt.PenCapStyle.RoundCap,
        Qt.PenJoinStyle.RoundJoin,
    )
    p.setPen(pen)
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.drawLine(QPointF(cx, size * 0.25), QPointF(cx, size * 0.60))

    arrow = QPainterPath()
    arrow.moveTo(cx - size * 0.17, size * 0.45)
    arrow.lineTo(cx, size * 0.62)
    arrow.lineTo(cx + size * 0.17, size * 0.45)
    p.drawPath(arrow)

    tray = QPainterPath()
    tray.moveTo(size * 0.26, size * 0.66)
    tray.lineTo(size * 0.26, size * 0.74)
    tray.lineTo(size * 0.74, size * 0.74)
    tray.lineTo(size * 0.74, size * 0.66)
    p.drawPath(tray)
    p.end()
    return pm


def get_app_icon() -> QIcon:
    """Return the custom downloader QIcon from assets/ or vector-rendered fallback."""
    base_dirs = [Path(__file__).resolve().parent]
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        base_dirs.insert(0, Path(meipass))

    for base in base_dirs:
        for rel in ("assets/app_icon.ico", "assets/app_icon.png"):
            candidate = base / rel
            if candidate.is_file():
                icon = QIcon(str(candidate))
                if not icon.isNull():
                    return icon

    icon = QIcon()
    for sz in (16, 24, 32, 48, 64, 128):
        icon.addPixmap(create_downloader_pixmap(sz))
    return icon


class SupportedSitesDialog(QDialog):
    """Searchable dialog listing all yt-dlp supported platforms & extractors."""

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Supported Platforms")
        self.setMinimumSize(460, 500)
        self._all_sites = list_supported_sites()

        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 16, 16, 16)
        layout.setSpacing(10)

        hdr = QLabel(f"{len(self._all_sites)} Supported Platforms & Extractors")
        hdr.setObjectName("cardTitle")
        layout.addWidget(hdr)

        self.filter_input = QLineEdit()
        self.filter_input.setPlaceholderText("Filter sites (e.g. facebook, instagram, tiktok, vimeo, reddit)...")
        self.filter_input.textChanged.connect(self._refresh)
        layout.addWidget(self.filter_input)

        self.site_list = QListWidget()
        layout.addWidget(self.site_list, stretch=1)
        self._refresh("")

    def _refresh(self, text: str) -> None:
        q = text.strip().lower()
        self.site_list.clear()
        matches = [s for s in self._all_sites if q in s.lower()] if q else self._all_sites
        self.site_list.addItems(matches if q else matches[:400])


class CustomTitleBar(QFrame):
    """Custom frameless window header bar with drag, double-click & window controls."""

    def __init__(self, window: QMainWindow) -> None:
        super().__init__(window)
        self._window = window
        self._drag_offset: QPoint | None = None
        self.setObjectName("titleBar")
        self.setFixedHeight(44)

        layout = QHBoxLayout(self)
        layout.setContentsMargins(14, 0, 10, 0)
        layout.setSpacing(10)

        self.icon_label = QLabel()
        self.icon_label.setPixmap(create_downloader_pixmap(22))
        self.icon_label.setFixedSize(22, 22)

        self.title_label = QLabel("Media Studio — Multi-Platform Downloader")
        self.title_label.setObjectName("titleBarText")

        self.pro_pill = QLabel("PRO")
        self.pro_pill.setObjectName("proPill")
        self.pro_pill.setFixedHeight(20)
        self.pro_pill.setAlignment(Qt.AlignmentFlag.AlignCenter)

        self.min_btn = QPushButton("—")
        self.min_btn.setObjectName("winControlBtn")
        self.min_btn.setFixedSize(34, 28)
        self.min_btn.setToolTip("Minimize")
        self.min_btn.clicked.connect(self._window.showMinimized)

        self.max_btn = QPushButton("□")
        self.max_btn.setObjectName("winControlBtn")
        self.max_btn.setFixedSize(34, 28)
        self.max_btn.setToolTip("Maximize / Restore")
        self.max_btn.clicked.connect(self._toggle_maximize)

        self.close_btn = QPushButton("✕")
        self.close_btn.setObjectName("winCloseBtn")
        self.close_btn.setFixedSize(34, 28)
        self.close_btn.setToolTip("Close")
        self.close_btn.clicked.connect(self._window.close)

        layout.addWidget(self.icon_label)
        layout.addWidget(self.title_label)
        layout.addWidget(self.pro_pill)
        layout.addStretch()
        layout.addWidget(self.min_btn)
        layout.addWidget(self.max_btn)
        layout.addWidget(self.close_btn)

    def _toggle_maximize(self) -> None:
        if self._window.isMaximized():
            self._window.showNormal()
            self.max_btn.setText("□")
        else:
            self._window.showMaximized()
            self.max_btn.setText("❐")

    def mouseDoubleClickEvent(self, event: QMouseEvent | None) -> None:
        if event and event.button() == Qt.MouseButton.LeftButton:
            self._toggle_maximize()

    def mousePressEvent(self, event: QMouseEvent | None) -> None:
        if event and event.button() == Qt.MouseButton.LeftButton:
            wh = self._window.windowHandle()
            if wh is not None and wh.startSystemMove():
                return
            if not self._window.isMaximized():
                self._drag_offset = event.globalPosition().toPoint() - self._window.frameGeometry().topLeft()


class ToastBanner(QFrame):
    """Non-blocking floating completion toast with optional action button & fade."""

    def __init__(self, parent: QWidget) -> None:
        super().__init__(parent)
        self.setObjectName("toastBanner")
        self.hide()
        self._action_cb: Any = None

        layout = QHBoxLayout(self)
        layout.setContentsMargins(14, 8, 12, 8)
        layout.setSpacing(10)
        self.label = QLabel()
        self.label.setObjectName("toastLabel")
        self.action_btn = QPushButton()
        self.action_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.action_btn.setStyleSheet(
            "background-color: #10b981; border: none; border-radius: 6px; padding: 4px 10px; color: #052e16; font-weight: 700; font-size: 8.5pt;"
        )
        self.action_btn.clicked.connect(self._trigger_action)
        self.action_btn.hide()
        layout.addWidget(self.label)
        layout.addWidget(self.action_btn)

        self._effect = QGraphicsOpacityEffect(self)
        self._effect.setOpacity(0.0)
        self.setGraphicsEffect(self._effect)

        self._anim = QPropertyAnimation(self._effect, b"opacity", self)
        self._anim.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._anim.finished.connect(self._on_anim_finished)

        self._hide_timer = QTimer(self)
        self._hide_timer.setSingleShot(True)
        self._hide_timer.timeout.connect(self.fade_out)
        self._hiding = False

    def _trigger_action(self) -> None:
        cb = self._action_cb
        self.fade_out()
        if callable(cb):
            cb()

    def show_message(
        self,
        text: str,
        duration_ms: int = 3800,
        action_label: str | None = None,
        on_action: Any = None,
    ) -> None:
        self._hide_timer.stop()
        self._hiding = False
        self.label.setText(text)
        self._action_cb = on_action
        if action_label and callable(on_action):
            self.action_btn.setText(action_label)
            self.action_btn.show()
        else:
            self.action_btn.hide()
        self.adjustSize()
        self._reposition()
        self.show()
        self.raise_()
        self._anim.stop()
        self._anim.setDuration(180)
        self._anim.setStartValue(self._effect.opacity())
        self._anim.setEndValue(1.0)
        self._anim.start()
        self._hide_timer.start(duration_ms)

    def fade_out(self) -> None:
        self._hiding = True
        self._anim.stop()
        self._anim.setDuration(240)
        self._anim.setStartValue(self._effect.opacity())
        self._anim.setEndValue(0.0)
        self._anim.start()

    def _on_anim_finished(self) -> None:
        if self._hiding and self._effect.opacity() <= 0.01:
            self.hide()

    def _reposition(self) -> None:
        parent = self.parentWidget()
        if parent:
            x = max(16, parent.width() - self.width() - 22)
            y = max(56, parent.height() - self.height() - 78)
            self.move(x, y)

    def mouseMoveEvent(self, event: QMouseEvent | None) -> None:
        if (
            event
            and self._drag_offset is not None
            and event.buttons() & Qt.MouseButton.LeftButton
            and not self._window.isMaximized()
        ):
            self._window.move(event.globalPosition().toPoint() - self._drag_offset)

    def mouseReleaseEvent(self, _event: QMouseEvent | None) -> None:
        self._drag_offset = None


class MainWindow(QMainWindow):
    """Main desktop studio window with custom frameless title bar, persistence & rich tools."""

    def __init__(self, config_dir: Path | None = None) -> None:
        super().__init__()
        self.setWindowTitle("Media Studio — Multi-Platform Downloader")
        self.setWindowFlags(Qt.WindowType.Window | Qt.WindowType.FramelessWindowHint)
        self.setWindowIcon(get_app_icon())
        self.setMinimumSize(1120, 830)
        self.setAcceptDrops(True)

        self._config_dir = config_dir
        self._worker: QThread | None = None
        self._aux_worker: QThread | None = None
        self._cancel_event = threading.Event()
        self._last_output_dir = Path("downloads").resolve()
        self._selected_mode: DownloadMode = "video"
        self._selected_local_action: str = "audio"
        self._search_results: list[SearchResult] = []
        self._last_clipboard_url: str = ""
        self._last_inspected_url: str = ""
        self._info_silent: bool = False
        self._page_anim: QPropertyAnimation | None = None
        self._prog_anim: QPropertyAnimation | None = None
        self._resize_margin = 6

        self._auto_fetch_timer = QTimer(self)
        self._auto_fetch_timer.setSingleShot(True)
        self._auto_fetch_timer.setInterval(500)
        self._auto_fetch_timer.timeout.connect(lambda: self._fetch_info(silent=True))

        root = QFrame()
        root.setObjectName("rootFrame")
        self.setCentralWidget(root)

        outer_layout = QVBoxLayout(root)
        outer_layout.setContentsMargins(1, 1, 1, 1)
        outer_layout.setSpacing(0)

        self.title_bar = CustomTitleBar(self)
        outer_layout.addWidget(self.title_bar)

        body_layout = QHBoxLayout()
        body_layout.setContentsMargins(0, 0, 0, 0)
        body_layout.setSpacing(0)
        body_layout.addWidget(self._build_sidebar())

        self.stack = QStackedWidget()
        self.stack.addWidget(self._wrap_scroll(self._build_download_page()))
        self.stack.addWidget(self._build_search_page())
        self.stack.addWidget(self._build_batch_page())
        self.stack.addWidget(self._wrap_scroll(self._build_local_page()))
        self.stack.addWidget(self._build_activity_page())
        body_layout.addWidget(self.stack, stretch=1)

        outer_layout.addLayout(body_layout, stretch=1)
        outer_layout.addWidget(self._build_footer_dock())

        self.toast = ToastBanner(root)
        self.url_input.returnPressed.connect(lambda: self._fetch_info(silent=False))
        self.search_list.itemDoubleClicked.connect(lambda _item: self._send_search_to_download())

        for idx in range(5):
            shortcut = QShortcut(QKeySequence(f"Ctrl+{idx + 1}"), self)
            shortcut.activated.connect(lambda p=idx: self._jump_to_tab(p))
        run_shortcut = QShortcut(QKeySequence("Ctrl+Return"), self)
        run_shortcut.activated.connect(self._trigger_current_page_action)

        self._apply_saved_settings()
        self._load_persisted_history()
        self._sync_download_mode_controls()
        self._sync_local_action_controls()

        QTimer.singleShot(40, self._refresh_env_status)

        app = QApplication.instance()
        if app:
            app.installEventFilter(self)

        clipboard = QApplication.clipboard()
        if clipboard:
            clipboard.dataChanged.connect(self._on_clipboard_changed)

    def _wrap_scroll(self, widget: QWidget) -> QScrollArea:
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        scroll.setFrameShape(QFrame.Shape.NoFrame)
        widget.setObjectName("scrollContent")
        scroll.setWidget(widget)
        return scroll

    def _build_sidebar(self) -> QFrame:
        sidebar = QFrame()
        sidebar.setObjectName("sidebar")
        sidebar.setFixedWidth(230)

        layout = QVBoxLayout(sidebar)
        layout.setContentsMargins(16, 20, 16, 16)
        layout.setSpacing(8)

        brand_row = QHBoxLayout()
        brand_row.setSpacing(10)
        brand_badge = QLabel()
        brand_badge.setPixmap(create_downloader_pixmap(34))
        brand_badge.setFixedSize(34, 34)
        brand_text_col = QVBoxLayout()
        brand_text_col.setSpacing(1)
        brand = QLabel("MEDIA STUDIO")
        brand.setObjectName("brandTitle")
        subtitle = QLabel("YT • IG • FB • 1700+ Sites")
        subtitle.setObjectName("brandSubtitle")
        brand_text_col.addWidget(brand)
        brand_text_col.addWidget(subtitle)
        brand_row.addWidget(brand_badge)
        brand_row.addLayout(brand_text_col)
        layout.addLayout(brand_row)
        layout.addSpacing(16)

        self.nav_group = QButtonGroup(self)
        self.nav_group.setExclusive(True)
        nav_items = (
            (0, "Download URL"),
            (1, "Search YouTube"),
            (2, "Batch Queue"),
            (3, "Local Extractor"),
            (4, "Activity && Exports"),
        )
        self.nav_buttons: list[QPushButton] = []
        for idx, label in nav_items:
            btn = QPushButton(label)
            btn.setObjectName("navButton")
            btn.setCheckable(True)
            btn.setCursor(Qt.CursorShape.PointingHandCursor)
            if idx == 0:
                btn.setChecked(True)
            btn.clicked.connect(lambda _c, page_idx=idx: self._switch_page(page_idx))
            self.nav_group.addButton(btn, idx)
            self.nav_buttons.append(btn)
            layout.addWidget(btn)

        layout.addStretch()

        env_card = QFrame()
        env_card.setObjectName("envCard")
        env_layout = QVBoxLayout(env_card)
        env_layout.setContentsMargins(12, 10, 12, 10)
        env_layout.setSpacing(4)
        self.ff_env_label = QLabel("● Checking FFmpeg...")
        self.ff_env_label.setStyleSheet("color: #94a3b8; font-weight: 700; font-size: 9pt;")
        self.yt_env_label = QLabel(f"yt-dlp {yt_dlp.version.__version__}")
        self.yt_env_label.setStyleSheet("color: #7c869e; font-size: 8pt;")
        sites_btn = QPushButton("Browse Supported Sites")
        sites_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        sites_btn.clicked.connect(lambda: SupportedSitesDialog(self).exec())
        env_layout.addWidget(self.ff_env_label)
        env_layout.addWidget(self.yt_env_label)
        env_layout.addWidget(sites_btn)
        layout.addWidget(env_card)
        return sidebar

    def _refresh_env_status(self) -> None:
        try:
            get_ffmpeg_path()
            self.ff_env_label.setText("● FFmpeg Ready")
            self.ff_env_label.setStyleSheet("color: #34d399; font-weight: 700; font-size: 9pt;")
        except RuntimeError:
            self.ff_env_label.setText("● FFmpeg Missing")
            self.ff_env_label.setStyleSheet("color: #f87171; font-weight: 700; font-size: 9pt;")
        site_count = get_supported_platform_count()
        self.yt_env_label.setText(f"yt-dlp {yt_dlp.version.__version__} • {site_count} sites")

    def _switch_page(self, page_idx: int) -> None:
        if page_idx == self.stack.currentIndex():
            return
        self.stack.setCurrentIndex(page_idx)
        target = self.stack.currentWidget()
        if not target:
            return
        effect = QGraphicsOpacityEffect(target)
        target.setGraphicsEffect(effect)
        anim = QPropertyAnimation(effect, b"opacity", self)
        anim.setDuration(150)
        anim.setStartValue(0.35)
        anim.setEndValue(1.0)
        anim.setEasingCurve(QEasingCurve.Type.OutCubic)
        anim.finished.connect(lambda w=target: w.setGraphicsEffect(None))
        self._page_anim = anim
        anim.start()

    def _build_download_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(20, 14, 20, 12)
        layout.setSpacing(10)

        title = QLabel("Download Media")
        title.setObjectName("pageTitle")
        sub = QLabel(
            "Download videos, Reels, clips, playlists, or audio from YouTube, Instagram, Facebook, TikTok, X, Reddit & 1700+ sites."
        )
        sub.setObjectName("pageSubtitle")
        sub.setWordWrap(True)
        layout.addWidget(title)
        layout.addWidget(sub)

        # URL + Inspector Card
        url_card = QFrame()
        url_card.setObjectName("card")
        url_layout = QVBoxLayout(url_card)
        url_layout.setContentsMargins(14, 10, 14, 10)
        url_layout.setSpacing(6)

        url_top = QHBoxLayout()
        url_hdr = QLabel("Media URL")
        url_hdr.setObjectName("cardTitle")
        self.clipboard_watch_check = QCheckBox("Auto-paste URLs")
        self.clipboard_watch_check.setToolTip("Automatically load copied media links into the URL box.")
        self.platform_badge = QLabel("Waiting for URL")
        self.platform_badge.setObjectName("platformBadge")
        url_top.addWidget(url_hdr)
        url_top.addStretch()
        url_top.addWidget(self.clipboard_watch_check)
        url_top.addWidget(self.platform_badge)
        url_layout.addLayout(url_top)

        url_row = QHBoxLayout()
        url_row.setSpacing(8)
        self.url_input = QLineEdit()
        self.url_input.setPlaceholderText(
            "Paste URL from YouTube, Instagram, Facebook (fb.watch), TikTok, X, Reddit, Vimeo..."
        )
        self.url_input.textChanged.connect(self._update_platform_badge)

        self.fetch_info_btn = QPushButton("Fetch Info")
        self.fetch_info_btn.clicked.connect(self._fetch_info)
        paste_btn = QPushButton("Paste")
        paste_btn.clicked.connect(self._paste_url)
        clear_btn = QPushButton("Clear")
        clear_btn.clicked.connect(self.url_input.clear)

        url_row.addWidget(self.url_input, stretch=1)
        url_row.addWidget(self.fetch_info_btn)
        url_row.addWidget(paste_btn)
        url_row.addWidget(clear_btn)
        url_layout.addLayout(url_row)

        preview_row = QHBoxLayout()
        preview_row.setSpacing(10)
        self.info_thumb_label = QLabel()
        self.info_thumb_label.setFixedSize(112, 63)
        self.info_thumb_label.setStyleSheet(
            "background-color: #090b12; border: 1px solid #232c40; border-radius: 6px;"
        )
        self.info_thumb_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.info_thumb_label.hide()

        self.info_preview_label = QLabel("Tip: Click 'Fetch Info' to preview title, thumbnail, duration & exact formats.")
        self.info_preview_label.setStyleSheet("color: #7c869e; font-size: 8.5pt;")
        self.info_preview_label.setWordWrap(True)
        preview_row.addWidget(self.info_thumb_label)
        preview_row.addWidget(self.info_preview_label, stretch=1)
        url_layout.addLayout(preview_row)
        layout.addWidget(url_card)

        # Output Mode Cards
        mode_lbl = QLabel("Output Mode")
        mode_lbl.setObjectName("fieldLabel")
        layout.addWidget(mode_lbl)

        mode_row = QHBoxLayout()
        mode_row.setSpacing(10)
        self.mode_group = QButtonGroup(self)
        self.mode_group.setExclusive(True)
        self.mode_buttons: dict[DownloadMode, QPushButton] = {}
        for mode_key, text in MODE_CARDS:
            btn = QPushButton(text)
            btn.setObjectName("modeCard")
            btn.setCheckable(True)
            btn.setCursor(Qt.CursorShape.PointingHandCursor)
            if mode_key == "video":
                btn.setChecked(True)
            btn.clicked.connect(lambda _c, m=mode_key: self._select_download_mode(m))
            self.mode_group.addButton(btn)
            self.mode_buttons[mode_key] = btn
            mode_row.addWidget(btn, stretch=1)
        layout.addLayout(mode_row)

        # Two-column settings
        cols = QHBoxLayout()
        cols.setSpacing(14)

        # Left: Quality, Format ID, Container, Audio
        fmt_card = QFrame()
        fmt_card.setObjectName("card")
        fmt_layout = QVBoxLayout(fmt_card)
        fmt_layout.setContentsMargins(14, 10, 14, 10)
        fmt_layout.setSpacing(6)
        fmt_title = QLabel("Quality & Formats")
        fmt_title.setObjectName("cardTitle")
        fmt_layout.addWidget(fmt_title)

        q_row = QHBoxLayout()
        q_col = QVBoxLayout()
        q_lbl = QLabel("Max Resolution")
        q_lbl.setObjectName("fieldLabel")
        self.quality_combo = QComboBox()
        self.quality_combo.addItems(["best", "2160", "1440", "1080", "720", "480", "360"])
        q_col.addWidget(q_lbl)
        q_col.addWidget(self.quality_combo)

        c_col = QVBoxLayout()
        c_lbl = QLabel("Container")
        c_lbl.setObjectName("fieldLabel")
        self.container_combo = QComboBox()
        self.container_combo.addItems(list(SUPPORTED_VIDEO_CONTAINERS))
        c_col.addWidget(c_lbl)
        c_col.addWidget(self.container_combo)
        q_row.addLayout(q_col, stretch=2)
        q_row.addLayout(c_col, stretch=1)
        fmt_layout.addLayout(q_row)

        fid_lbl = QLabel("Exact Stream Format (optional, from Fetch Info)")
        fid_lbl.setObjectName("fieldLabel")
        self.format_id_combo = QComboBox()
        self.format_id_combo.addItem("Auto (Recommended)", "")
        fmt_layout.addWidget(fid_lbl)
        fmt_layout.addWidget(self.format_id_combo)

        af_row = QHBoxLayout()
        af_c1 = QVBoxLayout()
        af_l = QLabel("Audio Format")
        af_l.setObjectName("fieldLabel")
        self.dl_audio_fmt = QComboBox()
        self.dl_audio_fmt.addItems(list(SUPPORTED_AUDIO_FORMATS))
        af_c1.addWidget(af_l)
        af_c1.addWidget(self.dl_audio_fmt)

        af_c2 = QVBoxLayout()
        br_l = QLabel("Bitrate (kbps)")
        br_l.setObjectName("fieldLabel")
        self.dl_audio_bitrate = QComboBox()
        self.dl_audio_bitrate.addItems(["128", "192", "256", "320"])
        self.dl_audio_bitrate.setCurrentText("192")
        af_c2.addWidget(br_l)
        af_c2.addWidget(self.dl_audio_bitrate)
        af_row.addLayout(af_c1, stretch=1)
        af_row.addLayout(af_c2, stretch=1)
        fmt_layout.addLayout(af_row)

        clip_lbl = QLabel("Download Clip Range (Optional, e.g. 00:00:30 to 00:01:00)")
        clip_lbl.setObjectName("fieldLabel")
        clip_row = QHBoxLayout()
        self.dl_clip_start = QLineEdit()
        self.dl_clip_start.setPlaceholderText("Start (00:00:00)")
        self.dl_clip_end = QLineEdit()
        self.dl_clip_end.setPlaceholderText("End (00:01:00)")
        clip_row.addWidget(self.dl_clip_start)
        clip_row.addWidget(self.dl_clip_end)
        fmt_layout.addWidget(clip_lbl)
        fmt_layout.addLayout(clip_row)
        fmt_layout.addStretch()

        # Right: Destination, Auth, Extras, Network
        dest_card = QFrame()
        dest_card.setObjectName("card")
        dest_layout = QVBoxLayout(dest_card)
        dest_layout.setContentsMargins(14, 10, 14, 10)
        dest_layout.setSpacing(6)
        dest_title = QLabel("Destination, Auth & Extras")
        dest_title.setObjectName("cardTitle")
        dest_layout.addWidget(dest_title)

        save_lbl = QLabel("Save Folder")
        save_lbl.setObjectName("fieldLabel")
        save_row = QHBoxLayout()
        self.dl_output_input = QLineEdit(str(Path("downloads").resolve()))
        dl_browse = QPushButton("Browse")
        dl_browse.clicked.connect(lambda: self._browse_folder(self.dl_output_input))
        save_row.addWidget(self.dl_output_input, stretch=1)
        save_row.addWidget(dl_browse)
        dest_layout.addWidget(save_lbl)
        dest_layout.addLayout(save_row)

        auth_lbl = QLabel("Cookies (Optional — Private IG / YT)")
        auth_lbl.setObjectName("fieldLabel")
        cookie_row = QHBoxLayout()
        self.browser_cookies_combo = QComboBox()
        self.browser_cookies_combo.addItems(["None", "chrome", "edge", "firefox", "brave"])
        self.cookies_file_input = QLineEdit()
        self.cookies_file_input.setPlaceholderText("cookies.txt")
        cookies_btn = QPushButton("File")
        cookies_btn.clicked.connect(self._browse_cookies_file)
        cookie_row.addWidget(self.browser_cookies_combo)
        cookie_row.addWidget(self.cookies_file_input, stretch=1)
        cookie_row.addWidget(cookies_btn)
        dest_layout.addWidget(auth_lbl)
        dest_layout.addLayout(cookie_row)

        sub_row = QHBoxLayout()
        self.subs_check = QCheckBox("Subtitles")
        self.embed_subs_check = QCheckBox("Embed Subs")
        self.sub_langs_input = QLineEdit("en")
        self.sub_langs_input.setFixedWidth(48)
        self.sub_langs_input.setPlaceholderText("en,es")
        self.sub_langs_input.setEnabled(False)
        self.subs_check.toggled.connect(
            lambda: self.sub_langs_input.setEnabled(
                self.subs_check.isChecked() or self.embed_subs_check.isChecked()
            )
        )
        self.embed_subs_check.toggled.connect(
            lambda: self.sub_langs_input.setEnabled(
                self.subs_check.isChecked() or self.embed_subs_check.isChecked()
            )
        )
        self.rate_limit_combo = QComboBox()
        self.rate_limit_combo.addItems(["Unlimited", "10M", "5M", "2M", "1M", "500K"])
        self.rate_limit_combo.setFixedWidth(92)
        sub_row.addWidget(self.subs_check)
        sub_row.addWidget(self.embed_subs_check)
        sub_row.addWidget(QLabel("Lang:"))
        sub_row.addWidget(self.sub_langs_input)
        sub_row.addWidget(QLabel("Speed:"))
        sub_row.addWidget(self.rate_limit_combo)
        sub_row.addStretch()
        dest_layout.addLayout(sub_row)

        meta_row = QHBoxLayout()
        self.embed_meta_check = QCheckBox("Metadata")
        self.embed_meta_check.setChecked(True)
        self.embed_thumb_check = QCheckBox("Cover")
        self.save_thumb_check = QCheckBox("Thumb")
        self.sponsorblock_check = QCheckBox("SponsorBlock")
        self.sponsorblock_check.setToolTip("Automatically skip/remove YouTube sponsor segments.")
        self.impersonate_check = QCheckBox("Anti-403")
        self.impersonate_check.setToolTip("Force Chrome browser TLS impersonation for protected sites.")
        meta_row.addWidget(self.embed_meta_check)
        meta_row.addWidget(self.embed_thumb_check)
        meta_row.addWidget(self.save_thumb_check)
        meta_row.addWidget(self.sponsorblock_check)
        meta_row.addWidget(self.impersonate_check)
        meta_row.addStretch()
        dest_layout.addLayout(meta_row)

        pl_row = QHBoxLayout()
        self.playlist_check = QCheckBox("Playlist")
        self.playlist_items_input = QLineEdit()
        self.playlist_items_input.setPlaceholderText("1-5")
        self.playlist_items_input.setFixedWidth(64)
        self.playlist_items_input.setEnabled(False)
        self.playlist_check.toggled.connect(self.playlist_items_input.setEnabled)
        self.archive_check = QCheckBox("Archive")
        self.template_combo = QComboBox()
        for label, tmpl in FILENAME_TEMPLATES.items():
            self.template_combo.addItem(label, tmpl)
        pl_row.addWidget(self.playlist_check)
        pl_row.addWidget(self.playlist_items_input)
        pl_row.addWidget(self.archive_check)
        pl_row.addWidget(QLabel("Name:"))
        pl_row.addWidget(self.template_combo, stretch=1)
        dest_layout.addLayout(pl_row)
        dest_layout.addStretch()

        cols.addWidget(fmt_card, stretch=1)
        cols.addWidget(dest_card, stretch=1)
        layout.addLayout(cols)

        cta_row = QHBoxLayout()
        cta_row.addStretch()
        self.download_btn = QPushButton("Start Download")
        self.download_btn.setObjectName("primaryButton")
        self.download_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.download_btn.clicked.connect(self._start_download)
        cta_row.addWidget(self.download_btn)
        layout.addLayout(cta_row)
        layout.addStretch()
        return page

    def _build_search_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 20, 24, 18)
        layout.setSpacing(12)

        title = QLabel("Search YouTube")
        title.setObjectName("pageTitle")
        sub = QLabel("Find videos or songs by keyword and download Video, Audio, or Split Both directly.")
        sub.setObjectName("pageSubtitle")
        sub.setWordWrap(True)
        layout.addWidget(title)
        layout.addWidget(sub)

        bar_card = QFrame()
        bar_card.setObjectName("card")
        bar_row = QHBoxLayout(bar_card)
        bar_row.setContentsMargins(14, 12, 14, 12)
        self.search_input = QLineEdit()
        self.search_input.setPlaceholderText("Search YouTube (e.g. 'lofi chill beats' or 'python tutorial')...")
        self.search_input.returnPressed.connect(self._run_search)
        self.search_btn = QPushButton("Search")
        self.search_btn.setObjectName("primaryButton")
        self.search_btn.clicked.connect(self._run_search)
        bar_row.addWidget(self.search_input, stretch=1)
        bar_row.addWidget(self.search_btn)
        layout.addWidget(bar_card)

        res_card = QFrame()
        res_card.setObjectName("card")
        res_layout = QVBoxLayout(res_card)
        res_layout.setContentsMargins(14, 12, 14, 12)
        res_hdr = QLabel("Search Results (Double-click to load)")
        res_hdr.setObjectName("cardTitle")
        self.search_list = QListWidget()
        self.search_list.itemDoubleClicked.connect(lambda _item: self._send_search_to_download())
        res_layout.addWidget(res_hdr)
        res_layout.addWidget(self.search_list)
        layout.addWidget(res_card, stretch=1)

        actions = QHBoxLayout()
        send_btn = QPushButton("Open in Download Tab")
        send_btn.clicked.connect(self._send_search_to_download)
        self.search_dl_video_btn = QPushButton("Download Video (MP4)")
        self.search_dl_video_btn.clicked.connect(lambda: self._download_selected_search("video"))
        self.search_dl_audio_btn = QPushButton("Download Audio (MP3)")
        self.search_dl_audio_btn.clicked.connect(lambda: self._download_selected_search("audio"))
        self.search_dl_both_btn = QPushButton("Split Both")
        self.search_dl_both_btn.setObjectName("primaryButton")
        self.search_dl_both_btn.clicked.connect(lambda: self._download_selected_search("both"))

        actions.addWidget(send_btn)
        actions.addStretch()
        actions.addWidget(self.search_dl_video_btn)
        actions.addWidget(self.search_dl_audio_btn)
        actions.addWidget(self.search_dl_both_btn)
        layout.addLayout(actions)
        return page

    def _build_batch_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 20, 24, 18)
        layout.setSpacing(12)

        title = QLabel("Batch Queue Downloader")
        title.setObjectName("pageTitle")
        sub = QLabel("Paste multiple YouTube or Instagram URLs (one per line) and download them all in one run.")
        sub.setObjectName("pageSubtitle")
        sub.setWordWrap(True)
        layout.addWidget(title)
        layout.addWidget(sub)

        box_card = QFrame()
        box_card.setObjectName("card")
        box_layout = QVBoxLayout(box_card)
        box_layout.setContentsMargins(14, 12, 14, 12)
        hdr_row = QHBoxLayout()
        hdr_lbl = QLabel("URL Queue (one URL per line)")
        hdr_lbl.setObjectName("cardTitle")
        import_btn = QPushButton("Import .txt")
        import_btn.clicked.connect(self._import_batch_file)
        clean_btn = QPushButton("Clean Links")
        clean_btn.clicked.connect(self._clean_batch_links)
        clear_btn = QPushButton("Clear")
        clear_btn.clicked.connect(lambda: self.batch_urls_edit.clear())
        hdr_row.addWidget(hdr_lbl)
        hdr_row.addStretch()
        hdr_row.addWidget(import_btn)
        hdr_row.addWidget(clean_btn)
        hdr_row.addWidget(clear_btn)
        box_layout.addLayout(hdr_row)

        self.batch_urls_edit = QPlainTextEdit()
        self.batch_urls_edit.setPlaceholderText(
            "https://www.youtube.com/watch?v=...\n"
            "https://www.instagram.com/reel/...\n"
            "https://www.facebook.com/watch/?v=...\n"
            "https://www.tiktok.com/@user/video/..."
        )
        box_layout.addWidget(self.batch_urls_edit)
        layout.addWidget(box_card, stretch=1)

        opts_card = QFrame()
        opts_card.setObjectName("card")
        opts_row = QHBoxLayout(opts_card)
        opts_row.setContentsMargins(14, 12, 14, 12)

        self.batch_mode_combo = QComboBox()
        self.batch_mode_combo.addItems(["video", "audio", "video-only", "both"])
        self.batch_quality_combo = QComboBox()
        self.batch_quality_combo.addItems(["best", "1080", "720", "480"])
        self.batch_audio_fmt = QComboBox()
        self.batch_audio_fmt.addItems(list(SUPPORTED_AUDIO_FORMATS))
        self.batch_workers_combo = QComboBox()
        self.batch_workers_combo.addItems(["1 (Sequential)", "2 (Parallel)", "3 (Parallel)"])

        opts_row.addWidget(QLabel("Mode:"))
        opts_row.addWidget(self.batch_mode_combo)
        opts_row.addWidget(QLabel("Quality:"))
        opts_row.addWidget(self.batch_quality_combo)
        opts_row.addWidget(QLabel("Audio:"))
        opts_row.addWidget(self.batch_audio_fmt)
        opts_row.addWidget(QLabel("Workers:"))
        opts_row.addWidget(self.batch_workers_combo)
        layout.addWidget(opts_card)

        cta_row = QHBoxLayout()
        cta_row.addStretch()
        self.batch_btn = QPushButton("Download All URLs")
        self.batch_btn.setObjectName("primaryButton")
        self.batch_btn.clicked.connect(self._start_batch)
        cta_row.addWidget(self.batch_btn)
        layout.addLayout(cta_row)
        return page

    def _build_local_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 20, 24, 18)
        layout.setSpacing(12)

        title = QLabel("Local File Extractor")
        title.setObjectName("pageTitle")
        sub = QLabel(
            "Extract audio, strip audio, trim clips, split streams, or capture thumbnails using FFmpeg."
        )
        sub.setObjectName("pageSubtitle")
        sub.setWordWrap(True)
        layout.addWidget(title)
        layout.addWidget(sub)

        drop_card = QFrame()
        drop_card.setObjectName("dropCard")
        drop_layout = QVBoxLayout(drop_card)
        drop_layout.setContentsMargins(16, 14, 16, 14)
        drop_layout.setSpacing(8)
        self.drop_hint_label = QLabel("Drag & drop a video file anywhere onto the window, or browse below")
        self.drop_hint_label.setStyleSheet("color: #9ba5bc; font-weight: 600;")
        self.drop_hint_label.setWordWrap(True)
        drop_layout.addWidget(self.drop_hint_label)

        file_row = QHBoxLayout()
        self.local_file_input = QLineEdit()
        self.local_file_input.setPlaceholderText("Select an .mp4, .mkv, .webm, or .mov file...")
        self.local_file_input.textChanged.connect(self._update_local_file_meta)
        browse_file = QPushButton("Browse Video")
        browse_file.clicked.connect(self._browse_local_video)
        file_row.addWidget(self.local_file_input, stretch=1)
        file_row.addWidget(browse_file)
        drop_layout.addLayout(file_row)
        layout.addWidget(drop_card)

        op_lbl = QLabel("Operation")
        op_lbl.setObjectName("fieldLabel")
        layout.addWidget(op_lbl)

        op_grid = QGridLayout()
        op_grid.setSpacing(8)
        self.local_action_group = QButtonGroup(self)
        self.local_action_group.setExclusive(True)
        self.local_action_buttons: dict[str, QPushButton] = {}
        for idx, (action_key, text) in enumerate(LOCAL_ACTION_CARDS):
            btn = QPushButton(text)
            btn.setObjectName("modeCard")
            btn.setCheckable(True)
            btn.setCursor(Qt.CursorShape.PointingHandCursor)
            if action_key == "audio":
                btn.setChecked(True)
            btn.clicked.connect(lambda _c, a=action_key: self._select_local_action(a))
            self.local_action_group.addButton(btn)
            self.local_action_buttons[action_key] = btn
            op_grid.addWidget(btn, idx // 3, idx % 3)
        layout.addLayout(op_grid)

        settings_card = QFrame()
        settings_card.setObjectName("card")
        s_layout = QVBoxLayout(settings_card)
        s_layout.setContentsMargins(14, 12, 14, 12)
        s_layout.setSpacing(8)

        row1 = QHBoxLayout()
        row1.setSpacing(10)
        c1 = QVBoxLayout()
        l1 = QLabel("Audio Format")
        l1.setObjectName("fieldLabel")
        self.local_audio_fmt = QComboBox()
        self.local_audio_fmt.addItems(list(SUPPORTED_AUDIO_FORMATS))
        c1.addWidget(l1)
        c1.addWidget(self.local_audio_fmt)

        c2 = QVBoxLayout()
        l2 = QLabel("Audio Bitrate")
        l2.setObjectName("fieldLabel")
        self.local_bitrate = QComboBox()
        self.local_bitrate.addItems(["128k", "192k", "256k", "320k"])
        self.local_bitrate.setCurrentText("192k")
        c2.addWidget(l2)
        c2.addWidget(self.local_bitrate)

        c3 = QVBoxLayout()
        l3 = QLabel("Output Folder (Optional)")
        l3.setObjectName("fieldLabel")
        out_row = QHBoxLayout()
        self.local_output_input = QLineEdit()
        self.local_output_input.setPlaceholderText("Same as source file")
        local_out_btn = QPushButton("Browse")
        local_out_btn.clicked.connect(lambda: self._browse_folder(self.local_output_input))
        out_row.addWidget(self.local_output_input, stretch=1)
        out_row.addWidget(local_out_btn)
        c3.addWidget(l3)
        c3.addLayout(out_row)

        row1.addLayout(c1, stretch=1)
        row1.addLayout(c2, stretch=1)
        row1.addLayout(c3, stretch=2)
        s_layout.addLayout(row1)

        clip_row = QHBoxLayout()
        self.normalize_audio_check = QCheckBox("Loudnorm Audio")
        self.clip_start_input = QLineEdit()
        self.clip_start_input.setPlaceholderText("Start (00:00:05)")
        self.clip_duration_input = QLineEdit()
        self.clip_duration_input.setPlaceholderText("Duration (00:00:15)")
        self.keep_audio_check = QCheckBox("Keep audio")
        self.thumb_ts_input = QLineEdit("00:00:01")
        self.thumb_ts_input.setFixedWidth(82)
        clip_row.addWidget(self.normalize_audio_check)
        clip_row.addWidget(self.clip_start_input, stretch=1)
        clip_row.addWidget(self.clip_duration_input, stretch=1)
        clip_row.addWidget(self.keep_audio_check)
        clip_row.addWidget(QLabel("Thumb:"))
        clip_row.addWidget(self.thumb_ts_input)
        s_layout.addLayout(clip_row)

        adv_row = QHBoxLayout()
        self.convert_container_combo = QComboBox()
        self.convert_container_combo.addItems(list(SUPPORTED_VIDEO_CONTAINERS))
        self.convert_height_combo = QComboBox()
        self.convert_height_combo.addItems(["Original", "2160", "1440", "1080", "720", "480", "360"])
        self.merge_audio_input = QLineEdit()
        self.merge_audio_input.setPlaceholderText("Audio track to merge (.mp3/.m4a/.wav)...")
        self.merge_audio_btn = QPushButton("Audio File")
        self.merge_audio_btn.clicked.connect(self._browse_merge_audio)
        adv_row.addWidget(QLabel("Convert:"))
        adv_row.addWidget(self.convert_container_combo)
        adv_row.addWidget(QLabel("Scale:"))
        adv_row.addWidget(self.convert_height_combo)
        adv_row.addWidget(self.merge_audio_input, stretch=1)
        adv_row.addWidget(self.merge_audio_btn)
        s_layout.addLayout(adv_row)
        layout.addWidget(settings_card)

        cta_row = QHBoxLayout()
        cta_row.addStretch()
        self.extract_btn = QPushButton("Run Extraction")
        self.extract_btn.setObjectName("primaryButton")
        self.extract_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.extract_btn.clicked.connect(self._start_local_extract)
        cta_row.addWidget(self.extract_btn)
        layout.addLayout(cta_row)
        layout.addStretch()
        return page

    def _build_activity_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 20, 24, 18)
        layout.setSpacing(12)

        hdr_row = QHBoxLayout()
        title = QLabel("Activity & Exported Files")
        title.setObjectName("pageTitle")
        clear_log_btn = QPushButton("Clear Log")
        clear_log_btn.clicked.connect(self._clear_activity)
        hdr_row.addWidget(title)
        hdr_row.addStretch()
        hdr_row.addWidget(clear_log_btn)
        layout.addLayout(hdr_row)

        exports_card = QFrame()
        exports_card.setObjectName("card")
        ex_layout = QVBoxLayout(exports_card)
        ex_layout.setContentsMargins(14, 12, 14, 12)
        ex_hdr = QHBoxLayout()
        ex_title = QLabel("Exported Files & Saved History")
        ex_title.setObjectName("cardTitle")
        self.exports_filter_input = QLineEdit()
        self.exports_filter_input.setPlaceholderText("Filter exports...")
        self.exports_filter_input.setFixedWidth(180)
        self.exports_filter_input.textChanged.connect(self._filter_exports_list)
        open_file_btn = QPushButton("Play / Open File")
        open_file_btn.clicked.connect(self._open_selected_export_file)
        copy_path_btn = QPushButton("Copy Path")
        copy_path_btn.clicked.connect(self._copy_selected_export_path)
        ex_hdr.addWidget(ex_title)
        ex_hdr.addStretch()
        ex_hdr.addWidget(self.exports_filter_input)
        ex_hdr.addWidget(open_file_btn)
        ex_hdr.addWidget(copy_path_btn)
        self.exports_list = QListWidget()
        self.exports_list.itemDoubleClicked.connect(self._open_exported_item_folder)
        ex_layout.addLayout(ex_hdr)
        ex_layout.addWidget(self.exports_list)
        layout.addWidget(exports_card, stretch=1)

        log_card = QFrame()
        log_card.setObjectName("card")
        lg_layout = QVBoxLayout(log_card)
        lg_layout.setContentsMargins(14, 12, 14, 12)
        lg_title = QLabel("Execution Log")
        lg_title.setObjectName("cardTitle")
        self.log_box = QPlainTextEdit()
        self.log_box.setReadOnly(True)
        lg_layout.addWidget(lg_title)
        lg_layout.addWidget(self.log_box)
        layout.addWidget(log_card, stretch=1)
        return page

    def _build_footer_dock(self) -> QFrame:
        dock = QFrame()
        dock.setObjectName("footerDock")
        layout = QVBoxLayout(dock)
        layout.setContentsMargins(20, 10, 20, 12)
        layout.setSpacing(6)

        top_row = QHBoxLayout()
        self.status_label = QLabel("Ready")
        self.status_label.setStyleSheet("color: #cbd5e1; font-weight: 600;")

        self.cancel_btn = QPushButton("Cancel")
        self.cancel_btn.setObjectName("dangerButton")
        self.cancel_btn.setEnabled(False)
        self.cancel_btn.clicked.connect(self._cancel_active_job)

        self.open_folder_btn = QPushButton("Open Output Folder")
        self.open_folder_btn.clicked.connect(lambda: _open_folder(self._last_output_dir))

        top_row.addWidget(self.status_label)
        top_row.addStretch()
        top_row.addWidget(self.cancel_btn)
        top_row.addWidget(self.open_folder_btn)
        layout.addLayout(top_row)

        prog_row = QHBoxLayout()
        prog_row.setSpacing(8)
        self.progress_bar = QProgressBar()
        self.progress_bar.setRange(0, 100)
        self.progress_bar.setValue(0)
        self.progress_bar.setTextVisible(False)
        self.percent_pill = QLabel("0%")
        self.percent_pill.setFixedWidth(40)
        self.percent_pill.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        self.percent_pill.setStyleSheet("color: #8b95ad; font-weight: 700; font-size: 8.5pt;")
        size_grip = QSizeGrip(dock)
        size_grip.setFixedSize(14, 14)
        prog_row.addWidget(self.progress_bar, stretch=1)
        prog_row.addWidget(self.percent_pill)
        prog_row.addWidget(size_grip)
        layout.addLayout(prog_row)
        return dock

    def _jump_to_tab(self, page_idx: int) -> None:
        if 0 <= page_idx < len(self.nav_buttons):
            self.nav_buttons[page_idx].setChecked(True)
            self._switch_page(page_idx)

    def _trigger_current_page_action(self) -> None:
        idx = self.stack.currentIndex()
        if idx == 0 and self.download_btn.isEnabled():
            self._start_download()
        elif idx == 1 and self.search_btn.isEnabled():
            self._run_search()
        elif idx == 2 and self.batch_btn.isEnabled():
            self._start_batch()
        elif idx == 3 and self.extract_btn.isEnabled():
            self._start_local_extract()

    def dragEnterEvent(self, event: QDragEnterEvent | None) -> None:
        if event and event.mimeData() and (event.mimeData().hasUrls() or event.mimeData().hasText()):
            event.acceptProposedAction()

    def dropEvent(self, event: QDropEvent | None) -> None:
        if not event or not event.mimeData():
            return
        mime = event.mimeData()
        if mime.hasUrls() and mime.urls():
            qurl = mime.urls()[0]
            if qurl.isLocalFile():
                local_path = qurl.toLocalFile()
                self.local_file_input.setText(local_path)
                self._jump_to_tab(3)
                self._append_log(f"Loaded dropped file: {local_path}")
                return
            remote = qurl.toString().strip()
            if remote.startswith(("http://", "https://")):
                self.url_input.setText(remote)
                self._jump_to_tab(0)
                self._append_log(f"Loaded dropped URL: {remote}")
                return
        if mime.hasText():
            txt = mime.text().strip()
            if txt.startswith(("http://", "https://")):
                self.url_input.setText(txt)
                self._jump_to_tab(0)

    def _paste_url(self) -> None:
        clipboard = QApplication.clipboard()
        if clipboard:
            self.url_input.setText(clipboard.text().strip())

    def _update_platform_badge(self, text: str) -> None:
        url = text.strip()
        if not url:
            self._auto_fetch_timer.stop()
            self.platform_badge.setText("Waiting for URL")
            self.platform_badge.setStyleSheet("background-color: #1b2232; color: #8b95ad;")
            return
        platform = detect_platform(url)
        label, bg, fg = PLATFORM_BADGE_STYLES.get(platform, PLATFORM_BADGE_STYLES["other"])
        self.platform_badge.setText(label)
        self.platform_badge.setStyleSheet(f"background-color: {bg}; color: {fg};")
        if url.startswith(("http://", "https://")) and "." in url and url != self._last_inspected_url:
            self._auto_fetch_timer.start()

    def _select_download_mode(self, mode: DownloadMode) -> None:
        self._selected_mode = mode
        self._sync_download_mode_controls()

    def _sync_download_mode_controls(self) -> None:
        mode = self._selected_mode
        is_video = mode != "audio"
        uses_audio = mode in ("audio", "both")
        self.quality_combo.setEnabled(is_video)
        self.container_combo.setEnabled(is_video)
        self.dl_audio_fmt.setEnabled(uses_audio)
        self.dl_audio_bitrate.setEnabled(uses_audio)

    def _select_local_action(self, action: str) -> None:
        self._selected_local_action = action
        self._sync_local_action_controls()

    def _sync_local_action_controls(self) -> None:
        action = self._selected_local_action
        uses_audio = action in ("audio", "split")
        is_video = action == "video"
        is_thumb = action == "thumbnail"
        is_convert = action == "convert"
        is_merge = action == "merge"
        self.local_audio_fmt.setEnabled(uses_audio)
        self.local_bitrate.setEnabled(uses_audio)
        self.normalize_audio_check.setEnabled(action == "audio")
        self.clip_start_input.setEnabled(is_video or action == "audio")
        self.clip_duration_input.setEnabled(is_video or action == "audio")
        self.keep_audio_check.setEnabled(is_video)
        self.thumb_ts_input.setEnabled(is_thumb)
        self.convert_container_combo.setEnabled(is_convert)
        self.convert_height_combo.setEnabled(is_convert)
        self.merge_audio_input.setEnabled(is_merge)
        self.merge_audio_btn.setEnabled(is_merge)

    def _browse_merge_audio(self) -> None:
        chosen, _ = QFileDialog.getOpenFileName(
            self,
            "Select Audio File",
            "",
            "Audio Files (*.mp3 *.m4a *.wav *.flac *.opus *.aac *.ogg);;All Files (*)",
        )
        if chosen:
            self.merge_audio_input.setText(chosen)

    def _on_clipboard_changed(self) -> None:
        if not self.clipboard_watch_check.isChecked():
            return
        clipboard = QApplication.clipboard()
        if not clipboard:
            return
        text = clipboard.text().strip()
        if (
            text
            and text != self._last_clipboard_url
            and text.startswith(("http://", "https://"))
        ):
            self._last_clipboard_url = text
            self.url_input.setText(text)
            self._append_log(f"Auto-loaded URL from clipboard: {text}")

    def _apply_saved_settings(self) -> None:
        s = load_settings(self._config_dir)
        self.dl_output_input.setText(s.output_dir)
        self._last_output_dir = Path(s.output_dir or "downloads").resolve()
        if s.mode in self.mode_buttons:
            self._selected_mode = s.mode  # type: ignore[assignment]
            self.mode_buttons[self._selected_mode].setChecked(True)
        self.quality_combo.setCurrentText(s.quality)
        self.container_combo.setCurrentText(s.video_container)
        self.dl_audio_fmt.setCurrentText(s.audio_format)
        self.dl_audio_bitrate.setCurrentText(s.audio_bitrate)
        self.browser_cookies_combo.setCurrentText(s.browser_cookies)
        self.cookies_file_input.setText(s.cookies_file)
        self.rate_limit_combo.setCurrentText(s.rate_limit)
        idx = self.template_combo.findData(s.filename_template)
        if idx >= 0:
            self.template_combo.setCurrentIndex(idx)
        self.embed_meta_check.setChecked(s.embed_metadata)
        self.embed_thumb_check.setChecked(s.embed_thumbnail)
        self.save_thumb_check.setChecked(s.save_thumbnail)
        self.subs_check.setChecked(s.download_subtitles)
        self.embed_subs_check.setChecked(s.embed_subtitles)
        self.sub_langs_input.setText(s.subtitle_langs)
        self.sponsorblock_check.setChecked(s.sponsorblock)
        self.impersonate_check.setChecked(s.impersonate)
        self.archive_check.setChecked(s.skip_archive)
        self.clipboard_watch_check.setChecked(s.clipboard_watch)

    def _save_current_settings(self) -> None:
        settings = AppSettings(
            output_dir=self.dl_output_input.text().strip() or str(Path("downloads").resolve()),
            mode=self._selected_mode,
            quality=self.quality_combo.currentText(),
            video_container=self.container_combo.currentText(),
            audio_format=self.dl_audio_fmt.currentText(),
            audio_bitrate=self.dl_audio_bitrate.currentText(),
            browser_cookies=self.browser_cookies_combo.currentText(),
            cookies_file=self.cookies_file_input.text().strip(),
            rate_limit=self.rate_limit_combo.currentText(),
            filename_template=str(self.template_combo.currentData() or "%(title).120B [%(id)s].%(ext)s"),
            embed_metadata=self.embed_meta_check.isChecked(),
            embed_thumbnail=self.embed_thumb_check.isChecked(),
            save_thumbnail=self.save_thumb_check.isChecked(),
            download_subtitles=self.subs_check.isChecked(),
            embed_subtitles=self.embed_subs_check.isChecked(),
            subtitle_langs=self.sub_langs_input.text().strip() or "en",
            sponsorblock=self.sponsorblock_check.isChecked(),
            impersonate=self.impersonate_check.isChecked(),
            skip_archive=self.archive_check.isChecked(),
            clipboard_watch=self.clipboard_watch_check.isChecked(),
        )
        save_settings(settings, self._config_dir)

    def _load_persisted_history(self) -> None:
        for entry in reversed(load_history(self._config_dir)):
            item = QListWidgetItem(f"[{entry.created_at} • {entry.label}] {entry.path}")
            item.setData(Qt.ItemDataRole.UserRole, entry.path)
            self.exports_list.insertItem(0, item)

    def _edge_at_global_pos(self, global_pos: QPoint) -> Qt.Edge:
        if self.isMaximized():
            return Qt.Edge(0)
        local = self.mapFromGlobal(global_pos)
        m = self._resize_margin
        edges = Qt.Edge(0)
        if local.x() <= m:
            edges |= Qt.Edge.LeftEdge
        elif local.x() >= self.width() - m:
            edges |= Qt.Edge.RightEdge
        if local.y() <= m:
            edges |= Qt.Edge.TopEdge
        elif local.y() >= self.height() - m:
            edges |= Qt.Edge.BottomEdge
        return edges

    def eventFilter(self, obj: QObject | None, event: QEvent | None) -> bool:
        if (
            obj is not None
            and event is not None
            and isinstance(obj, QWidget)
            and obj.window() is self
        ):
            etype = event.type()
            if etype == QEvent.Type.MouseMove and isinstance(event, QMouseEvent):
                edges = self._edge_at_global_pos(event.globalPosition().toPoint())
                if edges in (Qt.Edge.LeftEdge | Qt.Edge.TopEdge, Qt.Edge.RightEdge | Qt.Edge.BottomEdge):
                    self.setCursor(Qt.CursorShape.SizeFDiagCursor)
                elif edges in (Qt.Edge.RightEdge | Qt.Edge.TopEdge, Qt.Edge.LeftEdge | Qt.Edge.BottomEdge):
                    self.setCursor(Qt.CursorShape.SizeBDiagCursor)
                elif edges & (Qt.Edge.LeftEdge | Qt.Edge.RightEdge):
                    self.setCursor(Qt.CursorShape.SizeHorCursor)
                elif edges & (Qt.Edge.TopEdge | Qt.Edge.BottomEdge):
                    self.setCursor(Qt.CursorShape.SizeVerCursor)
                else:
                    self.unsetCursor()
            elif (
                etype == QEvent.Type.MouseButtonPress
                and isinstance(event, QMouseEvent)
                and event.button() == Qt.MouseButton.LeftButton
            ):
                edges = self._edge_at_global_pos(event.globalPosition().toPoint())
                if edges != Qt.Edge(0):
                    wh = self.windowHandle()
                    if wh is not None and wh.startSystemResize(edges):
                        return True
        return super().eventFilter(obj, event)

    def resizeEvent(self, event: Any) -> None:
        super().resizeEvent(event)
        if hasattr(self, "toast") and self.toast.isVisible():
            self.toast._reposition()

    def closeEvent(self, event: Any) -> None:
        self._auto_fetch_timer.stop()
        app = QApplication.instance()
        if app:
            app.removeEventFilter(self)
        self._save_current_settings()
        super().closeEvent(event)

    def _update_local_file_meta(self, text: str) -> None:
        path = Path(text.strip().strip('"'))
        if path.is_file():
            size_mb = path.stat().st_size / (1024 * 1024)
            self.drop_hint_label.setText(f"Selected: {path.name} ({size_mb:.2f} MB)")
            self.drop_hint_label.setStyleSheet("color: #60a5fa; font-weight: 700;")
        else:
            self.drop_hint_label.setText("Drag & drop a video file anywhere onto the window, or browse below")
            self.drop_hint_label.setStyleSheet("color: #9ba5bc; font-weight: 600;")

    def _browse_folder(self, target: QLineEdit) -> None:
        chosen = QFileDialog.getExistingDirectory(self, "Select Output Folder", target.text() or str(Path.cwd()))
        if chosen:
            target.setText(chosen)

    def _browse_cookies_file(self) -> None:
        chosen, _ = QFileDialog.getOpenFileName(
            self, "Select cookies.txt", "", "Text Files (*.txt);;All Files (*)"
        )
        if chosen:
            self.cookies_file_input.setText(chosen)

    def _browse_local_video(self) -> None:
        chosen, _ = QFileDialog.getOpenFileName(
            self,
            "Select Video File",
            "",
            "Video Files (*.mp4 *.mkv *.webm *.mov *.avi *.flv);;All Files (*)",
        )
        if chosen:
            self.local_file_input.setText(chosen)

    def _import_batch_file(self) -> None:
        chosen, _ = QFileDialog.getOpenFileName(self, "Import URL List", "", "Text Files (*.txt);;All Files (*)")
        if chosen:
            text = Path(chosen).read_text(encoding="utf-8")
            self.batch_urls_edit.setPlainText(text)

    def _clean_batch_links(self) -> None:
        import re

        found = re.findall(r"https?://[^\s\"'<>]+", self.batch_urls_edit.toPlainText())
        unique = list(dict.fromkeys(found))
        self.batch_urls_edit.setPlainText("\n".join(unique))
        self.toast.show_message(f"Extracted {len(unique)} unique link(s)", 2400)

    def _set_busy(self, busy: bool, cancellable: bool = True) -> None:
        self.download_btn.setEnabled(not busy)
        self.extract_btn.setEnabled(not busy)
        self.batch_btn.setEnabled(not busy)
        self.search_dl_video_btn.setEnabled(not busy)
        self.search_dl_audio_btn.setEnabled(not busy)
        self.search_dl_both_btn.setEnabled(not busy)
        self.cancel_btn.setEnabled(busy and cancellable)

    def _cancel_active_job(self) -> None:
        self._cancel_event.set()
        self.status_label.setText("Cancelling...")
        self.cancel_btn.setEnabled(False)

    def _append_log(self, message: str) -> None:
        self.log_box.appendPlainText(message)

    def _record_export(
        self,
        label: str,
        path: Path,
        title: str = "",
        platform: str = "",
        url: str = "",
    ) -> None:
        entry = append_history(
            label,
            path,
            title=title,
            platform=platform,
            url=url,
            config_dir=self._config_dir,
        )
        item = QListWidgetItem(f"[{entry.created_at} • {label}] {path}")
        item.setData(Qt.ItemDataRole.UserRole, str(path))
        self.exports_list.insertItem(0, item)

    def _open_selected_export_file(self) -> None:
        item = self.exports_list.currentItem()
        if item and item.data(Qt.ItemDataRole.UserRole):
            _open_file(Path(str(item.data(Qt.ItemDataRole.UserRole))))

    def _copy_selected_export_path(self) -> None:
        item = self.exports_list.currentItem()
        clipboard = QApplication.clipboard()
        if item and clipboard and item.data(Qt.ItemDataRole.UserRole):
            clipboard.setText(str(item.data(Qt.ItemDataRole.UserRole)))
            self.status_label.setText("Copied export path to clipboard")
            self.toast.show_message("Copied file path to clipboard", 2200)

    def _open_exported_item_folder(self, item: QListWidgetItem) -> None:
        raw = item.data(Qt.ItemDataRole.UserRole)
        if raw:
            _open_folder(Path(str(raw)))

    def _clear_activity(self) -> None:
        clear_history(self._config_dir)
        self.exports_list.clear()
        self.log_box.clear()

    def _filter_exports_list(self, text: str) -> None:
        q = text.strip().lower()
        for idx in range(self.exports_list.count()):
            item = self.exports_list.item(idx)
            if item is not None:
                item.setHidden(bool(q) and q not in item.text().lower())

    def _on_progress(self, value: int, label: str) -> None:
        self.status_label.setText(label)
        if value < 0:
            if self._prog_anim:
                self._prog_anim.stop()
            self.progress_bar.setRange(0, 0)
            self.percent_pill.setText("...")
            return

        self.percent_pill.setText(f"{value}%")
        if self.progress_bar.maximum() == 0:
            self.progress_bar.setRange(0, 100)
        if value == 0 or abs(value - self.progress_bar.value()) < 2:
            self.progress_bar.setValue(value)
            return

        anim = QPropertyAnimation(self.progress_bar, b"value", self)
        anim.setDuration(150)
        anim.setStartValue(self.progress_bar.value())
        anim.setEndValue(value)
        anim.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._prog_anim = anim
        anim.start()

    def _cookie_args(self) -> tuple[Path | None, str | None]:
        txt = self.cookies_file_input.text().strip()
        cookies_file = Path(txt) if txt else None
        browser = self.browser_cookies_combo.currentText()
        return cookies_file, (None if browser == "None" else browser)

    def _fetch_info(self, silent: bool = False) -> None:
        url = self.url_input.text().strip()
        if not url:
            if not silent:
                QMessageBox.warning(self, "Missing URL", "Enter a URL first to fetch its info.")
            return
        if silent and (self._aux_worker is not None and self._aux_worker.isRunning()):
            return
        self._auto_fetch_timer.stop()
        self._info_silent = silent
        self._last_inspected_url = url
        cookies_file, cookies_browser = self._cookie_args()
        self.fetch_info_btn.setEnabled(False)
        self._on_progress(-1, "Fetching media info & available formats...")
        worker = InfoWorker(url, cookies_file=cookies_file, cookies_from_browser=cookies_browser, proxy=None)
        worker.succeeded.connect(self._on_info_loaded)
        worker.failed.connect(self._on_info_failed)
        worker.finished.connect(worker.deleteLater)
        self._aux_worker = worker
        worker.start()

    def _on_info_loaded(self, info: MediaInfo, thumb_bytes: bytes = b"") -> None:
        self.fetch_info_btn.setEnabled(True)
        self._on_progress(0, "Info loaded")
        pl_txt = f" • Playlist ({info.entry_count} items)" if info.is_playlist else ""
        res_txt = ", ".join(info.available_resolutions[:5]) or "audio/default"
        self.info_preview_label.setText(
            f"{info.title}  |  By: {info.uploader}  |  Duration: {info.duration_text}{pl_txt}\nAvailable: {res_txt}"
        )
        self.info_preview_label.setStyleSheet("color: #60a5fa; font-size: 8.5pt; font-weight: 600;")

        if thumb_bytes:
            pm = QPixmap()
            if pm.loadFromData(thumb_bytes):
                scaled = pm.scaled(
                    self.info_thumb_label.size(),
                    Qt.AspectRatioMode.KeepAspectRatioByExpanding,
                    Qt.TransformationMode.SmoothTransformation,
                )
                self.info_thumb_label.setPixmap(scaled)
                self.info_thumb_label.show()
        else:
            self.info_thumb_label.hide()

        self.format_id_combo.clear()
        self.format_id_combo.addItem("Auto (Recommended)", "")
        for fmt in info.formats:
            self.format_id_combo.addItem(fmt.display_label(), fmt.format_id)
        self._append_log(f"Inspected: {info.title} ({len(info.formats)} formats)")

    def _on_info_failed(self, err: str) -> None:
        self.fetch_info_btn.setEnabled(True)
        self._on_progress(0, "Info lookup failed")
        if not self._info_silent:
            QMessageBox.warning(self, "Fetch Info Failed", err)

    def _collect_download_kwargs(self, mode_override: DownloadMode | None = None) -> dict[str, Any]:
        cookies_file, cookies_browser = self._cookie_args()
        out_dir = Path(self.dl_output_input.text().strip() or "downloads").resolve()
        rate = self.rate_limit_combo.currentText()
        archive_path = out_dir / "archive.txt" if self.archive_check.isChecked() else None
        fmt_id = self.format_id_combo.currentData() or None
        return {
            "mode": mode_override or self._selected_mode,
            "quality": self.quality_combo.currentText(),
            "format_id": fmt_id,
            "video_container": self.container_combo.currentText(),
            "audio_format": self.dl_audio_fmt.currentText(),
            "audio_bitrate": self.dl_audio_bitrate.currentText(),
            "cookies_file": cookies_file,
            "cookies_from_browser": cookies_browser,
            "allow_playlist": self.playlist_check.isChecked(),
            "playlist_items": self.playlist_items_input.text().strip() or None,
            "clip_start": self.dl_clip_start.text().strip() or None,
            "clip_end": self.dl_clip_end.text().strip() or None,
            "download_subtitles": self.subs_check.isChecked(),
            "subtitle_langs": self.sub_langs_input.text().strip() or "en",
            "embed_subtitles": self.embed_subs_check.isChecked(),
            "embed_thumbnail": self.embed_thumb_check.isChecked(),
            "embed_metadata": self.embed_meta_check.isChecked(),
            "download_thumbnail": self.save_thumb_check.isChecked(),
            "archive_file": archive_path,
            "rate_limit": None if rate == "Unlimited" else rate,
            "impersonate": "chrome" if self.impersonate_check.isChecked() else None,
            "filename_template": str(self.template_combo.currentData() or "%(title).120B [%(id)s].%(ext)s"),
            "sponsorblock_remove": self.sponsorblock_check.isChecked(),
        }

    def _start_download(self) -> None:
        url = self.url_input.text().strip()
        if not url:
            QMessageBox.warning(self, "Missing URL", "Please enter a media URL.")
            return
        self._save_current_settings()
        self._launch_single_download(url, **self._collect_download_kwargs())

    def _launch_single_download(self, url: str, **kwargs: Any) -> None:
        out_dir = Path(self.dl_output_input.text().strip() or "downloads").resolve()
        self._last_output_dir = out_dir
        self._last_download_url = url
        self._cancel_event = threading.Event()
        self._set_busy(True, cancellable=True)
        self._on_progress(0, "Initializing download...")

        worker = DownloadWorker(url=url, output_dir=out_dir, cancel_event=self._cancel_event, **kwargs)
        worker.progress.connect(self._on_progress)
        worker.log.connect(self._append_log)
        worker.succeeded.connect(self._on_download_done)
        worker.failed.connect(self._on_worker_error)
        worker.finished.connect(worker.deleteLater)
        self._worker = worker
        worker.start()

    def _on_download_done(self, result: DownloadResult, out_dir: Path) -> None:
        self._set_busy(False)
        self._last_output_dir = out_dir
        self._append_log(f"Finished [{result.platform}]: {result.title}")
        dl_url = getattr(self, "_last_download_url", "")
        for label, path in (
            ("Video", result.video_path),
            ("Video-only", result.video_only_path),
            ("Audio", result.audio_path),
        ):
            if path:
                self._append_log(f"  {label}: {path}")
                self._record_export(label, path, title=result.title, platform=result.platform, url=dl_url)
        for extra in result.extra_files:
            self._append_log(f"  Extra: {extra}")
            self._record_export("Extra", extra, title=result.title, platform=result.platform, url=dl_url)
        self.toast.show_message(
            f"Saved: {result.title[:44]}",
            action_label="Open Folder",
            on_action=lambda d=out_dir: _open_folder(d),
        )

    def _run_search(self) -> None:
        query = self.search_input.text().strip()
        if not query:
            QMessageBox.warning(self, "Missing Query", "Type a search term first.")
            return
        self.search_btn.setEnabled(False)
        self._on_progress(-1, f"Searching YouTube for '{query}'...")
        worker = SearchWorker(query, limit=10)
        worker.succeeded.connect(self._on_search_done)
        worker.failed.connect(self._on_search_failed)
        worker.finished.connect(worker.deleteLater)
        self._aux_worker = worker
        worker.start()

    def _on_search_done(self, hits: list[SearchResult]) -> None:
        self.search_btn.setEnabled(True)
        self._on_progress(0, f"Found {len(hits)} YouTube results")
        self._search_results = hits
        self.search_list.clear()
        for hit in hits:
            self.search_list.addItem(f"[{hit.duration_text}] {hit.title} — {hit.channel}")

    def _on_search_failed(self, err: str) -> None:
        self.search_btn.setEnabled(True)
        self._on_progress(0, "Search failed")
        QMessageBox.warning(self, "Search Failed", err)

    def _selected_search_result(self) -> SearchResult | None:
        row = self.search_list.currentRow()
        if row < 0 or row >= len(self._search_results):
            QMessageBox.warning(self, "No Selection", "Select a search result first.")
            return None
        return self._search_results[row]

    def _send_search_to_download(self) -> None:
        hit = self._selected_search_result()
        if hit:
            self.url_input.setText(hit.url)
            self.nav_buttons[0].setChecked(True)
            self.stack.setCurrentIndex(0)

    def _download_selected_search(self, mode: DownloadMode) -> None:
        hit = self._selected_search_result()
        if hit:
            kwargs = self._collect_download_kwargs(mode_override=mode)
            self._launch_single_download(hit.url, **kwargs)

    def _start_batch(self) -> None:
        urls = [
            line.strip()
            for line in self.batch_urls_edit.toPlainText().splitlines()
            if line.strip() and not line.strip().startswith("#")
        ]
        if not urls:
            QMessageBox.warning(self, "Empty Queue", "Paste at least one URL into the batch box.")
            return

        out_dir = Path(self.dl_output_input.text().strip() or "downloads").resolve()
        self._last_output_dir = out_dir
        self._cancel_event = threading.Event()
        self._set_busy(True, cancellable=True)
        self._on_progress(0, f"Starting batch ({len(urls)} URLs)...")

        cookies_file, cookies_browser = self._cookie_args()
        workers = int(self.batch_workers_combo.currentText().split()[0])
        worker = BatchWorker(
            urls=urls,
            output_dir=out_dir,
            max_workers=workers,
            cancel_event=self._cancel_event,
            mode=self.batch_mode_combo.currentText(),
            quality=self.batch_quality_combo.currentText(),
            audio_format=self.batch_audio_fmt.currentText(),
            cookies_file=cookies_file,
            cookies_from_browser=cookies_browser,
        )
        worker.progress.connect(self._on_progress)
        worker.log.connect(self._append_log)
        worker.item_done.connect(self._on_batch_item)
        worker.succeeded.connect(self._on_batch_done)
        worker.failed.connect(self._on_worker_error)
        worker.finished.connect(worker.deleteLater)
        self._worker = worker
        worker.start()

    def _on_batch_item(self, item: BatchItemResult) -> None:
        if item.success and item.result:
            for label, path in (
                ("Video", item.result.video_path),
                ("Video-only", item.result.video_only_path),
                ("Audio", item.result.audio_path),
            ):
                if path:
                    self._record_export(label, path)

    def _on_batch_done(self, results: list[BatchItemResult], out_dir: Path) -> None:
        self._set_busy(False)
        ok = sum(1 for r in results if r.success)
        self.toast.show_message(
            f"Batch complete: {ok}/{len(results)} saved",
            action_label="Open Folder",
            on_action=lambda d=out_dir: _open_folder(d),
        )

    def _start_local_extract(self) -> None:
        src_txt = self.local_file_input.text().strip().strip('"')
        if not src_txt:
            QMessageBox.warning(self, "Missing File", "Please choose a local video file.")
            return
        src_path = Path(src_txt)
        if not src_path.exists():
            QMessageBox.warning(self, "File Not Found", f"File does not exist:\n{src_path}")
            return

        out_txt = self.local_output_input.text().strip()
        out_dir = Path(out_txt).resolve() if out_txt else src_path.parent
        self._last_output_dir = out_dir

        merge_txt = self.merge_audio_input.text().strip().strip('"')
        merge_audio = Path(merge_txt) if merge_txt else None
        h_txt = self.convert_height_combo.currentText()
        convert_h = int(h_txt) if h_txt.isdigit() else None

        self._set_busy(True, cancellable=False)
        worker = LocalExtractWorker(
            action=self._selected_local_action,
            input_file=src_path,
            output_dir=out_dir,
            audio_format=self.local_audio_fmt.currentText(),  # type: ignore[arg-type]
            bitrate=self.local_bitrate.currentText(),
            keep_audio=self.keep_audio_check.isChecked(),
            start_time=self.clip_start_input.text().strip() or None,
            duration=self.clip_duration_input.text().strip() or None,
            thumb_timestamp=self.thumb_ts_input.text().strip() or "00:00:01",
            normalize_audio=self.normalize_audio_check.isChecked(),
            convert_container=self.convert_container_combo.currentText(),  # type: ignore[arg-type]
            convert_max_height=convert_h,
            merge_audio_file=merge_audio,
        )
        worker.progress.connect(self._on_progress)
        worker.log.connect(self._append_log)
        worker.succeeded.connect(self._on_extract_done)
        worker.failed.connect(self._on_worker_error)
        worker.finished.connect(worker.deleteLater)
        self._worker = worker
        worker.start()

    def _on_extract_done(self, paths: list[Path], out_dir: Path) -> None:
        self._set_busy(False)
        self._last_output_dir = out_dir
        for p in paths:
            self._append_log(f"  Created: {p}")
            self._record_export("Extracted", p)
        self.toast.show_message(
            f"Created {len(paths)} file(s) in {out_dir.name}",
            action_label="Open Folder",
            on_action=lambda d=out_dir: _open_folder(d),
        )

    def _on_worker_error(self, message: str) -> None:
        self._set_busy(False)
        self._append_log(f"ERROR: {message}")
        lower = message.lower()
        hint = ""
        if any(tok in lower for tok in ("login", "cookie", "sign in", "private", "401")):
            hint = "\n\nTip: Choose Chrome/Edge under Cookies (Optional) to access private or login-gated media."
        QMessageBox.critical(self, "Operation Failed", f"{message}{hint}")


def launch_gui() -> int:
    """Create and run the PyQt6 application with smooth DPI & custom taskbar icon."""
    if sys.platform == "win32":
        try:
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("MediaStudio.Downloader.Pro.1")
        except Exception:
            pass

    QGuiApplication.setHighDpiScaleFactorRoundingPolicy(
        Qt.HighDpiScaleFactorRoundingPolicy.PassThrough
    )
    app = QApplication.instance() or QApplication(sys.argv)
    app.setStyle("Fusion")
    app.setWindowIcon(get_app_icon())
    app.setStyleSheet(MODERN_STYLESHEET)
    window = MainWindow()
    window.show()
    return app.exec()


if __name__ == "__main__":
    sys.exit(launch_gui())
