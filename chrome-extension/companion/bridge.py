"""Local FastAPI companion bridge for the Media Studio PRO Chrome Extension."""

from __future__ import annotations

import argparse
import base64
from dataclasses import asdict, dataclass, field
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any
import urllib.request
import uuid

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel
import uvicorn
import yt_dlp.version

# Import core engine from repo root (gui.py) or bundled companion/gui.py in standalone ZIP
_COMPANION_DIR = Path(__file__).resolve().parent
_REPO_ROOT = _COMPANION_DIR.parents[1] if len(_COMPANION_DIR.parents) > 1 else _COMPANION_DIR
if (_REPO_ROOT / "gui.py").is_file():
    ROOT_DIR = _REPO_ROOT
    DEFAULT_DOWNLOADS = (ROOT_DIR / "downloads").resolve()
else:
    ROOT_DIR = _COMPANION_DIR
    DEFAULT_DOWNLOADS = (Path.home() / "Downloads" / "MediaStudioPRO").resolve()

if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import gui as core  # noqa: E402

BRIDGE_PORT = 17420
_LAST_ACTIVITY = time.monotonic()
_IDLE_EXIT_SECONDS = 0

app = FastAPI(title="Media Studio PRO — Chrome Bridge")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _touch_activity() -> None:
    global _LAST_ACTIVITY
    _LAST_ACTIVITY = time.monotonic()


@app.middleware("http")
async def _track_activity(request, call_next):
    _touch_activity()
    resp = await call_next(request)
    _touch_activity()
    return resp


@dataclass
class JobState:
    job_id: str
    kind: str
    status: str = "queued"
    percent: int = 0
    message: str = "Queued"
    url: str = ""
    platform: str = ""
    title: str = ""
    output_dir: str = ""
    logs: list[str] = field(default_factory=list)
    files: list[dict[str, str]] = field(default_factory=list)
    error: str | None = None


_JOBS: dict[str, JobState] = {}
_CANCEL_EVENTS: dict[str, threading.Event] = {}
_JOBS_LOCK = threading.Lock()
_INFO_CACHE: dict[tuple[str, bool], tuple[float, dict[str, Any]]] = {}
_INFO_CACHE_TTL = 60.0


class InfoReq(BaseModel):
    url: str
    cookies_txt: str = ""


class SearchReq(BaseModel):
    query: str
    limit: int = 10


class DownloadReq(BaseModel):
    url: str
    mode: core.DownloadMode = "video"
    quality: str = "best"
    format_id: str | None = None
    video_container: core.VideoContainer = "mp4"
    audio_format: core.AudioFormat = "mp3"
    audio_bitrate: str = "192"
    output_dir: str = ""
    cookies_txt: str = ""
    allow_playlist: bool = False
    playlist_items: str | None = None
    clip_start: str | None = None
    clip_end: str | None = None
    download_subtitles: bool = False
    subtitle_langs: str = "en"
    embed_subtitles: bool = False
    embed_thumbnail: bool = False
    embed_metadata: bool = True
    download_thumbnail: bool = False
    skip_archive: bool = False
    rate_limit: str | None = None
    impersonate: str | None = None
    filename_template: str = "%(title).120B [%(id)s].%(ext)s"
    sponsorblock_remove: bool = False


class BatchReq(BaseModel):
    urls: list[str]
    mode: core.DownloadMode = "video"
    quality: str = "best"
    audio_format: core.AudioFormat = "mp3"
    max_workers: int = 1
    output_dir: str = ""
    cookies_txt: str = ""


class ExtractPathReq(BaseModel):
    file_path: str
    action: str = "audio"
    audio_format: core.AudioFormat = "mp3"
    bitrate: str = "192k"
    output_dir: str = ""
    normalize_audio: bool = False
    keep_audio: bool = False
    start_time: str | None = None
    duration: str | None = None
    thumb_timestamp: str = "00:00:01"
    convert_container: core.VideoContainer = "mp4"
    convert_max_height: int | None = None
    merge_audio_path: str = ""


class PathActionReq(BaseModel):
    path: str


class PickFileReq(BaseModel):
    title: str = "Select Media File"
    kind: str = "media"  # media | audio


