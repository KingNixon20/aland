"""Reddit service, config storage, app install, and HTTP route tests.

Run: python3 tests/test_reddit.py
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
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import reddit_service
import server

POST = {
    "id": "abc123", "name": "t3_abc123", "subreddit": "AskReddit",
    "author": "someone", "title": "A good question", "selftext": "Tell me things.",
    "url": "https://www.reddit.com/r/AskReddit/comments/abc123/a_good_question/",
    "permalink": "/r/AskReddit/comments/abc123/a_good_question/",
    "score": 42, "num_comments": 2, "created_utc": 1700000000,
    "thumbnail": "https://b.thumbs.redditmedia.com/x.jpg", "is_self": True,
    "over_18": False, "link_flair_text": "Discussion", "domain": "self.AskReddit",
    "stickied": False, "edited": False,
}
LISTING = {"data": {"children": [{"kind": "t3", "data": POST}], "after": "t3_next"}}
COMMENTS = [
    {"data": {"children": [{"kind": "t3", "data": POST}]}},
    {"data": {"children": [
        {"kind": "t1", "data": {
            "id": "c1", "name": "t1_c1", "author": "commenter", "body": "First!",
            "score": 5, "created_utc": 1700000100, "parent_id": "t3_abc123",
            "replies": {"data": {"children": [
                {"kind": "t1", "data": {
                    "id": "c2", "name": "t1_c2", "author": "replier", "body": "Nested",
                    "score": 2, "created_utc": 1700000200, "parent_id": "t1_c1", "replies": "",
                }},
            ]}},
        }},
    ]}},
]


class RedditServiceTests(unittest.TestCase):
    def test_normalize_post_and_comment(self):
        post = reddit_service.normalize_post(POST)
        self.assertEqual(post["id"], "abc123")
        self.assertEqual(post["subreddit"], "AskReddit")
        self.assertEqual(post["thumbnail"], "https://b.thumbs.redditmedia.com/x.jpg")
        comment = reddit_service.normalize_comment(COMMENTS[1]["data"]["children"][0]["data"], 1)
        self.assertEqual(comment["body"], "First!")
        self.assertEqual(comment["depth"], 1)

    def test_browse_returns_posts_and_paging(self):
        with mock.patch.object(reddit_service, "_api_json", return_value=LISTING):
            result = reddit_service.browse({"clientId": "id", "clientSecret": "secret"}, "AskReddit", "hot", limit=10)
        self.assertEqual(result["posts"][0]["title"], "A good question")
        self.assertEqual(result["after"], "t3_next")
        self.assertTrue(result["authenticated"])

    def test_read_post_flattens_nested_comments(self):
        with mock.patch.object(reddit_service, "_api_json", return_value=COMMENTS):
            result = reddit_service.read_post({"clientId": "id", "clientSecret": "secret"}, "abc123", "AskReddit")
        self.assertEqual(result["post"]["id"], "abc123")
        self.assertEqual([comment["id"] for comment in result["comments"]], ["c1", "c2"])
        self.assertEqual(result["comments"][1]["depth"], 1)

    def test_write_tools_require_a_user_account(self):
        with self.assertRaises(reddit_service.RedditError):
            reddit_service.submit_post({"clientId": "id", "clientSecret": "secret"}, "test", "Title")
        with self.assertRaises(reddit_service.RedditError):
            reddit_service.inbox({"clientId": "id", "clientSecret": "secret"})
        with self.assertRaises(reddit_service.RedditError):
            reddit_service.send_message({"clientId": "id", "clientSecret": "secret"}, "bob", "Hi", "Hello")

    def test_submit_comment_edit_message_and_mark_read(self):
        config = {"clientId": "id", "clientSecret": "secret", "username": "alander", "password": "pw"}
        submit_result = {"json": {"errors": [], "data": {"id": "new1", "url": "https://reddit.com/x"}}}
        comment_result = {"json": {"errors": [], "data": {"things": [{"data": {"id": "c9", "name": "t1_c9"}}]}}}
        with mock.patch.object(reddit_service, "_api_json", return_value=submit_result):
            submitted = reddit_service.submit_post(config, "test", "Hello", "self", text="Body")
        self.assertEqual(submitted["id"], "new1")
        with mock.patch.object(reddit_service, "_api_json", return_value=comment_result):
            comment = reddit_service.submit_comment(config, "t3_abc123", "Reply")
        self.assertEqual(comment["name"], "t1_c9")
        with mock.patch.object(reddit_service, "_api_json", return_value={"json": {"errors": []}}):
            self.assertTrue(reddit_service.edit_thing(config, "t3_abc123", "Edited")["edited"])
            self.assertTrue(reddit_service.mark_read(config, "t4_m1")["ok"])
            self.assertTrue(reddit_service.send_message(config, "bob", "Hi", "Hello")["ok"])

    def test_inbox_normalizes_messages(self):
        payload = {"data": {"children": [{"kind": "t4", "data": {
            "id": "m1", "name": "t4_m1", "author": "bob", "dest": "alander",
            "subject": "Hello", "body": "Hi there", "created_utc": 1700000000, "new": True,
        }}]}}
        config = {"clientId": "id", "clientSecret": "secret", "username": "alander", "password": "pw"}
        with mock.patch.object(reddit_service, "_api_json", return_value=payload):
            result = reddit_service.inbox(config)
        self.assertEqual(result["messages"][0]["id"], "m1")
        self.assertTrue(result["messages"][0]["unread"])


class RedditStoreTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user("alice", "Alice", "alice@example.com", "correct horse battery")

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_reddit_is_an_installable_app_and_config_hides_secrets(self):
        installed = server.install_phone_app(self.user["id"], "reddit")
        self.assertEqual([entry["app_id"] for entry in installed["installed"]], ["reddit"])
        self.assertEqual(server.PHONE_APP_CATALOG["reddit"]["category"], "Social")

        with mock.patch.object(server.reddit_service, "browse", return_value={"posts": []}), \
                mock.patch.object(server.reddit_service, "test_connection", return_value={"ok": True, "username": "alander"}):
            saved = server.save_reddit_config(self.user["id"], {
                "clientId": "client-123", "clientSecret": "secret-456",
                "username": "alander", "password": "hunter2",
            })
        self.assertTrue(saved["ok"])
        config = server.public_reddit_config(self.user["id"])
        self.assertTrue(config["configured"])
        self.assertTrue(config["userConnected"])
        self.assertTrue(config["hasSecret"])
        self.assertTrue(config["hasPassword"])
        self.assertNotIn("secret-456", json.dumps(config))
        self.assertNotIn("hunter2", json.dumps(config))
        internal = server.reddit_service_config(self.user["id"])
        self.assertEqual(internal["clientSecret"], "secret-456")

        server.reset_user_account(self.user["id"])
        self.assertEqual(server.public_reddit_config(self.user["id"])["configured"], False)
        self.assertEqual(server.list_installed_apps(self.user["id"]), [])


class RedditEndpointTests(unittest.TestCase):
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

    def request(self, path, method="GET", body=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"content-type": "application/json"} if data else {}
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with self.opener.open(request, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}"), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}"), dict(error.headers)

    def test_apps_listing_includes_reddit_uninstalled(self):
        status, payload, _ = self.request("/api/apps")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["installed"], [])
        reddit = next(app for app in payload["apps"] if app["id"] == "reddit")
        self.assertFalse(reddit["installed"])
        status, payload, _ = self.request("/api/apps/install", "POST", {"appId": "reddit"})
        self.assertEqual(payload["installed"], ["reddit"])

    def test_feed_route_and_config_route(self):
        with mock.patch.object(server.reddit_service, "browse", return_value={
            "posts": [reddit_service.normalize_post(POST)], "after": "t3_next",
            "subreddit": "popular", "sort": "hot", "query": "", "authenticated": False,
        }):
            status, payload, _ = self.request("/api/reddit/feed?subreddit=popular&sort=hot")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["posts"][0]["id"], "abc123")
        self.assertEqual(payload["config"]["configured"], False)

        status, payload, _ = self.request("/api/reddit/config")
        self.assertEqual(status, 200, payload)
        self.assertFalse(payload["config"]["configured"])

        status, payload, _ = self.request("/api/reddit/inbox")
        self.assertEqual(status, 400, payload)
        self.assertIn("Connect", payload["error"])


if __name__ == "__main__":
    unittest.main()

