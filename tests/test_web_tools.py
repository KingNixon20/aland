"""Free web search, safe download, and browser-state tests.

Run: python3 tests/test_web_tools.py
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import web_tools_service as web


class FakeResponse:
    def __init__(self, body, content_type="text/html", url="https://example.com/result"):
        self.body = body
        self.headers = {"Content-Type": content_type}
        self.url = url

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self, _limit=None):
        return self.body

    def geturl(self):
        return self.url


HTML_RESULTS = b"""
<html><body>
<div class="result">
  <a class="result__a" href="https://example.com/one">First &amp; Result</a>
  <a class="result__snippet">A short <b>snippet</b> about tea.</a>
</div>
<div class="result">
  <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Ftwo">Second</a>
  <a class="result__snippet">Another useful snippet.</a>
</div>
</body></html>
"""

IMAGE_PAYLOAD = {
    "query": {"pages": {
        "1": {"title": "File:Tea.jpg", "imageinfo": [{
            "mime": "image/jpeg", "width": 1200, "height": 1600,
            "thumburl": "https://cdn.example.com/tea.jpg",
        }]},
        "2": {"title": "File:Small.png", "imageinfo": [{
            "mime": "image/png", "width": 120, "height": 120,
            "thumburl": "https://cdn.example.com/small.png",
        }]},
    }},
}


class WebToolsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        web.configure(self.temp.name)
        self.user_id = "test-user-1"

    def tearDown(self):
        self.temp.cleanup()

    def test_blocks_private_and_file_urls(self):
        for url in ("http://127.0.0.1/x", "http://localhost/x", "http://10.1.2.3/x",
                    "http://192.168.1.5/x", "file:///etc/passwd", "ftp://example.com/x"):
            self.assertIsNone(web.safe_public_url(url), url)

    def test_web_search_falls_back_without_ddgs(self):
        with mock.patch.object(web, "DDGS", None), \
             mock.patch.object(web, "_host_is_public", return_value=True), \
             mock.patch.object(web.urlrequest, "urlopen", return_value=FakeResponse(HTML_RESULTS)):
            result = web.free_web_search("tea", max_results=5, user_id=self.user_id)
        self.assertEqual(result["backend"], "html-fallback")
        self.assertEqual(result["query"], "tea")
        self.assertEqual(result["results"][0]["title"], "First & Result")
        self.assertEqual(result["results"][0]["url"], "https://example.com/one")
        self.assertEqual(result["results"][0]["snippet"], "A short snippet about tea.")
        self.assertEqual(result["results"][1]["url"], "https://example.com/two")
        log = (Path(self.temp.name) / "users" / self.user_id / "workspace" / "web_search_log.jsonl")
        self.assertTrue(log.is_file())

    def test_web_search_requires_query(self):
        with self.assertRaises(web.WebToolsError):
            web.free_web_search("   ")

    def test_image_search_falls_back_to_commons(self):
        with mock.patch.object(web, "DDGS", None), \
             mock.patch.object(web, "_host_is_public", return_value=True), \
             mock.patch.object(web.urlrequest, "urlopen", return_value=FakeResponse(json.dumps(IMAGE_PAYLOAD).encode(), "application/json")):
            result = web.free_image_search("tea", max_results=4, user_id=self.user_id)
        self.assertEqual(result["backend"], "commons-fallback")
        self.assertEqual(len(result["results"]), 1)
        self.assertEqual(result["results"][0]["url"], "https://cdn.example.com/tea.jpg")
        self.assertEqual(result["results"][0]["width"], 1200)
        self.assertEqual(result["results"][0]["height"], 1600)

    def test_image_search_falls_back_to_openverse_when_commons_is_empty(self):
        commons = FakeResponse(json.dumps({"query": {"pages": {}}}).encode(), "application/json")
        openverse = FakeResponse(json.dumps({"results": [{
            "title": "Panda", "url": "https://cdn.example.com/panda.jpg",
            "thumbnail": "https://cdn.example.com/panda-thumb.jpg",
            "width": 800, "height": 600, "license": "cc0",
            "foreign_landing_url": "https://openverse.org/photo/panda",
        }]}).encode(), "application/json")
        with mock.patch.object(web, "DDGS", None), \
             mock.patch.object(web, "_host_is_public", return_value=True), \
             mock.patch.object(web.urlrequest, "urlopen", side_effect=[commons, openverse]):
            result = web.free_image_search("panda", 2, user_id=self.user_id)
        self.assertEqual(result["backend"], "openverse-fallback")
        self.assertEqual(result["results"][0]["url"], "https://cdn.example.com/panda.jpg")
        self.assertEqual(result["results"][0]["width"], 800)
        self.assertEqual(result["results"][0]["license"], "cc0")

    def test_browser_falls_back_to_static_html_without_playwright(self):
        page = b"""<html><head><title>Example Page</title></head><body>
        <h1>Hello</h1><p>Body text for the agent.</p>
        <a href="/next">Next page</a>
        <img src="/photo.jpg" alt="A photo" width="640" height="480">
        <button>Accept cookies</button>
        <input type="search" name="q" placeholder="Search">
        </body></html>"""
        next_page = b"<html><head><title>Second</title></head><body><p>Second page.</p></body></html>"

        def fake_fetch(url):
            if url.endswith("/next"):
                return "https://example.com/next", next_page.decode(), "text/html"
            return "https://example.com/", page.decode(), "text/html"

        with mock.patch.object(web, "async_playwright", None), \
             mock.patch.object(web, "safe_public_url", return_value=urlsplit("https://example.com/")), \
             mock.patch.object(web, "_static_fetch_document", side_effect=fake_fetch):
            snapshot = web.browser_open(self.user_id, "https://example.com/")
            self.assertEqual(snapshot["engine"], "static")
            self.assertFalse(snapshot["javascript"])
            self.assertEqual(snapshot["title"], "Example Page")
            self.assertIn("Body text for the agent.", snapshot["text"])
            self.assertTrue(any("<a href=" in line for line in snapshot["interactive"]))
            self.assertTrue(any("photo.jpg" in line for line in snapshot["images"]))
            link_id = next(line.split("]")[0].strip("[") for line in snapshot["interactive"]
                           if "<a href=" in line)
            clicked = web.browser_interact(self.user_id, "click", link_id)
            self.assertEqual(clicked["url"], "https://example.com/next")
            self.assertEqual(clicked["title"], "Second")
            back = web.browser_interact(self.user_id, "back")
            self.assertEqual(back["title"], "Example Page")

    def test_static_browser_reports_javascript_only_actions(self):
        page = b"<html><head><title>App</title></head><body><button>Login</button></body></html>"
        with mock.patch.object(web, "async_playwright", None), \
             mock.patch.object(web, "safe_public_url", return_value=urlsplit("https://example.com/")), \
             mock.patch.object(web, "_static_fetch_document",
                               return_value=("https://example.com/", page.decode(), "text/html")):
            web.browser_open(self.user_id, "https://example.com/")
            with self.assertRaises(web.WebToolsError) as context:
                web.browser_interact(self.user_id, "fill", "el_0", "hello")
            self.assertIn("javascript", str(context.exception).lower())
            with self.assertRaises(web.WebToolsError):
                web.browser_interact(self.user_id, "click", "el_0")

    def test_reset_removes_browser_state_and_workspace(self):
        user_dir = Path(self.temp.name) / "users" / self.user_id
        images = user_dir / "workspace" / "images"
        images.mkdir(parents=True)
        (user_dir / "browser_state.json").write_text("{}", encoding="utf-8")
        (images / "photo.png").write_bytes(b"png")
        (user_dir / "workspace" / "web_search_log.jsonl").write_text("{}\n", encoding="utf-8")
        result = web.reset_user_web_data(self.user_id)
        self.assertTrue(result["ok"])
        self.assertFalse((user_dir / "browser_state.json").exists())
        self.assertFalse((user_dir / "workspace").exists())


    def test_download_saves_image_in_user_workspace(self):
        width, height = 640, 480
        png = (b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR"
               + width.to_bytes(4, "big") + height.to_bytes(4, "big") + b"\x08\x02\x00\x00\x00")
        with mock.patch.object(web, "_host_is_public", return_value=True), \
             mock.patch.object(web, "_download_bytes_urllib", return_value=(png, "image/png")):
            result = web.download_web_image(
                self.user_id, "https://cdn.example.com/photo.png", "../../evil.png", save_to_album=True
            )
        self.assertTrue(result["ok"])
        self.assertEqual((result["width"], result["height"]), (width, height))
        self.assertEqual(result["mime"], "image/png")
        self.assertTrue(result["dataUrl"].startswith("data:image/png;base64,"))
        saved = Path(self.temp.name) / "users" / self.user_id / result["localPath"]
        self.assertTrue(saved.is_file())
        self.assertTrue(saved.name.endswith("-evil.png"))
        self.assertNotIn("..", str(saved))

    def test_download_rejects_oversize_and_non_images(self):
        with mock.patch.object(web, "_host_is_public", return_value=True), \
             mock.patch.object(web, "_download_bytes_urllib", return_value=(b"x" * (web.MAX_IMAGE_BYTES + 1), "image/png")):
            with self.assertRaises(web.WebToolsError):
                web.download_web_image(self.user_id, "https://cdn.example.com/big.png")
        with mock.patch.object(web, "_host_is_public", return_value=True), \
             mock.patch.object(web, "_download_bytes_urllib", return_value=(b"<html>", "text/html")):
            with self.assertRaises(web.WebToolsError):
                web.download_web_image(self.user_id, "https://cdn.example.com/page")
        with self.assertRaises(web.WebToolsError):
            web.download_web_image(self.user_id, "http://127.0.0.1/photo.png")

    def test_dependencies_are_reported(self):
        found = web.dependencies()
        self.assertIn("ddgs", found)
        self.assertIn("playwright", found)
        self.assertIsInstance(found["ddgs"], bool)
        self.assertIsInstance(found["playwright"], bool)


if __name__ == "__main__":
    unittest.main()
