"""Free web search, stateful browsing, and safe image downloads.

The module is intentionally dependency-optional:

* `ddgs` / `duckduckgo-search` enables keyless DuckDuckGo search. Without it a
  small HTML fallback still returns results.
* `playwright` enables the per-user JavaScript browser. Without it the browser
  tools fall back to a static HTML reader (text, links, form fields, and images)
  so browsing still works on Android/Termux; JavaScript-only actions still
  require Playwright.
* Image search uses DuckDuckGo when available, then Wikimedia Commons, then
  the keyless Openverse API.

Every path and browser session is scoped to the authenticated ALand user id.
"""
from __future__ import annotations

import atexit
import base64
import html as html_lib
import ipaddress
import json
import mimetypes
import os
import re
import shutil
import socket
import threading
import time
import uuid
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib import error as urlerror, parse as urlparse, request as urlrequest
from urllib.parse import urljoin, urlsplit

try:  # New package name first, then the original duckduckgo-search package.
    from ddgs import DDGS  # type: ignore
except ImportError:  # pragma: no cover - depends on the installed package
    try:
        from duckduckgo_search import DDGS  # type: ignore
    except ImportError:
        DDGS = None

try:  # Playwright is also optional; browser endpoints report a clear error.
    from playwright.async_api import async_playwright  # type: ignore
except ImportError:  # pragma: no cover
    async_playwright = None

SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,80}$")
USER_AGENT = "ALand/1.0 (+agent; https://aland.local)"
MAX_IMAGE_BYTES = 10 * 1024 * 1024
SNAPSHOT_TEXT_LIMIT = 5200
MAX_INTERACTIVE = 60
MAX_IMAGES = 30
BROWSER_IDLE_SECONDS = 5 * 60
BROWSER_ACTION_TIMEOUT_MS = 30000
IMAGE_MIMES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
WAIT_UNTIL_VALUES = {"commit", "domcontentloaded", "load", "networkidle"}

_DATA_ROOT = None
_CONFIG_LOCK = threading.Lock()
_HOST_CACHE = {}
_HOST_CACHE_LOCK = threading.Lock()
_HOST_CACHE_TTL = 600


class WebToolsError(ValueError):
    """A user-facing web tool failure."""


class DependencyMissing(WebToolsError):
    """An optional dependency is not installed."""


def configure(data_root):
    """Points the service at the ALand data directory."""
    global _DATA_ROOT
    with _CONFIG_LOCK:
        _DATA_ROOT = Path(data_root).resolve()


def _data_root():
    if _DATA_ROOT is None:
        raise WebToolsError("web tools are not configured with a data directory")
    return _DATA_ROOT


def _user_dir(user_id):
    value = str(user_id or "")
    if not SAFE_ID_RE.match(value) or value in (".", ".."):
        raise WebToolsError("invalid user id")
    base = (_data_root() / "users").resolve()
    candidate = (base / value).resolve()
    if candidate.parent != base:
        raise WebToolsError("invalid user path")
    return candidate


def _workspace_dir(user_id):
    path = _user_dir(user_id) / "workspace"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _images_dir(user_id):
    path = _workspace_dir(user_id) / "images"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _state_path(user_id):
    return _user_dir(user_id) / "browser_state.json"


def _append_search_log(user_id, kind, query, count, extra=None):
    try:
        directory = _workspace_dir(user_id)
        entry = {
            "at": datetime.now(timezone.utc).isoformat(),
            "kind": kind,
            "query": str(query or "")[:200],
            "results": int(count or 0),
        }
        if isinstance(extra, dict):
            entry.update({key: value for key, value in extra.items() if key in ("url", "backend", "error")})
        with (directory / "web_search_log.jsonl").open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except (OSError, ValueError):
        pass


def _host_is_public(host):
    if not host:
        return False
    lowered = host.lower().rstrip(".")
    if lowered in ("localhost",) or lowered.endswith((".local", ".internal", ".localhost")):
        return False
    now = time.monotonic()
    with _HOST_CACHE_LOCK:
        cached = _HOST_CACHE.get(lowered)
        if cached and now - cached[1] < _HOST_CACHE_TTL:
            return cached[0]
    try:
        addresses = {info[4][0] for info in socket.getaddrinfo(lowered, None)}
    except OSError:
        addresses = set()
    allowed = bool(addresses)
    for address in addresses:
        try:
            ip = ipaddress.ip_address(address)
        except ValueError:
            allowed = False
            break
        if (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved
                or ip.is_multicast or ip.is_unspecified):
            allowed = False
            break
    with _HOST_CACHE_LOCK:
        _HOST_CACHE[lowered] = (allowed, now)
    return allowed


def safe_public_url(url):
    """Returns URL parts only for public http(s) addresses without credentials."""
    try:
        parts = urlsplit(str(url or "").strip())
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    if parts.username or parts.password:
        return None
    if not _host_is_public(parts.hostname):
        return None
    return parts


def _require_public_url(url, label="url"):
    parts = safe_public_url(url)
    if parts is None:
        raise WebToolsError(f"{label} must be a public http(s) address")
    return parts


def _clean_query(query, limit=200):
    clean = " ".join(str(query or "").split())
    if not clean:
        raise WebToolsError("query is required")
    return clean[:limit]


def _ddgs_text_once(query, max_results, timelimit, backend):
    client = DDGS()
    kwargs = {"max_results": max_results, "safesearch": "moderate"}
    if timelimit:
        kwargs["timelimit"] = timelimit
    if backend:
        kwargs["backend"] = backend
    try:
        try:
            rows = client.text(query, **kwargs)
        except TypeError:
            kwargs.pop("backend", None)
            rows = client.text(query, **kwargs)
        return list(rows or [])
    finally:
        close = getattr(client, "__exit__", None)
        if callable(close):
            try:
                client.__exit__(None, None, None)
            except Exception:
                pass


