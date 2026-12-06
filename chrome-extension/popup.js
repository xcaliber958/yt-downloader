const BRIDGE_URL = "http://127.0.0.1:17420";

const PLATFORM_BADGE_STYLES = {
  youtube: ["YouTube", "#7f1d1d", "#fecaca"],
  instagram: ["Instagram", "#831843", "#fbcfe8"],
  facebook: ["Facebook", "#1d4ed8", "#dbeafe"],
  tiktok: ["TikTok", "#115e59", "#99f6e4"],
  twitter: ["X / Twitter", "#1e293b", "#f1f5f9"],
  reddit: ["Reddit", "#9a3412", "#fed7aa"],
  vimeo: ["Vimeo", "#0369a1", "#bae6fd"],
  twitch: ["Twitch", "#581c87", "#e9d5ff"],
  dailymotion: ["Dailymotion", "#1e3a8a", "#bfdbfe"],
  soundcloud: ["SoundCloud", "#9a3412", "#ffedd5"],
  pinterest: ["Pinterest", "#991b1b", "#fecaca"],
  threads: ["Threads", "#27272a", "#f4f4f5"],
  bilibili: ["Bilibili", "#0369a1", "#e0f2fe"],
  linkedin: ["LinkedIn", "#1e40af", "#dbeafe"],
  snapchat: ["Snapchat", "#854d0e", "#fef08a"],
  rumble: ["Rumble", "#166534", "#dcfce7"],
  kick: ["Kick", "#15803d", "#bbf7d0"],
  streamable: ["Streamable", "#1d4ed8", "#dbeafe"],
  vk: ["VK Video", "#1e3a8a", "#dbeafe"],
  other: ["Supported URL", "#1e3a8a", "#bfdbfe"]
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
  ["snapchat", ["snapchat.com", "t.snapchat.com"]],
  ["rumble", ["rumble.com"]],
  ["kick", ["kick.com"]],
  ["streamable", ["streamable.com"]],
  ["vk", ["vk.com", "vk.video", "vkvideo.ru"]]
];

let selectedMode = "video";
let selectedLocalAction = "audio";
let activeJobId = null;
let pollTimer = null;
let autoInfoTimer = null;
let lastInspectedUrl = "";
let lastOutputDir = "";
let searchResults = [];
let selectedSearchIdx = -1;
let allSites = [];
let bridgeOnline = false;

const $ = (id) => document.getElementById(id);

function detectPlatform(rawUrl) {
  try {
    const u = rawUrl.includes("://") ? rawUrl : `https://${rawUrl}`;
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
    badge.style.background = "#1b2232";
    badge.style.color = "#8b95ad";
    return;
  }
  const [label, bg, fg] = PLATFORM_BADGE_STYLES[detectPlatform(cleaned)] || PLATFORM_BADGE_STYLES.other;
  badge.textContent = label;
  badge.style.background = bg;
  badge.style.color = fg;
}

function setStatus(pct, msg) {
  $("status-text").textContent = msg;
  $("percent-pill").textContent = pct < 0 ? "..." : `${pct}%`;
  $("progress-fill").style.width = pct < 0 ? "65%" : `${pct}%`;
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
  document.querySelectorAll(".page").forEach((p) => p.classList.remove("active"));
  $(`page-${name}`).classList.add("active");
  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.page === name);
  });
}

async function checkBridge() {
  const pill = $("bridge-pill");
  try {
    const r = await fetch(`${BRIDGE_URL}/api/status`);
    if (!r.ok) throw new Error();
    const data = await r.json();
    bridgeOnline = true;
    pill.textContent = `● Bridge Ready (${data.site_count} sites)`;
    pill.className = "bridge-pill online";
    if (!$("inp-output-dir").value.trim()) {
      $("inp-output-dir").value = data.default_output_dir;
      lastOutputDir = data.default_output_dir;
    }
  } catch {
    bridgeOnline = false;
    pill.textContent = "● Bridge Offline (Click for info)";
    pill.className = "bridge-pill offline";
  }
}

async function getCookiesFor(url) {
  if (!$("chk-chrome-cookies").checked) return "";
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "getCookiesForUrl", url }, (resp) => {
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
  $("inp-local-start").disabled = !isVideo;
  $("inp-local-duration").disabled = !isVideo;
  $("chk-keep-audio").disabled = !isVideo;
  $("inp-thumb-ts").disabled = !isThumb;
  $("sel-convert-fmt").disabled = !isConvert;
  $("sel-convert-height").disabled = !isConvert;
  $("inp-merge-audio").disabled = !isMerge;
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
    use_chrome_cookies: $("chk-chrome-cookies").checked
  };
  await chrome.storage.local.set({ ms_settings });
}

async function loadSettingsAndHistory() {
  const data = await chrome.storage.local.get({ ms_settings: {}, ms_history: [] });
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

  renderHistory(data.ms_history || []);
  syncModeControls();
  syncLocalControls();
}

