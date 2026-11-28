"""Resident peer-agent tests.

Run: python3 tests/test_peer_agent.py
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import peer_agent
import server


NOW = "2026-01-01T12:00:00.000Z"


class FakeChat:
    def __init__(self, replies):
        self.replies = list(replies)
        self.calls = []

    def __call__(self, system, user, max_tokens=None):
        self.calls.append({"system": system, "user": user, "max_tokens": max_tokens})
        if not self.replies:
            return "{}"
        return self.replies.pop(0)


def decision(**overrides):
    payload = {"reach_out": True, "message": "Hello there.", "memory": "", "search": ""}
    payload.update(overrides)
    return json.dumps(payload)


class PeerAgentRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def runtime(self, chat, search=None, jitter=False):
        return peer_agent.PeerAgent(
            self.directory, chat=chat, search=search, clock=lambda: NOW, jitter=jitter,
        )

    def test_first_beat_picks_a_name_and_keeps_it(self):
        chat = FakeChat([
            "My name is Lumen.",
            decision(
                message="Hello ALander. I just woke up. What does the room look like today?",
                memory="I introduced myself to ALander.",
            ),
            "It is warm and a little cluttered. The lamp is on. What are you curious about?",
        ])
        bot_state = {
            "agent": {"name": "ALander", "status": "AWAKE"},
            "memories": [{"text": "I like the lamp"}],
            "messages": [
                {"role": "user", "text": "hi"},
                {"role": "agent", "text": "hello"},
            ],
            "room": {"items": [{"name": "chair"}]},
        }
        result = self.runtime(chat).run_beat(bot_state)
        self.assertTrue(result["acted"])
        self.assertEqual(result["name"], "Lumen")

        profile = peer_agent.load_profile(self.directory)
        self.assertEqual(profile["name"], "Lumen")
        self.assertEqual(profile["nameSource"], "chosen")
        self.assertEqual(profile["nameChosenAt"], NOW)
        self.assertEqual([m["role"] for m in profile["messages"]], ["peer", "bot"])
        self.assertIn("I chose the name Lumen", " ".join(m["text"] for m in profile["memories"]))
        self.assertGreater(peer_agent.parse_time(profile["nextBeatAt"]),
                           peer_agent.parse_time(profile["lastBeatAt"]))
        # The first call is naming, then the decision, then the ALander reply.
        self.assertEqual(len(chat.calls), 3)
        self.assertIn("separate being", chat.calls[0]["system"])
        self.assertIn("search_web", chat.calls[1]["system"])
        self.assertIn("You are ALander", chat.calls[2]["system"])

        # A later quiet beat must never rename the agent.
        quiet = FakeChat([decision(reach_out=False, message="", memory="The light was grey.")])
        quiet_result = self.runtime(quiet).run_beat(bot_state)
        self.assertFalse(quiet_result["acted"])
        self.assertEqual(quiet_result["reason"], "quiet")
        self.assertEqual(len(quiet.calls), 1)
        profile = peer_agent.load_profile(self.directory)
        self.assertEqual(profile["name"], "Lumen")
        self.assertEqual(len(profile["messages"]), 2)
        self.assertEqual(sum(1 for m in profile["memories"] if "chose the name" in m["text"]), 1)
        self.assertIn("The light was grey.", [m["text"] for m in profile["memories"]])

    def test_name_sanitizer(self):
        cases = {
            "Nova": "Nova",
            '"Juniper"': "Juniper",
            "My name is Mica.": "Mica",
            "call me sable": "Sable",
            "I'm Corin": "Corin",
            '{"name": "Orin"}': "Orin",
            "Wren\nI like the window.": "Wren",
            "1234": "",
            "": "",
        }
        for raw, expected in cases.items():
            self.assertEqual(peer_agent.sanitize_name(raw), expected, raw)

    def test_web_search_is_the_only_tool_used(self):
        profile = peer_agent.new_profile(NOW)
        profile["name"] = "Mica"
        profile["nextBeatAt"] = NOW
        profile["messages"] = [{"id": "m1", "role": "peer", "text": "Hello.", "at": NOW}]
        peer_agent.save_profile(self.directory, profile)

        searches = []

        def search(query):
            searches.append(query)
            return [{"title": "Weather", "snippet": "Rain all day", "url": "https://example.com"}]

        chat = FakeChat([
            decision(reach_out=False, message="", search="weather today"),
            decision(message="It rained where I am. Did it rain there too?", memory="Rain today."),
            "It did, a little. I kept the window open.",
        ])
        result = self.runtime(chat, search=search).run_beat({})
        self.assertTrue(result["acted"])
        self.assertEqual(searches, ["weather today"])
        self.assertIn("Rain all day", chat.calls[1]["user"])
        profile = peer_agent.load_profile(self.directory)
        self.assertEqual(len(profile["messages"]), 3)
        self.assertEqual(profile["messages"][-1]["role"], "bot")
        self.assertIn("Rain today.", [m["text"] for m in profile["memories"]])

    def test_disabled_peer_does_not_call_the_model(self):
        profile = peer_agent.new_profile(NOW)
        profile["name"] = "Vale"
        profile["config"] = {"enabled": False, "intervalSec": 3600, "maxTokens": 300, "model": ""}
        peer_agent.save_profile(self.directory, profile)
        chat = FakeChat([])
        result = self.runtime(chat).run_beat({})
        self.assertFalse(result["acted"])
        self.assertEqual(result["reason"], "disabled")
        self.assertEqual(chat.calls, [])
        profile = peer_agent.load_profile(self.directory)
        self.assertGreater(peer_agent.parse_time(profile["nextBeatAt"]), peer_agent.parse_time(NOW))

    def test_thread_builder_and_state_merge(self):
        profile = peer_agent.new_profile(NOW)
        profile["name"] = "Lumen"
        profile["messages"] = [
            {"id": "m1", "role": "peer", "text": "Hi ALander.", "at": NOW},
            {"id": "m2", "role": "bot", "text": "Hi Lumen.", "at": NOW},
        ]
        thread = peer_agent.thread_from_profile(profile)
        self.assertEqual(thread["id"], peer_agent.THREAD_ID)
        self.assertEqual(thread["contactName"], "Lumen")
        self.assertEqual([m["sender"] for m in thread["messages"]], ["CONTACT", "AGENT"])

        state = {"phoneWorkspace": {"messagesThreads": [
            {"id": "other", "messages": []},
            {"id": peer_agent.THREAD_ID, "messages": [{"id": "old", "text": "stale"}]},
        ]}}
        self.assertTrue(peer_agent.merge_thread_into_state(state, profile))
        threads = state["phoneWorkspace"]["messagesThreads"]
        self.assertEqual([t["id"] for t in threads], ["other", peer_agent.THREAD_ID])
        self.assertEqual(len(threads[-1]["messages"]), 2)
        self.assertFalse(peer_agent.merge_thread_into_state(state, profile))

    def test_config_is_bounded(self):
        config = peer_agent.normalize_config({
            "enabled": "false", "intervalSec": 1, "maxTokens": 999999, "model": "x" * 500,
        })
        self.assertFalse(config["enabled"])
        self.assertEqual(config["intervalSec"], peer_agent.MIN_INTERVAL_SEC)
        self.assertEqual(config["maxTokens"], peer_agent.MAX_TOKENS_LIMIT)
        self.assertEqual(len(config["model"]), 200)


class PeerAgentClientWiringTests(unittest.TestCase):
    def test_browser_polls_the_read_only_thread(self):
        root = Path(__file__).resolve().parent.parent
        sync = (root / "sync.js").read_text(encoding="utf-8")
        self.assertIn('"/api/peer-agent"', sync)
        self.assertIn("applyPeerThread", sync)
        self.assertIn("startPeerPolling", sync)
        phone = (root / "phone-os.js").read_text(encoding="utf-8")
        self.assertIn("function isResidentThread", phone)
        self.assertIn('"peer-agent"', phone)
        self.assertIn("Resident AI", phone)
        self.assertIn("read-only", phone)
        # The peer thread must never grow a composer in the phone UI.
        self.assertNotIn("data-peer-send", phone)


class PeerAgentServerTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user(
            "alice", "Alice", "alice@example.com", "correct horse battery",
        )
        self.user_id = self.user["id"]
        server.write_user_state(self.user_id, {
            "agent": {"name": "ALander", "status": "AWAKE"},
            "messages": [{
                "id": "home-1", "role": "user", "text": "hello",
                "createdAt": NOW, "status": "SENT",
            }],
            "memories": [{"text": "I like the lamp"}],
            "room": {"items": [{"name": "chair"}]},
            "phoneWorkspace": {"messagesThreads": []},
        })

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_client_state_always_carries_the_server_peer_thread(self):
        profile = peer_agent.new_profile(NOW)
        profile["name"] = "Lumen"
        profile["nextBeatAt"] = NOW
        profile["messages"] = [
            {"id": "m1", "role": "peer", "text": "Hello ALander.", "at": NOW},
            {"id": "m2", "role": "bot", "text": "Hello Lumen.", "at": NOW},
        ]
        peer_agent.save_profile(server.user_dir(self.user_id), profile)

        state = server.read_user_state_for_client(self.user_id)
        threads = [t for t in state["phoneWorkspace"]["messagesThreads"] if t["id"] == peer_agent.THREAD_ID]
        self.assertEqual(len(threads), 1)
        self.assertEqual(threads[0]["contactName"], "Lumen")
        # The stored state itself is not mutated; only the client copy is.
        stored = server.read_user_state(self.user_id)
        self.assertEqual(stored["phoneWorkspace"]["messagesThreads"], [])
        self.assertTrue(server.peer_agent_due(self.user_id))

    def test_provider_missing_records_a_retry(self):
        with mock.patch.object(server, "read_user_provider_config", return_value=None):
            result = server.run_peer_agent_beat(self.user_id)
        self.assertFalse(result["ok"])
        self.assertEqual(result["reason"], "provider")
        profile = peer_agent.load_profile(server.user_dir(self.user_id))
        self.assertEqual(profile["lastError"], "provider not configured")
        self.assertIsNotNone(peer_agent.parse_time(profile["nextBeatAt"]))

    def test_beat_writes_the_conversation_to_state_and_mirror_files(self):
        cfg = server.resolve_provider_config({"provider": "openrouter", "apiKey": "k"})
        replies = [
            "My name is Juniper.",
            decision(message="Hello ALander. What is the lamp lighting tonight?", memory="First talk."),
            "The lamp is warm and low. I am glad you are here.",
        ]
        with mock.patch.object(server, "read_user_provider_config", return_value=cfg):
            with mock.patch.object(server, "call_provider_text", side_effect=replies) as provider:
                result = server.run_peer_agent_beat(self.user_id, force=True)
        self.assertTrue(result["acted"], result)
        self.assertEqual(provider.call_count, 3)

        payload = server.peer_agent_payload(self.user_id)
        self.assertEqual(payload["peer"]["name"], "Juniper")
        self.assertNotIn("memories", payload["peer"])
        self.assertNotIn("messages", payload["peer"])
        self.assertEqual(payload["thread"]["contactRole"], "NPC")
        self.assertEqual(len(payload["thread"]["messages"]), 2)
        self.assertEqual([m["sender"] for m in payload["thread"]["messages"]], ["CONTACT", "AGENT"])

        state = server.read_user_state(self.user_id)
        threads = [t for t in state["phoneWorkspace"]["messagesThreads"] if t["id"] == peer_agent.THREAD_ID]
        self.assertEqual(len(threads), 1)
        self.assertEqual(threads[0]["contactName"], "Juniper")
        self.assertTrue((server.user_dir(self.user_id) / peer_agent.PEER_FILE).is_file())
        # Mirrored PHONE_MESSAGES file includes the exchange as well.
        phone_chat = server.user_chat_file(self.user_id, "PHONE_MESSAGES")
        self.assertTrue(phone_chat.is_file())
        mirrored = phone_chat.read_text(encoding="utf-8")
        self.assertIn("lamp lighting tonight", mirrored)
        self.assertIn("The lamp is warm and low", mirrored)


if __name__ == "__main__":
    unittest.main()
