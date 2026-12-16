"""Colored heartbeat logging for the server CLI / aland-server.log."""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import server_log  # noqa: E402


class ServerLogTests(unittest.TestCase):
    def setUp(self):
        self.temp = Path(tempfile.mkdtemp(prefix="aland-slog-"))
        self.log_path = self.temp / "aland-server.log"
        server_log.LOG_PATH_OVERRIDE = self.log_path
        self._force = os.environ.get("FORCE_COLOR")
        self._no_color = os.environ.get("NO_COLOR")

    def tearDown(self):
        server_log.LOG_PATH_OVERRIDE = None
        if self._force is None:
            os.environ.pop("FORCE_COLOR", None)
        else:
            os.environ["FORCE_COLOR"] = self._force
        if self._no_color is None:
            os.environ.pop("NO_COLOR", None)
        else:
            os.environ["NO_COLOR"] = self._no_color
        shutil.rmtree(self.temp, ignore_errors=True)

    def test_heartbeat_line_is_colored_when_forced(self):
        os.environ["FORCE_COLOR"] = "1"
        os.environ.pop("NO_COLOR", None)
        line = server_log.format_line("heartbeat", "companion · user-1 · replied")
        self.assertIn("\033[", line)
        self.assertIn("[heartbeat]", line)
        self.assertIn("companion · user-1 · replied", line)
        self.assertTrue(line.endswith("\033[0m"))

    def test_heartbeat_line_is_plain_without_color(self):
        os.environ.pop("FORCE_COLOR", None)
        os.environ["NO_COLOR"] = "1"
        line = server_log.format_line("heartbeat", "companion · user-1 · quiet")
        self.assertNotIn("\033[", line)
        self.assertIn("[heartbeat]", line)

    def test_log_heartbeat_writes_plain_text_to_the_server_log(self):
        os.environ["NO_COLOR"] = "1"
        server_log.log_heartbeat("companion", "user-1 · ACT · replied · tick #3")
        text = self.log_path.read_text(encoding="utf-8")
        self.assertIn("[heartbeat]", text)
        self.assertIn("companion · user-1 · ACT · replied · tick #3", text)
        self.assertNotIn("\033[", text)

    def test_tags_use_distinct_palette(self):
        self.assertEqual(server_log.TAG_COLORS["companion"], "bright_magenta")
        self.assertEqual(server_log.TAG_COLORS["peer"], "bright_green")
        self.assertEqual(server_log.TAG_COLORS["abay"], "bright_yellow")

    def test_log_error_is_red_when_colored(self):
        os.environ["FORCE_COLOR"] = "1"
        line = server_log.format_line("error", "boom", color="red")
        self.assertIn("\033[31m", line)

    def test_no_color_env_wins(self):
        os.environ["FORCE_COLOR"] = "1"
        os.environ["NO_COLOR"] = "1"
        self.assertFalse(server_log.color_enabled())
        self.assertNotIn("\033[", server_log.colorize("x", "red"))


class CompanionHeartbeatLogTests(unittest.TestCase):
    def setUp(self):
        self.temp = Path(tempfile.mkdtemp(prefix="aland-hblog-"))
        self.log_path = self.temp / "aland-server.log"
        server_log.LOG_PATH_OVERRIDE = self.log_path
        self._old_data = __import__("server").DATA
        import server
        server.DATA = self.temp / "data"
        (server.DATA / "users").mkdir(parents=True, exist_ok=True)
        self.user_id = "user-log-1"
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
                    (self.user_id, "ulog", "Log", "log@example.com", "x", server._utc_now()),
                )
            conn.close()
        except Exception:
            pass
        os.environ["NO_COLOR"] = "1"

    def tearDown(self):
        import server
        server.DATA = self._old_data
        server_log.LOG_PATH_OVERRIDE = None
        os.environ.pop("NO_COLOR", None)
        shutil.rmtree(self.temp, ignore_errors=True)

    def test_beat_writes_a_visible_heartbeat_line(self):
        import companion_heartbeat
        import server

        server.write_json(server.user_state_file(self.user_id), {
            "agent": {"name": "ALander", "status": "AWAKE", "lastActiveAt": server._utc_now()},
            "messages": [],
            "heartbeat": {},
        })
        original_cfg = server.read_user_provider_config
        server.read_user_provider_config = lambda uid: {
            "baseUrl": "https://example.invalid", "model": "m", "apiKey": "k",
        }
        original_call = server.call_provider_text

        def fake_call(*args, **kwargs):
            return "quiet"

        server.call_provider_text = fake_call
        # Desire / social also call the provider; keep them quiet.
        try:
            result = companion_heartbeat.run_companion_beat(self.user_id)
        finally:
            server.read_user_provider_config = original_cfg
            server.call_provider_text = original_call

        self.assertTrue(result.get("ok"), result)
        text = self.log_path.read_text(encoding="utf-8") if self.log_path.exists() else ""
        self.assertIn("[heartbeat]", text)
        self.assertIn("companion", text)
        self.assertIn(self.user_id, text)
        self.assertRegex(text, r"tick #\d+")


if __name__ == "__main__":
    unittest.main()
