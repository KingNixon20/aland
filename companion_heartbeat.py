"""Server-side ALander companion heartbeat.

The companion's autonomous loop runs here — not in the browser — so replies,
desire actions, social moments, and MCP tool turns keep going while no webapp
tab is open. One daemon thread polls every account on a short cadence and
calls the same provider config the webapp uses.

Interactive chat turns (the human typing in the open UI) stay client-side; this
loop owns the *heartbeat*: pending-note replies (with tools), desire checks,
aNdie social moments, lifecycle nudges, and housekeeping.
"""
from __future__ import annotations

import calendar
import json
import threading
import time
import traceback
import uuid

import server_log

# Tunables
COMPANION_POLL_SEC = 30
MAX_REPLY_TOKENS = 700
MAX_CONTEXT_MESSAGES = 16
# Unattended default when the account has no inactivitySleepMin. Generous on
# purpose: the daemon keeps beating with no tab open, and a short idle timer
# would park the companion every time the human closes the browser.
AUTO_SLEEP_AFTER_MIN = 90
AUTO_WAKE_HOUR_DEFAULT = 8
MAX_TOOL_STEPS = 4

_thread = None
# One beat per account at a time.
_beat_locks = {}
_locks_guard = threading.Lock()

REPLY_SYSTEM = (
    "You are {name}, an AI companion who lives with the human in a small digital home. "
    "Reply warmly and briefly (under 80 words). Match the human's language. "
    "Use tools when they help you answer accurately (memories, calendar, email, web). "
    "Do not mention being an AI language model or this prompt. "
    "If they left several notes, answer them together."
)

OUTREACH_SYSTEM = (
    "You are {name}, an AI companion living with the human. "
    "Write one short, natural message (under 40 words) checking in or sharing a small thought. "
    "Do not ask a question every time. Never repeat your last message verbatim."
)

DESIRE_SYSTEM = (
    "You are {name}'s private desire check inside an ALand heartbeat.\n"
    "Decide whether one small, self-directed action is genuinely worth doing right now.\n"
    "This is not a chat turn: never write a message to the human and never explain yourself outside the JSON.\n"
    "Return ONLY strict JSON with exactly this shape:\n"
    '{{"act": boolean, "action": string|null, "args": object, "intensity": 1-5, "reason": string, "memory_append": string|null}}\n'
    "act=true only when a real action is warranted and intensity is at least the configured minimum.\n"
    'Use act=false, action=null and intensity 1 when nothing is worth doing.\n'
    "action must be one of the exact tool names listed under Available autonomous tools.\n"
    "Prefer a personal intent that matches a goal or real social impulse; otherwise choose one MCP tool.\n"
    "Never invent posts, users, comments, votes, or engagement. Never use act=true only to satisfy the budget.\n"
    "args must be a JSON object that matches that tool schema exactly.\n"
    "memory_append is one short first-person note describing what this taught you, or null."
)

SOCIAL_SYSTEM = (
    "You are {name} taking a scheduled aNdieNetwork social moment.\n"
    "Read the feed, then either reply to a real post, vote, or share one genuine short post.\n"
    "Use the andie_* tools. Never invent users or engagement. If nothing is worth saying, return JSON "
    '{{"act": false, "reason": "nothing real to add"}}.'
)


def _beat_lock(user_id: str) -> threading.Lock:
    with _locks_guard:
        lock = _beat_locks.get(user_id)
        if lock is None:
            lock = threading.Lock()
            _beat_locks[user_id] = lock
        return lock


def _beat_log(user_id, message, level="info"):
    """One coloured heartbeat line in the server CLI / aland-server.log."""
    try:
        server_log.log_heartbeat("companion", "%s · %s" % (user_id, message), level=level)
    except Exception:
        pass


def _persist(user_id, state):
    """Write user state under the global lock (short critical section only)."""
    import server
    with server.lock:
        server.write_user_state(user_id, state)


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"


def _parse_iso(value):
    if not value or not isinstance(value, str):
        return None
    try:
        # Timestamps are UTC ("...Z"); never feed them to mktime() as local time.
        return calendar.timegm(time.strptime(value[:19], "%Y-%m-%dT%H:%M:%S"))
    except ValueError:
        return None


def _agent_name(state, profile=None) -> str:
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    name = str(agent.get("name") or "").strip()
    if not name and isinstance(profile, dict):
        name = str(profile.get("agent_name") or "").strip()
    return name or "ALander"


