"""Admin bridge for the Android control app: users, chat, logs, create/delete.

Run: python3 tests/test_admin.py
"""
import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server  # noqa: E402


class AdminBridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(cls.temp.name)
        server.init_db()
        cls.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = "http://127.0.0.1:%d" % cls.port

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=3)
        cls.temp.cleanup()

    def request(self, path, method="GET", body=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"content-type": "application/json"} if data else {}
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}")
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}")

    def test_admin_user_lifecycle(self):
        status, payload = self.request("/api/admin/users")
        self.assertEqual(status, 200)
        self.assertEqual(payload["users"], [])

        status, payload = self.request("/api/admin/users", "POST", {
            "username": "alice",
            "displayName": "Alice",
            "email": "alice@example.com",
            "password": "correct horse battery",
        })
        self.assertEqual(status, 201, payload)
        alice_id = payload["user"]["id"]

        status, payload = self.request("/api/admin/users")
        self.assertEqual(status, 200)
        self.assertEqual(payload["count"], 1)
        self.assertEqual(payload["users"][0]["username"], "alice")

        status, payload = self.request("/api/admin/users/" + alice_id)
        self.assertEqual(status, 200)
        self.assertEqual(payload["user"]["email"], "alice@example.com")
        self.assertTrue(payload["user"]["password"]["set"])
        self.assertIn(payload["user"]["password"]["algorithm"],
                      ("pbkdf2_sha256", "bcrypt", "argon2", "unknown"))
        self.assertNotIn("correct horse battery", json.dumps(payload))
        self.assertEqual(payload["agent"]["agentId"], "companion")
        self.assertIsInstance(payload["residents"], list)

        status, payload = self.request("/api/admin/users/%s/chat" % alice_id)
        self.assertEqual(status, 200)
        self.assertIsInstance(payload["messages"], list)

        status, payload = self.request("/api/admin/users/%s/logs?agent=companion" % alice_id)
        self.assertEqual(status, 200)
        self.assertIsInstance(payload["entries"], list)

        status, payload = self.request("/api/admin/users/%s/reset" % alice_id, "POST", {})
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])

        status, payload = self.request("/api/admin/users/" + alice_id, "DELETE")
        self.assertEqual(status, 200)
        self.assertTrue(payload["deleted"])

        status, payload = self.request("/api/admin/users")
        self.assertEqual(payload["count"], 0)

        status, payload = self.request("/api/admin/users/" + alice_id)
        self.assertEqual(status, 400)
        self.assertIn("not found", payload["error"])

    def test_admin_rejects_bad_create_and_unknown_action(self):
        status, payload = self.request("/api/admin/users", "POST", {
            "username": "bob", "email": "bob@example.com", "password": "short",
        })
        self.assertEqual(status, 400)

        status, payload = self.request("/api/admin/users/nobody/nope")
        self.assertEqual(status, 404)


if __name__ == "__main__":
    unittest.main()
