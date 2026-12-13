import unittest

import pandas as pd
from fastapi.testclient import TestClient

from main import app, distances, random_mix
from forecast import forecast_series


class ExplorerTests(unittest.TestCase):
    client = TestClient(app)

    def query(self, **params):
        response = self.client.get("/api/explore", params=params)
        self.assertEqual(response.status_code, 200, response.text[:150])
        return response.json()

    def test_distance_across_date_line(self):
        frame = pd.DataFrame({"latitude": [0, 0], "longitude": [179.5, -179.5]})
        same, across = distances(0, 179.5, frame)
        self.assertEqual(same, 0)
        self.assertAlmostEqual(across, 111.195, places=2)

    def test_comparison_uses_same_filters(self):
        r = self.query(city="Pune", year=2023, category="Theft", radius=20,
                       lat=18.52, lon=73.85, pin_lat=18.52, pin_lon=73.85)
        self.assertEqual(r["selected"], r["pinned"])
        self.assertGreater(r["selected"]["count"], 0)
        for event in r["events"]:
            self.assertEqual(event["category"], "Theft")
            self.assertTrue(event["time"].startswith("2023"))

    def test_cluster_members_partition_city(self):
        r = self.query(k=5)
        self.assertEqual(len(r["clusters"]), 5)
        members = [idx for group in r["clusters"] for idx in group["ids"]]
        self.assertCountEqual(members, [e["id"] for e in r["events"]])

    def test_empty_area(self):
        r = self.query(lat=0, lon=0)
        self.assertEqual(r["selected"]["count"], 0)
        self.assertEqual(r["intervals"], {})
        self.assertEqual(r["selected"]["hours"], [0] * 24)

    def test_sampling_every_record_removes_uncertainty(self):
        population = {"count": 10, "categories": {"A": 6, "B": 4}}
        self.assertEqual(random_mix(population, 10), {"A": [6, 6], "B": [4, 4]})

    def test_invalid_inputs(self):
        for params in [{"radius": 0}, {"lat": 28}, {"lon": 181}, {"pin_lon": 75},
                       {"city": "x"}, {"year": 2100}, {"k": 1}]:
            with self.subTest(params=params):
                res = self.client.get("/api/explore", params=params)
                self.assertEqual(res.status_code, 422)

    def test_target_and_future_do_not_leak_into_training(self):
        history = (1, 3, 5, 2) * 10
        original = forecast_series(history, "2020-01")["months"][0]
        changed = forecast_series(history[:-12] + (200,) * 12, "2020-01")["months"][0]
        self.assertNotEqual(original["actual"], changed["actual"])
        for field in ("estimate", "baseline", "previous", "low", "high"):
            self.assertEqual(original[field], changed[field])

    def test_forecast_replay_and_mae(self):
        result = self.client.get("/api/predict?city=Pune&category=Fraud").json()
        past = result["months"][:-1]
        self.assertEqual(len(past), 12)
        self.assertIsNone(result["months"][-1]["actual"])
        self.assertTrue(any(m["actual"] == 0 for m in past))
        for key, value in result["mae"].items():
            expected = sum(abs(m["actual"] - m[key]) for m in past) / 12
            self.assertAlmostEqual(value, expected)
