lucide.createIcons();
const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString("en-IN");
const sfSource = "https://data.sf.gov/resource/wg3w-h783.json";
const map = L.map("street", { preferCanvas: true }).setView([37.76, -122.43], 12);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
}).addTo(map);
const layer = L.layerGroup().addTo(map);
let snapshot, filtered, heat = true, loading = false;

async function json(url) {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error(response.status);
  return response.json();
}

async function india() {
  const { years, series } = await json("data/delhi.json");
  for (const name of Object.keys(series)) $("head").add(new Option(name, name));
  $("head").value = "TOTAL IPC";
  $("head").onchange = () => {
    const values = series[$("head").value];
    $("annual").replaceChildren();
    years.forEach((year, i) => {
      const row = document.createElement("div");
      const bar = document.createElement("meter");
      bar.setAttribute("aria-label", `${year} count`);
      bar.max = Math.max(...values);
      bar.value = values[i];
      row.append(String(year), bar, fmt(values[i]));
      $("annual").append(row);
    });
  };
  $("head").onchange();
}

function render() {
  if (!snapshot) return;
  layer.clearLayers();
  filtered = snapshot.rows.filter(row => !$("filter").value || row[1] === $("filter").value);
  const points = filtered.map(([date, category, lat, lon]) => ({date, category, lat, lon}));
  if (heat) new DensityLayer(points).addTo(layer);
  else for (const point of points) {
    const tip = document.createElement("span");
    tip.textContent = `${point.category} · ${point.date}`;
    L.circleMarker(point, { radius: 4, color: "#ffc456", weight: 1, fillOpacity: 0.65 })
      .bindTooltip(tip).addTo(layer);
  }
  $("scale").hidden = !heat;
  $("density").setAttribute("aria-pressed", heat);
  $("dots").setAttribute("aria-pressed", !heat);
  $("selection").textContent = `${fmt(filtered.length)} of ${fmt(snapshot.rows.length)} report rows · ${snapshot.rows.at(-1)[0]} to ${snapshot.rows[0][0]} (local dates)`;
  $("download").disabled = false;
}

function display(data) {
  if (!data.rows?.length) throw Error("Empty release");
  snapshot = data;
  const selected = $("filter").value;
  const categories = [...new Set(data.rows.map(row => row[1]))].sort();
  $("filter").replaceChildren(new Option("All categories", ""));
  for (const name of categories) $("filter").add(new Option(name, name));
  if (categories.includes(selected)) $("filter").value = selected;
  const label = {synced: "Synced", stale: "Sync failed · last saved data", snapshot: "Saved snapshot"};
  $("fresh").textContent = `${label[data.status] || "Saved snapshot"} · ${new Date(data.fetched).toLocaleString()}`;
  render();
}

async function sync() {
  if ($("sf").hidden || loading) return;
  loading = true;
  try {
    if (document.body.hasAttribute("data-pages")) {
      // Static hosting has no API process. Refresh directly from the public feed.
      const query = new URLSearchParams({
        $select: "row_id,incident_datetime,incident_category,latitude,longitude",
        $where: "latitude is not null and longitude is not null and incident_category is not null",
        $order: "incident_datetime DESC,row_id DESC", $limit: 2000
      });
      const records = await json(`${sfSource}?${query}`);
      display({status: "synced", fetched: new Date().toISOString(), rows: records.map(r =>
        [r.incident_datetime.slice(0, 10), r.incident_category, +(+r.latitude).toFixed(4), +(+r.longitude).toFixed(4)])});
    } else display(await json("/api/police"));
  } catch {
    if (!snapshot) {
      try { display(await json("data/sf.json")); }
      catch { $("fresh").textContent = "Police records unavailable. Try again later."; }
    }
    if (snapshot) $("fresh").textContent = `Offline · saved data from ${new Date(snapshot.fetched).toLocaleString()}`;
  } finally { loading = false; }
}

for (const tab of ["india", "us"]) $(tab).onclick = () => {
  $("delhi").hidden = tab !== "india";
  $("sf").hidden = tab !== "us";
  $("india").setAttribute("aria-pressed", tab === "india");
  $("us").setAttribute("aria-pressed", tab === "us");
  if (tab === "us") {
    map.invalidateSize();
    sync();
  }
};
$("filter").onchange = render;
$("dots").onclick = () => { heat = false; render(); };
$("density").onclick = () => { heat = true; render(); };
$("download").onclick = () => {
  const data = {source: sfSource, fetched: snapshot.fetched,
    fields: ["local_date", "category", "latitude", "longitude"], rows: filtered};
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], {type: "application/json"}));
  a.download = "satark-sfpd.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
india().catch(() => $("annual").textContent = "Annual data unavailable.");
setInterval(sync, 900000);
