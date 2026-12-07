const BRIDGE_URL = "http://127.0.0.1:17420";

const PLATFORM_BADGE_STYLES = {
  youtube: ["YouTube", "#fee2e2", "#b91c1c"],
  instagram: ["Instagram", "#fce7f3", "#be185d"],
  facebook: ["Facebook", "#dbeafe", "#1d4ed8"],
  tiktok: ["TikTok", "#ccfbf1", "#0f766e"],
  twitter: ["X / Twitter", "#f1f5f9", "#334155"],
  reddit: ["Reddit", "#ffedd5", "#c2410c"],
  vimeo: ["Vimeo", "#e0f2fe", "#0369a1"],
  twitch: ["Twitch", "#f3e8ff", "#7e22ce"],
  dailymotion: ["Dailymotion", "#e0e7ff", "#3730a3"],
  soundcloud: ["SoundCloud", "#ffedd5", "#ea580c"],
  pinterest: ["Pinterest", "#ffe4e6", "#be123c"],
  threads: ["Threads", "#f4f4f5", "#3f3f46"],
  bilibili: ["Bilibili", "#e0f2fe", "#0284c7"],
  linkedin: ["LinkedIn", "#dbeafe", "#1e40af"],
  snapchat: ["Snapchat", "#fef9c3", "#a16207"],
  rumble: ["Rumble", "#dcfce7", "#15803d"],
  kick: ["Kick", "#dcfce7", "#16a34a"],
  streamable: ["Streamable", "#dbeafe", "#2563eb"],
  vk: ["VK Video", "#e0e7ff", "#3730a3"],
  bluesky: ["Bluesky", "#e0f2fe", "#0284c7"],
  other: ["Supported URL", "#e0f2fe", "#0369a1"]
};

const PLATFORM_HOSTS = [
  ["youtube", ["youtube.com", "youtu.be", "youtube-nocookie.com", "music.youtube.com", "m.youtube.com", "yt.be", "y2u.be"]],
  ["instagram", ["instagram.com", "instagr.am", "ig.me"]],
  ["facebook", ["facebook.com", "fb.watch", "fb.com", "fb.me", "fb.gg", "m.facebook.com", "web.facebook.com"]],
  ["tiktok", ["tiktok.com", "vm.tiktok.com", "vt.tiktok.com", "m.tiktok.com"]],
  ["twitter", ["twitter.com", "x.com", "t.co", "fxtwitter.com", "vxtwitter.com", "fixupx.com"]],
  ["reddit", ["reddit.com", "redd.it", "v.redd.it", "old.reddit.com", "redd.tube"]],
  ["vimeo", ["vimeo.com", "player.vimeo.com", "vimeopro.com"]],
  ["twitch", ["twitch.tv", "clips.twitch.tv", "m.twitch.tv"]],
  ["dailymotion", ["dailymotion.com", "dai.ly"]],
  ["soundcloud", ["soundcloud.com", "on.soundcloud.com", "snd.sc", "m.soundcloud.com"]],
  ["pinterest", ["pinterest.com", "pin.it", "pinterest.co.uk", "pinterest.ca"]],
  ["threads", ["threads.net", "threads.com"]],
  ["bilibili", ["bilibili.com", "b23.tv", "bili.im"]],
  ["linkedin", ["linkedin.com", "lnkd.in"]],
  ["snapchat", ["snapchat.com", "t.snapchat.com", "share.snapchat.com", "story.snapchat.com"]],
  ["rumble", ["rumble.com"]],
  ["kick", ["kick.com"]],
  ["streamable", ["streamable.com"]],
  ["vk", ["vk.com", "vk.video", "vkvideo.ru"]],
  ["bluesky", ["bsky.app"]]
];

let selectedMode = "video";
let selectedLocalAction = "audio";
let activeJobId = null;
const activePollers = new Map();
let autoInfoTimer = null;
let sitesFilterTimer = null;
let bridgeWatchTimer = null;
let lastInspectedUrl = "";
let lastOutputDir = "";
let searchResults = [];
let playlistEntries = [];
let selectedSearchIdx = -1;
let cachedHistory = [];
let bridgeOnline = false;
let currentPageIdx = 0;

const $ = (id) => document.getElementById(id);

function unwrapRedirectUrl(rawUrl) {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
    const host = parsed.hostname.toLowerCase();
    if (host === "l.facebook.com" || host === "lm.facebook.com" || host === "l.instagram.com") {
      const target = parsed.searchParams.get("u");
      if (target) return unwrapRedirectUrl(decodeURIComponent(target));
    }
  } catch {}
  return trimmed;
}

function detectPlatform(rawUrl) {
  try {
    const clean = unwrapRedirectUrl(rawUrl);
    const u = clean.includes("://") ? clean : `https://${clean}`;
    const host = new URL(u).hostname.toLowerCase();
    for (const [platform, domains] of PLATFORM_HOSTS) {
      if (domains.some((d) => host === d || host.endsWith(`.${d}`))) return platform;
    }
  } catch {}
  return "other";
}

function updateBadge(url) {
  const badge = $("platform-badge");
  const cleaned = (url || "").trim();
  if (!cleaned) {
    badge.textContent = "Waiting";
    badge.style.background = "#f1f5f9";
    badge.style.color = "#64748b";
    return;
  }
  const [label, bg, fg] = PLATFORM_BADGE_STYLES[detectPlatform(cleaned)] || PLATFORM_BADGE_STYLES.other;
  badge.textContent = label;
  badge.style.background = bg;
  badge.style.color = fg;
}

function moveNavIndicator(btn) {
  const pill = $("nav-indicator");
  if (!pill || !btn) return;
  pill.style.width = `${btn.offsetWidth}px`;
  pill.style.transform = `translateX(${btn.offsetLeft}px)`;
}

function setStatus(pct, msg) {
  const parts = String(msg || "Ready").split(" • ");
  $("status-text").textContent = parts[0] || "Ready";
  const telemetry = $("speed-eta-pill");
  if (parts.length > 1) {
    telemetry.textContent = parts.slice(1).join(" • ");
    telemetry.classList.remove("hidden");
  } else {
    telemetry.textContent = "";
    telemetry.classList.add("hidden");
  }

  const track = $("progress-track");
  track.classList.toggle("indeterminate", pct < 0);
  track.classList.toggle("active", pct > 0 && pct < 100);
  $("percent-pill").textContent = pct < 0 ? "..." : `${pct}%`;
  $("progress-fill").style.width = pct < 0 ? "40%" : `${pct}%`;
}

function appendLog(line) {
  const box = $("log-box");
  box.textContent += (box.textContent ? "\n" : "") + line;
  box.scrollTop = box.scrollHeight;
}

function showToast(text, actionLabel, onAction) {
  const toast = $("toast");
  $("toast-text").textContent = text;
  const btn = $("toast-action");
  if (actionLabel && onAction) {
    btn.textContent = actionLabel;
    btn.classList.remove("hidden");
    btn.onclick = () => {
      toast.classList.add("hidden");
      onAction();
    };
  } else {
    btn.classList.add("hidden");
  }
  toast.classList.remove("hidden");
  setTimeout(() => toast.classList.add("hidden"), 4500);
}

function switchPage(name) {
  const btn = document.querySelector(`.nav-btn[data-page="${name}"]`);
  const nextIdx = btn ? parseInt(btn.dataset.idx || "0", 10) : 0;
  const movingLeft = nextIdx < currentPageIdx;
  currentPageIdx = nextIdx;

  document.querySelectorAll(".page").forEach((p) => {
    p.classList.remove("active", "slide-left");
  });
  const target = $(`page-${name}`);
  if (movingLeft) target.classList.add("slide-left");
  target.classList.add("active");

  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.page === name);
  });
  moveNavIndicator(btn);
}

function updateBatchCount() {
  const urls = ($("inp-batch-urls").value || "")
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith("#"));
  $("batch-count-pill").textContent = `${urls.length} URL${urls.length === 1 ? "" : "s"}`;
}

async function persistBatchQueue() {
  updateBatchCount();
  await chrome.storage.local.set({ ms_batch_urls: $("inp-batch-urls").value });
}

const SESSION_BLOBS = new Map();
let mergeAudioFile = null;
let standaloneCancelFlag = false;
let lastInspectedData = null;

function sendBgMessage(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => {
      if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
      else resolve(resp || { ok: false });
    });
  });
}

function isHlsUrl(rawUrl) {
  if (!rawUrl || !rawUrl.startsWith("http")) return false;
  const lower = rawUrl.toLowerCase().split("#")[0];
  return /\.m3u8($|\?)/.test(lower) || lower.includes("format=m3u8");
}

function isDirectDownloadableUrl(rawUrl) {
  if (!rawUrl || !rawUrl.startsWith("http")) return false;
  const lower = rawUrl.toLowerCase().split("#")[0];
  const pathOnly = lower.split("?")[0];
  if (isHlsUrl(rawUrl) || lower.includes(".mpd")) return false;
  if (/\.(mp4|webm|mov|m4v|mp3|m4a|aac|flac|opus|ogg|wav)$/.test(pathOnly)) return true;
  return lower.includes("cdninstagram.com/") || lower.includes("fbcdn.net/") || lower.includes("video.twimg.com/");
}

function sanitizeLocalFilename(name, fallbackExt = "") {
  let clean = String(name || "media_export")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 110);
  if (!clean) clean = "media_export";
  if (fallbackExt && !/\.[a-z0-9]{2,5}$/i.test(clean)) {
    clean += fallbackExt.startsWith(".") ? fallbackExt : `.${fallbackExt}`;
  }
  return clean;
}

function buildChromeSubpath(subfolder, fileName) {
  const safeFile = sanitizeLocalFilename(fileName);
  const sub = String(subfolder || "").trim();
  if (!sub || sub.includes(":") || sub.startsWith("/") || sub.startsWith("\\")) {
    return safeFile;
  }
  const parts = sub.split(/[\\/]+/).map((p) => p.replace(/[^a-zA-Z0-9 _.-]/g, "").trim()).filter((p) => p && p !== "." && p !== "..");
  return parts.length ? `${parts.join("/")}/${safeFile}` : safeFile;
}

async function saveBlobToChromeDownloads(blob, fileName, meta = {}) {
  const blobUrl = URL.createObjectURL(blob);
  const subfolder = $("inp-output-dir").value.trim();
  const subpath = buildChromeSubpath(subfolder, fileName);
  const dlOpts = { url: blobUrl, saveAs: false, conflictAction: "uniquify" };
  if (subpath) dlOpts.filename = subpath;
  const downloadId = await chrome.downloads.download(dlOpts);
  SESSION_BLOBS.set(subpath, blobUrl);
  const now = new Date().toISOString().slice(0, 16).replace("T", " ");
  await addHistoryEntries(
    [{
      label: meta.label || "Chrome Export",
      path: subpath,
      downloadId,
      url: meta.pageUrl || "",
      title: meta.title || subpath,
      created_at: now
    }],
    meta.jobId || `dl-${downloadId}`
  );
  return { downloadId, path: subpath, blobUrl };
}

