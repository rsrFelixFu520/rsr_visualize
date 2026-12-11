import {Charts, closestFrame, frameAt, node} from "./charts.js";
import {episodeMatches, episodeParameterGroups, renderStatistics, summarizeStatistics} from "./statistics.js";

const $ = selector => document.querySelector(selector);
const shapes = {
  refresh: '<path d="M20 7v5h-5M4 17v-5h5M6.1 7.5A7 7 0 0 1 18.8 8l1.2 4M4 12l1.2 4a7 7 0 0 0 12.7.5"/>',
  search: '<circle cx="10.8" cy="10.8" r="5.7"/><path d="m15 15 4.2 4.2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  filter: '<path d="M4 6h16l-6 7v5l-4 2v-7Z"/>',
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
const defaultPageSize = 100;
const comparisonLimit = 40;
const detailCacheLimit = 64;

const state = {
  catalog: null,
  legacyEpisodes: null,
  sources: [],
  episodes: [],
  page: 0,
  pageSize: defaultPageSize,
  pageSearch: "",
  statisticsFilter: null,
  invalid: new Map(),
  firstReady: null,
  selected: new Map(),
  allSelected: false,
  excluded: new Set(),
  active: null,
};
const catalog = $("#catalog");
const search = $("#search");
const pageInput = $("#episode-page");
const pageSizeInput = $("#episode-page-size");
const selectPage = $("#select-page");
const selectAll = $("#select-all");
const legend = $("#legend");
const chartsHint = $("#charts-hint");
const notice = $("#notice");
const seek = $("#seek");
const speed = $("#speed");
const play = $("#play");
const transport = $("#transport");
const player = $("#cameras");
const episodePicker = $("#playback-episode");
const episodeParameters = $("#episode-parameters");
const statisticsFilter = $("#statistics-filter");
const filterButton = $("#choose-statistics-filter");
const filterOptions = $("#statistics-filter-options");
const filterField = $("#statistics-filter-field");
const filterValue = $("#statistics-filter-value");
const filterApply = $("#apply-statistics-filter");
const filterStatus = $("#statistics-filter-status");
const refreshButton = $("#refresh");
const directoryButton = $("#choose-directory");
const directoryDialog = $("#directory-dialog");
const directoryInput = $("#directory-path");
const directoryList = $("#directory-list");
const directorySearch = $("#directory-search");
const directoryStatus = $("#directory-status");
const parentDirectory = $("#parent-directory");
const recentDirectory = $("#recent-directory");
const defaultDirectory = $("#default-directory");
const openDirectory = $("#open-directory");
const tabs = [...document.querySelectorAll(".view-tabs [role=tab]")];
const statisticsView = $("#statistics-view");
const statisticsSource = $("#statistics-source");
const statisticsScope = $("#statistics-scope");
const signalInputs = Array.from(document.querySelectorAll(".signals input"));
const signalStorageKey = "rsr-visualize/visible-signals";
const charts = new Charts($("#charts"), (time, dragging) => {
  if (dragging || playback.mode === "paused") seekAtTime(time);
});
const playback = {data: null, items: [], index: null, time: 0, mode: "paused", sequence: 0, raf: 0};
let requests = new Map();
let chartsSequence = 0;
let comparisonTask = Promise.resolve();
let activeSequence = 0;
let directoryAction = null;
let browseAction = null;
let episodePageAction = null;
let statisticsAction = null;
let statisticsMatchAction = null;
let statisticsVariables = new Map();
let searchTimer;
let directorySearchTimer;
let browsedPath = null;
const directoryStorageKey = "rsr-visualize/directories";
const preferences = readDirectoryPreferences();
let currentDirectory = preferences.current;
let recentDirectories = preferences.recent;
const episodePages = pagination($("#episode-pages"), page => void loadEpisodePage(page), pageInput);
const directoryPages = pagination($("#directory-pages"), page => void browseDirectory(browsedPath, page));

async function api(url, options = {}) {
  const response = await fetch(url, {cache: "no-store", ...options});
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.error || `读取失败 (${response.status})`),
    {episode: body.episode});
  return body;
}

