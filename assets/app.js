const $ = (id) => document.getElementById(id);
const amber = "#ffc456";
const blue = "#74ceff";
const palette = [
  amber,
  blue,
  "#ffe075",
  "#c792ff",
  "#6ce6a9",
  "#fb85ba",
  "#b9ddff",
  "#e9f582",
];
let dataset, result, focus, pin, request, timer;
let grouped = false;
let heatmap = false;
let predicting = false;
let pendingFit = true;

lucide.createIcons();
const map = L.map("map", {
  zoomControl: false,
  preferCanvas: true,
  zoomSnap: 0.25,
  minZoom: 2,
  maxZoom: 16,
});
map.attributionControl.setPrefix(false);
const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution:
    '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
}).addTo(map);
tiles.on("tileerror", () => ($("offline").hidden = false));
tiles.on("load", () => {
  const loaded = document.querySelectorAll(".leaflet-tile-loaded");
  $("offline").hidden = [...loaded].some((tile) => tile.naturalWidth > 1);
});
const overlay = L.layerGroup().addTo(map);
L.control.scale({ imperial: false, position: "bottomleft" }).addTo(map);
let previousOffset = 0;
new ResizeObserver(() => {
  if ($("mapView").hidden) return;
  const offset = mapOffset();
  map.invalidateSize();
  if (!pendingFit && offset !== previousOffset) {
    map.panBy([(offset - previousOffset) / 2, 0], { animate: false });
  }
  previousOffset = offset;
}).observe($("map"));

function options(id, values, all) {
  const node = $(id);
  node.replaceChildren();
  if (all) node.add(new Option(all, ""));
  for (const value of values) node.add(new Option(value, value));
}

async function getData(endpoint, params = new URLSearchParams(), signal) {
  if (window.pagesData) return window.pagesData(endpoint, params, signal);
  const response = await fetch(`/api/${endpoint}?${params}`, { signal });
  if (!response.ok) throw Error(response.status);
  return response.json();
}

async function init() {
  try {
    dataset = await getData("dataset");
    options("city", dataset.cities);
    options(
      "year",
      dataset.years,
      `${dataset.years[0]} – ${dataset.years.at(-1)}`,
    );
    options("category", dataset.categories, "All categories");
    $("city").value = "Delhi";
    $("datasetInfo").textContent =
      `${dataset.count.toLocaleString("en-IN")} synthetic events across ${dataset.cities.length} Indian cities. Locations are randomly scattered around city centres, dates are random, and category frequencies are weighted. This dataset cannot measure real crime or safety.`;
    setView(location.hash === "#time", location.hash === "#forecast");
    refresh();
  } catch (error) {
    $("error").hidden = false;
  }
}

function refresh(delay = 0) {
  clearTimeout(timer);
  request?.abort();
  $("chanceButton").disabled =
    $("exportButton").disabled =
    $("pin").disabled =
      true;
  $("error").hidden = true;
  $("stats").setAttribute("aria-busy", "true");
  $("forecastView").setAttribute("aria-busy", "true");
  timer = setTimeout(load, delay);
}

async function load() {
  const controller = new AbortController();
  request = controller;
  const params = new URLSearchParams({
    city: $("city").value,
    radius: $("radius").value,
  });
  for (const field of ["category", "year"])
    if ($(field).value) params.set(field, $(field).value);
  if (focus) {
    params.set("lat", focus[0]);
    params.set("lon", focus[1]);
  }
  if (pin) {
    params.set("pin_lat", pin[0]);
    params.set("pin_lon", pin[1]);
  }
  if (grouped) params.set("k", $("k").value);
  try {
    if (predicting) {
      const selection = new URLSearchParams({
        city: $("city").value,
        category: $("category").value,
      });
      const series = await getData("predict", selection, controller.signal);
      if (controller.signal.aborted) return;
      showForecast(series);
      $("forecastView").removeAttribute("aria-busy");
      $("exportButton").disabled = false;
      return;
    }
    const next = await getData("explore", params, controller.signal);
    if (controller.signal.aborted) return;
    result = next;
    render();
    $("chanceButton").disabled =
      $("exportButton").disabled =
      $("pin").disabled =
        false;
    $("stats").removeAttribute("aria-busy");
  } catch (error) {
    if (!controller.signal.aborted) {
      console.error(error);
      $("error").hidden = false;
    }
  }
}

