"""Static asset routing tests. Run: python3 tests/test_static_pages.py"""
import json
import re
import struct
import sys
import threading
import unittest
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import server


class StaticPageTests(unittest.TestCase):
    def test_phone_os_bundle_is_served(self):
        self.assertEqual(server.PAGES.get("/phone-os.js"), "phone-os.js")
        self.assertEqual(server.PAGES.get("/akea.js"), "akea.js")
        self.assertEqual(server.PAGES.get("/phone-messages.js"), "phone-messages.js")

    def test_local_index_assets_are_whitelisted(self):
        html = (ROOT / "index.html").read_text()
        refs = re.findall(r'<(?:script|link)[^>]+(?:src|href)="([^"]+)"', html)
        local = [
            ref for ref in refs
            if not ref.startswith("http") and (ROOT / ref.split("?", 1)[0]).is_file()
        ]
        missing = [ref for ref in local if "/" + ref.split("?", 1)[0] not in server.PAGES]
        self.assertEqual(missing, [], f"index.html references files the server will 404: {missing}")

    def test_room3d_vendor_import_is_whitelisted(self):
        source = (ROOT / "room3d.js").read_text()
        match = re.search(r'from\s+"(\.\/vendor\/[^"?]+)', source)
        self.assertIsNotNone(match, "room3d.js should import its vendored Three.js module")
        route = "/" + match.group(1).removeprefix("./")
        self.assertIn(route, server.PAGES)

    def test_auth_gate_is_wired(self):
        self.assertEqual(server.PAGES.get("/auth.js"), "auth.js")
        self.assertEqual(server.PAGES.get("/setup.js"), "setup.js")
        self.assertEqual(server.PAGES.get("/traits.js"), "traits.js")
        self.assertTrue((ROOT / "auth.js").is_file())
        self.assertTrue((ROOT / "setup.js").is_file())
        self.assertTrue((ROOT / "traits.js").is_file())
        html = (ROOT / "index.html").read_text()
        for marker in ('id="auth-gate"', 'src="auth.js', 'id="auth-signin-form"', 'id="auth-signup-form"',
                       'id="setup-screen"', 'src="setup.js', 'src="traits.js"'):
            self.assertIn(marker, html)
        self.assertIn('data-signout', html)
        self.assertIn('Log Out', html)
        self.assertNotIn('data-open="decor"', html)
        self.assertIn('data-delete-account', (ROOT / "app.js").read_text())
        sw = (ROOT / "sw.js").read_text()
        for asset in ('"/auth.js"', '"/setup.js"', '"/traits.js"'):
            self.assertIn(asset, sw)

    def test_page_loader_is_wired(self):
        self.assertEqual(server.PAGES.get("/loader.js"), "loader.js")
        html = (ROOT / "index.html").read_text()
        # The overlay must be in the initial HTML, ahead of the gate and app,
        # so it paints before any script runs.
        self.assertLess(html.index('id="app-loader"'), html.index('id="auth-gate"'))
        self.assertLess(html.index('id="app-loader"'), html.index('id="app"'))
        for marker in ('app-loader-bubbles', 'app-loader-text', 'id="app-loader-text"', 'aland.loader.line', 'src="loader.js'):
            self.assertIn(marker, html)
        self.assertIn('"/loader.js"', (ROOT / "sw.js").read_text())

    def test_manifest_is_installable(self):
        self.assertEqual(server.PAGES.get("/manifest.json"), "manifest.json")
        manifest = json.loads((ROOT / "manifest.json").read_text())
        self.assertEqual(manifest["start_url"], "/")
        self.assertEqual(manifest["scope"], "/")
        self.assertEqual(manifest["display"], "standalone")
        self.assertTrue(manifest["name"])
        self.assertTrue(manifest["short_name"])
        self.assertIn("background_color", manifest)
        self.assertIn("theme_color", manifest)
        sizes = {icon["sizes"] for icon in manifest["icons"]}
        self.assertIn("192x192", sizes)
        self.assertIn("512x512", sizes)
        self.assertTrue(any(icon.get("purpose") == "maskable" for icon in manifest["icons"]))
        for icon in manifest["icons"]:
            self.assertTrue((ROOT / icon["src"].lstrip("/")).is_file(), icon["src"])
            self.assertIn("/" + icon["src"].lstrip("/"), server.PAGES)

    def test_pwa_assets_are_served(self):
        for route in ("/sw.js", "/pwa.js", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png"):
            self.assertIn(route, server.PAGES)
        sw = (ROOT / "sw.js").read_text()
        self.assertIn('addEventListener("install"', sw)
        self.assertIn('addEventListener("activate"', sw)
        self.assertIn('addEventListener("fetch"', sw)
        self.assertIn("skipWaiting", sw)
        self.assertIn("clients.claim", sw)
        html = (ROOT / "index.html").read_text()
        self.assertIn('rel="manifest"', html)
        self.assertIn('src="pwa.js"', html)

    def test_aemail_is_wired_read_only_and_starts_empty(self):
        phone = (ROOT / "phone-os.js").read_text()
        app = (ROOT / "app.js").read_text()
        server_py = (ROOT / "server.py").read_text()
        for marker in ('data-aemail-search', 'data-aemail-drawer-open', 'data-aemail-message',
                       'data-aemail-reader-back', 'View Only', 'Nothing in ',
                       'No email account connected'):
            self.assertIn(marker, phone)
        # The human-facing app must not grow compose, reply, or delete controls.
        for forbidden in ('data-aemail-send', 'data-aemail-reply', 'data-aemail-delete',
                          'aemail-compose', 'aemail-reply-box'):
            self.assertNotIn(forbidden, phone)
        for marker in ('me-email-panel', 'email-config-form', 'data-email-test',
                       'data-email-disconnect', '/api/email/config'):
            self.assertIn(marker, app)
        for marker in ('agent_email_configs', 'agent_emails', '/api/email/messages',
                       '/api/email/agent/send', 'send_agent_email'):
            self.assertIn(marker, server_py)

    def test_free_web_browsing_tools_are_wired(self):
        service = (ROOT / "web_tools_service.py").read_text()
        server_py = (ROOT / "server.py").read_text()
        mcp = (ROOT / "mcp.js").read_text()
        app = (ROOT / "app.js").read_text()
        for marker in ("def free_web_search", "def free_image_search", "class BrowserManager",
                       "def browser_open", "def browser_interact", "def download_web_image",
                       "def browser_solve_captcha", "def browser_screenshot", "def _screenshot_async",
                       "def detect_challenge",
                       "def solve_captcha_token", "def challenge_summary",
                       "def _static_submit_form", "def _submit_form_async",
                       "browser_state.json", "MAX_IMAGE_BYTES", "SNAPSHOT_TEXT_LIMIT"):
            self.assertIn(marker, service)
        for marker in ("web_tools_service", "/api/web/image-search", "/api/web/browser/open",
                       "/api/web/browser/interact", "/api/web/browser/captcha",
                       "/api/web/browser/screenshot", "/api/web/download-image", "reset_user_web_data"):
            self.assertIn(marker, server_py)
        for marker in ("web_search", "web_image_search", "browser_open", "browser_interact",
                       "captcha_solve", "browserCaptchaSolve", "browser_screenshot", "browserScreenshot",
                       "download_image",
                       "aemail_send_email"):
            self.assertIn(marker, mcp)
        self.assertIn("addAlbumPhoto", app)

    def test_captcha_intervention_card_is_wired_into_chat(self):
        chat = (ROOT / "chat.js").read_text()
        styles = (ROOT / "styles.css").read_text()
        app = (ROOT / "app.js").read_text()
        agent = (ROOT / "agent.js").read_text()
        # The attachment type and the distinct intervention markup.
        for marker in ('type === "captcha"', "interventionMarkup", "chat-msg intervention",
                       "chat-bubble-intervention", "chat-captcha", "Human check needed",
                       "shield-alert", "Waiting for you"):
            self.assertIn(marker, chat)
        # Distinct "materials and graphics" so it never looks like a plain bubble.
        for marker in (".chat-bubble-intervention", ".chat-captcha", ".chat-captcha-icon",
                       "captchaPulse", ".chat-captcha-status", ".chat-captcha-steps"):
            self.assertIn(marker, styles)
        # Normalisation accepts the captcha attachment and keeps the cleared flag.
        for marker in ('raw.type === "captcha"', "normalizeChatAttachment",
                       "message.captchaCleared"):
            self.assertIn(marker, app)
        # The agent raises the intervention and flips it to cleared after a solve.
        for marker in ("notifyCaptchaIntervention", "maybeNotifyCaptcha",
                       "markCaptchaInterventionCleared", "Asked the human to clear a CAPTCHA"):
            self.assertIn(marker, agent)

    def test_user_messages_stay_unread_until_the_agent_replies(self):
        app = (ROOT / "app.js").read_text()
        agent = (ROOT / "agent.js").read_text()
        chat = (ROOT / "chat.js").read_text()
        styles = (ROOT / "styles.css").read_text()
        # The shared "awaiting a reply" predicate lives in app.js.
        for marker in ("function agentHasRepliedTo", "function isUserMessageAwaitingReply",
                       "function unreadUserMessages", "function unreadAgentMessages"):
            self.assertIn(marker, app)
        # The red badge shows only unseen agent replies, never pending user notes.
        self.assertIn("const count = unreadAgentMessages().length;", app)
        self.assertNotIn("unreadUserMessages().length + unreadAgentMessages().length", app)
        # The agent claims a note the moment its turn starts (readAt/status set
        # and persisted) so a failed or timed-out turn can never replay it; a
        # failure gets at most one automatic retry instead of a fresh unread.
        self.assertIn("claimUserMessages", agent)
        self.assertIn("retryCount", agent)
        self.assertIn("MAX_MESSAGE_RETRIES", agent)
        self.assertNotIn("delete message.readAt;\n        delete message.handledAt", agent)
        # A paused turn is finalized and traced, without posting a status
        # message into the chat.
        self.assertIn("finalizeFailedTurn", agent)
        self.assertNotIn("Paused while working on", agent)
        # Only a real reply (or an explicit empty turn) clears the pending flag.
        self.assertIn("delete message.unread", agent)
        # The chat sends the note flagged unread and shows an awaiting tick.
        self.assertIn("unread: true", chat)
        self.assertIn('stateName = awaiting ? "PENDING"', chat)
        self.assertIn("Waiting for", chat)
        # The pending tick has its own styling.
        self.assertIn('chat-tick[data-state="PENDING"]', styles)

    def test_agent_ledger_is_wired(self):
        html = (ROOT / "index.html").read_text()
        app = (ROOT / "app.js").read_text()
        mcp = (ROOT / "mcp.js").read_text()
        lifecycle = (ROOT / "lifecycle.js").read_text()
        self.assertIn('data-open="notes"', html)
        self.assertIn('id="notes-latest"', html)
        self.assertIn("Agent Notes", html)
        self.assertNotIn('data-open="goal"', html)
        for marker in ("agentNotes:", "showAgentNotes", "noteKindLabel", "A read-only record"):
            self.assertIn(marker, app)
        for marker in ("read_agent_notes", "write_agent_note", "private agent ledger",
                       "browsing the web without being asked"):
            self.assertIn(marker, mcp)
        self.assertIn("AGENT_LEDGER_GUIDANCE", lifecycle)

    def test_heartbeat_messages_are_guarded(self):
        server_py = (ROOT / "server.py").read_text()
        agent = (ROOT / "agent.js").read_text()
        lifecycle = (ROOT / "lifecycle.js").read_text()
        for marker in ("def can_send_proactive_message", "proactive_messages",
                       "/api/agent/proactive/check", "/api/agent/proactive/reset",
                       "clear_proactive_topics"):
            self.assertIn(marker, server_py)
        for marker in ("pushAutonomousMessage", "Heartbeat message suppressed",
                       "autonomous background heartbeat tick", "reminder:email_auth_error"):
            self.assertIn(marker, agent)
        self.assertIn("Never send a chat message just to report routine", lifecycle)

    def test_akea_real_photo_art_is_wired(self):
        akea = (ROOT / "akea.js").read_text()
        room = (ROOT / "room-schema.js").read_text()
        room3d = (ROOT / "room3d.js").read_text()
        phone = (ROOT / "phone-os.js").read_text()
        server_py = (ROOT / "server.py").read_text()
        for marker in ("art-cola-1954", "art-dolomites-1928", "art-casino-1920",
                       "imageUrl", "imageAspect", "imageCredit"):
            self.assertIn(marker, akea)
        self.assertIn("normalizeImageUrl", room)
        self.assertIn("artworkPhotoUrl", room3d)
        self.assertIn("TextureLoader", room3d)
        self.assertIn("akeaPhotoSrc", phone)
        for marker in ("itemThumbnail", "mountItemPreview", "unmountItemPreview", "previewState"):
            self.assertIn(marker, room3d)
        for marker in ("data-akea-preview3d", "akea-product-preview", "aland:akea-preview"):
            self.assertIn(marker, phone)
        for marker in ("/api/akea/photo", "proxy_public_image"):
            self.assertIn(marker, server_py)

    def test_pwa_icons_are_valid_pngs(self):
        expected = {
            "icons/icon-192.png": (192, 192),
            "icons/icon-512.png": (512, 512),
            "icons/icon-maskable-512.png": (512, 512),
        }
        for name, size in expected.items():
            data = (ROOT / name).read_bytes()
            self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n", name)
            width, height = struct.unpack(">II", data[16:24])
            self.assertEqual((width, height), size, name)

    def test_marketing_site_assets_resolve_under_site_dir(self):
        self.assertEqual(server.SITE_DIR, ROOT / "docs")
        for rel in ("index.html", "styles.css", "script.js"):
            path, ctype = server.serve_site_asset(rel)
            self.assertIsNotNone(path, rel)
            self.assertTrue(path.is_file(), rel)
            self.assertEqual(path.parent, server.SITE_DIR.resolve())
        for icon in server.SITE_ICON_NAMES:
            path, ctype = server.serve_site_asset("icons/" + icon)
            self.assertIsNotNone(path, icon)
            self.assertEqual(ctype, "image/png", icon)

    def test_marketing_site_rejects_escapes_and_unknown_files(self):
        for bad in ("../server.py", "server.py", "icons/index.html",
                    "unknown.txt", "data/aland.db", "icons/../../server.py"):
            path, ctype = server.serve_site_asset(bad)
            self.assertIsNone(path, bad)
            self.assertIsNone(ctype, bad)
        # Traversal that stays inside docs/ still resolves to a whitelisted file.
        path, ctype = server.serve_site_asset("icons/../index.html")
        self.assertIsNotNone(path)
        self.assertEqual(path.name, "index.html")
        # Directory requests fall back to the site index.
        path, ctype = server.serve_site_asset("/")
        self.assertIsNotNone(path)
        self.assertEqual(path.name, "index.html")

    def test_marketing_site_pages_are_wired_in_handler(self):
        source = (ROOT / "server.py").read_text()
        for marker in ('path == "/site" or path.startswith("/site/")',
                       "def _serve_site", "serve_site_asset", "SITE_CSP",
                       'extra={"Location": "/site/"}'):
            self.assertIn(marker, source)
        # /site must not shadow the app's own / or asset routes.
        self.assertNotIn('"/site"', server.PAGES)
        html = (server.SITE_DIR / "index.html").read_text()
        self.assertIn("KingNixon20/aland", html)
        self.assertIn('rel="stylesheet" href="styles.css"', html)
        self.assertIn('src="script.js"', html)

    def test_marketing_site_css_is_structurally_sound(self):
        css = (server.SITE_DIR / "styles.css").read_text()
        # Balanced braces and no rules stranded at the top level: every opening
        # brace must be closed before the file ends (a past edit left .mobile-menu
        # open for 600 lines, silently nesting the whole site inside it).
        self.assertEqual(css.count("{"), css.count("}"), "unbalanced braces in styles.css")
        depth = 0
        for line_no, line in enumerate(css.splitlines(), 1):
            depth += line.count("{") - line.count("}")
            self.assertGreaterEqual(depth, 0, f"extra closing brace at line {line_no}")
        self.assertEqual(depth, 0, "unclosed rule block in styles.css")
        # Every class the HTML uses must be styled, so sections cannot silently
        # lose their rules again.
        html = (server.SITE_DIR / "index.html").read_text()
        classes = set()
        for match in re.finditer(r'class="([^"]+)"', html):
            classes.update(match.group(1).split())
        missing = sorted(name for name in classes if "." + name not in css)
        self.assertEqual(missing, [], f"HTML classes with no CSS rules: {missing}")

    def test_loop_guidance_library_is_served_and_valid(self):
        # The coding-loop heartbeat loads its editable reminder library over
        # HTTP; the static fallback must serve guidance/*.json.
        self.assertTrue((ROOT / "guidance" / "loop-guidance.json").is_file())
        self.assertTrue((ROOT / "loop-heartbeat.js").is_file())
        library = json.loads((ROOT / "guidance" / "loop-guidance.json").read_text())
        self.assertIn("config", library)
        self.assertIn("preamble", library)
        self.assertGreaterEqual(len(library.get("reminders", [])), 15)
        # The browser fetch and the script tag are wired.
        agent = (ROOT / "agent.js").read_text()
        self.assertIn('fetch("guidance/loop-guidance.json"', agent)
        html = (ROOT / "index.html").read_text()
        self.assertIn('src="loop-heartbeat.js', html)

        import tempfile
        temp = tempfile.TemporaryDirectory()
        original = server.DATA
        server.DATA = Path(temp.name)
        try:
            server.init_db()
            httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            base = "http://127.0.0.1:%d" % httpd.server_address[1]
            try:
                with urllib.request.urlopen(base + "/guidance/loop-guidance.json", timeout=10) as response:
                    self.assertEqual(response.status, 200)
                    served = json.loads(response.read())
                self.assertEqual(served.get("name"), "loop-guidance")
            finally:
                httpd.shutdown()
                httpd.server_close()
                thread.join(timeout=3)
        finally:
            server.DATA = original
            temp.cleanup()


if __name__ == "__main__":
    unittest.main()