def _run_tk_picker(mode: str, title: str = "Select", initial_dir: str = "", kind: str = "media") -> str:
    """Open a topmost native file/folder dialog in an isolated subprocess."""
    if mode == "folder":
        code = (
            "import tkinter as tk, tkinter.filedialog as fd\n"
            "r = tk.Tk(); r.withdraw(); r.attributes('-topmost', True)\n"
            "p = fd.askdirectory(title=%r, initialdir=%r or None)\n"
            "r.destroy(); print(p or '')\n"
        ) % (title, initial_dir)
    else:
        filetypes = (
            [("Audio Files", "*.mp3 *.m4a *.wav *.flac *.opus *.aac *.ogg"), ("All Files", "*.*")]
            if kind == "audio"
            else [("Media Files", "*.mp4 *.mkv *.webm *.mov *.avi *.flv *.mp3 *.m4a *.wav *.flac"), ("All Files", "*.*")]
        )
        code = (
            "import tkinter as tk, tkinter.filedialog as fd\n"
            "r = tk.Tk(); r.withdraw(); r.attributes('-topmost', True)\n"
            "p = fd.askopenfilename(title=%r, initialdir=%r or None, filetypes=%r)\n"
            "r.destroy(); print(p or '')\n"
        ) % (title, initial_dir, filetypes)
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        timeout=120,
        creationflags=creationflags,
    )
    return (proc.stdout or "").strip()


def _write_temp_cookies(cookies_txt: str) -> Path | None:
    cleaned = cookies_txt.strip()
    if not cleaned:
        return None
    fd, raw_path = tempfile.mkstemp(prefix="ms_cookies_", suffix=".txt")
    p = Path(raw_path)
    with open(fd, "w", encoding="utf-8") as handle:
        handle.write(cleaned)
    return p


def _update_job(job_id: str, **kwargs: Any) -> None:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if job:
            for k, v in kwargs.items():
                setattr(job, k, v)
        if len(_JOBS) > 60:
            stale = [
                jid for jid, j in _JOBS.items()
                if jid != job_id and j.status in ("done", "error", "cancelled")
            ]
            for jid in stale[: max(0, len(_JOBS) - 60)]:
                _JOBS.pop(jid, None)
                _CANCEL_EVENTS.pop(jid, None)


def _append_log(job_id: str, line: str) -> None:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if job:
            job.logs.append(line)


def _run_download(job_id: str, req: DownloadReq) -> None:
    out_dir = Path(req.output_dir.strip() or DEFAULT_DOWNLOADS).resolve()
    cancel_event = _CANCEL_EVENTS[job_id]
    cookie_path = _write_temp_cookies(req.cookies_txt)

    _update_job(job_id, status="running", message="Initializing...", output_dir=str(out_dir))
    _append_log(job_id, f"Starting {req.mode}: {req.url}")

    def on_progress(info: dict[str, Any]) -> None:
        state = info.get("status")
        if state == "downloading":
            total = info.get("total_bytes") or info.get("total_bytes_estimate") or 0
            downloaded = info.get("downloaded_bytes") or 0
            pct = int(downloaded * 100 / total) if total > 0 else 0
            speed = info.get("speed")
            eta = info.get("eta")
            speed_txt = f" • {speed / (1024 * 1024):.2f} MB/s" if speed else ""
            eta_txt = f" • ETA {int(eta)}s" if isinstance(eta, (int, float)) and eta >= 0 else ""
            _update_job(job_id, percent=min(pct, 99), message=f"Downloading {pct}%{speed_txt}{eta_txt}")
        elif state == "finished":
            name = Path(str(info.get("filename", "stream"))).name
            _update_job(job_id, percent=99, message="Merging / extracting with FFmpeg...")
            _append_log(job_id, f"Downloaded stream: {name}")

    try:
        res = core.download_media(
            url=req.url,
            output_dir=out_dir,
            mode=req.mode,
            quality=req.quality,
            format_id=req.format_id or None,
            video_container=req.video_container,
            audio_format=req.audio_format,
            audio_bitrate=req.audio_bitrate,
            cookies_file=cookie_path,
            allow_playlist=req.allow_playlist,
            playlist_items=req.playlist_items or None,
            clip_start=req.clip_start or None,
            clip_end=req.clip_end or None,
            download_subtitles=req.download_subtitles,
            subtitle_langs=req.subtitle_langs or "en",
            embed_subtitles=req.embed_subtitles,
            embed_thumbnail=req.embed_thumbnail,
            embed_metadata=req.embed_metadata,
            download_thumbnail=req.download_thumbnail,
            archive_file=(out_dir / "archive.txt") if req.skip_archive else None,
            rate_limit=(None if req.rate_limit in (None, "", "Unlimited") else req.rate_limit),
            impersonate=req.impersonate or None,
            filename_template=req.filename_template or "%(title).120B [%(id)s].%(ext)s",
            sponsorblock_remove=req.sponsorblock_remove,
            cancel_event=cancel_event,
            on_progress=on_progress,
        )
        files: list[dict[str, str]] = []
        for label, path in (
            ("Video", res.video_path),
            ("Video-only", res.video_only_path),
            ("Audio", res.audio_path),
        ):
            if path and path.exists():
                files.append({"label": label, "name": path.name, "path": str(path)})
                _append_log(job_id, f"{label}: {path}")
        for extra in res.extra_files:
            if extra.exists():
                files.append({"label": "Extra", "name": extra.name, "path": str(extra)})
                _append_log(job_id, f"Extra: {extra}")

        _update_job(
            job_id,
            status="done",
            percent=100,
            message="Completed",
            platform=res.platform,
            title=res.title,
            files=files,
        )
    except Exception as exc:
        if cancel_event.is_set() or "cancelled by user" in str(exc).lower():
            _append_log(job_id, "Download cancelled by user.")
            _update_job(job_id, status="cancelled", percent=0, message="Cancelled")
        else:
            _append_log(job_id, f"ERROR: {exc}")
            _update_job(job_id, status="error", percent=0, message="Failed", error=str(exc))
    finally:
        if cookie_path and cookie_path.exists():
            cookie_path.unlink(missing_ok=True)


