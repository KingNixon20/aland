"""Agent web-app builder, publisher, and tenant-isolation tests.

Run: python3 tests/test_webapps.py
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
import webapps_service


class WebappTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server._login_attempts.clear()
        server.init_db()
        webapps_service.configure(server.DATA)
        self.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:%d" % self.port
        self.jar = CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        status, payload, _ = self.request("/api/auth/signup", "POST", {
            "displayName": "Builder", "username": "builder", "email": "builder@example.com",
            "password": "correct horse battery",
        })
        self.assertEqual(status, 201, payload)
        self.user_id = payload["user"]["id"]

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

    def raw(self, path):
        request = urllib.request.Request(self.base + path)
        try:
            with self.opener.open(request, timeout=10) as response:
                return response.status, response.read(), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, error.read(), dict(error.headers)

    def app_url(self, slug):
        return "/apps/%s/%s/" % (self.user_id, slug)

    def test_zero_state_and_full_publish_flow(self):
        status, payload, _ = self.request("/api/webapps")
        self.assertEqual(status, 200)
        self.assertEqual(payload["count"], 0)
        self.assertEqual(payload["published"], 0)

        status, payload, _ = self.request("/api/webapps/scaffold", "POST", {
            "slug": "pomodoro-timer",
            "title": "Pomodoro Timer",
            "description": "A focused timer",
            "template": "vanilla",
        })
        self.assertEqual(status, 201, payload)
        self.assertEqual(payload["status"], "draft")

        status, _payload, _ = self.request(self.app_url("pomodoro-timer"))
        self.assertEqual(status, 404, "draft sites must not be publicly served")

        index = """<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Pomodoro</title><link rel="stylesheet" href="styles.css"></head>
<body><main><h1 id="clock">25:00</h1><button id="start">Start</button></main>
<script src="app.js"></script></body>
</html>
"""
        app = """const clock = document.getElementById("clock");
