"""Video search / download tests. Run: python3 tests/test_web_video.py"""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import web_tools_service


class FakeHeaders:
    def __init__(self, content_type, length=None):
        self.content_type = content_type
        self.length = length

    def get_content_type(self):
        return self.content_type

    def get(self, key, default=None):
        return str(self.length) if key == "Content-Length" and self.length is not None else default


class FakeVideoResponse:
    def __init__(self, body, content_type="video/mp4", url="https://cdn.example.com/clip.mp4"):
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


class WebVideoTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.user_id = "user-video-tests"
        (Path(self._tmp.name) / "users" / self.user_id).mkdir(parents=True)

    def test_rejects_watch_page_links(self):
        with self.assertRaises(web_tools_service.WebToolsError) as ctx:
            web_tools_service.download_web_video(
                self.user_id, "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            )
        self.assertIn("watch-page", str(ctx.exception))

    def test_downloads_direct_mp4_into_workspace_videos(self):
        body = b"\x00\x00\x00\x18ftypmp42fake"
        response = FakeVideoResponse(body)
        with mock.patch.object(web_tools_service, "safe_public_url", side_effect=urlsplit), \
             mock.patch.object(web_tools_service, "_data_root", return_value=Path(self._tmp.name)), \
             mock.patch.object(web_tools_service, "_BROWSER") as browser, \
             mock.patch.object(web_tools_service.urlrequest, "build_opener", return_value=FakeOpener(response)):
            browser.has_session.return_value = False
            result = web_tools_service.download_web_video(
                self.user_id, "https://cdn.example.com/clip.mp4", filename="demo clip.mp4",
            )
        self.assertTrue(result["ok"])
        self.assertEqual(result["mime"], "video/mp4")
        self.assertTrue(result["localPath"].startswith("workspace/videos/"))
        self.assertTrue(result["shareUrl"].startswith("/api/media/videos/"))
        self.assertTrue(result["shareUrl"].endswith(".mp4"))
        saved = Path(self._tmp.name) / "users" / self.user_id / "workspace" / "videos"
        files = list(saved.glob("*-demo-clip.mp4"))
        self.assertEqual(len(files), 1)
        self.assertEqual(files[0].read_bytes(), body)

    def test_rejects_non_video_content(self):
        response = FakeVideoResponse(b"<html>", "text/html", url="https://cdn.example.com/page")
        with mock.patch.object(web_tools_service, "safe_public_url", side_effect=urlsplit), \
             mock.patch.object(web_tools_service, "_data_root", return_value=Path(self._tmp.name)), \
             mock.patch.object(web_tools_service, "_BROWSER") as browser, \
             mock.patch.object(web_tools_service.urlrequest, "build_opener", return_value=FakeOpener(response)):
            browser.has_session.return_value = False
            with self.assertRaises(web_tools_service.WebToolsError):
                web_tools_service.download_web_video(self.user_id, "https://cdn.example.com/page")

    def test_read_workspace_video_serves_saved_bytes(self):
        directory = Path(self._tmp.name) / "users" / self.user_id / "workspace" / "videos"
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "1-demo.mp4").write_bytes(b"fake-mp4")
        with mock.patch.object(web_tools_service, "_data_root", return_value=Path(self._tmp.name)):
            raw, ctype = web_tools_service.read_workspace_video(self.user_id, "1-demo.mp4")
        self.assertEqual(raw, b"fake-mp4")
        self.assertEqual(ctype, "video/mp4")

    def test_read_workspace_video_refuses_path_tricks(self):
        with mock.patch.object(web_tools_service, "_data_root", return_value=Path(self._tmp.name)):
            with self.assertRaises(ValueError):
                web_tools_service.read_workspace_video(self.user_id, "../secrets.txt")
            with self.assertRaises(ValueError):
                web_tools_service.read_workspace_video(self.user_id, "clip.txt")

    def test_free_video_search_falls_back_to_youtube_html(self):
        html = (
            '<html>"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"Demo clip"}]}'
            '"videoId":"aaaaaaaaaaa","title":{"runs":[{"text":"Other"}]}'
            '</html>'
        )

        class FakeSearchResponse:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self, _limit=None):
                return html.encode()

        with mock.patch.object(web_tools_service, "DDGS", None), \
             mock.patch.object(web_tools_service, "safe_public_url", side_effect=urlsplit), \
             mock.patch.object(web_tools_service, "_data_root", return_value=Path(self._tmp.name)), \
             mock.patch.object(web_tools_service.urlrequest, "urlopen", return_value=FakeSearchResponse()):
            result = web_tools_service.free_video_search("demo", max_results=2, user_id=self.user_id)
        self.assertEqual(result["backend"], "youtube-html")
        self.assertEqual(len(result["results"]), 2)
        self.assertIn("youtube.com/watch?v=dQw4w9WgXcQ", result["results"][0]["url"])


if __name__ == "__main__":
    unittest.main()
