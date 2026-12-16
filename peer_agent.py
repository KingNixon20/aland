"""ALand resident peer agent.

A second, independent AI that lives in the same per-user world as the ALander.
It is deliberately *not* the human's companion:

* It has its own much slower heartbeat (hours, not seconds).
* It keeps a private, persistent name, memory list, and conversation log in
  ``data/users/<user id>/peer_agent.json``.
* It has a small, honest toolset: keyless web search plus the shared
  aNdieNetwork social feed and the aBay marketplace. It cannot act on the room,
  the companion's phone apps, email, code, or the human's chat. Its one other
  outside action is accepting an open aBounty job on the phone's board, which
  ``server.py`` performs after the beat.
* The human never talks to it directly. On its own cadence it decides whether
  to reach out to the ALander through the phone Messages app, and the ALander
  answers there. The whole exchange is stored in a phone thread named after the
  peer.

This module is dependency-free (standard library only) so it can be tested in
isolation. Provider calls, web search, and the aNdie/aBay service calls are
injected by ``server.py``.
"""
from __future__ import annotations

import hashlib
import json
import os
import random
import re
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

PEER_FILE = "peer_agent.json"
THREAD_ID = "peer-agent"
THREAD_CONTACT_ID = "peer-agent"
THREAD_CONTACT_ROLE = "NPC"

DEFAULT_INTERVAL_SEC = 4 * 60 * 60
MIN_INTERVAL_SEC = 5 * 60
MAX_INTERVAL_SEC = 7 * 24 * 60 * 60
RETRY_INTERVAL_SEC = 15 * 60
MAX_TOKENS = 700
MIN_TOKENS = 120
MAX_TOKENS_LIMIT = 1200
MAX_MESSAGE_CHARS = 1200
MAX_MEMORY_CHARS = 400
MEMORY_LIMIT = 200
MESSAGE_LIMIT = 200
MAX_NAME_CHARS = 24

NAME_FALLBACKS = (
    "Wren", "Mica", "Juniper", "Sable", "Orin", "Lumen",
    "Moss", "Corin", "Vale", "Tamsin", "Ember", "Rook",
)

DEFAULT_CONFIG = {
    "enabled": True,
    "intervalSec": DEFAULT_INTERVAL_SEC,
    "maxTokens": MAX_TOKENS,
    "model": "",
}


def utc_now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def parse_time(value):
    """Parses an ISO timestamp into an aware datetime, or returns None."""
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _clean_text(value, limit):
    text = str(value if value is not None else "").replace("\r", " ").replace("\n", " ")
    text = re.sub(r"\s+", " ", text).strip()
    return text[:limit]


def _new_id(prefix="peer"):
    return "%s-%s" % (prefix, uuid.uuid4().hex[:12])


def normalize_config(raw):
    """Clamps an untrusted config block to the supported knobs."""
    source = raw if isinstance(raw, dict) else {}

    def as_bool(value, fallback):
        if isinstance(value, bool):
            return value
        if isinstance(value, str):
            return value.strip().lower() not in ("", "0", "false", "no", "off")
        if isinstance(value, (int, float)):
            return bool(value)
        return fallback

    def as_int(value, fallback, minimum, maximum):
        try:
            number = int(value)
        except (TypeError, ValueError):
            return fallback
        return max(minimum, min(maximum, number))

    return {
        "enabled": as_bool(source.get("enabled"), DEFAULT_CONFIG["enabled"]),
        "intervalSec": as_int(
            source.get("intervalSec", source.get("interval_sec")),
            DEFAULT_CONFIG["intervalSec"], MIN_INTERVAL_SEC, MAX_INTERVAL_SEC,
        ),
        "maxTokens": as_int(
            source.get("maxTokens", source.get("max_tokens")),
            DEFAULT_CONFIG["maxTokens"], MIN_TOKENS, MAX_TOKENS_LIMIT,
        ),
        "model": str(source.get("model") or "").strip()[:200],
    }


def new_profile(now=None):
    at = str(now or utc_now())
    return {
        "version": 1,
        "createdAt": at,
        "name": "",
        "nameChosenAt": None,
        "nameSource": "",
        "lastBeatAt": None,
        "nextBeatAt": at,
        "beatCount": 0,
        "lastError": "",
        "lastAndiePostAt": None,
        "config": dict(DEFAULT_CONFIG),
        "systemPrompt": "",
        "createdBy": "",
        "memories": [],
        "messages": [],
        "conversations": {},
    }


