import {node} from "./charts.js";

const plannerXFields = [
  ["track_start_x_m", "F · 开始准备跟随门限", "F · 跟随起点"],
  ["track_full_x_m", "F · 完全跟随门限"],
  ["descent_start_x_m", "F · 下探门限"],
  ["close_x_m", "G · 闭爪门限"],
];
const plannerXKeys = new Set(plannerXFields.map(([field]) => field));
const coordinateLabels = {table: "桌面 X", world: "USD 世界 X"};

const groups = [
  ["滚瓶与进给", [
    ["angle_deg", "A · 瓶轴相对桌边角度", "°"],
    ["speed_m_s", "S · 起滚速度", "m/s"],
    ["position_m", "P · 桌宽方向偏移", "m"],
    ["edge_clearance_m", "E · 进给边净距", "m"],
    ["cap_direction", "C · 瓶盖朝向"],
    ["launch_s", "T · 起滚时间", "s"],
    ["pusher_outfit", "H · 推瓶人服装"],
  ]],
  ["机械臂起姿", [
    ...Array.from({length: 6}, (_, axis) =>
      ["initial_joint_offsets_deg", `J · J${axis + 1} 起始偏移`, "°", axis]),
  ]],
  ["跟抓采样门限", [
    ...plannerXFields.map(([field, title]) => [`${field}.table`, `${title} · ${coordinateLabels.table}`, "cm", null, 100]),
    ["descent_to_close_gap_m.table", "下探至闭爪预留距离", "cm", null, 100],
    ...plannerXFields.map(([field, title, worldTitle]) =>
      [`${field}.world`, `${worldTitle ?? title} · ${coordinateLabels.world}`, "m"]),
  ]],
  ["材质与照明", [
    ["table_material", "MT · 桌面材质"],
    ["bottle_material", "MB · 瓶身材质"],
    ["robot_material", "MR · 机械臂外壳"],
    ["wrist_material", "MWR · 腕部外壳"],
    ["wall_material", "MW · 墙面材质"],
    ["lighting_scale", "L · 顶灯强度倍率", "×"],
    ["light_tint", "LC · 补光色调"],
    ...["R", "G", "B"].map((channel, index) =>
      ["fill_color_rgb", `LC · 补光 ${channel}`, "0–1", index]),
  ]],
  ["跟抓位置读回 · 瓶心桌面 X", [
    ["readback.track_start_x_m", "开始跟随时的瓶心", "cm", null, 100],
    ["readback.track_full_x_m", "完全跟随时的瓶心", "cm", null, 100],
    ["readback.descent_gate_x_m", "通过下探门限时的瓶心", "cm", null, 100],
    ["readback.close_start_x_m", "实际开始闭爪时的瓶心", "cm", null, 100],
    ["readback.first_bilateral_contact_x_m", "首次双指接触时的瓶心", "cm", null, 100],
  ]],
  ["准备跟随读回 · 夹持点与专家目标", [
    ...[["start", "开始准备跟随"], ["full_tracking", "完全跟随"]].flatMap(([stage, title]) => [
      [`readback.track_preparation.${stage}.time_s`, `${title}时刻`, "s"],
      [`readback.track_preparation.${stage}.horizontal_error_m`, `${title} · 水平误差`, "mm", null, 1000],
      [`readback.track_preparation.${stage}.vertical_error_m`, `${title} · 垂向误差`, "mm", null, 1000],
    ]),
  ]],
];