function pagination(element, navigate, input = null) {
  const previous = element.querySelector("[data-previous]");
  const next = element.querySelector("[data-next]");
  const label = element.querySelector("span");
  let page = 0;
  previous.addEventListener("click", () => navigate(page - 1));
  next.addEventListener("click", () => navigate(page + 1));
  return ({page: current, pageSize, total}) => {
    const pages = Math.ceil(total / pageSize);
    page = current;
    element.hidden = !input && pages < 2;
    previous.disabled = page === 0;
    next.disabled = page >= pages - 1;
    if (input) {
      input.disabled = pages === 0;
      input.value = pages ? page + 1 : "";
      label.textContent = `/ ${pages} 页`;
    } else {
      label.textContent = `${page + 1} / ${pages} 页`;
    }
  };
}

function slicePage(items, page, pageSize) {
  const total = items.length;
  page = Math.min(Math.max(0, page), Math.floor(Math.max(0, total - 1) / pageSize));
  const start = page * pageSize;
  return {items: items.slice(start, start + pageSize), page, pageSize, total};
}

function localEpisodePage(episodes, sources, page, pageSize, search) {
  const names = new Map(sources.map(source => [source.id, source.name]));
  const term = search.trim().toLowerCase();
  const rows = term ? episodes.filter(episode =>
    `${names.get(episode.source)} ${episode.name}`.toLowerCase().includes(term)) : episodes;
  const {items, ...bounds} = slicePage(rows, page, pageSize);
  return {...bounds, episodes: items};
}

function episodePage(catalogId, local, sources, page, pageSize, search, signal) {
  if (local) return localEpisodePage(local, sources, page, pageSize, search);
  const query = new URLSearchParams({page, pageSize, search});
  return api(`/api/catalog/${catalogId}/episodes?${query}`, {signal});
}

function episodeData(id) {
  const cache = requests;
  let promise = cache.get(id);
  if (promise) {
    cache.delete(id);
  } else {
    const suffix = state.catalog ? `?catalog=${state.catalog}` : "";
    promise = api(`/api/episodes/${id}${suffix}`).catch(error => {
      if (cache.get(id) === promise) cache.delete(id);
      if (cache === requests && error.episode?.status === "invalid") {
        const source = state.sources.find(item => item.id === error.episode.source);
        if (source && !state.invalid.has(id)) source.ready--;
        state.invalid.set(id, error.episode);
        state.selected.delete(id);
        state.excluded.delete(id);
        state.episodes = state.episodes.map(episode => episode.id === id ? error.episode : episode);
        const filter = state.statisticsFilter;
        if (filter?.episodes.some(episode => episode.id === id)) {
          filter.episodes = filter.episodes.filter(episode => episode.id !== id);
          showEpisodePage(localEpisodePage(filter.episodes, state.sources, state.page, state.pageSize,
            state.pageSearch), state.pageSearch);
        }
        renderSelection();
        if (!statisticsView.hidden) void drawStatistics();
      }
      throw error;
    });
  }
  cache.set(id, promise);
  if (cache.size > detailCacheLimit) cache.delete(cache.keys().next().value);
  return promise;
}

function seconds(value) {
  return `${value.toFixed(2)} s`;
}