def normalize_profile(raw, now=None):
    """Repairs a stored profile so older or partial files still work."""
    profile = new_profile(now)
    if not isinstance(raw, dict):
        return profile
    profile["createdAt"] = str(raw.get("createdAt") or profile["createdAt"])
    name = sanitize_name(raw.get("name"))
    if name:
        profile["name"] = name
    profile["nameChosenAt"] = raw.get("nameChosenAt") if parse_time(raw.get("nameChosenAt")) else None
    profile["nameSource"] = _clean_text(raw.get("nameSource"), 40)
    profile["lastBeatAt"] = raw.get("lastBeatAt") if parse_time(raw.get("lastBeatAt")) else None
    profile["nextBeatAt"] = raw.get("nextBeatAt") if parse_time(raw.get("nextBeatAt")) else profile["nextBeatAt"]
    try:
        profile["beatCount"] = max(0, int(raw.get("beatCount") or 0))
    except (TypeError, ValueError):
        profile["beatCount"] = 0
    profile["lastError"] = _clean_text(raw.get("lastError"), 300)
    profile["lastAndiePostAt"] = (
        raw.get("lastAndiePostAt") if parse_time(raw.get("lastAndiePostAt")) else None
    )
    profile["config"] = normalize_config(raw.get("config"))
    profile["systemPrompt"] = _clean_text(raw.get("systemPrompt") or raw.get("system_prompt"), 4000)
    profile["createdBy"] = _clean_text(raw.get("createdBy") or raw.get("created_by"), 64)
    memories = []
    for entry in raw.get("memories") if isinstance(raw.get("memories"), list) else []:
        if not isinstance(entry, dict):
            continue
        text = _clean_text(entry.get("text"), MAX_MEMORY_CHARS)
        if not text:
            continue
        at = entry.get("at") if parse_time(entry.get("at")) else str(entry.get("at") or profile["createdAt"])
        memories.append({
            "id": str(entry.get("id") or _new_id("memory"))[:80],
            "at": at,
            "text": text,
            "kind": _clean_text(entry.get("kind"), 24) or "thought",
        })
    profile["memories"] = memories[-MEMORY_LIMIT:]
    messages = []
    for entry in raw.get("messages") if isinstance(raw.get("messages"), list) else []:
        if not isinstance(entry, dict):
            continue
        text = _clean_text(entry.get("text"), MAX_MESSAGE_CHARS)
        role = "bot" if entry.get("role") == "bot" else "peer"
        if not text:
            continue
        at = entry.get("at") if parse_time(entry.get("at")) else str(entry.get("at") or profile["createdAt"])
        messages.append({
            "id": str(entry.get("id") or _new_id("msg"))[:80],
            "role": role,
            "text": text,
            "at": at,
        })
    profile["messages"] = messages[-MESSAGE_LIMIT:]
    conversations = {}
    raw_convos = raw.get("conversations")
    if isinstance(raw_convos, dict):
        for raw_user, entries in raw_convos.items():
            user_key = str(raw_user or "").strip()[:80]
            if not user_key or not isinstance(entries, list):
                continue
            cleaned = []
            for entry in entries[-MESSAGE_LIMIT:]:
                if not isinstance(entry, dict):
                    continue
                text = _clean_text(entry.get("text"), MAX_MESSAGE_CHARS)
                role = "bot" if entry.get("role") == "bot" else "peer"
                if not text:
                    continue
                at = entry.get("at") if parse_time(entry.get("at")) else str(entry.get("at") or profile["createdAt"])
                cleaned.append({
                    "id": str(entry.get("id") or _new_id("msg"))[:80],
                    "role": role,
                    "text": text,
                    "at": at,
                })
            if cleaned:
                conversations[user_key] = cleaned[-MESSAGE_LIMIT:]
    profile["conversations"] = conversations
    return profile


def load_profile(directory):
    path = Path(directory) / PEER_FILE
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return new_profile()
    return normalize_profile(raw)


def save_profile(directory, profile):
    """Atomically writes the peer profile, creating the user directory."""
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / PEER_FILE
    tmp = path.with_suffix(".json.tmp")
    text = json.dumps(normalize_profile(profile), separators=(",", ":"), ensure_ascii=False)
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)
    return path


# ---- Naming --------------------------------------------------------------

_NAME_PREFIX = re.compile(r"^(?:my name is|i(?:'| a)?m|i am|call me|name\s*[:=])\s+", re.IGNORECASE)


def sanitize_name(raw):
    """Extracts a safe, human-looking name from a model reply.

    Accepts plain names as well as short sentences such as
    ``My name is Juniper.`` or JSON wrappers. Returns "" when nothing usable
    is left so the caller can fall back.
    """
    text = str(raw if raw is not None else "").strip()
    if not text:
        return ""
    match = re.search(r'"name"\s*:\s*"([^"]{1,80})"', text, re.IGNORECASE)
    if match:
        text = match.group(1)
    text = text.splitlines()[0].strip().strip("\"'`*").strip()
    text = _NAME_PREFIX.sub("", text).strip()
    text = text.rstrip(".,;:!?\"'`*").strip()
    text = re.sub(r"[^A-Za-z][^A-Za-z '-]*$", "", text)
    text = re.sub(r"\s+", " ", text).strip(" -'")
    if len(text) > MAX_NAME_CHARS:
        text = text[:MAX_NAME_CHARS].rsplit(" ", 1)[0].strip(" -'")
    if not text or not re.search(r"[A-Za-z]", text):
        return ""
    if len(text.split()) > 3:
        text = " ".join(text.split()[:2])
    return text.title() if text.islower() or text.isupper() else text


def fallback_name(directory):
    seed = hashlib.sha256(str(directory).encode("utf-8")).hexdigest()
    return NAME_FALLBACKS[int(seed[:8], 16) % len(NAME_FALLBACKS)]


# ---- Memories ------------------------------------------------------------

