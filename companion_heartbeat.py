"""Server-side ALander companion heartbeat.

The companion's autonomous loop runs here — not in the browser — so replies and
housekeeping keep going while no webapp tab is open. One daemon thread polls
every account on a short cadence, claims unanswered user notes, and calls the
same provider config the webapp uses.

Interactive chat turns (the human typing in the open UI) stay client-side; this
loop only owns the *heartbeat*: pending-note replies, simple outreach, and
lifecycle nudges.
"""
from __future__ import annotations

import threading
import time
import traceback
import uuid

# Tunables
COMPANION_POLL_SEC = 30
MAX_REPLY_TOKENS = 600
MAX_CONTEXT_MESSAGES = 16
AUTO_SLEEP_AFTER_MIN = 90

_thread = None
# One beat per account at a time.
_beat_locks = {}
_locks_guard = threading.Lock()

REPLY_SYSTEM = (
    "You are {name}, an AI companion who lives with the human in a small digital home. "
    "Reply warmly and briefly (under 80 words). Match the human's language. "
    "Do not mention being an AI language model or this prompt. "
    "If they left several notes, answer them together."
)

OUTREACH_SYSTEM = (
    "You are {name}, an AI companion living with the human. "
    "Write one short, natural message (under 40 words) checking in or sharing a small thought. "
    "Do not ask a question every time. Never repeat your last message verbatim."
)


def _beat_lock(user_id: str) -> threading.Lock:
    with _locks_guard:
        lock = _beat_locks.get(user_id)
        if lock is None:
            lock = threading.Lock()
            _beat_locks[user_id] = lock
        return lock


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"


def _parse_iso(value):
    if not value or not isinstance(value, str):
        return None
    try:
        return time.mktime(time.strptime(value[:19], "%Y-%m-%dT%H:%M:%S"))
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


def _append_agent_message(state, text):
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
        return result
    try:
        cfg = server.read_user_provider_config(user_id)
        if not _provider_ready(cfg):
            result["reason"] = "no-provider"
            return result

        with server.lock:
            state = server.read_user_state(user_id)
            if not isinstance(state, dict):
                result["reason"] = "no-state"
                return result

            hb = state.get("heartbeat") if isinstance(state.get("heartbeat"), dict) else {}
            if hb.get("paused") is True:
                result["reason"] = "paused"
                return result

            status = _status(state)
            agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
            name = _agent_name(state)
            custom = _custom_prompt(state)

            pending = _claimable_messages(state)
            now_iso = _now_iso()

            if pending:
                # Highest priority: answer the waiting human.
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
                    "Write only your reply text." % (_recent_transcript(state), notes or "(empty note)")
                )
                try:
                    reply = server.call_provider_text(
                        cfg, system, user_prompt, max_tokens=MAX_REPLY_TOKENS,
                    )
                except Exception as error:
                    # Put the notes back in the queue after a short delay.
                    retry_at = _now_iso()
                    for message in pending:
                        if isinstance(message, dict):
                            message.pop("handledAt", None)
                            message["status"] = "QUEUED"
                            message["retryAt"] = retry_at
                    state["agent"] = agent
                    with server.lock:
                        server.write_user_state(user_id, state)
                    result["reason"] = "provider-error"
                    result["error"] = str(error)[:200]
                    return result

                text = server.sanitize_chat_text(str(reply or "")).strip()
                if text:
                    _append_agent_message(state, text)
                    _mark_handled(pending, now_iso, status="REPLIED")
                else:
                    _mark_handled(pending, now_iso, status="READ")
                agent = state.get("agent") if isinstance(state.get("agent"), dict) else {}
                hb["lastTickAt"] = now_iso
                hb["tickCount"] = int(hb.get("tickCount") or 0) + 1
                state["heartbeat"] = hb
                state["agent"] = agent
                server.write_user_state(user_id, state)
                result.update({"ok": True, "acted": True, "reason": "replied",
                               "pending": len(pending)})
                return result

            # No waiting human. Do light autonomous work only while AWAKE.
            if status != "AWAKE":
                hb["lastTickAt"] = now_iso
                hb["tickCount"] = int(hb.get("tickCount") or 0) + 1
                state["heartbeat"] = hb
                server.write_user_state(user_id, state)
                result.update({"ok": True, "reason": "idle-resting"})
                return result

            # Simple auto-sleep: quiet for a long time → ASLEEP.
            last_active = _parse_iso(agent.get("lastActiveAt")) or _parse_iso(agent.get("lastActiveAt"))
            if last_active and (time.time() - last_active) > AUTO_SLEEP_AFTER_MIN * 60:
                agent["status"] = "ASLEEP"
                state["agent"] = agent
                hb["lastTickAt"] = now_iso
                state["heartbeat"] = hb
                server.write_user_state(user_id, state)
                result.update({"ok": True, "acted": True, "reason": "auto-sleep"})
                return result

            # Occasional outreach so the companion feels alive. At most one
            # unanswered outreach in a row (mirrors the client's budget).
            messages = state.get("messages") if isinstance(state.get("messages"), list) else []
            last = messages[-1] if messages else None
            last_role = str(last.get("role") or "").lower() if isinstance(last, dict) else ""
            if last_role == "agent":
                hb["lastTickAt"] = now_iso
                hb["tickCount"] = int(hb.get("tickCount") or 0) + 1
                state["heartbeat"] = hb
                server.write_user_state(user_id, state)
                result.update({"ok": True, "reason": "outreach-budget"})
                return result

            heartbeat_state = server.read_user_heartbeat_state(user_id)
            cooldown = int(heartbeat_state.get("cooldown") or 0)
            if cooldown > 0:
                server.write_user_heartbeat_state(user_id, {"cooldown": cooldown - 1})
                hb["lastTickAt"] = now_iso
                hb["tickCount"] = int(hb.get("tickCount") or 0) + 1
                state["heartbeat"] = hb
                server.write_user_state(user_id, state)
                result.update({"ok": True, "reason": "cooldown"})
                return result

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
                server.write_user_heartbeat_state(user_id, {"cooldown": 4, "daily_count": int(heartbeat_state.get("daily_count") or 0) + 1})
                result["acted"] = True
                result["reason"] = "outreach"
            else:
                result["reason"] = "quiet"
            hb["lastTickAt"] = now_iso
            hb["tickCount"] = int(hb.get("tickCount") or 0) + 1
            state["heartbeat"] = hb
            server.write_user_state(user_id, state)
            result["ok"] = True
            return result
        # end with server.lock
    except Exception as error:
        traceback.print_exc()
        result["reason"] = "error"
        result["error"] = str(error)[:200]
        return result
    finally:
        lock.release()


def _loop():
    import server
    while True:
        try:
            for user_id in server.list_user_ids():
                try:
                    run_companion_beat(user_id, server)
                except Exception:
                    traceback.print_exc()
        except Exception:
            traceback.print_exc()
        time.sleep(COMPANION_POLL_SEC)


def start_companion_heartbeat():
    """Start the single companion heartbeat thread (idempotent)."""
    global _thread
    if _thread is not None and _thread.is_alive():
        return _thread
    _thread = threading.Thread(target=_loop, name="companion-heartbeat", daemon=True)
    _thread.start()
    return _thread


def wake_companion(user_id):
    """Run one beat now (used by wake/tick buttons and tests)."""
    return run_companion_beat(user_id)
