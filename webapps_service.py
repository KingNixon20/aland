"""Autonomous web-app builder and static domain publisher.

Every agent-built site lives under ``data/users/<user_id>/sites/<slug>/``.
The module is intentionally independent of ``server.py`` so it can be tested on
its own and so the path rules live in one place:

* user ids and slugs are validated before they become path parts;
* every resolved path must stay inside the user's own site directory;
* symlinked files/folders and traversal attempts are rejected;
* only safe static file extensions can be written or served;
* published sites are gated by the ``agent_webapps`` SQLite row, so an
  unpublished site always returns 404.

The ALand server calls :func:`configure` with its data directory. SQLite is the
same ``aland.db`` used for accounts, with a small additive table.
"""
from __future__ import annotations

import html
import mimetypes
import os
import re
import shutil
import subprocess
import tempfile
import threading
import zipfile
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$")
USER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,80}$")
FILE_PART_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._@+-]*$")

STATUSES = ("draft", "published", "unpublished")
TEMPLATES = ("vanilla", "single-file")
MAX_TITLE = 120
MAX_DESCRIPTION = 500
MAX_FILES_PER_WRITE = 60
MAX_SITE_FILES = 300
MAX_FILE_BYTES = 512 * 1024
MAX_TOTAL_WRITE_BYTES = 4 * 1024 * 1024
MAX_PATH_LENGTH = 200
MAX_PATH_DEPTH = 8
MAX_LIST_FILES = 500

BLOCKED_EXTENSIONS = frozenset({
    ".py", ".pyc", ".pyo", ".rb", ".php", ".phtml", ".pl", ".pm", ".cgi",
    ".sh", ".bash", ".zsh", ".fish", ".ps1", ".bat", ".cmd", ".exe", ".dll",
    ".so", ".dylib", ".bin", ".com", ".msi", ".jar", ".war", ".asp", ".aspx",
    ".jsp", ".jspx", ".db", ".sqlite", ".sqlite3", ".pem", ".key", ".crt",
    ".htaccess",
})
BLOCKED_NAMES = frozenset({".env", ".env.local", ".git", ".htaccess", "web.config"})

APP_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".wasm": "application/wasm",
}

VOID_TAGS = frozenset({
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link",
    "meta", "param", "source", "track", "wbr",
})
# Only these explicit containers are required to close. HTML permits omitted
# end tags for p, li, tr, td, and similar elements, so flagging those would
# reject valid documents.
BALANCED_TAGS = frozenset({
    "html", "head", "body", "div", "section", "main", "header", "footer",
    "nav", "script", "style", "title", "form", "table", "ul", "ol", "select",
    "textarea", "button", "template", "svg", "canvas", "audio", "video",
})

_DATA_ROOT = None
_LOCK = threading.RLock()


class WebAppError(ValueError):
    """A user-facing web-app failure."""


class WebAppVerificationError(WebAppError):
    """Pre-publish verification failed; carries structured diagnostics."""

    def __init__(self, message, report):
        super().__init__(message)
        self.report = report


def configure(data_root):
    """Points the service at the ALand data directory."""
    global _DATA_ROOT
    _DATA_ROOT = Path(data_root).resolve()


def _root():
    if _DATA_ROOT is None:
        raise WebAppError("web-app storage is not configured")
    return _DATA_ROOT


def _db_path():
    return _root() / "aland.db"


