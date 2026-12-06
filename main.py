"""CLI and interactive runner for YouTube/Instagram downloading and audio/video extraction."""

from __future__ import annotations

import argparse
from pathlib import Path
import sys

from media_downloader import (
    SUPPORTED_AUDIO_FORMATS,
    SUPPORTED_VIDEO_CONTAINERS,
    convert_media_file,
    download_batch,
    download_media,
    extract_audio_from_file,
    extract_thumbnail_from_file,
    extract_video_from_file,
    fetch_media_info,
    get_supported_platform_count,
    list_supported_sites,
    merge_video_audio,
    search_youtube,
    split_audio_video,
)


def _add_shared_download_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "-m",
        "--mode",
        choices=("video", "audio", "video-only", "both"),
        default="video",
        help="What to output: full video, audio only, muted video, or full video + split streams.",
    )
    parser.add_argument(
        "-q",
        "--quality",
        default="best",
        help="Max video height (e.g. best, 2160, 1080, 720, 480). Default: best.",
    )
    parser.add_argument("--format-id", default=None, help="Exact yt-dlp format ID (from `info`).")
    parser.add_argument(
        "--container",
        choices=SUPPORTED_VIDEO_CONTAINERS,
        default="mp4",
        help="Video container format (mp4, mkv, webm). Default: mp4.",
    )
    parser.add_argument(
        "-f",
        "--audio-format",
        choices=SUPPORTED_AUDIO_FORMATS,
        default="mp3",
        help="Audio format when mode is 'audio' or 'both'. Default: mp3.",
    )
    parser.add_argument("-b", "--bitrate", default="192", help="Audio bitrate in kbps. Default: 192.")
    parser.add_argument("-o", "--output", default="downloads", help="Destination folder. Default: downloads.")
    parser.add_argument("--cookies", default=None, help="Path to Netscape-format cookies.txt.")
    parser.add_argument(
        "--cookies-from-browser",
        default=None,
        help="Browser name for cookies (e.g. chrome, edge, firefox, brave).",
    )
    parser.add_argument("--playlist", action="store_true", help="Download full playlist/carousel.")
    parser.add_argument("--playlist-items", default=None, help="Playlist indices (e.g. 1-5,7).")
    parser.add_argument("--clip-start", default=None, help="Download clip starting at timestamp (e.g. 00:00:30).")
    parser.add_argument("--clip-end", default=None, help="Download clip ending at timestamp (e.g. 00:01:00).")
    parser.add_argument("--subs", action="store_true", help="Download subtitles/auto-captions.")
    parser.add_argument("--sub-langs", default="en", help="Comma-separated subtitle languages. Default: en.")
    parser.add_argument("--embed-subs", action="store_true", help="Embed subtitles into video container.")
    parser.add_argument("--embed-thumb", action="store_true", help="Embed thumbnail artwork into output.")
    parser.add_argument("--thumb", action="store_true", help="Also save thumbnail image file.")
    parser.add_argument("--archive", default=None, help="Archive file path to skip already-downloaded IDs.")
    parser.add_argument("--rate-limit", default=None, help="Speed cap (e.g. 2M, 500K).")
    parser.add_argument("--proxy", default=None, help="Optional HTTP/SOCKS proxy URL.")
    parser.add_argument("--fragments", type=int, default=4, help="Concurrent fragment downloads. Default: 4.")
    parser.add_argument(
        "--impersonate",
        default=None,
        help="Browser TLS/HTTP impersonation target (e.g. chrome) for protected sites.",
    )
    parser.add_argument(
        "--template",
        default="%(title).120B [%(id)s].%(ext)s",
        help="yt-dlp output filename template.",
    )
    parser.add_argument(
        "--sponsorblock",
        action="store_true",
        help="Remove YouTube sponsor/self-promo segments using SponsorBlock.",
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="media-studio",
        description="Download media from YouTube, Instagram, Facebook, TikTok, X & 1700+ sites.",
    )
    subparsers = parser.add_subparsers(dest="command")

    # download
    dl = subparsers.add_parser("download", help="Download video/audio/clip from any supported URL.")
    dl.add_argument("url", help="Video/Reel/Post URL (YouTube, Instagram, Facebook, TikTok, X, etc.).")
    _add_shared_download_flags(dl)

    # info
    inf = subparsers.add_parser("info", help="Inspect title, duration, and available formats for a URL.")
    inf.add_argument("url", help="Media URL.")
    inf.add_argument("--cookies", default=None, help="Path to cookies.txt.")
    inf.add_argument("--cookies-from-browser", default=None, help="Browser name for cookies.")
    inf.add_argument("--proxy", default=None, help="Optional proxy URL.")
    inf.add_argument("--impersonate", default=None, help="Optional browser impersonation target.")

    # platforms
    pl = subparsers.add_parser("platforms", help="List supported platforms/extractors.")
    pl.add_argument("--filter", dest="query", default="", help="Filter by site name (e.g. facebook, tiktok).")

    # search
    sr = subparsers.add_parser("search", help="Search YouTube by query (optionally download top hit).")
    sr.add_argument("query", help="Search query text.")
    sr.add_argument("-n", "--limit", type=int, default=8, help="Max results. Default: 8.")
    sr.add_argument("--download-first", action="store_true", help="Automatically download the #1 match.")
    _add_shared_download_flags(sr)

    # batch
    bt = subparsers.add_parser("batch", help="Download multiple URLs from a text file or CLI arguments.")
    bt.add_argument("urls", nargs="*", help="One or more URLs.")
    bt.add_argument("--file", dest="url_file", default=None, help="Text file with one URL per line.")
    bt.add_argument("--workers", type=int, default=1, help="Parallel downloads. Default: 1.")
    _add_shared_download_flags(bt)

    # extract-audio
    ea = subparsers.add_parser("extract-audio", help="Extract audio from a local video file.")
    ea.add_argument("file", help="Path to local video file.")
    ea.add_argument("-f", "--format", dest="audio_format", choices=SUPPORTED_AUDIO_FORMATS, default="mp3")
    ea.add_argument("-b", "--bitrate", default="192k", help="Audio bitrate. Default: 192k.")
    ea.add_argument("--normalize", action="store_true", help="Normalize loudness (FFmpeg loudnorm).")
    ea.add_argument("-o", "--output", default=None, help="Optional output file path.")

    # convert
    cv = subparsers.add_parser("convert", help="Convert/downscale a local video to mp4, mkv, or webm.")
    cv.add_argument("file", help="Path to local video file.")
    cv.add_argument("--to", dest="output_format", choices=SUPPORTED_VIDEO_CONTAINERS, default="mp4")
    cv.add_argument("--crf", type=int, default=23, help="Quality CRF (lower = higher quality). Default: 23.")
    cv.add_argument("--max-height", type=int, default=None, help="Optional max height (e.g. 720, 1080).")
    cv.add_argument("-o", "--output", default=None, help="Optional output file path.")

    # merge
    mg = subparsers.add_parser("merge", help="Merge a video file and an audio file into one output.")
    mg.add_argument("video", help="Path to video file.")
    mg.add_argument("audio", help="Path to audio file.")
    mg.add_argument("-o", "--output", default=None, help="Optional output file path.")

    # extract-video
    ev = subparsers.add_parser("extract-video", help="Extract video-only (muted) stream or clip.")
    ev.add_argument("file", help="Path to local video file.")
    ev.add_argument("--keep-audio", action="store_true", help="Keep audio when trimming a clip.")
    ev.add_argument("--start", default=None, help="Start timestamp (e.g. 00:00:10).")
    ev.add_argument("--duration", default=None, help="Duration (e.g. 00:00:30).")
    ev.add_argument("-o", "--output", default=None, help="Optional output file path.")

    # split
    sp = subparsers.add_parser("split", help="Split a local video into separate muted video & audio files.")
    sp.add_argument("file", help="Path to local video file.")
    sp.add_argument("-f", "--audio-format", choices=SUPPORTED_AUDIO_FORMATS, default="mp3")
    sp.add_argument("-b", "--bitrate", default="192k")
    sp.add_argument("-o", "--output-dir", default=None)

    # thumbnail
    th = subparsers.add_parser("thumbnail", help="Extract a frame thumbnail (.jpg) from a local video.")
    th.add_argument("file", help="Path to local video file.")
    th.add_argument("--at", default="00:00:01", help="Timestamp to capture. Default: 00:00:01.")
    th.add_argument("-o", "--output", default=None, help="Optional output image path.")

    subparsers.add_parser("gui", help="Launch the PyQt6 desktop GUI.")

    return parser


