"""Proactive heartbeat message guardrail tests.

Run: python3 tests/test_proactive.py
"""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server


class ProactiveGuardrailTests(unittest.TestCase):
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

    def test_routine_housekeeping_is_never_a_chat_message(self):
        for text in (
            "Quiet hours sorted — room's dimmed, nothing pending.",
            "Room's back to soft daylight. Everything's tidied.",
            "No new email today, all caught up.",
        ):
            result = server.can_send_proactive_message(self.user_id, text=text)
            self.assertFalse(result["allowed"], text)
            self.assertEqual(result["reason"], "routine_update", text)

    def test_reminder_topic_is_deduplicated_until_cleared(self):
        text = "Yahoo is rejecting the saved login. Generate an app password."
        first = server.can_send_proactive_message(self.user_id, text=text)
        self.assertTrue(first["allowed"], first)
        self.assertEqual(first["topic_key"], "reminder:email_auth_error")
        second = server.can_send_proactive_message(self.user_id, text=text)
        self.assertFalse(second["allowed"])
        self.assertEqual(second["reason"], "already_reminded")
        server.clear_proactive_topics(self.user_id, topics=["reminder:email_auth_error"])
        third = server.can_send_proactive_message(self.user_id, text=text)
        self.assertTrue(third["allowed"], third)

    def test_cooldown_blocks_a_second_proactive_message(self):
        first = server.can_send_proactive_message(
            self.user_id, text="Just checking in — hope your afternoon is calm.",
        )
        self.assertTrue(first["allowed"], first)
        second = server.can_send_proactive_message(
            self.user_id, text="Also, I reorganised my notes today.",
        )
        self.assertFalse(second["allowed"])
        self.assertEqual(second["reason"], "cooldown")
        self.assertGreater(second["retry_after_seconds"], 0)

    def test_new_external_event_bypasses_cooldown(self):
        server.can_send_proactive_message(self.user_id, text="Hope you are well.")
        event = server.can_send_proactive_message(
            self.user_id, text="New email from Sam: lunch tomorrow?",
            new_event=True,
        )
        self.assertTrue(event["allowed"], event)

    def test_duplicate_text_is_blocked(self):
        text = "I could tidy the shelf later if you want."
        self.assertTrue(server.can_send_proactive_message(self.user_id, text=text)["allowed"])
        duplicate = server.can_send_proactive_message(self.user_id, text=text)
        self.assertFalse(duplicate["allowed"])
        self.assertIn(duplicate["reason"], ("duplicate_message", "cooldown"))

    def test_allow_repeat_lets_a_fixed_issue_be_reported(self):
        text = "The mailbox login is rejected."
        self.assertTrue(server.can_send_proactive_message(self.user_id, text=text)["allowed"])
        again = server.can_send_proactive_message(
            self.user_id, text=text, allow_repeat=True,
        )
        self.assertTrue(again["allowed"], again)


if __name__ == "__main__":
    unittest.main()
