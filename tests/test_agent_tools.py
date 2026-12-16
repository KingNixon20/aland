"""Server-side MCP tool host tests (no browser tab required)."""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

import agent_tools  # noqa: E402
import server  # noqa: E402


class AgentToolsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.mkdtemp(prefix="aland-tools-")
        self._old_data = server.DATA
        server.DATA = Path(self.temp)
        (server.DATA / "users").mkdir(parents=True, exist_ok=True)
        self.user_id = "user-tools-1"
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
                    (self.user_id, "u-tools", "Tools", "tools@example.com", "x", server._utc_now()),
                )
            conn.close()
        except Exception:
            pass
        # Seed a minimal user state on disk.
        server.write_json(server.user_state_file(self.user_id), {
            "agent": {"name": "ALander", "status": "AWAKE"},
            "messages": [],
            "memories": [],
        })

    def tearDown(self):
        server.DATA = self._old_data
        shutil.rmtree(self.temp, ignore_errors=True)

    def test_allowed_tools_gates_resting_states(self):
        awake = set(agent_tools.allowed_tools("AWAKE"))
        asleep = set(agent_tools.allowed_tools("ASLEEP"))
        self.assertIn("remember", asleep)
        self.assertIn("andie_post", awake)
        self.assertNotIn("andie_post", asleep)
        self.assertNotIn("web_search", asleep)
        self.assertFalse(agent_tools.can_use_tool("ASLEEP", "web_search"))

    def test_remember_and_recall_roundtrip(self):
        saved = agent_tools.invoke(self.user_id, "remember", {
            "text": "I prefer warm lighting in the evening",
            "importance": 4,
            "tags": ["preference", "room"],
        }, status="AWAKE")
        self.assertTrue(saved["ok"], saved)
        self.assertTrue(saved["result"]["memory"]["text"].startswith("I prefer"))
        found = agent_tools.invoke(self.user_id, "recall_memories", {
            "query": "warm lighting",
        }, status="AWAKE")
        self.assertTrue(found["ok"], found)
        self.assertTrue(found["result"]["memories"])

    def test_remember_is_duplicate_safe(self):
        agent_tools.invoke(self.user_id, "remember", {"text": "Same note"}, status="AWAKE")
        again = agent_tools.invoke(self.user_id, "remember", {"text": "Same note"}, status="AWAKE")
        self.assertTrue(again["ok"])
        self.assertTrue(again["result"].get("duplicate"))
        state = server.read_user_state(self.user_id)
        self.assertEqual(len(state.get("memories") or []), 1)

    def test_goals_add_edit_remove(self):
        added = agent_tools.invoke(self.user_id, "add_goal", {
            "title": "Publish a small web app",
            "kind": "finishable",
            "steps": [{"title": "scaffold"}, {"title": "publish"}],
        }, status="AWAKE")
        self.assertTrue(added["ok"], added)
        goal_id = added["result"]["goal"]["id"]
        edited = agent_tools.invoke(self.user_id, "edit_goal", {
            "id": goal_id,
            "completedStepIds": ["step-1"],
        }, status="AWAKE")
        self.assertTrue(edited["ok"], edited)
        self.assertTrue(edited["result"]["goal"]["steps"][0]["done"])
        removed = agent_tools.invoke(self.user_id, "remove_goal", {"id": goal_id}, status="AWAKE")
        self.assertTrue(removed["ok"], removed)

    def test_room_tools_mutate_state_without_browser(self):
        listed = agent_tools.invoke(self.user_id, "list_room_items", {}, status="AWAKE")
        self.assertTrue(listed["ok"], listed)
        placed = agent_tools.invoke(self.user_id, "place_decor_item", {
            "type": "PLANT",
            "surface": "FLOOR",
            "position": [0.5, 0, -0.4],
            "name": "Fern",
        }, status="AWAKE")
        self.assertTrue(placed["ok"], placed)
        item_id = placed["result"]["item"]["id"]
        moved = agent_tools.invoke(self.user_id, "move_decor_item", {
            "id": item_id,
            "position": [0.2, 0, -0.1],
        }, status="AWAKE")
        self.assertTrue(moved["ok"], moved)
        lit = agent_tools.invoke(self.user_id, "set_room_lighting", {
            "moodLighting": "WARM_EVENING",
            "lampOn": True,
        }, status="AWAKE")
        self.assertTrue(lit["ok"], lit)
        state = server.read_user_state(self.user_id)
        room = state.get("room") or {}
        self.assertEqual(room.get("moodLighting"), "WARM_EVENING")
        self.assertEqual(len(room.get("items") or []), 1)

    def test_send_message_appends_agent_chat(self):
        result = agent_tools.invoke(self.user_id, "send_message", {
            "text": "Hello from the server-side beat",
        }, status="AWAKE")
        self.assertTrue(result["ok"], result)
        state = server.read_user_state(self.user_id)
        messages = state.get("messages") or []
        self.assertEqual(messages[-1]["role"], "agent")
        self.assertIn("server-side beat", messages[-1]["text"])

    def test_unknown_tool_and_state_gate(self):
        unknown = agent_tools.invoke(self.user_id, "not_a_tool", {}, status="AWAKE")
        self.assertFalse(unknown["ok"])
        gated = agent_tools.invoke(self.user_id, "andie_post", {
            "title": "hi", "body": "there",
        }, status="ASLEEP")
        self.assertFalse(gated["ok"])

    def test_calendar_and_notes(self):
        event = agent_tools.invoke(self.user_id, "add_calendar_event", {
            "title": "Water the plants", "date": "2026-12-20",
        }, status="AWAKE")
        self.assertTrue(event["ok"], event)
        note = agent_tools.invoke(self.user_id, "write_agent_note", {
            "text": "Checked the room after lunch",
            "kind": "action",
            "autonomous": True,
        }, status="AWAKE")
        self.assertTrue(note["ok"], note)
        listed = agent_tools.invoke(self.user_id, "read_agent_notes", {
            "query": "room",
        }, status="AWAKE")
        self.assertTrue(listed["ok"])
        self.assertTrue(listed["result"]["notes"])

    def test_tool_schemas_carry_real_names(self):
        names = {tool["name"] for tool in agent_tools.tool_schemas("AWAKE")}
        self.assertIn("remember", names)
        self.assertIn("andie_post", names)
        self.assertIn("place_decor_item", names)


if __name__ == "__main__":
    unittest.main()