class _DuckResultParser(HTMLParser):
    """Small fallback parser for DuckDuckGo's HTML and lite result pages."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.results = []
        self._current = None
        self._capture = None
        self._capture_tag = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = str(attrs.get("class") or "")
        if tag == "a" and ("result__a" in classes or "result-link" in classes or "result__url" in classes):
            href = str(attrs.get("href") or "")
            self._current = {"title": "", "url": href, "snippet": ""}
            self._capture = "title"
            self._capture_tag = "a"
        elif ("result__snippet" in classes or "result-snippet" in classes) and self.results:
            self._capture = "snippet"
            self._capture_tag = tag

    def handle_data(self, data):
        if not self._capture:
            return
        text = " ".join(data.split())
        if not text:
            return
        if self._capture == "title" and self._current is not None:
            self._current["title"] = (self._current["title"] + " " + text).strip()
        elif self._capture == "snippet" and self.results:
            self.results[-1]["snippet"] = (self.results[-1]["snippet"] + " " + text).strip()

    def handle_endtag(self, tag):
        # Snippets contain nested <b> markup, so only the container tag ends
        # the capture. Otherwise the snippet stops at the first bold phrase.
        if self._capture == "title" and tag == "a" and self._current is not None:
            if self._current.get("url"):
                self.results.append(self._current)
            self._current = None
            self._capture = None
            self._capture_tag = None
        elif self._capture == "snippet" and tag == self._capture_tag:
            self._capture = None
            self._capture_tag = None


def _unwrap_ddg_url(value):
    raw = str(value or "").strip()
    if raw.startswith("//"):
        raw = "https:" + raw
    try:
        parts = urlsplit(raw)
    except ValueError:
        return ""
    if "duckduckgo.com" in (parts.hostname or "") and parts.path.startswith("/l/"):
        target = urlparse.parse_qs(parts.query).get("uddg")
        if target:
            return target[0]
    return raw


def _is_duckduckgo_internal(url):
    try:
        host = (urlsplit(url).hostname or "").lower()
    except ValueError:
        return True
    return host == "duckduckgo.com" or host.endswith(".duckduckgo.com")


def _bounded_int(value, fallback, minimum, maximum):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return fallback
    return max(minimum, min(maximum, number))


def _fallback_web_search(query, max_results):
    endpoints = (
        "https://html.duckduckgo.com/html/?" + urlparse.urlencode({"q": query}),
        "https://lite.duckduckgo.com/lite/?" + urlparse.urlencode({"q": query}),
    )
    last_error = None
    for endpoint in endpoints:
        request = urlrequest.Request(endpoint, headers={"User-Agent": USER_AGENT})
        try:
            with urlrequest.urlopen(request, timeout=15) as response:
                raw = response.read(512 * 1024).decode("utf-8", errors="replace")
        except (urlerror.URLError, OSError) as error:
            last_error = error
            continue
        parser = _DuckResultParser()
        try:
            parser.feed(raw)
            parser.close()
        except Exception:
            continue
        results = []
        seen = set()
        for item in parser.results:
            url = _unwrap_ddg_url(item.get("url"))
            if not url or url in seen or not safe_public_url(url):
                continue
            if _is_duckduckgo_internal(url):
                continue
            seen.add(url)
            results.append({
                "title": html_lib.unescape(item.get("title") or url)[:200],
                "url": url,
                "snippet": html_lib.unescape(item.get("snippet") or "")[:400],
            })
            if len(results) >= max_results:
                break
        if results:
            return results
    if last_error is not None:
        raise WebToolsError("could not reach the search service")
    return []


def free_web_search(query, max_results=8, timelimit=None, user_id=None):
    """Keyless DuckDuckGo search with retry/backoff and an HTML fallback."""
    clean = _clean_query(query)
    limit = _bounded_int(max_results, 8, 1, 20)
    time_filter = str(timelimit or "").strip().lower()
    if time_filter not in ("d", "w", "m", "y"):
        time_filter = None
    errors = []
    if DDGS is not None:
        for attempt, backend in enumerate((None, "html", "lite", "auto")):
            try:
                rows = _ddgs_text_once(clean, limit, time_filter, backend)
                results = []
                for row in rows:
                    url = _unwrap_ddg_url(row.get("href") or row.get("url") or "")
                    if not url or not safe_public_url(url) or _is_duckduckgo_internal(url):
                        continue
                    results.append({
                        "title": str(row.get("title") or url)[:200],
                        "url": url,
                        "snippet": str(row.get("body") or row.get("snippet") or "")[:400],
                    })
                    if len(results) >= limit:
                        break
                if results:
                    if user_id:
                        _append_search_log(user_id, "web_search", clean, len(results), {"backend": backend or "auto"})
                    return {"query": clean, "results": results, "backend": backend or "auto"}
            except Exception as error:  # Rate limits and network errors both back off.
                errors.append(str(error))
                time.sleep(0.8 * (attempt + 1))
    try:
        results = _fallback_web_search(clean, limit)
    except WebToolsError:
        results = []
    if results:
        if user_id:
            _append_search_log(user_id, "web_search", clean, len(results), {"backend": "html-fallback"})
        return {"query": clean, "results": results, "backend": "html-fallback"}
    if errors:
        raise WebToolsError("web search is temporarily unavailable")
    raise WebToolsError("no web results were found")


def _fallback_image_search(query, max_results):
    """Wikimedia Commons fallback for installations without DDGS."""
    request_url = "https://commons.wikimedia.org/w/api.php?" + urlparse.urlencode({
        "action": "query", "generator": "search", "gsrsearch": f"{query} filetype:bitmap",
        "gsrnamespace": "6", "gsrlimit": "12", "prop": "imageinfo",
        "iiprop": "url|mime|size", "iiurlwidth": "1600", "format": "json",
    })
    request = urlrequest.Request(request_url, headers={"User-Agent": USER_AGENT})
    with urlrequest.urlopen(request, timeout=20) as response:
        data = json.load(response)
    pages = (data.get("query") or {}).get("pages") or {}
    results = []
    for page in pages.values():
        for info in page.get("imageinfo") or []:
            mime = str(info.get("mime") or "").lower()
            if mime not in IMAGE_MIMES:
                continue
            width = int(info.get("width") or 0)
            height = int(info.get("height") or 0)
            image_url = info.get("thumburl") or info.get("url")
            if width < 300 or height < 300 or not image_url or not safe_public_url(image_url):
                continue
            results.append({
                "title": str(page.get("title") or "Commons image")[:200],
                "url": image_url,
                "thumbnail": image_url,
                "sourcePage": "https://commons.wikimedia.org/",
                "mime": mime,
                "width": width,
                "height": height,
            })
    results.sort(key=lambda item: -(item["width"] * item["height"]))
    return results[:max_results]


def _openverse_image_search(query, max_results):
    """Keyless Openverse (Creative Commons) image search fallback."""
    request_url = "https://api.openverse.org/v1/images/?" + urlparse.urlencode({
        "q": query, "page_size": max(1, min(20, max_results)),
    })
    request = urlrequest.Request(request_url, headers={"User-Agent": USER_AGENT})
    with urlrequest.urlopen(request, timeout=20) as response:
        data = json.load(response)
    results = []
    for row in data.get("results") or []:
        image_url = str(row.get("url") or row.get("thumbnail") or "")
        if not image_url or not safe_public_url(image_url):
            continue
        width = int(row.get("width") or 0)
        height = int(row.get("height") or 0)
        if width and height and (width < 300 or height < 300):
            continue
        results.append({
            "title": str(row.get("title") or "Openverse image")[:200],
            "url": image_url,
            "thumbnail": str(row.get("thumbnail") or image_url),
            "sourcePage": str(row.get("foreign_landing_url") or row.get("detail_url") or "https://openverse.org/"),
            "mime": str(row.get("filetype") or "").lower() if str(row.get("filetype") or "").lower() in ("jpg", "jpeg", "png", "webp", "gif") else "",
            "width": width,
            "height": height,
            "license": str(row.get("license") or "")[:40],
        })
        if len(results) >= max_results:
            break
    return results


def free_image_search(query, max_results=6, user_id=None):
    clean = _clean_query(query)
    limit = _bounded_int(max_results, 6, 1, 12)
    if DDGS is not None:
        for attempt, backend in enumerate((None, "html", "lite")):
            try:
                client = DDGS()
                kwargs = {"max_results": limit, "safesearch": "moderate"}
                if backend:
                    kwargs["backend"] = backend
                try:
                    rows = list(client.images(clean, **kwargs) or [])
                except TypeError:
                    kwargs.pop("backend", None)
                    rows = list(client.images(clean, **kwargs) or [])
                results = []
                for row in rows:
                    image_url = str(row.get("image") or row.get("thumbnail") or "")
                    if not image_url or not safe_public_url(image_url):
                        continue
                    results.append({
                        "title": str(row.get("title") or "Image")[:200],
                        "url": image_url,
                        "thumbnail": str(row.get("thumbnail") or image_url),
                        "sourcePage": str(row.get("url") or row.get("source") or ""),
                        "width": int(row.get("width") or 0),
                        "height": int(row.get("height") or 0),
                    })
                    if len(results) >= limit:
                        break
                if results:
                    if user_id:
                        _append_search_log(user_id, "image_search", clean, len(results), {"backend": backend or "auto"})
                    return {"query": clean, "results": results, "backend": backend or "auto"}
            except Exception:
                time.sleep(0.8 * (attempt + 1))
    try:
        results = _fallback_image_search(clean, limit)
    except (urlerror.URLError, OSError, json.JSONDecodeError, ValueError):
        results = []
    backend = "commons-fallback"
    if len(results) < limit:
        had_commons = bool(results)
        try:
            extra = _openverse_image_search(clean, limit - len(results))
        except (urlerror.URLError, OSError, json.JSONDecodeError, ValueError):
            extra = []
        if extra:
            results.extend(extra)
            backend = "commons+openverse-fallback" if had_commons else "openverse-fallback"
    results = results[:limit]
    if results:
        if user_id:
            _append_search_log(user_id, "image_search", clean, len(results), {"backend": backend})
        return {"query": clean, "results": results, "backend": backend}
    raise WebToolsError("no suitable images were found")


class _StaticPageParser(HTMLParser):
    """Reads raw HTML into text, numbered controls, and image references.

    This is the no-dependency fallback used when Playwright/Chromium is not
    installed (common on Android/Termux). It cannot run JavaScript, but it lets
    the agent read pages, follow links, and collect image URLs.
    """

    SKIP_TAGS = {"script", "style", "noscript", "template", "svg", "canvas", "iframe", "object", "embed",
                 "nav", "aside", "footer"}
    VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
                 "param", "source", "track", "wbr"}
    BLOCK_TAGS = {"p", "div", "br", "li", "tr", "td", "th", "h1", "h2", "h3", "h4", "h5", "h6",
                  "section", "article", "header", "main", "pre", "blockquote"}

    def __init__(self, base_url):
        super().__init__(convert_charrefs=True)
        self.base_url = base_url
        self.title = ""
        self.parts = []
        self.controls = []
        self.images = []
        self._in_title = False
        self._skip_stack = []
        self._anchor = None
        self._button = None

    def handle_starttag(self, tag, attrs):
        attrs = {str(key).lower(): (value or "") for key, value in attrs}
        tag = tag.lower()
        if tag == "title":
            self._in_title = True
            return
        if (tag in self.SKIP_TAGS or "hidden" in attrs or attrs.get("aria-hidden") == "true"):
            if tag not in self.VOID_TAGS:
                self._skip_stack.append(tag)
            return
        if self._skip_stack:
            return
        if tag == "base" and attrs.get("href"):
            url = _href_to_url(self.base_url, attrs["href"])
            if url:
                self.base_url = url
        elif tag == "a":
            self._anchor = {"href": attrs.get("href", ""), "text": ""}
        elif tag == "img":
            src = attrs.get("src") or attrs.get("data-src") or attrs.get("data-original") or ""
            url = _href_to_url(self.base_url, src)
            if url:
                self.images.append({
                    "url": url,
                    "alt": " ".join((attrs.get("alt") or attrs.get("title") or "").split())[:160],
                    "width": _bounded_int(attrs.get("width"), 0, 0, 100000),
                    "height": _bounded_int(attrs.get("height"), 0, 0, 100000),
                })
        elif tag == "button" or attrs.get("role") == "button":
            self._button = {"tag": "button", "type": attrs.get("type", ""),
                            "label": attrs.get("aria-label") or attrs.get("title") or "", "url": ""}
        elif tag == "input":
            field_type = (attrs.get("type") or "text").strip().lower()
            if field_type in ("hidden", "image", "file"):
                return
            label = attrs.get("placeholder") or attrs.get("aria-label") or attrs.get("value") or attrs.get("name") or field_type
            self.controls.append({
                "tag": "input", "type": field_type, "name": attrs.get("name", ""),
                "label": " ".join(label.split())[:120], "url": "",
            })
        elif tag in ("textarea", "select"):
            label = attrs.get("placeholder") or attrs.get("aria-label") or attrs.get("name") or tag
            self.controls.append({
                "tag": tag, "type": attrs.get("type", ""), "name": attrs.get("name", ""),
                "label": " ".join(label.split())[:120], "url": "",
            })
        elif tag in self.BLOCK_TAGS:
            self.parts.append(" ")

    def handle_data(self, data):
        if self._in_title:
            self.title = (self.title + " " + data).strip()
            return
        if self._skip_stack:
            return
        text = " ".join(data.split())
        if not text:
            return
        if self._anchor is not None:
            self._anchor["text"] = (self._anchor["text"] + " " + text).strip()
            self.parts.append(text)
        elif self._button is not None:
            self._button["label"] = (self._button["label"] + " " + text).strip()
            self.parts.append(text)
        else:
            self.parts.append(text)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag == "title":
            self._in_title = False
            return
        if self._skip_stack:
            if self._skip_stack[-1] == tag:
                self._skip_stack.pop()
            return
        if tag == "a" and self._anchor is not None:
            label = " ".join(self._anchor["text"].split())
            url = _href_to_url(self.base_url, self._anchor["href"])
            if url:
                self.controls.append({"tag": "a", "type": "", "name": "", "label": label[:300] or url, "url": url})
            self._anchor = None
        elif tag == "button" and self._button is not None:
            self._button["label"] = " ".join(self._button["label"].split())[:300]
            self.controls.append(self._button)
            self._button = None
        elif tag in self.BLOCK_TAGS:
            self.parts.append(" ")


def _href_to_url(base_url, href):
    """Resolves a link and keeps only web links (no DNS lookup here)."""
    raw = str(href or "").strip()
    if not raw or raw.startswith(("#", "javascript:", "mailto:", "tel:", "data:", "blob:")):
        return ""
    try:
        resolved = urljoin(base_url, raw)
        parts = urlsplit(resolved)
    except ValueError:
        return ""
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return ""
    if parts.username or parts.password:
        return ""
    return parts.geturl()


_STATIC_MAX_BYTES = 1024 * 1024
_STATIC_HISTORY_LIMIT = 30
_STATIC_SESSIONS = {}
_STATIC_LOCK = threading.Lock()


def _static_fetch_document(url):
    parts = _require_public_url(url)
    opener = urlrequest.build_opener(_SafeRedirects())
    request = urlrequest.Request(parts.geturl(), headers={
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5",
        "Accept-Language": "en-US,en;q=0.8",
    })
    try:
        with opener.open(request, timeout=20) as response:
            raw = response.read(_STATIC_MAX_BYTES + 1)
            final = response.geturl()
            content_type = response.headers.get_content_type()
            charset = response.headers.get_content_charset()
    except urlerror.HTTPError as error:
        raise WebToolsError(f"page returned {error.code}")
    except (urlerror.URLError, OSError):
        raise WebToolsError("could not reach that page")
    if safe_public_url(final) is None:
        raise WebToolsError("page redirected to a non-public address")
    if len(raw) > _STATIC_MAX_BYTES:
        # Large pages are still useful; parse the first megabyte instead of
        # failing outright (HTMLParser tolerates a truncated document).
        raw = raw[:_STATIC_MAX_BYTES]
    if not charset:
        match = re.search(rb"charset=[\"']?([A-Za-z0-9._-]+)", raw[:4096], re.IGNORECASE)
        charset = match.group(1).decode("ascii", "ignore") if match else "utf-8"
    try:
        text = raw.decode(charset, errors="replace")
    except LookupError:
        text = raw.decode("utf-8", errors="replace")
    if content_type.startswith("text/") or content_type in ("application/xhtml+xml", "application/json"):
        return final, text, content_type
    raise WebToolsError(f"that address is {content_type}, not a web page")


def _static_snapshot(parser, url, content_type):
    text = " ".join(" ".join(parser.parts).split())
    snapshot = {
        "url": url[:1000],
        "title": (" ".join(parser.title.split()) or url)[:300],
        "text": text[:SNAPSHOT_TEXT_LIMIT],
        "textTruncated": len(text) > SNAPSHOT_TEXT_LIMIT,
        "interactive": [],
        "images": [],
        "popups": [],
        "dialogs": [],
        "readyState": "static",
        "engine": "static",
        "javascript": False,
        "contentType": content_type,
    }
    elements = {}
    for index, control in enumerate(parser.controls[:MAX_INTERACTIVE]):
        element_id = f"el_{index}"
        elements[element_id] = control
        label = control.get("label") or control.get("name") or control.get("type") or "control"
        if control["tag"] == "a":
            snapshot["interactive"].append(f'[{element_id}] <a href="{control["url"]}">{label}</a>')
        elif control["tag"] == "input":
            attributes = f'type="{control.get("type") or "text"}"'
            if control.get("name"):
                attributes += f' name="{control["name"]}"'
            snapshot["interactive"].append(f'[{element_id}] <input {attributes} placeholder="{label}">')
        else:
            snapshot["interactive"].append(f"[{element_id}] <{control['tag']}>{label}</{control['tag']}>")
    for index, image in enumerate(parser.images[:MAX_IMAGES]):
        dimensions = f' ({image["width"]}x{image["height"]})' if image["width"] and image["height"] else ""
        snapshot["images"].append(f'[img_{index}] {image["alt"] or "image"} — {image["url"]}{dimensions}')
    return snapshot, elements


def _copy_static_snapshot(snapshot):
    copy = dict(snapshot)
    for key in ("interactive", "images", "popups", "dialogs"):
        copy[key] = list(snapshot.get(key) or [])
    return copy


def _static_open(user_id, url):
    final, raw, content_type = _static_fetch_document(url)
    parser = _StaticPageParser(final)
    try:
        parser.feed(raw)
        parser.close()
    except Exception:
        raise WebToolsError("could not read that page")
    snapshot, elements = _static_snapshot(parser, final, content_type)
    snapshot["requestedUrl"] = str(url)[:1000]
    with _STATIC_LOCK:
        previous = _STATIC_SESSIONS.get(user_id)
        history = list(previous.get("history") or []) if previous else []
        if previous and previous.get("url") and previous["url"] != snapshot["url"]:
            history.append(previous["url"])
            history = history[-_STATIC_HISTORY_LIMIT:]
        _STATIC_SESSIONS[user_id] = {
            "url": snapshot["url"],
            "history": history,
            "elements": elements,
            "snapshot": snapshot,
        }
    return snapshot


def _static_interact(user_id, action, target, value, submit):
    with _STATIC_LOCK:
        session = _STATIC_SESSIONS.get(user_id)
    if not session:
        raise WebToolsError("no page is open; call browser_open first")
    if action == "click":
        element_id = str(target or "").strip()
        element = session["elements"].get(element_id)
        if element is None:
            lowered = element_id.lower()
            for candidate in session["elements"].values():
                if lowered and lowered in str(candidate.get("label") or "").lower():
                    element = candidate
                    break
        if element is None:
            raise WebToolsError(f"could not find an element matching “{element_id[:120]}”")
        if not element.get("url"):
            raise WebToolsError(
                "that control needs JavaScript. Install Playwright + Chromium to click forms and app buttons; "
                "static mode can follow normal links."
            )
        snapshot = _static_open(user_id, element["url"])
        snapshot["action"] = "click"
        return snapshot
    if action == "fill":
        raise WebToolsError(
            "filling form fields needs JavaScript. Install Playwright + Chromium to type in forms; "
            "static mode can follow links and read page text."
        )
    if action == "back":
        with _STATIC_LOCK:
            current = _STATIC_SESSIONS.get(user_id)
            history = list(current.get("history") or []) if current else []
        if not history:
            raise WebToolsError("there is no previous page in this static browser session")
        previous_url = history.pop()
        with _STATIC_LOCK:
            if user_id in _STATIC_SESSIONS:
                _STATIC_SESSIONS[user_id]["history"] = history
        snapshot = _static_open(user_id, previous_url)
        snapshot["action"] = "back"
        return snapshot
    with _STATIC_LOCK:
        current = _STATIC_SESSIONS.get(user_id)
        snapshot = _copy_static_snapshot(current["snapshot"]) if current else None
    if not snapshot:
        raise WebToolsError("no page is open; call browser_open first")
    snapshot["action"] = action
    if action == "scroll":
        snapshot["note"] = "static mode returns the whole page text at once, so scrolling is not needed."
    else:
        snapshot["note"] = "static mode has no JavaScript popups to dismiss."
    return snapshot





class BrowserManager:
    """Owns one persistent Chromium context per user and its Playwright loop."""

    def __init__(self):
        self._loop = None
        self._thread = None
        self._start_lock = threading.Lock()
        self._started = threading.Event()
        self._playwright = None
        self._browser = None
        self._sessions = {}

    # ---- loop plumbing -------------------------------------------------
    def _ensure_loop(self):
        with self._start_lock:
            if self._loop and self._loop.is_running():
                return self._loop
            self._started.clear()
            self._thread = threading.Thread(target=self._loop_worker, name="aland-browser", daemon=True)
            self._thread.start()
            self._started.wait(timeout=5)
            return self._loop

    def _loop_worker(self):
        import asyncio as _asyncio
        loop = _asyncio.new_event_loop()
        _asyncio.set_event_loop(loop)
        self._loop = loop
        self._started.set()
        try:
            loop.create_task(self._idle_loop())
        except RuntimeError:
            pass
        loop.run_forever()
        pending = _asyncio.all_tasks(loop)
        for task in pending:
            task.cancel()
        if pending:
            loop.run_until_complete(_asyncio.gather(*pending, return_exceptions=True))
        loop.close()

    def _run(self, coroutine, timeout=90):
        loop = self._ensure_loop()
        if loop is None:
            raise DependencyMissing("headless browser could not start")
        import asyncio as _asyncio
        future = _asyncio.run_coroutine_threadsafe(coroutine, loop)
        try:
            return future.result(timeout=timeout)
        except TimeoutError:
            future.cancel()
            raise WebToolsError("the browser took too long to respond")

    async def _idle_loop(self):
        import asyncio as _asyncio
        while True:
            await _asyncio.sleep(60)
            await self._close_idle()

    async def _close_idle(self):
        now = time.monotonic()
        for user_id, session in list(self._sessions.items()):
            if now - session.get("last", now) >= BROWSER_IDLE_SECONDS:
                await self._close_session(user_id)

    # ---- browser lifecycle --------------------------------------------
    async def _ensure_browser(self):
        if self._browser is not None:
            return self._browser
        if async_playwright is None:
            raise DependencyMissing(
                "Playwright is not installed. Run: pip install playwright && playwright install chromium"
            )
        self._playwright = await async_playwright().start()
        self._browser = await self._playwright.chromium.launch(
            headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage"],
        )
        return self._browser

    async def _route_guard(self, route, request):
        try:
            parts = urlsplit(request.url)
        except ValueError:
            await route.abort()
            return
        if parts.scheme in ("data", "blob", "about"):
            await route.continue_()
            return
        if safe_public_url(request.url) is None:
            await route.abort()
            return
        await route.continue_()

    async def _handle_dialog(self, dialog, log):
        try:
            log.append({"type": dialog.type, "message": str(dialog.message or "")[:500]})
        except Exception:
            pass
        try:
            await dialog.dismiss()
        except Exception:
            try:
                await dialog.accept()
            except Exception:
                pass

    async def _get_session(self, user_id):
        await self._ensure_browser()
        now = time.monotonic()
        session = self._sessions.get(user_id)
        if session is not None:
            if now - session.get("last", now) >= BROWSER_IDLE_SECONDS:
                await self._close_session(user_id)
                session = None
            else:
                session["last"] = now
                return session
        state_path = _state_path(user_id)
        state_path.parent.mkdir(parents=True, exist_ok=True)
        options = {
            "viewport": {"width": 1280, "height": 900},
            "user_agent": USER_AGENT,
            "locale": "en-US",
        }
        if state_path.is_file() and state_path.stat().st_size > 2:
            try:
                json.loads(state_path.read_text(encoding="utf-8"))
                options["storage_state"] = str(state_path)
            except (OSError, ValueError):
                try:
                    state_path.replace(state_path.with_suffix(".json.corrupt"))
                except OSError:
                    pass
        context = await self._browser.new_context(**options)
        await context.route("**/*", self._route_guard)
        page = await context.new_page()
        dialogs = []
        page.on("dialog", lambda dialog: self._loop.create_task(self._handle_dialog(dialog, dialogs)))
        session = {
            "context": context,
            "page": page,
            "last": time.monotonic(),
            "path": state_path,
            "dialogs": dialogs,
        }
        self._sessions[user_id] = session
        return session

    async def _save_state(self, session):
        try:
            await session["context"].storage_state(path=str(session["path"]))
            try:
                os.chmod(session["path"], 0o600)
            except OSError:
                pass
        except Exception:
            pass

    async def _close_session(self, user_id):
        session = self._sessions.pop(user_id, None)
        if not session:
            return
        try:
            await self._save_state(session)
        except Exception:
            pass
        try:
            await session["context"].close()
        except Exception:
            pass

    async def _close_all(self):
        for user_id in list(self._sessions):
            await self._close_session(user_id)
        if self._browser is not None:
            try:
                await self._browser.close()
            except Exception:
                pass
            self._browser = None
        if self._playwright is not None:
            try:
                await self._playwright.stop()
            except Exception:
                pass
            self._playwright = None

    def has_session(self, user_id):
        return user_id in self._sessions

    def reset(self, user_id):
        """Closes one user's live context; files are removed by the caller."""
        if self._loop and self._loop.is_running() and user_id in self._sessions:
            try:
                self._run(self._close_session(user_id), timeout=15)
            except Exception:
                pass

    def shutdown(self):
        loop = self._loop
        if not loop or not loop.is_running():
            return
        try:
            import asyncio as _asyncio
            _asyncio.run_coroutine_threadsafe(self._close_all(), loop).result(timeout=15)
        except Exception:
            pass
        try:
            loop.call_soon_threadsafe(loop.stop)
        except Exception:
            pass
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=5)