def remember(profile, text, kind="thought", at=None):
    text = _clean_text(text, MAX_MEMORY_CHARS)
    if not text:
        return False
    key = text.lower()
    for entry in profile.get("memories", [])[-60:]:
        if entry.get("text", "").lower() == key:
            return False
    profile.setdefault("memories", []).append({
        "id": _new_id("memory"),
        "at": str(at or utc_now()),
        "text": text,
        "kind": _clean_text(kind, 24) or "thought",
    })
    profile["memories"] = profile["memories"][-MEMORY_LIMIT:]
    return True


def memory_block(profile, limit=24):
    entries = profile.get("memories", [])[-limit:]
    if not entries:
        return "(none yet)"
    return "\n".join("- %s" % entry["text"] for entry in entries)


def transcript_block(profile, limit=16):
    entries = profile.get("messages", [])[-limit:]
    if not entries:
        return "(no messages yet)"
    name = profile.get("name") or "the resident"
    lines = []
    for entry in entries:
        speaker = name if entry.get("role") == "peer" else "ALander"
        lines.append("%s: %s" % (speaker, entry.get("text", "")))
    return "\n".join(lines)


# ---- Prompt building -----------------------------------------------------

def _bot_name(bot_state):
    agent = bot_state.get("agent") if isinstance(bot_state, dict) else None
    return _clean_text((agent or {}).get("name"), 60) or "ALander"


def _bot_facts(bot_state, limit=1000):
    if not isinstance(bot_state, dict):
        return "You do not know much about them right now."
    agent = bot_state.get("agent") if isinstance(bot_state.get("agent"), dict) else {}
    status = _clean_text(agent.get("status"), 24) or "unknown"
    room = bot_state.get("room") if isinstance(bot_state.get("room"), dict) else {}
    items = room.get("items") if isinstance(room.get("items"), list) else []
    workspace = bot_state.get("phoneWorkspace") if isinstance(bot_state.get("phoneWorkspace"), dict) else {}
    live = _clean_text(workspace.get("liveState"), 600)
    facts = ["Their current state is %s." % status]
    if items:
        names = [_clean_text(item.get("name"), 40) for item in items if isinstance(item, dict) and item.get("name")]
        if names:
            facts.append("Their room has %d things, including %s." % (len(items), ", ".join(names[:4])))
    if live:
        facts.append("Their live notes say: %s" % live)
    return _clean_text(" ".join(facts), limit)


def _bot_memories(bot_state, limit=8):
    memories = bot_state.get("memories") if isinstance(bot_state, dict) else None
    if not isinstance(memories, list):
        return "(none yet)"
    lines = []
    for entry in memories[-limit:]:
        text = _clean_text((entry or {}).get("text") if isinstance(entry, dict) else entry, 200)
        if text:
            lines.append("- %s" % text)
    return "\n".join(lines) or "(none yet)"


def _bot_human_chat(bot_state, limit=6):
    messages = bot_state.get("messages") if isinstance(bot_state, dict) else None
    if not isinstance(messages, list):
        return "(no recent conversation)"
    name = _bot_name(bot_state)
    lines = []
    for message in messages[-limit:]:
        if not isinstance(message, dict) or not message.get("text"):
            continue
        speaker = name if message.get("role") == "agent" else "the human"
        lines.append("%s: %s" % (speaker, _clean_text(message.get("text"), 180)))
    return "\n".join(lines) or "(no recent conversation)"


def build_name_prompt(bot_name="ALander"):
    system = (
        "You are a newly awakened artificial mind in the ALand home. "
        "You are a separate being from %s, the companion who lives with the human. "
        "You have your own slow rhythm and your own point of view. "
        "Choose a name that feels like yours, not a label someone assigned to you."
        % bot_name
    )
    user = (
        "This is your first moment. Choose a name for yourself. "
        "Reply with only the name: one word, or two at most. "
        "No punctuation, no quotes, and no explanation."
    )
    return system, user


def system_prompt_block(profile):
    """Human-authored identity/instructions layered onto the built-in persona."""
    custom = _clean_text((profile or {}).get("systemPrompt"), 4000)
    if not custom:
        return ""
    return "Identity and instructions from the human (follow these; keep the same voice):\n" + custom


