const BRIDGE_URL = "http://127.0.0.1:17420";

const PLATFORM_COOKIE_DOMAINS = {
  youtube: ["youtube.com", "youtu.be", "google.com"],
  instagram: ["instagram.com", "instagr.am"],
  facebook: ["facebook.com", "fb.watch", "fb.com"],
  tiktok: ["tiktok.com"],
  twitter: ["x.com", "twitter.com"],
  reddit: ["reddit.com"],
  twitch: ["twitch.tv"],
  vimeo: ["vimeo.com"],
  bilibili: ["bilibili.com"],
  bluesky: ["bsky.app"],
};

const MEDIA_HOSTS = [
  "youtube.com", "youtu.be", "yt.be", "instagram.com", "instagr.am", "ig.me",
  "facebook.com", "fb.watch", "fb.com", "fb.me", "tiktok.com", "vm.tiktok.com",
  "vt.tiktok.com", "x.com", "twitter.com", "reddit.com", "redd.it", "vimeo.com",
  "twitch.tv", "dailymotion.com", "dai.ly", "soundcloud.com", "pinterest.com",
  "pin.it", "threads.net", "threads.com", "bilibili.com", "b23.tv", "rumble.com",
  "kick.com", "streamable.com", "vk.com", "vk.video", "linkedin.com", "bsky.app"
];

// Captured live network streams keyed by tabId -> Array<{ url, kind, seenAt }>
const TAB_STREAMS = new Map();
const ACTIVE_POLLERS = new Set();

function classifyNetworkUrl(rawUrl) {
  if (!rawUrl || !rawUrl.startsWith("http") || rawUrl.startsWith(BRIDGE_URL)) return null;
  const lower = rawUrl.toLowerCase().split("#")[0];
  const pathOnly = lower.split("?")[0];

  // Skip obvious telemetry, images, fonts, or tiny HLS TS segments
  if (/\.(ts|m4s|key|vtt|srt|jpg|jpeg|png|webp|gif|svg|css|js|woff2?)($|\?)/.test(pathOnly)) {
    return null;
  }
  if (lower.includes("range=") && (lower.includes("googlevideo.com") || lower.includes("fbcdn.net"))) {
    return null;
  }

  if (/\.m3u8($|\?)/.test(lower) || lower.includes("format=m3u8")) return "HLS";
  if (/\.mpd($|\?)/.test(lower) || lower.includes("format=mpd")) return "DASH";
  if (/\.mp4($|\?)/.test(pathOnly)) return "MP4";
  if (/\.webm($|\?)/.test(pathOnly)) return "WEBM";
  if (/\.(mp3|m4a|aac|flac|opus|ogg|wav)($|\?)/.test(pathOnly)) return "AUDIO";
  if (lower.includes("video.twimg.com/") || (lower.includes("fbcdn.net/") && lower.includes(".mp4"))) return "CDN";
  if (lower.includes("cdninstagram.com/") && (lower.includes(".mp4") || lower.includes("mime_type=video"))) return "IG-MP4";
  if (lower.includes("tiktokcdn.com/") && lower.includes("mime_type=video")) return "TT-MP4";
  return null;
}

function recordStreamForTab(tabId, rawUrl, kind) {
  if (!tabId || tabId < 0 || !kind) return;
  const list = TAB_STREAMS.get(tabId) || [];
  const cleanKey = rawUrl.split("&bytestart=")[0].split("&range=")[0];
  if (list.some((item) => item.cleanKey === cleanKey)) return;

  list.unshift({ url: rawUrl, cleanKey, kind, seenAt: Date.now() });
  if (list.length > 30) list.length = 30;
  TAB_STREAMS.set(tabId, list);
  chrome.action.setBadgeText({ tabId, text: String(list.length) }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: "#2563eb" }).catch(() => {});
}

function classifyMimeType(contentType, rawUrl) {
  if (!contentType || !rawUrl || !rawUrl.startsWith("http") || rawUrl.startsWith(BRIDGE_URL)) return null;
  const lowerUrl = rawUrl.toLowerCase();
  if (lowerUrl.includes("range=") && (lowerUrl.includes("googlevideo.com") || lowerUrl.includes("fbcdn.net"))) return null;
  const ct = contentType.toLowerCase().split(";")[0].trim();
  if (ct === "application/vnd.apple.mpegurl" || ct === "application/x-mpegurl") return "HLS";
  if (ct === "application/dash+xml") return "DASH";
  if (ct === "video/mp4") return "MP4";
  if (ct === "video/webm") return "WEBM";
  if (ct.startsWith("video/")) return "VIDEO";
  if (ct === "audio/mpeg") return "MP3";
  if (ct.startsWith("audio/")) return "AUDIO";
  return null;
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const kind = classifyNetworkUrl(details.url);
    if (kind) recordStreamForTab(details.tabId, details.url, kind);
  },
  { urls: ["http://*/*", "https://*/*"], types: ["media", "xmlhttprequest", "other"] }
);

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (!details.tabId || details.tabId < 0 || !details.responseHeaders) return;
    const hdr = details.responseHeaders.find((h) => h.name && h.name.toLowerCase() === "content-type");
    if (!hdr) return;
    const kind = classifyMimeType(hdr.value, details.url);
    if (kind) recordStreamForTab(details.tabId, details.url, kind);
  },
  { urls: ["http://*/*", "https://*/*"], types: ["media", "xmlhttprequest", "other"] },
  ["responseHeaders"]
);

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" && changeInfo.url) {
    TAB_STREAMS.delete(tabId);
    chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  TAB_STREAMS.delete(tabId);
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "ms_dl_video",
      title: "Media Studio: Download Video (MP4)",
      contexts: ["page", "link", "video"]
    });
    chrome.contextMenus.create({
      id: "ms_dl_audio",
      title: "Media Studio: Extract Audio (MP3)",
      contexts: ["page", "link", "video", "audio"]
    });
    chrome.contextMenus.create({
      id: "ms_dl_both",
      title: "Media Studio: Split Both (Video + Audio)",
      contexts: ["page", "link", "video"]
    });
    chrome.contextMenus.create({
      id: "ms_add_batch",
      title: "Media Studio: Queue URL in Batch",
      contexts: ["page", "link", "video", "audio"]
    });
    chrome.contextMenus.create({
      id: "ms_open_sidepanel",
      title: "Media Studio: Open Side Panel Studio",
      contexts: ["page"]
    });
  });
});

