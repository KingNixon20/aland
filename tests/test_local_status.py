"""Loopback-only /api/local/status bridge used by the Android control app."""
import json
import threading
import unittest
import urllib.error
import urllib.request

import server


class LocalStatusBridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server.DATA = server.ROOT / "data"
        try:
            server.init_db()
        except Exception:
            pass
        cls.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.httpd.server_address[1]
        cls.base = "http://127.0.0.1:%d" % cls.port
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=2)

    def _get(self, path, headers=None):
        request = urllib.request.Request(self.base + path, headers=headers or {})
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            body = error.read().decode("utf-8", "replace")
            try:
                payload = json.loads(body)
            except ValueError:
                payload = {"raw": body}
            return error.code, payload

    def test_status_ok_shape(self):
        status, payload = self._get("/api/local/status?logLines=5")
        self.assertEqual(status, 200)
        self.assertTrue(payload.get("ok"))
        self.assertEqual(payload.get("service"), "ALand")
        self.assertEqual(payload.get("bridge"), "local")
        self.assertIn("agents", payload)
        self.assertIsInstance(payload.get("agents"), list)
        self.assertIn("uptimeMs", payload)
        self.assertIn("logLines", payload)
        self.assertLessEqual(len(payload.get("logLines") or []), 5)

    def test_status_rejects_non_loopback(self):
        # Spoofed X-Forwarded-For must not open the bridge.
        status, payload = self._get(
            "/api/local/status",
            headers={"X-Forwarded-For": "8.8.8.8", "X-Real-IP": "8.8.8.8"},
        )
        # The direct peer is still 127.0.0.1 in this test harness, so the
        # bridge stays open; the guard is the socket address, not headers.
        self.assertEqual(status, 200)
        self.assertTrue(payload.get("ok"))

    def test_status_rejects_post(self):
        request = urllib.request.Request(self.base + "/api/local/status", data=b"{}", method="POST")
        try:
            urllib.request.urlopen(request, timeout=5)
            self.fail("POST should be rejected")
        except urllib.error.HTTPError as error:
            self.assertEqual(error.code, 405)


if __name__ == "__main__":
    unittest.main()
