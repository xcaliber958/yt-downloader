# Media Studio — Multi-Platform Video Downloader & Extractor

Download videos, Reels, clips, playlists, subtitles, and audio from **YouTube, Instagram, Facebook, TikTok, X/Twitter, Reddit, Vimeo, Twitch, SoundCloud, Pinterest, Threads, Bilibili, LinkedIn, Snapchat, Rumble, Kick, Streamable, VK**, and **1,750+ sites** via `yt-dlp` and `ffmpeg` (auto-detected from `PATH` or bundled `imageio-ffmpeg`).

## Screenshots

| Download URL & Format Inspector | Search YouTube |
|---|---|
| ![Download URL](screenshots/01_download_url.png) | ![Search YouTube](screenshots/02_search_youtube.png) |

| Batch Queue (Multi-Platform Short Links) | Local File Extractor |
|---|---|
| ![Batch Queue](screenshots/03_batch_queue.png) | ![Local File Extractor](screenshots/04_local_extractor.png) |

## Supported Short Links & URL Formats

| Platform | Standard & Short Links Supported |
|---|---|
| **YouTube** | `youtube.com`, `youtu.be/...`, `yt.be/...`, `y2u.be/...`, `music.youtube.com`, `m.youtube.com`, `/shorts/...`, `/live/...` |
| **Facebook** | `facebook.com`, `fb.watch/...`, `fb.com/...`, `fb.me/...`, `fb.gg/...`, `m.facebook.com`, `l.facebook.com/l.php?u=...`, `/share/v/...`, `/share/r/...` |
| **Instagram** | `instagram.com`, `instagr.am/...`, `ig.me/...`, `l.instagram.com/?u=...`, `/reel/...`, `/p/...`, `/stories/...` |
| **TikTok** | `tiktok.com`, `vm.tiktok.com/...`, `vt.tiktok.com/...`, `m.tiktok.com` |
| **X / Twitter** | `x.com`, `twitter.com`, `t.co/...`, `fxtwitter.com`, `vxtwitter.com`, `fixupx.com` |
| **Reddit** | `reddit.com`, `redd.it/...`, `v.redd.it/...`, `old.reddit.com`, `redd.tube` |
| **SoundCloud** | `soundcloud.com`, `on.soundcloud.com/...`, `snd.sc/...` |
| **Pinterest / Dailymotion / Other** | `pin.it/...`, `dai.ly/...`, `b23.tv/...`, `lnkd.in/...`, `t.snapchat.com/...`, `clips.twitch.tv`, `player.vimeo.com`, `vk.video`, `rumble.com`, `kick.com`, `streamable.com` |

## Setup

```powershell
pip install -r requirements.txt
```

## Desktop GUI (PyQt6)

```bat
python gui.py
```

Highlights:
- **Download URL**: Auto-inspects pasted/dropped URLs, live platform badge & thumbnail preview, exact stream format selector, `Full Video` / `Audio Only` / `Video Only` / `Split Both`, `MP4`/`MKV`/`WEBM`, clip range download, subtitles, SponsorBlock, browser/file cookies, speed limit, `Anti-403` Chrome impersonation, filename templates, and clipboard URL auto-paste.
- **Search YouTube**: Search by keyword and download Video, Audio, or Split Both.
- **Batch Queue**: Sequential or parallel downloads from multi-line URL lists or `.txt` files.
- **Local Extractor**: Drag & drop a local video to extract audio (with optional `loudnorm`), mute/trim clips, split audio + video, convert/resize (`mp4`/`mkv`/`webm`), merge separate video + audio tracks, or capture `.jpg` thumbnails.
- **Activity & Exports**: Persistent settings & export history saved in `~/.media_studio/`.

## CLI Examples

```powershell
# Inspect available formats and metadata
python main.py info "https://youtu.be/dQw4w9WgXcQ"

# List supported platforms (e.g. facebook, tiktok)
python main.py platforms --filter facebook

# Download Facebook / Instagram / TikTok / YouTube short links
python main.py download "https://fb.watch/EXAMPLE/" --quality 1080
python main.py download "https://vm.tiktok.com/EXAMPLE/" --mode both
python main.py download "https://youtu.be/VIDEO_ID" --clip-start 00:00:30 --clip-end 00:01:00 --sponsorblock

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
