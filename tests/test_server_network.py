"""Network bind / tunnel helper tests. Run: python3 tests/test_server_network.py"""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server


class ServerNetworkTests(unittest.TestCase):
    def test_normalize_bind_host_accepts_every_interface(self):
        self.assertEqual(server.normalize_bind_host("*"), "0.0.0.0")
        self.assertEqual(server.normalize_bind_host("all"), "0.0.0.0")
        self.assertEqual(server.normalize_bind_host("0.0.0.0"), "0.0.0.0")
        self.assertEqual(server.normalize_bind_host("192.168.1.10"), "192.168.1.10")

    def test_loopback_vs_wildcard_detection(self):
        self.assertTrue(server.is_loopback_bind("127.0.0.1"))
        self.assertTrue(server.is_loopback_bind("localhost"))
        self.assertFalse(server.is_loopback_bind("0.0.0.0"))
        self.assertFalse(server.is_loopback_bind("*"))
        self.assertTrue(server.is_wildcard_bind("0.0.0.0"))
        self.assertTrue(server.is_wildcard_bind("::"))
        self.assertFalse(server.is_wildcard_bind("10.0.0.5"))

    def test_generate_bind_password_stores_secret_under_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(server, "DATA", Path(tmp)):
                password = server.generate_bind_password()
                saved = (Path(tmp) / "aland-password.txt").read_text(encoding="utf-8").strip()
        self.assertGreaterEqual(len(password), 24)
        self.assertEqual(server.PASSWORD, password)
        self.assertEqual(server.PASSWORD_SOURCE, "generated")
        self.assertEqual(saved, password)

    def test_insecure_bind_skips_password(self):
        original = server.PASSWORD
        try:
            server.ensure_bind_password(insecure=True)
            self.assertEqual(server.PASSWORD, "")
            self.assertEqual(server.PASSWORD_SOURCE, "insecure")
        finally:
            server.PASSWORD = original

    def test_extract_public_url_from_tunnel_logs(self):
        cloudflared = server._extract_public_url(
            "cloudflared", "INF +-------------------------------------------------------+\nINF |  https://quiet-frost-abc123.trycloudflare.com          |\n"
        )
        self.assertEqual(cloudflared, "https://quiet-frost-abc123.trycloudflare.com")
        ngrok = server._extract_public_url(
            "ngrok", "url=https://demo-app.ngrok-free.app\n"
        )
        self.assertEqual(ngrok, "https://demo-app.ngrok-free.app")
        ssh = server._extract_public_url(
            "ssh", "Connect to https://abcdef.localhost.lol or http://abcdef.localhost.lol\n"
        )
        self.assertTrue(ssh.startswith("https://"))

    def test_start_public_tunnel_off_returns_none(self):
        self.assertIsNone(server.start_public_tunnel(8080, "off"))

    def test_handler_accepts_any_host_when_not_loopback_only(self):
        class FakeHandler:
            headers = {"Host": "bot.example.com:8080"}

        handler = FakeHandler()
        bound = server.Handler._host_ok.__get__(handler, server.Handler)
        with mock.patch.object(server, "LOOPBACK_ONLY", False):
            self.assertTrue(bound())
        with mock.patch.object(server, "LOOPBACK_ONLY", True):
            self.assertFalse(bound())
            handler.headers = {"Host": "127.0.0.1:8080"}
            self.assertTrue(bound())

    def test_client_ip_trusts_proxy_headers(self):
        class FakeHandler:
            headers = {
                "X-Forwarded-For": "203.0.113.9, 10.0.0.1",
                "X-Real-IP": "203.0.113.9",
            }
            client_address = ("10.0.0.1", 12345)

        handler = FakeHandler()
        bound = server.Handler._client_ip.__get__(handler, server.Handler)
        self.assertEqual(bound(), "203.0.113.9")

    def test_secure_request_follows_forwarded_proto(self):
        class FakeHandler:
            headers = {"X-Forwarded-Proto": "https"}

        handler = FakeHandler()
        bound = server.Handler._secure_request.__get__(handler, server.Handler)
        self.assertTrue(bound())
        handler.headers = {"X-Forwarded-Proto": "http"}
        self.assertFalse(bound())
        handler.headers = {"Forwarded": "for=1.2.3.4;proto=https;host=bot.example"}
        self.assertTrue(bound())

    def test_csp_allows_video_embeds_and_media(self):
        self.assertIn("frame-src", server.CSP)
        self.assertIn("youtube-nocookie.com", server.CSP)
        self.assertIn("player.vimeo.com", server.CSP)
        self.assertIn("media-src", server.CSP)


if __name__ == "__main__":
    unittest.main()