import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
import pyotp
from fastapi.testclient import TestClient

import police
from main import app


class AccountTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.enterContext(patch.object(police, "STATE", Path(folder.name)))
        self.enterContext(patch.dict(os.environ, SATARK_SYNC="0", SATARK_DISPATCH_USERS=""))
        self.client = self.enterContext(TestClient(app, base_url="https://testserver"))
        self.client.headers["X-Satark"] = "1"

    def post(self, route, **body):
        return self.client.post("/api/safety/" + route, json=body)

    def me(self):
        return self.client.get("/api/safety/me").json()

    def register(self, name):
        self.client.cookies.clear()
        credential = {"name": name, "password": "test password only"}
        setup = self.post("enroll", **credential).json()
        otp = pyotp.TOTP(setup["secret"])
        result = self.post("verify", token=setup["token"], code=otp.now())
        self.assertEqual(result.status_code, 200)
        self.assertIn("HttpOnly", result.headers["set-cookie"])
        self.assertIn("Secure", result.headers["set-cookie"])
        return self.client.cookies["satark_session"], otp, credential

    def switch(self, session):
        self.client.cookies.clear()
        self.client.cookies.set("satark_session", session)

    def test_login_requires_password_and_fresh_code(self):
        session, otp, credential = self.register("alpha")
        self.assertEqual(self.post("logout").status_code, 200)
        self.switch(session)
        self.assertEqual(self.client.get("/api/safety/me").status_code, 401)
        import time
        later = int(time.time()) + 60
        with patch("safety.time.time", return_value=later):
            code = otp.at(later)
            self.assertEqual(self.post("login", **{**credential, "password": "wrong password"}, code=code).status_code, 401)
            self.assertEqual(self.post("login", **credential, code=code).status_code, 200)
            self.assertEqual(self.me()["name"], "alpha")
            self.assertEqual(self.post("login", **credential, code=code).status_code, 401)
        blocked = self.client.post("/api/safety/logout", headers={"Origin": "https://other.example"})
        self.assertEqual(blocked.status_code, 403)

    def test_one_use_pairing_and_private_alert_lifecycle(self):
        receiver, *_ = self.register("receiver")
        invitation = self.post("invite").json()
        outsider, *_ = self.register("outsider")
        sender, *_ = self.register("sender")
        self.assertEqual(self.post("sos", recipients=[]).status_code, 409)
        self.assertEqual(self.post("pair", **invitation).status_code, 200)
        self.assertEqual(self.post("pair", **invitation).status_code, 400)
        recipient = self.me()["contacts"][0]["id"]
        self.assertEqual(self.post("sos", recipients=[recipient], lat=12).status_code, 422)
        result = self.post("sos", recipients=[recipient], lat=0, lon=0)
        self.assertEqual(result.status_code, 201)
        alert = result.json()["id"]
        self.switch(outsider)
        self.assertEqual(self.me()["alerts"], [])
        self.assertEqual(self.post("ack/" + alert).status_code, 404)
        self.switch(receiver)
        self.assertEqual(self.me()["alerts"][0]["lat"], 0)
        self.assertEqual(self.post("resolve/" + alert).status_code, 404)
        self.assertEqual(self.post("ack/" + alert).status_code, 200)
        self.switch(sender)
        self.assertEqual(self.me()["alerts"][0]["replies"], 1)
        self.post("resolve/" + alert)
        self.switch(receiver)
        self.assertIsNone(self.me()["alerts"][0]["lat"])
        self.post("remove/" + self.me()["contacts"][0]["id"])
        self.assertEqual(self.me()["alerts"], [])
        self.switch(sender)
        self.assertEqual(self.me()["contacts"], [])
        self.assertEqual(self.post("sos", recipients=[recipient]).status_code, 409)

    def test_external_delivery_requires_opt_in_and_allowlist(self):
        self.register("sender")
        uid = self.me()["id"]
        with patch.dict(os.environ, SATARK_DISPATCH_URL="https://responder.invalid/test",
                        SATARK_DISPATCH_TOKEN="dummy"), patch("safety.httpx.post") as send:
            self.assertEqual(self.post("sos", recipients=[], dispatch=True).status_code, 409)
            os.environ["SATARK_DISPATCH_USERS"] = uid
            self.assertEqual(self.post("sos", recipients=[]).status_code, 409)
            send.assert_not_called()
            send.return_value = httpx.Response(202)
            result = self.post("sos", recipients=[], dispatch=True)
            send.assert_called_once()
            self.assertEqual(send.call_args.kwargs["headers"]["Idempotency-Key"], result.json()["id"])
            self.assertEqual(self.me()["alerts"][0]["delivery"], "accepted")


class PoliceTests(unittest.TestCase):
    def test_only_full_years_and_reconciled_totals(self):
        data = json.loads((police.DATA / "delhi.json").read_text())
        self.assertEqual(data["years"], list(range(2011, 2022)))
        values = data["series"]
        self.assertEqual(values["TOTAL IPC"][-1], 293303)
        for i in range(11):
            self.assertEqual(values["TOTAL HEINOUS"][i] + values["TOTAL NON HEINOUS"][i],
                             values["TOTAL IPC"][i])

    def test_public_records_keep_independent_rows_and_drop_identifiers(self):
        row = dict(row_id="test-id", latitude="37.76", longitude="-122.43",
                   incident_category="Test", incident_datetime="2026-01-01T11:15:00")
        snapshot = police.normalize([row, row, dict(row, row_id="different")])
        self.assertEqual(len(snapshot["rows"]), 2)
        self.assertNotIn("test-id", json.dumps(snapshot))
        with self.assertRaises(ValueError):
            police.normalize([dict(row, latitude="NaN")])
        with self.assertRaises(ValueError):
            police.normalize([])
