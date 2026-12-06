"""Tests for config_store persistent settings and history."""

from __future__ import annotations

from pathlib import Path

import config_store as cs


def test_settings_roundtrip_and_corrupt_fallback(tmp_path: Path) -> None:
    cfg = cs.AppSettings(
        output_dir="D:/CustomDownloads",
        mode="both",
        quality="1080",
        sponsorblock=True,
        impersonate=True,
    )
    saved = cs.save_settings(cfg, config_dir=tmp_path)
    assert saved.exists()

    loaded = cs.load_settings(config_dir=tmp_path)
    assert loaded.output_dir == "D:/CustomDownloads"
    assert loaded.mode == "both"
    assert loaded.sponsorblock is True
    assert loaded.impersonate is True

    # Corrupt file falls back cleanly to defaults
    saved.write_text("{not-json", encoding="utf-8")
    fallback = cs.load_settings(config_dir=tmp_path)
    assert fallback.mode == "video"


def test_history_append_limit_and_clear(tmp_path: Path) -> None:
    for i in range(5):
        cs.append_history("Audio", tmp_path / f"song_{i}.mp3", title=f"Song {i}", config_dir=tmp_path, max_entries=3)

    hist = cs.load_history(config_dir=tmp_path)
    assert len(hist) == 3
    assert hist[0].title == "Song 4"

    cs.clear_history(config_dir=tmp_path)
    assert cs.load_history(config_dir=tmp_path) == []
