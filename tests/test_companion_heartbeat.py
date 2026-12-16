"""Server-side companion heartbeat tests."""
from __future__ import annotations

import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import companion_heartbeat  # noqa: E402
import server  # noqa: E402


class CompanionHeartbeatTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.mkdtemp(prefix="aland-companion-")
        self.original_data = server.DATA
        server.DATA = Path(self.temp)
        (server.DATA / "users").mkdir(parents=True, exist_ok=True)
        self.user_id = "user-1"
        (server.DATA / "users" / self.user_id).mkdir(parents=True, exist_ok=True)
        # chat_records has a FK to users(id); register the account first.
        try:
            server.init_db()
        except Exception:
            pass
        try:
            conn = server._auth_connection()
            with conn:
                conn.execute(
                    "INSERT OR IGNORE INTO users (id, username, display_name, email, password_hash, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    (self.user_id, "u1", "User One", "u1@example.com", "x", server._utc_now()),
                )
            conn.close()
        except Exception:
            pass

    def tearDown(self):
        server.DATA = self.original_data
        shutil.rmtree(self.temp, ignore_errors=True)

    def _state(self, **agent_extra):
        agent = {"name": "ALander", "status": "AWAKE", "lastActiveAt": "2026-01-01T00:00:00Z",
                 "systemPrompt": "", **agent_extra}
        return {
            "userId": self.user_id,
            "threadId": "default",
            "agent": agent,
            "messages": [],
            "heartbeat": {},
        }

    def test_replies_to_pending_user_note(self):
        state = self._state()
        state["messages"] = [
            {"id": "u1", "role": "user", "text": "hello there",
             "createdAt": "2026-01-01T00:00:00Z", "status": "SENT"},
        ]
        server.write_user_state(self.user_id, state)
        calls = []

        def fake_call(cfg, system, user, max_tokens=None, model_override=None, timeout=None):
            calls.append({"system": system, "user": user})
            return "Hi! Good to hear from you."

        original_call = server.call_provider_text
        original_cfg = server.read_user_provider_config
        server.call_provider_text = fake_call
        server.read_user_provider_config = lambda uid: {
            "baseUrl": "https://example.invalid", "model": "m", "apiKey": "k",
        }
        try:
            result = companion_heartbeat.run_companion_beat(self.user_id)
        finally:
            server.call_provider_text = original_call
            server.read_user_provider_config = original_cfg

        self.assertTrue(result["ok"], result)
        self.assertEqual(result["reason"], "replied")
        self.assertEqual(len(calls), 1)
        saved = server.read_user_state(self.user_id)
        messages = saved.get("messages") or []
        self.assertEqual(messages[-1]["role"], "agent")
        self.assertIn("Good to hear", messages[-1]["text"])
        self.assertTrue(messages[0].get("handledAt"))
        self.assertEqual(messages[0].get("status"), "REPLIED")

    def test_no_provider_is_a_noop(self):
        state = self._state()
        state["messages"] = [
            {"id": "u1", "role": "user", "text": "hi",
             "createdAt": "2026-01-01T00:00:00Z", "status": "SENT"},
        ]
        server.write_user_state(self.user_id, state)
        original = server.read_user_provider_config
        server.read_user_provider_config = lambda uid: None
        try:
            result = companion_heartbeat.run_companion_beat(self.user_id)
        finally:
            server.read_user_provider_config = original
        self.assertFalse(result["ok"])
        self.assertEqual(result["reason"], "no-provider")

    def test_resting_status_skips_outreach(self):
        state = self._state(status="DEEP_SLEEP")
        server.write_user_state(self.user_id, state)
        calls = []

        def fake_call(*args, **kwargs):
            calls.append(1)
            return "should not run"

        original_call = server.call_provider_text
        original_cfg = server.read_user_provider_config
        server.call_provider_text = fake_call
        server.read_user_provider_config = lambda uid: {
            "baseUrl": "https://example.invalid", "model": "m", "apiKey": "k",
        }
        try:
            result = companion_heartbeat.run_companion_beat(self.user_id)
        finally:
            server.call_provider_text = original_call
            server.read_user_provider_config = original_cfg
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["reason"], "idle-resting")
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
