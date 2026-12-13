# SATARK · Crime prediction and spatial analysis

[Open the live demo](https://navish-dev.github.io/STRK/)

**How many crime incidents will be recorded next month in a selected city and category?** SATARK forecasts counts, tests the model against two simple alternatives and maps the underlying records.

![Delhi prediction and backtest](docs/prediction.png)

The included dataset has 5,000 **synthetic** events across 10 Indian cities from 2018 to 2024. The generator scatters coordinates around city centres, samples timestamps and independently picks categories using fixed weights. Forecasts apply only to this simulation.

## Prediction task

`GET /api/predict?city=Delhi` returns 12 historical predictions and a forecast for January 2025, the month after the file ends. Add `&category=Theft` to forecast only that category. Counts are city-wide; the map radius is for historical exploration.

`forecast.py` fits a regularized Poisson regression on monthly counts including zero months. Inputs are the previous count, the count 12 months earlier, the trailing three-month mean and sine/cosine of the month. The 90% interval uses Poisson quantiles at the fitted rate, not a guarantee of coverage.

For each month of 2024 the model trains on earlier months only. Mean absolute error is the average absolute difference between the observed and expected counts. For Delhi across all categories, the model scored **1.71**, compared with **1.60** for the expanding historical average and **2.67** for repeating the last count. The simpler average wins here. Random timestamps give the model little temporal signal.

## Run locally

Tested on Python 3.13 on Windows. From the repository root:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python -m uvicorn main:app --port 8010
```

On macOS or Linux, activate the environment with `source .venv/bin/activate` instead. Open [the explorer](http://127.0.0.1:8010/) or [the API docs](http://127.0.0.1:8010/docs). The frontend uses local JS, fonts and CSS. The street layer needs an internet connection; the coordinate overlay and calculations work without it.

## A one-minute demo

Start in **Prediction**. Select a historical month to inspect the forecast and its error, return to January 2025 for the unseen month, then change the category. Export downloads the full replay and prediction. Open **Explorer** for the map:

![Delhi view with the 10 km selection and category breakdown](docs/explorer.png)

1. Start in Delhi with the default 10 km radius. The bundled file has **45 events inside the circle out of 464** tagged Delhi. The starting point is the mean of the event coordinates, not an official city centre.
2. Open **Chance check**. There are 9 robbery records in the circle. The central 95% range for a random sample of 45 Delhi events is 1–9. A high-looking bar can be consistent with random variation.
3. Choose **Compare two areas**. Click a second point and change the radius. Both circles update together. Shared records count in both areas; the CSV includes each once with two membership flags.
4. Switch to **Time patterns**. Compare recorded hours, weekdays and years. Return to **Explorer**, choose **Clusters** and vary the number of groups. K-Means will partition even random points.
5. Use **Export** to download the selected events or print a summary.

## How the analysis works

- `main.py` reads the CSV once. `/api/dataset` returns the available filters and `/api/explore` returns filtered events, summaries, optional clusters and area membership IDs. IDs are row indices within this CSV.
- **Distance:** a vectorized Haversine calculation measures great-circle distance in kilometres. A record on the boundary is included. Only records assigned to the selected city are considered, even near a neighbouring city.
- **Clustering:** coordinates are projected into local kilometres relative to their mean, adjusting longitude for latitude. K-Means uses ten starts and a fixed seed. Group labels show counts, not density. The result is cached by city, year, category and group count.
- **Chance check:** given `N` matching city records, `K` of a category and `n` inside the circle, the hypergeometric distribution gives a reference interval for the category count in a random sample of size `n`. These are individual ranges, not a joint test. Searching many circles increases the chance of an unusual result. This does not test the spatial distribution of points.
- `frontend/app.js` drives the Leaflet map, charts and exports. It cancels superseded requests when filters change. The frontend and API use the same origin.

`satarkgenerate_data.py` is the original generator. Running it replaces `crimes.csv` with a new random sample; the example counts above apply only to the checked-in version.

## Tests

```sh
python -m pip install -r requirements-dev.txt
python -m unittest discover -s tests -v
```

The tests cover distance across the date line, shared area filters, cluster membership, empty selections, sampling without replacement and invalid queries.

## GitHub Pages

Run `python build_pages.py` with the same Python dependencies to generate `site/`. Serve it locally with `python -m http.server 8021 --directory site` or publish its contents at the root of the `gh-pages` branch.

The hosted edition runs the Python models at build time. It includes all city/category forecasts, K-Means groups for every filter combination and reference intervals for each sample size. The browser filters the synthetic records and computes circle membership locally. Rebuild after changing the dataset or models. The live FastAPI endpoints and `/docs` are available when running the Python server locally.

## Credits

Street map © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), displayed with a dark CSS filter. Follow the [standard tile usage policy](https://operations.osmfoundation.org/policies/tiles/) when hosting. [Leaflet](https://leafletjs.com/), [Lucide](https://lucide.dev/) and [Manrope](https://fonts.google.com/specimen/Manrope) are bundled with their licences in `frontend/vendor`.