const labels = {
  cap_direction: {down: "朝 −Y", up: "朝 +Y"},
  pusher_outfit: {black: "黑", white: "白", beige: "米色", red: "红", colorblock: "拼色"},
  table_material: {
    green_matte: "绿亚光", white_matte: "白亚光", gray_matte: "灰亚光",
    black_rubber: "黑橡胶", oak_wood: "橡木纹", walnut_wood: "胡桃木纹",
    green_forest_matte: "森林绿亚光", green_olive_matte: "橄榄绿亚光", green_sage_matte: "鼠尾草绿亚光",
    green_teal_matte: "蓝绿亚光", green_light_matte: "浅绿亚光",
  },
  bottle_material: {
    clear: "透明", white: "白", milky: "乳白", black: "黑",
    blue_translucent: "半透明蓝", green_translucent: "半透明绿", amber_translucent: "半透明琥珀",
  },
  robot_material: {black_matte: "黑亚光", gray_matte: "灰亚光", white_matte: "白亚光", blue_matte: "蓝亚光"},
  wrist_material: {black_matte: "黑亚光", gray_matte: "灰亚光", blue_matte: "蓝亚光"},
  wall_material: {
    offwhite_matte: "米白亚光", gray_matte: "灰亚光", blue_matte: "蓝亚光",
    beige_wallpaper: "米色墙纸", gray_wallpaper: "灰色墙纸",
  },
  light_tint: {neutral: "中性", soft_red: "弱红", soft_blue: "弱蓝"},
};

const format = new Intl.NumberFormat("zh-CN", {maximumSignificantDigits: 5});

function formatted(value) {
  const magnitude = Math.abs(value);
  return magnitude && (magnitude < 0.001 || magnitude >= 100000) ?
    value.toExponential(4) : format.format(value);
}

function displayRange(minimum, maximum) {
  if (minimum === maximum) return [formatted(minimum), ""];
  const short = [formatted(minimum), formatted(maximum)];
  return short[0] === short[1] ? [String(minimum), String(maximum)] : short;
}

function numericPlot({edges, counts}, scale) {
  if (scale !== 1) edges = edges.map(value => value * scale);
  const height = Math.max(...counts);
  const bars = node("ul", "histogram-bars");
  bars.setAttribute("aria-label", "区间与 Episode 数");
  for (const [bin, count] of counts.entries()) {
    const [start, end] = displayRange(edges[bin], edges[bin + 1]);
    const interval = end ? `[${start}, ${end}${bin === counts.length - 1 ? "]" : ")"}` : start;
    const bar = node("li", "histogram-bin");
    bar.title = `${interval} · ${count} 条`;
    bar.style.setProperty("--bin-height", `${count / height * 100}%`);
    bar.append(node("span", "sr-only", bar.title), node("span", "histogram-count", String(count)));
    bar.lastChild.setAttribute("aria-hidden", "true");
    bar.append(node("div", "histogram-fill"));
    bars.append(bar);
  }
  const [start, end] = displayRange(edges[0], edges.at(-1));
  const axis = node("div", "histogram-axis");
  axis.append(node("span", "", start), node("span", "", end));
  const plot = node("div", "histogram");
  plot.append(bars, axis);
  return plot;
}

function categoryPlot({rows, other, otherCategories}, field) {
  const peak = Math.max(rows[0][1], other);
  const plot = node("ul", "category-bars");
  plot.setAttribute("aria-label", "类别与 Episode 数");
  if (other) rows = [...rows, [null, other]];
  for (const [value, count] of rows) {
    const row = node("li", "category-row");
    const name = value === null ? `其他（${otherCategories} 类）` :
      (Object.hasOwn(labels[field], value) ? labels[field][value] : value);
    const track = node("div", "category-track");
    track.setAttribute("aria-hidden", "true");
    const fill = node("div", "category-fill");
    fill.style.width = `${count / peak * 100}%`;
    track.append(fill);
    row.title = `${value ?? name} · ${count} 条`;
    row.append(node("span", "category-label", name), track, node("span", "category-count", String(count)));
    plot.append(row);
  }
  return plot;
}

function distribution({distributions, total}, [field, title, unit, component, scale = 1]) {
  const entry = distributions[component == null ? field : `${field}.${component}`];
  if (!entry) return null;
  const card = node("article", "stats-card");
  card.dataset.variable = field;
  if (component != null) card.dataset.component = component;
  const header = node("div", "stats-card-header");
  header.append(node("h3", "", unit ? `${title}（${unit}）` : title),
    node("span", "stats-coverage", `${entry.count} / ${total} 条`));
  card.append(header, unit ? numericPlot(entry, scale) : categoryPlot(entry, field));
  return card;
}

