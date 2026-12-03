"""Git hygiene tests: agent-generated sites/apps stay out of git.

Run: python3 tests/test_gitignore.py
"""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOOK = ROOT / ".githooks" / "pre-commit"


def git(*args, cwd, env=None):
    completed = subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        text=True,
        capture_output=True,
        env=env,
        timeout=60,
    )
    return completed


class GitIgnoreTests(unittest.TestCase):
    """The .gitignore rules that keep agent output out of the repository."""

    def test_runtime_sites_and_apps_are_ignored(self):
        samples = [
            "data/users/u1/sites/demo-site/index.html",
            "data/users/u1/sites/demo-site/app.js",
            "data/users/u1/coding/scratch.py",
            "data/users/u1/workspace/images/photo.png",
            "data/users/u1/abay/demo-site.zip",
            "data/users/u1/talents/custom-book/SKILL.md",
            "data/aland.db",
            "data/provider.json",
        ]
        for sample in samples:
            with self.subTest(sample=sample):
                self.assertTrue(
                    git("check-ignore", "-q", "--", sample, cwd=ROOT).returncode == 0,
                    "%s should be ignored" % sample,
                )

    def test_conversations_notes_and_state_are_ignored(self):
        # Chat logs, journals, memories, preferences, and personal state files
        # must never be committable, wherever they appear.
        samples = [
            "data/users/u1/home_chat.jsonl",
            "data/users/u1/phone_messages.jsonl",
            "data/users/u1/alog_journal.jsonl",
            "data/users/u1/memories.jsonl",
            "data/users/u1/heartbeat_log.jsonl",
            "data/users/u1/preferences.md",
            "data/users/u1/state.json",
            "data/users/u1/room.json",
            "data/users/u1/peer_agent.json",
            "data/users/u1/heartbeat_state.json",
            "data/users/u1/browser_state.json",
            # Stray copies at the repo root (e.g. a custom --data root).
            "preferences.md",
            "state.json",
            "room.json",
            "peer_agent.json",
            "home_chat.jsonl",
            "memories.jsonl",
            ".pytests.log",
            "sub/.pytests.log",
        ]
        for sample in samples:
            with self.subTest(sample=sample):
                self.assertTrue(
                    git("check-ignore", "-q", "--", sample, cwd=ROOT).returncode == 0,
                    "%s should be ignored" % sample,
                )

    def test_profile_pictures_are_ignored(self):
        # The agent's SVG avatar and any raster profile-picture exports must
        # never be committable, wherever they appear.
        samples = [
            "data/users/u1/profile.svg",
            "data/users/u1/avatar.svg",
            # Stray copies, exports, or leftover test fixtures anywhere.
            "profile.svg",
            "profile-picture.svg",
            "profile_picture.png",
            "avatar.svg",
            "avatar.png",
            "docs/icons/theo.profile.svg",
            "tests/fixtures/agent.avatar.svg",
        ]
        for sample in samples:
            with self.subTest(sample=sample):
                self.assertTrue(
                    git("check-ignore", "-q", "--", sample, cwd=ROOT).returncode == 0,
                    "%s should be ignored" % sample,
                )

    def test_repo_root_agent_output_directories_are_ignored(self):
        # A custom --data root, stray copy, or leftover fixture at the repo
        # root must not become committable just because it sits outside data/.
        samples = [
            "sites/demo-site/index.html",
            "apps/demo-site/index.html",
            "webapps/demo-site/index.html",
            "workspace/images/photo.png",
            "coding/scratch.py",
            "generated/build.html",
            "artifacts/report.txt",
            "my-sites/sites/leak.html",
        ]
        for sample in samples:
            with self.subTest(sample=sample):
                self.assertTrue(
                    git("check-ignore", "-q", "--", sample, cwd=ROOT).returncode == 0,
                    "%s should be ignored" % sample,
                )

    def test_source_and_builtin_talent_files_stay_trackable(self):
        # The real app source and the built-in talent books must never be
        # swallowed by the agent-output patterns.
        samples = [
            "app.js",
            "server.py",
            "webapps_service.py",
            "index.html",
            "talents/web-game-designer/SKILL.md",
            "talents/data-storytelling/SKILL.md",
            "docs/index.html",
            "tests/test_gitignore.py",
            "package.json",
            "manifest.json",
            "README.md",
        ]
        for sample in samples:
            with self.subTest(sample=sample):
                self.assertFalse(
                    git("check-ignore", "-q", "--", sample, cwd=ROOT).returncode == 0,
                    "%s must remain trackable" % sample,
                )


