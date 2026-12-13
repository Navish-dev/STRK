// The static site uses Python-generated forecasts, clusters and reference ranges.
// Only the current circle's membership and summary depend on a visitor's clicks.
const pageCache = new Map();

async function readTable(name, signal) {
  if (!pageCache.has(name)) {
    const response = await fetch(`./data/${encodeURIComponent(name)}.json`, {
      signal,
    });
    if (!response.ok) throw Error(response.status);
    pageCache.set(name, await response.json());
  }
  return pageCache.get(name);
}

function summarizeEvents(events) {
  const hours = Array(24).fill(0);
  const week = Array(7).fill(0);
  const categories = {};
  const years = {};
  for (const { time, category } of events) {
    // Timestamps are unzoned. Preserve the recorded wall clock for every visitor.
    const date = new Date(time + "Z");
    const year = date.getUTCFullYear();
    hours[date.getUTCHours()]++;
    week[(date.getUTCDay() + 6) % 7]++;
    years[year] = (years[year] || 0) + 1;
    categories[category] = (categories[category] || 0) + 1;
  }
  return { count: events.length, categories, years, hours, week };
}

function selectCircle(events, lat, lon, radius) {
  const rad = Math.PI / 180;
  const local = events.filter((e) => {
    const a =
      Math.sin(((e.lat - lat) * rad) / 2) ** 2 +
      Math.cos(lat * rad) *
        Math.cos(e.lat * rad) *
        Math.sin(((e.lon - lon) * rad) / 2) ** 2;
    return 2 * 6371.0088 * Math.asin(Math.sqrt(Math.min(1, a))) <= radius;
  });
  return { ...summarizeEvents(local), lat, lon, ids: local.map((e) => e.id) };
}

window.pagesData = async (endpoint, params, signal) => {
  if (endpoint === "dataset") return readTable("dataset", signal);
  const city = params.get("city");
  const category = params.get("category") || "";
  if (endpoint === "predict") {
    const forecasts = await readTable(`${city}-predictions`, signal);
    return forecasts[category];
  }
  const { center, events: all, tables } = await readTable(city, signal);
  const year = Number(params.get("year")) || null;
  const radius = Number(params.get("radius"));
  const events = all.filter(
    (e) =>
      (!year || e.time.startsWith(`${year}-`)) &&
      (!category || e.category === category),
  );
  const selected = selectCircle(
    events,
    Number(params.get("lat") ?? center[0]),
    Number(params.get("lon") ?? center[1]),
    radius,
  );
  const pinned = params.has("pin_lat")
    ? selectCircle(
        events,
        Number(params.get("pin_lat")),
        Number(params.get("pin_lon")),
        radius,
      )
    : null;
  const intervals = {};
  if (!category && selected.count) {
    for (const [name, ranges] of Object.entries(tables[year || "all"])) {
      intervals[name] = ranges[selected.count - 1];
    }
  }
  const k = params.get("k");
  const clusters = k
    ? (await readTable(`${city}-clusters`, signal))[year || "all"][category][k]
    : [];
  return {
    synthetic: true,
    city,
    category,
    year,
    radius,
    center,
    events,
    clusters,
    total: summarizeEvents(events),
    selected,
    pinned,
    intervals,
  };
};