_BROWSER = BrowserManager()
atexit.register(_BROWSER.shutdown)


def shutdown_browser():
    _BROWSER.shutdown()


_SNAPSHOT_JS = r"""
() => {
  const visible = (el) => {
    try {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden'
        && style.display !== 'none' && Number(style.opacity || 1) > 0.01;
    } catch (_) { return false; }
  };
  const textOf = (el) => String(el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '')
    .replace(/\s+/g, ' ').trim().slice(0, 160);
  const fieldLabel = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const type = String(el.getAttribute('type') || '').toLowerCase();
      return String(el.getAttribute('placeholder') || el.getAttribute('aria-label')
        || el.getAttribute('name') || type || tag).replace(/\s+/g, ' ').trim().slice(0, 120);
    }
    return textOf(el);
  };
  const cssPath = (el) => {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id);
    const name = el.getAttribute('name');
    if (name) return el.tagName.toLowerCase() + '[name="' + name.replace(/"/g, '\\"') + '"]';
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 4) {
      let piece = node.tagName.toLowerCase();
      const cls = typeof node.className === 'string' ? node.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
      if (cls.length) piece += '.' + cls.map((c) => (window.CSS && CSS.escape ? CSS.escape(c) : c)).join('.');
      parts.unshift(piece);
      node = node.parentElement;
    }
    return parts.join(' > ');
  };
  const nodes = document.querySelectorAll(
    'a[href],button,input:not([type="hidden"]),textarea,select,[role="button"],[onclick],[contenteditable="true"]'
  );
  const interactive = [];
  let elementCount = 0;
  for (const el of nodes) {
    if (elementCount >= 60) break;
    if (!visible(el)) continue;
    const id = 'el_' + elementCount;
    el.setAttribute('data-aland-el', id);
    const tag = el.tagName.toLowerCase();
    const type = String(el.getAttribute('type') || '').toLowerCase();
    const name = String(el.getAttribute('name') || '');
    const placeholder = String(el.getAttribute('placeholder') || '');
    const href = String(el.getAttribute('href') || '');
    const label = fieldLabel(el);
    let line = '[' + id + '] <' + tag;
    if (type) line += ' type="' + type + '"';
    if (href) line += ' href="' + href.slice(0, 180) + '"';
    if (name) line += ' name="' + name + '"';
    if (placeholder) line += ' placeholder="' + placeholder.slice(0, 90) + '"';
    line += '> ' + label + '</' + tag + '>';
    interactive.push(line);
    elementCount += 1;
  }
  const images = [];
  for (const img of document.querySelectorAll('img')) {
    if (images.length >= 30) break;
    if (!visible(img)) continue;
    const src = String(img.currentSrc || img.src || '');
    if (!src) continue;
    const id = 'img_' + images.length;
    img.setAttribute('data-aland-img', id);
    images.push({
      id: id,
      src: src.slice(0, 500),
      alt: String(img.alt || '').slice(0, 160),
      width: img.naturalWidth || 0,
      height: img.naturalHeight || 0
    });
  }
  const popupSelectors = [
    '[role="dialog"]', '[aria-modal="true"]', '.modal', '.modal-dialog', '.popup', '.overlay',
    '.cookie-banner', '.cookie-consent', '#onetrust-banner-sdk', '[class*="cookie"]', '[id*="cookie"]'
  ];
  const popups = [];
  const seen = new Set();
  for (const sel of popupSelectors) {
    for (const el of document.querySelectorAll(sel)) {
      if (seen.has(el) || !visible(el)) continue;
      seen.add(el);
      const text = textOf(el).slice(0, 240);
      if (!text) continue;
      const buttons = [];
      for (const btn of el.querySelectorAll('button,[role="button"],a')) {
        if (buttons.length >= 8) break;
        if (!visible(btn)) continue;
        const label = textOf(btn);
        if (label) buttons.push(label.slice(0, 80));
      }
      popups.push({ selector: sel, text: text, buttons: buttons });
      if (popups.length >= 6) break;
    }
    if (popups.length >= 6) break;
  }
  const main = document.querySelector('main,article,[role="main"]') || document.body;
  const text = String(main.innerText || '')
    .replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
  return {
    url: location.href,
    title: document.title || '',
    text: text,
    interactive: interactive,
    images: images,
    popups: popups,
    readyState: document.readyState
  };
}
"""