class PreCommitHookTests(unittest.TestCase):
    """The pre-commit hook hard-blocks agent output even when force-added."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.repo = Path(self.temp.name).resolve()
        hooks = self.repo / ".githooks"
        hooks.mkdir(parents=True)
        shutil.copyfile(HOOK, hooks / "pre-commit")
        os.chmod(hooks / "pre-commit", 0o755)
        for args in (
            ["init", "--quiet"],
            ["config", "core.hooksPath", ".githooks"],
            ["config", "user.email", "test@example.com"],
            ["config", "user.name", "Test"],
        ):
            result = git(*args, cwd=self.repo)
            self.assertEqual(result.returncode, 0, result.stderr)
        (self.repo / "app.js").write_text("console.log(1);\n", encoding="utf-8")
        self.assertEqual(git("add", "app.js", cwd=self.repo).returncode, 0)

    def tearDown(self):
        self.temp.cleanup()

    def stage_agent_outputs(self):
        blocked = [
            "sites/demo-site/index.html",
            "sites/demo-site/app.js",
            "apps/demo-site/index.html",
            "webapps/demo-site/index.html",
            "workspace/images/photo.png",
            "coding/scratch.py",
            "generated/build.html",
            "artifacts/report.txt",
            "talents/custom-book/SKILL.md",
            "talents/custom-book/notes.md",
            "data/users/u1/sites/demo-site/index.html",
            "data/users/u1/abay/demo-site.zip",
            "data/users/u1/coding/scratch.py",
            "data/users/u1/workspace/images/photo.png",
            # Conversations, notes, and personal state.
            "preferences.md",
            "state.json",
            "room.json",
            "peer_agent.json",
            "heartbeat_state.json",
            "browser_state.json",
            "home_chat.jsonl",
            "phone_messages.jsonl",
            "alog_journal.jsonl",
            "memories.jsonl",
            "heartbeat_log.jsonl",
            ".pytests.log",
            "data/users/u1/home_chat.jsonl",
            "data/users/u1/preferences.md",
            "data/users/u1/state.json",
            # Agent profile pictures (SVG avatars and exports).
            "profile.svg",
            "avatar.svg",
            "docs/icons/theo.profile.svg",
        ]
        for rel in blocked:
            path = self.repo / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("agent output\n", encoding="utf-8")
            self.assertEqual(git("add", "-f", rel, cwd=self.repo).returncode, 0, rel)
        return blocked

    def test_hook_blocks_staged_agent_output(self):
        blocked = self.stage_agent_outputs()
        completed = git("commit", "-m", "should not land", cwd=self.repo)
        self.assertNotEqual(completed.returncode, 0)
        self.assertIn("Commit blocked", completed.stderr)
        for rel in blocked:
            self.assertIn(rel, completed.stderr)
        # Nothing was committed: HEAD still does not exist, and the commit
        # was refused before any object was written.
        head = git("rev-parse", "-q", "--verify", "HEAD", cwd=self.repo)
        self.assertNotEqual(head.returncode, 0)
        log = git("log", "--oneline", cwd=self.repo)
        self.assertEqual(log.stdout.strip(), "")

    def test_hook_allows_source_only_commit(self):
        completed = git("commit", "-m", "source change", cwd=self.repo)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        listing = git("ls-tree", "-r", "--name-only", "HEAD", cwd=self.repo)
        self.assertEqual(listing.stdout.splitlines(), ["app.js"])


if __name__ == "__main__":
    unittest.main()