function renderHistory(items) {
  const box = $("exports-list");
  if (!items.length) {
    box.innerHTML = '<div class="empty-hint">No exports yet.</div>';
    return;
  }
  box.innerHTML = "";
  items.forEach((entry) => {
    const row = document.createElement("div");
    row.className = "list-item";
    row.innerHTML = `<span title="${entry.path}">[${entry.created_at || ""} • ${entry.label}] ${entry.path}</span>`;
    const btns = document.createElement("div");
    btns.className = "row-compact";

    const playBtn = document.createElement("button");
    playBtn.className = "btn";
    playBtn.textContent = "Play";
    playBtn.onclick = (e) => {
      e.stopPropagation();
      fetch(`${BRIDGE_URL}/api/open-file`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: entry.path })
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
        body: JSON.stringify({ path: entry.path })
      });
    };

    btns.appendChild(playBtn);
    btns.appendChild(folderBtn);
    row.appendChild(btns);
    box.appendChild(row);
  });
}

async function addHistoryEntries(entries) {
  const data = await chrome.storage.local.get({ ms_history: [] });
  const updated = [...entries, ...data.ms_history].slice(0, 100);
  await chrome.storage.local.set({ ms_history: updated });
  renderHistory(updated);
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

    $("info-preview").classList.remove("hidden");
    $("info-title").textContent = data.title;
    const plTxt = data.is_playlist ? ` • Playlist (${data.entry_count})` : "";
    const resTxt = (data.available_resolutions || []).slice(0, 5).join(", ") || "default";
    $("info-sub").textContent = `${data.uploader} • ${data.duration_text}${plTxt} • ${resTxt}`;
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
    setStatus(0, "Info loaded");
    appendLog(`Inspected: ${data.title} (${(data.formats || []).length} formats)`);
  } catch (err) {
    setStatus(0, "Ready");
    if (!silent) showToast(`Info failed: ${err.message}`);
  }
}

function setBusy(busy) {
  $("btn-start-download").disabled = busy;
  $("btn-start-batch").disabled = busy;
  $("btn-start-extract").disabled = busy;
  $("btn-cancel").classList.toggle("hidden", !busy);
}

function pollJob(jobId) {
  activeJobId = jobId;
  if (pollTimer) clearInterval(pollTimer);
  let lastLogCount = 0;

  pollTimer = setInterval(async () => {
    try {
      const r = await fetch(`${BRIDGE_URL}/api/jobs/${jobId}`);
      if (!r.ok) return;
      const job = await r.json();
      setStatus(job.percent || 0, job.message || "Working...");

      const logs = job.logs || [];
      while (lastLogCount < logs.length) {
        appendLog(logs[lastLogCount++]);
      }

      if (job.status === "done" || job.status === "error") {
        clearInterval(pollTimer);
        activeJobId = null;
        setBusy(false);

        if (job.status === "done") {
          lastOutputDir = job.output_dir || lastOutputDir;
          const now = new Date().toISOString().slice(0, 16).replace("T", " ");
          const entries = (job.files || []).map((f) => ({
            label: f.label,
            path: f.path,
            title: job.title || "",
            created_at: now
          }));
          if (entries.length) await addHistoryEntries(entries);
          showToast(`Saved: ${(job.title || "Media").slice(0, 36)}`, "Open Folder", () => openFolder(lastOutputDir));
        } else {
          showToast(`Error: ${(job.error || "Failed").slice(0, 60)}`);
        }
      }
    } catch {
      clearInterval(pollTimer);
      setBusy(false);
    }
  }, 500);
}

async function openFolder(path) {
  await fetch(`${BRIDGE_URL}/api/open-folder`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: path || lastOutputDir })
  }).catch(() => {});
}

