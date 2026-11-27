"""Reddit read/write integration for ALander's phone.

The service deliberately uses only the Python standard library. It supports two
Reddit app modes:

* client id + secret only -> app-only OAuth for public browsing;
* client id + secret + username/password or refresh token -> user OAuth for
  submitting posts, commenting, editing, private messages, and inbox reads.

Anonymous ``www.reddit.com`` JSON is kept as a last-resort fallback because some
hosts are blocked by Reddit. Every network error is turned into a concise
RedditError the app and MCP tools can show to the human.
"""
from __future__ import annotations

import base64
import html
import json
import re
import threading
import time
from urllib import error as urlerror, parse as urlparse, request as urlrequest

TOKEN_URL = "https://www.reddit.com/api/v1/access_token"
OAUTH_BASE = "https://oauth.reddit.com"
PUBLIC_BASE = "https://www.reddit.com"
SORTS = ("hot", "new", "top", "rising", "controversial")
MAX_POSTS = 50
MAX_COMMENTS = 80
SUBREDDIT_RE = re.compile(r"^[A-Za-z0-9_+]{1,50}$")

_token_cache = {}
_token_lock = threading.Lock()


class RedditError(ValueError):
    """A user-facing Reddit failure."""


def _clean_text(value, limit=4000):
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    return text[:limit]


def _user_agent(config):
    username = str((config or {}).get("username") or "").strip()
    suffix = f" by /u/{username}" if username else " (agent app)"
    return f"ALand/1.0 (mobile agent{suffix})"


def _basic_auth(client_id, client_secret):
    token = f"{client_id}:{client_secret}".encode()
    return "Basic " + base64.b64encode(token).decode()


def _config_key(config, user_token):
    return (
        str(config.get("clientId") or ""), str(config.get("clientSecret") or ""),
        str(config.get("refreshToken") or ""), str(config.get("username") or ""),
        str(config.get("password") or ""), bool(user_token),
    )


def has_client(config):
    return bool(str((config or {}).get("clientId") or "").strip()
                and str((config or {}).get("clientSecret") or "").strip())


def has_user_auth(config):
    return bool(str((config or {}).get("refreshToken") or "").strip()
                or (str((config or {}).get("username") or "").strip()
                    and str((config or {}).get("password") or "")))


def _token_request(config, grant_type):
    client_id = str(config.get("clientId") or "").strip()
    client_secret = str(config.get("clientSecret") or "").strip()
    if not client_id or not client_secret:
        raise RedditError("Add a Reddit client ID and secret in Reddit settings.")
    payload = {"grant_type": grant_type}
    if grant_type == "refresh_token":
        payload["refresh_token"] = str(config.get("refreshToken") or "").strip()
    elif grant_type == "password":
        payload["username"] = str(config.get("username") or "").strip()
        payload["password"] = str(config.get("password") or "")
    data = urlparse.urlencode(payload).encode()
    request = urlrequest.Request(
        TOKEN_URL, data=data, method="POST",
        headers={
            "Authorization": _basic_auth(client_id, client_secret),
            "User-Agent": _user_agent(config),
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        },
    )
    try:
        with urlrequest.urlopen(request, timeout=20) as response:
            body = response.read()
    except urlerror.HTTPError as error:
        detail = ""
        try:
            detail = json.loads(error.read() or b"{}").get("error", "")
        except (ValueError, TypeError):
            pass
        suffix = f" ({detail})" if detail else ""
        raise RedditError(f"Reddit rejected the credentials{suffix}.")
    except (urlerror.URLError, OSError):
        raise RedditError("Could not reach Reddit's token endpoint.")
    try:
        data = json.loads(body or b"{}")
    except json.JSONDecodeError:
        raise RedditError("Reddit returned an invalid token response.")
    token = str(data.get("access_token") or "")
    if not token:
        raise RedditError(data.get("error") or "Reddit did not return an access token.")
    expires = max(60, int(data.get("expires_in") or 3600))
    return {
        "token": token,
        "expiresAt": time.time() + expires - 45,
        "refreshToken": str(data.get("refresh_token") or ""),
    }


def access_token(config, user_token=False, force=False):
    if not has_client(config):
        return None
    if user_token and not has_user_auth(config):
        raise RedditError("Connect a Reddit username/password or refresh token before posting or reading messages.")
    key = _config_key(config, user_token)
    now = time.time()
    with _token_lock:
        cached = _token_cache.get(key)
        if cached and not force and cached["expiresAt"] > now:
            return cached["token"]
    if user_token and str(config.get("refreshToken") or "").strip():
        grant = "refresh_token"
    elif user_token:
        grant = "password"
    else:
        grant = "client_credentials"
    result = _token_request(config, grant)
    with _token_lock:
        _token_cache[key] = result
    return result["token"]


