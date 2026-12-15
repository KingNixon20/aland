"""Full aBackups export/import: apps, code, residents, memory files, notes, agent notes, goals.

Run: python3 tests/test_backup.py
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
import webapps_service


class BackupApiTests(unittest.TestCase):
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

        status, payload, _ = self.request("/api/backup")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["kind"], "aland-backup")
        self.assertGreaterEqual(payload["version"], 2)

        # Notes, goals, agent notes, memories, and the companion system prompt.
        self.assertEqual(payload["notes"][0]["title"], "Buy tea")
        self.assertEqual(payload["goals"][0]["title"], "Keep the room tidy")
        self.assertEqual(payload["agentNotes"][0]["text"], "Wrote a haiku")
        self.assertEqual(payload["memories"][0]["content"], "Prefers warm light")
        self.assertEqual(payload["agent"]["systemPrompt"], "You are Theo, a tidy companion.")

        # Memory files travel with the backup.
        self.assertIn("preferences", payload["memoryFiles"])
        self.assertIn("heartbeatState", payload["memoryFiles"])
        self.assertIn("channels", payload["memoryFiles"])
        self.assertIn("memories.jsonl", payload["memoryFiles"]["channels"])

        # Generated code and apps.
        code_paths = {entry["path"] for entry in payload["code"]}
        self.assertIn("projects/notes.md", code_paths)
        self.assertEqual(payload["webapps"][0]["slug"], "habit-tracker")
        app_files = {entry["path"] for entry in payload["webapps"][0]["files"]}
        self.assertIn("app.js", app_files)

        # Residents with system prompts and settings.
        resident_ids = {entry["id"] for entry in payload["residents"]}
        self.assertIn(resident_id, resident_ids)
        sage = next(entry for entry in payload["residents"] if entry["id"] == resident_id)
        self.assertEqual(sage["systemPrompt"], "You are Sage, a quiet gardener.")
        self.assertIn("config", sage)

        counts = payload["counts"]
        self.assertGreaterEqual(counts["notes"], 1)
        self.assertGreaterEqual(counts["agentNotes"], 1)
        self.assertGreaterEqual(counts["goals"], 1)
        self.assertGreaterEqual(counts["memories"], 1)
        self.assertGreaterEqual(counts["codeFiles"], 1)
        self.assertGreaterEqual(counts["webapps"], 1)
        self.assertGreaterEqual(counts["residents"], 1)

    def test_import_restores_apps_code_residents_and_memory_files(self):
        self.seed_state()
        self.seed_code_and_webapp()
        resident_id = self.seed_resident()
        status, backup, _ = self.request("/api/backup")
        self.assertEqual(status, 200, backup)

        # Wipe the generated pieces so restore has something to do.
        webapps_service.reset_user_webapps(self.user_id)
        server.reset_user_code_workspace(self.user_id)
        self.assertTrue(server.delete_resident_fully(resident_id))
        server._write_text_atomic(server.user_preferences_file(self.user_id), "# cleared\n")
        server._write_text_atomic(
            server.user_chat_file(self.user_id, "MEMORIES"), ""
        )

        status, payload, _ = self.request("/api/backup", "POST", backup)
        self.assertEqual(status, 200, payload)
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
        self.assertGreaterEqual(restored["memoryFiles"], 1)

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
        status, payload, _ = self.request("/api/backup", "POST", legacy)
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["restored"]["state"])
        self.assertGreaterEqual(payload["restored"]["notes"], 1)
        self.assertGreaterEqual(payload["restored"]["goals"], 1)
        self.assertGreaterEqual(payload["restored"]["memories"], 1)

        status, exported, _ = self.request("/api/backup")
        self.assertEqual(status, 200, exported)
        self.assertEqual(exported["agent"]["systemPrompt"], "Legacy prompt")
        self.assertEqual(exported["notes"][0]["title"], "Old note")
        self.assertEqual(exported["goals"][0]["title"], "Legacy goal")
        self.assertEqual(exported["memories"][0]["content"], "Legacy memory")

    def test_export_requires_session(self):
        opener = urllib.request.build_opener()
        request = urllib.request.Request(self.base + "/api/backup")
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            opener.open(request, timeout=10)
        self.assertEqual(ctx.exception.code, 401)


if __name__ == "__main__":
    unittest.main()
