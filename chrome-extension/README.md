# Media Studio PRO — Chrome Extension (`v2.3.0`)

A bright, light-glassmorphism Chrome MV3 extension powered locally by `yt-dlp` (`1750+` sites) and bundled FFmpeg through the lightweight companion bridge (`http://127.0.0.1:17420`).

- **Direct ZIP Download:** [`media-studio-pro-chrome-extension.zip`](https://github.com/xcaliber958/yt-downloader/raw/main/media-studio-pro-chrome-extension.zip)
- **GitHub Releases:** [Latest Release (`v2.3.0`)](https://github.com/xcaliber958/yt-downloader/releases/latest)

---

## Screenshots

| Download URL Studio | Exports & Inline Preview Player |
| :---: | :---: |
| ![Download URL Studio](../screenshots/ext_download.png) | ![Exports Inline Preview](../screenshots/ext_exports.png) |

---

## Step-by-Step Guide to Install in Chrome

> **Prerequisites:** Google Chrome / Edge / Brave + **Python 3.10+** installed on Windows.

### Option 1 — Install from Standalone ZIP (No Git Clone Needed)

1. **Download the Extension ZIP**
   - Click [`media-studio-pro-chrome-extension.zip`](https://github.com/xcaliber958/yt-downloader/raw/main/media-studio-pro-chrome-extension.zip) (or download from [**Releases**](https://github.com/xcaliber958/yt-downloader/releases/latest)).
2. **Extract the ZIP**
   - Right-click `media-studio-pro-chrome-extension.zip` → **Extract All...** into a permanent folder (for example `C:\Tools\media-studio-pro-chrome-extension\`).
   - Confirm that `manifest.json` and the `companion\` folder sit inside that folder.
3. **Start the Local Companion Bridge**
   - Open the `companion\` subfolder and double-click **`start_bridge.bat`** (auto-installs missing Python dependencies the first time and starts `http://127.0.0.1:17420`).
   - *(Optional Silent Mode)* Double-click **`start_bridge_hidden.vbs`** to run the bridge invisibly in the background with no console window.
4. **Load Unpacked in Chrome**
   - Open Chrome and go to `chrome://extensions` in the address bar.
   - Toggle **Developer mode** **ON** (top-right corner).
   - Click **Load unpacked** (top-left) and select your extracted folder (the folder containing `manifest.json`).
   - Click the puzzle-piece Extensions icon on Chrome's toolbar and **Pin** **Media Studio PRO**.

### Option 2 — Install from Cloned Repository

1. Install Python dependencies from repo root:
   ```powershell
   pip install -r requirements.txt
   ```
2. Start the companion bridge:
   ```powershell
   chrome-extension\companion\start_bridge.bat
   ```
3. Open `chrome://extensions` → enable **Developer mode** → click **Load unpacked** → select `chrome-extension\`.

---

## Quick Verification Checklist

1. Click the **Media Studio PRO** icon in Chrome (or press **`Alt+Shift+Y`**).
2. Confirm the green status pill in the top bar shows **`Bridge Ready (1752)`**.
3. Open any YouTube, Instagram, Facebook (`fb.watch`), TikTok, X/Twitter, Reddit, or Bluesky tab:
   - Click **Tab** (or open Side Panel with **Side**) → the platform badge and video thumbnail load automatically.
   - Click **1080p MP4**, **MP3 320k**, or **Split Both** to download immediately.
   - Click **Sniff** while playing a video to inspect live captured `.m3u8` / `.mp4` / CDN streams.
4. In the **Exports** tab, click **Preview** to play downloaded video/audio right inside the extension, or **Play** / **Folder** / **Copy**.

---

## Optional Auto-Start Bridge on Windows Boot

To avoid starting the bridge manually after reboots:
1. Right-click `companion\start_bridge_hidden.vbs` → **Create shortcut**.
2. Press `Win + R`, type `shell:startup`, press **Enter**, and move the shortcut inside.

## Troubleshooting

- **Header shows `Bridge Offline`:** Make sure `companion\start_bridge.bat` (or `start_bridge_hidden.vbs`) is running on `http://127.0.0.1:17420`, then click **Retry**.
- **Private / Age-Gated Videos Fail:** Keep **Live Chrome Cookies** checked so the extension exports your active site cookies directly via `chrome.cookies` without hitting Chrome's locked SQLite file.
- **Updating to a New Version:** Replace the extracted files with the new ZIP contents (or `git pull`), then click the **Reload (↻)** button on **Media Studio PRO** inside `chrome://extensions`.