def clear_token_cache():
    with _token_lock:
        _token_cache.clear()


def _listing(data):
    if not isinstance(data, dict):
        return [], None, None
    body = data.get("data") if isinstance(data.get("data"), dict) else {}
    children = body.get("children") if isinstance(body.get("children"), list) else []
    return children, body.get("after"), body.get("before")


def _preview_url(post):
    thumbnail = str(post.get("thumbnail") or "")
    if thumbnail.startswith(("http://", "https://")):
        return html.unescape(thumbnail)
    preview = post.get("preview") if isinstance(post.get("preview"), dict) else {}
    images = preview.get("images") if isinstance(preview.get("images"), list) else []
    if images and isinstance(images[0], dict):
        source = images[0].get("source") if isinstance(images[0].get("source"), dict) else {}
        return html.unescape(str(source.get("url") or ""))
    return ""


def normalize_post(post):
    if not isinstance(post, dict):
        return None
    permalink = str(post.get("permalink") or "")
    url = str(post.get("url") or "")
    if permalink.startswith("/"):
        permalink = PUBLIC_BASE + permalink
    return {
        "id": str(post.get("id") or ""),
        "name": str(post.get("name") or ""),
        "subreddit": str(post.get("subreddit") or ""),
        "author": str(post.get("author") or ""),
        "title": _clean_text(post.get("title"), 300),
        "selftext": _clean_text(post.get("selftext"), 8000),
        "url": url,
        "permalink": permalink,
        "score": int(post.get("score") or 0),
        "comments": int(post.get("num_comments") or 0),
        "created": float(post.get("created_utc") or 0),
        "thumbnail": _preview_url(post),
        "isSelf": bool(post.get("is_self")),
        "over18": bool(post.get("over_18")),
        "flair": str(post.get("link_flair_text") or ""),
        "domain": str(post.get("domain") or ""),
        "stickied": bool(post.get("stickied")),
        "edited": post.get("edited") or False,
    }


def normalize_comment(comment, depth=0):
    if not isinstance(comment, dict):
        return None
    permalink = str(comment.get("permalink") or "")
    if permalink.startswith("/"):
        permalink = PUBLIC_BASE + permalink
    return {
        "id": str(comment.get("id") or ""),
        "name": str(comment.get("name") or ""),
        "author": str(comment.get("author") or ""),
        "body": _clean_text(comment.get("body"), 6000),
        "score": int(comment.get("score") or 0),
        "created": float(comment.get("created_utc") or 0),
        "depth": min(5, int(depth)),
        "permalink": permalink,
        "parentId": str(comment.get("parent_id") or ""),
        "edited": comment.get("edited") or False,
    }


def _flatten_comments(children, depth=0, output=None):
    output = output if output is not None else []
    if not isinstance(children, list):
        return output
    for child in children:
        if len(output) >= MAX_COMMENTS:
            break
        if not isinstance(child, dict) or child.get("kind") != "t1":
            continue
        data = child.get("data") if isinstance(child.get("data"), dict) else {}
        item = normalize_comment(data, depth)
        if item:
            output.append(item)
        replies = data.get("replies")
        if isinstance(replies, dict):
            reply_body = replies.get("data") if isinstance(replies.get("data"), dict) else {}
            _flatten_comments(reply_body.get("children"), depth + 1, output)
    return output


def browse(config, subreddit="popular", sort="hot", query="", limit=25, after=""):
    sort = sort if sort in SORTS else "hot"
    limit = max(1, min(MAX_POSTS, int(limit or 25)))
    query = _clean_text(query, 200)
    if query:
        data = _api_json(config, "search", {
            "q": query, "sort": sort, "limit": limit, "after": after, "type": "link",
        })
    else:
        sub = str(subreddit or "popular").strip()
        if sub.lower() in ("home", "frontpage", "front"):
            sub = "popular"
        if not SUBREDDIT_RE.match(sub):
            raise RedditError("subreddit must contain only letters, numbers, underscores, or +")
        params = {"limit": limit, "after": after}
        if sort == "top":
            params["t"] = "day"
        data = _api_json(config, f"r/{sub}/{sort}", params)
    children, next_after, _before = _listing(data)
    posts = []
    for child in children:
        if not isinstance(child, dict) or child.get("kind") != "t3":
            continue
        item = normalize_post(child.get("data"))
        if item:
            posts.append(item)
    return {
        "posts": posts[:limit],
        "after": next_after,
        "subreddit": subreddit if not query else "",
        "sort": sort,
        "query": query,
        "authenticated": bool(has_client(config)),
    }


