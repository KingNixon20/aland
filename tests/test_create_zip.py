"""create_user_zip packaging + download route helpers.

Run: python3 tests/test_create_zip.py
"""
import io
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server


class CreateZipTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        server.DATA = Path(self.temp.name)
        self.user_id = "user-1"
        user = server.user_dir(self.user_id)
        user.mkdir(parents=True, exist_ok=True)
        # Seed a tiny coding workspace without the starter files.
        coding = server.user_code_dir(self.user_id)
        (coding / "src").mkdir(parents=True, exist_ok=True)
        (coding / "src" / "app.py").write_text("print(1)\n", encoding="utf-8")
        images = user / "workspace" / "images"
        images.mkdir(parents=True, exist_ok=True)
        (images / "shot.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")

    def test_packs_workspace_files_and_inline_entries(self):
        result = server.create_user_zip(
            self.user_id,
            name="project",
            files=["src/app.py", "images/shot.png", "missing.txt"],
            entries=[{"name": "notes/readme.md", "content": "# hello\n"}],
        )
        self.assertTrue(result["ok"])
        self.assertEqual(result["name"], "project.zip")
        self.assertEqual(result["files"], 3)
        self.assertEqual(result["missing"], ["missing.txt"])
        self.assertEqual(result["shareUrl"], "/api/media/zips/project.zip")
        self.assertTrue(Path(result["path"]).is_file())

        raw, ctype, filename = server.read_user_zip(self.user_id, "project.zip")
        self.assertEqual(ctype, "application/zip")
        self.assertEqual(filename, "project.zip")
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            names = sorted(archive.namelist())
            self.assertEqual(names, ["images/shot.png", "notes/readme.md", "src/app.py"])
            self.assertEqual(archive.read("src/app.py"), b"print(1)\n")
            self.assertEqual(archive.read("notes/readme.md"), b"# hello\n")

    def test_requires_files_and_rejects_bad_names(self):
        with self.assertRaises(ValueError):
            server.create_user_zip(self.user_id, name="empty", files=[], entries=[])
        with self.assertRaises(ValueError):
            server.create_user_zip(self.user_id, name="x", entries=[{"name": "../out.txt", "content": "x"}])
        with self.assertRaises(ValueError):
            server.create_user_zip(self.user_id, name="x", entries=[{"name": ".hidden", "content": "x"}])
        with self.assertRaises(FileNotFoundError):
            server.read_user_zip(self.user_id, "nope.zip")
        # Zip stems are sanitized rather than rejected.
        result = server.create_user_zip(self.user_id, name="../evil", files=["src/app.py"])
        self.assertEqual(result["name"], "evil.zip")

    def test_all_missing_files_is_an_error(self):
        with self.assertRaises(ValueError) as ctx:
            server.create_user_zip(self.user_id, name="empty-pack", files=["nope.txt", "also-missing.md"])
        self.assertIn("missing", str(ctx.exception).lower())

    def test_packs_webapp_site_files(self):
        webapps = Path(server.DATA) / "users" / self.user_id / "sites" / "neon-drift"
        webapps.mkdir(parents=True, exist_ok=True)
        (webapps / "index.html").write_text("<!doctype html><title>Neon</title>", encoding="utf-8")
        (webapps / "app.js").write_text("console.log(1)\n", encoding="utf-8")
        result = server.create_user_zip(
            self.user_id,
            name="neon-drift",
            files=["sites/neon-drift/index.html", "sites/neon-drift"],
        )
        self.assertTrue(result["ok"])
        self.assertIn("sites/neon-drift/index.html", result["entries"])
        self.assertIn("sites/neon-drift/app.js", result["entries"])
        self.assertEqual(result["missing"], [])

    def test_sites_webapp_error_is_reported_as_missing(self):
        result = server.create_user_zip(
            self.user_id,
            name="ghost",
            files=["sites/no-such-app/index.html", "src/app.py"],
        )
        self.assertEqual(result["missing"], ["sites/no-such-app/index.html"])
        self.assertIn("src/app.py", result["entries"])


if __name__ == "__main__":
    unittest.main()
