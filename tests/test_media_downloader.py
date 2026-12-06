"""Tests for media_downloader and CLI."""

from __future__ import annotations

from pathlib import Path
import subprocess
from unittest.mock import patch

import pytest

import main as cli_main
import media_downloader as md


def _make_sample_mp4(target: Path) -> Path:
    """Create a real 1-second synthetic MP4 with video + audio using ffmpeg."""
    ffmpeg = md.get_ffmpeg_path()
    cmd = [
        ffmpeg,
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=blue:s=160x120:d=1",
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


def _probe_streams(media_path: Path) -> str:
    """Inspect stream lines via `ffmpeg -i`."""
    ffmpeg = md.get_ffmpeg_path()
    res = subprocess.run([ffmpeg, "-i", str(media_path)], capture_output=True, text=True, check=False)
    return res.stderr


def test_detect_platform_and_duration() -> None:
    assert md.detect_platform("https://www.youtube.com/watch?v=abc") == "youtube"
    assert md.detect_platform("https://youtu.be/abc") == "youtube"
    assert md.detect_platform("https://www.instagram.com/reel/xyz/") == "instagram"
    assert md.detect_platform("https://www.facebook.com/watch/?v=123") == "facebook"
    assert md.detect_platform("fb.watch/xyz123/") == "facebook"
    assert md.detect_platform("https://www.tiktok.com/@user/video/999") == "tiktok"
    assert md.detect_platform("https://x.com/user/status/111") == "twitter"
    assert md.detect_platform("https://www.reddit.com/r/videos/comments/abc/") == "reddit"
    assert md.detect_platform("https://vimeo.com/12345") == "vimeo"
    assert md.detect_platform("https://www.twitch.tv/videos/123") == "twitch"
    assert md.detect_platform("https://soundcloud.com/artist/track") == "soundcloud"
    assert md.detect_platform("https://www.threads.net/@user/post/abc") == "threads"
    assert md.detect_platform("https://example-video-host.org/video") == "other"
    assert md.normalize_url("fb.watch/abc") == "https://fb.watch/abc"
    assert md.get_supported_platform_count() > 1000
    assert any("facebook" in s.lower() for s in md.list_supported_sites("facebook"))
    assert md.format_duration(95) == "01:35"
    assert md.format_duration(3665) == "01:01:05"


def test_extract_audio_video_thumbnail_and_split_real_ffmpeg(tmp_path: Path) -> None:
    sample = _make_sample_mp4(tmp_path / "sample.mp4")

    # 1. Extract audio (mp3)
    mp3_path = md.extract_audio_from_file(sample, audio_format="mp3", bitrate="128k")
    assert mp3_path.exists() and mp3_path.suffix == ".mp3"
    mp3_info = _probe_streams(mp3_path)
    assert "Audio:" in mp3_info and "Video:" not in mp3_info

    # 2. Extract muted video
    muted_path = md.extract_video_from_file(sample, strip_audio=True)
    assert muted_path.exists()
    muted_info = _probe_streams(muted_path)
    assert "Video:" in muted_info and "Audio:" not in muted_info

    # 3. Extract thumbnail image
    thumb_path = md.extract_thumbnail_from_file(sample, timestamp="00:00:00")
    assert thumb_path.exists() and thumb_path.suffix == ".jpg"
    assert thumb_path.stat().st_size > 100

    # 4. Split both into dedicated folder
    split_dir = tmp_path / "split_out"
    video_out, audio_out = md.split_audio_video(sample, output_dir=split_dir, audio_format="wav")
    assert video_out.exists() and video_out.parent == split_dir
    assert audio_out.exists() and audio_out.suffix == ".wav"
    assert "Audio:" not in _probe_streams(video_out)
    assert "Audio:" in _probe_streams(audio_out)

    # 5. Loudnorm audio extraction, convert & merge back together
    norm_mp3 = md.extract_audio_from_file(sample, output_path=tmp_path / "norm.mp3", normalize_audio=True)
    assert norm_mp3.exists()

    converted = md.convert_media_file(sample, output_format="mkv", max_height=120)
    assert converted.exists() and converted.suffix == ".mkv"

    merged = md.merge_video_audio(video_out, audio_out, output_path=tmp_path / "remerged.mp4")
    assert merged.exists()
    merged_info = _probe_streams(merged)
    assert "Video:" in merged_info and "Audio:" in merged_info


def test_fetch_info_and_search_with_mocked_ytdlp() -> None:
    class FakeInspectYDL:
        def __init__(self, opts: dict) -> None:
            self.opts = opts

        def __enter__(self) -> "FakeInspectYDL":
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def extract_info(self, url: str, download: bool = False) -> dict:
            assert download is False
            if url.startswith("ytsearch"):
                return {
                    "entries": [
                        {
                            "id": "v1",
                            "title": "Chill Beats",
                            "uploader": "Lofi Channel",
                            "duration": 185,
                            "webpage_url": "https://www.youtube.com/watch?v=v1",
                        }
                    ]
                }
            return {
                "id": "abc",
                "title": "Sample Track",
                "uploader": "Creator",
                "duration": 120,
                "thumbnail": "https://img.example/thumb.jpg",
                "formats": [
                    {"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "filesize": 2_000_000},
                    {"format_id": "137", "ext": "mp4", "width": 1920, "height": 1080, "fps": 60, "vcodec": "avc1", "acodec": "none", "filesize": 15_000_000},
                ],
            }

    with patch("media_downloader.yt_dlp.YoutubeDL", FakeInspectYDL):
        info = md.fetch_media_info("https://www.youtube.com/watch?v=abc")
        assert info.title == "Sample Track"
        assert info.duration_text == "02:00"
        assert info.available_resolutions == ("1080p",)
        assert len(info.formats) == 2

        hits = md.search_youtube("chill beats", limit=5)
        assert len(hits) == 1
        assert hits[0].video_id == "v1"
        assert hits[0].duration_text == "03:05"


def test_download_media_advanced_options_and_batch(tmp_path: Path) -> None:
    fixture_mp4 = _make_sample_mp4(tmp_path / "fixture.mp4")
    captured_opts: list[dict] = []

    class FakeYoutubeDL:
        def __init__(self, opts: dict) -> None:
            self.opts = opts
            captured_opts.append(opts)

        def __enter__(self) -> "FakeYoutubeDL":
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def prepare_filename(self, info: dict) -> str:
            return str(tmp_path / "out" / f"{info['title']} [{info['id']}].{info['ext']}")

        def extract_info(self, url: str, download: bool = True) -> dict:
            if "fail" in url:
                raise RuntimeError("Simulated unavailable video")
            out_dir = Path(self.opts["outtmpl"]).parent
            out_dir.mkdir(parents=True, exist_ok=True)
            is_audio = any(
                pp.get("key") == "FFmpegExtractAudio" for pp in self.opts.get("postprocessors", [])
            )
            if is_audio:
                target = out_dir / "Demo Video [id123].mp3"
                md.extract_audio_from_file(fixture_mp4, output_path=target, audio_format="mp3")
                return {
                    "id": "id123",
                    "title": "Demo Video",
                    "ext": "webm",
                    "requested_downloads": [{"filepath": str(out_dir / "Demo Video [id123].webm")}],
                }

            ext = self.opts.get("merge_output_format", "mp4")
            target = out_dir / f"Demo Video [id123].{ext}"
            target.write_bytes(fixture_mp4.read_bytes())
            return {
                "id": "id123",
                "title": "Demo Video",
                "ext": ext,
                "requested_downloads": [{"filepath": str(target)}],
            }

    with patch("media_downloader.yt_dlp.YoutubeDL", FakeYoutubeDL):
        # Advanced options: exact format_id, mkv container, clip range, subtitles, rate limit
        out_adv = tmp_path / "out_adv"
        res_adv = md.download_media(
            "https://www.youtube.com/watch?v=id123",
            output_dir=out_adv,
            mode="video",
            format_id="137",
            video_container="mkv",
            clip_start="00:00:05",
            clip_end="00:00:25",
            download_subtitles=True,
            subtitle_langs="en,es",
            embed_subtitles=True,
            rate_limit="2M",
            filename_template="%(uploader)s - %(title)s.%(ext)s",
            sponsorblock_remove=True,
        )
        assert res_adv.video_path and res_adv.video_path.suffix == ".mkv"
        opts = captured_opts[-1]
        assert opts["format"] == "137+ba/137"
        assert opts["ratelimit"] == 2 * 1024 * 1024
        assert opts["subtitleslangs"] == ["en", "es"]
        assert "download_ranges" in opts
        assert "%(uploader)s - %(title)s.%(ext)s" in opts["outtmpl"]
        pp_keys = [pp["key"] for pp in opts["postprocessors"]]
        assert "SponsorBlock" in pp_keys and "ModifyChapters" in pp_keys

        # Batch mode isolates failures
        batch_out = tmp_path / "batch"
        batch_res = md.download_batch(
            [
                "https://www.instagram.com/reel/ok/",
                "https://fb.watch/ok123/",
                "https://www.youtube.com/watch?v=fail",
            ],
            output_dir=batch_out,
            mode="audio",
            audio_format="mp3",
        )
        assert len(batch_res) == 3
        assert batch_res[0].success and batch_res[0].result and batch_res[0].result.platform == "instagram"
        assert batch_res[1].success and batch_res[1].result and batch_res[1].result.platform == "facebook"
        assert not batch_res[2].success and "Simulated unavailable" in (batch_res[2].error or "")


def test_impersonate_auto_retry_on_403(tmp_path: Path) -> None:
    fixture_mp4 = _make_sample_mp4(tmp_path / "fixture.mp4")
    attempts: list[dict] = []

    class RetryFakeYDL:
        def __init__(self, opts: dict) -> None:
            self.opts = opts
            attempts.append(opts)

        def __enter__(self) -> "RetryFakeYDL":
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def extract_info(self, url: str, download: bool = True) -> dict:
            if "impersonate" not in self.opts:
                raise RuntimeError("HTTP Error 403: Forbidden")
            out_dir = Path(self.opts["outtmpl"]).parent
            out_dir.mkdir(parents=True, exist_ok=True)
            target = out_dir / "FB Video [fb1].mp4"
            target.write_bytes(fixture_mp4.read_bytes())
            return {
                "id": "fb1",
                "title": "FB Video",
                "ext": "mp4",
                "requested_downloads": [{"filepath": str(target)}],
            }

    with patch("media_downloader.yt_dlp.YoutubeDL", RetryFakeYDL):
        res = md.download_media("https://www.facebook.com/watch/?v=123", output_dir=tmp_path / "fb_out")
        assert res.platform == "facebook"
        assert res.video_path and res.video_path.exists()
        assert len(attempts) == 2
        assert "impersonate" not in attempts[0]
        assert "impersonate" in attempts[1]


def test_cli_extract_split_and_thumbnail(tmp_path: Path) -> None:
    sample = _make_sample_mp4(tmp_path / "cli_sample.mp4")
    split_dir = tmp_path / "cli_split"

    assert cli_main.main(["extract-audio", str(sample), "-f", "m4a"]) == 0
    assert (tmp_path / "cli_sample.m4a").exists()

    assert cli_main.main(["split", str(sample), "-o", str(split_dir), "-f", "mp3"]) == 0
    assert (split_dir / "cli_sample_video_only.mp4").exists()
    assert (split_dir / "cli_sample_audio.mp3").exists()

    assert cli_main.main(["thumbnail", str(sample), "--at", "00:00:00"]) == 0
    assert (tmp_path / "cli_sample_thumb.jpg").exists()

    assert cli_main.main(["platforms", "--filter", "facebook"]) == 0

    assert cli_main.main(["convert", str(sample), "--to", "mkv", "--max-height", "120"]) == 0
    assert (tmp_path / "cli_sample_converted.mkv").exists()

    assert cli_main.main(
        ["merge", str(split_dir / "cli_sample_video_only.mp4"), str(split_dir / "cli_sample_audio.mp3")]
    ) == 0
    assert (split_dir / "cli_sample_video_only_merged.mp4").exists()


def test_missing_file_raises(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        md.extract_audio_from_file(tmp_path / "does_not_exist.mp4")
