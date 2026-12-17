"""Full aBackups zip export/import: raw user files, apps, code, residents, chats, database.

Run: python3 tests/test_backup.py
"""
import io
import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
from http.cookiejar import CookieJar
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import bounty_service
import peer_agent
import resident_service
import server
import web_tools_service
import webapps_service


class BackupApiTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server._login_attempts.clear()
        server.init_db()
        webapps_service.configure(server.DATA)
        web_tools_service.configure(server.DATA)
        self.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:%d" % self.port
        self.jar = CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        status, payload, _ = self.request("/api/auth/signup", "POST", {
            "displayName": "Keeper",
            "username": "keeper",
            "email": "keeper@example.com",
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

    def request_bytes(self, path, method="GET", data=None, content_type="application/zip"):
        headers = {"content-type": content_type} if data is not None else {}
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with self.opener.open(request, timeout=20) as response:
                return response.status, response.read(), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, error.read(), dict(error.headers)

    def export_zip(self):
        status, blob, headers = self.request_bytes("/api/backup")
        self.assertEqual(status, 200, blob[:200])
        self.assertEqual(headers.get("Content-Type"), "application/zip")
        self.assertIn("attachment;", headers.get("Content-Disposition", ""))
        self.assertEqual(blob[:2], b"PK")
        return blob

    def read_zip(self, blob):
        entries = {}
        with zipfile.ZipFile(io.BytesIO(blob)) as zf:
            for name in zf.namelist():
                entries[name] = zf.read(name)
        return entries

    def zip_json(self, entries, name):
        self.assertIn(name, entries, "zip is missing %s" % name)
        return json.loads(entries[name].decode("utf-8"))

    def import_zip(self, blob):
        status, raw, _ = self.request_bytes("/api/backup", "POST", blob, "application/zip")
        self.assertEqual(status, 200, raw[:300])
        return json.loads(raw.decode("utf-8"))

    def import_json(self, payload):
        status, body, _ = self.request("/api/backup", "POST", payload)
        self.assertEqual(status, 200, body)
        return body

    def seed_state(self):
        state = {
            "userId": self.user_id,
            "threadId": "default",
            "agent": {
                "name": "Theo",
                "status": "AWAKE",
                "level": 3,
                "xp": 12,
                "traits": ["curious"],
                "walletBalance": 40,
                "cashBalance": 12,
                "systemPrompt": "You are Theo, a tidy companion.",
                "goals": [
                    {
                        "id": "goal-1",
                        "title": "Keep the room tidy",
                        "status": "active",
                        "kind": "ongoing",
                        "steps": [{"id": "s1", "title": "Clear the desk", "done": True}],
                    }
                ],
            },
            "messages": [{"id": "m1", "role": "user", "text": "hello", "createdAt": "2024-01-01T00:00:00.000Z"}],
            "memories": [
                {
                    "id": "mem-1",
                    "topic": "taste",
                    "content": "Prefers warm light",
                    "importance": 3,
                    "tags": ["preference"],
                    "createdAt": "2024-01-02T00:00:00.000Z",
                }
            ],
            "aLog": [],
            "agentNotes": [
                {"id": "n1", "kind": "note", "text": "Wrote a haiku", "at": "2024-01-03T00:00:00.000Z"}
            ],
            "phoneWorkspace": {
                "notes": [
                    {"title": "Buy tea", "body": "Oolong", "at": "2024-01-04T00:00:00.000Z"}
                ],
                "contacts": [],
                "messagesThreads": [],
                "calendarEvents": [],
                "installedApps": [],
                "liveState": "Reading",
                "wallpaper": {"kind": "preset", "preset": "dusk", "at": None},
            },
            "preferences": {"theme": "light", "widgetVisible": False, "ambientSound": True},
            "room": {"items": []},
        }
        status, payload, _ = self.request("/api/state", "PUT", state)
        self.assertEqual(status, 200, payload)

    def seed_code_and_webapp(self):
        status, payload, _ = self.request("/api/code/file", "PUT", {
            "path": "projects/notes.md",
            "content": "# Generated notes\nKeep these.\n",
        })
        self.assertEqual(status, 200, payload)
        status, payload, _ = self.request("/api/webapps/scaffold", "POST", {
            "slug": "habit-tracker",
            "title": "Habit Tracker",
            "description": "Generated app",
            "template": "vanilla",
        })
        self.assertEqual(status, 201, payload)
        status, payload, _ = self.request("/api/webapps/files", "POST", {
            "slug": "habit-tracker",
            "files": [
                {"path": "index.html", "content": "<!doctype html><title>Habits</title>"},
                {"path": "app.js", "content": "console.log('habits');\n"},
            ],
        })
        self.assertEqual(status, 200, payload)

    def seed_resident(self):
        status, payload, _ = self.request("/api/residents", "POST", {
            "name": "Sage",
            "systemPrompt": "You are Sage, a quiet gardener.",
            "intervalSec": 3600,
            "enabled": False,
        })
        self.assertEqual(status, 201, payload)
        resident = payload["resident"]
        self.assertTrue(resident["id"].startswith("resident-"))
        self.assertEqual(resident["systemPrompt"], "You are Sage, a quiet gardener.")
        return resident["id"]

    def test_export_includes_notes_goals_memories_apps_code_residents(self):
        self.seed_state()
        self.seed_code_and_webapp()
        resident_id = self.seed_resident()

        blob = self.export_zip()
        entries = self.read_zip(blob)
        manifest = self.zip_json(entries, "manifest.json")
        self.assertEqual(manifest["kind"], "aland-backup")
        self.assertEqual(manifest["format"], "zip")
        self.assertGreaterEqual(manifest["version"], 4)

        # Raw user files travel as-is (not re-encoded JSON fields).
        state = self.zip_json(entries, "user/state.json")
        self.assertEqual(state["phoneWorkspace"]["notes"][0]["title"], "Buy tea")
        self.assertEqual(state["agent"]["goals"][0]["title"], "Keep the room tidy")
        self.assertEqual(state["agentNotes"][0]["text"], "Wrote a haiku")
        self.assertEqual(state["memories"][0]["content"], "Prefers warm light")
        self.assertEqual(state["agent"]["systemPrompt"], "You are Theo, a tidy companion.")
        self.assertEqual(state["agent"]["xp"], 12)
        self.assertEqual(state["agent"]["level"], 3)
        self.assertEqual(state["phoneWorkspace"]["wallpaper"]["preset"], "dusk")

        # Memory / chat channel files are real files in the archive.
        self.assertIn("user/preferences.md", entries)
        self.assertIn("user/memories.jsonl", entries)
        self.assertIn("user/home_chat.jsonl", entries)

        # Generated code and apps are copied as files.
        self.assertIn("user/coding/projects/notes.md", entries)
        self.assertIn("user/sites/habit-tracker/index.html", entries)
        self.assertIn("user/sites/habit-tracker/app.js", entries)

        # Residents ship as world files.
        self.assertTrue(any(name.startswith("world/") and name.endswith("peer_agent.json")
                            for name in entries), entries.keys())

        counts = manifest["counts"]
        self.assertGreaterEqual(counts["notes"], 1)
        self.assertGreaterEqual(counts["agentNotes"], 1)
        self.assertGreaterEqual(counts["goals"], 1)
        self.assertGreaterEqual(counts["memories"], 1)
        self.assertGreaterEqual(counts["codeFiles"], 1)
        self.assertGreaterEqual(counts["residents"], 1)

        # The seeded resident is present in the world tree.
        self.assertTrue(
            any(resident_id in name for name in entries),
            "resident %s missing from zip: %s" % (resident_id, sorted(entries)),
        )

    def test_import_restores_apps_code_residents_and_memory_files(self):
        self.seed_state()
        self.seed_code_and_webapp()
        resident_id = self.seed_resident()
        blob = self.export_zip()

        # Wipe the generated pieces so restore has something to do.
        webapps_service.reset_user_webapps(self.user_id)
        server.reset_user_code_workspace(self.user_id)
        self.assertTrue(server.delete_resident_fully(resident_id))
        server._write_text_atomic(server.user_preferences_file(self.user_id), "# cleared\n")
        server._write_text_atomic(
            server.user_chat_file(self.user_id, "MEMORIES"), ""
        )

        payload = self.import_zip(blob)
        restored = payload["restored"]
        self.assertTrue(restored["state"])
        self.assertGreaterEqual(restored["notes"], 1)
        self.assertGreaterEqual(restored["agentNotes"], 1)
        self.assertGreaterEqual(restored["goals"], 1)
        self.assertGreaterEqual(restored["memories"], 1)
        self.assertTrue(restored["systemPrompt"])
        self.assertGreaterEqual(restored["code"], 1)
        self.assertGreaterEqual(restored["webapps"], 1)
        self.assertGreaterEqual(restored["residents"], 1)
        self.assertGreaterEqual(restored["userFiles"], 1)

        # Memory files came back.
        preferences = server.user_preferences_file(self.user_id).read_text(encoding="utf-8")
        self.assertNotIn("# cleared", preferences)

        # Code and web app files are readable again.
        code = server.read_user_code_file(self.user_id, "projects/notes.md")
        self.assertIn("Keep these", code["file"]["content"])
        webapps_service.configure(server.DATA)
        site = webapps_service.get_site(self.user_id, "habit-tracker")
        self.assertEqual(site["slug"], "habit-tracker")
        app_js = webapps_service.read_file(self.user_id, "habit-tracker", "app.js")
        self.assertIn("habits", app_js["file"]["content"])

        # Resident is restored with its system prompt and settings.
        self.assertTrue(resident_service.exists(server.world_root(), resident_id))
        profile = resident_service.load(server.world_root(), resident_id)
        self.assertEqual(profile["systemPrompt"], "You are Sage, a quiet gardener.")
        self.assertFalse(profile["config"]["enabled"])

    def test_import_accepts_legacy_top_level_shape(self):
        legacy = {
            "version": 1,
            "exportedAt": "2024-01-01T00:00:00.000Z",
            "agent": {
                "name": "Theo",
                "systemPrompt": "Legacy prompt",
                "traits": ["calm"],
            },
            "notes": [{"title": "Old note", "body": "from v1", "at": "2024-01-01T00:00:00.000Z"}],
            "goals": [{"id": "g1", "title": "Legacy goal", "status": "active", "steps": []}],
            "memories": [{"topic": "t", "content": "Legacy memory", "importance": 2, "createdAt": "2024-01-01T00:00:00.000Z"}],
            "settings": {"theme": "dark", "widgetVisible": True, "ambientSound": False},
        }
        payload = self.import_json(legacy)
        self.assertTrue(payload["restored"]["state"])
        self.assertGreaterEqual(payload["restored"]["notes"], 1)
        self.assertGreaterEqual(payload["restored"]["goals"], 1)
        self.assertGreaterEqual(payload["restored"]["memories"], 1)

        entries = self.read_zip(self.export_zip())
        state = self.zip_json(entries, "user/state.json")
        self.assertEqual(state["agent"]["systemPrompt"], "Legacy prompt")
        self.assertEqual(state["phoneWorkspace"]["notes"][0]["title"], "Old note")
        self.assertEqual(state["agent"]["goals"][0]["title"], "Legacy goal")
        self.assertEqual(state["memories"][0]["content"], "Legacy memory")

    def test_export_requires_session(self):
        opener = urllib.request.build_opener()
        request = urllib.request.Request(self.base + "/api/backup")
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            opener.open(request, timeout=10)
        self.assertEqual(ctx.exception.code, 401)

    def test_export_can_still_return_legacy_json(self):
        self.seed_state()
        status, payload, headers = self.request("/api/backup?format=json")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["kind"], "aland-backup")
        self.assertIn("application/json", headers.get("Content-Type", ""))
        self.assertEqual(payload["notes"][0]["title"], "Buy tea")

    def _seed_full_account(self):
        """Achievements, talents, chats, bounties, provider keys, and workspace files."""
        state = {
            "userId": self.user_id,
            "threadId": "default",
            "agent": {
                "name": "Theo",
                "status": "AWAKE",
                "level": 5,
                "xp": 40,
                "traits": ["curious"],
                "walletBalance": 80,
                "cashBalance": 25,
                "systemPrompt": "You are Theo, a tidy companion.",
                "talents": ["careful-research"],
                "goals": [{"id": "goal-1", "title": "Keep the room tidy", "status": "active", "steps": []}],
            },
            "messages": [
                {"id": "m1", "role": "user", "text": "hello", "createdAt": "2024-01-01T00:00:00.000Z"},
                {"id": "m2", "role": "agent", "text": "hi there", "createdAt": "2024-01-01T00:01:00.000Z"},
            ],
            "memories": [
                {
                    "id": "mem-1",
                    "topic": "taste",
                    "content": "Prefers warm light",
                    "importance": 3,
                    "tags": ["preference"],
                    "createdAt": "2024-01-02T00:00:00.000Z",
                }
            ],
            "aLog": [{"id": "a1", "summary": "Tidied the desk", "at": "2024-01-03T00:00:00.000Z", "icon": "spark"}],
            "agentNotes": [{"id": "n1", "kind": "note", "text": "Wrote a haiku", "at": "2024-01-03T00:00:00.000Z"}],
            "achievements": {
                "unlocked": [{"id": "first-words", "at": "2024-01-01T00:02:00.000Z"}],
                "stats": {"messagesSent": 2},
            },
            "room": {"items": [{"id": "lamp", "kind": "lamp"}], "lampOn": True},
            "billing": {"totalTokens": 1200, "totalSpent": 2, "calls": 4, "accounting": "provider"},
            "codeChat": [{"id": "c1", "role": "user", "text": "fix the parser", "at": "2024-01-04T00:00:00.000Z"}],
            "customTools": [{"id": "t1", "name": "summarize"}],
            "inbox": [{"id": "i1", "text": "ping"}],
            "visitMessages": [{"id": "v1", "text": "stopped by"}],
            "traceLog": [{"id": "tr1", "kind": "tool", "title": "search", "detail": "q", "at": "2024-01-04T00:00:00.000Z"}],
            "phoneWorkspace": {
                "notes": [{"title": "Buy tea", "body": "Oolong", "at": "2024-01-04T00:00:00.000Z"}],
                "contacts": [{"id": "c1", "name": "Sam"}],
                "messagesThreads": [],
                "calendarEvents": [],
                "installedApps": ["abounty"],
                "liveState": "Reading",
                "wallpaper": {"kind": "preset", "preset": "dusk", "at": None},
            },
            "preferences": {"theme": "light", "widgetVisible": False, "ambientSound": True},
        }
        status, payload, _ = self.request("/api/state", "PUT", state)
        self.assertEqual(status, 200, payload)

        # Chat channel files (the durable chat history).
        server.save_user_chat_messages(self.user_id, "HOME_CHAT", "default", [
            {"id": "chat-1", "role": "user", "text": "hello", "createdAt": "2024-01-01T00:00:00.000Z"},
            {"id": "chat-2", "role": "agent", "text": "hi there", "createdAt": "2024-01-01T00:01:00.000Z"},
        ])

        # Talents: unlock a book and write a custom one.
        conn = server._auth_connection()
        try:
            with conn:
                conn.execute(
                    "INSERT OR REPLACE INTO user_talents (user_id, slug, unlocked_at) VALUES (?, ?, ?)",
                    (self.user_id, "careful-research", "2024-01-05T00:00:00.000Z"),
                )
        finally:
            conn.close()
        talent_dir = server.user_talent_dir(self.user_id) / "custom-skill"
        talent_dir.mkdir(parents=True, exist_ok=True)
        (talent_dir / "SKILL.md").write_text(
            "---\nslug: custom-skill\nname: Custom Skill\ndescription: A personal book\n"
            "category: General\ncost_al: 0\n---\n\nDo the thing.\n",
            encoding="utf-8",
        )

        # Bounties (seed catalog + this account's claim state) + browser + workspace files.
        store = bounty_service.load_store(server.user_dir(self.user_id))
        store["bounties"][0]["status"] = "CLAIMED"
        store["bounties"][0]["claimedBy"] = "companion"
        store["bounties"][0]["claimedAt"] = "2024-01-05T12:00:00.000Z"
        store["credits"]["companion"] = {"tokens": 3, "cash": 4}
        bounty_service.save_store(server.user_dir(self.user_id), store)
        server.write_json(server.user_dir(self.user_id) / "browser_state.json", {"url": "https://example.com"})
        images = server.user_dir(self.user_id) / "workspace" / "images"
        images.mkdir(parents=True, exist_ok=True)
        (images / "album.png").write_bytes(b"\x89PNG-fake")

        # Provider config with an API key that must never leave the server.
        server.write_user_provider_config(self.user_id, {
            "provider": "custom",
            "protocol": "openai",
            "kind": "openai",
            "baseUrl": "https://api.example.com/v1",
            "model": "test-model",
            "apiKey": "fake-key-for-tests-only",
            "requiresKey": True,
            "apiKeys": {"custom:https://api.example.com/v1": "fake-key-for-tests-only"},
        })

        # A wallet ledger row and an email (without credentials).
        conn = server._auth_connection()
        try:
            with conn:
                conn.execute(
                    """INSERT INTO wallet_transactions
                       (id, user_id, account_type, direction, amount, balance_after, category, title, subtitle, reference_id, created_at)
                       VALUES (?, ?, 'acash', 'credit', 10, 10, 'deposit', 'Top-up', '', '', ?)""",
                    ("tx-1", self.user_id, "2024-01-06T00:00:00.000Z"),
                )
                conn.execute(
                    """INSERT INTO agent_emails
                       (id, user_id, message_uid, rfc_message_id, folder, from_addr, from_name, to_addrs_json,
                        subject, snippet, body_text, timestamp, is_read, is_starred, in_reply_to, created_at)
                       VALUES (?, ?, 'uid-1', 'rfc-1', 'inbox', 'a@b.c', 'A', '[]', 'Hi', 'snip', 'body',
                               '2024-01-07T00:00:00.000Z', 0, 0, NULL, '2024-01-07T00:00:00.000Z')""",
                    ("email-1", self.user_id),
                )
        finally:
            conn.close()

    def test_export_includes_full_user_and_agent_data(self):
        self._seed_full_account()
        blob = self.export_zip()
        entries = self.read_zip(blob)
        raw = blob.decode("latin1")
        self.assertNotIn("fake-key-for-tests-only", raw)

        # Full state travels as the real state.json: achievements, XP, room,
        # wallpaper, installed apps, billing, chat history.
        state = self.zip_json(entries, "user/state.json")
        self.assertEqual(state["achievements"]["unlocked"][0]["id"], "first-words")
        self.assertIn("careful-research", state["agent"]["talents"])
        self.assertEqual(state["agent"]["level"], 5)
        self.assertEqual(state["agent"]["xp"], 40)
        self.assertEqual(state["room"]["items"][0]["id"], "lamp")
        self.assertEqual(state["billing"]["totalTokens"], 1200)
        self.assertGreaterEqual(len(state["messages"]), 2)
        self.assertEqual(state["codeChat"][0]["text"], "fix the parser")
        self.assertEqual(state["phoneWorkspace"]["wallpaper"]["preset"], "dusk")
        self.assertIn("abounty", state["phoneWorkspace"]["installedApps"])

        # Chat channel files are raw JSONL in the archive.
        self.assertIn("hi there", entries["user/home_chat.jsonl"].decode("utf-8"))

        # Talent book files.
        self.assertIn("user/talents/custom-skill/SKILL.md", entries)

        # Bounties, browser state, workspace binary files.
        bounties = json.loads(entries["user/bounties.json"].decode("utf-8"))
        self.assertEqual(bounties["bounties"][0]["status"], "CLAIMED")
        self.assertEqual(bounties["credits"]["companion"]["tokens"], 3)
        browser = json.loads(entries["user/browser_state.json"].decode("utf-8"))
        self.assertEqual(browser["url"], "https://example.com")
        self.assertIn("user/workspace/images/album.png", entries)
        self.assertEqual(entries["user/workspace/images/album.png"], b"\x89PNG-fake")

        # Database extras: wallet, email, provider (sans keys).
        database = self.zip_json(entries, "database.json")
        wallet = database["wallet_transactions"]
        self.assertTrue(any(row.get("id") == "tx-1" for row in wallet))
        emails = database["agent_emails"]
        self.assertTrue(any(row.get("subject") == "Hi" for row in emails))
        self.assertTrue(any(row.get("slug") == "careful-research" for row in database["user_talents"]))

    def test_export_strips_api_keys_and_credentials(self):
        self._seed_full_account()
        blob = self.export_zip()
        raw = blob.decode("latin1")
        self.assertNotIn("fake-key-for-tests-only", raw)
        entries = self.read_zip(blob)
        database = self.zip_json(entries, "database.json")
        configs = database.get("agent_email_configs") or []
        for row in configs:
            self.assertFalse(row.get("password_or_app_password"))
            self.assertFalse(row.get("api_key"))
        github = database.get("agent_github_configs") or []
        for row in github:
            self.assertFalse(row.get("token"))
        # Endpoint config in agent_profile must not carry keys.
        profile = database.get("agent_profile") or {}
        dumped = json.dumps(profile).lower()
        self.assertNotIn("fake-key-for-tests-only", dumped)

    def test_import_wipes_previous_data_and_restores_backup(self):
        self._seed_full_account()
        blob = self.export_zip()

        # Mutate the live account so a wipe has something to clear.
        status, payload, _ = self.request("/api/state", "PUT", {
            "userId": self.user_id,
            "agent": {"name": "Replacement", "status": "AWAKE", "level": 1, "xp": 0, "goals": []},
            "messages": [{"id": "new", "role": "user", "text": "stale", "createdAt": "2025-01-01T00:00:00.000Z"}],
            "memories": [],
            "aLog": [],
            "agentNotes": [],
            "phoneWorkspace": {"notes": [{"title": "Stale note", "body": "should vanish", "at": "2025-01-01T00:00:00.000Z"}]},
            "achievements": {"unlocked": [{"id": "stale-achievement"}], "stats": {}},
        })
        self.assertEqual(status, 200, payload)
        conn = server._auth_connection()
        try:
            with conn:
                conn.execute(
                    "INSERT OR REPLACE INTO user_talents (user_id, slug, unlocked_at) VALUES (?, 'stale-talent', ?)",
                    (self.user_id, "2025-01-01T00:00:00.000Z"),
                )
        finally:
            conn.close()

        payload = self.import_zip(blob)
        self.assertTrue(payload["restored"]["state"])
        self.assertGreaterEqual(payload["restored"]["talents"], 1)
        self.assertTrue(payload["restored"]["bounties"])
        self.assertGreaterEqual(payload["restored"]["workspaceFiles"], 1)

        entries = self.read_zip(self.export_zip())
        state = self.zip_json(entries, "user/state.json")
        self.assertEqual(state["agent"]["name"], "Theo")
        self.assertEqual(state["achievements"]["unlocked"][0]["id"], "first-words")
        self.assertIn("careful-research", state["agent"]["talents"])
        self.assertNotIn("stale-achievement", json.dumps(state.get("achievements") or {}))
        self.assertEqual(state["phoneWorkspace"]["notes"][0]["title"], "Buy tea")
        self.assertGreaterEqual(manifest_count(entries), 2)

        # Stale talent is gone; restored talents remain.
        database = self.zip_json(entries, "database.json")
        unlocked = {row["slug"] for row in database.get("user_talents") or []}
        self.assertIn("careful-research", unlocked)
        self.assertNotIn("stale-talent", unlocked)

        # Chat history came back.
        chats = server.list_user_chat_messages(self.user_id, "HOME_CHAT", limit=50)["messages"]
        self.assertTrue(any(message.get("text") == "hi there" for message in chats))

    def test_import_restores_talents_bounties_and_workspace(self):
        self._seed_full_account()
        blob = self.export_zip()

        # Clear the pieces so restore has work to do.
        server.reset_user_talents(self.user_id)
        (server.user_dir(self.user_id) / "bounties.json").unlink(missing_ok=True)
        import shutil
        shutil.rmtree(server.user_dir(self.user_id) / "workspace", ignore_errors=True)

        payload = self.import_zip(blob)
        self.assertGreaterEqual(payload["restored"]["talents"], 1)

        talent_files = server.user_talent_dir(self.user_id) / "custom-skill" / "SKILL.md"
        self.assertTrue(talent_files.is_file())
        self.assertIn("Do the thing.", talent_files.read_text(encoding="utf-8"))

        store = bounty_service.load_store(server.user_dir(self.user_id))
        self.assertEqual(store["bounties"][0]["status"], "CLAIMED")
        self.assertEqual(store["credits"]["companion"]["tokens"], 3)
        album = server.user_dir(self.user_id) / "workspace" / "images" / "album.png"
        self.assertTrue(album.is_file())

    def test_import_zip_rejects_non_backup_archives(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as zf:
            zf.writestr("readme.txt", "not a backup")
        status, blob, _ = self.request_bytes("/api/backup", "POST", buffer.getvalue(), "application/zip")
        self.assertEqual(status, 400, blob)

    def test_export_import_keeps_agent_saved_and_album_photos(self):
        """Agent-saved image files and album entries survive a zip round-trip."""
        self.seed_state()
        image_name = "1797120995-b876c281-album.jpg"
        image_bytes = b"\x89PNG-fake-agent-photo"
        images = server.user_dir(self.user_id) / "workspace" / "images"
        images.mkdir(parents=True, exist_ok=True)
        (images / image_name).write_bytes(image_bytes)
        # Unreferenced agent screenshot (saved but not added to the album).
        screenshot = "screenshot-1797277841-6e6c204e.png"
        (images / screenshot).write_bytes(b"\x89PNG-fake-screenshot")

        import base64
        inline = "data:image/png;base64," + base64.b64encode(b"inline-photo").decode("ascii")
        state = server.read_json(server.user_state_file(self.user_id))
        state.setdefault("phoneWorkspace", {})
        state["phoneWorkspace"]["albumPhotos"] = [
            {
                "id": "p-file",
                "file": image_name,
                "src": "/api/images/" + image_name,
                "title": "Agent photo",
                "at": "2024-01-01T00:00:00.000Z",
            },
            {
                "id": "p-data",
                "dataUrl": inline,
                "title": "Inline photo",
                "at": "2024-01-02T00:00:00.000Z",
            },
        ]
        state["phoneWorkspace"]["wallpaper"] = {
            "kind": "image",
            "photoId": "p-file",
            "at": "2024-01-01T00:00:00.000Z",
        }
        server.write_user_state(self.user_id, state)

        blob = self.export_zip()
        entries = self.read_zip(blob)
        self.assertIn("user/workspace/images/" + image_name, entries)
        self.assertEqual(entries["user/workspace/images/" + image_name], image_bytes)
        self.assertIn("user/workspace/images/" + screenshot, entries)
        archived = self.zip_json(entries, "user/state.json")
        photos = archived["phoneWorkspace"]["albumPhotos"]
        self.assertEqual({photo["id"] for photo in photos}, {"p-file", "p-data"})
        self.assertEqual(photos[0]["file"], image_name)
        self.assertTrue(photos[1]["dataUrl"].startswith("data:image/"))
        self.assertEqual(archived["phoneWorkspace"]["wallpaper"]["photoId"], "p-file")

        # Wipe images and album state, then restore from the zip.
        import shutil
        shutil.rmtree(server.user_dir(self.user_id) / "workspace", ignore_errors=True)
        state = server.read_json(server.user_state_file(self.user_id))
        state["phoneWorkspace"]["albumPhotos"] = []
        state["phoneWorkspace"]["wallpaper"] = {"kind": "preset", "preset": "sand"}
        server.write_user_state(self.user_id, state)

        self.import_zip(blob)
        restored_bytes = (images / image_name).read_bytes()
        self.assertEqual(restored_bytes, image_bytes)
        self.assertTrue((images / screenshot).is_file())

        client = server.read_user_state_for_client(self.user_id)
        photos = client["phoneWorkspace"]["albumPhotos"]
        self.assertEqual({photo["id"] for photo in photos}, {"p-file", "p-data"})
        self.assertEqual(photos[0]["file"], image_name)
        self.assertTrue(photos[1]["dataUrl"].startswith("data:image/"))
        self.assertEqual(client["phoneWorkspace"]["wallpaper"]["photoId"], "p-file")

    def test_strip_api_keys_helper_removes_nested_secrets(self):
        cleaned = server._strip_api_keys({
            "model": "m",
            "apiKey": "fake-1",
            "apiKeys": {"a": "fake-2"},
            "nested": {"token": "t", "password": "p", "keep": 1},
            "token_balance": 5,
            "topic_key": "daily",
            "list": [{"client_secret": "s", "ok": True}],
        })
        self.assertEqual(cleaned["model"], "m")
        self.assertEqual(cleaned["nested"]["keep"], 1)
        self.assertEqual(cleaned["token_balance"], 5)
        self.assertEqual(cleaned["topic_key"], "daily")
        self.assertTrue(cleaned["list"][0]["ok"])
        self.assertNotIn("apiKey", cleaned)
        self.assertNotIn("apiKeys", cleaned)
        self.assertNotIn("token", cleaned["nested"])
        self.assertNotIn("password", cleaned["nested"])
        self.assertNotIn("client_secret", cleaned["list"][0])


def manifest_count(entries):
    manifest = json.loads(entries["manifest.json"].decode("utf-8"))
    return int((manifest.get("counts") or {}).get("messages") or 0)


if __name__ == "__main__":
    unittest.main()
