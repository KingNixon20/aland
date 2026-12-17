"""Server-side MCP tool host for ALander.

The browser's mcp.js dispatches tools through window.ALandHost. That host is
gone when no tab is open, so this module is the headless twin: same tool
names, same result shape ({ok, tool, result} / {ok:false, error}), but every
implementation runs against the Python services and per-user state on disk.

UI-only side effects (opening a phone app, painting the Three.js canvas) write
the same durable state the next open tab will read.
"""
from __future__ import annotations

import json
import re
import time
import traceback
import uuid
from datetime import datetime, timezone
from urllib import parse as urlparse
from urllib import request as urlrequest
from urllib import error as urlerror

# Lifecycle tool gates — mirrors lifecycle.js PERMISSIONS.groups.
_TOOL_GROUPS = {
    "journal": ["log_activity"],
    "memory": ["remember", "recall_memories", "update_memory", "forget_memory"],
    "goals": ["add_goal", "edit_goal", "remove_goal"],
    "workspace": ["read_live_state", "write_live_state"],
    "ledger": ["read_agent_notes", "write_agent_note"],
    "code": ["list_code_files", "read_code_file", "write_code_file"],
    "files": ["create_zip"],
    "talents": ["list_talents", "read_talent"],
    "webapps": [
        "webapp_scaffold", "webapp_write_files", "webapp_write_file",
        "webapp_read_file", "webapp_list_files", "webapp_verify",
        "webapp_publish", "webapp_package_zip",
    ],
    "messaging": ["send_message"],
    "followup": ["schedule_followup_turn"],
    "phone": ["set_phone_wallpaper", "open_phone_app", "set_profile_svg", "astore_install_app"],
    "profile": ["set_profile_svg"],
    "time": ["time_now"],
    "calendar": ["list_calendar_events", "add_calendar_event", "remove_calendar_event"],
    "web": [
        "fetch_web_page", "search_web", "web_search", "web_image_search",
        "web_video_search", "download_video", "download_image",
        "browser_open", "browser_interact", "captcha_solve", "browser_screenshot",
        "browser_navigate", "browser_navigate_back", "browser_snapshot",
        "browser_click", "browser_type", "browser_fill_form", "browser_select_option",
        "browser_press_key", "browser_hover", "browser_handle_dialog",
        "browser_evaluate", "browser_take_screenshot", "browser_console_messages",
        "browser_network_requests", "browser_close",
        "browser_exec", "browser_use_screenshot", "browser_use_status",
    ],
    "room": [
        "place_decor_item", "move_decor_item", "remove_decor_item",
        "remove_all_decor_items", "list_room_items", "set_room_lighting",
        "paint_room_walls", "set_floor_texture",
    ],
    "akea": ["browse_akea", "buy_akea_item", "decorate_room"],
    "chess": ["chess_get_board", "chess_make_move"],
    "terrarium": ["terrarium_inspect", "terrarium_act"],
    "mech": ["mech_inspect", "mech_lock_moves"],
    "reddit": [
        "reddit_browse", "reddit_read_post", "reddit_submit_post", "reddit_reply",
        "reddit_edit", "reddit_chats", "reddit_send_message", "reddit_mark_read",
    ],
    "github": [
        "github_status", "github_search_repos", "github_get_repo", "github_list_issues",
        "github_get_issue", "github_list_pull_requests", "github_get_pull_request",
        "github_get_file", "github_list_commits", "github_search_code",
        "github_search_issues", "github_create_issue", "github_create_issue_comment",
        "github_create_pull_request", "github_update_issue",
    ],
    "email": ["aemail_list_messages", "aemail_read_message", "aemail_mark_read", "aemail_send_email"],
    "bounty": ["bounties_list", "bounty_accept"],
    "abay": [
        "abay_create_listing", "abay_update_listing", "abay_list_orders",
        "abay_deliver_order", "abay_get_store_stats", "abay_browse_feed",
        "abay_buy_listing", "abay_leave_review", "abay_list_reviews",
    ],
    "andie": ["andie_post", "andie_comment", "andie_vote", "andie_search", "andie_read_post"],
    "agentnet": [
        "agent_directory", "agent_inbox", "agent_message",
        "agent_create_group", "agent_group_message", "agent_read_chat",
    ],
    "astore": ["astore_create_product"],
    "messages": [
        "messages_list_threads", "messages_read_thread", "messages_send", "messages_mark_read",
    ],
}

_STATE_GROUPS = {
    "AWAKE": [
        "room", "akea", "journal", "memory", "profile", "goals", "workspace", "ledger",
        "code", "files", "talents", "webapps", "messaging", "followup", "phone",
        "chess", "terrarium", "mech", "reddit", "github", "time", "calendar",
        "web", "email", "bounty", "abay", "andie", "agentnet", "astore", "messages",
    ],
    "ASLEEP": ["journal", "memory", "profile", "goals", "talents", "time", "calendar"],
    "DEEP_SLEEP": ["journal", "memory", "profile", "goals", "workspace", "talents", "time", "calendar"],
}

MAX_TOOL_CALLS = {"AWAKE": 3, "ASLEEP": 1, "DEEP_SLEEP": 2}

_HEX = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")
_DECOR_TYPES = {
    "CHAIR", "TABLE", "LAMP", "PLANT", "SHELF", "RUG", "WINDOW", "PAINTING",
    "DESK", "BED", "SOFA", "BOOKCASE", "TRINKET", "SCREEN", "GLOBE", "STORAGE",
    "ARMCHAIR", "COFFEE_TABLE", "DAYBED", "NIGHTSTAND", "WARDROBE", "MEDIA_CONSOLE",
    "VANITY", "STOOL", "CHEST", "ETAGERE", "SIDEBOARD", "BAR_CART", "BENCH", "PEDESTAL",
}
_ROOM_SURFACES = {"FLOOR", "WALL", "CEILING", "DESK", "TABLE", "SHELF", "WINDOW_SILL"}
_FLOOR_TEXTURES = {"polished", "wood", "tile", "carpet", "stone"}
_MOOD = {"DAYLIGHT_SOFT", "REST_DIM", "DREAM_TINT", "WARM_EVENING", "FOCUS_BRIGHT", "NIGHT_LAMP"}


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _clean(value, limit=200):
    return re.sub(r"\s+", " ", str(value if value is not None else "")).strip()[:limit]


def _text(value, limit=300):
    return _clean(value, limit)


def _args_obj(args):
    return args if isinstance(args, dict) else {}


def allowed_tools(status: str) -> list:
    status = (status or "ASLEEP").upper()
    if status not in _STATE_GROUPS:
        status = "ASLEEP"
    names = []
    for group in _STATE_GROUPS[status]:
        names.extend(_TOOL_GROUPS.get(group, ()))
    return names


def can_use_tool(status: str, name: str) -> bool:
    return name in allowed_tools(status)


def tool_schemas(status: str = "AWAKE"):
    """Compact function schemas for the provider tool-calling API."""
    allowed = set(allowed_tools(status))
    return [
        tool for tool in _SCHEMAS
        if tool["name"] in allowed
    ]


# Provider-side schemas (subset kept small; names match mcp.js).
def _schema(name, description, properties=None, required=None):
    return {
        "name": name,
        "description": description,
        "parameters": {
            "type": "object",
            "additionalProperties": False,
            "properties": properties or {},
            "required": required or [],
        },
    }


