"""HTTP tests for agent-only aEmail routes and cache fallback.

Run: python3 tests/test_email_endpoints.py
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
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server


class AgentEmailEndpointTests(unittest.TestCase):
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
        server.save_agent_email_config(self.user_id, {
            "emailAddress": "alander@example.com", "displayName": "ALander",
            "imapHost": "imap.example.com", "smtpHost": "smtp.example.com",
            "password": "app-password",
        })
        self.message_id = server._store_email_row(self.user_id, {
            "message_uid": "42", "rfc_message_id": "<hello@example.com>", "folder": "inbox",
            "from_addr": "friend@example.com", "from_name": "Friend",
            "to_addrs_json": '["alander@example.com"]', "subject": "Cached hello",
            "snippet": "Cached body", "body_text": "Cached body", "timestamp": "2026-11-27T02:53:00.000Z",
        })

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=3)
        server.DATA = self.original_data
        server._login_attempts.clear()
        self.temp.cleanup()

    def request(self, path, method="GET", body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        merged = {"content-type": "application/json"} if data else {}
        merged.update(headers or {})
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=merged)
        try:
            with self.opener.open(request, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}"), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}"), dict(error.headers)

    def test_agent_routes_require_the_agent_header(self):
        for path in ("/api/email/agent/list", "/api/email/agent/read", "/api/email/agent/send"):
            status, payload, _ = self.request(path, "POST", {})
            self.assertEqual(status, 403, path)

    def test_list_falls_back_to_cached_mail_when_imap_fails(self):
        with mock.patch.object(server, "sync_agent_email", side_effect=ValueError("IMAP connection failed")):
            status, payload, _ = self.request(
                "/api/email/agent/list", "POST", {"folder": "inbox"},
                headers={"X-ALand-Agent": "1"},
            )
        self.assertEqual(status, 200, payload)
        self.assertFalse(payload["synced"])
        self.assertIn("IMAP connection failed", payload["syncError"])
        self.assertEqual([message["subject"] for message in payload["messages"]], ["Cached hello"])

    def test_read_returns_cached_message_and_body(self):
        status, payload, _ = self.request(
            "/api/email/agent/read", "POST", {"message_id": self.message_id},
            headers={"X-ALand-Agent": "1"},
        )
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["message"]["bodyText"], "Cached body")


if __name__ == "__main__":
    unittest.main()