function decorate(episode) {
  const slot = episode.order ?? 0;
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

function showView(active) {
  for (const tab of tabs) {
    const selected = tab === active;
    tab.setAttribute("aria-selected", selected);
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
  }
  if (!statisticsView.hidden) {
    pause();
    void drawStatistics();
  } else {
    statisticsMatchAction?.abort();
    toggleFilterOptions(false);
  }
  void drawComparison();
}

async function drawStatistics() {
  statisticsAction?.abort();
  statisticsMatchAction?.abort();
  const summary = $("#statistics-summary");
  const statisticsCharts = $("#statistics-charts");
  const restoreFocus = statisticsCharts.contains(document.activeElement);
  statisticsCharts.replaceChildren();
  $("#statistics-hint").hidden = true;
  filterField.disabled = filterValue.disabled = filterApply.disabled = true;
  summary.textContent = "正在统计采集变量…";
  if (!state.catalog && !state.legacyEpisodes) return;
  const action = new AbortController();
  statisticsAction = action;
  const source = statisticsSource.value;
  const currentPage = statisticsScope.value === "page";
  const scope = currentPage ? `本页（第 ${state.page + 1} 页）` : "全部";
  const filter = state.statisticsFilter;
  const local = currentPage ? state.episodes : filter?.episodes ?? state.legacyEpisodes;
  const inScope = episode => episode.status === "ready" && (!source || episode.source === source) &&
    !state.invalid.has(episode.id);
  const rows = local?.filter(inScope);
  const catalogId = state.catalog;
  try {
    const query = new URLSearchParams({source});
    const result = rows ? summarizeStatistics(rows) :
      await api(`/api/catalog/${catalogId}/statistics?${query}`, {signal: action.signal});
    if (action.signal.aborted) return;
    const variables = renderStatistics(statisticsView, result, filter ? `筛选结果 · ${scope}` : scope, (match, label) => {
      if (action.signal.aborted) return;
      const matches = episode => inScope(episode) && episodeMatches(episode, match);
      void applyStatisticsFilter(label, signal => rows ? rows.filter(matches) : catalogMatches(catalogId, matches, signal));
    });
    updateFilterOptions(variables);
    if (restoreFocus) summary.focus({preventScroll: true});
  } catch (error) {
    if (!action.signal.aborted) {
      summary.textContent = error.message;
      updateFilterOptions([]);
    }
  }
}

async function catalogMatches(catalogId, matches, signal) {
  const pageSize = Number(pageSizeInput.max);
  const episodes = [];
  let result;
  for (let page = 0; !result || page * pageSize < result.total; page++) {
    result = await episodePage(catalogId, null, [], page, pageSize, "", signal);
    episodes.push(...result.episodes.filter(matches));
  }
  return episodes;
}

function toggleFilterOptions(expanded) {
  filterOptions.hidden = !expanded;
  filterButton.setAttribute("aria-expanded", expanded);
}

function updateFilterValues() {
  const variable = statisticsVariables.get(filterField.value);
  const choices = variable?.choices ?? [];
  filterValue.replaceChildren(...choices.map(({label, count}, index) => new Option(`${label} · ${count} 条`, index)));
  filterValue.disabled = !choices.length;
  filterApply.disabled = !choices.length;
}

function updateFilterOptions(variables) {
  const previous = filterField.value;
  statisticsVariables = new Map(variables.map(variable => [variable.key, variable]));
  filterField.replaceChildren(...variables.map(({key, heading}) => new Option(heading, key)));
  if (statisticsVariables.has(previous)) filterField.value = previous;
  filterField.disabled = !variables.length;
  updateFilterValues();
}

async function applyStatisticsFilter(label, loadMatches) {
  statisticsMatchAction?.abort();
  const action = new AbortController();
  statisticsMatchAction = action;
  filterApply.disabled = true;
  filterStatus.textContent = "正在筛选 Episode…";
  report("");
  try {
    const matches = await loadMatches(action.signal);
    if (action.signal.aborted) return;
    const episodes = matches.filter(episode => !state.invalid.has(episode.id));
    const first = episodes[0];
    if (!first) {
      report("该区间或类别已没有可查看的 Episode。");
      return;
    }
    episodePageAction?.abort();
    catalog.removeAttribute("aria-busy");
    clearTimeout(searchTimer);
    search.value = "";
    const labels = [...new Set([...(state.statisticsFilter?.labels ?? []), label])];
    state.statisticsFilter = {labels, episodes};
    const selected = episodes.filter(isSelected);
    const active = selected.find(episode => episode.id === state.active?.id) ?? selected[0] ?? first;
    state.allSelected = false;
    state.excluded.clear();
    state.selected = new Map((selected.length ? selected : [active]).map(episode => [episode.id, episode]));
    showEpisodePage(localEpisodePage(episodes, state.sources, 0, state.pageSize, ""), "");
    if (active.id !== state.active?.id) playback.time = 0;
    refreshSelection(active);
    void drawStatistics();
  } catch (error) {
    if (!action.signal.aborted) report(error.message);
  } finally {
    if (statisticsMatchAction === action) {
      filterStatus.textContent = "";
      if (!action.signal.aborted) filterApply.disabled = filterValue.disabled;
    }
  }
}

function renderCatalog() {
  const focus = document.activeElement?.dataset.episodeControl;
  const term = state.pageSearch.trim();
  const filter = state.statisticsFilter;
  filterButton.disabled = !state.sources.length;
  statisticsFilter.hidden = !filter;
  if (filter) $("#statistics-filter-label").textContent =
    [`筛选结果 · ${filter.episodes.length} 条`, ...filter.labels].join("\n");
  catalog.replaceChildren();
  for (const source of state.sources) {
    const episodes = state.episodes.filter(episode => episode.source === source.id);
    if (!episodes.length && (filter || term || !source.error)) continue;
    const group = node("section", "source-group");
    const heading = node("h3", "source-head");
    heading.title = source.path;
    heading.append(icon("folder"), node("span", "source-name", source.name),
      node("span", "source-format", source.format));
    group.append(heading);
    if (source.error) group.append(node("div", "source-error", source.error));
    for (const episode of episodes) {
      const ready = episode.status === "ready";
      const active = episode.id === state.active?.id;
      const checked = isSelected(episode);
      const row = node("div", `episode-row ${ready ? "ready" : "unavailable"}${active ? " active" : ""}`);
      row.title = ready ? episode.name : `${episode.name} · ${episode.reason}`;
      if (ready) {
        const box = node("input", "check");
        box.type = "checkbox";
        box.checked = checked;
        box.dataset.episodeControl = `compare-${episode.id}`;
        box.setAttribute("aria-label", `叠加 ${decorate(episode).label}`);
        box.addEventListener("change", () => setComparison(episode, box.checked));
        const open = node("button", "episode-select");
        open.type = "button";
        open.dataset.episodeControl = `play-${episode.id}`;
        open.setAttribute("aria-label", `查看 ${decorate(episode).label}`);
        if (active) open.setAttribute("aria-current", "true");
        if (checked) open.append(dot(decorate(episode).color));
        const duration = (active ? playback.data?.duration : undefined) ?? episode.duration;
        open.append(node("span", "episode-name", episode.label));
        if (Number.isFinite(duration)) open.append(node("span", "episode-meta", seconds(duration)));
        open.addEventListener("click", () => {
          if (!checked) setComparison(episode, true, true);
          else if (!active) activateEpisode(episode);
          if (filter && !statisticsView.hidden) {
            showView(tabs[0]);
            tabs[0].focus();
          }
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
    catalog.append(group);
  }
  if (!state.sources.length || ((term || filter) && !state.episodes.length)) {
    catalog.append(node("p", "muted", term || filter ? "未找到匹配的 Episode。" : "点「切换目录」打开数据。"));
  }
  if (focus) catalog.querySelector(`[data-episode-control="${focus}"]`)?.focus({preventScroll: true});
  const ready = readyCount();
  const selected = selectedCount();
  const count = state.sources.reduce((total, source) => total + source.count, 0);
  $("#sidebar-summary").replaceChildren(icon("database"), node("span", "",
    `${ready} / ${count} 条可用 · 已选 ${selected} 条`));
  const page = readyEpisodesOnPage();
  selectPage.disabled = !page.length;
  selectPage.textContent = page.length && page.every(isSelected) ? "取消本页" : "全选本页";
  const available = filter?.episodes.length ?? ready;
  selectAll.disabled = available === 0;
  selectAll.textContent = available && selected === available ? "取消全选" : filter ? "全选筛选结果" : "全选全部";
}

function showEpisodePage(result, term) {
  state.page = result.page;
  state.pageSize = result.pageSize;
  state.pageSearch = term;
  state.episodes = result.episodes.map(episode => state.invalid.get(episode.id) ?? episode);
  pageSizeInput.value = result.pageSize;
  episodePages(result);
  catalog.scrollTop = 0;
}

async function loadEpisodePage(page = 0, pageSize = state.pageSize, filter = state.statisticsFilter) {
  clearTimeout(searchTimer);
  if (!state.catalog && !state.legacyEpisodes) return;
  episodePageAction?.abort();
  const action = new AbortController();
  episodePageAction = action;
  const term = search.value;
  catalog.setAttribute("aria-busy", "true");
  try {
    const local = filter?.episodes ?? state.legacyEpisodes;
    const result = await episodePage(state.catalog, local, state.sources, page, pageSize, term, action.signal);
    if (!action.signal.aborted && term === search.value) {
      const filterChanged = state.statisticsFilter !== filter;
      state.statisticsFilter = filter;
      showEpisodePage(result, term);
      if (state.allSelected || state.selected.size > comparisonLimit) refreshSelection();
      else renderSelection();
      if (!statisticsView.hidden && (filterChanged || statisticsScope.value === "page")) void drawStatistics();
    }
  } catch (error) {
    if (!action.signal.aborted) report(error.message);
  } finally {
    if (episodePageAction === action) catalog.removeAttribute("aria-busy");
  }
}

function readyCount() {
  return state.sources.reduce((total, source) => total + source.ready, 0);
}

function selectedCount() {
  return state.allSelected ? readyCount() - state.excluded.size : state.selected.size;
}

function isSelected(episode) {
  return episode?.status === "ready" && !state.invalid.has(episode.id) &&
    (state.allSelected ? !state.excluded.has(episode.id) : state.selected.has(episode.id));
}

function readyEpisodesOnPage() {
  return state.episodes.filter(episode => episode.status === "ready");
}

function selections(limit, includePage) {
  const episodes = new Map();
  const groups = [[state.active], includePage ? state.episodes : [], state.selected.values()];
  for (const group of groups) {
    for (const episode of group) {
      if (isSelected(episode)) episodes.set(episode.id, episode);
      if (episodes.size === limit) return [...episodes.values()];
    }
  }
  return [...episodes.values()];
}

function renderSelection() {
  renderCatalog();
  const selected = selections(Number(pageSizeInput.max) + 1, state.allSelected || state.selected.size > Number(pageSizeInput.max));
  selected.sort((a, b) => a.order - b.order);
  episodePicker.replaceChildren(...selected.map(episode => new Option(decorate(episode).label, episode.id)));
  if (!selected.length) episodePicker.add(new Option("未选择", ""));
  episodePicker.value = isSelected(state.active) ? state.active.id : "";
  episodePicker.disabled = !selected.length;
}

function setSelected(episode, enabled) {
  if (state.allSelected) {
    if (enabled) state.excluded.delete(episode.id);
    else state.excluded.add(episode.id);
  } else if (enabled) state.selected.set(episode.id, episode);
  else state.selected.delete(episode.id);
}

function refreshSelection(preferred = selectedActive()) {
  if (preferred?.id !== state.active?.id) void showEpisode(preferred);
  else renderSelection();
  void drawComparison();
}

function setComparison(episode, enabled, replaceActive = false) {
  if (replaceActive && isSelected(state.active)) setSelected(state.active, false);
  setSelected(episode, enabled);
  refreshSelection(replaceActive ? episode : selectedActive());
}

function selectedActive() {
  if (isSelected(state.active)) return state.active;
  return selections(1, true)[0] ?? (isSelected(state.firstReady) ? state.firstReady : null);
}

function activateEpisode(episode) {
  void showEpisode(episode);
  if (state.allSelected || state.selected.size > comparisonLimit) void drawComparison();
}

function drawComparison() {
  const sequence = ++chartsSequence;
  if (!statisticsView.hidden) return Promise.resolve();
  const selected = selections(comparisonLimit, state.allSelected || state.selected.size > comparisonLimit);
  const count = selectedCount();
  chartsHint.textContent = selected.length < count ?
    `已选 ${count} 条 · 当前绘制 ${selected.length} 条，优先显示回放和本页` :
    "按 Episode 起点对齐 · 拖动轨迹定位回放";
  legend.replaceChildren();
  for (const episode of selected) {
    const {color, label} = decorate(episode);
    const button = node("button", "legend-item");
    button.type = "button";
    button.title = `移出叠加 · ${label}`;
    button.setAttribute("aria-label", `移出叠加 ${label}`);
    button.append(dot(color), node("span", "", label), node("span", "legend-close", "×"));
    button.addEventListener("click", () => setComparison(episode, false));
    legend.append(button);
  }
  if (!selected.length) {
    legend.textContent = count ? "本页暂无已选 Episode" : "未选择 Episode";
    charts.render([], visibleSignals(), decorate, count ? "翻页或搜索所选 Episode 查看关节轨迹。" :
      "在左侧勾选 Episode 以叠加关节轨迹。");
    return Promise.resolve();
  }
  if (selected.some(episode => !requests.has(episode.id))) {
    charts.render([], visibleSignals(), decorate, `正在读取 ${selected.length} 条 Episode 的关节轨迹…`);
  }
  comparisonTask = comparisonTask.then(async () => {
    const episodes = [];
    const pending = selected.entries();
    await Promise.all(Array.from({length: 4}, async () => {
      for (const [index, episode] of pending) {
        if (sequence !== chartsSequence) return;
        try {
          const detail = await episodeData(episode.id);
          episodes[index] = {...detail, order: episode.order};
        } catch {
          // A failed Episode can be skipped while the other curves load.
        }
      }
    }));
    if (sequence !== chartsSequence) return;
    const loaded = episodes.filter(Boolean);
    if (loaded.length !== selected.length) report("部分已选 Episode 读取失败，请刷新数据后重试。");
    charts.render(loaded, visibleSignals(), decorate, loaded.length ? "" : "已选 Episode 暂时无法读取。");
  }).catch(error => {
    if (sequence === chartsSequence) report(error.message);
  });
  return comparisonTask;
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
    if (!video.hidden) continue;
    const url = new URL(camera.frameUrl, window.location.href);
    url.searchParams.set("index", index);
    image.src = url.href;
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

async function showEpisode(summary) {
  const id = summary?.id;
  const sequence = ++activeSequence;
  pause(false);
  for (const {video} of playback.items) {
    video.removeAttribute("src");
    video.load();
  }
  playback.items = [];
  playback.data = null;
  playback.index = null;
  state.active = summary;
  if (!id) playback.time = 0;
  renderSelection();
  transport.hidden = true;
  charts.setTime(null);
  $("#dataset-meta").hidden = true;
  renderEpisodeParameters();
  $("#task").textContent = id ? "正在读取 Episode…" : "选择 Episode 查看相机画面和关节轨迹。";
  $("#task").title = "";
  const idle = selectedCount() ? "在左栏点选一条已选 Episode 查看回放" : "勾选 Episode 查看相机画面";
  player.replaceChildren(node("div", "empty camera-empty", id ? "正在读取相机画面…" : idle));
  if (!id) return;
  try {
    const episode = await episodeData(id);
    if (sequence !== activeSequence) return;
    const {label} = decorate(episode);
    $("#task").textContent = episode.task?.goal || episode.task?.desc || label;
    $("#task").title = [episode.task?.desc, episode.task?.steps].filter(Boolean).join("\n");
    renderEpisodeParameters(episode);
    $("#dataset-meta").replaceChildren(...[`${episode.frameCount} 帧`, `${episode.fps} FPS`,
      `${episode.cameraCount} 路相机`].map(text => node("span", "", text)));
    $("#dataset-meta").hidden = false;
    player.replaceChildren();
    playback.data = episode;
    renderCatalog();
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

function renderEpisodeParameters(episode) {
  const groups = episode ? episodeParameterGroups(episode) : [];
  episodeParameters.replaceChildren(...groups.map(({title, items}) => {
    const group = node("div", "parameter-group");
    const list = node("dl");
    for (const [label, value] of items) {
      const item = node("div");
      item.append(node("dt", "", label), node("dd", "", value));
      list.append(item);
    }
    group.append(node("h2", "", title), list);
    return group;
  }));
  episodeParameters.hidden = !groups.length;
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

function queryDirectory(action, path, signal, options = {}) {
  return api(`/api/directories/${action}`, {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({path, ...options}), signal,
  });
}

function showDirectoryMessage(message, error = false) {
  directoryStatus.textContent = message;
  directoryStatus.hidden = !message;
  directoryStatus.classList.toggle("error", error);
}

async function browseDirectory(path, page) {
  clearTimeout(directorySearchTimer);
  if (directoryAction || path === null) return;
  browseAction?.abort();
  const action = new AbortController();
  browseAction = action;
  const navigate = page === undefined;
  if (navigate) {
    browsedPath = null;
    directorySearch.value = "";
    directorySearch.disabled = true;
    directoryInput.value = directoryInput.title = path;
    parentDirectory.disabled = true;
  }
  showDirectoryMessage("");
  $("#directory-pages").hidden = true;
  directoryList.replaceChildren(node("p", "muted", "正在读取子目录…"));
  try {
    const term = directorySearch.value;
    let result = await queryDirectory("list", path, action.signal, {page: page ?? 0, search: term});
    if (action.signal.aborted || !directoryDialog.open) return;
    if (!Number.isInteger(result.page)) {
      const matches = result.directories.filter(entry => entry.name.toLowerCase().includes(term.trim().toLowerCase()));
      const {items, ...bounds} = slicePage(matches, page ?? 0, defaultPageSize);
      result = {...result, ...bounds, directories: items};
    }
    if (navigate && directoryInput.value === path) {
      directoryInput.value = directoryInput.title = result.path;
      directoryInput.scrollLeft = directoryInput.scrollWidth;
    }
    browsedPath = result.path;
    directorySearch.disabled = false;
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
    if (!result.directories.length) directoryList.append(node("p", "muted", term ? "没有匹配的子目录" : "没有子目录"));
    directoryList.scrollTop = 0;
    directoryPages(result);
  } catch (error) {
    if (action.signal.aborted || !directoryDialog.open) return;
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
  browseAction?.abort();
  openDirectory.disabled = defaultDirectory.disabled = true;
  showDirectoryMessage("正在为数据目录建立索引…");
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

async function lookupReadyEpisodes(catalogId, legacy, ids) {
  const ready = new Map();
  if (legacy) {
    const lookup = new Set(ids);
    for (const episode of legacy) {
      if (episode.status === "ready" && lookup.has(episode.id)) ready.set(episode.id, episode);
    }
    return ready;
  }
  for (let index = 0; index < ids.length; index += defaultPageSize) {
    const query = new URLSearchParams({ids: ids.slice(index, index + defaultPageSize).join(",")});
    const {episodes} = await api(`/api/catalog/${catalogId}/episodes?${query}`);
    for (const episode of episodes) {
      if (episode.status === "ready") ready.set(episode.id, episode);
    }
  }
  return ready;
}

async function applyCatalog(result, keepSelection) {
  const legacy = result.catalog ? null : result.episodes.map((episode, order) => ({...episode, order}));
  const first = result.firstReady ?? legacy?.find(episode => episode.status === "ready") ?? null;
  const retain = keepSelection && readyCount() > 0;
  const allSelected = retain && state.allSelected;
  const activeId = retain ? state.active?.id : null;
  const ids = retain ? [...(allSelected ? state.excluded : state.selected.keys())] : [];
  const term = keepSelection ? search.value : "";
  const page = keepSelection && !state.statisticsFilter ? state.page : 0;
  const lookupIds = activeId && !ids.includes(activeId) ? [...ids, activeId] : ids;
  episodePageAction?.abort();
  catalog.removeAttribute("aria-busy");
  clearTimeout(searchTimer);
  statisticsAction?.abort();
  statisticsMatchAction?.abort();
  const [pageResult, retained] = await Promise.all([
    legacy || page || term || state.pageSize !== result.pageSize ?
      episodePage(result.catalog, legacy, result.sources, page, state.pageSize, term) : result,
    lookupReadyEpisodes(result.catalog, legacy, lookupIds),
  ]);
  requests = new Map();
  state.catalog = result.catalog ?? null;
  state.legacyEpisodes = legacy;
  state.statisticsFilter = null;
  state.invalid.clear();
  state.sources = result.sources;
  state.firstReady = first;
  state.active = retained.get(activeId) ?? null;
  state.allSelected = allSelected;
  state.excluded = new Set(allSelected ? ids.filter(id => retained.has(id)) : []);
  state.selected = new Map(allSelected ? [] : retained);
  if (!retain && first) state.selected.set(first.id, first);
  const previousSource = statisticsSource.value;
  statisticsSource.replaceChildren(new Option("全部数据源", ""));
  for (const source of state.sources) statisticsSource.add(new Option(source.name, source.id));
  statisticsSource.value = state.sources.some(source => source.id === previousSource) ? previousSource : "";
  statisticsSource.disabled = state.sources.length < 2;
  if (!keepSelection) {
    search.value = "";
    playback.time = 0;
    charts.render([], visibleSignals(), decorate, "正在读取关节轨迹…");
  }
  showEpisodePage(pageResult, term);
  if (!statisticsView.hidden) void drawStatistics();
  await Promise.all([showEpisode(selectedActive()), drawComparison()]);
}

async function loadCatalog(refresh = false) {
  refreshButton.disabled = directoryButton.disabled = true;
  report("正在为数据目录建立索引…");
  try {
    let result;
    let fallback = false;
    if (currentDirectory) {
      try {
        result = await queryDirectory("open", currentDirectory);
      } catch (error) {
        if (refresh) throw error;
        saveDirectory(null);
        fallback = true;
      }
    }
    result ??= await api(`/api/catalog${refresh ? "?refresh=1" : ""}`);
    report(fallback ? "上次打开的目录无法读取，已载入启动目录。" : "");
    await applyCatalog(result, refresh);
  } catch (error) {
    report(`无法读取目录。 ${error.message}`);
  } finally {
    refreshButton.disabled = directoryButton.disabled = false;
  }
}

refreshButton.addEventListener("click", () => void loadCatalog(true));
for (const [index, tab] of tabs.entries()) {
  tab.addEventListener("click", () => showView(tab));
  tab.addEventListener("keydown", event => {
    const target = {
      ArrowLeft: tabs[(index + tabs.length - 1) % tabs.length],
      ArrowRight: tabs[(index + 1) % tabs.length],
      Home: tabs[0],
      End: tabs.at(-1),
    }[event.key];
    if (!target) return;
    event.preventDefault();
    showView(target);
    target.focus();
  });
}
statisticsSource.addEventListener("change", () => void drawStatistics());
statisticsScope.addEventListener("change", () => void drawStatistics());
filterButton.addEventListener("click", () => {
  const expanded = filterOptions.hidden;
  toggleFilterOptions(expanded);
  if (expanded && statisticsView.hidden) showView(tabs[1]);
});
filterField.addEventListener("change", updateFilterValues);
filterOptions.addEventListener("submit", event => {
  event.preventDefault();
  const variable = statisticsVariables.get(filterField.value);
  const choice = variable?.choices[filterValue.value];
  if (choice && !filterApply.disabled) variable.select(choice);
});
$("#clear-statistics-filter").addEventListener("click", () => {
  statisticsMatchAction?.abort();
  report("");
  void loadEpisodePage(0, state.pageSize, null);
});
directoryButton.addEventListener("click", showDirectoryDialog);
$("#close-directory").addEventListener("click", () => {
  directoryAction?.abort();
  directoryDialog.close();
});
directoryDialog.addEventListener("cancel", () => directoryAction?.abort());
directoryDialog.addEventListener("close", () => {
  browseAction?.abort();
  clearTimeout(directorySearchTimer);
});
$("#browse-directory").addEventListener("click", () => void browseDirectory(directoryInput.value));
parentDirectory.addEventListener("click", () => void browseDirectory(parentDirectory.dataset.path));
recentDirectory.addEventListener("change", () => {
  if (recentDirectory.value) void browseDirectory(recentDirectory.value);
});
directorySearch.addEventListener("input", () => {
  clearTimeout(directorySearchTimer);
  directorySearchTimer = setTimeout(() => void browseDirectory(browsedPath, 0), 150);
});
directorySearch.addEventListener("keydown", event => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  void browseDirectory(browsedPath, 0);
});
defaultDirectory.addEventListener("click", () => void switchDirectory(null));
$("#directory-form").addEventListener("submit", event => {
  event.preventDefault();
  void switchDirectory(directoryInput.value);
});
search.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void loadEpisodePage(), 150);
});
$("#episode-page-form").addEventListener("submit", event => {
  event.preventDefault();
  const size = pageSizeInput.valueAsNumber;
  const page = pageInput.disabled ? 0 : Math.min(Number.MAX_SAFE_INTEGER, pageInput.valueAsNumber - 1);
  void loadEpisodePage(page, size);
});
selectPage.addEventListener("click", () => {
  const page = readyEpisodesOnPage();
  const enabled = !page.every(isSelected);
  for (const episode of page) setSelected(episode, enabled);
  refreshSelection();
});
selectAll.addEventListener("click", () => {
  if (state.statisticsFilter) {
    const {episodes} = state.statisticsFilter;
    state.selected = selectedCount() < episodes.length ?
      new Map(episodes.map(episode => [episode.id, episode])) : new Map();
    refreshSelection();
    return;
  }
  state.allSelected = selectedCount() < readyCount();
  state.excluded.clear();
  state.selected.clear();
  refreshSelection();
});
episodePicker.addEventListener("change", () => {
  const id = episodePicker.value;
  const episode = state.selected.get(id) ?? state.episodes.find(item => item.id === id);
  if (isSelected(episode) && id !== state.active?.id) activateEpisode(episode);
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
  if (!statisticsView.hidden || !playback.data || event.altKey || event.ctrlKey || event.metaKey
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
