"""Server-side companion heartbeat tests."""
from __future__ import annotations

import json
import shutil
import threading
import time
import urllib.error
import urllib.request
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


class ServerSideLivenessTests(unittest.TestCase):
    """Beats must stay visible to the browser even when no tab is open."""

    def setUp(self):
        self.temp = tempfile.mkdtemp(prefix="aland-hb-live-")
        self.original_data = server.DATA
        self.original_log = server_log.LOG_PATH_OVERRIDE
        server_log.LOG_PATH_OVERRIDE = Path(self.temp) / "heartbeat.log"
        server.DATA = Path(self.temp)
        (server.DATA / "users").mkdir(parents=True, exist_ok=True)
        self.user_id = "user-live"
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
                    (self.user_id, "ulive", "Live", "live@example.com", "x", server._utc_now()),
                )
                conn.execute(
                    "INSERT OR IGNORE INTO agent_profiles (user_id, agent_name, endpoint_config_json, updated_at) "
                    "VALUES (?, ?, ?, ?)",
                    (
                        self.user_id,
                        "ALander",
                        json.dumps({"baseUrl": "https://example.invalid", "model": "m", "apiKey": "k"}),
                        server._utc_now(),
                    ),
                )
            conn.close()
        except Exception:
            pass
        server.write_user_provider_config(self.user_id, {
            "baseUrl": "https://example.invalid", "model": "m", "apiKey": "k",
        })
        server.write_user_state(self.user_id, {
            "userId": self.user_id,
            "threadId": "default",
            "agent": {
                "name": "ALander", "status": "AWAKE",
                "lastActiveAt": "2020-01-01T00:00:00Z",
            },
            "heartbeat": {"paused": False, "tickCount": 0},
            "messages": [],
        })

    def tearDown(self):
        server.DATA = self.original_data
        server_log.LOG_PATH_OVERRIDE = self.original_log
        shutil.rmtree(self.temp, ignore_errors=True)

    def test_beat_without_a_tab_bumps_saved_and_tick_counters(self):
        before = server.read_user_state(self.user_id)
        self.assertTrue(before.get("savedAt"))
        original_provider = server.call_provider_text
        original_cfg = server.read_user_provider_config

        def fake_provider(*args, **kwargs):
            return "quiet"

        server.call_provider_text = fake_provider
        server.read_user_provider_config = lambda uid: {
            "baseUrl": "https://example.invalid", "model": "m", "apiKey": "k",
        }
        try:
            result = companion_heartbeat.run_companion_beat(self.user_id)
        finally:
            server.call_provider_text = original_provider
            server.read_user_provider_config = original_cfg
        self.assertTrue(result["ok"], result)
        after = server.read_user_state(self.user_id)
        self.assertGreater(int(after.get("savedAt") or 0), int(before.get("savedAt") or 0),
                           "server beats must advance savedAt so sync.js can see them")
        self.assertGreater(int(after["heartbeat"].get("tickCount") or 0),
                           int(before["heartbeat"].get("tickCount") or 0))
        self.assertTrue(after["heartbeat"].get("lastTickAt"))

    def test_stale_client_push_cannot_erase_server_heartbeat(self):
        original_provider = server.call_provider_text
        original_cfg = server.read_user_provider_config
        server.call_provider_text = lambda *a, **k: "quiet"
        server.read_user_provider_config = lambda uid: {
            "baseUrl": "https://example.invalid", "model": "m", "apiKey": "k",
        }
        try:
            companion_heartbeat.run_companion_beat(self.user_id)
        finally:
            server.call_provider_text = original_provider
            server.read_user_provider_config = original_cfg
        live = server.read_user_state(self.user_id)
        self.assertGreater(int(live["heartbeat"].get("tickCount") or 0), 0)

        stale = dict(live)
        stale["heartbeat"] = dict(live.get("heartbeat") or {}, tickCount=0, lastTickAt=None)
        stale["savedAt"] = 1
        server.write_user_state(self.user_id, stale)
        after = server.read_user_state(self.user_id)
        self.assertGreaterEqual(int(after["heartbeat"].get("tickCount") or 0),
                                int(live["heartbeat"].get("tickCount") or 0))
        self.assertTrue(after["heartbeat"].get("lastTickAt"))
        self.assertGreater(int(after.get("savedAt") or 0), 1)


class HeartbeatTickBridgeTest(unittest.TestCase):
    """/api/agent/heartbeat/tick is a loopback bridge — no Basic auth required."""

    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.mkdtemp(prefix="aland-tick-")
        cls.original_data = server.DATA
        cls.original_password = server.PASSWORD
        cls.original_log = server_log.LOG_PATH_OVERRIDE
        server_log.LOG_PATH_OVERRIDE = Path(cls.temp) / "heartbeat.log"
        server.DATA = Path(cls.temp)
        (server.DATA / "users").mkdir(parents=True, exist_ok=True)
        try:
            server.init_db()
        except Exception:
            pass
        cls.user_id = "user-tick"
        (server.DATA / "users" / cls.user_id).mkdir(parents=True, exist_ok=True)
        try:
            conn = server._auth_connection()
            with conn:
                conn.execute(
                    "INSERT OR IGNORE INTO users (id, username, display_name, email, password_hash, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    (cls.user_id, "utick", "Tick", "tick@example.com", "x", server._utc_now()),
                )
            conn.close()
        except Exception:
            pass
        server.write_user_provider_config(cls.user_id, {
            "baseUrl": "https://example.invalid", "model": "m", "apiKey": "k",
        })
        server.write_user_state(cls.user_id, {
            "userId": cls.user_id,
            "threadId": "default",
            "agent": {"name": "ALander", "status": "DEEP_SLEEP"},
            "heartbeat": {"paused": False, "tickCount": 0},
            "messages": [],
        })
        # Simulate a LAN/tunnel bind so Basic auth would normally be required.
        server.PASSWORD = "gateway-pass"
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
        server.DATA = cls.original_data
        server.PASSWORD = cls.original_password
        server_log.LOG_PATH_OVERRIDE = cls.original_log
        shutil.rmtree(cls.temp, ignore_errors=True)

    def test_tick_does_not_require_basic_auth(self):
        request = urllib.request.Request(
            self.base + "/api/agent/heartbeat/tick",
            data=json.dumps({"userId": self.user_id}).encode(),
            headers={"content-type": "application/json", "X-ALand-Agent": "1"},
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=8) as response:
            self.assertEqual(response.status, 200)
            payload = json.loads(response.read().decode("utf-8"))
        # Auth is the regression under test: a 401 "authentication required"
        # never reaches wake_companion. The beat itself may be a quiet idle.
        self.assertNotEqual(payload.get("error"), "authentication required", payload)
        self.assertIn("reason", payload, payload)
        self.assertNotEqual(payload.get("reason"), "no-user", payload)


