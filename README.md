# Media Studio — Single-File PyQt6 Media Downloader & Extractor

All-in-one desktop GUI (`gui.py`) to download videos, Reels, clips, playlists, subtitles, and audio from **YouTube, Instagram, Facebook, TikTok, X/Twitter, Reddit, Vimeo, Twitch, SoundCloud, Pinterest, Threads, Bilibili, LinkedIn, Snapchat, Rumble, Kick, Streamable, VK**, and **1,750+ sites** via `yt-dlp` and `ffmpeg` (auto-detected from `PATH` or bundled `imageio-ffmpeg`).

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

## Setup & Launch

```powershell
pip install -r requirements.txt
python gui.py
```

## Chrome Extension (MV3)

A full Chrome addon version lives in `chrome-extension/` with a clean, bright light studio UI backed by a lightweight local FastAPI bridge (`chrome-extension/companion/bridge.py`) that connects Chrome directly to `gui.py` (`yt-dlp` + bundled FFmpeg).

- **Full Install Guide & Screenshots:** [`chrome-extension/README.md`](chrome-extension/README.md)
- **Download Extension ZIP Directly:** [`media-studio-pro-chrome-extension.zip`](https://github.com/xcaliber958/yt-downloader/raw/main/media-studio-pro-chrome-extension.zip) (or from [Releases](https://github.com/xcaliber958/yt-downloader/releases/latest))

| Extension — Download Studio | Extension — Exports & Inline Preview |
| :---: | :---: |
| ![Extension Download Studio](screenshots/ext_download.png) | ![Extension Exports Preview](screenshots/ext_exports.png) |

1. Download & unzip [`media-studio-pro-chrome-extension.zip`](https://github.com/xcaliber958/yt-downloader/raw/main/media-studio-pro-chrome-extension.zip) (or use `chrome-extension/` from a clone).
2. Open `chrome://extensions` in Chrome, enable **Developer mode**, click **Load unpacked**, and select the extracted folder (`chrome-extension/`).
   - Works out of the box in **Browser Mode** (live **Sniff** + direct `chrome.downloads` with zero background server).
   - For YouTube 4K, Playlists & FFmpeg without leaving a server running 24/7, run **`companion\setup_auto_launch.bat`** **once** so Chrome wakes the bridge automatically only on demand and exits when idle (`--idle-exit 300`).
3. Extra browser powers included in the extension:
   - **Live Chrome Cookie Sync**: Streams decrypted cookies for the active site via `chrome.cookies` so login-protected or age-gated media downloads work without touching Chrome's locked SQLite DB.
   - **Live Network & DOM Stream Sniffer**: Captures `.m3u8` (HLS), `.mpd` (DASH), `.mp4`, `.webm`, and audio streams via `webRequest` plus all iframe `<video>` / `<audio>` / `og:video` elements.
   - **Side Panel + Pop-Out Studio + `Alt+Shift+Y`**: Dock Media Studio PRO persistently in Chrome's Side Panel, open a dedicated resizable studio window, or summon it anywhere with `Alt+Shift+Y`.
   - **Concurrent Jobs, Playlists & Inline Preview**: Queue multiple simultaneous downloads/extractions, pick individual items from playlists into Batch Queue, and preview exported MP3/MP4 files right inside the extension.
   - **1-Click Presets & Background Tracking**: Instant **1080p MP4**, **Best Video**, **MP3 320k**, and **Split Both** launch chips, plus live toolbar badge `%` progress and auto-reconnect if you close & reopen the popup mid-download.
   - **Right-Click Context Menus & Batch Queue**: Quick-download any page/link as MP4, MP3, or Split Both, or **Queue URL in Batch**, import open media tabs (`Grab Media Tabs`), and extract URLs from messy text (`Clean Links`).
   - **Native Disk Pickers & Drag-and-Drop**: Browse output folders and local disk files natively without HTTP upload overhead, or drag & drop files straight onto the Extractor.

## Features

- **Single-File Architecture**: Everything lives in `gui.py` (engine, persistence, and PyQt6 UI) — ready to package into a standalone `.exe` with PyInstaller (`pyinstaller --onefile --windowed --icon=assets/app_icon.ico gui.py`).
- **Download URL**: Auto-inspects pasted/dropped URLs, live platform badge & thumbnail preview, exact stream format selector, `Full Video` / `Audio Only` / `Video Only` / `Split Both`, `MP4`/`MKV`/`WEBM`, clip range download, subtitles, SponsorBlock, browser/file cookies, speed limit, `Anti-403` Chrome impersonation, filename templates, and clipboard URL auto-paste.
- **Search YouTube**: Search by keyword, double-click to inspect, or download Video, Audio, or Split Both directly.
- **Batch Queue**: Sequential or parallel downloads from multi-line URL lists or `.txt` files.
- **Local Extractor**: Drag & drop a local video (or web URL) onto the window to extract audio (with optional `loudnorm`), mute/trim clips, split audio + video, convert/resize (`mp4`/`mkv`/`webm`), merge separate video + audio tracks, or capture `.jpg` thumbnails.
- **Activity & Exports**: Persistent settings & export history saved in `~/.media_studio/`, with 1-click **Open Folder**, **Play / Open File**, and **Copy Path**.
- **Shortcuts**: `Ctrl+1`–`Ctrl+5` to switch pages, `Ctrl+Enter` to start the active operation.