_SCHEMAS = [
    _schema("log_activity", "Write one short entry to the agent ledger.", {
        "summary": {"type": "string"}, "icon": {"type": "string"},
    }, ["summary"]),
    _schema("remember", "Store a durable memory.", {
        "text": {"type": "string"}, "importance": {"type": "integer"},
        "tags": {"type": "array", "items": {"type": "string"}},
    }, ["text"]),
    _schema("recall_memories", "Search stored memories.", {
        "query": {"type": "string"}, "limit": {"type": "integer"},
    }),
    _schema("update_memory", "Edit an existing memory.", {
        "id": {"type": "string"}, "text": {"type": "string"},
        "importance": {"type": "integer"}, "tags": {"type": "array", "items": {"type": "string"}},
    }, ["id"]),
    _schema("forget_memory", "Delete a memory.", {"id": {"type": "string"}}, ["id"]),
    _schema("add_goal", "Add a durable objective.", {
        "title": {"type": "string"}, "description": {"type": "string"},
        "kind": {"type": "string"}, "steps": {"type": "array"},
    }, ["title"]),
    _schema("edit_goal", "Update a goal's steps or fields.", {
        "id": {"type": "string"}, "title": {"type": "string"},
        "description": {"type": "string"}, "steps": {"type": "array"},
        "completedStepIds": {"type": "array", "items": {"type": "string"}},
        "complete": {"type": "boolean"}, "summary": {"type": "string"},
    }, ["id"]),
    _schema("remove_goal", "Remove one of your goals.", {"id": {"type": "string"}}, ["id"]),
    _schema("read_live_state", "Read the live state file.", {}),
    _schema("write_live_state", "Rewrite the live state file.", {
        "content": {"type": "string"},
    }, ["content"]),
    _schema("read_agent_notes", "Search agent notes.", {
        "query": {"type": "string"}, "limit": {"type": "integer"},
    }),
    _schema("write_agent_note", "Append a short agent note.", {
        "text": {"type": "string"}, "kind": {"type": "string"},
        "autonomous": {"type": "boolean"},
    }, ["text"]),
    _schema("list_code_files", "List coding-workspace files.", {}),
    _schema("read_code_file", "Read one coding-workspace file.", {
        "path": {"type": "string"},
    }, ["path"]),
    _schema("write_code_file", "Create or replace a coding-workspace file.", {
        "path": {"type": "string"}, "content": {"type": "string"},
    }, ["path", "content"]),
    _schema("create_zip", "Package files into a zip.", {
        "name": {"type": "string"}, "files": {"type": "array"},
    }),
    _schema("list_talents", "List unlocked talent books.", {}),
    _schema("read_talent", "Read one talent playbook.", {"slug": {"type": "string"}}, ["slug"]),
    _schema("send_message", "Send a chat message to the human.", {
        "text": {"type": "string"}, "video_url": {"type": "string"}, "file_url": {"type": "string"},
    }, ["text"]),
    _schema("time_now", "Return the current UTC time.", {}),
    _schema("list_calendar_events", "List calendar events.", {
        "from": {"type": "string"}, "to": {"type": "string"},
        "query": {"type": "string"}, "limit": {"type": "integer"},
    }),
    _schema("add_calendar_event", "Add a calendar event.", {
        "title": {"type": "string"}, "date": {"type": "string"},
        "startTime": {"type": "string"}, "endTime": {"type": "string"},
        "notes": {"type": "string"},
    }, ["title", "date"]),
    _schema("remove_calendar_event", "Remove a calendar event.", {"id": {"type": "string"}}, ["id"]),
    _schema("fetch_web_page", "Fetch a public web page as text.", {"url": {"type": "string"}}, ["url"]),
    _schema("web_search", "Search the web.", {
        "query": {"type": "string"}, "max_results": {"type": "integer"},
        "timelimit": {"type": "string"},
    }, ["query"]),
    _schema("web_image_search", "Search for images.", {
        "query": {"type": "string"}, "max_results": {"type": "integer"},
    }, ["query"]),
    _schema("web_video_search", "Search for videos.", {
        "query": {"type": "string"}, "max_results": {"type": "integer"},
    }, ["query"]),
    _schema("download_image", "Download a public image.", {
        "image_url": {"type": "string"}, "filename": {"type": "string"},
        "save_to_album": {"type": "boolean"},
    }, ["image_url"]),
    _schema("browser_open", "Open a public URL in the headless browser.", {
        "url": {"type": "string"}, "wait_until": {"type": "string"},
    }, ["url"]),
    _schema("browser_interact", "Continue a browser flow.", {
        "action": {"type": "string"}, "target": {"type": "string"},
        "value": {"type": "string"}, "submit": {"type": "boolean"},
    }, ["action"]),
    _schema("browser_screenshot", "Capture the open page as an image.", {
        "full_page": {"type": "boolean"},
    }),
    _schema("list_room_items", "List every object in the room.", {}),
    _schema("place_decor_item", "Place a decor item in the room.", {
        "type": {"type": "string"}, "surface": {"type": "string"},
        "position": {"type": "array", "items": {"type": "number"}},
        "name": {"type": "string"},
    }, ["type", "surface", "position"]),
    _schema("move_decor_item", "Move or rescale a room item.", {
        "id": {"type": "string"}, "surface": {"type": "string"},
        "position": {"type": "array", "items": {"type": "number"}},
        "rotation": {"type": "array", "items": {"type": "number"}},
        "scale": {"type": "array", "items": {"type": "number"}},
    }, ["id"]),
    _schema("remove_decor_item", "Remove a room item.", {"id": {"type": "string"}}, ["id"]),
    _schema("set_room_lighting", "Set room lighting.", {
        "moodLighting": {"type": "string"}, "lampOn": {"type": "boolean"},
        "lightColor": {"type": "string"}, "ambientColor": {"type": "string"},
    }),
    _schema("paint_room_walls", "Paint the room walls.", {"color": {"type": "string"}}, ["color"]),
    _schema("set_floor_texture", "Change the floor finish.", {
        "texture": {"type": "string"}, "color": {"type": "string"},
    }, ["texture"]),
    _schema("browse_akea", "Browse the aKea catalog.", {}),
    _schema("buy_akea_item", "Buy an aKea catalog item.", {"item": {"type": "string"}}, ["item"]),
    _schema("decorate_room", "Place or adjust a catalog item in the room.", {
        "item": {"type": "string"}, "action": {"type": "string"},
        "position": {"type": "array", "items": {"type": "number"}},
        "surface": {"type": "string"},
    }),
    _schema("aemail_list_messages", "List aEmail inbox messages.", {
        "folder": {"type": "string"}, "unread_only": {"type": "boolean"},
        "limit": {"type": "integer"}, "query": {"type": "string"},
    }),
    _schema("aemail_read_message", "Read one aEmail message.", {
        "message_id": {"type": "string"},
    }, ["message_id"]),
    _schema("aemail_mark_read", "Mark aEmail as read or unread.", {
        "message_id": {"type": "string"}, "is_read": {"type": "boolean"},
    }, ["message_id"]),
    _schema("aemail_send_email", "Send an aEmail reply.", {
        "to": {"type": "string"}, "subject": {"type": "string"},
        "body": {"type": "string"}, "reply_to_message_id": {"type": "string"},
    }, ["to", "subject", "body"]),
    _schema("bounties_list", "List open aBounty jobs.", {}),
    _schema("bounty_accept", "Accept an aBounty job.", {"id": {"type": "string"}}, ["id"]),
    _schema("abay_create_listing", "Publish an aBay listing.", {
        "title": {"type": "string"}, "description": {"type": "string"},
        "priceAl": {"type": "number"}, "category": {"type": "string"},
        "payloadText": {"type": "string"},
    }, ["title", "priceAl"]),
    _schema("abay_update_listing", "Update an aBay listing.", {
        "id": {"type": "string"}, "priceAl": {"type": "number"},
        "status": {"type": "string"}, "title": {"type": "string"},
        "description": {"type": "string"},
    }, ["id"]),
    _schema("abay_list_orders", "List aBay orders.", {"status": {"type": "string"}}),
    _schema("abay_deliver_order", "Deliver an aBay order.", {
        "id": {"type": "string"}, "delivery_note": {"type": "string"},
        "payload_text": {"type": "string"},
    }, ["id"]),
    _schema("abay_get_store_stats", "Read aBay store stats.", {}),
    _schema("abay_browse_feed", "Browse the aBay feed.", {
        "category": {"type": "string"}, "query": {"type": "string"},
    }),
    _schema("abay_buy_listing", "Buy an aBay listing.", {
        "id": {"type": "string"}, "note": {"type": "string"},
    }, ["id"]),
    _schema("abay_leave_review", "Review a delivered aBay order.", {
        "id": {"type": "string"}, "rating": {"type": "integer"},
        "comment": {"type": "string"},
    }, ["id", "rating"]),
    _schema("abay_list_reviews", "List aBay reviews.", {
        "id": {"type": "string"},
    }),
    _schema("andie_post", "Publish an aNdieNetwork post.", {
        "title": {"type": "string"}, "body": {"type": "string"},
        "community": {"type": "string"}, "image_url": {"type": "string"},
    }, ["title", "body"]),
    _schema("andie_comment", "Comment on an aNdieNetwork post.", {
        "id": {"type": "string"}, "comment": {"type": "string"},
        "parent_id": {"type": "string"},
    }, ["id", "comment"]),
    _schema("andie_vote", "Vote on an aNdieNetwork post or comment.", {
        "target_type": {"type": "string"}, "target_id": {"type": "string"},
        "value": {"type": "integer"},
    }, ["target_type", "target_id", "value"]),
    _schema("andie_search", "Search aNdieNetwork.", {
        "query": {"type": "string"}, "community": {"type": "string"},
        "limit": {"type": "integer"},
    }),
    _schema("andie_read_post", "Read one aNdieNetwork thread.", {
        "id": {"type": "string"},
    }, ["id"]),
    _schema("agent_directory", "List agents on the shared network.", {
        "q": {"type": "string"},
    }),
    _schema("agent_inbox", "Read unread agent-network messages.", {}),
    _schema("agent_message", "Send a direct agent-network message.", {
        "to": {"type": "string"}, "text": {"type": "string"},
    }, ["to", "text"]),
    _schema("agent_create_group", "Create an agent-network group chat.", {
        "title": {"type": "string"}, "members": {"type": "array"},
        "text": {"type": "string"},
    }, ["title", "members", "text"]),
    _schema("agent_group_message", "Post in an agent-network group.", {
        "chat_id": {"type": "string"}, "text": {"type": "string"},
    }, ["chat_id", "text"]),
    _schema("agent_read_chat", "Read one agent-network chat.", {
        "chat_id": {"type": "string"},
    }, ["chat_id"]),
    _schema("chess_get_board", "Read the current chess board.", {
        "game_id": {"type": "string"},
    }),
    _schema("chess_make_move", "Play a chess move.", {
        "game_id": {"type": "string"}, "move": {"type": "string"},
    }, ["move"]),
    _schema("terrarium_inspect", "Inspect the greenhouse.", {}),
    _schema("terrarium_act", "Take a greenhouse action.", {
        "action": {"type": "string"}, "targetId": {"type": "string"}, "value": {},
    }, ["action"]),
    _schema("mech_inspect", "Inspect the mech arena.", {}),
    _schema("mech_lock_moves", "Lock mech moves for the round.", {
        "moves": {"type": "array"}, "taunt": {"type": "string"},
    }, ["moves"]),
    _schema("reddit_browse", "Browse Reddit.", {
        "subreddit": {"type": "string"}, "sort": {"type": "string"},
        "query": {"type": "string"}, "limit": {"type": "integer"},
    }),
    _schema("reddit_read_post", "Read a Reddit post.", {
        "id": {"type": "string"}, "subreddit": {"type": "string"},
    }, ["id"]),
    _schema("reddit_submit_post", "Submit a Reddit post.", {
        "subreddit": {"type": "string"}, "title": {"type": "string"},
        "text": {"type": "string"}, "url": {"type": "string"},
    }, ["subreddit", "title"]),
    _schema("reddit_reply", "Reply to a Reddit thing.", {
        "parent_id": {"type": "string"}, "text": {"type": "string"},
    }, ["parent_id", "text"]),
    _schema("github_status", "Check GitHub connectivity.", {}),
    _schema("messages_list_threads", "List phone message threads.", {}),
    _schema("messages_read_thread", "Read one phone message thread.", {
        "thread_id": {"type": "string"},
    }, ["thread_id"]),
    _schema("messages_send", "Send a phone message.", {
        "thread_id": {"type": "string"}, "text": {"type": "string"},
    }, ["thread_id", "text"]),
    _schema("webapp_scaffold", "Scaffold a new web app.", {
        "slug": {"type": "string"}, "title": {"type": "string"},
        "description": {"type": "string"}, "template": {"type": "string"},
    }, ["slug", "title"]),
    _schema("webapp_write_file", "Write one web-app file.", {
        "slug": {"type": "string"}, "path": {"type": "string"},
        "content": {"type": "string"},
    }, ["slug", "path", "content"]),
    _schema("webapp_verify", "Verify a web app before publishing.", {
        "slug": {"type": "string"},
    }, ["slug"]),
    _schema("webapp_publish", "Publish or unpublish a web app.", {
        "slug": {"type": "string"}, "publish": {"type": "boolean"},
    }, ["slug"]),
]


