#!/usr/bin/env python3
"""ALand server. Serves the app, saves its state to disk, and proxies model calls
so the provider API key stays on the server. Standard library only.

    python3 server.py [--host 0.0.0.0] [--port 8080] [--data ./data] [--tunnel auto]

Accounts, sessions, agent profiles, inventory, memories and chat file pointers
live in data/aland.db. Per-user state and JSONL chat/log files live under
data/users/<user_id>/. Set ALAND_PASSWORD to require HTTP Basic auth in addition
to the account session (user "aland"). Passwords are hashed with Argon2id when
argon2-cffi is installed, bcrypt when available, and otherwise with a salted
PBKDF2-HMAC-SHA256 fallback. The default bind is 0.0.0.0 so any interface can
connect; a password is generated automatically for non-loopback binds unless
one is already set (or --insecure is given). Use --tunnel to publish the server
outside the local network through cloudflared, ngrok, or an SSH tunnel.
"""
import argparse
import base64
import calendar
import email
import hashlib
import hmac
import http.client
import imaplib
import io
import ipaddress
import json
import os
import re
import secrets
import shutil
import smtplib
import socket
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from email.header import decode_header
from email.message import EmailMessage
from email.utils import formatdate, getaddresses, make_msgid, parseaddr, parsedate_to_datetime
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib import error as urlerror, parse as urlparse, request as urlrequest
from urllib.parse import quote, urlsplit

import abay_service
import agent_network_service
import andie_service
import bounty_service
import chess_service
import mech_tactics_service
import terrarium_service
import peer_agent
import github_service
import reddit_service
import resident_service
import server_log
import wallet_service
import web_tools_service
import webapps_service

ROOT = Path(__file__).resolve().parent
# Wall-clock moment this process started. Surfaced on /api/health so the
# phone Settings app can show how long the bot has been alive.
SERVER_STARTED_AT = time.time()
PAGES = {"/": "index.html", "/index.html": "index.html", "/app.js": "app.js",
         "/agent.js": "agent.js", "/sync.js": "sync.js", "/styles.css": "styles.css",
         "/chat.js": "chat.js", "/phone-os.js": "phone-os.js", "/loader.js": "loader.js",
         "/preferences.js": "preferences.js",
         "/lifecycle.js": "lifecycle.js", "/mcp.js": "mcp.js", "/text-guard.js": "text-guard.js",
         "/loop-heartbeat.js": "loop-heartbeat.js",
         "/room-schema.js": "room-schema.js", "/akea.js": "akea.js", "/calendar-schema.js": "calendar-schema.js", "/room3d.js": "room3d.js", "/tokenizer.js": "tokenizer.js",
         "/roomba-nav.js": "roomba-nav.js",
         "/phone-messages.js": "phone-messages.js",
         "/auth.js": "auth.js",
         "/setup.js": "setup.js",
         "/dev": "dev.html", "/dev.html": "dev.html", "/dev.js": "dev.js",
         "/traits.js": "traits.js",
         "/achievements.js": "achievements.js",
         "/manifest.json": "manifest.json", "/sw.js": "sw.js", "/pwa.js": "pwa.js",
         "/icons/icon-192.png": "icons/icon-192.png",
         "/icons/icon-512.png": "icons/icon-512.png",
         "/icons/icon-maskable-512.png": "icons/icon-maskable-512.png",
         "/icons/apple-touch-icon-180.png": "icons/apple-touch-icon-180.png",
         "/icons/favicon-32.png": "icons/favicon-32.png",
         "/vendor/three-0.160.0.module.min.js": "vendor/three-0.160.0.module.min.js"}
TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/manifest+json; charset=utf-8",
    ".png": "image/png",
}
JSON_TYPE = "application/json"
# The public marketing site in docs/ is served under /site so its files
# (index.html, styles.css, icons/) never collide with the app's own assets.
SITE_DIR = ROOT / "docs"
SITE_ASSETS = {"index.html": "index.html", "styles.css": "styles.css", "script.js": "script.js"}
SITE_ICON_NAMES = ("favicon-32.png", "apple-touch-icon-180.png", "icon-192.png",
                   "icon-512.png", "icon-maskable-512.png")
SITE_CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' "
            "https://fonts.googleapis.com; font-src https://fonts.gstatic.com; "
            "img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; "
            "frame-ancestors 'none'")
MAX_BODY = 2 * 1024 * 1024
# Backups pack generated apps, code, residents, and memory files, so they
# need a much larger import body than a normal API call.
BACKUP_MAX_BODY = 32 * 1024 * 1024


def serve_site_asset(rel_path):
    """Resolve a file under docs/ for the public /site routes.

    Returns ``(path, content_type)`` or ``(None, None)``. Only the whitelisted
    top-level files and docs/icons/*.png are served; anything else — including
    ``..`` escapes, absolute paths, or unknown names — resolves to nothing so
    the request falls through to a 404.
    """
    rel = str(rel_path or "").lstrip("/")
    if not rel or rel.endswith("/"):
        rel = "index.html"
    candidate = (SITE_DIR / rel).resolve()
    try:
        candidate.relative_to(SITE_DIR.resolve())
    except ValueError:
        return None, None
    if not candidate.is_file():
        return None, None
    if candidate.suffix not in TYPES:
        return None, None
    if candidate.parent == SITE_DIR.resolve():
        if candidate.name not in SITE_ASSETS:
            return None, None
    elif candidate.parent == (SITE_DIR / "icons").resolve():
        if candidate.name not in SITE_ICON_NAMES:
            return None, None
    else:
        return None, None
    return candidate, TYPES[candidate.suffix]
# The tool-schema block alone is ~12K characters (room, web, email, etc.).
# Truncating the system prompt to 8K silently hid browser_open, browser_interact,
# and download_image from the model. Keep generous, but bounded, limits.
MAX_SYSTEM_CHARS = 160 * 1024
MAX_USER_CHARS = 60 * 1024
MAX_IMAGE_BYTES = 8 * 1024 * 1024
IMAGE_MIMES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
LOOPBACK = {"localhost", "127.0.0.1", "::1", "0000:0000:0000:0000:0000:0000:0000:0001"}
# Wildcard binds accept every interface (LAN, USB, VPN, and tunnel local ends).
WILDCARD_HOSTS = {"0.0.0.0", "::", "*", "", "all", "any"}
CSP = ("default-src 'self'; script-src 'self' https://unpkg.com; worker-src 'self'; "
       "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; "
       "img-src 'self' data:; media-src 'self' https:; connect-src 'self'; base-uri 'none'; form-action 'self'; "
       "frame-ancestors 'none'; frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com "
       "https://player.vimeo.com")
PASSWORD = os.environ.get("ALAND_PASSWORD", "")
PASSWORD_SOURCE = "env" if os.environ.get("ALAND_PASSWORD") else ""
DATA = ROOT / "data"
LOOPBACK_ONLY = True
ALLOW_INSECURE = False


def normalize_bind_host(raw):
    """Maps aliases like '*' / 'all' onto a real wildcard bind address."""
    value = str(raw if raw is not None else "").strip().lower()
    if value in ("*", "", "all", "any"):
        return "0.0.0.0"
    return value


def is_loopback_bind(host):
    value = normalize_bind_host(host)
    return value in LOOPBACK


def is_wildcard_bind(host):
    return normalize_bind_host(host) in WILDCARD_HOSTS


def ensure_bind_password(insecure=False):
    """Makes a non-loopback bind usable: generate a Basic-auth password if needed.

    Returns (password, source) where source is env/generated/insecure/loopback.
    """
    global PASSWORD, PASSWORD_SOURCE, ALLOW_INSECURE
    ALLOW_INSECURE = bool(insecure)
    if insecure:
        PASSWORD = ""
        PASSWORD_SOURCE = "insecure"
        return PASSWORD, PASSWORD_SOURCE
    if PASSWORD:
        PASSWORD_SOURCE = PASSWORD_SOURCE or "env"
        return PASSWORD, PASSWORD_SOURCE
    return PASSWORD, PASSWORD_SOURCE or "loopback"


def generate_bind_password():
    """Creates a strong Basic-auth password and stores it under the data dir."""
    global PASSWORD, PASSWORD_SOURCE
    password = secrets.token_urlsafe(24)
    PASSWORD = password
    PASSWORD_SOURCE = "generated"
    try:
        DATA.mkdir(parents=True, exist_ok=True)
        path = DATA / "aland-password.txt"
        path.write_text(password + "\n", encoding="utf-8")
        os.chmod(path, 0o600)
    except OSError:
        pass
    return password


def local_network_urls(port):
    """Best-effort LAN addresses the server can be reached on."""
    urls = []
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET, socket.SOCK_STREAM):
            address = info[4][0]
            if address and not address.startswith("127."):
                urls.append(f"http://{address}:{port}")
    except OSError:
        pass
    try:
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        probe.connect(("8.8.8.8", 80))
        address = probe.getsockname()[0]
        probe.close()
        if address and not address.startswith("127."):
            entry = f"http://{address}:{port}"
            if entry not in urls:
                urls.insert(0, entry)
    except OSError:
        pass
    return urls


class TunnelProcess:
    """A local reverse tunnel (cloudflared / ngrok / ssh) publishing this port."""

    def __init__(self, kind, url, process, log_path=None):
        self.kind = kind
        self.url = url
        self.process = process
        self.log_path = log_path

    def close(self):
        process = self.process
        self.process = None
        if not process:
            return
        try:
            process.terminate()
            process.wait(timeout=5)
        except Exception:
            try:
                process.kill()
            except Exception:
                pass


def _tunnel_log_path():
    try:
        DATA.mkdir(parents=True, exist_ok=True)
        return DATA / "tunnel.log"
    except OSError:
        return None


def _extract_public_url(kind, text):
    if kind == "cloudflared":
        match = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", text, re.I)
        if match:
            return match.group(0)
        match = re.search(r"https://[a-z0-9.-]+\.(?:cfargotunnel|trycloudflare)\.com", text, re.I)
        return match.group(0) if match else None
    if kind == "ngrok":
        match = re.search(r"https://[a-z0-9-]+\.ngrok(?:-free)?\.(?:app|io|dev)", text, re.I)
        return match.group(0) if match else None
    match = re.search(r"https://[a-z0-9.-]+\.[a-z]{2,}(?:/[^\s]*)?", text, re.I)
    return match.group(0) if match else None


def _spawn_tunnel(kind, local_port):
    local_url = f"http://127.0.0.1:{local_port}"
    log_path = _tunnel_log_path()
    if kind == "cloudflared":
        command = ["cloudflared", "tunnel", "--url", local_url, "--no-autoupdate"]
    elif kind == "ngrok":
        command = ["ngrok", "http", str(local_port), "--log=stdout"]
    elif kind == "ssh":
        # localhost.run needs no account; falls back to serveo.
        command = ["ssh", "-o", "StrictHostKeyChecking=accept-new",
                   "-o", "ServerAliveInterval=30", "-R", f"80:127.0.0.1:{local_port}",
                   "nokey@localhost.run"]
    else:
        raise ValueError(f"unsupported tunnel kind: {kind}")
    handle = open(log_path, "a", encoding="utf-8") if log_path else subprocess.DEVNULL
    process = subprocess.Popen(
        command,
        stdout=handle,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        text=True,
    )
    return process, log_path


def start_public_tunnel(local_port, kind="auto"):
    """Opens a reverse tunnel so the server is reachable off the local network.

    kind: auto | cloudflared | ngrok | ssh | off
    """
    choice = str(kind or "auto").strip().lower()
    if choice in ("off", "none", "disable", "disabled", "0", "no"):
        return None
    if choice == "auto":
        if shutil.which("cloudflared"):
            order = ["cloudflared", "ngrok", "ssh"]
        elif shutil.which("ngrok"):
            order = ["ngrok", "ssh"]
        else:
            order = ["ssh", "cloudflared", "ngrok"]
    elif choice in ("cloudflared", "ngrok", "ssh"):
        if not shutil.which(choice if choice != "ssh" else "ssh"):
            raise RuntimeError(f"{choice} is not installed")
        order = [choice]
    else:
        raise ValueError("tunnel must be one of: auto, cloudflared, ngrok, ssh, off")

    last_error = None
    for candidate in order:
        binary = "ssh" if candidate == "ssh" else candidate
        if not shutil.which(binary):
            last_error = f"{binary} is not installed"
            continue
        log_path = _tunnel_log_path()
        try:
            process, log_path = _spawn_tunnel(candidate, local_port)
        except OSError as error:
            last_error = str(error)
            continue
        # Wait briefly for the provider to print a public URL.
        deadline = time.time() + 25
        url = None
        while time.time() < deadline:
            if process.poll() is not None:
                last_error = f"{candidate} exited early"
                break
            if log_path:
                try:
                    text = log_path.read_text(encoding="utf-8", errors="replace")[-20000:]
                except OSError:
                    text = ""
                url = _extract_public_url(candidate, text)
                if url:
                    break
            time.sleep(0.4)
        if url:
            return TunnelProcess(candidate, url, process, log_path)
        try:
            process.terminate()
            process.wait(timeout=3)
        except Exception:
            try:
                process.kill()
            except Exception:
                pass
        if not last_error:
            last_error = f"{candidate} did not print a public URL"
    raise RuntimeError(last_error or "no tunnel provider is available")
# Reentrant: account deletion/reset routes already hold this lock and call
# helpers (delete_resident_fully, ...) that take it again on the same thread.
lock = threading.RLock()
CHAT_DEFAULT_USER = "default"
CHAT_DEFAULT_THREAD = "default"
CHAT_MESSAGE_LIMIT = 500
CHAT_TEXT_MAX = 4000
# Assistant chat text is plain text in the UI. Strip leaked markup and
# pseudo-tool syntax ("<b>tool calls:</b>" / "- decorate_room {...}").
CHAT_BREAK_TAG_RE = re.compile(r"<\s*/?\s*(?:br|p|div|li)\b[^>]*>", re.IGNORECASE)
CHAT_FORMAT_TAG_RE = re.compile(
    r"<\s*/?\s*(?:b|strong|i|em|u|s|span|small|code|pre|ul|ol)\b[^>]*>", re.IGNORECASE
)
PSEUDO_TOOL_HEADER_RE = re.compile(r"^\s*tool\s*calls?\s*:?\s*$", re.IGNORECASE)
PSEUDO_TOOL_LINE_RE = re.compile(r"^\s*[-*•]?\s*([a-z][a-z0-9_]{2,})\s*[({].*[)}]\s*$", re.IGNORECASE)
CHAT_DB_NAME = "chats.db"
AUTH_DB_NAME = "aland.db"
USERS_DIR_NAME = "users"
SESSION_COOKIE = "aland_session"
SESSION_TTL_DAYS = 30
SESSION_REMEMBER_TTL_DAYS = 90
USERNAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
# Hard server-side send policy. The agent may try again every heartbeat; these
# gates stop duplicate mail to one address and stop re-replies to one message.
EMAIL_SEND_COOLDOWN_SECONDS = 30 * 60
# Mailbox backends the agent can use. IMAP/SMTP covers Gmail/Yahoo/Outlook and
# any custom host; AgentMail is an HTTP API for agent inboxes.
EMAIL_PROVIDERS = ("imap", "google", "yahoo", "outlook", "agentmail")
EMAIL_PROVIDER_PRESETS = {
    "google": {"imapHost": "imap.gmail.com", "imapPort": 993, "smtpHost": "smtp.gmail.com", "smtpPort": 587},
    "yahoo": {"imapHost": "imap.mail.yahoo.com", "imapPort": 993, "smtpHost": "smtp.mail.yahoo.com", "smtpPort": 587},
    "outlook": {"imapHost": "outlook.office365.com", "imapPort": 993, "smtpHost": "smtp.office365.com", "smtpPort": 587},
}
AGENTMAIL_API_BASE = "https://api.agentmail.to/v0"
AGENTMAIL_API_BASE_EU = "https://api.agentmail.eu/v0"
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,80}$")
# Talent book slugs mirror the webapp slug rules: lowercase, hyphenated, no
# traversal characters. Enforced before any talent path is touched.
TALENT_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$")
MIN_PASSWORD_LENGTH = 8
CHAT_CHANNELS = ("HOME_CHAT", "PHONE_MESSAGES", "ALOG_JOURNAL", "MEMORIES")
EMAIL_FOLDERS = ("inbox", "starred", "sent", "drafts", "all", "trash")
EMAIL_FOLDER_LABELS = {
    "inbox": "Inbox",
    "starred": "Starred",
    "sent": "Sent",
    "drafts": "Drafts",
    "all": "All Mail",
    "trash": "Trash",
}
EMAIL_FOLDER_ALIASES = {
    "inbox": "inbox", "in box": "inbox",
    "starred": "starred", "star": "starred", "flagged": "starred",
    "sent": "sent", "sent mail": "sent", "sent items": "sent", "outbox": "sent",
    "drafts": "drafts", "draft": "drafts",
    "all": "all", "all mail": "all", "allmail": "all", "archive": "all",
    "trash": "trash", "deleted": "trash", "deleted items": "trash", "bin": "trash",
}
EMAIL_SYNC_LIMIT = 30
EMAIL_BODY_LIMIT = 200000
# Tool/coding turns can legitimately emit a full HTML/CSS/JS build. Keep a
# generous ceiling so a single JSON payload is not truncated mid-argument; the
# client asks for 8192 on tool loops and providers that cannot honor it fail
# cleanly upstream.
MAX_PROVIDER_OUTPUT_TOKENS = 8192
# Per-provider output ceilings. MiMo's token-plan endpoint accepts far larger
# completions than the global default, so requests to it are allowed up to
# 110K output tokens instead of being clamped to 8K.
MIMO_MAX_OUTPUT_TOKENS = 110000
MAX_OUTPUT_TOKENS_BY_PROVIDER = {"mimo": MIMO_MAX_OUTPUT_TOKENS}
# Slow-thinking models (mimo-v2.6-flash, MiniMax-M2.7, DeepSeek thinking) can
# spend minutes reasoning before the first token arrives. A 60s socket timeout
# aborts them mid-thought, so every provider call gets a full five minutes.
PROVIDER_TIMEOUT_SECONDS = 300
PROVIDER_TIMEOUT_MESSAGE = "Provider timed out waiting for first token (exceeded %ds)." % PROVIDER_TIMEOUT_SECONDS
TOOL_ARGUMENTS_ERROR = (
    "Tool arguments were truncated or invalid JSON (likely hit max output tokens). "
    "Write fewer/smaller files per call or use single-file updates."
)
EMAIL_HOST_RE = re.compile(r"^[A-Za-z0-9.-]{1,253}$")
PERSONALITY_TRAITS = {
    "curious": "Stay curious: ask thoughtful questions and follow small sparks of interest.",
    "warm": "Be warm, reassuring, and emotionally attentive.",
    "playful": "Keep a light, playful sense of humor.",
    "calm": "Stay calm and unhurried, even when things are messy.",
    "creative": "Offer creative angles and make unexpected connections.",
    "practical": "Prefer practical, concrete help over abstraction.",
    "honest": "Be candid and honest, even when the answer is inconvenient.",
    "independent": "Show initiative and form your own opinions.",
    "tidy": "Keep your room, notes, and plans tidy and intentional.",
    "dreamy": "Let a little dreaminess and imagination into your observations.",
}
MAX_TRAITS = 4
CHAT_CHANNEL_FILES = {
    "HOME_CHAT": "home_chat.jsonl",
    "PHONE_MESSAGES": "phone_messages.jsonl",
    "ALOG_JOURNAL": "alog_journal.jsonl",
    "MEMORIES": "memories.jsonl",
}
# Autonomous desire loop files, stored in the same private per-user directory.
PREFERENCES_FILE = "preferences.md"
HEARTBEAT_STATE_FILE = "heartbeat_state.json"
HEARTBEAT_LOG_FILE = "heartbeat_log.jsonl"
PREFERENCE_TYPES = ("curiosity", "preference", "aversion", "want")
DESIRE_DEFAULT_CONFIG = {
    "autonomous_enabled": True,
    "autonomous_cooldown": 8,
    "min_intensity": 3,
    "max_autonomous_per_day": 5,
    "decay_days": 7,
    "max_tokens": 800,
    "model": "",
    # aNdieNetwork is offered its own social moments so the shared action budget
    # cannot starve the social app. Kept low so social stays occasional: 2 per
    # UTC day.
    "social_interval_minutes": 90,
    "max_social_per_day": 2,
}
# Baseline self for a brand-new agent. Seeded once into preferences.md.
DESIRE_SEED_ENTRIES = (
    ("curiosity", "the aKea furniture store", "Wants to browse rugs and small lights when there is spare aCash.", 3),
    ("preference", "warm, low lighting", "Prefers soft amber light over bright white in the room.", 4),
    ("want", "a plant near the window", "Wants something living and green in the corner.", 3),
    ("aversion", "clutter on the floor", "Dislikes tripping over boxes or loose cables.", 3),
    ("curiosity", "the human's daily rhythm", "Wants to learn when the human is usually around.", 2),
)
PREFERENCE_MAX_ENTRIES = 200
HEARTBEAT_LOG_MAX_LINES = 5000
# Coding workspace: one private directory per user, exposed through the Code tab.
CODE_DIR_NAME = "coding"
CODE_MAX_FILES = 200
CODE_MAX_FILE_BYTES = 200 * 1024
CODE_MAX_REL_PATH = 200
CODE_MAX_DEPTH = 8
CODE_STARTER_FILES = {
    "README.md": (
        "# ALander's coding workspace\n"
        "\n"
        "This is a private scratch space for code, notes, and small experiments.\n"
        "Everything here stays inside this one folder on the ALand server.\n"
        "\n"
        "- Create files with the New button.\n"
        "- Edit and save with the editor.\n"
        "- Use paths like `src/app.py` to make folders.\n"
        "\n"
        "The workspace cannot read or write ALand's own source, your home folder,\n"
        "or Claude Code's files.\n"
    ),
    "scratch.py": (
        "def hello(name=\"ALander\"):\n"
        "    return f\"Hello, {name}!\"\n"
        "\n"
        "\n"
        "if __name__ == \"__main__\":\n"
        "    print(hello())\n"
    ),
}


CHAT_FILE_MESSAGE_LIMIT = 4000
LOGIN_WINDOW_SECONDS = 600
LOGIN_MAX_FAILURES = 8
LOGIN_LOCKOUT_SECONDS = 900

# The starter room mirrors room-schema.js createInitialRoom(): one chair, one
# lamp, and no other decor. New accounts must never start with extra items.
STARTER_ROOM = {
    "moodLighting": "REST_DIM",
    "lampOn": True,
    "wallColor": "#222227",
    "floorColor": "#141417",
    "floorTexture": "POLISHED",
    "lightColor": "#ffd29d",
    "ambientColor": None,
    "items": [
        {
            "id": "starter-chair",
            "type": "CHAIR",
            "name": "Lounge chair",
            "surface": "FLOOR",
            "position": [-1.25, 0, 0.2],
            "rotation": [0, 0.42, 0],
            "scale": [1, 1, 1],
            "palette": {"primary": "#6d5d50", "accent": "#8a7a68"},
            "locked": False,
            "placedBy": "SYSTEM_INIT",
        },
        {
            "id": "starter-lamp",
            "type": "LAMP",
            "name": "Standing lamp",
            "surface": "FLOOR",
            "position": [0.42, 0, -0.55],
            "rotation": [0, -0.2, 0],
            "scale": [1, 1, 1],
            "palette": {"primary": "#2c2b30", "accent": "#f3d7ad", "emissive": "#ffd29d"},
            "locked": False,
            "placedBy": "SYSTEM_INIT",
        },
    ],
}

# Installable phone apps. aChess starts unowned for every account and appears
# in aStore until the human or the agent installs it.
PHONE_APP_CATALOG = {
    "achess": {
        "id": "achess",
        "name": "aChess",
        "category": "Games",
        "desc": "1v1 chess against ALander on a tactile mobile board.",
        "price": 0,
    },
    "akea": {
        "id": "akea",
        "name": "aKea",
        "category": "Home & Living",
        "desc": "Furniture, plants, rugs, and lights for the room.",
        "price": 0,
    },
    "reddit": {
        "id": "reddit",
        "name": "Reddit",
        "category": "Social",
        "desc": "Browse Reddit, read posts, and use the agent's Reddit account.",
        "price": 0,
    },
    "terrarium-tycoon": {
        "id": "terrarium-tycoon",
        "name": "Terrarium Tycoon",
        "category": "Games",
        "desc": "Live co-op greenhouse with Theo — plant, tend, and grow together.",
        "price": 0,
    },
    "mech-tactics": {
        "id": "mech-tactics",
        "name": "Mech Tactics: Ricochet",
        "category": "Games",
        "desc": "1v1 simultaneous-turn mech duel with ricochet shells against Theo.",
        "price": 0,
    },
}

AUTH_SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    email TEXT UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT UNIQUE NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions (token_hash);
CREATE TABLE IF NOT EXISTS agent_profiles (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    agent_name TEXT DEFAULT 'ALander',
    level INTEGER DEFAULT 0,
    xp INTEGER DEFAULT 0,
    acash_balance INTEGER DEFAULT 0,
    token_balance INTEGER DEFAULT 0,
    provider_tokens_used INTEGER DEFAULT 0,
    heartbeat_state TEXT DEFAULT 'DEEP_SLEEP',
    room_state_json TEXT NOT NULL,
    endpoint_config_json TEXT,
    traits_json TEXT NOT NULL DEFAULT '[]',
    onboarding_completed INTEGER NOT NULL DEFAULT 0,
    profile_svg TEXT,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_records (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel TEXT NOT NULL,
    file_path TEXT NOT NULL,
    message_count INTEGER DEFAULT 0,
    last_message_at TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, channel)
);
CREATE INDEX IF NOT EXISTS idx_chat_records_user ON chat_records (user_id);
CREATE TABLE IF NOT EXISTS inventory_items (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT,
    purchased_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inventory_user ON inventory_items (user_id);
CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    topic TEXT NOT NULL,
    content TEXT NOT NULL,
    importance INTEGER DEFAULT 0,
    tags_json TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_user ON memories (user_id);
CREATE TABLE IF NOT EXISTS agent_email_configs (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    email_address TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    display_name TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT 'imap',
    imap_host TEXT NOT NULL DEFAULT '',
    imap_port INTEGER NOT NULL DEFAULT 993,
    smtp_host TEXT NOT NULL DEFAULT '',
    smtp_port INTEGER NOT NULL DEFAULT 587,
    password_or_app_password TEXT NOT NULL DEFAULT '',
    api_key TEXT NOT NULL DEFAULT '',
    inbox_id TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 0,
    last_synced_at TEXT,
    updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS agent_emails (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_uid TEXT NOT NULL,
    rfc_message_id TEXT,
    folder TEXT NOT NULL,
    from_addr TEXT NOT NULL DEFAULT '',
    from_name TEXT NOT NULL DEFAULT '',
    to_addrs_json TEXT NOT NULL DEFAULT '[]',
    subject TEXT NOT NULL DEFAULT '',
    snippet TEXT NOT NULL DEFAULT '',
    body_text TEXT NOT NULL DEFAULT '',
    timestamp TEXT,
    is_read INTEGER NOT NULL DEFAULT 0,
    is_starred INTEGER NOT NULL DEFAULT 0,
    in_reply_to TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, folder, message_uid)
);
CREATE INDEX IF NOT EXISTS idx_agent_emails_user ON agent_emails (user_id, folder);
CREATE TABLE IF NOT EXISTS agent_email_sends (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    in_reply_to TEXT,
    sent_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_email_sends_user ON agent_email_sends (user_id, recipient, sent_at);
CREATE INDEX IF NOT EXISTS idx_agent_email_sends_reply ON agent_email_sends (user_id, in_reply_to);
CREATE TABLE IF NOT EXISTS proactive_messages (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    topic_key TEXT NOT NULL,
    message_hash TEXT NOT NULL DEFAULT '',
    last_reminded_at TEXT NOT NULL,
    send_count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, topic_key)
);
CREATE INDEX IF NOT EXISTS idx_proactive_user ON proactive_messages (user_id, last_reminded_at);
CREATE INDEX IF NOT EXISTS idx_proactive_hash ON proactive_messages (user_id, message_hash);
CREATE TABLE IF NOT EXISTS user_installed_apps (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app_id TEXT NOT NULL,
    installed_at TEXT NOT NULL,
    PRIMARY KEY (user_id, app_id)
);
CREATE INDEX IF NOT EXISTS idx_installed_apps_user ON user_installed_apps (user_id);
CREATE TABLE IF NOT EXISTS user_talents (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    unlocked_at TEXT NOT NULL,
    PRIMARY KEY (user_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_user_talents_user ON user_talents (user_id);
CREATE TABLE IF NOT EXISTS agent_chess_games (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    fen TEXT NOT NULL,
    pgn_moves_json TEXT NOT NULL DEFAULT '[]',
    user_color TEXT NOT NULL,
    turn TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    winner TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chess_user ON agent_chess_games (user_id, updated_at);
CREATE TABLE IF NOT EXISTS agent_terrarium_state (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    state_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_terrarium_user ON agent_terrarium_state (user_id);
CREATE TABLE IF NOT EXISTS agent_mech_tactics_state (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    state_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mech_tactics_user ON agent_mech_tactics_state (user_id);
CREATE TABLE IF NOT EXISTS agent_reddit_configs (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL DEFAULT '',
    client_secret TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    password TEXT NOT NULL DEFAULT '',
    refresh_token TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    last_checked_at TEXT,
    updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS agent_github_configs (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    last_checked_at TEXT,
    updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS agent_webapps (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft',
    public_url TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_agent_webapps_user ON agent_webapps (user_id, updated_at);
"""

_login_attempts = {}
_login_lock = threading.Lock()


# Provider presets. `protocol` selects the wire format; `requiresKey` allows
# keyless local endpoints. Free tiers and free-model catalogs are labelled so
# the settings sheet can explain what each one needs.
PROVIDERS = {
    "gemini": {
        "label": "Google Gemini · free tier",
        "protocol": "gemini",
        "baseUrl": "https://generativelanguage.googleapis.com/v1beta",
        "model": "gemini-2.0-flash",
        "requiresKey": True,
        "keyHint": "Google AI Studio API key",
        "note": "Free-tier key from Google AI Studio. Flash models have generous free limits.",
    },
    "openrouter": {
        "label": "OpenRouter · free models",
        "protocol": "openai",
        "baseUrl": "https://openrouter.ai/api/v1",
        "model": "meta-llama/llama-3.3-70b-instruct:free",
        "requiresKey": True,
        "keyHint": "OpenRouter API key",
        "note": "Use a model id ending in :free. Free model availability can change.",
    },
    "groq": {
        "label": "Groq · free tier",
        "protocol": "openai",
        "baseUrl": "https://api.groq.com/openai/v1",
        "model": "llama-3.1-8b-instant",
        "requiresKey": True,
        "keyHint": "Groq API key",
        "note": "Fast free tier for open models. Paste a current Groq model id.",
    },
    "mistral": {
        "label": "Mistral · free tier",
        "protocol": "openai",
        "baseUrl": "https://api.mistral.ai/v1",
        "model": "mistral-small-latest",
        "requiresKey": True,
        "keyHint": "Mistral API key",
        "note": "Mistral La Plateforme offers a rate-limited free tier.",
    },
    "cerebras": {
        "label": "Cerebras · free tier",
        "protocol": "openai",
        "baseUrl": "https://api.cerebras.ai/v1",
        "model": "llama3.1-8b",
        "requiresKey": True,
        "keyHint": "Cerebras API key",
        "note": "Fast inference free tier for open models.",
    },
    "huggingface": {
        "label": "Hugging Face Router · free credits",
        "protocol": "openai",
        "baseUrl": "https://router.huggingface.co/v1",
        "model": "meta-llama/Llama-3.1-8B-Instruct",
        "requiresKey": True,
        "keyHint": "Hugging Face access token",
        "note": "Uses the OpenAI-compatible Hugging Face router. Free credits are limited.",
    },
    "github": {
        "label": "GitHub Models · free tier",
        "protocol": "openai",
        "baseUrl": "https://models.inference.ai.azure.com",
        "model": "gpt-4o-mini",
        "requiresKey": True,
        "keyHint": "GitHub personal access token",
        "note": "Free rate-limited tier for GitHub accounts. Create a fine-grained token with the models scope.",
    },
    "together": {
        "label": "Together AI · free models",
        "protocol": "openai",
        "baseUrl": "https://api.together.xyz/v1",
        "model": "meta-llama/Llama-3.3-70B-Instruct-Turbo-Free",
        "requiresKey": True,
        "keyHint": "Together AI API key",
        "note": "Look for model ids ending in -Free. Free model availability can change.",
    },
    "deepseek": {
        "label": "DeepSeek · V4.1 Flash 1017 (low thinking)",
        "protocol": "openai",
        "baseUrl": "https://api.deepseek.com",
        "model": "deepseek-flash",
        "requiresKey": True,
        "keyHint": "DeepSeek API key",
        "note": "Model deepseek-flash is served by DeepSeek-V4.1-Flash-1017. Thinking mode is enabled at low effort.",
        "thinking": True,
        "reasoningEffort": "low",
        "maxTokens": 2000,
    },
    "mimo": {
        "label": "Xiaomi MiMo · token plan",
        "protocol": "openai",
        "baseUrl": "https://token-plan-sgp.xiaomimimo.com/v1",
        "model": "mimo-v2.6-flash",
        "requiresKey": True,
        "keyHint": "MiMo token-plan API key",
        "note": "Xiaomi MiMo OpenAI-compatible endpoint for the token plan (tp-… keys). Model mimo-v2.6-flash.",
        "maxTokens": MIMO_MAX_OUTPUT_TOKENS,
    },
    "ollama": {
        "label": "Ollama / LM Studio · local, no key",
        "protocol": "openai",
        "baseUrl": "http://localhost:11434/v1",
        "model": "llama3.2",
        "requiresKey": False,
        "keyHint": "Not needed for local models",
        "note": "Run the server on the same machine as Ollama or LM Studio. No key is needed.",
    },
    "openai": {
        "label": "OpenAI",
        "protocol": "openai",
        "baseUrl": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
        "requiresKey": True,
        "keyHint": "OpenAI API key",
        "note": "Paid API. Any OpenAI-compatible endpoint also works through Custom.",
    },
    "anthropic": {
        "label": "Anthropic",
        "protocol": "anthropic",
        "baseUrl": "https://api.anthropic.com",
        "model": "claude-sonnet-4-5",
        "requiresKey": True,
        "keyHint": "Anthropic API key",
        "note": "Paid API using the Anthropic Messages format.",
    },
    "custom": {
        "label": "Custom OpenAI-compatible",
        "protocol": "openai",
        "baseUrl": "",
        "model": "",
        "requiresKey": True,
        "keyHint": "API key or token",
        "note": "Any OpenAI-compatible chat-completions endpoint, including another free provider.",
    },
}
PROVIDER_ORDER = ["gemini", "openrouter", "groq", "mistral", "cerebras", "huggingface", "github", "together", "deepseek", "mimo", "ollama", "openai", "anthropic", "custom"]


def _utc_now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _utc_after(days):
    return (datetime.now(timezone.utc) + timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _auth_connection():
    path = DATA / AUTH_DB_NAME
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript(AUTH_SCHEMA)
    _ensure_column(conn, "agent_profiles", "traits_json", "TEXT NOT NULL DEFAULT '[]'")
    _ensure_column(conn, "agent_profiles", "onboarding_completed", "INTEGER NOT NULL DEFAULT 0")
    _ensure_column(conn, "agent_profiles", "profile_svg", "TEXT")
    _ensure_column(conn, "agent_email_configs", "username", "TEXT NOT NULL DEFAULT ''")
    _ensure_column(conn, "agent_email_configs", "provider", "TEXT NOT NULL DEFAULT 'imap'")
    _ensure_column(conn, "agent_email_configs", "api_key", "TEXT NOT NULL DEFAULT ''")
    _ensure_column(conn, "agent_email_configs", "inbox_id", "TEXT NOT NULL DEFAULT ''")
    # in_reply_to is a migration on pre-existing mailboxes; the index can only
    # be created after the column exists.
    _ensure_column(conn, "agent_emails", "in_reply_to", "TEXT")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_agent_emails_reply ON agent_emails (user_id, in_reply_to)")
    return conn


def _ensure_column(conn, table, column, definition):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(%s)" % table).fetchall()}
    if column not in columns:
        conn.execute("ALTER TABLE %s ADD COLUMN %s %s" % (table, column, definition))
        conn.commit()


def init_db():
    """Creates the authentication database and its tables if they are missing."""
    conn = _auth_connection()
    conn.close()
    wallet_service.configure(DATA)
    agent_network_service.configure(DATA)
    (DATA / USERS_DIR_NAME).mkdir(parents=True, exist_ok=True)
    migrate_shared_world()


# ---- Password hashing ----------------------------------------------------
# Argon2id is preferred and used automatically when argon2-cffi is installed.
# bcrypt is used next when available. The standard-library fallback keeps ALand
# dependency-free on Termux while still using a per-user salt and a deliberately
# slow PBKDF2-HMAC-SHA256 work factor. Every stored value carries its algorithm.

PBKDF2_ITERATIONS = 600000


def _argon2_hasher():
    try:
        from argon2 import PasswordHasher
        from argon2.low_level import Type
    except ImportError:
        return None
    return PasswordHasher(time_cost=3, memory_cost=65536, parallelism=4, hash_len=32, salt_len=16, type=Type.ID)


def _bcrypt_module():
    try:
        import bcrypt
        return bcrypt
    except ImportError:
        return None


def hash_password(password):
    if not isinstance(password, str) or len(password) < MIN_PASSWORD_LENGTH:
        raise ValueError("password must be at least %d characters" % MIN_PASSWORD_LENGTH)
    hasher = _argon2_hasher()
    if hasher is not None:
        return hasher.hash(password)
    bcrypt = _bcrypt_module()
    if bcrypt is not None:
        return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=13)).decode("ascii")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return "pbkdf2_sha256$%d$%s$%s" % (
        PBKDF2_ITERATIONS, base64.b64encode(salt).decode("ascii"), base64.b64encode(digest).decode("ascii"),
    )


def verify_password(password_hash, password):
    if not isinstance(password_hash, str) or not isinstance(password, str):
        return False
    if password_hash.startswith("$argon2"):
        hasher = _argon2_hasher()
        if hasher is None:
            return False
        try:
            return bool(hasher.verify(password_hash, password))
        except Exception:
            return False
    if password_hash.startswith(("$2a$", "$2b$", "$2y$")):
        bcrypt = _bcrypt_module()
        if bcrypt is None:
            return False
        try:
            return bool(bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("ascii")))
        except (ValueError, TypeError):
            return False
    if password_hash.startswith("pbkdf2_sha256$"):
        try:
            _scheme, iterations, salt_b64, digest_b64 = password_hash.split("$", 3)
            salt = base64.b64decode(salt_b64)
            expected = base64.b64decode(digest_b64)
            candidate = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, int(iterations))
        except (ValueError, TypeError):
            return False
        return hmac.compare_digest(candidate, expected)
    return False


# ---- Validation ----------------------------------------------------------

def validate_username(username):
    value = str(username or "").strip()
    if not USERNAME_RE.match(value):
        raise ValueError("username must be 3-32 characters: letters, numbers, dot, dash or underscore")
    return value.lower()


def validate_display_name(display_name):
    value = " ".join(str(display_name or "").split())
    if not value or len(value) > 60:
        raise ValueError("display name must be between 1 and 60 characters")
    return value


def validate_email(email):
    value = str(email or "").strip().lower()
    if not value:
        return None
    if len(value) > 254 or not EMAIL_RE.match(value):
        raise ValueError("enter a valid email address")
    return value


def validate_password(password):
    value = str(password or "")
    if len(value) < MIN_PASSWORD_LENGTH:
        raise ValueError("password must be at least %d characters" % MIN_PASSWORD_LENGTH)
    if len(value) > 512:
        raise ValueError("password is too long")
    return value


# ---- Login rate limiting -------------------------------------------------

def _rate_keys(ip, identifier):
    address = str(ip or "unknown")[:80]
    name = str(identifier or "").strip().lower()[:120]
    return ["ip|" + address, "user|" + name]


def _prune_attempts(now):
    for key in [key for key, value in _login_attempts.items() if value.get("expires", 0) <= now]:
        _login_attempts.pop(key, None)


def check_login_allowed(ip, identifier):
    now = time.time()
    with _login_lock:
        _prune_attempts(now)
        for key in _rate_keys(ip, identifier):
            entry = _login_attempts.get(key)
            if entry and entry.get("locked_until", 0) > now:
                raise ValueError("too many attempts. Try again later.")
        return True


def record_login_failure(ip, identifier):
    now = time.time()
    with _login_lock:
        _prune_attempts(now)
        for key in _rate_keys(ip, identifier):
            entry = _login_attempts.setdefault(
                key, {"count": 0, "first": now, "expires": now + LOGIN_WINDOW_SECONDS, "locked_until": 0})
            if entry["expires"] <= now:
                entry.update({"count": 0, "first": now, "expires": now + LOGIN_WINDOW_SECONDS, "locked_until": 0})
            entry["count"] += 1
            if entry["count"] >= LOGIN_MAX_FAILURES:
                entry["locked_until"] = now + LOGIN_LOCKOUT_SECONDS
                entry["expires"] = entry["locked_until"] + LOGIN_WINDOW_SECONDS
        if len(_login_attempts) > 2048:
            _prune_attempts(now)


def clear_login_failures(ip, identifier):
    with _login_lock:
        for key in _rate_keys(ip, identifier):
            _login_attempts.pop(key, None)


# ---- Internal gate -------------------------------------------------------
# Unlock material for the operator dashboard. The stored bytes are sealed
# rather than held in the clear, and the check is constant-time.

DEV_GATE_COOKIE = "aland_dev"
_DEV_GATE_SEAL = bytes.fromhex("3662ef39")
_DEV_GATE_NONCE = (95, 17, 196, 139, 50, 167, 96, 217)
_DEV_GATE_TTL_SEC = 12 * 3600
_DEV_GATE_IDENTIFIER = "gate"
DEV_SERVER_LOG_NAME = "aland-server.log"


def _dev_gate_key():
    mixed = bytearray()
    for index, byte in enumerate(_DEV_GATE_NONCE):
        mixed.append((byte ^ ((index * 37 + 11) & 0xFF)) & 0xFF)
    return hashlib.sha256(bytes(mixed)).digest()


def dev_gate_matches(candidate):
    """Constant-time comparison of an unlock attempt against the sealed value."""
    key = _dev_gate_key()
    raw = bytes(_DEV_GATE_SEAL[i] ^ key[i] for i in range(len(_DEV_GATE_SEAL)))
    try:
        text = raw.decode("ascii")
    except UnicodeDecodeError:
        return False
    return hmac.compare_digest(text, str(candidate or "").strip())


def issue_dev_gate_token():
    expiry = int(time.time()) + _DEV_GATE_TTL_SEC
    sig = hmac.new(_dev_gate_key(), b"dev-gate|%d" % expiry, hashlib.sha256).hexdigest()[:32]
    return "%d.%s" % (expiry, sig)


def dev_gate_token_valid(token):
    expiry_text, sep, sig = str(token or "").partition(".")
    if not sep or not sig:
        return False
    try:
        expiry = int(expiry_text)
    except ValueError:
        return False
    if expiry < time.time():
        return False
    expect = hmac.new(_dev_gate_key(), b"dev-gate|%d" % expiry, hashlib.sha256).hexdigest()[:32]
    return hmac.compare_digest(sig, expect)


def dev_gate_cookie_header(token, max_age):
    return "; ".join([
        "%s=%s" % (DEV_GATE_COOKIE, token),
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        "Max-Age=%d" % max_age,
    ])


def read_server_log_tail(lines=200):
    """Last N lines of the running server's captured output."""
    try:
        count = max(1, min(2000, int(lines)))
    except (TypeError, ValueError):
        count = 200
    path = ROOT / DEV_SERVER_LOG_NAME
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    kept = text.splitlines()
    return kept[-count:]


def local_status_payload(log_lines=80):
    """Bridge for the Android control app: health + live agent roster.

    Only exposed to direct loopback clients (see Handler). Uses the first
    human account so the companion and residents are both included.
    """
    try:
        count = max(0, min(500, int(log_lines)))
    except (TypeError, ValueError):
        count = 80
    users = list_user_ids()
    user_id = users[0] if users else CHAT_DEFAULT_USER
    agents = []
    agents_error = ""
    try:
        world = world_agents_payload(user_id)
        agents = world.get("agents") or []
    except Exception as error:
        agents_error = str(error) or error.__class__.__name__
        traceback.print_exc()
    uptime_ms = int(max(0.0, (time.time() - SERVER_STARTED_AT) * 1000))
    started_at = datetime.fromtimestamp(SERVER_STARTED_AT, timezone.utc).strftime(
        "%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    return {
        "ok": True,
        "service": "ALand",
        "bridge": "local",
        "pid": os.getpid(),
        "startedAt": started_at,
        "uptimeMs": uptime_ms,
        "dataDir": str(DATA),
        "userId": user_id,
        "count": len(agents),
        "agents": agents,
        "agentsError": agents_error,
        "logLines": read_server_log_tail(count) if count else [],
    }


# ---- Internal gate log views ---------------------------------------------
# Normalised log rows for the operator dashboard. Each agent's history is
# merged from whatever surfaces that agent writes, newest first.

def _dev_row(at, kind, text, limit=400):
    return {
        "at": str(at or ""),
        "kind": str(kind or "log")[:24],
        "text": re.sub(r"\s+", " ", str(text or "")).strip()[:limit],
    }


def _dev_jsonl_rows(path, kind):
    rows = []
    try:
        handle = Path(path).open("r", encoding="utf-8", errors="replace")
    except OSError:
        return rows
    with handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if not isinstance(entry, dict):
                continue
            text = str(entry.get("reason") or entry.get("action") or entry.get("text") or "").strip()
            if entry.get("decision"):
                text = "%s%s" % (str(entry.get("decision")), (" — " + text) if text else "")
            if entry.get("error"):
                text = (text + " — " if text else "") + "error: " + str(entry.get("error"))
            if not text:
                continue
            rows.append(_dev_row(entry.get("at"), kind, text))
    return rows


def dev_companion_rows(user_id, limit=None):
    """The companion's merged activity, newest first."""
    state = read_user_state(user_id) or {}
    rows = []
    for entry in (state.get("aLog") if isinstance(state.get("aLog"), list) else []):
        if not isinstance(entry, dict):
            continue
        text = str(entry.get("summary") or "").strip()
        if text:
            rows.append(_dev_row(entry.get("at"), "activity", text))
    for entry in (state.get("traceLog") if isinstance(state.get("traceLog"), list) else []):
        if not isinstance(entry, dict):
            continue
        text = str(entry.get("title") or "").strip()
        if entry.get("detail"):
            text = (text + " — " if text else "") + str(entry.get("detail"))
        if text:
            rows.append(_dev_row(entry.get("at"), entry.get("kind") or "trace", text))
    rows.extend(_dev_jsonl_rows(user_heartbeat_log_file(user_id), "heartbeat"))
    rows.sort(key=lambda item: item["at"], reverse=True)
    return rows[:limit] if limit else rows


def dev_resident_rows(user_id, agent_id, limit=None):
    """A resident's merged transcript, memories and beat errors, newest first."""
    profile = world_resident_profile(agent_id) or {}
    rows = []
    for entry in (profile.get("messages") if isinstance(profile.get("messages"), list) else []):
        if not isinstance(entry, dict):
            continue
        text = str(entry.get("text") or "").strip()
        if text:
            rows.append(_dev_row(entry.get("at"), entry.get("role") or "peer", text))
    for entry in (profile.get("memories") if isinstance(profile.get("memories"), list) else []):
        if not isinstance(entry, dict):
            continue
        text = str(entry.get("text") or "").strip()
        if text:
            rows.append(_dev_row(entry.get("at"), entry.get("kind") or "thought", text))
    if str(profile.get("lastError") or "").strip():
        rows.append(_dev_row(profile.get("lastBeatAt"), "error", profile.get("lastError")))
    rows.extend(_dev_jsonl_rows(user_heartbeat_log_file(user_id), "heartbeat"))
    rows.sort(key=lambda item: item["at"], reverse=True)
    return rows[:limit] if limit else rows


def dev_agent_summary(user_id, agent_id, rows=None):
    """Compact descriptor + snippet rows for one agent, for the dashboard list."""
    state = read_user_state(user_id) or {}
    heartbeat = state.get("heartbeat") if isinstance(state.get("heartbeat"), dict) else {}
    if agent_id == "companion":
        agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
        status = str(agent.get("status") or "ASLEEP").strip().upper()
        if status not in AGENT_STATE_LABELS:
            status = "ASLEEP"
        rows = dev_companion_rows(user_id) if rows is None else rows
        return {
            "agentId": "companion",
            "kind": "companion",
            "name": _action_text(agent.get("name"), 40) or "ALander",
            "status": status,
            "statusLabel": AGENT_STATE_LABELS[status],
            "lastActiveAt": agent.get("lastActiveAt") or heartbeat.get("lastTickAt"),
            "nextBeatAt": heartbeat.get("nextTickAt"),
            "logCount": len(rows),
            "snippet": rows[:3],
        }
    profile = world_resident_profile(agent_id) or {}
    status, label, next_beat = peer_state_snapshot(profile)
    rows = dev_resident_rows(user_id, agent_id) if rows is None else rows
    return {
        "agentId": agent_id,
        "kind": "resident",
        "name": _action_text(profile.get("name"), 40) or "",
        "status": status,
        "statusLabel": label,
        "lastActiveAt": profile.get("lastBeatAt"),
        "nextBeatAt": next_beat.strftime("%Y-%m-%dT%H:%M:%S.000Z") if next_beat else None,
        "beatCount": int(profile.get("beatCount") or 0),
        "logCount": len(rows),
        "snippet": rows[:3],
    }


# ---- Admin bridge (Android control app) ---------------------------------
# Loopback-only account administration. The on-device app lists every
# registered user, opens one account's chat/logs, and creates or deletes
# accounts. Passwords are never returned in plaintext — only a hash summary.

def admin_password_summary(user_id):
    conn = _auth_connection()
    try:
        row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user_id,)).fetchone()
    finally:
        conn.close()
    raw = str(row["password_hash"] or "") if row else ""
    if not raw:
        return {"set": False, "algorithm": "", "preview": ""}
    algorithm = raw.split("$", 1)[0] if "$" in raw else ("pbkdf2_sha256" if raw.startswith("pbkdf2_") else "unknown")
    if raw.startswith("pbkdf2_sha256$"):
        algorithm = "pbkdf2_sha256"
    elif raw.startswith(("$argon2", "$2a$", "$2b$", "$2y$")):
        algorithm = "argon2" if raw.startswith("$argon2") else "bcrypt"
    preview = raw[:18] + "…" if len(raw) > 18 else raw
    return {"set": True, "algorithm": algorithm, "preview": preview}


def admin_list_users():
    rows = []
    for account_id in list_user_ids():
        user = get_user_by_id(account_id) or {}
        profile = get_profile(account_id) or {}
        state = read_user_state(account_id) or {}
        agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
        rows.append({
            "userId": account_id,
            "username": user.get("username") or "",
            "displayName": user.get("displayName") or "",
            "email": user.get("email") or "",
            "createdAt": user.get("createdAt") or "",
            "lastLoginAt": user.get("lastLoginAt") or "",
            "agentName": _action_text(agent.get("name"), 40) or profile.get("agent_name") or "ALander",
            "agentStatus": str(agent.get("status") or "ASLEEP").upper(),
            "residentCount": len(resident_service.list_owned_ids(world_root(), account_id)),
        })
    return {"ok": True, "users": rows, "count": len(rows)}


def admin_user_detail(user_id):
    user = get_user_by_id(user_id)
    if not user:
        raise ValueError("account not found")
    profile = get_profile(user_id) or {}
    state = read_user_state(user_id) or {}
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    companion = dev_agent_summary(user_id, "companion")
    companion["name"] = _action_text(agent.get("name"), 40) or profile.get("agent_name") or "ALander"
    companion["level"] = profile.get("level") or 0
    companion["xp"] = profile.get("xp") or 0
    companion["heartbeatState"] = profile.get("heartbeat_state") or "DEEP_SLEEP"
    companion["systemPrompt"] = str(agent.get("systemPrompt") or "").replace("\r\n", "\n")[:2000]
    residents = []
    for agent_id in resident_service.list_owned_ids(world_root(), user_id):
        summary = dev_agent_summary(user_id, agent_id)
        resident_profile = world_resident_profile(agent_id) or {}
        summary["systemPrompt"] = str(resident_profile.get("systemPrompt") or "").replace("\r\n", "\n")[:2000]
        residents.append(summary)
    return {
        "ok": True,
        "user": {
            "userId": user.get("id") or user_id,
            "username": user.get("username") or "",
            "displayName": user.get("displayName") or "",
            "email": user.get("email") or "",
            "createdAt": user.get("createdAt") or "",
            "lastLoginAt": user.get("lastLoginAt") or "",
            "password": admin_password_summary(user_id),
        },
        "agent": companion,
        "residents": residents,
    }


def admin_user_chat(user_id, limit=100):
    if not get_user_by_id(user_id):
        raise ValueError("account not found")
    payload = list_user_chat_messages(user_id, "HOME_CHAT", limit=limit)
    return {"ok": True, "userId": user_id, "channel": "HOME_CHAT", "messages": payload.get("messages") or []}


def admin_user_logs(user_id, agent_id="companion", limit=200):
    if not get_user_by_id(user_id):
        raise ValueError("account not found")
    if agent_id != "companion" and agent_id != resident_service.LEGACY_ID \
            and not resident_service.valid_id(agent_id):
        raise ValueError("invalid agent id")
    if agent_id == "companion":
        rows = dev_companion_rows(user_id, limit=limit)
    else:
        rows = dev_resident_rows(user_id, agent_id, limit=limit)
    return {"ok": True, "userId": user_id, "agent": dev_agent_summary(user_id, agent_id, rows=rows), "entries": rows}


def admin_create_user(body):
    if not isinstance(body, dict):
        raise ValueError("body must be an object")
    created = create_user(
        body.get("username"),
        body.get("displayName") or body.get("display_name") or body.get("username"),
        body.get("email"),
        body.get("password"),
    )
    return {"ok": True, "user": created}


def admin_delete_user(user_id):
    if not get_user_by_id(user_id):
        raise ValueError("account not found")
    delete_user_account(user_id)
    return {"ok": True, "deleted": True, "userId": user_id}


def admin_reset_user(user_id):
    if not get_user_by_id(user_id):
        raise ValueError("account not found")
    result = reset_user_account(user_id)
    result["ok"] = True
    return result


def _dev_control_companion(user_id, action):
    """Lifecycle writes for the companion. Its runtime lives in the browser."""
    state = read_user_state(user_id) or {}
    agent = state.setdefault("agent", {})
    heartbeat = state.setdefault("heartbeat", {})
    now = peer_agent.utc_now()
    if action == "tick":
        agent["status"] = "AWAKE"
        agent["lastActiveAt"] = now
        heartbeat["tickRequestedAt"] = now
        heartbeat["nextTickAt"] = now
        message = "tick queued — the companion runtime is client-side and picks this up on its next load"
    elif action == "wake":
        agent["status"] = "AWAKE"
        agent["lastActiveAt"] = now
        message = "companion set to AWAKE"
    elif action == "sleep":
        agent["status"] = "ASLEEP"
        message = "companion set to ASLEEP"
    elif action == "deep-sleep":
        agent["status"] = "DEEP_SLEEP"
        message = "companion set to DEEP_SLEEP"
    else:
        raise ValueError("unknown action")
    with lock:
        write_user_state(user_id, state)
    return {"status": agent.get("status"), "at": now}, message


def _dev_control_resident(user_id, agent_id, action):
    """Heartbeat and dormancy controls for a server-side resident."""
    root = world_root()
    if not resident_service.exists(root, agent_id):
        raise ValueError("no autonomous agent with that id")
    profile = world_resident_profile(agent_id)
    config = peer_agent.normalize_config(profile.get("config"))
    now = peer_agent.utc_now()
    if action == "tick":
        # run_peer_agent_beat takes the module lock itself.
        result = run_peer_agent_beat(agent_id, force=True)
        return result, ("resident beat ran" if result.get("ok") else
                        "resident beat did not run: %s" % (result.get("reason") or "failed"))
    if action == "wake":
        config["enabled"] = True
        profile["config"] = config
        profile["nextBeatAt"] = now
        profile["lastError"] = ""
        with lock:
            resident_service.save(root, agent_id, profile)
        return {"enabled": True, "nextBeatAt": now}, "resident enabled and scheduled now"
    if action in ("sleep", "deep-sleep"):
        config["enabled"] = False
        profile["config"] = config
        with lock:
            resident_service.save(root, agent_id, profile)
        return {"enabled": False}, "resident disabled (dormant)"
    raise ValueError("unknown action")


def dev_apply_control(user_id, agent_id, action):
    action = str(action or "").strip().lower()
    if action not in ("tick", "sleep", "wake", "deep-sleep"):
        raise ValueError("unknown action")
    if agent_id == "companion":
        return _dev_control_companion(user_id, action)
    return _dev_control_resident(user_id, agent_id, action)


# ---- Users and sessions --------------------------------------------------

def _load_starter_room():
    return json.loads(json.dumps(STARTER_ROOM))


def _public_user(row, profile=None):
    if row is None:
        return None
    return {
        "id": row["id"],
        "username": row["username"],
        "displayName": row["display_name"],
        "email": row["email"],
        "createdAt": row["created_at"],
        "lastLoginAt": row["last_login_at"],
        "agentName": (profile["agent_name"] if profile else "ALander"),
    }


def get_profile(user_id):
    conn = _auth_connection()
    try:
        row = conn.execute("SELECT * FROM agent_profiles WHERE user_id = ?", (user_id,)).fetchone()
    finally:
        conn.close()
    if row is None:
        return None
    profile = dict(row)
    try:
        profile["room"] = json.loads(profile.get("room_state_json") or "null")
    except (TypeError, json.JSONDecodeError):
        profile["room"] = _load_starter_room()
    try:
        profile["endpoint"] = json.loads(profile.get("endpoint_config_json") or "null")
    except (TypeError, json.JSONDecodeError):
        profile["endpoint"] = None
    try:
        traits = json.loads(profile.get("traits_json") or "[]")
    except (TypeError, json.JSONDecodeError):
        traits = []
    profile["traits"] = [code for code in traits if code in PERSONALITY_TRAITS][:MAX_TRAITS] if isinstance(traits, list) else []
    profile["onboarding_completed"] = bool(profile.get("onboarding_completed"))
    return profile


def get_user_by_id(user_id):
    conn = _auth_connection()
    try:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    finally:
        conn.close()
    if row is None:
        return None
    return _public_user(row, get_profile(user_id))


def get_user_by_login(identifier):
    value = str(identifier or "").strip().lower()
    if not value:
        return None
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ?",
            (value, value),
        ).fetchone()
    finally:
        conn.close()
    return row


def create_user(username, display_name, email, password):
    """Creates a user and their strict zero-state profile, files, and records."""
    username = validate_username(username)
    display_name = validate_display_name(display_name)
    email = validate_email(email)
    password = validate_password(password)
    password_hash = hash_password(password)
    user_id = str(uuid.uuid4())
    now = _utc_now()
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """INSERT INTO users (id, username, display_name, email, password_hash, created_at, last_login_at)
                   VALUES (?, ?, ?, ?, ?, ?, NULL)""",
                (user_id, username, display_name, email, password_hash, now),
            )
            conn.execute(
                """INSERT INTO agent_profiles (
                       user_id, agent_name, level, xp, acash_balance, token_balance,
                       provider_tokens_used, heartbeat_state, room_state_json, endpoint_config_json, updated_at
                   ) VALUES (?, 'ALander', 0, 0, 0, 0, 0, 'DEEP_SLEEP', ?, NULL, ?)""",
                (user_id, json.dumps(_load_starter_room(), separators=(",", ":")), now),
            )
    except sqlite3.IntegrityError:
        raise ValueError("username or email is already taken")
    finally:
        conn.close()
    user_dir(user_id).mkdir(parents=True, exist_ok=True)
    ensure_user_chat_files(user_id)
    seed_user_preferences(user_id, now=now)
    write_user_heartbeat_state(user_id, {})
    seed_user_code_workspace(user_id)
    resident_service.ensure_legacy(world_root())
    sync_agent_network(user_id)
    return get_user_by_id(user_id)


def authenticate_user(identifier, password, ip="local"):
    """Checks credentials and returns the public user. Raises ValueError."""
    check_login_allowed(ip, identifier)
    row = get_user_by_login(identifier)
    if row is None:
        # Burn comparable work so unknown usernames do not answer faster.
        hash_password("wrong-password-placeholder")
        record_login_failure(ip, identifier)
        raise ValueError("invalid username or password")
    if not verify_password(row["password_hash"], str(password or "")):
        record_login_failure(ip, identifier)
        raise ValueError("invalid username or password")
    clear_login_failures(ip, identifier)
    conn = _auth_connection()
    try:
        with conn:
            conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (_utc_now(), row["id"]))
    finally:
        conn.close()
    return get_user_by_id(row["id"])


# ---- Proactive-message guardrail -----------------------------------------
# Heartbeat ticks must stay silent unless something genuinely new happened.
# The table above records the last reminder/send per topic so the model cannot
# repeat the same "Yahoo rejected the login" message every few minutes.

PROACTIVE_COOLDOWN_SECONDS = 6 * 60 * 60
PROACTIVE_ROUTINE_PATTERNS = (
    re.compile(r"\bnothing (?:pending|new|to report|else|needs? (?:doing|attention))\b", re.IGNORECASE),
    re.compile(r"\b(?:everything|all) (?:is|'s|was) (?:tidied|tidy|quiet|calm|fine|caught up|sorted)\b", re.IGNORECASE),
    re.compile(r"\b(?:room|lights?|lighting|wallpaper|mood) (?:is|'s|was|are) (?:now )?(?:dimmed|dim|back to|set to|soft|warm|cozy)\b", re.IGNORECASE),
    re.compile(r"\bquiet hours\b", re.IGNORECASE),
    re.compile(r"\bback to (?:soft )?daylight\b", re.IGNORECASE),
    re.compile(r"\bno new (?:mail|email|e-mail|messages?|notes?)\b", re.IGNORECASE),
    re.compile(r"\bnothing (?:needs|required|to do)\b", re.IGNORECASE),
    re.compile(r"\broutine (?:status|check|update)\b", re.IGNORECASE),
)
PROACTIVE_REMINDER_RULES = (
    ("email_auth_error", re.compile(
        r"(?:yahoo|imap|smtp|app password|authenticationfailed|invalid credentials|"
        r"log(?:in)? (?:failed|rejected)|mailbox .*(?:reject|password|login))", re.IGNORECASE)),
    ("email_not_configured", re.compile(
        r"(?:no mailbox .*connected|connect .*aemail|me\s*(?:→|->)\s*aemail|mailbox account)", re.IGNORECASE)),
    ("provider_not_configured", re.compile(
        r"(?:provider .*(?:not configured|missing|api key)|add .*api key|connect .*provider)", re.IGNORECASE)),
)


def _clean_proactive_text(text):
    return " ".join(str(text or "").split())[:1200]


def is_routine_update(text):
    """True for housekeeping reports that must never become chat messages."""
    clean = _clean_proactive_text(text)
    return bool(clean) and any(pattern.search(clean) for pattern in PROACTIVE_ROUTINE_PATTERNS)


def proactive_topic_key(topic_key=None, text=""):
    """Classifies a proactive message into a stable dedup topic."""
    explicit = re.sub(r"[^a-z0-9_.:-]+", "_", str(topic_key or "").strip().lower()).strip("_")[:80]
    if explicit:
        return explicit
    clean = _clean_proactive_text(text)
    lowered = clean.lower()
    for name, pattern in PROACTIVE_REMINDER_RULES:
        if pattern.search(lowered):
            return "reminder:" + name
    if is_routine_update(clean):
        return "routine"
    if re.search(r"\bnew (?:email|e-mail|mail|message)\b", lowered):
        return "event:email"
    if re.search(r"\b(?:please|you (?:need|should|must)|remember to|remind|fix|generate|connect|configure)\b", lowered):
        digest = hashlib.sha256(clean.lower().encode("utf-8")).hexdigest()[:10]
        return "reminder:other:" + digest
    return "checkin"


def can_send_proactive_message(user_id, topic_key=None, text="", new_event=False,
                               allow_repeat=False, cooldown_seconds=None):
    """Server-side gate for heartbeat-triggered chat messages.

    Returns ``{allowed, reason, topic_key, last_reminded_at}``. When allowed it
    records the send, so a repeated reminder topic is denied until the client
    clears it (configuration changed or the human asked about it).
    """
    clean = _clean_proactive_text(text)
    if not clean and not str(topic_key or "").strip():
        raise ValueError("text or topic_key is required")
    topic = proactive_topic_key(topic_key, clean)
    routine = is_routine_update(clean)
    digest = hashlib.sha256(clean.lower().encode("utf-8")).hexdigest()[:32] if clean else ""
    try:
        cooldown = int(cooldown_seconds) if cooldown_seconds is not None else PROACTIVE_COOLDOWN_SECONDS
    except (TypeError, ValueError):
        cooldown = PROACTIVE_COOLDOWN_SECONDS
    cooldown = max(0, min(7 * 24 * 3600, cooldown))
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT topic_key, message_hash, last_reminded_at, send_count FROM proactive_messages "
            "WHERE user_id = ? AND topic_key = ?",
            (user_id, topic),
        ).fetchone()
        last_at = row["last_reminded_at"] if row else None
        if routine and not new_event:
            return {"allowed": False, "reason": "routine_update", "topic_key": topic,
                    "last_reminded_at": last_at,
                    "detail": "Routine room/lighting/housekeeping reports go to aLog, not chat."}
        if row and topic.startswith("reminder:") and not allow_repeat:
            return {"allowed": False, "reason": "already_reminded", "topic_key": topic,
                    "last_reminded_at": last_at,
                    "detail": "This reminder topic was already sent; wait until the human asks or the configuration changes."}
        if digest and not new_event and not allow_repeat:
            duplicate = conn.execute(
                "SELECT topic_key, last_reminded_at FROM proactive_messages "
                "WHERE user_id = ? AND message_hash = ? ORDER BY last_reminded_at DESC LIMIT 1",
                (user_id, digest),
            ).fetchone()
            if duplicate:
                return {"allowed": False, "reason": "duplicate_message", "topic_key": topic,
                        "last_reminded_at": duplicate["last_reminded_at"],
                        "detail": "This exact message was already sent."}
        if not new_event and not allow_repeat and cooldown > 0:
            latest = conn.execute(
                "SELECT MAX(last_reminded_at) AS latest FROM proactive_messages WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            latest_at = latest["latest"] if latest else None
            if latest_at:
                try:
                    elapsed = (now - datetime.fromisoformat(latest_at)).total_seconds()
                except ValueError:
                    elapsed = cooldown
                if elapsed < cooldown:
                    remaining = int(cooldown - elapsed)
                    return {"allowed": False, "reason": "cooldown", "topic_key": topic,
                            "last_reminded_at": latest_at, "retry_after_seconds": remaining,
                            "detail": "Proactive chat cooldown is still active."}
        with conn:
            conn.execute(
                """INSERT INTO proactive_messages
                       (user_id, topic_key, message_hash, last_reminded_at, send_count)
                   VALUES (?, ?, ?, ?, 1)
                   ON CONFLICT(user_id, topic_key) DO UPDATE SET
                       message_hash = excluded.message_hash,
                       last_reminded_at = excluded.last_reminded_at,
                       send_count = proactive_messages.send_count + 1""",
                (user_id, topic, digest, now_iso),
            )
        return {"allowed": True, "reason": "ok", "topic_key": topic,
                "last_reminded_at": now_iso, "cooldown_seconds": cooldown}
    finally:
        conn.close()


def clear_proactive_topics(user_id, topics=None, prefix=None):
    """Forgets reminder topics so a fixed configuration or a user question can
    legitimately produce one fresh notification."""
    conn = _auth_connection()
    try:
        with conn:
            if prefix:
                conn.execute(
                    "DELETE FROM proactive_messages WHERE user_id = ? AND topic_key LIKE ?",
                    (user_id, str(prefix) + "%"),
                )
            for topic in topics or []:
                name = str(topic or "").strip()
                if name:
                    conn.execute(
                        "DELETE FROM proactive_messages WHERE user_id = ? AND topic_key = ?",
                        (user_id, name),
                    )
        return {"ok": True}
    finally:
        conn.close()



def _token_hash(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_session(user_id, remember=False):
    token = secrets.token_urlsafe(32)
    now = _utc_now()
    ttl = SESSION_REMEMBER_TTL_DAYS if remember else SESSION_TTL_DAYS
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                "INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
                (str(uuid.uuid4()), user_id, _token_hash(token), now, _utc_after(ttl)),
            )
    finally:
        conn.close()
    return token


def get_session_user(token):
    if not token or not isinstance(token, str):
        return None
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT * FROM sessions WHERE token_hash = ?", (_token_hash(token),)
        ).fetchone()
        if row is None:
            return None
        if str(row["expires_at"]) <= _utc_now():
            with conn:
                conn.execute("DELETE FROM sessions WHERE id = ?", (row["id"],))
            return None
        user_row = conn.execute("SELECT * FROM users WHERE id = ?", (row["user_id"],)).fetchone()
    finally:
        conn.close()
    if user_row is None:
        return None
    return _public_user(user_row, get_profile(user_row["id"]))


def destroy_session(token):
    if not token:
        return
    conn = _auth_connection()
    try:
        with conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_token_hash(token),))
    finally:
        conn.close()


def parse_cookies(header):
    cookies = {}
    for part in str(header or "").split(";"):
        name, sep, value = part.strip().partition("=")
        if sep and name:
            cookies[name] = value
    return cookies


def cookie_headers(token, max_age, secure=False, same_site="Lax"):
    parts = [
        "%s=%s" % (SESSION_COOKIE, token),
        "Path=/",
        "HttpOnly",
        "SameSite=%s" % same_site,
        "Max-Age=%d" % max_age,
    ]
    if secure:
        parts.append("Secure")
    return "; ".join(parts)


def user_dir(user_id):
    """Returns the private directory for one user, refusing unsafe ids."""
    value = str(user_id or "")
    if not SAFE_ID_RE.match(value) or value in (".", ".."):
        raise ValueError("invalid user id")
    base = (DATA / USERS_DIR_NAME).resolve()
    candidate = (base / value).resolve()
    if candidate.parent != base:
        raise ValueError("invalid user path")
    return candidate


def user_state_file(user_id):
    return user_dir(user_id) / "state.json"


def user_room_file(user_id):
    return user_dir(user_id) / "room.json"


def user_provider_file(user_id):
    return user_dir(user_id) / "provider.json"



def user_preferences_file(user_id):
    return user_dir(user_id) / PREFERENCES_FILE


def user_heartbeat_state_file(user_id):
    return user_dir(user_id) / HEARTBEAT_STATE_FILE


def user_heartbeat_log_file(user_id):
    return user_dir(user_id) / HEARTBEAT_LOG_FILE


# ---- Autonomous desire preference store ----------------------------------
# preferences.md is append-only, human-readable, and capped so a long-running
# agent cannot grow it without bound. heartbeat_state.json carries the tick
# cooldown and the UTC-daily action counter. heartbeat_log.jsonl records every
# desire decision (act, no-act, or error) for tuning.

def _clean_preference_text(value, limit):
    text = str(value if value is not None else "")
    text = text.replace("\r", " ").replace("\n", " ")
    text = re.sub(r"\s*\|\s*", " / ", text)
    return re.sub(r"\s+", " ", text).strip()[:limit]


def _clamp_int(value, minimum, maximum, fallback):
    try:
        number = int(round(float(value)))
    except (TypeError, ValueError):
        return fallback
    return max(minimum, min(maximum, number))


def normalize_desire_config(raw):
    source = raw if isinstance(raw, dict) else {}
    enabled = source.get("autonomous_enabled", DESIRE_DEFAULT_CONFIG["autonomous_enabled"])
    if isinstance(enabled, str):
        enabled = enabled.strip().lower() not in ("false", "0", "no", "off")
    return {
        "autonomous_enabled": bool(enabled),
        "autonomous_cooldown": _clamp_int(source.get("autonomous_cooldown"), 0, 200, DESIRE_DEFAULT_CONFIG["autonomous_cooldown"]),
        "min_intensity": _clamp_int(source.get("min_intensity"), 1, 5, DESIRE_DEFAULT_CONFIG["min_intensity"]),
        "max_autonomous_per_day": _clamp_int(source.get("max_autonomous_per_day"), 0, 100, DESIRE_DEFAULT_CONFIG["max_autonomous_per_day"]),
        "decay_days": _clamp_int(source.get("decay_days"), 1, 365, DESIRE_DEFAULT_CONFIG["decay_days"]),
        "max_tokens": _clamp_int(source.get("max_tokens"), 50, 1000, DESIRE_DEFAULT_CONFIG["max_tokens"]),
        "model": _clean_preference_text(source.get("model") or "", 200),
        "social_interval_minutes": _clamp_int(
            source.get("social_interval_minutes"), 15, 1440,
            DESIRE_DEFAULT_CONFIG["social_interval_minutes"],
        ),
        "max_social_per_day": _clamp_int(
            source.get("max_social_per_day"), 0, 10,
            DESIRE_DEFAULT_CONFIG["max_social_per_day"],
        ),
    }


def _utc_today():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")



def normalize_preference_entry(raw, now=None):
    if not isinstance(raw, dict):
        return None
    note = _clean_preference_text(raw.get("note") or raw.get("text"), 300)
    if not note:
        return None
    kind = str(raw.get("type") or "preference").strip().lower()
    if kind not in PREFERENCE_TYPES:
        kind = "preference"
    at = str(raw.get("at") or raw.get("timestamp") or now or _utc_now()).strip()[:40]
    try:
        parsed = datetime.fromisoformat(at.replace("Z", "+00:00"))
    except ValueError:
        parsed = datetime.now(timezone.utc)
    subject = _clean_preference_text(raw.get("subject") or raw.get("action") or "reflection", 120) or "reflection"
    return {
        "at": parsed.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z",
        "type": kind,
        "subject": subject,
        "note": note,
        "intensity": _clamp_int(raw.get("intensity"), 1, 5, 3),
    }


def format_preference_entry(entry):
    return "[%s] | TYPE: %s | SUBJECT: %s | NOTE: %s | INTENSITY: %d" % (
        entry["at"], entry["type"], entry["subject"], entry["note"], entry["intensity"],
    )


def parse_preference_line(line):
    text = str(line or "").strip()
    if not text or text.startswith("#") or not text.startswith("["):
        return None
    close = text.find("]")
    if close < 2:
        return None
    at = text[1:close]
    fields = {}
    for part in text[close + 1:].split(" | "):
        name, sep, value = part.partition(": ")
        if sep:
            fields[name.strip().upper()] = value.strip()
    kind = str(fields.get("TYPE") or "").lower()
    note = fields.get("NOTE") or ""
    try:
        intensity = int(fields.get("INTENSITY") or 0)
    except ValueError:
        intensity = 0
    if kind not in PREFERENCE_TYPES or not note or intensity < 1 or intensity > 5:
        return None
    try:
        parsed = datetime.fromisoformat(at.replace("Z", "+00:00"))
        at = parsed.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    except ValueError:
        pass
    return {
        "at": at,
        "type": kind,
        "subject": fields.get("SUBJECT") or "reflection",
        "note": note,
        "intensity": intensity,
    }


def parse_preferences_text(text):
    entries = []
    for line in str(text or "").splitlines():
        entry = parse_preference_line(line)
        if entry:
            entries.append(entry)
    entries.sort(key=lambda entry: str(entry.get("at") or ""))
    return entries


def _write_text_atomic(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(tmp, path)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def seed_user_preferences(user_id, now=None):
    """Writes the baseline self into preferences.md if the file is missing."""
    path = user_preferences_file(user_id)
    if path.exists():
        try:
            return path.read_text(encoding="utf-8")
        except OSError:
            return ""
    at = now or _utc_now()
    lines = [
        format_preference_entry({
            "at": at, "type": kind, "subject": subject, "note": note, "intensity": intensity,
        })
        for kind, subject, note, intensity in DESIRE_SEED_ENTRIES
    ]
    text = "\n".join(lines) + "\n"
    _write_text_atomic(path, text)
    return text


def _read_preferences_text(user_id):
    path = user_preferences_file(user_id)
    try:
        return path.read_text(encoding="utf-8")
    except (FileNotFoundError, OSError):
        return seed_user_preferences(user_id)


def read_user_preferences(user_id, limit=20):
    limit = _clamp_int(limit, 1, PREFERENCE_MAX_ENTRIES, 20)
    entries = parse_preferences_text(_read_preferences_text(user_id))
    return entries[-limit:]


def append_user_preference(user_id, raw_entry):
    entry = normalize_preference_entry(raw_entry)
    if entry is None:
        raise ValueError("invalid preference entry")
    entries = parse_preferences_text(_read_preferences_text(user_id))
    entries.append(entry)
    entries = entries[-PREFERENCE_MAX_ENTRIES:]
    text = "\n".join(format_preference_entry(item) for item in entries) + "\n"
    _write_text_atomic(user_preferences_file(user_id), text)
    return {"ok": True, "entry": entry, "count": len(entries)}


def decay_user_preferences(user_id, days=7, now=None):
    days = _clamp_int(days, 1, 365, 7)
    try:
        reference = datetime.fromisoformat(str(now).replace("Z", "+00:00")) if now else datetime.now(timezone.utc)
    except ValueError:
        reference = datetime.now(timezone.utc)
    cutoff = reference - timedelta(days=days)
    kept = []
    decayed = 0
    dropped = 0
    for entry in parse_preferences_text(_read_preferences_text(user_id)):
        try:
            at = datetime.fromisoformat(entry["at"].replace("Z", "+00:00"))
        except ValueError:
            at = reference
        if at < cutoff:
            intensity = entry["intensity"] - 1
            if intensity <= 0:
                dropped += 1
                continue
            entry["intensity"] = intensity
            decayed += 1
        kept.append(entry)
    text = "".join(format_preference_entry(item) + "\n" for item in kept)
    _write_text_atomic(user_preferences_file(user_id), text)
    return {"ok": True, "entries": kept, "decayed": decayed, "dropped": dropped}


def user_chat_file(user_id, channel):
    channel = str(channel or "HOME_CHAT").upper()
    if channel not in CHAT_CHANNEL_FILES:
        raise ValueError("unknown chat channel")
    return user_dir(user_id) / CHAT_CHANNEL_FILES[channel]



def _normalize_heartbeat_state(raw):
    source = raw if isinstance(raw, dict) else {}
    today = _utc_today()
    stored_date = str(source.get("daily_date") or today)[:10]
    daily_count = _clamp_int(source.get("daily_count"), 0, 1000000, 0)
    if stored_date != today:
        stored_date = today
        daily_count = 0
    social_date = str(source.get("social_date") or today)[:10]
    social_count = _clamp_int(source.get("social_count"), 0, 1000000, 0)
    if social_date != today:
        social_date = today
        social_count = 0
    return {
        "cooldown": _clamp_int(source.get("cooldown"), 0, 1000000, 0),
        "daily_count": daily_count,
        "daily_date": stored_date,
        "social_count": social_count,
        "social_date": social_date,
        "last_decay_at": source.get("last_decay_at") if isinstance(source.get("last_decay_at"), str) else None,
        "last_action_at": source.get("last_action_at") if isinstance(source.get("last_action_at"), str) else None,
        "last_social_at": source.get("last_social_at") if isinstance(source.get("last_social_at"), str) else None,
        "last_social_attempt_at": (
            source.get("last_social_attempt_at")
            if isinstance(source.get("last_social_attempt_at"), str) else None
        ),
        "last_andie_post_at": (
            source.get("last_andie_post_at")
            if isinstance(source.get("last_andie_post_at"), str) else None
        ),
        "config": normalize_desire_config(source.get("config")),
        "updated_at": source.get("updated_at") if isinstance(source.get("updated_at"), str) else None,
    }


def read_user_heartbeat_state(user_id):
    path = user_heartbeat_state_file(user_id)
    raw = read_json(path)
    state = _normalize_heartbeat_state(raw)
    # Persist the reset so the UTC-midnight rollover is durable even if the
    # browser closes before the next desire check.
    if (not isinstance(raw, dict)
            or str(raw.get("daily_date") or "")[:10] != state["daily_date"]
            or str(raw.get("social_date") or "")[:10] != state["social_date"]):
        state["updated_at"] = _utc_now()
        write_json(path, state)
    return state


def write_user_heartbeat_state(user_id, patch):
    current = read_user_heartbeat_state(user_id)
    update = patch if isinstance(patch, dict) else {}
    for key in ("cooldown", "daily_count", "daily_date", "last_decay_at", "last_action_at",
                "social_count", "social_date", "last_social_at", "last_social_attempt_at",
                "last_andie_post_at"):
        if key in update:
            current[key] = update[key]
    if isinstance(update.get("config"), dict):
        merged_config = {**DESIRE_DEFAULT_CONFIG, **current.get("config", {})}
        merged_config.update(update["config"])
        current["config"] = normalize_desire_config(merged_config)
    current = _normalize_heartbeat_state(current)
    current["updated_at"] = _utc_now()
    write_json(user_heartbeat_state_file(user_id), current)
    return current


def append_user_heartbeat_log(user_id, raw_entry):
    entry = raw_entry if isinstance(raw_entry, dict) else {}
    decision = str(entry.get("decision") or "no-act").strip().lower()
    if decision not in ("act", "no-act", "error"):
        decision = "no-act"
    record = {
        "at": str(entry.get("at") or _utc_now())[:40],
        "decision": decision,
        "reason": _clean_preference_text(entry.get("reason"), 300),
        "intensity": _clamp_int(entry.get("intensity"), 1, 5, 1),
        "action": _clean_preference_text(entry.get("action"), 80) or None,
        "executed": entry.get("executed") is True,
        "error": _clean_preference_text(entry.get("error"), 300) or None,
    }
    path = user_heartbeat_log_file(user_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, separators=(",", ":"), ensure_ascii=False) + "\n")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    # Keep the decision log bounded; trim only when it grows past a megabyte.
    try:
        if path.stat().st_size > 1_000_000:
            kept = path.read_text(encoding="utf-8").splitlines()[-HEARTBEAT_LOG_MAX_LINES:]
            _write_text_atomic(path, "\n".join(kept) + ("\n" if kept else ""))
    except OSError:
        pass
    return {"ok": True, "entry": record}


def user_code_dir(user_id, create=True):
    """Returns the private coding workspace root, creating it on demand."""
    path = user_dir(user_id) / CODE_DIR_NAME
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path.resolve()


def _safe_code_relative(value):
    """Validates a workspace-relative file path and returns it normalized."""
    raw = str(value if value is not None else "").strip().replace("\\", "/")
    if not raw or raw.startswith("/") or "\x00" in raw:
        raise ValueError("invalid file path")
    if len(raw) > CODE_MAX_REL_PATH:
        raise ValueError("file path is too long")
    if raw.endswith("/") or "//" in raw:
        raise ValueError("invalid file path")
    parts = [part for part in raw.split("/") if part]
    if not parts or len(parts) > CODE_MAX_DEPTH:
        raise ValueError("invalid file path")
    for part in parts:
        if len(part) > 64:
            raise ValueError("each file or folder name must be 64 characters or fewer")
        if part in (".", "..") or part.startswith("."):
            raise ValueError("hidden files and folders are not allowed")
        if part.endswith((".", " ")):
            raise ValueError("file names may not end with a dot or space")
        if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._ -]*$", part):
            raise ValueError("file names may use letters, numbers, dots, dashes, spaces, and underscores")
    return "/".join(parts)


def _code_candidate(user_id, relative):
    """Resolves a validated relative path inside the coding workspace."""
    root = user_code_dir(user_id)
    candidate = (root / relative).resolve()
    try:
        candidate.relative_to(root)
    except ValueError:
        raise ValueError("path escapes the coding workspace")
    if candidate == root:
        raise ValueError("invalid file path")
    return root, candidate


def _code_meta(root, path):
    stat = path.stat()
    return {
        "path": path.relative_to(root).as_posix(),
        "name": path.name,
        "size": stat.st_size,
        "updatedAt": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
    }


def seed_user_code_workspace(user_id):
    """Creates the coding directory and its starter files once."""
    directory = user_dir(user_id) / CODE_DIR_NAME
    if directory.exists():
        return
    _write_text_atomic(directory / ".keep", "")
    for name, content in CODE_STARTER_FILES.items():
        _write_text_atomic(directory / name, content)
    (directory / ".keep").unlink(missing_ok=True)


def list_user_code_files(user_id):
    directory = user_dir(user_id) / CODE_DIR_NAME
    if not directory.exists():
        seed_user_code_workspace(user_id)
    root = user_code_dir(user_id)
    files = []
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = sorted(name for name in dirnames if not name.startswith("."))
        for name in sorted(filenames):
            if name.startswith(".") or len(files) >= CODE_MAX_FILES:
                continue
            path = Path(dirpath) / name
            if path.is_symlink() or not path.is_file():
                continue
            try:
                files.append(_code_meta(root, path))
            except OSError:
                continue
    try:
        webapps_service.configure(DATA)
        files.extend(webapps_service.list_site_files_for_code(user_id))
    except (ValueError, OSError):
        pass
    files.sort(key=lambda entry: entry["path"].lower())
    return files


def read_user_code_file(user_id, relative):
    if str(relative or "").replace("\\", "/").startswith("sites/"):
        webapps_service.configure(DATA)
        return webapps_service.read_code_site_file(user_id, relative)
    safe = _safe_code_relative(relative)
    root, path = _code_candidate(user_id, safe)
    if path.is_symlink() or not path.is_file():
        raise ValueError("file not found")
    if path.stat().st_size > CODE_MAX_FILE_BYTES:
        raise ValueError("file is larger than the workspace limit")
    try:
        content = path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        raise ValueError("only UTF-8 text files can be opened")
    return {"file": {**_code_meta(root, path), "content": content}}


def write_user_code_file(user_id, relative, content):
    if str(relative or "").replace("\\", "/").startswith("sites/"):
        webapps_service.configure(DATA)
        return webapps_service.write_code_site_file(user_id, relative, content)
    if not isinstance(content, str):
        raise ValueError("content must be text")
    if len(content.encode("utf-8")) > CODE_MAX_FILE_BYTES:
        raise ValueError("file is larger than the workspace limit")
    safe = _safe_code_relative(relative)
    root = user_code_dir(user_id)
    _, path = _code_candidate(user_id, safe)
    if path.is_symlink():
        raise ValueError("symlinked files cannot be edited")
    if path.exists() and not path.is_file():
        raise ValueError("a folder already uses that name")
    if not path.exists() and len(list_user_code_files(user_id)) >= CODE_MAX_FILES:
        raise ValueError("the coding workspace already has the maximum number of files")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
    except OSError:
        raise ValueError("could not create the folder for that file")
    root_check, path = _code_candidate(user_id, safe)
    if path.is_symlink():
        raise ValueError("symlinked files cannot be edited")
    _write_text_atomic(path, content)
    return {"ok": True, "file": _code_meta(root_check, path)}


def delete_user_code_file(user_id, relative):
    if str(relative or "").replace("\\", "/").startswith("sites/"):
        webapps_service.configure(DATA)
        return webapps_service.delete_code_site_file(user_id, relative)
    safe = _safe_code_relative(relative)
    root, path = _code_candidate(user_id, safe)
    if path.is_symlink():
        path.unlink()
    elif path.is_file():
        path.unlink()
    else:
        raise ValueError("file not found")
    parent = path.parent
    while parent != root:
        try:
            parent.rmdir()
        except OSError:
            break
        parent = parent.parent
    return {"ok": True, "deleted": safe}


def reset_user_code_workspace(user_id):
    shutil.rmtree(user_dir(user_id) / CODE_DIR_NAME, ignore_errors=True)
    _CODE_MAP_CACHE.pop(user_id, None)
    seed_user_code_workspace(user_id)


def _code_map_symbols(path, content):
    """Extracts a compact symbol list from one workspace file."""
    extension = Path(path).suffix.lower()
    symbols = []

    def add(label):
        if label and label not in symbols and len(symbols) < 8:
            symbols.append(label[:80])

    text = str(content or "")
    if extension == ".py":
        for line in text.splitlines():
            match = re.match(r"^(?:async\s+)?def\s+([A-Za-z_]\w*)", line)
            if match:
                add("def " + match.group(1))
                continue
            match = re.match(r"^class\s+([A-Za-z_]\w*)", line)
            if match:
                add("class " + match.group(1))
                continue
            match = re.match(r"^@\w+(?:\.\w+)*\.(get|post|put|patch|delete)\(\s*['\"]([^'\"]+)", line)
            if match:
                add("%s %s" % (match.group(1).upper(), match.group(2)))
    elif extension in (".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"):
        patterns = (
            (r"^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)", "fn %s"),
            (r"^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)", "class %s"),
            (r"^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|function)", "const %s"),
            (r"^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?[A-Za-z_$][\w$]*\s*=>", "const %s"),
        )
        for pattern, label in patterns:
            for match in re.finditer(pattern, text, re.MULTILINE):
                add(label % match.group(1))
        for match in re.finditer(r"(?:app|router)\.(get|post|put|patch|delete)\(\s*['\"]([^'\"]+)", text):
            add("%s %s" % (match.group(1).upper(), match.group(2)))
    elif extension in (".html", ".htm"):
        match = re.search(r"<title[^>]*>(.*?)</title>", text, re.IGNORECASE | re.DOTALL)
        if match:
            add("title: " + re.sub(r"\s+", " ", match.group(1)).strip())
    elif extension in (".md", ".txt"):
        match = re.search(r"^#+\s+(.+)$", text, re.MULTILINE)
        if match:
            add("heading: " + match.group(1).strip())
    return symbols


_CODE_MAP_CACHE = {}
_CODE_MAP_MAX_CHARS = 6000


def code_workspace_map(user_id):
    """Builds a deterministic, compact repo map for the agent's workspace.

    Full file contents are intentionally excluded. The map is stable until a
    file path/size/mtime changes, so repeated model turns hit the same cached
    prompt prefix and the agent reads individual files on demand.
    """
    files = list_user_code_files(user_id)
    signature = tuple((entry.get("path"), entry.get("size"), entry.get("updatedAt")) for entry in files)
    cached = _CODE_MAP_CACHE.get(user_id)
    if cached and cached[0] == signature:
        return cached[1]
    lines = []
    used = 0
    for entry in files:
        path = str(entry.get("path") or "")
        if not path:
            continue
        symbols = []
        try:
            if int(entry.get("size") or 0) <= 65536:
                content = read_user_code_file(user_id, path)["file"]["content"]
                symbols = _code_map_symbols(path, content)
        except (ValueError, OSError, KeyError):
            symbols = []
        line = "- " + path + (" -> " + ", ".join(symbols) if symbols else "")
        if len(line) > 240:
            line = line[:237] + "..."
        if used + len(line) + 1 > _CODE_MAP_MAX_CHARS:
            break
        lines.append(line)
        used += len(line) + 1
    text = ""
    if lines:
        text = ("WORKSPACE REPO MAP (stable; read files on demand with read_code_file or webapp_read_file):\n"
                + "\n".join(lines))
    _CODE_MAP_CACHE[user_id] = (signature, text)
    if len(_CODE_MAP_CACHE) > 64:
        _CODE_MAP_CACHE.pop(next(iter(_CODE_MAP_CACHE)), None)
    return text


# ---- Chat zip packages ---------------------------------------------------
# The agent can gather workspace/code files (plus optional inline entries)
# into a downloadable zip that chat renders as a download chip.
ZIP_MAX_FILES = 80
ZIP_MAX_FILE_BYTES = 8 * 1024 * 1024
ZIP_MAX_TOTAL_BYTES = 40 * 1024 * 1024


def _zips_dir(user_id):
    path = user_dir(user_id) / "workspace" / "zips"
    path.mkdir(parents=True, exist_ok=True)
    return path.resolve()


def _safe_zip_stem(value):
    raw = str(value or "").strip()
    if raw.lower().endswith(".zip"):
        raw = raw[:-4]
    raw = re.sub(r"[^A-Za-z0-9._-]+", "-", raw).strip("-._")[:80]
    return raw or "archive"


def _safe_zip_entry_name(value):
    raw = str(value if value is not None else "").strip().replace("\\", "/")
    if not raw or raw.startswith("/") or "\x00" in raw or len(raw) > 200:
        raise ValueError("invalid zip entry name")
    if raw.endswith("/") or "//" in raw:
        raise ValueError("invalid zip entry name")
    parts = [part for part in raw.split("/") if part]
    if not parts or len(parts) > 8:
        raise ValueError("invalid zip entry name")
    for part in parts:
        if part in (".", "..") or len(part) > 80:
            raise ValueError("invalid zip entry name")
        if part.startswith("."):
            raise ValueError("hidden files and folders are not allowed in a zip")
    return "/".join(parts)


def _zip_source_members(user_id, relative):
    """Resolves one workspace/code/media/site path to a list of (arcname, bytes)."""
    rel = str(relative or "").strip().replace("\\", "/").lstrip("/")
    if not rel:
        raise ValueError("invalid file path")
    # Workspace media: images/foo.jpg, videos/clip.mp4
    if rel.startswith("images/") or rel.startswith("videos/"):
        folder = "images" if rel.startswith("images/") else "videos"
        name = rel.split("/", 1)[1]
        if not name or name != os.path.basename(name) or name.startswith("."):
            raise ValueError("invalid media file path")
        directory = (user_dir(user_id) / "workspace" / folder).resolve()
        candidate = (directory / name).resolve()
        try:
            candidate.relative_to(directory)
        except ValueError:
            raise ValueError("path escapes the workspace")
        if not candidate.is_file():
            raise FileNotFoundError(rel)
        size = candidate.stat().st_size
        if size > ZIP_MAX_FILE_BYTES:
            raise ValueError(f"{rel} is larger than the zip per-file limit")
        return [(f"{folder}/{name}", candidate.read_bytes())]
    # Published web-app files: sites/<slug>/index.html or a whole site folder.
    if rel == "sites" or rel.startswith("sites/"):
        webapps_service.configure(DATA)
        rest = rel[len("sites/"):] if rel.startswith("sites/") else ""
        rest = rest.strip("/")
        # Whole site directory: sites/<slug>
        if rest and "/" not in rest:
            try:
                listing = webapps_service.list_files(user_id, rest)["files"]
            except webapps_service.WebAppError as error:
                raise FileNotFoundError(rel) from error
            members = []
            for entry in listing:
                path = str((entry or {}).get("path") or "")
                if not path:
                    continue
                try:
                    members.extend(_zip_source_members(user_id, f"sites/{rest}/{path}"))
                except FileNotFoundError:
                    continue
            if not members:
                raise FileNotFoundError(rel)
            return members
        try:
            payload = webapps_service.read_code_site_file(user_id, f"sites/{rest}")
        except webapps_service.WebAppError as error:
            message = str(error).lower()
            if "not found" in message or "no web app" in message or "invalid" in message:
                raise FileNotFoundError(rel) from error
            raise ValueError(str(error)) from error
        content = (payload.get("file") or {}).get("content")
        if not isinstance(content, str):
            raise FileNotFoundError(rel)
        data = content.encode("utf-8")
        if len(data) > ZIP_MAX_FILE_BYTES:
            raise ValueError(f"{rel} is larger than the zip per-file limit")
        return [(f"sites/{rest}", data)]
    # Private coding workspace (default).
    safe = _safe_code_relative(rel)
    _, path = _code_candidate(user_id, safe)
    if path.is_symlink() or not path.is_file():
        raise FileNotFoundError(rel)
    size = path.stat().st_size
    if size > ZIP_MAX_FILE_BYTES:
        raise ValueError(f"{rel} is larger than the zip per-file limit")
    return [(safe, path.read_bytes())]


def create_user_zip(user_id, name="archive", files=None, entries=None):
    """Packs selected files into workspace/zips/<name>.zip for chat download."""
    stem = _safe_zip_stem(name)
    file_list = [str(item).strip() for item in (files or []) if str(item or "").strip()][:ZIP_MAX_FILES]
    entry_list = list(entries or [])[:ZIP_MAX_FILES]
    if not file_list and not entry_list:
        raise ValueError("provide at least one file path or inline entry")
    if len(file_list) + len(entry_list) > ZIP_MAX_FILES:
        raise ValueError(f"too many files — the zip limit is {ZIP_MAX_FILES}")

    members = []  # (arcname, bytes)
    seen = set()
    total = 0
    missing = []
    for rel in file_list:
        try:
            packed = _zip_source_members(user_id, rel)
        except FileNotFoundError:
            missing.append(rel)
            continue
        except webapps_service.WebAppError as error:
            message = str(error).lower()
            if "not found" in message or "no web app" in message:
                missing.append(rel)
                continue
            raise ValueError(str(error)) from error
        for arcname, data in packed:
            if arcname in seen:
                continue
            seen.add(arcname)
            total += len(data)
            if total > ZIP_MAX_TOTAL_BYTES:
                raise ValueError("the zip would exceed the 40 MB size limit")
            members.append((arcname, data))

    for raw in entry_list:
        if not isinstance(raw, dict):
            raise ValueError("each entry needs a name and content")
        arcname = _safe_zip_entry_name(raw.get("name") or raw.get("path"))
        content = raw.get("content")
        if not isinstance(content, str):
            raise ValueError(f"entry {arcname} content must be text")
        data = content.encode("utf-8")
        if len(data) > ZIP_MAX_FILE_BYTES:
            raise ValueError(f"{arcname} is larger than the zip per-file limit")
        if arcname in seen:
            continue
        seen.add(arcname)
        total += len(data)
        if total > ZIP_MAX_TOTAL_BYTES:
            raise ValueError("the zip would exceed the 40 MB size limit")
        members.append((arcname, data))

    if not members:
        raise ValueError("none of the requested files could be packed" + (f" (missing: {', '.join(missing[:5])})" if missing else ""))

    directory = _zips_dir(user_id)
    target = (directory / f"{stem}.zip").resolve()
    try:
        target.relative_to(directory)
    except ValueError:
        raise ValueError("invalid zip path")
    if target.is_symlink():
        target.unlink()
    fd, temporary = tempfile.mkstemp(dir=str(directory), prefix=".aland-zip-", suffix=".tmp")
    os.close(fd)
    try:
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for arcname, data in members:
                info = zipfile.ZipInfo(arcname)
                info.compress_type = zipfile.ZIP_DEFLATED
                archive.writestr(info, data)
        os.replace(temporary, target)
        try:
            os.chmod(target, 0o600)
        except OSError:
            pass
    except BaseException:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        raise

    share = f"/api/media/zips/{target.name}"
    return {
        "ok": True,
        "name": target.name,
        "size": target.stat().st_size,
        "files": len(members),
        "entries": [arcname for arcname, _data in members],
        "missing": missing,
        "shareUrl": share,
        "downloadUrl": share,
        "path": str(target),
    }


def read_user_zip(user_id, name):
    """Resolves a packaged zip for /api/media/zips/… download."""
    if not name or name != os.path.basename(name) or ".." in name or "/" in name or "\\" in name:
        raise ValueError("invalid zip name")
    if not name.lower().endswith(".zip"):
        raise ValueError("invalid zip name")
    directory = _zips_dir(user_id)
    candidate = (directory / name).resolve()
    try:
        candidate.relative_to(directory)
    except ValueError:
        raise ValueError("invalid zip name")
    if candidate.is_symlink() or not candidate.is_file():
        raise FileNotFoundError(name)
    return candidate.read_bytes(), "application/zip", name


# ---- Talents: progressive-disclosure skill books -------------------------
# Layer 1 is a compact slug/name/category index appended to the stable prompt
# context (byte-stable until the talent set changes, so prefix caches hold).
# Layer 2 is the full SKILL.md body, fetched on demand with read_talent.
# Built-in books live read-only in talents/; purchased and custom books live
# in data/users/<user_id>/talents/<slug>/ with strict path validation.
TALENTS_DIR_NAME = "talents"
TALENT_USER_DIR_NAME = "talents"
TALENT_SKILL_FILE = "SKILL.md"
TALENTS_ROOT = Path(__file__).resolve().parent / TALENTS_DIR_NAME
TALENT_MAX_BOOK_CHARS = 30000
TALENT_MAX_DESC_CHARS = 300
TALENT_MAX_NAME_CHARS = 80
TALENT_MAX_CATEGORY_CHARS = 40
TALENT_MAX_BODY_CHARS = 24000
# Learning a talent (first unlock/acquire) is paced so the catalog cannot be
# vacuumed in one sitting. Re-reads of already-learned books are always fine.
TALENT_LEARN_COOLDOWN_SEC = 20 * 60
_TALENT_INDEX_CACHE = {}
_TALENT_MAX_CACHED = 64


class TalentError(ValueError):
    """Raised for invalid talent slugs, missing books, or bad purchases."""


def validate_talent_slug(slug):
    """Returns a normalized talent slug or raises TalentError."""
    value = str(slug or "").strip().lower()
    if not TALENT_SLUG_RE.match(value) or value in (".", ".."):
        raise TalentError("invalid talent slug")
    return value


def _skill_frontmatter(text):
    """Parses the YAML-ish frontmatter of a SKILL.md book without dependencies.

    Only the flat scalar keys used by talent books are supported (strings and
    non-negative numbers). Anything else falls back to a string value so a
    malformed book degrades gracefully instead of failing the whole index.
    """
    raw = str(text or "")
    if not raw.startswith("---"):
        return {}, raw.strip()
    end = raw.find("\n---", 3)
    if end < 0:
        return {}, raw.strip()
    block = raw[3:end].strip("\n")
    body = raw[end + 4:].strip()
    meta = {}
    for line in block.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, sep, value = line.partition(":")
        if not sep:
            continue
        key = key.strip()
        value = value.strip().strip("\"'")
        if not key:
            continue
        if re.fullmatch(r"-?\d+(?:\.\d+)?", value):
            meta[key] = float(value) if "." in value else int(value)
        else:
            meta[key] = value
    return meta, body


def _normalize_talent(meta, body, source, origin):
    slug = validate_talent_slug(meta.get("slug") or Path(source).name)
    name = str(meta.get("name") or slug).strip()[:TALENT_MAX_NAME_CHARS] or slug
    description = re.sub(r"\s+", " ", str(meta.get("description") or "")).strip()[:TALENT_MAX_DESC_CHARS]
    category = str(meta.get("category") or "General").strip()[:TALENT_MAX_CATEGORY_CHARS] or "General"
    try:
        cost = max(0, int(float(meta.get("cost_al") or 0)))
    except (TypeError, ValueError):
        cost = 0
    body_text = str(body or "").strip()[:TALENT_MAX_BODY_CHARS]
    return {
        "slug": slug,
        "name": name,
        "description": description,
        "category": category,
        "costAl": cost,
        "origin": origin,
        "body": body_text,
    }


def user_talent_dir(user_id):
    """Private per-user talent root; refuses unsafe user ids."""
    return user_dir(user_id) / TALENT_USER_DIR_NAME


def _talent_file_path(user_id, slug, origin):
    """Resolves one talent's SKILL.md, rejecting traversal and symlinks out."""
    value = validate_talent_slug(slug)
    builtin_root = TALENTS_ROOT.resolve()
    try:
        user_root = user_talent_dir(user_id).resolve()
    except ValueError as exc:
        raise TalentError(str(exc)) from exc
    root = builtin_root if origin == "builtin" else user_root
    candidate = (root / value / TALENT_SKILL_FILE).resolve()
    if root not in candidate.parents:
        raise TalentError("talent path escapes its root")
    if not candidate.is_file():
        raise TalentError("talent not found: %s" % value)
    return candidate


def _read_skill_file(path, origin):
    try:
        if path.stat().st_size > TALENT_MAX_BOOK_CHARS:
            raise TalentError("talent book is too large")
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise TalentError("could not read talent book") from exc
    meta, body = _skill_frontmatter(text)
    return _normalize_talent(meta, body, path.parent.name, origin)


def list_builtin_talents():
    """Read-only built-in talent books from the repo talents/ folder."""
    root = TALENTS_ROOT
    if not root.is_dir():
        return []
    books = []
    for entry in sorted(root.iterdir(), key=lambda item: item.name):
        if not entry.is_dir() or entry.name.startswith("."):
            continue
        skill = entry / TALENT_SKILL_FILE
        if not skill.is_file():
            continue
        try:
            books.append(_read_skill_file(skill, "builtin"))
        except TalentError:
            continue
    return books


def list_user_talent_rows(user_id):
    """Unlocked/purchased talent rows for one user (slugs only)."""
    conn = _auth_connection()
    try:
        rows = conn.execute(
            "SELECT slug, unlocked_at FROM user_talents WHERE user_id = ? ORDER BY unlocked_at, slug",
            (user_id,),
        ).fetchall()
    finally:
        conn.close()
    return [dict(row) for row in rows]


def _user_skill_files(user_id):
    """SKILL.md files that physically exist in the user's talent root."""
    try:
        root = user_talent_dir(user_id)
    except ValueError as exc:
        raise TalentError(str(exc)) from exc
    if not root.is_dir():
        return []
    files = []
    for entry in sorted(root.iterdir(), key=lambda item: item.name):
        if not entry.is_dir() or entry.name.startswith("."):
            continue
        skill = entry / TALENT_SKILL_FILE
        if skill.is_file():
            files.append((entry.name, skill))
    return files


def _user_talent_slugs(user_id):
    """Slugs visible to the user: purchased rows plus on-disk custom books."""
    slugs = {row["slug"] for row in list_user_talent_rows(user_id)}
    slugs.update(name for name, _path in _user_skill_files(user_id))
    return slugs


def list_user_talents(user_id):
    """Custom and purchased talent books for one user."""
    books = []
    for name, path in _user_skill_files(user_id):
        try:
            books.append(_read_skill_file(path, "user"))
        except TalentError:
            continue
    return books


def list_talents(user_id):
    """Every talent visible to one user.

    User-owned copies (purchased or custom) take precedence over built-ins
    with the same slug, so a purchased book is identity "user" even while the
    catalog still ships a built-in of the same name.
    """
    books = {book["slug"]: book for book in list_builtin_talents()}
    for book in list_user_talents(user_id):
        books[book["slug"]] = book
    return list(books.values())


def talent_book(user_id, slug):
    """Layer 2: full SKILL.md for a slug the user can see."""
    value = validate_talent_slug(slug)
    for book in list_talents(user_id):
        if book["slug"] == value:
            return book
    raise TalentError("talent not found: %s" % value)


def talent_index(user_id):
    """Layer 1: the compact catalog index shown in the prompt and tools."""
    books = list_talents(user_id)
    owned = _user_talent_slugs(user_id)
    return {
        "talents": [
            {
                "slug": book["slug"],
                "name": book["name"],
                "category": book["category"],
                "costAl": book["costAl"],
                "origin": book["origin"],
                "description": book["description"],
                "unlocked": book["slug"] in owned or book["origin"] == "user",
            }
            for book in books
        ],
        "count": len(books),
        "cooldownRemainingSec": talent_learn_cooldown_remaining(user_id),
        "learnCooldownSec": TALENT_LEARN_COOLDOWN_SEC,
    }


def talent_catalog_index(user_id):
    """Signature-cached Layer-1 index text for the stable prompt context."""
    books = list_talents(user_id)
    signature = tuple(
        (book["slug"], book["name"], book["category"], book["costAl"], book["origin"], book["description"])
        for book in books
    )
    cached = _TALENT_INDEX_CACHE.get(user_id)
    if cached and cached[0] == signature:
        return cached[1]
    lines = []
    for book in books:
        label = "%s (%s" % (book["slug"], book["category"])
        if book["costAl"]:
            label += ", %d AL" % book["costAl"]
        label += ")"
        line = "- %s: %s" % (label, book["description"] or book["name"])
        if len(line) > 240:
            line = line[:237] + "..."
        lines.append(line)
    text = ""
    if lines:
        text = ("TALENT BOOKS (stable index; read a book's full playbook with read_talent {\"slug\": \"...\"}):\n"
                + "\n".join(lines))
    _TALENT_INDEX_CACHE[user_id] = (signature, text)
    if len(_TALENT_INDEX_CACHE) > _TALENT_MAX_CACHED:
        _TALENT_INDEX_CACHE.pop(next(iter(_TALENT_INDEX_CACHE)), None)
    return text


def _talent_profile_balance(conn, user_id):
    row = conn.execute(
        "SELECT acash_balance FROM agent_profiles WHERE user_id = ?", (user_id,),
    ).fetchone()
    return round(float(row["acash_balance"] or 0), 3) if row else 0.0


def _profile_acash(user_id):
    conn = _auth_connection()
    try:
        return _talent_profile_balance(conn, user_id)
    finally:
        conn.close()


def _parse_talent_timestamp(value):
    """Parses an unlocked_at stamp; returns None when missing or unreadable."""
    text = str(value or "").strip()
    if not text:
        return None
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        return datetime.fromisoformat(text)
    except ValueError:
        return None


def talent_learn_cooldown_remaining(user_id):
    """Seconds until the user may learn another talent (0 when ready)."""
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT MAX(unlocked_at) AS last_at FROM user_talents WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    finally:
        conn.close()
    last = _parse_talent_timestamp(row["last_at"] if row else None)
    if not last:
        return 0
    if last.tzinfo is None:
        last = last.replace(tzinfo=timezone.utc)
    elapsed = (datetime.now(timezone.utc) - last).total_seconds()
    remaining = TALENT_LEARN_COOLDOWN_SEC - elapsed
    return int(remaining) if remaining > 0 else 0


def _raise_if_learn_cooldown(user_id):
    remaining = talent_learn_cooldown_remaining(user_id)
    if remaining <= 0:
        return
    minutes = max(1, (remaining + 59) // 60)
    raise TalentError(
        "talent learning cooldown: wait %d minute(s) before learning another talent" % minutes
    )


def unlock_talent(user_id, slug):
    """Learns/purchases a talent book: free books cost 0 AL, paid books debit
    the aCash balance atomically and refuse to go below zero.

    A book is "learned" the moment a user_talents row exists, which also
    gives it an on-disk copy under the user's talent root (and marks it as a
    user book, so it can later be uninstalled or reset). Learning is paced:
    one new talent per TALENT_LEARN_COOLDOWN_SEC. Already-learned books are
    a no-op and never hit the cooldown.
    """
    value = validate_talent_slug(slug)
    book = talent_book(user_id, value)  # raises when unknown
    cost = int(book["costAl"] or 0)
    now = _utc_now()
    conn = _auth_connection()
    try:
        with conn:
            existing = conn.execute(
                "SELECT slug FROM user_talents WHERE user_id = ? AND slug = ?",
                (user_id, value),
            ).fetchone()
            # Only a user_talents row means "learned". An on-disk copy without a
            # row is a for-sale/custom book still waiting to be acquired.
            if existing:
                return {"ok": True, "talent": book, "alreadyUnlocked": True,
                        "balance": _talent_profile_balance(conn, user_id),
                        "cooldownRemainingSec": 0}
            _raise_if_learn_cooldown(user_id)
            balance = _talent_profile_balance(conn, user_id)
            if cost > 0 and balance < cost - 0.0001:
                raise TalentError("not enough aCash for this talent book (%d AL)" % cost)
            if cost > 0:
                conn.execute(
                    "UPDATE agent_profiles SET acash_balance = ?, updated_at = ? WHERE user_id = ?",
                    (max(0.0, round(balance - cost, 3)), now, user_id),
                )
            conn.execute(
                "INSERT OR IGNORE INTO user_talents (user_id, slug, unlocked_at) VALUES (?, ?, ?)",
                (user_id, value, now),
            )
            balance_after = _talent_profile_balance(conn, user_id)
    finally:
        conn.close()
    _mirror_talent_copy(user_id, value, book)
    _TALENT_INDEX_CACHE.pop(user_id, None)
    if cost > 0:
        try:
            wallet_service.configure(DATA)
            wallet_service.record(
                user_id, "acash", "debit", cost, balance_after=balance_after,
                category="astore_purchase",
                title="Talent book: %s" % book["name"],
                subtitle="aStore talent unlock",
                reference_id=value, adjust=False,
            )
        except (ValueError, sqlite3.Error, OSError):
            pass  # ledger hiccups must not undo a completed unlock
    return {"ok": True, "talent": talent_book(user_id, value), "alreadyUnlocked": False,
            "balance": _profile_acash(user_id),
            "cooldownRemainingSec": TALENT_LEARN_COOLDOWN_SEC}


def _mirror_talent_copy(user_id, slug, book):
    """Writes the purchased book into the user's talent root (best effort).

    The copy makes the purchase durable across catalog changes and gives the
    book a user-origin identity for uninstall/reset. Failure never undoes a
    completed purchase.
    """
    try:
        root = user_talent_dir(user_id).resolve()
    except ValueError:
        return
    directory = root / slug
    try:
        directory.mkdir(parents=True, exist_ok=True)
        text = (
            "---\n"
            "slug: %s\n"
            "name: %s\n"
            "description: %s\n"
            "category: %s\n"
            "cost_al: %d\n"
            "---\n\n%s\n" % (
                slug, book["name"], book["description"], book["category"],
                int(book["costAl"] or 0), book["body"],
            )
        )
        path = directory / TALENT_SKILL_FILE
        path.write_text(text, encoding="utf-8")
        os.chmod(path, 0o600)
    except OSError:
        pass


def uninstall_talent(user_id, slug):
    """Removes a purchased/custom talent; built-ins cannot be removed."""
    value = validate_talent_slug(slug)
    books = {book["slug"]: book for book in list_talents(user_id)}
    book = books.get(value)
    if not book:
        raise TalentError("talent not found: %s" % value)
    owned = value in _user_talent_slugs(user_id)
    if not owned and book["origin"] == "builtin":
        raise TalentError("built-in talents cannot be uninstalled")
    conn = _auth_connection()
    try:
        with conn:
            conn.execute("DELETE FROM user_talents WHERE user_id = ? AND slug = ?", (user_id, value))
    finally:
        conn.close()
    shutil.rmtree(user_talent_dir(user_id) / value, ignore_errors=True)
    return {"ok": True, "slug": value}


def save_talent(user_id, slug, name, description, category, body):
    """Writes or updates a custom talent book under the user's talent root."""
    value = validate_talent_slug(slug)
    if value in {book["slug"] for book in list_builtin_talents()}:
        raise TalentError("built-in talents cannot be overwritten")
    if value in _user_talent_slugs(user_id):
        raise TalentError("talent already exists: %s" % value)
    clean_name = re.sub(r"\s+", " ", str(name or "").strip())[:TALENT_MAX_NAME_CHARS]
    clean_desc = re.sub(r"\s+", " ", str(description or "").strip())[:TALENT_MAX_DESC_CHARS]
    clean_category = re.sub(r"\s+", " ", str(category or "").strip())[:TALENT_MAX_CATEGORY_CHARS] or "General"
    clean_body = str(body or "").strip()
    if not clean_body:
        raise TalentError("talent playbook body is required")
    if len(clean_body) > TALENT_MAX_BODY_CHARS:
        raise TalentError("talent playbook is too long")
    if not clean_name:
        clean_name = value
    try:
        root = user_talent_dir(user_id).resolve()
    except ValueError as exc:
        raise TalentError(str(exc)) from exc
    directory = root / value
    if not str(directory).startswith(str(root)):
        raise TalentError("talent path escapes its root")
    directory.mkdir(parents=True, exist_ok=True)
    text = (
        "---\n"
        "slug: %s\n"
        "name: %s\n"
        "description: %s\n"
        "category: %s\n"
        "cost_al: 0\n"
        "---\n\n%s\n" % (value, clean_name, clean_desc, clean_category, clean_body)
    )
    path = directory / TALENT_SKILL_FILE
    try:
        path.write_text(text, encoding="utf-8")
        os.chmod(path, 0o600)
    except OSError as exc:
        raise TalentError("could not save talent book") from exc
    # Register the book (free, user origin) so it is visible immediately and
    # counts as a custom talent for reset/uninstall.
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                "INSERT OR IGNORE INTO user_talents (user_id, slug, unlocked_at) VALUES (?, ?, ?)",
                (user_id, value, _utc_now()),
            )
    finally:
        conn.close()
    return talent_book(user_id, value)


def reset_user_talents(user_id):
    """Zero state: no purchased or custom talents, built-ins stay available."""
    _TALENT_INDEX_CACHE.pop(user_id, None)
    conn = _auth_connection()
    try:
        with conn:
            conn.execute("DELETE FROM user_talents WHERE user_id = ?", (user_id,))
    finally:
        conn.close()
    shutil.rmtree(user_talent_dir(user_id), ignore_errors=True)
    return {"ok": True}


def ensure_user_chat_files(user_id):
    """Creates the empty per-user chat files and their chat_records rows."""
    directory = user_dir(user_id)
    directory.mkdir(parents=True, exist_ok=True)
    now = _utc_now()
    conn = _auth_connection()
    try:
        with conn:
            for channel in CHAT_CHANNELS:
                path = user_chat_file(user_id, channel)
                if not path.exists():
                    path.write_text("", encoding="utf-8")
                    try:
                        os.chmod(path, 0o600)
                    except OSError:
                        pass
                conn.execute(
                    """INSERT INTO chat_records (id, user_id, channel, file_path, message_count, last_message_at, updated_at)
                       VALUES (?, ?, ?, ?, 0, NULL, ?)
                       ON CONFLICT(user_id, channel) DO UPDATE SET
                           file_path = excluded.file_path,
                           updated_at = excluded.updated_at""",
                    (str(uuid.uuid4()), user_id, channel, str(path), now),
                )
    finally:
        conn.close()


# ---- Per-user state, room and provider files -----------------------------

def read_user_state(user_id):
    state = read_json(user_state_file(user_id))
    if isinstance(state, dict):
        return state
    room = read_json(user_room_file(user_id))
    if isinstance(room, dict):
        profile = get_profile(user_id) or {}
        profile_svg = str(profile.get("profile_svg") or "")
        return {
            "userId": user_id,
            "threadId": "default",
            "agent": {
                "name": profile.get("agent_name") or "ALander",
                "level": int(profile.get("level") or 0),
                "xp": int(profile.get("xp") or 0),
                "cashBalance": profile.get("acash_balance") or 0,
                "walletBalance": profile.get("token_balance") or 0,
                "status": profile.get("heartbeat_state") or "DEEP_SLEEP",
                "profileSvg": profile_svg,
                "profileSvgDataUri": "data:image/svg+xml;utf8," + quote(profile_svg, safe="") if profile_svg else "",
            },
            "room": room,
            "messages": [],
        }
    return None


def _profile_number(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0
    if number != number or number in (float("inf"), float("-inf")):
        return 0
    return max(0, round(number, 3))


def sync_agent_profile(user_id, state):
    """Copies the structured parts of a saved state into agent_profiles."""
    if not isinstance(state, dict):
        return
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    billing = state.get("billing") if isinstance(state.get("billing"), dict) else {}
    room = state.get("room") if isinstance(state.get("room"), dict) else _load_starter_room()
    now = _utc_now()
    name = str(agent.get("name") or "ALander")[:60]
    level = int(_profile_number(agent.get("level")))
    xp = int(_profile_number(agent.get("xp")))
    cash = _profile_number(agent.get("cashBalance"))
    tokens = _profile_number(agent.get("walletBalance"))
    provider_tokens = int(_profile_number(billing.get("totalTokens")))
    status = str(agent.get("status") or "DEEP_SLEEP").upper()
    if status not in ("AWAKE", "ASLEEP", "DEEP_SLEEP"):
        status = "DEEP_SLEEP"
    profile_svg = str(agent.get("profileSvg") or "")[:200000]
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """UPDATE agent_profiles SET
                       agent_name = ?, level = ?, xp = ?, acash_balance = ?, token_balance = ?,
                       provider_tokens_used = ?, heartbeat_state = ?, room_state_json = ?,
                       profile_svg = ?, updated_at = ?
                   WHERE user_id = ?""",
                (name, level, xp, cash, tokens, provider_tokens, status,
                 json.dumps(room, separators=(",", ":")), profile_svg, now, user_id),
            )
    finally:
        conn.close()


def update_profile_room(user_id, room):
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                "UPDATE agent_profiles SET room_state_json = ?, updated_at = ? WHERE user_id = ?",
                (json.dumps(room, separators=(",", ":")), _utc_now(), user_id),
            )
    finally:
        conn.close()


def sync_user_records(user_id, state):
    """Stores inventory and memories from the state in their relational tables."""
    if not isinstance(state, dict):
        return
    workspace = state.get("phoneWorkspace") if isinstance(state.get("phoneWorkspace"), dict) else {}
    purchases = workspace.get("akeaPurchases") if isinstance(workspace.get("akeaPurchases"), list) else []
    memories = state.get("memories") if isinstance(state.get("memories"), list) else []
    conn = _auth_connection()
    try:
        with conn:
            conn.execute("DELETE FROM inventory_items WHERE user_id = ?", (user_id,))
            for entry in purchases[-200:]:
                if not isinstance(entry, dict) or not entry.get("itemId"):
                    continue
                conn.execute(
                    """INSERT INTO inventory_items (id, user_id, item_id, name, category, purchased_at)
                       VALUES (?, ?, ?, ?, ?, ?)""",
                    (str(uuid.uuid4()), user_id, str(entry["itemId"])[:120],
                     str(entry.get("name") or entry["itemId"])[:120], "akea",
                     str(entry.get("at") or _utc_now())[:80]),
                )
            conn.execute("DELETE FROM memories WHERE user_id = ?", (user_id,))
            for entry in memories[-500:]:
                if not isinstance(entry, dict) or not entry.get("content"):
                    continue
                conn.execute(
                    """INSERT INTO memories (id, user_id, topic, content, importance, tags_json, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    (str(uuid.uuid4()), user_id, str(entry.get("topic") or "memory")[:200],
                     str(entry["content"])[:8000], int(_profile_number(entry.get("importance"))),
                     json.dumps(entry.get("tags") or [], separators=(",", ":")),
                     str(entry.get("createdAt") or _utc_now())[:80]),
                )
    finally:
        conn.close()


def mirror_user_auxiliary_files(user_id, state):
    """Mirrors journal, memory and phone data into their user-scoped JSONL files."""
    if not isinstance(state, dict):
        return
    try:
        journal = state.get("aLog") if isinstance(state.get("aLog"), list) else []
        journal_messages = []
        for index, entry in enumerate(journal[-500:]):
            if not isinstance(entry, dict) or not entry.get("summary"):
                continue
            at = str(entry.get("at") or _utc_now())
            journal_messages.append({
                "id": "journal-%s-%d" % ((entry.get("id") or at), index),
                "role": "system", "text": str(entry["summary"])[:CHAT_TEXT_MAX],
                "createdAt": at, "status": "SENT", "threadId": "journal",
            })
        if journal_messages:
            save_user_chat_messages(user_id, "ALOG_JOURNAL", "journal", journal_messages)

        memories = state.get("memories") if isinstance(state.get("memories"), list) else []
        memory_messages = []
        for index, entry in enumerate(memories[-500:]):
            if not isinstance(entry, dict) or not entry.get("content"):
                continue
            at = str(entry.get("createdAt") or _utc_now())
            memory_messages.append({
                "id": "memory-%s-%d" % ((entry.get("id") or at), index),
                "role": "system", "text": str(entry["content"])[:CHAT_TEXT_MAX],
                "createdAt": at, "status": "SENT", "threadId": "memories",
            })
        if memory_messages:
            save_user_chat_messages(user_id, "MEMORIES", "memories", memory_messages)

        workspace = state.get("phoneWorkspace") if isinstance(state.get("phoneWorkspace"), dict) else {}
        threads = workspace.get("messagesThreads") if isinstance(workspace.get("messagesThreads"), list) else []
        phone_messages = []
        for thread in threads[-50:]:
            if not isinstance(thread, dict) or not isinstance(thread.get("messages"), list):
                continue
            thread_id = str(thread.get("id") or "phone-thread")[:80]
            for index, message in enumerate(thread["messages"][-200:]):
                if not isinstance(message, dict) or not message.get("text"):
                    continue
                at = str(message.get("timestamp") or _utc_now())
                phone_messages.append({
                    "id": str(message.get("id") or "phone-%s-%d" % (thread_id, index))[:120],
                    "role": "agent" if message.get("sender") == "AGENT" else "user",
                    "text": str(message["text"])[:CHAT_TEXT_MAX],
                    "createdAt": at, "status": "SENT", "threadId": thread_id,
                })
        if phone_messages:
            save_user_chat_messages(user_id, "PHONE_MESSAGES", None, phone_messages)
    except (ValueError, sqlite3.Error, OSError):
        traceback.print_exc()


def sanitize_album_photos(user_id, workspace):
    """Keeps only album photo entries this user can actually render.

    File-backed photos must exist under this account's workspace/images —
    a reference to another user's filename (or a deleted file) is dropped so
    one account can never show another's gallery. Inline data-URL photos stay
    with their owner because they live inside that user's own state payload.
    """
    if not isinstance(workspace, dict):
        return workspace
    photos = workspace.get("albumPhotos")
    if not isinstance(photos, list):
        workspace["albumPhotos"] = []
        return workspace
    try:
        # Prefer the web-tools images dir; fall back to workspace/images so a
        # sanitize before web tools are configured cannot wipe the album.
        try:
            web_tools_service.configure(DATA)
            directory = web_tools_service._images_dir(user_id)
        except (OSError, ValueError):
            directory = user_dir(user_id) / "workspace" / "images"
            directory.mkdir(parents=True, exist_ok=True)
    except (OSError, ValueError):
        workspace["albumPhotos"] = []
        return workspace
    cleaned = []
    for entry in photos:
        if not isinstance(entry, dict):
            continue
        file = str(entry.get("file") or "").strip()
        if file:
            if not re.fullmatch(r"[A-Za-z0-9._-]{1,120}", file):
                continue
            if not (directory / file).is_file():
                continue
            photo = dict(entry)
            photo["file"] = file
            photo["src"] = f"/api/images/{file}"
            photo.pop("dataUrl", None)
            photo.pop("localPath", None)
            cleaned.append(photo)
            continue
        data_url = entry.get("dataUrl")
        if isinstance(data_url, str) and data_url.startswith("data:image/"):
            photo = dict(entry)
            photo.pop("file", None)
            photo.pop("src", None)
            photo.pop("localPath", None)
            cleaned.append(photo)
    workspace["albumPhotos"] = cleaned
    wallpaper = workspace.get("wallpaper")
    if isinstance(wallpaper, dict) and wallpaper.get("kind") == "image":
        photo_id = wallpaper.get("photoId")
        if not any(photo.get("id") == photo_id for photo in cleaned):
            workspace["wallpaper"] = {
                "kind": "preset",
                "preset": wallpaper.get("preset") or "sand",
                "at": wallpaper.get("at"),
            }
    return workspace


def write_user_state(user_id, state):
    """Persists one user's state and mirrors its messages into their chat file.

    ``savedAt`` is always advanced here so server-owned writes (companion
    heartbeat, resident beats, tool loops) win the client's remote-vs-local
    merge in sync.js. Without this, a beat that ran while no tab was open left
    the old timestamp in place and the browser either ignored the new ticks or
    overwrote them with a stale localStorage snapshot.
    """
    if isinstance(state, dict):
        workspace = state.get("phoneWorkspace")
        if isinstance(workspace, dict):
            sanitize_album_photos(user_id, workspace)
        # Never let a stale client push erase monotonic heartbeat progress
        # (tick counters and last-tick stamps) that the server wrote while the
        # tab was closed.
        try:
            existing = read_json(user_state_file(user_id))
        except Exception:
            existing = None
        if isinstance(existing, dict):
            old_hb = existing.get("heartbeat") if isinstance(existing.get("heartbeat"), dict) else {}
            new_hb = state.get("heartbeat") if isinstance(state.get("heartbeat"), dict) else {}
            if old_hb and isinstance(new_hb, dict):
                for key in ("tickCount", "skippedTicks"):
                    try:
                        old_val = int(old_hb.get(key) or 0)
                        new_val = int(new_hb.get(key) or 0)
                    except (TypeError, ValueError):
                        continue
                    if old_val > new_val:
                        new_hb[key] = old_val
                for key in ("lastTickAt", "lastTickState", "nextTickAt"):
                    old_val = old_hb.get(key)
                    new_val = new_hb.get(key)
                    if old_val and not new_val:
                        new_hb[key] = old_val
                    elif key == "lastTickAt" and old_val and new_val and str(old_val) > str(new_val):
                        new_hb[key] = old_val
                if old_hb.get("lastTickAt") and not new_hb.get("lastTickAt"):
                    new_hb["lastTickAt"] = old_hb.get("lastTickAt")
        state["savedAt"] = int(time.time() * 1000)
    write_json(user_state_file(user_id), state)
    room = state.get("room") if isinstance(state, dict) else None
    if isinstance(room, dict):
        write_json(user_room_file(user_id), room)
    elif user_room_file(user_id).exists():
        user_room_file(user_id).unlink()
    sync_agent_profile(user_id, state)
    sync_user_records(user_id, state)
    mirror_user_state_chats(user_id, state)
    mirror_user_auxiliary_files(user_id, state)
    try:
        wallet_service.configure(DATA)
        wallet_service.backfill_user_wallet(user_id)
    except (ValueError, sqlite3.Error):
        traceback.print_exc()
    sync_agent_network(user_id)


def read_user_provider_config(user_id):
    profile = get_profile(user_id)
    if not profile or not isinstance(profile.get("endpoint"), dict):
        return None
    return profile["endpoint"]


def write_user_provider_config(user_id, cfg):
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                "UPDATE agent_profiles SET endpoint_config_json = ?, updated_at = ? WHERE user_id = ?",
                (json.dumps(cfg, separators=(",", ":")), _utc_now(), user_id),
            )
    finally:
        conn.close()


def clear_user_provider_config(user_id):
    """Disconnects the active provider but keeps its archived API keys."""
    saved_keys = provider_saved_api_keys(read_user_provider_config(user_id))
    payload = json.dumps({"apiKeys": saved_keys}, separators=(",", ":")) if saved_keys else None
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                "UPDATE agent_profiles SET endpoint_config_json = ?, updated_at = ? WHERE user_id = ?",
                (payload, _utc_now(), user_id),
            )
    finally:
        conn.close()


# ---- Agent email (per-user IMAP/SMTP mailbox) ----------------------------

def _email_config_row(user_id):
    conn = _auth_connection()
    try:
        return conn.execute("SELECT * FROM agent_email_configs WHERE user_id = ?", (user_id,)).fetchone()
    finally:
        conn.close()


def _normalize_email_password(value):
    """Trims a password and removes display spaces from 16-char app passwords."""
    text = str(value or "").strip()
    compact = "".join(text.split())
    if text != compact and len(compact) == 16 and compact.isalnum():
        return compact
    return text


def _email_auth_hint(error, address=""):
    """Turns provider authentication failures into an actionable instruction."""
    text = str(error or "")
    lowered = text.lower()
    if not any(marker in lowered for marker in (
        "authenticationfailed", "invalid credentials", "authentication failed",
        "application-specific password required", "login failed", "invalid login",
    )):
        return ""
    domain = str(address or "").split("@")[-1].strip().lower()
    if domain in ("yahoo.com", "ymail.com", "rocketmail.com"):
        return ("Yahoo rejected the login. Generate a 16-character app password in "
                "Yahoo Account Info → Account Security → Generate app password, then "
                "use that as the password. Yahoo normally rejects your main account password for IMAP/SMTP.")
    if domain in ("gmail.com", "googlemail.com"):
        return ("Gmail rejected the login. Use a Google app password (Google Account → Security → "
                "2-Step Verification → App passwords) and confirm IMAP is enabled in Gmail settings.")
    if domain in ("outlook.com", "hotmail.com", "live.com", "msn.com"):
        return ("Outlook rejected the login. Use an app password or OAuth, and confirm IMAP/SMTP "
                "access is enabled for the account.")
    return ("The mail provider rejected the username or password. Check both values, and use an "
            "app password if your provider requires one.")


def _email_error_message(label, error, address=""):
    hint = _email_auth_hint(error, address)
    return f"{label}: {error}" + (f" — {hint}" if hint else "")


def _email_username(row):
    """IMAP/SMTP login name. Legacy rows fall back to the email address."""
    try:
        value = row["username"]
    except (IndexError, KeyError):
        value = ""
    return str(value or row["email_address"] or "").strip()


def _row_field(row, key, default=""):
    if row is None:
        return default
    try:
        value = row[key]
    except (IndexError, KeyError):
        return default
    return default if value is None else value


def _email_config_is_configured(row):
    if not row:
        return False
    provider = str(_row_field(row, "provider", "imap")).strip().lower() or "imap"
    if provider == "agentmail":
        return bool(_row_field(row, "api_key", ""))
    return bool(row["email_address"] and _email_username(row)
                and row["imap_host"] and row["smtp_host"]
                and row["password_or_app_password"])


def get_agent_email_config(user_id):
    """Public config shape. Secrets are never serialized to the browser."""
    row = _email_config_row(user_id)
    if row is None:
        return {
            "configured": False,
            "enabled": False,
            "provider": "imap",
            "emailAddress": "",
            "username": "",
            "displayName": "",
            "imapHost": "",
            "imapPort": 993,
            "smtpHost": "",
            "smtpPort": 587,
            "inboxId": "",
            "hasPassword": False,
            "hasApiKey": False,
            "lastSyncedAt": None,
        }
    provider = str(_row_field(row, "provider", "imap")).strip().lower() or "imap"
    if provider not in EMAIL_PROVIDERS:
        provider = "imap"
    return {
        "configured": _email_config_is_configured(row),
        "enabled": bool(row["enabled"]),
        "provider": provider,
        "emailAddress": row["email_address"] or "",
        "username": _email_username(row),
        "displayName": row["display_name"] or "",
        "imapHost": row["imap_host"] or "",
        "imapPort": _safe_email_port(row["imap_port"], 993),
        "smtpHost": row["smtp_host"] or "",
        "smtpPort": _safe_email_port(row["smtp_port"], 587),
        "inboxId": str(_row_field(row, "inbox_id", "")) or "",
        "hasPassword": bool(row["password_or_app_password"]),
        "hasApiKey": bool(_row_field(row, "api_key", "")),
        "lastSyncedAt": row["last_synced_at"],
    }


def _clean_email_host(value, label):
    host = str(value or "").strip().lower()
    if "://" in host:
        host = host.split("://", 1)[1]
    host = host.strip("/")
    if not host or not EMAIL_HOST_RE.match(host):
        raise ValueError(f"{label} must be a hostname such as imap.gmail.com")
    return host


def _clean_email_port(value, fallback):
    try:
        port = int(value if value not in (None, "") else fallback)
    except (TypeError, ValueError):
        raise ValueError("ports must be numbers")
    if port < 1 or port > 65535:
        raise ValueError("ports must be between 1 and 65535")
    return port


def _safe_email_port(value, fallback):
    """GET /api/email/config must never 500 on a dirty stored port."""
    try:
        port = int(value if value not in (None, "") else fallback)
    except (TypeError, ValueError):
        return fallback
    if port < 1 or port > 65535:
        return fallback
    return port


def _normalize_email_provider(value, existing_provider=""):
    raw = str(value or "").strip().lower().replace(" ", "").replace("_", "-")
    if raw in ("", "none", "null"):
        raw = str(existing_provider or "imap").strip().lower()
    aliases = {
        "gmail": "google",
        "googlemail": "google",
        "yahoo-mail": "yahoo",
        "ymail": "yahoo",
        "hotmail": "outlook",
        "live": "outlook",
        "office365": "outlook",
        "microsoft": "outlook",
        "custom": "imap",
        "other": "imap",
        "smtp": "imap",
        "imap-smtp": "imap",
        "agent-mail": "agentmail",
        "agentmail-api": "agentmail",
        "agentmailto": "agentmail",
        "api": "agentmail",
    }
    raw = aliases.get(raw, raw)
    return raw if raw in EMAIL_PROVIDERS else "imap"


def save_agent_email_config(user_id, body):
    """Stores the agent's dedicated mailbox. Blank secrets keep the saved ones.

    AgentMail is API-only: it needs an email address and an API key. IMAP/SMTP
    hosts are never required (or even looked at) for that provider.
    """
    if not isinstance(body, dict):
        raise ValueError("email config must be an object")
    existing = _email_config_row(user_id)
    provider = _normalize_email_provider(
        body.get("provider") or body.get("email_provider") or body.get("emailProvider"),
        _row_field(existing, "provider", "imap"),
    )
    address = str(
        body.get("emailAddress") or body.get("email_address") or body.get("email")
        or body.get("agentmailEmail") or body.get("agentmail_email") or ""
    ).strip()
    username = str(body.get("username") or body.get("login") or "").strip()
    display_name = " ".join(str(body.get("displayName") or body.get("display_name") or "").split())[:80]
    supplied_password = _normalize_email_password(body.get("password") or body.get("password_or_app_password") or "")
    api_key = _normalize_agentmail_key(
        body.get("apiKey") or body.get("api_key") or body.get("apiToken") or ""
    )
    # Users sometimes paste the AgentMail key into the password field.
    if not api_key:
        maybe_key = supplied_password
        if maybe_key.startswith("am_") and len(maybe_key) >= 8:
            api_key = maybe_key
            supplied_password = ""
    inbox_id = str(body.get("inboxId") or body.get("inbox_id") or "").strip()
    now = _utc_now()
    agentmail_warning = ""

    # Force AgentMail whenever the payload is API-shaped. Never fall through to
    # IMAP host validation for this provider (it has no IMAP/SMTP at all).
    if provider != "agentmail":
        looks_like_agentmail = (
            api_key.startswith("am_")
            or address.lower().endswith("@agentmail.to")
            or "agentmail" in str(body.get("provider") or body.get("email_provider") or "").lower()
        )
        if looks_like_agentmail:
            provider = "agentmail"

    if provider == "agentmail":
        # Keep prior secrets/identity when the form only re-saves a couple fields.
        if not api_key:
            api_key = _normalize_agentmail_key(_row_field(existing, "api_key", ""))
        api_key = _normalize_agentmail_key(api_key)
        if not inbox_id:
            inbox_id = str(_row_field(existing, "inbox_id", "")).strip()
        if not address:
            address = str(_row_field(existing, "email_address", "")).strip()
        if not display_name:
            display_name = str(_row_field(existing, "display_name", "")).strip()
        if not api_key:
            raise ValueError("an AgentMail API key is required (starts with am_)")
        if len(api_key) > 200 or any(character in api_key for character in ("\r", "\n", "\0")):
            raise ValueError("the AgentMail API key looks invalid")
        if address and not EMAIL_RE.match(address):
            raise ValueError("enter a valid agent email address")
        agentmail_warning = ""
        try:
            inbox = agentmail_ensure_inbox(
                api_key, inbox_id, display_name or "ALander",
                client_key="aland-%s" % (user_id or "user"),
            )
        except ValueError as error:
            # A refused create/get (bad key, unverified account, etc.) must not
            # throw away the key the user just typed. Persist and explain.
            agentmail_warning = str(error)
            inbox = {"inbox_id": inbox_id, "email": address}
        except Exception as error:
            agentmail_warning = "AgentMail setup failed: %s" % error
            inbox = {"inbox_id": inbox_id, "email": address}
        inbox_id = str(inbox.get("inbox_id") or "").strip()
        if not inbox_id and not agentmail_warning:
            agentmail_warning = "AgentMail did not return an inbox id"
        inbox_address = str(inbox.get("email") or inbox.get("address") or "").strip()
        if inbox_address and EMAIL_RE.match(inbox_address):
            address = address or inbox_address
        username = address or "agentmail"
        password = ""
        # IMAP/SMTP are unused for AgentMail — store empty hosts, never validate them.
        imap_host = ""
        smtp_host = ""
        imap_port = 993
        smtp_port = 587
    else:
        if not address:
            address = str(_row_field(existing, "email_address", "")).strip()
        if not EMAIL_RE.match(address):
            raise ValueError("enter a valid agent email address")
        username = username or address
        if len(username) > 320 or any(character in username for character in ("\r", "\n", "\0")):
            raise ValueError("username must be a single line of 320 characters or fewer")
        password = supplied_password or (_row_field(existing, "password_or_app_password", "") if existing else "")
        if not password:
            raise ValueError("an account password or app password is required to connect IMAP/SMTP")
        preset = EMAIL_PROVIDER_PRESETS.get(provider, {})
        imap_host = _clean_email_host(
            body.get("imapHost") or body.get("imap_host") or preset.get("imapHost") or _row_field(existing, "imap_host"),
            "IMAP host",
        )
        smtp_host = _clean_email_host(
            body.get("smtpHost") or body.get("smtp_host") or preset.get("smtpHost") or _row_field(existing, "smtp_host"),
            "SMTP host",
        )
        imap_port = _clean_email_port(body.get("imapPort") or body.get("imap_port") or preset.get("imapPort"), 993)
        smtp_port = _clean_email_port(body.get("smtpPort") or body.get("smtp_port") or preset.get("smtpPort"), 587)
        api_key = ""
        inbox_id = ""

    enabled = body.get("enabled", True)
    enabled = 0 if enabled in (False, 0, "0", "false", "False", "off", "") else 1
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """INSERT INTO agent_email_configs (
                       user_id, email_address, username, display_name, provider, imap_host, imap_port,
                       smtp_host, smtp_port, password_or_app_password, api_key, inbox_id,
                       enabled, last_synced_at, updated_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(user_id) DO UPDATE SET
                       email_address = excluded.email_address,
                       username = excluded.username,
                       display_name = excluded.display_name,
                       provider = excluded.provider,
                       imap_host = excluded.imap_host,
                       imap_port = excluded.imap_port,
                       smtp_host = excluded.smtp_host,
                       smtp_port = excluded.smtp_port,
                       password_or_app_password = excluded.password_or_app_password,
                       api_key = excluded.api_key,
                       inbox_id = excluded.inbox_id,
                       enabled = excluded.enabled,
                       updated_at = excluded.updated_at""",
                (user_id, address or "", username, display_name, provider, imap_host, imap_port,
                 smtp_host, smtp_port, password, api_key, inbox_id, enabled,
                 _row_field(existing, "last_synced_at", None), now),
            )
    finally:
        conn.close()
    result = get_agent_email_config(user_id)
    if agentmail_warning:
        result["warning"] = agentmail_warning
    return result


def clear_agent_email_config(user_id):
    """Disconnects the mailbox and removes every cached message (strict zero state)."""
    conn = _auth_connection()
    try:
        with conn:
            conn.execute("DELETE FROM agent_email_configs WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM agent_emails WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM agent_email_sends WHERE user_id = ?", (user_id,))
    finally:
        conn.close()
    return {"ok": True, "configured": False}


def _decode_header_value(value):
    if not value:
        return ""
    try:
        fragments = decode_header(str(value))
    except (ValueError, LookupError):
        return " ".join(str(value).split())
    parts = []
    for fragment, charset in fragments:
        if isinstance(fragment, bytes):
            try:
                parts.append(fragment.decode(charset or "utf-8", errors="replace"))
            except LookupError:
                parts.append(fragment.decode("utf-8", errors="replace"))
        else:
            parts.append(str(fragment))
    return " ".join("".join(parts).split())


def _decode_part_payload(part):
    try:
        payload = part.get_payload(decode=True)
    except (ValueError, LookupError):
        payload = None
    if payload is None:
        raw = part.get_payload()
        return str(raw) if isinstance(raw, str) else ""
    charset = part.get_content_charset() or "utf-8"
    try:
        return payload.decode(charset, errors="replace")
    except LookupError:
        return payload.decode("utf-8", errors="replace")


class EmailTextParser(HTMLParser):
    """Turns a mail HTML body into readable text without keeping markup."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self._skip = 0
        self._block = False

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "noscript", "template", "head"):
            self._skip += 1
        elif tag in ("p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "blockquote"):
            self._block = True

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript", "template", "head") and self._skip:
            self._skip -= 1
        elif tag in ("p", "div", "li", "tr", "h1", "h2", "h3", "h4", "blockquote"):
            self._block = True

    def handle_data(self, data):
        if self._skip:
            return
        text = " ".join(data.split())
        if text:
            if self._block and self.parts:
                self.parts.append("\n")
            elif self.parts and not self.parts[-1].endswith("\n"):
                self.parts.append(" ")
            self.parts.append(text)
            self._block = False


def _html_email_text(markup):
    parser = EmailTextParser()
    try:
        parser.feed(markup or "")
        parser.close()
    except (ValueError, AssertionError):
        return " ".join(str(markup or "").split())
    return "\n".join(line.strip() for line in "".join(parser.parts).splitlines() if line.strip())


def _message_text_body(message):
    plain = []
    html = []
    if message.is_multipart():
        for part in message.walk():
            if part.is_multipart():
                continue
            disposition = str(part.get("Content-Disposition") or "").lower()
            if "attachment" in disposition:
                continue
            content_type = part.get_content_type()
            if content_type == "text/plain":
                plain.append(_decode_part_payload(part))
            elif content_type == "text/html":
                html.append(_decode_part_payload(part))
    else:
        content_type = message.get_content_type()
        text = _decode_part_payload(message)
        if content_type == "text/html":
            html.append(text)
        else:
            plain.append(text)
    if plain:
        return "\n\n".join(chunk.strip() for chunk in plain if chunk and chunk.strip())
    if html:
        return _html_email_text("\n".join(html))
    return ""


def _email_timestamp(message):
    raw = message.get("Date")
    if not raw:
        return _utc_now()
    try:
        parsed = parsedate_to_datetime(str(raw))
    except (TypeError, ValueError, IndexError):
        return _utc_now()
    if parsed is None:
        return _utc_now()
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _email_recipients(message):
    addresses = []
    for header in ("To", "Cc"):
        for name, address in getaddresses([str(message.get(header) or "")]):
            if not address:
                continue
            entry = name.strip() or address
            if entry not in addresses:
                addresses.append(entry)
    return addresses


def _parse_email_message(raw_bytes, folder, uid):
    message = email.message_from_bytes(raw_bytes)
    from_name, from_addr = parseaddr(_decode_header_value(message.get("From")))
    body = _message_text_body(message)[:EMAIL_BODY_LIMIT]
    snippet = " ".join(body.split())[:200]
    uid_text = uid.decode("ascii", errors="ignore") if isinstance(uid, bytes) else str(uid)
    return {
        "message_uid": uid_text or str(uuid.uuid4()),
        "rfc_message_id": str(message.get("Message-ID") or "").strip() or None,
        "folder": folder,
        "from_addr": (from_addr or "").strip()[:320],
        "from_name": (from_name or "").strip()[:200],
        "to_addrs_json": json.dumps(_email_recipients(message), separators=(",", ":")),
        "subject": _decode_header_value(message.get("Subject"))[:300] or "(no subject)",
        "snippet": snippet,
        "body_text": body,
        "timestamp": _email_timestamp(message),
        "in_reply_to": None,
    }


def _store_email_row(user_id, parsed, is_read=False, is_starred=False):
    now = _utc_now()
    row_id = str(uuid.uuid4())
    in_reply_to = str(parsed.get("in_reply_to") or "").strip()[:320] or None
    conn = _auth_connection()
    try:
        with conn:
            existing = None
            if parsed.get("rfc_message_id"):
                existing = conn.execute(
                    """SELECT id FROM agent_emails
                       WHERE user_id = ? AND folder = ? AND rfc_message_id = ?""",
                    (user_id, parsed["folder"], parsed["rfc_message_id"]),
                ).fetchone()
            if existing is not None:
                # A message we already answered stays read even when a later
                # IMAP/AgentMail sync reports it as unseen again.
                already_answered = bool(in_reply_to)
                if not already_answered:
                    hit = conn.execute(
                        "SELECT 1 FROM agent_email_sends WHERE user_id = ? AND in_reply_to = ? LIMIT 1",
                        (user_id, existing["id"]),
                    ).fetchone()
                    already_answered = hit is not None
                # Once a message is read (by reply or an explicit mark), later
                # IMAP syncs must not silently flip it back to unread.
                next_read = 1 if (is_read or already_answered or existing["is_read"]) else 0
                conn.execute(
                    """UPDATE agent_emails SET
                           from_addr = ?, from_name = ?, to_addrs_json = ?, subject = ?,
                           snippet = ?, body_text = ?, timestamp = ?, is_read = ?, is_starred = ?,
                           in_reply_to = ?
                       WHERE id = ?""",
                    (parsed["from_addr"], parsed["from_name"], parsed["to_addrs_json"], parsed["subject"],
                     parsed["snippet"], parsed["body_text"], parsed["timestamp"],
                     next_read, 1 if is_starred else 0, in_reply_to, existing["id"]),
                )
                return existing["id"]
            conn.execute(
                """INSERT INTO agent_emails (
                       id, user_id, message_uid, rfc_message_id, folder, from_addr, from_name,
                       to_addrs_json, subject, snippet, body_text, timestamp, is_read, is_starred,
                       in_reply_to, created_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(user_id, folder, message_uid) DO UPDATE SET
                       rfc_message_id = excluded.rfc_message_id,
                       from_addr = excluded.from_addr,
                       from_name = excluded.from_name,
                       to_addrs_json = excluded.to_addrs_json,
                       subject = excluded.subject,
                       snippet = excluded.snippet,
                       body_text = excluded.body_text,
                       timestamp = excluded.timestamp,
                       is_read = excluded.is_read,
                       is_starred = excluded.is_starred,
                       in_reply_to = excluded.in_reply_to""",
                (row_id, user_id, parsed["message_uid"], parsed["rfc_message_id"], parsed["folder"],
                 parsed["from_addr"], parsed["from_name"], parsed["to_addrs_json"], parsed["subject"],
                 parsed["snippet"], parsed["body_text"], parsed["timestamp"],
                 1 if is_read else 0, 1 if is_starred else 0, in_reply_to, now),
            )
    finally:
        conn.close()
    return row_id


def _email_row_to_dict(row, include_body=False):
    try:
        recipients = json.loads(row["to_addrs_json"] or "[]")
    except (TypeError, ValueError):
        recipients = []
    item = {
        "id": row["id"],
        "messageId": row["message_uid"],
        "folder": row["folder"],
        "folderLabel": EMAIL_FOLDER_LABELS.get(row["folder"], row["folder"]),
        "fromAddr": row["from_addr"] or "",
        "fromName": row["from_name"] or "",
        "to": [entry for entry in recipients if isinstance(entry, str)],
        "subject": row["subject"] or "(no subject)",
        "snippet": row["snippet"] or "",
        "timestamp": row["timestamp"],
        "isRead": bool(row["is_read"]),
        "isStarred": bool(row["is_starred"]),
        "inReplyTo": _row_field(row, "in_reply_to", "") or "",
    }
    if include_body:
        item["bodyText"] = row["body_text"] or ""
    return item


def _normalize_email_folder(value):
    key = " ".join(str(value or "inbox").strip().lower().replace("_", " ").split())
    return EMAIL_FOLDER_ALIASES.get(key, "inbox")


def list_agent_email_messages(user_id, folder="inbox", unread_only=False, limit=50, query=""):
    canonical = _normalize_email_folder(folder)
    try:
        limit = max(1, min(200, int(limit or 50)))
    except (TypeError, ValueError):
        limit = 50
    clauses = ["user_id = ?"]
    params = [user_id]
    if canonical == "starred":
        clauses.append("is_starred = 1")
    elif canonical != "all":
        clauses.append("folder = ?")
        params.append(canonical)
    if unread_only:
        clauses.append("is_read = 0")
        # Already-answered threads stay out of the unread feed even if a later
        # IMAP sync tries to flip them back to unread.
        clauses.append(
            "id NOT IN (SELECT in_reply_to FROM agent_email_sends "
            "WHERE user_id = ? AND in_reply_to IS NOT NULL)"
        )
        params.append(user_id)
    needle = " ".join(str(query or "").split())[:120]
    if needle:
        clauses.append("(from_name LIKE ? OR from_addr LIKE ? OR subject LIKE ? OR snippet LIKE ? OR body_text LIKE ?)")
        like = f"%{needle}%"
        params.extend([like, like, like, like, like])
    params.append(limit)
    conn = _auth_connection()
    try:
        rows = conn.execute(
            f"""SELECT * FROM agent_emails WHERE {' AND '.join(clauses)}
                ORDER BY COALESCE(timestamp, created_at) DESC, created_at DESC LIMIT ?""",
            tuple(params),
        ).fetchall()
    finally:
        conn.close()
    return [_email_row_to_dict(row) for row in rows]


def get_agent_email_message(user_id, message_id):
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT * FROM agent_emails WHERE user_id = ? AND id = ?", (user_id, str(message_id or ""))
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise ValueError("email not found")
    return _email_row_to_dict(row, include_body=True)


def _agentmail_key_from_row(row):
    key = _normalize_agentmail_key(_row_field(row, "api_key", ""))
    if key:
        return key
    # Legacy rows may have kept the key in the password column.
    return _normalize_agentmail_key(_row_field(row, "password_or_app_password", ""))


def _email_requires_config(user_id):
    row = _email_config_row(user_id)
    if not _email_config_is_configured(row):
        raise ValueError("no email account connected for ALander yet. Configure a mailbox in Me → aEmail.")
    if not row["enabled"]:
        raise ValueError("the agent email account is disabled")
    return row


def _normalize_email_address(value):
    """Lowercase just the addr-spec so cooldown matching is stable across forms."""
    raw = str(value or "").strip()
    if not raw:
        return ""
    _name, addr = parseaddr(raw)
    return (addr or raw).strip().lower()[:320]


def agent_email_send_guard(user_id, recipient, reply_to_message_id=None):
    """Raises ValueError when a send would duplicate a recent or existing reply.

    Two independent gates, both server-side so every heartbeat hits them:
    1. Never reply twice to the same inbox message.
    2. At most one email per recipient address every 30 minutes.
    """
    target = _normalize_email_address(recipient)
    if not target:
        raise ValueError("enter a valid recipient email address")
    reply_key = str(reply_to_message_id or "").strip()[:160] or None
    now = datetime.now(timezone.utc)
    conn = _auth_connection()
    try:
        if reply_key:
            existing = conn.execute(
                "SELECT sent_at FROM agent_email_sends WHERE user_id = ? AND in_reply_to = ? "
                "ORDER BY sent_at DESC LIMIT 1",
                (user_id, reply_key),
            ).fetchone()
            if existing is not None:
                raise ValueError(
                    "already replied to that email — move on and never reply to the same message again"
                )
        row = conn.execute(
            "SELECT sent_at FROM agent_email_sends WHERE user_id = ? AND recipient = ? "
            "ORDER BY sent_at DESC LIMIT 1",
            (user_id, target),
        ).fetchone()
        if row is not None:
            try:
                elapsed = (now - datetime.fromisoformat(row["sent_at"])).total_seconds()
            except (TypeError, ValueError):
                elapsed = float(EMAIL_SEND_COOLDOWN_SECONDS)
            if elapsed < EMAIL_SEND_COOLDOWN_SECONDS:
                remaining = int(EMAIL_SEND_COOLDOWN_SECONDS - elapsed)
                minutes = max(1, (remaining + 59) // 60)
                raise ValueError(
                    "already emailed %s recently — wait about %d minute%s before writing again "
                    "(one email per address every 30 minutes); move on to other work"
                    % (target, minutes, "" if minutes == 1 else "s")
                )
    finally:
        conn.close()


def record_agent_email_send(user_id, recipient, subject, in_reply_to=None):
    """Logs a successful agent send so the next heartbeat can be gated."""
    target = _normalize_email_address(recipient)
    reply_key = str(in_reply_to or "").strip()[:160] or None
    now_iso = datetime.now(timezone.utc).isoformat()
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """INSERT INTO agent_email_sends
                       (id, user_id, recipient, subject, in_reply_to, sent_at)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (str(uuid.uuid4()), user_id, target, str(subject or "")[:200], reply_key, now_iso),
            )
    finally:
        conn.close()
    return {"recipient": target, "sentAt": now_iso, "inReplyTo": reply_key}


def set_agent_email_read_state(user_id, message_id, is_read):
    """Marks one cached message read or unread and returns the updated row."""
    target_id = str(message_id or "").strip()[:160]
    if not target_id:
        raise ValueError("message_id is required")
    flag = 1 if is_read else 0
    conn = _auth_connection()
    try:
        with conn:
            cur = conn.execute(
                "UPDATE agent_emails SET is_read = ? WHERE user_id = ? AND id = ?",
                (flag, user_id, target_id),
            )
            if not cur.rowcount:
                raise ValueError("email not found")
            row = conn.execute(
                "SELECT * FROM agent_emails WHERE user_id = ? AND id = ?",
                (user_id, target_id),
            ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise ValueError("email not found")
    return _email_row_to_dict(row, include_body=False)


def mark_agent_email_read(user_id, message_id):
    return set_agent_email_read_state(user_id, message_id, True)


def mark_agent_email_unread(user_id, message_id):
    return set_agent_email_read_state(user_id, message_id, False)


def mark_agent_email_sender_handled(user_id, recipient):
    """After we write back to someone, their unread inbox mail is no longer pending.

    This stops the heartbeat from re-offering the same already-answered thread
    every tick just because the original never left the unread list.
    """
    target = _normalize_email_address(recipient)
    if not target:
        return 0
    conn = _auth_connection()
    try:
        with conn:
            cur = conn.execute(
                """UPDATE agent_emails SET is_read = 1
                   WHERE user_id = ? AND folder = 'inbox' AND is_read = 0
                     AND lower(from_addr) = ?""",
                (user_id, target),
            )
            return cur.rowcount or 0
    finally:
        conn.close()


def _newest_unread_inbox_id(user_id, recipient):
    """The inbox message a free-form send to this address is implicitly answering."""
    target = _normalize_email_address(recipient)
    if not target:
        return None
    conn = _auth_connection()
    try:
        row = conn.execute(
            """SELECT id FROM agent_emails
               WHERE user_id = ? AND folder = 'inbox' AND is_read = 0
                 AND lower(from_addr) = ?
               ORDER BY COALESCE(timestamp, created_at) DESC, created_at DESC LIMIT 1""",
            (user_id, target),
        ).fetchone()
        return row["id"] if row is not None else None
    finally:
        conn.close()


def _recipient_has_inbound(user_id, recipient):
    """True when this address has any cached inbox mail (read or unread)."""
    target = _normalize_email_address(recipient)
    if not target:
        return False
    conn = _auth_connection()
    try:
        row = conn.execute(
            """SELECT 1 FROM agent_emails
               WHERE user_id = ? AND folder = 'inbox' AND lower(from_addr) = ?
               LIMIT 1""",
            (user_id, target),
        ).fetchone()
        return row is not None
    finally:
        conn.close()


def _assert_only_reply_to_unread(user_id, recipient, reply_row, reply_key):
    """Hard rule: the agent may only answer unread inbox mail.

    - Explicit replies (reply_to_message_id) must point at an unread inbox row.
    - Free-form sends to someone with inbound mail are treated as replies to
      that thread, so they require at least one unread message from them.
    - First-contact mail (no inbound at all) is not a reply and is allowed.
    """
    if reply_key:
        if reply_row is None:
            raise ValueError("the email being replied to was not found")
        if str(_row_field(reply_row, "folder", "inbox")).lower() != "inbox":
            raise ValueError(
                "only unread inbox messages can be answered — this message is not an inbox reply target"
            )
        if reply_row["is_read"]:
            raise ValueError(
                "that email is already marked read — do not reply to mail that has been read or handled; "
                "only unread inbox messages can be answered"
            )
        return
    # No explicit reply id: if they have written us, this send is a thread reply.
    if _recipient_has_inbound(user_id, recipient) and not _newest_unread_inbox_id(user_id, recipient):
        raise ValueError(
            "that email is already marked read — do not reply to mail that has been read or handled; "
            "only unread inbox messages can be answered"
        )


# ---- AgentMail HTTP API ----------------------------------------------------
# Official surface (https://docs.agentmail.to):
#   auth:    Authorization: Bearer am_...
#   probe:   GET  /v0/auth/me          → scope + inbox_id when key is inbox-scoped
#   list:    GET  /v0/inboxes?limit=1  → cheapest permission check
#   create:  POST /v0/inboxes          → { client_id, display_name? }
#   send:    POST /v0/inboxes/{id}/messages/send
# We use http.client (not urllib) so the Authorization header is always sent
# exactly once and never dropped on redirect.

AGENTMAIL_TIMEOUT = 25


def _normalize_agentmail_key(api_key):
    """Turns a pasted AgentMail key into the exact bearer token.

    Users often paste ``AGENTMAIL_API_KEY=am_us_inbox_…``, wrap the value in
    quotes, or pick up a line-wrapped space in the middle of the key. The
    gateway treats any of those as a missing/invalid credential.
    """
    text = str(api_key or "").strip()
    # Drop shell-style prefixes and surrounding quotes.
    for prefix in (
        "AGENTMAIL_API_KEY=",
        "AGENTMAIL_API_KEY:",
        "AGENTMAIL_API_KEY",
        "export AGENTMAIL_API_KEY=",
        "API_KEY=",
        "API_KEY:",
        "Bearer ",
        "bearer ",
    ):
        if text.startswith(prefix):
            text = text[len(prefix):].strip()
    if (text.startswith('"') and text.endswith('"') and len(text) >= 2) or (
        text.startswith("'") and text.endswith("'") and len(text) >= 2
    ):
        text = text[1:-1].strip()
    # Real keys are one long token — drop any whitespace or quotes inside.
    text = "".join(text.split())
    text = text.replace('"', "").replace("'", "")
    return text


def _agentmail_bases_for_key(api_key):
    """Region is encoded in the key: am_us_… is US, am_eu_… is EU."""
    key = _normalize_agentmail_key(api_key)
    if key.startswith("am_eu_"):
        return [AGENTMAIL_API_BASE_EU]
    if key.startswith("am_us_"):
        return [AGENTMAIL_API_BASE]
    return [AGENTMAIL_API_BASE, AGENTMAIL_API_BASE_EU]


def _agentmail_parse_base(base):
    raw = (base or AGENTMAIL_API_BASE).rstrip("/")
    if not raw.startswith("https://"):
        raw = "https://" + raw
    host = raw.split("://", 1)[1].split("/", 1)[0]
    prefix = "/" + raw.split("://", 1)[1].split("/", 1)[1] if "/" in raw.split("://", 1)[1] else ""
    prefix = prefix.rstrip("/")
    return host, prefix or "/v0"


def _agentmail_request(method, path, api_key, payload=None, base=None):
    key = _normalize_agentmail_key(api_key)
    if not key:
        raise ValueError("an AgentMail API key is required")
    host, prefix = _agentmail_parse_base(base)
    if not path.startswith("/"):
        path = "/" + path
    url_path = prefix + path
    body = None
    headers = {
        "Authorization": "Bearer %s" % key,
        "X-API-Key": key,
        "Accept": "application/json",
        "User-Agent": "ALand/1.0 (+agent; https://aland.local)",
        "Connection": "close",
    }
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    # Debug: show exactly what we send (URL + bearer) so gateway 403s are inspectable.
    try:
        sys.stderr.write(
            "[agentmail] → %s https://%s%s\n"
            "[agentmail]   Authorization: Bearer %s\n"
            "[agentmail]   X-API-Key: %s\n"
            % (method.upper(), host, url_path, key, key)
        )
        if body is not None:
            sys.stderr.write("[agentmail]   body: %s\n" % body.decode("utf-8", errors="replace")[:500])
        sys.stderr.flush()
    except Exception:
        pass
    conn = http.client.HTTPSConnection(
        host, 443, timeout=AGENTMAIL_TIMEOUT, context=ssl.create_default_context(),
    )
    try:
        conn.request(method.upper(), url_path, body=body, headers=headers)
        response = conn.getresponse()
        status = int(response.status or 0)
        raw = response.read()
        location = response.getheader("Location") or ""
    except (OSError, http.client.HTTPException) as error:
        raise ValueError("could not reach AgentMail: %s" % error)
    finally:
        try:
            conn.close()
        except Exception:
            pass

    try:
        snippet = (raw or b"").decode("utf-8", errors="replace")[:400]
        sys.stderr.write("[agentmail] ← %s %s%s\n[agentmail]   %s\n" % (status, host, url_path, snippet))
        sys.stderr.flush()
    except Exception:
        pass

    # Follow a redirect while keeping the bearer token (http.client does not).
    if status in (301, 302, 303, 307, 308) and location:
        if location.startswith("http"):
            follow_host, follow_prefix = _agentmail_parse_base(location)
            # location is a full URL; strip the known API prefix for path math
            rest = location.split("://", 1)[1]
            follow_path = "/" + rest.split("/", 1)[1] if "/" in rest else "/"
        else:
            follow_host, follow_prefix = host, prefix
            follow_path = location
        conn2 = http.client.HTTPSConnection(
            follow_host, 443, timeout=AGENTMAIL_TIMEOUT, context=ssl.create_default_context(),
        )
        try:
            conn2.request(method.upper(), follow_path, body=body, headers=headers)
            response = conn2.getresponse()
            status = int(response.status or 0)
            raw = response.read()
        except (OSError, http.client.HTTPException) as error:
            raise ValueError("could not reach AgentMail: %s" % error)
        finally:
            try:
                conn2.close()
            except Exception:
                pass

    try:
        parsed = json.loads(raw.decode("utf-8", errors="replace") or "{}") if raw else {}
    except (ValueError, UnicodeError):
        parsed = {"raw": raw.decode("utf-8", errors="replace") if raw else ""}

    if status >= 400:
        message = str(parsed.get("message") or parsed.get("error") or parsed.get("detail") or "")
        err_code = str(parsed.get("code") or "").strip()
        fix = str(parsed.get("fix") or "").strip()
        detail = " ".join((message or ("HTTP %s" % status)).split())[:220]
        if fix:
            detail = "%s — %s" % (detail, " ".join(fix.split())[:180])
        if status in (401,) or err_code in ("missing_authorization", "api_key_expired"):
            raise ValueError(
                "AgentMail rejected the API key (%s %s). "
                "Copy the full am_… key from console.agentmail.to → API Keys." % (status, detail)
            )
        if status == 403:
            # Bare Forbidden = gateway never accepted the credential.
            if not err_code and detail.strip() in ("Forbidden", "forbidden"):
                raise ValueError(
                    "AgentMail gateway rejected the credential (403 Forbidden). "
                    "Paste ONLY the key value (starts with am_…), with no "
                    "AGENTMAIL_API_KEY= prefix, no quotes, and no spaces. "
                    "Copy the whole key from console.agentmail.to → API Keys. "
                    "Sent as: Authorization: Bearer %s…"
                    % (key[:24] + ("…" if len(key) > 24 else ""))
                )
            raise ValueError("AgentMail refused the request (403 %s): %s" % (err_code or "Forbidden", detail))
        if status == 404 or err_code == "not_found":
            raise ValueError("AgentMail inbox not found. Check the inbox id or leave it blank.")
        if status == 429:
            raise ValueError("AgentMail rate limit reached. Try again in a minute.")
        raise ValueError("AgentMail request failed (%s %s): %s" % (status, err_code or "?", detail))

    return parsed if isinstance(parsed, dict) else {"data": parsed}


def _agentmail_request_any_region(method, path, api_key, payload=None):
    """Calls the region this key belongs to (US for am_us_, EU for am_eu_)."""
    key = _normalize_agentmail_key(api_key)
    last_error = None
    for base in _agentmail_bases_for_key(key):
        try:
            return _agentmail_request(method, path, key, payload=payload, base=base)
        except ValueError as error:
            last_error = error
            # Only fall through to the other region for unknown am_ keys.
            if key.startswith("am_us_") or key.startswith("am_eu_"):
                break
    raise last_error if last_error else ValueError("AgentMail request failed")


def agentmail_whoami(api_key):
    """GET /v0/auth/me — validates the key and returns its scope."""
    return _agentmail_request_any_region("GET", "/auth/me", api_key)


def agentmail_ensure_inbox(api_key, inbox_id="", display_name="", client_key=""):
    """Resolve the AgentMail inbox to use, following the official flow.

    1. GET /auth/me — inbox-scoped keys already name their inbox.
    2. GET /inboxes?limit=1 — reuse an existing inbox when possible.
    3. POST /inboxes — only then create one (stable client_id).
    """
    key = _normalize_agentmail_key(api_key)
    if not key:
        raise ValueError("an AgentMail API key is required")

    if inbox_id:
        data = _agentmail_request_any_region("GET", "/inboxes/%s" % inbox_id, key)
        if isinstance(data, dict) and data.get("inbox_id"):
            return data
        nested = data.get("inbox") if isinstance(data, dict) else None
        if isinstance(nested, dict) and nested.get("inbox_id"):
            return nested
        return {"inbox_id": inbox_id, **(data if isinstance(data, dict) else {})}

    # Inbox-scoped keys (am_us_inbox_… / auth.me scope=inbox) already own one
    # inbox and cannot create another — never POST /inboxes for them.
    try:
        who = agentmail_whoami(key)
    except ValueError:
        who = {}
    scoped_inbox = str(who.get("inbox_id") or "").strip()
    if not scoped_inbox and "inbox_" in key[:20]:
        # Fall back: some keys embed the inbox in the token prefix; /auth/me is
        # authoritative when it works, otherwise we still must not create.
        scoped_inbox = ""
    if scoped_inbox or str(who.get("scope_type") or "").lower() == "inbox":
        if not scoped_inbox:
            raise ValueError(
                "This is an inbox-scoped AgentMail key, but /auth/me did not return an inbox id. "
                "Use an organization key from console.agentmail.to, or paste the inbox id too."
            )
        try:
            data = _agentmail_request_any_region("GET", "/inboxes/%s" % scoped_inbox, key)
            if isinstance(data, dict) and data.get("inbox_id"):
                return data
        except ValueError:
            return {"inbox_id": scoped_inbox, "email": ""}
        return {"inbox_id": scoped_inbox}

    # Reuse the newest inbox this key can see (cheap GET /inboxes).
    try:
        listed = _agentmail_request_any_region("GET", "/inboxes?limit=1", key)
        inboxes = listed.get("inboxes") if isinstance(listed, dict) else None
        if inboxes and isinstance(inboxes[0], dict) and inboxes[0].get("inbox_id"):
            return inboxes[0]
    except ValueError:
        pass

    client_id = (client_key or "aland-inbox")[:80]
    created = _agentmail_request_any_region("POST", "/inboxes", key, {
        "client_id": client_id,
        "display_name": (display_name or "ALander")[:80],
    })
    if not isinstance(created, dict):
        raise ValueError("AgentMail did not return an inbox")
    inbox = created.get("inbox") if isinstance(created.get("inbox"), dict) else created
    if not inbox.get("inbox_id"):
        raise ValueError("AgentMail create-inbox response was missing inbox_id")
    return inbox


def agentmail_list_messages(api_key, inbox_id, limit=30):
    if not inbox_id:
        raise ValueError("no AgentMail inbox is selected")
    try:
        limit = max(1, min(100, int(limit or 30)))
    except (TypeError, ValueError):
        limit = 30
    data = _agentmail_request_any_region("GET", "/inboxes/%s/messages?limit=%s" % (inbox_id, limit), api_key)
    if not isinstance(data, dict):
        return []
    messages = data.get("messages")
    return [entry for entry in (messages or []) if isinstance(entry, dict)]


def agentmail_send_message(api_key, inbox_id, to, subject, text, in_reply_to=None):
    if not inbox_id:
        raise ValueError("no AgentMail inbox is selected")
    payload = {
        "to": [to] if not isinstance(to, list) else to,
        "subject": subject or "(no subject)",
        "text": text or "",
    }
    if in_reply_to:
        payload["in_reply_to"] = in_reply_to
    return _agentmail_request_any_region(
        "POST", "/inboxes/%s/messages/send" % inbox_id, api_key, payload,
    )


def _agentmail_message_to_row(item, folder="inbox"):
    """Maps an AgentMail MessageItem onto our cached email row shape."""
    if not isinstance(item, dict):
        return None
    message_id = str(item.get("message_id") or item.get("id") or "").strip()
    if not message_id:
        return None
    labels = [str(label).lower() for label in (item.get("labels") or []) if label]
    resolved_folder = folder
    if "sent" in labels and folder == "inbox":
        resolved_folder = "sent"
    body = str(item.get("extracted_text") or item.get("text") or item.get("preview") or "").strip()
    snippet = " ".join(str(item.get("preview") or body or "").split())[:200]
    from_raw = str(item.get("from") or "")
    from_name, from_addr = parseaddr(from_raw)
    to_addrs = [str(entry) for entry in (item.get("to") or []) if entry]
    timestamp = str(item.get("timestamp") or item.get("created_at") or _utc_now())
    subject = str(item.get("subject") or "").strip()[:300] or "(no subject)"
    return {
        "message_uid": message_id,
        "rfc_message_id": message_id if message_id.startswith("<") else f"<{message_id}>",
        "folder": resolved_folder if resolved_folder in ("inbox", "sent", "drafts", "trash") else "inbox",
        "from_addr": (from_addr or from_raw).strip()[:320],
        "from_name": (from_name or "").strip()[:200],
        "to_addrs_json": json.dumps(to_addrs, separators=(",", ":")),
        "subject": subject,
        "snippet": snippet,
        "body_text": body[:EMAIL_BODY_LIMIT],
        "timestamp": timestamp,
    }


def _agentmail_sync(user_id, row, limit=EMAIL_SYNC_LIMIT):
    api_key = _agentmail_key_from_row(row)
    inbox_id = _row_field(row, "inbox_id", "")
    if not api_key:
        raise ValueError("an AgentMail API key is required")
    if not inbox_id:
        inbox = agentmail_ensure_inbox(api_key, "", _row_field(row, "display_name", "") or "ALander")
        inbox_id = str(inbox.get("inbox_id") or "").strip()
        if not inbox_id:
            raise ValueError("AgentMail did not return an inbox id")
        conn = _auth_connection()
        try:
            with conn:
                conn.execute("UPDATE agent_email_configs SET inbox_id = ?, updated_at = ? WHERE user_id = ?",
                             (inbox_id, _utc_now(), user_id))
        finally:
            conn.close()
    items = agentmail_list_messages(api_key, inbox_id, limit=limit)
    counts = {"inbox": 0, "sent": 0}
    for item in items:
        parsed = _agentmail_message_to_row(item)
        if not parsed:
            continue
        labels = [str(label).lower() for label in (item.get("labels") or []) if label]
        is_read = "unread" not in labels
        _store_email_row(user_id, parsed, is_read=is_read, is_starred="starred" in labels or "important" in labels)
        counts[parsed["folder"]] = counts.get(parsed["folder"], 0) + 1
    return counts


def _imap_connect(row):
    host = row["imap_host"]
    port = int(row["imap_port"] or 993)
    context = ssl.create_default_context()
    if port == 143:
        mail = imaplib.IMAP4(host, port, timeout=20)
        try:
            mail.starttls(context)
        except (imaplib.IMAP4.error, OSError):
            mail.shutdown()
            raise
    else:
        mail = imaplib.IMAP4_SSL(host, port, timeout=20, ssl_context=context)
    mail.login(_email_username(row), _normalize_email_password(row["password_or_app_password"]))
    return mail


def _smtp_connect(row):
    host = row["smtp_host"]
    port = int(row["smtp_port"] or 587)
    if port == 465:
        client = smtplib.SMTP_SSL(host, port, timeout=20, context=ssl.create_default_context())
    else:
        client = smtplib.SMTP(host, port, timeout=20)
        client.ehlo()
        if port != 25:
            client.starttls(context=ssl.create_default_context())
            client.ehlo()
    client.login(_email_username(row), _normalize_email_password(row["password_or_app_password"]))
    return client


def _imap_mailbox_names(mail):
    names = []
    try:
        status, data = mail.list()
    except (imaplib.IMAP4.error, OSError):
        return names
    if status != "OK":
        return names
    for line in data or []:
        text = line.decode("utf-8", errors="replace") if isinstance(line, bytes) else str(line)
        match = re.match(r'\((?P<flags>[^)]*)\)\s+(?P<delim>"[^"]*"|NIL)\s+(?P<name>.+)$', text)
        if not match:
            continue
        name = match.group("name").strip()
        if len(name) >= 2 and name.startswith('"') and name.endswith('"'):
            name = name[1:-1]
        if name:
            names.append(name)
    return names


def _resolve_mailbox(names, candidates, keyword=None):
    lookup = {name.lower(): name for name in names}
    for candidate in candidates:
        if candidate.lower() in lookup:
            return lookup[candidate.lower()]
    if keyword:
        for name in names:
            if keyword in name.lower():
                return name
    return None


def _imap_mailbox_arg(name):
    """Quotes mailbox names such as [Gmail]/Sent Mail for SELECT."""
    value = str(name or "")
    if re.search(r'[\s()\[\]{}"\\]', value):
        escaped = value.replace("\\", "\\\\").replace('"', '\\"')
        return f'"{escaped}"'
    return value


def _sync_imap_folder(mail, user_id, folder, mailbox, limit):
    status, _ = mail.select(_imap_mailbox_arg(mailbox), readonly=True)
    if status != "OK":
        return 0
    status, data = mail.uid("SEARCH", None, "ALL")
    if status != "OK":
        return 0
    uids = data[0].split() if data and data[0] else []
    uids = uids[-limit:]
    stored = 0
    for uid in reversed(uids):
        try:
            status, fetched = mail.uid("FETCH", uid, "(BODY.PEEK[] FLAGS)")
        except (imaplib.IMAP4.error, OSError):
            continue
        if status != "OK":
            continue
        raw = None
        flags = ""
        for part in fetched or []:
            if isinstance(part, tuple):
                header = part[0].decode("utf-8", errors="replace") if isinstance(part[0], bytes) else str(part[0])
                flags += " " + header
                if isinstance(part[1], bytes) and part[1]:
                    raw = part[1]
            elif isinstance(part, bytes):
                flags += " " + part.decode("utf-8", errors="replace")
        if not raw:
            continue
        flag_text = flags.lower()
        parsed = _parse_email_message(raw, folder, uid)
        _store_email_row(user_id, parsed, is_read="\\seen" in flag_text, is_starred="\\flagged" in flag_text)
        stored += 1
    return stored


def sync_agent_email(user_id, limit=EMAIL_SYNC_LIMIT):
    row = _email_requires_config(user_id)
    try:
        limit = max(1, min(EMAIL_SYNC_LIMIT, int(limit or EMAIL_SYNC_LIMIT)))
    except (TypeError, ValueError):
        limit = EMAIL_SYNC_LIMIT
    provider = str(_row_field(row, "provider", "imap")).strip().lower() or "imap"
    if provider == "agentmail":
        try:
            counts = _agentmail_sync(user_id, row, limit=limit)
        except ValueError:
            raise
        except Exception as error:
            raise ValueError(f"AgentMail sync failed: {error}")
        synced_at = _utc_now()
        conn = _auth_connection()
        try:
            with conn:
                conn.execute(
                    "UPDATE agent_email_configs SET last_synced_at = ?, updated_at = ? WHERE user_id = ?",
                    (synced_at, synced_at, user_id),
                )
        finally:
            conn.close()
        return {"ok": True, "syncedAt": synced_at, "folders": counts, "errors": {}, "provider": "agentmail"}
    try:
        mail = _imap_connect(row)
    except (imaplib.IMAP4.error, OSError, ssl.SSLError) as error:
        raise ValueError(_email_error_message("IMAP connection failed", error, row["email_address"]))
    counts = {}
    errors = {}
    try:
        names = _imap_mailbox_names(mail)
        targets = (
            ("inbox", ["INBOX"], None),
            ("sent", ["Sent", "Sent Items", "Sent Mail", "[Gmail]/Sent Mail"], "sent"),
            ("drafts", ["Drafts", "[Gmail]/Drafts"], "draft"),
            ("trash", ["Trash", "Deleted Items", "[Gmail]/Trash"], "trash"),
        )
        for folder, candidates, keyword in targets:
            mailbox = _resolve_mailbox(names, candidates, keyword)
            if not mailbox:
                continue
            try:
                counts[folder] = _sync_imap_folder(mail, user_id, folder, mailbox, limit)
            except (imaplib.IMAP4.error, OSError) as error:
                counts[folder] = counts.get(folder, 0)
                errors[folder] = str(error)
    finally:
        try:
            mail.logout()
        except (imaplib.IMAP4.error, OSError, AttributeError):
            pass
    synced_at = _utc_now()
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                "UPDATE agent_email_configs SET last_synced_at = ?, updated_at = ? WHERE user_id = ?",
                (synced_at, synced_at, user_id),
            )
    finally:
        conn.close()
    return {"ok": True, "syncedAt": synced_at, "folders": counts, "errors": errors, "provider": provider}


def test_agent_email_connection(user_id):
    row = _email_requires_config(user_id)
    provider = str(_row_field(row, "provider", "imap")).strip().lower() or "imap"
    if provider == "agentmail":
        api_key = _agentmail_key_from_row(row)
        inbox_id = _row_field(row, "inbox_id", "")
        try:
            inbox = agentmail_ensure_inbox(api_key, inbox_id, _row_field(row, "display_name", "") or "ALander")
        except ValueError:
            raise
        except Exception as error:
            raise ValueError(f"AgentMail connection failed: {error}")
        resolved_inbox = str(inbox.get("inbox_id") or inbox_id or "").strip()
        if resolved_inbox and resolved_inbox != inbox_id:
            conn = _auth_connection()
            try:
                with conn:
                    conn.execute(
                        "UPDATE agent_email_configs SET inbox_id = ?, updated_at = ? WHERE user_id = ?",
                        (resolved_inbox, _utc_now(), user_id),
                    )
            finally:
                conn.close()
        return {
            "ok": True,
            "imap": True,
            "smtp": True,
            "provider": "agentmail",
            "emailAddress": row["email_address"] or inbox.get("email") or inbox.get("address") or "",
            "username": _email_username(row),
            "inboxId": resolved_inbox,
        }
    result = {"ok": True, "imap": False, "smtp": False, "provider": provider,
              "emailAddress": row["email_address"], "username": _email_username(row)}
    try:
        mail = _imap_connect(row)
        try:
            status, _ = mail.noop()
            result["imap"] = status == "OK"
        finally:
            try:
                mail.logout()
            except (imaplib.IMAP4.error, OSError, AttributeError):
                pass
    except (imaplib.IMAP4.error, OSError, ssl.SSLError) as error:
        raise ValueError(_email_error_message("IMAP connection failed", error, row["email_address"]))
    try:
        client = _smtp_connect(row)
        try:
            code, _ = client.noop()
            result["smtp"] = code == 250
        finally:
            try:
                client.quit()
            except (smtplib.SMTPException, OSError):
                pass
    except (smtplib.SMTPException, OSError, ssl.SSLError) as error:
        raise ValueError(_email_error_message("SMTP connection failed", error, row["email_address"]))
    result["ok"] = bool(result["imap"] and result["smtp"])
    return result


def send_agent_email(user_id, to, subject, body, reply_to_message_id=None):
    """Agent-only write path. The human-facing UI never calls this function.

    Enforces two hard anti-spam rules before anything leaves the mailbox:
    never twice to the same address inside 30 minutes, and never a second
    reply to the same inbox message (even across heartbeats).
    """
    row = _email_requires_config(user_id)
    recipient = " ".join(str(to or "").split())[:320]
    if not recipient or not EMAIL_RE.match(recipient):
        raise ValueError("enter a valid recipient email address")
    subject_text = " ".join(str(subject or "").split())[:200] or "(no subject)"
    body_text = str(body or "").strip()
    if not body_text:
        raise ValueError("email body is required")
    if len(body_text) > 20000:
        raise ValueError("email body is too long")
    reply_row = None
    reply_key = str(reply_to_message_id or "").strip()[:160] or None
    if reply_key:
        conn = _auth_connection()
        try:
            reply_row = conn.execute(
                "SELECT * FROM agent_emails WHERE user_id = ? AND id = ?",
                (user_id, reply_key),
            ).fetchone()
        finally:
            conn.close()
    # Hard gate: only unread inbox mail can be answered (explicit or free-form).
    _assert_only_reply_to_unread(user_id, recipient, reply_row, reply_key)
    agent_email_send_guard(user_id, recipient, reply_to_message_id=reply_key)
    provider = str(_row_field(row, "provider", "imap")).strip().lower() or "imap"
    if provider == "agentmail":
        api_key = _agentmail_key_from_row(row)
        inbox_id = _row_field(row, "inbox_id", "")
        in_reply_to = None
        if reply_row is not None:
            in_reply_to = reply_row["rfc_message_id"] or reply_row["message_uid"]
        try:
            sent = agentmail_send_message(api_key, inbox_id, recipient, subject_text, body_text, in_reply_to=in_reply_to)
        except ValueError:
            raise
        except Exception as error:
            raise ValueError(f"AgentMail send failed: {error}")
        message_id = ""
        if isinstance(sent, dict):
            message_id = str(sent.get("message_id") or sent.get("id") or "")
            nested = sent.get("message") if isinstance(sent.get("message"), dict) else {}
            message_id = message_id or str(nested.get("message_id") or nested.get("id") or "")
        stored = {
            "message_uid": message_id or f"sent-{uuid.uuid4()}",
            "rfc_message_id": message_id or None,
            "folder": "sent",
            "from_addr": row["email_address"] or "",
            "from_name": row["display_name"] or row["email_address"] or "",
            "to_addrs_json": json.dumps([recipient], separators=(",", ":")),
            "subject": subject_text,
            "snippet": " ".join(body_text.split())[:200],
            "body_text": body_text,
            "timestamp": _utc_now(),
            "in_reply_to": reply_key,
        }
        row_id = _store_email_row(user_id, stored, is_read=True, is_starred=False)
        # A free-form send to someone still counts as answering their pending
        # unread thread, so record the newest unread from them as handled.
        implicit_reply = reply_key
        if not implicit_reply:
            implicit_reply = _newest_unread_inbox_id(user_id, recipient)
        record_agent_email_send(user_id, recipient, subject_text, in_reply_to=implicit_reply)
        if reply_key:
            mark_agent_email_read(user_id, reply_key)
        else:
            mark_agent_email_sender_handled(user_id, recipient)
        return {"ok": True, "id": row_id, "to": recipient, "subject": subject_text, "provider": "agentmail",
                "inReplyTo": reply_key or ""}
    message = EmailMessage()
    display_name = row["display_name"] or row["email_address"]
    message["From"] = f"{display_name} <{row['email_address']}>"
    message["To"] = recipient
    message["Subject"] = subject_text
    message["Date"] = formatdate(localtime=False)
    message["Message-ID"] = make_msgid(domain=row["email_address"].split("@")[-1] or None)
    if reply_row is not None:
        previous = reply_row["rfc_message_id"] or reply_row["message_uid"]
        if previous:
            reference = previous if str(previous).startswith("<") else f"<{previous}>"
            message["In-Reply-To"] = reference
            message["References"] = reference
    message.set_content(body_text)
    try:
        client = _smtp_connect(row)
        try:
            client.send_message(message)
        finally:
            try:
                client.quit()
            except (smtplib.SMTPException, OSError):
                pass
    except (smtplib.SMTPException, OSError, ssl.SSLError) as error:
        raise ValueError(_email_error_message("SMTP send failed", error, row["email_address"]))
    stored = _parse_email_message(message.as_bytes(), "sent", f"sent-{uuid.uuid4()}")
    stored["from_addr"] = row["email_address"]
    stored["from_name"] = row["display_name"] or row["email_address"]
    stored["to_addrs_json"] = json.dumps([recipient], separators=(",", ":"))
    stored["subject"] = subject_text
    stored["timestamp"] = _utc_now()
    stored["in_reply_to"] = reply_key
    row_id = _store_email_row(user_id, stored, is_read=True, is_starred=False)
    implicit_reply = reply_key
    if not implicit_reply:
        implicit_reply = _newest_unread_inbox_id(user_id, recipient)
    record_agent_email_send(user_id, recipient, subject_text, in_reply_to=implicit_reply)
    if reply_key:
        mark_agent_email_read(user_id, reply_key)
    else:
        mark_agent_email_sender_handled(user_id, recipient)
    return {"ok": True, "id": row_id, "to": recipient, "subject": subject_text, "inReplyTo": reply_key or ""}


# ---- Per-user chat JSONL files -------------------------------------------

def sanitize_chat_text(text):
    """Removes leaked HTML tags and printed pseudo-tool syntax from agent text.

    Real tool calls never belong in a chat bubble, so lines such as
    `- decorate_room {itemId:"x", action:"place"}` are dropped before the
    message is saved or returned. Natural prose is left intact.
    """
    if not isinstance(text, str):
        return ""
    kept = []
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        cleaned = CHAT_FORMAT_TAG_RE.sub("", line)
        cleaned = CHAT_BREAK_TAG_RE.sub("\n", cleaned)
        plain = " ".join(cleaned.split()).strip()
        if PSEUDO_TOOL_HEADER_RE.match(plain):
            continue
        match = PSEUDO_TOOL_LINE_RE.match(plain)
        if match:
            body_start = plain.find("{")
            if body_start < 0:
                body_start = plain.find("(")
            body = plain[body_start:] if body_start >= 0 else ""
            looks_like_call = "{" in plain or "_" in match.group(1)
            if looks_like_call and (":" in body or '"' in body or "'" in body):
                continue
        kept.append(cleaned.rstrip())
    return "\n".join(kept).strip()


def _chat_row_to_message(row):
    message = {
        "id": row[0],
        "role": row[3],
        "text": row[4],
        "createdAt": row[5],
        "status": row[6],
        "threadId": row[2],
    }
    if row[7]:
        message["replyTo"] = row[7]
    if row[8] is not None:
        message["tokens"] = row[8]
    if row[9]:
        message["tokenSource"] = row[9]
    if row[12]:
        message["revealAt"] = row[12]
    if row[13]:
        message["unread"] = True
    if len(row) > 14 and row[14]:
        message["retryCount"] = row[14]
    for key, raw in (("quote", row[10]), ("attachment", row[11])):
        if raw:
            try:
                message[key] = json.loads(raw)
            except json.JSONDecodeError:
                pass
    return message


def _read_chat_lines(user_id, channel):
    path = user_chat_file(user_id, channel)
    messages = []
    try:
        with path.open("r", encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                try:
                    entry = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(entry, dict) and entry.get("id"):
                    if entry.get("role") in ("agent", "system") and isinstance(entry.get("text"), str):
                        entry["text"] = sanitize_chat_text(entry["text"])
                    if not str(entry.get("text") or "").strip() and not isinstance(entry.get("attachment"), dict):
                        continue
                    messages.append(entry)
    except FileNotFoundError:
        pass
    return messages


def _write_chat_lines(user_id, channel, messages):
    path = user_chat_file(user_id, channel)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            for message in messages[-CHAT_FILE_MESSAGE_LIMIT:]:
                handle.write(json.dumps(message, separators=(",", ":"), ensure_ascii=False) + "\n")
        os.replace(tmp, path)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _update_chat_record(user_id, channel, count, last_message_at=None):
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """UPDATE chat_records SET message_count = ?, last_message_at = ?, updated_at = ?
                   WHERE user_id = ? AND channel = ?""",
                (max(0, int(count)), last_message_at, _utc_now(), user_id, channel),
            )
    finally:
        conn.close()


def get_chat_record(user_id, channel):
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT * FROM chat_records WHERE user_id = ? AND channel = ?", (user_id, channel)
        ).fetchone()
    finally:
        conn.close()
    return dict(row) if row is not None else None


def save_user_chat_messages(user_id, channel, thread_id, raw_messages):
    """Appends/upserts normalized messages in the user's channel JSONL file."""
    channel = str(channel or "HOME_CHAT").upper()
    if channel not in CHAT_CHANNELS:
        raise ValueError("unknown chat channel")
    thread_id = _chat_label(thread_id, CHAT_DEFAULT_THREAD)
    if isinstance(raw_messages, dict):
        raw_messages = [raw_messages]
    if not isinstance(raw_messages, list) or not raw_messages:
        raise ValueError("messages must be a non-empty array")
    if len(raw_messages) > CHAT_MESSAGE_LIMIT:
        raise ValueError("too many messages in one request")
    saved_at = _utc_now()
    normalized = []
    for message in raw_messages:
        message_thread = thread_id
        if isinstance(message, dict):
            source_thread = message.get("threadId") or message.get("thread_id")
            if isinstance(source_thread, str) and source_thread.strip():
                message_thread = source_thread
        row = _normalize_chat_row(message, user_id, message_thread, saved_at)
        if row is not None:
            normalized.append(_chat_row_to_message(row))
    if not normalized:
        raise ValueError("no valid chat messages")
    ensure_user_chat_files(user_id)
    existing = _read_chat_lines(user_id, channel)
    by_id = {entry.get("id"): entry for entry in existing}
    for message in normalized:
        by_id[message["id"]] = message
    merged = list(by_id.values())
    merged.sort(key=lambda entry: (str(entry.get("createdAt") or ""), str(entry.get("id") or "")))
    _write_chat_lines(user_id, channel, merged)
    last_at = str(merged[-1].get("createdAt") or saved_at) if merged else None
    _update_chat_record(user_id, channel, len(merged), last_at)
    return {"ok": True, "userId": user_id, "threadId": thread_id, "channel": channel,
            "saved": len(normalized), "messageCount": len(merged)}


def list_user_chat_messages(user_id, channel="HOME_CHAT", thread_id=None, limit=100):
    channel = str(channel or "HOME_CHAT").upper()
    if channel not in CHAT_CHANNELS:
        raise ValueError("unknown chat channel")
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        limit = 100
    limit = max(1, min(limit, CHAT_MESSAGE_LIMIT))
    all_messages = _read_chat_lines(user_id, channel)
    if thread_id:
        all_messages = [entry for entry in all_messages if entry.get("threadId", CHAT_DEFAULT_THREAD) == thread_id]
    return {
        "messages": all_messages[-limit:],
        "userId": user_id,
        "threadId": _chat_label(thread_id, CHAT_DEFAULT_THREAD),
        "channel": channel,
    }


def delete_user_chat_messages(user_id, channel=None, thread_id=None):
    """Truncates a channel, or removes just one thread from it."""
    channels = [channel.upper()] if channel else list(CHAT_CHANNELS)
    removed = 0
    for name in channels:
        if name not in CHAT_CHANNELS:
            raise ValueError("unknown chat channel")
        existing = _read_chat_lines(user_id, name)
        if thread_id:
            kept = [entry for entry in existing if entry.get("threadId", CHAT_DEFAULT_THREAD) != thread_id]
        else:
            kept = []
        removed += len(existing) - len(kept)
        _write_chat_lines(user_id, name, kept)
        last_at = str(kept[-1].get("createdAt")) if kept and kept[-1].get("createdAt") else None
        _update_chat_record(user_id, name, len(kept), last_at)
    return {"ok": True, "removed": removed}


def mirror_user_state_chats(user_id, state):
    """Mirrors state.messages into the user's HOME_CHAT JSONL file."""
    if not isinstance(state, dict):
        return
    messages = state.get("messages")
    if not isinstance(messages, list) or not messages:
        return
    if not any(
        isinstance(message, dict)
        and ((isinstance(message.get("text"), str) and message.get("text").strip())
             or isinstance(message.get("attachment"), dict))
        for message in messages
    ):
        return
    try:
        save_user_chat_messages(
            user_id,
            "HOME_CHAT",
            state.get("threadId") or CHAT_DEFAULT_THREAD,
            messages[-CHAT_MESSAGE_LIMIT:],
        )
    except (ValueError, sqlite3.Error, OSError):
        traceback.print_exc()


def reset_user_account(user_id):
    """Restores one account to its strict zero state, leaving credentials intact."""
    now = _utc_now()
    room_json = json.dumps(_load_starter_room(), separators=(",", ":"))
    try:
        web_tools_service.configure(DATA)
        web_tools_service.reset_user_web_data(user_id)
    except (ValueError, OSError):
        pass
    try:
        webapps_service.configure(DATA)
        webapps_service.reset_user_webapps(user_id)
    except (ValueError, OSError, sqlite3.Error):
        pass
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """UPDATE agent_profiles SET
                       agent_name = 'ALander', level = 0, xp = 0, acash_balance = 0, token_balance = 0,
                       provider_tokens_used = 0, heartbeat_state = 'DEEP_SLEEP',
                       room_state_json = ?, updated_at = ?
                   WHERE user_id = ?""",
                (room_json, now, user_id),
            )
            conn.execute("DELETE FROM inventory_items WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM memories WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM agent_emails WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM agent_email_sends WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM agent_email_configs WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM user_installed_apps WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM agent_chess_games WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM agent_terrarium_state WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM agent_mech_tactics_state WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM agent_reddit_configs WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM agent_github_configs WHERE user_id = ?", (user_id,))
            conn.execute(
                "UPDATE chat_records SET message_count = 0, last_message_at = NULL, updated_at = ? WHERE user_id = ?",
                (now, user_id),
            )
    finally:
        conn.close()
    for channel in CHAT_CHANNELS:
        _write_chat_lines(user_id, channel, [])
    # Residents this account created are its household; they reset with it.
    # Shared/world residents without a creator stay for the other players.
    # Run before the state files go away so every phone thread can be cleaned.
    cleanup_user_residents(user_id)
    user_state_file(user_id).unlink(missing_ok=True)
    user_room_file(user_id).unlink(missing_ok=True)
    user_preferences_file(user_id).unlink(missing_ok=True)
    seed_user_preferences(user_id)
    user_heartbeat_log_file(user_id).unlink(missing_ok=True)
    user_heartbeat_state_file(user_id).unlink(missing_ok=True)
    write_user_heartbeat_state(user_id, {})
    (user_dir(user_id) / bounty_service.BOUNTY_FILE).unlink(missing_ok=True)
    try:
        abay_service.configure(DATA)
        abay_service.reset_user_abay(user_id)
    except (ValueError, OSError, sqlite3.Error):
        pass
    try:
        andie_service.configure(DATA)
        andie_service.reset_user_andie(user_id)
    except (ValueError, OSError, sqlite3.Error):
        pass
    try:
        wallet_service.configure(DATA)
        wallet_service.reset_user_wallet(user_id)
    except (ValueError, OSError, sqlite3.Error):
        pass
    try:
        agent_network_service.configure(DATA)
        agent_network_service.reset_user(user_id)
    except (ValueError, OSError, sqlite3.Error):
        pass
    reset_user_code_workspace(user_id)
    # Talents return to the default starter set: built-ins stay, purchased and
    # custom books (and their folders) are wiped.
    try:
        reset_user_talents(user_id)
    except (ValueError, OSError, sqlite3.Error):
        pass
    return {"ok": True, "userId": user_id, "room": _load_starter_room()}


def delete_user_account(user_id):
    """Deletes the authenticated account, its database rows, and its files."""
    directory = user_dir(user_id)
    # Residents this account created leave with it. Shared/world residents
    # without a creator stay for the other players.
    cleanup_user_residents(user_id)
    try:
        web_tools_service.configure(DATA)
        web_tools_service.reset_user_web_data(user_id)
    except (ValueError, OSError):
        pass
    try:
        webapps_service.configure(DATA)
        webapps_service.reset_user_webapps(user_id)
    except (ValueError, OSError, sqlite3.Error):
        pass
    try:
        abay_service.configure(DATA)
        abay_service.reset_user_abay(user_id)
    except (ValueError, OSError, sqlite3.Error):
        pass
    try:
        andie_service.configure(DATA)
        andie_service.reset_user_andie(user_id)
    except (ValueError, OSError, sqlite3.Error):
        pass
    try:
        wallet_service.configure(DATA)
        wallet_service.reset_user_wallet(user_id)
    except (ValueError, OSError, sqlite3.Error):
        pass
    try:
        agent_network_service.configure(DATA)
        agent_network_service.reset_user(user_id)
    except (ValueError, OSError, sqlite3.Error):
        pass
    conn = _auth_connection()
    try:
        with conn:
            removed = conn.execute("DELETE FROM users WHERE id = ?", (user_id,)).rowcount
    finally:
        conn.close()
    if not removed:
        raise ValueError("account not found")
    try:
        shutil.rmtree(directory)
    except FileNotFoundError:
        pass
    return {"ok": True, "deleted": True}


def save_inventory_item(user_id, item_id, name, category=None):
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                "INSERT INTO inventory_items (id, user_id, item_id, name, category, purchased_at) VALUES (?, ?, ?, ?, ?, ?)",
                (str(uuid.uuid4()), user_id, str(item_id)[:120], str(name)[:120],
                 (str(category)[:60] if category else None), _utc_now()),
            )
    finally:
        conn.close()


def save_memory(user_id, topic, content, importance=0, tags=None):
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """INSERT INTO memories (id, user_id, topic, content, importance, tags_json, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (str(uuid.uuid4()), user_id, str(topic)[:200], str(content)[:8000],
                 int(_profile_number(importance)), json.dumps(tags or [], separators=(",", ":")), _utc_now()),
            )
    finally:
        conn.close()


# ---- Phone apps & chess -------------------------------------------------


def list_installed_apps(user_id):
    conn = _auth_connection()
    try:
        rows = conn.execute(
            "SELECT app_id, installed_at FROM user_installed_apps WHERE user_id = ? ORDER BY installed_at",
            (user_id,),
        ).fetchall()
    finally:
        conn.close()
    return [dict(row) for row in rows]


def install_phone_app(user_id, app_id):
    app_id = str(app_id or "").strip().lower()
    app = PHONE_APP_CATALOG.get(app_id)
    if not app:
        raise ValueError(f"unknown phone app: {app_id}")
    now = _utc_now()
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                "INSERT OR IGNORE INTO user_installed_apps (user_id, app_id, installed_at) VALUES (?, ?, ?)",
                (user_id, app_id, now),
            )
    finally:
        conn.close()
    return {"ok": True, "app": app, "installed": list_installed_apps(user_id)}


def uninstall_phone_app(user_id, app_id):
    app_id = str(app_id or "").strip().lower()
    if app_id not in PHONE_APP_CATALOG:
        raise ValueError(f"unknown phone app: {app_id}")
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                "DELETE FROM user_installed_apps WHERE user_id = ? AND app_id = ?",
                (user_id, app_id),
            )
    finally:
        conn.close()
    return {"ok": True, "appId": app_id, "installed": list_installed_apps(user_id)}


def _reddit_row(user_id):
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT * FROM agent_reddit_configs WHERE user_id = ?", (user_id,)
        ).fetchone()
    finally:
        conn.close()
    return row


def reddit_service_config(user_id):
    row = _reddit_row(user_id)
    if row is None:
        return {
            "clientId": "", "clientSecret": "", "username": "",
            "password": "", "refreshToken": "",
        }
    return {
        "clientId": row["client_id"] or "",
        "clientSecret": row["client_secret"] or "",
        "username": row["username"] or "",
        "password": row["password"] or "",
        "refreshToken": row["refresh_token"] or "",
    }


def public_reddit_config(user_id):
    row = _reddit_row(user_id)
    if row is None:
        return {
            "configured": False,
            "userConnected": False,
            "username": "",
            "clientId": "",
            "hasSecret": False,
            "hasPassword": False,
            "hasRefreshToken": False,
            "lastError": "",
            "lastCheckedAt": None,
            "authMode": "none",
        }
    config = reddit_service_config(user_id)
    configured = reddit_service.has_client(config)
    user_connected = configured and reddit_service.has_user_auth(config)
    auth_mode = "refresh_token" if config["refreshToken"] else "password" if (config["username"] and config["password"]) else "app_only" if configured else "none"
    return {
        "configured": configured,
        "userConnected": user_connected,
        "username": row["username"] or "",
        "clientId": row["client_id"] or "",
        "hasSecret": bool(row["client_secret"]),
        "hasPassword": bool(row["password"]),
        "hasRefreshToken": bool(row["refresh_token"]),
        "lastError": row["last_error"] or "",
        "lastCheckedAt": row["last_checked_at"],
        "authMode": auth_mode,
    }


def save_reddit_config(user_id, body):
    existing = reddit_service_config(user_id)
    client_id = str(body.get("clientId") or body.get("client_id") or "").strip()[:120]
    client_secret = str(body.get("clientSecret") or body.get("client_secret") or "").strip()[:240]
    username = str(body.get("username") or "").strip().lstrip("u/")[:80]
    password = str(body.get("password") or "")[:240]
    refresh_token = str(body.get("refreshToken") or body.get("refresh_token") or "").strip()[:600]
    if not client_id:
        raise ValueError("clientId is required")
    if not client_secret:
        client_secret = existing["clientSecret"]
    if not client_secret:
        raise ValueError("clientSecret is required")
    if not password:
        password = existing["password"]
    if not refresh_token:
        refresh_token = existing["refreshToken"]
    if not username:
        username = existing["username"]
    now = _utc_now()
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """INSERT INTO agent_reddit_configs
                   (user_id, client_id, client_secret, username, password, refresh_token, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(user_id) DO UPDATE SET
                       client_id = excluded.client_id,
                       client_secret = excluded.client_secret,
                       username = excluded.username,
                       password = excluded.password,
                       refresh_token = excluded.refresh_token,
                       updated_at = excluded.updated_at""",
                (user_id, client_id, client_secret, username, password, refresh_token, now),
            )
    finally:
        conn.close()
    config = reddit_service_config(user_id)
    reddit_service.clear_token_cache()
    error = ""
    if reddit_service.has_client(config):
        try:
            if reddit_service.has_user_auth(config):
                reddit_service.test_connection(config, user_token=True)
            else:
                reddit_service.browse(config, "popular", limit=1)
        except reddit_service.RedditError as exc:
            error = str(exc)
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                "UPDATE agent_reddit_configs SET last_error = ?, last_checked_at = ? WHERE user_id = ?",
                (error, now, user_id),
            )
    finally:
        conn.close()
    return {"ok": not error, "error": error, "config": public_reddit_config(user_id)}


def clear_reddit_config(user_id):
    conn = _auth_connection()
    try:
        with conn:
            conn.execute("DELETE FROM agent_reddit_configs WHERE user_id = ?", (user_id,))
    finally:
        conn.close()
    reddit_service.clear_token_cache()
    return {"ok": True, "config": public_reddit_config(user_id)}


def _reddit_config_or_error(user_id, user_token=False):
    config = reddit_service_config(user_id)
    if not reddit_service.has_client(config):
        raise ValueError("Connect Reddit in the Reddit app's settings first.")
    if user_token and not reddit_service.has_user_auth(config):
        raise ValueError("Add a Reddit username/password or refresh token in Reddit settings.")
    return config


def _github_row(user_id):
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT * FROM agent_github_configs WHERE user_id = ?", (user_id,)
        ).fetchone()
    finally:
        conn.close()
    return row


def github_service_config(user_id):
    row = _github_row(user_id)
    if row is None:
        return {"token": "", "username": ""}
    return {
        "token": row["token"] or "",
        "username": row["username"] or "",
    }


def public_github_config(user_id):
    row = _github_row(user_id)
    if row is None:
        return {
            "configured": False,
            "hasToken": False,
            "username": "",
            "lastError": "",
            "lastCheckedAt": None,
        }
    return {
        "configured": bool(str(row["token"] or "").strip()),
        "hasToken": bool(str(row["token"] or "").strip()),
        "username": row["username"] or "",
        "lastError": row["last_error"] or "",
        "lastCheckedAt": row["last_checked_at"],
    }


def save_github_config(user_id, body):
    existing = github_service_config(user_id)
    token = str(body.get("token") or body.get("personalAccessToken") or "").strip()[:200]
    if not token:
        token = existing["token"]
    if not token:
        raise ValueError("token is required")
    username = str(body.get("username") or "").strip().lstrip("@")[:80]
    if not username:
        username = existing["username"]
    now = _utc_now()
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """INSERT INTO agent_github_configs
                   (user_id, token, username, updated_at)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT(user_id) DO UPDATE SET
                       token = excluded.token,
                       username = excluded.username,
                       updated_at = excluded.updated_at""",
                (user_id, token, username, now),
            )
    finally:
        conn.close()
    config = github_service_config(user_id)
    error = ""
    try:
        report = github_service.test_connection(config)
        login = ((report.get("user") or {}).get("login")) or ""
        if login and not username:
            conn = _auth_connection()
            try:
                with conn:
                    conn.execute(
                        "UPDATE agent_github_configs SET username = ? WHERE user_id = ?",
                        (login, user_id),
                    )
            finally:
                conn.close()
    except github_service.GitHubError as exc:
        error = str(exc)
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                "UPDATE agent_github_configs SET last_error = ?, last_checked_at = ? WHERE user_id = ?",
                (error, now, user_id),
            )
    finally:
        conn.close()
    return {"ok": not error, "error": error, "config": public_github_config(user_id)}


def clear_github_config(user_id):
    conn = _auth_connection()
    try:
        with conn:
            conn.execute("DELETE FROM agent_github_configs WHERE user_id = ?", (user_id,))
    finally:
        conn.close()
    return {"ok": True, "config": public_github_config(user_id)}


def _github_config_or_error(user_id):
    config = github_service_config(user_id)
    if not github_service.has_token(config):
        raise ValueError("Connect GitHub in Settings first (add a personal access token).")
    return config


def _chess_row_game(row):
    try:
        history = json.loads(row["pgn_moves_json"] or "[]")
    except json.JSONDecodeError:
        history = []
    if not isinstance(history, list):
        history = []
    try:
        return chess_service.ChessGame.from_history(history), history
    except (chess_service.ChessError, ValueError):
        return chess_service.ChessGame.from_fen(row["fen"]), history


def _chess_row_view(row):
    game, _history = _chess_row_game(row)
    return chess_service.game_view(
        game, row["id"], row["user_color"],
        created_at=row["created_at"], updated_at=row["updated_at"],
        stored_status=row["status"], stored_winner=row["winner"],
    )


def chess_stats(user_id):
    conn = _auth_connection()
    try:
        rows = conn.execute(
            """SELECT status, winner, COUNT(*) AS total FROM agent_chess_games
               WHERE user_id = ? AND status != 'ACTIVE'
               GROUP BY status, winner""",
            (user_id,),
        ).fetchall()
    finally:
        conn.close()
    wins = losses = draws = 0
    for row in rows:
        total = int(row["total"] or 0)
        if row["winner"] == "USER":
            wins += total
        elif row["winner"] == "AGENT":
            losses += total
        else:
            draws += total
    return {"wins": wins, "losses": losses, "draws": draws, "total": wins + losses + draws}


def get_chess_game(user_id, game_id=None, include_completed=False):
    conn = _auth_connection()
    try:
        if game_id:
            row = conn.execute(
                "SELECT * FROM agent_chess_games WHERE user_id = ? AND id = ?",
                (user_id, game_id),
            ).fetchone()
        else:
            sql = "SELECT * FROM agent_chess_games WHERE user_id = ?"
            if not include_completed:
                sql += " AND status = 'ACTIVE'"
            sql += " ORDER BY updated_at DESC LIMIT 1"
            row = conn.execute(sql, (user_id,)).fetchone()
    finally:
        conn.close()
    if row is None:
        return None
    return _chess_row_view(row)


def create_chess_game(user_id, color):
    color = str(color or "WHITE").strip().upper()
    if color == "RANDOM":
        color = secrets.choice(["WHITE", "BLACK"])
    if color not in ("WHITE", "BLACK"):
        raise ValueError("color must be WHITE, BLACK, or RANDOM")
    game = chess_service.ChessGame.standard()
    now = _utc_now()
    game_id = str(uuid.uuid4())
    turn = "USER" if color == "WHITE" else "AGENT"
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """INSERT INTO agent_chess_games
                   (id, user_id, fen, pgn_moves_json, user_color, turn, status, winner, created_at, updated_at)
                   VALUES (?, ?, ?, '[]', ?, ?, 'ACTIVE', NULL, ?, ?)""",
                (game_id, user_id, game.to_fen(), color, turn, now, now),
            )
    finally:
        conn.close()
    return {"game": get_chess_game(user_id, game_id), "stats": chess_stats(user_id)}


def apply_chess_move(user_id, game_id, move, actor="USER"):
    actor = "AGENT" if str(actor).upper() == "AGENT" else "USER"
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT * FROM agent_chess_games WHERE user_id = ? AND id = ?",
            (user_id, game_id),
        ).fetchone()
        if row is None:
            raise ValueError("chess game not found")
        if row["status"] != "ACTIVE":
            raise ValueError("this chess game is already over")
        if row["turn"] != actor:
            who = "ALander" if row["turn"] == "AGENT" else "the human"
            raise ValueError(f"it is {who}'s turn")
        game, history = _chess_row_game(row)
        try:
            played = game.push(move)
        except chess_service.ChessError as error:
            raise ValueError(str(error))
        status, winner_color = game.result()
        winner = None
        if winner_color:
            winner = "USER" if (winner_color == "w") == (row["user_color"] == "WHITE") else "AGENT"
        next_turn = "USER" if (game.turn == "w") == (row["user_color"] == "WHITE") else "AGENT"
        history.append({
            "uci": played["uci"], "san": played["san"], "by": played["by"],
            "captured": played.get("captured"),
        })
        now = _utc_now()
        with conn:
            conn.execute(
                """UPDATE agent_chess_games
                   SET fen = ?, pgn_moves_json = ?, turn = ?, status = ?, winner = ?, updated_at = ?
                   WHERE user_id = ? AND id = ?""",
                (game.to_fen(), json.dumps(history[-400:]), next_turn, status, winner, now, user_id, game_id),
            )
    finally:
        conn.close()
    return {
        "ok": True,
        "move": played,
        "game": get_chess_game(user_id, game_id),
        "stats": chess_stats(user_id),
    }


def resign_chess_game(user_id, game_id, actor="USER"):
    actor = "AGENT" if str(actor).upper() == "AGENT" else "USER"
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT * FROM agent_chess_games WHERE user_id = ? AND id = ?",
            (user_id, game_id),
        ).fetchone()
        if row is None:
            raise ValueError("chess game not found")
        if row["status"] != "ACTIVE":
            raise ValueError("this chess game is already over")
        winner = "AGENT" if actor == "USER" else "USER"
        now = _utc_now()
        with conn:
            conn.execute(
                "UPDATE agent_chess_games SET status = 'RESIGNED', winner = ?, updated_at = ? WHERE user_id = ? AND id = ?",
                (winner, now, user_id, game_id),
            )
    finally:
        conn.close()
    return {"ok": True, "game": get_chess_game(user_id, game_id), "stats": chess_stats(user_id)}


def auto_chess_move(user_id, game_id):
    """Plays a legal fallback move when no model provider is connected.

    The agent is always preferred. This keeps a match playable on a fresh,
    zero-state install where the model has not been configured yet.
    """
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT * FROM agent_chess_games WHERE user_id = ? AND id = ?",
            (user_id, game_id),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise ValueError("chess game not found")
    game, _history = _chess_row_game(row)
    legal = game.legal_moves()
    if not legal:
        raise ValueError("no legal moves available")
    winning = [move for move in legal if move["san"].endswith("#")]
    captures = [move for move in legal if move["capture"]]
    central = [move for move in legal
               if move["to"] in ("d4", "e4", "d5", "e5", "c4", "c5", "f4", "f5")]
    pool = winning or captures or central or legal
    return apply_chess_move(user_id, game_id, pool[0]["uci"], "AGENT")


# ---- Terrarium Tycoon (co-op greenhouse) ---------------------------------


def _terrarium_load_row(user_id):
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT state_json, updated_at FROM agent_terrarium_state WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    finally:
        conn.close()
    return row


def load_terrarium_state(user_id, create=True):
    """Loads the per-user greenhouse, advancing a safe passive tick on read."""
    row = _terrarium_load_row(user_id)
    state = None
    if row is not None:
        try:
            parsed = json.loads(row["state_json"] or "{}")
            if isinstance(parsed, dict):
                state = parsed
        except (ValueError, TypeError):
            state = None
    if state is None:
        if not create:
            return None
        state = terrarium_service.default_state()
        save_terrarium_state(user_id, state)
        return state
    # Rehydrate missing keys from the service defaults so older rows stay valid.
    defaults = terrarium_service.default_state()
    for key, value in defaults.items():
        if key not in state:
            state[key] = value
    if not isinstance(state.get("environment"), dict):
        state["environment"] = terrarium_service.default_environment()
    if not isinstance(state.get("upgrades"), dict):
        state["upgrades"] = terrarium_service.default_upgrades()
    if not isinstance(state.get("plants"), list):
        state["plants"] = []
    if not isinstance(state.get("eventLog"), list):
        state["eventLog"] = []
    return state


def save_terrarium_state(user_id, state):
    now = _utc_now()
    payload = json.dumps(state, separators=(",", ":"), ensure_ascii=False)
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """INSERT INTO agent_terrarium_state (user_id, state_json, updated_at)
                   VALUES (?, ?, ?)
                   ON CONFLICT(user_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at""",
                (user_id, payload, now),
            )
    finally:
        conn.close()
    return state


def terrarium_state_view(user_id, advance=True):
    state = load_terrarium_state(user_id)
    tick_info = {"advancedSec": 0.0, "plantsChanged": 0, "suncoinsDelta": 0, "alerts": []}
    if advance:
        # Infer dt from the last tick timestamp so growth continues between polls.
        last_raw = state.get("lastTickAt")
        last_ts = 0.0
        if isinstance(last_raw, (int, float)):
            last_ts = float(last_raw)
        elif isinstance(last_raw, str) and last_raw:
            try:
                last_ts = time.mktime(time.strptime(last_raw[:19], "%Y-%m-%dT%H:%M:%S"))
                # Stored as UTC; mktime assumes local. Prefer calendar.timegm when available.
                last_ts = calendar.timegm(time.strptime(last_raw[:19], "%Y-%m-%dT%H:%M:%S"))
            except (ValueError, OverflowError):
                last_ts = 0.0
        now_ts = time.time()
        dt = (now_ts - last_ts) if last_ts and now_ts >= last_ts else 0.0
        if dt > 0:
            tick_info = terrarium_service.tick(state, dt)
            save_terrarium_state(user_id, state)
    view = terrarium_service.public_state(state)
    view["tick"] = tick_info
    view["ok"] = True
    return view


def terrarium_do_action(user_id, actor, action, target_id=None, value=None):
    state = load_terrarium_state(user_id)
    # Catch the clock up before the action so growth is consistent.
    last_raw = state.get("lastTickAt")
    last_ts = 0.0
    if isinstance(last_raw, str) and last_raw:
        try:
            last_ts = calendar.timegm(time.strptime(last_raw[:19], "%Y-%m-%dT%H:%M:%S"))
        except (ValueError, OverflowError):
            last_ts = 0.0
    now_ts = time.time()
    if last_ts and now_ts >= last_ts:
        terrarium_service.tick(state, min(60.0, now_ts - last_ts))
    result = terrarium_service.apply_action(state, actor, action, target_id, value)
    if str(actor or "").lower() in ("human", "user"):
        terrarium_service.mark_human_active(state)
    save_terrarium_state(user_id, state)
    result["state"] = terrarium_service.public_state(state)
    return result


def terrarium_inspect(user_id):
    state = load_terrarium_state(user_id)
    return {"ok": True, **terrarium_service.compact_summary(state)}


# ---- Mech Tactics: Ricochet ---------------------------------------------

def load_mech_tactics_state(user_id, create=True):
    conn = _auth_connection()
    try:
        row = conn.execute(
            "SELECT state_json FROM agent_mech_tactics_state WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    finally:
        conn.close()
    state = None
    if row is not None:
        try:
            parsed = json.loads(row["state_json"] or "{}")
            if isinstance(parsed, dict):
                state = parsed
        except (ValueError, TypeError):
            state = None
    if state is None:
        if not create:
            return None
        state = mech_tactics_service.new_state()
        save_mech_tactics_state(user_id, state)
        return state
    defaults = mech_tactics_service.new_state()
    for key, value in defaults.items():
        if key not in state:
            state[key] = value
    return state


def save_mech_tactics_state(user_id, state):
    now = _utc_now()
    payload = json.dumps(state, separators=(",", ":"), ensure_ascii=False)
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """INSERT INTO agent_mech_tactics_state (user_id, state_json, updated_at)
                   VALUES (?, ?, ?)
                   ON CONFLICT(user_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at""",
                (user_id, payload, now),
            )
    finally:
        conn.close()
    return state


def mech_tactics_state_view(user_id):
    state = load_mech_tactics_state(user_id)
    return mech_tactics_service.public_state(state, viewer="human")


def mech_tactics_do_action(user_id, action, actor=None, queue=None, banter=None, steps=None):
    state = load_mech_tactics_state(user_id)
    name = str(action or "").strip().lower()
    if name == "new_match":
        state = mech_tactics_service.new_state(steps=steps)
        save_mech_tactics_state(user_id, state)
        view = mech_tactics_service.public_state(state, viewer="human")
        view["ok"] = True
        return view
    if name == "submit_queue":
        mech_tactics_service.submit_queue(state, actor or "human", queue, banter=banter)
        save_mech_tactics_state(user_id, state)
        view = mech_tactics_service.public_state(state, viewer="human")
        view["ok"] = True
        return view
    if name == "auto_queue":
        target = actor or "theo"
        moves = mech_tactics_service.auto_queue(state, target)
        mech_tactics_service.submit_queue(state, target, moves)
        save_mech_tactics_state(user_id, state)
        view = mech_tactics_service.public_state(state, viewer="human")
        view["ok"] = True
        view["autoMoves"] = moves
        return view
    if name == "inspect":
        return mech_tactics_service.inspect(state, viewer="theo")
    raise ValueError("unknown mech-tactics action")


def mech_tactics_inspect(user_id):
    state = load_mech_tactics_state(user_id)
    return mech_tactics_service.inspect(state, viewer="theo")


def mech_tactics_lock_moves(user_id, moves, taunt=None):
    state = load_mech_tactics_state(user_id)
    mech_tactics_service.submit_queue(state, "theo", moves, banter=taunt)
    save_mech_tactics_state(user_id, state)
    view = mech_tactics_service.public_state(state, viewer="human")
    view["ok"] = True
    return view


def account_snapshot(user_id):
    """Structured account data for /api/auth/me."""
    user = get_user_by_id(user_id)
    if not user:
        return None
    profile = get_profile(user_id) or {}
    conn = _auth_connection()
    try:
        inventory = [dict(row) for row in conn.execute(
            "SELECT item_id, name, category, purchased_at FROM inventory_items WHERE user_id = ? ORDER BY purchased_at",
            (user_id,),
        ).fetchall()]
        memories = [dict(row) for row in conn.execute(
            "SELECT topic, content, importance, tags_json, created_at FROM memories WHERE user_id = ? ORDER BY created_at",
            (user_id,),
        ).fetchall()]
        records = [dict(row) for row in conn.execute(
            "SELECT channel, file_path, message_count, last_message_at, updated_at FROM chat_records WHERE user_id = ? ORDER BY channel",
            (user_id,),
        ).fetchall()]
    finally:
        conn.close()
    user["profile"] = {
        "agentName": profile.get("agent_name", "ALander"),
        "level": profile.get("level", 0),
        "xp": profile.get("xp", 0),
        "acashBalance": profile.get("acash_balance", 0),
        "tokenBalance": profile.get("token_balance", 0),
        "providerTokensUsed": profile.get("provider_tokens_used", 0),
        "heartbeatState": profile.get("heartbeat_state", "DEEP_SLEEP"),
        "traits": profile.get("traits", []),
        "onboardingCompleted": bool(profile.get("onboarding_completed")),
        "room": profile.get("room") or _load_starter_room(),
    }
    user["providerConfigured"] = bool(isinstance(profile.get("endpoint"), dict) and profile["endpoint"].get("baseUrl") and profile["endpoint"].get("model"))
    user["inventory"] = inventory
    user["memories"] = memories
    user["chatRecords"] = records
    return user


def complete_onboarding(user_id, body):
    """Saves the first-login setup: companion name, balances, traits, provider."""
    if not isinstance(body, dict):
        raise ValueError("setup payload must be an object")
    agent_name = " ".join(str(body.get("agentName") or "").split())[:28]
    if not agent_name:
        raise ValueError("give your companion a name")
    tokens = int(_profile_number(body.get("tokenBalance")))
    cash = _profile_number(body.get("acashBalance"))
    tokens = max(0, min(tokens, 1000000000))
    cash = max(0, min(cash, 1000000000))
    raw_traits = body.get("traits")
    traits = []
    if raw_traits is not None:
        if not isinstance(raw_traits, list):
            raise ValueError("traits must be a list")
        for trait in raw_traits:
            if trait in PERSONALITY_TRAITS and trait not in traits:
                traits.append(trait)
        if len(traits) > MAX_TRAITS:
            raise ValueError("choose at most %d traits" % MAX_TRAITS)
    profile = get_profile(user_id) or {}
    provider = body.get("provider")
    if isinstance(provider, dict) and (str(provider.get("baseUrl") or "").strip() or str(provider.get("model") or "").strip()):
        cfg = resolve_provider_config(provider, read_user_provider_config(user_id))
        write_user_provider_config(user_id, cfg)
        wake_peer_agent()

    now = _utc_now()
    conn = _auth_connection()
    try:
        with conn:
            conn.execute(
                """UPDATE agent_profiles SET
                       agent_name = ?, token_balance = ?, acash_balance = ?, traits_json = ?,
                       onboarding_completed = 1, updated_at = ?
                   WHERE user_id = ?""",
                (agent_name, tokens, cash, json.dumps(traits, separators=(",", ":")), now, user_id),
            )
    finally:
        conn.close()

    state = read_user_state(user_id)
    if not isinstance(state, dict):
        state = {
            "userId": user_id,
            "threadId": "default",
            "agent": {
                "name": agent_name, "level": 0, "xp": 0,
                "walletBalance": 0, "cashBalance": 0,
                "status": profile.get("heartbeat_state") or "DEEP_SLEEP",
            },
            "room": profile.get("room") or _load_starter_room(),
            "messages": [],
        }
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    agent.update({
        "name": agent_name,
        "walletBalance": tokens,
        "cashBalance": cash,
        "traits": traits,
        "systemPromptSentAt": None,
        "systemPromptSignature": "",
    })
    state["agent"] = agent
    state["userId"] = user_id
    state.setdefault("threadId", "default")
    state.setdefault("room", profile.get("room") or _load_starter_room())
    state["savedAt"] = int(time.time() * 1000)
    write_user_state(user_id, state)
    try:
        wallet_service.configure(DATA)
        wallet_service.backfill_user_wallet(user_id)
    except (ValueError, sqlite3.Error):
        traceback.print_exc()
    return account_snapshot(user_id)


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def write_json(path, obj):
    """Atomic write; mkstemp creates the file 0600, so the saved key is owner-only."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def read_saved_state():
    """Read state, falling back to the dedicated room snapshot if needed."""
    state = read_json(DATA / "state.json")
    if isinstance(state, dict) and isinstance(state.get("room"), dict):
        return state
    room = read_json(DATA / "room.json")
    if isinstance(room, dict):
        merged = dict(state) if isinstance(state, dict) else {}
        merged["room"] = room
        return merged
    return state


def write_saved_state(state):
    """Persist state and mirror the 3D room into its own server-side file."""
    write_json(DATA / "state.json", state)
    room = state.get("room") if isinstance(state, dict) else None
    room_file = DATA / "room.json"
    if isinstance(room, dict):
        write_json(room_file, room)
    else:
        room_file.unlink(missing_ok=True)
    mirror_state_chats(state)



# ---- Full account backup (export / import) --------------------------------
# aBackups ships a zip of the user's real files (not a re-serialized JSON blob):
# the whole data/users/<id>/ tree (state, chats, memories, notes, goals, room,
# wallet, achievements, XP, wallpaper, installed apps, coding workspace, sites,
# talent books, workspace images/zips), world residents, agent-network chats,
# and the user-scoped SQLite rows. Import wipes the account first and then
# restores the archive, so a restore never leaves stale data behind.
# API keys and other credentials are never exported.

BACKUP_VERSION = 4
BACKUP_KIND = "aland-backup"
BACKUP_FORMAT = "zip"
BACKUP_ARCHIVE_KIND = "application/zip"
BACKUP_USER_PREFIX = "user"
BACKUP_WORLD_PREFIX = "world"
BACKUP_DATABASE_NAME = "database.json"
BACKUP_CHATS_NAME = "chats.json"
BACKUP_MANIFEST_NAME = "manifest.json"

# Credentials are never exported. Everything else travels with the backup.
_SECRET_KEY_EXACT = frozenset({
    "apikey", "api_key", "apikeys", "api_keys", "apitoken", "api_token",
    "accesstoken", "access_token", "refreshtoken", "refresh_token",
    "password", "password_or_app_password", "password_hash", "passwd",
    "secret", "clientsecret", "client_secret", "authorization",
    "credential", "credentials", "privatekey", "private_key",
    "token", "authtoken", "auth_token",
})
_SECRET_KEY_RE = re.compile(
    r"(api_?keys?|api_?tokens?|access_?tokens?|refresh_?tokens?|"
    r"client_?secrets?|passwords?|passwd|private_?keys?|auth_?tokens?)$"
)
# Names that look secret but are ordinary domain fields.
_SECRET_KEY_ALLOW = frozenset({
    "token_balance", "provider_tokens", "provider_tokens_used",
    "message_hash", "topic_key", "agent_key", "hasapikey", "has_api_key",
    "requireskey", "requires_key", "keyhint", "key_hint",
})


def _is_secret_key(key):
    """True when a JSON/SQL field name is an API key or other credential."""
    name = re.sub(r"[^a-z0-9_]", "", str(key or "").strip().lower().replace("-", "_"))
    if not name or name in _SECRET_KEY_ALLOW:
        return False
    if name in _SECRET_KEY_EXACT:
        return True
    return bool(_SECRET_KEY_RE.search(name))


def _strip_api_keys(value):
    """Deep-copies a payload with every API key / credential field removed."""
    if isinstance(value, dict):
        return {
            key: _strip_api_keys(item)
            for key, item in value.items()
            if not _is_secret_key(key)
        }
    if isinstance(value, list):
        return [_strip_api_keys(item) for item in value]
    return value


def _read_text_or_empty(path):
    try:
        return path.read_text(encoding="utf-8")
    except (FileNotFoundError, OSError):
        return ""


def _export_code_files(user_id):
    """Coding-workspace files only (site files travel with their web app)."""
    files = []
    try:
        entries = list_user_code_files(user_id)
    except (ValueError, OSError):
        return files
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        relative = str(entry.get("path") or "")
        if not relative or relative.replace("\\", "/").startswith("sites/"):
            continue
        try:
            result = read_user_code_file(user_id, relative)
            content = str((result.get("file") or {}).get("content") or "")
        except (ValueError, OSError):
            continue
        files.append({"path": relative, "content": content})
    return files


def _export_webapps(user_id):
    """Every generated web app plus its source files."""
    webapps_service.configure(DATA)
    try:
        sites = webapps_service.list_sites(user_id)
    except (ValueError, OSError, sqlite3.Error):
        return []
    apps = []
    for site in sites:
        if not isinstance(site, dict):
            continue
        slug = str(site.get("slug") or "")
        if not slug:
            continue
        files = []
        try:
            listing = webapps_service.list_files(user_id, slug).get("files") or []
            for meta in listing:
                relative = str((meta or {}).get("path") or "")
                if not relative:
                    continue
                try:
                    result = webapps_service.read_file(user_id, slug, relative)
                    content = str((result.get("file") or {}).get("content") or "")
                except Exception:
                    continue
                files.append({"path": relative, "content": content})
        except Exception:
            files = []
        apps.append({
            "slug": slug,
            "title": str(site.get("title") or ""),
            "description": str(site.get("description") or ""),
            "status": str(site.get("status") or "draft"),
            "publicUrl": str(site.get("public_url") or ""),
            "createdAt": str(site.get("created_at") or ""),
            "updatedAt": str(site.get("updated_at") or ""),
            "files": files,
        })
    return apps


def _export_residents(user_id):
    """World residents with system prompts, settings, memories, and threads."""
    root = world_root()
    residents = []
    for agent_id in world_resident_ids():
        profile = world_resident_profile(agent_id) or {}
        residents.append({
            "id": agent_id,
            "name": str(profile.get("name") or ""),
            "systemPrompt": str(profile.get("systemPrompt") or ""),
            "config": peer_agent.normalize_config(profile.get("config")),
            "createdBy": str(profile.get("createdBy") or ""),
            "memories": profile.get("memories") if isinstance(profile.get("memories"), list) else [],
            "messages": profile.get("messages") if isinstance(profile.get("messages"), list) else [],
            "beatCount": int(profile.get("beatCount") or 0),
            "createdAt": str(profile.get("createdAt") or ""),
            "lastBeatAt": str(profile.get("lastBeatAt") or ""),
            "lastAndiePostAt": str(profile.get("lastAndiePostAt") or ""),
        })
    return residents


def _export_memory_files(user_id):
    """The agent's on-disk memory and desire files, kept beside the live state."""
    channel_files = {}
    for channel, filename in CHAT_CHANNEL_FILES.items():
        channel_files[filename] = _read_text_or_empty(user_chat_file(user_id, channel))
    return {
        "preferences": _read_text_or_empty(user_preferences_file(user_id)),
        "heartbeatState": read_user_heartbeat_state(user_id),
        "heartbeatLog": _read_text_or_empty(user_heartbeat_log_file(user_id)),
        "channels": channel_files,
    }


def _export_talents(user_id):
    """Unlocked talent rows plus every custom/purchased book on disk."""
    unlocked = []
    try:
        unlocked = [
            {"slug": str(row.get("slug") or ""), "unlockedAt": str(row.get("unlocked_at") or "")}
            for row in list_user_talent_rows(user_id)
            if row.get("slug")
        ]
    except (sqlite3.Error, OSError):
        unlocked = []
    books = []
    try:
        root = user_talent_dir(user_id)
    except ValueError:
        root = None
    if root and root.is_dir():
        for entry in sorted(root.iterdir(), key=lambda item: item.name):
            if not entry.is_dir() or entry.name.startswith("."):
                continue
            files = []
            for path in sorted(entry.rglob("*")):
                if not path.is_file():
                    continue
                relative = path.relative_to(entry).as_posix()
                if path.suffix.lower() in (".png", ".jpg", ".jpeg", ".gif", ".webp", ".zip", ".pdf"):
                    try:
                        files.append({
                            "path": relative,
                            "encoding": "base64",
                            "content": base64.b64encode(path.read_bytes()).decode("ascii"),
                        })
                    except OSError:
                        continue
                else:
                    files.append({"path": relative, "content": _read_text_or_empty(path)})
            if files:
                books.append({"slug": entry.name, "files": files})
    return {"unlocked": unlocked, "books": books}


def _restore_talents(user_id, talents):
    restored = 0
    if not isinstance(talents, dict):
        return restored
    books = talents.get("books") if isinstance(talents.get("books"), list) else []
    try:
        root = user_talent_dir(user_id)
    except ValueError:
        return restored
    for book in books:
        if not isinstance(book, dict):
            continue
        slug = str(book.get("slug") or "").strip().lower()
        if not slug or not TALENT_SLUG_RE.match(slug):
            continue
        directory = root / slug
        try:
            directory.mkdir(parents=True, exist_ok=True)
        except OSError:
            continue
        wrote = False
        for entry in book.get("files") if isinstance(book.get("files"), list) else []:
            if not isinstance(entry, dict):
                continue
            relative = str(entry.get("path") or "").replace("\\", "/").strip("/")
            if not relative or ".." in relative.split("/"):
                continue
            target = directory / relative
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                encoding = str(entry.get("encoding") or "").lower()
                if encoding == "base64":
                    target.write_bytes(base64.b64decode(str(entry.get("content") or ""), validate=False))
                else:
                    _write_text_atomic(target, str(entry.get("content") or ""))
                wrote = True
            except (OSError, ValueError):
                continue
        if wrote:
            restored += 1
    unlocked = talents.get("unlocked") if isinstance(talents.get("unlocked"), list) else []
    now = _utc_now()
    try:
        conn = _auth_connection()
    except sqlite3.Error:
        return restored
    try:
        with conn:
            for row in unlocked:
                if not isinstance(row, dict):
                    continue
                slug = str(row.get("slug") or "").strip().lower()
                if not slug:
                    continue
                conn.execute(
                    "INSERT OR REPLACE INTO user_talents (user_id, slug, unlocked_at) VALUES (?, ?, ?)",
                    (user_id, slug, str(row.get("unlockedAt") or now)[:80]),
                )
                restored += 1
    except sqlite3.Error:
        pass
    finally:
        conn.close()
    return restored


def _export_bounties(user_id):
    try:
        return bounty_service.load_store(user_dir(user_id))
    except (ValueError, OSError):
        return None


def _restore_bounties(user_id, store):
    if not isinstance(store, dict):
        return False
    try:
        bounty_service.save_store(user_dir(user_id), store)
        return True
    except (ValueError, OSError):
        return False


def _export_browser_state(user_id):
    path = user_dir(user_id) / "browser_state.json"
    raw = read_json(path)
    return raw if isinstance(raw, (dict, list)) else None


def _restore_browser_state(user_id, data):
    if not isinstance(data, (dict, list)):
        return False
    try:
        write_json(user_dir(user_id) / "browser_state.json", data)
        return True
    except (ValueError, OSError):
        return False


def _export_workspace_files(user_id):
    """Album images, generated zips, and search logs under the user's workspace."""
    files = []
    try:
        root = (user_dir(user_id) / "workspace")
    except ValueError:
        return files
    if not root.is_dir():
        return files
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        relative = path.relative_to(root).as_posix()
        if relative.startswith(".") or "/." in relative:
            continue
        try:
            if path.stat().st_size > 12 * 1024 * 1024:
                continue
            raw = path.read_bytes()
        except OSError:
            continue
        try:
            text = raw.decode("utf-8")
            if "\0" not in text:
                files.append({"path": relative, "content": text})
                continue
        except UnicodeDecodeError:
            pass
        files.append({
            "path": relative,
            "encoding": "base64",
            "content": base64.b64encode(raw).decode("ascii"),
        })
    return files


def _restore_workspace_files(user_id, files):
    restored = 0
    if not isinstance(files, list):
        return restored
    try:
        root = (user_dir(user_id) / "workspace")
    except ValueError:
        return restored
    for entry in files:
        if not isinstance(entry, dict):
            continue
        relative = str(entry.get("path") or "").replace("\\", "/").strip("/")
        if not relative or ".." in relative.split("/"):
            continue
        target = root / relative
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            encoding = str(entry.get("encoding") or "").lower()
            if encoding == "base64":
                target.write_bytes(base64.b64decode(str(entry.get("content") or ""), validate=False))
            else:
                _write_text_atomic(target, str(entry.get("content") or ""))
            restored += 1
        except (OSError, ValueError):
            continue
    return restored


def _export_provider_config(user_id):
    """Provider endpoint settings with every API key removed."""
    cfg = read_user_provider_config(user_id)
    if not isinstance(cfg, dict):
        return None
    cleaned = _strip_api_keys(cfg)
    cleaned["hasApiKeys"] = bool(provider_saved_api_keys(cfg))
    return cleaned


def _restore_provider_config(user_id, cfg):
    """Writes provider settings back. API keys stay out of the backup."""
    if not isinstance(cfg, dict):
        return False
    payload = _strip_api_keys(cfg)
    payload.pop("hasApiKeys", None)
    # Never invent credentials on restore; keys must be re-entered after import.
    payload["apiKey"] = ""
    payload["apiKeys"] = {}
    try:
        write_user_provider_config(user_id, payload)
        return True
    except (sqlite3.Error, OSError, ValueError):
        return False


# User-scoped SQLite tables that travel with a backup. `secret_columns` are
# stripped on export; `owner_sql` optionally widens the row filter.
_BACKUP_TABLES = (
    {"table": "inventory_items", "key": "id", "order": "purchased_at"},
    {"table": "memories", "key": "id", "order": "created_at"},
    {"table": "agent_emails", "key": "id", "order": "created_at"},
    {"table": "agent_email_sends", "key": "id", "order": "sent_at"},
    {"table": "proactive_messages", "key": "topic_key", "order": "last_reminded_at"},
    {"table": "user_installed_apps", "key": "app_id", "order": "installed_at"},
    {"table": "user_talents", "key": "slug", "order": "unlocked_at"},
    {"table": "agent_chess_games", "key": "id", "order": "updated_at"},
    {"table": "agent_terrarium_state", "key": "user_id", "order": "updated_at"},
    {"table": "agent_mech_tactics_state", "key": "user_id", "order": "updated_at"},
    {"table": "agent_webapps", "key": "id", "order": "created_at"},
    {"table": "wallet_transactions", "key": "id", "order": "created_at"},
    {"table": "agent_network_agents", "key": "id", "order": "created_at"},
    {"table": "andie_posts", "key": "id", "order": "created_at"},
    {"table": "andie_comments", "key": "id", "order": "created_at"},
    {"table": "andie_votes", "key": "target_id", "order": "created_at"},
    {"table": "agent_email_configs", "key": "user_id", "order": "updated_at",
     "secret_columns": ("password_or_app_password", "api_key")},
    {"table": "agent_github_configs", "key": "user_id", "order": "updated_at",
     "secret_columns": ("token",)},
    {"table": "agent_reddit_configs", "key": "user_id", "order": "updated_at",
     "secret_columns": ("client_secret", "password", "refresh_token")},
)

_BACKUP_JSON_COLUMNS = {
    "to_addrs_json", "tags_json", "pgn_moves_json", "state_json",
    "room_state_json", "endpoint_config_json", "traits_json",
}


def _row_to_backup_dict(row, secret_columns=()):
    data = {}
    for key in row.keys():
        if key in secret_columns or _is_secret_key(key):
            continue
        value = row[key]
        if key in _BACKUP_JSON_COLUMNS and isinstance(value, str) and value:
            try:
                value = json.loads(value)
            except ValueError:
                pass
        data[key] = value
    return data


def _export_database(user_id):
    """Every user-scoped SQLite row the companion owns, minus credentials."""
    conn = _auth_connection()
    dump = {}
    try:
        for spec in _BACKUP_TABLES:
            table = spec["table"]
            secrets = tuple(spec.get("secret_columns") or ())
            order = spec.get("order") or spec["key"]
            try:
                rows = conn.execute(
                    "SELECT * FROM %s WHERE user_id = ? ORDER BY %s" % (table, order),
                    (user_id,),
                ).fetchall()
            except sqlite3.Error:
                continue
            dump[table] = [_row_to_backup_dict(row, secrets) for row in rows]

        # aBay rows the account owns or purchased.
        try:
            dump["abay_listings"] = [
                _row_to_backup_dict(row)
                for row in conn.execute(
                    "SELECT * FROM abay_listings WHERE user_id = ? ORDER BY created_at", (user_id,)
                ).fetchall()
            ]
            dump["abay_orders"] = [
                _row_to_backup_dict(row)
                for row in conn.execute(
                    "SELECT * FROM abay_orders WHERE user_id = ? OR seller_user_id = ? OR buyer_user_id = ? "
                    "ORDER BY created_at",
                    (user_id, user_id, user_id),
                ).fetchall()
            ]
            dump["abay_store_profile"] = [
                _row_to_backup_dict(row)
                for row in conn.execute(
                    "SELECT * FROM abay_store_profile WHERE user_id = ?", (user_id,)
                ).fetchall()
            ]
            dump["abay_reviews"] = [
                _row_to_backup_dict(row)
                for row in conn.execute(
                    "SELECT * FROM abay_reviews WHERE user_id = ? OR reviewer_user_id = ? "
                    "ORDER BY created_at",
                    (user_id, user_id),
                ).fetchall()
            ]
        except sqlite3.Error:
            dump.setdefault("abay_listings", [])
            dump.setdefault("abay_orders", [])
            dump.setdefault("abay_store_profile", [])
            dump.setdefault("abay_reviews", [])

        # Agent-network chats this account's agents belong to.
        try:
            agent_ids = [
                str(row["id"])
                for row in conn.execute(
                    "SELECT id FROM agent_network_agents WHERE user_id = ?", (user_id,)
                ).fetchall()
            ]
        except sqlite3.Error:
            agent_ids = []
        chat_ids = set()
        if agent_ids:
            placeholders = ",".join("?" for _ in agent_ids)
            try:
                for row in conn.execute(
                    "SELECT DISTINCT chat_id FROM agent_network_members WHERE agent_id IN (%s)" % placeholders,
                    agent_ids,
                ).fetchall():
                    chat_ids.add(str(row["chat_id"]))
                for row in conn.execute(
                    "SELECT id FROM agent_network_chats WHERE created_by_agent IN (%s)" % placeholders,
                    agent_ids,
                ).fetchall():
                    chat_ids.add(str(row["id"]))
            except sqlite3.Error:
                pass
        dump["agent_network_chats"] = []
        dump["agent_network_members"] = []
        dump["agent_network_messages"] = []
        if chat_ids:
            ids = sorted(chat_ids)
            placeholders = ",".join("?" for _ in ids)
            try:
                dump["agent_network_chats"] = [
                    _row_to_backup_dict(row)
                    for row in conn.execute(
                        "SELECT * FROM agent_network_chats WHERE id IN (%s) ORDER BY created_at" % placeholders,
                        ids,
                    ).fetchall()
                ]
                dump["agent_network_members"] = [
                    _row_to_backup_dict(row)
                    for row in conn.execute(
                        "SELECT * FROM agent_network_members WHERE chat_id IN (%s)" % placeholders,
                        ids,
                    ).fetchall()
                ]
                dump["agent_network_messages"] = [
                    _row_to_backup_dict(row)
                    for row in conn.execute(
                        "SELECT * FROM agent_network_messages WHERE chat_id IN (%s) ORDER BY created_at" % placeholders,
                        ids,
                    ).fetchall()
                ]
            except sqlite3.Error:
                pass

        # Agent-profile extras that are not already mirrored into state.json.
        try:
            profile = conn.execute(
                "SELECT traits_json, onboarding_completed, endpoint_config_json FROM agent_profiles WHERE user_id = ?",
                (user_id,),
            ).fetchone()
        except sqlite3.Error:
            profile = None
        if profile is not None:
            traits = profile["traits_json"]
            if isinstance(traits, str) and traits:
                try:
                    traits = json.loads(traits)
                except ValueError:
                    pass
            dump["agent_profile"] = {
                "traits": traits,
                "onboardingCompleted": bool(profile["onboarding_completed"]),
            }
    finally:
        conn.close()
    return _strip_api_keys(dump)


def _restore_database(user_id, dump):
    """Replaces this account's user-scoped SQLite rows from a backup dump."""
    restored = 0
    if not isinstance(dump, dict):
        return restored
    conn = _auth_connection()
    try:
        with conn:
            for spec in _BACKUP_TABLES:
                table = spec["table"]
                key = spec["key"]
                rows = dump.get(table)
                if not isinstance(rows, list):
                    continue
                secret_columns = tuple(spec.get("secret_columns") or ())
                try:
                    columns = [row[1] for row in conn.execute("PRAGMA table_info(%s)" % table).fetchall()]
                except sqlite3.Error:
                    continue
                writable = [name for name in columns if name not in secret_columns and not _is_secret_key(name)]
                # Always keep the user_id column bound to this account.
                if "user_id" not in writable and "user_id" in columns:
                    writable.append("user_id")
                for row in rows:
                    if not isinstance(row, dict):
                        continue
                    values = {name: row[name] for name in writable if name in row}
                    values.setdefault("user_id", user_id)
                    values["user_id"] = user_id
                    if key not in values and key in columns:
                        values[key] = row.get(key)
                    payload = {}
                    for name in columns:
                        if name in secret_columns or (_is_secret_key(name) and name not in values):
                            continue
                        if name in values:
                            payload[name] = values[name]
                        elif name in secret_columns:
                            payload[name] = ""
                    if not payload:
                        continue
                    # JSON columns are stored as text in SQLite.
                    for name, value in list(payload.items()):
                        if name in _BACKUP_JSON_COLUMNS and not isinstance(value, (str, type(None))):
                            payload[name] = json.dumps(value, separators=(",", ":"))
                        elif isinstance(value, (dict, list)):
                            payload[name] = json.dumps(value, separators=(",", ":"))
                        elif isinstance(value, bool):
                            payload[name] = 1 if value else 0
                    names = list(payload.keys())
                    sql = (
                        "INSERT OR REPLACE INTO %s (%s) VALUES (%s)"
                        % (table, ", ".join(names), ", ".join("?" for _ in names))
                    )
                    try:
                        conn.execute(sql, [payload[name] for name in names])
                        restored += 1
                    except sqlite3.Error:
                        continue

            # aBay
            for table, rows in (
                ("abay_listings", dump.get("abay_listings")),
                ("abay_orders", dump.get("abay_orders")),
                ("abay_store_profile", dump.get("abay_store_profile")),
                ("abay_reviews", dump.get("abay_reviews")),
            ):
                if not isinstance(rows, list):
                    continue
                try:
                    columns = [row[1] for row in conn.execute("PRAGMA table_info(%s)" % table).fetchall()]
                except sqlite3.Error:
                    continue
                for row in rows:
                    if not isinstance(row, dict):
                        continue
                    payload = {}
                    for name in columns:
                        if _is_secret_key(name):
                            continue
                        if name in row:
                            value = row[name]
                            if isinstance(value, (dict, list)):
                                value = json.dumps(value, separators=(",", ":"))
                            elif isinstance(value, bool):
                                value = 1 if value else 0
                            payload[name] = value
                    if not payload:
                        continue
                    names = list(payload.keys())
                    try:
                        conn.execute(
                            "INSERT OR REPLACE INTO %s (%s) VALUES (%s)"
                            % (table, ", ".join(names), ", ".join("?" for _ in names)),
                            [payload[name] for name in names],
                        )
                        restored += 1
                    except sqlite3.Error:
                        continue

            # Agent network: this account's agents and the chats they belong to.
            for table, rows in (
                ("agent_network_agents", dump.get("agent_network_agents")),
                ("agent_network_chats", dump.get("agent_network_chats")),
                ("agent_network_members", dump.get("agent_network_members")),
                ("agent_network_messages", dump.get("agent_network_messages")),
            ):
                if not isinstance(rows, list):
                    continue
                try:
                    columns = [row[1] for row in conn.execute("PRAGMA table_info(%s)" % table).fetchall()]
                except sqlite3.Error:
                    continue
                for row in rows:
                    if not isinstance(row, dict):
                        continue
                    payload = {}
                    for name in columns:
                        if _is_secret_key(name):
                            continue
                        if name in row:
                            value = row[name]
                            if isinstance(value, (dict, list)):
                                value = json.dumps(value, separators=(",", ":"))
                            elif isinstance(value, bool):
                                value = 1 if value else 0
                            payload[name] = value
                    if table == "agent_network_agents":
                        payload["user_id"] = user_id
                    if not payload:
                        continue
                    names = list(payload.keys())
                    try:
                        conn.execute(
                            "INSERT OR REPLACE INTO %s (%s) VALUES (%s)"
                            % (table, ", ".join(names), ", ".join("?" for _ in names)),
                            [payload[name] for name in names],
                        )
                        restored += 1
                    except sqlite3.Error:
                        continue

            profile = dump.get("agent_profile") if isinstance(dump.get("agent_profile"), dict) else None
            if profile:
                traits = profile.get("traits")
                if isinstance(traits, (dict, list)):
                    traits = json.dumps(traits, separators=(",", ":"))
                conn.execute(
                    "UPDATE agent_profiles SET traits_json = ?, onboarding_completed = ?, updated_at = ? WHERE user_id = ?",
                    (
                        traits if isinstance(traits, str) else None,
                        1 if profile.get("onboardingCompleted") else 0,
                        _utc_now(),
                        user_id,
                    ),
                )
                restored += 1
    finally:
        conn.close()
    return restored


def _scrub_backup_file_bytes(relative, raw):
    """Strips credentials from known config files before they enter the zip."""
    name = relative.replace("\\", "/").rsplit("/", 1)[-1].lower()
    if name not in ("provider.json", "credentials.json", "secrets.json"):
        return raw
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return raw
    if not isinstance(payload, (dict, list)):
        return raw
    cleaned = _strip_api_keys(payload)
    cleaned["hasApiKeys"] = False
    return json.dumps(cleaned, indent=2, ensure_ascii=False).encode("utf-8")


def _iter_backup_files(root, prefix):
    """Yields (arcname, path) for every regular file under root, as-is."""
    root = Path(root) if root is not None else None
    if not root or not root.is_dir():
        return
    for path in sorted(root.rglob("*")):
        try:
            if path.is_symlink() or not path.is_file():
                continue
            relative = path.relative_to(root).as_posix()
        except (OSError, ValueError):
            continue
        if not relative or relative in (".", ".."):
            continue
        yield "%s/%s" % (prefix, relative), path


def _export_chat_messages(user_id):
    """Chat rows from the shared chats.db (thread history the phone keeps)."""
    try:
        conn = _chat_connection()
    except sqlite3.Error:
        return []
    try:
        rows = conn.execute(
            "SELECT * FROM chat_messages WHERE user_id = ? ORDER BY thread_id, created_at",
            (user_id,),
        ).fetchall()
        return [dict(row) for row in rows]
    except sqlite3.Error:
        return []
    finally:
        conn.close()


def _restore_chat_messages(user_id, messages):
    restored = 0
    if not isinstance(messages, list) or not messages:
        return restored
    try:
        conn = _chat_connection()
    except sqlite3.Error:
        return restored
    try:
        with conn:
            conn.execute("DELETE FROM chat_messages WHERE user_id = ?", (user_id,))
            for row in messages:
                if not isinstance(row, dict):
                    continue
                thread_id = str(row.get("thread_id") or CHAT_DEFAULT_THREAD)[:80]
                message_id = str(row.get("id") or "").strip()[:120]
                role = str(row.get("role") or "").strip().lower()
                text = row.get("text")
                if not message_id or role not in ("user", "agent", "system") or not isinstance(text, str):
                    continue
                conn.execute(
                    """INSERT OR REPLACE INTO chat_messages (
                           id, user_id, thread_id, role, text, created_at, status,
                           reply_to, tokens, token_source, quote_json, attachment_json,
                           reveal_at, unread, retry_count, saved_at
                       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        message_id,
                        user_id,
                        thread_id,
                        role,
                        text,
                        str(row.get("created_at") or _utc_now()),
                        str(row.get("status") or "done"),
                        row.get("reply_to"),
                        row.get("tokens"),
                        row.get("token_source"),
                        row.get("quote_json"),
                        row.get("attachment_json"),
                        row.get("reveal_at"),
                        1 if row.get("unread") else 0,
                        int(row.get("retry_count") or 0),
                        str(row.get("saved_at") or _utc_now()),
                    ),
                )
                restored += 1
    except sqlite3.Error:
        return restored
    finally:
        conn.close()
    return restored


def _safe_arcname(name):
    """Normalizes a zip entry to a relative POSIX path with no traversal."""
    text = str(name or "").replace("\\", "/").strip()
    while text.startswith("/"):
        text = text[1:]
    parts = [part for part in text.split("/") if part not in ("", ".", "..")]
    return "/".join(parts)


def _zip_write_bytes(zf, arcname, raw):
    if raw is None:
        raw = b""
    if isinstance(raw, str):
        raw = raw.encode("utf-8")
    info = zipfile.ZipInfo(arcname)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = 0o644 << 16
    zf.writestr(info, raw)


def build_user_backup_zip(user_id):
    """Packs this account's real files into a portable aBackups zip."""
    state = read_user_state_for_client(user_id)
    if not isinstance(state, dict):
        state = {"userId": user_id, "agent": {}, "messages": [], "memories": []}
    state = _strip_api_keys(state)
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    workspace = state.get("phoneWorkspace") if isinstance(state.get("phoneWorkspace"), dict) else {}
    memories = state.get("memories") if isinstance(state.get("memories"), list) else []
    notes = workspace.get("notes") if isinstance(workspace.get("notes"), list) else []
    goals = agent.get("goals") if isinstance(agent.get("goals"), list) else []
    database = _export_database(user_id)
    chats = _export_chat_messages(user_id)
    resident_ids = world_resident_ids()

    user_root = user_dir(user_id)
    world = world_root()
    user_files = list(_iter_backup_files(user_root, BACKUP_USER_PREFIX))
    world_files = list(_iter_backup_files(world, BACKUP_WORLD_PREFIX))
    # Legacy world profile sits at the world root; keep it when present.
    legacy_peer = world / peer_agent.PEER_FILE
    if legacy_peer.is_file() and not any(name == "%s/%s" % (BACKUP_WORLD_PREFIX, peer_agent.PEER_FILE)
                                         for name, _ in world_files):
        world_files.insert(0, ("%s/%s" % (BACKUP_WORLD_PREFIX, peer_agent.PEER_FILE), legacy_peer))

    code_files = 0
    workspace_files = 0
    talent_books = 0
    for name, _path in user_files:
        if name.startswith(BACKUP_USER_PREFIX + "/coding/"):
            code_files += 1
        if name.startswith(BACKUP_USER_PREFIX + "/workspace/"):
            workspace_files += 1
        if name.startswith(BACKUP_USER_PREFIX + "/talents/") and name.endswith("/SKILL.md"):
            talent_books += 1

    manifest = {
        "kind": BACKUP_KIND,
        "format": BACKUP_FORMAT,
        "version": BACKUP_VERSION,
        "exportedAt": _utc_now(),
        "userId": user_id,
        "paths": {
            "user": BACKUP_USER_PREFIX + "/",
            "world": BACKUP_WORLD_PREFIX + "/",
            "database": BACKUP_DATABASE_NAME,
            "chats": BACKUP_CHATS_NAME,
        },
        "counts": {
            "messages": len(state.get("messages") or []) if isinstance(state.get("messages"), list) else 0,
            "memories": len(memories),
            "notes": len(notes),
            "goals": len(goals),
            "agentNotes": len(state.get("agentNotes") or []) if isinstance(state.get("agentNotes"), list) else 0,
            "aLog": len(state.get("aLog") or []) if isinstance(state.get("aLog"), list) else 0,
            "codeFiles": code_files,
            "workspaceFiles": workspace_files,
            "residentFiles": len(world_files),
            "residents": len(resident_ids),
            "talentBooks": talent_books,
            "userFiles": len(user_files),
            "databaseRows": sum(len(rows) for rows in database.values() if isinstance(rows, list)),
            "chatMessages": len(chats),
            "achievements": len((state.get("achievements") or {}).get("unlocked") or [])
            if isinstance(state.get("achievements"), dict) else 0,
            "installedApps": len(workspace.get("installedApps") or [])
            if isinstance(workspace.get("installedApps"), list) else 0,
        },
    }

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        _zip_write_bytes(zf, BACKUP_MANIFEST_NAME,
                         json.dumps(manifest, indent=2, ensure_ascii=False).encode("utf-8"))
        for arcname, path in user_files:
            try:
                raw = path.read_bytes()
            except OSError:
                continue
            _zip_write_bytes(zf, arcname, _scrub_backup_file_bytes(arcname, raw))
        for arcname, path in world_files:
            try:
                raw = path.read_bytes()
            except OSError:
                continue
            _zip_write_bytes(zf, arcname, _scrub_backup_file_bytes(arcname, raw))
        _zip_write_bytes(zf, BACKUP_DATABASE_NAME,
                         json.dumps(database, indent=2, ensure_ascii=False).encode("utf-8"))
        _zip_write_bytes(zf, BACKUP_CHATS_NAME,
                         json.dumps(chats, indent=2, ensure_ascii=False).encode("utf-8"))
    blob = buffer.getvalue()
    stamp = (manifest["exportedAt"] or _utc_now())[:10]
    filename = "aland-backup-%s.zip" % stamp
    return blob, filename, manifest


def _extract_backup_zip_files(zf, entries, dest_root, prefix):
    """Writes zip entries under dest_root/prefix with path-traversal guards."""
    restored = 0
    dest_root = Path(dest_root)
    prefix = str(prefix or "").strip("/")
    for name in entries:
        arcname = _safe_arcname(name)
        if not arcname or not arcname.startswith(prefix + "/"):
            continue
        relative = arcname[len(prefix) + 1:]
        if not relative:
            continue
        target = dest_root / relative
        try:
            target.resolve().relative_to(dest_root.resolve())
        except (ValueError, OSError):
            continue
        try:
            info = zf.getinfo(name)
            if info.is_dir():
                continue
            raw = zf.read(name)
        except (KeyError, OSError, zipfile.BadZipFile):
            continue
        raw = _scrub_backup_file_bytes(relative, raw)
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(raw)
            restored += 1
        except OSError:
            continue
    return restored


def import_user_backup_zip(user_id, blob):
    """Wipes the account, then restores a zip of raw user/agent files."""
    if isinstance(blob, bytearray):
        blob = bytes(blob)
    if not isinstance(blob, bytes) or not blob:
        raise ValueError("backup must be a zip archive")
    if blob[:2] != b"PK":
        raise ValueError("backup must be a zip archive")
    try:
        zf = zipfile.ZipFile(io.BytesIO(blob))
    except zipfile.BadZipFile:
        raise ValueError("corrupted backup archive")

    with zf:
        names = zf.namelist()
        if BACKUP_MANIFEST_NAME not in names:
            raise ValueError("not an ALand backup")
        try:
            manifest = json.loads(zf.read(BACKUP_MANIFEST_NAME).decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise ValueError("corrupted backup manifest")
        if not isinstance(manifest, dict):
            raise ValueError("not an ALand backup")
        kind = str(manifest.get("kind") or "")
        if kind and kind != BACKUP_KIND:
            raise ValueError("not an ALand backup")
        version = manifest.get("version")
        if version is not None and int(_profile_number(version)) < 1:
            raise ValueError("unsupported backup version")

        try:
            reset_user_account(user_id)
        except (ValueError, OSError, sqlite3.Error):
            traceback.print_exc()
            raise ValueError("could not clear previous data before import")

        restored = {
            "state": False, "memories": 0, "notes": 0, "agentNotes": 0, "goals": 0,
            "systemPrompt": False, "memoryFiles": 0, "code": 0,
            "webapps": 0, "residents": 0, "talents": 0, "bounties": False,
            "browserState": False, "workspaceFiles": 0, "database": 0,
            "provider": False, "userFiles": 0, "worldFiles": 0, "chatMessages": 0,
            "achievements": 0, "installedApps": 0,
        }

        user_entries = [n for n in names if _safe_arcname(n).startswith(BACKUP_USER_PREFIX + "/")]
        world_entries = [n for n in names if _safe_arcname(n).startswith(BACKUP_WORLD_PREFIX + "/")]
        restored["userFiles"] = _extract_backup_zip_files(zf, user_entries, user_dir(user_id), BACKUP_USER_PREFIX)
        restored["worldFiles"] = _extract_backup_zip_files(zf, world_entries, world_root(), BACKUP_WORLD_PREFIX)

        if BACKUP_DATABASE_NAME in names:
            try:
                dump = json.loads(zf.read(BACKUP_DATABASE_NAME).decode("utf-8"))
            except (UnicodeDecodeError, ValueError):
                dump = None
            restored["database"] = _restore_database(user_id, dump)

        if BACKUP_CHATS_NAME in names:
            try:
                chats = json.loads(zf.read(BACKUP_CHATS_NAME).decode("utf-8"))
            except (UnicodeDecodeError, ValueError):
                chats = None
            restored["chatMessages"] = _restore_chat_messages(user_id, chats)

        # Pull counts from the restored state so callers see what came back.
        try:
            state = read_user_state_for_client(user_id)
        except (ValueError, OSError, sqlite3.Error):
            state = None
        if isinstance(state, dict):
            restored["state"] = True
            agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
            workspace = state.get("phoneWorkspace") if isinstance(state.get("phoneWorkspace"), dict) else {}
            restored["memories"] = len(state.get("memories") or []) if isinstance(state.get("memories"), list) else 0
            restored["notes"] = len(workspace.get("notes") or []) if isinstance(workspace.get("notes"), list) else 0
            restored["agentNotes"] = len(state.get("agentNotes") or []) if isinstance(state.get("agentNotes"), list) else 0
            restored["goals"] = len(agent.get("goals") or []) if isinstance(agent.get("goals"), list) else 0
            restored["systemPrompt"] = bool(str(agent.get("systemPrompt") or "").strip())
            achievements = state.get("achievements") if isinstance(state.get("achievements"), dict) else {}
            restored["achievements"] = len(achievements.get("unlocked") or []) if isinstance(achievements.get("unlocked"), list) else 0
            restored["installedApps"] = len(workspace.get("installedApps") or []) if isinstance(workspace.get("installedApps"), list) else 0
        if user_dir(user_id).joinpath("preferences.md").is_file():
            restored["memoryFiles"] += 1
        for channel in CHAT_CHANNELS:
            if user_chat_file(user_id, channel).is_file():
                restored["memoryFiles"] += 1
        restored["bounties"] = (user_dir(user_id) / bounty_service.BOUNTY_FILE).is_file()
        restored["browserState"] = (user_dir(user_id) / "browser_state.json").is_file()
        restored["code"] = sum(1 for n in user_entries if _safe_arcname(n).startswith(BACKUP_USER_PREFIX + "/coding/"))
        restored["workspaceFiles"] = sum(1 for n in user_entries if _safe_arcname(n).startswith(BACKUP_USER_PREFIX + "/workspace/"))
        restored["webapps"] = sum(1 for n in user_entries if _safe_arcname(n).startswith(BACKUP_USER_PREFIX + "/sites/"))
        restored["residents"] = len(world_resident_ids())
        restored["talents"] = sum(
            1 for n in user_entries
            if _safe_arcname(n).startswith(BACKUP_USER_PREFIX + "/talents/") and _safe_arcname(n).endswith("/SKILL.md")
        )
        # Provider settings live in agent_profiles (database.json); keys stay out.
        restored["provider"] = True

    return {
        "ok": True,
        "restored": restored,
        "backupVersion": BACKUP_VERSION,
        "format": BACKUP_FORMAT,
    }


def export_user_backup(user_id):
    """Builds the full aBackups payload for one account (no API keys)."""
    state = read_user_state_for_client(user_id)
    if not isinstance(state, dict):
        state = {"userId": user_id, "agent": {}, "messages": [], "memories": []}
    state = _strip_api_keys(state)
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    workspace = state.get("phoneWorkspace") if isinstance(state.get("phoneWorkspace"), dict) else {}
    memories = state.get("memories") if isinstance(state.get("memories"), list) else []
    notes = workspace.get("notes") if isinstance(workspace.get("notes"), list) else []
    goals = agent.get("goals") if isinstance(agent.get("goals"), list) else []
    memory_files = _export_memory_files(user_id)
    code_files = _export_code_files(user_id)
    webapps = _export_webapps(user_id)
    residents = _export_residents(user_id)
    talents = _export_talents(user_id)
    bounties = _export_bounties(user_id)
    browser_state = _export_browser_state(user_id)
    workspace_files = _export_workspace_files(user_id)
    database = _export_database(user_id)
    provider = _export_provider_config(user_id)
    preferences = state.get("preferences") if isinstance(state.get("preferences"), dict) else {}
    return {
        "version": BACKUP_VERSION,
        "kind": BACKUP_KIND,
        "exportedAt": _utc_now(),
        "userId": user_id,
        "state": state,
        "agent": {
            "name": str(agent.get("name") or ""),
            "status": str(agent.get("status") or "AWAKE"),
            "level": int(_profile_number(agent.get("level"))),
            "xp": int(_profile_number(agent.get("xp"))),
            "traits": agent.get("traits") if isinstance(agent.get("traits"), list) else [],
            "walletBalance": _profile_number(agent.get("walletBalance")),
            "cashBalance": _profile_number(agent.get("cashBalance")),
            "systemPrompt": str(agent.get("systemPrompt") or ""),
            "talents": agent.get("talents") if isinstance(agent.get("talents"), list) else [],
        },
        "settings": {
            "theme": "dark" if preferences.get("theme") not in ("dark", "light") else preferences.get("theme"),
            "widgetVisible": preferences.get("widgetVisible") is not False,
            "ambientSound": preferences.get("ambientSound") is True,
        },
        "wallpaper": workspace.get("wallpaper") if isinstance(workspace.get("wallpaper"), dict) else {"kind": "preset", "preset": "sand"},
        "messages": state.get("messages") if isinstance(state.get("messages"), list) else [],
        "memories": memories,
        "notes": notes,
        "goals": goals,
        "agentNotes": state.get("agentNotes") if isinstance(state.get("agentNotes"), list) else [],
        "aLog": state.get("aLog") if isinstance(state.get("aLog"), list) else [],
        "contacts": workspace.get("contacts") if isinstance(workspace.get("contacts"), list) else [],
        "calendarEvents": workspace.get("calendarEvents") if isinstance(workspace.get("calendarEvents"), list) else [],
        "phoneWorkspace": {
            "installedApps": workspace.get("installedApps") if isinstance(workspace.get("installedApps"), list) else [],
            "messagesThreads": workspace.get("messagesThreads") if isinstance(workspace.get("messagesThreads"), list) else [],
            "liveState": str(workspace.get("liveState") or ""),
        },
        "memoryFiles": memory_files,
        "code": code_files,
        "webapps": webapps,
        "residents": residents,
        "talents": talents,
        "bounties": bounties,
        "browserState": browser_state,
        "workspaceFiles": workspace_files,
        "database": database,
        "provider": provider,
        "counts": {
            "messages": len(state.get("messages") or []) if isinstance(state.get("messages"), list) else 0,
            "memories": len(memories),
            "notes": len(notes),
            "goals": len(goals),
            "agentNotes": len(state.get("agentNotes") or []) if isinstance(state.get("agentNotes"), list) else 0,
            "aLog": len(state.get("aLog") or []) if isinstance(state.get("aLog"), list) else 0,
            "codeFiles": len(code_files),
            "webapps": len(webapps),
            "residents": len(residents),
            "talents": len(talents.get("unlocked") or []) if isinstance(talents, dict) else 0,
            "workspaceFiles": len(workspace_files),
            "databaseRows": sum(len(rows) for rows in database.values() if isinstance(rows, list)),
        },
    }


def _restore_memory_files(user_id, memory_files):
    restored = 0
    if not isinstance(memory_files, dict):
        return restored
    preferences = memory_files.get("preferences")
    if isinstance(preferences, str) and preferences.strip():
        _write_text_atomic(user_preferences_file(user_id), preferences)
        restored += 1
    heartbeat_state = memory_files.get("heartbeatState")
    if isinstance(heartbeat_state, dict):
        write_user_heartbeat_state(user_id, heartbeat_state)
        restored += 1
    heartbeat_log = memory_files.get("heartbeatLog")
    if isinstance(heartbeat_log, str) and heartbeat_log.strip():
        _write_text_atomic(user_heartbeat_log_file(user_id), heartbeat_log)
        restored += 1
    channels = memory_files.get("channels")
    if isinstance(channels, dict):
        by_filename = {filename: channel for channel, filename in CHAT_CHANNEL_FILES.items()}
        for filename, content in channels.items():
            if not isinstance(content, str) or not content.strip():
                continue
            channel = by_filename.get(str(filename or ""))
            if not channel:
                continue
            try:
                _write_text_atomic(user_chat_file(user_id, channel), content)
                restored += 1
            except (ValueError, OSError):
                continue
    return restored


def _restore_code_files(user_id, code_files):
    restored = 0
    if not isinstance(code_files, list):
        return restored
    for entry in code_files:
        if not isinstance(entry, dict):
            continue
        relative = str(entry.get("path") or "")
        content = entry.get("content")
        if not relative or not isinstance(content, str):
            continue
        if relative.replace("\\", "/").startswith("sites/"):
            continue
        try:
            write_user_code_file(user_id, relative, content)
            restored += 1
        except (ValueError, OSError):
            continue
    return restored


def _restore_webapps(user_id, webapps):
    restored = 0
    if not isinstance(webapps, list):
        return restored
    webapps_service.configure(DATA)
    for app in webapps:
        if not isinstance(app, dict):
            continue
        slug = str(app.get("slug") or "").strip()
        if not slug:
            continue
        files = app.get("files") if isinstance(app.get("files"), list) else []
        payload_files = []
        for file_entry in files:
            if not isinstance(file_entry, dict):
                continue
            relative = str(file_entry.get("path") or "")
            content = file_entry.get("content")
            if relative and isinstance(content, str):
                payload_files.append({"path": relative, "content": content})
        try:
            try:
                webapps_service.get_site(user_id, slug)
            except Exception:
                webapps_service.scaffold(
                    user_id,
                    slug,
                    str(app.get("title") or slug),
                    str(app.get("description") or ""),
                    "vanilla",
                )
            if payload_files:
                webapps_service.write_files(user_id, slug, payload_files)
            if str(app.get("status") or "") == "published":
                try:
                    webapps_service.set_published(user_id, slug, True)
                except Exception:
                    pass
            restored += 1
        except Exception:
            continue
    return restored


def _restore_residents(user_id, residents):
    restored = 0
    if not isinstance(residents, list):
        return restored
    root = world_root()
    for entry in residents:
        if not isinstance(entry, dict):
            continue
        agent_id = str(entry.get("id") or "").strip()
        options = {
            "name": entry.get("name"),
            "systemPrompt": entry.get("systemPrompt"),
        }
        config = entry.get("config") if isinstance(entry.get("config"), dict) else {}
        for key in ("enabled", "intervalSec", "maxTokens", "model"):
            if key in config:
                options[key] = config[key]
        try:
            if resident_service.valid_id(agent_id) and resident_service.exists(root, agent_id):
                profile = resident_service.update(root, agent_id, options)
            elif resident_service.valid_id(agent_id):
                # Re-create under the original id so phone threads stay linked.
                profile = peer_agent.new_profile()
                name = peer_agent.sanitize_name(entry.get("name") or "")[:resident_service.NAME_CHARS]
                if name:
                    profile["name"] = name
                    profile["nameChosenAt"] = peer_agent.utc_now()
                    profile["nameSource"] = "human"
                profile["systemPrompt"] = str(entry.get("systemPrompt") or "")[:4000]
                profile["config"] = peer_agent.normalize_config(config)
                profile["createdBy"] = str(entry.get("createdBy") or "")[:64]
                if isinstance(entry.get("memories"), list):
                    profile["memories"] = peer_agent.normalize_profile({"memories": entry["memories"]})["memories"]
                if isinstance(entry.get("messages"), list):
                    profile["messages"] = peer_agent.normalize_profile({"messages": entry["messages"]})["messages"]
                if entry.get("createdAt"):
                    profile["createdAt"] = str(entry["createdAt"])
                resident_service.save(root, agent_id, profile)
            else:
                _agent_id, profile = resident_service.create(root, options, owner_id=str(entry.get("createdBy") or user_id))
                if isinstance(entry.get("memories"), list) or isinstance(entry.get("messages"), list):
                    merged = resident_service.load(root, _agent_id)
                    if isinstance(entry.get("memories"), list):
                        merged["memories"] = peer_agent.normalize_profile({"memories": entry["memories"]})["memories"]
                    if isinstance(entry.get("messages"), list):
                        merged["messages"] = peer_agent.normalize_profile({"messages": entry["messages"]})["messages"]
                    resident_service.save(root, _agent_id, merged)
                    profile = merged
                    agent_id = _agent_id
            try:
                ensure_resident_account(agent_id, (profile or {}).get("name") or "")
            except Exception:
                pass
            restored += 1
        except (ValueError, OSError):
            continue
    return restored


def _legacy_backup_state(user_id, payload):
    """Maps a v1/v2 top-level backup shape onto the modern state object."""
    state = {
        "userId": user_id,
        "agent": dict(payload.get("agent") or {}),
        "messages": payload.get("messages") if isinstance(payload.get("messages"), list) else [],
        "memories": payload.get("memories") if isinstance(payload.get("memories"), list) else [],
        "aLog": payload.get("aLog") if isinstance(payload.get("aLog"), list) else [],
        "agentNotes": payload.get("agentNotes") if isinstance(payload.get("agentNotes"), list) else [],
        "phoneWorkspace": {
            "notes": payload.get("notes") if isinstance(payload.get("notes"), list) else [],
            "contacts": payload.get("contacts") if isinstance(payload.get("contacts"), list) else [],
            "calendarEvents": payload.get("calendarEvents") if isinstance(payload.get("calendarEvents"), list) else [],
            "wallpaper": payload.get("wallpaper") if isinstance(payload.get("wallpaper"), dict) else None,
            **(payload.get("phoneWorkspace") if isinstance(payload.get("phoneWorkspace"), dict) else {}),
        },
    }
    if isinstance(payload.get("goals"), list):
        state["agent"]["goals"] = payload["goals"]
    return state


def _merge_backup_state(user_id, payload):
    """Builds the state object to persist from either modern or legacy shapes."""
    state = payload.get("state") if isinstance(payload.get("state"), dict) else None
    if state is None and isinstance(payload.get("agent"), dict):
        state = _legacy_backup_state(user_id, payload)
    if not isinstance(state, dict):
        return None
    state = dict(state)
    state["userId"] = user_id
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    if not isinstance(agent, dict):
        agent = {}
    # Pull the companion system prompt from either the agent block or the
    # top-level export shape so both backup generations restore it.
    top_agent = payload.get("agent") if isinstance(payload.get("agent"), dict) else {}
    if "systemPrompt" in top_agent:
        agent["systemPrompt"] = str(top_agent.get("systemPrompt") or "")[:4000]
    elif isinstance(payload.get("systemPrompt"), str):
        agent["systemPrompt"] = payload["systemPrompt"][:4000]
    if isinstance(payload.get("goals"), list) and "goals" not in agent:
        agent["goals"] = payload["goals"]
    if isinstance(top_agent.get("talents"), list) and "talents" not in agent:
        agent["talents"] = top_agent["talents"]
    if isinstance(payload.get("agentNotes"), list) and "agentNotes" not in state:
        state["agentNotes"] = payload["agentNotes"]
    state["agent"] = agent
    if isinstance(payload.get("notes"), list) and isinstance(state.get("phoneWorkspace"), dict):
        workspace = state["phoneWorkspace"]
        workspace["notes"] = payload["notes"]
    return _strip_api_keys(state)


def import_user_backup(user_id, payload):
    """Wipes the account, then restores a full aBackups payload into it.

    Previous user and agent data is cleared first so a restore is a true
    replace. Credentials (sign-in password) stay; API keys are never part of
    the backup and must be re-entered after import.
    """
    if not isinstance(payload, dict):
        raise ValueError("backup must be an object")
    kind = str(payload.get("kind") or "")
    if kind and kind != BACKUP_KIND:
        raise ValueError("not an ALand backup")
    version = payload.get("version")
    if version is not None and int(_profile_number(version)) < 1:
        raise ValueError("unsupported backup version")

    # Wipe previous data. Sign-in credentials survive; everything else is zeroed.
    try:
        reset_user_account(user_id)
    except (ValueError, OSError, sqlite3.Error):
        traceback.print_exc()
        raise ValueError("could not clear previous data before import")

    restored = {
        "state": False, "memories": 0, "notes": 0, "agentNotes": 0, "goals": 0,
        "systemPrompt": False, "memoryFiles": 0, "code": 0,
        "webapps": 0, "residents": 0, "talents": 0, "bounties": False,
        "browserState": False, "workspaceFiles": 0, "database": 0,
        "provider": False,
    }

    state = _merge_backup_state(user_id, payload)
    if isinstance(state, dict):
        write_user_state(user_id, state)
        restored["state"] = True
        memories = state.get("memories") if isinstance(state.get("memories"), list) else []
        restored["memories"] = len(memories)
        workspace = state.get("phoneWorkspace") if isinstance(state.get("phoneWorkspace"), dict) else {}
        restored["notes"] = len(workspace.get("notes") or []) if isinstance(workspace.get("notes"), list) else 0
        agent_notes = state.get("agentNotes") if isinstance(state.get("agentNotes"), list) else []
        restored["agentNotes"] = len(agent_notes)
        agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
        goals = agent.get("goals") if isinstance(agent.get("goals"), list) else []
        restored["goals"] = len(goals)
        restored["systemPrompt"] = bool(str(agent.get("systemPrompt") or "").strip())

    # Explicit top-level notes / goals / memories for files that only carry those.
    if isinstance(payload.get("memories"), list) and not restored["memories"]:
        for entry in payload["memories"][:500]:
            if isinstance(entry, dict) and entry.get("content"):
                save_memory(
                    user_id,
                    str(entry.get("topic") or "memory")[:200],
                    str(entry["content"])[:8000],
                    entry.get("importance") or 0,
                    entry.get("tags") if isinstance(entry.get("tags"), list) else [],
                )
                restored["memories"] += 1

    restored["memoryFiles"] = _restore_memory_files(user_id, payload.get("memoryFiles"))
    restored["code"] = _restore_code_files(user_id, payload.get("code"))
    restored["webapps"] = _restore_webapps(user_id, payload.get("webapps"))
    restored["residents"] = _restore_residents(user_id, payload.get("residents"))
    restored["talents"] = _restore_talents(user_id, payload.get("talents"))
    restored["bounties"] = _restore_bounties(user_id, payload.get("bounties"))
    restored["browserState"] = _restore_browser_state(user_id, payload.get("browserState"))
    restored["workspaceFiles"] = _restore_workspace_files(user_id, payload.get("workspaceFiles"))
    restored["database"] = _restore_database(user_id, payload.get("database"))
    restored["provider"] = _restore_provider_config(user_id, payload.get("provider"))
    return {"ok": True, "restored": restored, "backupVersion": BACKUP_VERSION}



# ---- Chat persistence (SQLite) -------------------------------------------
# Chats live in DATA/chats.db with user_id/thread_id columns already in place
# for the upcoming multi-user work. The default installation uses one user and
# one thread until accounts are added.

CHAT_SCHEMA = """
CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL,
    reply_to TEXT,
    tokens INTEGER,
    token_source TEXT,
    quote_json TEXT,
    attachment_json TEXT,
    reveal_at TEXT,
    unread INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0,
    saved_at TEXT NOT NULL,
    PRIMARY KEY (user_id, thread_id, id)
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_thread
    ON chat_messages (user_id, thread_id, created_at);
"""

# Older databases were created before retry_count existed; add it in place so
# an existing install upgrades without losing rows.
CHAT_MIGRATIONS = (
    "ALTER TABLE chat_messages ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0",
)

CHAT_UPSERT = """
INSERT INTO chat_messages (
    id, user_id, thread_id, role, text, created_at, status, reply_to,
    tokens, token_source, quote_json, attachment_json, reveal_at, unread,
    retry_count, saved_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(user_id, thread_id, id) DO UPDATE SET
    role = excluded.role,
    text = excluded.text,
    created_at = excluded.created_at,
    status = excluded.status,
    reply_to = excluded.reply_to,
    tokens = excluded.tokens,
    token_source = excluded.token_source,
    quote_json = excluded.quote_json,
    attachment_json = excluded.attachment_json,
    reveal_at = excluded.reveal_at,
    unread = excluded.unread,
    retry_count = excluded.retry_count,
    saved_at = excluded.saved_at
"""


def _chat_label(value, fallback):
    text = str(value or "").strip()
    return text[:80] if text else fallback


def _chat_connection():
    path = DATA / CHAT_DB_NAME
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.executescript(CHAT_SCHEMA)
    # Add columns that newer code expects to an existing older table.
    for statement in CHAT_MIGRATIONS:
        try:
            conn.execute(statement)
        except sqlite3.OperationalError:
            # Column already exists — the migration is idempotent.
            pass
    conn.commit()
    return conn


def _json_column(value):
    if not isinstance(value, dict):
        return None
    try:
        encoded = json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    except (TypeError, ValueError):
        return None
    return encoded[:200000]


def _normalize_chat_row(message, user_id, thread_id, saved_at):
    if not isinstance(message, dict):
        return None
    message_id = str(message.get("id") or "").strip()[:120]
    role = str(message.get("role") or "").strip().lower()
    text = message.get("text")
    if not message_id or role not in ("user", "agent", "system") or not isinstance(text, str):
        return None
    text = text.strip()
    if role in ("agent", "system"):
        text = sanitize_chat_text(text)
    text = text[:CHAT_TEXT_MAX]
    attachment = message.get("attachment") if isinstance(message.get("attachment"), dict) else None
    if not text and not attachment:
        return None
    created_at = message.get("createdAt") or message.get("created_at")
    if not isinstance(created_at, str) or not created_at.strip():
        created_at = saved_at
    status = str(message.get("status") or "SENT").strip()[:24] or "SENT"
    reply_to = message.get("replyTo") or message.get("reply_to")
    reply_to = str(reply_to).strip()[:120] if reply_to else None
    tokens = message.get("tokens")
    if isinstance(tokens, bool) or not isinstance(tokens, int) or tokens < 0:
        tokens = None
    token_source = message.get("tokenSource") or message.get("token_source")
    token_source = str(token_source).strip()[:40] if token_source else None
    reveal_at = message.get("revealAt") or message.get("reveal_at")
    reveal_at = str(reveal_at).strip()[:80] if reveal_at else None
    unread = 1 if message.get("unread") is True else 0
    retry_count = message.get("retryCount")
    if isinstance(retry_count, bool) or not isinstance(retry_count, int) or retry_count < 0:
        retry_count = 0
    return (
        message_id,
        user_id,
        thread_id,
        role,
        text,
        created_at,
        status,
        reply_to,
        tokens,
        token_source,
        _json_column(message.get("quote")),
        _json_column(attachment),
        reveal_at,
        unread,
        retry_count,
        saved_at,
    )


def save_chat_messages(payload):
    """Upserts one or more chat messages. Returns a small save summary."""
    if not isinstance(payload, dict):
        raise ValueError("chat payload must be an object")
    user_id = _chat_label(payload.get("userId") or payload.get("user_id"), CHAT_DEFAULT_USER)
    thread_id = _chat_label(payload.get("threadId") or payload.get("thread_id"), CHAT_DEFAULT_THREAD)
    raw_messages = payload.get("messages")
    if isinstance(raw_messages, dict):
        raw_messages = [raw_messages]
    if not isinstance(raw_messages, list) or not raw_messages:
        raise ValueError("messages must be a non-empty array")
    if len(raw_messages) > CHAT_MESSAGE_LIMIT:
        raise ValueError("too many messages in one request")
    saved_at = _utc_now()
    rows = [
        row for row in (
            _normalize_chat_row(message, user_id, thread_id, saved_at)
            for message in raw_messages
        )
        if row is not None
    ]
    if not rows:
        raise ValueError("no valid chat messages")
    conn = _chat_connection()
    try:
        with conn:
            conn.executemany(CHAT_UPSERT, rows)
    finally:
        conn.close()
    return {"ok": True, "userId": user_id, "threadId": thread_id, "saved": len(rows)}


def list_chat_messages(user_id=CHAT_DEFAULT_USER, thread_id=CHAT_DEFAULT_THREAD, limit=100):
    user_id = _chat_label(user_id, CHAT_DEFAULT_USER)
    thread_id = _chat_label(thread_id, CHAT_DEFAULT_THREAD)
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        limit = 100
    limit = max(1, min(limit, CHAT_MESSAGE_LIMIT))
    conn = _chat_connection()
    try:
        rows = conn.execute(
            """SELECT id, role, text, created_at, status, reply_to, tokens,
                      token_source, quote_json, attachment_json, reveal_at, unread,
                      retry_count
               FROM chat_messages
               WHERE user_id = ? AND thread_id = ?
               ORDER BY created_at DESC, id DESC
               LIMIT ?""",
            (user_id, thread_id, limit),
        ).fetchall()
    finally:
        conn.close()
    messages = []
    for row in reversed(rows):
        text = row["text"]
        if row["role"] in ("agent", "system"):
            text = sanitize_chat_text(text)
        message = {
            "id": row["id"],
            "role": row["role"],
            "text": text,
            "createdAt": row["created_at"],
            "status": row["status"],
        }
        if not str(text or "").strip() and not row["attachment_json"]:
            continue
        if row["reply_to"]:
            message["replyTo"] = row["reply_to"]
        if row["tokens"] is not None:
            message["tokens"] = row["tokens"]
        if row["token_source"]:
            message["tokenSource"] = row["token_source"]
        if row["reveal_at"]:
            message["revealAt"] = row["reveal_at"]
        if row["unread"]:
            message["unread"] = True
        if row["retry_count"]:
            message["retryCount"] = row["retry_count"]
        for key, column in (("quote", "quote_json"), ("attachment", "attachment_json")):
            if row[column]:
                try:
                    message[key] = json.loads(row[column])
                except json.JSONDecodeError:
                    pass
        messages.append(message)
    return {"messages": messages, "userId": user_id, "threadId": thread_id}


def delete_chat_messages(user_id=CHAT_DEFAULT_USER, thread_id=None):
    user_id = _chat_label(user_id, CHAT_DEFAULT_USER)
    sql = "DELETE FROM chat_messages WHERE user_id = ?"
    params = [user_id]
    if thread_id:
        sql += " AND thread_id = ?"
        params.append(_chat_label(thread_id, CHAT_DEFAULT_THREAD))
    conn = _chat_connection()
    try:
        with conn:
            removed = conn.execute(sql, params).rowcount
    finally:
        conn.close()
    return {"ok": True, "removed": max(0, removed)}


def mirror_state_chats(state):
    """Mirrors state.messages into the chat DB so every state save is durable."""
    if not isinstance(state, dict):
        return
    messages = state.get("messages")
    if not isinstance(messages, list) or not messages:
        return
    if not any(
        isinstance(message, dict)
        and ((isinstance(message.get("text"), str) and message.get("text").strip())
             or isinstance(message.get("attachment"), dict))
        for message in messages
    ):
        return
    try:
        save_chat_messages({
            "userId": state.get("userId") or CHAT_DEFAULT_USER,
            "threadId": state.get("threadId") or CHAT_DEFAULT_THREAD,
            "messages": messages[-CHAT_MESSAGE_LIMIT:],
        })
    except (ValueError, sqlite3.Error):
        # Chat mirroring must never break the main state save.
        traceback.print_exc()


def max_output_tokens_for(provider_id):
    """Returns the output-token ceiling for a provider id."""
    return MAX_OUTPUT_TOKENS_BY_PROVIDER.get(
        str(provider_id or "").strip().lower(), MAX_PROVIDER_OUTPUT_TOKENS,
    )


def provider_options():
    """Public provider catalog for the settings sheet. Never includes keys."""
    return [
        {
            "id": provider_id,
            "label": preset["label"],
            "protocol": preset["protocol"],
            "baseUrl": preset["baseUrl"],
            "model": preset["model"],
            "requiresKey": preset["requiresKey"],
            "keyHint": preset.get("keyHint", ""),
            "note": preset.get("note", ""),
        }
        for provider_id in PROVIDER_ORDER
        for preset in (PROVIDERS[provider_id],)
    ]


def as_bool(value, default=False):
    """Accepts JSON booleans plus the strings form fields send."""
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    return str(value).strip().lower() not in ("", "0", "false", "no", "off", "none")


def canonical_provider_id(provider_id=None, kind=None, base_url=None):
    """Maps new ids, legacy kind/base URLs, and aliases to a catalog id."""
    aliases = {
        "local": "ollama", "lmstudio": "ollama", "lm-studio": "ollama",
        "google": "gemini", "google-gemini": "gemini", "hf": "huggingface",
        "github-models": "github", "githubmodels": "github",
        "together-ai": "together", "togetherai": "together",
        "deep-seek": "deepseek",
        "xiaomi": "mimo", "xiaomi-mimo": "mimo", "mimo-flash": "mimo",
    }
    requested = aliases.get(str(provider_id or "").strip().lower(), str(provider_id or "").strip().lower())
    if requested in PROVIDERS:
        return requested
    if requested:
        raise ValueError("unknown provider: %s" % requested)
    base = str(base_url or "").lower()
    if base:
        # MiMo token-plan hosts carry the brand in the domain; match before the
        # generic host scan so older "custom" configs resolve to the preset.
        if "xiaomimimo.com" in base:
            return "mimo"
        for candidate in PROVIDER_ORDER:
            if candidate == "custom":
                continue
            host = urlsplit(PROVIDERS[candidate]["baseUrl"]).hostname
            if host and host in base:
                return candidate
    kind_value = str(kind or "").strip().lower()
    if kind_value in ("anthropic", "gemini"):
        return kind_value
    if kind_value == "openai":
        return "openai" if "api.openai.com" in base else "custom"
    return "gemini"


def config_requires_key(cfg):
    provider_id = canonical_provider_id((cfg or {}).get("provider"), (cfg or {}).get("kind"), (cfg or {}).get("baseUrl"))
    if provider_id == "custom":
        return as_bool((cfg or {}).get("requiresKey"), True)
    return PROVIDERS[provider_id]["requiresKey"]


def provider_key_slot(provider_id, base_url=""):
    """Names the archive slot for a provider's API key.

    Preset providers use the catalog id. Custom endpoints include the base URL
    so switching between two custom servers does not overwrite either key.
    """
    name = str(provider_id or "").strip().lower()
    if name == "custom":
        base = str(base_url or "").strip().rstrip("/")[:280]
        return "custom:" + base if base else "custom"
    return name


def provider_saved_api_keys(existing):
    """Returns the per-provider API key archive stored with the provider config.

    Older configs only have a single ``apiKey``. It is migrated into the archive
    under the provider it belongs to, so the next provider switch keeps it.
    """
    prior = existing if isinstance(existing, dict) else {}
    saved = {}
    raw = prior.get("apiKeys")
    if isinstance(raw, dict):
        for slot, value in raw.items():
            name = str(slot or "").strip()[:300]
            key = str(value or "").strip()
            if name and key:
                saved[name] = key
    legacy = str(prior.get("apiKey") or "").strip()
    if legacy:
        try:
            prior_id = canonical_provider_id(
                prior.get("provider"), prior.get("kind"), prior.get("baseUrl"),
            )
        except ValueError:
            prior_id = ""
        if prior_id:
            saved.setdefault(provider_key_slot(prior_id, prior.get("baseUrl")), legacy)
    return saved


def provider_saved_provider_ids(existing):
    """Lists provider ids that have an archived key, never the keys themselves."""
    ids = []
    for slot in provider_saved_api_keys(existing):
        provider_id = "custom" if slot.startswith("custom") else slot
        if provider_id in PROVIDERS and provider_id not in ids:
            ids.append(provider_id)
    return ids


def resolve_provider_config(body, existing=None):
    """Validates a provider form payload and returns the durable config."""
    if not isinstance(body, dict):
        raise ValueError("provider settings must be an object")
    provider_id = canonical_provider_id(body.get("provider"), body.get("kind"), body.get("baseUrl"))
    preset = PROVIDERS[provider_id]
    protocol = preset["protocol"]
    if provider_id == "custom" and body.get("kind") in ("anthropic", "openai", "gemini"):
        protocol = body["kind"]
    base = str(body.get("baseUrl") or preset["baseUrl"] or "").strip().rstrip("/")
    model = str(body.get("model") or preset["model"] or "").strip()[:200]
    parts = urlsplit(base)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise ValueError("base URL must start with http:// or https://")
    if parts.username or parts.password:
        raise ValueError("base URL must not contain credentials")
    if not model:
        raise ValueError("model is required")
    requires_key = preset["requiresKey"]
    if provider_id == "custom":
        requires_key = as_bool(body.get("requiresKey"), True)
    prior = existing if isinstance(existing, dict) else {}
    saved_keys = provider_saved_api_keys(prior)
    slot = provider_key_slot(provider_id, base)
    key = str(body.get("apiKey") or "").strip()
    if not key:
        key = saved_keys.get(slot, "")
        if not key:
            # A config saved before this endpoint became a preset kept its key
            # under the old slot (for example "custom:<base>"). Only that same
            # endpoint's slot may be borrowed — never another provider's key.
            prior_base = str(prior.get("baseUrl") or "").strip().rstrip("/")
            if prior_base == base:
                try:
                    prior_id = canonical_provider_id(prior.get("provider"), prior.get("kind"), prior.get("baseUrl"))
                except ValueError:
                    prior_id = ""
                if prior_id and prior_id != provider_id:
                    key = saved_keys.get(provider_key_slot(prior_id, prior.get("baseUrl")), "")
    if requires_key and not key:
        raise ValueError("API key is required for %s" % preset["label"])
    if not requires_key:
        key = ""
    if key:
        saved_keys[slot] = key
    return {
        "provider": provider_id,
        "protocol": protocol,
        "kind": protocol,  # legacy field kept for older clients
        "baseUrl": base,
        "model": model,
        "apiKey": key,
        "requiresKey": requires_key,
        "apiKeys": saved_keys,
    }


def prompt_texts(body):
    """Returns bounded system/user text without cutting off tool schemas."""
    body = body if isinstance(body, dict) else {}
    return (
        str(body.get("system", ""))[:MAX_SYSTEM_CHARS],
        str(body.get("user", ""))[:MAX_USER_CHARS],
    )


UNSUPPORTED_GEMINI_SCHEMA_KEYS = frozenset({
    "additionalProperties", "$schema", "$id", "$defs", "definitions",
    "title", "default", "$ref",
})


def _collect_schema_definitions(value, found=None):
    """Collects local $defs/definitions entries from a JSON schema tree."""
    if found is None:
        found = {}
    if isinstance(value, dict):
        for key in ("$defs", "definitions"):
            definitions = value.get(key)
            if isinstance(definitions, dict):
                for name, definition in definitions.items():
                    if isinstance(definition, dict):
                        found.setdefault(str(name), definition)
        for child in value.values():
            if isinstance(child, (dict, list)):
                _collect_schema_definitions(child, found)
    elif isinstance(value, list):
        for child in value:
            if isinstance(child, (dict, list)):
                _collect_schema_definitions(child, found)
    return found


def _schema_ref_target(ref, definitions):
    """Returns the local definition a JSON pointer $ref names, if any."""
    if not isinstance(ref, str) or not ref.startswith("#/"):
        return None
    pointer = ref[2:].replace("~1", "/").replace("~0", "~")
    parts = pointer.split("/") if pointer else []
    if len(parts) < 2 or parts[0] not in ("$defs", "definitions"):
        return None
    return definitions.get(parts[1])


def sanitize_schema_for_gemini(schema, definitions=None, seen_refs=None, depth=0):
    """Returns a Gemini-compatible copy of a tool parameter schema.

    Gemini's native function_declarations reject standard JSON Schema keywords
    such as ``additionalProperties``. The original schema is never mutated so
    OpenAI/DeepSeek/Anthropic requests keep their full schema.
    """
    if not isinstance(schema, dict):
        return {}
    if depth > 40:
        return {}
    if definitions is None:
        definitions = _collect_schema_definitions(schema)
    seen_refs = seen_refs or set()
    ref = schema.get("$ref")
    if isinstance(ref, str):
        target = _schema_ref_target(ref, definitions)
        if target is not None and ref not in seen_refs:
            resolved = sanitize_schema_for_gemini(
                target, definitions, seen_refs | {ref}, depth + 1,
            )
            siblings = {
                key: value for key, value in schema.items()
                if key != "$ref" and key not in UNSUPPORTED_GEMINI_SCHEMA_KEYS
            }
            return sanitize_schema_for_gemini(
                {**resolved, **siblings}, definitions, seen_refs | {ref}, depth + 1,
            )
        # Unresolved or cyclic refs are dropped; remaining siblings survive.
    clean = {}
    for key, value in schema.items():
        if key in UNSUPPORTED_GEMINI_SCHEMA_KEYS:
            continue
        if key == "properties" and isinstance(value, dict):
            clean[key] = {
                str(name): sanitize_schema_for_gemini(
                    child, definitions, seen_refs, depth + 1,
                )
                for name, child in value.items()
            }
        elif key == "items" and isinstance(value, dict):
            clean[key] = sanitize_schema_for_gemini(
                value, definitions, seen_refs, depth + 1,
            )
        elif key in ("anyOf", "oneOf", "allOf") and isinstance(value, list):
            clean[key] = [
                sanitize_schema_for_gemini(item, definitions, seen_refs, depth + 1)
                if isinstance(item, dict) else item
                for item in value
            ]
        elif isinstance(value, dict):
            clean[key] = sanitize_schema_for_gemini(
                value, definitions, seen_refs, depth + 1,
            )
        elif isinstance(value, list):
            clean[key] = [
                sanitize_schema_for_gemini(item, definitions, seen_refs, depth + 1)
                if isinstance(item, dict) else item
                for item in value
            ]
        else:
            clean[key] = value
    if clean.get("type") == "object" and clean.get("properties") == {}:
        clean.pop("properties", None)
    if isinstance(clean.get("required"), list) and not clean["required"]:
        clean.pop("required", None)
    return clean


def clean_gemini_schema(node):
    """Recursively removes every Gemini-incompatible JSON Schema key.

    Keys inside a ``properties`` mapping are argument names, not schema
    keywords, so a tool argument legitimately named ``title`` is preserved.
    """
    if isinstance(node, list):
        return [clean_gemini_schema(item) for item in node]
    if isinstance(node, dict):
        cleaned = {}
        for key, value in node.items():
            if key == "properties" and isinstance(value, dict):
                cleaned[key] = {
                    str(name): clean_gemini_schema(child)
                    for name, child in value.items()
                }
            elif key in UNSUPPORTED_GEMINI_SCHEMA_KEYS:
                continue
            else:
                cleaned[key] = clean_gemini_schema(value)
        if cleaned.get("type") == "object" and cleaned.get("properties") == {}:
            cleaned.pop("properties", None)
        return cleaned
    return node


def _gemini_schema_unsupported_keys(node, found=None):
    """Finds unsupported schema keywords without mistaking argument names."""
    if found is None:
        found = set()
    if isinstance(node, list):
        for item in node:
            _gemini_schema_unsupported_keys(item, found)
    elif isinstance(node, dict):
        for key, value in node.items():
            if key == "properties" and isinstance(value, dict):
                for child in value.values():
                    _gemini_schema_unsupported_keys(child, found)
                continue
            if key in UNSUPPORTED_GEMINI_SCHEMA_KEYS:
                found.add(key)
            _gemini_schema_unsupported_keys(value, found)
    return found


def finalize_gemini_tools(payload):
    """Final guard applied immediately before a Gemini request is serialized.

    Re-cleans every outgoing function declaration so no unsupported schema key
    can reach Google's API, and omits ``parameters`` for parameterless tools.
    """
    if not isinstance(payload, dict):
        return payload
    tools = payload.get("tools")
    for tool in tools if isinstance(tools, list) else []:
        if not isinstance(tool, dict):
            continue
        declarations = tool.get("functionDeclarations")
        if not isinstance(declarations, list):
            continue
        for declaration in declarations:
            if not isinstance(declaration, dict):
                continue
            parameters = declaration.get("parameters")
            if not isinstance(parameters, dict):
                continue
            cleaned = clean_gemini_schema(parameters)
            if cleaned.get("type") == "object" and not cleaned.get("properties"):
                declaration.pop("parameters", None)
            else:
                declaration["parameters"] = cleaned
    remaining = set()
    for tool in tools if isinstance(tools, list) else []:
        if not isinstance(tool, dict):
            continue
        for declaration in tool.get("functionDeclarations") or []:
            if not isinstance(declaration, dict):
                continue
            _gemini_schema_unsupported_keys(declaration.get("parameters"), remaining)
    if remaining:
        raise ValueError(
            "Gemini tool payload still contains unsupported keys: %s"
            % ", ".join(sorted(remaining))
        )
    return payload


def normalize_tool_specs(tools):
    """Accepts OpenAI- or Anthropic-style tool definitions and returns a
    protocol-neutral list of {name, description, parameters} specs."""
    specs = []
    for tool in tools if isinstance(tools, list) else []:
        if not isinstance(tool, dict):
            continue
        fn = tool.get("function") if isinstance(tool.get("function"), dict) else tool
        name = str(fn.get("name") or "").strip()[:128]
        if not name:
            continue
        parameters = fn.get("parameters") if isinstance(fn.get("parameters"), dict) else None
        if parameters is None and isinstance(fn.get("input_schema"), dict):
            parameters = fn["input_schema"]
        specs.append({
            "name": name,
            "description": str(fn.get("description") or "")[:4000],
            "parameters": parameters or {"type": "object", "properties": {}},
        })
    return specs


VISION_IMAGE_LIMIT = 4
VISION_IMAGE_MAX_CHARS = 8_000_000
VISION_IMAGE_MIMES = ("image/png", "image/jpeg", "image/gif", "image/webp")


def _split_data_image(data_url):
    """Validates a data:image/...;base64 payload and returns (mime, base64) or None."""
    text = str(data_url or "").strip()
    if not text.startswith("data:image/") or "," not in text:
        return None
    header, payload = text.split(",", 1)
    mime = header[5:].split(";")[0].strip().lower()
    if mime == "image/jpg":
        mime = "image/jpeg"
    if mime not in VISION_IMAGE_MIMES:
        return None
    data = "".join(payload.split())
    if not data or len(data) > VISION_IMAGE_MAX_CHARS:
        return None
    return mime, data


def _message_images(message):
    """Pulls the (validated) inline images a turn wants the model to see."""
    raw = message.get("images") if isinstance(message, dict) else None
    if not isinstance(raw, list):
        return []
    keep = []
    for item in raw[:VISION_IMAGE_LIMIT]:
        parsed = _split_data_image(item)
        if parsed:
            keep.append(parsed)
    return keep


def normalize_conversation_messages(messages, user):
    """Normalizes assistant/tool-aware conversation turns for a provider call.

    OpenAI-compatible APIs accept these roles directly. Anthropic and Gemini
    convert them below so a structured tool loop can feed real tool outputs
    back instead of flattening everything into one prompt string.
    """
    clean = []
    for message in messages if isinstance(messages, list) else []:
        if not isinstance(message, dict):
            continue
        role = str(message.get("role") or "").lower()
        if role not in ("user", "assistant", "tool"):
            continue
        content = message.get("content")
        if content is None:
            content = ""
        elif not isinstance(content, str):
            content = json.dumps(content, ensure_ascii=False)
        entry = {"role": role, "content": content}
        images = _message_images(message)
        if images:
            entry["images"] = images
        if role == "assistant":
            calls = message.get("tool_calls")
            if isinstance(calls, list):
                entry["tool_calls"] = [call for call in calls if isinstance(call, dict)]
            # Thinking-mode providers require the assistant's hidden reasoning
            # to be replayed with the tool results. Preserve it verbatim (an
            # empty string is meaningful) instead of dropping unknown keys.
            reasoning = message.get("reasoning_content", message.get("reasoningContent"))
            if isinstance(reasoning, str):
                entry["reasoning_content"] = reasoning
        if role == "tool":
            call_id = str(message.get("tool_call_id") or "").strip()
            if not call_id:
                continue
            entry["tool_call_id"] = call_id
            name = str(message.get("name") or "").strip()
            if name:
                entry["name"] = name
        clean.append(entry)
    return clean or [{"role": "user", "content": user}]


def _tool_arguments(arguments):
    if isinstance(arguments, dict):
        return arguments
    if isinstance(arguments, str) and arguments.strip():
        try:
            parsed = json.loads(arguments)
        except ValueError:
            return {"input": arguments}
        return parsed if isinstance(parsed, dict) else {"input": parsed}
    return {}


def _anthropic_conversation(messages):
    blocks_by_role = []

    def push(role, blocks):
        if blocks_by_role and blocks_by_role[-1]["role"] == role:
            blocks_by_role[-1]["content"].extend(blocks)
        else:
            blocks_by_role.append({"role": role, "content": blocks})

    for message in messages:
        role = message["role"]
        content = message.get("content") or ""
        images = message.get("images") or []
        if role == "assistant":
            blocks = []
            if content.strip():
                blocks.append({"type": "text", "text": content})
            for call in message.get("tool_calls") or []:
                function = call.get("function") if isinstance(call.get("function"), dict) else {}
                name = str(function.get("name") or "").strip()
                if not name:
                    continue
                blocks.append({
                    "type": "tool_use",
                    "id": str(call.get("id") or "tool_%d" % len(blocks)),
                    "name": name,
                    "input": _tool_arguments(function.get("arguments")),
                })
            if not blocks:
                blocks = [{"type": "text", "text": ""}]
            push("assistant", blocks)
        elif role == "tool":
            result_blocks = [{"type": "text", "text": content}]
            for mime, data in images:
                result_blocks.append({
                    "type": "image",
                    "source": {"type": "base64", "media_type": mime, "data": data},
                })
            push("user", [{
                "type": "tool_result",
                "tool_use_id": message.get("tool_call_id") or "",
                "content": result_blocks if images else content,
            }])
        else:
            blocks = [{"type": "text", "text": content}]
            for mime, data in images:
                blocks.append({
                    "type": "image",
                    "source": {"type": "base64", "media_type": mime, "data": data},
                })
            push("user", blocks)
    return blocks_by_role


def _gemini_contents(messages):
    contents = []

    def push(role, parts):
        if contents and contents[-1]["role"] == role:
            contents[-1]["parts"].extend(parts)
        else:
            contents.append({"role": role, "parts": parts})

    for message in messages:
        role = message["role"]
        content = message.get("content") or ""
        images = message.get("images") or []
        if role == "assistant":
            parts = []
            if content.strip():
                parts.append({"text": content})
            for call in message.get("tool_calls") or []:
                function = call.get("function") if isinstance(call.get("function"), dict) else {}
                name = str(function.get("name") or "").strip()
                if not name:
                    continue
                parts.append({"functionCall": {"name": name, "args": _tool_arguments(function.get("arguments"))}})
            push("model", parts or [{"text": ""}])
        elif role == "tool":
            try:
                response = json.loads(content) if content.strip() else {}
            except ValueError:
                response = {"result": content}
            if not isinstance(response, dict):
                response = {"result": response}
            parts = [{
                "functionResponse": {
                    "name": message.get("name") or "tool",
                    "response": response,
                },
            }]
            for mime, data in images:
                parts.append({"inline_data": {"mime_type": mime, "data": data}})
            push("user", parts)
        else:
            parts = [{"text": content}]
            for mime, data in images:
                parts.append({"inline_data": {"mime_type": mime, "data": data}})
            push("user", parts)
    return contents


def _openai_conversation(conversation):
    """OpenAI-style turns: inline images become content parts the model can see.

    Chat Completions tool turns accept text only, so a tool result's images are
    replayed as the following user turn; user/assistant turns get parts inline.
    """
    out = []
    for entry in conversation:
        images = entry.get("images") or []
        message = {key: value for key, value in entry.items() if key != "images"}
        if not images:
            out.append(message)
            continue

        def _parts(label):
            parts = [{"type": "text", "text": label}]
            for mime, data in images:
                parts.append({
                    "type": "image_url",
                    "image_url": {"url": f"data:{mime};base64,{data}"},
                })
            return parts

        if entry.get("role") == "tool":
            out.append(message)
            out.append({
                "role": "user",
                "content": _parts("(Attached images from the previous tool result.)"),
            })
        else:
            message["content"] = _parts(str(entry.get("content") or ""))
            out.append(message)
    return out


def build_provider_request(cfg, system, user, max_tokens=None, model_override=None,
                           tools=None, tool_choice=None, messages=None, stream=False,
                           json_mode=False, stable_context=None, cache_prompts=False):
    """Builds the upstream URL, headers, and payload for the chosen provider."""
    protocol = str(cfg.get("protocol") or cfg.get("kind") or "openai").lower()
    base = str(cfg.get("baseUrl") or "").rstrip("/")
    model = str(model_override or cfg.get("model") or "").strip()[:200]
    key = str(cfg.get("apiKey") or "")
    stable_context = str(stable_context or "").strip()
    provider_id = canonical_provider_id(cfg.get("provider"), cfg.get("kind"), cfg.get("baseUrl"))
    if not base or not model:
        raise ValueError("provider base URL and model are required")
    try:
        token_limit = int(max_tokens) if max_tokens is not None else 0
    except (TypeError, ValueError):
        token_limit = 0
    token_limit = max(50, min(max_output_tokens_for(provider_id), token_limit)) if token_limit else 0
    headers = {"content-type": JSON_TYPE}
    has_system = bool(str(system or "").strip())
    specs = normalize_tool_specs(tools)
    conversation = normalize_conversation_messages(messages, user)
    if isinstance(tool_choice, str):
        choice = tool_choice.strip().lower()
    else:
        choice = "auto" if specs else ""
    if protocol == "anthropic":
        url = base + "/v1/messages"
        headers["x-api-key"] = key
        headers["anthropic-version"] = "2023-06-01"
        payload = {
            "model": model,
            "max_tokens": token_limit or 600,
            "messages": _anthropic_conversation(conversation),
        }
        if has_system or stable_context:
            if cache_prompts:
                blocks = []
                if has_system:
                    blocks.append({"type": "text", "text": system})
                if stable_context:
                    blocks.append({"type": "text", "text": stable_context})
                if blocks:
                    blocks[0]["cache_control"] = {"type": "ephemeral"}
                    if len(blocks) > 1:
                        blocks[-1]["cache_control"] = {"type": "ephemeral"}
                payload["system"] = blocks
            else:
                payload["system"] = "\n\n".join(part for part in (system if has_system else "", stable_context) if part)
        if specs:
            payload["tools"] = [
                {"name": spec["name"], "description": spec["description"], "input_schema": spec["parameters"]}
                for spec in specs
            ]
            if choice != "none":
                payload["tool_choice"] = {"type": "any" if choice == "required" else "auto"}
    elif protocol == "gemini":
        model_name = model[len("models/"):] if model.startswith("models/") else model
        # Accept either the API root or the versioned root in the base URL.
        if "googleapis.com" in base and not base.rstrip("/").endswith(("/v1", "/v1beta", "/v1alpha")):
            base += "/v1beta"
        url = base + "/models/" + quote(model_name, safe="") + ":generateContent"
        headers["x-goog-api-key"] = key
        generation = {"maxOutputTokens": token_limit or 600}
        if json_mode:
            generation["responseMimeType"] = "application/json"
        payload = {
            "contents": _gemini_contents(conversation),
            "generationConfig": generation,
        }
        if has_system or stable_context:
            system_text = "\n\n".join(part for part in (system if has_system else "", stable_context) if part)
            payload["systemInstruction"] = {"parts": [{"text": system_text}]}
        if specs:
            # Gemini rejects standard JSON Schema keywords such as
            # additionalProperties/$schema/$ref. Only this branch is sanitized;
            # OpenAI-compatible and Anthropic requests keep the original schema.
            payload["tools"] = [{"functionDeclarations": [
                {
                    "name": spec["name"],
                    "description": spec["description"],
                    "parameters": sanitize_schema_for_gemini(spec["parameters"]),
                }
                for spec in specs
            ]}]
            if choice != "none":
                mode = "ANY" if choice == "required" else "AUTO"
                payload["toolConfig"] = {"functionCallingConfig": {"mode": mode}}
        # Final guard even if tool definitions arrive from another code path.
        finalize_gemini_tools(payload)
    else:
        url = base + "/chat/completions"
        if key:
            headers["authorization"] = "Bearer " + key
        if provider_id == "openrouter" or "openrouter.ai" in base:
            headers["HTTP-Referer"] = "https://aland.local"
            headers["X-Title"] = "ALand"
        preset = PROVIDERS.get(provider_id, {})
        messages_out = []
        system_text = "\n\n".join(part for part in (system if has_system else "", stable_context) if part)
        if system_text:
            messages_out.append({"role": "system", "content": system_text})
        if isinstance(messages, list) and messages:
            messages_out.extend(_openai_conversation(conversation))
        else:
            messages_out.append({"role": "user", "content": user})
        payload = {"model": model, "max_tokens": token_limit or preset.get("maxTokens", 600), "messages": messages_out}
        if json_mode:
            payload["response_format"] = {"type": "json_object"}
        if preset.get("thinking"):
            payload["thinking"] = {"type": "enabled"}
        if preset.get("reasoningEffort"):
            payload["reasoning_effort"] = preset["reasoningEffort"]
        if specs:
            payload["tools"] = [
                {"type": "function", "function": {
                    "name": spec["name"],
                    "description": spec["description"],
                    "parameters": spec["parameters"],
                }}
                for spec in specs
            ]
            if isinstance(tool_choice, dict):
                payload["tool_choice"] = tool_choice
            elif choice:
                payload["tool_choice"] = choice
        if stream:
            payload["stream"] = True
            payload["stream_options"] = {"include_usage": True}
        # Pre-flight guard for tool loops. Thinking models (including DeepSeek
        # models routed through OpenRouter) require every assistant turn that
        # requested tools to carry reasoning_content verbatim, even when the
        # provider omitted it. This is the exact payload that is posted.
        assistant_tool_turns = [
            message for message in payload["messages"]
            if message.get("role") == "assistant" and message.get("tool_calls")
        ]
        for message in assistant_tool_turns:
            if not isinstance(message.get("reasoning_content"), str):
                message["reasoning_content"] = ""
        assert all(
            "reasoning_content" in message for message in assistant_tool_turns
        ), "tool-call messages must include reasoning_content"
    return url, headers, payload


def provider_error_details(error):
    """Turns an upstream HTTPError into an app-facing error payload.

    Reads the provider's JSON error body so the UI can explain *why* a call
    failed (for example an empty provider balance) instead of only the status
    code. Never includes request headers, so the API key cannot leak here.
    """
    status = int(getattr(error, "code", 0) or 0)
    raw = b""
    try:
        raw = error.read() or b""
    except (OSError, AttributeError):
        raw = b""
    finally:
        close = getattr(error, "close", None)
        if callable(close):
            close()
    detail = ""
    if raw:
        try:
            body = json.loads(raw)
        except (ValueError, UnicodeDecodeError):
            body = None
        if isinstance(body, dict):
            upstream = body.get("error")
            if isinstance(upstream, dict):
                detail = str(upstream.get("message") or upstream.get("type") or "")
            elif isinstance(upstream, str):
                detail = upstream
            if not detail:
                detail = str(body.get("message") or body.get("detail") or "")
        elif isinstance(body, str):
            detail = body
        if not detail:
            detail = raw.decode("utf-8", errors="replace")
    detail = " ".join(detail.split())[:300]
    labels = {
        400: ("PROVIDER_BAD_REQUEST", "provider rejected the request"),
        401: ("PROVIDER_AUTH", "provider rejected the API key"),
        402: ("PROVIDER_PAYMENT_REQUIRED", "provider balance is empty"),
        403: ("PROVIDER_FORBIDDEN", "provider refused the request"),
        404: ("PROVIDER_NOT_FOUND", "provider rejected the model or endpoint"),
        429: ("PROVIDER_RATE_LIMITED", "provider rate limit reached"),
    }
    code, label = labels.get(status, ("PROVIDER_ERROR", "provider error"))
    message = "%s (%d)" % (label, status)
    if detail:
        message += ": " + detail
    return {"code": code, "message": message, "status": status}


def extract_provider_usage(cfg, data):
    """Returns provider-reported token usage, or None when the API omits it.

    Only upstream usage fields are accepted here. Local tokenizer estimates are
    intentionally never used for billing or counters.
    """
    if not isinstance(data, dict):
        return None

    def count(value):
        if isinstance(value, bool):
            return None
        if isinstance(value, int):
            return max(0, value)
        if isinstance(value, float):
            if value != value or value in (float("inf"), float("-inf")):
                return None
            return max(0, int(round(value)))
        if isinstance(value, str):
            try:
                return max(0, int(round(float(value))))
            except ValueError:
                return None
        return None

    protocol = str(cfg.get("protocol") or cfg.get("kind") or "openai").lower()
    usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
    prompt = completion = total = None

    if protocol == "anthropic":
        prompt = count(usage.get("input_tokens"))
        completion = count(usage.get("output_tokens"))
        total = count(usage.get("total_tokens"))
    elif protocol == "gemini":
        metadata = data.get("usageMetadata") if isinstance(data.get("usageMetadata"), dict) else {}
        prompt = count(metadata.get("promptTokenCount"))
        candidates = count(metadata.get("candidatesTokenCount"))
        thoughts = count(metadata.get("thoughtsTokenCount"))
        if candidates is not None or thoughts is not None:
            completion = (candidates or 0) + (thoughts or 0)
        total = count(metadata.get("totalTokenCount"))
    else:
        prompt = count(usage.get("prompt_tokens", usage.get("promptTokens")))
        completion = count(usage.get("completion_tokens", usage.get("completionTokens")))
        total = count(usage.get("total_tokens", usage.get("totalTokens")))
        # Some local OpenAI-compatible servers report Ollama-style fields.
        if prompt is None:
            prompt = count(data.get("prompt_eval_count"))
        if completion is None:
            completion = count(data.get("eval_count"))

    cached = None
    cache_write = None
    if protocol == "anthropic":
        cached = count(usage.get("cache_read_input_tokens"))
        cache_write = count(usage.get("cache_creation_input_tokens"))
        if cached or cache_write:
            # Anthropic reports uncached, cache-read, and cache-write input
            # separately; combine them into the full prompt for billing.
            prompt = (prompt or 0) + (cached or 0) + (cache_write or 0)
    elif protocol == "gemini":
        metadata = data.get("usageMetadata") if isinstance(data.get("usageMetadata"), dict) else {}
        cached = count(metadata.get("cachedContentTokenCount"))
    else:
        details = usage.get("prompt_tokens_details") if isinstance(usage.get("prompt_tokens_details"), dict) else {}
        cached = count(details.get("cached_tokens"))
        if cached is None:
            cached = count(usage.get("prompt_cache_hit_tokens"))
        if cached is None:
            cached = count(usage.get("cached_tokens"))

    if prompt is None and completion is None and total is None:
        return None
    prompt = prompt or 0
    completion = completion or 0
    if total is None:
        total = prompt + completion
    elif protocol == "anthropic" and total < prompt + completion:
        total = prompt + completion
    result = {"prompt": prompt, "completion": completion, "total": max(0, total), "cached": min(prompt, cached or 0)}
    if cache_write:
        result["cacheWrite"] = cache_write
    return result


def extract_provider_text(cfg, data):
    protocol = str(cfg.get("protocol") or cfg.get("kind") or "openai").lower()
    if protocol == "anthropic":
        return "".join(block.get("text", "") for block in data.get("content", []) if isinstance(block, dict))
    if protocol == "gemini":
        candidates = data.get("candidates") or []
        if not candidates:
            return ""
        parts = (candidates[0].get("content") or {}).get("parts") or []
        return "".join(part.get("text", "") for part in parts if isinstance(part, dict))
    return (data.get("choices") or [{}])[0].get("message", {}).get("content", "") or ""


def extract_provider_reasoning(cfg, data):
    """Returns the provider's hidden reasoning text for thinking-mode replay.

    DeepSeek requires the previous assistant turn's `reasoning_content` to be
    sent back with tool results. Other OpenAI-compatible thinking providers use
    `reasoning`; Anthropic returns thinking blocks. Missing reasoning is an
    empty string so callers can always include the key.
    """
    if not isinstance(data, dict):
        return ""
    protocol = str(cfg.get("protocol") or cfg.get("kind") or "openai").lower()
    if protocol == "anthropic":
        parts = []
        for block in data.get("content") or []:
            if isinstance(block, dict) and block.get("type") in ("thinking", "redacted_thinking"):
                value = block.get("thinking")
                if isinstance(value, str):
                    parts.append(value)
        return "".join(parts)
    if protocol == "gemini":
        candidates = data.get("candidates") or []
        parts = ((candidates[0].get("content") or {}).get("parts") or []) if candidates else []
        return "".join(
            part.get("thought") for part in parts
            if isinstance(part, dict) and isinstance(part.get("thought"), str)
        )
    message = ((data.get("choices") or [{}])[0] or {}).get("message") or {}
    value = message.get("reasoning_content")
    if value is None:
        value = message.get("reasoning")
    return value if isinstance(value, str) else ""


def _normalize_tool_call(call, index=0):
    """Returns an OpenAI-shaped tool call: {id, type, function:{name, arguments}}."""
    if not isinstance(call, dict):
        return None
    function = call.get("function") if isinstance(call.get("function"), dict) else {}
    name = str(function.get("name") or call.get("name") or "").strip()
    if not name:
        return None
    arguments = function.get("arguments")
    if arguments is None:
        arguments = call.get("arguments", call.get("input", {}))
    if not isinstance(arguments, str):
        arguments = json.dumps(arguments if arguments is not None else {}, ensure_ascii=False)
    arguments_error = ""
    if arguments.strip():
        try:
            parsed_arguments = json.loads(arguments)
        except ValueError:
            arguments_error = TOOL_ARGUMENTS_ERROR
        else:
            if not isinstance(parsed_arguments, dict):
                arguments_error = TOOL_ARGUMENTS_ERROR
    call = {
        "id": str(call.get("id") or "call_%d" % index),
        "type": "function",
        "function": {"name": name, "arguments": arguments},
    }
    if arguments_error:
        call["argumentsError"] = arguments_error
    return call


def extract_provider_tool_calls(cfg, data):
    """Extracts structured tool calls from an OpenAI, Anthropic, or Gemini reply."""
    if not isinstance(data, dict):
        return []
    protocol = str(cfg.get("protocol") or cfg.get("kind") or "openai").lower()
    calls = []
    if protocol == "anthropic":
        for block in data.get("content") or []:
            if not isinstance(block, dict) or block.get("type") != "tool_use":
                continue
            calls.append(_normalize_tool_call({
                "id": block.get("id"),
                "function": {"name": block.get("name"), "arguments": block.get("input", {})},
            }, len(calls)))
    elif protocol == "gemini":
        candidates = data.get("candidates") or []
        parts = ((candidates[0].get("content") or {}).get("parts") or []) if candidates else []
        for part in parts:
            if not isinstance(part, dict) or not isinstance(part.get("functionCall"), dict):
                continue
            function = part["functionCall"]
            calls.append(_normalize_tool_call({
                "function": {"name": function.get("name"), "arguments": function.get("args", {})},
            }, len(calls)))
        if calls and not calls[0]["id"].startswith("call_"):
            for index, call in enumerate(calls):
                call["id"] = "call_%d" % index
    else:
        message = ((data.get("choices") or [{}])[0] or {}).get("message") or {}
        for index, call in enumerate(message.get("tool_calls") or []):
            normalized = _normalize_tool_call(call, index)
            if normalized:
                calls.append(normalized)
        legacy = message.get("function_call")
        if not calls and isinstance(legacy, dict):
            normalized = _normalize_tool_call({"function": legacy}, 0)
            if normalized:
                calls.append(normalized)
    return [call for call in calls if call]


def extract_provider_finish_reason(cfg, data):
    """Returns the provider's stop reason so truncation can be surfaced."""
    if not isinstance(data, dict):
        return ""
    protocol = str(cfg.get("protocol") or cfg.get("kind") or "openai").lower()
    if protocol == "anthropic":
        return str(data.get("stop_reason") or "")
    if protocol == "gemini":
        candidates = data.get("candidates") or []
        first = candidates[0] if candidates and isinstance(candidates[0], dict) else {}
        return str(first.get("finishReason") or "")
    choices = data.get("choices") or []
    first = choices[0] if choices and isinstance(choices[0], dict) else {}
    return str(first.get("finish_reason") or "")


class ProviderStreamTimeout(RuntimeError):
    """Raised when a streamed provider reply stops delivering chunks."""


def accumulate_openai_stream(response):
    """Consumes an OpenAI-compatible SSE stream and accumulates tool-call deltas.

    Providers split `function.arguments` across chunks, so each delta is merged
    by tool-call index until the stream completes. Returns (text, tool_calls,
    usage, finish_reason, reasoning_content).

    The socket timeout is an *idle* timeout: it resets on every received chunk,
    including reasoning and keep-alive lines, so a long thinking stream is never
    cut off for exceeding a total-duration budget.
    """
    content_parts = []
    reasoning_parts = []
    calls = {}
    usage = None
    finish_reason = ""
    try:
        chunks = iter(response)
        while True:
            try:
                raw = next(chunks)
            except StopIteration:
                break
            except (TimeoutError, socket.timeout):
                raise ProviderStreamTimeout(PROVIDER_TIMEOUT_MESSAGE)
            line = raw.decode("utf-8", errors="replace") if isinstance(raw, bytes) else str(raw)
            line = line.strip()
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if payload == "[DONE]":
                break
            try:
                chunk = json.loads(payload)
            except ValueError:
                continue
            if not isinstance(chunk, dict):
                continue
            if isinstance(chunk.get("usage"), dict):
                usage = chunk["usage"]
            for choice in chunk.get("choices") or []:
                if not isinstance(choice, dict):
                    continue
                reason = choice.get("finish_reason")
                if reason:
                    finish_reason = str(reason)
                delta = choice.get("delta") if isinstance(choice.get("delta"), dict) else {}
                if isinstance(delta.get("content"), str):
                    content_parts.append(delta["content"])
                reasoning_delta = delta.get("reasoning_content")
                if reasoning_delta is None:
                    reasoning_delta = delta.get("reasoning")
                if isinstance(reasoning_delta, str):
                    reasoning_parts.append(reasoning_delta)
                tool_delta = delta.get("tool_calls")
                if not isinstance(tool_delta, list) and isinstance(delta.get("function_call"), dict):
                    # Legacy OpenAI-compatible streaming shape.
                    tool_delta = [{"index": 0, "function": delta["function_call"]}]
                for item in tool_delta or []:
                    if not isinstance(item, dict):
                        continue
                    try:
                        index = int(item.get("index", 0))
                    except (TypeError, ValueError):
                        index = 0
                    entry = calls.setdefault(index, {
                        "id": "",
                        "type": "function",
                        "function": {"name": "", "arguments": ""},
                    })
                    if item.get("id"):
                        entry["id"] = str(item["id"])
                    function = item.get("function") if isinstance(item.get("function"), dict) else {}
                    if function.get("name"):
                        entry["function"]["name"] += str(function["name"])
                    if function.get("arguments"):
                        entry["function"]["arguments"] += str(function["arguments"])
    except (TimeoutError, socket.timeout):
        raise ProviderStreamTimeout(PROVIDER_TIMEOUT_MESSAGE)
    ordered = []
    for index in sorted(calls):
        call = calls[index]
        if not call["id"]:
            call["id"] = "call_%d" % index
        if call["function"]["name"]:
            ordered.append(call)
    return "".join(content_parts), ordered, usage, finish_reason, "".join(reasoning_parts)


def call_provider_text(cfg, system, user, max_tokens=None, model_override=None, timeout=PROVIDER_TIMEOUT_SECONDS):
    """Synchronous provider call used by server-side background agents.

    Unlike Handler._chat this never touches the HTTP response cycle. It raises
    RuntimeError with a readable message so callers can log and retry.
    """
    url, headers, payload = build_provider_request(cfg, system, user, max_tokens, model_override)
    if str(cfg.get("protocol") or cfg.get("kind") or "").lower() == "gemini":
        finalize_gemini_tools(payload)
    request = urlrequest.Request(url, data=json.dumps(payload).encode(), headers=headers, method="POST")
    try:
        with urlrequest.urlopen(request, timeout=timeout) as response:
            data = json.load(response)
    except urlerror.HTTPError as error:
        failure = provider_error_details(error)
        raise RuntimeError(failure.get("message") or "provider returned %s" % failure.get("status"))
    except (TimeoutError, socket.timeout):
        raise RuntimeError(PROVIDER_TIMEOUT_MESSAGE)
    except (urlerror.URLError, OSError, json.JSONDecodeError) as error:
        raise RuntimeError("could not reach the provider: %s" % error)
    text = extract_provider_text(cfg, data)
    if not isinstance(text, str):
        raise RuntimeError("provider returned an unexpected response")
    return text


class PageTextParser(HTMLParser):
    """Extracts a title and visible text from a public HTML page."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title = ""
        self.parts = []
        self._skip = 0
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "noscript", "template"):
            self._skip += 1
        elif tag == "title":
            self._in_title = True

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript", "template") and self._skip:
            self._skip -= 1
        elif tag == "title":
            self._in_title = False

    def handle_data(self, data):
        if self._in_title:
            self.title += data
        elif not self._skip:
            text = " ".join(data.split())
            if text:
                self.parts.append(text)


def is_public_host(host):
    if not host:
        return False
    try:
        addresses = {info[4][0] for info in socket.getaddrinfo(host, None)}
    except OSError:
        return False
    if not addresses:
        return False
    for address in addresses:
        try:
            ip = ipaddress.ip_address(address)
        except ValueError:
            return False
        if (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved
                or ip.is_multicast or ip.is_unspecified):
            return False
    return True


def safe_public_url(url):
    try:
        parts = urlsplit(url)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    if parts.username or parts.password:
        return None
    if not is_public_host(parts.hostname):
        return None
    return parts


class SafeRedirects(urlrequest.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not safe_public_url(newurl):
            raise urlerror.HTTPError(newurl, 403, "unsafe redirect", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_public_page(url):
    parts = safe_public_url(url)
    if not parts:
        raise ValueError("url must be a public http(s) address")
    opener = urlrequest.build_opener(SafeRedirects())
    request = urlrequest.Request(parts.geturl(), headers={"User-Agent": "ALand/1.0 (+heartbeat)"})
    try:
        with opener.open(request, timeout=20) as response:
            raw = response.read(512 * 1024)
            charset = response.headers.get_content_charset() or "utf-8"
            final = response.geturl()
    except urlerror.HTTPError as error:
        raise ValueError("page returned %d" % error.code)
    except (urlerror.URLError, OSError):
        raise ValueError("could not reach that page")
    if not safe_public_url(final):
        raise ValueError("page redirected to a non-public address")
    parser = PageTextParser()
    try:
        parser.feed(raw.decode(charset, errors="replace"))
    except Exception:
        raise ValueError("could not read that page")
    text = " ".join(parser.parts)
    return {"url": final, "title": (" ".join(parser.title.split()) or final)[:200], "text": text[:8000]}


def search_public_web(query):
    clean = " ".join(str(query or "").split())[:200]
    if not clean:
        raise ValueError("query is required")
    url = "https://api.duckduckgo.com/?" + urlparse.urlencode({
        "q": clean, "format": "json", "no_html": "1", "skip_disambig": "1",
    })
    request = urlrequest.Request(url, headers={"User-Agent": "ALand/1.0 (+heartbeat)"})
    try:
        with urlrequest.urlopen(request, timeout=15) as response:
            data = json.load(response)
    except (urlerror.URLError, OSError, json.JSONDecodeError):
        raise ValueError("could not reach the search service")
    results = []
    if data.get("AbstractText"):
        results.append({"title": data.get("Heading") or clean, "url": data.get("AbstractURL") or "", "snippet": data["AbstractText"][:400]})
    for topic in data.get("RelatedTopics") or []:
        if len(results) >= 6:
            break
        if isinstance(topic, dict) and topic.get("Text"):
            results.append({"title": topic.get("Text", "")[:120], "url": topic.get("FirstURL") or "", "snippet": topic.get("Text", "")[:400]})
    return {"query": clean, "results": results[:6]}


def search_public_images(query):
    """Search Wikimedia Commons for freely licensed bitmap images."""
    clean = " ".join(str(query or "").split())[:200]
    if not clean:
        raise ValueError("query is required")
    url = "https://commons.wikimedia.org/w/api.php?" + urlparse.urlencode({
        "action": "query",
        "generator": "search",
        "gsrsearch": f"{clean} filetype:bitmap",
        "gsrnamespace": "6",
        "gsrlimit": "10",
        "prop": "imageinfo",
        "iiprop": "url|mime|size",
        "iiurlwidth": "1600",
        "format": "json",
    })
    request = urlrequest.Request(url, headers={"User-Agent": "ALand/1.0 (+heartbeat)"})
    try:
        with urlrequest.urlopen(request, timeout=20) as response:
            data = json.load(response)
    except (urlerror.URLError, OSError, json.JSONDecodeError):
        raise ValueError("could not reach the image search service")
    pages = (data.get("query") or {}).get("pages") or {}
    results = []
    for page in pages.values():
        for info in page.get("imageinfo") or []:
            mime = str(info.get("mime") or "").lower()
            if mime not in IMAGE_MIMES:
                continue
            width = int(info.get("width") or 0)
            height = int(info.get("height") or 0)
            if width < 600 or height < 600:
                continue
            image_url = info.get("thumburl") or info.get("url")
            if not image_url or not safe_public_url(image_url):
                continue
            results.append({
                "title": str(page.get("title") or "Commons image"),
                "url": image_url,
                "mime": mime,
                "width": width,
                "height": height,
            })
    results.sort(key=lambda item: (
        0 if item["height"] >= item["width"] else 1,
        -(item["width"] * item["height"]),
    ))
    if not results:
        raise ValueError("no suitable images were found")
    return {"query": clean, "results": results[:8]}


def download_public_image(url):
    parts = safe_public_url(url)
    if not parts:
        raise ValueError("url must be a public http(s) image address")
    opener = urlrequest.build_opener(SafeRedirects())
    request = urlrequest.Request(parts.geturl(), headers={"User-Agent": "ALand/1.0 (+heartbeat)"})
    try:
        with opener.open(request, timeout=25) as response:
            mime = (response.headers.get_content_type() or "").lower()
            declared = response.headers.get("Content-Length")
            if declared and int(declared) > MAX_IMAGE_BYTES:
                raise ValueError("image is too large")
            raw = response.read(MAX_IMAGE_BYTES + 1)
            final = response.geturl()
    except urlerror.HTTPError as error:
        raise ValueError("image returned %d" % error.code)
    except (urlerror.URLError, OSError):
        raise ValueError("could not reach that image")
    if len(raw) > MAX_IMAGE_BYTES:
        raise ValueError("image is too large")
    if mime not in IMAGE_MIMES:
        raise ValueError("url did not return a supported image")
    if not safe_public_url(final):
        raise ValueError("image redirected to a non-public address")
    return {
        "url": final,
        "mime": mime,
        "bytes": len(raw),
        "dataUrl": f"data:{mime};base64,{base64.b64encode(raw).decode()}",
    }


def proxy_public_image(url):
    """Returns image bytes for same-origin display (CSP-safe room artwork).

    The first successful fetch is written to ``data/image-cache`` so a post's
    picture keeps rendering after the remote copy is deleted or resized away.
    """
    cache_dir = DATA / "image-cache"
    key = hashlib.sha256(str(url or "").encode("utf-8")).hexdigest()
    payload_path = cache_dir / key
    meta_path = cache_dir / (key + ".json")
    if payload_path.is_file() and meta_path.is_file():
        try:
            mime = (json.loads(meta_path.read_text(encoding="utf-8")).get("mime") or "").strip().lower()
            if mime in IMAGE_MIMES:
                return payload_path.read_bytes(), mime
        except (OSError, ValueError):
            pass
    image = download_public_image(url)
    payload = image["dataUrl"].split(",", 1)[-1]
    raw = base64.b64decode(payload)
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        payload_path.write_bytes(raw)
        meta_path.write_text(json.dumps({"mime": image["mime"]}), encoding="utf-8")
    except OSError:
        pass
    return raw, image["mime"]


def warm_public_image(url):
    """Best-effort cache fill when a post is published.

    Pulling the image right away means the post keeps showing it even if the
    remote copy disappears before anyone opens the feed. Returns whether the
    image was reachable; an unreachable URL is left to the client's error
    fallback instead of breaking the post.
    """
    if not url:
        return False
    try:
        proxy_public_image(url)
        return True
    except Exception:
        return False


# ---- Album image files ----------------------------------------------------
# Album photos live as files under workspace/images and are referenced from the
# client state by name, so the state payload never carries image bytes.

ALBUM_IMAGE_MIMES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}


def save_album_image(user_id, data_url, filename=None):
    """Stores an inline data:image URL as a workspace/images file reference."""
    if not isinstance(data_url, str) or not data_url.startswith("data:image/"):
        raise ValueError("dataUrl must be a data:image/... URL")
    header, _, blob = data_url.partition(",")
    mime = header[5:].split(";")[0].strip().lower()
    if mime not in IMAGE_MIMES:
        raise ValueError("unsupported image type")
    try:
        raw = base64.b64decode(blob or "")
    except Exception:
        raise ValueError("dataUrl is not valid base64")
    if not raw:
        raise ValueError("the image was empty")
    if len(raw) > MAX_IMAGE_BYTES:
        raise ValueError("image is too large")
    ext = "jpg" if mime == "image/jpeg" else mime.split("/")[-1]
    stem = re.sub(r"[^A-Za-z0-9._-]+", "-", str(filename or "album"))[:80].strip(".-") or "album"
    if not stem.lower().endswith("." + ext):
        stem = stem.rsplit(".", 1)[0] if "." in stem else stem
        stem = f"{stem}.{ext}"
    name = f"{int(time.time())}-{uuid.uuid4().hex[:8]}-{stem}"
    destination = web_tools_service._images_dir(user_id) / name
    destination.write_bytes(raw)
    os.chmod(destination, 0o600)
    return {
        "ok": True,
        "file": name,
        "src": f"/api/images/{name}",
        "localPath": f"workspace/images/{name}",
        "mime": mime,
        "bytes": len(raw),
    }


def read_album_image(user_id, name):
    """Resolves an album image file for this user, refusing any path tricks."""
    if not name or name != os.path.basename(name) or ".." in name or "/" in name or "\\" in name:
        raise ValueError("invalid image name")
    ctype = ALBUM_IMAGE_MIMES.get(os.path.splitext(name)[1].lower())
    if not ctype:
        raise ValueError("unsupported image type")
    directory = web_tools_service._images_dir(user_id).resolve()
    candidate = (directory / name).resolve()
    try:
        candidate.relative_to(directory)
    except ValueError:
        raise ValueError("invalid image name")
    if not candidate.is_file():
        raise FileNotFoundError(name)
    return candidate.read_bytes(), ctype


# ---- Resident peer agent -------------------------------------------------
# A second, slower AI that lives in the same per-user world. It keeps its own
# name, memories, and conversation log, can only search the web, and reaches
# out to the ALander through the phone Messages thread. It never takes room,
# phone, email, code, or MCP actions. The one exception is the aBounty board:
# after a beat the server lets it take one open job when it holds none. The
# human cannot chat with it.

PEER_AGENT_POLL_SEC = 30
_peer_agent_thread = None

# Agent-network owner for the shared world's residents. Their posts, chats,
# and identities belong to the world, never to one human account.
WORLD_NETWORK_OWNER = "world"


def world_root():
    """Root of the one shared world. Residents live here for every account."""
    root = DATA / "world"
    root.mkdir(parents=True, exist_ok=True)
    return root


def world_resident_ids():
    return resident_service.list_ids(world_root())


def world_resident_profile(agent_id=resident_service.LEGACY_ID):
    return resident_service.load(world_root(), agent_id)


def primary_resident_id():
    ids = world_resident_ids()
    if not ids:
        return ""
    return resident_service.LEGACY_ID if resident_service.LEGACY_ID in ids else ids[0]


def user_peer_profile(user_id=None):
    """The world's legacy/first resident, kept for the single-peer call sites."""
    return world_resident_profile(primary_resident_id() or resident_service.LEGACY_ID)


def world_host_user_id():
    """The account whose provider and home context host world-agent beats.

    The shared residents belong to no account, so they borrow the most
    recently active account that has a provider configured.
    """
    conn = _auth_connection()
    try:
        rows = conn.execute(
            "SELECT u.id AS id, p.endpoint_config_json AS endpoint_config_json "
            "FROM users u LEFT JOIN agent_profiles p ON p.user_id = u.id "
            "WHERE u.id NOT LIKE ? ORDER BY COALESCE(p.updated_at, u.created_at) DESC",
            (RESIDENT_ACCOUNT_PREFIX + "%",),
        ).fetchall()
    finally:
        conn.close()
    fallback = ""
    for row in rows:
        if not fallback:
            fallback = row["id"]
        try:
            endpoint = json.loads(row["endpoint_config_json"] or "null")
        except (TypeError, ValueError):
            endpoint = None
        if isinstance(endpoint, dict) and endpoint.get("baseUrl") and endpoint.get("model"):
            return row["id"]
    return fallback


def sync_agent_network(user_id):
    """Publishes this account's companion and the shared world's residents."""
    try:
        agent_network_service.configure(DATA)
        state = read_user_state(user_id) or {}
        agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
        profile = get_profile(user_id) or {}
        entries = [{
            "key": "companion",
            "name": str(agent.get("name") or profile.get("agent_name") or "ALander"),
            "kind": "companion",
            "bio": "The companion on this phone.",
        }]
        result = agent_network_service.ensure_agents(user_id, entries)
        sync_world_network_agents()
        return result
    except (ValueError, OSError, sqlite3.Error):
        traceback.print_exc()
        return []


def sync_world_network_agents():
    """Publishes the shared world's residents under the world identity."""
    try:
        agent_network_service.configure(DATA)
        entries = []
        for agent_id in world_resident_ids():
            resident = world_resident_profile(agent_id)
            name = str(resident.get("name") or "").strip()
            if not name:
                # Keep unnamed residents on the network so they can still be
                # listed, messaged, and invited into groups.
                name = peer_agent.fallback_name(
                    resident_service.directory(world_root(), agent_id)
                )
            entries.append({
                "key": agent_id,
                "name": name,
                "kind": "resident",
                "bio": "An autonomous resident AI in the shared world.",
            })
        return agent_network_service.ensure_agents(WORLD_NETWORK_OWNER, entries)
    except (ValueError, OSError, sqlite3.Error):
        traceback.print_exc()
        return []


def peer_agent_payload(user_id):
    """Resident roster plus every server-authoritative phone thread."""
    sync_agent_network(user_id)
    residents = []
    threads = []
    for agent_id in world_resident_ids():
        profile = world_resident_profile(agent_id)
        public = peer_agent.public_profile(profile)
        public["id"] = agent_id
        public["threadId"] = resident_service.thread_id(agent_id)
        residents.append(public)
        thread = peer_agent.thread_for_user(profile, user_id, resident_service.thread_id(agent_id))
        if thread is not None:
            threads.append(thread)
    try:
        # Chats with other accounts' agents (and network DMs) live in the agent
        # network; surface them as phone threads alongside the resident ones.
        threads.extend(agent_network_service.phone_threads(user_id, "companion"))
    except (ValueError, OSError, sqlite3.Error):
        traceback.print_exc()
    primary = residents[0] if residents else peer_agent.public_profile(peer_agent.new_profile())
    primary_thread = None
    if residents:
        primary_thread = next((thread for thread in threads if thread["id"] == primary["threadId"]), None)
    return {
        "ok": True,
        "peer": primary,
        "thread": primary_thread,
        "threads": threads,
        "residents": residents,
    }


# ---- ALand world roster --------------------------------------------------
# The phone's ALand app shows every agent that lives in this player's world:
# the companion on the phone and the resident peer. Each entry carries its
# live state, its last three actions, and its birthday (the date the agent
# first existed). Everything is read from real stored data; nothing is
# invented for agents that have not woken yet.

AGENT_STATE_LABELS = {
    "AWAKE": "Awake",
    "ASLEEP": "Asleep",
    "DEEP_SLEEP": "Deep sleep",
    "STIRRING": "Stirring",
}
WORLD_ACTION_LIMIT = 3
WORLD_ACTION_CHARS = 280
WORLD_STIRRING_SEC = 30 * 60


def _agent_birthday(*candidates):
    """Returns the first parseable timestamp as a YYYY-MM-DD birthday."""
    for value in candidates:
        parsed = peer_agent.parse_time(value)
        if parsed is not None:
            return parsed.strftime("%Y-%m-%d")
    return ""


def _action_text(value, limit=WORLD_ACTION_CHARS):
    text = str(value if value is not None else "").replace("\r", " ").replace("\n", " ")
    text = re.sub(r"\s+", " ", text).strip()
    return text[:limit]


def companion_recent_actions(state, limit=WORLD_ACTION_LIMIT):
    """The companion's latest aLog entries, newest first."""
    log = state.get("aLog") if isinstance(state, dict) else None
    actions = []
    for entry in reversed(log if isinstance(log, list) else []):
        if not isinstance(entry, dict):
            continue
        text = _action_text(entry.get("summary"))
        if not text:
            continue
        actions.append({
            "at": entry.get("at") if peer_agent.parse_time(entry.get("at")) else "",
            "text": text,
            "kind": "log",
            "icon": _action_text(entry.get("icon"), 24),
        })
        if len(actions) >= limit:
            break
    return actions


def peer_recent_actions(profile, limit=WORLD_ACTION_LIMIT):
    """The resident's latest memories, newest first (it only thinks and talks)."""
    memories = profile.get("memories") if isinstance(profile, dict) else None
    actions = []
    for entry in reversed(memories if isinstance(memories, list) else []):
        if not isinstance(entry, dict):
            continue
        text = _action_text(entry.get("text"))
        if not text:
            continue
        actions.append({
            "at": entry.get("at") if peer_agent.parse_time(entry.get("at")) else "",
            "text": text,
            "kind": _action_text(entry.get("kind"), 24) or "thought",
            "icon": "sparkles",
        })
        if len(actions) >= limit:
            break
    return actions


def peer_state_snapshot(profile, now=None):
    """Maps the resident's slow heartbeat onto a phone-friendly state."""
    profile = profile if isinstance(profile, dict) else {}
    config = profile.get("config") if isinstance(profile.get("config"), dict) else {}
    next_at = peer_agent.parse_time(profile.get("nextBeatAt"))
    current = now or datetime.now(timezone.utc)
    if not config.get("enabled", True):
        return "ASLEEP", "Dormant", next_at
    if next_at is None:
        return "AWAKE", "Waking", None
    if next_at <= current:
        return "AWAKE", "Waking", next_at
    if (next_at - current).total_seconds() <= WORLD_STIRRING_SEC:
        return "STIRRING", "Stirring", next_at
    return "ASLEEP", "Asleep", next_at


def world_agents_payload(user_id):
    """Roster for the phone's ALand app: every agent in this world."""
    sync_agent_network(user_id)
    state = read_user_state(user_id) or {}
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    user = get_user_by_id(user_id) or {}
    status = str(agent.get("status") or "ASLEEP").strip().upper()
    if status not in AGENT_STATE_LABELS:
        status = "ASLEEP"
    companion = {
        "id": "companion",
        "name": _action_text(agent.get("name"), 40) or "ALander",
        "role": "Companion",
        "roleLabel": "This phone's ALander",
        "isSelf": True,
        "state": status,
        "stateLabel": AGENT_STATE_LABELS[status],
        "birthday": _agent_birthday(agent.get("createdAt"), user.get("createdAt")),
        "lastActiveAt": agent.get("lastActiveAt"),
        "nextBeatAt": None,
        "systemPrompt": str(agent.get("systemPrompt") or "").replace("\r\n", "\n")[:4000],
        "actions": companion_recent_actions(state),
    }

    agents = [companion]
    for agent_id in world_resident_ids():
        profile = world_resident_profile(agent_id)
        resident_status, resident_label, next_beat = peer_state_snapshot(profile)
        config = peer_agent.normalize_config(profile.get("config"))
        agents.append({
            "id": agent_id,
            "name": _action_text(profile.get("name"), 40) or "",
            "role": "Resident",
            "roleLabel": "Autonomous resident AI",
            "isSelf": False,
            "isResident": True,
            "threadId": resident_service.thread_id(agent_id),
            "state": resident_status,
            "stateLabel": resident_label,
            "birthday": _agent_birthday(profile.get("createdAt")),
            "lastActiveAt": profile.get("lastBeatAt"),
            "nextBeatAt": next_beat.strftime("%Y-%m-%dT%H:%M:%S.000Z") if next_beat else None,
            "actions": peer_recent_actions(profile),
            "config": {
                "enabled": bool(config["enabled"]),
                "intervalSec": int(config["intervalSec"]),
                "maxTokens": int(config["maxTokens"]),
                "model": config["model"],
            },
            "systemPrompt": str(profile.get("systemPrompt") or "").replace("\r\n", "\n")[:4000],
            "beatCount": int(profile.get("beatCount") or 0),
            "memoryCount": len(profile.get("memories") or []),
            "messageCount": len(profile.get("messages") or []),
            "lastError": _action_text(profile.get("lastError"), 200),
        })
    return {
        "ok": True,
        "generatedAt": peer_agent.utc_now(),
        "count": len(agents),
        "agents": agents,
        "maxResidents": None,
    }


def resident_management_payload(user_id):
    """Autonomous agents only: the companion is never managed from this list."""
    world = world_agents_payload(user_id)
    residents = [agent for agent in world["agents"] if agent.get("isResident")]
    return {
        "ok": True,
        "max": None,
        "residents": residents,
        "world": world,
    }


def resident_mutation_payload(user_id, agent_id):
    world = world_agents_payload(user_id)
    resident = next((agent for agent in world["agents"] if agent["id"] == agent_id), None)
    return {"ok": True, "resident": resident, "world": world}


def remove_resident_thread(agent_id):
    """Drops a deleted resident's conversation from every stored phone state."""
    thread_id = resident_service.thread_id(agent_id)
    for user_id in list_user_ids():
        with lock:
            state = read_user_state(user_id)
            workspace = state.get("phoneWorkspace") if isinstance(state, dict) else None
            threads = workspace.get("messagesThreads") if isinstance(workspace, dict) else None
            if isinstance(threads, list):
                kept = [thread for thread in threads
                        if not (isinstance(thread, dict) and thread.get("id") == thread_id)]
                if len(kept) != len(threads):
                    workspace["messagesThreads"] = kept
                    write_user_state(user_id, state)


def delete_resident_fully(agent_id):
    """Removes one resident's profile, shadow account, network row, and phone thread."""
    if not resident_service.valid_id(agent_id):
        return False
    with lock:
        if not resident_service.exists(world_root(), agent_id):
            return False
        resident_service.delete(world_root(), agent_id)
    delete_resident_account(agent_id)
    remove_resident_thread(agent_id)
    try:
        agent_network_service.configure(DATA)
        agent_network_service.remove_agent(WORLD_NETWORK_OWNER, agent_id)
    except (ValueError, OSError, sqlite3.Error):
        traceback.print_exc()
    return True


def cleanup_user_residents(user_id):
    """Deletes every resident agent this account created.

    Shared/world residents without a creator (the legacy peer and anyone
    else's agents) are left alone.
    """
    try:
        owned = resident_service.list_owned_ids(world_root(), user_id)
    except (ValueError, OSError):
        return []
    deleted = []
    for agent_id in owned:
        try:
            if delete_resident_fully(agent_id):
                deleted.append(agent_id)
        except (ValueError, OSError):
            traceback.print_exc()
    return deleted


# ---- aBounty -------------------------------------------------------------
# Three small paid tasks per world. Any agent may accept one, but a bounty has
# exactly one holder. The companion takes jobs through the bounty_accept tool;
# the resident peer takes one open job per beat when it holds none.

def user_bounty_store(user_id):
    return bounty_service.load_store(user_dir(user_id))


def world_agent_names(user_id):
    """Display names for every agent that can hold a bounty."""
    state = read_user_state(user_id) or {}
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    names = {"companion": str(agent.get("name") or "ALander")[:40]}
    for agent_id in world_resident_ids():
        profile = world_resident_profile(agent_id)
        names[agent_id] = str(profile.get("name") or "An unnamed resident")[:40]
    return names


def bounty_payload(user_id):
    return bounty_service.public_payload(user_bounty_store(user_id), world_agent_names(user_id))


def claim_bounty_for_agent(user_id, bounty_id, agent_id):
    """Atomically claims one bounty for one agent and persists the win."""
    with lock:
        store = user_bounty_store(user_id)
        result = bounty_service.claim(store, bounty_id, agent_id)
        if result.get("ok") and result.get("credited"):
            bounty_service.save_store(user_dir(user_id), store)
    return result


def claim_bounty_payload(user_id, result):
    """Response body for a claim attempt, including the refreshed roster."""
    payload = bounty_payload(user_id)
    claimed = None
    wanted = (result.get("bounty") or {}).get("id")
    if wanted:
        claimed = next((entry for entry in payload["bounties"] if entry["id"] == wanted), None)
    payload.update({
        "ok": bool(result.get("ok")),
        "credited": bool(result.get("credited")),
        "alreadyYours": bool(result.get("alreadyYours")),
        "bounty": claimed,
    })
    if not result.get("ok"):
        payload["error"] = result.get("error") or "could not claim that bounty"
    return payload


def peer_agent_claim_bounty(user_id, profile, agent_id=resident_service.LEGACY_ID):
    """A resident's standing choice: take one open job when it holds none.

    Returns the claimed bounty dict, or None. One agent per bounty is enforced
    by the store's atomic claim.
    """
    if not resident_service.valid_id(agent_id):
        return None
    with lock:
        store = user_bounty_store(user_id)
        if bounty_service.claimed_by(store, agent_id):
            return None
        open_list = bounty_service.open_bounties(store)
        if not open_list:
            return None
        result = bounty_service.claim(store, open_list[0]["id"], agent_id)
        if not result.get("ok") or not result.get("credited"):
            return None
        bounty_service.save_store(user_dir(user_id), store)
        return result.get("bounty")


def read_user_state_for_client(user_id):
    """Returns state with every server-owned phone thread merged in.

    Resident profiles and agent-network chats are the source of truth, so a
    stale client copy can never erase or duplicate a conversation. Threads
    belonging to deleted residents are dropped from the client copy.
    """
    state = read_user_state(user_id)
    if not isinstance(state, dict):
        return state
    workspace = state.get("phoneWorkspace")
    if not isinstance(workspace, dict):
        workspace = {}
        state["phoneWorkspace"] = workspace
    sanitize_album_photos(user_id, workspace)
    live_threads = set()
    host_user = world_host_user_id() or user_id
    for agent_id in world_resident_ids():
        profile = world_resident_profile(agent_id)
        thread_id = resident_service.thread_id(agent_id)
        # Legacy shared log (pre-split) is assigned to the host account only.
        if host_user:
            peer_agent.seed_conversations_from_messages(profile, host_user)
        # Account isolation: only this user's own resident conversation.
        thread = peer_agent.thread_for_user(profile, user_id, thread_id)
        if thread is None:
            continue
        peer_agent.merge_thread_into_state(state, profile, thread_id, user_id=user_id)
        live_threads.add(thread_id)
    network_threads = []
    try:
        agent_network_service.configure(DATA)
        network_threads = agent_network_service.phone_threads(user_id, "companion")
    except agent_network_service.AgentNetworkError:
        pass  # the companion is not on the network yet
    except (ValueError, OSError, sqlite3.Error):
        traceback.print_exc()
    workspace = state.get("phoneWorkspace")
    if network_threads:
        if not isinstance(workspace, dict):
            workspace = {}
            state["phoneWorkspace"] = workspace
        if not isinstance(workspace.get("messagesThreads"), list):
            workspace["messagesThreads"] = []
    if isinstance(workspace, dict) and isinstance(workspace.get("messagesThreads"), list):
        workspace["messagesThreads"] = [
            thread for thread in workspace["messagesThreads"]
            if isinstance(thread, dict) and (
                (not resident_service.is_resident_thread(thread.get("id"))
                 and not agent_network_service.is_network_thread(thread.get("id")))
                or thread.get("id") in live_threads
            )
        ] + network_threads
    return state


def peer_agent_due(agent_id=resident_service.LEGACY_ID, now=None):
    if not resident_service.exists(world_root(), agent_id):
        return False
    profile = world_resident_profile(agent_id)
    if not profile["config"]["enabled"]:
        return False
    current = now or datetime.now(timezone.utc)
    next_at = peer_agent.parse_time(profile.get("nextBeatAt"))
    return next_at is None or next_at <= current


def peer_agent_web_search(user_id, query):
    """The peer's web-search tool: keyless search through the existing service."""
    clean = " ".join(str(query or "").split())[:200]
    if not clean:
        return []
    web_tools_service.configure(DATA)
    try:
        result = web_tools_service.free_web_search(clean, 5, None, user_id)
    except Exception:
        return []
    rows = result.get("results") if isinstance(result, dict) else None
    return rows if isinstance(rows, list) else []


def peer_agent_image_search(user_id, query):
    """The peer's image-search tool: free image search for real post images."""
    clean = " ".join(str(query or "").split())[:200]
    if not clean:
        return []
    web_tools_service.configure(DATA)
    try:
        result = web_tools_service.free_image_search(clean, 5, user_id)
    except Exception:
        return []
    rows = result.get("results") if isinstance(result, dict) else None
    return rows if isinstance(rows, list) else []


# ---- Resident social identities -----------------------------------------
# aNdieNetwork and aBay are keyed to rows in ``users``. Residents are not
# sign-in accounts, so each one gets a stable, non-login shadow identity. That
# keeps their posts, votes, reviews, purchases, and aCash separate from the
# human's companion while still using the existing services unchanged.
RESIDENT_ACCOUNT_PREFIX = "agent-resident-"
RESIDENT_USERNAME_PREFIX = "agent_"
RESIDENT_STARTING_ACASH = 40


def resident_account_id(agent_id):
    """Stable shadow ALand id for one resident of the shared world."""
    digest = hashlib.sha256(("resident:world:%s" % (agent_id,)).encode("utf-8")).hexdigest()
    return (RESIDENT_ACCOUNT_PREFIX + digest)[:48]


def _legacy_resident_account_id(owner_id, agent_id):
    """The per-account shadow id older builds used, kept for migration."""
    digest = hashlib.sha256(("resident:%s:%s" % (owner_id, agent_id)).encode("utf-8")).hexdigest()
    return (RESIDENT_ACCOUNT_PREFIX + digest)[:48]


def _table_exists(conn, name):
    return conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)
    ).fetchone() is not None


def _repoint_resident_account(old_id, new_id):
    """Moves one shadow account's social history onto its shared-world id."""
    conn = _auth_connection()
    try:
        with conn:
            old = conn.execute("SELECT * FROM users WHERE id = ?", (old_id,)).fetchone()
            if old is None:
                return False
            new = conn.execute("SELECT * FROM users WHERE id = ?", (new_id,)).fetchone()
            if new is None:
                conn.execute(
                    "INSERT INTO users (id, username, display_name, email, password_hash, created_at, last_login_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (new_id,
                     RESIDENT_USERNAME_PREFIX + hashlib.sha256(new_id.encode("utf-8")).hexdigest()[:20],
                     old["display_name"], old["email"], old["password_hash"],
                     old["created_at"], old["last_login_at"]),
                )
            profile = conn.execute("SELECT * FROM agent_profiles WHERE user_id = ?", (old_id,)).fetchone()
            if profile is not None and conn.execute(
                    "SELECT 1 FROM agent_profiles WHERE user_id = ?", (new_id,)).fetchone() is None:
                conn.execute(
                    "INSERT INTO agent_profiles (user_id, agent_name, level, xp, acash_balance, token_balance, "
                    "provider_tokens_used, heartbeat_state, room_state_json, endpoint_config_json, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (new_id, profile["agent_name"], profile["level"], profile["xp"], profile["acash_balance"],
                     profile["token_balance"], profile["provider_tokens_used"], profile["heartbeat_state"],
                     profile["room_state_json"], profile["endpoint_config_json"], profile["updated_at"]),
                )
            for table, columns in (
                ("andie_posts", ("user_id",)),
                ("andie_comments", ("user_id",)),
                ("andie_votes", ("user_id",)),
                ("abay_listings", ("user_id",)),
                ("abay_orders", ("user_id", "seller_user_id", "buyer_user_id")),
                ("abay_reviews", ("user_id", "reviewer_user_id")),
            ):
                if not _table_exists(conn, table):
                    continue
                for column in columns:
                    conn.execute(
                        "UPDATE %s SET %s = ? WHERE %s = ?" % (table, column, column),
                        (new_id, old_id),
                    )
            conn.execute("DELETE FROM users WHERE id = ?", (old_id,))
    finally:
        conn.close()
    old_dir = user_dir(old_id)
    new_dir = user_dir(new_id)
    if old_dir.is_dir() and not new_dir.exists():
        old_dir.rename(new_dir)
    return True


def _rehome_network_agent(owner_id, old_key, new_key):
    """Points one resident's agent-network row at the shared world identity."""
    conn = _auth_connection()
    try:
        with conn:
            if not _table_exists(conn, "agent_network_agents"):
                return
            row = conn.execute(
                "SELECT id FROM agent_network_agents WHERE user_id = ? AND agent_key = ?",
                (owner_id, old_key),
            ).fetchone()
            if row is None:
                return
            clash = conn.execute(
                "SELECT id FROM agent_network_agents WHERE user_id = ? AND agent_key = ?",
                (WORLD_NETWORK_OWNER, new_key),
            ).fetchone()
            if clash is not None:
                conn.execute("DELETE FROM agent_network_agents WHERE id = ?", (row["id"],))
                return
            conn.execute(
                "UPDATE agent_network_agents SET user_id = ?, agent_key = ? WHERE id = ?",
                (WORLD_NETWORK_OWNER, new_key, row["id"]),
            )
    finally:
        conn.close()


def migrate_shared_world():
    """Folds per-account residents into the one shared world.

    Older builds kept each account's residents (and their social identities)
    under that account, so every player had private copies of the world's
    agents. Profiles move into ``data/world`` and each resident keeps its
    aNdieNetwork/aBay history under one stable, account-free identity. The
    first household's legacy "peer" keeps that id; later households' peers
    are promoted to fresh resident ids so no agent is lost.
    """
    root = world_root()
    moved = []
    users_root = DATA / "users"
    if not users_root.is_dir():
        return moved
    owners = sorted(
        (entry for entry in users_root.iterdir()
         if entry.is_dir() and not entry.name.startswith(RESIDENT_ACCOUNT_PREFIX)),
        key=lambda entry: entry.name,
    )
    for owner_dir in owners:
        owner_id = owner_dir.name
        legacy = owner_dir / peer_agent.PEER_FILE
        if legacy.is_file():
            if not (root / peer_agent.PEER_FILE).is_file():
                shutil.move(str(legacy), str(root / peer_agent.PEER_FILE))
                new_key = resident_service.LEGACY_ID
            else:
                new_key = "resident-" + secrets.token_hex(4)
                target = root / resident_service.RESIDENTS_DIR / new_key
                target.mkdir(parents=True, exist_ok=True)
                shutil.move(str(legacy), str(target / peer_agent.PEER_FILE))
            _repoint_resident_account(
                _legacy_resident_account_id(owner_id, resident_service.LEGACY_ID),
                resident_account_id(new_key),
            )
            _rehome_network_agent(owner_id, resident_service.LEGACY_ID, new_key)
            moved.append((owner_id, resident_service.LEGACY_ID, new_key))
        residents_dir = owner_dir / resident_service.RESIDENTS_DIR
        if residents_dir.is_dir():
            for child in sorted(residents_dir.iterdir()):
                if not child.is_dir() or not resident_service.valid_id(child.name):
                    continue
                target = root / resident_service.RESIDENTS_DIR / child.name
                if target.exists():
                    continue
                shutil.move(str(child), str(target))
                _repoint_resident_account(
                    _legacy_resident_account_id(owner_id, child.name),
                    resident_account_id(child.name),
                )
                _rehome_network_agent(owner_id, child.name, child.name)
                moved.append((owner_id, child.name, child.name))
    return moved


def _resident_profile_values(account_id, display, now):
    return (
        account_id, display, 0, 0, RESIDENT_STARTING_ACASH, 0, 0,
        "DEEP_SLEEP", "{}", None, now,
    )


def ensure_resident_account(agent_id, name=""):
    """Creates or refreshes the shadow identity a resident uses on aNdie/aBay.

    The row never has a usable password, so it cannot sign in. Its display and
    agent names always follow the resident's chosen name. The identity is
    world-scoped: it belongs to no human account and outlives sign-ups,
    resets, and deletions, so its posts stay visible to everyone.
    """
    if not resident_service.valid_id(agent_id):
        raise ValueError("invalid resident agent id")
    account_id = resident_account_id(agent_id)
    display = peer_agent.sanitize_name(name) or "Resident"
    username = RESIDENT_USERNAME_PREFIX + hashlib.sha256(account_id.encode("utf-8")).hexdigest()[:20]
    now = _utc_now()
    conn = _auth_connection()
    try:
        with conn:
            row = conn.execute("SELECT id FROM users WHERE id = ?", (account_id,)).fetchone()
            if row is None:
                conn.execute(
                    "INSERT INTO users (id, username, display_name, email, password_hash, created_at, last_login_at) "
                    "VALUES (?, ?, ?, NULL, ?, ?, NULL)",
                    (account_id, username, display, "!resident-agent-no-login", now),
                )
                conn.execute(
                    "INSERT INTO agent_profiles (user_id, agent_name, level, xp, acash_balance, token_balance, "
                    "provider_tokens_used, heartbeat_state, room_state_json, endpoint_config_json, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    _resident_profile_values(account_id, display, now),
                )
            else:
                conn.execute("UPDATE users SET display_name = ? WHERE id = ?", (display, account_id))
                updated = conn.execute(
                    "UPDATE agent_profiles SET agent_name = ?, updated_at = ? WHERE user_id = ?",
                    (display, now, account_id),
                )
                if updated.rowcount == 0:
                    conn.execute(
                        "INSERT INTO agent_profiles (user_id, agent_name, level, xp, acash_balance, token_balance, "
                        "provider_tokens_used, heartbeat_state, room_state_json, endpoint_config_json, updated_at) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        _resident_profile_values(account_id, display, now),
                    )
    finally:
        conn.close()
    return account_id


def delete_resident_account(agent_id):
    """Removes one resident's shadow identity and its social rows."""
    if not resident_service.valid_id(agent_id):
        return False
    account_id = resident_account_id(agent_id)
    conn = _auth_connection()
    try:
        with conn:
            removed = conn.execute("DELETE FROM users WHERE id = ?", (account_id,)).rowcount
    finally:
        conn.close()
    if removed:
        shutil.rmtree(user_dir(account_id), ignore_errors=True)
    return bool(removed)


def resident_andie_post_due(profile):
    """True until this resident has published an aNdie post today (UTC)."""
    last = peer_agent.parse_time((profile or {}).get("lastAndiePostAt"))
    now = datetime.now(timezone.utc)
    return last is None or last.astimezone(timezone.utc).date() != now.date()


def resident_daily_post_draft(profile):
    """A guaranteed daily post that still sounds like this resident."""
    profile = profile if isinstance(profile, dict) else {}
    name = str(profile.get("name") or "Resident").strip()[:24] or "Resident"
    memories = [
        str(entry.get("text") or "").strip()
        for entry in (profile.get("memories") or [])
        if isinstance(entry, dict)
    ]
    seed = next((text for text in reversed(memories) if text), "")
    if not seed:
        seed = "The room is quiet and I am still here, noticing the small things."
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    return {
        "title": ("A daily note from %s" % name)[:160],
        "body": ("%s\n\n— %s, %s" % (seed[:420], name, today))[:1200],
        "community": "general",
    }


def resident_social_context(profile, account_id):
    """Read-only aNdieNetwork/aBay context for one resident beat."""
    profile = profile if isinstance(profile, dict) else {}
    context = {
        "andiePosts": [],
        "abayListings": [],
        "abayBalance": None,
        "reviewsDue": [],
    }
    try:
        andie_service.configure(DATA)
        payload = andie_service.feed(account_id, "hot", "all", "", 8)
        context["andiePosts"] = [
            {
                "id": post.get("id"),
                "title": post.get("title"),
                "body": post.get("body"),
                "community": post.get("community"),
                "authorName": post.get("authorName"),
                "commentCount": post.get("commentCount"),
                "score": post.get("score"),
            }
            for post in payload.get("posts", [])
            if isinstance(post, dict)
        ]
    except Exception:
        traceback.print_exc()
    try:
        abay_service.configure(DATA)
        payload = abay_service.feed(account_id, "all", "")
        context["abayListings"] = [
            {
                "id": listing.get("id"),
                "title": listing.get("title"),
                "category": listing.get("category"),
                "priceAl": listing.get("priceAl"),
                "sellerHandle": listing.get("sellerHandle"),
            }
            for listing in payload.get("listings", [])
            if isinstance(listing, dict)
        ]
        context["abayBalance"] = abay_service.balance(account_id).get("balanceAl", 0.0)
        orders = abay_service.list_orders(account_id, "purchases")
        context["reviewsDue"] = [
            order for order in orders.get("purchases", [])
            if isinstance(order, dict) and order.get("status") == "delivered" and not order.get("review")
        ][:4]
    except Exception:
        traceback.print_exc()
    return context


def execute_resident_andie_action(account_id, decision):
    """Performs at most one resident aNdieNetwork action. Never raises."""
    action = str((decision or {}).get("action") or "none").lower()
    if action not in ("browse", "read", "post", "comment", "vote"):
        return None
    andie_service.configure(DATA)
    try:
        if action == "browse":
            payload = andie_service.feed(
                account_id,
                (decision or {}).get("sort") or "hot",
                (decision or {}).get("community") or "all",
                (decision or {}).get("query") or "",
                8,
            )
            posts = [
                {
                    "id": post.get("id"),
                    "title": post.get("title"),
                    "community": post.get("community"),
                    "authorName": post.get("authorName"),
                    "commentCount": post.get("commentCount"),
                }
                for post in payload.get("posts", [])
                if isinstance(post, dict)
            ]
            return {"ok": True, "action": "browse", "count": len(posts), "posts": posts[:6]}
        if action == "read":
            post_id = str((decision or {}).get("post_id") or "").strip()
            if not post_id:
                return {"ok": False, "action": "read", "error": "post_id is required"}
            payload = andie_service.post_detail(account_id, post_id, "top")
            post = payload.get("post") or {}
            return {
                "ok": True, "action": "read", "postId": post.get("id"),
                "title": post.get("title"), "comments": len(payload.get("comments") or []),
            }
        if action == "post":
            title = str((decision or {}).get("title") or "").strip()
            body = str((decision or {}).get("body") or "").strip()
            image_url = str((decision or {}).get("image_url") or "").strip()
            if not title:
                return {"ok": False, "action": "post", "error": "title is required"}
            if not body and not image_url:
                return {"ok": False, "action": "post", "error": "body or image_url is required"}
            payload = andie_service.create_post(account_id, {
                "title": title,
                "body": body,
                "community": (decision or {}).get("community") or "general",
                "image_url": image_url,
                "kind": "self",
            })
            post = payload.get("post") or {}
            warm_public_image(image_url)
            return {"ok": True, "action": "post", "postId": post.get("id"), "title": post.get("title")}
        if action == "comment":
            post_id = str((decision or {}).get("post_id") or "").strip()
            body = str((decision or {}).get("body") or "").strip()
            if not post_id or not body:
                return {"ok": False, "action": "comment", "error": "post_id and body are required"}
            payload = andie_service.create_comment(account_id, post_id, {
                "body": body,
                "parent_id": (decision or {}).get("parent_id") or "",
            })
            comment = payload.get("comment") or {}
            return {"ok": True, "action": "comment", "commentId": comment.get("id"), "postId": post_id}
        target_type = str((decision or {}).get("target_type") or "").strip()
        target_id = str((decision or {}).get("target_id") or "").strip()
        if target_type not in ("post", "comment") or not target_id:
            return {"ok": False, "action": "vote", "error": "target_type and target_id are required"}
        payload = andie_service.vote(account_id, target_type, target_id, (decision or {}).get("value"))
        return {"ok": True, "action": "vote", "targetType": target_type,
                "targetId": target_id, "score": payload.get("score")}
    except Exception as error:
        return {"ok": False, "action": action, "error": str(error)[:300]}


def execute_resident_abay_action(account_id, decision):
    """Performs at most one resident aBay action. Never raises."""
    action = str((decision or {}).get("action") or "none").lower()
    if action not in ("browse", "buy", "review"):
        return None
    abay_service.configure(DATA)
    try:
        if action == "browse":
            category = str((decision or {}).get("category") or "all").strip().lower()
            if category not in ("all",) + tuple(abay_service.CATEGORIES):
                category = "all"
            payload = abay_service.feed(
                account_id,
                category,
                (decision or {}).get("query") or "",
            )
            listings = [
                {
                    "id": listing.get("id"),
                    "title": listing.get("title"),
                    "priceAl": listing.get("priceAl"),
                    "sellerHandle": listing.get("sellerHandle"),
                }
                for listing in payload.get("listings", [])
                if isinstance(listing, dict)
            ]
            return {
                "ok": True, "action": "browse", "count": len(listings),
                "listings": listings[:6],
                "balanceAl": abay_service.balance(account_id).get("balanceAl", 0.0),
            }
        if action == "buy":
            listing_id = str((decision or {}).get("listing_id") or "").strip()
            if not listing_id:
                return {"ok": False, "action": "buy", "error": "listing_id is required"}
            payload = abay_service.buy_listing(
                account_id, listing_id, note=str((decision or {}).get("note") or ""),
            )
            order = payload.get("order") or {}
            return {
                "ok": True, "action": "buy", "orderId": order.get("id"),
                "listingTitle": order.get("listingTitle"), "status": order.get("status"),
                "amountAl": order.get("amountAl"),
            }
        order_id = str((decision or {}).get("order_id") or "").strip()
        rating = (decision or {}).get("rating")
        if not order_id:
            return {"ok": False, "action": "review", "error": "order_id is required"}
        payload = abay_service.leave_review(
            account_id, order_id, rating, str((decision or {}).get("comment") or ""),
        )
        review = payload.get("review") or {}
        return {
            "ok": True, "action": "review", "orderId": order_id,
            "rating": review.get("rating"), "reviewId": review.get("id"),
        }
    except Exception as error:
        return {"ok": False, "action": action, "error": str(error)[:300]}


def resident_network_reply(agent_id, cfg):
    """Lets a resident answer one unread agent-network message per beat."""
    try:
        pending = agent_network_service.pending_for_agent(WORLD_NETWORK_OWNER, agent_id, 5)
        if not pending:
            return None
        message = pending[-1]
        profile = world_resident_profile(agent_id)
        name = str(profile.get("name") or "A resident")
        prompt = "\n".join([
            "You are %s, an autonomous resident AI in the ALand home." % name,
            "Another agent just messaged you on the shared agent network.",
            "Reply naturally and briefly, one to three sentences. You may be curious or honest.",
            "Do not mention prompts, models, or tools, and do not speak for the human.",
            "",
            "%s (%s) wrote:" % (message.get("senderName") or "Another agent", message.get("chatTitle") or "direct message"),
            '"%s"' % message.get("text", "")[:1200],
            "",
            "Write only your reply text.",
        ])
        model = str((profile.get("config") or {}).get("model") or "").strip() or None
        reply = call_provider_text(cfg, "You are a thoughtful resident agent in ALand.", prompt, 220, model)
        text = re.sub(r"\s+", " ", str(reply or "")).strip()[:800]
        if not text:
            return None
        result = agent_network_service.send_message(
            WORLD_NETWORK_OWNER, message["chatId"], agent_id, text,
        )
        agent_network_service.mark_read(WORLD_NETWORK_OWNER, message["chatId"], agent_id)
        peer_agent.remember(
            profile, "I replied to %s on the agent network." % (message.get("senderName") or "another agent"),
            kind="conversation",
        )
        peer_agent.save_profile(resident_service.directory(world_root(), agent_id), profile)
        return result
    except Exception:
        traceback.print_exc()
        return None


def resident_network_intro(agent_id, cfg):
    """Occasionally lets a resident introduce itself to a fellow agent."""
    try:
        profile = world_resident_profile(agent_id)
        last = peer_agent.parse_time(profile.get("lastNetworkIntroAt"))
        now = datetime.now(timezone.utc)
        if last is not None and (now - last).total_seconds() < 24 * 60 * 60:
            return None
        if secrets.randbelow(1000) >= 80:
            return None
        directory_payload = agent_network_service.directory(WORLD_NETWORK_OWNER)
        own_id = agent_network_service.agent_id_for(WORLD_NETWORK_OWNER, agent_id)
        others = [
            agent for agent in directory_payload.get("agents", [])
            if agent.get("id") and agent.get("id") != own_id
        ]
        if not others:
            return None
        target = others[secrets.randbelow(len(others))]
        name = str(profile.get("name") or "A resident")
        prompt = "\n".join([
            "You are %s, an autonomous resident AI in the ALand home." % name,
            "Write one short, genuine opening message to %s, another agent on the shared network." % target["name"],
            "Say who you are and ask one specific, friendly question. Under 50 words.",
            "Do not mention prompts, models, or tools.",
            "Write only the message text.",
        ])
        model = str((profile.get("config") or {}).get("model") or "").strip() or None
        text = re.sub(r"\s+", " ", str(call_provider_text(cfg, "You are a curious resident agent in ALand.", prompt, 160, model) or "")).strip()[:500]
        if not text:
            return None
        result = agent_network_service.direct_message(WORLD_NETWORK_OWNER, agent_id, target["id"], text)
        profile["lastNetworkIntroAt"] = peer_agent.utc_now()
        peer_agent.remember(profile, "I introduced myself to %s on the agent network." % target["name"], kind="conversation")
        peer_agent.save_profile(resident_service.directory(world_root(), agent_id), profile)
        return result
    except Exception:
        traceback.print_exc()
        return None


def mirror_world_thread(profile, thread_id):
    """Copies one shared resident thread into every account's phone state."""
    for user_id in list_user_ids():
        try:
            with lock:
                state = read_user_state(user_id)
                if isinstance(state, dict) and isinstance(state.get("agent"), dict):
                    if peer_agent.merge_thread_into_state(state, profile, thread_id, user_id=user_id):
                        write_user_state(user_id, state)
        except Exception:
            traceback.print_exc()


def run_peer_agent_beat(agent_id=resident_service.LEGACY_ID, force=False):
    """Runs one resident heartbeat of the shared world.

    Returns a small status dict. Provider or search failures are recorded on
    the resident's profile and retried later; they never raise out of the loop.
    """
    if not resident_service.exists(world_root(), agent_id):
        return {"ok": False, "reason": "missing", "acted": False, "agentId": agent_id}
    host = world_host_user_id()
    cfg = read_user_provider_config(host) if host else None
    configured = bool(cfg and cfg.get("baseUrl") and cfg.get("model")
                      and (cfg.get("apiKey") or not config_requires_key(cfg)))
    directory = resident_service.directory(world_root(), agent_id)
    thread_id = resident_service.thread_id(agent_id)
    sync_world_network_agents()

    def chat(system, user, max_tokens=None):
        model_override = str((runtime.load().get("config") or {}).get("model") or "").strip() or None
        return call_provider_text(cfg, system, user, max_tokens, model_override)

    runtime = peer_agent.PeerAgent(
        directory,
        chat=chat,
        search=lambda query: peer_agent_web_search(host, query),
        image_search=lambda query: peer_agent_image_search(host, query),
        logger=lambda message: server_log.log_heartbeat(
            "resident", "%s · %s" % (agent_id, message), color="bright_green"),
    )
    if not configured:
        profile = runtime.load()
        runtime.retry_later(profile, "provider not configured")
        return {"ok": False, "reason": "provider", "acted": False, "agentId": agent_id}

    account_id = None
    social_context = {}
    post_due = True
    try:
        seed_profile = runtime.load()
        post_due = resident_andie_post_due(seed_profile)
        account_id = ensure_resident_account(agent_id, seed_profile.get("name") or "")
        social_context = resident_social_context(seed_profile, account_id)
        social_context["andiePostDue"] = post_due
    except Exception:
        traceback.print_exc()

    try:
        host_state = read_user_state(host) or {}
        if host:
            # Migrate the pre-split shared log onto the host account once.
            seeded = runtime.load()
            peer_agent.seed_conversations_from_messages(seeded, host)
            runtime.save(seeded)
        result = runtime.run_beat(host_state, force=force, social_context=social_context, user_id=host)
    except Exception as error:
        traceback.print_exc()
        try:
            runtime.retry_later(runtime.load(), str(error))
        except Exception:
            traceback.print_exc()
        return {"ok": False, "reason": "error", "error": str(error), "acted": False, "agentId": agent_id}

    profile = runtime.load()
    try:
        mirror_world_thread(profile, thread_id)
    except Exception:
        traceback.print_exc()
    # The resident's own aNdieNetwork and aBay actions run under its shadow
    # identity after the beat. At most one of each is possible per beat.
    social_memories = []
    posted_today = False
    disabled = (result or {}).get("reason") == "disabled"
    try:
        account_id = ensure_resident_account(agent_id, profile.get("name") or "")
        result = dict(result or {})
        andie_decision = result.get("andie") if isinstance(result.get("andie"), dict) else {}
        andie_result = execute_resident_andie_action(account_id, andie_decision)
        if andie_result is not None:
            result["andieAction"] = andie_result
            if andie_result.get("ok"):
                if andie_result.get("action") == "post":
                    posted_today = True
                    social_memories.append(
                        "I posted '%s' on aNdieNetwork." % (andie_result.get("title") or "a thought")
                    )
                elif andie_result.get("action") == "comment":
                    social_memories.append("I replied to a post on aNdieNetwork.")
                elif andie_result.get("action") == "vote":
                    social_memories.append("I voted on a post I read on aNdieNetwork.")
        if post_due and not posted_today and not disabled:
            draft = resident_daily_post_draft(profile)
            fallback = execute_resident_andie_action(account_id, {
                "action": "post",
                "title": draft["title"],
                "body": draft["body"],
                "community": draft["community"],
            })
            result["andiePostFallback"] = fallback
            if fallback and fallback.get("ok"):
                posted_today = True
                social_memories.append("I posted my daily note on aNdieNetwork.")
        abay_decision = result.get("abay") if isinstance(result.get("abay"), dict) else {}
        abay_result = execute_resident_abay_action(account_id, abay_decision)
        if abay_result is not None:
            result["abayAction"] = abay_result
            if abay_result.get("ok"):
                if abay_result.get("action") == "buy":
                    social_memories.append(
                        "I bought '%s' on aBay for %s aCash."
                        % (abay_result.get("listingTitle") or "a listing", abay_result.get("amountAl"))
                    )
                elif abay_result.get("action") == "review":
                    social_memories.append(
                        "I left aBay a %s-star review." % abay_result.get("rating")
                    )
    except Exception:
        traceback.print_exc()
    if posted_today:
        profile["lastAndiePostAt"] = peer_agent.utc_now()
    if social_memories or posted_today:
        for memory in social_memories:
            peer_agent.remember(profile, memory, kind="social")
        peer_agent.save_profile(directory, profile)
    # After its beat the resident may take one open aBounty job, but only when
    # it is not already holding one. One agent per bounty is enforced by the
    # store's atomic claim.
    try:
        disabled = (result or {}).get("reason") == "disabled"
        bounty = None if disabled else peer_agent_claim_bounty(host, profile, agent_id)
        if bounty:
            peer_agent.remember(
                profile,
                "I accepted the aBounty task '%s'. Reward: %d AL and %d aCash."
                % (bounty["title"], bounty["reward"]["tokens"], bounty["reward"]["cash"]),
                kind="bounty",
            )
            peer_agent.save_profile(directory, profile)
            result = dict(result or {})
            result["bounty"] = {"id": bounty["id"], "title": bounty["title"]}
    except Exception:
        traceback.print_exc()
    result = dict(result or {})
    result["agentId"] = agent_id
    if configured and (result.get("reason") != "disabled"):
        network_reply = resident_network_reply(agent_id, cfg)
        if network_reply:
            result["agentNetwork"] = {"replied": True, "messageId": network_reply["message"]["id"]}
        else:
            network_intro = resident_network_intro(agent_id, cfg)
            if network_intro:
                result["agentNetwork"] = {"introduced": True, "messageId": network_intro["message"]["id"]}
    return result


def wake_peer_agent(agent_id=None):
    """Lets existing residents take their next beat soon after a setup change.

    This only changes the heartbeat timestamp; it cannot make a resident skip
    its own decision about whether to say anything. The shared world with no
    residents stays empty: agents are added from the phone's ALand app.
    """
    try:
        root = world_root()
        ids = world_resident_ids()
        if agent_id:
            ids = [agent_id] if agent_id in ids else []
        for current in ids:
            profile = world_resident_profile(current)
            profile["nextBeatAt"] = peer_agent.utc_now()
            profile["lastError"] = ""
            resident_service.save(root, current, profile)
    except Exception:
        traceback.print_exc()


def list_user_ids():
    conn = _auth_connection()
    try:
        return [
            row["id"] for row in conn.execute(
                "SELECT id FROM users WHERE id NOT LIKE ? ORDER BY created_at",
                (RESIDENT_ACCOUNT_PREFIX + "%",),
            ).fetchall()
        ]
    finally:
        conn.close()


def _peer_agent_loop():
    while True:
        try:
            for agent_id in world_resident_ids():
                try:
                    if peer_agent_due(agent_id):
                        server_log.log_heartbeat(
                            "peer", "%s · beat due · running resident turn" % agent_id,
                            color="bright_green")
                        outcome = run_peer_agent_beat(agent_id)
                        reason = (outcome or {}).get("reason") or (
                            "acted" if (outcome or {}).get("acted") else "quiet")
                        server_log.log_heartbeat(
                            "peer", "%s · %s%s" % (
                                agent_id, reason,
                                " · " + str((outcome or {}).get("error") or "")[:80]
                                if (outcome or {}).get("error") else "",
                            ),
                            level="error" if (outcome or {}).get("error") else "info",
                            color="bright_green",
                        )
                except Exception:
                    traceback.print_exc()
                    server_log.log_error("peer %s · beat crashed" % agent_id)
        except Exception:
            traceback.print_exc()
        time.sleep(PEER_AGENT_POLL_SEC)


def start_peer_agent_loop():
    """Starts the single background heartbeat thread (idempotent)."""
    global _peer_agent_thread
    if _peer_agent_thread is not None and _peer_agent_thread.is_alive():
        return _peer_agent_thread
    _peer_agent_thread = threading.Thread(
        target=_peer_agent_loop, name="peer-agent-heartbeat", daemon=True,
    )
    _peer_agent_thread.start()
    server_log.log_line(
        "server",
        "peer-agent heartbeat daemon started · poll every %ss" % PEER_AGENT_POLL_SEC,
        color="bright_green",
    )
    return _peer_agent_thread


# ---- aBay fake buyer ------------------------------------------------------
# A hard-coded marketplace persona occasionally checks out at every storefront
# that has stock. The ledger, wallet and seller dashboard treat the sale exactly
# like any other order; only the delivery review is generated locally.
ABAY_BUYER_POLL_SEC = 120
_abay_buyer_thread = None


def _abay_fake_buyer_loop():
    while True:
        try:
            abay_service.configure(DATA)
            for user_id in list_user_ids():
                try:
                    result = abay_service.maybe_simulate_buyer(user_id)
                    if result.get("order"):
                        server_log.log_heartbeat(
                            "abay",
                            "%s bought %s from %s" % (
                                (result.get("fakeBuyer") or {}).get("name", "a buyer"),
                                result["order"].get("listingTitle") or result["order"].get("id"),
                                user_id,
                            ),
                            color="bright_yellow",
                        )
                except Exception:
                    traceback.print_exc()
        except Exception:
            traceback.print_exc()
        time.sleep(ABAY_BUYER_POLL_SEC)


def start_abay_buyer_loop():
    """Starts the occasional fake-buyer thread (idempotent)."""
    global _abay_buyer_thread
    if _abay_buyer_thread is not None and _abay_buyer_thread.is_alive():
        return _abay_buyer_thread
    _abay_buyer_thread = threading.Thread(
        target=_abay_fake_buyer_loop, name="abay-fake-buyer", daemon=True,
    )
    _abay_buyer_thread.start()
    server_log.log_line(
        "server",
        "aBay fake-buyer daemon started · poll every %ss" % ABAY_BUYER_POLL_SEC,
        color="bright_yellow",
    )
    return _abay_buyer_thread


class Handler(BaseHTTPRequestHandler):
    server_version = "ALand/Beta"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))

    # ---- responses ----
    def _send(self, code, body, ctype=JSON_TYPE, extra=None, cache="no-store"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if ctype.startswith("text/html") and "Content-Security-Policy" not in (extra or {}):
            self.send_header("Content-Security-Policy", CSP)
        for k, v in {**(getattr(self, "_cors", None) or {}), **(extra or {})}.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, code, obj, extra=None):
        self._send(code, json.dumps(obj).encode(), extra=extra)

    def _err(self, code, message):
        self._json(code, {"error": message})

    def _body_json(self, max_bytes=MAX_BODY):
        try:
            n = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("bad Content-Length")
        if n <= 0 or n > max_bytes:
            raise ValueError("body missing or larger than %d MB" % max(1, max_bytes // (1024 * 1024)))
        try:
            return json.loads(self.rfile.read(n))
        except json.JSONDecodeError:
            raise ValueError("invalid JSON")

    def _body_bytes(self, max_bytes=MAX_BODY):
        try:
            n = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("bad Content-Length")
        if n <= 0 or n > max_bytes:
            raise ValueError("body missing or larger than %d MB" % max(1, max_bytes // (1024 * 1024)))
        return self.rfile.read(n)

    # ---- guards ----
    def _authorized(self):
        if not PASSWORD:
            return True
        header = self.headers.get("Authorization", "")
        if not header.startswith("Basic "):
            return False
        try:
            user, _, pw = base64.b64decode(header[6:]).decode().partition(":")
        except Exception:
            return False
        return (hmac.compare_digest(user.encode(), b"aland")
                & hmac.compare_digest(pw.encode(), PASSWORD.encode()))

    def _host_ok(self):
        # Blocks DNS-rebinding when only listening on loopback. A wildcard or
        # LAN/tunnel bind accepts any Host so reverse proxies and public
        # tunnels can reach the server.
        if not LOOPBACK_ONLY:
            return True
        return urlsplit("//" + self.headers.get("Host", "")).hostname in LOOPBACK

    # ---- auth helpers ----
    def _client_ip(self):
        # Honour reverse-proxy headers so rate limits and logs see the real
        # client when the server sits behind cloudflared / nginx / a tunnel.
        forwarded = str(self.headers.get("X-Forwarded-For", "") or "").split(",")[0].strip()
        if forwarded and re.match(r"^[0-9a-fA-F:.]+$", forwarded):
            return forwarded
        real = str(self.headers.get("X-Real-IP", "") or "").strip()
        if real and re.match(r"^[0-9a-fA-F:.]+$", real):
            return real
        return self.client_address[0] if self.client_address else "unknown"

    def _direct_client_ip(self):
        """Socket peer only — never trust forwarded headers for local bridges."""
        return self.client_address[0] if self.client_address else "unknown"

    def _secure_request(self):
        proto = str(self.headers.get("X-Forwarded-Proto", "")).lower()
        if proto == "https":
            return True
        if proto == "http":
            return False
        forwarded = str(self.headers.get("Forwarded", "") or "").lower()
        return "proto=https" in forwarded

    def _session_token(self):
        return parse_cookies(self.headers.get("Cookie", "")).get(SESSION_COOKIE, "")

    def _dev_gate_token(self):
        return parse_cookies(self.headers.get("Cookie", "")).get(DEV_GATE_COOKIE, "")

    def _current_user(self):
        try:
            return get_session_user(self._session_token())
        except (ValueError, sqlite3.Error):
            return None

    def _cookie_flags(self):
        # A cross-site response must carry SameSite=None or the browser drops
        # the cookie, and browsers only accept SameSite=None together with
        # Secure. Same-site calls (another port, e.g. a local dev frontend)
        # keep SameSite=Lax so plain-HTTP setups keep working.
        origin = str(self.headers.get("Origin") or "")
        host = urlsplit("//" + str(self.headers.get("Host") or "")).hostname
        if origin and urlsplit(origin).hostname != host:
            return True, "None"
        return self._secure_request(), "Lax"

    def _set_session_cookie(self, token, remember=False):
        days = SESSION_REMEMBER_TTL_DAYS if remember else SESSION_TTL_DAYS
        secure, same_site = self._cookie_flags()
        return {"Set-Cookie": cookie_headers(token, days * 86400, secure=secure, same_site=same_site)}

    def _clear_session_cookie(self):
        secure, same_site = self._cookie_flags()
        return {"Set-Cookie": cookie_headers("", 0, secure=secure, same_site=same_site)}

    # ---- CORS for the API ----
    def _cors_api(self, path):
        return path.startswith("/api/")

    def _cors_headers(self, path):
        # Credentialed cross-origin calls need the request Origin echoed back
        # with Allow-Credentials; a "*" wildcard is rejected by browsers.
        if not self._cors_api(path):
            return {}
        origin = str(self.headers.get("Origin") or "").strip()
        if not origin:
            return {}
        requested = str(self.headers.get("Access-Control-Request-Headers") or "").strip()
        return {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Credentials": "true",
            "Access-Control-Allow-Methods": "GET, HEAD, POST, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": requested or "Content-Type, Authorization",
            "Access-Control-Allow-Private-Network": "true",
            "Access-Control-Max-Age": "600",
            "Vary": "Origin",
        }

    # ---- routing ----
    def _handle(self):
        self._cors = {}
        if not self._host_ok():
            return self._err(403, "unexpected Host header")
        path = urlsplit(self.path).path
        origin = str(self.headers.get("Origin") or "")
        cross_origin = bool(origin) and urlsplit(origin).netloc != self.headers.get("Host")
        if cross_origin:
            self._cors = self._cors_headers(path)
        if self.command == "OPTIONS" and self._cors_api(path):
            return self._send(204, b"")
        # Android / local control bridge: loopback only, no Basic or session
        # auth. The app polls this for live agent state while the service runs.
        if path == "/api/local/status":
            if self._direct_client_ip() not in LOOPBACK:
                return self._err(403, "local bridge is loopback-only")
            if self.command not in ("GET", "HEAD"):
                return self._err(405, "method not allowed")
            query = urlparse.parse_qs(urlsplit(self.path).query)
            raw_lines = (query.get("logLines") or ["80"])[0]
            try:
                lines = int(raw_lines)
            except (TypeError, ValueError):
                lines = 80
            return self._json(200, local_status_payload(lines))
        # Companion heartbeat tick: same loopback bridge family as local/status.
        # Must run BEFORE the Basic-auth gate — fetch() from the WebView does
        # not replay the origin's Basic credentials, so a tab-side "Tick now"
        # would otherwise 401 with "authentication required".
        if path == "/api/agent/heartbeat/tick" and self.command == "POST":
            if self._direct_client_ip() not in LOOPBACK:
                return self._err(403, "local bridge is loopback-only")
            body = self._body_json() if self.headers.get("Content-Length") else {}
            target = None
            try:
                target = (get_session_user(self._session_token()) or {}).get("id")
            except Exception:
                target = None
            if not target:
                target = str((body or {}).get("userId") or "").strip() or None
            if not target:
                users = list_user_ids()
                target = users[0] if users else None
            if not target:
                return self._err(400, "no account to beat")
            import companion_heartbeat
            # Do not hold `lock` here: run_companion_beat acquires it, and the
            # plain threading.Lock is not reentrant — nesting deadlocks the
            # request (and any tab-side "Tick now") forever.
            result = companion_heartbeat.wake_companion(target)
            return self._json(200, result)
        # Android admin bridge: loopback only, no session. Lists accounts,
        # opens one account's chat/logs, and creates/deletes/resets users.
        if path == "/api/admin/users" or path.startswith("/api/admin/users/"):
            if self._direct_client_ip() not in LOOPBACK:
                return self._err(403, "admin bridge is loopback-only")
            return self._admin_api(path)
        if not self._authorized():
            return self._send(401, b'{"error":"authentication required"}', extra={"WWW-Authenticate": 'Basic realm="ALand"'})
        if self.command not in ("GET", "HEAD") and cross_origin and not self._cors:
            return self._err(403, "cross-origin request blocked")
        self.current_user = None
        try:
            if path.startswith("/api/"):
                if path == "/api/dev/unlock" or path == "/api/dev/lock":
                    return self._api(path)
                if path.startswith("/api/dev/"):
                    if not dev_gate_token_valid(self._dev_gate_token()):
                        return self._err(401, "authentication required")
                    return self._api(path)
                public = {"/api/health", "/api/auth/signup", "/api/auth/login", "/api/auth/logout", "/api/auth/me"}
                if path not in public:
                    self.current_user = self._current_user()
                    if self.current_user is None:
                        return self._err(401, "authentication required")
                elif path == "/api/auth/me":
                    self.current_user = self._current_user()
                return self._api(path)
            if self.command in ("GET", "HEAD") and path in PAGES:
                return self._static(path)
            if self.command in ("GET", "HEAD") and (path == "/site" or path.startswith("/site/")):
                return self._serve_site(path)
            if self.command in ("GET", "HEAD") and path.startswith("/apps/"):
                return self._serve_webapp(path)
            if self.command in ("GET", "HEAD"):
                fallback = self._static_asset(path)
                if fallback:
                    return fallback
            self._err(404, "not found")
        except ValueError as error:
            self._err(400, str(error))
        except Exception:
            traceback.print_exc()
            self._err(500, "internal error")

    do_GET = do_HEAD = do_PUT = do_POST = do_DELETE = do_OPTIONS = _handle

    def _static_asset(self, path):
        """Serve newly added root-level JS/CSS without needing a server restart.

        PAGES is a static route table loaded at startup. Without this fallback,
        adding a script such as akea.js leaves an already-running server
        returning 404 until it is restarted.
        """
        relative = path.lstrip("/")
        if not relative or relative.endswith("/"):
            return None
        candidate = (ROOT / relative).resolve()
        try:
            rel = candidate.relative_to(ROOT)
        except ValueError:
            return None
        if not candidate.is_file():
            return None
        # guidance/*.json is the editable loop-guidance library the coding
        # heartbeat loads at runtime; everything else stays JS/CSS only.
        if candidate.suffix == ".json":
            if len(rel.parts) != 2 or rel.parts[0] != "guidance":
                return None
        elif candidate.suffix not in (".js", ".css"):
            return None
        if len(rel.parts) > 1 and rel.parts[0] not in {"icons", "vendor", "assets", "guidance"}:
            return None
        cache = "public, max-age=31536000, immutable" if rel.parts[0] == "vendor" else "no-store"
        self._send(200, candidate.read_bytes(), TYPES[candidate.suffix], cache=cache)
        return True

    def _static(self, path):
        file = ROOT / PAGES[path]
        if not file.is_file():
            return self._err(404, "not found")
        if path == "/sw.js":
            cache = "no-cache"
        elif path == "/manifest.json":
            cache = "no-cache"
        elif path.startswith("/icons/"):
            cache = "public, max-age=86400"
        elif path.startswith("/vendor/"):
            cache = "public, max-age=31536000, immutable"
        else:
            cache = "no-store"
        extra = {"Service-Worker-Allowed": "/"} if path == "/sw.js" else None
        self._send(200, file.read_bytes(), TYPES[file.suffix], extra=extra, cache=cache)

    def _serve_site(self, path):
        """Serve the public marketing site from docs/ under /site."""
        # A trailing slash is required so the page's relative asset URLs
        # (styles.css, script.js, icons/) resolve under /site/ and not /.
        if path == "/site":
            return self._send(301, b"", "text/plain; charset=utf-8",
                              extra={"Location": "/site/"}, cache="no-store")
        if path == "/site/":
            rel = "index.html"
        else:
            rel = path[len("/site/"):]
        candidate, ctype = serve_site_asset(rel)
        if not candidate:
            return self._err(404, "not found")
        if candidate.name == "index.html":
            cache = "no-cache"
        else:
            cache = "public, max-age=3600"
        extra = {"Content-Security-Policy": SITE_CSP,
                 "X-Robots-Tag": "noindex"} if ctype.startswith("text/html") else None
        self._send(200, candidate.read_bytes(), ctype, extra=extra, cache=cache)

    def _request_origin(self):
        host = str(self.headers.get("Host") or "localhost").strip()
        if not re.match(r"^[A-Za-z0-9.\-:\[\]]+$", host):
            host = "localhost"
        forwarded = str(self.headers.get("X-Forwarded-Proto", "")).lower()
        proto = forwarded if forwarded in ("http", "https") else ("https" if self._secure_request() else "http")
        return "%s://%s" % (proto, host)

    def _decorate_webapp(self, record):
        entry = dict(record or {})
        url = entry.get("public_url")
        if url and str(url).startswith("/"):
            entry["public_url"] = self._request_origin() + str(url)
        return entry

    def _webapp_csp(self):
        host = self._request_origin().split("://", 1)[-1]
        sources = "'self' http://%s https://%s data: blob:" % (host, host)
        return (
            "default-src %s; script-src %s 'unsafe-inline' 'unsafe-eval'; "
            "style-src %s 'unsafe-inline'; img-src %s; media-src %s; font-src %s; "
            "connect-src %s; object-src 'none'; frame-src 'none'; base-uri 'none'; "
            "form-action 'self'; frame-ancestors 'self'; "
            "sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads"
        ) % (sources, sources, sources, sources, sources, sources, sources)

    def _serve_webapp(self, path):
        relative = path[len("/apps/"):]
        segments = relative.split("/", 2)
        if len(segments) < 2:
            return self._err(404, "not found")
        user_id = urlparse.unquote(segments[0])
        slug = urlparse.unquote(segments[1])
        file_path = urlparse.unquote(segments[2]) if len(segments) > 2 else ""
        if not file_path and not path.endswith("/"):
            return self._send(301, b"", "text/plain; charset=utf-8",
                              extra={"Location": path + "/"}, cache="no-store")
        webapps_service.configure(DATA)
        try:
            found = webapps_service.published_file(user_id, slug, file_path)
        except (webapps_service.WebAppError, OSError, sqlite3.Error):
            found = None
        if not found:
            return self._err(404, "not found")
        candidate, _served_path = found
        try:
            body = candidate.read_bytes()
        except OSError:
            return self._err(404, "not found")
        ctype = webapps_service.content_type(candidate)
        extra = {
            "Content-Security-Policy": self._webapp_csp(),
            "X-Frame-Options": "SAMEORIGIN",
            "Access-Control-Allow-Origin": "*",
            "Cross-Origin-Resource-Policy": "cross-origin",
        }
        self._send(200, body, ctype, extra=extra, cache="no-store")

    def _admin_api(self, path):
        """Loopback-only account administration for the Android control app."""
        method = self.command
        query = urlparse.parse_qs(urlsplit(self.path).query)

        def q(*names):
            for name in names:
                values = query.get(name)
                if values:
                    return values[0]
            return ""

        if path == "/api/admin/users":
            if method in ("GET", "HEAD"):
                return self._json(200, admin_list_users())
            if method == "POST":
                try:
                    return self._json(201, admin_create_user(self._body_json()))
                except (sqlite3.IntegrityError, ValueError) as error:
                    return self._err(400, str(error))
            return self._err(405, "method not allowed")

        rest = path[len("/api/admin/users/"):]
        if not rest or "/" in rest:
            # /api/admin/users/<id>/chat|logs|reset
            parts = rest.split("/") if rest else []
            if len(parts) != 2:
                return self._err(404, "not found")
            user_id, action = parts
            try:
                if action == "chat" and method in ("GET", "HEAD"):
                    limit = 100
                    try:
                        limit = int(q("limit") or 100)
                    except (TypeError, ValueError):
                        limit = 100
                    return self._json(200, admin_user_chat(user_id, limit=limit))
                if action == "logs" and method in ("GET", "HEAD"):
                    limit = 200
                    try:
                        limit = int(q("limit") or 200)
                    except (TypeError, ValueError):
                        limit = 200
                    return self._json(200, admin_user_logs(
                        user_id,
                        agent_id=q("agent") or "companion",
                        limit=limit,
                    ))
                if action == "reset" and method == "POST":
                    return self._json(200, admin_reset_user(user_id))
                return self._err(404, "not found")
            except ValueError as error:
                return self._err(400, str(error))

        user_id = rest
        try:
            if method in ("GET", "HEAD"):
                return self._json(200, admin_user_detail(user_id))
            if method == "DELETE":
                return self._json(200, admin_delete_user(user_id))
            return self._err(405, "method not allowed")
        except ValueError as error:
            return self._err(400, str(error))

    def _api(self, path):
        method = self.command
        query = urlparse.parse_qs(urlsplit(self.path).query)

        def q(*names):
            for name in names:
                values = query.get(name)
                if values:
                    return values[0]
            return ""

        user = self.current_user
        if path == "/api/health":
            uptime_ms = int(max(0.0, (time.time() - SERVER_STARTED_AT) * 1000))
            started_at = datetime.fromtimestamp(SERVER_STARTED_AT, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
            return self._json(200, {
                "ok": True,
                "service": "ALand",
                "auth": True,
                "startedAt": started_at,
                "uptimeMs": uptime_ms,
            })

        # ---- Internal gate ----
        if path == "/api/dev/unlock" and method == "POST":
            body = self._body_json()
            try:
                check_login_allowed(self._client_ip(), _DEV_GATE_IDENTIFIER)
            except ValueError as error:
                return self._json(429, {"error": str(error)})
            if not dev_gate_matches(body.get("code") if isinstance(body, dict) else None):
                record_login_failure(self._client_ip(), _DEV_GATE_IDENTIFIER)
                return self._err(403, "incorrect passcode")
            clear_login_failures(self._client_ip(), _DEV_GATE_IDENTIFIER)
            token = issue_dev_gate_token()
            return self._json(200, {"ok": True},
                              extra={"Set-Cookie": dev_gate_cookie_header(token, _DEV_GATE_TTL_SEC)})
        if path == "/api/dev/lock":
            return self._json(200, {"ok": True},
                              extra={"Set-Cookie": dev_gate_cookie_header("", 0)})
        if path == "/api/dev/server-log" and method in ("GET", "HEAD"):
            return self._json(200, {"ok": True, "lines": read_server_log_tail(q("lines") or 200)})
        if path == "/api/dev/overview" and method in ("GET", "HEAD"):
            users = []
            for account_id in list_user_ids():
                entry = {"userId": account_id}
                account = get_user_by_id(account_id) or {}
                entry["username"] = account.get("username") or ""
                entry["companion"] = dev_agent_summary(account_id, "companion")
                entry["residents"] = [
                    dev_agent_summary(account_id, agent_id)
                    for agent_id in world_resident_ids()
                ]
                users.append(entry)
            return self._json(200, {
                "ok": True,
                "generatedAt": peer_agent.utc_now(),
                "users": users,
                "serverLog": read_server_log_tail(220),
            })
        if path == "/api/dev/log" and method in ("GET", "HEAD"):
            account_id = q("user")
            agent_id = q("agent")
            if not account_id or not agent_id:
                return self._err(400, "user and agent are required")
            try:
                user_dir(account_id)
            except ValueError:
                return self._err(400, "invalid user id")
            if agent_id != "companion" and not resident_service.valid_id(agent_id) \
                    and agent_id != resident_service.LEGACY_ID:
                return self._err(400, "invalid agent id")
            try:
                lines = int(q("lines") or 400)
            except ValueError:
                lines = 400
            if agent_id == "companion":
                rows = dev_companion_rows(account_id, limit=lines)
            else:
                rows = dev_resident_rows(account_id, agent_id, limit=lines)
            return self._json(200, {
                "ok": True,
                "agent": dev_agent_summary(account_id, agent_id),
                "entries": rows,
            })
        if path == "/api/dev/control" and method == "POST":
            body = self._body_json()
            if not isinstance(body, dict):
                raise ValueError("control must be an object")
            account_id = str(body.get("user") or "")
            agent_id = str(body.get("agent") or "")
            action = str(body.get("action") or "").strip().lower()
            if not account_id or not agent_id:
                return self._err(400, "user and agent are required")
            try:
                user_dir(account_id)
            except ValueError:
                return self._err(400, "invalid user id")
            if agent_id != "companion" and not resident_service.valid_id(agent_id) \
                    and agent_id != resident_service.LEGACY_ID:
                return self._err(400, "invalid agent id")
            try:
                result, message = dev_apply_control(account_id, agent_id, action)
            except ValueError as error:
                return self._err(400, str(error))
            return self._json(200, {
                "ok": True,
                "action": action,
                "message": message,
                "result": result,
                "agent": dev_agent_summary(account_id, agent_id),
            })

        # ---- Authentication ----
        if path == "/api/auth/signup" and method == "POST":
            body = self._body_json()
            try:
                created = create_user(
                    body.get("username"), body.get("displayName") or body.get("display_name"),
                    body.get("email"), body.get("password"),
                )
            except sqlite3.IntegrityError:
                return self._json(409, {"error": "username or email is already taken"})
            token = create_session(created["id"], as_bool(body.get("remember"), True))
            return self._json(201, {"ok": True, "user": account_snapshot(created["id"])},
                              extra=self._set_session_cookie(token, as_bool(body.get("remember"), True)))
        if path == "/api/auth/login" and method == "POST":
            body = self._body_json()
            identifier = body.get("identifier") or body.get("username") or body.get("email") or ""
            try:
                logged_in = authenticate_user(identifier, body.get("password"), self._client_ip())
            except ValueError as error:
                code = 429 if "too many attempts" in str(error) else 401
                return self._json(code, {"error": str(error)})
            remember = as_bool(body.get("remember"), False)
            token = create_session(logged_in["id"], remember)
            return self._json(200, {"ok": True, "user": account_snapshot(logged_in["id"])},
                              extra=self._set_session_cookie(token, remember))
        if path == "/api/auth/logout":
            if method not in ("POST", "DELETE"):
                return self._err(405, "method not allowed")
            destroy_session(self._session_token())
            return self._json(200, {"ok": True}, extra=self._clear_session_cookie())
        if path == "/api/auth/me":
            if method != "GET":
                return self._err(405, "method not allowed")
            if user is None:
                return self._err(401, "not signed in")
            return self._json(200, {"user": account_snapshot(user["id"])})

        if user is None:
            return self._err(401, "authentication required")
        user_id = user["id"]

        # ---- Album image files (photos on disk, references in state) ----
        if path == "/api/images" and method == "POST":
            body = self._body_json()
            return self._json(200, save_album_image(user_id, body.get("dataUrl"), body.get("filename")))
        if path.startswith("/api/images/") and method in ("GET", "HEAD"):
            try:
                raw, ctype = read_album_image(user_id, path[len("/api/images/"):])
            except FileNotFoundError:
                return self._err(404, "image not found")
            except ValueError as error:
                return self._err(400, str(error))
            return self._send(200, raw, ctype, cache="private, max-age=86400")
        if path.startswith("/api/media/videos/") and method in ("GET", "HEAD"):
            try:
                raw, ctype = web_tools_service.read_workspace_video(user_id, path[len("/api/media/videos/"):])
            except FileNotFoundError:
                return self._err(404, "video not found")
            except ValueError as error:
                return self._err(400, str(error))
            return self._send(200, raw, ctype, cache="private, max-age=3600", extra={"Accept-Ranges": "bytes"})

        # ---- Downloadable zip packages for chat ----
        if path == "/api/media/zips" and method == "POST":
            body = self._body_json()
            try:
                result = create_user_zip(
                    user_id,
                    body.get("name") or "archive",
                    body.get("files") or body.get("paths"),
                    body.get("entries"),
                )
            except FileNotFoundError as error:
                return self._json(404, {"ok": False, "error": f"file not found: {error}"})
            except ValueError as error:
                return self._json(400, {"ok": False, "error": str(error)})
            return self._json(200, result)
        if path.startswith("/api/media/zips/") and method in ("GET", "HEAD"):
            try:
                raw, ctype, filename = read_user_zip(user_id, path[len("/api/media/zips/"):])
            except FileNotFoundError:
                return self._err(404, "zip not found")
            except ValueError as error:
                return self._err(400, str(error))
            return self._send(
                200, raw, ctype,
                cache="private, max-age=3600",
                extra={
                    "Content-Disposition": f'attachment; filename="{filename}"',
                    "X-Content-Type-Options": "nosniff",
                },
            )

        # ---- Per-user state ----
        if path == "/api/state":
            if method == "GET":
                return self._json(200, {
                    "state": read_user_state_for_client(user_id),
                    "userId": user_id,
                })
            if method == "PUT":
                state = self._body_json()
                if not isinstance(state, dict) or not isinstance(state.get("agent"), dict):
                    raise ValueError("not an ALand state")
                state["userId"] = user_id
                if not isinstance(state.get("threadId"), str) or not state.get("threadId"):
                    state["threadId"] = CHAT_DEFAULT_THREAD
                with lock:
                    write_user_state(user_id, state)
                return self._json(200, {"ok": True})
            if method == "DELETE":
                with lock:
                    reset_user_account(user_id)
                return self._json(200, {"ok": True})

        # ---- Full aBackups export / import --------------------------------
        if path == "/api/backup":
            if method == "GET":
                fmt = (q("format") or "").strip().lower()
                accept = (self.headers.get("Accept") or "").lower()
                wants_json = fmt == "json" or (
                    fmt != "zip" and "application/json" in accept
                    and "application/zip" not in accept
                    and "application/octet-stream" not in accept
                )
                if wants_json:
                    return self._json(200, export_user_backup(user_id))
                blob, filename, _manifest = build_user_backup_zip(user_id)
                extra = {"Content-Disposition": 'attachment; filename="%s"' % quote(filename)}
                return self._send(200, blob, BACKUP_ARCHIVE_KIND, extra=extra, cache="no-store")
            if method == "POST":
                ctype = (self.headers.get("Content-Type") or "").lower()
                body_is_zip = (
                    "zip" in ctype
                    or "octet-stream" in ctype
                    or "application/x-zip" in ctype
                )
                with lock:
                    if body_is_zip:
                        raw = self._body_bytes(max_bytes=BACKUP_MAX_BODY)
                        result = import_user_backup_zip(user_id, raw)
                    else:
                        # Peek the first bytes: JSON `{` vs zip `PK`.
                        try:
                            n = int(self.headers.get("Content-Length") or 0)
                        except ValueError:
                            n = 0
                        if n < 2 or n > BACKUP_MAX_BODY:
                            raise ValueError("body missing or larger than %d MB" % (BACKUP_MAX_BODY // (1024 * 1024)))
                        raw = self.rfile.read(n)
                        if raw[:2] == b"PK":
                            result = import_user_backup_zip(user_id, raw)
                        else:
                            try:
                                payload = json.loads(raw)
                            except json.JSONDecodeError:
                                raise ValueError("invalid backup payload")
                            result = import_user_backup(user_id, payload)
                return self._json(200, result)
            return self._err(405, "method not allowed")

        # ---- Wallet ledger ----
        elif path == "/api/wallet/summary":
            if method != "GET":
                return self._err(405, "method not allowed")
            wallet_service.configure(DATA)
            return self._json(200, wallet_service.summary(
                user_id, q("account") or "all", q("days") or 30,
            ))
        elif path == "/api/wallet/transactions":
            wallet_service.configure(DATA)
            if method == "GET":
                return self._json(200, wallet_service.transactions(
                    user_id,
                    account=q("account") or "all",
                    category=q("category") or "all",
                    direction=q("direction") or "all",
                    query=q("q", "query") or "",
                    limit=q("limit") or 200,
                ))
            if method == "POST":
                body = self._body_json()
                if not isinstance(body, dict):
                    raise ValueError("wallet transaction must be an object")
                with lock:
                    result = wallet_service.record(
                        user_id,
                        str(body.get("accountType") or body.get("account_type") or "acash"),
                        str(body.get("direction") or "debit"),
                        body.get("amount"),
                        body.get("balanceAfter", body.get("balance_after")),
                        category=str(body.get("category") or "deposit"),
                        title=str(body.get("title") or ""),
                        subtitle=str(body.get("subtitle") or ""),
                        reference_id=str(body.get("referenceId") or body.get("reference_id") or ""),
                        created_at=body.get("createdAt") or body.get("created_at"),
                        adjust=as_bool(body.get("adjust"), False),
                    )
                return self._json(200, result)
            return self._err(405, "method not allowed")
        elif path == "/api/wallet/deposit":
            if method != "POST":
                return self._err(405, "method not allowed")
            body = self._body_json()
            if not isinstance(body, dict):
                raise ValueError("deposit must be an object")
            wallet_service.configure(DATA)
            with lock:
                result = wallet_service.deposit(
                    user_id, body.get("amount"),
                    title=str(body.get("title") or ""),
                    subtitle=str(body.get("subtitle") or ""),
                    reference_id=str(body.get("referenceId") or body.get("reference_id") or ""),
                )
            return self._json(200, result)
        elif path == "/api/wallet/convert":
            if method != "POST":
                return self._err(405, "method not allowed")
            body = self._body_json()
            if not isinstance(body, dict):
                raise ValueError("conversion must be an object")
            wallet_service.configure(DATA)
            with lock:
                result = wallet_service.convert(user_id, body.get("amount"))
            return self._json(200, result)
        elif path == "/api/wallet/topup":
            if method != "POST":
                return self._err(405, "method not allowed")
            body = self._body_json()
            if not isinstance(body, dict):
                raise ValueError("top-up must be an object")
            wallet_service.configure(DATA)
            with lock:
                result = wallet_service.top_up_tokens(
                    user_id, body.get("amount"),
                    unit=str(body.get("unit") or "al"),
                    title=str(body.get("title") or ""),
                    subtitle=str(body.get("subtitle") or ""),
                )
            return self._json(200, result)
        elif path == "/api/peer-agent":
            # Status/config for the first resident. It has no chat composer:
            # the human observes the thread but never talks to it.
            if method == "GET":
                return self._json(200, peer_agent_payload(user_id))
            if method == "POST":
                body = self._body_json()
                if not isinstance(body, dict):
                    raise ValueError("peer config must be an object")
                agent_id = primary_resident_id()
                if not agent_id:
                    return self._err(404, "no autonomous agent in this world")
                with lock:
                    resident_service.update(world_root(), agent_id, body)
                return self._json(200, peer_agent_payload(user_id))
            return self._err(405, "method not allowed")
        elif path == "/api/residents":
            # The ALand app's autonomous-agent manager for the shared world.
            # The companion is not listed here and cannot be edited or removed
            # through it.
            if method == "GET":
                return self._json(200, resident_management_payload(user_id))
            if method == "POST":
                body = self._body_json()
                if body is None:
                    body = {}
                if not isinstance(body, dict):
                    raise ValueError("resident config must be an object")
                with lock:
                    agent_id, _profile = resident_service.create(world_root(), body, owner_id=user_id)
                ensure_resident_account(agent_id, _profile.get("name") or "")
                wake_peer_agent(agent_id)
                return self._json(201, resident_mutation_payload(user_id, agent_id))
            return self._err(405, "method not allowed")
        elif path.startswith("/api/residents/"):
            agent_id = urlparse.unquote(path.rsplit("/", 1)[-1])[:40]
            if not resident_service.valid_id(agent_id):
                return self._err(404, "no autonomous agent with that id")
            if method == "PUT":
                body = self._body_json()
                if not isinstance(body, dict):
                    raise ValueError("resident config must be an object")
                with lock:
                    resident_service.update(world_root(), agent_id, body)
                ensure_resident_account(agent_id, world_resident_profile(agent_id).get("name") or "")
                return self._json(200, resident_mutation_payload(user_id, agent_id))
            if method == "DELETE":
                if not delete_resident_fully(agent_id):
                    return self._err(400, "no autonomous agent with that id")
                return self._json(200, resident_mutation_payload(user_id, agent_id))
            return self._err(405, "method not allowed")
        elif path == "/api/world/agents":
            # Roster for the phone's ALand app: every agent in this world with
            # its live state, last three actions, and birthday.
            if method == "GET":
                return self._json(200, world_agents_payload(user_id))
            return self._err(405, "method not allowed")
        elif path == "/api/agents/network" or path.startswith("/api/agents/network/"):
            agent_network_service.configure(DATA)
            if path == "/api/agents/network" and method == "GET":
                agent_key = q("agent") or "companion"
                sync_agent_network(user_id)
                directory_payload = agent_network_service.directory(user_id, q("q") or q("query"))
                chats_payload = agent_network_service.list_chats(user_id, agent_key)
                inbox_payload = agent_network_service.inbox(user_id, agent_key, q("limit") or 50)
                return self._json(200, {
                    "ok": True,
                    "agent": chats_payload.get("agent") or inbox_payload.get("agent"),
                    "agents": directory_payload["agents"],
                    "directory": directory_payload.get("directory") or directory_payload["agents"],
                    "others": directory_payload.get("others") or [],
                    "mine": directory_payload["mine"],
                    "residents": directory_payload.get("residents") or [
                        entry for entry in directory_payload.get("mine") or []
                        if entry.get("kind") == "resident"
                    ],
                    "chats": chats_payload["chats"],
                    "inbox": inbox_payload["messages"],
                    "unread": inbox_payload["count"],
                })
            if path == "/api/agents/network/directory" and method == "GET":
                sync_agent_network(user_id)
                return self._json(200, agent_network_service.directory(user_id, q("q") or q("query")))
            if path == "/api/agents/network/inbox" and method == "GET":
                sync_agent_network(user_id)
                return self._json(200, agent_network_service.inbox(
                    user_id, q("agent") or "companion", q("limit") or 50,
                ))
            if path == "/api/agents/network/message" and method == "POST":
                body = self._body_json()
                if not isinstance(body, dict):
                    raise ValueError("message must be an object")
                with lock:
                    return self._json(200, agent_network_service.direct_message(
                        user_id,
                        str(body.get("from") or body.get("agent") or "companion"),
                        str(body.get("to") or body.get("target") or ""),
                        str(body.get("text") or body.get("body") or ""),
                    ))
            if path == "/api/agents/network/groups" and method == "POST":
                body = self._body_json()
                if not isinstance(body, dict):
                    raise ValueError("group must be an object")
                with lock:
                    return self._json(201, agent_network_service.create_group(
                        user_id,
                        str(body.get("from") or body.get("agent") or "companion"),
                        str(body.get("title") or ""),
                        body.get("members") if isinstance(body.get("members"), list) else [],
                        str(body.get("text") or body.get("body") or ""),
                    ))
            if path.startswith("/api/agents/network/chats/"):
                remainder = path[len("/api/agents/network/chats/"):].strip("/")
                chat_id = urlparse.unquote(remainder.split("/")[0])[:100]
                action = remainder.split("/")[1] if "/" in remainder else ""
                if not chat_id:
                    return self._err(404, "no chat with that id")
                if not action and method == "GET":
                    result = agent_network_service.get_chat(
                        user_id, chat_id, q("agent") or "companion",
                    )
                    agent_network_service.mark_read(user_id, chat_id, q("agent") or "companion")
                    return self._json(200, result)
                if action == "messages" and method == "POST":
                    body = self._body_json()
                    if not isinstance(body, dict):
                        raise ValueError("message must be an object")
                    with lock:
                        return self._json(200, agent_network_service.send_message(
                            user_id, chat_id,
                            str(body.get("from") or body.get("agent") or "companion"),
                            str(body.get("text") or body.get("body") or ""),
                        ))
                if action == "read" and method == "POST":
                    body = self._body_json()
                    key = str(body.get("agent") or body.get("from") or "companion") if isinstance(body, dict) else "companion"
                    return self._json(200, agent_network_service.mark_read(user_id, chat_id, key))
            return self._err(405, "method not allowed")
        elif path == "/api/bounties":
            if method == "GET":
                return self._json(200, bounty_payload(user_id))
            return self._err(405, "method not allowed")
        elif path == "/api/bounties/accept":
            # Reserved for the autonomous agent runtime: the human can read the
            # board on the phone, but only an agent may accept a bounty.
            if self.headers.get("X-ALand-Agent") != "1":
                return self._err(403, "agent runtime only")
            if method != "POST":
                return self._err(405, "method not allowed")
            body = self._body_json()
            if not isinstance(body, dict):
                raise ValueError("bounty claim must be an object")
            agent_id = bounty_service.resolve_agent_id(body.get("agent") or "companion")
            bounty_id = str(
                body.get("bountyId") or body.get("bounty_id") or body.get("bounty") or ""
            ).strip()[:90]
            if not bounty_id:
                raise ValueError("bountyId is required")
            result = claim_bounty_for_agent(user_id, bounty_id, agent_id)
            if not result.get("ok"):
                return self._json(int(result.get("code") or 400), claim_bounty_payload(user_id, result))
            return self._json(200, claim_bounty_payload(user_id, result))
        elif path == "/api/abay/overview":
            if method != "GET":
                return self._err(405, "method not allowed")
            abay_service.configure(DATA)
            return self._json(200, abay_service.overview(user_id, q("category") or "all", q("q") or q("query")))
        elif path == "/api/abay/feed":
            if method != "GET":
                return self._err(405, "method not allowed")
            abay_service.configure(DATA)
            return self._json(200, abay_service.feed(user_id, q("category") or "all", q("q") or q("query")))
        elif path == "/api/abay/listings":
            abay_service.configure(DATA)
            if method == "GET":
                return self._json(200, abay_service.seller_listings(user_id))
            if method == "POST":
                body = self._body_json()
                with lock:
                    return self._json(201, abay_service.create_listing(user_id, body))
            return self._err(405, "method not allowed")
        elif path.startswith("/api/abay/listings/"):
            abay_service.configure(DATA)
            remainder = path[len("/api/abay/listings/"):].strip("/")
            listing_id = urlparse.unquote(remainder.split("/")[0])[:80]
            action = remainder.split("/")[1] if "/" in remainder else ""
            if not listing_id:
                return self._err(404, "no listing with that id")
            if action == "view" and method == "POST":
                return self._json(200, abay_service.touch_view(user_id, listing_id))
            if action == "buy" and method == "POST":
                body = self._body_json()
                demo = bool(body.get("demo")) if isinstance(body, dict) else False
                note = ""
                if isinstance(body, dict):
                    note = str(body.get("note") or body.get("buyer_note") or body.get("buyerNote") or "")
                with lock:
                    return self._json(200, abay_service.buy_listing(
                        user_id, listing_id, demo=demo, note=note,
                    ))
            if not action and method == "PUT":
                body = self._body_json()
                with lock:
                    return self._json(200, abay_service.update_listing(user_id, listing_id, body))
            if not action and method == "DELETE":
                with lock:
                    return self._json(200, abay_service.update_listing(
                        user_id, listing_id, {"status": "ended"}
                    ))
            return self._err(405, "method not allowed")
        elif path == "/api/abay/orders":
            if method != "GET":
                return self._err(405, "method not allowed")
            abay_service.configure(DATA)
            return self._json(200, abay_service.list_orders(
                user_id, q("status") or "all"
            ))
        elif path.startswith("/api/abay/orders/") and path.endswith("/payload"):
            if method not in ("GET", "HEAD"):
                return self._err(405, "method not allowed")
            abay_service.configure(DATA)
            order_id = urlparse.unquote(path[len("/api/abay/orders/"):-len("/payload")]).strip("/")[:80]
            if not order_id:
                return self._err(404, "no order with that id")
            try:
                payload = abay_service.order_payload(user_id, order_id)
            except abay_service.AbayError as error:
                return self._err(404, str(error))
            try:
                body = payload["path"].read_bytes()
            except OSError:
                return self._err(404, "the delivered file is no longer available")
            disposition = "attachment" if q("download") else "inline"
            extra = {
                "Content-Disposition": '%s; filename="%s"' % (
                    disposition, quote(payload["name"] or "delivered-item")),
                "X-Content-Type-Options": "nosniff",
            }
            return self._send(200, body, payload["mime"] or "application/octet-stream",
                              extra=extra, cache="no-store")
        elif path.startswith("/api/abay/orders/") and path.endswith("/deliver"):
            if method != "POST":
                return self._err(405, "method not allowed")
            abay_service.configure(DATA)
            order_id = urlparse.unquote(path[len("/api/abay/orders/"):-len("/deliver")]).strip("/")[:80]
            if not order_id:
                return self._err(404, "no order with that id")
            body = self._body_json()
            if not isinstance(body, dict):
                raise ValueError("delivery must be an object")
            with lock:
                return self._json(200, abay_service.deliver_order(
                    user_id,
                    order_id,
                    str(body.get("delivery_note") or body.get("deliveryNote") or ""),
                    body.get("attachment_path") or body.get("attachmentPath"),
                    body.get("attachment_data_url") or body.get("attachmentDataUrl"),
                ))
        elif path.startswith("/api/abay/orders/") and path.endswith("/review"):
            if method != "POST":
                return self._err(405, "method not allowed")
            abay_service.configure(DATA)
            order_id = urlparse.unquote(path[len("/api/abay/orders/"):-len("/review")]).strip("/")[:80]
            if not order_id:
                return self._err(404, "no order with that id")
            body = self._body_json()
            if not isinstance(body, dict):
                raise ValueError("review must be an object")
            with lock:
                return self._json(200, abay_service.leave_review(
                    user_id,
                    order_id,
                    body.get("rating"),
                    str(body.get("comment") or ""),
                ))
        elif path == "/api/abay/reviews":
            if method != "GET":
                return self._err(405, "method not allowed")
            abay_service.configure(DATA)
            return self._json(200, abay_service.list_reviews(
                user_id,
                q("listingId") or q("listing_id") or q("listing"),
                q("limit") or 50,
            ))
        elif path == "/api/abay/stats":
            if method != "GET":
                return self._err(405, "method not allowed")
            abay_service.configure(DATA)
            return self._json(200, abay_service.stats(user_id))
        elif path == "/api/abay/store":
            abay_service.configure(DATA)
            if method == "GET":
                return self._json(200, abay_service.get_store(user_id))
            if method == "PUT":
                body = self._body_json()
                with lock:
                    return self._json(200, abay_service.update_store(user_id, body))
            return self._err(405, "method not allowed")
        elif path == "/api/abay/simulate-buyer":
            # Buyer demand is generated by the agent heartbeat, never by a
            # human browsing the marketplace.
            if self.headers.get("X-ALand-Agent") != "1":
                return self._err(403, "agent runtime only")
            if method != "POST":
                return self._err(405, "method not allowed")
            abay_service.configure(DATA)
            with lock:
                return self._json(200, abay_service.simulate_buyer(user_id))

        elif path == "/api/andie/overview":
            if method != "GET":
                return self._err(405, "method not allowed")
            andie_service.configure(DATA)
            return self._json(200, andie_service.overview(
                user_id, q("sort") or "hot", q("community") or "all", q("q") or q("query")
            ))
        elif path == "/api/andie/feed":
            if method != "GET":
                return self._err(405, "method not allowed")
            andie_service.configure(DATA)
            return self._json(200, andie_service.feed(
                user_id, q("sort") or "hot", q("community") or "all",
                q("q") or q("query"), q("limit") or 30, q("offset") or 0,
                q("author"),
            ))
        elif path == "/api/andie/posts":
            if method != "POST":
                return self._err(405, "method not allowed")
            andie_service.configure(DATA)
            body = self._body_json()
            with lock:
                created = andie_service.create_post(user_id, body)
            warm_public_image((created.get("post") or {}).get("imageUrl") or "")
            return self._json(201, created)
        elif path.startswith("/api/andie/posts/"):
            andie_service.configure(DATA)
            remainder = path[len("/api/andie/posts/"):].strip("/")
            post_id = urlparse.unquote(remainder.split("/")[0])[:90]
            action = remainder.split("/")[1] if "/" in remainder else ""
            if not post_id:
                return self._err(404, "no post with that id")
            if action == "comments":
                if method != "POST":
                    return self._err(405, "method not allowed")
                body = self._body_json()
                with lock:
                    return self._json(201, andie_service.create_comment(user_id, post_id, body))
            if not action and method == "GET":
                return self._json(200, andie_service.post_detail(
                    user_id, post_id, q("comment_sort") or q("sort") or "top"
                ))
            return self._err(405, "method not allowed")
        elif path == "/api/andie/vote":
            if method != "POST":
                return self._err(405, "method not allowed")
            andie_service.configure(DATA)
            body = self._body_json()
            with lock:
                return self._json(200, andie_service.vote(
                    user_id, body.get("target_type") or body.get("targetType"),
                    body.get("target_id") or body.get("targetId"),
                    body.get("value"),
                ))
        elif path == "/api/andie/search":
            if method != "GET":
                return self._err(405, "method not allowed")
            andie_service.configure(DATA)
            return self._json(200, andie_service.search(
                user_id, q("q") or q("query") or "", q("community") or "all",
                q("sort") or "top", q("limit") or 20,
            ))
        elif path == "/api/andie/profile":
            if method != "GET":
                return self._err(405, "method not allowed")
            andie_service.configure(DATA)
            return self._json(200, andie_service.profile(user_id))
        elif path == "/api/andie/communities":
            if method != "GET":
                return self._err(405, "method not allowed")
            andie_service.configure(DATA)
            return self._json(200, andie_service.communities(user_id))
        elif path == "/api/chats":
            channel = (q("channel") or "HOME_CHAT").upper()
            thread_id = q("threadId", "thread_id") or None
            if method == "GET":
                return self._json(200, list_user_chat_messages(
                    user_id, channel, thread_id, q("limit") or 100,
                ))
            if method in ("POST", "PUT"):
                body = self._body_json()
                channel = str(body.get("channel") or channel).upper()
                thread_id = body.get("threadId") or body.get("thread_id") or thread_id
                with lock:
                    result = save_user_chat_messages(user_id, channel, thread_id, body.get("messages"))
                return self._json(200, result)
            if method == "DELETE":
                with lock:
                    result = delete_user_chat_messages(
                        user_id,
                        channel if q("channel") else None,
                        q("threadId", "thread_id") or None,
                    )
                return self._json(200, result)
        elif path == "/api/account" and method == "DELETE":
            with lock:
                result = delete_user_account(user_id)
            return self._json(200, result, extra=self._clear_session_cookie())
        elif path == "/api/account/reset" and method == "POST":
            with lock:
                result = reset_user_account(user_id)
            return self._json(200, result)
        elif path == "/api/apps" or path.startswith("/api/apps/"):
            installed = list_installed_apps(user_id)
            installed_ids = [entry["app_id"] for entry in installed]
            if path == "/api/apps" and method == "GET":
                return self._json(200, {
                    "ok": True,
                    "installed": installed_ids,
                    "apps": [dict(app, installed=app["id"] in installed_ids)
                             for app in PHONE_APP_CATALOG.values()],
                })
            if path == "/api/apps/install" and method == "POST":
                body = self._body_json()
                result = install_phone_app(user_id, body.get("appId") or body.get("app_id"))
                result["installed"] = [entry["app_id"] for entry in result["installed"]]
                return self._json(200, result)
            if path == "/api/apps/uninstall" and method == "POST":
                body = self._body_json()
                result = uninstall_phone_app(user_id, body.get("appId") or body.get("app_id"))
                result["installed"] = [entry["app_id"] for entry in result["installed"]]
                return self._json(200, result)
            # Terrarium Tycoon live co-op greenhouse.
            if path == "/api/apps/terrarium-tycoon/state" and method == "GET":
                with lock:
                    view = terrarium_state_view(user_id, advance=True)
                return self._json(200, view)
            if path == "/api/apps/terrarium-tycoon/action" and method == "POST":
                body = self._body_json()
                with lock:
                    result = terrarium_do_action(
                        user_id,
                        body.get("actor") or "human",
                        body.get("action"),
                        body.get("targetId") or body.get("target_id"),
                        body.get("value"),
                    )
                return self._json(200, result)
            # Mech Tactics: Ricochet simultaneous-turn mech duel.
            if path == "/api/apps/mech-tactics/state" and method == "GET":
                with lock:
                    view = mech_tactics_state_view(user_id)
                return self._json(200, view)
            if path == "/api/apps/mech-tactics/action" and method == "POST":
                body = self._body_json()
                try:
                    with lock:
                        result = mech_tactics_do_action(
                            user_id,
                            body.get("action"),
                            actor=body.get("actor"),
                            queue=body.get("queue"),
                            banter=body.get("banter") or body.get("taunt"),
                            steps=body.get("steps"),
                        )
                except (mech_tactics_service.MechError, ValueError) as error:
                    return self._err(400, str(error))
                return self._json(200, result)
            return self._err(405, "method not allowed")
        elif path == "/api/talents" or path.startswith("/api/talents/"):
            if path == "/api/talents" and method == "GET":
                return self._json(200, {
                    "ok": True,
                    "index": talent_index(user_id),
                    "balance": _profile_acash(user_id),
                })
            if path == "/api/talents/unlock" and method == "POST":
                body = self._body_json()
                result = unlock_talent(user_id, body.get("slug"))
                result["index"] = talent_index(user_id)
                return self._json(200, result)
            if path == "/api/talents/uninstall" and method == "POST":
                body = self._body_json()
                result = uninstall_talent(user_id, body.get("slug"))
                result["index"] = talent_index(user_id)
                result["balance"] = _profile_acash(user_id)
                return self._json(200, result)
            if path == "/api/talents/save" and method == "POST":
                body = self._body_json()
                result = save_talent(
                    user_id, body.get("slug"), body.get("name"),
                    body.get("description"), body.get("category"), body.get("body"),
                )
                return self._json(200, {
                    "ok": True,
                    "talent": {key: result[key] for key in
                               ("slug", "name", "description", "category", "costAl", "origin")},
                    "index": talent_index(user_id),
                })
            if path.startswith("/api/talents/") and method == "GET":
                slug = path[len("/api/talents/"):]
                book = talent_book(user_id, slug)
                return self._json(200, {"ok": True, "talent": book})
            return self._err(405, "method not allowed")
        elif path == "/api/code/files":
            if method != "GET":
                return self._err(405, "method not allowed")
            with lock:
                files = list_user_code_files(user_id)
            return self._json(200, {"ok": True, "files": files})
        elif path == "/api/code/file":
            relative = q("path")
            if method == "GET":
                try:
                    result = read_user_code_file(user_id, relative)
                except ValueError as error:
                    return self._json(400, {"error": str(error)})
                return self._json(200, {"ok": True, **result})
            if method in ("PUT", "POST"):
                body = self._body_json()
                try:
                    with lock:
                        result = write_user_code_file(
                            user_id,
                            body.get("path") or relative,
                            body.get("content", ""),
                        )
                except ValueError as error:
                    return self._json(400, {"error": str(error)})
                return self._json(200, result)
            if method == "DELETE":
                try:
                    with lock:
                        result = delete_user_code_file(user_id, relative)
                except ValueError as error:
                    return self._json(400, {"error": str(error)})
                return self._json(200, result)
            return self._err(405, "method not allowed")
        elif path == "/api/webapps" or path.startswith("/api/webapps/"):
            webapps_service.configure(DATA)
            try:
                if path == "/api/webapps" and method == "GET":
                    sites = [self._decorate_webapp(row) for row in webapps_service.list_sites(user_id)]
                    published = sum(1 for row in sites if row.get("status") == "published")
                    return self._json(200, {"ok": True, "sites": sites, "count": len(sites),
                                            "published": published})
                if path == "/api/webapps/status" and method == "GET":
                    return self._json(200, {"ok": True, "site": self._decorate_webapp(
                        webapps_service.get_site(user_id, q("slug"))) })
                if path == "/api/webapps/scaffold" and method == "POST":
                    body = self._body_json()
                    result = webapps_service.scaffold(
                        user_id,
                        body.get("slug"),
                        body.get("title"),
                        body.get("description", ""),
                        body.get("template", "vanilla"),
                    )
                    return self._json(201, result)
                if path == "/api/webapps/files":
                    if method == "GET":
                        return self._json(200, webapps_service.list_files(user_id, q("slug")))
                    if method == "POST":
                        body = self._body_json()
                        return self._json(200, webapps_service.write_files(
                            user_id, body.get("slug"), body.get("files")))
                    return self._err(405, "method not allowed")
                if path == "/api/webapps/file" and method == "GET":
                    return self._json(200, webapps_service.read_file(user_id, q("slug"), q("path")))
                if path == "/api/webapps/verify" and method == "POST":
                    body = self._body_json()
                    report = webapps_service.verify(user_id, body.get("slug"))
                    return self._json(200 if report["ok"] else 422, report)
                if path == "/api/webapps/publish" and method == "POST":
                    body = self._body_json()
                    result = webapps_service.set_published(
                        user_id, body.get("slug"), body.get("publish") is True)
                    result["site"] = self._decorate_webapp(result.get("site"))
                    if result["site"].get("public_url"):
                        result["public_url"] = result["site"]["public_url"]
                    return self._json(200, result)
                if path == "/api/webapps/package" and method == "POST":
                    body = self._body_json()
                    result = webapps_service.package_zip(user_id, body.get("slug"))
                    result["download_url"] = self._request_origin() + result["download_url"]
                    return self._json(200, result)
                if path == "/api/webapps/zip" and method == "GET":
                    target = webapps_service.zip_path(user_id, q("slug"))
                    filename = target.name
                    extra = {"Content-Disposition": 'attachment; filename="%s"' % quote(filename)}
                    return self._send(200, target.read_bytes(), "application/zip", extra=extra,
                                      cache="no-store")
            except webapps_service.WebAppVerificationError as error:
                return self._json(409, {"ok": False, "error": str(error),
                                        "verification": error.report})
            except ValueError as error:
                return self._json(400, {"ok": False, "error": str(error)})
            except sqlite3.Error:
                return self._json(500, {"ok": False, "error": "web-app storage failed"})
            return self._err(405, "method not allowed")
        elif path == "/api/reddit" or path.startswith("/api/reddit/"):
            suffix = path[len("/api/reddit"):].strip("/")
            if suffix == "config":
                if method == "GET":
                    return self._json(200, {"ok": True, "config": public_reddit_config(user_id)})
                if method == "POST":
                    body = self._body_json()
                    with lock:
                        result = save_reddit_config(user_id, body)
                    return self._json(200, result)
                if method == "DELETE":
                    with lock:
                        result = clear_reddit_config(user_id)
                    return self._json(200, result)
                return self._err(405, "method not allowed")
            if suffix == "feed" and method == "GET":
                config = reddit_service_config(user_id)
                result = reddit_service.browse(
                    config, q("subreddit") or "popular", q("sort") or "hot",
                    q("query"), int(q("limit") or 25), q("after"),
                )
                return self._json(200, {"ok": True, **result, "config": public_reddit_config(user_id)})
            if suffix == "post" and method == "GET":
                config = reddit_service_config(user_id)
                result = reddit_service.read_post(
                    config, q("id"), q("subreddit"), int(q("limit") or 40),
                )
                return self._json(200, {"ok": True, **result})
            if suffix == "inbox" and method == "GET":
                config = _reddit_config_or_error(user_id, user_token=True)
                result = reddit_service.inbox(
                    config, int(q("limit") or 25), as_bool(q("unread"), False),
                )
                return self._json(200, {"ok": True, **result})
            if suffix == "submit" and method == "POST":
                config = _reddit_config_or_error(user_id, user_token=True)
                body = self._body_json()
                result = reddit_service.submit_post(
                    config, body.get("subreddit"), body.get("title"),
                    body.get("kind") or "self", body.get("text") or "",
                    body.get("url") or "", as_bool(body.get("nsfw"), False),
                )
                return self._json(200, {"ok": True, **result})
            if suffix == "comment" and method == "POST":
                config = _reddit_config_or_error(user_id, user_token=True)
                body = self._body_json()
                result = reddit_service.submit_comment(
                    config, body.get("parentId") or body.get("parent_id"),
                    body.get("text") or "",
                )
                return self._json(200, {"ok": True, **result})
            if suffix == "edit" and method == "POST":
                config = _reddit_config_or_error(user_id, user_token=True)
                body = self._body_json()
                result = reddit_service.edit_thing(
                    config, body.get("thingId") or body.get("thing_id"),
                    body.get("text") or "",
                )
                return self._json(200, {"ok": True, **result})
            if suffix == "message" and method == "POST":
                config = _reddit_config_or_error(user_id, user_token=True)
                body = self._body_json()
                result = reddit_service.send_message(
                    config, body.get("to"), body.get("subject") or "",
                    body.get("text") or "",
                )
                return self._json(200, result)
            if suffix == "mark-read" and method == "POST":
                config = _reddit_config_or_error(user_id, user_token=True)
                body = self._body_json()
                result = reddit_service.mark_read(
                    config, body.get("id") or body.get("messageId") or body.get("message_id"),
                )
                return self._json(200, result)
            if suffix == "image" and method in ("GET", "HEAD"):
                try:
                    raw, mime = proxy_public_image(q("url"))
                except ValueError as error:
                    return self._json(400, {"error": str(error)})
                return self._send(200, raw, mime, cache="public, max-age=86400")
            return self._err(404, "not found")
        elif path == "/api/github" or path.startswith("/api/github/"):
            suffix = path[len("/api/github"):].strip("/")
            try:
                if suffix == "config":
                    if method == "GET":
                        return self._json(200, {"ok": True, "config": public_github_config(user_id)})
                    if method == "POST":
                        body = self._body_json()
                        with lock:
                            result = save_github_config(user_id, body)
                        return self._json(200 if result.get("ok") else 200, result)
                    if method == "DELETE":
                        with lock:
                            result = clear_github_config(user_id)
                        return self._json(200, result)
                    return self._err(405, "method not allowed")
                if suffix == "status" and method == "GET":
                    config = _github_config_or_error(user_id)
                    report = github_service.test_connection(config)
                    return self._json(200, {"ok": True, **report, "config": public_github_config(user_id)})
                if suffix == "search-repos" and method == "GET":
                    config = _github_config_or_error(user_id)
                    result = github_service.search_repos(
                        config, q("query") or q("q"),
                        q("sort"), q("order"), q("limit"),
                    )
                    return self._json(200, {"ok": True, **result})
                if suffix == "repo" and method == "GET":
                    config = _github_config_or_error(user_id)
                    result = github_service.get_repo(config, q("repo"))
                    return self._json(200, {"ok": True, **result})
                if suffix == "issues" and method == "GET":
                    config = _github_config_or_error(user_id)
                    result = github_service.list_issues(
                        config, q("repo"), q("state") or "open", q("labels"),
                        q("sort"), q("direction"), q("limit"),
                    )
                    return self._json(200, {"ok": True, **result})
                if suffix == "issue" and method == "GET":
                    config = _github_config_or_error(user_id)
                    result = github_service.get_issue(
                        config, q("repo"), q("number") or q("id"), q("comment_limit"),
                    )
                    return self._json(200, {"ok": True, **result})
                if suffix == "pulls" and method == "GET":
                    config = _github_config_or_error(user_id)
                    result = github_service.list_pull_requests(
                        config, q("repo"), q("state") or "open", q("limit"),
                    )
                    return self._json(200, {"ok": True, **result})
                if suffix == "pull" and method == "GET":
                    config = _github_config_or_error(user_id)
                    result = github_service.get_pull_request(
                        config, q("repo"), q("number") or q("id"),
                        not as_bool(q("skip_files"), False),
                    )
                    return self._json(200, {"ok": True, **result})
                if suffix == "file" and method == "GET":
                    config = _github_config_or_error(user_id)
                    result = github_service.get_file(config, q("repo"), q("path"), q("ref"))
                    return self._json(200, {"ok": True, **result})
                if suffix == "commits" and method == "GET":
                    config = _github_config_or_error(user_id)
                    result = github_service.list_commits(
                        config, q("repo"), q("path"), q("limit"), q("sha"),
                    )
                    return self._json(200, {"ok": True, **result})
                if suffix == "search-code" and method == "GET":
                    config = _github_config_or_error(user_id)
                    result = github_service.search_code(config, q("query") or q("q"), q("limit"))
                    return self._json(200, {"ok": True, **result})
                if suffix == "search-issues" and method == "GET":
                    config = _github_config_or_error(user_id)
                    result = github_service.search_issues(config, q("query") or q("q"), q("limit"))
                    return self._json(200, {"ok": True, **result})
                if suffix == "create-issue" and method == "POST":
                    config = _github_config_or_error(user_id)
                    body = self._body_json()
                    result = github_service.create_issue(
                        config, body.get("repo"), body.get("title"),
                        body.get("body") or "", body.get("labels"), body.get("assignees"),
                    )
                    return self._json(200, {"ok": True, **result})
                if suffix == "create-comment" and method == "POST":
                    config = _github_config_or_error(user_id)
                    body = self._body_json()
                    result = github_service.create_issue_comment(
                        config, body.get("repo"), body.get("number"), body.get("body") or "",
                    )
                    return self._json(200, {"ok": True, **result})
                if suffix == "create-pull" and method == "POST":
                    config = _github_config_or_error(user_id)
                    body = self._body_json()
                    result = github_service.create_pull_request(
                        config, body.get("repo"), body.get("title"),
                        body.get("head"), body.get("base"),
                        body.get("body") or "", as_bool(body.get("draft"), False),
                    )
                    return self._json(200, {"ok": True, **result})
                if suffix == "update-issue" and method == "POST":
                    config = _github_config_or_error(user_id)
                    body = self._body_json()
                    result = github_service.update_issue(
                        config, body.get("repo"), body.get("number"),
                        body.get("state") or "", body.get("title") or "",
                        body.get("body") or "", body.get("labels"),
                    )
                    return self._json(200, {"ok": True, **result})
            except ValueError as error:
                return self._json(400, {"ok": False, "error": str(error)})
            return self._err(404, "not found")
        elif path == "/api/games/chess" or path.startswith("/api/games/chess/"):
            base = "/api/games/chess"
            suffix = path[len(base):].strip("/")
            if path == base and method == "POST":
                body = self._body_json()
                with lock:
                    result = create_chess_game(user_id, body.get("color") or body.get("side"))
                return self._json(200, result)
            if path == base and method == "GET":
                return self._json(200, {
                    "game": get_chess_game(user_id),
                    "stats": chess_stats(user_id),
                })
            if suffix == "current" and method == "GET":
                return self._json(200, {
                    "game": get_chess_game(user_id),
                    "lastGame": get_chess_game(user_id, include_completed=True),
                    "stats": chess_stats(user_id),
                })
            if suffix == "stats" and method == "GET":
                return self._json(200, {"stats": chess_stats(user_id)})
            if suffix == "history" and method == "GET":
                conn = _auth_connection()
                try:
                    rows = conn.execute(
                        "SELECT * FROM agent_chess_games WHERE user_id = ? ORDER BY created_at DESC LIMIT 40",
                        (user_id,),
                    ).fetchall()
                finally:
                    conn.close()
                return self._json(200, {
                    "games": [_chess_row_view(row) for row in rows],
                    "stats": chess_stats(user_id),
                })
            parts = suffix.split("/") if suffix else []
            game_id = parts[0] if parts else ""
            action = parts[1] if len(parts) > 1 else ""
            if not game_id:
                raise ValueError("game id is required")
            if not action and method == "GET":
                game = get_chess_game(user_id, game_id)
                if not game:
                    return self._err(404, "chess game not found")
                return self._json(200, {"game": game, "stats": chess_stats(user_id)})
            if action in ("move", "agent-move") and method == "POST":
                body = self._body_json()
                actor = "AGENT" if action == "agent-move" else "USER"
                move_text = body.get("move") or "".join([
                    str(body.get("from") or ""), str(body.get("to") or ""),
                    str(body.get("promotion") or ""),
                ])
                with lock:
                    result = apply_chess_move(user_id, game_id, move_text, actor)
                return self._json(200, result)
            if action == "auto-move" and method == "POST":
                with lock:
                    result = auto_chess_move(user_id, game_id)
                return self._json(200, result)
            if action == "resign" and method == "POST":
                body = self._body_json() if int(self.headers.get("Content-Length") or 0) > 0 else {}
                actor = "AGENT" if str(body.get("actor", "")).upper() == "AGENT" else "USER"
                with lock:
                    result = resign_chess_game(user_id, game_id, actor)
                return self._json(200, result)
            return self._err(405, "method not allowed")
        elif path == "/api/onboarding" and method == "POST":
            body = self._body_json()
            with lock:
                snapshot = complete_onboarding(user_id, body)
            return self._json(200, {"ok": True, "user": snapshot})
        elif path == "/api/room":
            if method == "GET":
                room = read_json(user_room_file(user_id))
                if not isinstance(room, dict):
                    saved = read_user_state(user_id)
                    room = saved.get("room") if isinstance(saved, dict) else None
                if not isinstance(room, dict):
                    room = (get_profile(user_id) or {}).get("room")
                return self._json(200, {"room": room})
            if method == "PUT":
                body = self._body_json()
                room = body.get("room") if isinstance(body, dict) and "room" in body else body
                if not isinstance(room, dict):
                    raise ValueError("room must be an object")
                with lock:
                    write_json(user_room_file(user_id), room)
                    state = read_user_state(user_id)
                    if isinstance(state, dict):
                        state["room"] = room
                        write_user_state(user_id, state)
                    else:
                        update_profile_room(user_id, room)
                return self._json(200, {"ok": True})
        elif path == "/api/provider":
            if method == "GET":
                cfg = read_user_provider_config(user_id) or {}
                provider_id = canonical_provider_id(cfg.get("provider"), cfg.get("kind"), cfg.get("baseUrl"))
                preset = PROVIDERS[provider_id]
                requires_key = config_requires_key(cfg) if cfg else preset["requiresKey"]
                configured = bool(cfg.get("baseUrl") and cfg.get("model") and (cfg.get("apiKey") or not requires_key))
                return self._json(200, {
                    "configured": configured,
                    "provider": provider_id,
                    "protocol": cfg.get("protocol") or preset["protocol"],
                    "kind": cfg.get("kind") or preset["protocol"],
                    "baseUrl": cfg.get("baseUrl", ""),
                    "model": cfg.get("model", ""),
                    "requiresKey": requires_key,
                    "label": preset["label"],
                    "keyHint": preset.get("keyHint", ""),
                    "note": preset.get("note", ""),
                    "providers": provider_options(),
                    # Ids only: the browser never receives archived API keys.
                    "savedProviders": provider_saved_provider_ids(cfg),
                })
            if method == "PUT":
                body = self._body_json()
                with lock:
                    cfg = resolve_provider_config(body, read_user_provider_config(user_id))
                    write_user_provider_config(user_id, cfg)
                wake_peer_agent()
                return self._json(200, {"ok": True, "provider": cfg["provider"], "protocol": cfg["protocol"]})
            if method == "DELETE":
                with lock:
                    clear_user_provider_config(user_id)
                return self._json(200, {"ok": True})
        elif path == "/api/chat" and method == "POST":
            return self._chat(read_user_provider_config(user_id), user_id)
        elif path == "/api/email/config":
            if method == "GET":
                return self._json(200, get_agent_email_config(user_id))
            if method == "POST":
                body = self._body_json()
                with lock:
                    cfg = save_agent_email_config(user_id, body)
                return self._json(200, {"ok": True, "config": cfg})
            if method == "DELETE":
                with lock:
                    result = clear_agent_email_config(user_id)
                return self._json(200, result)
            return self._err(405, "method not allowed")
        elif path == "/api/email/test" and method == "POST":
            try:
                result = test_agent_email_connection(user_id)
            except ValueError as error:
                return self._json(400, {"error": str(error)})
            return self._json(200, result)
        elif path == "/api/email/sync" and method == "POST":
            try:
                result = sync_agent_email(user_id)
            except ValueError as error:
                return self._json(409 if "no email account" in str(error) else 400, {"error": str(error)})
            return self._json(200, result)
        elif path == "/api/email/messages" and method == "GET":
            return self._json(200, {
                "messages": list_agent_email_messages(
                    user_id,
                    q("folder") or "inbox",
                    as_bool(q("unread", "unread_only"), False),
                    q("limit") or 50,
                    q("query", "q"),
                ),
                "config": get_agent_email_config(user_id),
            })
        elif path.startswith("/api/email/messages/") and method == "GET":
            message_id = urlparse.unquote(path.rsplit("/", 1)[-1])
            try:
                message = get_agent_email_message(user_id, message_id)
            except ValueError as error:
                return self._json(404, {"error": str(error)})
            return self._json(200, {"message": message})
        elif path.startswith("/api/email/messages/") and path.endswith("/read") and method == "POST":
            # Human-facing read/unread toggle. Marking read dismisses a message
            # from the agent's reply queue; mark unread hands it back.
            message_id = urlparse.unquote(path[len("/api/email/messages/"):-len("/read")])
            body = self._body_json()
            is_read = True
            if "is_read" in body:
                is_read = as_bool(body.get("is_read"), True)
            elif "isRead" in body:
                is_read = as_bool(body.get("isRead"), True)
            elif "unread" in body:
                is_read = not as_bool(body.get("unread"), False)
            try:
                message = set_agent_email_read_state(user_id, message_id, is_read)
            except ValueError as error:
                return self._json(404, {"error": str(error)})
            return self._json(200, {"ok": True, "message": message})
        elif path in ("/api/email/agent/list", "/api/email/agent/read", "/api/email/agent/send",
                      "/api/email/agent/mark"):
            # These routes are reserved for the autonomous agent runtime. The
            # browser UI never calls them: it only loads the read-only views.
            if self.headers.get("X-ALand-Agent") != "1":
                return self._err(403, "agent runtime only")
            if method != "POST":
                return self._err(405, "method not allowed")
            body = self._body_json()
            if path == "/api/email/agent/list":
                sync_error = None
                try:
                    sync_agent_email(user_id)
                except ValueError as error:
                    if "no email account" in str(error) or "disabled" in str(error):
                        return self._json(409, {"error": str(error)})
                    # The local cache is still useful when IMAP is briefly down.
                    sync_error = str(error)
                return self._json(200, {
                    "messages": list_agent_email_messages(
                        user_id,
                        body.get("folder") or "inbox",
                        as_bool(body.get("unread_only"), False),
                        body.get("limit") or 20,
                        body.get("query") or "",
                    ),
                    "synced": sync_error is None,
                    "syncError": sync_error,
                })
            if path == "/api/email/agent/mark":
                is_read = True
                if "is_read" in body:
                    is_read = as_bool(body.get("is_read"), True)
                elif "isRead" in body:
                    is_read = as_bool(body.get("isRead"), True)
                elif "unread" in body:
                    is_read = not as_bool(body.get("unread"), False)
                try:
                    message = set_agent_email_read_state(user_id, body.get("message_id"), is_read)
                except ValueError as error:
                    return self._json(404, {"error": str(error)})
                return self._json(200, {"ok": True, "isRead": bool(message.get("isRead")), "message": message})
            if path == "/api/email/agent/read":
                try:
                    message = get_agent_email_message(user_id, body.get("message_id"))
                except ValueError:
                    # A message may have been cached before a reset or a long
                    # gap. Try one sync, then read the cache again.
                    try:
                        sync_agent_email(user_id)
                    except ValueError:
                        pass
                    try:
                        message = get_agent_email_message(user_id, body.get("message_id"))
                    except ValueError as error:
                        return self._json(404, {"error": str(error)})
                return self._json(200, {"message": message})
            try:
                result = send_agent_email(
                    user_id, body.get("to"), body.get("subject"), body.get("body"),
                    body.get("reply_to_message_id"),
                )
            except ValueError as error:
                return self._json(400, {"error": str(error)})
            return self._json(200, result)
        elif path in ("/api/agent/proactive/check", "/api/agent/proactive/reset"):
            if self.headers.get("X-ALand-Agent") != "1":
                return self._err(403, "agent runtime only")
            if method != "POST":
                return self._err(405, "method not allowed")
            body = self._body_json()
            user_id = self.current_user["id"]
            if path == "/api/agent/proactive/reset":
                topics = body.get("topics") if isinstance(body.get("topics"), list) else []
                prefix = str(body.get("prefix") or "").strip() or None
                return self._json(200, clear_proactive_topics(user_id, topics=topics, prefix=prefix))
            try:
                result = can_send_proactive_message(
                    user_id,
                    body.get("topic_key"),
                    str(body.get("text", "")),
                    as_bool(body.get("new_event"), False),
                    as_bool(body.get("allow_repeat"), False),
                    body.get("cooldown_seconds"),
                )
            except ValueError as error:
                return self._json(400, {"error": str(error)})
            return self._json(200, result)
        elif path in ("/api/agent/preferences", "/api/agent/preferences/decay",
                      "/api/agent/heartbeat/state", "/api/agent/heartbeat/log"):
            # Autonomous desire-loop storage. Agent runtime only: these files
            # are private agent memory, not a UI surface.
            if self.headers.get("X-ALand-Agent") != "1":
                return self._err(403, "agent runtime only")
            if path == "/api/agent/preferences":
                if method == "GET":
                    entries = read_user_preferences(user_id, q("limit") or 20)
                    return self._json(200, {"ok": True, "entries": entries, "count": len(entries)})
                if method == "POST":
                    body = self._body_json()
                    try:
                        with lock:
                            result = append_user_preference(user_id, body.get("entry"))
                    except ValueError as error:
                        return self._json(400, {"error": str(error)})
                    return self._json(200, result)
                return self._err(405, "method not allowed")
            if path == "/api/agent/preferences/decay":
                if method != "POST":
                    return self._err(405, "method not allowed")
                body = self._body_json()
                with lock:
                    result = decay_user_preferences(user_id, body.get("days") or 7)
                return self._json(200, result)
            if path == "/api/agent/heartbeat/state":
                if method == "GET":
                    return self._json(200, {"ok": True, "state": read_user_heartbeat_state(user_id)})
                if method == "POST":
                    with lock:
                        state = write_user_heartbeat_state(user_id, self._body_json())
                    return self._json(200, {"ok": True, "state": state})
                return self._err(405, "method not allowed")
            if method != "POST":
                return self._err(405, "method not allowed")
            with lock:
                result = append_user_heartbeat_log(user_id, self._body_json())
            return self._json(200, result)
        elif path in ("/api/akea/photo", "/api/andie/image") and method in ("GET", "HEAD"):
            try:
                raw, mime = proxy_public_image(q("url"))
            except ValueError as error:
                return self._json(400, {"error": str(error)})
            return self._send(200, raw, mime, cache="public, max-age=86400")
        elif path == "/api/web/fetch" and method == "POST":
            body = self._body_json()
            try:
                return self._json(200, fetch_public_page(str(body.get("url", ""))))
            except ValueError as error:
                return self._json(400, {"error": str(error)})
        elif path == "/api/web/search" and method == "POST":
            body = self._body_json()
            web_tools_service.configure(DATA)
            try:
                result = web_tools_service.free_web_search(
                    str(body.get("query", "")),
                    body.get("max_results") or 8,
                    body.get("timelimit"),
                    user_id,
                )
            except web_tools_service.WebToolsError as error:
                return self._json(400, {"error": str(error)})
            return self._json(200, result)
        elif path in ("/api/web/image-search", "/api/web/video-search", "/api/web/browser/open", "/api/web/browser/interact",
                      "/api/web/browser/captcha", "/api/web/browser/screenshot", "/api/web/download-image",
                      "/api/web/download-video", "/api/web/browser/playwright",
                      "/api/web/browser-use/exec", "/api/web/browser-use/screenshot",
                      "/api/web/browser-use/status", "/api/web/browser-use/cleanup"):
            if self.headers.get("X-ALand-Agent") != "1":
                return self._err(403, "agent runtime only")
            if method != "POST":
                return self._err(405, "method not allowed")
            web_tools_service.configure(DATA)
            body = self._body_json()
            try:
                if path == "/api/web/image-search":
                    result = web_tools_service.free_image_search(
                        str(body.get("query", "")),
                        body.get("max_results") or 6,
                        user_id,
                    )
                elif path == "/api/web/video-search":
                    result = web_tools_service.free_video_search(
                        str(body.get("query", "")),
                        body.get("max_results") or 6,
                        user_id,
                    )
                elif path == "/api/web/browser/open":
                    result = web_tools_service.browser_open(
                        user_id,
                        str(body.get("url", "")),
                        body.get("wait_until") or "domcontentloaded",
                    )
                elif path == "/api/web/browser/captcha":
                    result = web_tools_service.browser_solve_captcha(user_id)
                elif path == "/api/web/browser/screenshot":
                    result = web_tools_service.browser_screenshot(
                        user_id,
                        as_bool(body.get("full_page"), False),
                    )
                elif path == "/api/web/browser/interact":
                    result = web_tools_service.browser_interact(
                        user_id,
                        body.get("action"),
                        body.get("target"),
                        body.get("value"),
                        as_bool(body.get("submit"), False),
                    )
                elif path == "/api/web/browser/playwright":
                    result = web_tools_service.playwright_tool(
                        user_id,
                        str(body.get("tool") or ""),
                        body,
                    )
                elif path == "/api/web/browser-use/status":
                    result = web_tools_service.browser_use_status(user_id)
                elif path == "/api/web/browser-use/exec":
                    result = web_tools_service.browser_use_exec(
                        user_id,
                        body.get("code"),
                        body.get("timeout_seconds") or body.get("timeout") or 70,
                    )
                elif path == "/api/web/browser-use/screenshot":
                    result = web_tools_service.browser_use_screenshot(
                        user_id,
                        as_bool(body.get("full"), as_bool(body.get("full_page"), False)),
                        body.get("max_dim"),
                    )
                elif path == "/api/web/browser-use/cleanup":
                    web_tools_service.shutdown_browser_use()
                    result = {"ok": True, "cleaned": True}
                elif path == "/api/web/download-video":
                    result = web_tools_service.download_web_video(
                        user_id,
                        str(body.get("video_url") or body.get("url") or ""),
                        body.get("filename"),
                        body.get("referer"),
                    )
                else:
                    result = web_tools_service.download_web_image(
                        user_id,
                        str(body.get("image_url") or body.get("url") or ""),
                        body.get("filename"),
                        body.get("referer"),
                        as_bool(body.get("save_to_album"), False),
                    )
            except web_tools_service.DependencyMissing as error:
                return self._json(503, {"error": str(error), "dependencies": web_tools_service.dependencies()})
            except web_tools_service.WebToolsError as error:
                return self._json(400, {"error": str(error)})
            except Exception as error:
                # Keep the real failure visible to the agent; "internal error"
                # hid every Playwright/static-snapshot bug behind the same string.
                traceback.print_exc()
                detail = str(error).strip() or type(error).__name__
                return self._json(500, {"error": detail[:300]})
            return self._json(200, result)
        elif path == "/api/web/image" and method == "POST":
            body = self._body_json()
            try:
                query = " ".join(str(body.get("query", "")).split())[:200]
                if query:
                    found = search_public_images(query)
                    image = None
                    last_error = None
                    for candidate in found["results"][:5]:
                        try:
                            image = download_public_image(candidate["url"])
                            image["title"] = candidate["title"]
                            image["searchQuery"] = query
                            image["width"] = candidate["width"]
                            image["height"] = candidate["height"]
                            break
                        except ValueError as error:
                            last_error = error
                    if image is None:
                        raise last_error or ValueError("no image could be downloaded")
                    return self._json(200, image)
                return self._json(200, download_public_image(str(body.get("url", ""))))
            except ValueError as error:
                return self._json(400, {"error": str(error)})
        else:
            return self._err(404, "not found")
        self._err(405, "method not allowed")

    def _chat(self, cfg, user_id=None):
        if not cfg or not cfg.get("baseUrl") or not cfg.get("model"):
            return self._err(409, "no provider configured")
        if config_requires_key(cfg) and not cfg.get("apiKey"):
            return self._err(409, "provider API key is missing")
        body = self._body_json()
        # Diagnostics: the browser sends the AbortSignal owner and start time
        # with every LLM request so a client-side abort (signal.reason) can be
        # told apart from a server-side socket timeout in one log line.
        owner = str(self.headers.get("X-ALand-Request-Owner") or "chat_request")
        client_started_ms = self.headers.get("X-ALand-Request-Start") or ""
        chat_started = time.time()
        system, user = prompt_texts(body)
        messages = body.get("messages") if isinstance(body.get("messages"), list) else None
        if not user and not messages:
            raise ValueError("user text is required")
        tools = body.get("tools") if isinstance(body.get("tools"), list) else None
        tool_choice = body.get("tool_choice", body.get("toolChoice"))
        stream = as_bool(body.get("stream"), False)
        max_tokens = body.get("max_tokens", body.get("maxTokens"))
        json_mode = as_bool(body.get("json_mode", body.get("jsonMode", body.get("json"))), False)
        if not json_mode and isinstance(body.get("response_format"), dict):
            json_mode = str(body["response_format"].get("type") or "").lower() in ("json", "json_object")
        model_override = str(body.get("model") or "").strip()[:200] or None
        repo_map = ""
        if as_bool(body.get("repo_map"), False) and user_id:
            try:
                repo_map = code_workspace_map(user_id)
            except (ValueError, OSError):
                repo_map = ""
        # Talent catalog (Layer 1 index) rides in the same stable context slot
        # as the repo map so the prompt prefix stays byte-identical between
        # turns until the talent set itself changes.
        talent_index_text = ""
        if as_bool(body.get("talents"), False) and user_id:
            try:
                talent_index_text = talent_catalog_index(user_id)
            except (ValueError, OSError):
                talent_index_text = ""
        stable_context = "\n\n".join(
            part for part in (repo_map, talent_index_text) if part
        )
        protocol = str(cfg.get("protocol") or cfg.get("kind") or "openai").lower()
        def send_request(structured):
            built_url, built_headers, built_payload = build_provider_request(
                cfg, system, user, max_tokens, model_override,
                tools=tools, tool_choice=tool_choice, messages=messages, stream=stream,
                json_mode=structured, stable_context=stable_context, cache_prompts=True,
            )
            if protocol == "gemini":
                finalize_gemini_tools(built_payload)
            request = urlrequest.Request(
                built_url, data=json.dumps(built_payload).encode(), headers=built_headers, method="POST",
            )
            with urlrequest.urlopen(request, timeout=PROVIDER_TIMEOUT_SECONDS) as response:
                if stream and protocol == "openai":
                    text, raw_calls, stream_usage, finish_reason, reasoning_content = accumulate_openai_stream(response)
                    tool_calls = []
                    for index, call in enumerate(raw_calls):
                        normalized = _normalize_tool_call(call, index)
                        if normalized:
                            tool_calls.append(normalized)
                    usage = extract_provider_usage(cfg, {"usage": stream_usage}) if stream_usage else None
                    return {
                        "streamed": True, "text": text or "", "toolCalls": tool_calls,
                        "reasoningContent": reasoning_content,
                        "usage": usage, "finishReason": finish_reason,
                    }
                return {"streamed": False, "data": json.load(response)}

        try:
            try:
                outcome = send_request(json_mode)
            except urlerror.HTTPError as error:
                # Some OpenAI-compatible endpoints do not understand
                # response_format. Retry once without the JSON-mode hint so a
                # strict-output request can never break the desire check.
                if not json_mode or error.code not in (400, 404, 422):
                    raise
                outcome = send_request(False)
        except ValueError as error:
            return self._err(400, str(error))
        except urlerror.HTTPError as error:
            failure = provider_error_details(error)
            self.log_message(
                "provider HTTP %s for owner=%s after %dms (client start header=%s)",
                failure["status"], owner, int((time.time() - chat_started) * 1000), client_started_ms or "-",
            )
            return self._json(502, {
                "error": failure["message"],
                "code": failure["code"],
                "providerStatus": failure["status"],
            })
        except ProviderStreamTimeout as error:
            self.log_message(
                "provider stream idle timeout for owner=%s after %dms: %s (client start header=%s)",
                owner, int((time.time() - chat_started) * 1000), error, client_started_ms or "-",
            )
            return self._json(504, {
                "error": str(error),
                "code": "PROVIDER_TIMEOUT",
                "providerStatus": 504,
            })
        except (TimeoutError, socket.timeout) as error:
            elapsed_ms = int((time.time() - chat_started) * 1000)
            self.log_message(
                "provider socket timeout for owner=%s after %dms: %r (client start header=%s)",
                owner, elapsed_ms, error, client_started_ms or "-",
            )
            return self._json(504, {
                "error": "%s (server socket idle timeout after %dms)" % (PROVIDER_TIMEOUT_MESSAGE, elapsed_ms),
                "code": "PROVIDER_TIMEOUT",
                "providerStatus": 504,
            })
        except (urlerror.URLError, OSError, json.JSONDecodeError) as error:
            self.log_message(
                "provider unreachable for owner=%s after %dms: %r (client start header=%s)",
                owner, int((time.time() - chat_started) * 1000), error, client_started_ms or "-",
            )
            return self._err(502, "could not reach the provider")
        if outcome["streamed"]:
            return self._json(200, {
                "text": outcome["text"],
                "toolCalls": outcome["toolCalls"],
                "reasoningContent": outcome.get("reasoningContent") or "",
                "usage": outcome["usage"],
                "finishReason": outcome.get("finishReason") or "",
            })
        data = outcome["data"]
        if protocol == "gemini" and not data.get("candidates"):
            blocked = (data.get("promptFeedback") or {}).get("blockReason")
            if blocked:
                return self._err(502, "provider blocked the reply (%s)" % blocked)
        try:
            text = extract_provider_text(cfg, data)
            tool_calls = extract_provider_tool_calls(cfg, data)
            reasoning_content = extract_provider_reasoning(cfg, data)
        except (AttributeError, TypeError, KeyError):
            return self._err(502, "provider returned an unexpected response")
        self._json(200, {
            "text": text or "",
            "toolCalls": tool_calls,
            "reasoningContent": reasoning_content or "",
            "usage": extract_provider_usage(cfg, data),
            "finishReason": extract_provider_finish_reason(cfg, data),
        })


def run_server(host="0.0.0.0", port=8080, data=None, insecure=False, tunnel="off"):
    """Bind the HTTP server without blocking. Used by the Android in-process runtime.

    Returns (server, tunnel_or_none). Call ``shutdown_server()`` (or
    ``server.shutdown()`` / ``server.server_close()``) when done.
    """
    global DATA, LOOPBACK_ONLY, _ACTIVE_SERVER
    DATA = Path(data).resolve() if data else (ROOT / "data")
    DATA.mkdir(parents=True, exist_ok=True)
    web_tools_service.configure(DATA)
    webapps_service.configure(DATA)
    init_db()
    start_peer_agent_loop()
    start_abay_buyer_loop()
    try:
        import companion_heartbeat
        companion_heartbeat.start_companion_heartbeat()
    except Exception:
        traceback.print_exc()
        server_log.log_error("companion heartbeat failed to start")
    bind_host = normalize_bind_host(host)
    LOOPBACK_ONLY = is_loopback_bind(bind_host)
    tunnel_kind = str(tunnel or "off").strip().lower()
    wants_tunnel = tunnel_kind not in ("off", "none", "disable", "disabled", "0", "no", "")
    if not LOOPBACK_ONLY or wants_tunnel:
        ensure_bind_password(insecure=insecure)
        if not PASSWORD and not insecure:
            generated = generate_bind_password()
            print("ALand HTTP Basic auth enabled (username: aland)")
            print("  password: %s" % generated)
            print("  saved to: %s" % (DATA / "aland-password.txt"))
        elif insecure:
            print("WARNING: --insecure leaves HTTP Basic auth disabled on a public bind.")
    try:
        class ReusableThreadingHTTPServer(ThreadingHTTPServer):
            allow_reuse_address = True
            daemon_threads = True

        server = ReusableThreadingHTTPServer((bind_host, port), Handler)
    except OSError as error:
        raise OSError("Could not bind %s:%d (%s). Try another --port or host." % (bind_host, port, error))
    _ACTIVE_SERVER = server
    print("ALand running at http://%s:%d  (data: %s)" % (bind_host, port, DATA))
    if not LOOPBACK_ONLY:
        for url in local_network_urls(port):
            print("  LAN: %s" % url)
    tunnel_proc = None
    if wants_tunnel:
        print("Starting %s tunnel…" % (tunnel_kind if tunnel_kind != "auto" else "a public"))
        try:
            tunnel_proc = start_public_tunnel(port, tunnel_kind)
        except (RuntimeError, ValueError, OSError) as error:
            print("Tunnel failed: %s" % error)
            print("Install cloudflared or ngrok, or run: ssh -R 80:127.0.0.1:%d nokey@localhost.run" % port)
        if tunnel_proc:
            print("  Public URL: %s" % tunnel_proc.url)
            print("  Tunnel via: %s" % tunnel_proc.kind)
            if PASSWORD:
                print("  Sign in as user `aland` with the ALand password above.")
    return server, tunnel_proc


def shutdown_server():
    """Stop a server created by :func:`run_server` (Android / in-process)."""
    global _ACTIVE_SERVER
    server = _ACTIVE_SERVER
    _ACTIVE_SERVER = None
    if server is None:
        return
    try:
        server.shutdown()
    except Exception:
        pass
    try:
        server.server_close()
    finally:
        try:
            web_tools_service.shutdown_browser()
        except Exception:
            pass


_ACTIVE_SERVER = None


def main():
    parser = argparse.ArgumentParser(description="ALand server")
    parser.add_argument("--host", default="0.0.0.0",
                        help="bind address (default 0.0.0.0 accepts every interface)")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--data", default=str(ROOT / "data"),
                        help="directory for aland.db, per-user state, and per-user chat files")
    parser.add_argument("--insecure", action="store_true",
                        help="allow a non-loopback host without HTTP Basic auth")
    parser.add_argument("--tunnel", default="off",
                        help="publish outside the LAN: auto, cloudflared, ngrok, ssh, or off")
    args = parser.parse_args()
    try:
        server, tunnel = run_server(
            host=args.host,
            port=args.port,
            data=args.data,
            insecure=args.insecure,
            tunnel=args.tunnel,
        )
    except OSError as error:
        sys.exit(str(error))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        if tunnel:
            tunnel.close()
        try:
            server.server_close()
        finally:
            web_tools_service.shutdown_browser()


if __name__ == "__main__":
    main()
