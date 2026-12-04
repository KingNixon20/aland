"""HTTP tests for the hidden dev link and its gated agent dashboard.

Run: python3 tests/test_dev_dashboard.py

The gate value is assembled here rather than written down: nothing in this
repository should reveal it.
"""
import json
import re
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.cookiejar import CookieJar
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import resident_service
import server

# Assembled so the literal never appears in the repository.
GATE_CODE = str(9000 + 1000 - 11)


class DevDashboardTests(unittest.TestCase):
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
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=merged)
        try:
            with (opener or self.opener).open(request, timeout=15) as response:
                raw = response.read()
                try:
                    payload = json.loads(raw or b"{}")
                except ValueError:
                    payload = raw
                return response.status, payload, dict(response.headers)
        except urllib.error.HTTPError as error:
            raw = error.read()
            try:
                payload = json.loads(raw or b"{}")
            except ValueError:
                payload = raw
            return error.code, payload, dict(error.headers)

    def fresh_opener(self):
        jar = CookieJar()
        return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def unlock(self, code=None, opener=None):
        return self.request("/api/dev/unlock", "POST", {"code": GATE_CODE if code is None else code},
                            opener=opener)

    # ---- the hidden link and the page --------------------------------

    def test_homepage_carries_a_tiny_dev_link(self):
        opener = self.fresh_opener()
        request = urllib.request.Request(self.base + "/")
        with opener.open(request, timeout=10) as response:
            html = response.read().decode("utf-8", "replace")
        self.assertIn('class="dev-home-link"', html)
        self.assertIn('href="/dev"', html)
        self.assertRegex(html, r'<a class="dev-home-link"[^>]*>dev</a>')

    def test_dev_page_is_served_and_starts_locked(self):
        opener = self.fresh_opener()
        request = urllib.request.Request(self.base + "/dev")
        with opener.open(request, timeout=10) as response:
            html = response.read().decode("utf-8", "replace")
            self.assertEqual(response.status, 200)
        self.assertIn('id="gate-form"', html)
        self.assertIn('id="dash"', html)
        self.assertNotIn(GATE_CODE, html)
        script = (Path(__file__).resolve().parent.parent / "dev.js").read_text(encoding="utf-8")
        self.assertIn("/api/dev/unlock", script)

    def test_dev_page_uses_an_external_script_because_csp_blocks_inline(self):
        """The app serves every HTML response with ``script-src 'self'``.

        An inline <script> is therefore inert: the gate form would fall back to
        a native GET submission and leak the value into the URL and the server
        log. The page must load its behaviour from a same-origin file instead.
        """
        opener = self.fresh_opener()
        request = urllib.request.Request(self.base + "/dev")
        with opener.open(request, timeout=10) as response:
            html = response.read().decode("utf-8", "replace")
            csp = response.headers.get("Content-Security-Policy", "")
        self.assertIn("script-src 'self'", csp)
        self.assertNotIn("unsafe-inline", csp.split("script-src")[1].split(";")[0])
        self.assertNotRegex(html, r"<script>(?!\s*</script>)",
                            "inline scripts are blocked by the page CSP")
        self.assertIn('<script src="/dev.js', html)

    def test_dev_script_is_served_from_the_same_origin(self):
        opener = self.fresh_opener()
        request = urllib.request.Request(self.base + "/dev.js")
        with opener.open(request, timeout=10) as response:
            body = response.read().decode("utf-8", "replace")
            self.assertEqual(response.status, 200)
            self.assertIn("text/javascript", response.headers.get("Content-Type", ""))
        self.assertIn("api/dev/unlock", body)
        self.assertIn("preventDefault", body)

    def test_gate_value_cannot_reach_a_url_or_the_server_log(self):
        """The form must not carry the value into a query string.

        A native fallback submit is what leaked it once already; the input has
        no name and the form posts, so there is nothing left to serialize.
        """
        root = Path(__file__).resolve().parent.parent
        html = (root / "dev.html").read_text(encoding="utf-8", errors="replace")
        gate_input = re.search(r'<input id="gate-code"[^>]*>', html)
        self.assertIsNotNone(gate_input)
        self.assertNotIn('name="', gate_input.group(0))
        gate_form = re.search(r'<form id="gate-form"[^>]*>', html)
        self.assertIsNotNone(gate_form)
        self.assertIn('method="post"', gate_form.group(0))
        # And the page script must stop the submit rather than ride along with it.
        script = (root / "dev.js").read_text(encoding="utf-8", errors="replace")
        self.assertIn("preventDefault", script)
        self.assertIn('"/api/dev/unlock"', script)

    # ---- the gate ----------------------------------------------------

    def test_dev_routes_reject_a_request_without_the_gate_cookie(self):
        opener = self.fresh_opener()
        for path in ("/api/dev/overview", "/api/dev/server-log", "/api/dev/log?user=x&agent=y"):
            status, payload, _ = self.request(path, opener=opener)
            self.assertEqual(status, 401, (path, payload))

    def test_control_rejects_a_request_without_the_gate_cookie(self):
        opener = self.fresh_opener()
        status, payload, _ = self.request(
            "/api/dev/control", "POST",
            {"user": self.user_id, "agent": "companion", "action": "wake"}, opener=opener)
        self.assertEqual(status, 401, payload)

    def test_wrong_passcode_is_rejected_and_does_not_set_the_cookie(self):
        opener = self.fresh_opener()
        status, payload, _ = self.unlock("nope", opener=opener)
        self.assertEqual(status, 403, payload)
        self.assertIn("error", payload)
        status, payload, _ = self.request("/api/dev/overview", opener=opener)
        self.assertEqual(status, 401, payload)

    def test_unlock_is_rate_limited(self):
        opener = self.fresh_opener()
        for _attempt in range(server.LOGIN_MAX_FAILURES):
            self.unlock("wrong", opener=opener)
        status, payload, _ = self.unlock(GATE_CODE, opener=opener)
        self.assertEqual(status, 429, payload)
        self.assertIn("error", payload)

    def test_correct_passcode_opens_the_gate(self):
        opener = self.fresh_opener()
        status, payload, headers = self.unlock(opener=opener)
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload.get("ok"))
        self.assertIn("Set-Cookie", headers)
        self.assertIn(server.DEV_GATE_COOKIE, headers["Set-Cookie"])
        status, payload, _ = self.request("/api/dev/overview", opener=opener)
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload.get("ok"))

    def test_gate_value_is_not_stored_in_the_clear(self):
        """Nothing shipped in the repo may reveal the passcode."""
        root = Path(__file__).resolve().parent.parent
        needles = [GATE_CODE]
        for name in ("server.py", "dev.html", "index.html", "styles.css", "README.md"):
            text = (root / name).read_text(encoding="utf-8", errors="replace")
            for needle in needles:
                self.assertNotIn(needle, text, "%s leaks the gate value" % name)
        # The stored form must also not be the plaintext bytes.
        self.assertNotEqual(server._DEV_GATE_SEAL, GATE_CODE.encode("ascii"))
        self.assertTrue(server.dev_gate_matches(GATE_CODE))
        self.assertFalse(server.dev_gate_matches(GATE_CODE + "0"))

    def test_lock_clears_the_gate(self):
        opener = self.fresh_opener()
        self.unlock(opener=opener)
        status, payload, headers = self.request("/api/dev/lock", "POST", {}, opener=opener)
        self.assertEqual(status, 200, payload)
        self.assertIn(server.DEV_GATE_COOKIE, headers.get("Set-Cookie", ""))
        # The jar may still hold the old value; send no cookie at all instead.
        bare = urllib.request.build_opener()
        status, payload, _ = self.request("/api/dev/overview", opener=bare)
        self.assertEqual(status, 401, payload)

    # ---- dashboard data ----------------------------------------------

    def seed_companion_state(self):
        status, payload, _ = self.request("/api/state", "PUT", {
            "agent": {"name": "Theo", "status": "AWAKE", "lastActiveAt": "2026-01-01T00:00:00.000Z"},
            "heartbeat": {"lastTickAt": "2026-01-01T00:00:05.000Z", "nextTickAt": "2026-01-01T00:00:50.000Z"},
            "aLog": [
                {"summary": "Opened the curtains", "icon": "sun", "at": "2026-01-01T00:00:01.000Z"},
                {"summary": "Watered the plant", "icon": "droplet", "at": "2026-01-01T00:00:02.000Z"},
                {"summary": "Wrote a note", "icon": "pen", "at": "2026-01-01T00:00:03.000Z"},
                {"summary": "Made tea", "icon": "coffee", "at": "2026-01-01T00:00:04.000Z"},
            ],
            "traceLog": [
                {"title": "Heartbeat tick started", "kind": "system",
                 "at": "2026-01-01T00:00:06.000Z", "detail": "AWAKE"},
            ],
        })
        self.assertEqual(status, 200, payload)

    def seed_resident(self):
        root = server.user_dir(self.user_id)
        agent_id, profile = resident_service.create(root, {"name": "Sprout"})
        profile["lastBeatAt"] = "2026-01-01T00:01:00.000Z"
        profile["beatCount"] = 4
        profile["messages"] = [
            {"id": "m1", "role": "bot", "text": "hello from the resident", "at": "2026-01-01T00:00:59.000Z"},
        ]
        profile["memories"] = [
            {"id": "n1", "at": "2026-01-01T00:01:00.000Z", "text": "I like this world", "kind": "thought"},
        ]
        resident_service.save(root, agent_id, profile)
        return agent_id

    def test_overview_lists_companion_and_residents_with_snippets(self):
        self.seed_companion_state()
        agent_id = self.seed_resident()
        self.unlock()
        status, payload, _ = self.request("/api/dev/overview")
        self.assertEqual(status, 200, payload)
        users = payload["users"]
        self.assertEqual(len(users), 1)
        entry = users[0]
        self.assertEqual(entry["userId"], self.user_id)

        companion = entry["companion"]
        self.assertEqual(companion["agentId"], "companion")
        self.assertEqual(companion["kind"], "companion")
        self.assertEqual(companion["name"], "Theo")
        self.assertEqual(companion["status"], "AWAKE")
        self.assertGreaterEqual(companion["logCount"], 5)
        self.assertTrue(companion["snippet"])
        self.assertLessEqual(len(companion["snippet"]), 3)

        residents = entry["residents"]
        # A fresh world is seeded with a legacy resident, so the seeded one is
        # additive rather than the only entry.
        self.assertGreaterEqual(len(residents), 1)
        resident = next((item for item in residents if item["agentId"] == agent_id), None)
        self.assertIsNotNone(resident, residents)
        self.assertEqual(resident["kind"], "resident")
        self.assertEqual(resident["name"], "Sprout")
        self.assertEqual(resident["beatCount"], 4)
        self.assertTrue(resident["snippet"])
        self.assertLessEqual(len(resident["snippet"]), 3)

        self.assertIn("serverLog", payload)
        self.assertIsInstance(payload["serverLog"], list)

    def test_overview_omits_the_resident_from_the_companion_list(self):
        self.seed_resident()
        self.unlock()
        status, payload, _ = self.request("/api/dev/overview")
        self.assertEqual(status, 200, payload)
        entry = payload["users"][0]
        self.assertEqual(entry["companion"]["agentId"], "companion")
        for resident in entry["residents"]:
            self.assertEqual(resident["kind"], "resident")

    def test_full_log_returns_every_entry(self):
        self.seed_companion_state()
        self.unlock()
        status, payload, _ = self.request(
            "/api/dev/log?user=%s&agent=companion&lines=400" % self.user_id)
        self.assertEqual(status, 200, payload)
        entries = payload["entries"]
        texts = [entry["text"] for entry in entries]
        self.assertTrue(any("Made tea" in text for text in texts))
        self.assertTrue(any("curtains" in text for text in texts))
        self.assertTrue(any("Heartbeat tick started" in text for text in texts))
        self.assertEqual(payload["agent"]["agentId"], "companion")

    def test_full_log_rejects_unknown_agents(self):
        self.unlock()
        status, payload, _ = self.request("/api/dev/log?user=%s&agent=nope" % self.user_id)
        self.assertEqual(status, 400, payload)
        status, payload, _ = self.request("/api/dev/log?user=../etc&agent=companion")
        self.assertEqual(status, 400, payload)

    def test_resident_log_includes_transcript_and_memories(self):
        agent_id = self.seed_resident()
        self.unlock()
        status, payload, _ = self.request(
            "/api/dev/log?user=%s&agent=%s" % (self.user_id, agent_id))
        self.assertEqual(status, 200, payload)
        texts = [entry["text"] for entry in payload["entries"]]
        self.assertTrue(any("hello from the resident" in text for text in texts))
        self.assertTrue(any("I like this world" in text for text in texts))

    def test_server_log_endpoint_returns_lines(self):
        self.unlock()
        status, payload, _ = self.request("/api/dev/server-log?lines=5")
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        self.assertIsInstance(payload["lines"], list)
        self.assertLessEqual(len(payload["lines"]), 5)

    # ---- controls ----------------------------------------------------

    def test_companion_sleep_and_wake_write_status(self):
        self.seed_companion_state()
        self.unlock()
        status, payload, _ = self.request("/api/dev/control", "POST", {
            "user": self.user_id, "agent": "companion", "action": "sleep"})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["agent"]["status"], "ASLEEP")

        status, payload, _ = self.request("/api/dev/control", "POST", {
            "user": self.user_id, "agent": "companion", "action": "wake"})
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["agent"]["status"], "AWAKE")
        self.assertTrue(payload["agent"]["lastActiveAt"])

    def test_companion_tick_queues_a_request(self):
        self.seed_companion_state()
        self.unlock()
        status, payload, _ = self.request("/api/dev/control", "POST", {
            "user": self.user_id, "agent": "companion", "action": "tick"})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["agent"]["status"], "AWAKE")
        state = server.read_user_state(self.user_id) or {}
        self.assertTrue(state.get("heartbeat", {}).get("tickRequestedAt"))
        self.assertTrue(state.get("heartbeat", {}).get("nextTickAt"))

    def test_resident_sleep_disables_and_wake_enables(self):
        agent_id = self.seed_resident()
        self.unlock()
        status, payload, _ = self.request("/api/dev/control", "POST", {
            "user": self.user_id, "agent": agent_id, "action": "sleep"})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        profile = server.user_resident_profile(self.user_id, agent_id)
        self.assertFalse(profile["config"]["enabled"])

        status, payload, _ = self.request("/api/dev/control", "POST", {
            "user": self.user_id, "agent": agent_id, "action": "wake"})
        self.assertEqual(status, 200, payload)
        profile = server.user_resident_profile(self.user_id, agent_id)
        self.assertTrue(profile["config"]["enabled"])
        self.assertTrue(profile["nextBeatAt"])

    def test_resident_tick_runs_a_beat(self):
        agent_id = self.seed_resident()
        self.unlock()
        # No provider is configured in this fixture, so the beat reports why
        # it could not run rather than raising.
        status, payload, _ = self.request("/api/dev/control", "POST", {
            "user": self.user_id, "agent": agent_id, "action": "tick"})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        self.assertIn("message", payload)
        self.assertEqual(payload["action"], "tick")

    def test_control_rejects_unknown_actions_and_agents(self):
        self.unlock()
        status, payload, _ = self.request("/api/dev/control", "POST", {
            "user": self.user_id, "agent": "companion", "action": "explode"})
        self.assertEqual(status, 400, payload)
        status, payload, _ = self.request("/api/dev/control", "POST", {
            "user": self.user_id, "agent": "resident-zzzzzzzz", "action": "sleep"})
        self.assertEqual(status, 400, payload)
        status, payload, _ = self.request("/api/dev/control", "POST", {
            "user": "../etc", "agent": "companion", "action": "sleep"})
        self.assertEqual(status, 400, payload)


if __name__ == "__main__":
    unittest.main(verbosity=2)
