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
};

const MEDIA_HOSTS = [
  "youtube.com", "youtu.be", "yt.be", "instagram.com", "instagr.am", "ig.me",
  "facebook.com", "fb.watch", "fb.com", "fb.me", "tiktok.com", "vm.tiktok.com",
  "vt.tiktok.com", "x.com", "twitter.com", "reddit.com", "redd.it", "vimeo.com",
  "twitch.tv", "dailymotion.com", "dai.ly", "soundcloud.com", "pinterest.com",
  "pin.it", "threads.net", "threads.com", "bilibili.com", "b23.tv", "rumble.com",
  "kick.com", "streamable.com", "vk.com", "vk.video", "linkedin.com"
];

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
  } catch {}
  return "other";
}

async function exportNetscapeCookies(url) {
  const seen = new Map();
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

async function appendLocalHistory(items) {
  const data = await chrome.storage.local.get({ ms_history: [] });
  const updated = [...items, ...data.ms_history].slice(0, 100);
  await chrome.storage.local.set({ ms_history: updated });
}

async function pollContextJob(jobId) {
  const timer = setInterval(async () => {
    try {
      const r = await fetch(`${BRIDGE_URL}/api/jobs/${jobId}`);
      if (!r.ok) {
        clearInterval(timer);
        setBadge("", "#3b6ef6");
        return;
      }
      const job = await r.json();
      if (job.status === "running" || job.status === "queued") {
        setBadge(`${job.percent || 0}%`, "#3b6ef6");
      } else if (job.status === "done") {
        clearInterval(timer);
        setBadge("OK", "#10b981");
        setTimeout(() => setBadge("", "#3b6ef6"), 4000);
        const now = new Date().toISOString().slice(0, 16).replace("T", " ");
        const entries = (job.files || []).map((f) => ({
          label: f.label,
          path: f.path,
          title: job.title || "",
          created_at: now
        }));
        if (entries.length) await appendLocalHistory(entries);
        notify("Media Studio — Download Complete", `Saved: ${job.title || "Media"}`);
      } else if (job.status === "error") {
        clearInterval(timer);
        setBadge("ERR", "#ef4444");
        setTimeout(() => setBadge("", "#3b6ef6"), 5000);
        notify("Media Studio — Download Failed", job.error || "Unknown error");
      }
    } catch {
      clearInterval(timer);
      setBadge("", "#3b6ef6");
    }
  }, 800);
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const targetUrl = info.srcUrl || info.linkUrl || info.pageUrl || (tab && tab.url) || "";
  if (!targetUrl.startsWith("http")) return;

  const mode = info.menuItemId === "ms_dl_audio"
    ? "audio"
    : info.menuItemId === "ms_dl_both"
      ? "both"
      : "video";

  try {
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
        embed_metadata: s.embed_metadata !== false,
        sponsorblock_remove: Boolean(s.sponsorblock)
      })
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || `Bridge HTTP ${resp.status}`);
    }
    const { job_id } = await resp.json();
    pollContextJob(job_id);
  } catch (err) {
    setBadge("OFF", "#ef4444");
    setTimeout(() => setBadge("", "#3b6ef6"), 4000);
    notify(
      "Media Studio Bridge Offline",
      "Start companion/start_bridge.bat (python bridge.py) to enable background downloads."
    );
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "getCookiesForUrl") {
    exportNetscapeCookies(msg.url).then((cookiesTxt) => sendResponse({ cookiesTxt }));
    return true;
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
  if (msg.type === "sniffPageMedia") {
    chrome.scripting.executeScript({
      target: { tabId: msg.tabId },
      func: () => {
        const found = [];
        const add = (u, kind) => {
          if (u && typeof u === "string" && u.startsWith("http") && !found.some((x) => x.url === u)) {
            found.push({ url: u, kind });
          }
        };
        document.querySelectorAll("video, audio").forEach((el) => {
          add(el.currentSrc || el.src, el.tagName.toLowerCase());
          el.querySelectorAll("source").forEach((s) => add(s.src, el.tagName.toLowerCase()));
        });
        return found.slice(0, 15);
      }
    }).then((results) => {
      sendResponse({ media: (results && results[0] && results[0].result) || [] });
    }).catch(() => sendResponse({ media: [] }));
    return true;
  }
});