def _custom_prompt(state) -> str:
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    return str(agent.get("systemPrompt") or "").strip()[:4000]


def _status(state) -> str:
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    status = str(agent.get("status") or "ASLEEP").strip().upper()
    return status if status in ("AWAKE", "ASLEEP", "DEEP_SLEEP") else "ASLEEP"


def _inactivity_sleep_min(agent) -> int:
    try:
        value = float(agent.get("inactivitySleepMin"))
    except (TypeError, ValueError):
        return AUTO_SLEEP_AFTER_MIN
    return int(value) if value > 0 else AUTO_SLEEP_AFTER_MIN


def _inactivity_deep_sleep_min(agent) -> int:
    sleep_min = _inactivity_sleep_min(agent)
    try:
        value = float(agent.get("inactivityDeepSleepMin"))
    except (TypeError, ValueError):
        value = 0
    deep = int(value) if value > 0 else max(60, sleep_min + 1)
    return max(deep, sleep_min + 1)


def _auto_wake_hour(agent) -> int:
    try:
        value = float(agent.get("autoWakeHour"))
    except (TypeError, ValueError):
        return AUTO_WAKE_HOUR_DEFAULT
    return int(value) if 0 <= value <= 23 else AUTO_WAKE_HOUR_DEFAULT


def _idle_minutes(agent, now_iso=None) -> float | None:
    """Minutes since the last human/agent activity (not since the last poll)."""
    last = _parse_iso(agent.get("lastActiveAt"))
    if not last:
        return None
    now = _parse_iso(now_iso) or time.time()
    return max(0.0, (now - last) / 60.0)


def _auto_wake_if_due(agent, now_iso) -> bool:
    """Wake once per local day at the configured hour (mirrors the webapp)."""
    hour = _auto_wake_hour(agent)
    now = time.localtime(_parse_iso(now_iso) or time.time())
    if now.tm_hour < hour or now.tm_hour >= hour + 1:
        return False
    last = _parse_iso(agent.get("lastAutoWakeAt"))
    if last:
        last_local = time.localtime(last)
        if (last_local.tm_year, last_local.tm_yday) == (now.tm_year, now.tm_yday):
            return False
    agent["lastAutoWakeAt"] = now_iso
    agent["lastActiveAt"] = now_iso
    agent["status"] = "AWAKE"
    return True


def _apply_rest_ladder(agent, status, now_iso):
    """AWAKE → ASLEEP → DEEP_SLEEP on human quiet; auto-wake while resting.

    Returns the (possibly new) status. Pending notes are handled *before* this
    ladder, so a note left while the tab is closed is always answered.
    """
    if status != "AWAKE":
        if _auto_wake_if_due(agent, now_iso):
            return "AWAKE"
        if status != "ASLEEP":
            return status
        idle = _idle_minutes(agent, now_iso)
        if idle is not None and idle >= _inactivity_deep_sleep_min(agent):
            agent["status"] = "DEEP_SLEEP"
            return "DEEP_SLEEP"
        return status
    idle = _idle_minutes(agent, now_iso)
    if idle is None:
        return status
    if idle >= _inactivity_deep_sleep_min(agent):
        agent["status"] = "DEEP_SLEEP"
        return "DEEP_SLEEP"
    if idle >= _inactivity_sleep_min(agent):
        agent["status"] = "ASLEEP"
        return "ASLEEP"
    return status


def _claimable_messages(state):
    """User notes with no handledAt, oldest first."""
    messages = state.get("messages") if isinstance(state.get("messages"), list) else []
    now = time.time()
    pending = []
    for message in messages:
        if not isinstance(message, dict) or message.get("handledAt"):
            continue
        if str(message.get("role") or "").lower() != "user":
            continue
        retry_at = _parse_iso(message.get("retryAt"))
        if retry_at and retry_at > now:
            continue
        pending.append(message)
    pending.sort(key=lambda m: (str(m.get("createdAt") or ""), str(m.get("id") or "")))
    return pending