def _download_kwargs_from_args(args: argparse.Namespace) -> dict:
    return {
        "output_dir": args.output,
        "mode": args.mode,
        "quality": args.quality,
        "format_id": args.format_id,
        "video_container": args.container,
        "audio_format": args.audio_format,
        "audio_bitrate": args.bitrate,
        "cookies_file": args.cookies,
        "cookies_from_browser": args.cookies_from_browser,
        "allow_playlist": args.playlist,
        "playlist_items": args.playlist_items,
        "clip_start": args.clip_start,
        "clip_end": args.clip_end,
        "download_subtitles": args.subs,
        "subtitle_langs": args.sub_langs,
        "embed_subtitles": args.embed_subs,
        "embed_thumbnail": args.embed_thumb,
        "download_thumbnail": args.thumb,
        "archive_file": args.archive,
        "rate_limit": args.rate_limit,
        "proxy": args.proxy,
        "concurrent_fragments": args.fragments,
        "impersonate": args.impersonate,
        "filename_template": args.template,
        "sponsorblock_remove": args.sponsorblock,
    }


def _print_download_result(res) -> None:
    print(f"Platform: {res.platform} | Title: {res.title}")
    if res.video_path:
        print(f"Video:      {res.video_path}")
    if res.video_only_path:
        print(f"Video-only: {res.video_only_path}")
    if res.audio_path:
        print(f"Audio:      {res.audio_path}")
    for extra in res.extra_files:
        print(f"Extra:      {extra}")


