const plotMargin = {left: 44, right: 12, top: 10, bottom: 25};

export function node(tag, className = "", content = "") {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content) element.textContent = content;
  return element;
}

export function frameAt(times, time) {
  let first = 0;
  let last = times.length;
  while (first < last) {
    const middle = (first + last) >> 1;
    if (times[middle] <= time) first = middle + 1;
    else last = middle;
  }
  return Math.max(0, first - 1);
}

export function closestFrame(times, time) {
  const low = frameAt(times, time);
  const high = Math.min(times.length - 1, low + 1);
  return time - times[low] > times[high] - time ? high : low;
}

function pretty(value) {
  const magnitude = Math.abs(value);
  if (magnitude && (magnitude < .001 || magnitude >= 1000)) return value.toExponential(1);
  return Number(value.toFixed(3)).toString();
}

function interval(span, ticks) {
  const rough = span / ticks;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const scaled = rough / magnitude;
  return ([1, 2, 2.5, 5, 10].find(step => step >= scaled) ?? 10) * magnitude;
}

function limits(lines) {
  let min = Infinity;
  let max = -Infinity;
  for (const line of lines) {
    for (const value of line.values) {
      if (value === null) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  const padding = min === max ? Math.max(Math.abs(min) * .1, .05) : (max - min) * .07;
  const step = interval(max - min + padding * 2, 4);
  return [Math.floor((min - padding) / step) * step, Math.ceil((max + padding) / step) * step, step];
}

function draw(view, span) {
  const {plot, canvas, lines, range, stepped} = view;
  const width = plot.clientWidth;
  const height = plot.clientHeight;
  if (width < 60 || height < 50) return;
  const pixelRatio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  const ctx = canvas.getContext("2d");
  ctx.scale(pixelRatio, pixelRatio);
  const {left, right, top, bottom} = plotMargin;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const axisY = top + plotHeight;
  const [min, max, step] = range;
  const x = time => left + plotWidth * time / span;
  const y = value => top + plotHeight * (max - value) / (max - min);
  ctx.font = '10px "IBM Plex Mono", Consolas, monospace';
  ctx.lineWidth = 1;
  ctx.textBaseline = "middle";
  ctx.textAlign = "right";
  for (let tick = 0; tick <= Math.round((max - min) / step); tick++) {
    const value = min + tick * step;
    const position = y(value);
    ctx.strokeStyle = "#edf1f7";
    ctx.beginPath();
    ctx.moveTo(left, position);
    ctx.lineTo(left + plotWidth, position);
    ctx.stroke();
    ctx.fillStyle = "#64758e";
    ctx.fillText(pretty(Math.abs(value) < step * 1e-6 ? 0 : value), left - 7, position);
  }
  const timeStep = interval(span, Math.max(3, Math.floor(plotWidth / 53)));
  ctx.textBaseline = "top";
  ctx.textAlign = "center";
  for (let tick = 0; tick * timeStep <= span + timeStep * 1e-6; tick++) {
    const time = tick * timeStep;
    const position = x(time);
    ctx.strokeStyle = "#edf1f7";
    ctx.beginPath();
    ctx.moveTo(position, top);
    ctx.lineTo(position, axisY);
    ctx.stroke();
    ctx.fillStyle = "#64758e";
    if (position < width - 16) ctx.fillText(pretty(time), position, axisY + 8);
  }
  ctx.textAlign = "right";
  ctx.fillText("s", width - 1, axisY + 8);
  ctx.strokeStyle = "#dce4f1";
  ctx.beginPath();
  ctx.moveTo(left, top);
  ctx.lineTo(left, axisY);
  ctx.lineTo(left + plotWidth, axisY);
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.rect(left - 2, top - 1, plotWidth + 4, plotHeight + 2);
  ctx.clip();
  ctx.lineJoin = "round";
  for (const line of lines) {
    ctx.strokeStyle = line.color;
    ctx.fillStyle = line.color;
    ctx.lineWidth = 1.65;
    ctx.setLineDash(line.dash);
    ctx.beginPath();
    let prior = null;
    const singlePoints = [];
    for (let index = 0; index < line.values.length; index++) {
      const value = line.values[index];
      if (value === null) {
        prior = null;
        continue;
      }
      const px = x(line.times[index]);
      const py = y(value);
      if (prior === null) {
        ctx.moveTo(px, py);
        if (line.values[index + 1] == null) singlePoints.push([px, py]);
      } else {
        if (stepped) ctx.lineTo(px, y(prior));
        ctx.lineTo(px, py);
      }
      prior = value;
    }
    ctx.stroke();
    for (const [px, py] of singlePoints) {
      ctx.beginPath();
      ctx.arc(px, py, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

export class Charts {
  constructor(container, seek) {
    this.container = container;
    this.seek = seek;
    this.views = [];
    this.span = 1;
    this.time = 0;
    this.hover = null;
    this.resize = new ResizeObserver(entries => {
      for (const entry of entries) {
        const view = this.views.find(item => item.plot === entry.target);
        if (view) draw(view, this.span);
      }
      this.moveMarkers();
    });
  }

  render(episodes, signal, decorate, message) {
    this.resize.disconnect();
    this.views = [];
    this.hover = null;
    this.container.replaceChildren();
    if (message) {
      this.container.append(node("div", "empty chart-empty", message));
      return;
    }
    this.span = Math.max(...episodes.map(episode => episode.duration), .001);
    const groups = new Map();
    for (const episode of episodes) {
      for (const series of episode.series) {
        if (series.signal !== signal) continue;
        const key = JSON.stringify([series.group, series.joint, series.unit]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({...series, times: episode.times, ...decorate(episode)});
      }
    }
    if (!groups.size) {
      this.container.append(node("div", "empty chart-empty", "已选 Episode 中没有这个信号。"));
      return;
    }
    for (const lines of groups.values()) {
      const {group, joint, unit} = lines[0];
      const card = node("article", "chart");
      const title = node("div", "chart-title");
      title.append(node("h3", "", joint), node("small", "", unit ? `${group} · ${unit}` : group));
      const plot = node("div", "plot");
      const canvas = node("canvas");
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", `${group} ${joint} 轨迹，${lines.length} 条曲线`);
      const marker = node("div", "marker");
      const tooltip = node("div", "tooltip");
      tooltip.hidden = true;
      plot.append(canvas, marker, tooltip);
      card.append(title, plot);
      this.container.append(card);
      const view = {plot, canvas, marker, tooltip, lines, range: limits(lines), stepped: signal === "command"};
      this.views.push(view);
      this.resize.observe(plot);
      this.bindPointer(view);
    }
    this.moveMarkers();
  }

  bindPointer(view) {
    const {plot} = view;
    let pointer = null;
    plot.addEventListener("pointerdown", event => {
      if (!event.isPrimary || event.button !== 0 || this.pointerTime(view, event) === null) return;
      pointer = event.pointerId;
      plot.setPointerCapture(pointer);
      this.hoverAt(view, event, true);
    });
    plot.addEventListener("pointermove", event => {
      if (event.pointerId === pointer) this.hoverAt(view, event, true);
      else if (pointer === null && event.pointerType !== "touch") this.hoverAt(view, event);
    });
    plot.addEventListener("pointerup", event => {
      if (event.pointerId !== pointer) return;
      this.hoverAt(view, event, true);
      pointer = null;
      if (event.pointerType === "touch" || this.pointerTime(view, event) === null) this.clearHover(view);
    });
    plot.addEventListener("lostpointercapture", event => {
      if (event.pointerId !== pointer) return;
      pointer = null;
      this.clearHover(view);
    });
    plot.addEventListener("pointerleave", () => {
      if (pointer === null) this.clearHover(view);
    });
  }

  clearHover(view) {
    this.hover = null;
    view.tooltip.hidden = true;
    this.moveMarkers();
  }

  pointerTime(view, event, dragging = false) {
    const {left, right, top, bottom} = plotMargin;
    const box = view.plot.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    if (!dragging && (x < left || x > box.width - right || y < top || y > box.height - bottom)) return null;
    const fraction = (x - left) / (box.width - left - right);
    return Math.min(1, Math.max(0, fraction)) * this.span;
  }

  hoverAt(view, event, dragging = false) {
    const time = this.pointerTime(view, event, dragging);
    if (time === null) {
      this.clearHover(view);
      return;
    }
    this.hover = time;
    this.seek(time, dragging);
    this.moveMarkers();
    const {tooltip, lines, plot} = view;
    tooltip.hidden = false;
    tooltip.replaceChildren(node("div", "tooltip-time", `${time.toFixed(3)} s`));
    for (const line of lines) {
      const row = node("div", "tooltip-row");
      const mark = node("i", "series-dot");
      mark.style.setProperty("--series-color", line.color);
      const value = time > line.times.at(-1) ? null : line.values[
        view.stepped ? frameAt(line.times, time) : closestFrame(line.times, time)
      ];
      row.append(mark, node("span", "", line.label), node("strong", "", value === null ? "—" : pretty(value)));
      tooltip.append(row);
    }
    const x = event.clientX - plot.getBoundingClientRect().left;
    tooltip.style.top = "8px";
    tooltip.style.left = `${Math.max(3, x + 12 + tooltip.offsetWidth > plot.clientWidth ? x - tooltip.offsetWidth - 12 : x + 12)}px`;
  }

  setTime(time) {
    this.time = time;
    this.moveMarkers();
  }

  moveMarkers() {
    const {left, right} = plotMargin;
    const time = this.hover ?? this.time;
    for (const view of this.views) {
      view.marker.hidden = time === null || time > this.span;
      view.marker.classList.toggle("hover", this.hover !== null);
      if (!view.marker.hidden) {
        view.marker.style.left = `${left + (view.plot.clientWidth - left - right) * time / this.span}px`;
      }
    }
  }
}