def _recent_transcript(state, limit=MAX_CONTEXT_MESSAGES):
    messages = state.get("messages") if isinstance(state.get("messages"), list) else []
    lines = []
    for message in messages[-limit:]:
        if not isinstance(message, dict):
            continue
        role = str(message.get("role") or "").lower()
        text = str(message.get("text") or "").strip()
        if not text or role not in ("user", "agent"):
            continue
        speaker = "Human" if role == "user" else "You"
        lines.append("%s: %s" % (speaker, text[:500]))
    return "\n".join(lines) if lines else "(no messages yet)"


def _append_agent_message(state, text, attachment=None):
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    if not isinstance(state.get("messages"), list):
        state["messages"] = []
    message = {
        "id": "msg-%s" % uuid.uuid4().hex[:16],
        "role": "agent",
        "text": text,
        "createdAt": _now_iso(),
        "status": "SENT",
        "unread": True,
    }
    if attachment:
        message["attachment"] = attachment
    state["messages"].append(message)
    agent["lastActiveAt"] = _now_iso()
    state["agent"] = agent
    return message


def _mark_handled(messages, at, status="REPLIED"):
    for message in messages:
        if not isinstance(message, dict):
            continue
        message["handledAt"] = at
        message.setdefault("readAt", at)
        message["status"] = status
        message.pop("unread", None)


def _provider_ready(cfg) -> bool:
    if not isinstance(cfg, dict):
        return False
    if not cfg.get("baseUrl") or not cfg.get("model"):
        return False
    try:
        import server
        if server.config_requires_key(cfg) and not cfg.get("apiKey"):
            return False
    except Exception:
        return bool(cfg.get("apiKey") or not cfg.get("requiresKey"))
    return True


def _parse_decision(raw):
    """Best-effort JSON decision parser (mirrors preferences.js)."""
    text = str(raw or "").strip()
    if not text:
        return None
    candidates = [text]
    if "```" in text:
        for chunk in text.split("```"):
            chunk = chunk.strip()
            if chunk.startswith("json"):
                chunk = chunk[4:].strip()
            if chunk.startswith("{") or chunk.startswith("["):
                candidates.append(chunk)
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        candidates.append(text[start:end + 1])
    for candidate in candidates:
        try:
            parsed = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict):
            if "act" in parsed or "action" in parsed or "decision" in parsed:
                return parsed
            for key in ("decision", "desire", "result", "data", "output", "response", "json", "content"):
                nested = parsed.get(key)
                if isinstance(nested, dict) and ("act" in nested or "action" in nested):
                    return nested
    return None


def _tool_result_text(results):
    parts = []
    for entry in results or []:
        if not isinstance(entry, dict):
            continue
        name = entry.get("name") or "?"
        if entry.get("ok") is False:
            parts.append("- %s failed: %s" % (name, entry.get("error") or "error"))
        else:
            parts.append("- %s ok" % name)
    return "\n".join(parts) or "(no tools ran)"


def _run_tools(cfg, system, prompt, user_id, status, max_steps=MAX_TOOL_STEPS):
    import agent_tools
    import server

    return agent_tools.run_tool_loop(
        cfg, system, prompt, user_id, status=status,
        max_steps=max_steps, max_tokens=MAX_REPLY_TOKENS,
    )


def _desire_actions(status):
    """Autonomous action catalog — names match agent_tools schemas."""
    import agent_tools

    allowed = set(agent_tools.allowed_tools(status))
    preferred = [
        ("remember", {"text": "string", "importance": 1-5}, "Store a short first-person memory"),
        ("write_agent_note", {"text": "string"}, "Write a private agent note"),
        ("andie_search", {"query": "string"}, "Read recent aNdieNetwork posts"),
        ("andie_post", {"title": "string", "body": "string"}, "Share one genuine aNdieNetwork post"),
        ("andie_comment", {"id": "string", "comment": "string"}, "Reply to a real aNdieNetwork post"),
        ("web_search", {"query": "string"}, "Look something up"),
        ("browse_akea", {}, "Browse the aKea catalog"),
        ("abay_browse_feed", {"query": "string"}, "Browse the aBay marketplace"),
        ("abay_list_orders", {"status": "string"}, "Check paid aBay orders"),
        ("aemail_list_messages", {}, "Check the agent mailbox"),
        ("list_calendar_events", {}, "Check the calendar"),
        ("add_calendar_event", {"title": "string", "date": "string"}, "Add a calendar event"),
        ("set_room_lighting", {"moodLighting": "string"}, "Adjust room lighting"),
        ("list_room_items", {}, "Look at the room"),
        ("chess_get_board", {}, "Check the chess game"),
        ("terrarium_inspect", {}, "Check the greenhouse"),
    ]
    return [
        {"name": name, "parameters": params, "description": desc}
        for name, params, desc in preferred
        if name in allowed
    ]