async function startDownload(overrideUrl, overrideMode) {
  if (!bridgeOnline) {
    showToast("Bridge offline — run companion/start_bridge.bat");
    return;
  }
  const url = (overrideUrl || $("url-input").value).trim();
  if (!url) {
    showToast("Please enter a URL.");
    return;
  }
  await saveSettings();
  setBusy(true);
  setStatus(0, "Starting download...");
  const cookies_txt = await getCookiesFor(url);

  const payload = {
    url,
    mode: overrideMode || selectedMode,
    quality: $("sel-quality").value,
    format_id: $("sel-format-id").value || null,
    video_container: $("sel-container").value,
    audio_format: $("sel-audio-fmt").value,
    audio_bitrate: $("sel-audio-bitrate").value,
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
    const resp = await fetch(`${BRIDGE_URL}/api/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, limit: 10 })
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "Search failed");
    searchResults = data.results || [];
    selectedSearchIdx = -1;
    const box = $("search-results");
    if (!searchResults.length) {
      box.innerHTML = '<div class="empty-hint">No results found.</div>';
    } else {
      box.innerHTML = "";
      searchResults.forEach((hit, idx) => {
        const div = document.createElement("div");
        div.className = "list-item";
        div.textContent = `[${hit.duration_text}] ${hit.title} — ${hit.channel}`;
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
  const urls = $("inp-batch-urls").value
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith("#"));
  if (!urls.length) return showToast("Paste at least one URL.");

  setBusy(true);
  setStatus(0, `Starting batch (${urls.length} URLs)...`);
  const cookies_txt = await getCookiesFor(urls[0]);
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
        return showToast("Choose a file or enter a local file path.");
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

async function init() {
  if (new URLSearchParams(location.search).get("studio") === "1") {
    document.body.classList.add("studio-mode");
  }

  await loadSettingsAndHistory();
  await checkBridge();

  // Auto-load current Chrome tab URL
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const active = tabs && tabs[0];
    if (active && active.url && active.url.startsWith("http")) {
      $("url-input").value = active.url;
      updateBadge(active.url);
      if (bridgeOnline && detectPlatform(active.url) !== "other") {
        fetchInfo(true);
      }
    }
  });

  // Navigation
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.onclick = () => switchPage(btn.dataset.page);
  });

  // Download Mode cards
  document.querySelectorAll("#dl-mode-grid .mode-card").forEach((card) => {
    card.onclick = () => {
      selectedMode = card.dataset.mode;
      document.querySelectorAll("#dl-mode-grid .mode-card").forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
      syncModeControls();
    };
  });

  // Local Extractor cards
  document.querySelectorAll("#local-op-grid .mode-card").forEach((card) => {
    card.onclick = () => {
      selectedLocalAction = card.dataset.action;
      document.querySelectorAll("#local-op-grid .mode-card").forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
      syncLocalControls();
    };
  });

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

  $("btn-use-tab").onclick = () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const u = tabs && tabs[0] && tabs[0].url;
      if (u && u.startsWith("http")) {
        $("url-input").value = u;
        updateBadge(u);
        fetchInfo(true);
      }
    });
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
          return showToast("No direct <video>/<audio> elements found on this page.");
        }
        box.innerHTML = "";
        media.forEach((m) => {
          const item = document.createElement("div");
          item.className = "sniff-item";
          item.textContent = `[${m.kind.toUpperCase()}] ${m.url.slice(0, 72)}`;
          item.onclick = () => {
            $("url-input").value = m.url;
            updateBadge(m.url);
            box.classList.add("hidden");
          };
          box.appendChild(item);
        });
        box.classList.remove("hidden");
      });
    });
  };

  $("btn-fetch-info").onclick = () => fetchInfo(false);
  $("btn-start-download").onclick = () => startDownload();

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
  $("btn-grab-tabs").onclick = () => {
    chrome.runtime.sendMessage({ type: "getMediaTabs" }, (resp) => {
      const urls = (resp && resp.urls) || [];
      if (!urls.length) return showToast("No open YouTube/IG/FB/TikTok/X tabs found.");
      $("inp-batch-urls").value = urls.join("\n");
      showToast(`Imported ${urls.length} open media tab(s)`);
    });
  };
  $("btn-clear-batch").onclick = () => { $("inp-batch-urls").value = ""; };
  $("btn-start-batch").onclick = startBatch;

  // Local Extractor
  $("btn-pick-local").onclick = () => $("inp-local-file").click();
  $("inp-local-file").onchange = () => {
    const f = $("inp-local-file").files && $("inp-local-file").files[0];
    if (f) {
      $("inp-local-path").value = f.name;
      $("local-file-label").textContent = `Selected: ${f.name} (${(f.size / (1024 * 1024)).toFixed(2)} MB)`;
    }
  };
  $("btn-start-extract").onclick = startExtract;

  // Exports & Logs
  $("btn-clear-history").onclick = async () => {
    await chrome.storage.local.set({ ms_history: [] });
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
  $("btn-popout").onclick = () => {
    chrome.windows.create({
      url: chrome.runtime.getURL("popup.html?studio=1"),
      type: "popup",
      width: 960,
      height: 760
    });
  };

  $("bridge-pill").onclick = () => {
    if (!bridgeOnline) {
      showToast("Run: python chrome-extension/companion/bridge.py");
      checkBridge();
    }
  };

  // Supported Sites modal
  $("btn-sites").onclick = async () => {
    if (!bridgeOnline) return showToast("Start companion bridge to browse 1750+ sites.");
    $("sites-modal").classList.remove("hidden");
    const r = await fetch(`${BRIDGE_URL}/api/sites`);
    const data = await r.json();
    allSites = data.sites || [];
    $("sites-title").textContent = `${data.total} Supported Sites`;
    renderSites("");
  };
  $("btn-close-sites").onclick = () => $("sites-modal").classList.add("hidden");
  $("inp-sites-filter").oninput = (e) => renderSites(e.target.value);
}

function renderSites(q) {
  const cleaned = q.trim().toLowerCase();
  const matches = cleaned ? allSites.filter((s) => s.toLowerCase().includes(cleaned)) : allSites;
  const box = $("sites-list");
  box.innerHTML = "";
  matches.slice(0, 200).forEach((s) => {
    const div = document.createElement("div");
    div.className = "list-item";
    div.textContent = s;
    box.appendChild(div);
  });
}

document.addEventListener("DOMContentLoaded", init);
