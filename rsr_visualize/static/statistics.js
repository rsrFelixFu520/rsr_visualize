import {node} from "./charts.js";

const plannerXFields = [
  ["track_start_x_m", "F · 开始准备跟随门限", "F · 跟随起点"],
  ["track_full_x_m", "F · 完全跟随门限"],
  ["descent_start_x_m", "F · 下探门限"],
  ["close_x_m", "G · 闭爪门限"],
];
const plannerXKeys = new Set(plannerXFields.map(([field]) => field));
const coordinateLabels = {table: "桌面 X", world: "USD 世界 X"};
const rollingTitle = "滚瓶与进给";
const lightingFields = [
  ["lighting_scale", "L · 顶灯强度倍率", "×"],
  ["light_tint", "LC · 补光色调"],
  ...["R", "G", "B"].map((channel, index) =>
    ["fill_color_rgb", `LC · 补光 ${channel}`, "0–1", index]),
];

const groups = [
  [rollingTitle, [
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
    ...lightingFields,
  ], ["照明", lightingFields]],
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

function categoryName(field, value) {
  const choices = labels[field] ?? {};
  return Object.hasOwn(choices, value) ? choices[value] : value;
}

function displayRange(minimum, maximum) {
  if (minimum === maximum) return [formatted(minimum), ""];
  const short = [formatted(minimum), formatted(maximum)];
  return short[0] === short[1] ? [String(minimum), String(maximum)] : short;
}

function matchButton(className, label, count, select) {
  const button = node("button", className);
  button.type = "button";
  button.disabled = !count;
  button.title = `${label} · ${count} 条`;
  button.setAttribute("aria-label", `筛选 ${button.title} Episode`);
  button.addEventListener("click", select);
  return button;
}

function numericChoices({edges, counts}, scale) {
  return counts.map((count, bin) => {
    const lower = edges[bin];
    const upper = edges[bin + 1];
    const includeUpper = bin === counts.length - 1;
    const [start, end] = displayRange(lower * scale, upper * scale);
    const label = end ? `[${start}, ${end}${includeUpper ? "]" : ")"}` : start;
    return {label, count, match: {lower, upper, includeUpper}};
  });
}

function numericPlot(edges, choices, scale, select) {
  const height = Math.max(...choices.map(choice => choice.count));
  const bars = node("ul", "histogram-bars");
  bars.setAttribute("aria-label", "区间与 Episode 数");
  for (const choice of choices) {
    const {label, count} = choice;
    const bar = node("li", "histogram-bin");
    const button = matchButton("histogram-button", label, count, () => select(choice));
    button.style.setProperty("--bin-height", `${count / height * 100}%`);
    button.append(node("span", "histogram-count", String(count)), node("span", "histogram-fill"));
    bar.append(button);
    bars.append(bar);
  }
  const [start, end] = displayRange(edges[0] * scale, edges.at(-1) * scale);
  const axis = node("div", "histogram-axis");
  axis.append(node("span", "", start), node("span", "", end));
  const plot = node("div", "histogram");
  plot.append(bars, axis);
  return plot;
}

function categoryChoices({rows, other, otherCategories}, field) {
  const choices = rows.map(([value, count]) => ({label: categoryName(field, value), count, match: {value}}));
  if (other) choices.push({
    label: `其他（${otherCategories} 类）`,
    count: other,
    match: {excludedValues: rows.map(([value]) => value)},
  });
  return choices;
}

function categoryPlot(choices, select) {
  const peak = Math.max(...choices.map(choice => choice.count));
  const plot = node("ul", "category-bars");
  plot.setAttribute("aria-label", "类别与 Episode 数");
  for (const choice of choices) {
    const {label, count} = choice;
    const row = node("li", "category-row");
    const button = matchButton("category-button", label, count, () => select(choice));
    const track = node("span", "category-track");
    track.setAttribute("aria-hidden", "true");
    const fill = node("span", "category-fill");
    fill.style.width = `${count / peak * 100}%`;
    track.append(fill);
    button.append(node("span", "category-label", label), track, node("span", "category-count", String(count)));
    row.append(button);
    plot.append(row);
  }
  return plot;
}

function distribution({distributions, total}, [field, title, unit, component, scale = 1], onSelect, variables) {
  const key = component == null ? field : `${field}.${component}`;
  const entry = distributions[key];
  if (!entry) return null;
  const card = node("article", "stats-card");
  card.dataset.variable = field;
  if (component != null) card.dataset.component = component;
  const header = node("div", "stats-card-header");
  const heading = unit ? `${title}（${unit}）` : title;
  header.append(node("h3", "", heading),
    node("span", "stats-coverage", `${entry.count} / ${total} 条`));
  const choices = unit ? numericChoices(entry, scale) : categoryChoices(entry, field);
  const select = ({match, label}) => onSelect({field: key, ...match}, `${heading} · ${label}`);
  variables.push({key, heading, choices: choices.filter(choice => choice.count), select});
  card.append(header, unit ? numericPlot(entry.edges, choices, scale, select) : categoryPlot(choices, select));
  return card;
}

function* episodeSamples(episode) {
  const fields = episode.episodeVariables ?? {};
  const frame = episode.episodeCoordinateFrame === undefined || episode.episodeCoordinateFrame === "usd_world" ?
    "world" : episode.episodeCoordinateFrame;
  if (frame === "table" && Number.isFinite(fields.close_x_m) && Number.isFinite(fields.descent_start_x_m)) {
    yield ["descent_to_close_gap_m.table", fields.close_x_m - fields.descent_start_x_m];
  }
  for (const [field, value] of Object.entries(fields)) {
    let key = field;
    if (plannerXKeys.has(field)) {
      if (!Object.hasOwn(coordinateLabels, frame)) continue;
      key = `${field}.${frame}`;
    }
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) yield [`${key}.${index}`, item];
    } else {
      yield [key, value];
    }
  }
  for (const [field, value] of Object.entries(episode.episodeReadbacks ?? {})) {
    if (Number.isFinite(value)) yield [`readback.${field}`, value];
  }
}