async function fetchWithRetry(url, fetchOpts = {}, maxRetries = 3) {
  let lastErr = null;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (standaloneCancelFlag) throw new Error("Cancelled");
    try {
      const r = await fetch(url, fetchOpts);
      if (r.ok || r.status === 206) return r;
      if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) {
        throw new Error(`HTTP ${r.status}`);
      }
      lastErr = new Error(`HTTP ${r.status}`);
    } catch (err) {
      if (err && err.message === "Cancelled") throw err;
      lastErr = err;
    }
    if (attempt < maxRetries - 1) {
      const waitMs = Math.round(220 * (2 ** attempt) + Math.random() * 140);
      await new Promise((res) => setTimeout(res, waitMs));
    }
  }
  throw lastErr || new Error("Fetch failed after retries");
}

function formatTelemetry(bytesLoaded, elapsedMs, doneCount, totalCount) {
  const mb = (bytesLoaded / (1024 * 1024)).toFixed(2);
  const sec = Math.max(0.25, elapsedMs / 1000);
  const mbps = (bytesLoaded / (1024 * 1024)) / sec;
  const speed = mbps >= 1 ? `${mbps.toFixed(1)} MB/s` : `${Math.round((bytesLoaded / 1024) / sec)} KB/s`;
  const remSeg = Math.max(0, totalCount - doneCount);
  const etaSec = doneCount > 0 ? Math.round((sec / doneCount) * remSeg) : 0;
  return `${mb} MB • ${speed}${etaSec > 0 ? ` • ${etaSec}s left` : ""}`;
}

async function downloadHlsInBrowser(m3u8Url, qualityPref = "best", titleHint = "", pageUrl = "", mode = "video") {
  standaloneCancelFlag = false;
  setStatus(-1, "Parsing HLS playlist...");
  appendLog(`HLS fetch: ${m3u8Url}`);

  const resolveUrl = (base, rel) => {
    try { return new URL(rel, base).href; } catch { return rel; }
  };

  let mediaUrl = m3u8Url;
  let playlistText = await (await fetchWithRetry(mediaUrl)).text();

  // Handle Master Playlist -> pick separate audio track when audio-only requested, else best matching video variant
  if (playlistText.includes("#EXT-X-STREAM-INF")) {
    const lines = playlistText.split(/\r?\n/);
    const audioTracks = [];
    const variants = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i].trim();
      if (ln.startsWith("#EXT-X-MEDIA:") && /TYPE=AUDIO/i.test(ln)) {
        const uriM = ln.match(/URI="([^"]+)"/i);
        const langM = ln.match(/LANGUAGE="([^"]+)"/i);
        if (uriM) {
          audioTracks.push({ uri: resolveUrl(mediaUrl, uriM[1]), lang: langM ? langM[1] : "" });
        }
      } else if (ln.startsWith("#EXT-X-STREAM-INF:")) {
        const bwMatch = ln.match(/BANDWIDTH=(\d+)/i);
        const resMatch = ln.match(/RESOLUTION=\d+x(\d+)/i);
        let nextUri = "";
        for (let j = i + 1; j < lines.length; j++) {
          const cand = lines[j].trim();
          if (cand && !cand.startsWith("#")) { nextUri = cand; break; }
        }
        if (nextUri) {
          variants.push({
            bandwidth: bwMatch ? parseInt(bwMatch[1], 10) : 0,
            height: resMatch ? parseInt(resMatch[1], 10) : 0,
            url: resolveUrl(mediaUrl, nextUri)
          });
        }
      }
    }
    if (mode === "audio" && audioTracks.length) {
      mediaUrl = audioTracks[0].uri;
      appendLog(`Selected HLS separate audio track${audioTracks[0].lang ? ` (${audioTracks[0].lang})` : ""}`);
      playlistText = await (await fetchWithRetry(mediaUrl)).text();
    } else if (variants.length) {
      variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
      const targetH = parseInt(qualityPref, 10);
      const picked = (!Number.isNaN(targetH) && variants.find((v) => v.height > 0 && v.height <= targetH)) || variants[0];
      mediaUrl = picked.url;
      appendLog(`Selected HLS variant: ${picked.height ? picked.height + "p" : "Best"}`);
      playlistText = await (await fetchWithRetry(mediaUrl)).text();
    }
  }

  // Parse Media Playlist segments, #EXT-X-BYTERANGE, optional fMP4 init map, and optional AES-128 key
  const lines = playlistText.split(/\r?\n/);
  let initSpec = null;
  let keySpec = null;
  let nextByteRange = null;
  let runningRangeOffset = 0;
  const segments = [];

  const parseByteRange = (val) => {
    const [lenStr, offStr] = val.split("@");
    const len = parseInt(lenStr, 10);
    const offset = offStr !== undefined ? parseInt(offStr, 10) : runningRangeOffset;
    runningRangeOffset = offset + len;
    return { start: offset, end: offset + len - 1 };
  };

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    if (ln.startsWith("#EXT-X-MAP:")) {
      const m = ln.match(/URI="([^"]+)"/i);
      const br = ln.match(/BYTERANGE="([^"]+)"/i);
      if (m) {
        initSpec = { url: resolveUrl(mediaUrl, m[1]), range: br ? parseByteRange(br[1]) : null };
      }
    } else if (ln.startsWith("#EXT-X-BYTERANGE:")) {
      nextByteRange = parseByteRange(ln.slice("#EXT-X-BYTERANGE:".length));
    } else if (ln.startsWith("#EXT-X-KEY:")) {
      const methodM = ln.match(/METHOD=([A-Z0-9-]+)/i);
      const uriM = ln.match(/URI="([^"]+)"/i);
      const ivM = ln.match(/IV=0x([0-9a-fA-F]+)/i);
      if (methodM && methodM[1] === "AES-128" && uriM) {
        keySpec = { uri: resolveUrl(mediaUrl, uriM[1]), ivHex: ivM ? ivM[1] : null };
      }
    } else if (!ln.startsWith("#")) {
      segments.push({ url: resolveUrl(mediaUrl, ln), range: nextByteRange });
      nextByteRange = null;
    }
  }
  if (!segments.length) throw new Error("HLS playlist has no downloadable segments.");

  let cryptoKey = null;
  if (keySpec) {
    const rawKey = await (await fetchWithRetry(keySpec.uri)).arrayBuffer();
    cryptoKey = await crypto.subtle.importKey("raw", rawKey, { name: "AES-CBC" }, false, ["decrypt"]);
  }

  const buffers = new Array(segments.length);
  const initFetchOpts = initSpec && initSpec.range
    ? { headers: { Range: `bytes=${initSpec.range.start}-${initSpec.range.end}` } }
    : {};
  const initBuf = initSpec ? await (await fetchWithRetry(initSpec.url, initFetchOpts)).arrayBuffer() : null;
  let doneCount = 0;
  let totalBytes = initBuf ? initBuf.byteLength : 0;
  let cursor = 0;
  const startedAt = performance.now();
  const workers = Math.min(6, segments.length);

  const workerFn = async () => {
    while (cursor < segments.length) {
      if (standaloneCancelFlag) throw new Error("Cancelled");
      const idx = cursor++;
      const seg = segments[idx];
      const fOpts = seg.range ? { headers: { Range: `bytes=${seg.range.start}-${seg.range.end}` } } : {};
      const res = await fetchWithRetry(seg.url, fOpts, 3);
      let buf = await res.arrayBuffer();
      if (cryptoKey) {
        const iv = new Uint8Array(16);
        if (keySpec.ivHex) {
          const padded = keySpec.ivHex.padStart(32, "0").slice(-32);
          for (let b = 0; b < 16; b++) iv[b] = parseInt(padded.slice(b * 2, b * 2 + 2), 16);
        } else {
          new DataView(iv.buffer).setUint32(12, idx, false);
        }
        buf = await crypto.subtle.decrypt({ name: "AES-CBC", iv }, cryptoKey, buf);
      }
      buffers[idx] = buf;
      totalBytes += buf.byteLength;
      doneCount++;
      const pct = Math.min(96, Math.round((doneCount / segments.length) * 95));
      const tel = formatTelemetry(totalBytes, performance.now() - startedAt, doneCount, segments.length);
      setStatus(pct, `Downloading HLS ${doneCount}/${segments.length} • ${tel}`);
    }
  };

  await Promise.all(Array.from({ length: workers }, workerFn));

  const parts = initBuf ? [initBuf, ...buffers] : buffers;
  const isFmp4 = Boolean(initSpec);
  const mime = isFmp4 ? "video/mp4" : "video/mp2t";
  const ext = isFmp4 ? ".mp4" : ".ts";
  const baseName = sanitizeLocalFilename(titleHint || "hls_stream", ext);
  const blob = new Blob(parts, { type: mime });
  const saved = await saveBlobToChromeDownloads(blob, baseName, {
    label: isFmp4 ? "HLS MP4" : "HLS TS",
    pageUrl: pageUrl || m3u8Url,
    title: titleHint || baseName
  });
  setStatus(100, "Saved via Chrome Downloads");
  appendLog(`Saved HLS (${segments.length} segs, ${(totalBytes / (1024 * 1024)).toFixed(2)} MB): ${saved.path}`);
  return saved;
}

async function checkBridge(allowWake = false) {
  const pill = $("bridge-pill");
  try {
    const res = await sendBgMessage({ type: "getBridgeStatus", allowWake: Boolean(allowWake) });
    if (res && res.ok && res.data) {
      const data = res.data;
      const wasOffline = !bridgeOnline;
      bridgeOnline = true;
      pill.textContent = data.auto_exit_seconds > 0
        ? `Pro Auto (${data.site_count})`
        : `Pro Engine (${data.site_count})`;
      pill.className = "bridge-pill online";
      if (!$("inp-output-dir").value.trim() && data.default_output_dir) {
        $("inp-output-dir").value = data.default_output_dir;
        lastOutputDir = data.default_output_dir;
      }
      if (wasOffline && $("url-input").value.trim() && !lastInspectedUrl) {
        if (detectPlatform($("url-input").value) !== "other") fetchInfo(true);
      }
      return true;
    }
  } catch {}
  bridgeOnline = false;
  pill.textContent = "Chrome Direct";
  pill.className = "bridge-pill online";
  return false;
}

function startBridgeWatcher() {
  if (bridgeWatchTimer) {
    clearInterval(bridgeWatchTimer);
    bridgeWatchTimer = null;
  }
}

async function refreshSniffCount(tabId) {
  if (!tabId) return;
  chrome.runtime.sendMessage({ type: "getNetworkStreams", tabId }, (resp) => {
    const streams = (resp && resp.streams) || [];
    const count = streams.length;
    const btn = $("btn-sniff");
    btn.textContent = count > 0 ? `Sniff (${count})` : "Sniff";
    btn.classList.toggle("has-streams", count > 0);

    const bar = $("auto-streams-bar");
    if (!bar) return;
    if (!count) {
      bar.classList.add("hidden");
      bar.innerHTML = "";
      return;
    }
    bar.innerHTML = "";
    const lbl = document.createElement("span");
    lbl.className = "auto-stream-lbl";
    lbl.textContent = "Live on Tab:";
    bar.appendChild(lbl);
    streams.slice(0, 3).forEach((s) => {
      const chip = document.createElement("button");
      chip.className = "auto-stream-chip";
      chip.textContent = `Save ${String(s.kind || "MEDIA").toUpperCase()}`;
      chip.title = s.url;
      chip.onclick = () => {
        $("url-input").value = s.url;
        updateBadge(s.url);
        startDownload(s.url);
      };
      bar.appendChild(chip);
    });
    bar.classList.remove("hidden");
  });
}