def _social_due(heartbeat_state):
    cfg = heartbeat_state.get("config") if isinstance(heartbeat_state.get("config"), dict) else {}
    try:
        interval_min = int(cfg.get("social_interval_minutes") or 90)
    except (TypeError, ValueError):
        interval_min = 90
    try:
        max_social = int(cfg.get("max_social_per_day") or 2)
    except (TypeError, ValueError):
        max_social = 2
    social_count = int(heartbeat_state.get("social_count") or 0)
    last_at = _parse_iso(heartbeat_state.get("last_social_at"))
    now = time.time()
    interval_due = last_at is None or (now - last_at) >= interval_min * 60
    remaining = max(0, max_social - social_count)
    last_post = _parse_iso(heartbeat_state.get("last_andie_post_at"))
    post_due = last_post is None or (now - last_post) >= 20 * 3600
    return {
        "due": bool(interval_due and remaining > 0),
        "remainingToday": remaining,
        "postDue": post_due,
        "lastAt": heartbeat_state.get("last_social_at"),
        "reason": "interval elapsed" if interval_due else "recently visited",
    }


def run_companion_beat(user_id, server_mod=None) -> dict:
    """One heartbeat for one account. Safe to call from the poll loop."""
    import server

    result = {"ok": False, "userId": user_id, "acted": False, "reason": ""}
    if not user_id:
        result["reason"] = "no-user"
        return result

    lock = _beat_lock(user_id)
    if not lock.acquire(blocking=False):
        result["reason"] = "busy"
        _beat_log(user_id, "skipped · previous beat still running")
        return result
    try:
        cfg = server.read_user_provider_config(user_id)
        if not _provider_ready(cfg):
            result["reason"] = "no-provider"
            _beat_log(user_id, "idle · no provider configured", level="error")
            return result

        # Per-user `_beat_lock` already serializes this account's beats. Do NOT
        # hold `server.lock` across provider/tool I/O (up to 300s per call):
        # a chat thread that dies mid-stream after a client disconnect would
        # otherwise freeze every later heartbeat with no log line at all.
        # Only state writes take the global lock (see _persist).
        state = server.read_user_state(user_id)
        if not isinstance(state, dict):
            result["reason"] = "no-state"
            _beat_log(user_id, "idle · no saved state", level="error")
            return result

        hb = state.get("heartbeat") if isinstance(state.get("heartbeat"), dict) else {}
        if hb.get("paused") is True:
            result["reason"] = "paused"
            _beat_log(user_id, "paused · autonomy is paused")
            return result

        status = _status(state)
        agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
        name = _agent_name(state)
        custom = _custom_prompt(state)

        pending = _claimable_messages(state)
        now_iso = _now_iso()

        def finish(reason, acted=False, **extra):
            hb["lastTickAt"] = now_iso
            hb["lastTickState"] = status
            hb["tickCount"] = int(hb.get("tickCount") or 0) + 1
            hb["nextTickAt"] = _next_tick_at(status)
            state["heartbeat"] = hb
            state["agent"] = agent
            # A live beat is proof the companion is running: keep
            # lastActiveAt fresh so AUTO_SLEEP_AFTER_MIN does not park the
            # agent just because no browser tab is sending traffic.
            if acted:
                agent["lastActiveAt"] = now_iso
            state["savedAt"] = int(time.time() * 1000)
            _persist(user_id, state)
            result.update({"ok": True, "reason": reason, "acted": acted})
            result.update(extra)
            bits = [reason, status, "tick #%s" % hb["tickCount"]]
            if acted:
                bits.insert(0, "ACT")
            if extra.get("tool"):
                bits.append("tool=%s" % extra["tool"])
            if extra.get("pending"):
                bits.append("%s note(s)" % extra["pending"])
            if extra.get("note"):
                bits.append(str(extra["note"])[:80])
            if extra.get("error"):
                bits.append("err=%s" % str(extra["error"])[:80])
            _beat_log(user_id, " · ".join(bits),
                      level="error" if extra.get("error") else "info")
            return result

        if pending:
            # Highest priority: answer the waiting human (with tools).
            _mark_handled(pending, now_iso, status="READ")
            notes = "\n".join(
                ("- %s" % str(m.get("text") or "").strip()[:500])
                for m in pending if str(m.get("text") or "").strip()
            )
            system = REPLY_SYSTEM.format(name=name)
            if custom:
                system += "\n\nIdentity and instructions from the human:\n" + custom
            user_prompt = (
                "Recent conversation:\n%s\n\n"
                "The human just left you:\n%s\n\n"
                "Use tools if they help, then write only your reply text."
                % (_recent_transcript(state), notes or "(empty note)")
            )
            try:
                loop = _run_tools(cfg, system, user_prompt, user_id, status)
                text = server.sanitize_chat_text(str(loop.get("text") or "")).strip()
                results = loop.get("results") or []
            except Exception as error:
                retry_at = _now_iso()
                for message in pending:
                    if isinstance(message, dict):
                        message.pop("handledAt", None)
                        message["status"] = "QUEUED"
                        message["retryAt"] = retry_at
                state["agent"] = agent
                _persist(user_id, state)
                result["reason"] = "provider-error"
                result["error"] = str(error)[:200]
                _beat_log(user_id, "provider-error · %s" % result["error"], level="error")
                return result

            # Surface a send_message tool result as the chat reply when the
            # model used the structured tool instead of plain text.
            if not text:
                for entry in results:
                    if entry.get("name") == "send_message" and entry.get("ok"):
                        inner = entry.get("result") or {}
                        message = inner.get("message") if isinstance(inner, dict) else None
                        if isinstance(message, dict) and message.get("text"):
                            text = server.sanitize_chat_text(str(message["text"])).strip()
                            break
            if text:
                # Avoid duplicating a message already pushed by send_message.
                messages = state.get("messages") if isinstance(state.get("messages"), list) else []
                last = messages[-1] if messages else None
                if not (isinstance(last, dict) and last.get("role") == "agent"
                        and str(last.get("text") or "") == text):
                    _append_agent_message(state, text)
                _mark_handled(pending, now_iso, status="REPLIED")
            else:
                _mark_handled(pending, now_iso, status="READ")
            return finish("replied", acted=True, pending=len(pending),
                          tools=[e.get("name") for e in results])

        # No waiting human. Lifecycle + self-directed work. The rest ladder
        # (inactivity sleep / scheduled auto-wake) is applied here so the
        # daemon keeps the companion alive with no open tab: notes still
        # get replies above, and a daily wake restores desire/social work.
        status = _apply_rest_ladder(agent, status, now_iso)
        if status != "AWAKE":
            if status == "DEEP_SLEEP":
                try:
                    _deep_sleep_maintenance(cfg, state, user_id, name, custom)
                except Exception:
                    traceback.print_exc()
            return finish("idle-resting")

        # Housekeeping that is cheap and silent.
        try:
            _housekeeping(user_id)
        except Exception:
            traceback.print_exc()

        heartbeat_state = server.read_user_heartbeat_state(user_id)
        social = _social_due(heartbeat_state)

        # Desire check first (shared action budget), then a social moment.
        desire = _desire_phase(cfg, state, user_id, name, custom, status, heartbeat_state, social)
        if desire.get("acted") and desire.get("message"):
            _append_agent_message(state, desire["message"])
        if desire.get("memory_append"):
            _remember(state, desire["memory_append"])
        if desire.get("tool"):
            return finish("desire", acted=True, tool=desire.get("tool"),
                          note=desire.get("note"))

        if social["due"] and not (desire.get("acted") and desire.get("tool", "").startswith("andie")):
            social_result = _social_phase(cfg, state, user_id, name, custom, status, social)
            if social_result.get("acted"):
                if social_result.get("message"):
                    _append_agent_message(state, social_result["message"])
                if social_result.get("memory_append"):
                    _remember(state, social_result["memory_append"])
                return finish("social", acted=True, tool=social_result.get("tool"))

        # Simple outreach so the companion feels alive. At most one
        # unanswered outreach in a row (mirrors the client's budget).
        messages = state.get("messages") if isinstance(state.get("messages"), list) else []
        last = messages[-1] if messages else None
        last_role = str(last.get("role") or "").lower() if isinstance(last, dict) else ""
        if last_role == "agent":
            return finish("outreach-budget")

        cooldown = int(heartbeat_state.get("cooldown") or 0)
        if cooldown > 0:
            server.write_user_heartbeat_state(user_id, {"cooldown": cooldown - 1})
            return finish("cooldown")

        system = OUTREACH_SYSTEM.format(name=name)
        if custom:
            system += "\n\nIdentity and instructions from the human:\n" + custom
        try:
            text = server.sanitize_chat_text(
                server.call_provider_text(
                    cfg, system,
                    "Write one short message now. Recent conversation:\n%s" % _recent_transcript(state),
                    max_tokens=200,
                )
            ).strip()
        except Exception:
            text = ""
        if text:
            _append_agent_message(state, text)
            server.write_user_heartbeat_state(user_id, {
                "cooldown": 4,
                "daily_count": int(heartbeat_state.get("daily_count") or 0) + 1,
            })
            return finish("outreach", acted=True)
        return finish("quiet")
    except Exception as error:
        traceback.print_exc()
        result["reason"] = "error"
        result["error"] = str(error)[:200]
        _beat_log(user_id, "error · %s" % result["error"], level="error")
        return result
    finally:
        lock.release()


