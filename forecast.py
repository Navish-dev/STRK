"""One-month-ahead city crime counts. No future rows enter the features."""
from functools import lru_cache

import numpy as np
import pandas as pd
from scipy.stats import poisson
from sklearn.linear_model import PoissonRegressor
from threadpoolctl import threadpool_limits


def features(counts, t, month):
    phase = 2 * np.pi * month / 12
    return [counts[t - 1], counts[t - 12], np.mean(counts[t - 3:t]),
            np.sin(phase), np.cos(phase)]


def predict_next(history, months):
    # Index t is the target. Its count is never an input for that row.
    n = len(history)
    x = [features(history, t, months[t].month) for t in range(12, n + 1)]
    y = history[12:]
    if not np.any(y):
        return float(np.mean(history))
    model = PoissonRegressor(alpha=1.0, max_iter=300)
    model.fit(x[:-1], y)
    return float(model.predict(x[-1:])[0])


@lru_cache(maxsize=128)
def forecast_series(values, first_month):
    counts = np.array(values)
    months = pd.period_range(first_month, periods=len(counts) + 1, freq="M")
    rows = []
    with threadpool_limits(limits=1):
        for t in range(len(counts) - 12, len(counts) + 1):
            estimate = predict_next(counts[:t], months)
            low, high = poisson.interval(.90, estimate)
            rows.append({
                "month": str(months[t]), "estimate": estimate,
                "low": int(low), "high": int(high),
                "actual": int(counts[t]) if t < len(counts) else None,
                "baseline": float(counts[:t].mean()),
                "previous": int(counts[t - 1]),
            })
    errors = {key: float(np.mean([abs(row["actual"] - row[key])
                                  for row in rows[:-1]]))
              for key in ("estimate", "baseline", "previous")}
    return {"months": rows, "mae": errors}