document.getElementById("start").addEventListener("click", () => { clock.textContent = "Running"; });
"""
        status, payload, _ = self.request("/api/webapps/files", "POST", {
            "slug": "pomodoro-timer",
            "files": [
                {"path": "index.html", "content": index},
                {"path": "app.js", "content": app},
                {"path": "styles.css", "content": "body { font-family: sans-serif; }"},
            ],
        })
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["count"], 3)

        status, payload, _ = self.request("/api/webapps/verify", "POST", {"slug": "pomodoro-timer"})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"], payload)

        status, payload, _ = self.request("/api/webapps/publish", "POST", {
            "slug": "pomodoro-timer", "publish": True,
        })
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["published"])
        self.assertTrue(payload["public_url"].endswith(self.app_url("pomodoro-timer")))

        status, body, headers = self.raw(self.app_url("pomodoro-timer"))
        self.assertEqual(status, 200)
        self.assertIn(b"Pomodoro", body)
        self.assertIn("sandbox", headers.get("Content-Security-Policy", ""))
        self.assertEqual(headers.get("X-Frame-Options"), "SAMEORIGIN")
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "*")

        status, body, headers = self.raw(self.app_url("pomodoro-timer") + "app.js")
        self.assertEqual(status, 200)
        self.assertIn("text/javascript", headers.get("Content-Type", ""))
        self.assertIn(b"Running", body)

        status, _body, _headers = self.raw(self.app_url("pomodoro-timer") + "missing.txt")
        self.assertEqual(status, 404)

        status, payload, _ = self.request("/api/code/files")
        paths = {entry["path"] for entry in payload["files"]}
        self.assertIn("sites/pomodoro-timer/index.html", paths)
        status, payload, _ = self.request("/api/code/file?path=sites/pomodoro-timer/app.js")
        self.assertEqual(status, 200, payload)
        self.assertIn("Running", payload["file"]["content"])
        status, payload, _ = self.request("/api/code/file", "PUT", {
            "path": "sites/pomodoro-timer/styles.css",
            "content": "body { background: #111; }",
        })
        self.assertEqual(status, 200, payload)
        self.assertIn("background", (Path(self.temp.name) / "users" / self.user_id
                                     / "sites" / "pomodoro-timer" / "styles.css").read_text())

        status, payload, _ = self.request("/api/webapps/publish", "POST", {
            "slug": "pomodoro-timer", "publish": False,
        })
        self.assertEqual(status, 200, payload)
        self.assertFalse(payload["published"])
        status, _body, _headers = self.raw(self.app_url("pomodoro-timer"))
        self.assertEqual(status, 404)

    def test_path_traversal_and_disallowed_files_are_rejected(self):
        status, payload, _ = self.request("/api/webapps/scaffold", "POST", {
            "slug": "safe-site", "title": "Safe", "template": "single-file",
        })
        self.assertEqual(status, 201, payload)

        for bad in ("../escape.txt", "/etc/passwd", ".env", "server.py", "assets/../x.txt"):
            status, payload, _ = self.request("/api/webapps/files", "POST", {
                "slug": "safe-site",
                "files": [{"path": bad, "content": "nope"}],
            })
            self.assertEqual(status, 400, (bad, payload))

        status, payload, _ = self.request("/api/webapps/files", "POST", {
            "slug": "safe-site",
            "files": [
                {"path": "index.html", "content": "<!doctype html><html><body>Safe</body></html>"},
                {"path": "assets/data.json", "content": "{\"ok\":true}"},
            ],
        })
        self.assertEqual(status, 200, payload)
        self.assertTrue((Path(self.temp.name) / "users" / self.user_id / "sites" / "safe-site" / "assets" / "data.json").is_file())

        status, payload, _ = self.request(
            "/api/webapps/file?slug=safe-site&path=%2E%2E%2Fescape.txt")
        self.assertEqual(status, 400, payload)

    def test_publish_rejects_broken_site_until_fixed(self):
        self.request("/api/webapps/scaffold", "POST", {
            "slug": "broken-site", "title": "Broken", "template": "single-file",
        })
        status, payload, _ = self.request("/api/webapps/files", "POST", {
            "slug": "broken-site",
            "files": [{
                "path": "index.html",
                "content": "<!doctype html><html><body><script src=\"missing.js\"></script></body></html>",
            }],
        })
        self.assertEqual(status, 200, payload)

        status, payload, _ = self.request("/api/webapps/verify", "POST", {"slug": "broken-site"})
        self.assertEqual(status, 422, payload)
        self.assertFalse(payload["ok"])
        self.assertTrue(any("missing.js" in error for error in payload["errors"]), payload)

        status, payload, _ = self.request("/api/webapps/publish", "POST", {
            "slug": "broken-site", "publish": True,
        })
        self.assertEqual(status, 409, payload)
        self.assertFalse(payload["ok"])
        self.assertIn("verification", payload)
        self.assertIn("missing.js", json.dumps(payload["verification"]))

        status, payload, _ = self.request("/api/webapps/files", "POST", {
            "slug": "broken-site",
            "files": [{"path": "index.html", "content": "<!doctype html><html><body>Fixed</body></html>"}],
        })
        self.assertEqual(status, 200, payload)
        status, payload, _ = self.request("/api/webapps/publish", "POST", {
            "slug": "broken-site", "publish": True,
        })
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["published"])

    def test_package_zip_and_zero_state_reset(self):
        self.request("/api/webapps/scaffold", "POST", {
            "slug": "selling-site", "title": "Sellable", "template": "single-file",
        })
        status, payload, _ = self.request("/api/webapps/package", "POST", {"slug": "selling-site"})
        self.assertEqual(status, 200, payload)
        archive = Path(payload["path"])
        self.assertTrue(archive.is_file())
        self.assertIn("/abay/selling-site.zip", payload["path"].replace("\\", "/"))
        self.assertGreater(payload["size"], 0)

        status, payload, _ = self.request("/api/account/reset", "POST", {})
        self.assertEqual(status, 200, payload)
        status, payload, _ = self.request("/api/webapps")
        self.assertEqual(payload["count"], 0)
        self.assertEqual(payload["published"], 0)
        sites = Path(self.temp.name) / "users" / self.user_id / "sites"
        self.assertFalse(sites.exists())
        self.assertFalse(archive.exists())

    def test_other_tenants_and_invalid_slugs_are_blocked(self):
        other = "other-user"
        webapps_service.configure(server.DATA)
        webapps_service.scaffold(other, "other-site", "Other", "", "single-file")
        with self.assertRaises(ValueError):
            webapps_service.read_file(self.user_id, "other-site", "index.html")
        with self.assertRaises(ValueError):
            webapps_service.read_file(other, "../escape", "index.html")
        with self.assertRaises(ValueError):
            webapps_service.write_files(other, "other-site", [
                {"path": "../owned.txt", "content": "x"},
            ])
        for slug in ("ab", "-bad", "bad-", "bad slug", "bad_slug", "x" * 41):
            with self.assertRaises(ValueError, msg=slug):
                webapps_service.scaffold(self.user_id, slug, "Bad")
        status, payload, _ = self.request("/api/webapps/scaffold", "POST", {
            "slug": "Bad Slug", "title": "Nope",
        })
        self.assertEqual(status, 400, payload)


if __name__ == "__main__":
    unittest.main()
