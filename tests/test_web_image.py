"""Wallpaper image download tests. Run: python3 tests/test_web_image.py"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server


class FakeHeaders:
    def __init__(self, content_type, length=None):
        self.content_type = content_type
        self.length = length

    def get_content_type(self):
        return self.content_type

    def get(self, key, default=None):
        return str(self.length) if key == "Content-Length" and self.length is not None else default


class FakeImageResponse:
    def __init__(self, body, content_type="image/jpeg", url="https://cdn.example.com/photo.jpg"):
        self.body = body
        self.headers = FakeHeaders(content_type, len(body))
        self.url = url

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self, _limit=None):
        return self.body

    def geturl(self):
        return self.url


class FakeOpener:
    def __init__(self, response):
        self.response = response

    def open(self, _request, timeout=None):
        return self.response


class FakeJsonResponse:
    def __init__(self, payload):
        self.payload = payload

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def json(self):
        return self.payload

    def read(self, _limit=None):
        return json.dumps(self.payload).encode()


class WebImageTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_rejects_non_public_image_urls(self):
        with self.assertRaises(ValueError):
            server.download_public_image("http://127.0.0.1/photo.jpg")
        with self.assertRaises(ValueError):
            server.search_public_images("")

    def test_downloads_supported_image_as_data_url(self):
        response = FakeImageResponse(b"\x89PNG\r\n\x1a\nfake", "image/png")
        with mock.patch.object(server, "safe_public_url", side_effect=urlsplit), \
             mock.patch.object(server.urlrequest, "build_opener", return_value=FakeOpener(response)):
            result = server.download_public_image("https://cdn.example.com/photo.png")
        self.assertEqual(result["mime"], "image/png")
        self.assertEqual(result["bytes"], len(b"\x89PNG\r\n\x1a\nfake"))
        self.assertTrue(result["dataUrl"].startswith("data:image/png;base64,"))

    def test_proxy_returns_raw_image_bytes_for_same_origin_art(self):
        body = b"\xff\xd8\xff\xe0fake-jpeg"
        response = FakeImageResponse(body, "image/jpeg")
        with mock.patch.object(server, "safe_public_url", side_effect=urlsplit), \
             mock.patch.object(server.urlrequest, "build_opener", return_value=FakeOpener(response)):
            raw, mime = server.proxy_public_image("https://cdn.example.com/poster.jpg")
        self.assertEqual(raw, body)
        self.assertEqual(mime, "image/jpeg")

    def test_accepts_photos_larger_than_the_old_1_5_mb_cap(self):
        body = b"\xff\xd8\xff\xe0" + b"p" * (2 * 1024 * 1024)
        response = FakeImageResponse(body, "image/jpeg")
        with mock.patch.object(server, "safe_public_url", side_effect=urlsplit), \
             mock.patch.object(server.urlrequest, "build_opener", return_value=FakeOpener(response)):
            result = server.download_public_image("https://cdn.example.com/big-photo.jpg")
        self.assertEqual(result["bytes"], len(body))

    def test_proxy_cache_keeps_serving_after_the_remote_dies(self):
        body = b"\xff\xd8\xff\xe0cached-jpeg"
        response = FakeImageResponse(body, "image/jpeg")
        with mock.patch.object(server, "safe_public_url", side_effect=urlsplit), \
             mock.patch.object(server.urlrequest, "build_opener", return_value=FakeOpener(response)):
            self.assertTrue(server.warm_public_image("https://cdn.example.com/soon-gone.jpg"))
        with mock.patch.object(server, "safe_public_url", side_effect=urlsplit), \
             mock.patch.object(server.urlrequest, "build_opener",
                               side_effect=OSError("remote is gone")):
            raw, mime = server.proxy_public_image("https://cdn.example.com/soon-gone.jpg")
        self.assertEqual(raw, body)
        self.assertEqual(mime, "image/jpeg")

    def test_warm_public_image_reports_unreachable_urls(self):
        self.assertFalse(server.warm_public_image(""))
        with mock.patch.object(server, "download_public_image",
                               side_effect=ValueError("could not reach that image")):
            self.assertFalse(server.warm_public_image("https://cdn.example.com/nope.jpg"))

    def test_rejects_non_image_content(self):
        response = FakeImageResponse(b"<html>", "text/html")
        with mock.patch.object(server, "safe_public_url", side_effect=urlsplit), \
             mock.patch.object(server.urlrequest, "build_opener", return_value=FakeOpener(response)):
            with self.assertRaises(ValueError):
                server.download_public_image("https://cdn.example.com/page")

    def test_image_search_prefers_portrait_and_filters_small_images(self):
        payload = {
            "query": {
                "pages": {
                    "1": {
                        "title": "File:Landscape.jpg",
                        "imageinfo": [{
                            "mime": "image/jpeg", "width": 2000, "height": 1000,
                            "thumburl": "https://cdn.example.com/landscape.jpg",
                        }],
                    },
                    "2": {
                        "title": "File:Portrait.jpg",
                        "imageinfo": [{
                            "mime": "image/jpeg", "width": 900, "height": 1600,
                            "thumburl": "https://cdn.example.com/portrait.jpg",
                        }],
                    },
                    "3": {
                        "title": "File:Tiny.jpg",
                        "imageinfo": [{
                            "mime": "image/jpeg", "width": 100, "height": 100,
                            "thumburl": "https://cdn.example.com/tiny.jpg",
                        }],
                    },
                },
            },
        }
        with mock.patch.object(server, "safe_public_url", side_effect=urlsplit), \
             mock.patch.object(server.urlrequest, "urlopen", return_value=FakeJsonResponse(payload)):
            result = server.search_public_images("lake")
        self.assertEqual(result["query"], "lake")
        self.assertEqual([item["title"] for item in result["results"]], ["File:Portrait.jpg", "File:Landscape.jpg"])


if __name__ == "__main__":
    unittest.main()
