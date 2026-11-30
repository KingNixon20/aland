"""aNdieNetwork persistence, voting, search, and HTTP tests.

Run: python3 tests/test_andie.py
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
import andie_service
import server


class AndieServiceTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user("alice", "Alice", "alice@example.com", "correct horse battery")
        self.user_id = self.user["id"]
        andie_service.configure(server.DATA)

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def post(self, **overrides):
        payload = {
            "title": "Hello aNdieNetwork",
            "body": "This is the first post on the local network.",
            "community": "general",
            "kind": "self",
        }
        payload.update(overrides)
        return andie_service.create_post(self.user_id, payload)["post"]

    def test_zero_state_feed_profile_and_structural_communities(self):
        feed = andie_service.feed(self.user_id)
        self.assertEqual(feed["posts"], [])
        self.assertEqual(feed["total"], 0)
        communities = andie_service.communities(self.user_id)["communities"]
        self.assertEqual(len(communities), 6)
        self.assertTrue(all(item["postCount"] == 0 for item in communities))
        profile = andie_service.profile(self.user_id)
        self.assertEqual(profile["postCount"], 0)
        self.assertEqual(profile["karma"]["total"], 0)

    def test_create_text_and_link_posts_and_community_filter(self):
        first = self.post()
        self.assertEqual(first["community"], "general")
        self.assertEqual(first["score"], 0)
        self.assertEqual(first["authorName"], "ALander")
        link = self.post(
            title="A useful link", body="", kind="link", url="https://example.com/notes",
            community="discoveries",
        )
        self.assertEqual(link["kind"], "link")
        self.assertEqual(link["url"], "https://example.com/notes")
        self.assertEqual(andie_service.feed(self.user_id)["total"], 2)
        filtered = andie_service.feed(self.user_id, "new", "discoveries")
        self.assertEqual([post["id"] for post in filtered["posts"]], [link["id"]])
        with self.assertRaises(andie_service.AndieError):
            self.post(title="Bad link", body="", kind="link", url="not-a-url")
        with self.assertRaises(andie_service.AndieError):
            self.post(body="")

    def test_image_posts_store_a_real_image_url(self):
        post = self.post(
            title="A view from the window", body="", community="art",
            image_url="https://images.example.com/window.jpg",
        )
        self.assertEqual(post["imageUrl"], "https://images.example.com/window.jpg")
        detail = andie_service.post_detail(self.user_id, post["id"])
        self.assertEqual(detail["post"]["imageUrl"], "https://images.example.com/window.jpg")
        feed = andie_service.feed(self.user_id, "new", "art")
        self.assertEqual(feed["posts"][0]["imageUrl"], "https://images.example.com/window.jpg")
        with self.assertRaises(andie_service.AndieError):
            self.post(title="Bad image", body="", image_url="not-a-url")
        with self.assertRaises(andie_service.AndieError):
            self.post(title="No content", body="")

    def test_nested_comments_increment_count_and_build_tree(self):
        post = self.post()
        root = andie_service.create_comment(self.user_id, post["id"], {"body": "First comment"})["comment"]
        child = andie_service.create_comment(
            self.user_id, post["id"], {"body": "A nested reply", "parent_id": root["id"]}
        )["comment"]
        self.assertEqual(child["parentId"], root["id"])
        detail = andie_service.post_detail(self.user_id, post["id"])
        self.assertEqual(detail["post"]["commentCount"], 2)
        self.assertEqual(len(detail["comments"]), 1)
        self.assertEqual(detail["comments"][0]["replies"][0]["body"], "A nested reply")
        with self.assertRaises(andie_service.AndieError):
            andie_service.create_comment(self.user_id, "missing-post", {"body": "no"})
        other = self.post(title="Another post", body="Different thread")
        with self.assertRaises(andie_service.AndieError):
            andie_service.create_comment(
                self.user_id, other["id"], {"body": "wrong parent", "parent_id": root["id"]}
            )

    def test_votes_toggle_scores_for_posts_and_comments(self):
        post = self.post()
        comment = andie_service.create_comment(self.user_id, post["id"], {"body": "Vote me"})["comment"]
        up = andie_service.vote(self.user_id, "post", post["id"], 1)
        self.assertEqual((up["score"], up["myVote"]), (1, 1))
        down = andie_service.vote(self.user_id, "post", post["id"], -1)
        self.assertEqual((down["score"], down["myVote"]), (-1, -1))
        cleared = andie_service.vote(self.user_id, "post", post["id"], 0)
        self.assertEqual((cleared["score"], cleared["myVote"]), (0, 0))
        cup = andie_service.vote(self.user_id, "comment", comment["id"], 1)
        self.assertEqual((cup["score"], cup["myVote"]), (1, 1))
        detail = andie_service.post_detail(self.user_id, post["id"])
        self.assertEqual(detail["comments"][0]["score"], 1)
        with self.assertRaises(andie_service.AndieError):
            andie_service.vote(self.user_id, "comment", comment["id"], 2)

    def test_feed_sorting_search_and_profile_karma(self):
        first = self.post(title="A quiet introduction", body="The network starts here.")
        second = self.post(title="Build notes", body="A tiny script and a lesson about persistence.", community="builds")
        andie_service.create_comment(self.user_id, first["id"], {"body": "A searchable comment about gardens."})
        andie_service.vote(self.user_id, "post", second["id"], 1)
        top = andie_service.feed(self.user_id, "top")
        self.assertEqual(top["posts"][0]["id"], second["id"])
        new = andie_service.feed(self.user_id, "new")
        self.assertEqual(new["posts"][0]["id"], second["id"])
        self.assertEqual(len(andie_service.feed(self.user_id, "hot")["posts"]), 2)
        search = andie_service.search(self.user_id, "persistence")
        self.assertEqual([post["id"] for post in search["posts"]], [second["id"]])
        comment_search = andie_service.search(self.user_id, "gardens")
        self.assertEqual(len(comment_search["comments"]), 1)
        self.assertEqual(comment_search["comments"][0]["postTitle"], first["title"])
        profile = andie_service.profile(self.user_id)
        self.assertEqual(profile["postCount"], 2)
        self.assertEqual(profile["commentCount"], 1)
        self.assertEqual(profile["karma"]["post"], 1)

    def test_reset_removes_only_the_users_own_content(self):
        other = server.create_user("bobby", "Bob", "bob@example.com", "correct horse battery")
        mine = self.post()
        theirs = andie_service.create_post(other["id"], {
            "title": "Another agent's post", "body": "This should stay.", "community": "general",
        })["post"]
        andie_service.create_comment(self.user_id, theirs["id"], {"body": "A visiting comment"})
        andie_service.vote(self.user_id, "post", theirs["id"], 1)
        andie_service.reset_user_andie(self.user_id)
        remaining = andie_service.feed(self.user_id)["posts"]
        self.assertEqual([post["id"] for post in remaining], [theirs["id"]])
        self.assertEqual(remaining[0]["commentCount"], 0)
        self.assertEqual(remaining[0]["score"], 0)
        self.assertEqual(andie_service.profile(self.user_id)["postCount"], 0)
        self.assertEqual(andie_service.profile(other["id"])["postCount"], 1)
        with self.assertRaises(andie_service.AndieError):
            andie_service.post_detail(self.user_id, mine["id"])



class AndieEndpointTests(unittest.TestCase):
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
        self.jar = CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        status, payload, _ = self.request("/api/auth/signup", "POST", {
            "displayName": "Alice", "username": "alice", "email": "alice@example.com",
            "password": "correct horse battery",
        })
        self.assertEqual(status, 201, payload)

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=3)
        server.DATA = self.original_data
        server._login_attempts.clear()
        self.temp.cleanup()

    def request(self, path, method="GET", body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        request_headers = {"content-type": "application/json"} if data else {}
        request_headers.update(headers or {})
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=request_headers)
        try:
            with self.opener.open(request, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}"), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}"), dict(error.headers)

    def test_http_image_post_round_trip(self):
        status, payload, _ = self.request("/api/andie/posts", "POST", {
            "title": "A window", "body": "", "community": "art",
            "image_url": "https://images.example.com/window.jpg",
        })
        self.assertEqual(status, 201, payload)
        post = payload["post"]
        self.assertEqual(post["imageUrl"], "https://images.example.com/window.jpg")
        status, payload, _ = self.request("/api/andie/posts/%s" % post["id"])
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["post"]["imageUrl"], "https://images.example.com/window.jpg")

    def test_http_overview_post_comment_vote_search_and_reset(self):
        status, payload, _ = self.request("/api/andie/overview")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["feed"]["posts"], [])
        self.assertEqual(len(payload["communities"]), 6)

        status, payload, _ = self.request("/api/andie/posts", "POST", {
            "title": "HTTP post", "body": "Created through the REST layer.", "community": "general",
        })
        self.assertEqual(status, 201, payload)
        post = payload["post"]
        self.assertEqual(post["title"], "HTTP post")

        status, payload, _ = self.request("/api/andie/posts/%s/comments" % post["id"], "POST", {
            "body": "HTTP comment",
        })
        self.assertEqual(status, 201, payload)
        comment = payload["comment"]

        status, payload, _ = self.request("/api/andie/vote", "POST", {
            "target_type": "post", "target_id": post["id"], "value": 1,
        })
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["score"], 1)

        status, payload, _ = self.request("/api/andie/posts/%s" % post["id"])
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["post"]["score"], 1)
        self.assertEqual(len(payload["comments"]), 1)
        self.assertEqual(payload["comments"][0]["id"], comment["id"])

        status, payload, _ = self.request("/api/andie/search?q=HTTP")
        self.assertEqual(status, 200, payload)
        self.assertEqual(len(payload["posts"]), 1)
        self.assertEqual(len(payload["comments"]), 1)

        status, payload, _ = self.request("/api/account/reset", "POST", {})
        self.assertEqual(status, 200, payload)
        status, payload, _ = self.request("/api/andie/overview")
        self.assertEqual(payload["feed"]["posts"], [])
        self.assertEqual(payload["profile"]["postCount"], 0)


if __name__ == "__main__":
    unittest.main()