async def _snapshot_async(session):
    page = session["page"]
    try:
        data = await page.evaluate(_SNAPSHOT_JS)
    except Exception as error:
        raise WebToolsError(f"could not read the page: {error}")
    text = str(data.get("text") or "")
    truncated = len(text) > SNAPSHOT_TEXT_LIMIT
    snapshot = {
        "url": str(data.get("url") or page.url)[:1000],
        "title": str(data.get("title") or "")[:300],
        "text": text[:SNAPSHOT_TEXT_LIMIT],
        "textTruncated": truncated,
        "interactive": list(data.get("interactive") or [])[:MAX_INTERACTIVE],
        "images": list(data.get("images") or [])[:MAX_IMAGES],
        "popups": list(data.get("popups") or [])[:6],
        "dialogs": list(session.get("dialogs") or [])[-6:],
        "readyState": str(data.get("readyState") or ""),
        "engine": "playwright",
        "javascript": True,
    }
    return snapshot


async def _open_async(user_id, url, wait_until):
    session = await _BROWSER._get_session(user_id)
    page = session["page"]
    navigation_error = None
    try:
        await page.goto(url, wait_until=wait_until, timeout=BROWSER_ACTION_TIMEOUT_MS)
    except Exception as error:
        navigation_error = str(error)
    try:
        await page.wait_for_timeout(500)
    except Exception:
        pass
    current = ""
    try:
        current = page.url
    except Exception:
        pass
    if navigation_error and (not current or current in ("about:blank", "chrome-error://chromewebdata/")):
        raise WebToolsError(f"could not open that page: {navigation_error}")
    snapshot = await _snapshot_async(session)
    snapshot["requestedUrl"] = url
    if navigation_error:
        snapshot["navigationWarning"] = navigation_error[:300]
    session["last"] = time.monotonic()
    await _BROWSER._save_state(session)
    return snapshot