async function getCookiesFor(url) {
  if (!$("chk-chrome-cookies").checked) return "";
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "getCookiesForUrl", url }, (resp) => {
      resolve((resp && resp.cookiesTxt) || "");
    });
  });
}

async function getCookiesForUrls(urls) {
  if (!$("chk-chrome-cookies").checked) return "";
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "getCookiesForUrls", urls }, (resp) => {
      resolve((resp && resp.cookiesTxt) || "");
    });
  });
}

function syncModeControls() {
  const isVideo = selectedMode !== "audio";
  const usesAudio = selectedMode === "audio" || selectedMode === "both";
  $("sel-quality").disabled = !isVideo;
  $("sel-container").disabled = !isVideo;
  $("sel-audio-fmt").disabled = !usesAudio;
  $("sel-audio-bitrate").disabled = !usesAudio;
}

function syncExtraControls() {
  const subsOn = $("chk-subs").checked || $("chk-embed-subs").checked;
  $("inp-sub-langs").disabled = !subsOn;
  $("inp-playlist-items").disabled = !$("chk-playlist").checked;
}

function syncLocalControls() {
  const a = selectedLocalAction;
  const usesAudio = a === "audio" || a === "split";
  const isVideo = a === "video";
  const isThumb = a === "thumbnail";
  const isConvert = a === "convert";
  const isMerge = a === "merge";
  $("sel-local-audio").disabled = !usesAudio;
  $("sel-local-bitrate").disabled = !usesAudio;
  $("chk-loudnorm").disabled = a !== "audio";
  $("inp-local-start").disabled = !(isVideo || a === "audio");
  $("inp-local-duration").disabled = !(isVideo || a === "audio");
  $("chk-keep-audio").disabled = !isVideo;
  $("inp-thumb-ts").disabled = !isThumb;
  $("sel-convert-fmt").disabled = !isConvert;
  $("sel-convert-height").disabled = !isConvert;
  $("inp-merge-audio").disabled = !isMerge;
  $("btn-browse-merge-audio").disabled = !isMerge;
}

async function saveSettings() {
  const ms_settings = {
    mode: selectedMode,
    quality: $("sel-quality").value,
    video_container: $("sel-container").value,
    audio_format: $("sel-audio-fmt").value,
    audio_bitrate: $("sel-audio-bitrate").value,
    output_dir: $("inp-output-dir").value.trim(),
    rate_limit: $("sel-rate-limit").value,
    filename_template: $("sel-template").value,
    download_subtitles: $("chk-subs").checked,
    embed_subtitles: $("chk-embed-subs").checked,
    subtitle_langs: $("inp-sub-langs").value.trim() || "en",
    embed_metadata: $("chk-metadata").checked,
    embed_thumbnail: $("chk-embed-thumb").checked,
    save_thumbnail: $("chk-save-thumb").checked,
    sponsorblock: $("chk-sponsorblock").checked,
    impersonate: $("chk-impersonate").checked,
    allow_playlist: $("chk-playlist").checked,
    skip_archive: $("chk-archive").checked,
    use_chrome_cookies: $("chk-chrome-cookies").checked,
    batch_mode: $("sel-batch-mode").value,
    batch_quality: $("sel-batch-quality").value,
    batch_audio: $("sel-batch-audio").value,
    batch_workers: $("sel-batch-workers").value,
    local_action: selectedLocalAction,
    local_audio: $("sel-local-audio").value,
    local_bitrate: $("sel-local-bitrate").value,
    loudnorm: $("chk-loudnorm").checked
  };
  await chrome.storage.local.set({ ms_settings });
}

async function loadSettingsAndHistory() {
  const data = await chrome.storage.local.get({ ms_settings: {}, ms_history: [], ms_batch_urls: "" });
  const s = data.ms_settings || {};
  if (s.mode) {
    selectedMode = s.mode;
    document.querySelectorAll("#dl-mode-grid .mode-card").forEach((c) => {
      c.classList.toggle("active", c.dataset.mode === selectedMode);
    });
  }
  if (s.quality) $("sel-quality").value = s.quality;
  if (s.video_container) $("sel-container").value = s.video_container;
  if (s.audio_format) $("sel-audio-fmt").value = s.audio_format;
  if (s.audio_bitrate) $("sel-audio-bitrate").value = s.audio_bitrate;
  if (s.output_dir) {
    $("inp-output-dir").value = s.output_dir;
    lastOutputDir = s.output_dir;
  }
  if (s.rate_limit) $("sel-rate-limit").value = s.rate_limit;
  if (s.filename_template) $("sel-template").value = s.filename_template;
  if (s.subtitle_langs) $("inp-sub-langs").value = s.subtitle_langs;
  $("chk-subs").checked = Boolean(s.download_subtitles);
  $("chk-embed-subs").checked = Boolean(s.embed_subtitles);
  $("chk-metadata").checked = s.embed_metadata !== false;
  $("chk-embed-thumb").checked = Boolean(s.embed_thumbnail);
  $("chk-save-thumb").checked = Boolean(s.save_thumbnail);
  $("chk-sponsorblock").checked = Boolean(s.sponsorblock);
  $("chk-impersonate").checked = Boolean(s.impersonate);
  $("chk-playlist").checked = Boolean(s.allow_playlist);
  $("chk-archive").checked = Boolean(s.skip_archive);
  $("chk-chrome-cookies").checked = s.use_chrome_cookies !== false;

  if (s.batch_mode) $("sel-batch-mode").value = s.batch_mode;
  if (s.batch_quality) $("sel-batch-quality").value = s.batch_quality;
  if (s.batch_audio) $("sel-batch-audio").value = s.batch_audio;
  if (s.batch_workers) $("sel-batch-workers").value = s.batch_workers;

  if (s.local_action) {
    selectedLocalAction = s.local_action;
    document.querySelectorAll("#local-op-grid .mode-card").forEach((c) => {
      c.classList.toggle("active", c.dataset.action === selectedLocalAction);
    });
  }
  if (s.local_audio) $("sel-local-audio").value = s.local_audio;
  if (s.local_bitrate) $("sel-local-bitrate").value = s.local_bitrate;
  $("chk-loudnorm").checked = Boolean(s.loudnorm);

  if (data.ms_batch_urls) {
    $("inp-batch-urls").value = data.ms_batch_urls;
  }
  updateBatchCount();

  cachedHistory = data.ms_history || [];
  renderHistory(cachedHistory);
  syncExportsWithDownloads();
  syncModeControls();
  syncExtraControls();
  syncLocalControls();
}

const DOWNLOAD_SIZE_CACHE = new Map();

async function syncExportsWithDownloads() {
  const ids = cachedHistory.map((e) => e.downloadId).filter((id) => id && !DOWNLOAD_SIZE_CACHE.has(id)).slice(0, 30);
  if (!ids.length) return;
  const resp = await sendBgMessage({ type: "lookupDownloads", ids });
  if (resp && resp.ok && resp.map) {
    let changed = false;
    Object.entries(resp.map).forEach(([id, info]) => {
      if (info && (info.state === "complete" || info.fileSize > 0)) {
        DOWNLOAD_SIZE_CACHE.set(Number(id), info);
        changed = true;
      }
    });
    if (changed) renderHistory(cachedHistory, $("inp-history-filter").value);
  }
}

function renderHistory(items, filterText = "") {
  const q = filterText.trim().toLowerCase();
  const visible = q
    ? items.filter((e) => (e.path + " " + (e.title || "") + " " + (e.label || "")).toLowerCase().includes(q))
    : items;

  $("history-count-pill").textContent = String(items.length);
  const box = $("exports-list");
  if (!visible.length) {
    box.innerHTML = "";
    const empty = document.createElement("div");
    empty.className = "empty-hint";
    empty.textContent = items.length ? "No matching exports." : "No exports yet.";
    box.appendChild(empty);
    return;
  }

  box.innerHTML = "";
  visible.forEach((entry) => {
    const row = document.createElement("div");
    row.className = "list-item";

    const fullPath = entry.path || "";
    const fileName = fullPath.split(/[\\/]/).pop() || fullPath;
    const metaInfo = entry.downloadId ? DOWNLOAD_SIZE_CACHE.get(entry.downloadId) : null;
    const sizeLabel = metaInfo && metaInfo.fileSize > 0
      ? (metaInfo.fileSize >= 1048576 ? ` • ${(metaInfo.fileSize / 1048576).toFixed(1)} MB` : ` • ${Math.round(metaInfo.fileSize / 1024)} KB`)
      : "";
    const labelSpan = document.createElement("span");
    labelSpan.className = "sniff-item-url";
    labelSpan.title = fullPath;
    labelSpan.textContent = `[${entry.created_at || ""} • ${entry.label || "File"}${sizeLabel}] ${fileName}`;

    const btns = document.createElement("div");
    btns.className = "row-compact";

    const isAudioPreview = /\.(mp3|m4a|wav|flac|opus|aac|ogg)$/i.test(fileName);
    const isVideoPreview = /\.(mp4|webm|mkv|mov)$/i.test(fileName);
    const isImagePreview = /\.(png|jpg|jpeg|webp)$/i.test(fileName);

    if (isAudioPreview || isVideoPreview || isImagePreview) {
      const prevBtn = document.createElement("button");
      prevBtn.className = "btn mini-act";
      prevBtn.textContent = "Preview";
      prevBtn.onclick = (e) => {
        e.stopPropagation();
        const kind = isAudioPreview ? "audio" : (isImagePreview ? "image" : "video");
        openInlinePreview(fullPath, fileName, kind);
      };
      btns.appendChild(prevBtn);
    }

    const copyBtn = document.createElement("button");
    copyBtn.className = "btn";
    copyBtn.textContent = "Copy";
    copyBtn.onclick = (e) => {
      e.stopPropagation();
      navigator.clipboard.writeText(fullPath);
      showToast("File path copied");
    };

    const playBtn = document.createElement("button");
    playBtn.className = "btn";
    playBtn.textContent = "Play";
    playBtn.onclick = (e) => {
      e.stopPropagation();
      if (bridgeOnline) {
        fetch(`${BRIDGE_URL}/api/open-file`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: fullPath })
        });
      } else if (SESSION_BLOBS.has(fullPath) || isAudioPreview || isVideoPreview || isImagePreview) {
        if (SESSION_BLOBS.has(fullPath)) {
          const kind = isAudioPreview ? "audio" : (isImagePreview ? "image" : "video");
          openInlinePreview(fullPath, fileName, kind);
        } else if (entry.downloadId) {
          sendBgMessage({ type: "openDownload", downloadId: entry.downloadId });
        } else {
          showToast("Click Folder to reveal saved file.");
        }
      } else if (entry.downloadId) {
        sendBgMessage({ type: "openDownload", downloadId: entry.downloadId });
      }
    };

    const folderBtn = document.createElement("button");
    folderBtn.className = "btn";
    folderBtn.textContent = "Folder";
    folderBtn.onclick = (e) => {
      e.stopPropagation();
      if (bridgeOnline) {
        fetch(`${BRIDGE_URL}/api/open-folder`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: fullPath })
        });
      } else if (entry.downloadId) {
        sendBgMessage({ type: "revealDownload", downloadId: entry.downloadId });
      } else {
        sendBgMessage({ type: "openDefaultDownloads" });
      }
    };

    if (entry.url) {
      const reloadBtn = document.createElement("button");
      reloadBtn.className = "btn mini-act";
      reloadBtn.textContent = "↻";
      reloadBtn.title = "Load original URL back in Download tab";
      reloadBtn.onclick = (e) => {
        e.stopPropagation();
        $("url-input").value = entry.url;
        updateBadge(entry.url);
        switchPage("download");
        fetchInfo(true);
      };
      btns.appendChild(reloadBtn);
    }

    btns.appendChild(copyBtn);
    btns.appendChild(playBtn);
    btns.appendChild(folderBtn);
    row.appendChild(labelSpan);
    row.appendChild(btns);
    box.appendChild(row);
  });
}

