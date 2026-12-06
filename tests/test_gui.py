"""Tests for the upgraded PyQt6 Media Studio GUI and worker threads."""

from __future__ import annotations

import os
from pathlib import Path
import subprocess

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PyQt6.QtCore import Qt
from PyQt6.QtWidgets import QApplication
import pytest

import gui
import media_downloader as md


@pytest.fixture(scope="module")
def qapp() -> QApplication:
    app = QApplication.instance()
    if app is None:
        app = QApplication([])
    return app  # type: ignore[return-value]


def _make_sample_mp4(target: Path) -> Path:
    ffmpeg = md.get_ffmpeg_path()
    cmd = [
        ffmpeg,
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=red:s=160x120:d=1",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        str(target),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    assert res.returncode == 0, res.stderr
    return target


def test_main_window_5_pages_badges_and_mode_cards(qapp: QApplication, tmp_path: Path) -> None:
    cfg_dir = tmp_path / "cfg"
    win = gui.MainWindow(config_dir=cfg_dir)

    assert bool(win.windowFlags() & Qt.WindowType.FramelessWindowHint)
    assert not win.windowIcon().isNull()
    assert win.title_bar.pro_pill.text() == "PRO"

    # 5 sidebar pages
    for idx in range(5):
        win.nav_buttons[idx].click()
        assert win.stack.currentIndex() == idx
    win.nav_buttons[0].click()

    # Platform detection badge across YouTube, Instagram, Facebook, TikTok, X
    win.url_input.setText("https://www.youtube.com/watch?v=abc")
    assert win.platform_badge.text() == "YouTube"
    win.url_input.setText("https://www.instagram.com/reel/xyz/")
    assert win.platform_badge.text() == "Instagram"
    win.url_input.setText("https://fb.watch/abc123/")
    assert win.platform_badge.text() == "Facebook"
    win.url_input.setText("https://www.tiktok.com/@user/video/1")
    assert win.platform_badge.text() == "TikTok"
    win.url_input.setText("https://x.com/user/status/1")
    assert win.platform_badge.text() == "X / Twitter"

    dlg = gui.SupportedSitesDialog(win)
    dlg.filter_input.setText("facebook")
    assert dlg.site_list.count() >= 1
    dlg.close()

    # Audio Only disables resolution/container and enables audio format controls
    win.mode_buttons["audio"].click()
    assert not win.quality_combo.isEnabled()
    assert not win.container_combo.isEnabled()
    assert win.dl_audio_fmt.isEnabled()

    # Full Video enables resolution/container and disables audio format controls
    win.mode_buttons["video"].click()
    assert win.quality_combo.isEnabled()
    assert win.container_combo.isEnabled()
    assert not win.dl_audio_fmt.isEnabled()

    # Local extractor operation cards including thumbnail
    win.local_action_buttons["video"].click()
    assert win.clip_start_input.isEnabled()
    assert not win.thumb_ts_input.isEnabled()

    win.local_action_buttons["thumbnail"].click()
    assert win.thumb_ts_input.isEnabled()
    assert not win.local_audio_fmt.isEnabled()

    win.local_action_buttons["convert"].click()
    assert win.convert_container_combo.isEnabled()
    assert win.convert_height_combo.isEnabled()

    win.local_action_buttons["merge"].click()
    assert win.merge_audio_input.isEnabled()

    # Smooth UX helpers: jump_to_tab, percent_pill, auto-fetch debounce timer, toast action
    win._jump_to_tab(2)
    assert win.stack.currentIndex() == 2
    win._jump_to_tab(0)
    win._on_progress(42, "Downloading... 42%")
    assert win.percent_pill.text() == "42%"
    assert win._auto_fetch_timer.isActive()

    triggered: list[bool] = []
    win.toast.show_message("Done", action_label="Open Folder", on_action=lambda: triggered.append(True))
    assert win.toast.action_btn.text() == "Open Folder"
    win.toast.action_btn.click()
    assert triggered == [True]

    # Settings persistence across close/reopen
    win.sponsorblock_check.setChecked(True)
    win.mode_buttons["audio"].click()
    win.close()

    win2 = gui.MainWindow(config_dir=cfg_dir)
    assert win2.sponsorblock_check.isChecked()
    assert win2.mode_buttons["audio"].isChecked()
    win2.close()


def test_local_extract_worker_split_and_thumbnail(qapp: QApplication, tmp_path: Path) -> None:
    sample = _make_sample_mp4(tmp_path / "gui_sample.mp4")
    out_dir = tmp_path / "gui_out"

    # Split worker
    worker = gui.LocalExtractWorker(
        action="split",
        input_file=sample,
        output_dir=out_dir,
        audio_format="mp3",
        bitrate="128k",
        keep_audio=False,
        start_time=None,
        duration=None,
    )
    produced_paths: list[Path] = []
    errors: list[str] = []
    worker.succeeded.connect(lambda paths, _dir: produced_paths.extend(paths))
    worker.failed.connect(errors.append)
    worker.run()

    assert not errors
    assert len(produced_paths) == 2
    assert {p.suffix for p in produced_paths} == {".mp4", ".mp3"}

    # Thumbnail worker
    thumb_worker = gui.LocalExtractWorker(
        action="thumbnail",
        input_file=sample,
        output_dir=out_dir,
        audio_format="mp3",
        bitrate="128k",
        keep_audio=False,
        start_time=None,
        duration=None,
        thumb_timestamp="00:00:00",
    )
    thumb_paths: list[Path] = []
    thumb_worker.succeeded.connect(lambda paths, _dir: thumb_paths.extend(paths))
    thumb_worker.failed.connect(errors.append)
    thumb_worker.run()

    assert not errors
    assert len(thumb_paths) == 1
    assert thumb_paths[0].exists() and thumb_paths[0].suffix == ".jpg"

    # Convert & merge workers
    convert_worker = gui.LocalExtractWorker(
        action="convert",
        input_file=sample,
        output_dir=out_dir,
        audio_format="mp3",
        bitrate="128k",
        keep_audio=False,
        start_time=None,
        duration=None,
        convert_container="mkv",
        convert_max_height=120,
    )
    conv_paths: list[Path] = []
    convert_worker.succeeded.connect(lambda paths, _dir: conv_paths.extend(paths))
    convert_worker.failed.connect(errors.append)
    convert_worker.run()
    assert not errors and len(conv_paths) == 1 and conv_paths[0].suffix == ".mkv"

    audio_track = next(p for p in produced_paths if p.suffix == ".mp3")
    video_track = next(p for p in produced_paths if p.suffix == ".mp4")
    merge_worker = gui.LocalExtractWorker(
        action="merge",
        input_file=video_track,
        output_dir=out_dir,
        audio_format="mp3",
        bitrate="128k",
        keep_audio=False,
        start_time=None,
        duration=None,
        merge_audio_file=audio_track,
    )
    merge_paths: list[Path] = []
    merge_worker.succeeded.connect(lambda paths, _dir: merge_paths.extend(paths))
    merge_worker.failed.connect(errors.append)
    merge_worker.run()
    assert not errors and len(merge_paths) == 1 and merge_paths[0].exists()