def _run_batch(job_id: str, req: BatchReq) -> None:
    out_dir = Path(req.output_dir.strip() or DEFAULT_DOWNLOADS).resolve()
    cancel_event = _CANCEL_EVENTS[job_id]
    cookie_path = _write_temp_cookies(req.cookies_txt)
    total = len(req.urls)
    done_cnt = 0

    _update_job(job_id, status="running", message=f"Batch 0/{total}", output_dir=str(out_dir))
    _append_log(job_id, f"Starting batch of {total} URL(s)...")
    collected: list[dict[str, str]] = []

    def on_item(item: core.BatchItemResult) -> None:
        nonlocal done_cnt
        done_cnt += 1
        pct = int(done_cnt * 100 / max(1, total))
        if item.success and item.result:
            _append_log(job_id, f"[{done_cnt}/{total}] OK: {item.url}")
            for label, path in (
                ("Video", item.result.video_path),
                ("Video-only", item.result.video_only_path),
                ("Audio", item.result.audio_path),
            ):
                if path and path.exists():
                    collected.append({"label": label, "name": path.name, "path": str(path)})
        else:
            _append_log(job_id, f"[{done_cnt}/{total}] FAIL ({item.error}): {item.url}")
        _update_job(job_id, percent=pct, message=f"Batch {done_cnt}/{total}", files=list(collected))

    try:
        results = core.download_batch(
            req.urls,
            max_workers=req.max_workers,
            on_item_done=on_item,
            output_dir=out_dir,
            mode=req.mode,
            quality=req.quality,
            audio_format=req.audio_format,
            cookies_file=cookie_path,
            cancel_event=cancel_event,
        )
        ok_count = sum(1 for r in results if r.success)
        if cancel_event.is_set():
            _update_job(
                job_id,
                status="cancelled",
                percent=0,
                message=f"Batch cancelled ({ok_count}/{len(results)} saved)",
                title=f"Batch ({ok_count}/{len(results)})",
                files=collected,
            )
        else:
            _update_job(
                job_id,
                status="done",
                percent=100,
                message=f"Batch complete: {ok_count}/{len(results)}",
                title=f"Batch ({ok_count}/{len(results)})",
                files=collected,
            )
    except Exception as exc:
        _append_log(job_id, f"ERROR: {exc}")
        _update_job(job_id, status="error", percent=0, message="Batch failed", error=str(exc))
    finally:
        if cookie_path and cookie_path.exists():
            cookie_path.unlink(missing_ok=True)