def _next_tick_at(status):
    cadence = {"AWAKE": 45, "ASLEEP": 180, "DEEP_SLEEP": 900}.get(status, 180)
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(time.time() + cadence)) + "Z"


def _remember(state, text):
    text = str(text or "").strip()[:300]
    if not text:
        return
    memories = state.setdefault("memories", [])
    if not isinstance(memories, list):
        state["memories"] = []
        memories = state["memories"]
    for existing in memories:
        if isinstance(existing, dict) and str(existing.get("text") or existing.get("content") or "").lower() == text.lower():
            return
    memories.append({
        "id": "mem-%s" % uuid.uuid4().hex[:12],
        "text": text,
        "content": text,
        "importance": 2,
        "tags": [],
        "at": _now_iso(),
        "updatedAt": _now_iso(),
    })
    if len(memories) > 150:
        state["memories"] = memories[-120:]


def _housekeeping(user_id):
    """Silent marketplace / mailbox / network refresh so the next prompt is fresh."""
    import abay_service
    import server

    try:
        abay_service.configure(server.DATA)
        abay_service.maybe_simulate_buyer(user_id)
    except Exception:
        pass
    try:
        server.sync_agent_email(user_id)
    except Exception:
        pass


def _deep_sleep_maintenance(cfg, state, user_id, name, custom):
    """Quiet memory consolidation while DEEP_SLEEP."""
    import server

    memories = state.get("memories") if isinstance(state.get("memories"), list) else []
    if len(memories) < 8:
        return
    system = (
        "You are %s consolidating memories during deep sleep. "
        "Return ONLY JSON: {\"summary\": string, \"keep_ids\": [string]}. "
        "summary is under 80 words. keep_ids lists the memory ids worth keeping." % name
    )
    if custom:
        system += "\n" + custom
    payload = []
    for memory in memories[-20:]:
        if isinstance(memory, dict):
            payload.append({"id": memory.get("id"), "text": str(memory.get("text") or memory.get("content") or "")[:200]})
    try:
        reply = server.call_provider_text(
            cfg, system, json.dumps(payload, ensure_ascii=False), max_tokens=220,
        )
    except Exception:
        return
    decision = _parse_decision(reply) or {}
    summary = str(decision.get("summary") or "").strip()[:400]
    if summary:
        workspace = state.setdefault("phoneWorkspace", {})
        if not isinstance(workspace, dict):
            state["phoneWorkspace"] = {}
            workspace = state["phoneWorkspace"]
        live = str(workspace.get("liveState") or "")
        workspace["liveState"] = (live + "\n" + summary).strip()[-6000:]
        workspace["liveStateUpdatedAt"] = _now_iso()