function closeInlinePreview() {
  const bar = $("export-player-bar");
  const au = $("preview-audio");
  const vid = $("preview-video");
  const img = $("preview-image");
  au.pause();
  vid.pause();
  au.removeAttribute("src");
  vid.removeAttribute("src");
  img.removeAttribute("src");
  au.classList.add("hidden");
  vid.classList.add("hidden");
  img.classList.add("hidden");
  bar.classList.add("hidden");
}

function openInlinePreview(filePath, fileName, mediaKind) {
  const localBlobUrl = SESSION_BLOBS.get(filePath);
  if (!bridgeOnline && !localBlobUrl) {
    return showToast("Use Folder / Play to open saved Chrome downloads.");
  }
  const bar = $("export-player-bar");
  const au = $("preview-audio");
  const vid = $("preview-video");
  const img = $("preview-image");
  au.pause();
  vid.pause();

  const kind = typeof mediaKind === "boolean" ? (mediaKind ? "audio" : "video") : mediaKind;
  const streamUrl = localBlobUrl || `${BRIDGE_URL}/api/stream?path=${encodeURIComponent(filePath)}`;
  $("preview-title").textContent = fileName;
  au.classList.add("hidden");
  vid.classList.add("hidden");
  img.classList.add("hidden");
  if (kind === "audio") {
    au.classList.remove("hidden");
    au.src = streamUrl;
    au.play().catch(() => {});
  } else if (kind === "image") {
    img.classList.remove("hidden");
    img.src = streamUrl;
  } else {
    vid.classList.remove("hidden");
    vid.src = streamUrl;
    vid.play().catch(() => {});
  }
  bar.classList.remove("hidden");
}

function renderPlaylistDrawer(entries) {
  playlistEntries = entries || [];
  const drawer = $("playlist-drawer");
  const list = $("playlist-list");
  if (!playlistEntries.length) {
    drawer.classList.add("hidden");
    list.innerHTML = "";
    return;
  }
  $("playlist-drawer-title").textContent = `Playlist Entries (${playlistEntries.length})`;
  list.innerHTML = "";
  playlistEntries.forEach((item, idx) => {
    const lbl = document.createElement("label");
    lbl.className = "playlist-row";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    cb.dataset.url = item.url;

    const span = document.createElement("span");
    span.className = "sniff-item-url";
    span.textContent = `${idx + 1}. [${item.duration_text || "--:--"}] ${item.title}`;
    span.title = item.url;

    lbl.appendChild(cb);
    lbl.appendChild(span);
    list.appendChild(lbl);
  });
  drawer.classList.remove("hidden");
}

async function addHistoryEntries(entries, jobId = "") {
  const data = await chrome.storage.local.get({ ms_history: [] });
  const existing = data.ms_history || [];
  const seen = new Set(existing.map((e) => `${e.job_id || ""}|${e.path}`));
  const fresh = entries.filter((e) => !seen.has(`${jobId}|${e.path}`)).map((e) => ({ ...e, job_id: jobId }));
  const updated = [...fresh, ...existing].slice(0, 120);
  if (fresh.length) {
    await chrome.storage.local.set({ ms_history: updated });
  }
  cachedHistory = updated;
  renderHistory(cachedHistory, $("inp-history-filter").value);
  setTimeout(syncExportsWithDownloads, 600);
}

async function getActiveTabIdSafe() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve((tabs && tabs[0] && tabs[0].id) || null);
    });
  });
}

function renderInspectedInfo(data) {
  $("info-skeleton").classList.add("hidden");
  $("info-preview").classList.remove("hidden");
  $("info-title").textContent = data.title || "Media";
  const fmtCount = (data.formats || []).length;
  $("info-sub").textContent = `${data.uploader || "Source"} • ${fmtCount} stream${fmtCount === 1 ? "" : "s"}`;

  const chips = $("info-chips");
  chips.innerHTML = "";
  const chipLabels = [];
  if (data.duration_text && data.duration_text !== "Unknown") chipLabels.push(data.duration_text);
  if (data.is_playlist) chipLabels.push(`Playlist (${data.entry_count})`);
  (data.available_resolutions || []).slice(0, 4).forEach((r) => chipLabels.push(r));
  chipLabels.forEach((lbl) => {
    const chip = document.createElement("span");
    chip.className = "res-chip";
    chip.textContent = lbl;
    chips.appendChild(chip);
  });

  if (data.thumbnail_data_url) {
    $("info-thumb").src = data.thumbnail_data_url;
    $("info-thumb").classList.remove("hidden");
  } else {
    $("info-thumb").classList.add("hidden");
  }

  const sel = $("sel-format-id");
  sel.innerHTML = '<option value="">Auto (Recommended)</option>';
  (data.formats || []).forEach((f) => {
    const opt = document.createElement("option");
    opt.value = f.id;
    opt.textContent = f.label;
    sel.appendChild(opt);
  });
  renderPlaylistDrawer(data.is_playlist ? (data.playlist_entries || []) : []);
}

async function fetchInfo(silent = false) {
  const url = $("url-input").value.trim();
  if (!url) {
    if (!silent) showToast("Enter a URL first.");
    return;
  }
  lastInspectedUrl = url;
  $("info-preview").classList.add("hidden");
  $("info-skeleton").classList.remove("hidden");
  setStatus(-1, "Inspecting URL...");
  try {
    let data;
    if (bridgeOnline) {
      const cookies_txt = await getCookiesFor(url);
      const resp = await fetch(`${BRIDGE_URL}/api/info`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, cookies_txt })
      });
      data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || "Info failed");
    } else {
      const tabId = await getActiveTabIdSafe();
      data = await sendBgMessage({ type: "browserInspectUrl", url, tabId });
      if (!data || !data.ok) throw new Error((data && data.error) || "Could not inspect page");
    }
    lastInspectedData = data;
    renderInspectedInfo(data);
    setStatus(0, "Info loaded");
    appendLog(`Inspected: ${data.title} (${(data.formats || []).length} streams)`);
  } catch (err) {
    $("info-skeleton").classList.add("hidden");
    renderPlaylistDrawer([]);
    setStatus(0, "Ready");
    if (!silent) showToast(`Info failed: ${err.message}`);
  }
}

function updateActiveJobsUI() {
  const n = activePollers.size;
  const pill = $("active-jobs-pill");
  $("btn-cancel").classList.toggle("hidden", n === 0);
  pill.classList.toggle("hidden", n === 0);
  if (n > 0) {
    pill.textContent = `${n} active`;
  }
}

function setBusy(busy) {
  if (!busy) {
    updateActiveJobsUI();
  }
}

function pollJob(jobId) {
  if (activePollers.has(jobId)) return;
  activeJobId = jobId;
  chrome.storage.local.set({ ms_active_job_id: jobId });
  chrome.runtime.sendMessage({ type: "monitorJob", jobId });

  const state = { timer: null, lastLogCount: 0 };
  activePollers.set(jobId, state);
  updateActiveJobsUI();

  const cleanupPoller = () => {
    if (state.timer) clearInterval(state.timer);
    activePollers.delete(jobId);
    if (activeJobId === jobId) {
      const remaining = Array.from(activePollers.keys());
      activeJobId = remaining.length ? remaining[remaining.length - 1] : null;
    }
    if (!activePollers.size) {
      chrome.storage.local.remove("ms_active_job_id");
    }
    updateActiveJobsUI();
  };

  const tick = async () => {
    try {
      const r = await fetch(`${BRIDGE_URL}/api/jobs/${jobId}`);
      if (!r.ok) {
        cleanupPoller();
        return;
      }
      const job = await r.json();
      if (jobId === activeJobId) {
        setStatus(job.percent || 0, job.message || "Working...");
      }

      const logs = job.logs || [];
      while (state.lastLogCount < logs.length) {
        appendLog(logs[state.lastLogCount++]);
      }

      if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
        cleanupPoller();

        if (job.status === "done") {
          lastOutputDir = job.output_dir || lastOutputDir;
          const now = new Date().toISOString().slice(0, 16).replace("T", " ");
          const entries = (job.files || []).map((f) => ({
            label: f.label,
            path: f.path,
            url: job.url || "",
            title: job.title || "",
            created_at: now
          }));
          if (entries.length) await addHistoryEntries(entries, jobId);
          showToast(`Saved: ${(job.title || "Media").slice(0, 36)}`, "Open Folder", () => openFolder(lastOutputDir));
        } else if (job.status === "error") {
          showToast(`Error: ${(job.error || "Failed").slice(0, 60)}`);
        } else {
          showToast("Cancelled");
        }
      }
    } catch {
      cleanupPoller();
    }
  };

  tick();
  state.timer = setInterval(tick, 500);
}

async function reconnectActiveJob() {
  if (!bridgeOnline) return;
  try {
    const r = await fetch(`${BRIDGE_URL}/api/jobs`);
    if (!r.ok) return;
    const data = await r.json();
    const activeList = (data.jobs || []).filter((j) => j.status === "running" || j.status === "queued");
    activeList.forEach((j) => {
      setStatus(j.percent || 0, j.message || "Resuming...");
      pollJob(j.job_id);
    });
  } catch {}
}

async function openFolder(path) {
  if (!bridgeOnline) {
    await sendBgMessage({ type: "openDefaultDownloads" });
    return;
  }
  await fetch(`${BRIDGE_URL}/api/open-folder`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: path || lastOutputDir })
  }).catch(() => {});
}