def _run_extract(job_id: str, src_path: Path, out_dir: Path, req: ExtractPathReq) -> None:
    _update_job(job_id, status="running", percent=30, message="Processing with FFmpeg...", output_dir=str(out_dir))
    _append_log(job_id, f"Running {req.action} on {src_path.name}...")
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
        produced: list[tuple[str, Path]] = []

        if req.action == "audio":
            p = core.extract_audio_from_file(
                src_path,
                output_path=out_dir / f"{src_path.stem}.{req.audio_format}",
                audio_format=req.audio_format,
                bitrate=req.bitrate,
                normalize_audio=req.normalize_audio,
                start_time=req.start_time or None,
                duration=req.duration or None,
            )
            produced.append(("Audio", p))
        elif req.action == "video":
            suffix = "_clip" if req.keep_audio else "_video_only"
            p = core.extract_video_from_file(
                src_path,
                output_path=out_dir / f"{src_path.stem}{suffix}{src_path.suffix}",
                strip_audio=not req.keep_audio,
                start_time=req.start_time or None,
                duration=req.duration or None,
            )
            produced.append(("Video", p))
        elif req.action == "convert":
            p = core.convert_media_file(
                src_path,
                output_format=req.convert_container,
                output_path=out_dir / f"{src_path.stem}_converted.{req.convert_container}",
                max_height=req.convert_max_height,
            )
            produced.append(("Converted", p))
        elif req.action == "merge":
            raw_audio = req.merge_audio_path.strip().strip('"')
            if not raw_audio:
                raise ValueError("Please specify an audio track file to merge.")
            audio_src = Path(raw_audio)
            if not audio_src.is_file():
                raise FileNotFoundError(f"Audio file not found: {audio_src}")
            p = core.merge_video_audio(src_path, audio_src, output_path=out_dir / f"{src_path.stem}_merged.mp4")
            produced.append(("Merged", p))
        elif req.action == "thumbnail":
            p = core.extract_thumbnail_from_file(
                src_path,
                output_path=out_dir / f"{src_path.stem}_thumb.jpg",
                timestamp=req.thumb_timestamp or "00:00:01",
            )
            produced.append(("Thumbnail", p))
        else:
            vo, au = core.split_audio_video(
                src_path,
                output_dir=out_dir,
                audio_format=req.audio_format,
                bitrate=req.bitrate,
            )
            produced.extend([("Video-only", vo), ("Audio", au)])

        files = [{"label": lbl, "name": path.name, "path": str(path)} for lbl, path in produced]
        for f in files:
            _append_log(job_id, f"Created: {f['path']}")
        _update_job(job_id, status="done", percent=100, message="Completed", title=src_path.name, files=files)
    except Exception as exc:
        _append_log(job_id, f"ERROR: {exc}")
        _update_job(job_id, status="error", percent=0, message="Failed", error=str(exc))


@app.get("/api/status")
def api_status() -> dict[str, Any]:
    try:
        core.get_ffmpeg_path()
        ff_ready = True
    except RuntimeError:
        ff_ready = False
    return {
        "ok": True,
        "ffmpeg_ready": ff_ready,
        "ytdlp_version": yt_dlp.version.__version__,
        "site_count": core.get_supported_platform_count(),
        "default_output_dir": str(DEFAULT_DOWNLOADS),
        "auto_exit_seconds": _IDLE_EXIT_SECONDS,
    }


@app.get("/api/sites")
def api_sites(q: str = "") -> dict[str, Any]:
    sites = core.list_supported_sites(q)
    return {"total": core.get_supported_platform_count(), "sites": sites}


@app.get("/api/jobs")
def api_jobs() -> dict[str, Any]:
    with _JOBS_LOCK:
        jobs = [asdict(j) for j in list(_JOBS.values())[-20:]]
    jobs.reverse()
    return {"jobs": jobs}


@app.post("/api/pick-folder")
def api_pick_folder(req: PathActionReq | None = None) -> dict[str, str]:
    initial = req.path if req and req.path and Path(req.path).is_dir() else str(DEFAULT_DOWNLOADS)
    try:
        picked = _run_tk_picker("folder", title="Choose Download / Output Folder", initial_dir=initial)
        return {"path": picked}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/pick-file")
def api_pick_file(req: PickFileReq | None = None) -> dict[str, str]:
    title = req.title if req else "Select Media File"
    kind = req.kind if req else "media"
    try:
        picked = _run_tk_picker("file", title=title, initial_dir=str(DEFAULT_DOWNLOADS), kind=kind)
        return {"path": picked}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/info")
