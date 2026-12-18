# SATARK · Police data, private alerts and crime analysis

[Open the live demo](https://navish-dev.github.io/STRK/)

| View | Data and purpose |
| --- | --- |
| Police data | Delhi Police annual statistics and a separate map of San Francisco Police Department report rows. |
| SOS & account | In-app alerts between paired users, optional GPS, acknowledgments, phone and text shortcuts. Accounts require the FastAPI server. |
| Prediction, Explorer and Time patterns | A simulation for comparing forecasts, map clusters and relative density. No public or private reports are mixed into the simulation. |

## Police data

Open **Police data** from the dashboard or `/assets/police.html`. The two releases differ in scope and granularity.

- **India — Delhi Police.** [Official statistics](https://delhipolice.gov.in/statistics), [Crime in Delhi PDF](https://delhipolice.gov.in/Images/HTMLfiles/Crime%20In%20Delhi%282%29.pdf). `frontend/data/delhi.json` contains 21 series, including totals, for 2011–2021. The last two columns of the PDF compare partial years through 15 July; they are excluded. Do not sum totals with their subcategories. The source has no street coordinates. Run `python import_delhi.py` with development dependencies to reproduce the import. It checks the document hash, column count and annual totals; review any new format before changing the digest.
- **US — San Francisco Police Department.** [DataSF dataset wg3w-h783](https://data.sf.gov/d/wg3w-h783), [PDDL 1.0](https://opendatacommons.org/licenses/pddl/1-0/). The server requests the latest 2,000 geocoded rows ordered by incident time and row ID at startup and every 15 minutes. This rolling window includes non-criminal reports, excludes rows without coordinates or a category, and may contain multiple rows per case. The department shifts locations to nearby intersections. The displayed sync time is when SATARK fetched the release, **not** the incident date or a guarantee of immediate publication.

The server validates each replacement window, retaining only local date, category and coordinates rounded to four decimals. `GET /api/police` returns a saved snapshot until a refresh succeeds. On failure the prior window is marked stale. Set `SATARK_SYNC=0` for offline operation. Run `python police.py` to refresh the bundled `frontend/data/sf.json` fallback intentionally. The active server cache lives outside the web root.

Both the SFPD map and synthetic Explorer offer a **Heatmap** mode. It sums Gaussian kernels around the selected records and scales color to the densest visible area. The scale changes on zoom, pan or filter changes. Density is not an estimate of personal risk.

## Private alerts

1. Run the server and open `/assets/safety.html`. Create an account with a 12–128 character password. Scan the local QR code or enter the key in an authenticator app and confirm the six-digit code. Future logins require a fresh code. Keep the authenticator backed up; there is no password-only recovery.
2. On another device or browser profile connected to the **same server**, the recipient creates their own account, clicks **Generate invitation**, and privately shares the one-use code. The sender enters it within ten minutes. Verify the recipient name before sending. Pair in reverse to receive alerts from each other.
3. Optionally attach GPS, then confirm **Send SOS**. The recipient's open Safety page checks its private inbox every five seconds. They can acknowledge the alert. The sender can mark it resolved to clear its stored coordinates. The server expires alerts after 24 hours and sweeps expired records every five minutes. Disconnecting revokes both directions and clears shared inbox entries.

**Delivery limits:** the page has to be open for in-app notifications. There is no background push or automatic police response. **Call 112** opens the dialer for India; **Compose SOS text** opens the device's SMS composer. The user completes the call or message. Location is off by default. Following a location link opens Google Maps with those coordinates.

### Server configuration

Profiles persist in SQLite. Passwords use Argon2id, OTP seeds use Fernet encryption, and session tokens are stored as hashes. Browser sessions expire after eight hours. Use HTTPS outside localhost, serve the client and API from one origin, and run a single worker for the refresh scheduler. Keep server state outside web and Git roots when deploying.

| Environment variable | Purpose |
| --- | --- |
| `SATARK_STATE` | Private directory for `accounts.sqlite3`, `otp.key` and the latest police window. Default: ignored `.satark/`. Restrict access to the server account; preserve the OTP key when migrating. |
| `SATARK_DISPATCH_URL` | Optional authorized HTTPS responder integration endpoint. |
| `SATARK_DISPATCH_TOKEN` | Server-only bearer credential for that endpoint. |
| `SATARK_DISPATCH_USERS` | Comma-separated allowed sender account IDs, shown under **Account ID for responder setup**. |

External dispatch is off unless all three dispatch settings are present and the sender opts in for that alert. It makes a single HTTPS POST with `Idempotency-Key: <alert ID>` and JSON fields `id`, `sender_id`, `type` (`SOS`), `created` (Unix seconds), `lat` and `lon` (nullable). The recipient service must already recognize the sender ID. A 2xx response means the endpoint accepted the request, not that help is on the way. A timeout is marked unknown and is not automatically retried. Resolving a local alert does not cancel an external request. No agency credentials are included.

![Delhi prediction and backtest](docs/prediction.png)

## Simulation

The included `crimes.csv` has 5,000 **synthetic** events across 10 Indian cities from 2018 to 2024. The generator scatters coordinates around city centres, samples timestamps and independently picks categories using fixed weights. Forecasts apply only to this simulation.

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

The app opens in **Map explorer**. Select **Forecast** to inspect a historical month and its prediction error, return to January 2025 for the unseen month, then change the category. Export downloads the full replay and prediction. Open **Map explorer** to return to the map:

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

Tests cover analytics, dataset integrity, enrollment, replay protection, session expiry on logout, pairing, alert privacy and responder permissions. They use isolated state, disable data refresh and mock external dispatch. Never use live emergency services for testing.

## GitHub Pages

Run `python build_pages.py` with the same Python dependencies to generate `site/`. Serve it locally with `python -m http.server 8021 --directory site` or publish its contents at the root of the `gh-pages` branch.

The hosted edition runs the Python models at build time. It includes all city/category forecasts, K-Means groups for every filter combination and reference intervals for each sample size. The browser filters the synthetic records and computes circle membership locally. On the San Francisco tab it queries DataSF directly, falling back to the bundled snapshot. Rebuild after changing the dataset or models. Static hosting supports the call and SMS shortcuts; sign-in, paired alerts, responder integration and `/docs` require FastAPI.

## Credits

Street map © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), displayed with a dark CSS filter. Follow the [standard tile usage policy](https://operations.osmfoundation.org/policies/tiles/) when hosting. [Leaflet](https://leafletjs.com/), [Lucide](https://lucide.dev/) and [Manrope](https://fonts.google.com/specimen/Manrope) are bundled with their licences in `frontend/vendor`.
