"""SQLite chat persistence tests. Run: python3 tests/test_chat_store.py"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server


class ChatStoreTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_messages_are_saved_to_a_database_file(self):
        result = server.save_chat_messages({
            "userId": "alice",
            "threadId": "main",
            "messages": [
                {
                    "id": "m1", "role": "user", "text": "Hello", "createdAt": "2026-01-01T00:00:01Z",
                    "status": "REPLIED", "quote": {"text": "earlier"},
                },
                {
                    "id": "m2", "role": "agent", "text": "Hi there", "createdAt": "2026-01-01T00:00:02Z",
                    "status": "SENT", "revealAt": "2026-01-01T00:00:03Z", "unread": True,
                    "tokens": 12, "tokenSource": "provider",
                },
            ],
        })
        self.assertEqual(result["saved"], 2)
        self.assertTrue((server.DATA / server.CHAT_DB_NAME).is_file())

        stored = server.list_chat_messages("alice", "main")
        self.assertEqual([message["id"] for message in stored["messages"]], ["m1", "m2"])
        self.assertEqual(stored["messages"][0]["quote"], {"text": "earlier"})
        self.assertEqual(stored["messages"][1]["revealAt"], "2026-01-01T00:00:03Z")
        self.assertTrue(stored["messages"][1]["unread"])
        self.assertEqual(stored["messages"][1]["tokens"], 12)

    def test_saving_the_same_message_upserts_it(self):
        server.save_chat_messages({"messages": [
            {"id": "m1", "role": "user", "text": "First", "createdAt": "2026-01-01T00:00:01Z"},
        ]})
        server.save_chat_messages({"messages": [
            {"id": "m1", "role": "user", "text": "Edited", "createdAt": "2026-01-01T00:00:01Z", "status": "READ"},
        ]})
        stored = server.list_chat_messages()
        self.assertEqual(len(stored["messages"]), 1)
        self.assertEqual(stored["messages"][0]["text"], "Edited")
        self.assertEqual(stored["messages"][0]["status"], "READ")

    def test_retry_count_round_trips_and_defaults_to_zero(self):
        # A claimed note records its automatic-retry count; a fresh message
        # with no retryCount reads back without the field (default 0).
        server.save_chat_messages({"messages": [
            {"id": "r1", "role": "user", "text": "Make a plant sim",
             "createdAt": "2026-01-01T00:00:01Z", "status": "READ",
             "retryCount": 1},
            {"id": "r2", "role": "user", "text": "Hello",
             "createdAt": "2026-01-01T00:00:02Z", "status": "SENT"},
        ]})
        stored = {m["id"]: m for m in server.list_chat_messages()["messages"]}
        self.assertEqual(stored["r1"].get("retryCount"), 1)
        self.assertNotIn("retryCount", stored["r2"], "default 0 is omitted")

        # An upsert bumps the retry count for the same message id.
        server.save_chat_messages({"messages": [
            {"id": "r1", "role": "user", "text": "Make a plant sim",
             "createdAt": "2026-01-01T00:00:01Z", "status": "READ",
             "retryCount": 2},
        ]})
        stored = {m["id"]: m for m in server.list_chat_messages()["messages"]}
        self.assertEqual(stored["r1"].get("retryCount"), 2)

    def test_retry_count_column_exists_and_is_idempotent(self):
        # The schema exposes retry_count, and opening an older database adds
        # the column without failing.
        conn = server._chat_connection()
        try:
            columns = {row["name"] for row in conn.execute("PRAGMA table_info(chat_messages)")}
        finally:
            conn.close()
        self.assertIn("retry_count", columns)
        # Opening again (column already present) must not raise.
        conn = server._chat_connection()
        conn.close()

    def test_users_and_threads_are_isolated(self):
        message = lambda message_id, text: {
            "id": message_id, "role": "user", "text": text,
            "createdAt": "2026-01-01T00:00:01Z",
        }
        server.save_chat_messages({"userId": "alice", "threadId": "main", "messages": [message("a1", "alice main")]})
        server.save_chat_messages({"userId": "alice", "threadId": "side", "messages": [message("a2", "alice side")]})
        server.save_chat_messages({"userId": "bob", "threadId": "main", "messages": [message("b1", "bob main")]})

        alice = server.list_chat_messages("alice", "main")["messages"]
        bob = server.list_chat_messages("bob", "main")["messages"]
        self.assertEqual([entry["text"] for entry in alice], ["alice main"])
        self.assertEqual([entry["text"] for entry in bob], ["bob main"])

    def test_attachment_only_messages_are_saved(self):
        server.save_chat_messages({"messages": [{
            "id": "m1", "role": "user", "text": "", "createdAt": "2026-01-01T00:00:01Z",
            "attachment": {"type": "card", "label": "a small tag"},
        }]})
        stored = server.list_chat_messages()["messages"]
        self.assertEqual(len(stored), 1)
        self.assertEqual(stored[0]["attachment"]["label"], "a small tag")

    def test_invalid_messages_are_rejected(self):
        with self.assertRaises(ValueError):
            server.save_chat_messages({"messages": [{"id": "", "role": "agent", "text": ""}]})
        with self.assertRaises(ValueError):
            server.save_chat_messages({"messages": "not a list"})

    def test_clearing_a_thread_removes_only_that_thread(self):
        server.save_chat_messages({"userId": "alice", "threadId": "main", "messages": [
            {"id": "m1", "role": "user", "text": "one", "createdAt": "2026-01-01T00:00:01Z"},
        ]})
        server.save_chat_messages({"userId": "alice", "threadId": "side", "messages": [
            {"id": "m2", "role": "user", "text": "two", "createdAt": "2026-01-01T00:00:02Z"},
        ]})
        removed = server.delete_chat_messages("alice", "main")
        self.assertEqual(removed["removed"], 1)
        self.assertEqual(server.list_chat_messages("alice", "main")["messages"], [])
        self.assertEqual(len(server.list_chat_messages("alice", "side")["messages"]), 1)

    def test_state_saves_mirror_messages_into_the_database(self):
        server.write_saved_state({
            "agent": {"name": "ALander"},
            "messages": [
                {"id": "m1", "role": "agent", "text": "Saved with state", "createdAt": "2026-01-01T00:00:01Z"},
            ],
        })
        self.assertTrue((server.DATA / server.CHAT_DB_NAME).is_file())
        stored = server.list_chat_messages()
        self.assertEqual([message["text"] for message in stored["messages"]], ["Saved with state"])
        self.assertTrue((server.DATA / "state.json").is_file())
        self.assertEqual(json.loads((server.DATA / "state.json").read_text())["agent"]["name"], "ALander")

    def test_pseudo_tool_text_and_markup_are_stripped_before_saving(self):
        leaked = '<b>tool calls:</b>\n- decorate_room {itemId:"plant", action:"place"}\n- buy_akea_item {itemId:"vase"}'
        server.save_chat_messages({"messages": [
            {"id": "clean", "role": "agent", "text": "<b>All done.</b>", "createdAt": "2026-01-01T00:00:01Z"},
            {"id": "leak", "role": "agent", "text": leaked, "createdAt": "2026-01-01T00:00:02Z"},
        ]})
        stored = server.list_chat_messages()
        self.assertEqual([message["id"] for message in stored["messages"]], ["clean"])
        self.assertEqual(stored["messages"][0]["text"], "All done.")

    def test_sanitize_chat_text_keeps_plain_prose(self):
        self.assertEqual(
            server.sanitize_chat_text("I placed the plant next to the window."),
            "I placed the plant next to the window.",
        )
        self.assertEqual(server.sanitize_chat_text('- decorate_room {itemId:"plant", action:"place"}'), "")
        self.assertEqual(server.sanitize_chat_text('<b>tool calls:</b>\n- buy_akea_item {itemId:"vase"}'), "")


if __name__ == "__main__":
    unittest.main()