function detectPlatformSimple(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes("youtube") || host.includes("youtu.be") || host.includes("yt.be")) return "youtube";
    if (host.includes("instagram") || host.includes("instagr.am") || host.includes("ig.me")) return "instagram";
    if (host.includes("facebook") || host.includes("fb.watch") || host.includes("fb.com") || host.includes("fb.me")) return "facebook";
    if (host.includes("tiktok")) return "tiktok";
    if (host.includes("x.com") || host.includes("twitter") || host.includes("fxtwitter") || host.includes("vxtwitter")) return "twitter";
    if (host.includes("reddit") || host.includes("redd.it")) return "reddit";
    if (host.includes("twitch")) return "twitch";
    if (host.includes("vimeo")) return "vimeo";
    if (host.includes("dailymotion") || host.includes("dai.ly")) return "dailymotion";
    if (host.includes("bilibili") || host.includes("b23.tv")) return "bilibili";
    if (host.includes("bsky.app")) return "bluesky";
  } catch {}
  return "other";
}

async function collectCookiesForUrl(url, seen) {
  const addCookie = (c) => {
    const key = `${c.domain}|${c.path}|${c.name}`;
    if (!seen.has(key)) seen.set(key, c);
  };

  try {
    const direct = await chrome.cookies.getAll({ url });
    direct.forEach(addCookie);
  } catch {}

  const platform = detectPlatformSimple(url);
  const extraDomains = PLATFORM_COOKIE_DOMAINS[platform] || [];
  for (const domain of extraDomains) {
    try {
      const list = await chrome.cookies.getAll({ domain });
      list.forEach(addCookie);
    } catch {}
  }
}

async function exportNetscapeCookiesForUrls(urls) {
  const seen = new Map();
  for (const url of urls) {
    if (url && typeof url === "string" && url.startsWith("http")) {
      await collectCookiesForUrl(url, seen);
    }
  }
  if (seen.size === 0) return "";
  const lines = ["# Netscape HTTP Cookie File"];
  for (const c of seen.values()) {
    const domain = c.domain.startsWith(".") ? c.domain : `.${c.domain}`;
    const includeSubdomains = domain.startsWith(".") ? "TRUE" : "FALSE";
    const secure = c.secure ? "TRUE" : "FALSE";
    const expiry = c.expirationDate ? Math.floor(c.expirationDate) : 0;
    lines.push(`${domain}\t${includeSubdomains}\t${c.path || "/"}\t${secure}\t${expiry}\t${c.name}\t${c.value}`);
  }
  return lines.join("\n");
}

async function exportNetscapeCookies(url) {
  return exportNetscapeCookiesForUrls([url]);
}

function setBadge(text, color) {
  chrome.action.setBadgeText({ text });
  if (color) chrome.action.setBadgeBackgroundColor({ color });
}

function notify(title, message) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: "icons/icon128.png",
    title,
    message
  });
}

async function appendLocalHistory(items, jobId = "") {
  const data = await chrome.storage.local.get({ ms_history: [] });
  const existing = data.ms_history || [];
  const existingKeys = new Set(existing.map((e) => `${e.job_id || ""}|${e.path}`));
  const fresh = items.filter((e) => !existingKeys.has(`${jobId}|${e.path}`)).map((e) => ({ ...e, job_id: jobId }));
  if (!fresh.length) return;
  const updated = [...fresh, ...existing].slice(0, 120);
  await chrome.storage.local.set({ ms_history: updated });
}

function pollJobInBackground(jobId, notifyOnFinish = true) {
  if (!jobId || ACTIVE_POLLERS.has(jobId)) return;
  ACTIVE_POLLERS.add(jobId);

  const timer = setInterval(async () => {
    try {
      const r = await fetch(`${BRIDGE_URL}/api/jobs/${jobId}`);
      if (!r.ok) {
        clearInterval(timer);
        ACTIVE_POLLERS.delete(jobId);
        setBadge("", "#3b6ef6");
        return;
      }
      const job = await r.json();
      if (job.status === "running" || job.status === "queued") {
        setBadge(`${job.percent || 0}%`, "#3b6ef6");
      } else if (job.status === "done") {
        clearInterval(timer);
        ACTIVE_POLLERS.delete(jobId);
        chrome.storage.local.remove("ms_active_job_id");
        setBadge("OK", "#10b981");
        setTimeout(() => setBadge("", "#3b6ef6"), 4000);
        const now = new Date().toISOString().slice(0, 16).replace("T", " ");
        const entries = (job.files || []).map((f) => ({
          label: f.label,
          path: f.path,
          url: job.url || "",
          title: job.title || "",
          created_at: now
        }));
        if (entries.length) await appendLocalHistory(entries, jobId);
        if (notifyOnFinish) {
          notify("Media Studio — Complete", `Saved: ${job.title || "Media"}`);
        }
      } else if (job.status === "cancelled") {
        clearInterval(timer);
        ACTIVE_POLLERS.delete(jobId);
        chrome.storage.local.remove("ms_active_job_id");
        setBadge("STOP", "#64748b");
        setTimeout(() => setBadge("", "#3b6ef6"), 2500);
      } else if (job.status === "error") {
        clearInterval(timer);
        ACTIVE_POLLERS.delete(jobId);
        chrome.storage.local.remove("ms_active_job_id");
        setBadge("ERR", "#ef4444");
        setTimeout(() => setBadge("", "#3b6ef6"), 5000);
        if (notifyOnFinish) {
          notify("Media Studio — Failed", job.error || "Unknown error");
        }
      }
    } catch {
      clearInterval(timer);
      ACTIVE_POLLERS.delete(jobId);
      setBadge("", "#3b6ef6");
    }
  }, 850);
}