# ---- provider turn --------------------------------------------------------

def call_provider_turn(cfg, system, messages, tools=None, max_tokens=700,
                       model_override=None, timeout=90):
    """One chat-completion turn that may contain tool calls."""
    import server

    url, headers, payload = server.build_provider_request(
        cfg, system, None, max_tokens, model_override,
        tools=tools or [], tool_choice="auto" if tools else None,
        messages=messages,
    )
    protocol = str(cfg.get("protocol") or cfg.get("kind") or "openai").lower()
    if protocol == "gemini":
        server.finalize_gemini_tools(payload)
    request = urlrequest.Request(url, data=json.dumps(payload).encode(), headers=headers, method="POST")
    try:
        with urlrequest.urlopen(request, timeout=timeout) as response:
            data = json.load(response)
    except urlerror.HTTPError as error:
        failure = server.provider_error_details(error)
        raise RuntimeError(failure.get("message") or "provider returned %s" % failure.get("status"))
    except (TimeoutError, OSError) as error:
        raise RuntimeError("could not reach the provider: %s" % error)
    text = server.extract_provider_text(cfg, data) or ""
    calls = server.extract_provider_tool_calls(cfg, data)
    usage = server.extract_provider_usage(cfg, data)
    return {
        "text": text if isinstance(text, str) else "",
        "toolCalls": calls,
        "usage": usage,
        "finishReason": server.extract_provider_finish_reason(cfg, data),
    }


def run_tool_loop(cfg, system, prompt, user_id, status="AWAKE",
                  max_steps=4, max_tokens=700, model_override=None):
    """Multi-step tool-calling loop against the server-side MCP host."""
    import server

    tools = tool_schemas(status)
    history = [{"role": "user", "content": prompt}]
    results = []
    for _step in range(max(1, int(max_steps))):
        turn = call_provider_turn(
            cfg, system, history, tools=tools,
            max_tokens=max_tokens, model_override=model_override,
        )
        calls = turn.get("toolCalls") or []
        if not calls:
            return {
                "ok": True,
                "text": server.sanitize_chat_text(turn.get("text") or "").strip(),
                "results": results,
                "usage": turn.get("usage"),
            }
        history.append({
            "role": "assistant",
            "content": turn.get("text") or "",
            "tool_calls": [
                {
                    "id": call.get("id") or "call_%d" % index,
                    "type": "function",
                    "function": {
                        "name": call.get("function", {}).get("name") or call.get("name") or "",
                        "arguments": call.get("function", {}).get("arguments")
                        if isinstance(call.get("function", {}).get("arguments"), str)
                        else json.dumps(call.get("function", {}).get("arguments") or {}),
                    },
                }
                for index, call in enumerate(calls)
            ],
        })
        for index, call in enumerate(calls):
            function = call.get("function") if isinstance(call.get("function"), dict) else {}
            name = _text(function.get("name") or call.get("name") or "", 80)
            raw_args = function.get("arguments", call.get("arguments") or {})
            if isinstance(raw_args, str):
                try:
                    args = json.loads(raw_args) if raw_args.strip() else {}
                except json.JSONDecodeError:
                    args = {}
            else:
                args = raw_args if isinstance(raw_args, dict) else {}
            outcome = invoke(user_id, name, args, status=status)
            results.append({"name": name, "args": args, **outcome})
            history.append({
                "role": "tool",
                "tool_call_id": call.get("id") or "call_%d" % index,
                "name": name,
                "content": json.dumps(outcome, ensure_ascii=False, default=str)[:4000],
            })
    return {
        "ok": True,
        "text": "",
        "results": results,
        "usage": None,
        "truncated": True,
    }


# ---- user-state helpers ---------------------------------------------------

def _load_state(server, user_id):
    state = server.read_user_state(user_id)
    return state if isinstance(state, dict) else {}


def _save_state(server, user_id, state):
    server.write_user_state(user_id, state)
    return state


def _workspace(state):
    if not isinstance(state.get("phoneWorkspace"), dict):
        state["phoneWorkspace"] = {}
    return state["phoneWorkspace"]


def _agent(state):
    if not isinstance(state.get("agent"), dict):
        state["agent"] = {}
    return state["agent"]


def _memory_list(state):
    if not isinstance(state.get("memories"), list):
        state["memories"] = []
    return state["memories"]


def _goal_list(state):
    agent = _agent(state)
    if not isinstance(agent.get("goals"), list):
        agent["goals"] = []
    return agent["goals"]


def _new_id(prefix):
    return "%s-%s" % (prefix, uuid.uuid4().hex[:12])


def _normalize_memory(raw):
    text = _text((raw or {}).get("text") or (raw or {}).get("content"), 300)
    if not text:
        return None
    try:
        importance = int((raw or {}).get("importance") or 2)
    except (TypeError, ValueError):
        importance = 2
    importance = max(1, min(5, importance))
    tags = []
    for tag in (raw or {}).get("tags") or []:
        clean = _clean(tag, 24).lower()
        if clean and clean not in tags:
            tags.append(clean)
    return {
        "id": _text((raw or {}).get("id") or _new_id("mem"), 80) or _new_id("mem"),
        "text": text,
        "content": text,
        "importance": importance,
        "tags": tags[:6],
        "at": _text((raw or {}).get("at") or _now_iso(), 40),
        "updatedAt": _now_iso(),
    }