class UnattendedLifecycleTests(unittest.TestCase):
    """No open tab: the daemon still replies and wakes the companion daily."""

    def setUp(self):
        self.temp = tempfile.mkdtemp(prefix="aland-unattended-")
        self.original_data = server.DATA
        self.original_log = server_log.LOG_PATH_OVERRIDE
        server_log.LOG_PATH_OVERRIDE = Path(self.temp) / "heartbeat.log"
        server.DATA = Path(self.temp)
        (server.DATA / "users").mkdir(parents=True, exist_ok=True)
        self.user_id = "user-unattended"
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
                    (self.user_id, "uun", "Un", "un@example.com", "x", server._utc_now()),
                )
            conn.close()
        except Exception:
            pass

    def tearDown(self):
        server.DATA = self.original_data
        server_log.LOG_PATH_OVERRIDE = self.original_log
        shutil.rmtree(self.temp, ignore_errors=True)

    def _seed(self, **agent_extra):
        agent = {
            "name": "ALander", "status": "DEEP_SLEEP",
            "lastActiveAt": "2020-01-01T00:00:00Z",
            **agent_extra,
        }
        server.write_user_state(self.user_id, {
            "userId": self.user_id,
            "threadId": "default",
            "agent": agent,
            "heartbeat": {"paused": False, "tickCount": 0},
            "messages": [],
        })
        return server.read_user_state(self.user_id)

    def test_parse_iso_treats_zulu_timestamps_as_utc(self):
        self.assertEqual(companion_heartbeat._parse_iso("1970-01-01T00:00:00Z"), 0)
        self.assertEqual(companion_heartbeat._parse_iso("2026-01-01T00:00:00Z"), 1767225600)

    def test_auto_wake_brings_the_companion_back_once_per_day(self):
        agent = {"status": "ASLEEP", "lastActiveAt": "2020-01-01T00:00:00Z", "autoWakeHour": 8}
        now = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"
        # Force the wake window regardless of the wall clock.
        hour = time.gmtime().tm_hour
        agent["autoWakeHour"] = hour
        self.assertTrue(companion_heartbeat._auto_wake_if_due(agent, now))
        self.assertEqual(agent["status"], "AWAKE")
        self.assertFalse(companion_heartbeat._auto_wake_if_due(agent, now))

    def test_pending_note_is_answered_with_no_tab_and_no_session(self):
        self._seed(status="DEEP_SLEEP")
        state = server.read_user_state(self.user_id)
        now = "2026-11-26T12:00:00.000Z"
        state["messages"] = [{
            "id": "msg-1", "role": "user", "text": "hello from the closed tab",
            "createdAt": now, "status": "QUEUED",
        }]
        server.write_user_state(self.user_id, state)
        original_cfg = server.read_user_provider_config
        original_loop = None
        try:
            import agent_tools
            original_loop = agent_tools.run_tool_loop
            server.read_user_provider_config = lambda uid: {
                "baseUrl": "https://example.invalid", "model": "m", "apiKey": "k",
            }
            agent_tools.run_tool_loop = lambda *a, **k: {
                "ok": True, "text": "I am here even with no tab open.", "results": [],
            }
            result = companion_heartbeat.run_companion_beat(self.user_id)
        finally:
            server.read_user_provider_config = original_cfg
            if original_loop is not None:
                import agent_tools
                agent_tools.run_tool_loop = original_loop
        self.assertTrue(result["ok"], result)
        self.assertEqual(result.get("reason"), "replied", result)
        saved = server.read_user_state(self.user_id)
        texts = [m.get("text") for m in saved.get("messages") or []]
        self.assertTrue(any("no tab open" in t for t in texts), texts)
        self.assertTrue(saved["heartbeat"].get("tickCount"))

    def test_idle_ladder_sleeps_then_stays_until_scheduled_wake(self):
        agent = {
            "status": "AWAKE",
            "lastActiveAt": "2020-01-01T00:00:00Z",
            "inactivitySleepMin": 1,
            "inactivityDeepSleepMin": 2,
            "autoWakeHour": 25,  # disable auto-wake for this assertion
        }
        now = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"
        self.assertEqual(companion_heartbeat._apply_rest_ladder(agent, "AWAKE", now), "DEEP_SLEEP")
        agent["status"] = "DEEP_SLEEP"
        self.assertEqual(companion_heartbeat._apply_rest_ladder(agent, "DEEP_SLEEP", now), "DEEP_SLEEP")
