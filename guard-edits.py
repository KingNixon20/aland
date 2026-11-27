#!/usr/bin/env python3
"""PreToolUse sandbox guard for Claude Code.

Installed by install.sh at ~/.claude/hooks/guard-edits.py and registered in
~/.claude/settings.json for the Edit, Write, MultiEdit, NotebookEdit, and Bash
tools. The guard enforces two rules on every call:

1. File edits must stay inside one configured sandbox directory.
2. Claude Code's own files (settings, hooks, sessions, binaries, versions) are
   never writable, even when the sandbox contains them.

The guard is deliberately fail-closed for file tools: if its config or input
cannot be read, the edit is refused. It reads the hook event as JSON on stdin
and prints a PreToolUse permission decision when it blocks the call.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import sys

FILE_TOOLS = {"Edit", "Write", "MultiEdit", "NotebookEdit"}
SHELL_TOOLS = {"Bash"}
DEFAULT_PREFIX = "/data/data/com.termux/files/usr"
WRITE_COMMANDS = {
    "rm", "rmdir", "mkdir", "touch", "chmod", "chown", "truncate", "unlink",
}
COPY_COMMANDS = {"cp", "mv", "install", "ln", "rsync"}
REDIRECT_RE = re.compile(r"(?:^|[^0-9&>])>>?\s*(\"[^\"]*\"|'[^']*'|[^\s;&|()]+)")
SEGMENT_RE = re.compile(r"&&|\|\||[;|\n]")


def emit_deny(reason):
    payload = {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }
    }
    print(json.dumps(payload))
    return 0


def home_dir():
    return os.path.realpath(os.path.expanduser("~"))


def prefix_dir():
    return os.path.realpath(os.environ.get("PREFIX") or DEFAULT_PREFIX)


def load_config():
    """Return the installed guard config, or None when it is missing/broken."""
    path = os.environ.get("CC_GUARD_CONFIG") or os.path.join(
        os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(home_dir(), ".claude"),
        "hooks", "guard.conf",
    )
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or not str(data.get("sandbox_root") or "").strip():
        return None
    return data


def resolved_path(value, cwd):
    """Expand ~ and common env vars, make the path absolute, resolve symlinks."""
    text = str(value or "").strip()
    if not text:
        return ""
    for name in ("HOME", "PREFIX", "TMPDIR", "CLAUDE_CONFIG_DIR"):
        replacement = os.environ.get(name) or ""
        if replacement:
            text = text.replace("${%s}" % name, replacement).replace("$" + name, replacement)
    text = os.path.expanduser(text)
    if not os.path.isabs(text):
        text = os.path.join(cwd, text)
    return os.path.realpath(text)


def within(path, root):
    if not path or not root:
        return False
    root = root.rstrip(os.sep) or os.sep
    return path == root or path.startswith(root + os.sep)


def protected_paths(config):
    home = home_dir()
    prefix = prefix_dir()
    config_dir = os.path.realpath(
        os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(home, ".claude")
    )
    paths = [
        config_dir,
        os.path.join(home, ".claude.json"),
        os.path.join(home, ".claude.json.backup"),
        os.path.join(home, ".local", "share", "claude"),
        os.path.join(home, ".local", "bin", "claude"),
        os.path.join(prefix, "bin", "claude"),
        os.path.join(prefix, "lib", "node_modules", "@anthropic-ai", "claude-code"),
        os.path.join(home, "install.sh"),
        os.path.join(home, "migrate.sh"),
        os.path.join(home, "install-pinned.sh"),
        os.path.realpath(__file__),
    ]
    for extra in config.get("extra_protected") or []:
        if isinstance(extra, str) and extra.strip():
            paths.append(extra)
    seen = []
    for path in paths:
        canonical = os.path.realpath(path)
        if canonical not in seen:
            seen.append(canonical)
    return seen


def violation(path, root, blocked, cwd):
    """Return a denial reason for a resolved path, or None when it is allowed."""
    display = path
    try:
        rel = os.path.relpath(path, cwd)
        if not rel.startswith(".."):
            display = rel
    except ValueError:
        pass
    for blocked_path in blocked:
        if within(path, blocked_path):
            return (
                "Blocked: %s is part of Claude Code's own files or configuration. "
                "The agent may not edit its own runtime, settings, or hooks."
                % display
            )
    if not within(path, root):
        return (
            "Blocked: %s is outside the coding sandbox %s. All edits must stay "
            "inside that single directory." % (display, root)
        )
    try:
        rel_parts = os.path.relpath(path, root).split(os.sep)
    except ValueError:
        rel_parts = []
    if ".claude" in rel_parts:
        return (
            "Blocked: %s is agent configuration. Project-level settings, hooks, "
            "and commands may not be edited by the agent." % display
        )
    if rel_parts[-1:] in ([".mcp.json"], [".claude.json"]):
        return (
            "Blocked: %s configures Claude Code itself and is read-only to the "
            "agent." % display
        )
    return None

def file_targets(event):
    data = event.get("tool_input") if isinstance(event.get("tool_input"), dict) else {}
    targets = []
    for key in ("file_path", "notebook_path"):
        value = data.get(key)
        if isinstance(value, str) and value.strip():
            targets.append(value)
    edits = data.get("edits")
    if isinstance(edits, list):
        for edit in edits:
            if isinstance(edit, dict) and isinstance(edit.get("file_path"), str):
                targets.append(edit["file_path"])
    seen = []
    for target in targets:
        if target not in seen:
            seen.append(target)
    return seen


def command_text(event):
    data = event.get("tool_input") if isinstance(event.get("tool_input"), dict) else {}
    value = data.get("command")
    return value if isinstance(value, str) else ""


def mentions_protected(command, blocked):
    text = command
    for name in ("HOME", "PREFIX", "CLAUDE_CONFIG_DIR"):
        replacement = os.environ.get(name) or ""
        if replacement:
            text = text.replace("${%s}" % name, replacement).replace("$" + name, replacement)
    text = re.sub(r"(?<![\w])~(?=/|\s|$)", home_dir(), text)
    lowered = text.lower()
    if "guard-edits.py" in lowered or "guard.conf" in lowered:
        return "Blocked: the sandbox guard and its config are read-only to the agent."
    if "disableallhooks" in lowered:
        return "Blocked: the agent may not disable sandbox hooks."
    for path in blocked:
        if path and path in text:
            return (
                "Blocked: the command references %s, which is part of Claude "
                "Code's own files and is read-only to the agent." % path
            )
    for fragment in ("@anthropic-ai/claude-code", ".claude/settings", ".claude.json"):
        if fragment in text:
            return (
                "Blocked: the command references Claude Code configuration "
                "(%s), which the agent may not modify." % fragment
            )
    return None


def redirect_targets(segment):
    targets = []
    for match in REDIRECT_RE.finditer(segment):
        value = match.group(1).strip().strip("\"'")
        if not value or value in ("&1", "&2", "-", "/dev/null"):
            continue
        targets.append(value)
    return targets


def write_targets(program, words):
    args = words[1:]
    non_options = [word for word in args if not word.startswith("-")]
    if program == "tee":
        return [word for word in args if not word.startswith("-")]
    if program in WRITE_COMMANDS:
        return [word for word in args if not word.startswith("-")]
    if program in COPY_COMMANDS:
        return non_options[-1:] if non_options else []
    if program == "sed" and any(
        word == "--in-place" or word.startswith("--in-place=") or word.startswith("-i")
        for word in args
    ):
        return non_options[1:] if len(non_options) > 1 else []
    if program == "perl" and any(word.startswith("-i") for word in args):
        return non_options[1:] if len(non_options) > 1 else []
    if program == "dd":
        return [word.split("=", 1)[1] for word in args if word.startswith("of=")]
    if program == "find" and any(
        word in ("-delete", "-exec", "-execdir", "-ok", "-okdir") for word in args
    ):
        return [word for word in args if not word.startswith("-")]
    if program in {"tar", "make", "cmake", "ninja", "npm", "yarn", "pnpm", "unzip"}:
        for index, word in enumerate(args):
            if word in ("-C", "--directory", "--prefix", "-d") and index + 1 < len(args):
                return [args[index + 1]]
            if word.startswith("--prefix=") or word.startswith("--directory="):
                return [word.split("=", 1)[1]]
    if program == "git":
        for index, word in enumerate(args):
            if word == "-C" and index + 1 < len(args):
                return [args[index + 1]]
            if word.startswith("-C") and len(word) > 2:
                return [word[2:]]
    return []


def bash_violation(command, cwd, root, blocked):
    if not command.strip():
        return None
    mentioned = mentions_protected(command, blocked)
    if mentioned:
        return mentioned

    virtual_cwd = cwd
    for segment in SEGMENT_RE.split(command):
        if not segment.strip():
            continue
        targets = redirect_targets(segment)
        try:
            words = shlex.split(segment, comments=False, posix=True)
        except ValueError:
            words = segment.split()
        if words:
            program = os.path.basename(words[0])
            if program in ("claude", "claude-code"):
                return (
                    "Blocked: the agent may not launch another Claude Code session "
                    "from inside the sandbox."
                )
            if program == "cd":
                destination = words[1] if len(words) > 1 else home_dir()
                resolved = resolved_path(destination, virtual_cwd)
                if not within(resolved, root):
                    return (
                        "Blocked: cd %s would leave the coding sandbox %s. "
                        "Shell work must stay inside that directory." % (destination, root)
                    )
                virtual_cwd = resolved
                continue
            targets.extend(write_targets(program, words))
        for target in targets:
            if "$" in target or "`" in target:
                return (
                    "Blocked: the command writes through an environment variable "
                    "or command substitution the sandbox guard cannot verify (%s)."
                    % target
                )
            resolved = resolved_path(target, virtual_cwd)
            if not resolved:
                continue
            reason = violation(resolved, root, blocked, virtual_cwd)
            if reason:
                return reason
    return None


def main():
    raw = sys.stdin.read()
    try:
        event = json.loads(raw) if raw.strip() else {}
    except ValueError:
        return emit_deny("Blocked: the sandbox guard could not read the tool request.")
    if not isinstance(event, dict):
        return emit_deny("Blocked: the sandbox guard received an invalid tool request.")

    tool = str(event.get("tool_name") or "")
    if tool not in FILE_TOOLS and tool not in SHELL_TOOLS:
        return 0

    config = load_config()
    if config is None:
        return emit_deny(
            "Blocked: the coding sandbox is not configured. Re-run install.sh to "
            "restore ~/.claude/hooks/guard.conf."
        )
    root = os.path.realpath(str(config["sandbox_root"]))
    blocked = protected_paths(config)
    cwd = resolved_path(event.get("cwd") or root, root) or root

    if tool in FILE_TOOLS:
        targets = file_targets(event)
        if not targets:
            return emit_deny(
                "Blocked: the file edit did not name a path the sandbox guard "
                "could verify."
            )
        for target in targets:
            resolved = resolved_path(target, cwd)
            reason = violation(resolved, root, blocked, cwd)
            if reason:
                return emit_deny(reason)
        return 0

    reason = bash_violation(command_text(event), cwd, root, blocked)
    if reason:
        return emit_deny(reason)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # fail closed for anything unexpected
        print(
            json.dumps({
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": (
                        "Blocked: the sandbox guard failed closed (%s)." % error
                    ),
                }
            })
        )
        sys.exit(0)