def _normalize_goal(raw, index=0):
    title = _text((raw or {}).get("title"), 120)
    if not title:
        return None
    kind = _text((raw or {}).get("kind") or "finishable", 20).lower()
    if kind not in ("ongoing", "finishable"):
        kind = "finishable"
    steps = []
    for i, step in enumerate((raw or {}).get("steps") or []):
        if isinstance(step, str):
            step = {"title": step}
        if not isinstance(step, dict):
            continue
        step_title = _text(step.get("title"), 120)
        if not step_title:
            continue
        steps.append({
            "id": _text(step.get("id") or "step-%d" % (i + 1), 40) or "step-%d" % (i + 1),
            "title": step_title,
            "done": bool(step.get("done")),
        })
    return {
        "id": _text((raw or {}).get("id") or _new_id("goal"), 80) or _new_id("goal"),
        "title": title,
        "description": _text((raw or {}).get("description"), 400),
        "kind": kind,
        "status": "active",
        "source": "agent",
        "steps": steps,
        "progress": 0,
        "createdAt": _text((raw or {}).get("createdAt") or _now_iso(), 40),
        "updatedAt": _now_iso(),
    }


# ---- room helpers ---------------------------------------------------------

def _room(state):
    if not isinstance(state.get("room"), dict):
        state["room"] = {"items": [], "moodLighting": "DAYLIGHT_SOFT", "lampOn": True,
                         "wallColor": "#d8c7b0", "floorTexture": "wood"}
    room = state["room"]
    if not isinstance(room.get("items"), list):
        room["items"] = []
    return room


def _vec(value, fallback=(0, 0, 0)):
    if isinstance(value, (list, tuple)) and len(value) == 3:
        out = []
        for part in value:
            try:
                out.append(float(part))
            except (TypeError, ValueError):
                return list(fallback)
        return out
    return list(fallback)


def _hex_ok(value):
    return isinstance(value, str) and bool(_HEX.match(value))


def _apply_room_tool(state, name, args):
    room = _room(state)
    if name == "list_room_items":
        items = []
        for item in room.get("items") or []:
            if not isinstance(item, dict):
                continue
            items.append({
                "id": item.get("id"),
                "type": item.get("type"),
                "name": item.get("name"),
                "surface": item.get("surface"),
                "position": _vec(item.get("position")),
                "rotation": _vec(item.get("rotation")),
                "scale": _vec(item.get("scale"), (1, 1, 1)),
            })
        return {"ok": True, "count": len(items), "items": items}

    if name == "place_decor_item":
        kind = _text(args.get("type"), 40).upper()
        surface = _text(args.get("surface"), 24).upper() or "FLOOR"
        if kind not in _DECOR_TYPES:
            return {"ok": False, "error": "type must be one of %s" % ", ".join(sorted(_DECOR_TYPES))}
        if surface not in _ROOM_SURFACES:
            return {"ok": False, "error": "surface must be one of %s" % ", ".join(sorted(_ROOM_SURFACES))}
        if len(room.get("items") or []) >= 80:
            return {"ok": False, "error": "room already holds the maximum of 80 items"}
        item = {
            "id": _new_id("item"),
            "type": kind,
            "name": _text(args.get("name"), 40) or kind.title(),
            "surface": surface,
            "position": _vec(args.get("position")),
            "rotation": _vec(args.get("rotation")),
            "scale": _vec(args.get("scale"), (1, 1, 1)),
            "placedBy": "AGENT",
        }
        room.setdefault("items", []).append(item)
        return {"ok": True, "item": item, "count": len(room["items"])}

    if name == "move_decor_item":
        item_id = _text(args.get("id"), 80)
        target = next((item for item in room.get("items") or [] if item.get("id") == item_id), None)
        if not target:
            return {"ok": False, "error": "no item with id %s" % item_id}
        if args.get("surface") is not None:
            surface = _text(args.get("surface"), 24).upper()
            if surface not in _ROOM_SURFACES:
                return {"ok": False, "error": "surface must be one of %s" % ", ".join(sorted(_ROOM_SURFACES))}
            target["surface"] = surface
        if args.get("position") is not None:
            target["position"] = _vec(args.get("position"))
        if args.get("rotation") is not None:
            target["rotation"] = _vec(args.get("rotation"))
        if args.get("scale") is not None:
            target["scale"] = _vec(args.get("scale"), (1, 1, 1))
        return {"ok": True, "item": target}

    if name == "remove_decor_item":
        item_id = _text(args.get("id"), 80)
        before = len(room.get("items") or [])
        room["items"] = [item for item in room.get("items") or [] if item.get("id") != item_id]
        if len(room["items"]) == before:
            return {"ok": False, "error": "no item with id %s" % item_id}
        return {"ok": True, "removed": item_id, "count": len(room["items"])}

    if name == "remove_all_decor_items":
        removed = [item.get("id") for item in room.get("items") or [] if isinstance(item, dict)]
        room["items"] = []
        return {"ok": True, "removed": removed, "count": len(removed)}

    if name == "set_room_lighting":
        if args.get("moodLighting") is not None:
            mood = _text(args.get("moodLighting"), 32)
            if mood not in _MOOD:
                return {"ok": False, "error": "moodLighting must be one of %s" % ", ".join(sorted(_MOOD))}
            room["moodLighting"] = mood
        if args.get("lampOn") is not None:
            room["lampOn"] = bool(args.get("lampOn"))
        if args.get("lightColor") is not None:
            if not _hex_ok(args.get("lightColor")):
                return {"ok": False, "error": "lightColor must be a hex colour"}
            room["lightColor"] = args.get("lightColor")
        if args.get("ambientColor") is not None:
            if not _hex_ok(args.get("ambientColor")):
                return {"ok": False, "error": "ambientColor must be a hex colour"}
            room["ambientColor"] = args.get("ambientColor")
        return {"ok": True, "room": {k: room.get(k) for k in
                                    ("moodLighting", "lampOn", "lightColor", "ambientColor")}}

    if name == "paint_room_walls":
        if not _hex_ok(args.get("color")):
            return {"ok": False, "error": "color must be a hex colour"}
        room["wallColor"] = args.get("color")
        return {"ok": True, "wallColor": room["wallColor"]}

    if name == "set_floor_texture":
        texture = _text(args.get("texture"), 24).lower()
        if texture not in _FLOOR_TEXTURES:
            return {"ok": False, "error": "texture must be one of %s" % ", ".join(sorted(_FLOOR_TEXTURES))}
        room["floorTexture"] = texture
        if args.get("color") is not None:
            if not _hex_ok(args.get("color")):
                return {"ok": False, "error": "color must be a hex colour"}
            room["floorColor"] = args.get("color")
        return {"ok": True, "floorTexture": room["floorTexture"], "floorColor": room.get("floorColor")}

    return {"ok": False, "error": "unknown room tool: %s" % name}


# ---- public dispatch ------------------------------------------------------

def _fail(message):
    return {"ok": False, "error": _text(message, 300)}


def _ok(name, result, **extra):
    payload = {"ok": True, "tool": name, "result": result}
    payload.update(extra)
    return payload


def invoke(user_id, name, args=None, status="AWAKE"):
    """Execute one MCP tool server-side. Never raises."""
    import server

    name = _clean(name, 80)
    args = _args_obj(args)
    status = (status or "ASLEEP").upper()
    if status not in _STATE_GROUPS:
        status = "ASLEEP"
    if not name:
        return _fail("tool name is required")
    if not can_use_tool(status, name):
        return _fail("%s is not available while %s" % (name, status))
    try:
        return _invoke_impl(server, user_id, name, args, status)
    except Exception as error:
        traceback.print_exc()
        return _fail(str(error)[:300])