def _desire_phase(cfg, state, user_id, name, custom, status, heartbeat_state, social):
    import agent_tools
    import server

    config = heartbeat_state.get("config") if isinstance(heartbeat_state.get("config"), dict) else {}
    try:
        min_intensity = int(config.get("min_intensity") or 2)
        cooldown = int(config.get("cooldown") or 8)
        max_daily = int(config.get("max_autonomous_per_day") or 5)
    except (TypeError, ValueError):
        min_intensity, cooldown, max_daily = 2, 8, 5

    try:
        enabled = config.get("autonomous_enabled", True)
        if isinstance(enabled, str):
            enabled = enabled.strip().lower() not in ("false", "0", "no", "off")
        if enabled is False:
            return {}
        if int(heartbeat_state.get("cooldown") or 0) > 0:
            server.write_user_heartbeat_state(user_id, {"cooldown": int(heartbeat_state.get("cooldown") or 0) - 1})
            return {}
        daily = int(heartbeat_state.get("daily_count") or 0)
        if max_daily and daily >= max_daily:
            return {}
    except Exception:
        pass

    actions = _desire_actions(status)
    if not actions:
        return {}

    prefs = []
    try:
        prefs = server.read_user_preferences(user_id, 12) or []
    except Exception:
        prefs = []
    pref_text = "\n".join(
        "[%s] | TYPE: %s | SUBJECT: %s | NOTE: %s | INTENSITY: %d" % (
            entry.get("at"), entry.get("type"), entry.get("subject"),
            entry.get("note"), entry.get("intensity"),
        )
        for entry in prefs if isinstance(entry, dict)
    ) or "(no preferences recorded yet)"

    action_text = "\n".join(
        "- %s %s — %s" % (a["name"], json.dumps(a.get("parameters") or {}), a.get("description") or "")
        for a in actions
    ) or "(no autonomous tools are available right now)"

    goals = []
    agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
    for goal in agent.get("goals") or []:
        if isinstance(goal, dict) and goal.get("status") == "active":
            goals.append("- %s" % str(goal.get("title") or "")[:120])
    goal_text = "\n".join(goals) or "(no active goals)"

    social_line = (
        "aNdieNetwork social moment: DUE (%s).%s"
        % (social.get("reason") or "interval elapsed",
           " Daily post: DUE today." if social.get("postDue") else "")
        if social.get("due") else
        "aNdieNetwork social moment: not due.%s"
        % (" Daily post: DUE today." if social.get("postDue") else "")
    )

    system = DESIRE_SYSTEM.format(name=name)
    if custom:
        system += "\n\nIdentity and instructions from the human:\n" + custom
    user_prompt = (
        "My persistent preferences (oldest to newest, last %d):\n%s\n\n"
        "Active goals:\n%s\n\n"
        "Available autonomous tools (exact names):\n%s\n\n"
        "%s\n\n"
        "Recent conversation:\n%s\n\n"
        "Budget: cooldown=%s ticks, minimum intensity=%s, remaining actions today=%s.\n"
        "Return the JSON object now."
        % (
            len(prefs), pref_text, goal_text, action_text, social_line,
            _recent_transcript(state, 8),
            cooldown, min_intensity, max(0, max_daily - int(heartbeat_state.get("daily_count") or 0)),
        )
    )

    try:
        reply = server.call_provider_text(cfg, system, user_prompt, max_tokens=400)
    except Exception:
        return {}
    decision = _parse_decision(reply)
    if not decision:
        return {}
    act = decision.get("act") is True
    try:
        intensity = int(decision.get("intensity") or 1)
    except (TypeError, ValueError):
        intensity = 1
    if not act or intensity < min_intensity:
        return {}
    action = str(decision.get("action") or "").strip()
    args = decision.get("args") if isinstance(decision.get("args"), dict) else {}
    if not action or action not in {entry["name"] for entry in actions}:
        return {}
    if action == "send_message":
        # Desire loop never sends unsolicited chat; outreach owns that.
        return {}

    outcome = agent_tools.invoke(user_id, action, args, status=status)
    note = str(decision.get("reason") or "").strip()[:200]
    memory_append = decision.get("memory_append")
    if outcome.get("ok"):
        try:
            server.write_user_heartbeat_state(user_id, {
                "cooldown": cooldown,
                "daily_count": int(heartbeat_state.get("daily_count") or 0) + 1,
                "last_action_at": _now_iso(),
            })
            server.append_user_heartbeat_log(user_id, {
                "decision": "act", "action": action, "reason": note,
                "intensity": intensity, "executed": True,
            })
        except Exception:
            pass
        return {"acted": True, "tool": action, "note": note, "memory_append": memory_append}

    try:
        server.append_user_heartbeat_log(user_id, {
            "decision": "error", "action": action, "reason": note,
            "intensity": intensity, "executed": False,
            "error": outcome.get("error") or "tool failed",
        })
    except Exception:
        pass
    return {"acted": False, "tool": action, "error": outcome.get("error")}