def browser_open(user_id, url, wait_until="domcontentloaded"):
    parts = _require_public_url(url)
    wait = str(wait_until or "domcontentloaded").strip().lower()
    if wait not in WAIT_UNTIL_VALUES:
        wait = "domcontentloaded"
    failure = None
    if async_playwright is not None:
        try:
            return _BROWSER._run(_open_async(user_id, parts.geturl(), wait), timeout=75)
        except Exception as error:
            failure = error
    # No Playwright/Chromium (common on Android/Termux): read the page with the
    # standard library so browsing still works, minus JavaScript interactions.
    try:
        snapshot = _static_open(user_id, parts.geturl())
    except WebToolsError:
        if failure is not None:
            raise WebToolsError(f"could not open that page: {failure}")
        raise
    if failure is not None:
        reason = str(failure).strip()[:200] or "JavaScript browser unavailable"
        snapshot["engineNote"] = f"Playwright failed ({reason}); returned static HTML instead."
    return snapshot


async def _resolve_target(page, target):
    text = str(target or "").strip()
    if not text:
        raise WebToolsError("target is required for this action")
    if text.startswith("el_"):
        return page.locator(f'[data-aland-el="{text}"]').first
    if text.startswith("css="):
        return page.locator(text[4:]).first
    if text.startswith("text="):
        return page.get_by_text(text[5:], exact=False).first
    if text.startswith("xpath="):
        return page.locator(text).first
    if text.startswith(("#", ".", "[", "//")) or " > " in text:
        return page.locator(text).first
    candidates = (
        page.get_by_role("button", name=text, exact=False),
        page.get_by_role("link", name=text, exact=False),
        page.get_by_text(text, exact=False),
        page.get_by_placeholder(text, exact=False),
        page.locator(f"[name={json.dumps(text)}]"),
        page.locator(f"[data-aland-el={json.dumps(text)}]"),
    )
    for candidate in candidates:
        try:
            if await candidate.count() > 0:
                return candidate.first
        except Exception:
            continue
    raise WebToolsError(f"could not find an element matching “{text[:120]}”")