async function standaloneDownloadSingle(rawUrl, mode, overrides = {}) {
  const quality = overrides.quality || $("sel-quality").value;
  const subfolder = $("inp-output-dir").value.trim();
  const selectedFmtUrl = (overrides.format_id === undefined ? $("sel-format-id").value : overrides.format_id) || "";
  let targetStreamUrl = selectedFmtUrl.startsWith("http") ? selectedFmtUrl : rawUrl;
  let titleHint = (lastInspectedUrl === rawUrl && lastInspectedData && lastInspectedData.title) || "";

  if (isDirectDownloadableUrl(targetStreamUrl)) {
    setStatus(45, "Saving via Chrome Downloads...");
    const resp = await sendBgMessage({
      type: "browserDirectDownload",
      url: targetStreamUrl,
      options: { subfolder, title: titleHint || undefined, pageUrl: rawUrl, label: mode === "audio" ? "Chrome Audio" : "Chrome MP4" }
    });
    if (!resp || !resp.ok) throw new Error((resp && resp.error) || "Download blocked");
    setStatus(100, "Saved via Chrome Downloads");
    return resp.name;
  }

  if (isHlsUrl(targetStreamUrl)) {
    const saved = await downloadHlsInBrowser(targetStreamUrl, quality, titleHint || "hls_video", rawUrl, mode);
    return saved.path;
  }

  setStatus(-1, "Finding downloadable stream...");
  const tabId = await getActiveTabIdSafe();
  const inspected = await sendBgMessage({ type: "browserInspectUrl", url: rawUrl, tabId });
  if (inspected && inspected.ok) {
    lastInspectedData = inspected;
    titleHint = inspected.title || titleHint;
    if (rawUrl === $("url-input").value.trim()) renderInspectedInfo(inspected);
    const streams = inspected.streams || [];
    const pick = mode === "audio"
      ? (streams.find((s) => s.kind === "AUDIO") || streams.find((s) => isDirectDownloadableUrl(s.url)) || streams.find((s) => isHlsUrl(s.url)))
      : (streams.find((s) => isDirectDownloadableUrl(s.url) && s.kind !== "AUDIO") || streams.find((s) => isDirectDownloadableUrl(s.url)) || streams.find((s) => isHlsUrl(s.url)));

    if (pick && pick.url) {
      if (isHlsUrl(pick.url)) {
        const saved = await downloadHlsInBrowser(pick.url, quality, titleHint || "stream", rawUrl, mode);
        return saved.path;
      }
      const resp = await sendBgMessage({
        type: "browserDirectDownload",
        url: pick.url,
        options: { filename: titleHint || undefined, subfolder, pageUrl: rawUrl, title: titleHint || pick.label, label: pick.kind || "Chrome DL" }
      });
      if (!resp || !resp.ok) throw new Error((resp && resp.error) || "Download failed");
      setStatus(100, "Saved via Chrome Downloads");
      return resp.name;
    }
  }
  throw new Error("Play video briefly and click Sniff to grab its live stream.");
}

async function startDownload(overrideUrl, overrideMode, overrides = {}) {
  const url = (overrideUrl || $("url-input").value).trim();
  if (!url) {
    showToast("Please enter a URL.");
    return;
  }
  await saveSettings();
  if (!bridgeOnline) {
    try {
      const savedName = await standaloneDownloadSingle(url, overrideMode || selectedMode, overrides);
      showToast(`Saved: ${String(savedName || "Media").slice(0, 34)}`, "Open Folder", () => openFolder(""));
    } catch (err) {
      setStatus(0, "Ready");
      showToast(err.message);
      appendLog(`Download note: ${err.message}`);
    }
    return;
  }
  setBusy(true);
  setStatus(0, "Starting download...");
  const cookies_txt = await getCookiesFor(url);

  const payload = {
    url,
    mode: overrideMode || selectedMode,
    quality: overrides.quality || $("sel-quality").value,
    format_id: overrides.format_id !== undefined ? overrides.format_id : ($("sel-format-id").value || null),
    video_container: overrides.video_container || $("sel-container").value,
    audio_format: overrides.audio_format || $("sel-audio-fmt").value,
    audio_bitrate: overrides.audio_bitrate || $("sel-audio-bitrate").value,
    output_dir: $("inp-output-dir").value.trim(),
    cookies_txt,
    allow_playlist: $("chk-playlist").checked,
    playlist_items: $("inp-playlist-items").value.trim() || null,
    clip_start: $("inp-clip-start").value.trim() || null,
    clip_end: $("inp-clip-end").value.trim() || null,
    download_subtitles: $("chk-subs").checked,
    subtitle_langs: $("inp-sub-langs").value.trim() || "en",
    embed_subtitles: $("chk-embed-subs").checked,
    embed_thumbnail: $("chk-embed-thumb").checked,
    embed_metadata: $("chk-metadata").checked,
    download_thumbnail: $("chk-save-thumb").checked,
    skip_archive: $("chk-archive").checked,
    rate_limit: $("sel-rate-limit").value,
    impersonate: $("chk-impersonate").checked ? "chrome" : null,
    filename_template: $("sel-template").value,
    sponsorblock_remove: $("chk-sponsorblock").checked
  };

  try {
    const resp = await fetch(`${BRIDGE_URL}/api/download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "Download failed");
    pollJob(data.job_id);
  } catch (err) {
    setBusy(false);
    showToast(err.message);
  }
}

async function runSearch() {
  const query = $("inp-search").value.trim();
  if (!query) return showToast("Type a search term first.");
  setStatus(-1, `Searching '${query}'...`);
  try {
    const limit = parseInt($("sel-search-limit").value, 10) || 10;
    if (bridgeOnline) {
      const resp = await fetch(`${BRIDGE_URL}/api/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, limit })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || "Search failed");
      searchResults = data.results || [];
    } else {
      const resp = await sendBgMessage({ type: "browserSearchYouTube", query, limit });
      if (!resp || !resp.ok) throw new Error((resp && resp.error) || "YouTube search failed");
      searchResults = resp.results || [];
    }
    selectedSearchIdx = -1;
    const box = $("search-results");
    box.innerHTML = "";
    if (!searchResults.length) {
      const empty = document.createElement("div");
      empty.className = "empty-hint";
      empty.textContent = "No results found.";
      box.appendChild(empty);
    } else {
      searchResults.forEach((hit, idx) => {
        const div = document.createElement("div");
        div.className = "list-item";

        const txt = document.createElement("span");
        txt.className = "sniff-item-url";
        txt.title = `${hit.title} — ${hit.channel}`;
        txt.textContent = `[${hit.duration_text}] ${hit.title} — ${hit.channel}`;

        const acts = document.createElement("div");
        acts.className = "row-hover-actions";

        const mp4Btn = document.createElement("button");
        mp4Btn.className = "btn mini-act";
        mp4Btn.textContent = "MP4";
        mp4Btn.onclick = (e) => {
          e.stopPropagation();
          startDownload(hit.url, "video");
        };

        const mp3Btn = document.createElement("button");
        mp3Btn.className = "btn mini-act";
        mp3Btn.textContent = "MP3";
        mp3Btn.onclick = (e) => {
          e.stopPropagation();
          startDownload(hit.url, "audio");
        };

        const qBtn = document.createElement("button");
        qBtn.className = "btn mini-act";
        qBtn.textContent = "+Q";
        qBtn.title = "Add to Batch Queue";
        qBtn.onclick = async (e) => {
          e.stopPropagation();
          const lines = ($("inp-batch-urls").value || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
          if (!lines.includes(hit.url)) lines.push(hit.url);
          $("inp-batch-urls").value = lines.join("\n");
          await persistBatchQueue();
          showToast(`Queued (${lines.length} URLs)`);
        };

        acts.appendChild(mp4Btn);
        acts.appendChild(mp3Btn);
        acts.appendChild(qBtn);
        div.appendChild(txt);
        div.appendChild(acts);

        div.onclick = () => {
          selectedSearchIdx = idx;
          box.querySelectorAll(".list-item").forEach((el, i) => el.classList.toggle("selected", i === idx));
        };
        div.ondblclick = () => {
          $("url-input").value = hit.url;
          updateBadge(hit.url);
          switchPage("download");
          fetchInfo(true);
        };
        box.appendChild(div);
      });
    }
    setStatus(0, `Found ${searchResults.length} results`);
  } catch (err) {
    setStatus(0, "Search failed");
    showToast(err.message);
  }
}

