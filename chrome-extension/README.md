# Media Studio PRO — Chrome Extension (`v2.7.0`)

A bright, light-glassmorphism Chrome MV3 extension that works **100% standalone right inside Chrome** — **install once and use immediately, nothing to run or install on your PC**.

- **Direct ZIP Download:** [`media-studio-pro-chrome-extension.zip`](https://github.com/xcaliber958/yt-downloader/raw/main/media-studio-pro-chrome-extension.zip)
- **GitHub Releases:** [Latest Release (`v2.7.0`)](https://github.com/xcaliber958/yt-downloader/releases/latest)

---

## Screenshots

| Download URL Studio | Exports & Inline Preview Player |
| :---: | :---: |
| ![Download URL Studio](../screenshots/ext_download.png) | ![Exports Inline Preview](../screenshots/ext_exports.png) |

---

## 2-Step Install in Chrome (Zero PC Setup Required)

1. **Download & Unzip**
   - Download [`media-studio-pro-chrome-extension.zip`](https://github.com/xcaliber958/yt-downloader/raw/main/media-studio-pro-chrome-extension.zip) (or clone the repo and use `chrome-extension/`).
   - Right-click the ZIP → **Extract All...** into a folder (for example `C:\Tools\media-studio-pro-chrome-extension\`).
2. **Load Unpacked in Chrome**
   - Open Chrome and go to `chrome://extensions`.
   - Turn ON **Developer mode** (top-right).
   - Click **Load unpacked** → select the folder containing `manifest.json`.
   - Pin **Media Studio PRO** to Chrome's toolbar (or press **`Alt+Shift+Y`**).

**That's it!** The header pill immediately displays **`Chrome Direct`** — no terminal windows, no background scripts, no Python required.

---

## Everything Included Directly in Chrome

- **Smart URL & Live Tab Inspector (`Info` / `Tab` / `Sniff`):** Inspects open pages (`og:*`, `<video>`, `<audio>`, JSON-LD, Network Resource timing, `webRequest` live stream capture) and public metadata right inside Chrome.
- **Built-In HLS `.m3u8` + Direct Media Downloader:** Automatically parses `.m3u8` master/media playlists, downloads chunks in parallel, decrypts `AES-128` streams in WebCrypto, and saves `.mp4` / `.ts` / `.webm` / `.mp3` / `.m4a` / `.wav` cleanly via Chrome Downloads.
- **Native YouTube Search:** Search YouTube directly inside the **Search YT** tab, queue results into **Batch Queue**, or inspect/load in one click.
- **Batch Queue:** Queue multiple links (paste, clean, or **Grab Media Tabs**) and download sequentially or in parallel (`1`–`3` workers).
- **100% Offline Local Media Extractor:** Drop any local video/audio file to extract lossless `.wav` audio (with Trim & Loudnorm), capture `.png` thumbnails, mute/trim/resize video (`convert`), split tracks, or merge video + external audio using Chrome's native Web Audio, `<canvas>`, and `MediaRecorder` APIs.
- **Exports & Chrome Downloads Controls:** Preview generated media inline inside the extension, reveal files directly in Downloads (`Folder`), open saved downloads (`Play`), or open the Chrome Downloads folder (`Open Folder`).

---

## Troubleshooting

- **Page shows `Play video briefly and click Sniff`:** Some modern video players load their `.m3u8` or `.mp4` CDN URL dynamically via JS only after playback starts. Press Play for 1–2 seconds on the tab, then click **Sniff** -> **DL**.
- **Updating to a New Version:** Replace the extracted files with the new ZIP contents (or `git pull`), then click **Reload (↻)** on **Media Studio PRO** inside `chrome://extensions`.
