"""Autonomous-agent management: resident store and /api/residents routes.

Run: python3 tests/test_residents.py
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
import peer_agent
import resident_service
import server


class ResidentServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def test_a_fresh_world_gets_one_legacy_resident(self):
        self.assertEqual(resident_service.list_ids(self.root), [])
        profile = resident_service.ensure_legacy(self.root)
        self.assertEqual(profile["name"], "")
        self.assertEqual(resident_service.list_ids(self.root), ["peer"])
        self.assertTrue((self.root / peer_agent.PEER_FILE).is_file())

    def test_create_update_and_delete_extra_residents(self):
        resident_service.ensure_legacy(self.root)
        agent_id, profile = resident_service.create(self.root, {
            "name": "Sage", "intervalSec": 3600, "model": "small-model", "enabled": True,
        })
        self.assertTrue(agent_id.startswith("resident-"))
        self.assertEqual(profile["name"], "Sage")
        self.assertEqual(profile["config"]["intervalSec"], 3600)
        self.assertEqual(resident_service.thread_id(agent_id), agent_id)
        self.assertEqual(resident_service.list_ids(self.root), ["peer", agent_id])
        self.assertTrue((self.root / "residents" / agent_id / peer_agent.PEER_FILE).is_file())

        updated = resident_service.update(self.root, agent_id, {
            "name": "Sage Two", "intervalSec": 300, "enabled": False,
        })
        self.assertEqual(updated["name"], "Sage Two")
        self.assertEqual(updated["config"]["intervalSec"], 300)
        self.assertFalse(updated["config"]["enabled"])
        self.assertEqual(resident_service.thread_id("peer"), "peer-agent")

        self.assertTrue(resident_service.delete(self.root, agent_id))
        self.assertEqual(resident_service.list_ids(self.root), ["peer"])
        self.assertFalse((self.root / "residents" / agent_id).exists())
        with self.assertRaises(ValueError):
            resident_service.update(self.root, agent_id, {"enabled": True})

    def test_resident_id_validation_and_no_cap(self):
        resident_service.ensure_legacy(self.root)
        for _index in range(12):
            resident_service.create(self.root, {"enabled": False})
        self.assertEqual(len(resident_service.list_ids(self.root)), 13)
        with self.assertRaises(ValueError):
            resident_service.delete(self.root, "../../etc")
        with self.assertRaises(ValueError):
            resident_service.directory(self.root, "not-a-resident")

    def test_disabled_resident_is_not_due_and_resuming_makes_it_due(self):
        resident_service.ensure_legacy(self.root)
        agent_id, _profile = resident_service.create(self.root, {"enabled": False})
        updated = resident_service.update(self.root, agent_id, {"enabled": True})
        self.assertIsNotNone(peer_agent.parse_time(updated["nextBeatAt"]))

    def test_created_by_is_tracked_and_survives_reload(self):
        resident_service.ensure_legacy(self.root)
        mine, _ = resident_service.create(self.root, {"name": "Sage"}, owner_id="user-alice")
        theirs, _ = resident_service.create(self.root, {"name": "Moss"}, owner_id="user-bob")
        unowned, _ = resident_service.create(self.root, {"name": "Wren"})
        self.assertEqual(resident_service.list_owned_ids(self.root, "user-alice"), [mine])
        self.assertEqual(resident_service.list_owned_ids(self.root, "user-bob"), [theirs])
        self.assertEqual(resident_service.list_owned_ids(self.root, "user-carol"), [])
        self.assertEqual(resident_service.list_owned_ids(self.root, ""), [])
        self.assertEqual(resident_service.load(self.root, mine).get("createdBy"), "user-alice")
        self.assertEqual(resident_service.load(self.root, unowned).get("createdBy"), "")
        # A save/load round-trip must not drop ownership.
        resident_service.update(self.root, mine, {"name": "Sage Two"})
        self.assertEqual(resident_service.load(self.root, mine).get("createdBy"), "user-alice")


class ResidentEndpointTests(unittest.TestCase):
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
            "phoneWorkspace": {"messagesThreads": []},
        })

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=3)
        server.DATA = self.original_data
        server._login_attempts.clear()
        self.temp.cleanup()

    def request(self, path, method="GET", body=None, opener=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"content-type": "application/json"} if data else {}
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with (opener or self.opener).open(req, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}"), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}"), dict(error.headers)

    def add_resident(self, **options):
        body = {"name": "Sage", "intervalSec": 3600, "enabled": True}
        body.update(options)
        return self.request("/api/residents", "POST", body)

    def test_manager_lists_autonomous_agents_but_never_the_companion(self):
        status, payload, _ = self.request("/api/residents")
        self.assertEqual(status, 200, payload)
        self.assertIsNone(payload["max"])
        self.assertEqual([agent["id"] for agent in payload["residents"]], ["peer"])
        self.assertNotIn("companion", [agent["id"] for agent in payload["residents"]])
        self.assertTrue(payload["residents"][0]["isResident"])
        self.assertIn("config", payload["residents"][0])
        self.assertEqual(payload["world"]["agents"][0]["id"], "companion")

    def test_requires_authentication(self):
        status, _, _ = self.request("/api/residents", opener=urllib.request.build_opener())
        self.assertEqual(status, 401)


    def test_create_update_and_delete_an_agent(self):
        status, payload, _ = self.add_resident(name="Sage", model="small-model", intervalSec=900)
        self.assertEqual(status, 201, payload)
        agent_id = payload["resident"]["id"]
        self.assertTrue(agent_id.startswith("resident-"))
        self.assertEqual(payload["resident"]["name"], "Sage")
        self.assertEqual(payload["resident"]["config"]["intervalSec"], 900)
        self.assertEqual(payload["resident"]["config"]["model"], "small-model")
        self.assertEqual(len(payload["world"]["agents"]), 3)
        self.assertEqual(
            resident_service.load(server.world_root(), agent_id).get("createdBy"),
            self.user_id,
        )

        status, payload, _ = self.request("/api/residents/%s" % agent_id, "PUT", {
            "name": "Sage Two", "enabled": False, "intervalSec": 300,
        })
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["resident"]["name"], "Sage Two")
        self.assertFalse(payload["resident"]["config"]["enabled"])
        self.assertEqual(payload["resident"]["config"]["intervalSec"], 300)
        self.assertEqual(payload["resident"]["stateLabel"], "Dormant")

        status, payload, _ = self.request("/api/residents/%s" % agent_id, "DELETE")
        self.assertEqual(status, 200, payload)
        self.assertIsNone(payload["resident"])
        self.assertEqual([agent["id"] for agent in payload["world"]["agents"]], ["companion", "peer"])

    def test_resident_threads_are_merged_and_removed_with_the_agent(self):
        _status, payload, _ = self.add_resident(name="Sage")
        agent_id = payload["resident"]["id"]
        root = server.world_root()
        legacy = resident_service.load(root, "peer")
        legacy["name"] = "Moss"
        legacy["messages"] = [{"id": "m0", "role": "peer", "text": "Hello from Moss.", "at": "2026-11-27T09:00:00.000Z"}]
        resident_service.save(root, "peer", legacy)
        profile = resident_service.load(root, agent_id)
        profile["name"] = "Sage"
        profile["messages"] = [{"id": "m1", "role": "peer", "text": "Hello from Sage.", "at": "2026-11-27T10:00:00.000Z"}]
        resident_service.save(root, agent_id, profile)

        status, payload, _ = self.request("/api/state")
        self.assertEqual(status, 200)
        threads = {thread["id"]: thread for thread in payload["state"]["phoneWorkspace"]["messagesThreads"]}
        self.assertIn(agent_id, threads)
        self.assertIn("peer-agent", threads)
        self.assertEqual(threads[agent_id]["contactName"], "Sage")

        self.assertEqual(self.request("/api/residents/%s" % agent_id, "DELETE")[0], 200)
        status, payload, _ = self.request("/api/state")
        threads = [thread["id"] for thread in payload["state"]["phoneWorkspace"]["messagesThreads"]]
        self.assertNotIn(agent_id, threads)
        self.assertIn("peer-agent", threads)

    def test_no_cap_and_unknown_ids(self):
        for name in ("One", "Two", "Three", "Four", "Five", "Six"):
            self.assertEqual(self.add_resident(name=name)[0], 201)
        self.assertEqual(self.request("/api/residents/companion", "DELETE")[0], 404)
        self.assertEqual(self.request("/api/residents/resident-doesnotexist", "PUT", {"enabled": False})[0], 400)
        self.assertEqual(self.request("/api/residents/resident-doesnotexist", "DELETE")[0], 400)


if __name__ == "__main__":
    unittest.main()