def _prompt_interactive() -> int:
    print("=== Media Studio — YouTube & Instagram Downloader / Extractor ===")
    print("1. Download video (YouTube / Instagram)")
    print("2. Download & extract audio only (MP3/M4A/WAV/FLAC/OPUS)")
    print("3. Download video AND split into separate audio + muted video")
    print("4. Search YouTube & download")
    print("5. Extract audio from a local video file")
    print("6. Extract muted video (or clip) from a local video file")
    print("7. Launch Desktop GUI")

    choice = input("\nChoose an option (1-7): ").strip()
    if choice == "7":
        from gui import launch_gui

        return launch_gui()

    if choice in ("1", "2", "3"):
        url = input("Enter YouTube or Instagram URL: ").strip()
        if not url:
            print("Error: URL cannot be empty.")
            return 1
        out_dir = input("Output folder [downloads]: ").strip() or "downloads"
        cookies_browser = input("Browser cookies (chrome/edge/firefox, Enter to skip): ").strip() or None
        mode = "video" if choice == "1" else ("audio" if choice == "2" else "both")
        quality = "best" if mode == "audio" else (input("Max quality (best/1080/720/480) [best]: ").strip() or "best")
        fmt = "mp3" if mode == "video" else (input("Audio format (mp3/m4a/wav/flac/opus) [mp3]: ").strip() or "mp3")
        res = download_media(
            url,
            output_dir=out_dir,
            mode=mode,  # type: ignore[arg-type]
            quality=quality,
            audio_format=fmt,  # type: ignore[arg-type]
            cookies_from_browser=cookies_browser,
        )
        _print_download_result(res)
        return 0

    if choice == "4":
        query = input("Search YouTube: ").strip()
        hits = search_youtube(query, limit=5)
        if not hits:
            print("No results found.")
            return 1
        for i, hit in enumerate(hits, 1):
            print(f"{i}. [{hit.duration_text}] {hit.title} — {hit.channel}")
        pick = int(input(f"Pick 1-{len(hits)}: ").strip() or "1") - 1
        mode = input("Mode (video/audio/both) [video]: ").strip() or "video"
        res = download_media(hits[pick].url, mode=mode)  # type: ignore[arg-type]
        _print_download_result(res)
        return 0

    if choice == "5":
        file_path = Path(input("Path to local video file: ").strip().strip('"'))
        fmt = input("Audio format (mp3/m4a/wav/flac/opus) [mp3]: ").strip() or "mp3"
        print(f"Extracted audio: {extract_audio_from_file(file_path, audio_format=fmt)}")  # type: ignore[arg-type]
        return 0

    if choice == "6":
        file_path = Path(input("Path to local video file: ").strip().strip('"'))
        strip_audio = input("Remove audio track? (y/n) [y]: ").strip().lower() != "n"
        print(f"Extracted video: {extract_video_from_file(file_path, strip_audio=strip_audio)}")
        return 0

    print("Invalid option.")
    return 1


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command is None:
        return _prompt_interactive()

    if args.command == "gui":
        from gui import launch_gui

        return launch_gui()

    if args.command == "platforms":
        sites = list_supported_sites(args.query)
        total = get_supported_platform_count()
        print(f"Total supported extractors: {total} | Matching: {len(sites)}")
        for name in sites[:60]:
            print(f"  - {name}")
        if len(sites) > 60:
            print(f"  ... and {len(sites) - 60} more (use --filter <keyword> to search)")
        return 0

    if args.command == "info":
        info = fetch_media_info(
            args.url,
            cookies_file=args.cookies,
            cookies_from_browser=args.cookies_from_browser,
            proxy=args.proxy,
            impersonate=args.impersonate,
        )
        print(f"Title:       {info.title}")
        print(f"Platform:    {info.platform}")
        print(f"Uploader:    {info.uploader}")
        print(f"Duration:    {info.duration_text}")
        print(f"Playlist:    {info.is_playlist} ({info.entry_count} item(s))")
        print(f"Resolutions: {', '.join(info.available_resolutions) or 'N/A'}")
        print("\nFormats:")
        for fmt in info.formats[:25]:
            print(f"  {fmt.display_label()}")
        return 0

    if args.command == "search":
        hits = search_youtube(args.query, limit=args.limit, proxy=args.proxy)
        for idx, hit in enumerate(hits, 1):
            print(f"{idx}. [{hit.duration_text}] {hit.title} ({hit.channel}) -> {hit.url}")
        if args.download_first and hits:
            print("\nDownloading #1 match...")
            res = download_media(hits[0].url, **_download_kwargs_from_args(args))
            _print_download_result(res)
        return 0

    if args.command == "batch":
        urls = list(args.urls)
        if args.url_file:
            lines = Path(args.url_file).read_text(encoding="utf-8").splitlines()
            urls.extend(line.strip() for line in lines if line.strip() and not line.strip().startswith("#"))
        if not urls:
            print("No URLs provided.")
            return 1
        results = download_batch(urls, max_workers=args.workers, **_download_kwargs_from_args(args))
        failed = 0
        for item in results:
            if item.success and item.result:
                print(f"[OK] {item.url}")
                _print_download_result(item.result)
            else:
                failed += 1
                print(f"[FAIL] {item.url}: {item.error}")
        return 1 if failed == len(results) else 0

    if args.command == "download":
        res = download_media(args.url, **_download_kwargs_from_args(args))
        _print_download_result(res)
        return 0

    if args.command == "extract-audio":
        out = extract_audio_from_file(
            args.file,
            output_path=args.output,
            audio_format=args.audio_format,
            bitrate=args.bitrate,
            normalize_audio=args.normalize,
        )
        print(f"Audio saved to: {out}")
        return 0

    if args.command == "convert":
        out = convert_media_file(
            args.file,
            output_format=args.output_format,
            output_path=args.output,
            crf=args.crf,
            max_height=args.max_height,
        )
        print(f"Converted video saved to: {out}")
        return 0

    if args.command == "merge":
        out = merge_video_audio(args.video, args.audio, output_path=args.output)
        print(f"Merged video saved to: {out}")
        return 0

    if args.command == "extract-video":
        out = extract_video_from_file(
            args.file,
            output_path=args.output,
            strip_audio=not args.keep_audio,
            start_time=args.start,
            duration=args.duration,
        )
        print(f"Video saved to: {out}")
        return 0

    if args.command == "split":
        video_out, audio_out = split_audio_video(
            args.file,
            output_dir=args.output_dir,
            audio_format=args.audio_format,
            bitrate=args.bitrate,
        )
        print(f"Video-only saved to: {video_out}")
        print(f"Audio saved to:      {audio_out}")
        return 0

    if args.command == "thumbnail":
        out = extract_thumbnail_from_file(args.file, output_path=args.output, timestamp=args.at)
        print(f"Thumbnail saved to: {out}")
        return 0

    parser.print_help()
    return 1


if __name__ == "__main__":
    sys.exit(main())