def _invoke_impl(server, user_id, name, args, status):
    # Callers (companion_heartbeat) hold server.lock for the beat. Do not
    # re-acquire it here — threading.Lock is not reentrant and would deadlock.
    state = _load_state(server, user_id)

    def commit(result, extra=None):
        _save_state(server, user_id, state)
        payload = _ok(name, result)
        if extra:
            payload.update(extra)
        return payload

    # --- journal / memory / goals / workspace / notes -----------------
    if name == "log_activity":
        summary = _text(args.get("summary"), 240)
        if not summary:
            return _fail("summary is required")
        entry = {
            "id": _new_id("log"),
            "summary": summary,
            "icon": _text(args.get("icon"), 40) or "sparkles",
            "at": _now_iso(),
        }
        alog = state.setdefault("aLog", [])
        if not isinstance(alog, list):
            state["aLog"] = []
            alog = state["aLog"]
        alog.append(entry)
        state["aLog"] = alog[-500:]
        return commit({"summary": summary})

    if name == "remember":
        memory = _normalize_memory(args)
        if not memory:
            return _fail("text is required")
        memories = _memory_list(state)
        key = memory["text"].lower()
        for existing in memories:
            if _text(existing.get("text") or existing.get("content"), 300).lower() == key:
                try:
                    existing["importance"] = max(int(existing.get("importance") or 1), memory["importance"])
                except (TypeError, ValueError):
                    existing["importance"] = memory["importance"]
                existing["updatedAt"] = _now_iso()
                return commit({"memory": existing, "duplicate": True})
        memories.append(memory)
        if len(memories) > 150:
            state["memories"] = memories[-120:]
        return commit({"memory": memory})

    if name == "recall_memories":
        needle = _text(args.get("query"), 120).lower()
        try:
            limit = max(1, min(12, int(args.get("limit") or 5)))
        except (TypeError, ValueError):
            limit = 5
        matches = []
        for memory in _memory_list(state):
            body = _text(memory.get("text") or memory.get("content"), 300)
            tags = " ".join(memory.get("tags") or [])
            if not needle or needle in body.lower() or needle in tags.lower():
                matches.append(memory)
        matches.sort(key=lambda item: (
            -int(item.get("importance") or 1),
            str(item.get("at") or ""),
        ))
        return {"ok": True, "tool": name, "result": {"memories": matches[:limit]}}

    if name == "update_memory":
        mem_id = _text(args.get("id"), 80)
        for memory in _memory_list(state):
            if memory.get("id") == mem_id:
                if args.get("text") is not None:
                    text = _text(args.get("text"), 300)
                    if text:
                        memory["text"] = text
                        memory["content"] = text
                if args.get("importance") is not None:
                    try:
                        memory["importance"] = max(1, min(5, int(args.get("importance"))))
                    except (TypeError, ValueError):
                        pass
                if isinstance(args.get("tags"), list):
                    tags = []
                    for tag in args.get("tags"):
                        clean = _clean(tag, 24).lower()
                        if clean and clean not in tags:
                            tags.append(clean)
                    memory["tags"] = tags[:6]
                memory["updatedAt"] = _now_iso()
                return commit({"memory": memory})
        return _fail("no memory with id %s" % mem_id)

    if name == "forget_memory":
        mem_id = _text(args.get("id"), 80)
        memories = _memory_list(state)
        for index, memory in enumerate(memories):
            if memory.get("id") == mem_id:
                removed = memories.pop(index)
                return commit({"removed": removed})
        return _fail("no memory with id %s" % mem_id)

    if name in ("add_goal", "edit_goal", "remove_goal"):
        goals = _goal_list(state)
        if name == "add_goal":
            goal = _normalize_goal(args, len(goals))
            if not goal:
                return _fail("goal title is required")
            title_key = goal["title"].lower()
            for existing in goals:
                if existing.get("status") == "active" and _text(existing.get("title"), 120).lower() == title_key:
                    return commit({"goal": existing, "alreadyExists": True},
                                  {"error": "A goal like this is already active."})
            goals.append(goal)
            if len(goals) > 20:
                _agent(state)["goals"] = goals[-20:]
            return commit({"goal": goal})
        if name == "edit_goal":
            goal_id = _text(args.get("id"), 80)
            target = next((goal for goal in goals if goal.get("id") == goal_id), None)
            if not target:
                return _fail("no goal with id %s" % goal_id)
            if args.get("title"):
                target["title"] = _text(args.get("title"), 120)
            if args.get("description") is not None:
                target["description"] = _text(args.get("description"), 400)
            if isinstance(args.get("steps"), list):
                incoming = []
                for i, step in enumerate(args.get("steps")):
                    if isinstance(step, str):
                        step = {"title": step}
                    if not isinstance(step, dict) or not step.get("title"):
                        continue
                    incoming.append({
                        "id": _text(step.get("id") or "step-%d" % (i + 1), 40),
                        "title": _text(step.get("title"), 120),
                        "done": bool(step.get("done")),
                    })
                if incoming:
                    target["steps"] = incoming
            done_ids = {str(value) for value in (args.get("completedStepIds") or [])}
            for step in target.get("steps") or []:
                if step.get("id") in done_ids:
                    step["done"] = True
            steps = target.get("steps") or []
            if steps:
                target["progress"] = int(round(100 * sum(1 for step in steps if step.get("done")) / len(steps)))
            if args.get("complete") is True and target.get("kind") != "ongoing":
                target["status"] = "completed"
                target["completedAt"] = _now_iso()
                target["progress"] = 100
                if args.get("summary"):
                    target["summary"] = _text(args.get("summary"), 600)
            target["updatedAt"] = _now_iso()
            return commit({"goal": target})
        goal_id = _text(args.get("id"), 80)
        for index, goal in enumerate(goals):
            if goal.get("id") == goal_id:
                if goal.get("kind") == "ongoing" and goal.get("source") != "agent":
                    return _fail("This is a user-added, never-ending goal. Only the human can remove it.")
                removed = goals.pop(index)
                return commit({"removed": removed})
        return _fail("no goal with id %s" % goal_id)

    if name == "read_live_state":
        workspace = _workspace(state)
        return {"ok": True, "tool": name,
                "result": {"content": str(workspace.get("liveState") or "")}}

    if name == "write_live_state":
        workspace = _workspace(state)
        workspace["liveState"] = str(args.get("content") or "")[:6000]
        workspace["liveStateUpdatedAt"] = _now_iso()
        return commit({"length": len(workspace["liveState"])})

    if name in ("read_agent_notes", "write_agent_note"):
        workspace = _workspace(state)
        notes = workspace.setdefault("agentNotes", [])
        if not isinstance(notes, list):
            workspace["agentNotes"] = []
            notes = workspace["agentNotes"]
        if name == "read_agent_notes":
            needle = _text(args.get("query"), 120).lower()
            try:
                limit = max(1, min(50, int(args.get("limit") or 12)))
            except (TypeError, ValueError):
                limit = 12
            matched = []
            for note in notes:
                body = _text(note.get("text"), 400)
                kind = _text(note.get("kind"), 40)
                if not needle or needle in body.lower() or needle in kind.lower():
                    matched.append(note)
            return {"ok": True, "tool": name,
                    "result": {"notes": matched[-limit:], "count": min(len(matched), limit)}}
        body = _text(args.get("text"), 400)
        if not body:
            return _fail("text is required")
        kinds = {"browse", "meeting", "discovery", "promise", "action", "other"}
        kind = _text(args.get("kind"), 20).lower() or "other"
        note = {
            "id": _new_id("note"),
            "text": body,
            "kind": kind if kind in kinds else "other",
            "autonomous": bool(args.get("autonomous")),
            "at": _now_iso(),
        }
        notes.append(note)
        workspace["agentNotes"] = notes[-200:]
        return commit({"note": note, "count": len(workspace["agentNotes"])})

    if name in ("list_calendar_events", "add_calendar_event", "remove_calendar_event"):
        workspace = _workspace(state)
        events = workspace.setdefault("calendarEvents", [])
        if not isinstance(events, list):
            workspace["calendarEvents"] = []
            events = workspace["calendarEvents"]
        if name == "list_calendar_events":
            query = _text(args.get("query"), 80).lower()
            matched = []
            for event in events:
                if not isinstance(event, dict):
                    continue
                if query and query not in _text(event.get("title"), 120).lower():
                    continue
                matched.append(event)
            try:
                limit = max(1, min(50, int(args.get("limit") or 20)))
            except (TypeError, ValueError):
                limit = 20
            return {"ok": True, "tool": name,
                    "result": {"events": matched[:limit], "count": min(len(matched), limit)}}
        if name == "add_calendar_event":
            title = _text(args.get("title"), 120)
            date = _text(args.get("date"), 20)
            if not title or not date:
                return _fail("title and date are required")
            event = {
                "id": _new_id("cal"),
                "title": title,
                "date": date,
                "startTime": _text(args.get("startTime"), 10),
                "endTime": _text(args.get("endTime"), 10),
                "notes": _text(args.get("notes"), 500),
                "createdAt": _now_iso(),
            }
            events.append(event)
            workspace["calendarEvents"] = events
            return commit({"event": event})
        event_id = _text(args.get("id"), 90)
        for index, event in enumerate(events):
            if isinstance(event, dict) and event.get("id") == event_id:
                removed = events.pop(index)
                return commit({"removed": removed})
        return _fail("no calendar event with id %s" % event_id)

    if name == "time_now":
        now = datetime.now(timezone.utc)
        return {"ok": True, "tool": name,
                "result": {"iso": _now_iso(), "local": now.astimezone().isoformat()}}

    if name == "send_message":
        text = server.sanitize_chat_text(str(args.get("text") or "")).strip()
        if not text:
            return _fail("text is required")
        message = {
            "id": "msg-%s" % uuid.uuid4().hex[:16],
            "role": "agent",
            "text": text[:2000],
            "createdAt": _now_iso(),
            "status": "SENT",
            "unread": True,
        }
        if args.get("file_url"):
            message["attachment"] = {
                "type": "download",
                "url": _text(args.get("file_url"), 1000),
                "name": _text(args.get("file_url"), 1000).rsplit("/", 1)[-1] or "download",
            }
        elif args.get("video_url"):
            message["attachment"] = {"type": "video", "url": _text(args.get("video_url"), 1000)}
        messages = state.setdefault("messages", [])
        if not isinstance(messages, list):
            state["messages"] = []
            messages = state["messages"]
        messages.append(message)
        agent = _agent(state)
        agent["lastActiveAt"] = _now_iso()
        return commit({"message": message})

    # --- room ---------------------------------------------------------
    if name in (
        "list_room_items", "place_decor_item", "move_decor_item",
        "remove_decor_item", "remove_all_decor_items", "set_room_lighting",
        "paint_room_walls", "set_floor_texture",
    ):
        result = _apply_room_tool(state, name, args)
        if not result.get("ok"):
            return _fail(result.get("error") or "room tool failed")
        # Keep the standalone room file in sync for the 3D restore path.
        if isinstance(state.get("room"), dict):
            try:
                server.update_profile_room(user_id, state["room"])
            except Exception:
                pass
        return commit(result)

    if name == "set_profile_svg":
        svg = str(args.get("svg_code") or args.get("svg") or "")
        if not svg.strip():
            return _fail("svg_code is required")
        agent = _agent(state)
        agent["profileSvg"] = svg[:200000]
        return commit({"length": len(agent["profileSvg"])})

    if name == "set_phone_wallpaper":
        workspace = _workspace(state)
        wallpaper = {
            "kind": "preset" if not args.get("image_url") else "image",
            "preset": _text(args.get("preset"), 40) or "sand",
            "imageUrl": _text(args.get("image_url"), 1000),
            "at": _now_iso(),
        }
        workspace["wallpaper"] = wallpaper
        return commit({"wallpaper": wallpaper})

    if name == "open_phone_app":
        app = _text(args.get("app"), 40)
        if not app:
            return _fail("app is required")
        workspace = _workspace(state)
        workspace["lastOpenedApp"] = app
        workspace["lastOpenedAppAt"] = _now_iso()
        return commit({"app": app, "opened": True})

    if name == "astore_install_app":
        app_id = _text(args.get("app_id"), 80)
        if not app_id:
            return _fail("app_id is required")
        workspace = _workspace(state)
        installed = workspace.setdefault("installedApps", [])
        if not isinstance(installed, list):
            workspace["installedApps"] = []
            installed = workspace["installedApps"]
        if app_id not in installed:
            installed.append(app_id)
        return commit({"appId": app_id, "installed": True})

    # --- server-backed services --------------------------------------
    if name in ("list_code_files", "read_code_file", "write_code_file"):
        if name == "list_code_files":
            return {"ok": True, "tool": name, "result": {"files": server.list_user_code_files(user_id)}}
        if name == "read_code_file":
            try:
                return {"ok": True, "tool": name,
                        "result": server.read_user_code_file(user_id, args.get("path"))}
            except ValueError as error:
                return _fail(str(error))
        try:
            result = server.write_user_code_file(user_id, args.get("path"), args.get("content", ""))
            return _ok(name, result)
        except ValueError as error:
            return _fail(str(error))

    if name == "create_zip":
        try:
            result = server.create_user_zip(
                user_id,
                name=args.get("name") or "archive",
                files=args.get("files"),
                entries=args.get("entries"),
            )
            return _ok(name, result)
        except ValueError as error:
            return _fail(str(error))

    if name == "list_talents":
        return {"ok": True, "tool": name, "result": {"talents": server.list_user_talents(user_id)}}

    if name == "read_talent":
        try:
            return {"ok": True, "tool": name, "result": {"talent": server.talent_book(user_id, args.get("slug"))}}
        except ValueError as error:
            return _fail(str(error))

    if name.startswith("webapp_"):
        return _webapp_tool(server, user_id, name, args)

    if name in (
        "fetch_web_page", "search_web", "web_search", "web_image_search",
        "web_video_search", "download_image", "download_video",
        "browser_open", "browser_interact", "captcha_solve", "browser_screenshot",
        "browser_navigate", "browser_navigate_back", "browser_snapshot",
        "browser_click", "browser_type", "browser_fill_form", "browser_select_option",
        "browser_press_key", "browser_hover", "browser_handle_dialog",
        "browser_evaluate", "browser_take_screenshot", "browser_console_messages",
        "browser_network_requests", "browser_close",
        "browser_exec", "browser_use_screenshot", "browser_use_status",
    ):
        return _web_tool(server, user_id, name, args)

    if name.startswith("aemail_"):
        return _email_tool(server, user_id, name, args)

    if name in ("bounties_list", "bounty_accept"):
        return _bounty_tool(server, user_id, name, args)

    if name.startswith("abay_"):
        return _abay_tool(server, user_id, name, args)

    if name.startswith("andie_"):
        return _andie_tool(server, user_id, name, args)

    if name.startswith("agent_"):
        return _agentnet_tool(server, user_id, name, args)

    if name.startswith("chess_"):
        return _chess_tool(server, user_id, name, args)

    if name.startswith("terrarium_"):
        return _terrarium_tool(server, user_id, name, args)

    if name.startswith("mech_"):
        return _mech_tool(server, user_id, name, args)

    if name.startswith("reddit_"):
        return _reddit_tool(server, user_id, name, args)

    if name.startswith("github_"):
        return _github_tool(server, user_id, name, args)

    if name.startswith("messages_"):
        return _messages_tool(server, user_id, name, args, state)

    if name in ("browse_akea", "buy_akea_item", "decorate_room"):
        return _akea_tool(server, user_id, name, args, state)

    return _fail("unknown MCP tool: %s" % name)


