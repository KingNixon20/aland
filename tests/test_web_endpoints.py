"""HTTP tests for the web-tool routes and agent-only guard.

Run: python3 tests/test_web_endpoints.py
"""
import base64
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
import web_tools_service


class WebEndpointTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server._login_attempts.clear()
        server.init_db()
        web_tools_service.configure(server.DATA)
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

    def test_agent_only_routes_reject_the_human_session(self):
        for path, body in (
            ("/api/web/image-search", {"query": "tea"}),
            ("/api/web/browser/open", {"url": "https://example.com"}),
            ("/api/web/browser/interact", {"action": "click", "target": "el_0"}),
            ("/api/web/browser/captcha", {}),
            ("/api/web/download-image", {"image_url": "https://example.com/a.jpg"}),
        ):
            status, payload, _ = self.request(path, "POST", body)
            self.assertEqual(status, 403, path)
            self.assertIn("agent runtime only", payload["error"])


    def test_agent_routes_dispatch_to_the_service(self):
        snapshot = {"url": "https://example.com", "title": "Example", "text": "Hello",
                    "interactive": ["[el_0] <a href=\"/\">Home</a>"], "images": [], "popups": [], "dialogs": []}
        with mock.patch.object(web_tools_service, "browser_open", return_value=snapshot) as opened:
            status, payload, _ = self.request(
                "/api/web/browser/open", "POST", {"url": "https://example.com"},
                headers={"X-ALand-Agent": "1"},
            )
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["title"], "Example")
        opened.assert_called_once_with(self.user_id, "https://example.com", "domcontentloaded")

        with mock.patch.object(web_tools_service, "free_image_search",
                               return_value={"query": "tea", "results": [], "backend": "test"}):
            status, payload, _ = self.request(
                "/api/web/image-search", "POST", {"query": "tea"},
                headers={"X-ALand-Agent": "1"},
            )
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["backend"], "test")

        with mock.patch.object(web_tools_service, "download_web_image",
                               return_value={"ok": True, "title": "Photo", "dataUrl": "data:image/png;base64,eA=="}):
            status, payload, _ = self.request(
                "/api/web/download-image", "POST",
                {"image_url": "https://example.com/a.png", "save_to_album": True},
                headers={"X-ALand-Agent": "1"},
            )
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["title"], "Photo")

    def test_captcha_route_dispatches_to_the_service(self):
        snapshot = {"url": "https://example.com", "title": "Verify", "text": "Please verify you are human",
                    "interactive": [], "images": [], "popups": [], "challenge": {
                        "kind": "recaptcha_v2", "label": "Google reCAPTCHA (image/checkbox)",
                        "solvable": False, "siteKey": "k",
                        "instructions": "Open the page in the human's own browser.",
                    }}
        with mock.patch.object(web_tools_service, "browser_solve_captcha", return_value=snapshot) as solve:
            status, payload, _ = self.request(
                "/api/web/browser/captcha", "POST", {},
                headers={"X-ALand-Agent": "1"},
            )
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["challenge"]["kind"], "recaptcha_v2")
        solve.assert_called_once_with(self.user_id)

    def test_captcha_route_reports_solver_errors(self):
        with mock.patch.object(web_tools_service, "browser_solve_captcha",
                               side_effect=web_tools_service.WebToolsError(
                                   "no CAPTCHA solver is configured")):
            status, payload, _ = self.request(
                "/api/web/browser/captcha", "POST", {},
                headers={"X-ALand-Agent": "1"},
            )
        self.assertEqual(status, 400, payload)
        self.assertIn("no CAPTCHA solver is configured", payload["error"])

    def test_missing_playwright_returns_503(self):
        with mock.patch.object(web_tools_service, "browser_open",
                               side_effect=web_tools_service.DependencyMissing("install playwright")):
            status, payload, _ = self.request(
                "/api/web/browser/open", "POST", {"url": "https://example.com"},
                headers={"X-ALand-Agent": "1"},
            )
        self.assertEqual(status, 503, payload)
        self.assertIn("playwright", payload["error"].lower())
        self.assertIn("dependencies", payload)

    def test_search_route_uses_the_free_search_service(self):
        with mock.patch.object(web_tools_service, "free_web_search",
                               return_value={"query": "tea", "results": [{"title": "T", "url": "https://example.com"}], "backend": "test"}) as search:
            status, payload, _ = self.request("/api/web/search", "POST", {"query": "tea", "max_results": 3})
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["results"][0]["title"], "T")
        search.assert_called_once_with("tea", 3, None, self.user_id)

    def test_reset_removes_browser_state_and_workspace(self):
        user_dir = Path(self.temp.name) / "users" / self.user_id
        (user_dir / "workspace" / "images").mkdir(parents=True)
        (user_dir / "browser_state.json").write_text("{}", encoding="utf-8")
        (user_dir / "workspace" / "images" / "photo.png").write_bytes(b"png")
        server.reset_user_account(self.user_id)
        self.assertFalse((user_dir / "browser_state.json").exists())
        self.assertFalse((user_dir / "workspace").exists())

    def raw_request(self, path, method="GET", body=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"content-type": "application/json"} if data else {}
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with self.opener.open(request, timeout=10) as response:
                return response.status, response.read(), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, error.read(), dict(error.headers)

    def test_album_image_saves_and_serves_file_backed_photos(self):
        tiny_png = "data:image/png;base64,iVBORw0KGgo="
        status, payload, _ = self.request("/api/images", "POST", {"dataUrl": tiny_png, "filename": "My Shot.png"})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["file"].endswith(".png"), payload)
        self.assertEqual(payload["src"], "/api/images/%s" % payload["file"])
        self.assertEqual(payload["localPath"], "workspace/images/%s" % payload["file"])
        # The bytes land on disk under the user's image workspace.
        saved = Path(self.temp.name) / "users" / self.user_id / "workspace" / "images" / payload["file"]
        self.assertTrue(saved.is_file())
        # And the reference serves them back with the right content type.
        status, raw, headers = self.raw_request(payload["src"])
        self.assertEqual(status, 200)
        self.assertEqual(raw, base64.b64decode(tiny_png.split(",", 1)[-1]))
        self.assertTrue(headers.get("Content-Type", "").startswith("image/png"))

    def test_album_image_rejects_bad_names_and_missing_files(self):
        status, payload, _ = self.request("/api/images", "POST", {"dataUrl": "data:text/plain;base64,aGk="})
        self.assertEqual(status, 400, payload)
        status, raw, _ = self.raw_request("/api/images/..%2Fstate.json")
        self.assertEqual(status, 400, raw)
        status, raw, _ = self.raw_request("/api/images/nope-missing.png")
        self.assertEqual(status, 404, raw)
        status, raw, _ = self.raw_request("/api/images/notes.txt")
        self.assertEqual(status, 400, raw)

    def test_album_image_requires_authentication(self):
        plain = urllib.request.build_opener()
        request = urllib.request.Request(self.base + "/api/images/whatever.png")
        try:
            with plain.open(request, timeout=10) as response:
                status, raw = response.status, response.read()
        except urllib.error.HTTPError as error:
            status, raw = error.code, error.read()
        self.assertEqual(status, 401, raw)

    def _signup_other(self, username="bob"):
        jar = CookieJar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        data = json.dumps({
            "displayName": username.title(), "username": username,
            "email": "%s@example.com" % username, "password": "correct horse battery",
        }).encode()
        request = urllib.request.Request(
            self.base + "/api/auth/signup", data=data, method="POST",
            headers={"content-type": "application/json"},
        )
        with opener.open(request, timeout=10) as response:
            payload = json.loads(response.read() or b"{}")
        return opener, payload["user"]["id"]

    def test_album_images_are_private_to_the_owner(self):
        tiny_png = "data:image/png;base64,iVBORw0KGgo="
        status, payload, _ = self.request("/api/images", "POST", {"dataUrl": tiny_png, "filename": "mine.png"})
        self.assertEqual(status, 200, payload)
        file_name = payload["file"]
        # Owner can read their own file.
        status, raw, _ = self.raw_request("/api/images/%s" % file_name)
        self.assertEqual(status, 200, raw)
        # Another signed-in account cannot.
        other, other_id = self._signup_other()
        self.assertNotEqual(other_id, self.user_id)
        data = None
        request = urllib.request.Request(self.base + "/api/images/%s" % file_name, data=data, method="GET")
        try:
            with other.open(request, timeout=10) as response:
                status, raw = response.status, response.read()
        except urllib.error.HTTPError as error:
            status, raw = error.code, error.read()
        self.assertEqual(status, 404, raw)

    def _base_state(self, state_payload):
        state = state_payload.get("state")
        if not isinstance(state, dict):
            state = {
                "userId": self.user_id,
                "threadId": "default",
                "agent": {"name": "ALander", "status": "DEEP_SLEEP"},
                "phoneWorkspace": {},
            }
        state.setdefault("agent", {"name": "ALander", "status": "DEEP_SLEEP"})
        if not isinstance(state.get("agent"), dict):
            state["agent"] = {"name": "ALander", "status": "DEEP_SLEEP"}
        state.setdefault("phoneWorkspace", {})
        return state

    def test_state_write_drops_foreign_or_missing_album_files(self):
        tiny_png = "data:image/png;base64,iVBORw0KGgo="
        status, payload, _ = self.request("/api/images", "POST", {"dataUrl": tiny_png, "filename": "keeper.png"})
        self.assertEqual(status, 200, payload)
        keeper = payload["file"]
        status, state_payload, _ = self.request("/api/state", "GET")
        self.assertEqual(status, 200, state_payload)
        state = self._base_state(state_payload)
        workspace = state.setdefault("phoneWorkspace", {})
        workspace["albumPhotos"] = [
            {
                "id": "keep-me", "file": keeper, "src": "/api/images/%s" % keeper,
                "title": "Keeper", "at": "2026-01-01T00:00:00.000Z",
            },
            {
                "id": "foreign", "file": "1796344657-66edefdb-wallpaper-01-alpine-lake.jpg",
                "src": "/api/images/1796344657-66edefdb-wallpaper-01-alpine-lake.jpg",
                "title": "Not mine", "at": "2026-01-01T00:00:00.000Z",
            },
            {
                "id": "missing", "file": "gone-forever.png",
                "src": "/api/images/gone-forever.png",
                "title": "Deleted", "at": "2026-01-01T00:00:00.000Z",
            },
        ]
        workspace["wallpaper"] = {"kind": "image", "photoId": "foreign", "at": None}
        status, saved, _ = self.request("/api/state", "PUT", state)
        self.assertEqual(status, 200, saved)
        status, after, _ = self.request("/api/state", "GET")
        self.assertEqual(status, 200, after)
        photos = after["state"]["phoneWorkspace"]["albumPhotos"]
        self.assertEqual([photo["id"] for photo in photos], ["keep-me"])
        self.assertEqual(photos[0]["src"], "/api/images/%s" % keeper)
        wallpaper = after["state"]["phoneWorkspace"]["wallpaper"]
        self.assertEqual(wallpaper.get("kind"), "preset")

    def test_state_write_keeps_inline_data_url_photos_for_the_owner(self):
        status, state_payload, _ = self.request("/api/state", "GET")
        self.assertEqual(status, 200, state_payload)
        state = self._base_state(state_payload)
        workspace = state.setdefault("phoneWorkspace", {})
        workspace["albumPhotos"] = [{
            "id": "inline", "dataUrl": "data:image/png;base64,iVBORw0KGgo=",
            "title": "Inline", "at": "2026-01-01T00:00:00.000Z",
        }]
        status, saved, _ = self.request("/api/state", "PUT", state)
        self.assertEqual(status, 200, saved)
        status, after, _ = self.request("/api/state", "GET")
        photos = after["state"]["phoneWorkspace"]["albumPhotos"]
        self.assertEqual(len(photos), 1)
        self.assertEqual(photos[0]["id"], "inline")
        self.assertTrue(photos[0]["dataUrl"].startswith("data:image/"))


if __name__ == "__main__":
    unittest.main()