def read_post(config, post_id, subreddit="", comment_limit=40):
    post_id = str(post_id or "").strip()
    if not re.match(r"^[A-Za-z0-9]{1,20}$", post_id):
        raise RedditError("post_id is invalid")
    sub = str(subreddit or "").strip()
    if sub and not SUBREDDIT_RE.match(sub):
        raise RedditError("subreddit is invalid")
    path = f"r/{sub}/comments/{post_id}" if sub else f"comments/{post_id}"
    data = _api_json(config, path, {
        "limit": max(1, min(MAX_COMMENTS, int(comment_limit or 40))),
        "depth": 4, "sort": "top",
    })
    if not isinstance(data, list) or len(data) < 2:
        raise RedditError("Reddit returned no post for that id")
    post_children, _after, _before = _listing(data[0])
    post = None
    for child in post_children:
        if isinstance(child, dict) and child.get("kind") == "t3":
            post = normalize_post(child.get("data"))
            break
    if not post:
        raise RedditError("Reddit returned no post for that id")
    comment_children, _a, _b = _listing(data[1])
    comments = _flatten_comments(comment_children)
    return {"post": post, "comments": comments}


def _api_errors(data):
    payload = data.get("json") if isinstance(data, dict) and isinstance(data.get("json"), dict) else data
    errors = payload.get("errors") if isinstance(payload, dict) else None
    if not isinstance(errors, list):
        return []
    return [str(error[1]) for error in errors if isinstance(error, (list, tuple)) and len(error) > 1]


def submit_post(config, subreddit, title, kind="self", text="", url="", nsfw=False):
    if not has_user_auth(config):
        raise RedditError("Connect your Reddit account before creating a post.")
    sub = str(subreddit or "").strip().lstrip("r/")
    if not SUBREDDIT_RE.match(sub):
        raise RedditError("subreddit is invalid")
    title = _clean_text(title, 300)
    if not title:
        raise RedditError("title is required")
    kind = "link" if str(kind).lower() == "link" else "self"
    body = {
        "sr": sub, "title": title, "kind": kind, "nsfw": "true" if nsfw else "false",
        "resubmit": "true", "sendreplies": "true",
    }
    if kind == "link":
        link = _clean_text(url, 2000)
        if not link.startswith(("http://", "https://")):
            raise RedditError("a link post needs an http(s) URL")
        body["url"] = link
    else:
        body["text"] = _clean_text(text, 40000)
    data = _api_json(config, "api/submit", method="POST", data=body, user_token=True)
    errors = _api_errors(data)
    if errors:
        raise RedditError("; ".join(errors))
    payload = data.get("json") if isinstance(data.get("json"), dict) else {}
    result = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    return {
        "id": str(result.get("id") or ""),
        "url": str(result.get("url") or ""),
        "name": f"t3_{result.get('id')}" if result.get("id") else "",
    }


def submit_comment(config, parent_id, text):
    if not has_user_auth(config):
        raise RedditError("Connect your Reddit account before commenting.")
    parent = str(parent_id or "").strip()
    if not re.match(r"^t[13]_[A-Za-z0-9]{1,20}$", parent):
        raise RedditError("parent_id must look like t3_abc123 or t1_abc123")
    body = _clean_text(text, 10000)
    if not body:
        raise RedditError("comment text is required")
    data = _api_json(config, "api/comment", method="POST", data={"parent": parent, "text": body}, user_token=True)
    errors = _api_errors(data)
    if errors:
        raise RedditError("; ".join(errors))
    payload = data.get("json") if isinstance(data.get("json"), dict) else {}
    result = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    things = result.get("things") if isinstance(result.get("things"), list) else []
    thing = things[0].get("data") if things and isinstance(things[0], dict) else {}
    return {"id": str(thing.get("id") or ""), "name": str(thing.get("name") or ""), "parentId": parent}


def edit_thing(config, thing_id, text):
    if not has_user_auth(config):
        raise RedditError("Connect your Reddit account before editing.")
    thing = str(thing_id or "").strip()
    if not re.match(r"^t[13]_[A-Za-z0-9]{1,20}$", thing):
        raise RedditError("thing_id must look like t3_abc123 or t1_abc123")
    body = _clean_text(text, 40000)
    if not body:
        raise RedditError("new text is required")
    data = _api_json(config, "api/editusertext", method="POST", data={"thing_id": thing, "text": body}, user_token=True)
    errors = _api_errors(data)
    if errors:
        raise RedditError("; ".join(errors))
    return {"id": thing, "edited": True}


