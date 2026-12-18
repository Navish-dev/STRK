"""Build a self-contained GitHub Pages edition using the same fitted models."""
import json
import shutil
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from scipy.stats import hypergeom

from main import ROOT, categories, cities, clusters, dataset, explore, predict, years

SITE = ROOT / "site"


def write_json(name, payload):
    (SITE / "data" / f"{name}.json").write_text(
        json.dumps(payload, separators=(",", ":"), allow_nan=False), encoding="utf-8"
    )


def mix_table(summary):
    # The reference interval depends on sample size, not on circle coordinates.
    size = summary["count"]
    sizes = np.arange(1, size + 1)
    ranges = {}
    for name, count in summary["categories"].items():
        lo, hi = hypergeom.interval(.95, size, count, sizes)
        ranges[name] = np.column_stack((lo, hi)).astype(int).tolist()
    return ranges


def build_city(city):
    write_json(f"{city}-predictions", {
        category: predict(city, category) for category in ["", *categories]
    })
    tables = {}
    for year in [None, *years]:
        view = explore(city, "", year, None, None, 10, None, None, None)
        if year is None:
            events, center = view["events"], view["center"]
        tables[year or "all"] = mix_table(view["total"])
    write_json(city, {"center": center, "events": events, "tables": tables})
    write_json(f"{city}-clusters", {
        str(year or "all"): {
            category: {k: clusters(city, year, category, k) for k in range(2, 9)}
            for category in ["", *categories]
        } for year in [None, *years]
    })
    return city


def build():
    (SITE / "data").mkdir(exist_ok=True, parents=True)
    (SITE / ".nojekyll").touch()
    write_json("dataset", dataset())
    with ProcessPoolExecutor(max_workers=4) as workers:
        for city in workers.map(build_city, cities):
            print("Built", city, flush=True)
    source = ROOT / "frontend"
    shutil.copytree(source, SITE / "assets", dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns("index.html"))
    for page in ("safety.html", "police.html"):
        target = SITE / "assets" / page
        target.write_text(target.read_text(encoding="utf8").replace("<body ", "<body data-pages "), encoding="utf8")
    html = (source / "index.html").read_text(encoding="utf-8")
    html = html.replace('"/assets/', '"./assets/').replace('href="/"', 'href="./"')
    html = html.replace('href="/docs"', 'href="https://github.com/Navish-dev/STRK#prediction-task"')
    html = html.replace("API reference", "Model documentation")
    html = html.replace('<script defer src="./assets/app.js">',
                        '<script defer src="./assets/pages.js"></script>\n'
                        '    <script defer src="./assets/app.js">')
    (SITE / "index.html").write_text(html, encoding="utf-8")


if __name__ == "__main__":
    build()