def api_info(req: InfoReq) -> dict[str, Any]:
    cache_key = (core.normalize_url(req.url), bool(req.cookies_txt.strip()))
    cached = _INFO_CACHE.get(cache_key)
    if cached and (time.monotonic() - cached[0]) < _INFO_CACHE_TTL:
        return cached[1]

    cookie_path = _write_temp_cookies(req.cookies_txt)
    try:
        info = core.fetch_media_info(req.url, cookies_file=cookie_path)
        thumb_data_url = ""
        if info.thumbnail_url and info.thumbnail_url.startswith(("http://", "https://")):
            try:
                r = urllib.request.Request(info.thumbnail_url, headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(r, timeout=5) as resp:
                    raw = resp.read(2 * 1024 * 1024)
                    mime = resp.headers.get_content_type() or "image/jpeg"
                    if not mime.startswith("image/"):
                        mime = "image/jpeg"
                    b64 = base64.b64encode(raw).decode("ascii")
                    thumb_data_url = f"data:{mime};base64,{b64}"
            except Exception:
                thumb_data_url = ""
        payload = {
            "url": info.url,
            "platform": info.platform,
            "title": info.title,
            "uploader": info.uploader,
            "duration_text": info.duration_text,
            "is_playlist": info.is_playlist,
            "entry_count": info.entry_count,
            "available_resolutions": list(info.available_resolutions),
            "thumbnail_data_url": thumb_data_url,
            "formats": [
                {"id": f.format_id, "label": f.display_label()} for f in info.formats
            ],
            "playlist_entries": [asdict(e) for e in info.playlist_entries],
        }
        if len(_INFO_CACHE) >= 32:
            oldest = min(_INFO_CACHE, key=lambda k: _INFO_CACHE[k][0])
            _INFO_CACHE.pop(oldest, None)
        _INFO_CACHE[cache_key] = (time.monotonic(), payload)
        return payload
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        if cookie_path and cookie_path.exists():
            cookie_path.unlink(missing_ok=True)


@app.post("/api/search")
def api_search(req: SearchReq) -> dict[str, Any]:
    try:
        hits = core.search_youtube(req.query, limit=req.limit)
        return {"results": [asdict(h) for h in hits]}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/download")
def api_download(req: DownloadReq) -> dict[str, str]:
    if not req.url.strip():
        raise HTTPException(status_code=400, detail="URL cannot be empty.")
    job_id = uuid.uuid4().hex[:12]
    with _JOBS_LOCK:
        _JOBS[job_id] = JobState(
            job_id=job_id,
            kind="download",
            url=req.url,
            platform=core.detect_platform(req.url),
        )
        _CANCEL_EVENTS[job_id] = threading.Event()
    threading.Thread(target=_run_download, args=(job_id, req), daemon=True).start()
    return {"job_id": job_id}


@app.post("/api/batch")
def api_batch(req: BatchReq) -> dict[str, str]:
    urls = [u.strip() for u in req.urls if u.strip()]
    if not urls:
        raise HTTPException(status_code=400, detail="No URLs provided.")
    req.urls = urls
    job_id = uuid.uuid4().hex[:12]
    with _JOBS_LOCK:
        _JOBS[job_id] = JobState(job_id=job_id, kind="batch")
        _CANCEL_EVENTS[job_id] = threading.Event()
    threading.Thread(target=_run_batch, args=(job_id, req), daemon=True).start()
    return {"job_id": job_id}


@app.post("/api/extract-path")
def api_extract_path(req: ExtractPathReq) -> dict[str, str]:
    src = Path(req.file_path.strip().strip('"'))
    if not src.is_file():
        raise HTTPException(status_code=404, detail=f"File not found: {src}")
    out_dir = Path(req.output_dir.strip()).resolve() if req.output_dir.strip() else src.parent
    job_id = uuid.uuid4().hex[:12]
    with _JOBS_LOCK:
        _JOBS[job_id] = JobState(job_id=job_id, kind="extract", title=src.name)
    threading.Thread(target=_run_extract, args=(job_id, src, out_dir, req), daemon=True).start()
    return {"job_id": job_id}


@app.post("/api/extract-upload")
async def api_extract_upload(
    file: UploadFile = File(...),
    action: str = Form("audio"),
    audio_format: core.AudioFormat = Form("mp3"),
    bitrate: str = Form("192k"),
    output_dir: str = Form(""),
    normalize_audio: bool = Form(False),
    keep_audio: bool = Form(False),
    start_time: str = Form(""),
    duration: str = Form(""),
    thumb_timestamp: str = Form("00:00:01"),
    convert_container: core.VideoContainer = Form("mp4"),
    convert_max_height: str = Form(""),
    merge_audio_path: str = Form(""),
) -> dict[str, str]:
    out_dir = Path(output_dir.strip() or DEFAULT_DOWNLOADS).resolve()
    up_dir = out_dir / "_uploads"
    up_dir.mkdir(parents=True, exist_ok=True)
    safe_name = Path(file.filename or "video.mp4").name
    dest = up_dir / f"{uuid.uuid4().hex[:6]}_{safe_name}"
    with dest.open("wb") as handle:
        shutil.copyfileobj(file.file, handle)

    req = ExtractPathReq(
        file_path=str(dest),
        action=action,
        audio_format=audio_format,
        bitrate=bitrate,
        output_dir=str(out_dir),
        normalize_audio=normalize_audio,
        keep_audio=keep_audio,
        start_time=start_time or None,
        duration=duration or None,
        thumb_timestamp=thumb_timestamp or "00:00:01",
        convert_container=convert_container,
        convert_max_height=int(convert_max_height) if convert_max_height.isdigit() else None,
        merge_audio_path=merge_audio_path,
    )
    job_id = uuid.uuid4().hex[:12]
    with _JOBS_LOCK:
        _JOBS[job_id] = JobState(job_id=job_id, kind="extract", title=safe_name)
    threading.Thread(target=_run_extract, args=(job_id, dest, out_dir, req), daemon=True).start()
    return {"job_id": job_id}


@app.post("/api/cancel/{job_id}")
def api_cancel(job_id: str) -> dict[str, bool]:
    ev = _CANCEL_EVENTS.get(job_id)
    if ev:
        ev.set()
        return {"cancelled": True}
    return {"cancelled": False}


@app.get("/api/jobs/{job_id}")
def api_job_status(job_id: str) -> dict[str, Any]:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found.")
        return asdict(job)


@app.post("/api/open-folder")
def api_open_folder(req: PathActionReq) -> dict[str, bool]:
    core._open_folder(Path(req.path or DEFAULT_DOWNLOADS))
    return {"ok": True}


@app.post("/api/open-file")
def api_open_file(req: PathActionReq) -> dict[str, bool]:
    core._open_file(Path(req.path))
    return {"ok": True}


_MEDIA_STREAM_EXTS = {
    ".mp3", ".m4a", ".wav", ".flac", ".opus", ".aac", ".ogg",
    ".mp4", ".webm", ".mkv", ".mov", ".jpg", ".jpeg", ".png", ".webp",
}


@app.get("/api/stream")
def api_stream_media(path: str) -> FileResponse:
    target = Path(path.strip().strip('"')).resolve()
    if target.suffix.lower() not in _MEDIA_STREAM_EXTS or not target.is_file():
        raise HTTPException(status_code=404, detail="Previewable media file not found.")
    with _JOBS_LOCK:
        known = any(
            Path(f["path"]).resolve() == target
            for j in _JOBS.values()
            for f in j.files
            if f.get("path")
        )
    in_downloads = target.is_relative_to(DEFAULT_DOWNLOADS)
    if not (known or in_downloads):
        raise HTTPException(status_code=403, detail="Preview allowed only for exported files.")
    return FileResponse(str(target))


def _is_port_in_use(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex((host, port)) == 0


def _idle_watchdog(timeout_sec: int) -> None:
    while True:
        time.sleep(5)
        with _JOBS_LOCK:
            busy = any(j.status in ("queued", "running") for j in _JOBS.values())
        if busy:
            _touch_activity()
            continue
        if (time.monotonic() - _LAST_ACTIVITY) >= timeout_sec:
            os._exit(0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Media Studio PRO Chrome Bridge")
    parser.add_argument("--idle-exit", type=int, default=0, help="Auto-exit after N idle seconds (0=never)")
    args, _unknown = parser.parse_known_args()
    _IDLE_EXIT_SECONDS = max(0, args.idle_exit)

    if _is_port_in_use("127.0.0.1", BRIDGE_PORT):
        print(f"Media Studio PRO Bridge is already running on http://127.0.0.1:{BRIDGE_PORT}")
    else:
        if _IDLE_EXIT_SECONDS > 0:
            threading.Thread(target=_idle_watchdog, args=(_IDLE_EXIT_SECONDS,), daemon=True).start()
        print(f"Media Studio PRO Bridge listening on http://127.0.0.1:{BRIDGE_PORT}")
        uvicorn.run(app, host="127.0.0.1", port=BRIDGE_PORT, log_level="warning")