def _normalize_message(message):
    if not isinstance(message, dict):
        return None
    return {
        "id": str(message.get("id") or ""),
        "name": str(message.get("name") or ""),
        "author": str(message.get("author") or ""),
        "dest": str(message.get("dest") or ""),
        "subject": _clean_text(message.get("subject"), 300),
        "body": _clean_text(message.get("body"), 12000),
        "created": float(message.get("created_utc") or 0),
        "unread": bool(message.get("new")),
        "parentId": str(message.get("parent_id") or ""),
        "context": str(message.get("context") or ""),
    }


def inbox(config, limit=25, unread_only=False):
    if not has_user_auth(config):
        raise RedditError("Connect your Reddit account to read Reddit messages.")
    data = _api_json(config, "message/inbox", {
        "limit": max(1, min(50, int(limit or 25))),
        "mark": "false",
    }, user_token=True)
    children, after, _before = _listing(data)
    messages = []
    for child in children:
        if not isinstance(child, dict) or child.get("kind") != "t4":
            continue
        item = _normalize_message(child.get("data"))
        if item and (not unread_only or item["unread"]):
            messages.append(item)
    return {"messages": messages, "after": after}


def send_message(config, to, subject, text):
    if not has_user_auth(config):
        raise RedditError("Connect your Reddit account before sending a message.")
    recipient = str(to or "").strip().lstrip("u/")
    if not re.match(r"^[A-Za-z0-9_-]{1,40}$", recipient):
        raise RedditError("recipient username is invalid")
    subject = _clean_text(subject, 300) or "A note from ALand"
    body = _clean_text(text, 10000)
    if not body:
        raise RedditError("message text is required")
    data = _api_json(config, "api/compose", method="POST", data={
        "to": recipient, "subject": subject, "text": body,
    }, user_token=True)
    errors = _api_errors(data)
    if errors:
        raise RedditError("; ".join(errors))
    return {"ok": True, "to": recipient, "subject": subject}


def mark_read(config, message_id):
    if not has_user_auth(config):
        raise RedditError("Connect your Reddit account to manage messages.")
    name = str(message_id or "").strip()
    if not re.match(r"^t4_[A-Za-z0-9]{1,20}$", name):
        if re.match(r"^[A-Za-z0-9]{1,20}$", name):
            name = f"t4_{name}"
        else:
            raise RedditError("message_id is invalid")
    _api_json(config, "api/read_message", method="POST", data={"id": name}, user_token=True)
    return {"ok": True, "id": name}


def test_connection(config, user_token=False):
    data = _api_json(config, "api/v1/me", user_token=user_token)
    return {
        "ok": True,
        "username": str(data.get("name") or ""),
        "id": str(data.get("id") or ""),
        "linkKarma": int(data.get("link_karma") or 0),
        "commentKarma": int(data.get("comment_karma") or 0),
        "created": float(data.get("created_utc") or 0),
    }


def _api_json(config, path, params=None, method="GET", data=None, user_token=False):
    params = {key: value for key, value in (params or {}).items() if value not in (None, "")}
    token = access_token(config, user_token=user_token)
    if token:
        url = f"{OAUTH_BASE}/{path.lstrip('/')}"
        headers = {
            "Authorization": f"Bearer {token}",
            "User-Agent": _user_agent(config),
            "Accept": "application/json",
        }
    else:
        url = f"{PUBLIC_BASE}/{path.lstrip('/')}"
        if not url.endswith(".json"):
            url += ".json"
        headers = {"User-Agent": _user_agent(config), "Accept": "application/json"}
        params["raw_json"] = 1
    if params:
        url += ("&" if "?" in url else "?") + urlparse.urlencode(params)
    payload = None
    if data is not None:
        body = dict(data)
        body.setdefault("api_type", "json")
        payload = urlparse.urlencode(body).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    request = urlrequest.Request(url, data=payload, method=method, headers=headers)
    try:
        with urlrequest.urlopen(request, timeout=25) as response:
            raw = response.read()
    except urlerror.HTTPError as error:
        message = ""
        try:
            body = json.loads(error.read() or b"{}")
            message = body.get("message") or body.get("error") or ""
        except (ValueError, TypeError):
            pass
        if error.code == 401:
            message = message or "Reddit authorization expired. Reconnect Reddit in settings."
        elif error.code == 403 and not has_client(config):
            message = message or "Reddit blocks anonymous access from this server. Open Reddit settings and add a client ID and secret."
        elif error.code == 403:
            message = message or "Reddit blocked this request. Check the app credentials and scopes."
        elif error.code == 429:
            message = message or "Reddit is rate-limiting ALand. Try again in a minute."
        else:
            message = message or f"Reddit returned HTTP {error.code}."
        raise RedditError(message)
    except (urlerror.URLError, OSError):
        raise RedditError("Could not reach Reddit.")
    try:
        return json.loads(raw or b"{}")
    except json.JSONDecodeError:
        raise RedditError("Reddit returned an unreadable response.")
