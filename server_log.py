"""Colored server CLI / aland-server.log lines for ALand background work.

Heartbeats must be easy to spot while a server is running in a terminal or
being tailed from ``aland-server.log``. Lines carry a stable ``[heartbeat]``
tag (grep-friendly even without color) plus ANSI colour when the stream is a
TTY or ``FORCE_COLOR`` is set.

The dashboard / Android log tail reads ``aland-server.log`` from the repo
root. Every line is appended there in plain text so escape codes never leak
into the operator UI.
"""
from __future__ import annotations

import os
import sys
import threading
import time
from pathlib import Path

# Repo root (parent of this file) — same place server.py uses for DEV_SERVER_LOG_NAME.
ROOT = Path(__file__).resolve().parent
LOG_FILE_NAME = "aland-server.log"
# Tests may point this at a temp file so they never touch the live log.
LOG_PATH_OVERRIDE: Path | None = None

_COLORS = {
    "reset": "\033[0m",
    "bold": "\033[1m",
    "dim": "\033[2m",
    "red": "\033[31m",
    "green": "\033[32m",
    "yellow": "\033[33m",
    "blue": "\033[34m",
    "magenta": "\033[35m",
    "cyan": "\033[36m",
    "white": "\033[37m",
    "bright_cyan": "\033[96m",
    "bright_magenta": "\033[95m",
    "bright_green": "\033[92m",
    "bright_yellow": "\033[93m",
}

# Distinct colour per heartbeat source so a scrolling terminal is scannable.
TAG_COLORS = {
    "heartbeat": "bright_magenta",
    "companion": "bright_magenta",
    "peer": "bright_green",
    "resident": "bright_green",
    "abay": "bright_yellow",
    "buyer": "bright_yellow",
    "server": "bright_cyan",
    "error": "red",
}

_write_lock = threading.Lock()


def color_enabled(stream=None) -> bool:
    if os.environ.get("NO_COLOR"):
        return False
    if os.environ.get("FORCE_COLOR"):
        return True
    target = stream if stream is not None else sys.stdout
    try:
        return bool(target.isatty())
    except Exception:
        return False


def colorize(text, color="cyan", *, bold=False, stream=None) -> str:
    """Wrap text in ANSI colour when the destination supports it."""
    if not text:
        return text
    if not color_enabled(stream):
        return text
    codes = []
    if bold:
        codes.append(_COLORS["bold"])
    code = _COLORS.get(str(color or "").lower())
    if code:
        codes.append(code)
    if not codes:
        return text
    return "%s%s%s" % ("".join(codes), text, _COLORS["reset"])


def _timestamp() -> str:
    return time.strftime("%H:%M:%S", time.localtime())


def append_server_log(line: str, path: Path | None = None) -> None:
    """Plain-text append to aland-server.log (dashboard / Android tail)."""
    target = Path(path) if path else (LOG_PATH_OVERRIDE or (ROOT / LOG_FILE_NAME))
    try:
        with _write_lock:
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("a", encoding="utf-8") as handle:
                handle.write(line.rstrip("\n") + "\n")
    except OSError:
        pass


def format_line(tag: str, message: str, *, color: str | None = None, plain: bool = False) -> str:
    tag_text = str(tag or "server").strip() or "server"
    body = " ".join(str(message or "").split())
    # Bracketed tag so `grep '\[heartbeat\]'` and a scrolling terminal both work.
    line = "[%s] [%s] %s" % (_timestamp(), tag_text, body)
    if plain:
        return line
    chosen = color or TAG_COLORS.get(tag_text.lower(), "cyan")
    return colorize(line, chosen, bold=True)


def log_line(tag: str, message: str, *, color: str | None = None, also_file: bool = True) -> str:
    """Print a coloured line to the CLI and append the plain form to the log."""
    colored = format_line(tag, message, color=color)
    plain = format_line(tag, message, color=color, plain=True)
    try:
        print(colored, flush=True)
    except Exception:
        pass
    if also_file:
        append_server_log(plain)
    return plain


def log_heartbeat(source: str, message: str, *, color: str | None = None, level: str = "info") -> str:
    """One visible heartbeat line. ``level`` of error uses the red palette.

    Colour defaults to the source (companion / peer / abay) so a scrolling
    terminal is scannable without callers repeating the palette.
    """
    tag = "heartbeat"
    prefix = source or "beat"
    chosen = color or TAG_COLORS.get(str(prefix).split()[0].lower()) or TAG_COLORS["heartbeat"]
    if level == "error":
        chosen = "red"
    return log_line(tag, "%s · %s" % (prefix, message), color=chosen)


def log_error(message: str, *, tag: str = "error") -> str:
    return log_line(tag, message, color="red")