export function summarizeStatistics(episodes) {
  const samples = new Map();
  let total = 0;
  let labeled = 0;
  let measured = 0;
  const addSample = (key, value) => {
    if (typeof value !== "string" && !Number.isFinite(value)) return;
    if (!samples.has(key)) samples.set(key, []);
    samples.get(key).push(value);
  };
  for (const episode of episodes) {
    if (episode.status !== "ready") continue;
    total++;
    const fields = episode.episodeVariables ?? {};
    const variables = Object.entries(fields);
    if (variables.length) labeled++;
    const frame = episode.episodeCoordinateFrame === undefined || episode.episodeCoordinateFrame === "usd_world" ?
      "world" : episode.episodeCoordinateFrame;
    if (frame === "table" && Number.isFinite(fields.close_x_m) && Number.isFinite(fields.descent_start_x_m)) {
      addSample("descent_to_close_gap_m.table", fields.close_x_m - fields.descent_start_x_m);
    }
    for (const [field, value] of variables) {
      let distributionKey = field;
      if (plannerXKeys.has(field)) {
        if (!Object.hasOwn(coordinateLabels, frame)) continue;
        distributionKey = `${field}.${frame}`;
      }
      if (Array.isArray(value)) value.forEach((item, index) => addSample(`${distributionKey}.${index}`, item));
      else addSample(distributionKey, value);
    }
    const readbacks = Object.entries(episode.episodeReadbacks ?? {}).filter(([, value]) => Number.isFinite(value));
    if (readbacks.length) measured++;
    for (const [field, value] of readbacks) addSample(`readback.${field}`, value);
  }
  const distributions = Object.create(null);
  for (const [field, values] of samples) {
    const count = values.length;
    if (typeof values[0] === "string") {
      const counts = new Map();
      for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
      const rows = [...counts].sort(([a, first], [b, second]) => second - first || a.localeCompare(b)).slice(0, 12);
      distributions[field] = {count, rows, otherCategories: counts.size - rows.length,
        other: count - rows.reduce((sum, [, frequency]) => sum + frequency, 0)};
    } else {
      let min = Infinity;
      let max = -Infinity;
      for (const value of values) {
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
      const size = min === max ? 1 : Math.min(12, Math.ceil(Math.log2(count) + 1));
      const edges = Array.from({length: size + 1}, (_, index) => min * (1 - index / size) + max * (index / size));
      const counts = Array(size).fill(0);
      for (const value of values) {
        const edge = edges.findIndex(edge => value < edge);
        counts[edge < 0 ? size - 1 : Math.max(0, edge - 1)]++;
      }
      distributions[field] = {count, edges, counts};
    }
  }
  return {total, labeled, measured, distributions};
}

export function renderStatistics(view, result, scope) {
  const {labeled, measured, total, distributions} = result;
  const readbackCoverage = measured ? ` · ${measured} / ${total} 条有跟抓读回` : "";
  view.querySelector("#statistics-summary").textContent = `${scope} · ${labeled} / ${total} 条有采样记录${readbackCoverage}`;
  const charts = view.querySelector("#statistics-charts");
  charts.replaceChildren();
  if (!Object.keys(distributions).length) {
    charts.append(node("div", "empty chart-empty", total ?
      "所选数据源的 Episode 没有采样变量记录。" : "所选数据源暂无可读取的 Episode。"));
    return;
  }
  for (const [title, fields] of groups) {
    const cards = fields.map(field => distribution(result, field)).filter(Boolean);
    if (!cards.length) continue;
    const section = node("section", "section stats-section");
    const grid = node("div", "stats-grid");
    grid.append(...cards);
    section.append(node("h2", "", title), grid);
    charts.append(section);
  }
}