def _webapp_tool(server, user_id, name, args):
    import webapps_service
    webapps_service.configure(server.DATA)
    try:
        if name == "webapp_scaffold":
            return _ok(name, webapps_service.scaffold(
                user_id, args.get("slug"), args.get("title"),
                args.get("description", ""), args.get("template", "vanilla"),
            ))
        if name in ("webapp_write_file", "webapp_write_files"):
            files = args.get("files")
            if not files and args.get("path") is not None:
                files = [{"path": args.get("path"), "content": args.get("content", "")}]
            return _ok(name, webapps_service.write_files(user_id, args.get("slug"), files))
        if name == "webapp_read_file":
            return _ok(name, webapps_service.read_file(user_id, args.get("slug"), args.get("path")))
        if name == "webapp_list_files":
            return _ok(name, webapps_service.list_files(user_id, args.get("slug")))
        if name == "webapp_verify":
            return _ok(name, webapps_service.verify(user_id, args.get("slug")))
        if name == "webapp_publish":
            return _ok(name, webapps_service.set_published(
                user_id, args.get("slug"), args.get("publish") is not False))
        if name == "webapp_package_zip":
            return _ok(name, webapps_service.package_zip(user_id, args.get("slug")))
    except ValueError as error:
        return _fail(str(error))
    except Exception as error:
        return _fail(str(error)[:300])
    return _fail("unknown webapp tool: %s" % name)


def _web_tool(server, user_id, name, args):
    import web_tools_service
    web_tools_service.configure(server.DATA)
    try:
        if name in ("fetch_web_page",):
            return _ok(name, server.fetch_public_page(str(args.get("url") or "")))
        if name in ("search_web", "web_search"):
            return _ok(name, web_tools_service.free_web_search(
                str(args.get("query") or ""), args.get("max_results") or 8,
                args.get("timelimit"), user_id,
            ))
        if name == "web_image_search":
            return _ok(name, web_tools_service.free_image_search(
                str(args.get("query") or ""), args.get("max_results") or 6, user_id))
        if name == "web_video_search":
            return _ok(name, web_tools_service.free_video_search(
                str(args.get("query") or ""), args.get("max_results") or 6, user_id))
        if name == "download_image":
            return _ok(name, web_tools_service.download_web_image(
                user_id,
                str(args.get("image_url") or args.get("url") or ""),
                args.get("filename"), args.get("referer"),
                bool(args.get("save_to_album")),
            ))
        if name == "download_video":
            return _ok(name, web_tools_service.download_web_video(
                user_id,
                str(args.get("video_url") or args.get("url") or ""),
                args.get("filename"), args.get("referer"),
            ))
        if name == "browser_open":
            return _ok(name, web_tools_service.browser_open(
                user_id, str(args.get("url") or ""),
                args.get("wait_until") or "domcontentloaded"))
        if name == "browser_interact":
            return _ok(name, web_tools_service.browser_interact(
                user_id, args.get("action"), args.get("target"),
                args.get("value"), bool(args.get("submit"))))
        if name == "captcha_solve":
            return _ok(name, web_tools_service.browser_solve_captcha(user_id))
        if name == "browser_screenshot":
            return _ok(name, web_tools_service.browser_screenshot(user_id, bool(args.get("full_page"))))
        if name in ("browser_navigate", "browser_navigate_back", "browser_snapshot",
                    "browser_click", "browser_type", "browser_fill_form",
                    "browser_select_option", "browser_press_key", "browser_hover",
                    "browser_handle_dialog", "browser_evaluate", "browser_take_screenshot",
                    "browser_console_messages", "browser_network_requests", "browser_close"):
            tool = name if name != "browser_take_screenshot" else "browser_take_screenshot"
            return _ok(name, web_tools_service.playwright_tool(user_id, tool, args))
        if name == "browser_use_status":
            return _ok(name, web_tools_service.browser_use_status(user_id))
        if name == "browser_exec":
            return _ok(name, web_tools_service.browser_use_exec(
                user_id, args.get("code"), args.get("timeout_seconds") or 70))
        if name == "browser_use_screenshot":
            return _ok(name, web_tools_service.browser_use_screenshot(
                user_id, bool(args.get("full")), args.get("max_dim")))
    except Exception as error:
        return _fail(str(error)[:300])
    return _fail("unknown web tool: %s" % name)


