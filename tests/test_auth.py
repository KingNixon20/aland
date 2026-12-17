"""Authentication, isolation, and zero-state tests. Run: python3 tests/test_auth.py"""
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
import resident_service
import server


class AuthStoreTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        server._login_attempts.clear()

    def tearDown(self):
        server.DATA = self.original_data
        server._login_attempts.clear()
        self.temp.cleanup()

    def _user(self, username="alice", email="alice@example.com"):
        return server.create_user(username, username.title(), email, "correct horse battery")

    def test_signup_provisions_strict_zero_state(self):
        user = self._user()
        profile = server.get_profile(user["id"])
        self.assertEqual(profile["agent_name"], "ALander")
        self.assertEqual((profile["level"], profile["xp"]), (0, 0))
        self.assertEqual((profile["acash_balance"], profile["token_balance"]), (0, 0))
        self.assertEqual(profile["provider_tokens_used"], 0)
        self.assertEqual(profile["heartbeat_state"], "DEEP_SLEEP")
        self.assertEqual([item["id"] for item in profile["room"]["items"]], ["starter-chair", "starter-lamp"])
        self.assertEqual(profile["endpoint"], None)
        self.assertFalse(profile["onboarding_completed"])
        self.assertEqual(profile["traits"], [])

        snapshot = server.account_snapshot(user["id"])
        records = snapshot["chatRecords"]
        self.assertEqual({row["channel"] for row in records}, set(server.CHAT_CHANNELS))
        self.assertTrue(all(row["message_count"] == 0 for row in records))
        for row in records:
            path = Path(row["file_path"])
            self.assertTrue(path.is_file(), row["file_path"])
            self.assertEqual(path.read_text(encoding="utf-8"), "")
            self.assertTrue(path.resolve().is_relative_to(server.user_dir(user["id"]).resolve()))
        self.assertEqual(snapshot["inventory"], [])
        self.assertEqual(snapshot["memories"], [])

    def test_passwords_are_hashed_and_sessions_are_hashed(self):
        user = self._user()
        conn = server._auth_connection()
        try:
            row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user["id"],)).fetchone()
        finally:
            conn.close()
        self.assertNotIn("correct horse battery", row["password_hash"])
        self.assertTrue(
            row["password_hash"].startswith("pbkdf2_sha256$")
            or row["password_hash"].startswith("$argon2")
            or row["password_hash"].startswith("$2")
        )
        self.assertTrue(server.verify_password(row["password_hash"], "correct horse battery"))
        self.assertFalse(server.verify_password(row["password_hash"], "wrong password"))

        token = server.create_session(user["id"])
        self.assertNotEqual(token, server._token_hash(token))
        conn = server._auth_connection()
        try:
            stored = conn.execute("SELECT token_hash FROM sessions WHERE user_id = ?", (user["id"],)).fetchone()
        finally:
            conn.close()
        self.assertEqual(stored["token_hash"], server._token_hash(token))
        self.assertNotEqual(stored["token_hash"], token)
        self.assertEqual(server.get_session_user(token)["username"], "alice")
        server.destroy_session(token)
        self.assertIsNone(server.get_session_user(token))

    def test_duplicate_accounts_and_bad_input_are_rejected(self):
        self._user()
        with self.assertRaises(ValueError):
            server.create_user("alice", "Other", "other@example.com", "another long password")
        with self.assertRaises(ValueError):
            server.create_user("bob", "Bob", "alice@example.com", "another long password")
        with self.assertRaises(ValueError):
            server.create_user("no spaces", "Nobody", None, "another long password")
        with self.assertRaises(ValueError):
            server.create_user("shorty", "Shorty", None, "short")

    def test_login_and_rate_limit(self):
        self._user()
        self.assertEqual(server.authenticate_user("ALICE", "correct horse battery", "10.0.0.1")["username"], "alice")
        with self.assertRaises(ValueError):
            server.authenticate_user("alice", "wrong", "10.0.0.1")
        for _ in range(server.LOGIN_MAX_FAILURES):
            server.record_login_failure("10.9.9.9", "alice")
        with self.assertRaises(ValueError) as caught:
            server.check_login_allowed("10.9.9.9", "alice")
        self.assertIn("too many attempts", str(caught.exception))

    def test_user_state_and_chat_files_are_isolated(self):
        alice = self._user("alice", "alice@example.com")
        bob = self._user("bob", "bob@example.com")
        alice_state = {
            "userId": bob["id"],  # a forged client id must not redirect the write
            "threadId": "default",
            "agent": {"name": "Alicia", "level": 4, "xp": 40, "cashBalance": 12, "walletBalance": 3, "status": "AWAKE"},
            "room": {"items": [{"id": "starter-chair"}, {"id": "starter-lamp"}, {"id": "rug"}]},
            "messages": [{"id": "a1", "role": "user", "text": "alice only", "createdAt": "2026-01-01T00:00:01Z"}],
            "billing": {"totalTokens": 9},
            "memories": [{"id": "m1", "topic": "tea", "content": "likes tea", "importance": 2}],
            "phoneWorkspace": {"akeaPurchases": [{"itemId": "rug-1", "name": "Rug", "at": "2026-01-01"}]},
        }
        server.write_user_state(alice["id"], alice_state)

        alice_profile = server.get_profile(alice["id"])
        bob_profile = server.get_profile(bob["id"])
        self.assertEqual((alice_profile["level"], alice_profile["xp"], alice_profile["acash_balance"]), (4, 40, 12))
        self.assertEqual(alice_profile["provider_tokens_used"], 9)
        self.assertEqual((bob_profile["level"], bob_profile["xp"], bob_profile["acash_balance"]), (0, 0, 0))
        self.assertEqual(bob_profile["heartbeat_state"], "DEEP_SLEEP")

        self.assertEqual(server.read_user_state(alice["id"])["agent"]["name"], "Alicia")
        self.assertIsNone(server.read_user_state(bob["id"]))
        self.assertNotEqual(server.user_state_file(alice["id"]), server.user_state_file(bob["id"]))

        server.save_user_chat_messages(alice["id"], "HOME_CHAT", "default", [
            {"id": "c1", "role": "user", "text": "hello from alice", "createdAt": "2026-01-01T00:00:01Z"},
        ])
        self.assertEqual([m["text"] for m in server.list_user_chat_messages(alice["id"])["messages"]],
                         ["alice only", "hello from alice"])
        self.assertEqual(server.list_user_chat_messages(bob["id"])["messages"], [])
        self.assertEqual(server.get_chat_record(alice["id"], "HOME_CHAT")["message_count"], 2)
        self.assertEqual(server.get_chat_record(bob["id"], "HOME_CHAT")["message_count"], 0)

        server.save_user_chat_messages(alice["id"], "PHONE_MESSAGES", "thread-2", [
            {"id": "p1", "role": "agent", "text": "phone only", "createdAt": "2026-01-01T00:00:02Z"},
        ])
        self.assertEqual(len(server.list_user_chat_messages(alice["id"], "HOME_CHAT")["messages"]), 2)
        self.assertEqual(len(server.list_user_chat_messages(alice["id"], "PHONE_MESSAGES", "thread-2")["messages"]), 1)

    def test_profile_svg_mirrors_to_the_profile_db_and_recovers(self):
        alice = self._user("alice", "alice@example.com")
        svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">\n  <circle cx="128" cy="128" r="120"/>\n</svg>'
        server.write_user_state(alice["id"], {
            "threadId": "default",
            "agent": {"name": "ALander", "status": "AWAKE", "profileSvg": svg},
            "room": {"items": []},
            "messages": [],
        })
        self.assertEqual(server.get_profile(alice["id"])["profile_svg"], svg)
        # The state file is the primary store; the profile DB restores the
        # avatar when the state file is missing.
        server.user_state_file(alice["id"]).unlink()
        restored = server.read_user_state(alice["id"])["agent"]
        self.assertEqual(restored["profileSvg"], svg)
        self.assertTrue(restored["profileSvgDataUri"].startswith("data:image/svg+xml;utf8,"))
        self.assertIn("circle", restored["profileSvgDataUri"])

    def test_state_save_mirrors_journal_memories_and_phone_files(self):
        user = self._user()
        server.write_user_state(user["id"], {
            "threadId": "default",
            "agent": {"name": "ALander", "status": "ASLEEP"},
            "aLog": [{"summary": "First heartbeat", "at": "2026-01-01T00:00:01Z"}],
            "memories": [{"id": "mem-1", "topic": "tea", "content": "prefers jasmine tea", "createdAt": "2026-01-01T00:00:02Z"}],
            "phoneWorkspace": {"messagesThreads": [{
                "id": "thread-1",
                "messages": [{"id": "pm-1", "sender": "AGENT", "text": "hello from the phone", "timestamp": "2026-01-01T00:00:03Z"}],
            }]},
        })
        journal = server.list_user_chat_messages(user["id"], "ALOG_JOURNAL")["messages"]
        memories = server.list_user_chat_messages(user["id"], "MEMORIES")["messages"]
        phone = server.list_user_chat_messages(user["id"], "PHONE_MESSAGES", "thread-1")["messages"]
        self.assertEqual([entry["text"] for entry in journal], ["First heartbeat"])
        self.assertEqual([entry["text"] for entry in memories], ["prefers jasmine tea"])
        self.assertEqual([entry["text"] for entry in phone], ["hello from the phone"])
        for channel, expected in (("ALOG_JOURNAL", 1), ("MEMORIES", 1), ("PHONE_MESSAGES", 1)):
            record = server.get_chat_record(user["id"], channel)
            self.assertEqual(record["message_count"], expected)
            self.assertTrue(Path(record["file_path"]).is_file())

    def test_onboarding_saves_name_balances_traits_and_provider(self):
        user = self._user()
        snapshot = server.complete_onboarding(user["id"], {
            "agentName": "Mochi",
            "tokenBalance": 500,
            "acashBalance": 120,
            "traits": ["curious", "warm", "creative", "dreamy", "not-a-trait"],
            "provider": {
                "provider": "ollama",
                "baseUrl": "http://localhost:11434/v1",
                "model": "llama3.2",
            },
        })
        profile = snapshot["profile"]
        self.assertTrue(profile["onboardingCompleted"])
        self.assertEqual(profile["agentName"], "Mochi")
        self.assertEqual(profile["tokenBalance"], 500)
        self.assertEqual(profile["acashBalance"], 120)
        self.assertEqual(profile["traits"], ["curious", "warm", "creative", "dreamy"])
        self.assertTrue(snapshot["providerConfigured"])

        state = server.read_user_state(user["id"])
        self.assertEqual(state["agent"]["name"], "Mochi")
        self.assertEqual(state["agent"]["walletBalance"], 500)
        self.assertEqual(state["agent"]["cashBalance"], 120)
        self.assertEqual(state["agent"]["traits"], ["curious", "warm", "creative", "dreamy"])
        self.assertTrue(state["savedAt"] > 0)
        self.assertEqual(server.read_user_provider_config(user["id"])["provider"], "ollama")

        with self.assertRaises(ValueError):
            server.complete_onboarding(user["id"], {
                "agentName": "Mochi", "traits": ["curious", "warm", "calm", "tidy", "honest"],
            })
        with self.assertRaises(ValueError):
            server.complete_onboarding(user["id"], {"agentName": ""})

    def test_provider_keys_survive_switching_and_disconnect(self):
        user = self._user()
        gemini = server.resolve_provider_config({"provider": "gemini", "apiKey": "gem-key"})
        server.write_user_provider_config(user["id"], gemini)
        openrouter = server.resolve_provider_config(
            {"provider": "openrouter", "apiKey": "or-key"},
            server.read_user_provider_config(user["id"]),
        )
        server.write_user_provider_config(user["id"], openrouter)
        saved = server.read_user_provider_config(user["id"])
        self.assertEqual(saved["apiKey"], "or-key")
        self.assertEqual(saved["apiKeys"]["gemini"], "gem-key")

        server.clear_user_provider_config(user["id"])
        disconnected = server.read_user_provider_config(user["id"])
        self.assertFalse(server.account_snapshot(user["id"])["providerConfigured"])
        self.assertNotIn("baseUrl", disconnected)
        self.assertEqual(disconnected["apiKeys"]["gemini"], "gem-key")
        self.assertEqual(disconnected["apiKeys"]["openrouter"], "or-key")

        reconnected = server.resolve_provider_config({"provider": "gemini"}, disconnected)
        server.write_user_provider_config(user["id"], reconnected)
        self.assertEqual(server.read_user_provider_config(user["id"])["apiKey"], "gem-key")
        self.assertTrue(server.account_snapshot(user["id"])["providerConfigured"])

    def test_delete_account_removes_rows_files_and_sessions(self):
        alice = self._user("alice", "alice@example.com")
        bob = self._user("bob", "bob@example.com")
        token = server.create_session(alice["id"])
        server.save_user_chat_messages(alice["id"], "HOME_CHAT", "default", [
            {"id": "a1", "role": "user", "text": "alice data", "createdAt": "2026-01-01T00:00:01Z"},
        ])
        server.write_user_state(alice["id"], {"agent": {"name": "Alice's ALander"}, "messages": []})
        alice_dir = server.user_dir(alice["id"])
        self.assertTrue(alice_dir.is_dir())
        result = server.delete_user_account(alice["id"])
        self.assertTrue(result["deleted"])
        self.assertIsNone(server.get_user_by_id(alice["id"]))
        self.assertIsNone(server.get_session_user(token))
        self.assertFalse(alice_dir.exists())
        conn = server._auth_connection()
        try:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM users WHERE id = ?", (alice["id"],)).fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM agent_profiles WHERE user_id = ?", (alice["id"],)).fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM chat_records WHERE user_id = ?", (alice["id"],)).fetchone()[0], 0)
        finally:
            conn.close()
        self.assertIsNotNone(server.get_user_by_id(bob["id"]))
        self.assertTrue(server.user_dir(bob["id"]).is_dir())

    def test_reset_restores_zero_state_for_one_user_only(self):
        alice = self._user("alice", "alice@example.com")
        bob = self._user("bob", "bob@example.com")
        server.write_user_state(alice["id"], {
            "agent": {"name": "Alicia", "level": 7, "xp": 99, "cashBalance": 40, "walletBalance": 12, "status": "AWAKE"},
            "room": {"items": [{"id": "extra"}]},
            "messages": [{"id": "m1", "role": "user", "text": "keep?", "createdAt": "2026-01-01T00:00:01Z"}],
        })
        server.save_user_chat_messages(bob["id"], "HOME_CHAT", "default", [
            {"id": "b1", "role": "user", "text": "bob keeps this", "createdAt": "2026-01-01T00:00:01Z"},
        ])
        server.save_inventory_item(bob["id"], "keepsake", "Keepsake")

        result = server.reset_user_account(alice["id"])
        profile = server.get_profile(alice["id"])
        self.assertEqual((profile["level"], profile["xp"], profile["acash_balance"]), (0, 0, 0))
        self.assertEqual(profile["heartbeat_state"], "DEEP_SLEEP")
        self.assertEqual([item["id"] for item in profile["room"]["items"]], ["starter-chair", "starter-lamp"])
        self.assertEqual(server.list_user_chat_messages(alice["id"])["messages"], [])
        self.assertEqual(server.get_chat_record(alice["id"], "HOME_CHAT")["message_count"], 0)
        self.assertIsNone(server.read_user_state(alice["id"]))
        self.assertEqual(len(result["room"]["items"]), 2)

        self.assertEqual([m["text"] for m in server.list_user_chat_messages(bob["id"])["messages"]], ["bob keeps this"])
        self.assertEqual(server.account_snapshot(bob["id"])["inventory"][0]["item_id"], "keepsake")

    def test_reset_deletes_residents_this_account_created_only(self):
        alice = self._user("alice", "alice@example.com")
        bob = self._user("bob", "bob@example.com")
        mine, _ = resident_service.create(server.world_root(), {"name": "Sage"}, owner_id=alice["id"])
        theirs, _ = resident_service.create(server.world_root(), {"name": "Moss"}, owner_id=bob["id"])
        shared, _ = resident_service.create(server.world_root(), {"name": "Wren"})
        server.ensure_resident_account(mine, "Sage")
        server.write_user_state(alice["id"], {
            "phoneWorkspace": {"messagesThreads": [
                {"id": mine, "contactName": "Sage", "messages": []},
                {"id": theirs, "contactName": "Moss", "messages": []},
            ]},
        })
        server.write_user_state(bob["id"], {
            "phoneWorkspace": {"messagesThreads": [
                {"id": mine, "contactName": "Sage", "messages": []},
                {"id": theirs, "contactName": "Moss", "messages": []},
            ]},
        })

        server.reset_user_account(alice["id"])

        self.assertFalse(resident_service.exists(server.world_root(), mine))
        self.assertTrue(resident_service.exists(server.world_root(), theirs))
        self.assertTrue(resident_service.exists(server.world_root(), shared))
        bob_state = server.read_user_state(bob["id"]) or {}
        bob_threads = (bob_state.get("phoneWorkspace") or {}).get("messagesThreads") or []
        bob_ids = [thread.get("id") for thread in bob_threads]
        self.assertNotIn(mine, bob_ids)
        self.assertIn(theirs, bob_ids)
        conn = server._auth_connection()
        try:
            row = conn.execute(
                "SELECT id FROM users WHERE id = ?", (server.resident_account_id(mine),)
            ).fetchone()
        finally:
            conn.close()
        self.assertIsNone(row)

    def test_delete_account_deletes_residents_this_account_created_only(self):
        alice = self._user("alice", "alice@example.com")
        bob = self._user("bob", "bob@example.com")
        mine, _ = resident_service.create(server.world_root(), {"name": "Sage"}, owner_id=alice["id"])
        theirs, _ = resident_service.create(server.world_root(), {"name": "Moss"}, owner_id=bob["id"])
        shared, _ = resident_service.create(server.world_root(), {"name": "Wren"})

        result = server.delete_user_account(alice["id"])

        self.assertTrue(result["deleted"])
        self.assertFalse(resident_service.exists(server.world_root(), mine))
        self.assertTrue(resident_service.exists(server.world_root(), theirs))
        self.assertTrue(resident_service.exists(server.world_root(), shared))

    def test_paths_and_cookie_headers(self):
        for bad in ("../escape", "..", "", "a/b", "x" * 200):
            with self.assertRaises(ValueError):
                server.user_dir(bad)
        cookie = server.cookie_headers("token-value", 3600)
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Lax", cookie)
        self.assertIn("Path=/", cookie)
        self.assertNotIn("Secure", cookie)
        self.assertIn("Secure", server.cookie_headers("token-value", 3600, secure=True))
        self.assertEqual(server.parse_cookies("a=1; aland_session=abc")["aland_session"], "abc")