function mapOffset() {
  return Math.max(0, $("map").offsetWidth - $("mapView").offsetWidth);
}

function fit(all = false) {
  if (!result || $("mapView").hidden) return;
  const [lat, lon] = result.center;
  const span = all ? 0.265 : 0.152;
  previousOffset = mapOffset();
  map.fitBounds(
    [
      [lat - span, lon - span],
      [lat + span, lon + span],
    ],
    { paddingTopLeft: [10, 62], paddingBottomRight: [previousOffset + 10, 42], animate: false },
  );
  pendingFit = false;
}

function circle(area, color, letter) {
  const center = [area.lat, area.lon];
  L.circle(center, {
    radius: result.radius * 1000,
    color,
    weight: 1.6,
    fillOpacity: 0.065,
    dashArray: letter === "A" ? "4 5" : "8 5",
    interactive: false,
  }).addTo(overlay);
  const icon = L.divIcon({
    className: "centerMarker",
    iconSize: [32, 32],
    html: `<span style="--marker:${color}">${letter || "●"}</span>`,
  });
  L.marker(center, { icon, interactive: false, keyboard: false }).addTo(
    overlay,
  );
}

function drawMap() {
  overlay.clearLayers();
  if (pendingFit) fit();
  const { events, clusters, selected, pinned } = result;
  const inside = new Set(selected.ids);
  const reference = new Set(pinned?.ids);
  const group = new Map();
  clusters.forEach((c, i) => c.ids.forEach((id) => group.set(id, i)));
  if (pinned) circle(pinned, blue, "A");
  circle(selected, amber, pinned ? "B" : "");
  if (heatmap) new DensityLayer(events).addTo(overlay);
  for (const e of heatmap ? [] : events) {
    const color = grouped
      ? palette[group.get(e.id)]
      : inside.has(e.id)
        ? amber
        : reference.has(e.id)
          ? blue
          : "#a3bdda";
    const highlighted = inside.has(e.id) || reference.has(e.id) || grouped;
    L.circleMarker([e.lat, e.lon], {
      radius: highlighted ? 4.6 : 3,
      fillColor: color,
      fillOpacity: highlighted ? 1 : 0.78,
      color: highlighted ? color : "#10202b",
      weight: highlighted ? 6 : 1,
      opacity: highlighted ? 0.21 : 0.85,
      bubblingMouseEvents: true,
    })
      .bindTooltip(
        `<b>${e.category}</b><br>${e.time.replace("T", " ")} · Synthetic`,
      )
      .addTo(overlay);
  }
  clusters.forEach((c, i) => {
    const icon = L.divIcon({
      className: "clusterMarker",
      iconSize: [32, 32],
      html: `<span style="background:${palette[i]}">${c.ids.length}</span>`,
    });
    L.marker([c.lat, c.lon], {
      icon,
      interactive: false,
      keyboard: false,
    }).addTo(overlay);
  });
  $("mapLegend").innerHTML = heatmap
    ? 'Sparse <span class="ramp"></span> Dense · relative to view'
    : grouped
    ? `${clusters.length} groups · labels show event counts`
    : `<i></i>${pinned ? "Area B" : "In radius"} ${pinned ? '<i class="blue"></i>Area A' : ""}<i class="gray"></i>Other events`;
  $("hint").textContent = events.length
    ? `Click the map to move ${pinned ? "area B" : "the centre"}`
    : "No events match these filters";
}

