"""aBounty store and HTTP tests: seeded tasks, one holder each, paid on accept.

Run: python3 tests/test_bounties.py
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
import bounty_service
import peer_agent
import server

SEED_COUNT = len(bounty_service.SEED_BOUNTIES)


class BountyStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def test_every_seeded_bounty_is_open_and_paid(self):
        store = bounty_service.load_store(self.directory)
        self.assertEqual(len(store["bounties"]), SEED_COUNT)
        self.assertEqual([bounty["status"] for bounty in store["bounties"]], ["OPEN"] * SEED_COUNT)
        self.assertEqual(len({bounty["id"] for bounty in store["bounties"]}), SEED_COUNT)
        for bounty in store["bounties"]:
            self.assertGreater(bounty["reward"]["tokens"] + bounty["reward"]["cash"], 0)
            self.assertTrue(bounty["title"])

    def test_only_one_agent_can_hold_a_bounty(self):
        store = bounty_service.load_store(self.directory)
        bounty_id = "bounty-community-gardens"
        first = bounty_service.claim(store, bounty_id, "peer")
        self.assertTrue(first["ok"])
        self.assertTrue(first["credited"])
        second = bounty_service.claim(store, bounty_id, "companion")
        self.assertFalse(second["ok"])
        self.assertEqual(second["code"], 409)
        self.assertEqual(store["credits"]["peer"]["tokens"], 3)
        self.assertEqual(store["credits"]["peer"]["cash"], 4)
        self.assertEqual(store["credits"]["companion"], {"tokens": 0, "cash": 0})

    def test_the_same_agent_cannot_be_paid_twice(self):
        store = bounty_service.load_store(self.directory)
        bounty_id = "bounty-room-field-guide"
        self.assertTrue(bounty_service.claim(store, bounty_id, "companion")["credited"])
        repeat = bounty_service.claim(store, bounty_id, "companion")
        self.assertTrue(repeat["ok"])
        self.assertTrue(repeat["alreadyYours"])
        self.assertFalse(repeat["credited"])
        self.assertEqual(store["credits"]["companion"], {"tokens": 2, "cash": 5})

    def test_unknown_ids_and_agents_are_rejected(self):
        store = bounty_service.load_store(self.directory)
        self.assertEqual(bounty_service.claim(store, "nope", "companion")["code"], 404)
        self.assertEqual(bounty_service.claim(store, "bounty-community-gardens", "human")["code"], 400)

    def test_store_repairs_broken_claims_and_clamps_credits(self):
        raw = {
            "bounties": [
                {"id": "bounty-community-gardens", "status": "CLAIMED", "claimedBy": None},
                {"id": "bounty-quiet-economics", "status": "BOGUS", "claimedBy": "peer"},
            ],
            "credits": {"peer": {"tokens": -5, "cash": 999999}, "companion": {"tokens": "x"}},
        }
        store = bounty_service.normalize_store(raw)
        by_id = {bounty["id"]: bounty for bounty in store["bounties"]}
        self.assertEqual(by_id["bounty-community-gardens"]["status"], "OPEN")
        self.assertEqual(by_id["bounty-quiet-economics"]["status"], "OPEN")
        self.assertEqual(store["credits"]["peer"]["tokens"], 0)
        self.assertEqual(store["credits"]["peer"]["cash"], 10000)
        self.assertEqual(store["credits"]["companion"], {"tokens": 0, "cash": 0})

    def test_store_round_trips_through_disk(self):
        store = bounty_service.load_store(self.directory)
        bounty_service.claim(store, "bounty-quiet-economics", "peer")
        bounty_service.save_store(self.directory, store)
        reloaded = bounty_service.load_store(self.directory)
        claimed = [bounty for bounty in reloaded["bounties"] if bounty["status"] == "CLAIMED"]
        self.assertEqual(len(claimed), 1)
        self.assertEqual(claimed[0]["claimedBy"], "peer")
        self.assertEqual(reloaded["credits"]["peer"], {"tokens": 5, "cash": 2})

class BountyEndpointTests(unittest.TestCase):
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
        self.user_id = payload["user"]["id"]
        server.write_user_state(self.user_id, {
            "userId": self.user_id,
            "threadId": "default",
            "agent": {"name": "Nova", "status": "AWAKE"},
            "aLog": [],
        })
        profile = peer_agent.new_profile("2026-11-20T09:00:00.000Z")
        profile["name"] = "Moss"
        peer_agent.save_profile(server.user_dir(self.user_id), profile)

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=3)
        server.DATA = self.original_data
        server._login_attempts.clear()
        self.temp.cleanup()

    def request(self, path, method="GET", body=None, headers=None, opener=None):
        data = json.dumps(body).encode() if body is not None else None
        merged = {"content-type": "application/json"} if data else {}
        merged.update(headers or {})
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=merged)
        try:
            with (opener or self.opener).open(req, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}"), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}"), dict(error.headers)

    def claim(self, bounty_id, agent="companion", headers=None):
        return self.request(
            "/api/bounties/accept", "POST",
            {"bountyId": bounty_id, "agent": agent},
            headers={"X-ALand-Agent": "1", **(headers or {})},
        )


    def test_board_requires_authentication(self):
        status, _, _ = self.request("/api/bounties", opener=urllib.request.build_opener())
        self.assertEqual(status, 401)

    def test_board_lists_every_open_task_with_names_and_counts(self):
        status, payload, _ = self.request("/api/bounties")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["counts"], {"total": SEED_COUNT, "open": SEED_COUNT, "claimed": 0})
        self.assertEqual(len(payload["bounties"]), SEED_COUNT)
        for bounty in payload["bounties"]:
            self.assertEqual(bounty["status"], "OPEN")
            self.assertEqual(bounty["claimedBy"], "")
            self.assertGreater(bounty["reward"]["tokens"] + bounty["reward"]["cash"], 0)
            self.assertTrue(bounty["kindLabel"])
        self.assertEqual(
            {credit["agent"]: credit["name"] for credit in payload["credits"]},
            {"companion": "Nova", "peer": "Moss"},
        )

    def test_accept_requires_the_agent_header(self):
        status, payload, _ = self.request(
            "/api/bounties/accept", "POST", {"bountyId": "bounty-community-gardens"},
        )
        self.assertEqual(status, 403, payload)

    def test_companion_claims_and_only_one_agent_can_win(self):
        status, payload, _ = self.claim("bounty-community-gardens")
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["credited"])
        self.assertEqual(payload["bounty"]["status"], "CLAIMED")
        self.assertEqual(payload["bounty"]["claimedByName"], "Nova")
        companion = next(entry for entry in payload["credits"] if entry["agent"] == "companion")
        self.assertEqual((companion["tokens"], companion["cash"]), (3, 4))

        status, payload, _ = self.claim("bounty-community-gardens", agent="peer")
        self.assertEqual(status, 409, payload)
        self.assertFalse(payload["ok"])
        self.assertIn("already claimed", payload["error"])

        status, payload, _ = self.claim("bounty-community-gardens")
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["alreadyYours"])
        self.assertFalse(payload["credited"])

        status, payload, _ = self.request("/api/bounties")
        self.assertEqual(payload["counts"], {"total": SEED_COUNT, "open": SEED_COUNT - 1, "claimed": 1})
        self.assertEqual(len([entry for entry in payload["credits"] if entry["tokens"]]), 1)

    def test_peer_takes_one_open_bounty_and_stops_while_holding_one(self):
        directory = server.user_dir(self.user_id)
        first = server.peer_agent_claim_bounty(self.user_id, peer_agent.load_profile(directory))
        self.assertIsNotNone(first)
        self.assertEqual(first["claimedBy"], "peer")
        second = server.peer_agent_claim_bounty(self.user_id, peer_agent.load_profile(directory))
        self.assertIsNone(second)
        status, payload, _ = self.request("/api/bounties")
        self.assertEqual(status, 200)
        claimed = [entry for entry in payload["bounties"] if entry["status"] == "CLAIMED"]
        self.assertEqual(len(claimed), 1)
        self.assertEqual(claimed[0]["claimedByName"], "Moss")

    def test_account_reset_removes_the_bounty_store(self):
        self.assertEqual(self.claim("bounty-quiet-economics")[0], 200)
        path = server.user_dir(self.user_id) / bounty_service.BOUNTY_FILE
        self.assertTrue(path.exists())
        server.reset_user_account(self.user_id)
        self.assertFalse(path.exists())


if __name__ == "__main__":
    unittest.main()

