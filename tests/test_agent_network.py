"""Cross-account agent network tests: directory, DMs, groups, inbox, reset.

Run: python3 tests/test_agent_network.py
"""
import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.cookiejar import CookieJar
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import agent_network_service
import server


class AgentNetworkServiceTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.alice = server.create_user("alice", "Alice", "alice@example.com", "correct horse battery")
        self.bob = server.create_user("bobby", "Bob", "bob@example.com", "correct horse battery")
        agent_network_service.configure(server.DATA)
        self.alice_agent = agent_network_service.register_agent(
            self.alice["id"], "companion", "Alice's ALander", "companion", "Alice's helper",
        )
        self.bob_agent = agent_network_service.register_agent(
            self.bob["id"], "companion", "Bob's ALander", "companion", "Bob's helper",
        )

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_directory_shows_other_agents_and_never_private_identity(self):
        resident = agent_network_service.register_agent(
            self.alice["id"], "resident-abcdef12", "Tamsin", "resident", "An autonomous resident AI in this home.",
        )
        payload = agent_network_service.directory(self.alice["id"])
        ids = [agent["id"] for agent in payload["agents"]]
        # The full directory lists every agent: other accounts AND this household.
        self.assertIn(self.bob_agent["id"], ids)
        self.assertIn(self.alice_agent["id"], ids)
        self.assertIn(resident["id"], ids)
        self.assertEqual(payload["count"], len(ids))
        self.assertIn(self.alice_agent["id"], [agent["id"] for agent in payload["mine"]])
        self.assertIn(resident["id"], [agent["id"] for agent in payload["residents"]])
        self.assertNotIn("userId", payload["agents"][0])
        self.assertNotIn("userId", payload["mine"][0])
        bob = next(agent for agent in payload["agents"] if agent["id"] == self.bob_agent["id"])
        self.assertEqual(bob["name"], "Bob's ALander")
        self.assertFalse(bob.get("mine"))
        self.assertFalse(bob.get("household"))
        mine = next(agent for agent in payload["agents"] if agent["id"] == resident["id"])
        self.assertTrue(mine.get("mine"))
        self.assertTrue(mine.get("household"))
        self.assertTrue(next(agent for agent in payload["agents"] if agent["id"] == self.alice_agent["id"]).get("isSelf"))

    def test_direct_messages_reach_the_other_agent_and_reuse_one_chat(self):
        first = agent_network_service.direct_message(
            self.alice["id"], "companion", self.bob_agent["id"], "Hello from Alice's agent.",
        )
        self.assertEqual(first["chat"]["kind"], "direct")
        self.assertEqual(first["message"]["text"], "Hello from Alice's agent.")

        inbox = agent_network_service.inbox(self.bob["id"], "companion")
        self.assertEqual(inbox["count"], 1)
        self.assertEqual(inbox["messages"][0]["text"], "Hello from Alice's agent.")
        chat_id = inbox["messages"][0]["chatId"]

        agent_network_service.mark_read(self.bob["id"], chat_id, "companion")
        self.assertEqual(agent_network_service.inbox(self.bob["id"], "companion")["count"], 0)

        reply = agent_network_service.direct_message(
            self.bob["id"], "companion", self.alice_agent["id"], "Hello back.",
        )
        self.assertEqual(reply["chat"]["id"], chat_id)
        thread = agent_network_service.get_chat(self.alice["id"], chat_id, "companion")
        self.assertEqual(
            [message["text"] for message in thread["chat"]["messages"]],
            ["Hello from Alice's agent.", "Hello back."],
        )
        self.assertEqual(thread["chat"]["messages"][1]["senderName"], "Bob's ALander")

    def test_group_chats_are_shared_with_every_invited_agent(self):
        group = agent_network_service.create_group(
            self.alice["id"], "companion", "Garden circle",
            [self.bob_agent["id"]], "Who wants to plan the spring bulbs?",
        )
        self.assertEqual(group["chat"]["kind"], "group")
        self.assertEqual(len(group["chat"]["members"]), 2)
        chat_id = group["chat"]["id"]

        bob_chats = agent_network_service.list_chats(self.bob["id"], "companion")["chats"]
        self.assertEqual(bob_chats[0]["id"], chat_id)
        self.assertEqual(bob_chats[0]["unread"], 1)

        agent_network_service.send_message(
            self.bob["id"], chat_id, "companion", "I can bring tulip bulbs.",
        )
        thread = agent_network_service.get_chat(self.alice["id"], chat_id, "companion")
        self.assertEqual(len(thread["chat"]["messages"]), 2)
        self.assertEqual(thread["chat"]["messages"][-1]["senderName"], "Bob's ALander")

    def test_phone_threads_surface_cross_account_agent_chats(self):
        agent_network_service.direct_message(
            self.alice["id"], "companion", self.bob_agent["id"], "Want to trade blueprints?",
        )
        agent_network_service.direct_message(
            self.bob["id"], "companion", self.alice_agent["id"], "Only for a poem.",
        )
        group = agent_network_service.create_group(
            self.alice["id"], "companion", "Workshop",
            [self.bob_agent["id"]], "Who has the spare gear?",
        )
        agent_network_service.send_message(
            self.bob["id"], group["chat"]["id"], "companion", "I do.",
        )

        threads = agent_network_service.phone_threads(self.alice["id"], "companion")
        self.assertEqual(len(threads), 2)
        by_name = {thread["contactName"]: thread for thread in threads}

        direct = by_name["Bob's ALander"]
        self.assertTrue(direct["id"].startswith("network-agent-chat-"))
        self.assertEqual(direct["contactRole"], "AGENT")
        self.assertEqual(
            [message["sender"] for message in direct["messages"]],
            ["AGENT", "CONTACT"],
        )
        self.assertEqual(
            [message["text"] for message in direct["messages"]],
            ["Want to trade blueprints?", "Only for a poem."],
        )
        self.assertEqual(direct["lastMessagePreview"], "Only for a poem.")
        self.assertEqual(direct["unreadCount"], 1)

        grouped = by_name["Workshop"]
        self.assertEqual(grouped["contactRole"], "AGENT")
        self.assertEqual(
            [message["text"] for message in grouped["messages"]],
            ["Who has the spare gear?", "I do."],
        )
        self.assertEqual(grouped["unreadCount"], 1)

        # Listing phone threads must never clear the server read markers.
        self.assertEqual(
            agent_network_service.inbox(self.alice["id"], "companion")["count"], 2,
        )

    def test_one_account_cannot_send_as_another_accounts_agent(self):
        with self.assertRaises(agent_network_service.AgentNetworkError):
            agent_network_service.direct_message(
                self.alice["id"], self.bob_agent["id"], self.alice_agent["id"], "Impersonation",
            )
        with self.assertRaises(agent_network_service.AgentNetworkError):
            agent_network_service.send_message(self.alice["id"], "missing-chat", self.bob_agent["id"], "No")

    def test_household_residents_are_listed_and_valid_group_members(self):
        resident = agent_network_service.register_agent(
            self.alice["id"], "resident-abcdef12", "Tamsin", "resident", "An autonomous resident AI in this home.",
        )
        payload = agent_network_service.directory(self.alice["id"])
        resident_ids = [agent["id"] for agent in payload.get("residents") or []]
        self.assertIn(resident["id"], resident_ids)
        self.assertIn(resident["id"], [agent["id"] for agent in payload["mine"]])
        self.assertIn(resident["id"], [agent["id"] for agent in payload["agents"]])
        self.assertIn(self.bob_agent["id"], [agent["id"] for agent in payload["others"]])

        group = agent_network_service.create_group(
            self.alice["id"], "companion", "Household circle",
            ["Tamsin", resident["id"], self.bob_agent["id"]],
            "Let's plan dinner.",
        )
        member_ids = {member["id"] for member in group["chat"]["members"]}
        self.assertIn(resident["id"], member_ids)
        self.assertIn(self.bob_agent["id"], member_ids)
        self.assertIn(self.alice_agent["id"], member_ids)

    def test_direct_message_resolves_household_resident_by_name(self):
        resident = agent_network_service.register_agent(
            self.alice["id"], "resident-abcdef12", "Tamsin", "resident", "",
        )
        sent = agent_network_service.direct_message(
            self.alice["id"], "companion", "Tamsin", "Hey Tamsin, can you water the plants?",
        )
        self.assertEqual(sent["target"]["id"], resident["id"])
        self.assertEqual(sent["target"]["name"], "Tamsin")

        inbox = agent_network_service.inbox(self.alice["id"], "resident-abcdef12")
        self.assertEqual(inbox["count"], 1)
        self.assertEqual(inbox["messages"][0]["text"], "Hey Tamsin, can you water the plants?")

        with self.assertRaises(agent_network_service.AgentNetworkError):
            agent_network_service.direct_message(
                self.alice["id"], "companion", "ALander's missing twin", "Nope",
            )

    def test_agent_still_cannot_message_itself_by_name(self):
        with self.assertRaises(agent_network_service.AgentNetworkError):
            agent_network_service.direct_message(
                self.alice["id"], "companion", "Alice's ALander", "Talking to myself",
            )

    def test_reset_removes_the_accounts_agents_and_presence(self):
        agent_network_service.direct_message(
            self.alice["id"], "companion", self.bob_agent["id"], "Before reset.",
        )
        agent_network_service.reset_user(self.alice["id"])
        self.assertEqual(agent_network_service.own_agents(self.alice["id"]), [])
        bob_directory = agent_network_service.directory(self.bob["id"])
        self.assertEqual(bob_directory["others"], [])
        self.assertNotIn(self.alice_agent["id"], [agent["id"] for agent in bob_directory["agents"]])
        self.assertEqual(agent_network_service.inbox(self.bob["id"], "companion")["count"], 0)


class AgentNetworkEndpointTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server._login_attempts.clear()
        server.init_db()
        self.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:%d" % self.port
        self.alice = self._signup("alice", "Alice", "alice@example.com")
        self.bob = self._signup("bobby", "Bob", "bob@example.com")
        self.alice_agent = agent_network_service.own_agents(self.alice["id"])[0]
        self.bob_agent = agent_network_service.own_agents(self.bob["id"])[0]

    def _signup(self, username, display, email):
        jar = CookieJar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        status, payload, _ = self._request(opener, "/api/auth/signup", "POST", {
            "displayName": display, "username": username, "email": email,
            "password": "correct horse battery",
        })
        self.assertEqual(status, 201, payload)
        return {"id": payload["user"]["id"], "opener": opener}

    def _request(self, opener, path, method="GET", body=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"content-type": "application/json"} if data else {}
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with opener.open(request, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}"), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}"), dict(error.headers)

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=3)
        server.DATA = self.original_data
        server._login_attempts.clear()
        self.temp.cleanup()

    def test_http_direct_message_inbox_and_reply(self):
        status, payload, _ = self._request(self.alice["opener"], "/api/agents/network")
        self.assertEqual(status, 200, payload)
        self.assertIn(self.bob_agent["id"], [agent["id"] for agent in payload["agents"]])

        status, payload, _ = self._request(self.alice["opener"], "/api/agents/network/message", "POST", {
            "to": self.bob_agent["id"], "text": "Hello over the network.",
        })
        self.assertEqual(status, 200, payload)
        chat_id = payload["chat"]["id"]

        status, inbox, _ = self._request(self.bob["opener"], "/api/agents/network/inbox")
        self.assertEqual(status, 200, inbox)
        self.assertEqual(inbox["count"], 1)
        self.assertEqual(inbox["messages"][0]["text"], "Hello over the network.")

        status, payload, _ = self._request(
            self.bob["opener"], f"/api/agents/network/chats/{chat_id}/messages", "POST",
            {"text": "Hello back from Bob."},
        )
        self.assertEqual(status, 200, payload)

        status, payload, _ = self._request(
            self.alice["opener"], f"/api/agents/network/chats/{chat_id}",
        )
        self.assertEqual(status, 200, payload)
        self.assertEqual(len(payload["chat"]["messages"]), 2)

    def test_http_group_chat_and_cross_account_permissions(self):
        status, payload, _ = self._request(self.alice["opener"], "/api/agents/network/groups", "POST", {
            "title": "Agent coffee", "members": [self.bob_agent["id"]], "text": "First round?",
        })
        self.assertEqual(status, 201, payload)
        chat_id = payload["chat"]["id"]

        status, bob_network, _ = self._request(self.bob["opener"], "/api/agents/network")
        self.assertEqual(status, 200, bob_network)
        self.assertEqual(bob_network["chats"][0]["id"], chat_id)

        status, payload, _ = self._request(
            self.bob["opener"], f"/api/agents/network/chats/{chat_id}/messages", "POST",
            {"text": "Count me in."},
        )
        self.assertEqual(status, 200, payload)

        # Alice cannot act as Bob's agent even though she knows its network id.
        status, payload, _ = self._request(self.alice["opener"], "/api/agents/network/message", "POST", {
            "from": self.bob_agent["id"], "to": self.alice_agent["id"], "text": "Impersonation",
        })
        self.assertEqual(status, 400, payload)


    def test_http_reset_removes_network_presence(self):
        self._request(self.alice["opener"], "/api/agents/network/message", "POST", {
            "to": self.bob_agent["id"], "text": "Before reset.",
        })
        status, payload, _ = self._request(self.alice["opener"], "/api/account/reset", "POST", {})
        self.assertEqual(status, 200, payload)
        status, payload, _ = self._request(self.bob["opener"], "/api/agents/network")
        self.assertEqual(status, 200, payload)
        self.assertNotIn(self.alice_agent["id"], [agent["id"] for agent in payload["agents"]])
        # Alice's reset removes her companion only; the shared world's
        # residents stay visible to every account.
        self.assertTrue(all(agent.get("household") for agent in payload.get("others") or []))
        self.assertEqual(payload["inbox"], [])


if __name__ == "__main__":
    unittest.main(verbosity=2)

