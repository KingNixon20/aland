"""Autonomous resident agents for the one shared ALand world.

Every account sees the same roster. The original resident keeps its historic
home at ``<world root>/peer_agent.json`` (agent id ``peer``, phone thread
``peer-agent``) so existing worlds keep their identity, memories, and thread.

Additional residents live in
``<world root>/residents/<agent id>/peer_agent.json`` and use their agent id
as the phone thread id. The companion on the phone is not stored here: it is
each human's own agent and is never added or removed from this roster.

Every resident runs the unchanged ``peer_agent.PeerAgent`` runtime against its
own directory, so identities, memories, and conversations stay isolated.
"""
from __future__ import annotations

import re
import secrets
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path

import peer_agent

RESIDENTS_DIR = "residents"
LEGACY_ID = "peer"
AGENT_ID_RE = re.compile(r"^resident-[a-z0-9]{6,32}$")
NAME_CHARS = 24


def thread_id(agent_id):
    """The phone Messages thread that carries this resident's conversation."""
    return peer_agent.THREAD_ID if agent_id == LEGACY_ID else str(agent_id or "")[:80]


def is_resident_thread(value):
    """True for thread ids owned by a resident agent (never the companion's)."""
    text = str(value or "")
    return text == peer_agent.THREAD_ID or bool(AGENT_ID_RE.match(text))


def valid_id(agent_id):
    return agent_id == LEGACY_ID or bool(AGENT_ID_RE.match(str(agent_id or "")))


def directory(user_root, agent_id):
    root = Path(user_root)
    if agent_id == LEGACY_ID:
        return root
    if not AGENT_ID_RE.match(str(agent_id or "")):
        raise ValueError("invalid resident agent id")
    return root / RESIDENTS_DIR / agent_id


def exists(user_root, agent_id):
    if not valid_id(agent_id):
        return False
    return (directory(user_root, agent_id) / peer_agent.PEER_FILE).is_file()


def list_ids(user_root):
    """Resident ids in this world, legacy first, then creation order."""
    root = Path(user_root)
    ids = []
    if (root / peer_agent.PEER_FILE).is_file():
        ids.append(LEGACY_ID)
    base = root / RESIDENTS_DIR
    if base.is_dir():
        for child in sorted(base.iterdir()):
            if child.is_dir() and AGENT_ID_RE.match(child.name) and (child / peer_agent.PEER_FILE).is_file():
                ids.append(child.name)
    return ids


def load(user_root, agent_id):
    if not exists(user_root, agent_id):
        return peer_agent.new_profile()
    return peer_agent.load_profile(directory(user_root, agent_id))


def save(user_root, agent_id, profile):
    return peer_agent.save_profile(directory(user_root, agent_id), profile)


def ensure_legacy(user_root):
    """Gives a fresh world its first resident (the historic peer profile)."""
    if exists(user_root, LEGACY_ID):
        return load(user_root, LEGACY_ID)
    profile = peer_agent.new_profile()
    profile["nextBeatAt"] = _next_beat_at(peer_agent.utc_now(), peer_agent.DEFAULT_INTERVAL_SEC)
    save(user_root, LEGACY_ID, profile)
    return profile


def _next_new_id(user_root):
    for _attempt in range(8):
        agent_id = "resident-" + secrets.token_hex(4)
        if not exists(user_root, agent_id):
            return agent_id
    raise ValueError("could not allocate a resident id")