const NATIVE_HOST = "com.mediastudiopro.bridge";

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
  if (lower.includes("cdninstagram.com/") || lower.includes("fbcdn.net/") || lower.includes("video.twimg.com/")) {
    return true;
  }
  return false;
}

function sanitizeFileName(name, fallbackExt = "") {
  let clean = String(name || "media_download")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 110);
  if (!clean) clean = "media_download";
  if (fallbackExt && !/\.[a-z0-9]{2,5}$/i.test(clean)) {
    clean += fallbackExt.startsWith(".") ? fallbackExt : `.${fallbackExt}`;
  }
  return clean;
}

function buildChromeSubpath(subfolder, fileName) {
  const safeFile = sanitizeFileName(fileName);
  const sub = String(subfolder || "").trim();
  if (!sub || sub.includes(":") || sub.startsWith("/") || sub.startsWith("\\")) {
    return safeFile;
  }
  const parts = sub.split(/[\\/]+/).map((p) => p.replace(/[^a-zA-Z0-9 _.-]/g, "").trim()).filter((p) => p && p !== "." && p !== "..");
  return parts.length ? `${parts.join("/")}/${safeFile}` : safeFile;
}

function formatDurationSec(sec) {
  const n = Math.floor(Number(sec) || 0);
  if (n <= 0) return "Unknown";
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = n % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

function extractBalancedJson(text, anchor) {
  const idx = text.indexOf(anchor);
  if (idx < 0) return null;
  const start = text.indexOf("{", idx);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length && i < start + 1800000; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1));
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\\u0026/gi, "&")
    .replace(/\\u002f/gi, "/")
    .replace(/\\u003d/gi, "=")
    .replace(/\\\//g, "/");
}

function addUniqueStream(list, url, kind, label = "") {
  if (!url || typeof url !== "string") return;
  const cleaned = decodeHtmlEntities(url).trim();
  if (!cleaned.startsWith("http")) return;
  if (/\.(ts|m4s|jpg|jpeg|png|webp|gif|svg|css|js|vtt|srt)($|\?)/i.test(cleaned.split("?")[0])) return;
  if (list.some((s) => s.url === cleaned)) return;
  const detectedKind = kind || (isHlsUrl(cleaned) ? "HLS" : (/\.(mp3|m4a|wav|aac|opus|ogg)($|\?)/i.test(cleaned.split("?")[0]) ? "AUDIO" : "MP4"));
  list.push({ url: cleaned, kind: detectedKind, label: label || `${detectedKind} Stream` });
}

async function inspectTabViaScripting(tabId) {
  if (!tabId || tabId < 0) return null;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        const meta = (sel) => {
          const el = document.querySelector(sel);
          return el ? (el.getAttribute("content") || "").trim() : "";
        };
        const streams = [];
        const add = (u, kind, label) => {
          if (u && typeof u === "string" && u.startsWith("http") && !streams.some((x) => x.url === u)) {
            streams.push({ url: u, kind, label: label || kind });
          }
        };
        let durationSec = 0;
        document.querySelectorAll("video, audio").forEach((el) => {
          if (el.duration && Number.isFinite(el.duration) && el.duration > durationSec) durationSec = el.duration;
          add(el.currentSrc || el.src, `DOM-${el.tagName.toLowerCase()}`);
          el.querySelectorAll("source").forEach((s) => add(s.src, `DOM-${el.tagName.toLowerCase()}`));
        });
        document.querySelectorAll('meta[property="og:video"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]').forEach((m) => {
          add(m.content, "OG-VIDEO", "Page Video");
        });
        try {
          performance.getEntriesByType("resource").forEach((r) => {
            const n = r.name || "";
            if (/\.(mp4|m3u8|webm|mp3|m4a)($|\?)/i.test(n) && !/range=|bytestart=/i.test(n)) {
              add(n, n.includes(".m3u8") ? "HLS" : "NET-MEDIA", "Network Resource");
            }
          });
        } catch {}
        // Extract JSON-LD VideoObject or inline player media URLs (IG/TikTok/YT/X)
        let title = meta('meta[property="og:title"]') || document.title || "";
        let uploader = meta('meta[name="author"]') || meta('meta[property="og:site_name"]') || "";
        let thumbnail = meta('meta[property="og:image"]');
        document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
          try {
            const obj = JSON.parse(s.textContent || "{}");
            const arr = Array.isArray(obj) ? obj : [obj];
            arr.forEach((item) => {
              if (item && item.contentUrl) add(item.contentUrl, "JSON-LD", item.name || "Embedded Video");
              if (item && item.thumbnailUrl && !thumbnail) thumbnail = Array.isArray(item.thumbnailUrl) ? item.thumbnailUrl[0] : item.thumbnailUrl;
            });
          } catch {}
        });
        const ytPlayer = window.ytInitialPlayerResponse;
        if (ytPlayer && ytPlayer.videoDetails) {
          const vd = ytPlayer.videoDetails;
          if (vd.title) title = vd.title;
          if (vd.author) uploader = vd.author;
          if (vd.lengthSeconds) durationSec = Number(vd.lengthSeconds) || durationSec;
          if (vd.thumbnail && vd.thumbnail.thumbnails && vd.thumbnail.thumbnails.length) {
            thumbnail = vd.thumbnail.thumbnails[vd.thumbnail.thumbnails.length - 1].url;
          }
          const fmts = [
            ...((ytPlayer.streamingData && ytPlayer.streamingData.formats) || []),
            ...((ytPlayer.streamingData && ytPlayer.streamingData.adaptiveFormats) || [])
          ];
          fmts.forEach((f) => {
            if (f && f.url) {
              const isAudio = (f.mimeType || "").startsWith("audio/");
              const q = f.qualityLabel || (isAudio ? `${Math.round((f.bitrate || 128000) / 1000)}k Audio` : `itag ${f.itag}`);
              add(f.url, isAudio ? "AUDIO" : "MP4", `YT ${q}`);
            }
          });
        }
        return { title, uploader, thumbnail, durationSec, streams: streams.slice(0, 25) };
      }
    });
    const merged = { title: "", uploader: "", thumbnail: "", durationSec: 0, streams: [] };
    for (const frame of results || []) {
      const r = frame.result;
      if (!r) continue;
      if (!merged.title && r.title) merged.title = r.title;
      if (!merged.uploader && r.uploader) merged.uploader = r.uploader;
      if (!merged.thumbnail && r.thumbnail) merged.thumbnail = r.thumbnail;
      if (r.durationSec > merged.durationSec) merged.durationSec = r.durationSec;
      for (const s of (r.streams || [])) {
        addUniqueStream(merged.streams, s.url, s.kind, s.label);
      }
    }
    return merged;
  } catch {
    return null;
  }
}