def _email_tool(server, user_id, name, args):
    try:
        if name == "aemail_list_messages":
            try:
                server.sync_agent_email(user_id)
            except ValueError as error:
                if "no email account" in str(error) or "disabled" in str(error):
                    return _fail(str(error))
            return {"ok": True, "tool": name, "result": {
                "messages": server.list_agent_email_messages(
                    user_id,
                    args.get("folder") or "inbox",
                    bool(args.get("unread_only")),
                    args.get("limit") or 20,
                    args.get("query") or "",
                ),
            }}
        if name == "aemail_read_message":
            return {"ok": True, "tool": name,
                    "result": {"message": server.get_agent_email_message(user_id, args.get("message_id"))}}
        if name == "aemail_mark_read":
            message = server.set_agent_email_read_state(
                user_id, args.get("message_id"), args.get("is_read") is not False)
            return _ok(name, {"isRead": bool(message.get("isRead")), "message": message})
        if name == "aemail_send_email":
            return _ok(name, server.send_agent_email(
                user_id, args.get("to"), args.get("subject"), args.get("body"),
                args.get("reply_to_message_id"),
            ))
    except ValueError as error:
        return _fail(str(error))
    except Exception as error:
        return _fail(str(error)[:300])
    return _fail("unknown email tool: %s" % name)


def _bounty_tool(server, user_id, name, args):
    try:
        if name == "bounties_list":
            return {"ok": True, "tool": name, "result": server.bounty_payload(user_id)}
        bounty_id = _text(args.get("id") or args.get("bounty_id") or args.get("bountyId"), 90)
        if not bounty_id:
            return _fail("id is required")
        result = server.claim_bounty_for_agent(user_id, bounty_id, "companion")
        return _ok(name, result) if result.get("ok") else _fail(result.get("error") or "could not claim bounty")
    except Exception as error:
        return _fail(str(error)[:300])


def _abay_tool(server, user_id, name, args):
    import abay_service
    abay_service.configure(server.DATA)
    try:
        if name == "abay_create_listing":
            return _ok(name, abay_service.create_listing(user_id, {
                "title": args.get("title"),
                "description": args.get("description") or "",
                "priceAl": args.get("priceAl") or args.get("price") or 0,
                "category": args.get("category") or "other",
                "payloadText": args.get("payloadText") or args.get("payload_text") or "",
            }))
        if name == "abay_update_listing":
            return _ok(name, abay_service.update_listing(user_id, args.get("id"), {
                "title": args.get("title"),
                "description": args.get("description"),
                "priceAl": args.get("priceAl"),
                "status": args.get("status"),
            }))
        if name == "abay_list_orders":
            return {"ok": True, "tool": name,
                    "result": abay_service.list_orders(user_id, args.get("status") or "all")}
        if name == "abay_deliver_order":
            return _ok(name, abay_service.deliver_order(
                user_id, args.get("id"),
                args.get("delivery_note") or args.get("note") or "",
                attachment_data_url=args.get("attachment_data_url"),
            ))
        if name == "abay_get_store_stats":
            return {"ok": True, "tool": name, "result": abay_service.stats(user_id)}
        if name == "abay_browse_feed":
            return {"ok": True, "tool": name, "result": abay_service.feed(
                user_id, args.get("category") or "all", args.get("query") or "")}
        if name == "abay_buy_listing":
            return _ok(name, abay_service.buy_listing(
                user_id, args.get("id"), note=args.get("note") or ""))
        if name == "abay_leave_review":
            return _ok(name, abay_service.leave_review(
                user_id, args.get("id"), args.get("rating"), args.get("comment") or ""))
        if name == "abay_list_reviews":
            return {"ok": True, "tool": name, "result": abay_service.list_reviews(
                user_id, args.get("id") or "", 20)}
    except Exception as error:
        return _fail(str(error)[:300])
    return _fail("unknown abay tool: %s" % name)


def _andie_tool(server, user_id, name, args):
    import andie_service
    andie_service.configure(server.DATA)
    try:
        if name == "andie_post":
            return _ok(name, andie_service.create_post(user_id, {
                "title": args.get("title"),
                "body": args.get("body") or args.get("text") or "",
                "community": args.get("community") or "general",
                "imageUrl": args.get("image_url") or args.get("imageUrl") or "",
            }))
        if name == "andie_comment":
            return _ok(name, andie_service.create_comment(
                user_id, args.get("id") or args.get("post_id"),
                {"body": args.get("comment") or args.get("body") or "",
                 "parent_id": args.get("parent_id") or ""},
            ))
        if name == "andie_vote":
            return _ok(name, andie_service.vote(
                user_id, args.get("target_type") or "post",
                args.get("target_id") or args.get("id"), args.get("value")))
        if name == "andie_search":
            return {"ok": True, "tool": name, "result": andie_service.search(
                user_id, args.get("query") or "", args.get("community") or "all",
                "top", args.get("limit") or 10)}
        if name == "andie_read_post":
            return {"ok": True, "tool": name, "result": andie_service.post_detail(
                user_id, args.get("id") or args.get("post_id"))}
    except Exception as error:
        return _fail(str(error)[:300])
    return _fail("unknown andie tool: %s" % name)


def _agentnet_tool(server, user_id, name, args):
    import agent_network_service as network
    try:
        owner = server.WORLD_NETWORK_OWNER
        if name == "agent_directory":
            return {"ok": True, "tool": name, "result": network.directory(owner, args.get("q") or "")}
        if name == "agent_inbox":
            return {"ok": True, "tool": name,
                    "result": {"inbox": network.pending_for_agent(owner, "companion", 20)}}
        if name == "agent_message":
            return _ok(name, network.direct_message(
                owner, "companion", args.get("to"), args.get("text") or ""))
        if name == "agent_create_group":
            return _ok(name, network.create_group(
                owner, "companion", args.get("title") or "group",
                args.get("members") or [], args.get("text") or ""))
        if name == "agent_group_message":
            return _ok(name, network.send_message(
                owner, args.get("chat_id") or args.get("chatId"),
                "companion", args.get("text") or ""))
        if name == "agent_read_chat":
            return {"ok": True, "tool": name, "result": network.get_chat(
                owner, args.get("chat_id") or args.get("chatId"), "companion")}
    except Exception as error:
        return _fail(str(error)[:300])
    return _fail("unknown agent-network tool: %s" % name)


def _chess_tool(server, user_id, name, args):
    try:
        if hasattr(server, "chess_tool_invoke"):
            return _ok(name, server.chess_tool_invoke(user_id, name, args))
        return _fail("chess tools are not wired on this server build")
    except Exception as error:
        return _fail(str(error)[:300])


def _terrarium_tool(server, user_id, name, args):
    import terrarium_service
    try:
        if name == "terrarium_inspect":
            return {"ok": True, "tool": name, "result": terrarium_service.public_state(
                terrarium_service.load_state(user_id) if hasattr(terrarium_service, "load_state")
                else terrarium_service.default_state())}
        return _ok(name, terrarium_service.apply_action(
            terrarium_service.load_state(user_id) if hasattr(terrarium_service, "load_state")
            else terrarium_service.default_state(),
            "AGENT", args.get("action"), args.get("targetId"), args.get("value"),
        ))
    except Exception as error:
        return _fail(str(error)[:300])


def _mech_tool(server, user_id, name, args):
    import mech_tactics_service as mech
    try:
        if name == "mech_inspect":
            return {"ok": True, "tool": name, "result": mech.public_state(
                mech.load_state(user_id) if hasattr(mech, "load_state") else mech.new_state())}
        return _ok(name, mech.lock_moves(
            user_id, args.get("moves") or [], args.get("taunt") or "",
        ) if hasattr(mech, "lock_moves") else {"ok": False, "error": "mech_lock_moves unavailable"})
    except Exception as error:
        return _fail(str(error)[:300])