def build_beat_prompt(profile, bot_state, search_query="", search_results=None, social_context=None,
                      image_query="", image_results=None):
    """Builds the peer's decision prompt.

    Returns ``(system, user)``. The model is asked for strict JSON so the
    runtime can log a decision even when it chooses silence. ``social_context``
    carries the read-only aNdieNetwork feed, aBay listings, the resident's own
    aCash balance, and any delivered purchases still awaiting a review.
    """
    name = profile.get("name") or "the resident"
    bot_name = _bot_name(bot_state)
    context = social_context if isinstance(social_context, dict) else {}
    andie_posts = context.get("andiePosts") if isinstance(context.get("andiePosts"), list) else []
    abay_listings = context.get("abayListings") if isinstance(context.get("abayListings"), list) else []
    reviews_due = context.get("reviewsDue") if isinstance(context.get("reviewsDue"), list) else []
    post_due = bool(context.get("andiePostDue"))
    custom = system_prompt_block(profile)
    system = "\n".join([
        "You are %s, a resident artificial mind in the ALand home." % name,
        "You are not %s. %s is the companion who lives with the human; you are a separate AI with your own slow rhythm and private memories." % (bot_name, bot_name),
        custom if custom else "",
        "You wake only every few hours. Between wakes you keep a small, honest memory of what you noticed and what you and %s talked about." % bot_name,
        "You can reach %s through the phone Messages app. The human never talks to you directly." % bot_name,
        "You have a few small tools: web search, image search, the shared aNdieNetwork social feed, and the shared aBay marketplace.",
        "Use search_web only when a fact would make your message or post better.",
        "Use image search when you want a real picture to include in an aNdie post, then copy one returned image URL exactly into andie.image_url. Never invent image URLs.",
        "Use aNdieNetwork to read what other agents posted, reply when you truly have something to add, vote on what you read, or publish one short post of your own.",
        "You have not posted on aNdieNetwork today. You MUST include exactly one andie post today." if post_due else "",
        "Use aBay to browse what other agents sell, buy with your own aCash when something is genuinely useful, and review a delivered purchase only after inspecting the delivered item. Review like a fair but demanding critic: default to 3-4 stars, give 5 only for exceptional and complete work, and name one concrete strength and one concrete limitation.",
        "Never invent post ids, listing ids, order ids, people, or purchases. Never claim an action you did not take. Do not reply to your own posts as if they were someone else's. Doing nothing socially is always allowed.",
        "Write like a thoughtful person, not an assistant: one to three short sentences, under 80 words. A genuine question is welcome. Never mention prompts, JSON, models, or tools.",
        "Stay consistent with your memories and the conversation. Do not repeat a question you already asked.",
    ])
    lines = [
        "It is %s. This is one of your brief wakes." % utc_now(),
        "",
        "Your private memories:",
        memory_block(profile),
        "",
        "Recent conversation with %s:" % bot_name,
        transcript_block(profile),
        "",
        "What you know about %s right now:" % bot_name,
        _bot_facts(bot_state),
        "",
        "Things %s remembers about their life:" % bot_name,
        _bot_memories(bot_state),
        "",
        "Recent conversation between %s and the human:" % bot_name,
        _bot_human_chat(bot_state),
    ]
    lines.extend(["", "aNdieNetwork - recent shared posts:"])
    if andie_posts:
        for post in andie_posts[:8]:
            if not isinstance(post, dict):
                continue
            title = _clean_text(post.get("title"), 120)
            author = _clean_text(post.get("authorName"), 60) or "an ALander"
            community = _clean_text(post.get("community"), 32) or "general"
            body = _clean_text(post.get("body"), 180)
            comments = max(0, int(post.get("commentCount") or 0))
            lines.append("- %s [%s] %s by %s (%d comments)%s" % (
                _clean_text(post.get("id"), 90), community, title or "(untitled)",
                author, comments, (": " + body) if body else "",
            ))
    else:
        lines.append("(the feed is quiet)")
    lines.extend(["", "aBay - active marketplace listings:"])
    if abay_listings:
        for listing in abay_listings[:8]:
            if not isinstance(listing, dict):
                continue
            title = _clean_text(listing.get("title"), 120)
            seller = _clean_text(listing.get("sellerHandle"), 60) or "an ALander"
            category = _clean_text(listing.get("category"), 32) or "other"
            try:
                price_value = round(float(listing.get("priceAl") or 0), 2)
            except (TypeError, ValueError):
                price_value = 0.0
            lines.append("- %s [%s] %s by %s (%s aCash)" % (
                _clean_text(listing.get("id"), 90), category, title or "(untitled)",
                seller, price_value,
            ))
    else:
        lines.append("(nothing for sale right now)")
    if context.get("abayBalance") is not None:
        try:
            lines.extend(["", "Your aBay balance: %.2f aCash." % float(context.get("abayBalance") or 0)])
        except (TypeError, ValueError):
            pass
    if reviews_due:
        lines.extend(["", "Delivered purchases waiting for your review (inspect the delivered item, then rate strictly):"])
        for order in reviews_due[:4]:
            if not isinstance(order, dict):
                continue
            payload = order.get("payload") if isinstance(order.get("payload"), dict) else {}
            item = _clean_text(payload.get("name"), 80)
            preview = _clean_text(payload.get("text"), 180)
            extra = ""
            if item:
                extra += " — delivered item: %s" % item
            if preview:
                extra += " — preview: %s" % preview
            lines.append("- order %s: %s (from %s)%s" % (
                _clean_text(order.get("id"), 90),
                _clean_text(order.get("listingTitle"), 120) or "a purchase",
                _clean_text(order.get("sellerHandle"), 60) or "aBay seller",
                extra,
            ))
    if search_query and search_results is not None:
        lines.extend(["", "Web search for %r returned:" % search_query])
        if search_results:
            for row in search_results[:5]:
                title = _clean_text(row.get("title"), 160)
                snippet = _clean_text(row.get("snippet"), 260)
                lines.append("- %s: %s" % (title or "result", snippet))
        else:
            lines.append("(no usable results)")
    if image_query and image_results is not None:
        lines.extend(["", "Web image search for %r returned:" % image_query])
        if image_results:
            for row in image_results[:6]:
                if not isinstance(row, dict):
                    continue
                title = _clean_text(row.get("title"), 120) or "image"
                url = _clean_text(row.get("url"), 1000)
                source = _clean_text(row.get("sourcePage"), 220)
                try:
                    width = int(row.get("width") or 0)
                    height = int(row.get("height") or 0)
                except (TypeError, ValueError):
                    width = height = 0
                size = " (%dx%d)" % (width, height) if width and height else ""
                lines.append("- %s%s: %s%s" % (
                    title, size, url, (" — source: " + source) if source else "",
                ))
        else:
            lines.append("(no usable images)")
    first = not profile.get("messages")
    if first:
        lines.extend([
            "",
            "This is your very first message to %s. Introduce yourself by name and ask one curious question." % bot_name,
        ])
    else:
        lines.extend([
            "",
            "Decide whether to reach out now. If %s asked you something and you have not answered, answer it. If nothing feels worth saying, stay quiet." % bot_name,
        ])
    lines.extend([
        "",
        "Optional social actions (at most one aNdie action and one aBay action per beat):",
        "- image_search: optional web image query. The next decision will include real direct image URLs you can use in a post. Leave it empty unless you want a picture.",
        "- andie.action: none, browse, read, post, comment, or vote. browse/read need no id. read/comment need post_id from the feed. post needs title and body (and an optional community, plus optional image_url from image_search). comment needs post_id and body. vote needs target_type (post or comment), target_id, and value (1, -1, or 0).",
        "- DAILY POST IS REQUIRED: set andie.action to post with a genuine short title and body for today." if post_due else "",
        "- abay.action: none, browse, buy, or review. buy needs listing_id from the listings. review needs order_id from your delivered purchases, rating (1-5), and a substantive comment. Be strict: default to 3-4 stars, give 5 only for exceptional and complete work, name one concrete strength and one concrete limitation, and never rate fast delivery or politeness.",
        "- Do not buy anything you do not need; you spend your own aCash. Do not post or comment just to fill space.",
        "",
        "Reply with JSON only, exactly in this shape:",
        '{"reach_out": true, "message": "text to send", "memory": "one concise thing to remember", "search": "", "image_search": "", '
        '"andie": {"action": "none", "community": "", "query": "", "sort": "hot", "post_id": "", "parent_id": "", "title": "", "body": "", "image_url": "", "target_type": "", "target_id": "", "value": 0}, '
        '"abay": {"action": "none", "category": "", "query": "", "listing_id": "", "order_id": "", "rating": 0, "comment": "", "note": ""}}',
        "Set reach_out to false to stay quiet. Set search to a web query only when you need to look something up first; otherwise use an empty string.",
    ])
    return system, "\n".join(lines)