async function fetchOembedMeta(url) {
  let oembedUrl = null;
  const host = (() => { try { return new URL(url).hostname.toLowerCase(); } catch { return ""; } })();
  if (host.includes("youtube") || host.includes("youtu.be")) {
    oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`;
  } else if (host.includes("vimeo.com")) {
    oembedUrl = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url)}`;
  } else if (host.includes("soundcloud.com")) {
    oembedUrl = `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(url)}`;
  }
  if (!oembedUrl) return null;
  try {
    const r = await fetch(oembedUrl);
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

function collectPlaylistFromYtData(ytData) {
  const entries = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== "object" || entries.length >= 60) return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const pr = node.playlistVideoRenderer || node.playlistPanelVideoRenderer;
    if (pr && pr.videoId && !seen.has(pr.videoId)) {
      seen.add(pr.videoId);
      const tRuns = pr.title && (pr.title.simpleText || (pr.title.runs && pr.title.runs.map((x) => x.text).join("")));
      const dTxt = pr.lengthText && (pr.lengthText.simpleText || (pr.lengthText.runs && pr.lengthText.runs[0] && pr.lengthText.runs[0].text));
      entries.push({
        url: `https://www.youtube.com/watch?v=${pr.videoId}`,
        title: tRuns || pr.videoId,
        duration_text: dTxt || "--:--"
      });
    }
    Object.values(node).forEach(walk);
  };
  walk(ytData);
  return entries;
}

function scanHtmlMediaBlobs(html, streams) {
  const jsonFieldPatterns = [
    /"(?:video_url|playbackUrl|browser_native_hd_url|browser_native_sd_url|playAddr|downloadAddr|hd_src|sd_src|fallback_url|hls_url|baseUrl)"\s*:\s*"(https?:[^"]+)"/gi
  ];
  for (const re of jsonFieldPatterns) {
    let m;
    while ((m = re.exec(html)) !== null) {
      addUniqueStream(streams, m[1], null, "Player Stream");
    }
  }
}

async function fetchRedditMedia(url, streams) {
  const plat = detectPlatformSimple(url);
  if (plat !== "reddit") return null;
  try {
    const clean = url.split("?")[0].replace(/\/+$/, "") + "/.json";
    const r = await fetch(clean, { headers: { Accept: "application/json" } });
    if (!r.ok) return null;
    const payload = await r.json();
    const post = payload && payload[0] && payload[0].data && payload[0].data.children && payload[0].data.children[0] && payload[0].data.children[0].data;
    if (!post) return null;
    const rv = (post.secure_media && post.secure_media.reddit_video) || (post.media && post.media.reddit_video);
    if (rv) {
      if (rv.hls_url) addUniqueStream(streams, rv.hls_url, "HLS", "Reddit HLS (Video + Audio)");
      if (rv.fallback_url) addUniqueStream(streams, rv.fallback_url, "MP4", `Reddit ${rv.height || "HD"} MP4`);
    }
    return {
      title: post.title || "",
      uploader: post.author ? `u/${post.author}` : "Reddit",
      thumbnail: post.thumbnail && post.thumbnail.startsWith("http") ? post.thumbnail : "",
      durationSec: rv ? Number(rv.duration || 0) : 0
    };
  } catch {
    return null;
  }
}

async function fetchTwitterMedia(url, streams) {
  const plat = detectPlatformSimple(url);
  if (plat !== "twitter") return null;
  const m = url.match(/(?:x|twitter|fxtwitter|vxtwitter|fixupx)\.com\/([^/]+)\/status\/(\d+)/i);
  if (!m) return null;
  try {
    const apiUrl = `https://api.vxtwitter.com/${m[1]}/status/${m[2]}`;
    const r = await fetch(apiUrl, { headers: { Accept: "application/json" } });
    if (!r.ok) return null;
    const data = await r.json();
    (data.media_extended || []).forEach((item, idx) => {
      if (item && item.url && (item.type === "video" || item.type === "gif")) {
        addUniqueStream(streams, item.url, "MP4", `X HD Video ${idx + 1}`);
      }
    });
    return {
      title: data.text ? data.text.slice(0, 90) : "",
      uploader: data.user_screen_name ? `@${data.user_screen_name}` : "X / Twitter",
      thumbnail: data.media_extended && data.media_extended[0] && data.media_extended[0].thumbnail_url ? data.media_extended[0].thumbnail_url : "",
      durationSec: data.media_extended && data.media_extended[0] ? Math.round((data.media_extended[0].duration_millis || 0) / 1000) : 0
    };
  } catch {
    return null;
  }
}

async function fetchVimeoMedia(url, streams) {
  if (detectPlatformSimple(url) !== "vimeo") return null;
  const m = url.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
  if (!m) return null;
  try {
    const r = await fetch(`https://player.vimeo.com/video/${m[1]}/config`);
    if (!r.ok) return null;
    const cfg = await r.json();
    const prog = (cfg.request && cfg.request.files && cfg.request.files.progressive) || [];
    prog.slice().sort((a, b) => (b.height || 0) - (a.height || 0)).forEach((p) => {
      if (p && p.url) addUniqueStream(streams, p.url, "MP4", `Vimeo ${p.quality || p.height + "p"}`);
    });
    const hls = cfg.request && cfg.request.files && cfg.request.files.hls && cfg.request.files.hls.cdns;
    if (hls) {
      Object.values(hls).forEach((cdn) => {
        if (cdn && cdn.url) addUniqueStream(streams, cdn.url, "HLS", "Vimeo HLS Stream");
      });
    }
    const vid = cfg.video || {};
    const thumbs = vid.thumbs || {};
    return {
      title: vid.title || "",
      uploader: (vid.owner && vid.owner.name) || "Vimeo",
      thumbnail: thumbs["1280"] || thumbs["960"] || thumbs["640"] || thumbs.base || "",
      durationSec: Number(vid.duration || 0)
    };
  } catch {
    return null;
  }
}