def create(user_root, options=None, owner_id=""):
    """Creates one resident. Returns (agent_id, profile).

    There is no cap: a world can add as many autonomous agents as its machine
    can keep up with. Each one has its own isolated profile directory.
    ``owner_id`` is the creating account; those residents are removed with the
    account on zero-state reset or delete.
    """
    options = options if isinstance(options, dict) else {}
    agent_id = _next_new_id(user_root)
    now = peer_agent.utc_now()
    profile = peer_agent.new_profile(now)
    name = peer_agent.sanitize_name(options.get("name"))[:NAME_CHARS] if options.get("name") else ""
    if name:
        profile["name"] = name
        profile["nameChosenAt"] = now
        profile["nameSource"] = "human"
        peer_agent.remember(profile, "The human named me %s." % name, kind="identity", at=now)
    profile["config"] = peer_agent.normalize_config({
        key: options[key]
        for key in ("enabled", "intervalSec", "interval_sec", "maxTokens", "max_tokens", "model")
        if key in options
    })
    if "systemPrompt" in options or "system_prompt" in options:
        raw_prompt = options.get("systemPrompt", options.get("system_prompt"))
        text = "" if raw_prompt is None else str(raw_prompt).replace("\r\n", "\n").strip()[:4000]
        profile["systemPrompt"] = text
    owner = str(owner_id or "").strip()[:64]
    if owner:
        profile["createdBy"] = owner
    profile["nextBeatAt"] = now
    save(user_root, agent_id, profile)
    return agent_id, profile


def _next_beat_at(now, interval_sec):
    base = peer_agent.parse_time(now) or datetime.now(timezone.utc)
    seconds = max(peer_agent.MIN_INTERVAL_SEC, min(peer_agent.MAX_INTERVAL_SEC, int(interval_sec)))
    return (base + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def update(user_root, agent_id, options):
    """Edits one resident's name/config. Returns the saved profile."""
    if not exists(user_root, agent_id):
        raise ValueError("no autonomous agent with that id")
    options = options if isinstance(options, dict) else {}
    profile = load(user_root, agent_id)
    now = peer_agent.utc_now()

    if "name" in options:
        name = peer_agent.sanitize_name(options.get("name"))[:NAME_CHARS]
        if name:
            if profile.get("name") != name:
                profile["name"] = name
                profile["nameChosenAt"] = profile.get("nameChosenAt") or now
                profile["nameSource"] = "human"
        elif options.get("name") == "":
            profile["name"] = ""
            profile["nameChosenAt"] = None
            profile["nameSource"] = ""

    previous = peer_agent.normalize_config(profile.get("config"))
    requested = {}
    for key in ("enabled", "intervalSec", "interval_sec", "maxTokens", "max_tokens", "model"):
        if key in options:
            requested[key] = options[key]
    config = peer_agent.normalize_config({**previous, **requested})
    profile["config"] = config

    if "systemPrompt" in options or "system_prompt" in options:
        raw_prompt = options.get("systemPrompt", options.get("system_prompt"))
        if raw_prompt is None:
            profile["systemPrompt"] = ""
        else:
            text = str(raw_prompt).replace("\r\n", "\n").strip()
            if len(text) > 4000:
                text = text[:4000]
            profile["systemPrompt"] = text

    if config["enabled"] and not previous["enabled"]:
        profile["nextBeatAt"] = now
        profile["lastError"] = ""
    elif "intervalSec" in requested or "interval_sec" in requested:
        profile["nextBeatAt"] = _next_beat_at(now, config["intervalSec"])
    save(user_root, agent_id, profile)
    return profile


def list_owned_ids(user_root, owner_id):
    """Resident ids created by ``owner_id``. Unowned/world agents are excluded."""
    owner = str(owner_id or "").strip()
    if not owner:
        return []
    owned = []
    for agent_id in list_ids(user_root):
        profile = load(user_root, agent_id)
        if str(profile.get("createdBy") or "").strip() == owner:
            owned.append(agent_id)
    return owned


def delete(user_root, agent_id):
    """Removes one resident's profile, memories, and conversation."""
    if not valid_id(agent_id):
        raise ValueError("invalid resident agent id")
    if agent_id == LEGACY_ID:
        path = Path(user_root) / peer_agent.PEER_FILE
        if not path.is_file():
            raise ValueError("no autonomous agent with that id")
        path.unlink(missing_ok=True)
        return True
    target = directory(user_root, agent_id)
    if not (target / peer_agent.PEER_FILE).is_file():
        raise ValueError("no autonomous agent with that id")
    shutil.rmtree(target)
    return True