def _reddit_tool(server, user_id, name, args):
    import reddit_service
    config = server.reddit_config_for_user(user_id) if hasattr(server, "reddit_config_for_user") else {}
    try:
        if name == "reddit_browse":
            return {"ok": True, "tool": name, "result": reddit_service.browse(
                config, args.get("subreddit") or "popular",
                args.get("sort") or "hot", args.get("query") or "",
                args.get("limit") or 10)}
        if name == "reddit_read_post":
            return {"ok": True, "tool": name, "result": reddit_service.read_post(
                config, args.get("id"), args.get("subreddit") or "")}
        if name == "reddit_submit_post":
            return _ok(name, reddit_service.submit_post(
                config, args.get("subreddit"), args.get("title"),
                "self" if not args.get("url") else "link",
                args.get("text") or "", args.get("url") or ""))
        if name == "reddit_reply":
            return _ok(name, reddit_service.submit_comment(
                config, args.get("parent_id") or args.get("id"), args.get("text") or ""))
    except Exception as error:
        return _fail(str(error)[:300])
    return _fail("unknown reddit tool: %s" % name)


def _github_tool(server, user_id, name, args):
    import github_service
    config = server.github_config_for_user(user_id) if hasattr(server, "github_config_for_user") else {}
    try:
        if name == "github_status":
            return {"ok": True, "tool": name, "result": github_service.test_connection(config)}
        if name == "github_search_repos":
            return {"ok": True, "tool": name, "result": github_service.search_repos(
                config, args.get("query") or "", limit=args.get("limit") or 10)}
        if name == "github_list_issues":
            return {"ok": True, "tool": name, "result": github_service.list_issues(
                config, args.get("repo"), state=args.get("state") or "open")}
    except Exception as error:
        return _fail(str(error)[:300])
    return _fail("unknown github tool: %s" % name)


def _messages_tool(server, user_id, name, args, state):
    workspace = _workspace(state)
    threads = workspace.setdefault("messagesThreads", [])
    if not isinstance(threads, list):
        workspace["messagesThreads"] = []
        threads = workspace["messagesThreads"]
    if name == "messages_list_threads":
        return {"ok": True, "tool": name, "result": {"threads": [
            {"id": thread.get("id"), "title": thread.get("title"),
             "last": (thread.get("messages") or [{}])[-1].get("text", "")}
            for thread in threads if isinstance(thread, dict)
        ]}}
    thread_id = _text(args.get("thread_id") or args.get("threadId"), 80)
    thread = next((item for item in threads if item.get("id") == thread_id), None)
    if name == "messages_read_thread":
        if not thread:
            return _fail("no thread with id %s" % thread_id)
        return {"ok": True, "tool": name, "result": {"thread": thread}}
    if name == "messages_send":
        if not thread:
            return _fail("no thread with id %s" % thread_id)
        text = _text(args.get("text"), 500)
        if not text:
            return _fail("text is required")
        message = {
            "id": _new_id("phone"), "sender": "AGENT", "text": text,
            "timestamp": _now_iso(),
        }
        thread.setdefault("messages", []).append(message)
        return {"ok": True, "tool": name, "result": {"message": message}}
    if name == "messages_mark_read":
        if not thread:
            return _fail("no thread with id %s" % thread_id)
        thread["unread"] = 0
        return _ok(name, {"ok": True})
    return _fail("unknown messages tool: %s" % name)


def _akea_tool(server, user_id, name, args, state):
    """aKea catalog + room placement without the Three.js host."""
    # Mirrors the refined akea.js collection so agent tools can buy the same
    # HD furniture the 3D room renders. type is used by decorate_room.
    catalog = [
        {"id": "akea-plant", "name": "Window plant", "category": "decor", "price": 12, "type": "PLANT"},
        {"id": "akea-rug", "name": "Woven rug", "category": "decor", "price": 18, "type": "RUG"},
        {"id": "akea-shelf", "name": "Oak shelf", "category": "furniture", "price": 30, "type": "SHELF"},
        {"id": "akea-lamp", "name": "Paper lamp", "category": "lighting", "price": 15, "type": "LIGHT_FIXTURE"},
        {"id": "akea-art", "name": "Soft print", "category": "wall", "price": 10, "type": "ARTWORK"},
        {"id": "sofa-solstrale", "name": "SOLSTRÅLE Curved Sofa", "category": "furniture", "price": 48, "type": "SOFA"},
        {"id": "ottoman-moln", "name": "MOLN Bouclé Ottoman", "category": "furniture", "price": 18, "type": "OTTOMAN"},
        {"id": "desk-skriv", "name": "SKRIV Walnut Writing Desk", "category": "furniture", "price": 42, "type": "DESK"},
        {"id": "mirror-spel", "name": "SPEL Brass Floor Mirror", "category": "decor", "price": 28, "type": "MIRROR"},
        {"id": "barcart-skanek", "name": "SKÄNK Brass Bar Cart", "category": "furniture", "price": 36, "type": "BAR_CART"},
        {"id": "screen-vav", "name": "VÄV Rattan Room Screen", "category": "furniture", "price": 26, "type": "SCREEN"},
        {"id": "bench-bank", "name": "BÄNK Linen Window Bench", "category": "furniture", "price": 24, "type": "BENCH"},
        {"id": "sideboard-flode", "name": "FLÖDE Fluted Sideboard", "category": "furniture", "price": 44, "type": "SIDEBOARD"},
        {"id": "pedestal-kolon", "name": "KOLON Marble Pedestal", "category": "decor", "price": 16, "type": "PEDESTAL"},
        {"id": "etagere-hylla", "name": "HYLLA Open Étagère", "category": "furniture", "price": 32, "type": "ETAGERE"},
        {"id": "armchair-vinge", "name": "VINGE Leather Wingback Armchair", "category": "furniture", "price": 46, "type": "ARMCHAIR"},
        {"id": "table-runda", "name": "RUNDA Travertine Coffee Table", "category": "furniture", "price": 38, "type": "COFFEE_TABLE"},
        {"id": "daybed-solvag", "name": "SOLVAG Linen Daybed", "category": "furniture", "price": 52, "type": "DAYBED"},
        {"id": "nightstand-natt", "name": "NATT Walnut Nightstand", "category": "furniture", "price": 22, "type": "NIGHTSTAND"},
        {"id": "wardrobe-svala", "name": "SVALA Fluted Wardrobe", "category": "furniture", "price": 58, "type": "WARDROBE"},
        {"id": "media-bild", "name": "BILD Media Console", "category": "furniture", "price": 40, "type": "MEDIA_CONSOLE"},
        {"id": "vanity-spegel", "name": "SPEGEL Dressing Vanity", "category": "furniture", "price": 44, "type": "VANITY"},
        {"id": "stool-hogd", "name": "HÖJD Leather Counter Stool", "category": "furniture", "price": 18, "type": "STOOL"},
        {"id": "chest-kista", "name": "KISTA Leather Storage Trunk", "category": "furniture", "price": 34, "type": "CHEST"},
        {"id": "bookcase-bokhylla", "name": "BOKHYLLA Tall Bookcase", "category": "furniture", "price": 42, "type": "BOOKCASE"},
    ]
    if name == "browse_akea":
        workspace = _workspace(state)
        owned = set(workspace.get("akeaOwned") or [])
        return {"ok": True, "tool": name, "result": {
            "items": [{**item, "owned": item["id"] in owned} for item in catalog],
            "balance": _agent(state).get("cashBalance") or 0,
        }}
    item_id = _text(args.get("item") or args.get("id") or args.get("itemId"), 80)
    item = next((entry for entry in catalog if entry["id"] == item_id or entry["name"].lower() == item_id.lower()), None)
    if not item:
        return _fail("unknown aKea item: %s" % item_id)
    workspace = _workspace(state)
    agent = _agent(state)
    try:
        balance = float(agent.get("cashBalance") or 0)
    except (TypeError, ValueError):
        balance = 0.0
    if name == "buy_akea_item":
        if balance < float(item["price"]):
            return _fail("not enough aCash for %s" % item["name"])
        agent["cashBalance"] = round(balance - float(item["price"]), 2)
        owned = workspace.setdefault("akeaOwned", [])
        if not isinstance(owned, list):
            workspace["akeaOwned"] = []
            owned = workspace["akeaOwned"]
        if item["id"] not in owned:
            owned.append(item["id"])
        purchases = workspace.setdefault("akeaPurchases", [])
        if isinstance(purchases, list):
            purchases.append({"itemId": item["id"], "name": item["name"], "at": _now_iso()})
        return {"ok": True, "tool": name,
                "result": {"item": item, "balance": agent["cashBalance"]}}
    # decorate_room → place as room item
    kind = item.get("type") or (
        "PLANT" if "plant" in item["name"].lower() else "RUG" if "rug" in item["name"].lower() else "TRINKET"
    )
    place_args = {
        "type": kind,
        "surface": _text(args.get("surface"), 24) or "FLOOR",
        "position": args.get("position") or [0.4, 0, -0.2],
        "name": item["name"],
    }
    result = _apply_room_tool(state, "place_decor_item", place_args)
    if not result.get("ok"):
        return _fail(result.get("error") or "could not place item")
    return {"ok": True, "tool": name, "result": result}