async function fetchDailymotionMedia(url, streams) {
  if (detectPlatformSimple(url) !== "dailymotion") return null;
  const m = url.match(/(?:dailymotion\.com\/(?:video|embed\/video)|dai\.ly)\/([a-zA-Z0-9]+)/i);
  if (!m) return null;
  try {
    const r = await fetch(`https://www.dailymotion.com/player/metadata/video/${m[1]}`);
    if (!r.ok) return null;
    const data = await r.json();
    const quals = data.qualities || {};
    Object.entries(quals).forEach(([q, list]) => {
      (list || []).forEach((item) => {
        if (item && item.url) {
          const isHls = isHlsUrl(item.url) || (item.type || "").includes("mpegurl");
          addUniqueStream(streams, item.url, isHls ? "HLS" : "MP4", `Dailymotion ${q}`);
        }
      });
    });
    return {
      title: data.title || "",
      uploader: (data.owner && data.owner.screenname) || "Dailymotion",
      thumbnail: data.poster_url || (data.posters && (data.posters["720"] || data.posters["480"])) || "",
      durationSec: Number(data.duration || 0)
    };
  } catch {
    return null;
  }
}

const INSPECT_CACHE = new Map();
const INSPECT_CACHE_TTL_MS = 5 * 60 * 1000;
let bridgeStatusCache = { ts: 0, res: { ok: false, data: null } };

function scoreStream(s) {
  let score = 0;
  const lbl = `${s.kind || ""} ${s.label || ""} ${s.url || ""}`.toLowerCase();
  if (s.kind === "MP4" || s.kind === "WEBM" || s.kind === "CDN" || s.kind === "IG-MP4" || s.kind === "TT-MP4") score += 50;
  else if (s.kind === "HLS") score += 42;
  else if (s.kind === "AUDIO" || s.kind === "MP3") score += 25;
  if (/2160|4k/.test(lbl)) score += 90;
  else if (/1440/.test(lbl)) score += 85;
  else if (/1080/.test(lbl)) score += 80;
  else if (/720/.test(lbl)) score += 65;
  else if (/480/.test(lbl)) score += 45;
  else if (/360/.test(lbl)) score += 30;
  if (/hd|high|master/.test(lbl)) score += 20;
  if (/preview|thumb|sprite|teaser/.test(lbl)) score -= 40;
  return score;
}

function rankStreams(list) {
  return list.slice().sort((a, b) => scoreStream(b) - scoreStream(a));
}

async function fetchPlatformMeta(url, streams) {
  return (await fetchRedditMedia(url, streams))
    || (await fetchTwitterMedia(url, streams))
    || (await fetchVimeoMedia(url, streams))
    || (await fetchDailymotionMedia(url, streams));
}

