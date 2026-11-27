"""Coding sandbox guard tests.

Run: python3 tests/test_guard_edits.py
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GUARD = ROOT / "guard-edits.py"


class GuardTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name).resolve()
        self.home = self.base / "home"
        self.prefix = self.base / "prefix"
        self.sandbox = self.home / "work"
        self.config_dir = self.home / ".claude"
        self.hooks = self.config_dir / "hooks"
        for path in (self.sandbox, self.hooks, self.prefix / "bin"):
            path.mkdir(parents=True, exist_ok=True)
        self.config = self.base / "guard.conf"
        self.config.write_text(json.dumps({
            "sandbox_root": str(self.sandbox),
            "additional_write_roots": [],
            "extra_protected": [str(self.hooks / "guard-edits.py")],
        }), encoding="utf-8")

    def tearDown(self):
        self.temp.cleanup()

    def run_guard(self, event):
        env = dict(os.environ)
        env.update({
            "HOME": str(self.home),
            "PREFIX": str(self.prefix),
            "CC_GUARD_CONFIG": str(self.config),
        })
        completed = subprocess.run(
            [sys.executable, str(GUARD)],
            input=json.dumps(event), text=True, capture_output=True,
            env=env, timeout=20,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        return completed.stdout.strip()

    def assert_allowed(self, event):
        output = self.run_guard(event)
        self.assertEqual(output, "", output)

    def assert_denied(self, event, fragment=None):
        output = self.run_guard(event)
        self.assertTrue(output, "expected a denial")
        payload = json.loads(output)
        decision = payload["hookSpecificOutput"]
        self.assertEqual(decision["permissionDecision"], "deny")
        if fragment:
            self.assertIn(fragment, decision["permissionDecisionReason"])

    def edit(self, path, **extra):
        return {
            "tool_name": "Edit",
            "cwd": str(self.sandbox),
            "tool_input": {"file_path": str(path), **extra},
        }

    def bash(self, command, cwd=None):
        return {
            "tool_name": "Bash",
            "cwd": str(cwd or self.sandbox),
            "tool_input": {"command": command},
        }

    def test_edit_inside_sandbox_is_allowed(self):
        self.assert_allowed(self.edit(self.sandbox / "app.py"))

    def test_relative_edit_inside_sandbox_is_allowed(self):
        self.assert_allowed({
            "tool_name": "Write",
            "cwd": str(self.sandbox),
            "tool_input": {"file_path": "src/new_file.py"},
        })

    def test_edit_outside_sandbox_is_denied(self):
        outside = self.base / "outside.py"
        self.assert_denied(self.edit(outside), "outside the coding sandbox")

    def test_parent_directory_escape_is_denied(self):
        self.assert_denied({
            "tool_name": "Write",
            "cwd": str(self.sandbox),
            "tool_input": {"file_path": "../escape.py"},
        }, "outside the coding sandbox")

    def test_symlink_escaping_the_sandbox_is_denied(self):
        outside = self.base / "secret.txt"
        outside.write_text("secret", encoding="utf-8")
        link = self.sandbox / "link.txt"
        link.symlink_to(outside)
        self.assert_denied(self.edit(link), "outside the coding sandbox")

    def test_edit_of_claude_settings_is_denied(self):
        self.assert_denied(self.edit(self.config_dir / "settings.json"),
                           "Claude Code's own files")

    def test_edit_of_credentials_and_binaries_is_denied(self):
        for path in (
            self.home / ".claude.json",
            self.home / ".local" / "share" / "claude" / "versions" / "1.2.3",
            self.prefix / "bin" / "claude",
        ):
            self.assert_denied(self.edit(path), "Claude Code's own files")

    def test_editing_project_agent_config_is_denied(self):
        (self.sandbox / ".claude").mkdir()
        self.assert_denied(self.edit(self.sandbox / ".claude" / "settings.json"),
                           "agent configuration")

    def test_multiedit_is_denied_when_any_target_escapes(self):
        event = {
            "tool_name": "MultiEdit",
            "cwd": str(self.sandbox),
            "tool_input": {"edits": [
                {"file_path": str(self.sandbox / "ok.py")},
                {"file_path": str(self.base / "nope.py")},
            ]},
        }
        self.assert_denied(event, "outside the coding sandbox")

    def test_notebook_edit_is_denied_outside(self):
        event = {
            "tool_name": "NotebookEdit",
            "cwd": str(self.sandbox),
            "tool_input": {"notebook_path": str(self.base / "notebook.ipynb")},
        }
        self.assert_denied(event, "outside the coding sandbox")

    def test_edit_without_a_path_is_denied(self):
        self.assert_denied({
            "tool_name": "Edit",
            "cwd": str(self.sandbox),
            "tool_input": {"old_string": "a", "new_string": "b"},
        }, "did not name a path")

    def test_non_edit_tools_are_ignored(self):
        self.assert_allowed({
            "tool_name": "Read",
            "cwd": str(self.sandbox),
            "tool_input": {"file_path": "/etc/hosts"},
        })

    def test_bash_redirection_outside_is_denied(self):
        self.assert_denied(self.bash("echo pwned > /etc/hosts"), "outside the coding sandbox")

    def test_bash_redirection_inside_is_allowed(self):
        self.assert_allowed(self.bash("echo hello > notes.txt"))
        self.assert_allowed(self.bash("make | tee build.log"))

    def test_bash_cd_outside_is_denied(self):
        self.assert_denied(self.bash("cd .. && echo hello > notes.txt"), "leave the coding sandbox")

    def test_bash_cd_inside_then_relative_write_is_allowed(self):
        (self.sandbox / "src").mkdir()
        self.assert_allowed(self.bash("cd src && echo hello > notes.txt"))

    def test_bash_sed_and_copy_outside_are_denied(self):
        self.assert_denied(self.bash("sed -i s/a/b/ /etc/hosts"), "outside the coding sandbox")
        self.assert_denied(self.bash("cp notes.txt /etc/hosts"), "outside the coding sandbox")

    def test_bash_rm_inside_is_allowed_and_outside_is_denied(self):
        self.assert_allowed(self.bash("rm -rf build"))
        self.assert_denied(self.bash("rm -rf /etc"), "outside the coding sandbox")

    def test_bash_touching_claude_config_is_denied(self):
        self.assert_denied(self.bash("cat ~/.claude/settings.json"), "read-only to the agent")
        self.assert_denied(self.bash("echo x >> $HOME/.claude/settings.json"), "read-only to the agent")

    def test_bash_find_delete_and_archive_targets_outside_are_denied(self):
        self.assert_denied(self.bash("find /etc -name '*.conf' -delete"),
                           "outside the coding sandbox")
        self.assert_denied(self.bash("tar -xf archive.tar -C /etc"),
                           "outside the coding sandbox")
        self.assert_denied(self.bash("npm --prefix /etc install"),
                           "outside the coding sandbox")
        self.assert_allowed(self.bash("make -C build"))

    def test_bash_unknown_variable_write_target_is_denied(self):
        self.assert_denied(self.bash("TARGET=/etc/hosts; echo x > $TARGET"),
                           "environment variable")

    def test_bash_cannot_launch_nested_claude(self):
        self.assert_denied(self.bash("claude --setting-sources project"), "another Claude Code session")

    def test_bash_disabling_hooks_is_denied(self):
        self.assert_denied(self.bash("echo '{\"disableAllHooks\":true}' > /tmp/x"),
                           "may not disable sandbox hooks")

    def test_plain_bash_reads_and_builds_are_allowed(self):
        self.assert_allowed(self.bash("git status"))
        self.assert_allowed(self.bash("npm test"))
        self.assert_allowed(self.bash("python -m pytest tests"))

    def test_missing_config_fails_closed(self):
        env = dict(os.environ)
        env.update({
            "HOME": str(self.home),
            "PREFIX": str(self.prefix),
            "CC_GUARD_CONFIG": str(self.base / "missing.conf"),
        })
        completed = subprocess.run(
            [sys.executable, str(GUARD)],
            input=json.dumps(self.edit(self.sandbox / "app.py")),
            text=True, capture_output=True, env=env, timeout=20,
        )
        self.assertEqual(completed.returncode, 0)
        self.assertIn("not configured", completed.stdout)
        self.assertIn("deny", completed.stdout)

    def test_installer_wires_the_sandbox_and_guard(self):
        source = (ROOT / "install.sh").read_text(encoding="utf-8")
        for marker in (
            "CC_SANDBOX_DIR",
            "permissions.blockWritesOutsideWorkingDirectories",
            "guard-edits.py",
            "Edit(~/.claude/**)",
            "Edit(~/.local/share/claude/**)",
            "Edit|Write|MultiEdit|NotebookEdit|Bash",
            "claude-code-sandbox-cd",
        ):
            self.assertIn(marker, source, marker)


if __name__ == "__main__":
    unittest.main()

