# Media Studio — Multi-Platform Video Downloader & Extractor

Download videos, Reels, clips, playlists, subtitles, and audio from **YouTube, Instagram, Facebook (`fb.watch`), TikTok, X/Twitter, Reddit, Vimeo, Twitch, SoundCloud, Pinterest, Threads**, and **1,750+ sites** via `yt-dlp` and `ffmpeg` (auto-detected from `PATH` or bundled `imageio-ffmpeg`).

## Setup

```powershell
pip install -r requirements.txt
```

## Desktop GUI (PyQt6)

Launch the custom-chrome dark studio GUI:

```bat
cd /d "d:\Yt Downloader" && python gui.py
```

Highlights:
- **Download URL**: Live platform detection, `Fetch Info` thumbnail & exact format inspector, `Full Video` / `Audio Only` / `Video Only` / `Split Both`, `MP4`/`MKV`/`WEBM`, clip range download, subtitles, SponsorBlock, browser/file cookies, speed limit, `Anti-403` Chrome impersonation, filename templates, and optional clipboard URL auto-paste.
- **Search YouTube**: Search by keyword and download Video, Audio, or Split Both.
- **Batch Queue**: Sequential or parallel downloads from multi-line URL lists or `.txt` files.
- **Local Extractor**: Drag & drop a local video to extract audio (with optional `loudnorm`), mute/trim clips, split audio + video, convert/resize (`mp4`/`mkv`/`webm`), merge separate video + audio tracks, or capture `.jpg` thumbnails.
- **Activity & Exports**: Persistent settings & export history saved in `~/.media_studio/`.

## CLI Examples

```powershell
# Inspect available formats and metadata
python main.py info "https://www.youtube.com/watch?v=dQw4w9WgXcQ"

# List supported platforms (e.g. facebook, tiktok)
python main.py platforms --filter facebook

# Download Facebook / Instagram / YouTube video or clip
python main.py download "https://fb.watch/EXAMPLE/" --quality 1080
python main.py download "https://www.youtube.com/watch?v=VIDEO_ID" --clip-start 00:00:30 --clip-end 00:01:00 --sponsorblock

# Search YouTube and download top hit as MP3
python main.py search "lofi chill beats" --download-first --mode audio --audio-format mp3

# Batch download from urls.txt
python main.py batch --file urls.txt --workers 2 --mode both

# Local FFmpeg operations
python main.py extract-audio "downloads/video.mp4" --format mp3 --normalize
python main.py extract-video "downloads/video.mp4" --start 00:00:05 --duration 00:00:15 --keep-audio
python main.py convert "downloads/video.webm" --to mp4 --max-height 720
python main.py merge "downloads/video_only.mp4" "downloads/audio.mp3"
python main.py split "downloads/video.mp4" --audio-format wav
python main.py thumbnail "downloads/video.mp4" --at 00:00:02
```