const coords = (a) => `${Math.abs(a.lat).toFixed(4)}° ${a.lat < 0 ? "S" : "N"}, ${Math.abs(a.lon).toFixed(4)}° ${a.lon < 0 ? "W" : "E"}`;
const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(1)}%` : "—");

function preview(area) {
  const annual = !result.year;
  const labels = annual ? dataset.years : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const values = annual ? labels.map(y => area.years[y] || 0) : area.week;
  const max = Math.max(...values, 1);
  const points = values.map((v, i) => `${8 + i * 284 / (labels.length - 1)},${62 - v * 48 / max}`);
  $("trendPreview").innerHTML = `
    <span class="row">Incident trend <span class="period">${annual ? "Yearly" : "By day"} ↗</span></span>
    <svg viewBox="0 0 300 68" aria-hidden="true">
      <defs><linearGradient id="fade" x2="0" y2="1">
        <stop stop-color="${amber}" stop-opacity=".35"/><stop offset="1" stop-color="${amber}" stop-opacity="0"/>
      </linearGradient></defs>
      <path d="M8 64 L${points.join(" ")} L292 64Z" stroke="none" fill="url(#fade)"/>
      <polyline points="${points.join(" ")}" fill="none" stroke="${amber}" stroke-width="2"/>
      ${points.map((point,i) => {
        const [x,y] = point.split(",");
        return `<circle cx="${x}" cy="${y}" r="3" fill="${amber}"><title>${labels[i]}: ${values[i]}</title></circle>`;
      }).join("")}
    </svg>
    <span class="row period">${labels.map(label => `<span>${label}</span>`).join("")}</span>`;
}

function render() {
  const {
    selected: a,
    pinned: b,
    total,
    city,
    radius,
    category,
    year,
  } = result;
  const reference = b || total;
  const shared = b ? b.ids.filter((id) => a.ids.includes(id)).length : 0;
  const delta = a.count - reference.count;
  const label = b ? "Area B" : "Selected area";
  const comparison = `${delta === 0 ? "Equal counts" : `${Math.abs(delta)} ${delta > 0 ? "more" : "fewer"} in B`} · ${shared} shared events`;
  $("coordinates").textContent = (b ? "B · " : "") + coords(a);
  $("place").textContent = city;
  preview(a);
  const categories = dataset.categories.filter(
    (c) => !category || category === c,
  );
  const ranges = Object.entries(result.intervals)
    .map(([name, [lo, hi]]) => {
      const count = a.categories[name] || 0;
      const unusual = count < lo || count > hi;
      return `<tr><td>${name}</td><td>${count}</td><td>${lo}–${hi}</td><td>${unusual ? "Outside" : "Within"}</td></tr>`;
    })
    .join("");
  $("experiment").innerHTML = ranges
    ? `<p>Imagine choosing ${a.count} of the ${total.count} matching ${city} records at random. How does ${label.toLowerCase()} compare?</p>
    <table><thead><tr><th>Category</th><th>Actual</th><th>Range</th><th>Result</th></tr></thead><tbody>${ranges}</tbody></table>`
    : `<p>${category ? "Choose All categories to compare the incident mix." : "Select an area containing at least one event."}</p>`;
  const rows = categories
    .sort((x, y) => (a.categories[y] || 0) - (a.categories[x] || 0))
    .map((c) => {
      const n = a.categories[c] || 0;
      const ref = reference.categories[c] || 0;
      return `<div class="barRow" title="${label}: ${pct(n, a.count)} · ${b ? "Area A" : city}: ${pct(ref, reference.count)}"><span>${c}</span><div class="track">
      <div style="width:${(100 * n) / (a.count || 1)}%"></div>
      ${reference.count ? `<em style="left:${(100 * ref) / reference.count}%"></em>` : ""}
      </div><b>${n}</b></div>`;
    })
    .join("");
  $("stats").innerHTML = `
    <section class="counts">
      <div class="row"><div><span>${b ? label : "In radius"}</span><strong>${a.count}</strong></div>
      <div><span>${b ? "Area A" : "City total"}</span><strong>${reference.count}</strong></div>
      ${b ? "" : `<div class="ring" title="Share of matching city incidents in the selected radius" style="--share:${total.count ? a.count / total.count * 360 : 0}deg"><b>${pct(a.count, total.count)}</b></div>`}</div>
      ${b ? `<p>${comparison}</p>` : ""}
    </section>
    <section class="mix"><h2>${category ? "Category share" : "Incident breakdown"}</h2>
      <div class="key" ${category ? "hidden" : ""}><span></span>${b ? "Area B" : "In radius"} share <em></em>${b ? "Area A" : "City"} share</div>
      ${category ? `<p>${label}: ${pct(a.count, total.count)} of ${city}’s ${total.count} ${category.toLowerCase()} records.${b ? ` Area A: ${pct(b.count, total.count)}.` : ""}</p>` : rows}
      ${!a.count ? "<p>Move the centre or expand the radius to include events.</p>" : ""}
    </section>`;
  $("pin").querySelector("span").textContent = b
    ? "End comparison"
    : "Compare two areas";
  $("compareHelp").textContent = b
    ? `A is pinned. Select another point for B.`
    : "";
  $("compareHelp").hidden = !b;
  const detail = `${city} · ${category || "All categories"} · ${year || "All years"} · ${radius} km`;
  $("exportInfo").textContent =
    `${detail}. ${a.count} selected events${b ? `, ${b.count} in area A` : ""}. Synthetic data only.`;
  $("report").innerHTML =
    `<h1>SATARK · ${detail}</h1><p>Synthetic events only. Not a forecast or a measure of public safety.</p>
    <p>${label}: ${coords(a)}${b ? ` · A: ${coords(b)}` : ""}</p>${$("stats").innerHTML}`;
  drawMap();
  renderTime(a, b);
}

function renderTime(a, b) {
  function chart(title, labels, values, second) {
    const peak = Math.max(1, ...values, ...(second || []));
    const columns = values
      .map((n, i) => {
        const value = second ? `B: ${n} · A: ${second[i]}` : `${n} events`;
        return `<div class="column" title="${labels[i]} · ${value}"><div class="bars">
        <div style="height:${(n * 100) / peak}%"><b>${n}</b></div>
        ${second ? `<div style="height:${(second[i] * 100) / peak}%"><b>${second[i]}</b></div>` : ""}
        </div><span>${labels[i]}</span></div>`;
      })
      .join("");
    return `<section><h3>${title}</h3><div class="histogram">${columns}</div></section>`;
  }
  const years = result.year ? [result.year] : dataset.years;
  const annual = (area) => years.map((y) => area.years[y] || 0);
  const blocks = (hours) =>
    Array.from({ length: 8 }, (_, i) =>
      hours.slice(i * 3, i * 3 + 3).reduce((x, y) => x + y, 0),
    );
  $("timeView").innerHTML =
    `<div class="row"><h2>${result.city} · Event counts</h2>
    <div class="key"><span></span>${b ? 'Area B <span class="blue"></span>Area A' : "Selected area"}</div></div>
    ${chart("Time of day · 3-hour intervals", ["00", "03", "06", "09", "12", "15", "18", "21"], blocks(a.hours), b && blocks(b.hours))}
    ${chart("Day of week", ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], a.week, b?.week)}
    ${chart("Year", years, annual(a), b && annual(b))}
    <p>Times use the recorded clock values. These synthetic timestamps were sampled randomly.</p>`;
}

function setView(time, prediction = false) {
  const switched = prediction !== predicting;
  predicting = prediction;
  const view = prediction ? "forecast" : time ? "time" : "map";
  document.body.dataset.view = view;
  document.title = `SATARK · ${prediction ? "Forecast" : time ? "Time patterns" : "Map explorer"}`;
  history.replaceState(null, "", view === "map" ? location.pathname : `#${view}`);
  for (const name of ["forecastView", "monthFilter", "evaluation"])
    $(name).hidden = !predicting;
  for (const name of ["areaPanel", "yearFilter"]) $(name).hidden = predicting;
  $("timeView").hidden = !time || predicting;
  $("mapView").hidden = time || predicting;
  $("forecast").setAttribute("aria-pressed", predicting);
  $("patterns").setAttribute("aria-pressed", time && !predicting);
  $("explorer").setAttribute("aria-pressed", !time && !predicting);
  if (!time && !predicting) {
    map.invalidateSize();
    if (pendingFit && !switched) fit();
  }
  if (switched) refresh();
}