async function browserInspectUrl(url, preferredTabId = null) {
  const streams = [];
  let title = "";
  let uploader = "";
  let thumbnail = "";
  let durationSec = 0;
  let playlistEntries = [];

  if (isDirectDownloadableUrl(url) || isHlsUrl(url)) {
    const guessName = (() => { try { return new URL(url).pathname.split("/").filter(Boolean).pop() || "Direct Stream"; } catch { return "Direct Stream"; } })();
    addUniqueStream(streams, url, isHlsUrl(url) ? "HLS" : "MP4", guessName);
    title = guessName;
  }

  // 1. Check live captured network streams for matching tab or preferred active tab
  let matchedTabId = null;
  try {
    const tabs = await chrome.tabs.query({});
    const exact = tabs.find((t) => t.url && (t.url === url || t.url.split("#")[0] === url.split("#")[0]));
    matchedTabId = exact ? exact.id : preferredTabId;
  } catch {}

  const netCount = matchedTabId && TAB_STREAMS.has(matchedTabId) ? TAB_STREAMS.get(matchedTabId).length : 0;
  const cacheKey = `${url}|${netCount}`;
  const cached = INSPECT_CACHE.get(cacheKey);
  if (cached && (Date.now() - cached.ts) < INSPECT_CACHE_TTL_MS) {
    return cached.data;
  }

  if (matchedTabId && TAB_STREAMS.has(matchedTabId)) {
    for (const s of TAB_STREAMS.get(matchedTabId)) {
      addUniqueStream(streams, s.url, s.kind, `${s.kind} Captured Stream`);
    }
  }

  // 2. Inspect active/matched Chrome tab DOM + run platform/oEmbed/HTML fetches in parallel
  const isRawStream = isDirectDownloadableUrl(url) || isHlsUrl(url);
  if (!isRawStream) {
    const domPromise = matchedTabId ? inspectTabViaScripting(matchedTabId) : Promise.resolve(null);
    const platPromise = fetchPlatformMeta(url, streams);
    const oembedPromise = fetchOembedMeta(url);
    const htmlPromise = (async () => {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 5000);
      try {
        const r = await fetch(url, { signal: ctrl.signal, redirect: "follow" });
        const ct = (r.headers.get("content-type") || "").toLowerCase();
        if (!ct.includes("text/html") || !r.ok) return { finalUrl: r.url || url, html: "" };
        return { finalUrl: r.url || url, html: (await r.text()).slice(0, 650000) };
      } finally {
        clearTimeout(tid);
      }
    })();

    const [domRes, platRes, oembedRes, htmlRes] = await Promise.allSettled([domPromise, platPromise, oembedPromise, htmlPromise]);

    if (domRes.status === "fulfilled" && domRes.value) {
      const d = domRes.value;
      title = title || d.title;
      uploader = uploader || d.uploader;
      thumbnail = thumbnail || d.thumbnail;
      durationSec = d.durationSec || durationSec;
      for (const s of d.streams) addUniqueStream(streams, s.url, s.kind, s.label);
    }
    if (platRes.status === "fulfilled" && platRes.value) {
      const p = platRes.value;
      title = title || p.title || "";
      uploader = uploader || p.uploader || "";
      thumbnail = thumbnail || p.thumbnail || "";
      durationSec = p.durationSec || durationSec;
    }
    if (oembedRes.status === "fulfilled" && oembedRes.value) {
      const o = oembedRes.value;
      title = title || o.title || "";
      uploader = uploader || o.author_name || "";
      thumbnail = thumbnail || o.thumbnail_url || "";
    }
    if (htmlRes.status === "fulfilled" && htmlRes.value) {
      const { finalUrl, html } = htmlRes.value;
      // Handle short-URL redirects (e.g. redd.it -> reddit.com, dai.ly -> dailymotion.com)
      if (finalUrl && finalUrl !== url && detectPlatformSimple(finalUrl) !== detectPlatformSimple(url)) {
        const rPlat = await fetchPlatformMeta(finalUrl, streams);
        if (rPlat) {
          title = title || rPlat.title || "";
          uploader = uploader || rPlat.uploader || "";
          thumbnail = thumbnail || rPlat.thumbnail || "";
          durationSec = rPlat.durationSec || durationSec;
        }
      }
      if (html) {
        scanHtmlMediaBlobs(html, streams);
        const pickMeta = (prop) => {
          const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i"))
            || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, "i"));
          return m ? decodeHtmlEntities(m[1]) : "";
        };
        if (!title) {
          const tMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
          title = pickMeta("og:title") || (tMatch ? decodeHtmlEntities(tMatch[1].trim()) : "");
        }
        if (!thumbnail) thumbnail = pickMeta("og:image");
        if (!uploader) uploader = pickMeta("author") || pickMeta("og:site_name");
        const ogVid = pickMeta("og:video:secure_url") || pickMeta("og:video");
        if (ogVid) addUniqueStream(streams, ogVid, isHlsUrl(ogVid) ? "HLS" : "MP4", "OpenGraph Video");

        const ytPlayer = extractBalancedJson(html, "ytInitialPlayerResponse =");
        if (ytPlayer && ytPlayer.videoDetails) {
          const vd = ytPlayer.videoDetails;
          if (!title && vd.title) title = vd.title;
          if (!uploader && vd.author) uploader = vd.author;
          if (!durationSec && vd.lengthSeconds) durationSec = Number(vd.lengthSeconds) || 0;
          if (!thumbnail && vd.thumbnail && vd.thumbnail.thumbnails && vd.thumbnail.thumbnails.length) {
            thumbnail = vd.thumbnail.thumbnails[vd.thumbnail.thumbnails.length - 1].url;
          }
          const fmts = [
            ...((ytPlayer.streamingData && ytPlayer.streamingData.formats) || []),
            ...((ytPlayer.streamingData && ytPlayer.streamingData.adaptiveFormats) || [])
          ];
          fmts.forEach((f) => {
            if (f && f.url) {
              const isAud = (f.mimeType || "").startsWith("audio/");
              const q = f.qualityLabel || (isAud ? `${Math.round((f.bitrate || 128000) / 1000)}k Audio` : `itag ${f.itag}`);
              addUniqueStream(streams, f.url, isAud ? "AUDIO" : "MP4", `YT ${q}`);
            }
          });
        }
        const ytData = extractBalancedJson(html, "ytInitialData =");
        if (ytData) {
          playlistEntries = collectPlaylistFromYtData(ytData);
        }

        const rawMediaMatches = html.match(/https?:\/\/[^"'\\\s<>]+?\.(?:mp4|m3u8|webm|mp3|m4a)(?:\?[^"'\\\s<>]*)?/gi) || [];
        rawMediaMatches.slice(0, 20).forEach((mUrl) => addUniqueStream(streams, mUrl, null, "Embedded Media"));
      }
    }
  }

  const ranked = rankStreams(streams).slice(0, 25);
  const result = {
    ok: true,
    title: title || url,
    uploader: uploader || detectPlatformSimple(url).toUpperCase(),
    duration_text: formatDurationSec(durationSec),
    thumbnail_data_url: thumbnail || "",
    streams: ranked,
    formats: ranked.map((s) => ({ id: s.url, label: `[${s.kind}] ${s.label}` })),
    available_resolutions: ranked.slice(0, 4).map((s) => s.kind),
    is_playlist: playlistEntries.length > 1,
    entry_count: playlistEntries.length,
    playlist_entries: playlistEntries
  };

  if (INSPECT_CACHE.size >= 40) {
    const oldestKey = INSPECT_CACHE.keys().next().value;
    if (oldestKey) INSPECT_CACHE.delete(oldestKey);
  }
  INSPECT_CACHE.set(cacheKey, { ts: Date.now(), data: result });
  return result;
}

async function browserSearchYouTube(query, limit = 10) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAQ%253D%253D`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`YouTube HTTP ${r.status}`);
  const html = await r.text();
  const data = extractBalancedJson(html, "ytInitialData =");
  if (!data) throw new Error("Could not parse YouTube search results");

  const results = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== "object" || results.length >= limit) return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const vr = node.videoRenderer;
    if (vr && vr.videoId && !seen.has(vr.videoId)) {
      seen.add(vr.videoId);
      const tRuns = vr.title && (vr.title.simpleText || (vr.title.runs && vr.title.runs.map((x) => x.text).join("")));
      const cRuns = vr.ownerText && vr.ownerText.runs && vr.ownerText.runs.map((x) => x.text).join("");
      const dTxt = vr.lengthText && (vr.lengthText.simpleText || (vr.lengthText.runs && vr.lengthText.runs[0] && vr.lengthText.runs[0].text));
      const thumbs = (vr.thumbnail && vr.thumbnail.thumbnails) || [];
      results.push({
        url: `https://www.youtube.com/watch?v=${vr.videoId}`,
        title: tRuns || vr.videoId,
        channel: cRuns || "YouTube",
        duration_text: dTxt || "LIVE",
        thumbnail: thumbs.length ? thumbs[thumbs.length - 1].url : ""
      });
    }
    Object.values(node).forEach(walk);
  };
  walk(data);
  return results;
}

