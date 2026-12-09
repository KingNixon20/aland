"""Coding workspace storage tests.

Run: python3 tests/test_code_workspace.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server

ROOT = Path(__file__).resolve().parent.parent


class CodeWorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user(
            "coder", "Coder", "coder@example.com", "correct horse battery",
        )
        self.user_id = self.user["id"]
        self.base = Path(self.temp.name).resolve()
        self.root = server.user_code_dir(self.user_id)

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_new_account_gets_seeded_workspace(self):
        files = {entry["path"]: entry for entry in server.list_user_code_files(self.user_id)}
        self.assertIn("README.md", files)
        self.assertIn("scratch.py", files)
        content = server.read_user_code_file(self.user_id, "README.md")["file"]["content"]
        self.assertIn("ALander's coding workspace", content)

    def test_nested_file_round_trip_creates_folders(self):
        result = server.write_user_code_file(self.user_id, "src/lib/notes.txt", "hello\n")
        self.assertEqual(result["file"]["path"], "src/lib/notes.txt")
        self.assertEqual(
            server.read_user_code_file(self.user_id, "src/lib/notes.txt")["file"]["content"],
            "hello\n",
        )
        self.assertTrue((self.root / "src" / "lib" / "notes.txt").is_file())
        paths = {entry["path"] for entry in server.list_user_code_files(self.user_id)}
        self.assertIn("src/lib/notes.txt", paths)

    def test_repo_map_is_compact_deterministic_and_cached(self):
        server.write_user_code_file(
            self.user_id, "src/app.py",
            "class App:\n    pass\n\ndef main():\n    return 1\n",
        )
        server.write_user_code_file(
            self.user_id, "web/app.js",
            "export function boot() {}\nconst state = () => ({});\n",
        )
        first = server.code_workspace_map(self.user_id)
        second = server.code_workspace_map(self.user_id)
        self.assertEqual(first, second)
        self.assertIn("src/app.py -> class App, def main", first)
        self.assertIn("web/app.js -> fn boot, const state", first)
        self.assertIn("read_code_file", first)
        self.assertNotIn("return 1", first)
        self.assertNotIn("export function boot", first)

        server.write_user_code_file(self.user_id, "src/extra.py", "def helper():\n    return 2\n")
        updated = server.code_workspace_map(self.user_id)
        self.assertIn("src/extra.py -> def helper", updated)
        self.assertNotEqual(first, updated)

    def test_delete_prunes_empty_folders(self):
        server.write_user_code_file(self.user_id, "a/b/c.txt", "x")
        server.delete_user_code_file(self.user_id, "a/b/c.txt")
        self.assertFalse((self.root / "a").exists())
        with self.assertRaises(ValueError):
            server.read_user_code_file(self.user_id, "a/b/c.txt")

    def test_path_traversal_and_hidden_paths_are_rejected(self):
        for bad in ("../escape.txt", "/etc/passwd", ".env", "src/../../escape.txt", "a//b", "..", ""):
            with self.assertRaises(ValueError, msg=bad):
                server.write_user_code_file(self.user_id, bad, "nope")
        with self.assertRaises(ValueError):
            server.write_user_code_file(self.user_id, "bad*name.txt", "nope")
        with self.assertRaises(ValueError):
            server.write_user_code_file(self.user_id, "x" * 65 + ".txt", "nope")

    def test_symlinks_cannot_escape_the_workspace(self):
        outside = self.base_outside()
        (outside / "secret.txt").write_text("secret", encoding="utf-8")
        (self.root / "escape").symlink_to(outside, target_is_directory=True)
        with self.assertRaises(ValueError):
            server.write_user_code_file(self.user_id, "escape/owned.txt", "x")
        (self.root / "link.txt").symlink_to(outside / "secret.txt")
        with self.assertRaises(ValueError):
            server.read_user_code_file(self.user_id, "link.txt")
        with self.assertRaises(ValueError):
            server.write_user_code_file(self.user_id, "link.txt", "x")

    def base_outside(self):
        path = self.base / "outside"
        path.mkdir(exist_ok=True)
        return path

    def test_file_size_limit_and_utf8_only(self):
        with self.assertRaises(ValueError):
            server.write_user_code_file(self.user_id, "big.txt", "x" * (server.CODE_MAX_FILE_BYTES + 1))
        binary = self.root / "binary.bin"
        binary.write_bytes(b"\xff\xfe\x00\x00")
        with self.assertRaises(ValueError):
            server.read_user_code_file(self.user_id, "binary.bin")
        self.assertTrue(any(entry["path"] == "binary.bin" for entry in server.list_user_code_files(self.user_id)))

    def test_reset_restores_starter_files(self):
        server.write_user_code_file(self.user_id, "custom.txt", "x")
        server.reset_user_code_workspace(self.user_id)
        paths = {entry["path"] for entry in server.list_user_code_files(self.user_id)}
        self.assertEqual(paths, {"README.md", "scratch.py"})

    def test_code_tab_replaces_world_on_the_home_bar(self):
        html = (ROOT / "index.html").read_text(encoding="utf-8")
        self.assertIn('data-view="code"', html)
        self.assertIn('id="code-screen"', html)
        self.assertIn(">Code</span>", html)
        self.assertNotIn('data-view="world"', html)
        app = (ROOT / "app.js").read_text(encoding="utf-8")
        for marker in ("openCodeScreen", "closeCodeScreen", "loadCodeFiles", "/api/code/files", "openCodeAt"):
            self.assertIn(marker, app)

    def test_chat_file_links_open_the_code_tab(self):
        app = (ROOT / "app.js").read_text(encoding="utf-8")
        chat = (ROOT / "chat.js").read_text(encoding="utf-8")
        agent = (ROOT / "agent.js").read_text(encoding="utf-8")
        styles = (ROOT / "styles.css").read_text(encoding="utf-8")
        # The file attachment shape survives normalisation and resolves paths
        # that stay inside the workspace sandbox.
        for marker in ('raw.type === "file"', "normalizeCodeWorkspacePath", "type: \"file\""):
            self.assertIn(marker, app)
        # Chat renders tappable file chips and inline path links into the Code tab.
        for marker in ("data-chat-file-path", "chat-file-link", "fileChipMarkup", "openChatFile"):
            self.assertIn(marker, chat)
        for marker in (".chat-chip-file", ".chat-file-link", ".chat-file-chips"):
            self.assertIn(marker, styles)
        # The agent attaches the files a turn wrote to its final chat reply.
        for marker in ("collectWrittenFiles", "fileAttachmentFor", "write_code_file"):
            self.assertIn(marker, agent)


if __name__ == "__main__":
    unittest.main()
