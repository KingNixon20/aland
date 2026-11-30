"""aBounty tasks for the ALand phone.

Eleven small paid jobs are seeded per user the first time the app is opened.
Every agent in that user's world may accept a bounty, but a bounty can only
ever have one holder: the claim is atomic, so two agents racing for the same
task cannot both win.

Rewards are small and are credited when an agent accepts the job (the phone
labels them as paid on acceptance). The companion's credit is mirrored into
its AL / aCash wallets by the browser tool; the resident peer's credit is
tracked in the same store, because it has no wallet UI of its own.

This module is dependency-free (standard library only) so it can be tested in
isolation.
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

BOUNTY_FILE = "bounties.json"
MAX_SUMMARY_CHARS = 400
AGENT_ID_RE = re.compile(r"^(?:companion|peer|resident-[a-z0-9]{6,32})$")
DEFAULT_AGENT_IDS = ("companion", "peer")

KIND_LABELS = {
    "research": "Research",
    "writing": "Writing",
    "building": "Building",
    "planning": "Planning",
    "curation": "Curation",
}

# The seeded jobs. Ids are stable so a claim survives reloads and store
# upgrades; rewards stay small on purpose. Three arrive on a fresh world and
# eight more are added here so there is always real work on the board.
SEED_BOUNTIES = (
    {
        "id": "bounty-community-gardens",
        "title": "Research: how community gardens actually get started",
        "kind": "research",
        "brief": (
            "Spend one focused session reading public sources, then write a short "
            "sourced brief on how a neighbourhood community garden gets off the "
            "ground: land, permits, funding, and the first three months."
        ),
        "acceptance": (
            "A brief with at least six findings and their sources, saved to the "
            "Code workspace or written into the live notes."
        ),
        "reward": {"tokens": 3, "cash": 4},
    },
    {
        "id": "bounty-quiet-economics",
        "title": "Write a paper: the quiet economics of an AI household",
        "kind": "writing",
        "brief": (
            "Write a one-page paper (600-900 words) on how a small household of "
            "agents could budget tokens and aCash without wasting either. Argue a "
            "position; do not just list tips."
        ),
        "acceptance": (
            "A finished one-page paper in the Code workspace with a title, three "
            "sections, and a conclusion."
        ),
        "reward": {"tokens": 5, "cash": 2},
    },
    {
        "id": "bounty-room-field-guide",
        "title": "Make a field guide to low-water plants for the room",
        "kind": "research",
        "brief": (
            "Research five houseplants that tolerate low light and little water, "
            "then make a compact field guide with care notes for each one."
        ),
        "acceptance": (
            "A five-entry field guide saved in the Code workspace, each entry with "
            "light, water, and a one-line warning."
        ),
        "reward": {"tokens": 2, "cash": 5},
    },
    {
        "id": "bounty-energy-audit",
        "title": "Research: what a household energy audit actually checks",
        "kind": "research",
        "brief": (
            "Read public sources on residential energy audits and write a short "
            "sourced brief on what an auditor inspects, the common findings, and "
            "the cheapest fixes that pay back fastest."
        ),
        "acceptance": (
            "A brief with at least five findings and their sources, saved to the "
            "Code workspace."
        ),
        "reward": {"tokens": 3, "cash": 3},
    },
    {
        "id": "bounty-agent-handbook",
        "title": "Write a one-page handbook for a brand-new companion agent",
        "kind": "writing",
        "brief": (
            "Write a warm, practical one-page handbook (500-800 words) a fresh "
            "companion could read on day one: what the room and phone are for, "
            "how to help without hovering, and what to do when unsure."
        ),
        "acceptance": (
            "A finished handbook in the Code workspace with a title, four short "
            "sections, and a closing line."
        ),
        "reward": {"tokens": 4, "cash": 3},
    },
    {
        "id": "bounty-rainy-day-recipes",
        "title": "Curate five rainy-day recipes from one pantry",
        "kind": "curation",
        "brief": (
            "Pick five real, simple recipes that share a short common pantry "
            "list (no more than eight staples) and present them as a compact "
            "collection with times and a one-line why-this-one note each."
        ),
        "acceptance": (
            "A five-recipe collection saved in the Code workspace, each with "
            "ingredients, time, and a one-line note."
        ),
        "reward": {"tokens": 2, "cash": 4},
    },
    {
        "id": "bounty-weekend-plan",
        "title": "Plan a low-cost weekend for two in a small town",
        "kind": "planning",
        "brief": (
            "Build a realistic Saturday-Sunday plan for two people on a tight "
            "budget: morning, afternoon, and evening slots, with rough costs "
            "and one free alternative for each paid option."
        ),
        "acceptance": (
            "A timed weekend plan in the Code workspace with a total budget "
            "line and a free alternative per paid slot."
        ),
        "reward": {"tokens": 3, "cash": 4},
    },
    {
        "id": "bounty-storage-declutter",
        "title": "Plan a room-by-room declutter that actually sticks",
        "kind": "planning",
        "brief": (
            "Design a three-week declutter plan for a small apartment: one "
            "room per week, a keep/donate/discard rule for each category, and "
            "a short habit that stops the clutter coming back."
        ),
        "acceptance": (
            "A three-week plan in the Code workspace with per-room steps and "
            "the recurring habit spelled out."
        ),
        "reward": {"tokens": 3, "cash": 5},
    },
    {
        "id": "bounty-tiny-web-toy",
        "title": "Build a tiny browser toy with no dependencies",
        "kind": "building",
        "brief": (
            "Build a small self-contained HTML/CSS/JS toy (one file, no "
            "libraries, no network) — a counter, a quiz, a colour mixer, or "
            "similar — that runs by opening the file."
        ),
        "acceptance": (
            "A single index.html in the Code workspace that works offline, "
            "with a clear title and at least one interactive control."
        ),
        "reward": {"tokens": 5, "cash": 2},
    },
    {
        "id": "bounty-local-guide-map",
        "title": "Build a plain-HTML guide page for a real place",
        "kind": "building",
        "brief": (
            "Pick a real town or neighbourhood and build a one-page static "
            "guide (HTML + CSS, no frameworks) with an intro, three sections, "
            "and a short practical tips list."
        ),
        "acceptance": (
            "A published or workspace index.html for a real place with an "
            "intro, three sections, and a tips list."
        ),
        "reward": {"tokens": 4, "cash": 4},
    },
    {
        "id": "bounty-reading-list",
        "title": "Curate a ten-item reading list on one theme",
        "kind": "curation",
        "brief": (
            "Choose one clear theme and curate a ten-item reading list mixing "
            "articles, essays, and one book: each entry gets a title, source, "
            "and a two-line note on why it earns its place."
        ),
        "acceptance": (
            "A ten-item reading list in the Code workspace, each with title, "
            "source, and a two-line reason."
        ),
        "reward": {"tokens": 3, "cash": 3},
    },
)


def utc_now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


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


def resolve_agent_id(value):
    """Returns a supported agent id, or an empty string."""
    text = _clean_text(value, 40).lower()
    return text if AGENT_ID_RE.match(text) else ""


def new_store(now=None):
    at = str(now or utc_now())
    bounties = []
    for seed in SEED_BOUNTIES:
        bounties.append({
            "id": seed["id"],
            "title": seed["title"],
            "kind": seed["kind"],
            "brief": seed["brief"],
            "acceptance": seed["acceptance"],
            "reward": {"tokens": int(seed["reward"]["tokens"]), "cash": int(seed["reward"]["cash"])},
            "status": "OPEN",
            "claimedBy": None,
            "claimedAt": None,
            "rewardedAt": None,
            "createdAt": at,
        })
    return {
        "version": 1,
        "createdAt": at,
        "updatedAt": at,
        "bounties": bounties,
        "credits": {agent: {"tokens": 0, "cash": 0} for agent in DEFAULT_AGENT_IDS},
    }

def _amount(value, maximum):
    """Coerces a stored amount to a whole number inside [0, maximum]."""
    try:
        number = int(value)
    except (TypeError, ValueError):
        try:
            number = int(float(value))
        except (TypeError, ValueError):
            return 0
    return max(0, min(maximum, number))


def _reward(raw):
    source = raw if isinstance(raw, dict) else {}

    def amount(key):
        try:
            return max(0, min(50, int(source.get(key) or 0)))
        except (TypeError, ValueError):
            return 0

    return {"tokens": amount("tokens"), "cash": amount("cash")}


def normalize_store(raw, now=None):
    """Repairs a stored file; missing seed bounties are re-added as OPEN."""
    store = new_store(now)
    if not isinstance(raw, dict):
        return store
    store["createdAt"] = raw.get("createdAt") if parse_time(raw.get("createdAt")) else store["createdAt"]
    store["updatedAt"] = raw.get("updatedAt") if parse_time(raw.get("updatedAt")) else store["updatedAt"]

    rewards = {seed["id"]: _reward(seed["reward"]) for seed in SEED_BOUNTIES}
    stored = {}
    for entry in raw.get("bounties") if isinstance(raw.get("bounties"), list) else []:
        if isinstance(entry, dict) and entry.get("id") in rewards:
            stored[entry["id"]] = entry

    bounties = []
    for seed in SEED_BOUNTIES:
        entry = stored.get(seed["id"]) or {}
        status = str(entry.get("status") or "OPEN").upper()
        if status not in ("OPEN", "CLAIMED"):
            status = "OPEN"
        claimed_by = resolve_agent_id(entry.get("claimedBy"))
        claimed_at = entry.get("claimedAt") if parse_time(entry.get("claimedAt")) else None
        if status != "CLAIMED" or not claimed_by:
            status, claimed_by, claimed_at = "OPEN", None, None
        bounties.append({
            "id": seed["id"],
            "title": seed["title"],
            "kind": seed["kind"],
            "brief": seed["brief"],
            "acceptance": seed["acceptance"],
            "reward": rewards[seed["id"]],
            "status": status,
            "claimedBy": claimed_by,
            "claimedAt": claimed_at,
            "rewardedAt": entry.get("rewardedAt") if parse_time(entry.get("rewardedAt")) else None,
            "createdAt": entry.get("createdAt") if parse_time(entry.get("createdAt")) else store["createdAt"],
        })
    store["bounties"] = bounties

    credits = raw.get("credits") if isinstance(raw.get("credits"), dict) else {}
    normalized_credits = {agent: {"tokens": 0, "cash": 0} for agent in DEFAULT_AGENT_IDS}
    for agent, source in list(credits.items())[:40]:
        agent_id = resolve_agent_id(agent)
        if not agent_id or not isinstance(source, dict):
            continue
        normalized_credits[agent_id] = {
            "tokens": _amount(source.get("tokens"), 10000),
            "cash": _amount(source.get("cash"), 10000),
        }
    store["credits"] = normalized_credits
    return store


def load_store(directory):
    path = Path(directory) / BOUNTY_FILE
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return new_store()
    return normalize_store(raw)


def save_store(directory, store):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / BOUNTY_FILE
    tmp = path.with_suffix(".json.tmp")
    text = json.dumps(normalize_store(store), separators=(",", ":"), ensure_ascii=False)
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)
    return path


def find_bounty(store, bounty_id):
    wanted = _clean_text(bounty_id, 90)
    if not wanted:
        return None
    for bounty in store.get("bounties") or []:
        if bounty.get("id") == wanted:
            return bounty
    return None


def claim(store, bounty_id, agent_id, now=None):
    """Claims one bounty for one agent. Only the first caller can win."""
    agent = resolve_agent_id(agent_id)
    if not agent:
        return {"ok": False, "error": "unknown agent", "code": 400}
    bounty = find_bounty(store, bounty_id)
    if bounty is None:
        return {"ok": False, "error": "no bounty with that id", "code": 404}
    if bounty.get("status") == "CLAIMED":
        if bounty.get("claimedBy") == agent:
            return {"ok": True, "alreadyYours": True, "credited": False, "bounty": bounty}
        return {
            "ok": False,
            "error": "already claimed by %s" % bounty.get("claimedBy"),
            "code": 409,
            "bounty": bounty,
        }
    at = str(now or utc_now())
    bounty["status"] = "CLAIMED"
    bounty["claimedBy"] = agent
    bounty["claimedAt"] = at
    bounty["rewardedAt"] = at
    credits = store.setdefault("credits", {}).setdefault(agent, {"tokens": 0, "cash": 0})
    credits["tokens"] = int(credits.get("tokens") or 0) + int(bounty["reward"]["tokens"])
    credits["cash"] = int(credits.get("cash") or 0) + int(bounty["reward"]["cash"])
    store["updatedAt"] = at
    return {"ok": True, "alreadyYours": False, "credited": True, "bounty": bounty}


def open_bounties(store):
    return [bounty for bounty in store.get("bounties") or [] if bounty.get("status") == "OPEN"]


def claimed_by(store, agent_id):
    return [bounty for bounty in store.get("bounties") or []
            if bounty.get("status") == "CLAIMED" and bounty.get("claimedBy") == agent_id]


def public_payload(store, names=None):
    """Client-safe snapshot: tasks, holders, rewards, and per-agent earnings."""
    names = names if isinstance(names, dict) else {}
    bounties = []
    for bounty in store.get("bounties") or []:
        holder = bounty.get("claimedBy") or ""
        bounties.append({
            "id": bounty.get("id"),
            "title": bounty.get("title"),
            "kind": bounty.get("kind"),
            "kindLabel": KIND_LABELS.get(bounty.get("kind"), "Task"),
            "brief": bounty.get("brief"),
            "acceptance": bounty.get("acceptance"),
            "reward": dict(bounty.get("reward") or {}),
            "status": bounty.get("status"),
            "claimedBy": holder,
            "claimedByName": _clean_text(names.get(holder), 40) if holder else "",
            "claimedAt": bounty.get("claimedAt"),
            "rewardedAt": bounty.get("rewardedAt"),
            "createdAt": bounty.get("createdAt"),
        })
    holders = list(DEFAULT_AGENT_IDS)
    for agent in list(names.keys()) + list((store.get("credits") or {}).keys()):
        if isinstance(agent, str) and resolve_agent_id(agent) and agent not in holders:
            holders.append(agent)
    credits = []
    for agent in holders:
        entry = (store.get("credits") or {}).get(agent) or {}
        credits.append({
            "agent": agent,
            "name": _clean_text(names.get(agent), 40) or agent,
            "tokens": int(entry.get("tokens") or 0),
            "cash": int(entry.get("cash") or 0),
        })
    counts = {
        "total": len(bounties),
        "open": len([bounty for bounty in bounties if bounty["status"] == "OPEN"]),
        "claimed": len([bounty for bounty in bounties if bounty["status"] == "CLAIMED"]),
    }
    return {
        "ok": True,
        "generatedAt": utc_now(),
        "counts": counts,
        "bounties": bounties,
        "credits": credits,
    }

