import {Charts, closestFrame, frameAt, node} from "./charts.js";

const $ = selector => document.querySelector(selector);
const shapes = {
  refresh: '<path d="M20 7v5h-5M4 17v-5h5M6.1 7.5A7 7 0 0 1 18.8 8l1.2 4M4 12l1.2 4a7 7 0 0 0 12.7.5"/>',
  search: '<circle cx="10.8" cy="10.8" r="5.7"/><path d="m15 15 4.2 4.2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.6 1.5"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
  activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  play: '<path d="M8 5v14l11-7Z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M9 5v14M15 5v14" stroke-width="3"/>',
  back: '<path d="M6 6v12m12-12-9 6 9 6Z"/>',
  forward: '<path d="M18 6v12M6 6l9 6-9 6Z"/>',
  database: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12a7 3 0 0 0 14 0V6M5 12a7 3 0 0 0 14 0"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  up: '<path d="M12 19V5m-5 5 5-5 5 5"/>',
};

function icon(name) {
  const template = document.createElement("template");
  template.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name]}</svg>`;
  return template.content.firstChild;
}

for (const element of document.querySelectorAll("[data-icon]")) element.prepend(icon(element.dataset.icon));

const palette = ["#2d5ae9", "#009572", "#e0543c", "#8b54cc", "#bd7900", "#287eab",
  "#bc427f", "#57731a", "#79654a", "#6167ae"];

const state = {
  sources: [],
  episodes: [],
  selected: new Map(),
  active: null,
};
const catalog = $("#catalog");
const search = $("#search");
const legend = $("#legend");
const notice = $("#notice");
const seek = $("#seek");
const speed = $("#speed");
const play = $("#play");
const transport = $("#transport");
const player = $("#cameras");
const episodePicker = $("#playback-episode");
const refreshButton = $("#refresh");
const directoryButton = $("#choose-directory");
const directoryDialog = $("#directory-dialog");
const directoryInput = $("#directory-path");
const directoryList = $("#directory-list");
const directoryStatus = $("#directory-status");
const parentDirectory = $("#parent-directory");
const recentDirectory = $("#recent-directory");
const defaultDirectory = $("#default-directory");
const openDirectory = $("#open-directory");
const signalInputs = Array.from(document.querySelectorAll(".signals input"));
const signalStorageKey = "rsr-visualize/visible-signals";
const charts = new Charts($("#charts"), (time, dragging) => {
  if (dragging || playback.mode === "paused") seekAtTime(time);
});
const playback = {data: null, items: [], index: null, time: 0, mode: "paused", sequence: 0, raf: 0};
let requests = new Map();
let chartsSequence = 0;
let activeSequence = 0;
let directorySequence = 0;
let directoryAction = null;
const directoryStorageKey = "rsr-visualize/directories";
const preferences = readDirectoryPreferences();
let currentDirectory = preferences.current;
let recentDirectories = preferences.recent;

async function api(url, options = {}) {
  const response = await fetch(url, {cache: "no-store", ...options});
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `读取失败 (${response.status})`);
  return body;
}

function episodeData(id) {
  if (!requests.has(id)) {
    const promise = api(`/api/episodes/${id}`).catch(error => {
      if (requests.get(id) === promise) requests.delete(id);
      throw error;
    });
    requests.set(id, promise);
  }
  return requests.get(id);
}

function seconds(value) {
  return `${value.toFixed(2)} s`;
}

function decorate(episode) {
  const slot = state.selected.get(episode.id) ?? 0;
  const hue = ((slot - palette.length) * 137.508) % 360;
  const multiSource = state.sources.length > 1;
  const source = multiSource ? state.sources.find(item => item.id === episode.source)?.name : "";
  return {
    color: palette[slot] ?? `hsl(${hue} 70% 40%)`,
    label: source ? `${source} / ${episode.label}` : episode.label,
  };
}

function dot(color) {
  const element = node("i", "series-dot");
  element.style.setProperty("--series-color", color);
  return element;
}

function report(message) {
  notice.textContent = message;
  notice.hidden = !message;
}

function renderCatalog() {
  const focus = document.activeElement?.dataset.episodeControl;
  const term = search.value.trim().toLowerCase();
  catalog.replaceChildren();
  let visible = 0;
  for (const source of state.sources) {
    const episodes = state.episodes.filter(episode =>
      episode.source === source.id && (!term || `${source.name} ${episode.name}`.toLowerCase().includes(term)));
    if (term && !episodes.length) continue;
    const group = node("section", "source-group");
    const heading = node("h3", "source-head");
    heading.title = source.path;
    heading.append(icon("folder"), node("span", "source-name", source.name),
      node("span", "source-format", source.format));
    group.append(heading);
    if (source.error) group.append(node("div", "source-error", source.error));
    for (const episode of episodes) {
      const ready = episode.status === "ready";
      const active = episode.id === state.active;
      const checked = state.selected.has(episode.id);
      const row = node("div", `episode-row ${ready ? "ready" : "unavailable"}${active ? " active" : ""}`);
      row.title = ready ? episode.name : `${episode.name} · ${episode.reason}`;
      if (ready) {
        const box = node("input", "check");
        box.type = "checkbox";
        box.checked = checked;
        box.dataset.episodeControl = `compare-${episode.id}`;
        box.setAttribute("aria-label", `叠加 ${decorate(episode).label}`);
        box.addEventListener("change", () => setComparison(episode.id, box.checked));
        const open = node("button", "episode-select");
        open.type = "button";
        open.dataset.episodeControl = `play-${episode.id}`;
        open.setAttribute("aria-label", `查看 ${decorate(episode).label}`);
        if (active) open.setAttribute("aria-current", "true");
        if (checked) open.append(dot(decorate(episode).color));
        open.append(node("span", "episode-name", episode.label), node("span", "episode-meta", seconds(episode.duration)));
        open.addEventListener("click", () => {
          if (!checked) setComparison(episode.id, true, true);
          else if (!active) void showEpisode(episode.id);
        });
        row.append(box, open);
      } else {
        const description = node("div", "episode-select episode-unavailable");
        description.append(node("span", "episode-name", episode.label),
          node("span", "episode-meta", episode.status === "pending" ? "待发布" : "读取失败"));
        row.append(icon("clock"), description);
      }
      group.append(row);
    }
    visible += episodes.length;
    catalog.append(group);
  }
  if (!state.sources.length || (term && !visible)) {
    catalog.append(node("p", "muted", term ? "未找到匹配的 Episode。" : "点「切换目录」打开数据。"));
  }
  if (focus) catalog.querySelector(`[data-episode-control="${focus}"]`)?.focus({preventScroll: true});
  const ready = state.episodes.filter(episode => episode.status === "ready").length;
  $("#sidebar-summary").replaceChildren(icon("database"), node("span", "",
    `${ready} / ${state.episodes.length} 条可用 · 已叠加 ${state.selected.size} 条`));
}

function selectedEpisodes() {
  return state.episodes.filter(episode => state.selected.has(episode.id));
}

function renderSelection() {
  renderCatalog();
  const selected = selectedEpisodes();
  episodePicker.replaceChildren(...selected.map(episode => new Option(decorate(episode).label, episode.id)));
  if (!selected.length) episodePicker.add(new Option("未选择", ""));
  episodePicker.value = state.active ?? "";
  episodePicker.disabled = !selected.length;
}

function setComparison(id, enabled, replaceActive = false) {
  if (enabled) {
    if (replaceActive) state.selected.delete(state.active);
    const used = new Set(state.selected.values());
    let slot = 0;
    while (used.has(slot)) slot++;
    state.selected.set(id, slot);
  } else {
    state.selected.delete(id);
  }
  const active = replaceActive ? id : selectedActive();
  if (active !== state.active) void showEpisode(active);
  else renderSelection();
  void drawComparison();
}

function selectedActive() {
  return state.selected.has(state.active) ? state.active : (selectedEpisodes()[0]?.id ?? null);
}

async function drawComparison() {
  const sequence = ++chartsSequence;
  const selected = selectedEpisodes();
  legend.replaceChildren();
  for (const episode of selected) {
    const {color, label} = decorate(episode);
    const button = node("button", "legend-item");
    button.type = "button";
    button.title = `移出叠加 · ${label}`;
    button.setAttribute("aria-label", `移出叠加 ${label}`);
    button.append(dot(color), node("span", "", label), node("span", "legend-close", "×"));
    button.addEventListener("click", () => setComparison(episode.id, false));
    legend.append(button);
  }
  if (!selected.length) {
    legend.textContent = "未选择 Episode";
    charts.render([], visibleSignals(), decorate, "在左侧勾选 Episode 以叠加关节轨迹。");
    return;
  }
  const results = await Promise.allSettled(selected.map(episode => episodeData(episode.id)));
  if (sequence !== chartsSequence) return;
  const episodes = results.filter(result => result.status === "fulfilled").map(result => result.value);
  if (episodes.length !== selected.length) report("部分已选 Episode 读取失败，请刷新数据后重试。");
  charts.render(episodes, visibleSignals(), decorate, episodes.length ? "" : "已选 Episode 暂时无法读取。");
}

function visibleSignals() {
  return new Set(signalInputs.filter(input => input.checked).map(input => input.value));
}

function renderPlayButton() {
  const running = playback.mode !== "paused";
  play.replaceChildren(icon(running ? "pause" : "play"));
  play.setAttribute("aria-label", running ? "暂停" : "播放");
  play.disabled = !playback.items.length;
  play.classList.toggle("preparing", playback.mode === "preparing");
}

function showFrame() {
  const {data, items, index} = playback;
  if (!data) return;
  for (const {image, video, camera} of items) {
    if (video.hidden) image.src = `${camera.frameUrl}?index=${index}`;
  }
}

function renderPosition() {
  const {data, index} = playback;
  if (!data) return;
  seek.value = index;
  seek.style.setProperty("--progress", `${100 * index / Math.max(1, data.times.length - 1)}%`);
  $("#time-readout").textContent = `${data.times[index].toFixed(3)} / ${data.duration.toFixed(3)} s`;
  $("#frame-readout").textContent = `${index + 1} / ${data.frameCount} 帧`;
  $("#frame-readout").title = `记录 idx = ${data.indices[index]} · ${data.clock}`;
  $("#step-back").disabled = index === 0;
  $("#step-forward").disabled = index >= data.times.length - 1;
  showFrame();
  charts.setTime(data.times[index]);
}

function pause(showCurrent = true) {
  playback.sequence++;
  const previousMode = playback.mode;
  playback.mode = "paused";
  cancelAnimationFrame(playback.raf);
  for (const {video, message} of playback.items) {
    video.pause();
    video.hidden = true;
    if (message.dataset.kind === "loading") message.hidden = true;
  }
  if (showCurrent && previousMode !== "paused") showFrame();
  renderPlayButton();
}

function seekTo(index, time) {
  const data = playback.data;
  if (!data) return;
  const next = Math.min(data.times.length - 1, Math.max(0, index));
  playback.time = time ?? data.times[next];
  if (playback.mode === "paused" && playback.index === next) return;
  if (playback.mode !== "paused") pause(false);
  playback.index = next;
  renderPosition();
}

function seekAtTime(time) {
  if (playback.data) seekTo(closestFrame(playback.data.times, time), time);
  else if (state.active) playback.time = time;
}

function cameraCard(camera) {
  const card = node("article", "camera");
  const media = node("div", "camera-media");
  const image = node("img");
  image.alt = `${camera.name} 回放帧`;
  const video = node("video");
  video.muted = true;
  video.playsInline = true;
  video.hidden = true;
  video.setAttribute("aria-label", `${camera.name} 回放视频`);
  const message = node("div", "camera-message");
  message.hidden = true;
  image.addEventListener("error", () => {
    message.dataset.kind = "frame";
    message.textContent = "这一帧无法读取";
    message.hidden = false;
  });
  image.addEventListener("load", () => {
    if (message.dataset.kind === "frame") message.hidden = true;
  });
  media.append(image, video, message);
  const caption = node("div", "camera-caption");
  caption.append(icon("video"), node("span", "", camera.name), node("small", "",
    camera.missing ? `缺 ${camera.missing} 帧` : `${camera.frames} 帧`));
  card.append(media, caption);
  player.append(card);
  return {camera, image, video, message};
}

async function showEpisode(id) {
  const sequence = ++activeSequence;
  pause(false);
  for (const {video} of playback.items) {
    video.removeAttribute("src");
    video.load();
  }
  playback.items = [];
  playback.data = null;
  playback.index = null;
  state.active = id;
  if (!id) playback.time = 0;
  renderSelection();
  transport.hidden = true;
  charts.setTime(null);
  $("#dataset-meta").hidden = true;
  $("#task").textContent = id ? "正在读取 Episode…" : "选择 Episode 查看相机画面和关节轨迹。";
  $("#task").title = "";
  player.replaceChildren(node("div", "empty camera-empty", id ? "正在读取相机画面…" : "勾选 Episode 查看相机画面"));
  if (!id) return;
  try {
    const episode = await episodeData(id);
    if (sequence !== activeSequence) return;
    const {label} = decorate(episode);
    $("#task").textContent = episode.task?.goal || episode.task?.desc || label;
    $("#task").title = [episode.task?.desc, episode.task?.steps].filter(Boolean).join("\n");
    $("#dataset-meta").replaceChildren(...[`${episode.frameCount} 帧`, `${episode.fps} FPS`,
      `${episode.cameraCount} 路相机`].map(text => node("span", "", text)));
    $("#dataset-meta").hidden = false;
    player.replaceChildren();
    playback.data = episode;
    playback.items = episode.cameras.map(cameraCard);
    if (!playback.items.length) player.append(node("div", "empty camera-empty", "这个 Episode 没有可读取的相机画面。"));
    seek.max = episode.times.length - 1;
    seek.disabled = episode.times.length <= 1;
    speed.disabled = !playback.items.length;
    transport.hidden = false;
    renderPlayButton();
    seekAtTime(playback.time);
  } catch (error) {
    if (sequence !== activeSequence) return;
    report(error.message);
    $("#task").textContent = "Episode 读取失败";
    player.replaceChildren(node("div", "empty camera-empty", "刷新数据后可重新尝试。"));
  }
}

function waitForVideo(item) {
  const {video, camera, message} = item;
  if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !video.error) return Promise.resolve(item);
  message.dataset.kind = "loading";
  message.textContent = "正在准备视频…";
  message.hidden = false;
  return new Promise((resolve, reject) => {
    const listeners = new AbortController();
    const done = callback => () => {
      clearTimeout(timer);
      listeners.abort();
      callback(item);
    };
    const timer = setTimeout(done(reject), 45000);
    video.addEventListener("error", done(reject), {signal: listeners.signal});
    video.addEventListener("loadeddata", done(resolve), {signal: listeners.signal});
    if (!video.getAttribute("src")) {
      video.preload = "auto";
      video.src = camera.videoUrl;
    } else if (video.error) video.load();
  });
}

function positionVideo(video, time) {
  if (Math.abs(video.currentTime - time) < 1e-5) return Promise.resolve();
  video.currentTime = time;
  if (!video.seeking) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      video.removeEventListener("seeked", done);
      resolve();
    };
    const timer = setTimeout(done, 1500);
    video.addEventListener("seeked", done, {once: true});
  });
}

async function startPlayback() {
  const {data, items} = playback;
  if (!data || !items.length) return;
  if (playback.index === data.times.length - 1) seekTo(0);
  const sequence = ++playback.sequence;
  playback.mode = "preparing";
  renderPlayButton();
  const results = await Promise.allSettled(items.map(waitForVideo));
  if (sequence !== playback.sequence) return;
  const startTime = data.times[playback.index];
  const playable = [];
  results.forEach((result, index) => {
    const item = items[index];
    if (result.status === "fulfilled") {
      item.message.hidden = true;
      item.video.playbackRate = Number(speed.value);
      playable.push(item);
    } else {
      item.message.dataset.kind = "error";
      item.message.textContent = "视频无法播放，可继续逐帧查看";
      item.message.hidden = false;
    }
  });
  if (!playable.length) {
    pause();
    return;
  }
  await Promise.all(playable.map(({video}) => positionVideo(video, startTime)));
  if (sequence !== playback.sequence) return;
  const started = await Promise.allSettled(playable.map(({video}) => video.play()));
  if (sequence !== playback.sequence) return;
  const videos = [];
  started.forEach((result, index) => {
    const {video, message} = playable[index];
    if (result.status === "fulfilled") {
      video.hidden = false;
      videos.push(video);
    } else {
      message.dataset.kind = "error";
      message.textContent = "浏览器无法播放这路视频";
      message.hidden = false;
    }
  });
  if (!videos.length) {
    pause();
    return;
  }
  playback.mode = "playing";
  renderPlayButton();
  const [master, ...followers] = videos;
  const tick = () => {
    const time = master.currentTime;
    const index = frameAt(data.times, time + 1e-5);
    if (index !== playback.index) {
      playback.index = index;
      playback.time = data.times[index];
      renderPosition();
    }
    if (master.ended) {
      seekTo(data.times.length - 1);
      return;
    }
    for (const video of followers) {
      if (Math.abs(video.currentTime - time) > .04 && !video.seeking) video.currentTime = time;
    }
    playback.raf = requestAnimationFrame(tick);
  };
  playback.raf = requestAnimationFrame(tick);
}

function togglePlay() {
  if (playback.mode === "paused") void startPlayback();
  else pause();
}

function readDirectoryPreferences() {
  try {
    const stored = JSON.parse(localStorage.getItem(directoryStorageKey));
    return {
      current: typeof stored?.current === "string" ? stored.current : null,
      recent: Array.isArray(stored?.recent) ? stored.recent.filter(value => typeof value === "string") : [],
    };
  } catch {
    return {current: null, recent: []};
  }
}

function saveDirectory(path) {
  currentDirectory = path;
  if (path) recentDirectories = [path, ...recentDirectories.filter(recent => recent !== path)].slice(0, 6);
  try {
    localStorage.setItem(directoryStorageKey, JSON.stringify({current: currentDirectory, recent: recentDirectories}));
  } catch {
    // The current page can still switch directories when browser storage is unavailable.
  }
}

function queryDirectory(action, path, signal) {
  return api(`/api/directories/${action}`, {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({path}), signal,
  });
}

function showDirectoryMessage(message, error = false) {
  directoryStatus.textContent = message;
  directoryStatus.hidden = !message;
  directoryStatus.classList.toggle("error", error);
}

async function browseDirectory(path) {
  if (directoryAction) return;
  const sequence = ++directorySequence;
  directoryInput.value = path;
  directoryInput.title = path;
  parentDirectory.disabled = true;
  showDirectoryMessage("");
  directoryList.replaceChildren(node("p", "muted", "正在读取子目录…"));
  try {
    const result = await queryDirectory("list", path);
    if (sequence !== directorySequence || !directoryDialog.open) return;
    if (directoryInput.value === path) {
      directoryInput.value = directoryInput.title = result.path;
      directoryInput.scrollLeft = directoryInput.scrollWidth;
    }
    parentDirectory.disabled = !result.parent;
    parentDirectory.dataset.path = result.parent ?? "";
    directoryList.replaceChildren(...result.directories.map(entry => {
      const button = node("button", "directory-entry");
      button.type = "button";
      button.title = entry.path;
      button.append(icon("folder"), node("span", "", entry.name));
      button.addEventListener("click", () => void browseDirectory(entry.path));
      return button;
    }));
    if (!result.directories.length) directoryList.append(node("p", "muted", "没有子目录"));
  } catch (error) {
    if (sequence !== directorySequence || !directoryDialog.open) return;
    directoryList.replaceChildren();
    showDirectoryMessage(error.message, true);
  }
}

function showDirectoryDialog() {
  defaultDirectory.hidden = !currentDirectory;
  recentDirectory.hidden = !recentDirectories.length;
  recentDirectory.replaceChildren(new Option("最近打开", ""), ...recentDirectories.map(path => {
    const label = path.split("/").filter(Boolean).slice(-2).join("/") || path;
    const option = new Option(label, path);
    option.title = path;
    return option;
  }));
  directoryDialog.showModal();
  void browseDirectory(currentDirectory ?? state.sources[0]?.path ?? "~");
}

async function switchDirectory(path) {
  if (directoryAction) return;
  const action = new AbortController();
  directoryAction = action;
  directorySequence++;
  openDirectory.disabled = defaultDirectory.disabled = true;
  showDirectoryMessage("正在读取数据目录…");
  try {
    const result = path === null ? await api("/api/catalog?refresh=1", {signal: action.signal}) :
      await queryDirectory("open", path, action.signal);
    if (action.signal.aborted) return;
    const keepSelection = currentDirectory === (result.directory ?? null);
    saveDirectory(result.directory ?? null);
    refreshButton.disabled = directoryButton.disabled = true;
    directoryDialog.close();
    report("");
    try {
      await applyCatalog(result, keepSelection);
    } finally {
      refreshButton.disabled = directoryButton.disabled = false;
    }
  } catch (error) {
    if (!action.signal.aborted) {
      if (directoryDialog.open) showDirectoryMessage(error.message, true);
      else report(error.message);
    }
  } finally {
    if (directoryAction === action) {
      directoryAction = null;
      openDirectory.disabled = defaultDirectory.disabled = false;
    }
  }
}

async function applyCatalog(result, keepSelection) {
  const hadReadyEpisodes = state.episodes.some(episode => episode.status === "ready");
  requests = new Map();
  state.sources = result.sources;
  state.episodes = result.episodes;
  const ready = state.episodes.filter(episode => episode.status === "ready");
  if (keepSelection && hadReadyEpisodes) {
    const readyIds = new Set(ready.map(episode => episode.id));
    for (const id of state.selected.keys()) {
      if (!readyIds.has(id)) state.selected.delete(id);
    }
  } else {
    state.selected = new Map(ready.slice(0, 1).map(episode => [episode.id, 0]));
  }
  if (!keepSelection) {
    search.value = "";
    playback.time = 0;
    charts.render([], visibleSignals(), decorate, "正在读取关节轨迹…");
  }
  await Promise.all([showEpisode(selectedActive()), drawComparison()]);
}

async function loadCatalog(refresh = false) {
  refreshButton.disabled = directoryButton.disabled = true;
  report("");
  try {
    let result;
    if (currentDirectory) {
      try {
        result = await queryDirectory("open", currentDirectory);
      } catch (error) {
        if (refresh) throw error;
        saveDirectory(null);
        report("上次打开的目录无法读取，已载入启动目录。");
      }
    }
    result ??= await api(`/api/catalog${refresh ? "?refresh=1" : ""}`);
    await applyCatalog(result, refresh);
  } catch (error) {
    report(`无法读取目录。 ${error.message}`);
  } finally {
    refreshButton.disabled = directoryButton.disabled = false;
  }
}

refreshButton.addEventListener("click", () => void loadCatalog(true));
directoryButton.addEventListener("click", showDirectoryDialog);
$("#close-directory").addEventListener("click", () => {
  directoryAction?.abort();
  directoryDialog.close();
});
directoryDialog.addEventListener("cancel", () => directoryAction?.abort());
$("#browse-directory").addEventListener("click", () => void browseDirectory(directoryInput.value));
parentDirectory.addEventListener("click", () => void browseDirectory(parentDirectory.dataset.path));
recentDirectory.addEventListener("change", () => {
  if (recentDirectory.value) void browseDirectory(recentDirectory.value);
});
defaultDirectory.addEventListener("click", () => void switchDirectory(null));
$("#directory-form").addEventListener("submit", event => {
  event.preventDefault();
  void switchDirectory(directoryInput.value);
});
search.addEventListener("input", renderCatalog);
episodePicker.addEventListener("change", () => {
  const id = episodePicker.value;
  if (state.selected.has(id) && id !== state.active) void showEpisode(id);
});
play.addEventListener("click", togglePlay);
seek.addEventListener("input", () => seekTo(Number(seek.value)));
$("#step-back").addEventListener("click", () => seekTo(playback.index - 1));
$("#step-forward").addEventListener("click", () => seekTo(playback.index + 1));
speed.addEventListener("change", () => {
  for (const {video} of playback.items) video.playbackRate = Number(speed.value);
});
try {
  const stored = JSON.parse(localStorage.getItem(signalStorageKey));
  if (Array.isArray(stored)) {
    for (const input of signalInputs) input.checked = stored.includes(input.value);
  }
} catch {
  // Keep the defaults when browser storage is unavailable.
}
for (const input of signalInputs) {
  input.addEventListener("change", () => {
    try {
      localStorage.setItem(signalStorageKey, JSON.stringify([...visibleSignals()]));
    } catch {
      // The current page can still toggle signals.
    }
    void drawComparison();
  });
}
document.addEventListener("keydown", event => {
  if (!playback.data || event.altKey || event.ctrlKey || event.metaKey
      || event.target.closest("button, input, select, a, textarea")) return;
  if (event.code === "Space") {
    event.preventDefault();
    togglePlay();
  } else if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
    event.preventDefault();
    seekTo(playback.index + (event.key === "ArrowLeft" ? -1 : 1));
  }
});

void loadCatalog();
