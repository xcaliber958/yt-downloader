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

function isDirectDownloadableUrl(rawUrl) {
  if (!rawUrl || !rawUrl.startsWith("http")) return false;
  const lower = rawUrl.toLowerCase().split("#")[0];
  const pathOnly = lower.split("?")[0];
  if (lower.includes(".m3u8") || lower.includes(".mpd")) return false;
  if (/\.(mp4|webm|mov|m4v|mp3|m4a|aac|flac|opus|ogg|wav)$/.test(pathOnly)) return true;
  if (lower.includes("cdninstagram.com/") || lower.includes("fbcdn.net/") || lower.includes("video.twimg.com/")) {
    return true;
  }
  return false;
}

async function fetchBridgeStatus(timeoutMs = 450) {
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

async function pingBridge(timeoutMs = 450) {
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
    return await pingBridge(2500);
  }
  return false;
}

async function getBridgeStatusWithWake(allowWake = false, idleSeconds = 300) {
  const initial = await fetchBridgeStatus(450);
  if (initial.ok) return initial;
  if (!allowWake) return { ok: false, data: null };
  const woke = await wakeViaNativeHost(idleSeconds);
  if (!woke) return { ok: false, data: null };
  return fetchBridgeStatus(2000);
}

async function directChromeDownload(url) {
  const downloadId = await chrome.downloads.download({ url, saveAs: false });
  const now = new Date().toISOString().slice(0, 16).replace("T", " ");
  let name = "Direct Stream";
  try {
    const u = new URL(url);
    name = u.pathname.split("/").filter(Boolean).pop() || u.hostname;
  } catch {}
  await appendLocalHistory([{ label: "Chrome DL", path: name, url, title: name, created_at: now }], `dl-${downloadId}`);
  return { downloadId, name };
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

  try {
    const bridgeUp = await ensureBridgeOnline();
    if (!bridgeUp) {
      const candidate = isDirectDownloadableUrl(targetUrl)
        ? targetUrl
        : ((tab && (TAB_STREAMS.get(tab.id) || []).find((s) => isDirectDownloadableUrl(s.url))) || {}).url;
      if (candidate) {
        const { name } = await directChromeDownload(candidate);
        setBadge("OK", "#10b981");
        setTimeout(() => setBadge("", "#3b6ef6"), 3500);
        notify("Media Studio — Saved in Chrome", name.slice(0, 70));
        return;
      }
      throw new Error("NO_BRIDGE");
    }

    const saved = await chrome.storage.local.get({ ms_settings: {} });
    const s = saved.ms_settings || {};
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
  } catch {
    setBadge("INFO", "#3b82f6");
    setTimeout(() => setBadge("", "#3b6ef6"), 3500);
    notify(
      "Pro Engine Needed for This Site",
      "Run companion\\setup_auto_launch.bat once so Chrome wakes the Pro Engine automatically on demand."
    );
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
  if (msg.type === "browserDirectDownload") {
    directChromeDownload(msg.url)
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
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
    chrome.scripting.executeScript({
      target: { tabId: msg.tabId, allFrames: true },
      func: () => {
        const found = [];
        const add = (u, kind) => {
          if (u && typeof u === "string" && u.startsWith("http") && !found.some((x) => x.url === u)) {
            found.push({ url: u, kind });
          }
        };
        document.querySelectorAll("video, audio").forEach((el) => {
          add(el.currentSrc || el.src, `DOM-${el.tagName.toLowerCase()}`);
          el.querySelectorAll("source").forEach((s) => add(s.src, `DOM-${el.tagName.toLowerCase()}`));
        });
        document.querySelectorAll('meta[property="og:video"], meta[property="og:video:secure_url"]').forEach((m) => {
          add(m.content, "OG-VIDEO");
        });
        return found.slice(0, 15);
      }
    }).then((results) => {
      const domMedia = [];
      for (const frame of results || []) {
        for (const item of (frame.result || [])) {
          if (!domMedia.some((x) => x.url === item.url)) domMedia.push(item);
        }
      }
      const merged = [...netStreams];
      for (const item of domMedia) {
        if (!merged.some((x) => x.url === item.url)) merged.push(item);
      }
      sendResponse({ media: merged.slice(0, 25) });
    }).catch(() => sendResponse({ media: netStreams }));
    return true;
  }
});