async function startBatch() {
  await saveSettings();
  await persistBatchQueue();
  const urls = $("inp-batch-urls").value
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith("#"));
  if (!urls.length) return showToast("Paste at least one URL.");

  if (!bridgeOnline) {
    standaloneCancelFlag = false;
    const mode = $("sel-batch-mode").value;
    const quality = $("sel-batch-quality").value;
    const workers = Math.max(1, Math.min(3, parseInt($("sel-batch-workers").value, 10) || 1));
    let done = 0;
    let okCount = 0;
    let cursor = 0;

    setStatus(0, `Batch 0/${urls.length}...`);
    const workerFn = async () => {
      while (cursor < urls.length && !standaloneCancelFlag) {
        const u = urls[cursor++];
        try {
          await standaloneDownloadSingle(u, mode, { quality, format_id: "" });
          okCount++;
        } catch (err) {
          appendLog(`Batch skipped ${u}: ${err.message}`);
        }
        done++;
        setStatus(Math.round((done / urls.length) * 100), `Batch ${done}/${urls.length} done (${okCount} saved)`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(workers, urls.length) }, workerFn));
    showToast(`Batch finished: ${okCount}/${urls.length} saved`, "Open Folder", () => openFolder(""));
    return;
  }

  setBusy(true);
  setStatus(0, `Starting batch (${urls.length} URLs)...`);
  const cookies_txt = await getCookiesForUrls(urls);
  try {
    const resp = await fetch(`${BRIDGE_URL}/api/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        urls,
        mode: $("sel-batch-mode").value,
        quality: $("sel-batch-quality").value,
        audio_format: $("sel-batch-audio").value,
        max_workers: parseInt($("sel-batch-workers").value, 10) || 1,
        output_dir: $("inp-output-dir").value.trim(),
        cookies_txt
      })
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "Batch failed");
    pollJob(data.job_id);
  } catch (err) {
    setBusy(false);
    showToast(err.message);
  }
}

function parseTimestampSec(str) {
  const clean = String(str || "").trim();
  if (!clean) return 0;
  if (/^\d+(\.\d+)?$/.test(clean)) return parseFloat(clean);
  const parts = clean.split(":").map((x) => parseFloat(x));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  return parts.reduce((acc, v) => acc * 60 + v, 0);
}

function encodeWavBlob(audioBuffer, startSec = 0, durSec = 0, normalize = false) {
  const sr = audioBuffer.sampleRate;
  const ch = audioBuffer.numberOfChannels;
  const startSample = Math.max(0, Math.min(audioBuffer.length, Math.floor(startSec * sr)));
  const endSample = durSec > 0
    ? Math.min(audioBuffer.length, startSample + Math.floor(durSec * sr))
    : audioBuffer.length;
  const frameCount = Math.max(1, endSample - startSample);

  let gain = 1;
  if (normalize) {
    let peak = 0;
    for (let c = 0; c < ch; c++) {
      const data = audioBuffer.getChannelData(c);
      for (let i = startSample; i < endSample; i++) {
        const a = Math.abs(data[i]);
        if (a > peak) peak = a;
      }
    }
    if (peak > 0.001) gain = Math.min(8, 0.96 / peak);
  }

  const dataSize = frameCount * ch * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, ch, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * ch * 2, true);
  view.setUint16(32, ch * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  const channels = Array.from({ length: ch }, (_, c) => audioBuffer.getChannelData(c));
  for (let i = startSample; i < endSample; i++) {
    for (let c = 0; c < ch; c++) {
      let s = channels[c][i] * gain;
      s = Math.max(-1, Math.min(1, s));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buf], { type: "audio/wav" });
}

async function captureVideoThumbnailBlob(file, tsSec = 1) {
  const url = URL.createObjectURL(file);
  const vid = document.createElement("video");
  vid.preload = "auto";
  vid.muted = true;
  vid.src = url;
  await new Promise((res, rej) => {
    vid.onloadedmetadata = res;
    vid.onerror = () => rej(new Error("Could not decode video file"));
  });
  const seekTarget = Math.min(Math.max(0, tsSec), Math.max(0, (vid.duration || 1) - 0.05));
  vid.currentTime = seekTarget;
  await new Promise((res) => { vid.onseeked = res; });
  const canvas = document.createElement("canvas");
  canvas.width = vid.videoWidth || 1280;
  canvas.height = vid.videoHeight || 720;
  canvas.getContext("2d").drawImage(vid, 0, 0, canvas.width, canvas.height);
  URL.revokeObjectURL(url);
  return new Promise((res, rej) => {
    canvas.toBlob((b) => (b ? res(b) : rej(new Error("Thumbnail encode failed"))), "image/png");
  });
}

async function recordMediaOffline(file, opts = {}) {
  const url = URL.createObjectURL(file);
  const vid = document.createElement("video");
  vid.src = url;
  vid.muted = true;
  vid.playsInline = true;
  await new Promise((res, rej) => {
    vid.onloadedmetadata = res;
    vid.onerror = () => rej(new Error("Unsupported local video file"));
  });

  const totalDur = vid.duration || 1;
  const startSec = Math.min(Math.max(0, opts.startSec || 0), totalDur - 0.1);
  const durSec = opts.durSec > 0 ? Math.min(opts.durSec, totalDur - startSec) : (totalDur - startSec);
  const targetEnd = startSec + durSec;

  const srcW = vid.videoWidth || 1280;
  const srcH = vid.videoHeight || 720;
  const maxH = opts.maxHeight || 0;
  const outH = (maxH > 0 && maxH < srcH) ? maxH : srcH;
  const outW = Math.round((srcW * outH) / srcH) & ~1;

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(2, outW);
  canvas.height = Math.max(2, outH);
  const ctx = canvas.getContext("2d");

  const videoStream = canvas.captureStream(30);
  let audioCtx = null;
  let audioEl = null;

  if (opts.keepAudio && !opts.extraAudioFile) {
    vid.muted = false;
    const rawStream = vid.captureStream ? vid.captureStream() : null;
    if (rawStream) rawStream.getAudioTracks().forEach((t) => videoStream.addTrack(t));
  } else if (opts.extraAudioFile) {
    const auUrl = URL.createObjectURL(opts.extraAudioFile);
    audioEl = new Audio(auUrl);
    audioCtx = new AudioContext();
    const srcNode = audioCtx.createMediaElementSource(audioEl);
    const dest = audioCtx.createMediaStreamDestination();
    srcNode.connect(dest);
    dest.stream.getAudioTracks().forEach((t) => videoStream.addTrack(t));
    audioEl._blobUrl = auUrl;
  }

  const preferMp4 = opts.container === "mp4" && MediaRecorder.isTypeSupported("video/mp4");
  const mimeType = preferMp4
    ? "video/mp4"
    : (MediaRecorder.isTypeSupported("video/webm;codecs=vp9,opus") ? "video/webm;codecs=vp9,opus" : "video/webm");
  const ext = preferMp4 ? ".mp4" : ".webm";
  const recorder = new MediaRecorder(videoStream, { mimeType, videoBitsPerSecond: 4000000 });
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };

  const donePromise = new Promise((res) => {
    recorder.onstop = () => res(new Blob(chunks, { type: mimeType.split(";")[0] }));
  });

  vid.currentTime = startSec;
  await new Promise((res) => { vid.onseeked = res; });
  recorder.start(250);
  await vid.play();
  if (audioEl) await audioEl.play().catch(() => {});

  await new Promise((resolve) => {
    const draw = () => {
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      const elapsed = Math.max(0, vid.currentTime - startSec);
      const pct = Math.min(98, Math.round((elapsed / Math.max(0.1, durSec)) * 98));
      setStatus(pct, `Processing frame ${pct}%...`);
      if (standaloneCancelFlag || vid.ended || vid.currentTime >= targetEnd) {
        resolve();
        return;
      }
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  });

  vid.pause();
  if (audioEl) {
    audioEl.pause();
    URL.revokeObjectURL(audioEl._blobUrl);
  }
  if (audioCtx) audioCtx.close().catch(() => {});
  if (recorder.state !== "inactive") recorder.stop();
  const blob = await donePromise;
  URL.revokeObjectURL(url);
  return { blob, ext };
}

async function runBrowserLocalExtract(picked) {
  standaloneCancelFlag = false;
  const stem = picked.name.replace(/\.[^.]+$/, "");
  const startSec = parseTimestampSec($("inp-local-start").value);
  const durSec = parseTimestampSec($("inp-local-duration").value);
  const norm = $("chk-loudnorm").checked;
  const keepAud = $("chk-keep-audio").checked;
  const thumbTs = parseTimestampSec($("inp-thumb-ts").value || "00:00:01");

  setStatus(-1, "Decoding in Chrome...");
  if (selectedLocalAction === "thumbnail") {
    const blob = await captureVideoThumbnailBlob(picked, thumbTs);
    const saved = await saveBlobToChromeDownloads(blob, `${stem}_thumb.png`, { label: "Thumb PNG", title: `${stem}_thumb.png` });
    setStatus(100, "Thumbnail saved in Chrome");
    showToast(`Saved: ${saved.path}`, "Open Folder", () => openFolder(""));
    return;
  }

  if (selectedLocalAction === "audio" || selectedLocalAction === "split") {
    const arr = await picked.arrayBuffer();
    const ac = new AudioContext();
    const decoded = await ac.decodeAudioData(arr);
    await ac.close().catch(() => {});
    const wavBlob = encodeWavBlob(decoded, startSec, durSec, norm);
    const savedAudio = await saveBlobToChromeDownloads(wavBlob, `${stem}_audio.wav`, { label: "Audio WAV", title: `${stem}_audio.wav` });
    appendLog(`Extracted WAV audio: ${savedAudio.path}`);
    if (selectedLocalAction === "audio") {
      setStatus(100, "Audio extracted in Chrome");
      showToast(`Saved: ${savedAudio.path}`, "Open Folder", () => openFolder(""));
      return;
    }
  }

  if (selectedLocalAction === "video" || selectedLocalAction === "split" || selectedLocalAction === "convert" || selectedLocalAction === "merge") {
    const hVal = parseInt($("sel-convert-height").value, 10) || 0;
    const extraAudio = selectedLocalAction === "merge" ? mergeAudioFile : null;
    if (selectedLocalAction === "merge" && !extraAudio) {
      throw new Error("Pick an audio file to merge first.");
    }
    const { blob, ext } = await recordMediaOffline(picked, {
      startSec,
      durSec,
      keepAudio: selectedLocalAction === "split" ? false : (selectedLocalAction === "video" ? keepAud : true),
      maxHeight: selectedLocalAction === "convert" ? hVal : 0,
      container: $("sel-convert-fmt").value,
      extraAudioFile: extraAudio
    });
    const tag = selectedLocalAction === "split" ? "muted" : selectedLocalAction;
    const saved = await saveBlobToChromeDownloads(blob, `${stem}_${tag}${ext}`, { label: tag.toUpperCase(), title: `${stem}_${tag}${ext}` });
    setStatus(100, "Processed in Chrome");
    showToast(`Saved: ${saved.path}`, "Open Folder", () => openFolder(""));
  }
}

async function startExtract() {
  await saveSettings();
  const picker = $("inp-local-file");
  const pathVal = $("inp-local-path").value.trim();
  const picked = picker.files && picker.files[0];

  if (!bridgeOnline) {
    if (!picked) {
      picker.click();
      return showToast("Choose a video/audio file to process right inside Chrome.");
    }
    try {
      await runBrowserLocalExtract(picked);
    } catch (err) {
      setStatus(0, "Ready");
      showToast(`Extractor: ${err.message}`);
    }
    return;
  }

  setBusy(true);
  setStatus(-1, "Processing with FFmpeg...");
  try {
    let resp;
    if (picked && pathVal === picked.name) {
      const fd = new FormData();
      fd.append("file", picked);
      fd.append("action", selectedLocalAction);
      fd.append("audio_format", $("sel-local-audio").value);
      fd.append("bitrate", $("sel-local-bitrate").value);
      fd.append("output_dir", $("inp-output-dir").value.trim());
      fd.append("normalize_audio", $("chk-loudnorm").checked);
      fd.append("keep_audio", $("chk-keep-audio").checked);
      fd.append("start_time", $("inp-local-start").value.trim());
      fd.append("duration", $("inp-local-duration").value.trim());
      fd.append("thumb_timestamp", $("inp-thumb-ts").value.trim() || "00:00:01");
      fd.append("convert_container", $("sel-convert-fmt").value);
      fd.append("convert_max_height", $("sel-convert-height").value);
      fd.append("merge_audio_path", $("inp-merge-audio").value.trim());
      resp = await fetch(`${BRIDGE_URL}/api/extract-upload`, { method: "POST", body: fd });
    } else {
      if (!pathVal) {
        setBusy(false);
        return showToast("Browse a local file path or choose a file.");
      }
      const h = $("sel-convert-height").value;
      resp = await fetch(`${BRIDGE_URL}/api/extract-path`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          file_path: pathVal,
          action: selectedLocalAction,
          audio_format: $("sel-local-audio").value,
          bitrate: $("sel-local-bitrate").value,
          output_dir: $("inp-output-dir").value.trim(),
          normalize_audio: $("chk-loudnorm").checked,
          keep_audio: $("chk-keep-audio").checked,
          start_time: $("inp-local-start").value.trim() || null,
          duration: $("inp-local-duration").value.trim() || null,
          thumb_timestamp: $("inp-thumb-ts").value.trim() || "00:00:01",
          convert_container: $("sel-convert-fmt").value,
          convert_max_height: h ? parseInt(h, 10) : null,
          merge_audio_path: $("inp-merge-audio").value.trim()
        })
      });
    }
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "Extraction failed");
    pollJob(data.job_id);
  } catch (err) {
    setBusy(false);
    showToast(err.message);
  }
}

async function querySitesModal(query) {
  const box = $("sites-list");
  if (!bridgeOnline) {
    const builtIn = [
      "Direct Video/Audio (.mp4, .webm, .mov, .mp3, .m4a, .wav)",
      "HLS Adaptive Playlists (.m3u8 + AES-128 Decryption)",
      "YouTube (Search, Playlists, Info Preview & Direct Streams)",
      "Instagram (Reels, Posts & Stories via Live Sniffer/DOM)",
      "TikTok (Direct Video & Sniffed CDN Streams)",
      "X / Twitter (HLS .m3u8 & video.twimg.com MP4)",
      "Reddit (v.redd.it HLS & Direct Streams)",
      "Facebook (fbcdn.net & Live Sniffer)",
      "Vimeo (oEmbed Metadata & HLS/MP4 Streams)",
      "SoundCloud (Metadata & Sniffed Audio)",
      "Twitch / Kick / Rumble (Sniffed HLS Streams)",
      "Offline Chrome Extractor (Audio WAV + Loudnorm, PNG Thumb, Trim/Resize/Merge)"
    ];
    const q = query.trim().toLowerCase();
    const filtered = q ? builtIn.filter((s) => s.toLowerCase().includes(q)) : builtIn;
    $("sites-title").textContent = "Chrome Direct Capabilities";
    box.innerHTML = "";
    filtered.forEach((s) => {
      const div = document.createElement("div");
      div.className = "list-item";
      div.textContent = s;
      box.appendChild(div);
    });
    return;
  }
  try {
    const r = await fetch(`${BRIDGE_URL}/api/sites?q=${encodeURIComponent(query)}`);
    const data = await r.json();
    $("sites-title").textContent = `${data.total} Supported Sites`;
    const sites = data.sites || [];
    box.innerHTML = "";
    if (!sites.length) {
      const empty = document.createElement("div");
      empty.className = "empty-hint";
      empty.textContent = "No matching sites.";
      box.appendChild(empty);
      return;
    }
    sites.slice(0, 250).forEach((s) => {
      const div = document.createElement("div");
      div.className = "list-item";
      div.textContent = s;
      box.appendChild(div);
    });
  } catch {
    showToast("Failed to load supported sites.");
  }
}

let localSourceObjUrl = null;

function formatHMS(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function handlePickedLocalFile(file) {
  if (!file) return;
  const dt = new DataTransfer();
  dt.items.add(file);
  $("inp-local-file").files = dt.files;
  $("inp-local-path").value = file.name;
  const mb = (file.size / (1024 * 1024)).toFixed(2);
  $("local-file-label").textContent = `Ready in Chrome: ${file.name} (${mb} MB)`;

  const metaBar = $("local-meta-bar");
  const previewRow = $("local-preview-row");
  const sourceVid = $("local-source-video");
  if (localSourceObjUrl) {
    URL.revokeObjectURL(localSourceObjUrl);
    localSourceObjUrl = null;
  }
  localSourceObjUrl = URL.createObjectURL(file);

  if (sourceVid && previewRow) {
    sourceVid.src = localSourceObjUrl;
    previewRow.classList.remove("hidden");
  }

  if (!metaBar) return;
  metaBar.innerHTML = "";
  const addChip = (txt) => {
    const c = document.createElement("span");
    c.className = "res-chip";
    c.textContent = txt;
    metaBar.appendChild(c);
  };
  addChip(`${mb} MB`);
  metaBar.classList.remove("hidden");

  const isAud = (file.type || "").startsWith("audio/");
  const probe = document.createElement(isAud ? "audio" : "video");
  probe.preload = "metadata";
  probe.onloadedmetadata = () => {
    if (!isAud && probe.videoWidth && probe.videoHeight) {
      addChip(`${probe.videoWidth}x${probe.videoHeight}`);
    }
    if (probe.duration && Number.isFinite(probe.duration)) {
      const m = Math.floor(probe.duration / 60);
      const s = Math.floor(probe.duration % 60);
      addChip(`${m}:${String(s).padStart(2, "0")}`);
    }
  };
  probe.src = localSourceObjUrl;
}

function syncFromTab(tab) {
  if (!tab) return;
  refreshSniffCount(tab.id);
  const url = (tab.url || "").trim();
  if (!url.startsWith("http") || document.activeElement === $("url-input")) return;
  if ($("url-input").value.trim() === url) return;
  $("url-input").value = url;
  updateBadge(url);
  if (detectPlatform(url) !== "other") {
    fetchInfo(true);
  }
}

async function init() {
  const params = new URLSearchParams(location.search);
  const isStudio = params.get("studio") === "1";
  if (isStudio) {
    document.body.classList.add("studio-mode");
  }

  await loadSettingsAndHistory();
  checkBridge(false).then((ok) => {
    if (ok) reconnectActiveJob();
  });
  startBridgeWatcher();

  const autoDlUrl = params.get("autoDl");
  if (autoDlUrl && autoDlUrl.startsWith("http")) {
    $("url-input").value = autoDlUrl;
    updateBadge(autoDlUrl);
    setTimeout(() => startDownload(autoDlUrl), 150);
  } else {
    // Auto-load current Chrome tab URL & live captured stream badge count
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs && tabs[0]) syncFromTab(tabs[0]);
    });
  }

  // In Side Panel / Studio window, follow tab switches & URL navigations live
  if (isStudio && chrome.tabs && chrome.tabs.onActivated) {
    chrome.tabs.onActivated.addListener(({ tabId }) => {
      chrome.tabs.get(tabId, (tab) => syncFromTab(tab));
    });
    chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
      if (tab.active && (changeInfo.url || changeInfo.status === "complete")) {
        syncFromTab(tab);
      }
    });
  }

  // Desktop-parity shortcuts: Ctrl+1..5 pages, Ctrl+Enter execute, Escape close popovers
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("sites-modal").classList.contains("hidden")) {
        $("sites-modal").classList.add("hidden");
      } else if (!$("sniff-box").classList.contains("hidden")) {
        $("sniff-box").classList.add("hidden");
      } else if (!$("export-player-bar").classList.contains("hidden")) {
        closeInlinePreview();
      }
      return;
    }
    if (!e.ctrlKey && !e.metaKey) return;
    const pages = ["download", "search", "batch", "local", "exports"];
    const idx = parseInt(e.key, 10) - 1;
    if (idx >= 0 && idx < pages.length) {
      e.preventDefault();
      switchPage(pages[idx]);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const active = document.querySelector(".page.active");
      if (!active) return;
      if (active.id === "page-download") startDownload();
      else if (active.id === "page-search") runSearch();
      else if (active.id === "page-batch") startBatch();
      else if (active.id === "page-local") startExtract();
    }
  });

  // Refresh exports automatically when background downloads finish
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.ms_history) {
      cachedHistory = changes.ms_history.newValue || [];
      renderHistory(cachedHistory, $("inp-history-filter").value);
    }
    if (area === "local" && changes.ms_batch_urls && document.activeElement !== $("inp-batch-urls")) {
      $("inp-batch-urls").value = changes.ms_batch_urls.newValue || "";
      updateBatchCount();
    }
  });

  // Navigation + Sliding Pill Indicator
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.onclick = () => switchPage(btn.dataset.page);
  });
  const activeNav = document.querySelector(".nav-btn.active");
  requestAnimationFrame(() => moveNavIndicator(activeNav));
  if (typeof ResizeObserver !== "undefined" && $("nav-rail")) {
    new ResizeObserver(() => moveNavIndicator(document.querySelector(".nav-btn.active"))).observe($("nav-rail"));
  }

  // Download Mode cards
  document.querySelectorAll("#dl-mode-grid .mode-card").forEach((card) => {
    card.onclick = () => {
      selectedMode = card.dataset.mode;
      document.querySelectorAll("#dl-mode-grid .mode-card").forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
      syncModeControls();
    };
  });

  // Quick Launch Presets
  $("preset-1080").onclick = () => startDownload(null, "video", { quality: "1080", video_container: "mp4", format_id: null });
  $("preset-best").onclick = () => startDownload(null, "video", { quality: "best", format_id: null });
  $("preset-mp3").onclick = () => startDownload(null, "audio", { audio_format: "mp3", audio_bitrate: "320", format_id: null });
  $("preset-split").onclick = () => startDownload(null, "both", { format_id: null });

  function selectLocalAction(action) {
    selectedLocalAction = action;
    document.querySelectorAll("#local-op-grid .mode-card").forEach((c) => {
      c.classList.toggle("active", c.dataset.action === action);
    });
    syncLocalControls();
  }

  // Local Extractor cards
  document.querySelectorAll("#local-op-grid .mode-card").forEach((card) => {
    card.onclick = () => selectLocalAction(card.dataset.action);
  });

  // Quick Local Extractor presets
  $("preset-ext-mp3").onclick = () => {
    selectLocalAction("audio");
    $("sel-local-audio").value = "mp3";
    $("sel-local-bitrate").value = "320k";
    $("inp-local-start").value = "";
    $("inp-local-duration").value = "";
    startExtract();
  };
  $("preset-ext-mute").onclick = () => {
    selectLocalAction("video");
    $("chk-keep-audio").checked = false;
    $("inp-local-start").value = "";
    $("inp-local-duration").value = "";
    startExtract();
  };
  $("preset-ext-720").onclick = () => {
    selectLocalAction("convert");
    $("sel-convert-fmt").value = "mp4";
    $("sel-convert-height").value = "720";
    startExtract();
  };
  $("preset-ext-ring").onclick = () => {
    selectLocalAction("audio");
    $("sel-local-audio").value = "mp3";
    $("sel-local-bitrate").value = "192k";
    $("inp-local-start").value = "00:00:00";
    $("inp-local-duration").value = "00:00:30";
    startExtract();
  };

  // URL Input & Sniffer
  $("url-input").addEventListener("input", (e) => {
    const val = e.target.value.trim();
    updateBadge(val);
    if (autoInfoTimer) clearTimeout(autoInfoTimer);
    if (val.startsWith("http") && val.includes(".") && val !== lastInspectedUrl && bridgeOnline) {
      autoInfoTimer = setTimeout(() => fetchInfo(true), 550);
    }
  });
  $("url-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") fetchInfo(false);
  });
  $("url-input").addEventListener("drop", (e) => {
    const dropped = (e.dataTransfer && e.dataTransfer.getData("text/plain") || "").trim();
    if (dropped.startsWith("http")) {
      e.preventDefault();
      $("url-input").value = dropped;
      updateBadge(dropped);
      fetchInfo(true);
    }
  });
  $("btn-clear-url").onclick = () => {
    $("url-input").value = "";
    lastInspectedUrl = "";
    updateBadge("");
    $("info-skeleton").classList.add("hidden");
    $("info-preview").classList.add("hidden");
    renderPlaylistDrawer([]);
    $("sniff-box").classList.add("hidden");
    $("url-input").focus();
  };
  $("btn-pl-all").onclick = () => {
    $("playlist-list").querySelectorAll("input[type='checkbox']").forEach((c) => { c.checked = true; });
  };
  $("btn-pl-none").onclick = () => {
    $("playlist-list").querySelectorAll("input[type='checkbox']").forEach((c) => { c.checked = false; });
  };
  $("btn-pl-queue").onclick = async () => {
    const selected = Array.from($("playlist-list").querySelectorAll("input[type='checkbox']:checked"))
      .map((c) => c.dataset.url)
      .filter(Boolean);
    if (!selected.length) return showToast("Select at least one playlist entry.");
    const existing = ($("inp-batch-urls").value || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const merged = [...new Set([...existing, ...selected])];
    $("inp-batch-urls").value = merged.join("\n");
    await persistBatchQueue();
    switchPage("batch");
    showToast(`Queued ${selected.length} playlist item(s)`);
  };
  $("btn-paste-url").onclick = async () => {
    try {
      const clip = (await navigator.clipboard.readText() || "").trim();
      if (!clip) return showToast("Clipboard is empty.");
      $("url-input").value = clip;
      updateBadge(clip);
      fetchInfo(true);
    } catch {
      $("url-input").focus();
      showToast("Click the URL box and press Ctrl+V");
    }
  };

  $("btn-use-tab").onclick = () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (tab) refreshSniffCount(tab.id);
      const u = tab && tab.url;
      if (u && u.startsWith("http")) {
        $("url-input").value = u;
        updateBadge(u);
        fetchInfo(true);
      }
    });
  };

  $("btn-add-to-batch").onclick = async () => {
    const u = $("url-input").value.trim();
    if (!u.startsWith("http")) return showToast("Enter a valid URL first.");
    const lines = ($("inp-batch-urls").value || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (!lines.includes(u)) lines.push(u);
    $("inp-batch-urls").value = lines.join("\n");
    await persistBatchQueue();
    showToast(`Added to Batch (${lines.length} queued)`);
  };

  $("btn-sniff").onclick = () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab) return;
      chrome.runtime.sendMessage({ type: "sniffPageMedia", tabId: tab.id }, (resp) => {
        const media = (resp && resp.media) || [];
        const box = $("sniff-box");
        if (!media.length) {
          box.classList.add("hidden");
          return showToast("No direct streams or HTML5 media captured yet. Play the video first!");
        }
        box.innerHTML = "";
        media.forEach((m) => {
          const item = document.createElement("div");
          item.className = "sniff-item";

          const tag = document.createElement("span");
          tag.className = "stream-kind";
          tag.textContent = m.kind.toUpperCase();

          const text = document.createElement("span");
          text.className = "sniff-item-url";
          text.title = m.url;
          text.textContent = m.url;

          const copyBtn = document.createElement("button");
          copyBtn.className = "btn";
          copyBtn.textContent = "Copy";
          copyBtn.onclick = (ev) => {
            ev.stopPropagation();
            navigator.clipboard.writeText(m.url);
            showToast("Stream URL copied");
          };

          const dlBtn = document.createElement("button");
          dlBtn.className = "btn accent";
          dlBtn.textContent = "DL";
          dlBtn.title = "Download this stream directly";
          dlBtn.onclick = (ev) => {
            ev.stopPropagation();
            $("url-input").value = m.url;
            updateBadge(m.url);
            box.classList.add("hidden");
            startDownload(m.url);
          };

          item.onclick = () => {
            $("url-input").value = m.url;
            updateBadge(m.url);
            box.classList.add("hidden");
            fetchInfo(true);
          };

          item.appendChild(tag);
          item.appendChild(text);
          item.appendChild(copyBtn);
          item.appendChild(dlBtn);
          box.appendChild(item);
        });
        box.classList.remove("hidden");
      });
    });
  };

  $("btn-fetch-info").onclick = () => fetchInfo(false);
  $("btn-start-download").onclick = () => startDownload();

  // Standalone Subfolder & Local File Pickers
  $("btn-pick-folder").onclick = async () => {
    if (!bridgeOnline) {
      const cur = $("inp-output-dir").value.trim();
      const next = cur ? "" : "MediaStudio";
      $("inp-output-dir").value = next;
      lastOutputDir = next;
      await saveSettings();
      showToast(next ? `Saving into Chrome Downloads/${next}` : "Saving to default Chrome Downloads folder");
      return;
    }
    const r = await fetch(`${BRIDGE_URL}/api/pick-folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: $("inp-output-dir").value.trim() })
    });
    const data = await r.json().catch(() => ({}));
    if (data.path) {
      $("inp-output-dir").value = data.path;
      lastOutputDir = data.path;
      await saveSettings();
    }
  };

  $("btn-browse-local").onclick = async () => {
    if (!bridgeOnline) {
      $("inp-local-file").click();
      return;
    }
    const r = await fetch(`${BRIDGE_URL}/api/pick-file`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Select Local Video / Audio", kind: "media" })
    });
    const data = await r.json().catch(() => ({}));
    if (data.path) {
      $("inp-local-file").value = "";
      $("inp-local-path").value = data.path;
      $("local-file-label").textContent = `Local Disk Path: ${data.path.split(/[\\/]/).pop()}`;
    }
  };

  $("chk-subs").onchange = syncExtraControls;
  $("chk-embed-subs").onchange = syncExtraControls;
  $("chk-playlist").onchange = syncExtraControls;

  $("btn-reset-prefs").onclick = async () => {
    selectedMode = "video";
    document.querySelectorAll("#dl-mode-grid .mode-card").forEach((c) => {
      c.classList.toggle("active", c.dataset.mode === "video");
    });
    $("sel-quality").value = "best";
    $("sel-container").value = "mp4";
    $("sel-audio-fmt").value = "mp3";
    $("sel-audio-bitrate").value = "192";
    $("sel-rate-limit").value = "Unlimited";
    $("chk-subs").checked = false;
    $("chk-embed-subs").checked = false;
    $("inp-sub-langs").value = "en";
    $("chk-metadata").checked = true;
    $("chk-embed-thumb").checked = false;
    $("chk-save-thumb").checked = false;
    $("chk-sponsorblock").checked = false;
    $("chk-impersonate").checked = false;
    $("chk-playlist").checked = false;
    $("inp-playlist-items").value = "";
    $("chk-archive").checked = false;
    $("chk-chrome-cookies").checked = true;
    syncModeControls();
    syncExtraControls();
    await saveSettings();
    showToast("Options reset to defaults");
  };

  $("inp-merge-audio-file").onchange = () => {
    const f = $("inp-merge-audio-file").files && $("inp-merge-audio-file").files[0];
    if (f) {
      mergeAudioFile = f;
      $("inp-merge-audio").value = f.name;
      showToast(`Audio selected: ${f.name}`);
    }
  };
  $("btn-browse-merge-audio").onclick = async () => {
    if (!bridgeOnline) {
      $("inp-merge-audio-file").click();
      return;
    }
    const r = await fetch(`${BRIDGE_URL}/api/pick-file`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Select Audio Track to Merge", kind: "audio" })
    });
    const data = await r.json().catch(() => ({}));
    if (data.path) $("inp-merge-audio").value = data.path;
  };

  // Search
  $("btn-search").onclick = runSearch;
  $("inp-search").addEventListener("keydown", (e) => {
    if (e.key === "Enter") runSearch();
  });
  $("btn-search-load").onclick = () => {
    if (selectedSearchIdx < 0) return showToast("Select a result first.");
    const hit = searchResults[selectedSearchIdx];
    $("url-input").value = hit.url;
    updateBadge(hit.url);
    switchPage("download");
    fetchInfo(true);
  };
  $("btn-search-video").onclick = () => selectedSearchIdx >= 0 ? startDownload(searchResults[selectedSearchIdx].url, "video") : showToast("Select a result.");
  $("btn-search-audio").onclick = () => selectedSearchIdx >= 0 ? startDownload(searchResults[selectedSearchIdx].url, "audio") : showToast("Select a result.");
  $("btn-search-both").onclick = () => selectedSearchIdx >= 0 ? startDownload(searchResults[selectedSearchIdx].url, "both") : showToast("Select a result.");

  // Batch
  $("inp-batch-urls").addEventListener("input", persistBatchQueue);
  $("btn-paste-batch").onclick = async () => {
    try {
      const clip = (await navigator.clipboard.readText() || "").trim();
      const found = clip.match(/https?:\/\/[^\s"'<>]+/g) || [];
      if (!found.length) return showToast("No HTTP links found in clipboard.");
      const existing = ($("inp-batch-urls").value || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      const merged = [...new Set([...existing, ...found])];
      $("inp-batch-urls").value = merged.join("\n");
      await persistBatchQueue();
      showToast(`Pasted ${found.length} link(s) (${merged.length} total)`);
    } catch {
      showToast("Paste directly into the queue box (Ctrl+V)");
    }
  };
  $("btn-grab-tabs").onclick = () => {
    chrome.runtime.sendMessage({ type: "getMediaTabs" }, async (resp) => {
      const urls = (resp && resp.urls) || [];
      if (!urls.length) return showToast("No open YouTube/IG/FB/TikTok/X tabs found.");
      const existing = ($("inp-batch-urls").value || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      const merged = [...new Set([...existing, ...urls])];
      $("inp-batch-urls").value = merged.join("\n");
      await persistBatchQueue();
      showToast(`Imported ${urls.length} open media tab(s)`);
    });
  };
  $("btn-clean-batch").onclick = async () => {
    const raw = $("inp-batch-urls").value || "";
    const found = raw.match(/https?:\/\/[^\s"'<>]+/g) || [];
    const unique = [...new Set(found)];
    $("inp-batch-urls").value = unique.join("\n");
    await persistBatchQueue();
    showToast(`Extracted ${unique.length} unique URL(s)`);
  };
  $("btn-clear-batch").onclick = async () => {
    $("inp-batch-urls").value = "";
    await persistBatchQueue();
  };
  $("btn-start-batch").onclick = startBatch;

  // Local Extractor & Drag-and-Drop
  $("btn-pick-local").onclick = () => $("inp-local-file").click();
  $("btn-use-frame-time").onclick = () => {
    const vid = $("local-source-video");
    const hms = formatHMS(vid ? vid.currentTime : 0);
    $("inp-thumb-ts").value = hms;
    $("inp-local-start").value = hms;
    showToast(`Set Start & Thumb time to ${hms}`);
  };
  $("inp-local-file").onchange = () => {
    handlePickedLocalFile($("inp-local-file").files && $("inp-local-file").files[0]);
  };
  const dropZone = $("local-drop-zone");
  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("dragover");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      handlePickedLocalFile(e.dataTransfer.files[0]);
    }
  });
  $("btn-start-extract").onclick = startExtract;

  // Exports & Logs
  $("btn-close-preview").onclick = closeInlinePreview;
  $("inp-history-filter").addEventListener("input", (e) => renderHistory(cachedHistory, e.target.value));
  $("btn-copy-log").onclick = () => {
    const txt = $("log-box").textContent || "";
    if (!txt) return showToast("Log is empty.");
    navigator.clipboard.writeText(txt);
    showToast("Execution log copied");
  };
  $("btn-clear-history").onclick = async () => {
    await chrome.storage.local.set({ ms_history: [] });
    cachedHistory = [];
    renderHistory([]);
    $("log-box").textContent = "";
  };

  // Footer & Header Actions
  $("btn-cancel").onclick = () => {
    standaloneCancelFlag = true;
    if (activeJobId) {
      fetch(`${BRIDGE_URL}/api/cancel/${activeJobId}`, { method: "POST" });
      setStatus(0, "Cancelling...");
    }
  };
  $("btn-open-folder").onclick = () => openFolder(lastOutputDir);

  $("btn-sidepanel").onclick = () => {
    if (!chrome.sidePanel) return showToast("Side Panel requires Chrome 114+");
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const winId = tabs && tabs[0] && tabs[0].windowId;
      if (winId) chrome.sidePanel.open({ windowId: winId }).catch(() => showToast("Right-click page -> Open Side Panel Studio"));
    });
  };

  $("btn-popout").onclick = () => {
    chrome.windows.create({
      url: chrome.runtime.getURL("popup.html?studio=1"),
      type: "popup",
      width: 960,
      height: 760
    });
  };

  $("bridge-pill").onclick = async () => {
    const ok = await checkBridge(true);
    showToast(ok ? "Connected to optional Pro Engine" : "Chrome Direct Mode active — zero PC setup required");
  };

  // Supported Platforms & Formats modal (works 100% standalone + upgrades if Pro active)
  $("btn-sites").onclick = () => {
    $("sites-modal").classList.remove("hidden");
    $("inp-sites-filter").value = "";
    querySitesModal("");
    $("inp-sites-filter").focus();
  };
  $("btn-close-sites").onclick = () => $("sites-modal").classList.add("hidden");
  $("sites-modal").onclick = (e) => {
    if (e.target === $("sites-modal")) $("sites-modal").classList.add("hidden");
  };
  $("inp-sites-filter").oninput = (e) => {
    if (sitesFilterTimer) clearTimeout(sitesFilterTimer);
    sitesFilterTimer = setTimeout(() => querySitesModal(e.target.value), 160);
  };
}

document.addEventListener("DOMContentLoaded", init);