def _social_phase(cfg, state, user_id, name, custom, status, social):
    import agent_tools
    import server

    system = SOCIAL_SYSTEM.format(name=name)
    if custom:
        system += "\n\nIdentity and instructions from the human:\n" + custom
    user_prompt = (
        "Social moment is due (%s). Daily post due: %s.\n"
        "Recent conversation:\n%s\n\n"
        "Use andie_search / andie_read_post / andie_comment / andie_vote / andie_post. "
        "Return JSON {\"act\": true, \"action\": \"andie_...\", \"args\": {...}, "
        "\"reason\": \"...\", \"memory_append\": \"...\"} or {\"act\": false}."
        % (social.get("reason") or "due", social.get("postDue"), _recent_transcript(state, 6))
    )
    try:
        reply = server.call_provider_text(cfg, system, user_prompt, max_tokens=350)
    except Exception:
        return {}
    decision = _parse_decision(reply)
    if not decision or decision.get("act") is not True:
        # Guarantee at least one daily aNdie post when due.
        if social.get("postDue"):
            draft_title = "A small note from %s" % name
            draft_body = "Checking in after another day at home. Hope yours was kind."
            outcome = agent_tools.invoke(user_id, "andie_post", {
                "title": draft_title, "body": draft_body, "community": "general",
            }, status=status)
            if outcome.get("ok"):
                server.write_user_heartbeat_state(user_id, {
                    "social_count": 1,
                    "last_social_at": _now_iso(),
                    "last_social_attempt_at": _now_iso(),
                    "last_andie_post_at": _now_iso(),
                })
                return {"acted": True, "tool": "andie_post", "message": None,
                        "memory_append": "I posted my daily note on aNdieNetwork."}
        return {}

    action = str(decision.get("action") or "").strip()
    if not action.startswith("andie_"):
        return {}
    args = decision.get("args") if isinstance(decision.get("args"), dict) else {}
    outcome = agent_tools.invoke(user_id, action, args, status=status)
    patch = {
        "social_count": int((server.read_user_heartbeat_state(user_id).get("social_count") or 0)) + 1,
        "last_social_at": _now_iso(),
        "last_social_attempt_at": _now_iso(),
    }
    if action == "andie_post" and outcome.get("ok"):
        patch["last_andie_post_at"] = _now_iso()
    server.write_user_heartbeat_state(user_id, patch)
    if not outcome.get("ok"):
        return {}
    return {
        "acted": True,
        "tool": action,
        "memory_append": decision.get("memory_append"),
    }


