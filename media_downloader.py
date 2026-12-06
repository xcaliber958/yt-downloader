"""Multi-platform media downloader (YouTube, Instagram, Facebook, TikTok, X, 1700+ sites) and extractor."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
import shutil
import subprocess
import sys
import threading
from typing import Any, Callable, Literal
from urllib.parse import parse_qs, unquote, urlparse, urlunparse

import yt_dlp
from yt_dlp.utils import download_range_func, parse_duration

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
    ("snapchat", ("snapchat.com", "t.snapchat.com")),
    ("rumble", ("rumble.com",)),
    ("kick", ("kick.com",)),
    ("streamable", ("streamable.com",)),
    ("vk", ("vk.com", "vk.video", "vkvideo.ru")),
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

    # Unwrap Facebook/Instagram outbound redirect links (l.facebook.com/l.php?u=...)
    if host in ("l.facebook.com", "lm.facebook.com", "l.instagram.com"):
        qs = parse_qs(parsed.query)
        if "u" in qs and qs["u"]:
            return normalize_url(unquote(qs["u"][0]))

    # Rewrite convenience mirror/short aliases to canonical extractor hosts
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
    result = subprocess.run(cmd, capture_output=True, text=True, check=False)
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
    """Build a yt-dlp format selector string for exact format ID or quality cap."""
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
    """Build a selector for video-only streams with fallback to muxed streams (FB/IG/TikTok)."""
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
        elif status.get("status") == "finished":
            print(f"Downloaded raw stream: {status.get('filename', '')}")

    return [_hook]


def _collect_entry_paths(ydl: yt_dlp.YoutubeDL, info: dict[str, Any]) -> list[Path]:
    """Collect all downloaded file paths from a single entry or playlist/carousel."""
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
    """Run yt-dlp extract_info, retrying once with Chrome impersonation on anti-bot blocks."""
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
    formats: list[FormatOption] = []
    heights: set[int] = set()
    for fmt in raw_formats:
        fmt_id = str(fmt.get("format_id") or "")
        if not fmt_id:
            continue
        height = fmt.get("height")
        width = fmt.get("width")
        if isinstance(height, int) and height > 0:
            heights.add(height)
            res = f"{width}x{height}" if width else f"{height}p"
        else:
            res = str(fmt.get("resolution") or "audio only")
        size_bytes = fmt.get("filesize") or fmt.get("filesize_approx")
        size_mb = round(size_bytes / (1024 * 1024), 2) if size_bytes else None
        formats.append(
            FormatOption(
                format_id=fmt_id,
                ext=str(fmt.get("ext") or ""),
                resolution=res,
                fps=int(fmt["fps"]) if fmt.get("fps") else None,
                vcodec=str(fmt.get("vcodec") or "none"),
                acodec=str(fmt.get("acodec") or "none"),
                filesize_mb=size_mb,
                note=str(fmt.get("format_note") or ""),
            )
        )

    resolutions = tuple(f"{h}p" for h in sorted(heights, reverse=True))
    duration_sec = info.get("duration")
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
) -> Path:
    """Extract the audio track from a local video or media file."""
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

    args = ["-i", str(src), "-vn"]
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

    _run_ffmpeg(["-ss", timestamp, "-i", str(src), "-frames:v", "1", "-q:v", "2", str(dst)])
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