def _connection():
    import sqlite3

    path = _db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.executescript(
        """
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
    )
    return conn


def _now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _clean_text(value, limit):
    return re.sub(r"\s+", " ", str(value if value is not None else "")).strip()[:limit]


def validate_slug(slug):
    value = str(slug if slug is not None else "").strip().lower()
    if not SLUG_RE.match(value):
        raise WebAppError(
            "slug must be 3-40 lowercase letters, numbers, or hyphens and may not start or end with a hyphen"
        )
    return value


def _safe_user_id(user_id):
    value = str(user_id or "")
    if not USER_ID_RE.match(value) or value in (".", ".."):
        raise WebAppError("invalid user id")
    return value


def user_sites_dir(user_id, create=False):
    """Returns the private ``sites`` root for one user."""
    root = _root()
    value = _safe_user_id(user_id)
    base = (root / "users").resolve()
    candidate = (base / value / "sites").resolve()
    try:
        candidate.relative_to(base)
    except ValueError:
        raise WebAppError("invalid user path")
    if create:
        candidate.mkdir(parents=True, exist_ok=True)
    return candidate


def site_dir(user_id, slug, create=False):
    """Returns one site directory after validating both path components."""
    root = user_sites_dir(user_id, create=create)
    value = validate_slug(slug)
    candidate = (root / value).resolve()
    try:
        candidate.relative_to(root)
    except ValueError:
        raise WebAppError("invalid site path")
    if candidate.parent != root:
        raise WebAppError("invalid site path")
    if create:
        candidate.mkdir(parents=True, exist_ok=True)
    return candidate


def _normalize_relative(value, allow_empty=False):
    raw = str(value if value is not None else "").strip().replace("\\", "/")
    if not raw:
        if allow_empty:
            return ""
        raise WebAppError("file path is required")
    if raw.startswith("/") or "\x00" in raw or len(raw) > MAX_PATH_LENGTH:
        raise WebAppError("invalid file path")
    if raw.endswith("/") or "//" in raw:
        raise WebAppError("invalid file path")
    parts = [part for part in raw.split("/") if part]
    if not parts or len(parts) > MAX_PATH_DEPTH:
        raise WebAppError("invalid file path")
    for part in parts:
        if len(part) > 64:
            raise WebAppError("each file or folder name must be 64 characters or fewer")
        if part in (".", "..") or part.startswith("."):
            raise WebAppError("hidden files and folders are not allowed")
        if part.endswith((".", " ")):
            raise WebAppError("file names may not end with a dot or space")
        if not FILE_PART_RE.match(part):
            raise WebAppError("file names may use letters, numbers, dots, dashes, underscores, and @")
    return "/".join(parts)


def _blocked_name(path):
    name = Path(path).name.lower()
    if name in BLOCKED_NAMES or name.startswith(".env"):
        return True
    if Path(path).suffix.lower() in BLOCKED_EXTENSIONS:
        return True
    return False


def _safe_site_file(user_id, slug, path):
    """Resolves a site-relative file path and enforces the tenant boundary."""
    root = site_dir(user_id, slug)
    relative = _normalize_relative(path)
    if _blocked_name(relative):
        raise WebAppError("that file type is not allowed in a published site")
    candidate = (root / relative).resolve()
    try:
        candidate.relative_to(root)
    except ValueError:
        raise WebAppError("path escapes the site workspace")
    if candidate == root:
        raise WebAppError("invalid file path")
    return root, candidate, relative


def _relative_to_root(path):
    try:
        return path.resolve().relative_to(_root()).as_posix()
    except ValueError:
        return str(path)


def _meta(root, path):
    stat = path.stat()
    return {
        "path": path.relative_to(root).as_posix(),
        "name": path.name,
        "size": stat.st_size,
        "updatedAt": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
    }


def _site_row(conn, user_id, slug):
    return conn.execute(
        "SELECT * FROM agent_webapps WHERE user_id = ? AND slug = ?",
        (user_id, slug),
    ).fetchone()


def _record(row, public_base=""):
    entry = dict(row)
    if entry.get("public_url") and str(entry["public_url"]).startswith("/") and public_base:
        entry["public_url"] = public_base.rstrip("/") + entry["public_url"]
    return entry


def _require_registered_site(user_id, slug):
    value = validate_slug(slug)
    conn = _connection()
    try:
        row = _site_row(conn, _safe_user_id(user_id), value)
    finally:
        conn.close()
    if row is None:
        raise WebAppError("no web app with that slug; call webapp_scaffold first")
    if not site_dir(user_id, value).is_dir():
        raise WebAppError("the site directory is missing; scaffold the slug again")
    return row


# ---- Scaffolding ---------------------------------------------------------

def _starter(template, title, description):
    safe_title = html.escape(title or "New web app")
    safe_description = html.escape(description or "A small site built by your ALander.")
    if template == "single-file":
        return {
            "index.html": f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{safe_title}</title>
  <style>
    :root {{ color-scheme: dark; font-family: ui-sans-serif, system-ui, sans-serif; }}
    * {{ box-sizing: border-box; }}
    body {{ margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
      color: #f4efe6; background: radial-gradient(circle at 20% 10%, #34414d, #11151a 60%); }}
    main {{ width: min(560px, 100%); padding: 32px; border: 1px solid #ffffff1f; border-radius: 24px;
      background: #ffffff0a; box-shadow: 0 24px 80px #0008; }}
    h1 {{ margin: 0 0 10px; font-size: clamp(1.8rem, 6vw, 2.8rem); }}
    p {{ margin: 0 0 22px; color: #b9c4cc; line-height: 1.6; }}
    button {{ border: 0; border-radius: 999px; padding: 12px 22px; font: inherit; font-weight: 700;
      color: #12171c; background: #f4c777; cursor: pointer; }}
    output {{ display: block; margin-top: 18px; font-size: 1.5rem; font-weight: 700; }}
  </style>
</head>
<body>
  <main>
    <h1>{safe_title}</h1>
    <p>{safe_description}</p>
    <button id="cta" type="button">Tap me</button>
    <output id="out" aria-live="polite">Ready.</output>
  </main>
  <script>
    const out = document.getElementById("out");
    let taps = 0;
    document.getElementById("cta").addEventListener("click", () => {{
      taps += 1;
      out.textContent = `Tapped ${{taps}} time${{taps === 1 ? "" : "s"}}.`;
    }});
  </script>
</body>
</html>
""",
        }
    return {
        "index.html": f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{safe_title}</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="card">
    <p class="eyebrow">WEB APP</p>
    <h1>{safe_title}</h1>
    <p class="copy">{safe_description}</p>
    <button id="cta" type="button">Tap me</button>
    <p id="out" class="out" aria-live="polite">Ready.</p>
  </main>
  <script src="app.js"></script>
</body>
</html>
""",
        "styles.css": """*
{ box-sizing: border-box; }
:root { color-scheme: dark; font-family: ui-sans-serif, system-ui, sans-serif; }
body {
  margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
  color: #f4efe6; background: radial-gradient(circle at 20% 10%, #34414d, #11151a 60%);
}
.card {
  width: min(560px, 100%); padding: 32px; border: 1px solid #ffffff1f; border-radius: 24px;
  background: #ffffff0a; box-shadow: 0 24px 80px #0008;
}
.eyebrow { margin: 0 0 14px; color: #f4c777; font-size: .72rem; font-weight: 800; letter-spacing: .18em; }
h1 { margin: 0 0 10px; font-size: clamp(1.8rem, 6vw, 2.8rem); }
.copy { margin: 0 0 22px; color: #b9c4cc; line-height: 1.6; }
button {
  border: 0; border-radius: 999px; padding: 12px 22px; font: inherit; font-weight: 700;
  color: #12171c; background: #f4c777; cursor: pointer;
}
.out { margin: 18px 0 0; font-size: 1.5rem; font-weight: 700; }
""",
        "app.js": """const out = document.getElementById("out");
let taps = 0;
document.getElementById("cta").addEventListener("click", () => {
  taps += 1;
  out.textContent = `Tapped ${taps} time${taps === 1 ? "" : "s"}.`;
});
""",
    }


def scaffold(user_id, slug, title, description="", template="vanilla"):
    user_id = _safe_user_id(user_id)
    value = validate_slug(slug)
    name = _clean_text(title, MAX_TITLE) or value.replace("-", " ").title()
    summary = _clean_text(description, MAX_DESCRIPTION)
    kind = str(template or "vanilla").strip().lower()
    if kind not in TEMPLATES:
        raise WebAppError("template must be one of: vanilla, single-file")
    now = _now()
    with _LOCK:
        conn = _connection()
        try:
            row = _site_row(conn, user_id, value)
        finally:
            conn.close()
        directory = site_dir(user_id, value)
        if row is not None or directory.exists():
            raise WebAppError("a web app with that slug already exists")
        directory.mkdir(parents=True)
        try:
            files = _starter(kind, name, summary)
            for relative, content in files.items():
                _write_staged_file(directory, relative, content)
            conn = _connection()
            try:
                with conn:
                    conn.execute(
                        """INSERT INTO agent_webapps
                           (id, user_id, slug, title, description, status, public_url, created_at, updated_at)
                           VALUES (?, ?, ?, ?, ?, 'draft', NULL, ?, ?)""",
                        (os.urandom(16).hex(), user_id, value, name, summary, now, now),
                    )
            finally:
                conn.close()
        except BaseException:
            shutil.rmtree(directory, ignore_errors=True)
            raise
    return {
        "ok": True,
        "slug": value,
        "title": name,
        "description": summary,
        "template": kind,
        "status": "draft",
        "path": _relative_to_root(directory),
        "files": sorted(files),
    }


def _write_staged_file(root, relative, content):
    if not isinstance(content, str):
        raise WebAppError("file content must be text")
    encoded = content.encode("utf-8")
    if len(encoded) > MAX_FILE_BYTES:
        raise WebAppError("each file must be 512 KB or smaller")
    safe = _normalize_relative(relative)
    if _blocked_name(safe):
        raise WebAppError("that file type is not allowed in a published site")
    candidate = (root / safe).resolve()
    try:
        candidate.relative_to(root)
    except ValueError:
        raise WebAppError("path escapes the site workspace")
    if candidate.is_symlink():
        raise WebAppError("symlinked files cannot be edited")
    candidate.parent.mkdir(parents=True, exist_ok=True)
    again = candidate.resolve()
    try:
        again.relative_to(root)
    except ValueError:
        raise WebAppError("path escapes the site workspace")
    fd, temporary = tempfile.mkstemp(dir=str(candidate.parent), prefix=".aland-webapp-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(content)
        os.replace(temporary, candidate)
        try:
            os.chmod(candidate, 0o600)
        except OSError:
            pass
    except BaseException:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        raise
    return candidate


def write_files(user_id, slug, files):
    user_id = _safe_user_id(user_id)
    value = validate_slug(slug)
    _require_registered_site(user_id, value)
    if not isinstance(files, list) or not files:
        raise WebAppError("files must be a non-empty array of { path, content } objects")
    if len(files) > MAX_FILES_PER_WRITE:
        raise WebAppError("at most 60 files can be written per call")
    root = site_dir(user_id, value)
    pending = []
    seen = set()
    total = 0
    for entry in files:
        if not isinstance(entry, dict):
            raise WebAppError("each file must be an object with path and content")
        path = _normalize_relative(entry.get("path"))
        if path in seen:
            raise WebAppError("duplicate file path: %s" % path)
        seen.add(path)
        if _blocked_name(path):
            raise WebAppError("that file type is not allowed in a published site: %s" % path)
        content = entry.get("content")
        if not isinstance(content, str):
            raise WebAppError("content must be text for %s" % path)
        size = len(content.encode("utf-8"))
        if size > MAX_FILE_BYTES:
            raise WebAppError("%s is larger than 512 KB" % path)
        total += size
        if total > MAX_TOTAL_WRITE_BYTES:
            raise WebAppError("the batch is larger than 4 MB")
        candidate = (root / path).resolve()
        try:
            candidate.relative_to(root)
        except ValueError:
            raise WebAppError("path escapes the site workspace: %s" % path)
        pending.append((path, content))
    existing = len(list_files(user_id, value)["files"])
    new_paths = {path for path, _content in pending if not (root / path).exists()}
    if existing + len(new_paths) > MAX_SITE_FILES:
        raise WebAppError("this site already has the maximum number of files")
    written = []
    with _LOCK:
        for path, content in pending:
            candidate = _write_staged_file(root, path, content)
            written.append(_meta(root, candidate))
        conn = _connection()
        try:
            with conn:
                conn.execute(
                    "UPDATE agent_webapps SET updated_at = ? WHERE user_id = ? AND slug = ?",
                    (_now(), user_id, value),
                )
        finally:
            conn.close()
    return {"ok": True, "slug": value, "written": written, "count": len(written)}


def read_file(user_id, slug, path):
    user_id = _safe_user_id(user_id)
    value = validate_slug(slug)
    root, candidate, _relative = _safe_site_file(user_id, value, path)
    if candidate.is_symlink() or not candidate.is_file():
        raise WebAppError("file not found")
    if candidate.stat().st_size > MAX_FILE_BYTES:
        raise WebAppError("file is larger than 512 KB")
    try:
        content = candidate.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        raise WebAppError("only UTF-8 text files can be read")
    return {"ok": True, "slug": value, "file": {**_meta(root, candidate), "content": content}}


def list_files(user_id, slug):
    user_id = _safe_user_id(user_id)
    value = validate_slug(slug)
    root = site_dir(user_id, value)
    if not root.is_dir():
        raise WebAppError("no web app with that slug")
    files = []
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = sorted(name for name in dirnames if not name.startswith("."))
        for name in sorted(filenames):
            if name.startswith(".") or len(files) >= MAX_LIST_FILES:
                continue
            path = Path(dirpath) / name
            if path.is_symlink() or not path.is_file():
                continue
            try:
                files.append(_meta(root, path))
            except OSError:
                continue
    files.sort(key=lambda entry: entry["path"].lower())
    return {"ok": True, "slug": value, "files": files, "count": len(files)}


def list_site_files_for_code(user_id):
    """Lists every site file with a ``sites/<slug>/...`` coding-tab path."""
    try:
        sites = user_sites_dir(user_id)
    except WebAppError:
        return []
    if not sites.is_dir():
        return []
    entries = []
    for directory in sorted(sites.iterdir(), key=lambda item: item.name.lower()):
        if not directory.is_dir() or directory.is_symlink():
            continue
        try:
            slug = validate_slug(directory.name)
        except WebAppError:
            continue
        try:
            listing = list_files(user_id, slug)["files"]
        except WebAppError:
            continue
        for entry in listing:
            entries.append({
                **entry,
                "path": "sites/%s/%s" % (slug, entry["path"]),
            })
    return entries


def _split_code_path(relative):
    raw = str(relative if relative is not None else "").replace("\\", "/")
    if not raw.startswith("sites/"):
        return None
    rest = raw[len("sites/"):]
    slug, _, path = rest.partition("/")
    if not slug or not path:
        return None
    return validate_slug(slug), _normalize_relative(path)


def read_code_site_file(user_id, relative):
    split = _split_code_path(relative)
    if split is None:
        raise WebAppError("invalid site file path")
    slug, path = split
    result = read_file(user_id, slug, path)
    file = result["file"]
    file["path"] = "sites/%s/%s" % (slug, file["path"])
    return {"file": file}


def write_code_site_file(user_id, relative, content):
    split = _split_code_path(relative)
    if split is None:
        raise WebAppError("invalid site file path")
    slug, path = split
    _require_registered_site(user_id, slug)
    result = write_files(user_id, slug, [{"path": path, "content": content}])
    file = result["written"][0]
    file["path"] = "sites/%s/%s" % (slug, file["path"])
    return {"ok": True, "file": file}


def delete_code_site_file(user_id, relative):
    split = _split_code_path(relative)
    if split is None:
        raise WebAppError("invalid site file path")
    slug, path = split
    root, candidate, safe = _safe_site_file(user_id, slug, path)
    if candidate.is_symlink():
        candidate.unlink()
    elif candidate.is_file():
        candidate.unlink()
    else:
        raise WebAppError("file not found")
    parent = candidate.parent
    while parent != root:
        try:
            parent.rmdir()
        except OSError:
            break
        parent = parent.parent
    return {"ok": True, "deleted": "sites/%s/%s" % (slug, safe)}


# ---- Verification --------------------------------------------------------

class _HtmlInspector(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.errors = []
        self.references = []

    def handle_starttag(self, tag, attrs):
        name = tag.lower()
        values = dict(attrs)
        if name == "script" and values.get("src"):
            self.references.append(("script", values["src"]))
        if name == "link" and values.get("href"):
            self.references.append(("link", values["href"]))
        if name == "img" and values.get("src"):
            self.references.append(("img", values["src"]))
        if name in VOID_TAGS:
            return
        self.stack.append((name, self.getpos()))

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag.lower() not in VOID_TAGS and self.stack and self.stack[-1][0] == tag.lower():
            self.stack.pop()

    def handle_endtag(self, tag):
        name = tag.lower()
        if name in VOID_TAGS:
            return
        if self.stack and self.stack[-1][0] == name:
            self.stack.pop()
            return
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index][0] == name:
                unclosed = self.stack[index + 1:]
                if name in BALANCED_TAGS:
                    for open_name, position in unclosed:
                        if open_name in BALANCED_TAGS:
                            self.errors.append(
                                "unclosed <%s> opened at line %d" % (open_name, position[0])
                            )
                del self.stack[index:]
                return
        if name in BALANCED_TAGS:
            self.errors.append("unexpected closing </%s> at line %d" % (name, self.getpos()[0]))

    def close(self):
        super().close()
        for name, position in self.stack:
            if name in BALANCED_TAGS:
                self.errors.append("unclosed <%s> opened at line %d" % (name, position[0]))


def _reference_problem(root, reference):
    value = str(reference or "").strip()
    if not value or value.startswith(("#", "data:", "blob:", "mailto:", "tel:", "javascript:")):
        return None
    lowered = value.lower()
    if lowered.startswith(("http://", "https://", "//")):
        return None
    path = value.split("?", 1)[0].split("#", 1)[0]
    if not path:
        return None
    try:
        from urllib.parse import unquote

        path = unquote(path)
    except Exception:
        pass
    try:
        relative = _normalize_relative(path.lstrip("/"))
    except WebAppError as error:
        return str(error)
    candidate = (root / relative).resolve()
    try:
        candidate.relative_to(root)
    except ValueError:
        return "reference escapes the site: %s" % value
    if not candidate.is_file():
        return "missing referenced file: %s" % value
    return None


def _node_check(path):
    executable = shutil.which("node")
    if not executable:
        return None
    try:
        result = subprocess.run(
            [executable, "--check", str(path)],
            capture_output=True,
            text=True,
            timeout=12,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return "could not run node --check: %s" % error
    if result.returncode == 0:
        return None
    detail = (result.stderr or result.stdout or "syntax error").strip()
    return detail[:1200]


def verify(user_id, slug):
    user_id = _safe_user_id(user_id)
    value = validate_slug(slug)
    _require_registered_site(user_id, value)
    root = site_dir(user_id, value)
    checks = []
    errors = []
    warnings = []

    index = root / "index.html"
    index_exists = index.is_file() and not index.is_symlink()
    checks.append({"id": "index_exists", "ok": index_exists,
                   "detail": "index.html exists" if index_exists else "index.html is missing"})
    if not index_exists:
        errors.append("index.html is missing")
        return {"ok": False, "slug": value, "checks": checks, "errors": errors, "warnings": warnings}

    try:
        size = index.stat().st_size
    except OSError:
        size = 0
    non_empty = size > 0
    checks.append({"id": "index_non_empty", "ok": non_empty,
                   "detail": "index.html is %d bytes" % size if non_empty else "index.html is empty"})
    if not non_empty:
        errors.append("index.html is empty")

    try:
        source = index.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        source = ""
        errors.append("index.html is not valid UTF-8")
    inspector = _HtmlInspector()
    try:
        inspector.feed(source)
        inspector.close()
    except Exception as error:
        inspector.errors.append("HTML parser error: %s" % error)
    html_ok = not inspector.errors
    checks.append({"id": "html_syntax", "ok": html_ok,
                   "detail": "HTML tags are balanced" if html_ok else "; ".join(inspector.errors[:12])})
    errors.extend(inspector.errors[:12])

    reference_errors = []
    for kind, reference in inspector.references:
        problem = _reference_problem(root, reference)
        if problem:
            reference_errors.append("%s %s: %s" % (kind, reference, problem))
    refs_ok = not reference_errors
    checks.append({"id": "asset_references", "ok": refs_ok,
                   "detail": "all local script, stylesheet, and image references resolve"
                   if refs_ok else "; ".join(reference_errors[:12])})
    errors.extend(reference_errors[:12])

    node_errors = []
    node_available = shutil.which("node") is not None
    if node_available:
        for entry in list_files(user_id, value)["files"]:
            path = root / entry["path"]
            if path.suffix.lower() not in (".js", ".mjs") or path.is_symlink():
                continue
            problem = _node_check(path)
            if problem:
                node_errors.append("%s: %s" % (entry["path"], problem))
        js_ok = not node_errors
        checks.append({"id": "javascript_syntax", "ok": js_ok,
                       "detail": "JavaScript syntax is valid" if js_ok else "; ".join(node_errors[:8])})
        errors.extend(node_errors[:8])
    else:
        checks.append({"id": "javascript_syntax", "ok": True,
                       "detail": "Node.js is not installed; JavaScript syntax check skipped"})
        warnings.append("Node.js is not installed; .js files were not syntax-checked")

    return {
        "ok": not errors,
        "slug": value,
        "checks": checks,
        "errors": errors,
        "warnings": warnings,
    }


# ---- Publishing ----------------------------------------------------------

def set_published(user_id, slug, publish):
    user_id = _safe_user_id(user_id)
    value = validate_slug(slug)
    _require_registered_site(user_id, value)
    if publish:
        report = verify(user_id, value)
        if not report["ok"]:
            raise WebAppVerificationError("verification failed; fix the errors before publishing", report)
        public_path = "/apps/%s/%s/" % (user_id, value)
        status = "published"
    else:
        report = None
        public_path = None
        status = "unpublished"
    now = _now()
    conn = _connection()
    try:
        with conn:
            conn.execute(
                "UPDATE agent_webapps SET status = ?, public_url = ?, updated_at = ? WHERE user_id = ? AND slug = ?",
                (status, public_path, now, user_id, value),
            )
        row = _site_row(conn, user_id, value)
    finally:
        conn.close()
    result = {
        "ok": True,
        "slug": value,
        "status": status,
        "published": status == "published",
        "site": _record(row),
    }
    if report is not None:
        result["verification"] = report
    return result


def published_file(user_id, slug, requested_path):
    """Returns (file path, relative path) for a published site, else None."""
    try:
        user_id = _safe_user_id(user_id)
        value = validate_slug(slug)
    except WebAppError:
        return None
    conn = _connection()
    try:
        row = _site_row(conn, user_id, value)
    finally:
        conn.close()
    if row is None or row["status"] != "published":
        return None
    requested = str(requested_path if requested_path is not None else "")
    if requested.endswith("/"):
        requested += "index.html"
    relative = _normalize_relative(requested, allow_empty=True)
    if not relative:
        relative = "index.html"
    if _blocked_name(relative):
        return None
    root = site_dir(user_id, value)
    candidate = (root / relative).resolve()
    try:
        candidate.relative_to(root)
    except ValueError:
        return None
    if candidate.is_dir():
        candidate = (candidate / "index.html").resolve()
        try:
            candidate.relative_to(root)
        except ValueError:
            return None
        relative = candidate.relative_to(root).as_posix()
    if candidate.is_symlink() or not candidate.is_file():
        return None
    return candidate, relative


def content_type(path):
    suffix = Path(path).suffix.lower()
    if suffix in APP_TYPES:
        return APP_TYPES[suffix]
    guessed, _encoding = mimetypes.guess_type(str(path))
    return guessed or "application/octet-stream"


# ---- Packaging -----------------------------------------------------------

def package_zip(user_id, slug):
    user_id = _safe_user_id(user_id)
    value = validate_slug(slug)
    _require_registered_site(user_id, value)
    report = verify(user_id, value)
    if not report["ok"]:
        raise WebAppVerificationError("verification failed; fix the errors before packaging", report)
    root = site_dir(user_id, value)
    output_dir = (user_dir_for_package(user_id) / "abay").resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    target = (output_dir / ("%s.zip" % value)).resolve()
    try:
        target.relative_to(output_dir)
    except ValueError:
        raise WebAppError("invalid package path")
    if target.is_symlink():
        target.unlink()
    fd, temporary = tempfile.mkstemp(dir=str(output_dir), prefix=".aland-zip-", suffix=".tmp")
    os.close(fd)
    files = 0
    try:
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for entry in list_files(user_id, value)["files"]:
                if _blocked_name(entry["path"]):
                    continue
                path = root / entry["path"]
                if path.is_symlink() or not path.is_file():
                    continue
                archive.write(path, arcname=entry["path"])
                files += 1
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
    return {
        "ok": True,
        "slug": value,
        "path": str(target),
        "relative_path": _relative_to_root(target),
        "download_url": "/api/webapps/zip?slug=%s" % value,
        "size": target.stat().st_size,
        "files": files,
    }


def user_dir_for_package(user_id):
    root = _root()
    value = _safe_user_id(user_id)
    base = (root / "users").resolve()
    candidate = (base / value).resolve()
    try:
        candidate.relative_to(base)
    except ValueError:
        raise WebAppError("invalid user path")
    return candidate


def zip_path(user_id, slug):
    value = validate_slug(slug)
    target = (user_dir_for_package(user_id) / "abay" / ("%s.zip" % value)).resolve()
    if target.is_symlink() or not target.is_file():
        raise WebAppError("no packaged zip for that site; call webapp_package_zip first")
    return target


# ---- Lifecycle -----------------------------------------------------------

def list_sites(user_id):
    user_id = _safe_user_id(user_id)
    conn = _connection()
    try:
        rows = conn.execute(
            "SELECT * FROM agent_webapps WHERE user_id = ? ORDER BY updated_at DESC",
            (user_id,),
        ).fetchall()
    finally:
        conn.close()
    return [dict(row) for row in rows]


def get_site(user_id, slug):
    user_id = _safe_user_id(user_id)
    value = validate_slug(slug)
    conn = _connection()
    try:
        row = _site_row(conn, user_id, value)
    finally:
        conn.close()
    if row is None:
        raise WebAppError("no web app with that slug")
    return dict(row)


def reset_user_webapps(user_id):
    """Zero-state reset: remove registry rows, sites, and packaged zips."""
    user_id = _safe_user_id(user_id)
    with _LOCK:
        conn = _connection()
        try:
            with conn:
                conn.execute("DELETE FROM agent_webapps WHERE user_id = ?", (user_id,))
        finally:
            conn.close()
        directory = user_dir_for_package(user_id)
        shutil.rmtree(directory / "sites", ignore_errors=True)
        shutil.rmtree(directory / "abay", ignore_errors=True)
    return {"ok": True, "sites": 0}