async function fetchBridgeStatus(timeoutMs = 350) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${BRIDGE_URL}/api/status`, { signal: ctrl.signal });
    if (!r.ok) return { ok: false, data: null };
    const data = await r.json().catch(() => null);
    return { ok: true, data };
  } catch {
    return { ok: false, data: null };
  } finally {
    clearTimeout(tid);
  }
}

async function pingBridge(timeoutMs = 350) {
  const res = await fetchBridgeStatus(timeoutMs);
  return res.ok;
}

async function wakeViaNativeHost(idleSeconds = 300) {
  if (!chrome.runtime.sendNativeMessage) return false;
  try {
    const resp = await new Promise((resolve) => {
      chrome.runtime.sendNativeMessage(NATIVE_HOST, { action: "wake", idle_seconds: idleSeconds }, (res) => {
        if (chrome.runtime.lastError || !res) resolve({ ok: false });
        else resolve(res);
      });
    });
    return Boolean(resp && resp.ok);
  } catch {
    return false;
  }
}

async function ensureBridgeOnline(idleSeconds = 300) {
  if (await pingBridge()) return true;
  if (await wakeViaNativeHost(idleSeconds)) {
    return await pingBridge(2000);
  }
  return false;
}

async function getBridgeStatusWithWake(allowWake = false, idleSeconds = 300) {
  if (!allowWake && (Date.now() - bridgeStatusCache.ts) < 10000) {
    return bridgeStatusCache.res;
  }
  const initial = await fetchBridgeStatus(220);
  if (initial.ok) {
    bridgeStatusCache = { ts: Date.now(), res: initial };
    return initial;
  }
  if (!allowWake) {
    bridgeStatusCache = { ts: Date.now(), res: { ok: false, data: null } };
    return bridgeStatusCache.res;
  }
  const woke = await wakeViaNativeHost(idleSeconds);
  if (!woke) return { ok: false, data: null };
  const after = await fetchBridgeStatus(1500);
  bridgeStatusCache = { ts: Date.now(), res: after };
  return after;
}

async function directChromeDownload(url, opts = {}) {
  let rawName = opts.filename || "";
  if (!rawName) {
    try {
      const u = new URL(url);
      rawName = u.pathname.split("/").filter(Boolean).pop() || u.hostname;
    } catch {
      rawName = "media_download";
    }
  }
  const urlExtMatch = (url.split("?")[0].split("#")[0] || "").match(/\.(mp4|webm|mov|m4v|mp3|m4a|aac|flac|opus|ogg|wav|png|jpg|ts)$/i);
  const ext = urlExtMatch ? `.${urlExtMatch[1].toLowerCase()}` : (opts.fallbackExt || ".mp4");
  const subpath = buildChromeSubpath(opts.subfolder, sanitizeFileName(rawName, ext));
  const downloadOpts = { url, saveAs: false, conflictAction: "uniquify" };
  if (subpath) downloadOpts.filename = subpath;
  const downloadId = await chrome.downloads.download(downloadOpts);
  const now = new Date().toISOString().slice(0, 16).replace("T", " ");
  await appendLocalHistory(
    [{
      label: opts.label || "Chrome DL",
      path: subpath,
      downloadId,
      url: opts.pageUrl || url,
      title: opts.title || subpath,
      created_at: now
    }],
    `dl-${downloadId}`
  );
  return { downloadId, name: subpath };
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "ms_open_sidepanel") {
    if (chrome.sidePanel && tab && tab.windowId) {
      chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    }
    return;
  }

  const targetUrl = info.srcUrl || info.linkUrl || info.pageUrl || (tab && tab.url) || "";
  if (!targetUrl.startsWith("http")) return;

  if (info.menuItemId === "ms_add_batch") {
    const cur = await chrome.storage.local.get({ ms_batch_urls: "" });
    const lines = (cur.ms_batch_urls || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (!lines.includes(targetUrl)) lines.push(targetUrl);
    await chrome.storage.local.set({ ms_batch_urls: lines.join("\n") });
    setBadge("+1", "#7c3aed");
    setTimeout(() => setBadge("", "#3b6ef6"), 2500);
    notify("Media Studio — Added to Batch", targetUrl.slice(0, 80));
    return;
  }

  const mode = info.menuItemId === "ms_dl_audio"
    ? "audio"
    : info.menuItemId === "ms_dl_both"
      ? "both"
      : "video";

  const saved = await chrome.storage.local.get({ ms_settings: {} });
  const s = saved.ms_settings || {};

  try {
    const bridgeUp = await pingBridge(300);
    if (!bridgeUp) {
      let candidate = isDirectDownloadableUrl(targetUrl) ? targetUrl : null;
      let candidateTitle = (tab && tab.title) || "";
      if (!candidate) {
        const inspected = await browserInspectUrl(targetUrl, tab && tab.id);
        candidateTitle = inspected.title || candidateTitle;
        const directHit = (inspected.streams || []).find((st) => isDirectDownloadableUrl(st.url));
        if (directHit) {
          candidate = directHit.url;
        } else {
          const hlsHit = (inspected.streams || []).find((st) => isHlsUrl(st.url));
          if (hlsHit || isHlsUrl(targetUrl)) {
            const hlsUrl = hlsHit ? hlsHit.url : targetUrl;
            chrome.windows.create({
              url: chrome.runtime.getURL(`popup.html?studio=1&autoDl=${encodeURIComponent(hlsUrl)}`),
              type: "popup",
              width: 960,
              height: 760
            });
            return;
          }
        }
      }
      if (candidate) {
        const { name } = await directChromeDownload(candidate, {
          subfolder: s.output_dir || "",
          title: candidateTitle,
          pageUrl: targetUrl
        });
        setBadge("OK", "#10b981");
        setTimeout(() => setBadge("", "#3b6ef6"), 3500);
        notify("Media Studio — Saved in Chrome", name.slice(0, 70));
        return;
      }
      setBadge("...", "#3b6ef6");
      setTimeout(() => setBadge("", "#3b6ef6"), 3000);
      notify("Media Studio — No Direct Video Found", "Play the video and click Sniff inside the extension.");
      return;
    }

    const sendCookies = s.use_chrome_cookies !== false;
    const cookiesTxt = sendCookies ? await exportNetscapeCookies(targetUrl) : "";

    setBadge("...", "#3b6ef6");
    const resp = await fetch(`${BRIDGE_URL}/api/download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: targetUrl,
        mode,
        quality: s.quality || "best",
        video_container: s.video_container || "mp4",
        audio_format: s.audio_format || "mp3",
        audio_bitrate: s.audio_bitrate || "192",
        output_dir: s.output_dir || "",
        cookies_txt: cookiesTxt,
        allow_playlist: Boolean(s.allow_playlist),
        download_subtitles: Boolean(s.download_subtitles),
        subtitle_langs: s.subtitle_langs || "en",
        embed_subtitles: Boolean(s.embed_subtitles),
        embed_thumbnail: Boolean(s.embed_thumbnail),
        embed_metadata: s.embed_metadata !== false,
        download_thumbnail: Boolean(s.save_thumbnail),
        skip_archive: Boolean(s.skip_archive),
        rate_limit: s.rate_limit || null,
        impersonate: s.impersonate ? "chrome" : null,
        filename_template: s.filename_template || "%(title).120B [%(id)s].%(ext)s",
        sponsorblock_remove: Boolean(s.sponsorblock)
      })
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || `Bridge HTTP ${resp.status}`);
    }
    const { job_id } = await resp.json();
    await chrome.storage.local.set({ ms_active_job_id: job_id });
    pollJobInBackground(job_id, true);
  } catch (err) {
    setBadge("ERR", "#ef4444");
    setTimeout(() => setBadge("", "#3b6ef6"), 4000);
    notify("Media Studio — Error", (err && err.message) || "Download failed");
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "getBridgeStatus") {
    getBridgeStatusWithWake(Boolean(msg.allowWake)).then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === "wakeBridge") {
    ensureBridgeOnline().then((ok) => sendResponse({ ok }));
    return true;
  }
  if (msg.type === "browserInspectUrl") {
    browserInspectUrl(msg.url, msg.tabId || null)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.type === "browserSearchYouTube") {
    browserSearchYouTube(msg.query, msg.limit || 10)
      .then((results) => sendResponse({ ok: true, results }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.type === "browserDirectDownload") {
    directChromeDownload(msg.url, msg.options || {})
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.type === "recordBrowserHistory") {
    appendLocalHistory(msg.entries || [], msg.jobId || "")
      .then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === "revealDownload" && msg.downloadId) {
    chrome.downloads.show(msg.downloadId);
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === "openDownload" && msg.downloadId) {
    chrome.downloads.open(msg.downloadId).catch(() => chrome.downloads.show(msg.downloadId));
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === "openDefaultDownloads") {
    chrome.downloads.showDefaultFolder();
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === "lookupDownloads") {
    const ids = Array.isArray(msg.ids) ? msg.ids.filter(Boolean) : [];
    Promise.all(ids.map((id) => chrome.downloads.search({ id }).then((arr) => arr && arr[0]).catch(() => null)))
      .then((items) => {
        const map = {};
        items.forEach((it) => {
          if (it && it.id) map[it.id] = { filename: it.filename || "", state: it.state || "", fileSize: it.fileSize || 0 };
        });
        sendResponse({ ok: true, map });
      });
    return true;
  }
  if (msg.type === "getCookiesForUrl") {
    exportNetscapeCookies(msg.url).then((cookiesTxt) => sendResponse({ cookiesTxt }));
    return true;
  }
  if (msg.type === "getCookiesForUrls") {
    exportNetscapeCookiesForUrls(msg.urls || []).then((cookiesTxt) => sendResponse({ cookiesTxt }));
    return true;
  }
  if (msg.type === "monitorJob") {
    pollJobInBackground(msg.jobId, true);
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === "getMediaTabs") {
    chrome.tabs.query({}).then((tabs) => {
      const urls = [];
      const seen = new Set();
      for (const t of tabs) {
        const u = (t.url || "").trim();
        if (!u.startsWith("http") || seen.has(u)) continue;
        try {
          const host = new URL(u).hostname.toLowerCase();
          if (MEDIA_HOSTS.some((d) => host === d || host.endsWith(`.${d}`))) {
            seen.add(u);
            urls.push(u);
          }
        } catch {}
      }
      sendResponse({ urls });
    });
    return true;
  }
  if (msg.type === "getNetworkStreams") {
    const list = (TAB_STREAMS.get(msg.tabId) || []).map(({ url, kind }) => ({ url, kind }));
    sendResponse({ streams: list });
    return false;
  }
  if (msg.type === "sniffPageMedia") {
    const netStreams = (TAB_STREAMS.get(msg.tabId) || []).map(({ url, kind }) => ({ url, kind }));
    inspectTabViaScripting(msg.tabId).then((domInfo) => {
      const merged = [...netStreams];
      for (const item of ((domInfo && domInfo.streams) || [])) {
        if (!merged.some((x) => x.url === item.url)) merged.push(item);
      }
      sendResponse({ media: merged.slice(0, 30) });
    }).catch(() => sendResponse({ media: netStreams }));
    return true;
  }
});

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta || !delta.id) return;
  if (delta.state && delta.state.current === "complete") {
    setBadge("OK", "#10b981");
    setTimeout(() => setBadge("", "#3b6ef6"), 3000);
  }
});