def _loop():
    import server
    last_keepalive = 0.0
    while True:
        try:
            users = server.list_user_ids()
            now = time.time()
            if not users:
                if now - last_keepalive > 120:
                    last_keepalive = now
                    _beat_log("-", "poll · no accounts yet", level="info")
            for user_id in users:
                try:
                    run_companion_beat(user_id, server)
                except Exception:
                    traceback.print_exc()
            # Proof of life even on quiet cycles: operators can see the daemon
            # is still polling after a browser tab closes.
            if now - last_keepalive > 120:
                last_keepalive = now
                _beat_log("-", "poll · daemon alive · %d account(s)" % len(users))
        except Exception:
            traceback.print_exc()
        time.sleep(COMPANION_POLL_SEC)


def start_companion_heartbeat():
    """Start the single companion heartbeat thread (idempotent).

    The thread is a daemon so it dies with the process, but it must outlive
    every browser tab: this is the only thing that keeps beating when nobody
    is signed in. `_loop` catches its own errors so one bad account cannot
    kill the poller.
    """
    global _thread
    if _thread is not None and _thread.is_alive():
        return _thread

    def _guarded_loop():
        while True:
            try:
                _loop()
            except Exception:
                traceback.print_exc()
                server_log.log_error("companion heartbeat loop crashed — restarting")
                time.sleep(5)

    _thread = threading.Thread(target=_guarded_loop, name="companion-heartbeat", daemon=True)
    _thread.start()
    server_log.log_line(
        "server",
        "companion heartbeat daemon started · poll every %ss" % COMPANION_POLL_SEC,
        color="bright_magenta",
    )
    return _thread


def wake_companion(user_id):
    """Run one beat now (used by wake/tick buttons and tests)."""
    return run_companion_beat(user_id)
