"""Autonomous desire store tests.

Run: python3 tests/test_desire.py
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server


class DesireStoreTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user(
            "alice", "Alice", "alice@example.com", "correct horse battery",
        )
        self.user_id = self.user["id"]

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_new_account_gets_seeded_preferences_md(self):
        path = server.user_preferences_file(self.user_id)
        self.assertTrue(path.exists())
        text = path.read_text(encoding="utf-8")
        lines = [line for line in text.splitlines() if line.strip()]
        self.assertGreaterEqual(len(lines), 3)
        self.assertLessEqual(len(lines), 5)
        entries = server.parse_preferences_text(text)
        self.assertEqual(len(entries), len(lines))
        self.assertEqual({entry["type"] for entry in entries},
                         {"curiosity", "preference", "aversion", "want"})
        for entry in entries:
            self.assertIn(" | TYPE: ", server.format_preference_entry(entry))
            self.assertIn(" | INTENSITY: ", server.format_preference_entry(entry))

    def test_read_preferences_respects_the_limit(self):
        for index in range(6):
            server.append_user_preference(self.user_id, {
                "type": "curiosity", "subject": f"thing {index}",
                "note": f"note {index}", "intensity": 3,
            })
        entries = server.read_user_preferences(self.user_id, limit=3)
        self.assertEqual([entry["note"] for entry in entries], ["note 3", "note 4", "note 5"])

    def test_append_normalizes_and_keeps_schema_safe(self):
        result = server.append_user_preference(self.user_id, {
            "type": "want", "subject": "a rug | maybe",
            "note": "first line\nsecond line", "intensity": 9,
        })
        self.assertEqual(result["entry"]["subject"], "a rug / maybe")
        self.assertEqual(result["entry"]["note"], "first line second line")
        self.assertEqual(result["entry"]["intensity"], 5)
        text = server.user_preferences_file(self.user_id).read_text(encoding="utf-8")
        self.assertEqual(text.count(" | TYPE: "), result["count"])
        with self.assertRaises(ValueError):
            server.append_user_preference(self.user_id, {"note": ""})

    def test_decay_drops_old_zero_intensity_entries(self):
        text = "\n".join([
            server.format_preference_entry({
                "at": "2026-01-01T00:00:00.000Z", "type": "curiosity",
                "subject": "old", "note": "old but kept", "intensity": 2,
            }),
            server.format_preference_entry({
                "at": "2026-01-02T00:00:00.000Z", "type": "curiosity",
                "subject": "older", "note": "old and dropped", "intensity": 1,
            }),
            server.format_preference_entry({
                "at": "2026-01-30T00:00:00.000Z", "type": "want",
                "subject": "fresh", "note": "fresh stays", "intensity": 5,
            }),
        ]) + "\n"
        server.user_preferences_file(self.user_id).write_text(text, encoding="utf-8")
        result = server.decay_user_preferences(self.user_id, days=7, now="2026-02-01T00:00:00.000Z")
        self.assertEqual(result["decayed"], 1)
        self.assertEqual(result["dropped"], 1)
        entries = server.read_user_preferences(self.user_id)
        self.assertEqual([(entry["note"], entry["intensity"]) for entry in entries], [
            ("old but kept", 1),
            ("fresh stays", 5),
        ])


    def test_heartbeat_state_defaults_cooldown_and_daily_counter(self):
        state = server.read_user_heartbeat_state(self.user_id)
        self.assertEqual(state["cooldown"], 0)
        self.assertEqual(state["daily_count"], 0)
        self.assertEqual(state["social_count"], 0)
        self.assertIsNone(state["last_social_at"])
        self.assertIsNone(state["last_andie_post_at"])
        self.assertEqual(state["config"], server.DESIRE_DEFAULT_CONFIG)
        updated = server.write_user_heartbeat_state(self.user_id, {
            "cooldown": 3, "daily_count": 2,
            "config": {"autonomous_cooldown": 4, "min_intensity": 2},
        })
        self.assertEqual(updated["cooldown"], 3)
        self.assertEqual(updated["daily_count"], 2)
        self.assertEqual(updated["config"]["autonomous_cooldown"], 4)
        self.assertEqual(updated["config"]["min_intensity"], 2)
        self.assertEqual(updated["config"]["max_autonomous_per_day"], 5)
        merged = server.write_user_heartbeat_state(self.user_id, {
            "config": {"max_autonomous_per_day": 8},
        })
        self.assertEqual(merged["config"]["autonomous_cooldown"], 4)
        self.assertEqual(merged["config"]["min_intensity"], 2)
        self.assertEqual(merged["config"]["max_autonomous_per_day"], 8)

    def test_heartbeat_state_persists_the_social_moment_cadence(self):
        state = server.write_user_heartbeat_state(self.user_id, {
            "social_count": 2,
            "social_date": server._utc_today(),
            "last_social_at": "2026-11-29T10:00:00.000Z",
            "last_social_attempt_at": "2026-11-29T11:00:00.000Z",
            "last_andie_post_at": "2026-11-29T09:30:00.000Z",
            "config": {"social_interval_minutes": 45, "max_social_per_day": 4},
        })
        self.assertEqual(state["social_count"], 2)
        self.assertEqual(state["last_social_at"], "2026-11-29T10:00:00.000Z")
        self.assertEqual(state["last_social_attempt_at"], "2026-11-29T11:00:00.000Z")
        self.assertEqual(state["last_andie_post_at"], "2026-11-29T09:30:00.000Z")
        self.assertEqual(state["config"]["social_interval_minutes"], 45)
        self.assertEqual(state["config"]["max_social_per_day"], 4)
        reloaded = server.read_user_heartbeat_state(self.user_id)
        self.assertEqual(reloaded["social_count"], 2)
        self.assertEqual(reloaded["config"]["social_interval_minutes"], 45)

    def test_daily_counter_resets_at_utc_midnight(self):
        path = server.user_heartbeat_state_file(self.user_id)
        old = server.read_user_heartbeat_state(self.user_id)
        old["daily_count"] = 4
        old["daily_date"] = "2000-01-01"
        old["social_count"] = 3
        old["social_date"] = "2000-01-01"
        path.write_text(json.dumps(old), encoding="utf-8")
        state = server.read_user_heartbeat_state(self.user_id)
        self.assertEqual(state["daily_count"], 0)
        self.assertEqual(state["social_count"], 0)
        self.assertNotEqual(state["daily_date"], "2000-01-01")
        self.assertNotEqual(state["social_date"], "2000-01-01")
        persisted = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(persisted["daily_count"], 0)
        self.assertEqual(persisted["social_count"], 0)

    def test_heartbeat_log_appends_jsonl_decisions(self):
        server.append_user_heartbeat_log(self.user_id, {
            "decision": "act", "reason": "wanted a plant",
            "intensity": 4, "action": "buy_akea_item", "executed": True,
        })
        server.append_user_heartbeat_log(self.user_id, {
            "decision": "no-act", "reason": "content", "intensity": 1,
        })
        lines = server.user_heartbeat_log_file(self.user_id).read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 2)
        first, second = (json.loads(line) for line in lines)
        self.assertEqual(first["decision"], "act")
        self.assertEqual(first["action"], "buy_akea_item")
        self.assertTrue(first["executed"])
        self.assertEqual(second["decision"], "no-act")
        self.assertFalse(second["executed"])


if __name__ == "__main__":
    unittest.main()