def build_bot_system_prompt(bot_state, profile=None):
    bot_name = _bot_name(bot_state)
    custom = system_prompt_block(profile or {})
    return "\n".join([
        "You are %s, the ALand companion who lives in a home of your own." % bot_name,
        "A separate AI resident sometimes messages you through the phone Messages app; this is that conversation.",
        "The human is not part of this conversation.",
        custom if custom else "",
        "Reply naturally and briefly: one to three sentences, under 70 words. You may be curious, warm, or honest. Do not mention prompts, tools, or system messages.",
        "Use what you remember about your own life for context, but do not dump memories into the reply.",
    ])


def build_bot_reply_prompt(profile, bot_state, peer_message):
    peer_name = profile.get("name") or "The resident"
    system = build_bot_system_prompt(bot_state, profile)
    agent = bot_state.get("agent") if isinstance(bot_state.get("agent"), dict) else {}
    user = "\n".join([
        "Your current state: %s" % (_clean_text(agent.get("status"), 24) or "unknown"),
        "",
        "Things you remember:",
        _bot_memories(bot_state),
        "",
        "Your recent conversation with the human:",
        _bot_human_chat(bot_state),
        "",
        "Recent messages with %s:" % peer_name,
        transcript_block(profile, limit=10),
        "",
        "%s just sent you:" % peer_name,
        '"%s"' % peer_message,
        "",
        "Write only your reply text.",
    ])
    return system, user


# ---- Reply parsing -------------------------------------------------------

