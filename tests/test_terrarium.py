"""Terrarium Tycoon simulation, persistence, install lifecycle, and HTTP routes.

Run: python3 tests/test_terrarium.py
"""
import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.cookiejar import CookieJar
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server
import terrarium_service


class TerrariumServiceTests(unittest.TestCase):
    def test_default_state_is_empty_greenhouse(self):
        state = terrarium_service.default_state()
        self.assertEqual(state["plants"], [])
        self.assertEqual(state["suncoins"], 30)
        self.assertEqual(state["eventLog"], [])
        self.assertIn("environment", state)
        self.assertIn("upgrades", state)

    def test_plant_water_mist_fertilize_prune_and_harvest(self):
        state = terrarium_service.default_state()
        state["suncoins"] = 120
        planted = terrarium_service.apply_action(state, "human", "plant_seed", value="fern")
        self.assertTrue(planted["ok"])
        plant = planted["plant"]
        self.assertEqual(plant["species"], "fern")
        self.assertEqual(plant["stage"], 0)
        pid = plant["id"]

        watered = terrarium_service.apply_action(state, "human", "water", pid)
        self.assertGreater(watered["hydration"], 80)
        misted = terrarium_service.apply_action(state, "theo", "mist", pid)
        self.assertGreater(misted["humidity"], 55)
        fed = terrarium_service.apply_action(state, "theo", "fertilize", pid)
        self.assertGreater(fed["nutrition"], 90)
        pruned = terrarium_service.apply_action(state, "human", "prune", pid)
        self.assertGreater(pruned["health"], 90)

        plant["growth"] = 90
        plant["stage"] = 6
        plant["harvestReady"] = True
        plant["health"] = 90
        harvested = terrarium_service.apply_action(state, "human", "harvest_seeds", pid)
        self.assertTrue(harvested["ok"])
        self.assertGreater(harvested["reward"], 0)

    def test_upgrades_light_and_ping(self):
        state = terrarium_service.default_state()
        state["suncoins"] = 200
        upgraded = terrarium_service.apply_action(state, "theo", "buy_upgrade", value="autoMisterLevel")
        self.assertEqual(upgraded["level"], 1)
        self.assertEqual(state["upgrades"]["autoMisterLevel"], 1)

        light = terrarium_service.apply_action(state, "human", "set_light_hours", value=14)
        self.assertEqual(light["lightHours"], 14.0)

        ping = terrarium_service.apply_action(state, "human", "ping_partner")
        self.assertTrue(ping["ok"])
        self.assertTrue(ping["event"]["text"])

    def test_unknown_action_and_missing_plant_raise(self):
        state = terrarium_service.default_state()
        with self.assertRaises(terrarium_service.TerrariumError):
            terrarium_service.apply_action(state, "human", "nonsense")
        with self.assertRaises(terrarium_service.TerrariumError):
            terrarium_service.apply_action(state, "human", "water", "missing")

    def test_tick_advances_growth_and_emits_alerts(self):
        state = terrarium_service.default_state()
        terrarium_service.apply_action(state, "human", "plant_seed", value="vine")
        plant = state["plants"][0]
        plant["hydration"] = 5
        plant["nutrition"] = 8
        result = terrarium_service.tick(state, 45)
        self.assertGreater(result["advancedSec"], 0)
        self.assertTrue(result["alerts"])
        self.assertLess(plant["hydration"], 10)

    def test_tick_clamps_suspended_tab_delta(self):
        state = terrarium_service.default_state()
        terrarium_service.apply_action(state, "human", "plant_seed", value="fern")
        plant = state["plants"][0]
        before = plant["hydration"]
        # A huge dt is clamped so a backgrounded tab cannot empty the greenhouse.
        terrarium_service.tick(state, 100000)
        self.assertGreater(plant["hydration"], 0)
        self.assertGreaterEqual(plant["hydration"], before - 20)

    def test_compact_summary_includes_human_actions(self):
        state = terrarium_service.default_state()
        terrarium_service.apply_action(state, "human", "plant_seed", value="bloom")
        terrarium_service.apply_action(state, "theo", "ping_partner")
        summary = terrarium_service.compact_summary(state)
        self.assertEqual(summary["plantCount"], 1)
        self.assertTrue(summary["recentEvents"])
        self.assertTrue(any(e["actor"] == "human" for e in summary["recentHumanActions"]))

    def test_public_state_includes_upgrade_catalog(self):
        state = terrarium_service.default_state()
        view = terrarium_service.public_state(state)
        self.assertEqual(view["seedCost"], terrarium_service.SEED_COST)
        self.assertTrue(view["upgradeCatalog"])
        self.assertEqual(len(view["plants"]), 0)


class TerrariumPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user("alice", "Alice", "alice@example.com", "correct horse battery")

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_install_terrarium_and_reset_returns_to_zero(self):
        installed = server.install_phone_app(self.user["id"], "terrarium-tycoon")
        self.assertEqual([entry["app_id"] for entry in installed["installed"]], ["terrarium-tycoon"])
        self.assertEqual(installed["app"]["name"], "Terrarium Tycoon")

        result = server.terrarium_do_action(self.user["id"], "human", "plant_seed", value="fern")
        self.assertTrue(result["ok"])
        state = server.load_terrarium_state(self.user["id"])
        self.assertEqual(len(state["plants"]), 1)

        server.reset_user_account(self.user["id"])
        self.assertEqual(server.list_installed_apps(self.user["id"]), [])
        state = server.load_terrarium_state(self.user["id"])
        self.assertEqual(state["plants"], [])
        self.assertEqual(state["eventLog"], [])

    def test_state_is_isolated_per_user(self):
        bob = server.create_user("bob", "Bob", "bob@example.com", "correct horse battery")
        server.terrarium_do_action(self.user["id"], "human", "plant_seed", value="fern")
        bob_state = server.load_terrarium_state(bob["id"])
        self.assertEqual(bob_state["plants"], [])
        self.assertEqual(len(server.load_terrarium_state(self.user["id"])["plants"]), 1)


class TerrariumEndpointTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server._login_attempts.clear()
        server.init_db()
        self.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:%d" % self.port
        self.jar = CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        status, payload, _ = self.request("/api/auth/signup", "POST", {
            "displayName": "Alice", "username": "alice", "email": "alice@example.com",
            "password": "correct horse battery",
        })
        self.assertEqual(status, 201, payload)

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=3)
        server.DATA = self.original_data
        server._login_attempts.clear()
        self.temp.cleanup()

    def request(self, path, method="GET", body=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"content-type": "application/json"} if data else {}
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with self.opener.open(request, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}"), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}"), dict(error.headers)

    def test_catalog_lists_terrarium_tycoon(self):
        status, payload, _ = self.request("/api/apps")
        self.assertEqual(status, 200, payload)
        match = [app for app in payload["apps"] if app["id"] == "terrarium-tycoon"]
        self.assertEqual(len(match), 1)
        self.assertEqual(match[0]["installed"], False)
        self.assertEqual(match[0]["category"], "Games")

    def test_install_action_state_and_reset_flow(self):
        status, payload, _ = self.request("/api/apps/install", "POST", {"appId": "terrarium-tycoon"})
        self.assertEqual(status, 200, payload)
        self.assertIn("terrarium-tycoon", payload["installed"])

        status, payload, _ = self.request("/api/apps/terrarium-tycoon/state")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["plants"], [])
        self.assertIn("environment", payload)
        self.assertIn("suncoins", payload)

        status, payload, _ = self.request("/api/apps/terrarium-tycoon/action", "POST", {
            "actor": "human",
            "action": "plant_seed",
            "value": "fern",
        })
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        plant_id = payload["plant"]["id"]
        self.assertEqual(payload["state"]["plants"][0]["id"], plant_id)

        status, payload, _ = self.request("/api/apps/terrarium-tycoon/action", "POST", {
            "actor": "theo",
            "action": "water",
            "targetId": plant_id,
        })
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["event"]["text"].startswith("Theo"))

        status, payload, _ = self.request("/api/apps/terrarium-tycoon/action", "POST", {
            "actor": "human",
            "action": "ping_partner",
        })
        self.assertEqual(status, 200, payload)

        status, payload, _ = self.request("/api/apps/terrarium-tycoon/state")
        self.assertEqual(status, 200, payload)
        self.assertEqual(len(payload["plants"]), 1)
        self.assertGreaterEqual(len(payload["eventLog"]), 3)

        status, payload, _ = self.request("/api/account/reset", "POST", {})
        self.assertEqual(status, 200, payload)
        status, payload, _ = self.request("/api/apps")
        self.assertEqual(payload["installed"], [])
        status, payload, _ = self.request("/api/apps/terrarium-tycoon/state")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["plants"], [])
        self.assertEqual(payload["eventLog"], [])

    def test_invalid_action_is_rejected(self):
        status, payload, _ = self.request("/api/apps/terrarium-tycoon/action", "POST", {
            "actor": "human",
            "action": "explode",
        })
        self.assertEqual(status, 400, payload)
        self.assertIn("unknown action", payload.get("error", ""))


if __name__ == "__main__":
    unittest.main()
