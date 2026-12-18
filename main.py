"""SATARK: simulated analytics, public police data and private safety alerts."""
import asyncio
import os
from contextlib import asynccontextmanager
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sklearn.cluster import KMeans
from scipy.stats import hypergeom
from threadpoolctl import threadpool_limits
from forecast import forecast_series
import police
import safety

ROOT = Path(__file__).parent
R = 6371.0088  # mean Earth radius in kilometres

async def cleanup(app):
    while True:
        await asyncio.to_thread(safety.housekeeping, app)
        await asyncio.sleep(300)


@asynccontextmanager
async def lifespan(app):
    app.state.directory = police.STATE
    app.state.cipher = safety.initialize(app.state.directory)
    app.state.dummy = safety.HASHER.hash(os.urandom(32))
    app.state.police = police.saved_window()
    tasks = [asyncio.create_task(cleanup(app))]
    if os.getenv("SATARK_SYNC", "1") != "0":
        tasks.append(asyncio.create_task(police.synchronize(app)))
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


app = FastAPI(title="SATARK", version="3.0", lifespan=lifespan)
app.include_router(safety.router)
app.mount("/assets", StaticFiles(directory=ROOT / "frontend"), name="assets")


@app.middleware("http")
async def privacy_headers(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith(("/api/safety/", "/assets/safety.")):
        response.headers["Cache-Control"] = "no-store"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; "
            "form-action 'self'; object-src 'none'; base-uri 'none'"
        )
        response.headers["Referrer-Policy"] = "no-referrer"
    return response


@app.get("/api/police")
def police_window(request: Request):
    return request.app.state.police

data = pd.read_csv(ROOT / "crimes.csv", parse_dates=["timestamp"])
data["year"] = data.timestamp.dt.year
categories = data.category.value_counts().index.tolist()
years = sorted(data.year.unique().tolist())
cities = sorted(data.city.unique().tolist())
calendar = pd.period_range(data.timestamp.min(), data.timestamp.max(), freq="M")


@app.get("/")
def home():
    return FileResponse(ROOT / "frontend/index.html")


@app.get("/api/dataset")
def dataset():
    return dict(cities=cities, years=years, categories=categories, count=len(data),
                synthetic=True)


@app.get("/api/predict")
def predict(city: str = "Delhi", category: str = ""):
    if city not in cities or (category and category not in categories):
        raise HTTPException(422, "Unknown city or category.")
    if len(calendar) < 36:
        raise HTTPException(422, "At least 36 months of data are required.")
    frame = subset(city, None, category)
    counts = frame.groupby(frame.timestamp.dt.to_period("M")).size()
    # Missing months represent zero records, not missing time steps.
    values = tuple(counts.reindex(calendar, fill_value=0).tolist())
    return {"city": city, "category": category, "synthetic": True,
            "start": str(calendar[0]), "end": str(calendar[-1]),
            **forecast_series(values, str(calendar[0]))}


def distances(lat, lon, frame):
    """Vectorized great-circle distance from a point to every event."""
    phi = np.radians(frame.latitude.to_numpy())
    origin = np.radians(lat)
    delta = np.radians(frame.longitude.to_numpy() - lon)
    a = (np.sin((phi - origin) / 2) ** 2 +
         np.cos(origin) * np.cos(phi) * np.sin(delta / 2) ** 2)
    return 2 * R * np.arcsin(np.sqrt(np.clip(a, 0, 1)))


def summary(frame):
    return {
        "count": len(frame),
        "categories": frame.category.value_counts().to_dict(),
        "years": frame.year.value_counts().to_dict(),
        "hours": np.bincount(frame.timestamp.dt.hour, minlength=24).tolist(),
        "week": np.bincount(frame.timestamp.dt.weekday, minlength=7).tolist(),
    }


def area(frame, lat, lon, radius):
    if lat is None or lon is None:
        raise HTTPException(422, "Provide both latitude and longitude.")
    distance = distances(lat, lon, frame)
    local = frame.loc[distance <= radius]
    return dict(**summary(local), lat=lat, lon=lon,
                ids=local.index.tolist())


def random_mix(city_summary, sample_size):
    """Central 95% count intervals for a random draw without replacement."""
    size = city_summary["count"]
    if not sample_size or not size:
        return {}
    ranges = {}
    for name, count in city_summary["categories"].items():
        lo, hi = hypergeom.interval(0.95, size, count, sample_size)
        ranges[name] = [int(lo), int(hi)]
    return ranges


@lru_cache(maxsize=128)
def clusters(city, year, category, k):
    # Work in local kilometres: a degree of longitude varies with latitude.
    frame = subset(city, year, category)
    if frame.empty:
        return []
    coords = frame[["latitude", "longitude"]].to_numpy()
    origin = coords.mean(axis=0)
    scale = np.pi * R / 180 * np.array([1, np.cos(np.radians(origin[0]))])
    points = (coords - origin) * scale
    groups = min(k, len(np.unique(points, axis=0)))
    with threadpool_limits(limits=1):
        model = KMeans(n_clusters=groups, random_state=42, n_init=10).fit(points)
    centers = model.cluster_centers_ / scale + origin
    return [
        dict(lat=float(lat), lon=float(lon), ids=frame.index[model.labels_ == i].tolist())
        for i, (lat, lon) in enumerate(centers)
    ]


def subset(city, year, category):
    frame = data[data.city == city]
    if year is not None:
        frame = frame[frame.year == year]
    if category:
        frame = frame[frame.category == category]
    return frame


@app.get("/api/explore")
def explore(
    city: str = "Delhi", category: str = "", year: int | None = None,
    lat: float | None = Query(None, ge=-90, le=90),
    lon: float | None = Query(None, ge=-180, le=180),
    radius: float = Query(10, ge=1, le=25),
    pin_lat: float | None = Query(None, ge=-90, le=90),
    pin_lon: float | None = Query(None, ge=-180, le=180),
    k: int | None = Query(None, ge=2, le=8),
):
    if city not in cities or (category and category not in categories) or (
        year is not None and year not in years
    ):
        raise HTTPException(422, "Unknown city, category or year.")
    # Keep the initial map center stable when filters change.
    city_rows = data[data.city == city]
    center = city_rows[["latitude", "longitude"]].mean().tolist()
    if lat is None and lon is None:
        lat, lon = center
    frame = subset(city, year, category)
    selected = area(frame, lat, lon, radius)
    total = summary(frame)
    pinned = None
    if pin_lat is not None or pin_lon is not None:
        pinned = area(frame, pin_lat, pin_lon, radius)
    return {
        "synthetic": True, "city": city, "center": center, "radius": radius,
        "year": year, "category": category, "total": total,
        "intervals": {} if category else random_mix(total, selected["count"]),
        "selected": selected, "pinned": pinned,
        "clusters": clusters(city, year, category, k) if k else [],
        "events": [
            dict(id=r.Index, lat=r.latitude, lon=r.longitude,
                 category=r.category, time=r.timestamp.isoformat(timespec="seconds"))
            for r in frame.itertuples()
        ],
    }
