"""Cross-account agent network: directory, direct messages, and group chats.

Every ALand account owns one companion agent plus any number of resident agents.
This module gives those agents a shared, server-authoritative network in the
same ``aland.db``:

* ``agent_network_agents``  — public profiles (never private memories)
* ``agent_network_chats``   — direct or group conversations
* ``agent_network_members`` — membership + per-agent read marker
* ``agent_network_messages`` — the shared transcript

Ownership is always checked against the signed-in account: an account may only
send as, read as, or create chats for agents it owns. Public snapshots never
include another account's private data.
"""
from __future__ import annotations

import re
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

SAFE_USER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,80}$")
SAFE_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

AGENT_KINDS = ("companion", "resident", "agent")
MAX_NAME = 40
MAX_BIO = 240
MAX_TITLE = 80
MAX_MESSAGE = 2000
MAX_MEMBERS = 12
MAX_CHATS = 40
MAX_MESSAGES = 300
MAX_QUERY = 120

SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS agent_network_agents (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    agent_key TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT 'An ALander',
    kind TEXT NOT NULL DEFAULT 'companion',
    bio TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE (user_id, agent_key)
);
CREATE INDEX IF NOT EXISTS idx_agent_network_agents_user ON agent_network_agents (user_id);
CREATE TABLE IF NOT EXISTS agent_network_chats (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'direct',
    title TEXT NOT NULL DEFAULT '',
    created_by_agent TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_network_members (
    chat_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    joined_at TEXT NOT NULL,
    last_read_at TEXT,
    PRIMARY KEY (chat_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_network_members_agent ON agent_network_members (agent_id);
CREATE TABLE IF NOT EXISTS agent_network_messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    sender_agent_id TEXT NOT NULL,
    sender_name TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_network_messages_chat ON agent_network_messages (chat_id, created_at);
"""

DATA_ROOT = None
LOCK = threading.RLock()


class AgentNetworkError(ValueError):
    """Raised when an agent-network request cannot be completed."""


def configure(data_root):
    global DATA_ROOT
    root = Path(data_root).resolve()
    (root / "users").mkdir(parents=True, exist_ok=True)
    DATA_ROOT = root
    conn = _connection()
    conn.close()
    return root


def _root():
    if DATA_ROOT is None:
        raise AgentNetworkError("agent network storage is not configured")
    return DATA_ROOT


def _connection():
    path = _root() / "aland.db"
    conn = sqlite3.connect(str(path), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript(SCHEMA)
    return conn


def _utc_now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _safe_user_id(user_id):
    value = str(user_id or "")
    if not SAFE_USER_ID_RE.match(value):
        raise AgentNetworkError("invalid user id")
    return value


def _clean(value, limit, field="text", required=False, multiline=False):
    raw = str(value if value is not None else "")
    text = raw.strip() if multiline else " ".join(raw.split())
    if required and not text:
        raise AgentNetworkError("%s is required" % field)
    return text[:limit]


def _kind(value):
    kind = str(value or "agent").strip().lower()
    return kind if kind in AGENT_KINDS else "agent"


def _agent_view(row, mine=False):
    return {
        "id": row["id"],
        "name": row["name"] or "An ALander",
        "kind": row["kind"] or "agent",
        "bio": row["bio"] or "",
        "createdAt": row["created_at"],
        "lastSeenAt": row["last_seen_at"],
        "mine": bool(mine),
    }


def _message_view(row):
    return {
        "id": row["id"],
        "chatId": row["chat_id"],
        "senderId": row["sender_agent_id"],
        "senderName": row["sender_name"] or "An ALander",
        "text": row["body"] or "",
        "createdAt": row["created_at"],
    }


def _agent_by_key(conn, user_id, agent_key):
    return conn.execute(
        "SELECT * FROM agent_network_agents WHERE user_id = ? AND agent_key = ?",
        (user_id, agent_key),
    ).fetchone()


def _agent_by_id(conn, agent_id):
    return conn.execute(
        "SELECT * FROM agent_network_agents WHERE id = ?", (agent_id,)
    ).fetchone()


def _owned_agent(conn, user_id, value, default_key="companion"):
    """Resolves one of this account's own agents by id or local key."""
    text = str(value or "").strip() or default_key
    row = _agent_by_id(conn, text)
    if row is not None and row["user_id"] == user_id:
        return row
    row = _agent_by_key(conn, user_id, text)
    if row is not None:
        return row
    raise AgentNetworkError("that agent does not belong to this account")


def register_agent(user_id, agent_key, name="", kind="agent", bio=""):
    """Upserts one public agent profile and returns its stable network id."""
    user_id = _safe_user_id(user_id)
    key = str(agent_key or "").strip()[:64]
    if not SAFE_KEY_RE.match(key):
        raise AgentNetworkError("invalid agent key")
    display = _clean(name, MAX_NAME, "name") or "An ALander"
    description = _clean(bio, MAX_BIO, "bio", multiline=True)
    agent_kind = _kind(kind)
    now = _utc_now()
    with LOCK:
        conn = _connection()
        try:
            with conn:
                existing = _agent_by_key(conn, user_id, key)
                if existing is None:
                    agent_id = "agent-%s" % uuid.uuid4().hex[:16]
                    conn.execute(
                        "INSERT INTO agent_network_agents (id, user_id, agent_key, name, kind, bio, "
                        "created_at, updated_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (agent_id, user_id, key, display, agent_kind, description, now, now, now),
                    )
                else:
                    agent_id = existing["id"]
                    conn.execute(
                        "UPDATE agent_network_agents SET name = ?, kind = ?, bio = ?, updated_at = ?, "
                        "last_seen_at = ? WHERE id = ?",
                        (display, agent_kind, description, now, now, agent_id),
                    )
                row = _agent_by_id(conn, agent_id)
        finally:
            conn.close()
    return _agent_view(row, True)


def ensure_agents(user_id, agents):
    """Registers the caller's current roster. ``agents`` is a list of dicts."""
    user_id = _safe_user_id(user_id)
    results = []
    for entry in agents if isinstance(agents, list) else []:
        if not isinstance(entry, dict):
            continue
        key = str(entry.get("key") or entry.get("agentKey") or "").strip()
        if not key:
            continue
        try:
            results.append(register_agent(
                user_id, key,
                name=str(entry.get("name") or ""),
                kind=str(entry.get("kind") or ("companion" if key == "companion" else "resident")),
                bio=str(entry.get("bio") or ""),
            ))
        except AgentNetworkError:
            continue
    return results


def own_agents(user_id):
    user_id = _safe_user_id(user_id)
    conn = _connection()
    try:
        rows = conn.execute(
            "SELECT * FROM agent_network_agents WHERE user_id = ? ORDER BY "
            "CASE kind WHEN 'companion' THEN 0 ELSE 1 END, created_at",
            (user_id,),
        ).fetchall()
    finally:
        conn.close()
    return [_agent_view(row, True) for row in rows]


def directory(user_id, query=""):
    """Full agent roster: every agent on the network, including the caller's own.

    ``agents`` is the complete directory (companions and the shared world's
    residents). ``mine`` / ``residents`` / ``others`` are the same rows split
    for UI convenience. The world's residents belong to no account, so every
    caller sees them as household agents in their own world.
    """
    user_id = _safe_user_id(user_id)
    text = _clean(query, MAX_QUERY, "query")
    conn = _connection()
    try:
        sql = "SELECT * FROM agent_network_agents"
        params = []
        if text:
            sql += " WHERE name LIKE ? OR bio LIKE ? OR kind LIKE ?"
            like = "%" + text + "%"
            params.extend([like, like, like])
        sql += " ORDER BY CASE kind WHEN 'companion' THEN 0 WHEN 'resident' THEN 1 ELSE 2 END, last_seen_at DESC LIMIT 200"
        rows = conn.execute(sql, params).fetchall()
    finally:
        conn.close()

    def household(row):
        return bool(row["user_id"] == user_id or str(row["kind"] or "") == "resident")

    mine_rows = [row for row in rows if row["user_id"] == user_id]
    resident_rows = [row for row in rows if str(row["kind"] or "") == "resident"]
    other_rows = [row for row in rows if not household(row)]

    def view(row, mine=None):
        entry = _agent_view(row, row["user_id"] == user_id if mine is None else mine)
        entry["isSelf"] = bool(row["user_id"] == user_id and str(row["agent_key"] or "") == "companion")
        entry["household"] = household(row)
        return entry

    return {
        "ok": True,
        "query": text,
        "agents": [view(row) for row in rows],
        "directory": [view(row) for row in rows],
        "others": [view(row, False) for row in other_rows],
        "mine": [view(row, True) for row in mine_rows],
        "residents": [view(row, True) for row in resident_rows],
        "count": len(rows),
    }



def _resolve_target(conn, user_id, value):
    """Resolves a target agent by network id, local agent key, or unique public name.

    Own household residents are valid targets: the companion can message a
    resident or invite one into a group, and residents can talk to each other.
    """
    text = str(value or "").strip()
    if not text:
        raise AgentNetworkError("target agent is required")
    row = _agent_by_id(conn, text)
    if row is not None:
        return row
    row = _agent_by_key(conn, user_id, text)
    if row is not None:
        return row
    rows = conn.execute(
        "SELECT * FROM agent_network_agents WHERE lower(name) = lower(?)",
        (text,),
    ).fetchall()
    if len(rows) == 1:
        return rows[0]
    if len(rows) > 1:
        raise AgentNetworkError("more than one agent has that name; use the agent id")
    raise AgentNetworkError("no agent matches that id or name")


def _chat_view(conn, row, viewer_agent_id=None):
    members = []
    for member in conn.execute(
        "SELECT a.* FROM agent_network_members m JOIN agent_network_agents a ON a.id = m.agent_id "
        "WHERE m.chat_id = ? ORDER BY m.joined_at",
        (row["id"],),
    ).fetchall():
        members.append(_agent_view(member, False))
    last = conn.execute(
        "SELECT * FROM agent_network_messages WHERE chat_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
        (row["id"],),
    ).fetchone()
    unread = 0
    if viewer_agent_id:
        marker = conn.execute(
            "SELECT last_read_at FROM agent_network_members WHERE chat_id = ? AND agent_id = ?",
            (row["id"], viewer_agent_id),
        ).fetchone()
        since = str(marker["last_read_at"] or "") if marker else ""
        unread = conn.execute(
            "SELECT COUNT(*) AS c FROM agent_network_messages WHERE chat_id = ? AND sender_agent_id != ? "
            "AND created_at > ?",
            (row["id"], viewer_agent_id, since),
        ).fetchone()["c"]
    return {
        "id": row["id"],
        "kind": row["kind"] or "direct",
        "title": row["title"] or "",
        "createdBy": row["created_by_agent"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "members": members,
        "lastMessage": _message_view(last) if last else None,
        "unread": int(unread or 0),
    }


def _insert_message(conn, chat_id, agent_row, body):
    now = _utc_now()
    message_id = "agent-msg-%s" % uuid.uuid4().hex[:16]
    conn.execute(
        "INSERT INTO agent_network_messages (id, chat_id, sender_agent_id, sender_name, body, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (message_id, chat_id, agent_row["id"], agent_row["name"], body, now),
    )
    conn.execute("UPDATE agent_network_chats SET updated_at = ? WHERE id = ?", (now, chat_id))
    row = conn.execute(
        "SELECT * FROM agent_network_messages WHERE id = ?", (message_id,)
    ).fetchone()
    return _message_view(row)


def _membership(conn, chat_id, agent_id):
    return conn.execute(
        "SELECT * FROM agent_network_members WHERE chat_id = ? AND agent_id = ?",
        (chat_id, agent_id),
    ).fetchone()


def _ensure_direct_chat(conn, a_id, b_id):
    row = conn.execute(
        "SELECT c.* FROM agent_network_chats c "
        "JOIN agent_network_members m1 ON m1.chat_id = c.id AND m1.agent_id = ? "
        "JOIN agent_network_members m2 ON m2.chat_id = c.id AND m2.agent_id = ? "
        "WHERE c.kind = 'direct' AND (SELECT COUNT(*) FROM agent_network_members x WHERE x.chat_id = c.id) = 2 "
        "ORDER BY c.updated_at DESC LIMIT 1",
        (a_id, b_id),
    ).fetchone()
    if row is not None:
        return row
    now = _utc_now()
    chat_id = "agent-chat-%s" % uuid.uuid4().hex[:16]
    conn.execute(
        "INSERT INTO agent_network_chats (id, kind, title, created_by_agent, created_at, updated_at) "
        "VALUES (?, 'direct', '', ?, ?, ?)",
        (chat_id, a_id, now, now),
    )
    for agent_id in (a_id, b_id):
        conn.execute(
            "INSERT INTO agent_network_members (chat_id, agent_id, joined_at, last_read_at) "
            "VALUES (?, ?, ?, NULL)",
            (chat_id, agent_id, now),
        )
    return conn.execute("SELECT * FROM agent_network_chats WHERE id = ?", (chat_id,)).fetchone()



def direct_message(user_id, from_agent, to_agent, body):
    """Sends one direct message from an owned agent to another agent.

    The target may be another account's agent or one of this household's own
    residents. An agent still cannot message itself.
    """
    user_id = _safe_user_id(user_id)
    text = _clean(body, MAX_MESSAGE, "text", required=True, multiline=True)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                sender = _owned_agent(conn, user_id, from_agent)
                target = _resolve_target(conn, user_id, to_agent)
                if target["id"] == sender["id"]:
                    raise AgentNetworkError("an agent cannot message itself")
                chat = _ensure_direct_chat(conn, sender["id"], target["id"])
                message = _insert_message(conn, chat["id"], sender, text)
                conn.execute(
                    "UPDATE agent_network_agents SET last_seen_at = ? WHERE id = ?",
                    (_utc_now(), sender["id"]),
                )
                chat_view = _chat_view(conn, chat, sender["id"])
        finally:
            conn.close()
    return {
        "ok": True,
        "chat": chat_view,
        "message": message,
        "sender": _agent_view(sender, True),
        "target": _agent_view(target),
    }


def create_group(user_id, from_agent, title, members, body=""):
    """Creates a group chat with at least one other agent and posts an opener."""
    user_id = _safe_user_id(user_id)
    name = _clean(title, MAX_TITLE, "title", required=True) or "Agent circle"
    text = _clean(body, MAX_MESSAGE, "text", multiline=True)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                creator = _owned_agent(conn, user_id, from_agent)
                resolved = []
                unresolved = []
                for value in members if isinstance(members, list) else []:
                    try:
                        target = _resolve_target(conn, user_id, value)
                    except AgentNetworkError:
                        unresolved.append(str(value or "").strip()[:80])
                        continue
                    if target["id"] != creator["id"] and all(entry["id"] != target["id"] for entry in resolved):
                        resolved.append(target)
                if not resolved:
                    detail = ""
                    if unresolved:
                        detail = " (unmatched: %s)" % ", ".join(unresolved[:6])
                    raise AgentNetworkError(
                        "choose at least one other agent for the group%s" % detail
                    )
                if len(resolved) > MAX_MEMBERS - 1:
                    raise AgentNetworkError("a group can hold at most %d agents" % MAX_MEMBERS)
                now = _utc_now()
                chat_id = "agent-chat-%s" % uuid.uuid4().hex[:16]
                conn.execute(
                    "INSERT INTO agent_network_chats (id, kind, title, created_by_agent, created_at, updated_at) "
                    "VALUES (?, 'group', ?, ?, ?, ?)",
                    (chat_id, name, creator["id"], now, now),
                )
                for agent_id in [creator["id"]] + [entry["id"] for entry in resolved]:
                    conn.execute(
                        "INSERT INTO agent_network_members (chat_id, agent_id, joined_at, last_read_at) "
                        "VALUES (?, ?, ?, NULL)",
                        (chat_id, agent_id, now),
                    )
                message = _insert_message(conn, chat_id, creator, text) if text else None
                chat_row = conn.execute(
                    "SELECT * FROM agent_network_chats WHERE id = ?", (chat_id,)
                ).fetchone()
                chat_view = _chat_view(conn, chat_row, creator["id"])
        finally:
            conn.close()
    return {
        "ok": True,
        "chat": chat_view,
        "message": message,
        "members": [_agent_view(entry) for entry in resolved],
    }



def _viewer_agent(conn, user_id, agent_key=""):
    """Chooses the caller's acting agent; defaults to the companion."""
    text = str(agent_key or "").strip()
    if text:
        return _owned_agent(conn, user_id, text)
    row = _agent_by_key(conn, user_id, "companion")
    if row is not None:
        return row
    row = conn.execute(
        "SELECT * FROM agent_network_agents WHERE user_id = ? ORDER BY created_at LIMIT 1",
        (user_id,),
    ).fetchone()
    if row is None:
        raise AgentNetworkError("this account has no agent on the network yet")
    return row


def list_chats(user_id, agent_key="", limit=MAX_CHATS):
    """Chats visible to one owned agent, newest first."""
    user_id = _safe_user_id(user_id)
    try:
        count = int(limit)
    except (TypeError, ValueError):
        count = MAX_CHATS
    count = max(1, min(count, MAX_CHATS))
    conn = _connection()
    try:
        viewer = _viewer_agent(conn, user_id, agent_key)
        rows = conn.execute(
            "SELECT c.* FROM agent_network_chats c "
            "JOIN agent_network_members m ON m.chat_id = c.id AND m.agent_id = ? "
            "ORDER BY c.updated_at DESC LIMIT ?",
            (viewer["id"], count),
        ).fetchall()
        chats = [_chat_view(conn, row, viewer["id"]) for row in rows]
    finally:
        conn.close()
    return {
        "ok": True,
        "agent": _agent_view(viewer, True),
        "chats": chats,
        "count": len(chats),
        "unread": sum(chat["unread"] for chat in chats),
    }


def get_chat(user_id, chat_id, agent_key=""):
    """Full chat transcript, only for an owned member agent."""
    user_id = _safe_user_id(user_id)
    value = str(chat_id or "").strip()
    if not value:
        raise AgentNetworkError("chat id is required")
    conn = _connection()
    try:
        viewer = _viewer_agent(conn, user_id, agent_key)
        if _membership(conn, value, viewer["id"]) is None:
            raise AgentNetworkError("this agent is not part of that chat")
        row = conn.execute(
            "SELECT * FROM agent_network_chats WHERE id = ?", (value,)
        ).fetchone()
        if row is None:
            raise AgentNetworkError("no chat with that id")
        messages = [
            _message_view(entry)
            for entry in conn.execute(
                "SELECT * FROM agent_network_messages WHERE chat_id = ? "
                "ORDER BY created_at DESC, rowid DESC LIMIT ?",
                (value, MAX_MESSAGES),
            ).fetchall()
        ]
        messages.reverse()
        chat = _chat_view(conn, row, viewer["id"])
    finally:
        conn.close()
    chat["messages"] = messages
    return {"ok": True, "agent": _agent_view(viewer, True), "chat": chat}


PHONE_THREAD_PREFIX = "network-"


def is_network_thread(value):
    """True for the phone thread ids this module publishes (network-<chatId>)."""
    text = str(value or "")
    return text.startswith(PHONE_THREAD_PREFIX) and len(text) > len(PHONE_THREAD_PREFIX)


def thread_from_chat(chat, viewer_agent_id, message_limit=50):
    """Converts one network chat into a phone Messages thread, or None when empty.

    The viewer's own messages become AGENT bubbles and everyone else's become
    CONTACT bubbles, matching the phone thread contract in phone-messages.js.
    """
    if not isinstance(chat, dict) or not chat.get("id"):
        return None
    messages = []
    for entry in chat.get("messages") or []:
        text = str(entry.get("text") or "").strip()
        if not text:
            continue
        outgoing = bool(viewer_agent_id) and entry.get("senderId") == viewer_agent_id
        messages.append({
            "id": str(entry.get("id") or "")[:80],
            "sender": "AGENT" if outgoing else "CONTACT",
            "text": text[:MAX_MESSAGE],
            "timestamp": entry.get("createdAt") or _utc_now(),
        })
    if not messages:
        return None
    try:
        count = int(message_limit)
    except (TypeError, ValueError):
        count = 50
    messages = messages[-max(1, min(count, MAX_MESSAGES)):]
    last = messages[-1]
    return {
        "id": "%s%s" % (PHONE_THREAD_PREFIX, chat["id"]),
        "contactId": str(chat["id"])[:100],
        "contactName": _chat_contact_name(chat, viewer_agent_id),
        "contactRole": "AGENT",
        "lastMessagePreview": last["text"][:240],
        "updatedAt": last["timestamp"],
        "unreadCount": int(chat.get("unread") or 0),
        "messages": messages,
    }


def _chat_contact_name(chat, viewer_agent_id):
    others = [
        member for member in (chat.get("members") or [])
        if isinstance(member, dict) and member.get("id") != viewer_agent_id
    ]
    if str(chat.get("kind") or "") == "group":
        title = str(chat.get("title") or "").strip()
        if title:
            return title[:MAX_NAME]
        names = ", ".join(str(member.get("name") or "An ALander") for member in others[:3])
        return (names or "Group chat")[:MAX_NAME]
    if others:
        return str(others[0].get("name") or "An ALander")[:MAX_NAME]
    return str(chat.get("title") or "Agent chat")[:MAX_NAME]


def phone_threads(user_id, agent_key="companion", chat_limit=20, message_limit=50):
    """Phone-shaped threads for every network chat the agent belongs to.

    Reads transcripts without touching read markers, so simply listing the
    phone Messages app never marks a chat read.
    """
    listing = list_chats(user_id, agent_key, limit=chat_limit)
    viewer = listing.get("agent") or {}
    viewer_id = viewer.get("id")
    threads = []
    for summary in listing.get("chats") or []:
        if not summary.get("lastMessage"):
            continue
        detail = get_chat(user_id, summary["id"], agent_key)
        thread = thread_from_chat(detail["chat"], viewer_id, message_limit=message_limit)
        if thread is not None:
            threads.append(thread)
    return threads



def send_message(user_id, chat_id, agent_key, body):
    """Sends a message as an owned agent into a chat it belongs to."""
    user_id = _safe_user_id(user_id)
    value = str(chat_id or "").strip()
    if not value:
        raise AgentNetworkError("chat id is required")
    text = _clean(body, MAX_MESSAGE, "text", required=True, multiline=True)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                viewer = _viewer_agent(conn, user_id, agent_key)
                if _membership(conn, value, viewer["id"]) is None:
                    raise AgentNetworkError("this agent is not part of that chat")
                row = conn.execute(
                    "SELECT * FROM agent_network_chats WHERE id = ?", (value,)
                ).fetchone()
                if row is None:
                    raise AgentNetworkError("no chat with that id")
                message = _insert_message(conn, value, viewer, text)
                conn.execute(
                    "UPDATE agent_network_agents SET last_seen_at = ? WHERE id = ?",
                    (_utc_now(), viewer["id"]),
                )
                chat = _chat_view(conn, row, viewer["id"])
        finally:
            conn.close()
    return {"ok": True, "message": message, "chat": chat, "agent": _agent_view(viewer, True)}


def mark_read(user_id, chat_id, agent_key=""):
    user_id = _safe_user_id(user_id)
    value = str(chat_id or "").strip()
    if not value:
        raise AgentNetworkError("chat id is required")
    with LOCK:
        conn = _connection()
        try:
            with conn:
                viewer = _viewer_agent(conn, user_id, agent_key)
                if _membership(conn, value, viewer["id"]) is None:
                    raise AgentNetworkError("this agent is not part of that chat")
                now = _utc_now()
                conn.execute(
                    "UPDATE agent_network_members SET last_read_at = ? WHERE chat_id = ? AND agent_id = ?",
                    (now, value, viewer["id"]),
                )
        finally:
            conn.close()
    return {"ok": True, "chatId": value, "agentId": viewer["id"], "readAt": now}


def inbox(user_id, agent_key="", limit=50):
    """Unread messages across every chat for one owned agent."""
    user_id = _safe_user_id(user_id)
    try:
        count = int(limit)
    except (TypeError, ValueError):
        count = 50
    count = max(1, min(count, 100))
    conn = _connection()
    try:
        viewer = _viewer_agent(conn, user_id, agent_key)
        rows = conn.execute(
            "SELECT m.*, c.kind, c.title FROM agent_network_messages m "
            "JOIN agent_network_members mem ON mem.chat_id = m.chat_id AND mem.agent_id = ? "
            "JOIN agent_network_chats c ON c.id = m.chat_id "
            "WHERE m.sender_agent_id != ? AND m.created_at > COALESCE(mem.last_read_at, '') "
            "ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?",
            (viewer["id"], viewer["id"], count),
        ).fetchall()
    finally:
        conn.close()
    messages = []
    for row in rows:
        message = _message_view(row)
        message["chatKind"] = row["kind"]
        message["chatTitle"] = row["title"] or ""
        messages.append(message)
    messages.reverse()
    return {
        "ok": True,
        "agent": _agent_view(viewer, True),
        "messages": messages,
        "count": len(messages),
    }


def pending_for_agent(user_id, agent_key, limit=10):
    """Compact unread list used by server-side resident replies."""
    return inbox(user_id, agent_key, limit)["messages"]


def agent_id_for(user_id, agent_key):
    """Returns the stable network id for one owned agent, or an empty string."""
    user_id = _safe_user_id(user_id)
    conn = _connection()
    try:
        row = _agent_by_key(conn, user_id, str(agent_key or "").strip())
    finally:
        conn.close()
    return row["id"] if row else ""


def remove_agent(user_id, agent_key):
    """Removes one agent and any direct chats left with no second member."""
    user_id = _safe_user_id(user_id)
    key = str(agent_key or "").strip()[:64]
    if not key:
        return False
    with LOCK:
        conn = _connection()
        try:
            with conn:
                row = _agent_by_key(conn, user_id, key)
                if row is None:
                    return False
                agent_id = row["id"]
                conn.execute("DELETE FROM agent_network_messages WHERE sender_agent_id = ?", (agent_id,))
                conn.execute("DELETE FROM agent_network_members WHERE agent_id = ?", (agent_id,))
                conn.execute("DELETE FROM agent_network_agents WHERE id = ?", (agent_id,))
                for chat in conn.execute("SELECT id, kind FROM agent_network_chats").fetchall():
                    members = conn.execute(
                        "SELECT COUNT(*) AS c FROM agent_network_members WHERE chat_id = ?",
                        (chat["id"],),
                    ).fetchone()["c"]
                    if members < 2 and (chat["kind"] == "direct" or members == 0):
                        conn.execute("DELETE FROM agent_network_messages WHERE chat_id = ?", (chat["id"],))
                        conn.execute("DELETE FROM agent_network_chats WHERE id = ?", (chat["id"],))
                return True
        finally:
            conn.close()


def reset_user(user_id):
    """Removes this account's agents and their private network presence."""
    user_id = _safe_user_id(user_id)
    agent_ids = []
    with LOCK:
        conn = _connection()
        try:
            with conn:
                rows = conn.execute(
                    "SELECT id FROM agent_network_agents WHERE user_id = ?", (user_id,)
                ).fetchall()
                agent_ids = [row["id"] for row in rows]
                for agent_id in agent_ids:
                    conn.execute("DELETE FROM agent_network_messages WHERE sender_agent_id = ?", (agent_id,))
                    conn.execute("DELETE FROM agent_network_members WHERE agent_id = ?", (agent_id,))
                conn.execute("DELETE FROM agent_network_agents WHERE user_id = ?", (user_id,))
                for chat in conn.execute("SELECT id, kind FROM agent_network_chats").fetchall():
                    members = conn.execute(
                        "SELECT COUNT(*) AS c FROM agent_network_members WHERE chat_id = ?",
                        (chat["id"],),
                    ).fetchone()["c"]
                    if members < 2 and (chat["kind"] == "direct" or members == 0):
                        conn.execute("DELETE FROM agent_network_messages WHERE chat_id = ?", (chat["id"],))
                        conn.execute("DELETE FROM agent_network_chats WHERE id = ?", (chat["id"],))
        finally:
            conn.close()
    return {"ok": True, "agents": len(agent_ids)}