async def _interact_async(user_id, action, target, value, submit):
    session = await _BROWSER._get_session(user_id)
    page = session["page"]
    if action == "click":
        locator = await _resolve_target(page, target)
        try:
            await locator.scroll_into_view_if_needed(timeout=4000)
        except Exception:
            pass
        await locator.click(timeout=8000)
    elif action == "fill":
        locator = await _resolve_target(page, target)
        try:
            await locator.scroll_into_view_if_needed(timeout=4000)
        except Exception:
            pass
        await locator.fill(str(value or ""), timeout=8000)
        if submit:
            await locator.press("Enter")
    elif action == "dismiss_popup":
        clicked = False
        for label in ("Accept all", "Accept", "Agree", "I agree", "Got it", "Close", "Dismiss", "OK", "No thanks"):
            try:
                locator = page.get_by_role("button", name=re.compile(label, re.IGNORECASE)).first
                if await locator.count() > 0 and await locator.is_visible():
                    await locator.click(timeout=4000)
                    clicked = True
                    break
            except Exception:
                continue
        if not clicked:
            try:
                await page.keyboard.press("Escape")
            except Exception:
                pass
    elif action == "scroll":
        amount = 700
        raw = str(target or value or "down").strip().lower()
        if raw == "up":
            amount = -700
        elif re.fullmatch(r"-?\d+", raw):
            amount = max(-5000, min(5000, int(raw)))
        await page.evaluate("(y) => window.scrollBy(0, y)", amount)
    elif action == "back":
        await page.go_back(wait_until="domcontentloaded", timeout=20000)
    else:
        raise WebToolsError("action must be click, fill, dismiss_popup, scroll, or back")
    try:
        await page.wait_for_timeout(600)
    except Exception:
        pass
    snapshot = await _snapshot_async(session)
    snapshot["action"] = action
    session["last"] = time.monotonic()
    await _BROWSER._save_state(session)
    return snapshot


