"""Public police releases. Neither source feeds the simulated prediction model."""
import asyncio
import json
import logging
import math
import os
from datetime import datetime, timezone
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "frontend" / "data"
STATE = Path(os.environ.get("SATARK_STATE", ROOT / ".satark"))
SF_URL = "https://data.sf.gov/resource/wg3w-h783.json"
QUERY = {
    "$select": "row_id,incident_datetime,incident_category,latitude,longitude",
    "$where": "latitude is not null and longitude is not null and incident_category is not null",
    "$order": "incident_datetime DESC,row_id DESC",
    "$limit": "2000",
}


def normalize(rows):
    """Report rows, not distinct cases. Validate before replacing the last good window."""
    if not isinstance(rows, list) or not 0 < len(rows) <= int(QUERY["$limit"]):
        raise ValueError("Unexpected DataSF response")
    records = {}
    for row in rows:
        lat, lon = float(row["latitude"]), float(row["longitude"])
        category = row["incident_category"].strip()
        date = datetime.fromisoformat(row["incident_datetime"]).date().isoformat()
        if not (math.isfinite(lat) and math.isfinite(lon) and
                -90 <= lat <= 90 and -180 <= lon <= 180 and 0 < len(category) <= 150):
            raise ValueError("Invalid DataSF values")
        # Preserve distinct rows at the same intersection; omit identifiers and exact times.
        records[row["row_id"]] = [date, category, round(lat, 4), round(lon, 4)]
    return {"fetched": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "rows": list(records.values())}


async def download():
    async with httpx.AsyncClient(timeout=20) as client:
        response = await client.get(SF_URL, params=QUERY)
        response.raise_for_status()
        return normalize(response.json())


def save(path, snapshot):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(snapshot, separators=(",", ":")), encoding="utf8")
    tmp.replace(path)


async def synchronize(app):
    cache = STATE / "sf.json"
    while True:
        try:
            snapshot = await download()
            save(cache, snapshot)
            app.state.police = {**snapshot, "status": "synced"}
        except (httpx.HTTPError, OSError, KeyError, AttributeError, TypeError, ValueError):
            logging.getLogger(__name__).warning("DataSF sync failed; retaining saved window")
            app.state.police = {**app.state.police, "status": "stale"}
        await asyncio.sleep(900)


def saved_window():
    for path in (STATE / "sf.json", DATA / "sf.json"):
        try:
            window = json.loads(path.read_text(encoding="utf8"))
            if window.get("rows") and window.get("fetched"):
                return {**window, "status": "snapshot"}
        except (OSError, ValueError, AttributeError):
            continue
    return {"status": "unavailable", "rows": [], "fetched": None}


if __name__ == "__main__":
    # Explicit maintainer action for the offline/Pages fallback, never a runtime write.
    save(DATA / "sf.json", asyncio.run(download()))
