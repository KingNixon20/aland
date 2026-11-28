"""HTTP tests for the ALand world roster behind the phone's ALand app.

Run: python3 tests/test_world_agents.py
"""
import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timezone
from http.cookiejar import CookieJar
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import peer_agent
import server


class WorldAgentsEndpointTests(unittest.TestCase):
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
            "agent": {
                "name": "Theo", "status": "AWAKE",
                "createdAt": "2026-05-02T08:30:00.000Z",
            },
            "aLog": [
                {"summary": "First thing", "icon": "sparkles", "at": "2026-11-27T10:00:00.000Z"},
                {"summary": "Second\nthing", "icon": "\U0001F319", "at": "2026-11-27T11:00:00.000Z"},
                {"summary": "Third thing", "icon": "sparkles", "at": "2026-11-27T12:00:00.000Z"},
                {"summary": "Fourth thing", "icon": "sparkles", "at": "2026-11-27T13:00:00.000Z"},
            ],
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

    def test_roster_requires_authentication(self):
        anonymous = urllib.request.build_opener()
        status, payload, _ = self.request("/api/world/agents", opener=anonymous)
        self.assertEqual(status, 401, payload)

    def test_roster_lists_companion_state_birthday_and_three_newest_actions(self):
        status, payload, _ = self.request("/api/world/agents")
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["count"], 2)
        self.assertEqual([agent["id"] for agent in payload["agents"]], ["companion", "peer"])

        companion = payload["agents"][0]
        self.assertEqual(companion["name"], "Theo")
        self.assertTrue(companion["isSelf"])
        self.assertEqual(companion["state"], "AWAKE")
        self.assertEqual(companion["stateLabel"], "Awake")
        self.assertEqual(companion["birthday"], "2026-05-02")
        self.assertEqual(len(companion["actions"]), 3)
        self.assertEqual(
            [action["text"] for action in companion["actions"]],
            ["Fourth thing", "Third thing", "Second thing"],
        )
        self.assertEqual(companion["actions"][2]["icon"], "\U0001F319")

        # A fresh world starts with one unnamed autonomous resident. It has not
        # chosen a name or spoken yet, so its identity and actions stay blank.
        peer = payload["agents"][1]
        self.assertEqual(peer["id"], "peer")
        self.assertTrue(peer["isResident"])
        self.assertEqual(peer["threadId"], "peer-agent")
        self.assertEqual(peer["name"], "")
        self.assertRegex(peer["birthday"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertEqual(peer["actions"], [])
        self.assertIn(peer["state"], ("AWAKE", "STIRRING", "ASLEEP"))
        self.assertEqual(peer["config"]["enabled"], True)

    def test_resident_profile_adds_birthday_actions_and_slow_state(self):
        profile = peer_agent.new_profile("2026-06-01T09:00:00.000Z")
        profile["name"] = "Moss"
        profile["config"]["enabled"] = False
        peer_agent.remember(profile, "I chose the name Moss", kind="identity",
                            at="2026-06-01T09:05:00.000Z")
        peer_agent.remember(profile, "I read about tides", kind="thought",
                            at="2026-06-01T09:10:00.000Z")
        peer_agent.save_profile(server.user_dir(self.user_id), profile)

        status, payload, _ = self.request("/api/world/agents")
        self.assertEqual(status, 200, payload)
        peer = payload["agents"][1]
        self.assertEqual(peer["name"], "Moss")
        self.assertEqual(peer["birthday"], "2026-06-01")
        self.assertEqual(peer["stateLabel"], "Dormant")
        self.assertEqual(peer["state"], "ASLEEP")
        self.assertEqual(
            [action["text"] for action in peer["actions"]],
            ["I read about tides", "I chose the name Moss"],
        )

    def test_roster_rejects_other_methods(self):
        status, payload, _ = self.request("/api/world/agents", "POST", {})
        self.assertEqual(status, 405, payload)


class PeerStateSnapshotTests(unittest.TestCase):
    def test_due_soon_and_distant_beats_map_to_states(self):
        now = datetime(2026, 11, 27, 12, 0, tzinfo=timezone.utc)
        config = {"enabled": True}

        due = {"config": config, "nextBeatAt": "2026-11-27T11:59:00.000Z"}
        self.assertEqual(server.peer_state_snapshot(due, now)[:2], ("AWAKE", "Waking"))

        soon = {"config": config, "nextBeatAt": "2026-11-27T12:10:00.000Z"}
        self.assertEqual(server.peer_state_snapshot(soon, now)[:2], ("STIRRING", "Stirring"))

        later = {"config": config, "nextBeatAt": "2026-11-27T18:00:00.000Z"}
        self.assertEqual(server.peer_state_snapshot(later, now)[:2], ("ASLEEP", "Asleep"))

        off = {"config": {"enabled": False}, "nextBeatAt": "2026-11-27T12:10:00.000Z"}
        self.assertEqual(server.peer_state_snapshot(off, now)[:2], ("ASLEEP", "Dormant"))


if __name__ == "__main__":
    unittest.main()

