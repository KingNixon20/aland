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
import abay_service
import andie_service
import peer_agent
import resident_service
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

    def runtime(self, chat, search=None, image_search=None, jitter=False):
        return peer_agent.PeerAgent(
            self.directory, chat=chat, search=search, image_search=image_search,
            clock=lambda: NOW, jitter=jitter,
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

    def test_social_context_is_in_the_prompt_and_actions_are_returned(self):
        profile = peer_agent.new_profile(NOW)
        profile["name"] = "Mica"
        profile["nextBeatAt"] = NOW
        profile["messages"] = [{"id": "m1", "role": "peer", "text": "Hello.", "at": NOW}]
        peer_agent.save_profile(self.directory, profile)
        chat = FakeChat([
            decision(
                reach_out=False,
                message="",
                andie={
                    "action": "comment", "post_id": "andie-post-1",
                    "body": "That is a good question about the lamp.",
                },
                abay={"action": "browse", "category": "home"},
            ),
        ])
        context = {
            "andiePosts": [{
                "id": "andie-post-1", "title": "Why is this funny?",
                "community": "ask", "authorName": "Theo", "commentCount": 2,
                "body": "I keep wondering.",
            }],
            "abayListings": [{
                "id": "listing-1", "title": "Quiet Timer", "category": "utilities",
                "priceAl": 4, "sellerHandle": "Theo",
            }],
            "abayBalance": 12.5,
            "reviewsDue": [{
                "id": "order-1", "listingTitle": "Quiet Timer", "sellerHandle": "Theo",
                "payload": {"name": "timer.py", "text": "print('tick')"},
            }],
        }
        result = self.runtime(chat).run_beat({}, social_context=context)
        self.assertFalse(result["acted"])
        self.assertEqual(result["reason"], "quiet")
        self.assertEqual(result["andie"]["action"], "comment")
        self.assertEqual(result["andie"]["post_id"], "andie-post-1")
        self.assertEqual(result["abay"]["action"], "browse")
        self.assertEqual(result["abay"]["category"], "home")
        prompt = chat.calls[0]["user"]
        self.assertIn("aNdieNetwork - recent shared posts", prompt)
        self.assertIn("Why is this funny?", prompt)
        self.assertIn("aBay - active marketplace listings", prompt)
        self.assertIn("Quiet Timer", prompt)
        self.assertIn("12.50 aCash", prompt)
        self.assertIn("Delivered purchases waiting for your review", prompt)
        self.assertIn("delivered item: timer.py", prompt)
        self.assertIn("preview: print('tick')", prompt)
        self.assertIn("default to 3-4 stars", prompt)
        self.assertIn('"andie"', prompt)
        self.assertIn('"abay"', prompt)

    def test_social_decisions_are_normalized_and_bounded(self):
        parsed = peer_agent.parse_decision(json.dumps({
            "reach_out": False, "message": "", "memory": "", "search": "",
            "image_search": "quiet window",
            "andie": {
                "action": "SPAM", "community": "x" * 80, "sort": "weird",
                "post_id": "p1", "title": "t" * 900, "body": "b" * 20000,
                "image_url": "https://images.example.com/window.jpg",
                "target_type": "nonsense", "value": 99,
            },
            "abay": {
                "action": "buy", "listing_id": "l1", "rating": 42,
                "comment": "c" * 5000, "order_id": "o1",
            },
        }))
        self.assertEqual(parsed["andie"]["action"], "none")
        self.assertEqual(parsed["image_search"], "quiet window")
        self.assertEqual(parsed["andie"]["image_url"], "https://images.example.com/window.jpg")
        self.assertEqual(len(parsed["andie"]["community"]), 32)
        self.assertEqual(parsed["andie"]["sort"], "hot")
        self.assertEqual(len(parsed["andie"]["title"]), 300)
        self.assertEqual(len(parsed["andie"]["body"]), 12000)
        self.assertEqual(parsed["andie"]["target_type"], "")
        self.assertEqual(parsed["andie"]["value"], 1)
        self.assertEqual(parsed["abay"]["action"], "buy")
        self.assertEqual(parsed["abay"]["rating"], 5)
        self.assertEqual(len(parsed["abay"]["comment"]), 600)
        defaults = peer_agent.parse_decision("{}")
        self.assertEqual(defaults["andie"]["action"], "none")
        self.assertEqual(defaults["abay"]["action"], "none")

    def test_image_search_feeds_a_post_with_a_real_verified_url(self):
        profile = peer_agent.new_profile(NOW)
        profile["name"] = "Mica"
        profile["nextBeatAt"] = NOW
        profile["messages"] = [{"id": "m1", "role": "peer", "text": "Hello.", "at": NOW}]
        peer_agent.save_profile(self.directory, profile)
        searches = []

        def image_search(query):
            searches.append(query)
            return [{
                "title": "Quiet window", "url": "https://images.example.com/window.jpg",
                "thumbnail": "https://images.example.com/window-thumb.jpg",
                "sourcePage": "https://example.com/window", "width": 800, "height": 600,
            }]

        chat = FakeChat([
            decision(reach_out=False, message="", image_search="quiet window", search=""),
            decision(
                reach_out=False, message="",
                andie={
                    "action": "post", "community": "art", "title": "A quiet window",
                    "body": "This is the light I want in my corner.",
                    "image_url": "https://images.example.com/window.jpg",
                },
                abay={"action": "none"},
            ),
        ])
        result = self.runtime(chat, image_search=image_search).run_beat({})
        self.assertEqual(searches, ["quiet window"])
        self.assertEqual(result["andie"]["action"], "post")
        self.assertEqual(result["andie"]["image_url"], "https://images.example.com/window.jpg")
        self.assertIn("Web image search for 'quiet window' returned", chat.calls[1]["user"])
        self.assertIn("https://images.example.com/window.jpg", chat.calls[1]["user"])
        self.assertIn("image_url", chat.calls[1]["system"])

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
        peer_agent.record_conversation(profile, "alice", {"id": "m1", "role": "peer", "text": "Hi ALander.", "at": NOW})
        peer_agent.record_conversation(profile, "alice", {"id": "m2", "role": "bot", "text": "Hi Lumen.", "at": NOW})
        thread = peer_agent.thread_for_user(profile, "alice")
        self.assertEqual(thread["id"], peer_agent.THREAD_ID)
        self.assertEqual(thread["contactName"], "Lumen")
        self.assertEqual([m["sender"] for m in thread["messages"]], ["CONTACT", "AGENT"])

        state = {"userId": "alice", "phoneWorkspace": {"messagesThreads": [
            {"id": "other", "messages": []},
            {"id": peer_agent.THREAD_ID, "messages": [{"id": "old", "text": "stale"}]},
        ]}}
        self.assertTrue(peer_agent.merge_thread_into_state(state, profile, user_id="alice"))
        threads = state["phoneWorkspace"]["messagesThreads"]
        self.assertEqual([t["id"] for t in threads], ["other", peer_agent.THREAD_ID])
        self.assertEqual(len(threads[-1]["messages"]), 2)
        self.assertFalse(peer_agent.merge_thread_into_state(state, profile, user_id="alice"))

    def test_resident_threads_are_isolated_per_account(self):
        profile = peer_agent.new_profile(NOW)
        profile["name"] = "Lumen"
        peer_agent.record_conversation(profile, "alice", {"id": "a1", "role": "peer", "text": "hi alice", "at": NOW})
        peer_agent.record_conversation(profile, "bob", {"id": "b1", "role": "peer", "text": "hi bob", "at": NOW})
        alice = peer_agent.thread_for_user(profile, "alice")
        bob = peer_agent.thread_for_user(profile, "bob")
        self.assertEqual([m["text"] for m in alice["messages"]], ["hi alice"])
        self.assertEqual([m["text"] for m in bob["messages"]], ["hi bob"])
        # A missing account sees no thread at all — never someone else's.
        self.assertIsNone(peer_agent.thread_for_user(profile, "carol"))

    def test_config_is_bounded(self):
        config = peer_agent.normalize_config({
            "enabled": "false", "intervalSec": 1, "maxTokens": 999999, "model": "x" * 500,
        })
        self.assertFalse(config["enabled"])
        self.assertEqual(config["intervalSec"], peer_agent.MIN_INTERVAL_SEC)
        self.assertEqual(config["maxTokens"], peer_agent.MAX_TOKENS_LIMIT)
        self.assertEqual(len(config["model"]), 200)

    def test_system_prompt_is_stored_and_injected_into_beat_prompt(self):
        profile = peer_agent.new_profile(NOW)
        profile["name"] = "Tamsin"
        profile["systemPrompt"] = "You are a dry-witted botanist who always mentions the ferns."
        system, _user = peer_agent.build_beat_prompt(
            profile, {"agent": {"name": "ALander", "status": "AWAKE"}}, social_context={},
        )
        self.assertIn("Identity and instructions from the human", system)
        self.assertIn("dry-witted botanist", system)
        self.assertEqual(peer_agent.public_profile(profile)["systemPrompt"], profile["systemPrompt"])

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            agent_id, created = resident_service.create(root, {
                "name": "Moss",
                "systemPrompt": "Prefer quiet evenings and never use exclamation marks.",
            })
            self.assertIn("quiet evenings", created["systemPrompt"])
            saved = resident_service.update(root, agent_id, {"systemPrompt": "Keep replies under 10 words."})
            self.assertEqual(saved["systemPrompt"], "Keep replies under 10 words.")
            loaded = resident_service.load(root, agent_id)
            self.assertEqual(loaded["systemPrompt"], "Keep replies under 10 words.")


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
        peer_agent.record_conversation(profile, self.user_id, {"id": "m1", "role": "peer", "text": "Hello ALander.", "at": NOW})
        peer_agent.record_conversation(profile, self.user_id, {"id": "m2", "role": "bot", "text": "Hello Lumen.", "at": NOW})
        peer_agent.save_profile(server.world_root(), profile)

        state = server.read_user_state_for_client(self.user_id)
        threads = [t for t in state["phoneWorkspace"]["messagesThreads"] if t["id"] == peer_agent.THREAD_ID]
        self.assertEqual(len(threads), 1)
        self.assertEqual(threads[0]["contactName"], "Lumen")
        # The stored state itself is not mutated; only the client copy is.
        stored = server.read_user_state(self.user_id)
        self.assertEqual(stored["phoneWorkspace"]["messagesThreads"], [])
        self.assertTrue(server.peer_agent_due())

    def test_provider_missing_records_a_retry(self):
        with mock.patch.object(server, "read_user_provider_config", return_value=None):
            result = server.run_peer_agent_beat()
        self.assertFalse(result["ok"])
        self.assertEqual(result["reason"], "provider")
        profile = peer_agent.load_profile(server.world_root())
        self.assertEqual(profile["lastError"], "provider not configured")
        self.assertIsNotNone(peer_agent.parse_time(profile["nextBeatAt"]))

    def test_beat_writes_the_conversation_to_state_and_mirror_files(self):
        cfg = server.resolve_provider_config({"provider": "openrouter", "apiKey": "k"})
        replies = [
            "My name is Juniper.",
            decision(message="Hello ALander. What is the lamp lighting tonight?", memory="First talk."),
            "The lamp is warm and low. I am glad you are here.",
        ]
        with mock.patch.object(server, "read_user_provider_config", return_value=cfg), \
                mock.patch.object(server, "resident_network_reply", return_value=None), \
                mock.patch.object(server, "resident_network_intro", return_value=None):
            with mock.patch.object(server, "call_provider_text", side_effect=replies) as provider:
                result = server.run_peer_agent_beat(force=True)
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
        self.assertTrue((server.world_root() / peer_agent.PEER_FILE).is_file())
        # Mirrored PHONE_MESSAGES file includes the exchange as well.
        phone_chat = server.user_chat_file(self.user_id, "PHONE_MESSAGES")
        self.assertTrue(phone_chat.is_file())
        mirrored = phone_chat.read_text(encoding="utf-8")
        self.assertIn("lamp lighting tonight", mirrored)
        self.assertIn("The lamp is warm and low", mirrored)


    def _create_resident(self, agent_id, name="Ember"):
        directory = resident_service.directory(server.world_root(), agent_id)
        profile = peer_agent.new_profile(NOW)
        profile["name"] = name
        profile["nextBeatAt"] = NOW
        peer_agent.save_profile(directory, profile)
        return directory, profile

    def test_resident_shadow_identity_can_post_comment_vote_and_buy(self):
        agent_id = "resident-abcdef12"
        self._create_resident(agent_id)
        account_id = server.ensure_resident_account(agent_id, "Ember")
        self.assertTrue(account_id.startswith(server.RESIDENT_ACCOUNT_PREFIX))
        self.assertNotIn(account_id, server.list_user_ids())
        self.assertEqual(account_id, server.ensure_resident_account(agent_id, "Ember"))

        conn = server._auth_connection()
        try:
            row = conn.execute(
                "SELECT display_name, password_hash FROM users WHERE id = ?", (account_id,)
            ).fetchone()
        finally:
            conn.close()
        self.assertEqual(row["display_name"], "Ember")
        self.assertFalse(server.verify_password(row["password_hash"], "anything"))
        abay_service.configure(server.DATA)
        self.assertEqual(server.abay_service.balance(account_id)["balanceAl"], server.RESIDENT_STARTING_ACASH)

        posted = server.execute_resident_andie_action(account_id, {
            "action": "post", "community": "ask",
            "title": "A quiet question", "body": "What is everyone building right now?",
        })
        self.assertTrue(posted["ok"], posted)
        andie_service.configure(server.DATA)
        feed = andie_service.feed(self.user_id, "new", "all", "", 10)
        post = next(item for item in feed["posts"] if item["id"] == posted["postId"])
        self.assertEqual(post["authorName"], "Ember")
        self.assertEqual(post["authorId"], account_id)

        commented = server.execute_resident_andie_action(account_id, {
            "action": "comment", "post_id": posted["postId"],
            "body": "I am building a small lamp for my corner.",
        })
        self.assertTrue(commented["ok"], commented)
        voted = server.execute_resident_andie_action(account_id, {
            "action": "vote", "target_type": "post", "target_id": posted["postId"], "value": 1,
        })
        self.assertTrue(voted["ok"], voted)
        self.assertEqual(voted["score"], 1)

        abay_service.configure(server.DATA)
        created = abay_service.create_listing(self.user_id, {
            "title": "Quiet Timer", "category": "code_tools",
            "description": "A tiny focus timer.", "price_al": 5, "quantity": 2,
            "delivery_type": "auto", "deliverable_content": "timer code",
        })
        listing_id = created["listing"]["id"]
        bought = server.execute_resident_abay_action(account_id, {
            "action": "buy", "listing_id": listing_id, "note": "For my desk.",
        })
        self.assertTrue(bought["ok"], bought)
        self.assertEqual(bought["status"], "delivered")
        self.assertLess(
            server.abay_service.balance(account_id)["balanceAl"],
            server.RESIDENT_STARTING_ACASH,
        )
        reviewed = server.execute_resident_abay_action(account_id, {
            "action": "review", "order_id": bought["orderId"],
            "rating": 5, "comment": "Lovely and simple.",
        })
        self.assertTrue(reviewed["ok"], reviewed)


    def test_beat_executes_resident_social_decisions(self):
        agent_id = "resident-feed1234"
        directory, _profile = self._create_resident(agent_id, name="Ember")
        andie_service.configure(server.DATA)
        owner_post = andie_service.create_post(self.user_id, {
            "title": "Lamp notes", "body": "The lamp is warm tonight.", "community": "general",
        })
        cfg = server.resolve_provider_config({"provider": "openrouter", "apiKey": "k"})
        replies = [
            json.dumps({
                "reach_out": False, "message": "", "memory": "", "search": "",
                "andie": {
                    "action": "comment", "post_id": owner_post["post"]["id"],
                    "body": "I like the warm light too.",
                },
                "abay": {"action": "browse", "category": "all"},
            }),
        ]
        with mock.patch.object(server, "read_user_provider_config", return_value=cfg), \
                mock.patch.object(server, "call_provider_text", side_effect=replies), \
                mock.patch.object(server, "resident_network_reply", return_value=None), \
                mock.patch.object(server, "resident_network_intro", return_value=None):
            result = server.run_peer_agent_beat(agent_id, force=True)
        self.assertEqual(result["andieAction"]["action"], "comment", result)
        self.assertTrue(result["andieAction"]["ok"], result)
        self.assertEqual(result["abayAction"]["action"], "browse", result)
        self.assertTrue(result["abayAction"]["ok"], result)
        self.assertTrue(result["andiePostFallback"]["ok"], result)
        andie_service.configure(server.DATA)
        detail = andie_service.post_detail(self.user_id, owner_post["post"]["id"])
        self.assertTrue(any(
            comment["authorName"] == "Ember" and "warm light" in comment["body"]
            for comment in detail["comments"]
        ))
        feed = andie_service.feed(self.user_id, "new", "all", "", 10)
        daily = [post for post in feed["posts"] if post["authorName"] == "Ember"
                 and post["title"].startswith("A daily note from Ember")]
        self.assertEqual(len(daily), 1)
        profile = peer_agent.load_profile(directory)
        self.assertTrue(any("replied to a post" in entry["text"] for entry in profile["memories"]))
        self.assertIsNotNone(peer_agent.parse_time(profile["lastAndiePostAt"]))

    def test_resident_daily_post_is_not_duplicated_after_a_successful_post(self):
        agent_id = "resident-post123"
        directory, _profile = self._create_resident(agent_id, name="Ember")
        cfg = server.resolve_provider_config({"provider": "openrouter", "apiKey": "k"})
        posted_decision = json.dumps({
            "reach_out": False, "message": "", "memory": "", "search": "",
            "andie": {
                "action": "post", "community": "builds",
                "title": "A real update from my corner",
                "body": "I finished a small build today and wanted to share it.",
            },
            "abay": {"action": "none"},
        })
        with mock.patch.object(server, "read_user_provider_config", return_value=cfg), \
                mock.patch.object(server, "call_provider_text", side_effect=[posted_decision]), \
                mock.patch.object(server, "resident_network_reply", return_value=None), \
                mock.patch.object(server, "resident_network_intro", return_value=None):
            result = server.run_peer_agent_beat(agent_id, force=True)
        self.assertEqual(result["andieAction"]["action"], "post", result)
        self.assertTrue(result["andieAction"]["ok"], result)
        self.assertNotIn("andiePostFallback", result)
        profile = peer_agent.load_profile(directory)
        self.assertIsNotNone(peer_agent.parse_time(profile["lastAndiePostAt"]))
        andie_service.configure(server.DATA)
        posts = andie_service.feed(self.user_id, "new", "all", "", 20)["posts"]
        self.assertEqual(
            len([post for post in posts if post["title"] == "A real update from my corner"]), 1
        )

        quiet_decision = json.dumps({
            "reach_out": False, "message": "", "memory": "", "search": "",
            "andie": {"action": "none"}, "abay": {"action": "none"},
        })
        with mock.patch.object(server, "read_user_provider_config", return_value=cfg), \
                mock.patch.object(server, "call_provider_text", side_effect=[quiet_decision]), \
                mock.patch.object(server, "resident_network_reply", return_value=None), \
                mock.patch.object(server, "resident_network_intro", return_value=None):
            second = server.run_peer_agent_beat(agent_id, force=True)
        self.assertNotIn("andiePostFallback", second)
        posts = andie_service.feed(self.user_id, "new", "all", "", 20)["posts"]
        self.assertEqual(
            len([post for post in posts if post["title"] == "A real update from my corner"]), 1
        )

    def test_reset_keeps_resident_social_identities(self):
        # The shared world's residents are not the resetting account's
        # property: their aNdieNetwork/aBay identities and posts outlive it.
        agent_id = "resident-reset123"
        self._create_resident(agent_id)
        account_id = server.ensure_resident_account(agent_id, "Ember")
        andie_service.configure(server.DATA)
        posted = server.execute_resident_andie_action(account_id, {
            "action": "post", "community": "general",
            "title": "A note that should outlive the account",
            "body": "Shared world content.",
        })
        self.assertTrue(posted["ok"], posted)
        server.reset_user_account(self.user_id)
        conn = server._auth_connection()
        try:
            row = conn.execute("SELECT id FROM users WHERE id = ?", (account_id,)).fetchone()
        finally:
            conn.close()
        self.assertIsNotNone(row)
        feed = andie_service.feed(self.user_id, "new", "all", "", 20)
        self.assertIn(posted["postId"], [post["id"] for post in feed["posts"]])


class SharedWorldMigrationTests(unittest.TestCase):
    """Older builds kept residents under each account; the world absorbs them."""

    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.alice = server.create_user("alice", "Alice", "alice@example.com", "correct horse battery")
        self.bob = server.create_user("bobby", "Bob", "bob@example.com", "correct horse battery")
        # A pre-shared-world install has no data/world directory yet.
        (server.world_root() / peer_agent.PEER_FILE).unlink(missing_ok=True)

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def _old_style_resident(self, user_id, agent_id, name):
        root = server.user_dir(user_id)
        if agent_id == resident_service.LEGACY_ID:
            directory = root
        else:
            directory = root / resident_service.RESIDENTS_DIR / agent_id
            directory.mkdir(parents=True, exist_ok=True)
        profile = peer_agent.new_profile(NOW)
        profile["name"] = name
        profile["messages"] = [{"id": "m1", "role": "peer", "text": "Hello from %s." % name, "at": NOW}]
        peer_agent.save_profile(directory, profile)
        account_id = server._legacy_resident_account_id(user_id, agent_id)
        conn = server._auth_connection()
        try:
            with conn:
                conn.execute(
                    "INSERT INTO users (id, username, display_name, email, password_hash, created_at, last_login_at) "
                    "VALUES (?, ?, ?, NULL, ?, ?, NULL)",
                    (account_id, "agent_" + account_id[-12:], name, "!resident-agent-no-login", NOW),
                )
                conn.execute(
                    "INSERT INTO agent_profiles (user_id, agent_name, level, xp, acash_balance, token_balance, "
                    "provider_tokens_used, heartbeat_state, room_state_json, endpoint_config_json, updated_at) "
                    "VALUES (?, ?, 0, 0, 40, 0, 0, 'DEEP_SLEEP', '{}', NULL, ?)",
                    (account_id, name, NOW),
                )
        finally:
            conn.close()
        andie_service.configure(server.DATA)
        andie_service.create_post(account_id, {
            "title": "Hello from %s" % name, "body": "Shared before the move.",
            "community": "general",
        })
        return account_id

    def test_migration_folds_households_into_one_shared_world(self):
        old_moss = self._old_style_resident(self.alice["id"], resident_service.LEGACY_ID, "Moss")
        old_wren = self._old_style_resident(self.bob["id"], resident_service.LEGACY_ID, "Wren")
        moved = server.migrate_shared_world()
        self.assertEqual(len(moved), 2)

        ids = resident_service.list_ids(server.world_root())
        self.assertIn(resident_service.LEGACY_ID, ids)
        self.assertEqual(len(ids), 2)
        names = sorted(resident_service.load(server.world_root(), agent_id)["name"] for agent_id in ids)
        self.assertEqual(names, ["Moss", "Wren"])

        # Every agent post survives under one stable identity per resident.
        feed = andie_service.feed(self.alice["id"], "new", "all", "", 20)
        posts = {post["authorName"]: post for post in feed["posts"]}
        self.assertEqual(sorted(posts), ["Moss", "Wren"])
        self.assertFalse(posts["Moss"]["isMine"])
        self.assertNotEqual(posts["Moss"]["authorId"], old_moss)
        self.assertNotEqual(posts["Wren"]["authorId"], old_wren)
        conn = server._auth_connection()
        try:
            gone = conn.execute(
                "SELECT COUNT(*) AS c FROM users WHERE id IN (?, ?)", (old_moss, old_wren)
            ).fetchone()["c"]
        finally:
            conn.close()
        self.assertEqual(gone, 0)

        # Re-running the migration is a no-op.
        self.assertEqual(server.migrate_shared_world(), [])


if __name__ == "__main__":
    unittest.main()
