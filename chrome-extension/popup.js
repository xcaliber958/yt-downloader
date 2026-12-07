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

let bannerDismissed = false;

function isDirectDownloadableUrl(rawUrl) {
  if (!rawUrl || !rawUrl.startsWith("http")) return false;
  const lower = rawUrl.toLowerCase().split("#")[0];
  const pathOnly = lower.split("?")[0];
  if (lower.includes(".m3u8") || lower.includes(".mpd")) return false;
  if (/\.(mp4|webm|mov|m4v|mp3|m4a|aac|flac|opus|ogg|wav)$/.test(pathOnly)) return true;
  return lower.includes("cdninstagram.com/") || lower.includes("fbcdn.net/") || lower.includes("video.twimg.com/");
}

async function checkBridge(allowWake = false) {
  const pill = $("bridge-pill");
  const banner = $("bridge-banner");
  try {
    const res = await new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { type: "getBridgeStatus", allowWake: Boolean(allowWake) },
        (resp) => resolve(chrome.runtime.lastError ? { ok: false } : (resp || { ok: false }))
      );
    });
    if (!res || !res.ok || !res.data) throw new Error();
    const data = res.data;

    const wasOffline = !bridgeOnline;
    bridgeOnline = true;
    pill.textContent = data.auto_exit_seconds > 0
      ? `Pro Auto (${data.site_count})`
      : `Pro Engine (${data.site_count})`;
    pill.className = "bridge-pill online";
    banner.classList.add("hidden");
    if (!$("inp-output-dir").value.trim()) {
      $("inp-output-dir").value = data.default_output_dir;
      lastOutputDir = data.default_output_dir;
    }
    if (wasOffline && $("url-input").value.trim() && !lastInspectedUrl) {
      if (detectPlatform($("url-input").value) !== "other") fetchInfo(true);
    }
    return true;
  } catch {
    bridgeOnline = false;
    pill.textContent = "Browser Mode";
    pill.className = "bridge-pill offline";
    if (!bannerDismissed) banner.classList.remove("hidden");
    return false;
  }
}

function startBridgeWatcher() {
  if (bridgeWatchTimer) {
    clearInterval(bridgeWatchTimer);
    bridgeWatchTimer = null;
  }
  // Keep Browser Mode zero-server and silent; user can wake on-demand via Wake Pro, pill click, or action button.
}

async function refreshSniffCount(tabId) {
  if (!tabId) return;
  chrome.runtime.sendMessage({ type: "getNetworkStreams", tabId }, (resp) => {
    const count = (resp && resp.streams && resp.streams.length) || 0;
    const btn = $("btn-sniff");
    btn.textContent = count > 0 ? `Sniff (${count})` : "Sniff";
    btn.classList.toggle("has-streams", count > 0);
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
  syncModeControls();
  syncExtraControls();
  syncLocalControls();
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
    const labelSpan = document.createElement("span");
    labelSpan.className = "sniff-item-url";
    labelSpan.title = fullPath;
    labelSpan.textContent = `[${entry.created_at || ""} • ${entry.label || "File"}] ${fileName}`;

    const btns = document.createElement("div");
    btns.className = "row-compact";

    const isAudioPreview = /\.(mp3|m4a|wav|flac|opus|aac|ogg)$/i.test(fileName);
    const isVideoPreview = /\.(mp4|webm|mkv|mov)$/i.test(fileName);

    if (isAudioPreview || isVideoPreview) {
      const prevBtn = document.createElement("button");
      prevBtn.className = "btn mini-act";
      prevBtn.textContent = "Preview";
      prevBtn.onclick = (e) => {
        e.stopPropagation();
        openInlinePreview(fullPath, fileName, isAudioPreview);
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
      fetch(`${BRIDGE_URL}/api/open-file`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: fullPath })
      });
    };

    const folderBtn = document.createElement("button");
    folderBtn.className = "btn";
    folderBtn.textContent = "Folder";
    folderBtn.onclick = (e) => {
      e.stopPropagation();
      fetch(`${BRIDGE_URL}/api/open-folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: fullPath })
      });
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
  au.pause();
  vid.pause();
  au.removeAttribute("src");
  vid.removeAttribute("src");
  au.classList.add("hidden");
  vid.classList.add("hidden");
  bar.classList.add("hidden");
}

function openInlinePreview(filePath, fileName, isAudio) {
  if (!bridgeOnline) return showToast("Start companion bridge to preview files.");
  const bar = $("export-player-bar");
  const au = $("preview-audio");
  const vid = $("preview-video");
  au.pause();
  vid.pause();

  const streamUrl = `${BRIDGE_URL}/api/stream?path=${encodeURIComponent(filePath)}`;
  $("preview-title").textContent = fileName;
  if (isAudio) {
    vid.classList.add("hidden");
    au.classList.remove("hidden");
    au.src = streamUrl;
    au.play().catch(() => {});
  } else {
    au.classList.add("hidden");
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
}

async function fetchInfo(silent = false) {
  const url = $("url-input").value.trim();
  if (!url) {
    if (!silent) showToast("Enter a URL first.");
    return;
  }
  if (!bridgeOnline) {
    if (!silent) showToast("Start companion/start_bridge.bat first.");
    return;
  }
  lastInspectedUrl = url;
  $("info-preview").classList.add("hidden");
  $("info-skeleton").classList.remove("hidden");
  setStatus(-1, "Inspecting URL...");
  try {
    const cookies_txt = await getCookiesFor(url);
    const resp = await fetch(`${BRIDGE_URL}/api/info`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, cookies_txt })
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "Info failed");

    $("info-skeleton").classList.add("hidden");
    $("info-preview").classList.remove("hidden");
    $("info-title").textContent = data.title;
    $("info-sub").textContent = `${data.uploader || "Creator"} • ${(data.formats || []).length} formats`;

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
    setStatus(0, "Info loaded");
    appendLog(`Inspected: ${data.title} (${(data.formats || []).length} formats)`);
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
  await fetch(`${BRIDGE_URL}/api/open-folder`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: path || lastOutputDir })
  }).catch(() => {});
}

async function startDownload(overrideUrl, overrideMode, overrides = {}) {
  const url = (overrideUrl || $("url-input").value).trim();
  if (!url) {
    showToast("Please enter a URL.");
    return;
  }
  if (!bridgeOnline) {
    await checkBridge(true);
  }
  if (!bridgeOnline) {
    if (isDirectDownloadableUrl(url)) {
      setStatus(50, "Downloading via Chrome...");
      chrome.runtime.sendMessage({ type: "browserDirectDownload", url }, (resp) => {
        if (resp && resp.ok) {
          setStatus(100, "Saved via Chrome Downloads");
          showToast(`Saved in Chrome: ${(resp.name || "Media").slice(0, 32)}`);
        } else {
          setStatus(0, "Ready");
          showToast(`Chrome download failed: ${(resp && resp.error) || "Blocked"}`);
        }
      });
      return;
    }
    showToast("Try Sniff for direct video, or run 1-time companion/setup_auto_launch.bat");
    return;
  }
  await saveSettings();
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
  if (!bridgeOnline) return showToast("Start companion bridge first.");
  const query = $("inp-search").value.trim();
  if (!query) return showToast("Type a search term first.");
  setStatus(-1, `Searching '${query}'...`);
  try {
    const limit = parseInt($("sel-search-limit").value, 10) || 10;
    const resp = await fetch(`${BRIDGE_URL}/api/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, limit })
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "Search failed");
    searchResults = data.results || [];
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
  if (!bridgeOnline) return showToast("Start companion bridge first.");
  await saveSettings();
  await persistBatchQueue();
  const urls = $("inp-batch-urls").value
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith("#"));
  if (!urls.length) return showToast("Paste at least one URL.");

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