class AuthHTTPTests(unittest.TestCase):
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

    def test_api_requires_session_and_cookie_round_trip(self):
        status, payload, _ = self.request("/api/state")
        self.assertEqual(status, 401)
        self.assertIn("authentication required", payload["error"])

        status, payload, _ = self.request("/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertIn("startedAt", payload)
        self.assertIn("uptimeMs", payload)
        self.assertGreaterEqual(payload["uptimeMs"], 0)

        status, payload, headers = self.request("/api/auth/signup", "POST", {
            "displayName": "Alice", "username": "alice", "email": "alice@example.com",
            "password": "correct horse battery",
        })
        self.assertEqual(status, 201, payload)
        alice_id = payload["user"]["id"]
        self.assertEqual(payload["user"]["username"], "alice")
        set_cookie = headers.get("Set-Cookie", "")
        self.assertIn("aland_session=", set_cookie)
        self.assertIn("HttpOnly", set_cookie)
        self.assertIn("SameSite=Lax", set_cookie)

        status, payload, _ = self.request("/api/auth/me")
        self.assertEqual(status, 200)
        self.assertEqual(payload["user"]["username"], "alice")
        self.assertEqual(payload["user"]["profile"]["level"], 0)
        self.assertEqual(len(payload["user"]["profile"]["room"]["items"]), 2)

        status, payload, _ = self.request("/api/state")
        self.assertEqual(status, 200)
        self.assertIsNone(payload["state"])

        status, payload, _ = self.request("/api/state", "PUT", {
            "userId": "someone-else", "threadId": "default",
            "agent": {"name": "ALander", "level": 0}, "room": {"items": []},
        })
        self.assertEqual(status, 200)
        self.assertTrue(server.user_state_file(alice_id).is_file())
        self.assertEqual(server.read_user_state(alice_id)["userId"], alice_id)
        status, payload, _ = self.request("/api/state")
        self.assertEqual(payload["state"]["userId"], alice_id)

        status, payload, _ = self.request("/api/auth/logout", "POST", {})
        self.assertEqual(status, 200)
        status, _, _ = self.request("/api/state")
        self.assertEqual(status, 401)

    def test_delete_account_endpoint_logs_out_and_wipes_data(self):
        status, payload, _ = self.request("/api/auth/signup", "POST", {
            "displayName": "Alice", "username": "alice", "password": "correct horse battery",
        })
        self.assertEqual(status, 201)
        user_id = payload["user"]["id"]
        directory = server.user_dir(user_id)
        status, payload, headers = self.request("/api/account", "DELETE")
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["deleted"])
        self.assertIn("Max-Age=0", headers.get("Set-Cookie", ""))
        self.assertFalse(directory.exists())
        status, _, _ = self.request("/api/auth/me")
        self.assertEqual(status, 401)
        status, _, _ = self.request("/api/auth/login", "POST", {
            "identifier": "alice", "password": "correct horse battery",
        })
        self.assertEqual(status, 401)

    def test_account_endpoints_with_residents_do_not_deadlock(self):
        status, payload, _ = self.request("/api/auth/signup", "POST", {
            "displayName": "Alice", "username": "alice", "password": "correct horse battery",
        })
        self.assertEqual(status, 201)
        user_id = payload["user"]["id"]
        resident_id, _ = resident_service.create(server.world_root(), {"name": "Sage"}, owner_id=user_id)

        status, payload, _ = self.request("/api/account/reset", "POST", {})
        self.assertEqual(status, 200, payload)
        status, payload, _ = self.request("/api/account", "DELETE")
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["deleted"])
        self.assertFalse(resident_service.exists(server.world_root(), resident_id))

    def test_onboarding_endpoint_completes_once(self):
        status, payload, _ = self.request("/api/auth/signup", "POST", {
            "displayName": "Alice", "username": "alice", "password": "correct horse battery",
        })
        self.assertEqual(status, 201)
        self.assertFalse(payload["user"]["profile"]["onboardingCompleted"])
        status, payload, _ = self.request("/api/onboarding", "POST", {
            "agentName": "Mochi", "tokenBalance": 25, "acashBalance": 10,
            "traits": ["warm", "curious"],
        })
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["user"]["profile"]["onboardingCompleted"])
        self.assertEqual(payload["user"]["profile"]["agentName"], "Mochi")
        status, payload, _ = self.request("/api/auth/me")
        self.assertTrue(payload["user"]["profile"]["onboardingCompleted"])
        self.assertEqual(payload["user"]["profile"]["traits"], ["warm", "curious"])

    def test_login_and_reset_endpoints(self):
        self.request("/api/auth/signup", "POST", {
            "displayName": "Alice", "username": "alice", "password": "correct horse battery",
        })
        self.request("/api/auth/logout", "POST", {})
        status, _, _ = self.request("/api/auth/login", "POST", {
            "identifier": "alice", "password": "wrong",
        })
        self.assertEqual(status, 401)
        status, payload, _ = self.request("/api/auth/login", "POST", {
            "identifier": "alice", "password": "correct horse battery",
        })
        self.assertEqual(status, 200)

        user = payload["user"]
        server.save_user_chat_messages(user["id"], "HOME_CHAT", "default", [
            {"id": "m1", "role": "user", "text": "this should go", "createdAt": "2026-01-01T00:00:01Z"},
        ])
        status, payload, _ = self.request("/api/account/reset", "POST", {})
        self.assertEqual(status, 200, payload)
        self.assertEqual(server.list_user_chat_messages(user["id"])["messages"], [])

    def test_cross_origin_auth_requests_are_accepted(self):
        origin = "http://127.0.0.1:3000"
        status, payload, headers = self.request(
            "/api/auth/signup", "POST", {
                "displayName": "Alice", "username": "alice", "password": "correct horse battery",
            }, headers={"Origin": origin},
        )
        self.assertEqual(status, 201, payload)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), origin)
        self.assertEqual(headers.get("Access-Control-Allow-Credentials"), "true")
        self.assertIn("SameSite=Lax", headers.get("Set-Cookie", ""))

        status, payload, headers = self.request("/api/health", headers={"Origin": origin})
        self.assertEqual(status, 200, payload)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), origin)

        status, payload, headers = self.request(
            "/api/state", "PUT",
            {"userId": "someone-else", "threadId": "default",
             "agent": {"name": "ALander"}, "room": {"items": []}},
            headers={"Origin": origin},
        )
        self.assertEqual(status, 200, payload)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), origin)

        status, _, headers = self.request(
            "/api/auth/login", "OPTIONS", headers={
                "Origin": origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        self.assertEqual(status, 204)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), origin)
        self.assertEqual(headers.get("Access-Control-Allow-Credentials"), "true")
        self.assertIn("POST", headers.get("Access-Control-Allow-Methods", ""))
        self.assertEqual(headers.get("Access-Control-Allow-Headers"), "content-type")

        # A different host name is cross-site: the browser only stores the
        # session cookie when it is issued with SameSite=None and Secure.
        status, payload, headers = self.request(
            "/api/auth/login", "POST",
            {"identifier": "alice", "password": "correct horse battery"},
            headers={"Origin": "http://localhost:3000"},
        )
        self.assertEqual(status, 200, payload)
        set_cookie = headers.get("Set-Cookie", "")
        self.assertIn("SameSite=None", set_cookie)
        self.assertIn("Secure", set_cookie)


if __name__ == "__main__":
    unittest.main()