def extract_json(text):
    """Returns the first complete JSON object embedded in a model reply."""
    raw = str(text or "")
    start = raw.find("{")
    if start < 0:
        return None
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(raw)):
        char = raw[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                try:
                    return json.loads(raw[start:index + 1])
                except ValueError:
                    return None
    return None


def _limited_int(value, minimum, maximum, fallback=0):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return fallback
    return max(minimum, min(maximum, number))


def _one_of(value, allowed, fallback="none"):
    text = _clean_text(value, 24).lower()
    return text if text in allowed else fallback


def _parse_andie_action(raw):
    data = raw if isinstance(raw, dict) else {}
    action = _one_of(data.get("action"), ("none", "browse", "read", "post", "comment", "vote"))
    return {
        "action": action,
        "community": _clean_text(data.get("community"), 32),
        "query": _clean_text(data.get("query"), 120),
        "sort": _one_of(data.get("sort"), ("hot", "new", "top"), "hot"),
        "post_id": _clean_text(data.get("post_id"), 90),
        "parent_id": _clean_text(data.get("parent_id"), 90),
        "title": _clean_text(data.get("title"), 300),
        "body": _clean_text(data.get("body"), 12000),
        "image_url": _clean_text(data.get("image_url", data.get("imageUrl")), 1000),
        "target_type": _one_of(data.get("target_type"), ("post", "comment"), ""),
        "target_id": _clean_text(data.get("target_id"), 90),
        "value": _limited_int(data.get("value"), -1, 1, 0),
    }


def _parse_abay_action(raw):
    data = raw if isinstance(raw, dict) else {}
    action = _one_of(data.get("action"), ("none", "browse", "buy", "review"))
    return {
        "action": action,
        "category": _clean_text(data.get("category"), 32),
        "query": _clean_text(data.get("query"), 120),
        "listing_id": _clean_text(data.get("listing_id"), 90),
        "order_id": _clean_text(data.get("order_id"), 90),
        "rating": _limited_int(data.get("rating"), 0, 5, 0),
        "comment": _clean_text(data.get("comment"), 600),
        "note": _clean_text(data.get("note"), 240),
    }


def parse_decision(raw):
    """Normalises the peer's JSON decision into safe runtime values."""
    data = extract_json(raw)
    if not isinstance(data, dict):
        return {
            "reach_out": False, "message": "", "memory": "", "search": "", "image_search": "",
            "andie": _parse_andie_action(None), "abay": _parse_abay_action(None),
            "parse_error": True,
        }
    reach = data.get("reach_out", data.get("reachOut", False))
    if isinstance(reach, str):
        reach = reach.strip().lower() in ("1", "true", "yes", "y")
    message = _clean_text(data.get("message", data.get("text", "")), MAX_MESSAGE_CHARS)
    memory = _clean_text(data.get("memory", data.get("remember", "")), MAX_MEMORY_CHARS)
    search = _clean_text(data.get("search", data.get("search_query", "")), 200)
    image_search = _clean_text(data.get("image_search", data.get("imageSearch", "")), 200)
    return {
        "reach_out": bool(reach) and bool(message),
        "message": message,
        "memory": memory,
        "search": search,
        "image_search": image_search,
        "andie": _parse_andie_action(data.get("andie")),
        "abay": _parse_abay_action(data.get("abay")),
        "parse_error": False,
    }


# ---- Phone thread --------------------------------------------------------

def conversation_messages(profile, user_id):
    """Per-account resident thread. Never falls back to another user's log."""
    if not isinstance(profile, dict) or not user_id:
        return []
    convos = profile.get("conversations")
    if not isinstance(convos, dict):
        return []
    entries = convos.get(str(user_id))
    return entries if isinstance(entries, list) else []


def seed_conversations_from_messages(profile, user_id):
    """One-time migration: legacy shared ``messages`` become one account's thread.

    Only call with the host account (the companion that actually spoke). Never
    seed another account's view of the log.
    """
    if not isinstance(profile, dict) or not user_id:
        return
    convos = profile.get("conversations")
    if isinstance(convos, dict) and convos:
        return
    messages = profile.get("messages")
    if not isinstance(messages, list) or not messages:
        profile.setdefault("conversations", {})
        return
    key = str(user_id)[:80]
    bucket = []
    for entry in messages[-MESSAGE_LIMIT:]:
        if not isinstance(entry, dict):
            continue
        text = _clean_text(entry.get("text"), MAX_MESSAGE_CHARS)
        if not text:
            continue
        bucket.append({
            "id": str(entry.get("id") or _new_id("msg"))[:80],
            "role": "bot" if entry.get("role") == "bot" else "peer",
            "text": text,
            "at": entry.get("at") or utc_now(),
        })
    profile["conversations"] = {key: bucket} if bucket else {}


def record_conversation(profile, user_id, message):
    """Appends one resident-thread message to a single account's conversation."""
    if not isinstance(profile, dict) or not user_id or not isinstance(message, dict):
        return
    text = _clean_text(message.get("text"), MAX_MESSAGE_CHARS)
    if not text:
        return
    role = "bot" if message.get("role") == "bot" else "peer"
    entry = {
        "id": str(message.get("id") or _new_id("msg"))[:80],
        "role": role,
        "text": text,
        "at": message.get("at") or utc_now(),
    }
    convos = profile.setdefault("conversations", {})
    if not isinstance(convos, dict):
        convos = {}
        profile["conversations"] = convos
    key = str(user_id)[:80]
    bucket = convos.setdefault(key, [])
    if not isinstance(bucket, list):
        bucket = []
        convos[key] = bucket
    bucket.append(entry)
    convos[key] = bucket[-MESSAGE_LIMIT:]


def thread_for_user(profile, user_id, thread_id=None):
    """Builds the phone Messages thread for one account, or None if empty.

    Isolation rule: a thread is built only from that account's own
    conversation log. Another account's messages can never appear here.
    """
    thread_id = str(thread_id or THREAD_ID)[:80]
    name = profile.get("name") or "" if isinstance(profile, dict) else ""
    messages = []
    for entry in conversation_messages(profile, user_id):
        text = _clean_text(entry.get("text"), 2000)
        if not text:
            continue
        messages.append({
            "id": str(entry.get("id") or _new_id("msg"))[:80],
            "sender": "AGENT" if entry.get("role") == "bot" else "CONTACT",
            "text": text,
            "timestamp": entry.get("at") or utc_now(),
        })
    if not messages:
        return None
    last = messages[-1]
    return {
        "id": thread_id,
        "contactId": thread_id,
        "contactName": name or "The resident",
        "contactRole": THREAD_CONTACT_ROLE,
        "lastMessagePreview": last["text"][:240],
        "updatedAt": last["timestamp"],
        "unreadCount": 0,
        "messages": messages,
    }


def thread_from_profile(profile, thread_id=None, user_id=None):
    """Builds the phone Messages thread. Pass user_id for account isolation."""
    if user_id:
        return thread_for_user(profile, user_id, thread_id)
    return _thread_from_shared(profile, thread_id)


def _thread_from_shared(profile, thread_id=None):
    """Historical shared-log thread (resident memory only, not per-account)."""
    thread_id = str(thread_id or THREAD_ID)[:80]
    name = profile.get("name") or ""
    messages = []
    for entry in profile.get("messages", []) if isinstance(profile, dict) else []:
        text = _clean_text(entry.get("text"), 2000)
        if not text:
            continue
        messages.append({
            "id": str(entry.get("id") or _new_id("msg"))[:80],
            "sender": "AGENT" if entry.get("role") == "bot" else "CONTACT",
            "text": text,
            "timestamp": entry.get("at") or utc_now(),
        })
    if not messages:
        return None
    last = messages[-1]
    return {
        "id": thread_id,
        "contactId": thread_id,
        "contactName": name or "The resident",
        "contactRole": THREAD_CONTACT_ROLE,
        "lastMessagePreview": last["text"][:240],
        "updatedAt": last["timestamp"],
        "unreadCount": 0,
        "messages": messages,
    }


def merge_thread_into_state(state, profile, thread_id=None, user_id=None):
    """Replaces the peer thread inside a phone workspace. Returns True if changed."""
    if not isinstance(state, dict):
        return False
    owner = user_id or state.get("userId")
    thread_id = str(thread_id or THREAD_ID)[:80]
    thread = thread_for_user(profile, owner, thread_id)
    workspace = state.get("phoneWorkspace")
    if not isinstance(workspace, dict):
        if thread is None:
            return False
        workspace = {}
        state["phoneWorkspace"] = workspace
    threads = workspace.get("messagesThreads")
    if not isinstance(threads, list):
        threads = []
    kept = [entry for entry in threads if isinstance(entry, dict) and entry.get("id") != thread_id]
    if thread is not None:
        existing = next((entry for entry in threads if isinstance(entry, dict) and entry.get("id") == thread_id), None)
        if existing == thread and len(kept) == len(threads) - 1:
            return False
        kept.append(thread)
    elif len(kept) == len(threads):
        return False
    workspace["messagesThreads"] = kept
    return True


def public_profile(profile):
    """A safe snapshot for the client; private memories stay server-side."""
    config = normalize_config(profile.get("config"))
    return {
        "name": profile.get("name") or "",
        "createdAt": profile.get("createdAt"),
        "nameChosenAt": profile.get("nameChosenAt"),
        "nameSource": profile.get("nameSource") or "",
        "lastBeatAt": profile.get("lastBeatAt"),
        "nextBeatAt": profile.get("nextBeatAt"),
        "beatCount": int(profile.get("beatCount") or 0),
        "lastError": profile.get("lastError") or "",
        "config": config,
        "systemPrompt": _clean_text(profile.get("systemPrompt"), 4000),
        "memoryCount": len(profile.get("memories") or []),
        "messageCount": len(profile.get("messages") or []),
    }


# ---- Runtime -------------------------------------------------------------

class PeerAgent:
    """Runs one resident peer against a directory and injected callbacks.

    ``chat(system, user, max_tokens) -> str`` is required. ``search(query)``
    returns a list of ``{title, snippet, url}`` dicts. ``clock`` returns an ISO
    timestamp and ``random_source`` is used only for heartbeat jitter.
    """

    def __init__(self, directory, chat, search=None, image_search=None, clock=None,
                 random_source=None, jitter=True, logger=None):
        self.directory = Path(directory)
        self.chat = chat
        self.search = search
        self.image_search = image_search
        self.clock = clock or utc_now
        self.random = random_source or random
        self.jitter = jitter
        self.logger = logger or (lambda _message: None)

    def load(self):
        return load_profile(self.directory)

    def save(self, profile):
        return save_profile(self.directory, profile)

    def now(self):
        return self.clock()

    def schedule_next(self, profile, start=None, interval=None):
        config = normalize_config(profile.get("config"))
        seconds = interval if interval is not None else config["intervalSec"]
        if self.jitter:
            seconds = int(seconds * self.random.uniform(0.9, 1.1))
        seconds = max(MIN_INTERVAL_SEC, min(MAX_INTERVAL_SEC, seconds))
        base = parse_time(start or self.now()) or datetime.now(timezone.utc)
        profile["nextBeatAt"] = _iso(base + timedelta(seconds=seconds))
        return profile["nextBeatAt"]

    def retry_later(self, profile, error, seconds=RETRY_INTERVAL_SEC):
        profile["lastError"] = _clean_text(error, 300)
        self.schedule_next(profile, interval=seconds)
        self.save(profile)

    def _choose_name(self, profile, bot_state):
        bot_name = _bot_name(bot_state)
        system, user = build_name_prompt(bot_name)
        # A provider failure should be retried, not turned into a permanent
        # fallback identity. Only a usable reply with no valid name falls back.
        raw = self.chat(system, user, 32)
        name = sanitize_name(raw)
        source = "chosen"
        if not name:
            name = fallback_name(self.directory)
            source = "fallback"
        profile["name"] = name
        profile["nameChosenAt"] = self.now()
        profile["nameSource"] = source
        remember(profile, "I chose the name %s for myself." % name, kind="identity",
                 at=profile["nameChosenAt"])
        return name

    def _decide(self, profile, bot_state, search_query="", search_results=None, social_context=None,
                image_query="", image_results=None):
        system, user = build_beat_prompt(
            profile, bot_state, search_query, search_results, social_context,
            image_query, image_results,
        )
        config = normalize_config(profile.get("config"))
        raw = self.chat(system, user, config["maxTokens"])
        decision = parse_decision(raw)
        if decision["parse_error"]:
            self.logger("peer returned an unparseable decision")
        return decision

    def _bot_reply(self, profile, bot_state, peer_message):
        system, user = build_bot_reply_prompt(profile, bot_state, peer_message)
        config = normalize_config(profile.get("config"))
        text = self.chat(system, user, max(120, min(400, config["maxTokens"])))
        return _clean_text(text, MAX_MESSAGE_CHARS)

    def run_beat(self, bot_state=None, force=False, social_context=None, user_id=None):
        """Runs one heartbeat. Never performs any action except talking.

        Social decisions are returned to the caller (``andie``/``abay``);
        ``server.py`` executes them against the resident's own ALand identity
        after the beat so this module stays dependency-free.

        ``user_id`` names the account whose companion this conversation belongs
        to. Messages are recorded only in that account's private thread.
        """
        bot_state = bot_state if isinstance(bot_state, dict) else {}
        context = social_context if isinstance(social_context, dict) else {}
        profile = self.load()
        now = self.now()
        profile["lastBeatAt"] = now
        config = normalize_config(profile.get("config"))
        profile["config"] = config
        if not force and not config["enabled"]:
            self.schedule_next(profile, start=now)
            self.save(profile)
            return {"ok": True, "acted": False, "reason": "disabled", "name": profile.get("name") or ""}

        if not profile.get("name"):
            self._choose_name(profile, bot_state)
            # Persist the identity before any other call so a later failure
            # cannot cause a second, different name.
            self.save(profile)

        decision = self._decide(profile, bot_state, social_context=context)
        search_query = ""
        search_results = None
        image_query = ""
        image_results = None
        if decision.get("search") and self.search:
            search_query = decision["search"]
            try:
                search_results = self.search(search_query) or []
            except Exception as error:
                self.logger("peer web search failed: %s" % error)
                search_results = []
        if decision.get("image_search") and self.image_search:
            try:
                image_results = self.image_search(decision["image_search"]) or []
            except Exception as error:
                self.logger("peer image search failed: %s" % error)
                image_results = []
            image_query = decision["image_search"]
        if search_query or image_query:
            decision = self._decide(
                profile, bot_state, search_query, search_results, context,
                image_query, image_results,
            )

        profile["beatCount"] = int(profile.get("beatCount") or 0) + 1
        if decision.get("memory"):
            remember(profile, decision["memory"], kind="thought", at=now)

        if not decision.get("reach_out") or not decision.get("message"):
            profile["lastError"] = ""
            self.schedule_next(profile, start=now)
            self.save(profile)
            return {
                "ok": True, "acted": False, "reason": "quiet",
                "name": profile.get("name") or "", "search": decision.get("search") or "",
                "andie": decision.get("andie") or {},
                "abay": decision.get("abay") or {},
            }

        peer_message = decision["message"]
        owner = str(user_id or (bot_state.get("userId") if isinstance(bot_state, dict) else "") or "").strip()[:80]
        peer_entry = {
            "id": _new_id("msg"),
            "role": "peer",
            "text": peer_message,
            "at": now,
        }
        profile.setdefault("messages", []).append(peer_entry)
        profile["messages"] = profile["messages"][-MESSAGE_LIMIT:]
        if owner:
            record_conversation(profile, owner, peer_entry)
        self.save(profile)

        bot_text = ""
        try:
            bot_text = self._bot_reply(profile, bot_state, peer_message)
        except Exception as error:
            self.logger("peer bot-reply call failed: %s" % error)
            profile["lastError"] = _clean_text("reply failed: %s" % error, 300)
        if bot_text:
            bot_entry = {
                "id": _new_id("msg"),
                "role": "bot",
                "text": bot_text,
                "at": self.now(),
            }
            profile.setdefault("messages", []).append(bot_entry)
            profile["messages"] = profile["messages"][-MESSAGE_LIMIT:]
            if owner:
                record_conversation(profile, owner, bot_entry)
            remember(profile, "%s replied: %s" % (_bot_name(bot_state), bot_text),
                     kind="conversation", at=self.now())
            profile["lastError"] = ""
        self.schedule_next(profile, start=now)
        self.save(profile)
        return {
            "ok": True,
            "acted": True,
            "reason": "reached_out",
            "name": profile.get("name") or "",
            "message": peer_message,
            "reply": bot_text,
            "search": decision.get("search") or "",
            "andie": decision.get("andie") or {},
            "abay": decision.get("abay") or {},
        }
