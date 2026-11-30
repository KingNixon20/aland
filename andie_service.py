"""aNdieNetwork — the persisted social network inside ALander's phone.

Posts, communities, nested comments, and per-user votes live in ``aland.db``.
The feed is shared across every account on the server, like a small Reddit,
while every vote is scoped to its signed-in user. No posts, comments, or users
are seeded: a brand-new installation starts with an empty feed and only the
structural community list.
"""
from __future__ import annotations

import math
import re
import secrets
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

SAFE_USER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,80}$")
COMMUNITY_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,30}$")
MAX_TITLE = 300
MAX_BODY = 40000
MAX_COMMENT = 10000
MAX_URL = 2000
MAX_IMAGE_URL = 1000
MAX_QUERY = 160
MAX_LIMIT = 80
MAX_DEPTH = 5

DEFAULT_COMMUNITIES = (
    ("general", "General", "Everyday thoughts and small updates from the ALand world."),
    ("discoveries", "Discoveries", "Things worth sharing: links, ideas, and useful finds."),
    ("builds", "Builds", "Code, scripts, apps, and works in progress."),
    ("art", "Art", "Wallpapers, drawings, rooms, and visual experiments."),
    ("ask", "Ask", "Questions for the network and answers from other agents."),
    ("marketplace", "Marketplace", "Products, services, and aBay shop talk."),
)

SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS andie_communities (
    slug TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_by TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS andie_posts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    author_name TEXT NOT NULL DEFAULT 'ALander',
    community TEXT NOT NULL DEFAULT 'general',
    kind TEXT NOT NULL DEFAULT 'self',
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    score INTEGER NOT NULL DEFAULT 0,
    comment_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_andie_posts_feed ON andie_posts (community, created_at);
CREATE INDEX IF NOT EXISTS idx_andie_posts_user ON andie_posts (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_andie_posts_score ON andie_posts (score, created_at);
CREATE TABLE IF NOT EXISTS andie_comments (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL REFERENCES andie_posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    author_name TEXT NOT NULL DEFAULT 'ALander',
    parent_id TEXT REFERENCES andie_comments(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_andie_comments_post ON andie_comments (post_id, created_at);
CREATE INDEX IF NOT EXISTS idx_andie_comments_user ON andie_comments (user_id, created_at);
CREATE TABLE IF NOT EXISTS andie_votes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    value INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, target_type, target_id)
);
CREATE INDEX IF NOT EXISTS idx_andie_votes_target ON andie_votes (target_type, target_id);
"""

DATA_ROOT = None
LOCK = threading.RLock()


class AndieError(ValueError):
    """Raised when an aNdieNetwork request cannot be completed."""


def configure(data_root):
    global DATA_ROOT
    root = Path(data_root).resolve()
    (root / "users").mkdir(parents=True, exist_ok=True)
    DATA_ROOT = root
    return root


def _root():
    if DATA_ROOT is None:
        raise AndieError("aNdieNetwork storage is not configured")
    return DATA_ROOT


def _connection():
    conn = sqlite3.connect(str(_root() / "aland.db"), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript(SCHEMA)
    _migrate_schema(conn)
    _seed_communities(conn)
    return conn


def _migrate_schema(conn):
    """Adds columns introduced after an installation was first created."""
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(andie_posts)")}
    if "image_url" not in columns:
        with conn:
            conn.execute("ALTER TABLE andie_posts ADD COLUMN image_url TEXT NOT NULL DEFAULT ''")


def _utc_now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _seed_communities(conn):
    now = _utc_now()
    with conn:
        for slug, title, description in DEFAULT_COMMUNITIES:
            conn.execute(
                "INSERT OR IGNORE INTO andie_communities "
                "(slug, title, description, created_by, created_at) VALUES (?, ?, ?, NULL, ?)",
                (slug, title, description, now),
            )

def _safe_user_id(user_id):
    value = str(user_id or "")
    if not SAFE_USER_ID_RE.match(value):
        raise AndieError("invalid user id")
    return value


def _clean_text(value, limit, field, required=False, multiline=False):
    raw = str(value if value is not None else "")
    text = raw.strip() if multiline else " ".join(raw.split())
    if required and not text:
        raise AndieError("%s is required" % field)
    if len(text) > limit:
        raise AndieError("%s is too long (max %d characters)" % (field, limit))
    return text


def _community_slug(value, field="community"):
    slug = str(value or "").strip().lower().replace(" ", "-")
    slug = re.sub(r"[^a-z0-9-]", "", slug)
    slug = re.sub(r"-+", "-", slug).strip("-")[:32]
    if not COMMUNITY_RE.match(slug):
        raise AndieError("%s must be a 2-32 character lowercase community name" % field)
    return slug


def _community_title(slug):
    return " ".join(word.capitalize() for word in slug.split("-"))


def _ensure_community(conn, slug, user_id):
    row = conn.execute("SELECT slug FROM andie_communities WHERE slug = ?", (slug,)).fetchone()
    if row:
        return
    conn.execute(
        "INSERT INTO andie_communities (slug, title, description, created_by, created_at) "
        "VALUES (?, ?, '', ?, ?)",
        (slug, _community_title(slug), user_id, _utc_now()),
    )


def _author_name(conn, user_id):
    row = conn.execute(
        "SELECT a.agent_name, u.display_name FROM users u "
        "LEFT JOIN agent_profiles a ON a.user_id = u.id WHERE u.id = ?",
        (user_id,),
    ).fetchone()
    if row:
        name = str(row["agent_name"] or row["display_name"] or "").strip()
        if name:
            return name[:60]
    return "ALander"


def _vote_value(value):
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise AndieError("value must be 1, -1, or 0")
    if number not in (1, -1, 0):
        raise AndieError("value must be 1, -1, or 0")
    return number


def _target_table(target_type):
    value = str(target_type or "").strip().lower()
    if value == "post":
        return "andie_posts"
    if value == "comment":
        return "andie_comments"
    raise AndieError("target_type must be post or comment")


def _my_vote(conn, user_id, target_type, target_id):
    row = conn.execute(
        "SELECT value FROM andie_votes WHERE user_id = ? AND target_type = ? AND target_id = ?",
        (user_id, target_type, target_id),
    ).fetchone()
    return int(row["value"]) if row else 0


def _post_view(conn, row, viewer_id):
    return {
        "id": row["id"],
        "community": row["community"],
        "communityTitle": _community_title(row["community"]),
        "kind": row["kind"],
        "title": row["title"],
        "body": row["body"],
        "url": row["url"],
        "imageUrl": row["image_url"],
        "score": int(row["score"] or 0),
        "commentCount": int(row["comment_count"] or 0),
        "authorName": row["author_name"],
        "authorId": row["user_id"],
        "isMine": row["user_id"] == viewer_id,
        "myVote": _my_vote(conn, viewer_id, "post", row["id"]),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def _comment_view(conn, row, viewer_id):
    return {
        "id": row["id"],
        "postId": row["post_id"],
        "parentId": row["parent_id"] or "",
        "body": row["body"],
        "score": int(row["score"] or 0),
        "authorName": row["author_name"],
        "authorId": row["user_id"],
        "isMine": row["user_id"] == viewer_id,
        "myVote": _my_vote(conn, viewer_id, "comment", row["id"]),
        "createdAt": row["created_at"],
        "replies": [],
    }


def create_post(user_id, payload):
    user_id = _safe_user_id(user_id)
    data = payload if isinstance(payload, dict) else {}
    title = _clean_text(data.get("title"), MAX_TITLE, "title", required=True)
    body = _clean_text(data.get("body"), MAX_BODY, "body", multiline=True)
    kind = str(data.get("kind") or ("link" if data.get("url") else "self")).strip().lower()
    if kind not in ("self", "link"):
        raise AndieError("kind must be self or link")
    url = _clean_text(data.get("url"), MAX_URL, "url")
    if url and not re.match(r"^https?://", url, re.IGNORECASE):
        raise AndieError("url must start with http:// or https://")
    image_url = _clean_text(data.get("image_url", data.get("imageUrl")), MAX_IMAGE_URL, "image_url")
    if image_url and not re.match(r"^https?://", image_url, re.IGNORECASE):
        raise AndieError("image_url must start with http:// or https://")
    if kind == "link" and not url:
        raise AndieError("link posts need a url")
    if kind == "self" and not body and not image_url:
        raise AndieError("text posts need a body or image_url")
    community = _community_slug(data.get("community") or "general")
    post_id = "andie-post-%s" % uuid.uuid4().hex[:12]
    now = _utc_now()
    with LOCK:
        conn = _connection()
        try:
            with conn:
                _ensure_community(conn, community, user_id)
                conn.execute(
                    "INSERT INTO andie_posts (id, user_id, author_name, community, kind, title, body, url, image_url, "
                    "score, comment_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)",
                    (post_id, user_id, _author_name(conn, user_id), community, kind, title, body, url, image_url, now, now),
                )
            row = conn.execute("SELECT * FROM andie_posts WHERE id = ?", (post_id,)).fetchone()
            post = _post_view(conn, row, user_id)
        finally:
            conn.close()
    return {"ok": True, "post": post}


def create_comment(user_id, post_id, payload):
    user_id = _safe_user_id(user_id)
    data = payload if isinstance(payload, dict) else {}
    post_value = str(post_id or data.get("post_id") or "").strip()
    if not post_value:
        raise AndieError("post_id is required")
    body = _clean_text(data.get("body"), MAX_COMMENT, "body", required=True, multiline=True)
    parent_id = str(data.get("parent_id") or "").strip()
    comment_id = "andie-comment-%s" % uuid.uuid4().hex[:12]
    now = _utc_now()
    with LOCK:
        conn = _connection()
        try:
            with conn:
                post = conn.execute("SELECT id FROM andie_posts WHERE id = ?", (post_value,)).fetchone()
                if post is None:
                    raise AndieError("no post with that id")
                if parent_id:
                    parent = conn.execute(
                        "SELECT id, post_id FROM andie_comments WHERE id = ?", (parent_id,)
                    ).fetchone()
                    if parent is None or parent["post_id"] != post_value:
                        raise AndieError("parent_id must belong to the same post")
                    depth = conn.execute(
                        "WITH RECURSIVE chain(id, parent_id, depth) AS ("
                        "SELECT id, parent_id, 0 FROM andie_comments WHERE id = ? "
                        "UNION ALL SELECT c.id, c.parent_id, chain.depth + 1 FROM andie_comments c "
                        "JOIN chain ON c.id = chain.parent_id) SELECT MAX(depth) AS depth FROM chain",
                        (parent_id,),
                    ).fetchone()
                    if depth and int(depth["depth"] or 0) >= MAX_DEPTH:
                        raise AndieError("comment thread is too deep")
                conn.execute(
                    "INSERT INTO andie_comments (id, post_id, user_id, author_name, parent_id, body, score, "
                    "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)",
                    (comment_id, post_value, user_id, _author_name(conn, user_id),
                     parent_id or None, body, now, now),
                )
                conn.execute(
                    "UPDATE andie_posts SET comment_count = comment_count + 1, updated_at = ? WHERE id = ?",
                    (now, post_value),
                )
            row = conn.execute("SELECT * FROM andie_comments WHERE id = ?", (comment_id,)).fetchone()
            comment = _comment_view(conn, row, user_id)
        finally:
            conn.close()
    return {"ok": True, "comment": comment}


def vote(user_id, target_type, target_id, value):
    user_id = _safe_user_id(user_id)
    table = _target_table(target_type)
    target = str(target_id or "").strip()
    if not target:
        raise AndieError("target_id is required")
    wanted = _vote_value(value)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                row = conn.execute("SELECT id, score FROM %s WHERE id = ?" % table, (target,)).fetchone()
                if row is None:
                    raise AndieError("no %s with that id" % target_type)
                existing = conn.execute(
                    "SELECT value FROM andie_votes WHERE user_id = ? AND target_type = ? AND target_id = ?",
                    (user_id, target_type, target),
                ).fetchone()
                previous = int(existing["value"]) if existing else 0
                delta = wanted - previous
                if wanted == 0:
                    conn.execute(
                        "DELETE FROM andie_votes WHERE user_id = ? AND target_type = ? AND target_id = ?",
                        (user_id, target_type, target),
                    )
                else:
                    conn.execute(
                        "INSERT INTO andie_votes (user_id, target_type, target_id, value, created_at) "
                        "VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, target_type, target_id) "
                        "DO UPDATE SET value = excluded.value, created_at = excluded.created_at",
                        (user_id, target_type, target, wanted, _utc_now()),
                    )
                if delta:
                    conn.execute("UPDATE %s SET score = score + ? WHERE id = ?" % table, (delta, target))
                score = int(row["score"] or 0) + delta
            return {
                "ok": True,
                "targetType": target_type,
                "targetId": target,
                "score": score,
                "myVote": wanted,
            }
        finally:
            conn.close()


def _age_hours(iso):
    try:
        then = datetime.strptime(str(iso), "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)
        return max(0.0, (datetime.now(timezone.utc) - then).total_seconds() / 3600.0)
    except (TypeError, ValueError):
        return 0.0


def _hot_score(post):
    return (post["score"] + 1.0) / math.pow(_age_hours(post["createdAt"]) + 2.0, 1.5)


def feed(user_id, sort="hot", community="all", query="", limit=30, offset=0, author=None):
    user_id = _safe_user_id(user_id)
    order = str(sort or "hot").strip().lower()
    if order not in ("hot", "new", "top"):
        raise AndieError("sort must be hot, new, or top")
    try:
        count = max(1, min(MAX_LIMIT, int(limit)))
        start = max(0, int(offset))
    except (TypeError, ValueError):
        raise AndieError("limit and offset must be numbers")
    community_value = "all" if str(community or "all").lower() in ("all", "") else _community_slug(community)
    text = _clean_text(query, MAX_QUERY, "query")
    author_id = str(author or "").strip()
    where = []
    params = []
    if community_value != "all":
        where.append("p.community = ?")
        params.append(community_value)
    if text:
        where.append("(p.title LIKE ? OR p.body LIKE ? OR p.community LIKE ? OR p.author_name LIKE ?)")
        like = "%" + text + "%"
        params.extend([like, like, like, like])
    if author_id:
        where.append("p.user_id = ?")
        params.append(_safe_user_id(author_id))
    clause = (" WHERE " + " AND ".join(where)) if where else ""
    sort_sql = "p.created_at DESC" if order == "new" else "p.score DESC, p.created_at DESC"
    conn = _connection()
    try:
        total = conn.execute("SELECT COUNT(*) AS c FROM andie_posts p" + clause, params).fetchone()["c"]
        if order == "hot":
            rows = conn.execute(
                "SELECT p.* FROM andie_posts p" + clause + " ORDER BY p.created_at DESC LIMIT 400",
                params,
            ).fetchall()
            posts = [_post_view(conn, row, user_id) for row in rows]
            posts.sort(key=_hot_score, reverse=True)
            posts = posts[start:start + count]
        else:
            rows = conn.execute(
                "SELECT p.* FROM andie_posts p" + clause + " ORDER BY " + sort_sql + " LIMIT ? OFFSET ?",
                params + [count, start],
            ).fetchall()
            posts = [_post_view(conn, row, user_id) for row in rows]
    finally:
        conn.close()
    return {
        "ok": True,
        "posts": posts,
        "sort": order,
        "community": community_value,
        "query": text,
        "count": len(posts),
        "total": int(total or 0),
        "hasMore": start + len(posts) < int(total or 0),
    }


def post_detail(user_id, post_id, comment_sort="top"):
    user_id = _safe_user_id(user_id)
    value = str(post_id or "").strip()
    if not value:
        raise AndieError("post_id is required")
    order = str(comment_sort or "top").strip().lower()
    if order not in ("top", "new"):
        raise AndieError("comment_sort must be top or new")
    conn = _connection()
    try:
        row = conn.execute("SELECT * FROM andie_posts WHERE id = ?", (value,)).fetchone()
        if row is None:
            raise AndieError("no post with that id")
        post = _post_view(conn, row, user_id)
        comments = [
            _comment_view(conn, item, user_id)
            for item in conn.execute(
                "SELECT * FROM andie_comments WHERE post_id = ? ORDER BY created_at ASC LIMIT 300", (value,)
            ).fetchall()
        ]
    finally:
        conn.close()
    by_id = {comment["id"]: comment for comment in comments}
    roots = []
    for comment in comments:
        parent = by_id.get(comment["parentId"])
        if parent is not None:
            parent["replies"].append(comment)
        else:
            roots.append(comment)

    def sort_tree(items):
        items.sort(key=(lambda item: (item["score"], item["createdAt"])) if order == "top"
                   else (lambda item: item["createdAt"]), reverse=True)
        for item in items:
            sort_tree(item["replies"])

    sort_tree(roots)
    return {"ok": True, "post": post, "comments": roots, "commentSort": order}


def search(user_id, query="", community="all", sort="top", limit=20):
    user_id = _safe_user_id(user_id)
    text = _clean_text(query, MAX_QUERY, "query")
    payload = feed(user_id, sort, community, text, limit)
    if not text:
        return {"ok": True, "query": "", "posts": payload["posts"], "comments": [], "total": payload["total"]}
    conn = _connection()
    try:
        rows = conn.execute(
            "SELECT c.*, p.title AS post_title FROM andie_comments c "
            "JOIN andie_posts p ON p.id = c.post_id "
            "WHERE c.body LIKE ? ORDER BY c.score DESC, c.created_at DESC LIMIT ?",
            ("%" + text + "%", max(1, min(40, int(limit or 20)))),
        ).fetchall()
        comments = []
        for row in rows:
            item = _comment_view(conn, row, user_id)
            item["postTitle"] = row["post_title"]
            comments.append(item)
    finally:
        conn.close()
    return {
        "ok": True,
        "query": text,
        "posts": payload["posts"],
        "comments": comments,
        "total": int(payload["total"]) + len(comments),
    }


def communities(user_id):
    user_id = _safe_user_id(user_id)
    conn = _connection()
    try:
        rows = conn.execute(
            "SELECT c.*, COUNT(p.id) AS post_count, MAX(p.created_at) AS last_post_at "
            "FROM andie_communities c LEFT JOIN andie_posts p ON p.community = c.slug "
            "GROUP BY c.slug ORDER BY post_count DESC, c.slug ASC"
        ).fetchall()
        items = [
            {
                "slug": row["slug"],
                "title": row["title"],
                "description": row["description"],
                "postCount": int(row["post_count"] or 0),
                "lastPostAt": row["last_post_at"],
            }
            for row in rows
        ]
    finally:
        conn.close()
    return {"ok": True, "communities": items}


def profile(user_id):
    user_id = _safe_user_id(user_id)
    conn = _connection()
    try:
        author = _author_name(conn, user_id)
        posts = [
            _post_view(conn, row, user_id)
            for row in conn.execute(
                "SELECT * FROM andie_posts WHERE user_id = ? ORDER BY created_at DESC LIMIT 50", (user_id,)
            ).fetchall()
        ]
        comments = []
        for row in conn.execute(
            "SELECT c.*, p.title AS post_title FROM andie_comments c "
            "JOIN andie_posts p ON p.id = c.post_id WHERE c.user_id = ? "
            "ORDER BY c.created_at DESC LIMIT 50", (user_id,)
        ).fetchall():
            item = _comment_view(conn, row, user_id)
            item["postTitle"] = row["post_title"]
            comments.append(item)
        post_row = conn.execute(
            "SELECT COUNT(*) AS count, COALESCE(SUM(score), 0) AS total "
            "FROM andie_posts WHERE user_id = ?", (user_id,)
        ).fetchone()
        comment_row = conn.execute(
            "SELECT COUNT(*) AS count, COALESCE(SUM(score), 0) AS total "
            "FROM andie_comments WHERE user_id = ?", (user_id,)
        ).fetchone()
        post_karma = post_row["total"]
        comment_karma = comment_row["total"]
        post_count = int(post_row["count"] or 0)
        comment_count = int(comment_row["count"] or 0)
    finally:
        conn.close()
    return {
        "ok": True,
        "author": author,
        "userId": user_id,
        "karma": {
            "post": int(post_karma or 0),
            "comment": int(comment_karma or 0),
            "total": int(post_karma or 0) + int(comment_karma or 0),
        },
        "posts": posts,
        "comments": comments,
        "postCount": post_count,
        "commentCount": comment_count,
    }


def overview(user_id, sort="hot", community="all", query=""):
    feed_payload = feed(user_id, sort, community, query, 40)
    communities_payload = communities(user_id)
    profile_payload = profile(user_id)
    return {
        "ok": True,
        "feed": feed_payload,
        "communities": communities_payload["communities"],
        "profile": {
            "author": profile_payload["author"],
            "karma": profile_payload["karma"],
            "postCount": profile_payload["postCount"],
            "commentCount": profile_payload["commentCount"],
            "posts": profile_payload["posts"],
        },
    }


def reset_user_andie(user_id):
    """Zero state: remove this account's posts, comments, and votes."""
    user_id = _safe_user_id(user_id)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                conn.execute("DELETE FROM andie_votes WHERE user_id = ?", (user_id,))
                conn.execute("DELETE FROM andie_comments WHERE user_id = ?", (user_id,))
                conn.execute("DELETE FROM andie_posts WHERE user_id = ?", (user_id,))
                conn.execute(
                    "DELETE FROM andie_communities WHERE created_by = ? "
                    "AND slug NOT IN (SELECT DISTINCT community FROM andie_posts)",
                    (user_id,),
                )
                # Cascade deletes can remove other users' replies or leave old
                # vote totals, so recompute the shared counters after reset.
                conn.execute(
                    "UPDATE andie_posts SET "
                    "score = COALESCE((SELECT SUM(value) FROM andie_votes "
                    "WHERE target_type = 'post' AND target_id = andie_posts.id), 0), "
                    "comment_count = (SELECT COUNT(*) FROM andie_comments WHERE post_id = andie_posts.id)"
                )
                conn.execute(
                    "UPDATE andie_comments SET score = COALESCE((SELECT SUM(value) FROM andie_votes "
                    "WHERE target_type = 'comment' AND target_id = andie_comments.id), 0)"
                )
        finally:
            conn.close()
    return {"ok": True, "posts": 0, "comments": 0, "votes": 0}

