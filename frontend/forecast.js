let forecastData;
const monthName = (month, short = false) =>
  new Date(`${month}-01T00:00:00`).toLocaleDateString("en", {
    month: short ? "short" : "long",
    year: short ? "2-digit" : "numeric",
  });

function showForecast(series) {
  forecastData = series;
  const months = series.months;
  const select = $("month");
  const previous = select.value;
  select.replaceChildren(
    ...[...months]
      .reverse()
      .map((m) => new Option(monthName(m.month), m.month)),
  );
  if (months.some((m) => m.month === previous)) select.value = previous;
  select.onchange = drawForecast;
  drawForecast();
}

function drawForecast() {
  const { months, city, category, mae, start, end } = forecastData;
  const i = months.findIndex((m) => m.month === $("month").value);
  const m = months[i];
  const actual = m.actual !== null;
  const error = Math.abs(m.actual - m.estimate);
  const peak = Math.max(...months.flatMap((d) => [d.high, d.actual]), 1);
  const height = (n) => `${(90 * n) / peak}%`;
  const plot = months
    .map(
      (r, index) => `<button data-index="${index}" aria-pressed="${i === index}"
    title="${monthName(r.month)} · Predicted ${r.estimate.toFixed(2)} · Recorded ${r.actual ?? "unavailable"}">
    <span class="band" style="bottom:${height(r.low)};height:${height(r.high - r.low)}"></span>
    <span class="modelPoint" style="bottom:${height(r.estimate)}"></span>
    ${r.actual !== null ? `<span class="actualPoint" style="bottom:${height(r.actual)}">${r.actual}</span>` : ""}
    <span class="dateLabel">${monthName(r.month, true).split(" ")[0]}</span>
  </button>`,
    )
    .join("");
  $("forecastView").innerHTML = `
    <section class="projection">
      <div class="row"><h1>Crime prediction</h1><span class="mode">${actual ? "Historical replay" : "Next month"}</span></div>
      <p>${city} · ${category || "All categories"} · ${monthName(m.month)}</p>
      <div class="projectedNumbers">
        <div><strong>${m.estimate.toFixed(1)}</strong>Expected incidents</div>
        <div><strong>${m.low}–${m.high}</strong>90% model interval</div>
        <div><strong>${actual ? m.actual : m.previous}</strong>${actual ? "Recorded incidents" : "Previous month"}</div>
      </div>
      <p>${actual ? `Absolute error: ${error.toFixed(2)} incidents. The model trained only on months before ${monthName(m.month)}.` : `The records end in ${monthName(end)}. This is the next month in the simulation.`}</p>
    </section>
    <section class="backtest"><h2>Predicted vs. recorded</h2>
      <p>${monthName(months[0].month, true)} – ${monthName(months.at(-1).month, true)} · Select a month to inspect its prediction.</p>
      <div class="forecastKey"><span>Prediction</span><span>Recorded</span><span>90% interval</span></div>
      <div class="plot"><small>${peak}</small><small>0</small>${plot}</div>
    </section>`;
  $("forecastView")
    .querySelectorAll("button")
    .forEach(
      (button) =>
        (button.onclick = () => {
          $("month").value = months[button.dataset.index].month;
          drawForecast();
          $("forecastView")
            .querySelector(`[data-index="${button.dataset.index}"]`)
            .focus({ preventScroll: true });
        }),
    );
  const scores = [
    ["Poisson regression", mae.estimate],
    ["Historical average", mae.baseline],
    ["Previous month", mae.previous],
  ];
  const smallest = Math.min(mae.estimate, mae.baseline, mae.previous);
  const largest = Math.max(mae.estimate, mae.baseline, mae.previous, 0.01);
  $("evaluation").innerHTML = `
    <h2>How accurate is it?</h2>
    <p>Mean absolute error across 12 one-month forecasts. Lower is better.</p>
    ${scores.map(([label, n]) => `<div class="score"><div class="row">${label}<b>${n.toFixed(2)}</b></div><div class="track"><div style="width:${(100 * n) / largest}%;background:${n === smallest ? "#f56330" : "#92a2b5"}"></div></div></div>`).join("")}
    <p>The lowest error was ${smallest.toFixed(2)} incidents per month (${scores
      .filter((s) => s[1] === smallest)
      .map((s) => s[0].toLowerCase())
      .join(" and ")}).</p>
    <section class="mix"><h2>What the model uses</h2><p>Monthly ${category ? category.toLowerCase() + " " : ""}counts in ${city}, starting in ${monthName(start)}. Each prediction uses recent counts, last year’s count and the month of the year.</p>
    <p>After each test month, the model learns from that month before making its next prediction.</p></section>
    <section class="mix"><h2>Why synthetic data matters</h2><p>Dates were generated randomly, so past patterns may not repeat. This tests the forecasting method, not real-world crime risk.</p></section>
    <button class="outline" id="openMap">Explore recorded incidents →</button>`;
  $("openMap").onclick = () => setView(false);
}

function exportForecast() {
  const { months, city, category } = forecastData;
  const lines = [
    "synthetic,city,category,month,expected,low90,high90,recorded,historical_mean,previous_month",
  ];
  for (const m of months)
    lines.push(
      [
        true,
        city,
        category || "All",
        m.month,
        m.estimate,
        m.low,
        m.high,
        m.actual,
        m.baseline,
        m.previous,
      ].join(","),
    );
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([lines.join("\r\n")], { type: "text/csv" }),
  );
  link.download = `satark-${city}-forecast.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