def browser_interact(user_id, action, target=None, value=None, submit=False):
    action = str(action or "").strip().lower()
    if action not in ("click", "fill", "dismiss_popup", "scroll", "back"):
        raise WebToolsError("action must be click, fill, dismiss_popup, scroll, or back")
    if action in ("click", "fill") and not str(target or "").strip():
        raise WebToolsError("target is required for this action")
    if async_playwright is None:
        return _static_interact(user_id, action, target, value, bool(submit))
    try:
        return _BROWSER._run(
            _interact_async(user_id, action, target, value, bool(submit)), timeout=75
        )
    except Exception as error:
        # A static session (from browser_open's fallback) can still follow
        # links when the JavaScript browser could not start.
        if user_id in _STATIC_SESSIONS and not _BROWSER.has_session(user_id):
            return _static_interact(user_id, action, target, value, bool(submit))
        if isinstance(error, WebToolsError):
            raise
        raise WebToolsError(f"browser interaction failed: {error}")


def reset_user_web_data(user_id):
    """Closes the browser session and removes per-user web files."""
    try:
        _BROWSER.reset(user_id)
    finally:
        with _STATIC_LOCK:
            _STATIC_SESSIONS.pop(user_id, None)
        directory = _user_dir(user_id)
        for name in ("browser_state.json", "browser_state.json.corrupt"):
            try:
                (directory / name).unlink(missing_ok=True)
            except OSError:
                pass
        try:
            shutil.rmtree(directory / "workspace", ignore_errors=True)
        except OSError:
            pass
    return {"ok": True}