export function episodeParameterGroups(episode) {
  const samples = new Map(episodeSamples(episode));
  const result = [];
  for (const [chartTitle, chartFields, display] of groups) {
    const [title, fields] = display ?? [chartTitle, chartFields];
    const items = [];
    for (const [field, name, unit, component, scale = 1] of fields) {
      const value = samples.get(component == null ? field : `${field}.${component}`);
      const label = name.replace(/^[A-Z]+ · /, "");
      if (unit && Number.isFinite(value) && Number.isFinite(value * scale)) {
        const suffix = unit === "0–1" ? "" : ` ${unit}`;
        items.push([label, formatted(value * scale) + suffix]);
      } else if (!unit && typeof value === "string") {
        items.push([label, categoryName(field, value)]);
      }
    }
    if (chartTitle === rollingTitle && episode.bottleInitialPosition) {
      const {frame, coordinates} = episode.bottleInitialPosition;
      const axes = frame === "table" ? "桌面 XY" : "USD 世界 XYZ";
      items.splice(2, 0, [`瓶心初始位置（${axes}）`, `(${coordinates.map(formatted).join(", ")}) m`]);
    }
    if (items.length) result.push({title, items});
  }
  return result;
}

export function episodeMatches(episode, {field, value, excludedValues, lower, upper, includeUpper}) {
  for (const [key, sample] of episodeSamples(episode)) {
    if (key !== field) continue;
    if (excludedValues) return typeof sample === "string" && !excludedValues.includes(sample);
    if (value !== undefined) return sample === value;
    return Number.isFinite(sample) && lower <= sample && (sample < upper || includeUpper && sample === upper);
  }
  return false;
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
    if (Object.keys(episode.episodeVariables ?? {}).length) labeled++;
    if (Object.values(episode.episodeReadbacks ?? {}).some(Number.isFinite)) measured++;
    for (const [field, value] of episodeSamples(episode)) addSample(field, value);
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

export function renderStatistics(view, result, scope, onSelect) {
  const {labeled, measured, total, distributions} = result;
  const readbackCoverage = measured ? ` · ${measured} / ${total} 条有跟抓读回` : "";
  view.querySelector("#statistics-summary").textContent = `${scope} · ${labeled} / ${total} 条有采样记录${readbackCoverage}`;
  const charts = view.querySelector("#statistics-charts");
  charts.replaceChildren();
  const hasDistributions = Object.keys(distributions).length > 0;
  view.querySelector("#statistics-hint").hidden = !hasDistributions;
  if (!hasDistributions) {
    charts.append(node("div", "empty chart-empty", total ?
      "所选数据源的 Episode 没有采样变量记录。" : "所选数据源暂无可读取的 Episode。"));
    return [];
  }
  const variables = [];
  for (const [title, fields] of groups) {
    const cards = fields.map(field => distribution(result, field, onSelect, variables)).filter(Boolean);
    if (!cards.length) continue;
    const section = node("section", "section stats-section");
    const grid = node("div", "stats-grid");
    grid.append(...cards);
    section.append(node("h2", "", title), grid);
    charts.append(section);
  }
  return variables;
}
