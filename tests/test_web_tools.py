"""Free web search, safe download, and browser-state tests.

Run: python3 tests/test_web_tools.py
"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import urljoin, urlsplit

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
        self.assertIn("captchaSolver", found)
        self.assertIn("captchaKinds", found)
        self.assertIn("recaptcha_v2", found["captchaKinds"])
        self.assertIn("nodejs", found)
        self.assertIn("nodejsPath", found)

    def test_ensure_nodejs_path_publishes_playwright_env(self):
        previous = os.environ.get("PLAYWRIGHT_NODEJS_PATH")
        previous_path = os.environ.get("PATH")
        try:
            os.environ.pop("PLAYWRIGHT_NODEJS_PATH", None)
            resolved = web.ensure_nodejs_path()
            self.assertTrue(resolved, "a Node.js executable must be resolvable")
            self.assertTrue(os.path.isfile(resolved), resolved)
            self.assertEqual(os.environ.get("PLAYWRIGHT_NODEJS_PATH"), resolved)
            self.assertIn(os.path.dirname(resolved), os.environ.get("PATH", "").split(os.pathsep))
            # Idempotent: a second call keeps the same published path.
            self.assertEqual(web.ensure_nodejs_path(), resolved)
        finally:
            if previous is None:
                os.environ.pop("PLAYWRIGHT_NODEJS_PATH", None)
            else:
                os.environ["PLAYWRIGHT_NODEJS_PATH"] = previous
            if previous_path is not None:
                os.environ["PATH"] = previous_path


class ChallengeDetectionTests(unittest.TestCase):
    """CAPTCHA / robot-check classification and solver configuration."""

    def test_detects_specific_providers_before_generic_copy(self):
        cases = [
            ({"html": '<div class="g-recaptcha" data-sitekey="k1"></div>'}, "recaptcha_v2"),
            ({"html": '<iframe src="https://hcaptcha.com/1/anchor"></iframe>'}, "hcaptcha"),
            ({"html": '<div class="cf-turnstile"></div>'}, "turnstile"),
            ({"html": "<script>datadome</script>"}, "datadome"),
            ({"url": "https://example.com/cdn-cgi/challenge-platform/x"}, "cloudflare_challenge"),
            ({"text": "Please verify you are human"}, "cloudflare_challenge"),
            ({"text": "I'm not a robot"}, "generic_verify"),
            ({"text": "Welcome to our tea shop"}, None),
            ({"text": "", "html": "", "url": ""}, None),
        ]
        for payload, expected in cases:
            self.assertEqual(web.detect_challenge(**payload), expected, payload)

    def test_challenge_summary_reports_provider_and_next_step(self):
        summary = web.challenge_summary(
            "recaptcha_v2", url="https://example.com/login", solvable=False,
            page_html='data-sitekey="sitekey-123"',
        )
        self.assertEqual(summary["kind"], "recaptcha_v2")
        self.assertIn("reCAPTCHA", summary["label"])
        self.assertFalse(summary["solvable"])
        self.assertEqual(summary["siteKey"], "sitekey-123")
        self.assertIn("cannot be solved automatically", summary["instructions"])
        self.assertIn("https://example.com/login", summary["instructions"])

    def test_solver_credentials_read_the_environment(self):
        with mock.patch.dict(web.os.environ, {}, clear=True):
            self.assertIsNone(web.solver_credentials())
        with mock.patch.dict(web.os.environ, {
            "ALAND_CAPTCHA_PROVIDER": "2captcha",
            "ALAND_CAPTCHA_API_KEY": "secret",
        }, clear=True):
            creds = web.solver_credentials()
            self.assertEqual(creds["provider"], "2captcha")
            self.assertEqual(creds["client_key"], "secret")
            self.assertIn("2captcha.com", creds["in_url"])
        with mock.patch.dict(web.os.environ, {
            "ALAND_CAPTCHA_PROVIDER": "unknown-vendor",
            "ALAND_CAPTCHA_API_KEY": "secret",
        }, clear=True):
            self.assertIsNone(web.solver_credentials())

    def test_solving_without_a_solver_returns_clear_instructions(self):
        with mock.patch.dict(web.os.environ, {}, clear=True):
            with self.assertRaises(web.WebToolsError) as context:
                web.solve_captcha_token("https://example.com", "recaptcha_v2",
                                        page_html='data-sitekey="k"')
        self.assertIn("no CAPTCHA solver is configured", str(context.exception))
        self.assertIn("ALAND_CAPTCHA_PROVIDER", str(context.exception))

    def test_unsupported_challenge_kinds_are_reported_not_guessed(self):
        creds = {"provider": "2captcha", "client_key": "k", "in_url": "https://x/in",
                 "res_url": "https://x/res", "key_param": "key", "timeout": 5}
        for kind in ("funcaptcha", "datadome", "perimeterx", "akamai", "recaptcha_v3"):
            with self.assertRaises(web.WebToolsError) as context:
                web.solve_captcha_token("https://example.com", kind,
                                        page_html='data-sitekey="k"', credentials=creds)
            self.assertIn("cannot be solved", str(context.exception), kind)

    def test_missing_site_key_is_reported(self):
        creds = {"provider": "2captcha", "client_key": "k", "in_url": "https://x/in",
                 "res_url": "https://x/res", "key_param": "key", "timeout": 5}
        with self.assertRaises(web.WebToolsError) as context:
            web.solve_captcha_token("https://example.com", "recaptcha_v2",
                                    page_html="<div>no key here</div>", credentials=creds)
        self.assertIn("no CAPTCHA site key", str(context.exception))


class StaticFormTests(unittest.TestCase):
    """Forms are parsed, filled, and submitted without JavaScript."""

    FORM_PAGE = b"""<html><head><title>Sign up</title></head><body>
        <form action="/register" method="post" name="signup">
          <input type="hidden" name="csrf" value="tok-1">
          <input type="text" name="email" placeholder="Email">
          <textarea name="bio">hello</textarea>
          <select name="plan"><option>basic</option></select>
          <button type="submit">Join</button>
        </form>
        </body></html>"""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        web.configure(self.temp.name)
        self.user_id = "form-user"
        # These tests exercise the static HTML reader even when Playwright is installed.
        patcher = mock.patch.object(web, "async_playwright", None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        self.temp.cleanup()

    def _open(self, page, url="https://example.com/"):
        with mock.patch.object(web, "async_playwright", None), \
             mock.patch.object(web, "safe_public_url", return_value=urlsplit(url)), \
             mock.patch.object(web, "_static_fetch_document",
                               return_value=(url, page.decode(), "text/html")):
            return web.browser_open(self.user_id, url)

    def test_forms_and_hidden_fields_are_captured(self):
        snapshot = self._open(self.FORM_PAGE)
        self.assertEqual(len(snapshot["forms"]), 1)
        form = snapshot["forms"][0]
        self.assertEqual(form["id"], "form_0")
        self.assertEqual(form["method"], "post")
        self.assertEqual(form["fields"], ["csrf", "email", "bio", "plan"])
        # Hidden fields are kept for submission but not offered as targets.
        self.assertFalse(any("csrf" in line for line in snapshot["interactive"]))

    def test_fill_then_submit_form_posts_fields_and_hidden_token(self):
        self._open(self.FORM_PAGE)
        filled = web.browser_interact(self.user_id, "fill", "email", "a@example.com")
        self.assertEqual(filled["action"], "fill")
        self.assertEqual(filled["filled"], "email")

        captured = {}

        def fake_post(user_id, url, payload, referer=None):
            captured["url"] = url
            captured["payload"] = payload
            captured["referer"] = referer
            return {"url": url, "title": "Done", "action": "submit_form",
                    "text": "Welcome", "interactive": [], "images": [], "popups": []}

        with mock.patch.object(web, "async_playwright", None), \
             mock.patch.object(web, "_static_post_form", side_effect=fake_post):
            result = web.browser_interact(self.user_id, "submit_form", "signup")
        self.assertEqual(result["action"], "submit_form")
        self.assertEqual(result["title"], "Done")
        self.assertEqual(captured["url"], "https://example.com/register")
        self.assertEqual(captured["payload"]["email"], "a@example.com")
        self.assertEqual(captured["payload"]["csrf"], "tok-1")
        self.assertEqual(captured["payload"]["plan"], "basic")

    def test_get_form_serializes_values_into_the_query_string(self):
        page = (b'<html><head><title>Search</title></head><body>'
                b'<form action="/find" method="get">'
                b'<input type="text" name="q"><button type="submit">Go</button>'
                b'</form></body></html>')

        def fake_safe(url):
            # Resolve relative actions against the example origin.
            return urlsplit(urljoin("https://example.com/", str(url)))

        with mock.patch.object(web, "async_playwright", None), \
             mock.patch.object(web, "safe_public_url", side_effect=fake_safe), \
             mock.patch.object(web, "_static_fetch_document",
                               return_value=("https://example.com/", page.decode(), "text/html")):
            web.browser_open(self.user_id, "https://example.com/")
            web.browser_interact(self.user_id, "fill", "q", "tea leaves")
            opened = []
            with mock.patch.object(web, "_static_open",
                                   side_effect=lambda uid, u: opened.append(u) or {"url": u}):
                result = web.browser_interact(self.user_id, "submit_form")
        self.assertEqual(opened, ["https://example.com/find?q=tea+leaves"])
        self.assertEqual(result["action"], "submit_form")

    def test_submit_form_without_any_form_reports_a_useful_error(self):
        page = b"<html><head><title>Bare</title></head><body><p>Nothing here</p></body></html>"
        self._open(page)
        with self.assertRaises(web.WebToolsError) as context:
            web.browser_interact(self.user_id, "submit_form")
        self.assertIn("no form was found", str(context.exception))


class StaticChallengeTests(unittest.TestCase):
    """Static mode surfaces the challenge and refuses to fake a solve."""

    CHALLENGE_PAGE = b"""<html><head><title>Verify</title></head><body>
        <p>Please verify you are human</p>
        <div class="g-recaptcha" data-sitekey="sitekey-xyz"></div>
        </body></html>"""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        web.configure(self.temp.name)
        self.user_id = "challenge-user"
        # Keep these assertions on the static reader even when Playwright is installed.
        patcher = mock.patch.object(web, "async_playwright", None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        self.temp.cleanup()

    def _open_challenge(self):
        with mock.patch.object(web, "async_playwright", None), \
             mock.patch.object(web, "safe_public_url", return_value=urlsplit("https://example.com/")), \
             mock.patch.object(web, "_static_fetch_document",
                               return_value=("https://example.com/", self.CHALLENGE_PAGE.decode(), "text/html")):
            return web.browser_open(self.user_id, "https://example.com/")

    def test_challenge_is_reported_on_the_snapshot(self):
        snapshot = self._open_challenge()
        challenge = snapshot["challenge"]
        self.assertIsNotNone(challenge)
        self.assertEqual(challenge["kind"], "recaptcha_v2")
        self.assertEqual(challenge["siteKey"], "sitekey-xyz")
        self.assertFalse(challenge["solvable"])

    def test_solve_captcha_refuses_to_fake_a_token_in_static_mode(self):
        self._open_challenge()
        with self.assertRaises(web.WebToolsError) as context:
            web.browser_interact(self.user_id, "solve_captcha")
        self.assertIn("cannot inject a CAPTCHA token", str(context.exception))
        self.assertIn("Playwright", str(context.exception))

    def test_solve_captcha_reports_when_no_challenge_exists(self):
        page = b"<html><head><title>Plain</title></head><body><p>Hi</p></body></html>"
        with mock.patch.object(web, "async_playwright", None), \
             mock.patch.object(web, "safe_public_url", return_value=urlsplit("https://example.com/")), \
             mock.patch.object(web, "_static_fetch_document",
                               return_value=("https://example.com/", page.decode(), "text/html")):
            web.browser_open(self.user_id, "https://example.com/")
        with self.assertRaises(web.WebToolsError) as context:
            web.browser_interact(self.user_id, "solve_captcha")
        self.assertIn("no CAPTCHA or robot check was detected", str(context.exception))


class ScreenshotTests(unittest.TestCase):
    """browser_screenshot captures the open page as a viewable image."""

    PNG = (b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR"
           + (320).to_bytes(4, "big") + (200).to_bytes(4, "big") + b"\x08\x02\x00\x00\x00")

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        web.configure(self.temp.name)
        self.user_id = "shot-user"

    def tearDown(self):
        self.temp.cleanup()

    def test_requires_the_playwright_browser(self):
        with mock.patch.object(web, "async_playwright", None):
            with self.assertRaises(web.DependencyMissing) as context:
                web.browser_screenshot(self.user_id)
        self.assertIn("Playwright", str(context.exception))

    def test_requires_an_open_page(self):
        with mock.patch.object(web, "async_playwright", object()), \
             mock.patch.object(web._BROWSER, "has_session", return_value=False):
            with self.assertRaises(web.WebToolsError) as context:
                web.browser_screenshot(self.user_id)
        self.assertIn("browser_open", str(context.exception))

    def test_capture_returns_a_data_url_and_saves_a_copy(self):
        import asyncio

        calls = {}
        png = self.PNG

        class FakePage:
            url = "https://example.com/gallery"

            async def title(self):
                return "Gallery"

            async def screenshot(self, **kwargs):
                calls.update(kwargs)
                return png

        async def fake_session(_user_id):
            return {"page": FakePage()}

        with mock.patch.object(web._BROWSER, "_get_session", side_effect=fake_session):
            result = asyncio.run(web._screenshot_async(self.user_id, False))
        self.assertTrue(result["ok"])
        self.assertTrue(result["dataUrl"].startswith("data:image/png;base64,"))
        self.assertEqual((result["width"], result["height"]), (320, 200))
        self.assertEqual(result["url"], "https://example.com/gallery")
        self.assertEqual(result["title"], "Gallery")
        self.assertFalse(result["fullPage"])
        self.assertFalse(calls.get("full_page"))
        saved = Path(self.temp.name) / "users" / self.user_id / result["localPath"]
        self.assertTrue(saved.is_file())
        self.assertEqual(saved.read_bytes(), self.PNG)

    def test_full_page_flag_reaches_the_capture(self):
        import asyncio

        calls = {}
        png = self.PNG

        class FakePage:
            url = "https://example.com/"

            async def title(self):
                return "Long"

            async def screenshot(self, **kwargs):
                calls.update(kwargs)
                return png

        async def fake_session(_user_id):
            return {"page": FakePage()}

        with mock.patch.object(web._BROWSER, "_get_session", side_effect=fake_session):
            result = asyncio.run(web._screenshot_async(self.user_id, True))
        self.assertTrue(result["fullPage"])
        self.assertTrue(calls.get("full_page"))


class PlaywrightToolTests(unittest.TestCase):
    """The official Playwright MCP tool surface (microsoft/playwright-mcp)."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        web.configure(self.temp.name)
        self.user_id = "pw-user"

    def tearDown(self):
        self.temp.cleanup()

    def test_unknown_tool_names_are_rejected(self):
        with self.assertRaises(web.WebToolsError) as context:
            web.playwright_tool(self.user_id, "browser_teleport", {})
        self.assertIn("unknown Playwright tool", str(context.exception))

    def test_playwright_only_tools_need_the_browser(self):
        with mock.patch.object(web, "async_playwright", None):
            for tool in ("browser_evaluate", "browser_hover", "browser_press_key",
                         "browser_take_screenshot", "browser_console_messages",
                         "browser_network_requests", "browser_handle_dialog",
                         "browser_select_option"):
                with self.assertRaises(web.DependencyMissing, msg=tool):
                    web.playwright_tool(self.user_id, tool, {})

    def test_browser_close_without_a_session_is_a_no_op(self):
        with mock.patch.object(web._BROWSER, "has_session", return_value=False):
            result = web.playwright_tool(self.user_id, "browser_close", {})
        self.assertTrue(result["ok"])
        self.assertFalse(result["closed"])

    def test_static_fallback_navigate_and_snapshot_carry_refs(self):
        page = b"""<html><head><title>Shop</title></head><body>
        <p>Handmade mugs.</p>
        <a href="/buy">Buy now</a>
        <input type="search" name="q" placeholder="Search">
        </body></html>"""

        with mock.patch.object(web, "async_playwright", None), \
             mock.patch.object(web, "safe_public_url", return_value=urlsplit("https://example.com/shop")), \
             mock.patch.object(web, "_static_fetch_document",
                               return_value=("https://example.com/shop", page.decode(), "text/html")):
            opened = web.playwright_tool(self.user_id, "browser_navigate", {"url": "https://example.com/shop"})
        self.assertEqual(opened["tool"], "browser_navigate")
        self.assertEqual(opened["title"], "Shop")
        self.assertIn("Handmade mugs.", opened["snapshot"])
        self.assertIn("[ref=el_0]", opened["snapshot"])
        self.assertIn('link "Buy now" [ref=el_0]', opened["snapshot"])

        with mock.patch.object(web, "async_playwright", None):
            snapshot = web.playwright_tool(self.user_id, "browser_snapshot", {})
        self.assertEqual(snapshot["tool"], "browser_snapshot")
        self.assertIn("[ref=el_1]", snapshot["snapshot"])

    def test_static_fallback_snapshot_lists_form_field_names(self):
        # Static snapshots store form field names as strings. Rendering them
        # used to assume dicts and raised AttributeError → HTTP 500
        # "internal error" on any page with a real form (e.g. GitHub login).
        page = b"""<html><head><title>Sign in</title></head><body>
        <form action="/session" method="post">
          <input type="text" name="login" placeholder="Username">
          <input type="password" name="password">
          <button type="submit">Sign in</button>
        </form>
        </body></html>"""

        with mock.patch.object(web, "async_playwright", None), \
             mock.patch.object(web, "safe_public_url", return_value=urlsplit("https://example.com/login")), \
             mock.patch.object(web, "_static_fetch_document",
                               return_value=("https://example.com/login", page.decode(), "text/html")):
            opened = web.playwright_tool(self.user_id, "browser_navigate", {"url": "https://example.com/login"})
        self.assertEqual(opened["tool"], "browser_navigate")
        self.assertIn("form fields", opened["snapshot"])
        self.assertIn("login", opened["snapshot"])
        self.assertIn("password", opened["snapshot"])

        with mock.patch.object(web, "async_playwright", None):
            snapshot = web.playwright_tool(self.user_id, "browser_snapshot", {})
        self.assertIn("login", snapshot["snapshot"])

    def test_static_fallback_fill_form(self):
        page = b"""<html><head><title>Sign up</title></head><body>
        <input type="text" name="email"><input type="text" name="name">
        </body></html>"""

        with mock.patch.object(web, "async_playwright", None), \
             mock.patch.object(web, "safe_public_url", return_value=urlsplit("https://example.com/")), \
             mock.patch.object(web, "_static_fetch_document",
                               return_value=("https://example.com/", page.decode(), "text/html")):
            web.playwright_tool(self.user_id, "browser_navigate", {"url": "https://example.com/"})
            result = web.playwright_tool(self.user_id, "browser_fill_form", {
                "fields": [{"name": "email", "value": "a@example.com"}, {"name": "name", "value": "Al"}],
            })
        self.assertEqual(result["tool"], "browser_fill_form")
        self.assertEqual(result["filled"], ["email", "name"])

    def test_dead_playwright_driver_is_recovered_and_retried(self):
        # "Connection closed while reading from the driver" used to fail the
        # call until the whole server restarted. One recover+retry is enough.
        calls = []

        def fake_run(coro, timeout=90):
            if hasattr(coro, "close"):
                coro.close()
            calls.append(timeout)
            if len(calls) == 1:
                raise RuntimeError("Connection closed while reading from the driver")
            return {"ok": True, "tool": "browser_snapshot", "recovered": True}

        with mock.patch.object(web, "async_playwright", object()), \
             mock.patch.object(web._BROWSER, "_run", side_effect=fake_run), \
             mock.patch.object(web._BROWSER, "recover") as recover:
            result = web.playwright_tool(self.user_id, "browser_snapshot", {})
        self.assertTrue(result["recovered"])
        self.assertEqual(len(calls), 2)
        recover.assert_called_once()

    def test_non_driver_errors_are_not_retried(self):
        calls = []

        def fake_run(coro, timeout=90):
            if hasattr(coro, "close"):
                coro.close()
            calls.append(1)
            raise web.WebToolsError("could not read the page: boom")

        with mock.patch.object(web, "async_playwright", object()), \
             mock.patch.object(web._BROWSER, "_run", side_effect=fake_run), \
             mock.patch.object(web._BROWSER, "recover") as recover:
            with self.assertRaises(web.WebToolsError):
                web.playwright_tool(self.user_id, "browser_snapshot", {})
        self.assertEqual(len(calls), 1)
        recover.assert_not_called()

    def test_click_types_and_evaluates_against_the_live_page(self):
        import asyncio

        clicks = []
        pressed = []

        class FakeLocator:
            async def scroll_into_view_if_needed(self, timeout=None):
                return None

            async def click(self, **kwargs):
                clicks.append(kwargs)

            async def fill(self, text, timeout=None):
                pressed.append(("fill", text))

            async def press(self, key, timeout=None):
                pressed.append(("press", key))

            async def select_option(self, values, timeout=None):
                pressed.append(("select", values))

            async def hover(self, timeout=None):
                pressed.append(("hover",))

            async def evaluate(self, function, timeout=None):
                return {"title": "Live"}

        class FakeKeyboard:
            async def press(self, key):
                pressed.append(("press", key))

        class FakePage:
            url = "https://example.com/"
            keyboard = FakeKeyboard()

            async def evaluate(self, function):
                return 7

            async def wait_for_timeout(self, ms):
                return None

        async def fake_resolve(page, target):
            self.assertEqual(target, "el_2")
            return FakeLocator()

        async def fake_snapshot(session):
            return {"url": "https://example.com/", "title": "Live", "interactive": []}

        async def fake_save(session):
            return None

        session = {"page": FakePage(), "last": 0}

        async def fake_get(_user_id):
            return session

        async def run_all():
            with mock.patch.object(web._BROWSER, "_get_session", side_effect=fake_get), \
                 mock.patch.object(web, "_pw_resolve", side_effect=fake_resolve), \
                 mock.patch.object(web, "_snapshot_async", side_effect=fake_snapshot), \
                 mock.patch.object(web._BROWSER, "_save_state", side_effect=fake_save):
                clicked = await web._pw_dispatch_async(self.user_id, "browser_click",
                                                       {"target": "el_2", "doubleClick": True,
                                                        "button": "left", "modifiers": ["Shift"]})
                typed = await web._pw_dispatch_async(self.user_id, "browser_type",
                                                     {"target": "el_2", "text": "hello", "submit": True})
                pressed_key = await web._pw_dispatch_async(self.user_id, "browser_press_key", {"key": "Escape"})
                evaluated = await web._pw_dispatch_async(self.user_id, "browser_evaluate",
                                                         {"function": "() => 7"})
                selected = await web._pw_dispatch_async(self.user_id, "browser_select_option",
                                                        {"target": "el_2", "values": ["a", "b"]})
                return clicked, typed, pressed_key, evaluated, selected

        clicked, typed, pressed_key, evaluated, selected = asyncio.run(run_all())
        self.assertEqual(clicked["tool"], "browser_click")
        self.assertEqual(clicks[0]["click_count"], 2)
        self.assertEqual(clicks[0]["modifiers"], ["Shift"])
        self.assertEqual(typed["tool"], "browser_type")
        self.assertIn(("fill", "hello"), pressed)
        self.assertIn(("press", "Enter"), pressed)
        self.assertEqual(pressed_key["key"], "Escape")
        self.assertEqual(evaluated["result"], 7)
        self.assertEqual(selected["selected"], ["a", "b"])

    def test_console_and_network_logs_are_filtered(self):
        session = {
            "page": type("P", (), {"url": "https://example.com/"})(),
            "console": [
                {"level": "error", "text": "boom"},
                {"level": "info", "text": "hello"},
            ],
            "consoleMark": 0,
            "network": [
                {"method": "GET", "url": "https://example.com/app.js", "status": 200, "resourceType": "script"},
                {"method": "GET", "url": "https://example.com/logo.png", "status": 200, "resourceType": "image"},
                {"method": "POST", "url": "https://example.com/api/login", "status": 201, "resourceType": "fetch"},
            ],
            "navNetworkMark": 0,
            "dialogWaiters": [],
        }

        async def fake_get(_user_id):
            return session

        import asyncio
        with mock.patch.object(web._BROWSER, "_get_session", side_effect=fake_get):
            errors = asyncio.run(web._pw_dispatch_async(self.user_id, "browser_console_messages", {"level": "error"}))
            static_hidden = asyncio.run(web._pw_dispatch_async(self.user_id, "browser_network_requests", {}))
            static_shown = asyncio.run(web._pw_dispatch_async(self.user_id, "browser_network_requests", {"static": True}))
            filtered = asyncio.run(web._pw_dispatch_async(self.user_id, "browser_network_requests", {"filter": "api/"}))
        self.assertEqual(errors["count"], 1)
        self.assertEqual(errors["messages"][0]["text"], "boom")
        self.assertEqual(static_hidden["count"], 2)
        self.assertEqual(static_shown["count"], 3)
        self.assertEqual(filtered["count"], 1)
        self.assertEqual(filtered["requests"][0]["url"], "https://example.com/api/login")
        self.assertEqual(filtered["requests"][0]["index"], 1)


if __name__ == "__main__":
    unittest.main()