function setMode(value, heat = false) {
  grouped = value;
  heatmap = heat;
  $("points").setAttribute("aria-pressed", !value && !heat);
  $("heat").setAttribute("aria-pressed", heat);
  $("clusters").setAttribute("aria-pressed", value);
  $("clusterSettings").hidden = !value;
  refresh();
}

function reset() {
  $("month").selectedIndex = 0;
  focus = pin = null;
  pendingFit = true;
  $("category").value = $("year").value = "";
  $("radius").value = 10;
  $("radius").style.removeProperty("--progress");
  $("km").textContent = "10 km";
  $("k").value = 5;
  setMode(false);
}

map.on("click", (e) => {
  const point = e.latlng.wrap();
  focus = [point.lat, point.lng];
  refresh();
});
$("pin").onclick = () => {
  pin = pin ? null : [result.selected.lat, result.selected.lon];
  setView(false);
  if (pin) $("mapView").scrollIntoView({ block: "nearest" });
  refresh();
};
$("coordinates").title = "Latitude, longitude";
$("coordinateForm").onsubmit = (e) => {
  e.preventDefault();
  focus = [+$("lat").value, +$("lon").value];
  $("coords").close();
  setView(false);
  map.panTo(map.unproject(map.project(focus).add([mapOffset() / 2, 0])));
  refresh();
};
$("radius").oninput = () => {
  $("km").textContent = `${$("radius").value} km`;
  $("radius").style.setProperty("--progress", `${(($("radius").value - 1) / 24) * 100}%`);
  refresh(100);
};
$("city").onchange = () => {
  focus = pin = null;
  pendingFit = true;
  refresh();
};
$("category").onchange = $("year").onchange = $("k").onchange = () => refresh();
$("reset").onclick = reset;
$("clusters").onclick = () => setMode(true);
$("points").onclick = () => setMode(false);
$("heat").onclick = () => setMode(false, true);
$("explorer").onclick = () => setView(false);
$("forecast").onclick = () => setView(false, true);
$("exportButton").onclick = () =>
  predicting ? exportForecast() : $("export").showModal();
