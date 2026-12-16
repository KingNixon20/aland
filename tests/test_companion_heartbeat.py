"""Server-side companion heartbeat tests."""
from __future__ import annotations

import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import companion_heartbeat  # noqa: E402
import server_log  # noqa: E402
import server  # noqa: E402


class CompanionHeartbeatTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.mkdtemp(prefix="aland-companion-")
        self.original_data = server.DATA
        self.original_log = server_log.LOG_PATH_OVERRIDE
        server_log.LOG_PATH_OVERRIDE = Path(self.temp) / "heartbeat.log"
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
        server_log.LOG_PATH_OVERRIDE = self.original_log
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

        def fake_loop(cfg, system, prompt, user_id, status="AWAKE", max_steps=4,
                      max_tokens=700, model_override=None):
            calls.append({"system": system, "prompt": prompt})
            return {"ok": True, "text": "Hi! Good to hear from you.", "results": []}

        import agent_tools
        original_loop = agent_tools.run_tool_loop
        original_cfg = server.read_user_provider_config
        agent_tools.run_tool_loop = fake_loop
        server.read_user_provider_config = lambda uid: {
            "baseUrl": "https://example.invalid", "model": "m", "apiKey": "k",
        }
        try:
            result = companion_heartbeat.run_companion_beat(self.user_id)
        finally:
            agent_tools.run_tool_loop = original_loop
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


class CompanionDesireTests(unittest.TestCase):
    """Desire + MCP tool turns run server-side without a browser tab."""

    def setUp(self):
        self.temp = tempfile.mkdtemp(prefix="aland-desire-")
        self.original_data = server.DATA
        self.original_log = server_log.LOG_PATH_OVERRIDE
        server_log.LOG_PATH_OVERRIDE = Path(self.temp) / "heartbeat.log"
        server.DATA = Path(self.temp)
        (server.DATA / "users").mkdir(parents=True, exist_ok=True)
        self.user_id = "user-desire-1"
        (server.DATA / "users" / self.user_id).mkdir(parents=True, exist_ok=True)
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
                    (self.user_id, "ud", "Desire", "d@example.com", "x", server._utc_now()),
                )
            conn.close()
        except Exception:
            pass

    def tearDown(self):
        server.DATA = self.original_data
        server_log.LOG_PATH_OVERRIDE = self.original_log
        shutil.rmtree(self.temp, ignore_errors=True)

    def test_desire_executes_an_mcp_tool_server_side(self):
        import agent_tools
        state = {
            "userId": self.user_id,
            "agent": {
                "name": "ALander",
                "status": "AWAKE",
                "lastActiveAt": server._utc_now(),
                "systemPrompt": "",
            },
            "messages": [],
            "heartbeat": {},
            "memories": [],
        }
        server.write_user_state(self.user_id, state)
        server.write_user_heartbeat_state(self.user_id, {
            "cooldown": 0,
            "daily_count": 0,
            "config": {"autonomous_enabled": True, "min_intensity": 1, "autonomous_cooldown": 1},
        })

        def fake_provider(cfg, system, user, max_tokens=None, model_override=None, timeout=None):
            if "desire check" in system:
                return json.dumps({
                    "act": True,
                    "action": "remember",
                    "args": {"text": "I tidied the lamp corner today", "importance": 3},
                    "intensity": 3,
                    "reason": "worth keeping",
                    "memory_append": "I tidied the lamp corner today",
                })
            return "quiet"

        original_provider = server.call_provider_text
        original_cfg = server.read_user_provider_config
        original_tools = agent_tools.run_tool_loop

        def fake_loop(*args, **kwargs):
            return {"ok": True, "text": "", "results": []}

        server.call_provider_text = fake_provider
        server.read_user_provider_config = lambda uid: {
            "baseUrl": "https://example.invalid", "model": "m", "apiKey": "k",
        }
        agent_tools.run_tool_loop = fake_loop
        try:
            result = companion_heartbeat.run_companion_beat(self.user_id)
        finally:
            server.call_provider_text = original_provider
            server.read_user_provider_config = original_cfg
            agent_tools.run_tool_loop = original_tools

        self.assertTrue(result["ok"], result)
        self.assertEqual(result.get("reason"), "desire")
        self.assertEqual(result.get("tool"), "remember")
        saved = server.read_user_state(self.user_id)
        texts = [m.get("text") or m.get("content") or "" for m in (saved.get("memories") or [])]
        self.assertTrue(any("lamp corner" in t for t in texts), texts)
        hb = server.read_user_heartbeat_state(self.user_id)
        self.assertGreaterEqual(int(hb.get("daily_count") or 0), 1)