class _SafeRedirects(urlrequest.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if safe_public_url(newurl) is None:
            raise urlerror.HTTPError(newurl, 403, "unsafe redirect", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _sniff_mime(raw, declared=None):
    declared = str(declared or "").split(";", 1)[0].strip().lower()
    if declared in IMAGE_MIMES:
        return declared
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    return declared


def _image_dimensions(raw, mime):
    try:
        if mime == "image/png" and len(raw) >= 24:
            return int.from_bytes(raw[16:20], "big"), int.from_bytes(raw[20:24], "big")
        if mime == "image/gif" and len(raw) >= 10:
            return int.from_bytes(raw[6:8], "little"), int.from_bytes(raw[8:10], "little")
        if mime == "image/webp" and len(raw) >= 30:
            chunk = raw[12:16]
            if chunk == b"VP8X":
                return 1 + int.from_bytes(raw[24:27], "little"), 1 + int.from_bytes(raw[27:30], "little")
            if chunk == b"VP8L":
                bits = int.from_bytes(raw[21:25], "little")
                return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
            if chunk == b"VP8 ":
                offset = raw.find(b"\x9d\x01\x2a", 20)
                if offset > 0 and len(raw) >= offset + 7:
                    width = int.from_bytes(raw[offset + 3:offset + 5], "little") & 0x3FFF
                    height = int.from_bytes(raw[offset + 5:offset + 7], "little") & 0x3FFF
                    return width, height
        if mime == "image/jpeg":
            index = 2
            while index < len(raw) - 9:
                if raw[index] != 0xFF:
                    index += 1
                    continue
                marker = raw[index + 1]
                if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
                    index += 2
                    continue
                length = int.from_bytes(raw[index + 2:index + 4], "big")
                if length < 2:
                    break
                if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                    height = int.from_bytes(raw[index + 5:index + 7], "big")
                    width = int.from_bytes(raw[index + 7:index + 9], "big")
                    return width, height
                index += 2 + length
    except (IndexError, ValueError):
        pass
    return 0, 0


def _safe_filename(filename, mime, url):
    candidate = Path(str(filename or "")).name
    if not candidate:
        candidate = Path(urlsplit(url).path).name or "downloaded-image"
    candidate = re.sub(r"[^A-Za-z0-9._-]+", "-", candidate).strip("-._")[:80] or "downloaded-image"
    extension = Path(candidate).suffix.lower()
    if extension not in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        candidate = Path(candidate).stem[:60] + {"image/jpeg": ".jpg", "image/png": ".png",
                                                  "image/webp": ".webp", "image/gif": ".gif"}.get(mime, ".img")
    return candidate


def _download_bytes_urllib(url, referer=None):
    opener = urlrequest.build_opener(_SafeRedirects())
    headers = {"User-Agent": USER_AGENT}
    if referer:
        headers["Referer"] = str(referer)[:800]
    request = urlrequest.Request(url, headers=headers)
    try:
        with opener.open(request, timeout=30) as response:
            mime = _sniff_mime(b"", response.headers.get_content_type())
            declared = response.headers.get("Content-Length")
            try:
                declared_size = int(declared) if declared else 0
            except (TypeError, ValueError):
                declared_size = 0
            if declared_size > MAX_IMAGE_BYTES:
                raise WebToolsError("image is too large")
            raw = response.read(MAX_IMAGE_BYTES + 1)
            final = response.geturl()
    except urlerror.HTTPError as error:
        raise WebToolsError(f"image returned {error.code}")
    except (urlerror.URLError, OSError):
        raise WebToolsError("could not reach that image")
    if len(raw) > MAX_IMAGE_BYTES:
        raise WebToolsError("image is too large")
    if safe_public_url(final) is None:
        raise WebToolsError("image redirected to a non-public address")
    return raw, _sniff_mime(raw, mime)


async def _download_bytes_browser(user_id, url, referer):
    session = await _BROWSER._get_session(user_id)
    headers = {}
    if referer:
        headers["Referer"] = str(referer)[:800]
    else:
        try:
            headers["Referer"] = session["page"].url
        except Exception:
            pass
    response = await session["context"].request.get(url, headers=headers, timeout=40000, max_redirects=0)
    redirects = 0
    while response.status in (301, 302, 303, 307, 308) and redirects < 5:
        location = response.headers.get("location")
        if not location:
            break
        next_url = urljoin(url, location)
        if safe_public_url(next_url) is None:
            raise WebToolsError("image redirected to a non-public address")
        url = next_url
        redirects += 1
        response = await session["context"].request.get(url, headers=headers, timeout=40000, max_redirects=0)
    if response.status in (301, 302, 303, 307, 308):
        raise WebToolsError("too many image redirects")
    if not response.ok:
        raise WebToolsError(f"image returned {response.status}")
    declared = response.headers.get("content-length")
    try:
        declared_size = int(declared) if declared else 0
    except (TypeError, ValueError):
        declared_size = 0
    if declared_size > MAX_IMAGE_BYTES:
        raise WebToolsError("image is too large")
    body = await response.body()
    if len(body) > MAX_IMAGE_BYTES:
        raise WebToolsError("image is too large")
    return body, _sniff_mime(body, response.headers.get("content-type"))


def download_web_image(user_id, image_url, filename=None, referer=None, save_to_album=False):
    parts = _require_public_url(image_url, "image_url")
    url = parts.geturl()
    raw = None
    mime = ""
    used_browser = False
    if async_playwright is not None and _BROWSER.has_session(user_id):
        try:
            raw, mime = _BROWSER._run(_download_bytes_browser(user_id, url, referer), timeout=60)
            used_browser = raw is not None
        except Exception:
            raw = None
    if raw is None:
        raw, mime = _download_bytes_urllib(url, referer)
    if mime not in IMAGE_MIMES:
        raise WebToolsError("url did not return a supported image")
    if not raw:
        raise WebToolsError("the image was empty")
    if len(raw) > MAX_IMAGE_BYTES:
        raise WebToolsError("image is too large")
    width, height = _image_dimensions(raw, mime)
    name = _safe_filename(filename, mime, url)
    destination = _images_dir(user_id) / f"{int(time.time())}-{uuid.uuid4().hex[:8]}-{name}"
    try:
        destination.write_bytes(raw)
        os.chmod(destination, 0o600)
    except OSError as error:
        raise WebToolsError(f"could not save the image: {error}")
    relative = destination.relative_to(_workspace_dir(user_id) / "images")
    result = {
        "ok": True,
        "url": url,
        "title": Path(name).stem.replace("-", " ").replace("_", " ").strip() or "Web image",
        "filename": destination.name,
        "localPath": f"workspace/images/{relative}",
        "mime": mime,
        "bytes": len(raw),
        "width": width,
        "height": height,
        "usedBrowserSession": used_browser,
        "sourcePage": str(referer or "")[:800],
    }
    if save_to_album:
        result["dataUrl"] = f"data:{mime};base64,{base64.b64encode(raw).decode()}"
    _append_search_log(user_id, "image_download", filename or name, 1, {"url": url})
    return result


def dependencies():
    return {
        "ddgs": DDGS is not None,
        "playwright": async_playwright is not None,
        "browser": "playwright" if async_playwright is not None else "static",
    }