async function startExtract() {
  if (!bridgeOnline) return showToast("Start companion bridge first.");
  await saveSettings();
  const picker = $("inp-local-file");
  const pathVal = $("inp-local-path").value.trim();
  const picked = picker.files && picker.files[0];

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

function handlePickedLocalFile(file) {
  if (!file) return;
  const dt = new DataTransfer();
  dt.items.add(file);
  $("inp-local-file").files = dt.files;
  $("inp-local-path").value = file.name;
  $("local-file-label").textContent = `Selected for Upload: ${file.name} (${(file.size / (1024 * 1024)).toFixed(2)} MB)`;
}

function syncFromTab(tab) {
  if (!tab) return;
  refreshSniffCount(tab.id);
  const url = (tab.url || "").trim();
  if (!url.startsWith("http") || document.activeElement === $("url-input")) return;
  if ($("url-input").value.trim() === url) return;
  $("url-input").value = url;
  updateBadge(url);
  if (bridgeOnline && detectPlatform(url) !== "other") {
    fetchInfo(true);
  }
}

async function init() {
  const isStudio = new URLSearchParams(location.search).get("studio") === "1";
  if (isStudio) {
    document.body.classList.add("studio-mode");
  }

  const bootData = await chrome.storage.local.get({ ms_banner_dismissed: false });
  bannerDismissed = Boolean(bootData.ms_banner_dismissed);

  await loadSettingsAndHistory();
  checkBridge(true).then((ok) => {
    if (ok) reconnectActiveJob();
  });
  startBridgeWatcher();

  // Auto-load current Chrome tab URL & live captured stream badge count
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs && tabs[0]) syncFromTab(tabs[0]);
  });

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

  // Native Folder & Local File Pickers
  $("btn-pick-folder").onclick = async () => {
    if (!bridgeOnline) return showToast("Start companion bridge to browse folders.");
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
    if (!bridgeOnline) return showToast("Start companion bridge for fast disk file picker.");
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

  $("btn-browse-merge-audio").onclick = async () => {
    if (!bridgeOnline) return showToast("Start companion bridge to browse audio file.");
    const r = await fetch(`${BRIDGE_URL}/api/pick-file`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Select Audio Track to Merge", kind: "audio" })
    });
    const data = await r.json().catch(() => ({}));
    if (data.path) $("inp-merge-audio").value = data.path;
  };

  // Browser Mode / On-Demand Pro Wake Helper Actions
  $("btn-retry-bridge").onclick = async () => {
    const ok = await checkBridge(true);
    showToast(ok ? "Pro Engine active (auto-exits on idle)!" : "Run companion\\setup_auto_launch.bat once for on-demand Pro Engine.");
  };
  $("btn-copy-bridge").onclick = () => {
    navigator.clipboard.writeText("chrome-extension\\companion\\setup_auto_launch.bat");
    showToast("Copied setup_auto_launch.bat path");
  };
  $("btn-dismiss-banner").onclick = async () => {
    bannerDismissed = true;
    $("bridge-banner").classList.add("hidden");
    await chrome.storage.local.set({ ms_banner_dismissed: true });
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

  $("bridge-pill").onclick = () => checkBridge(true);

  // Supported Sites modal (live server-side search across all 1,752+ sites)
  $("btn-sites").onclick = () => {
    if (!bridgeOnline) return showToast("Start companion bridge to browse 1750+ sites.");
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