$("patterns").onclick = () => setView(true);
$("trendPreview").onclick = () => setView(true);
$("plus").onclick = () => map.zoomIn();
$("minus").onclick = () => map.zoomOut();
$("recenter").onclick = () => fit(true);
$("retry").onclick = () => (dataset ? refresh() : init());
document.querySelectorAll("[data-open]").forEach(
  (button) =>
    (button.onclick = () => {
      if (button.dataset.open === "coords") {
        $("lat").value = result?.selected.lat ?? "";
        $("lon").value = result?.selected.lon ?? "";
      }
      $(button.dataset.open).showModal();
    }),
);
$("print").onclick = () => {
  $("export").close();
  window.print();
};
$("csv").onclick = () => {
  const { events, selected, pinned, city, radius } = result;
  const lines = [
    "synthetic,city,id,timestamp,category,latitude,longitude,radius_km,in_selection,in_pinned_area",
  ];
  for (const e of events) {
    const active = selected.ids.includes(e.id);
    const saved = pinned?.ids.includes(e.id) ?? false;
    if (active || saved)
      lines.push(
        [
          true,
          city,
          e.id,
          e.time,
          e.category,
          e.lat,
          e.lon,
          radius,
          active,
          saved,
        ].join(","),
      );
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([lines.join("\r\n")], { type: "text/csv" }),
  );
  link.download = `satark-${city}-synthetic.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  $("export").close();
};
init();
