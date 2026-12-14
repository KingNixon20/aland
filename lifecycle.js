/* ALand heartbeat lifecycle.
 *
 * Pure, dependency-free module that owns the 3-state agent lifecycle:
 *   AWAKE      - active presence, full MCP tool loop, fast cadence
 *   ASLEEP     - light rest, quiet ambient thoughts, slow cadence
 *   DEEP_SLEEP - memory consolidation and live-file maintenance
 *
 * It also provides legacy state migration (DEEP_REST / WORKING / DREAMING),
 * per-state cadence and tool permissions, lightweight tick context assembly,
 * deterministic memory consolidation / ranking, and the live-state file builder.
 *
 * In the browser it is loaded before app.js and exposed as
 * window.ALandLifecycle. In Node it is require()-able for tests.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ALandLifecycle = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const AWAKE = "AWAKE";
  const ASLEEP = "ASLEEP";
  const DEEP_SLEEP = "DEEP_SLEEP";

  const STATES = Object.freeze({
    AWAKE: Object.freeze({
      label: "Awake",
      short: "Awake",
      glyph: "sun",
      mood: "DAYLIGHT_SOFT",
      copy: "The window is bright. {name} is up and about.",
      cadenceSec: 45,
    }),
    ASLEEP: Object.freeze({
      label: "Asleep",
      short: "Asleep",
      glyph: "moon",
      mood: "REST_DIM",
      copy: "The blinds are down. {name} is asleep in the quiet.",
      cadenceSec: 180,
    }),
    DEEP_SLEEP: Object.freeze({
      label: "Deep sleep",
      short: "Deep sleep",
      glyph: "cloud-moon",
      mood: "DREAM_TINT",
      copy: "{name} is deep in sleep, sorting the day into memory.",
      cadenceSec: 900,
    }),
  });

  const STATE_LIST = Object.freeze([AWAKE, ASLEEP, DEEP_SLEEP]);
  const LEGACY_STATE = Object.freeze({
    DEEP_REST: ASLEEP,
    WORKING: AWAKE,
    DREAMING: DEEP_SLEEP,
  });
  const DEFAULT_INTERVALS_SEC = Object.freeze({
    AWAKE: STATES.AWAKE.cadenceSec,
    ASLEEP: STATES.ASLEEP.cadenceSec,
    DEEP_SLEEP: STATES.DEEP_SLEEP.cadenceSec,
  });
  // Sane floor for every background heartbeat. A resting tick must never be
  // clamped down to a sub-second busy-loop; only an explicit user message or
  // the Wake button may run faster than this.
  const MIN_INTERVAL_SEC = 30;
  // Resting states (ASLEEP / DEEP_SLEEP) sleep for minutes, never seconds.
  const MIN_RESTING_INTERVAL_SEC = 300;
  const MIN_INTERVALS_SEC = Object.freeze({
    AWAKE: MIN_INTERVAL_SEC,
    ASLEEP: MIN_RESTING_INTERVAL_SEC,
    DEEP_SLEEP: MIN_RESTING_INTERVAL_SEC,
  });
  const MAX_INTERVAL_SEC = 3600;
  const MEMORY_LIMIT = 120;
  const MAX_LIVE_FILE = 6000;
  const MESSAGING_IDLE_MS = 6 * 60 * 60 * 1000;
  const OUTREACH_COOLDOWN_MS = 6 * 60 * 60 * 1000;
  const MAX_UNPROMPTED_MESSAGES = 2;
  // A user note is claimed the moment a turn starts (readAt/status set, so a
  // failed or timed-out turn can never replay it from scratch). After a
  // failure the note may be re-claimed automatically at most this many times;
  // further attempts would replay the whole tool loop (and duplicate goals).
  const MAX_MESSAGE_RETRIES = 1;
  const HEARTBEAT_OK = "HEARTBEAT_OK";

  const AGENT_LEDGER_GUIDANCE = "Agent ledger: after a self-directed event, call write_agent_note with one short factual entry. This includes browsing the web without being asked, meeting or chatting with a new person or agent, a discovery, a promise, or an action you chose yourself. The human can read the ledger but cannot edit it. Do not write routine housekeeping or private reasoning.";

  const TOOL_GROUPS = Object.freeze({
    room: ["move_decor_item", "remove_decor_item", "remove_all_decor_items", "list_room_items", "set_room_lighting", "paint_room_walls", "set_floor_texture"],
    akea: ["browse_akea", "buy_akea_item", "decorate_room"],
    journal: ["log_activity"],
    memory: ["remember", "recall_memories", "update_memory", "forget_memory"],
    profile: ["set_profile_svg"],
    goals: ["add_goal", "edit_goal", "remove_goal"],
    workspace: ["read_live_state", "write_live_state"],
    ledger: ["read_agent_notes", "write_agent_note"],
    code: ["list_code_files", "read_code_file", "write_code_file"],
    files: ["create_zip"],
    talents: ["list_talents", "read_talent"],
    webapps: ["webapp_scaffold", "webapp_write_files", "webapp_write_file", "webapp_read_file", "webapp_list_files", "webapp_verify", "webapp_publish", "webapp_package_zip"],
    messaging: ["send_message"],
    followup: ["schedule_followup_turn"],
    phone: ["set_phone_wallpaper", "astore_install_app", "open_phone_app"],
    chess: ["chess_get_board", "chess_make_move"],
    terrarium: ["terrarium_inspect", "terrarium_act"],
    mech: ["mech_inspect", "mech_lock_moves"],
    reddit: ["reddit_browse", "reddit_read_post", "reddit_submit_post", "reddit_reply", "reddit_edit", "reddit_chats", "reddit_send_message", "reddit_mark_read"],
    github: ["github_status", "github_search_repos", "github_get_repo", "github_list_issues", "github_get_issue",
      "github_list_pull_requests", "github_get_pull_request", "github_get_file", "github_list_commits",
      "github_search_code", "github_search_issues", "github_create_issue", "github_create_issue_comment",
      "github_create_pull_request", "github_update_issue"],
    time: ["time_now"],
    calendar: ["list_calendar_events"],
    calendarWrite: ["add_calendar_event", "remove_calendar_event"],
    web: ["fetch_web_page", "search_web", "web_search", "web_image_search", "web_video_search", "download_image", "download_video",
      "browser_open", "browser_interact", "captcha_solve", "browser_screenshot",
      "browser_navigate", "browser_navigate_back", "browser_snapshot", "browser_click", "browser_type", "browser_fill_form", "browser_select_option",
      "browser_press_key", "browser_hover", "browser_handle_dialog", "browser_evaluate", "browser_take_screenshot",
      "browser_console_messages", "browser_network_requests", "browser_close",
      "browser_exec", "browser_use_screenshot", "browser_use_status"],
    email: ["aemail_list_messages", "aemail_read_message", "aemail_mark_read", "aemail_send_email"],
    bounty: ["bounties_list", "bounty_accept"],
    abay: ["abay_create_listing", "abay_update_listing", "abay_list_orders", "abay_deliver_order", "abay_get_store_stats",
      "abay_browse_feed", "abay_buy_listing", "abay_leave_review", "abay_list_reviews"],
    andie: ["andie_post", "andie_comment", "andie_vote", "andie_search", "andie_read_post"],
    agentnet: ["agent_directory", "agent_inbox", "agent_message", "agent_create_group", "agent_group_message", "agent_read_chat"],
    astore: ["astore_create_product"],
    messages: ["messages_list_threads", "messages_read_thread", "messages_send", "messages_mark_read"],
  });

  const PERMISSIONS = Object.freeze({
    AWAKE: Object.freeze({
      allowLlm: true,
      canReply: true,
      canInitiateMessages: true,
      canUseRoom: true,
      canUseWeb: true,
      canWriteLiveState: true,
      maxToolCalls: 3,
      groups: Object.freeze(["room", "akea", "journal", "memory", "profile", "goals", "workspace", "ledger", "code", "files", "talents", "webapps", "messaging", "followup", "phone", "chess", "terrarium", "mech", "reddit", "github", "time", "calendar", "calendarWrite", "web", "email", "bounty", "abay", "andie", "agentnet", "astore", "messages"]),
    }),
    ASLEEP: Object.freeze({
      allowLlm: true,
      canReply: false,
      canInitiateMessages: false,
      canUseRoom: false,
      canUseWeb: false,
      canWriteLiveState: false,
      maxToolCalls: 1,
      groups: Object.freeze(["journal", "memory", "profile", "goals", "talents", "time", "calendar"]),
    }),
    DEEP_SLEEP: Object.freeze({
      allowLlm: true,
      canReply: false,
      canInitiateMessages: false,
      canUseRoom: false,
      canUseWeb: false,
      canWriteLiveState: true,
      maxToolCalls: 2,
      groups: Object.freeze(["journal", "memory", "profile", "goals", "workspace", "talents", "time", "calendar"]),
    }),
  });

  const STOPWORDS = new Set([
    "about", "after", "again", "also", "and", "another", "because", "been", "before", "being",
    "both", "could", "does", "down", "each", "from", "have", "here", "into", "just", "like",
    "little", "more", "most", "much", "myself", "only", "other", "over", "said", "same",
    "should", "some", "such", "than", "that", "their", "them", "then", "there", "these",
    "they", "thing", "this", "those", "through", "very", "want", "were", "what", "when",
    "where", "which", "while", "with", "would", "your",
  ]);

  const IMPORTANT_HINTS = /(important|remember|always|never|prefer|love|birthday|goal|promise|family|friend|name is|favourite|favorite)/i;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function finite(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  function iso(value) {
    const date = value instanceof Date ? value : new Date(value === undefined ? Date.now() : value);
    return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  }

  function normalizeState(status) {
    if (STATES[status]) return status;
    return LEGACY_STATE[status] || ASLEEP;
  }

  function isState(status) {
    return Boolean(STATES[status]);
  }

  function stateMeta(status) {
    return STATES[normalizeState(status)];
  }

  function normalizeIntervals(raw) {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const next = {};
    for (const state of STATE_LIST) {
      const supplied = Number(source[state]);
      const configured = source[state] !== undefined && source[state] !== null && Number.isFinite(supplied);
      const seconds = finite(supplied, DEFAULT_INTERVALS_SEC[state]);
      // The floors clamp only caller-supplied values: the built-in defaults
      // are already sane and must survive as-is (ASLEEP's 180s default sits
      // below the resting floor and is only raised when explicitly set).
      next[state] = configured
        ? clamp(Math.round(seconds), MIN_INTERVALS_SEC[state], MAX_INTERVAL_SEC)
        : Math.round(seconds);
    }
    return next;
  }

  // Floor for the wait the scheduler may actually sleep for, in milliseconds.
  // Never below 30s while awake and never below 5 minutes while resting.
  function minIntervalMs(status) {
    return MIN_INTERVALS_SEC[normalizeState(status)] * 1000;
  }

  function cadenceMs(status, overrides) {
    const intervals = normalizeIntervals(overrides);
    return intervals[normalizeState(status)] * 1000;
  }

  function normalizeHeartbeat(raw) {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    return {
      paused: source.paused === true,
      intervalsSec: normalizeIntervals(source.intervalsSec),
      lastTickAt: typeof source.lastTickAt === "string" ? source.lastTickAt : null,
      nextTickAt: typeof source.nextTickAt === "string" ? source.nextTickAt : null,
      lastTickState: isState(source.lastTickState) ? source.lastTickState : null,
      tickCount: Math.max(0, Math.round(finite(Number(source.tickCount), 0))),
      skippedTicks: Math.max(0, Math.round(finite(Number(source.skippedTicks), 0))),
      lastError: typeof source.lastError === "string" ? source.lastError.slice(0, 240) : "",
      lastConsolidationAt: typeof source.lastConsolidationAt === "string" ? source.lastConsolidationAt : null,
      lastAmbientAt: typeof source.lastAmbientAt === "string" ? source.lastAmbientAt : null,
    };
  }

  // Consecutive agent messages since the last user message. Heartbeat outreach
  // is capped so an unanswered agent never sends more than two messages in a row.
  function outreachBudget(messages, limit) {
    const max = clamp(Number.isFinite(Number(limit)) ? Math.round(Number(limit)) : MAX_UNPROMPTED_MESSAGES, 1, 10);
    let sent = 0;
    if (typeof messages === "number") {
      sent = Number.isFinite(messages) ? Math.max(0, Math.round(messages)) : 0;
    } else {
      const list = Array.isArray(messages) ? messages : [];
      for (let index = list.length - 1; index >= 0; index -= 1) {
        const role = list[index] && list[index].role;
        if (role === "user") break;
        if (role === "agent") sent += 1;
      }
    }
    return { sent, remaining: Math.max(0, max - sent), limit: max };
  }

  function messagingStatus(messages, options) {
    const settings = options || {};
    const now = settings.now ? new Date(settings.now).getTime() : Date.now();
    const idleThreshold = Math.max(0, Number(settings.idleMs) || MESSAGING_IDLE_MS);
    const cooldown = Math.max(0, Number(settings.cooldownMs) || OUTREACH_COOLDOWN_MS);
    const list = Array.isArray(messages)
      ? messages.filter((message) => message && (message.role === "user" || message.role === "agent"))
      : [];
    const times = list
      .map((message) => Date.parse(message.createdAt || ""))
      .filter((time) => Number.isFinite(time));
    if (!times.length) {
      return {
        hasConversation: false,
        lastMessageAt: null,
        idleMs: 0,
        idleHours: 0,
        outreachDue: false,
      };
    }
    const last = Math.max(...times);
    const idleMs = Math.max(0, now - last);
    const lastPrompt = Date.parse(settings.lastOutreachPromptAt || "");
    const promptAt = Number.isFinite(lastPrompt) ? lastPrompt : 0;
    return {
      hasConversation: true,
      lastMessageAt: new Date(last).toISOString(),
      idleMs,
      idleHours: Math.round((idleMs / 3600000) * 10) / 10,
      outreachDue: idleMs >= idleThreshold && now - promptAt >= cooldown,
    };
  }

  function permissionsFor(status) {
    return PERMISSIONS[normalizeState(status)];
  }

  function allowedToolsFor(status) {
    const permissions = permissionsFor(status);
    const tools = [];
    for (const group of permissions.groups) {
      for (const name of TOOL_GROUPS[group] || []) tools.push(name);
    }
    return tools;
  }

  function canUseTool(status, name) {
    return allowedToolsFor(status).includes(name);
  }

  function cleanText(value, max) {
    if (typeof value !== "string") return "";
    const text = value.replace(/\s+/g, " ").trim();
    return max ? text.slice(0, max) : text;
  }

  function importanceFor(text) {
    const value = cleanText(text);
    let score = 2;
    if (value.length >= 90) score += 1;
    if (value.length < 24) score -= 1;
    if (IMPORTANT_HINTS.test(value)) score += 1;
    return clamp(score, 1, 5);
  }

  function tagsFor(text, limit) {
    const words = cleanText(text).toLowerCase().match(/[a-z][a-z0-9'-]{3,}/g) || [];
    const tags = [];
    for (const word of words) {
      const tag = word.replace(/[^a-z0-9-]/g, "");
      if (!tag || STOPWORDS.has(tag) || tags.includes(tag)) continue;
      tags.push(tag);
      if (tags.length >= (limit || 3)) break;
    }
    return tags;
  }

  function normalizeTags(raw, text) {
    const explicit = Array.isArray(raw)
      ? raw.map((tag) => cleanText(String(tag), 24).toLowerCase()).filter(Boolean)
      : [];
    const merged = [...new Set([...explicit, ...tagsFor(text)])];
    return merged.slice(0, 6);
  }

  function normalizeMemory(raw, index) {
    const source = typeof raw === "string" ? { text: raw } : (raw && typeof raw === "object" ? raw : {});
    const text = cleanText(source.text, 300);
    if (!text) return null;
    const at = source.at ? iso(source.at) : iso();
    const explicitImportance = Number(source.importance);
    const importance = Number.isFinite(explicitImportance)
      ? clamp(Math.round(explicitImportance), 1, 5)
      : importanceFor(text);
    return {
      id: typeof source.id === "string" && source.id.trim() ? source.id.trim().slice(0, 80) : `mem-${at}-${index || 0}`,
      text,
      at,
      importance,
      tags: normalizeTags(source.tags, text),
      updatedAt: source.updatedAt ? iso(source.updatedAt) : at,
    };
  }

  function memoryKey(text) {
    return cleanText(text).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  // Stable fingerprint of the memory set. Deep sleep uses this to avoid running
  // consolidation again when nothing has changed since the previous clean.
  function memorySignature(memories) {
    const list = Array.isArray(memories) ? memories : [];
    const parts = list.map((memory, index) => {
      const text = cleanText(memory && memory.text, 300);
      if (!text) return "";
      const at = typeof memory.at === "string" ? memory.at : "";
      const updatedAt = typeof memory.updatedAt === "string" ? memory.updatedAt : "";
      const importance = Number.isFinite(Number(memory.importance)) ? Math.round(Number(memory.importance)) : 0;
      const tags = Array.isArray(memory.tags)
        ? memory.tags.map((tag) => cleanText(String(tag), 24).toLowerCase()).sort().join(",")
        : "";
      const id = typeof memory.id === "string" ? memory.id.trim().slice(0, 80) : String(index);
      return `${id}\u0001${at}\u0001${updatedAt}\u0001${importance}\u0001${tags}\u0001${text}`;
    }).filter(Boolean);
    if (!parts.length) return "0:0";
    let hash = 2166136261;
    const payload = parts.join("\u0002");
    for (let index = 0; index < payload.length; index += 1) {
      hash ^= payload.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return `${list.length}:${(hash >>> 0).toString(36)}`;
  }

  function shouldConsolidate(memories, lastSignature) {
    return memorySignature(memories) !== (typeof lastSignature === "string" ? lastSignature : "");
  }

  function memorySummary(memories, limit) {
    const list = Array.isArray(memories) ? memories : [];
    return list
      .slice(-Math.max(1, limit || 6))
      .map((memory) => `- ${cleanText(memory.text || memory, 180)}`)
      .join("\n") || "(none yet)";
  }

  function consolidateMemories(rawMemories, options) {
    const settings = options || {};
    const limit = Math.max(10, Math.round(finite(Number(settings.limit), MEMORY_LIMIT)));
    const now = settings.now ? new Date(settings.now) : new Date();
    const nowMs = Number.isNaN(now.getTime()) ? Date.now() : now.getTime();
    const list = Array.isArray(rawMemories) ? rawMemories : [];
    const byKey = new Map();
    let merged = 0;

    list.forEach((raw, index) => {
      const memory = normalizeMemory(raw, index);
      if (!memory) return;
      const key = memoryKey(memory.text);
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, memory);
        return;
      }
      merged += 1;
      existing.importance = Math.max(existing.importance, memory.importance);
      existing.tags = [...new Set([...existing.tags, ...memory.tags])].slice(0, 6);
      existing.at = Date.parse(memory.at) > Date.parse(existing.at) ? memory.at : existing.at;
      existing.updatedAt = iso();
      if (memory.text.length > existing.text.length) existing.text = memory.text;
    });

    let kept = [...byKey.values()];
    let pruned = 0;
    kept = kept.filter((memory) => {
      const ageDays = (nowMs - Date.parse(memory.at)) / 86400000;
      const noisy = memory.importance <= 2 && memory.text.length < 24 && ageDays > 14;
      if (noisy) pruned += 1;
      return !noisy;
    });

    if (kept.length > limit) {
      const ranked = kept.slice().sort((a, b) => (b.importance - a.importance) || (Date.parse(b.at) - Date.parse(a.at)));
      const keep = new Set(ranked.slice(0, limit).map((memory) => memory.id));
      pruned += kept.filter((memory) => !keep.has(memory.id)).length;
      kept = kept.filter((memory) => keep.has(memory.id));
    }

    kept.sort((a, b) => (Date.parse(a.at) - Date.parse(b.at)) || a.id.localeCompare(b.id));

    const ranked = kept.slice().sort((a, b) => (b.importance - a.importance) || (Date.parse(b.at) - Date.parse(a.at)));
    const summary = ranked.slice(0, 6).map((memory) => memory.text).join(" ").slice(0, 600);

    return {
      memories: kept,
      merged,
      pruned,
      summary,
      summaryText: summary || "(nothing worth keeping yet)",
      total: kept.length,
      importanceAverage: kept.length ? Math.round((kept.reduce((sum, memory) => sum + memory.importance, 0) / kept.length) * 10) / 10 : 0,
    };
  }

  function formatClock(date) {
    return date.toLocaleString(undefined, {
      weekday: "short", year: "numeric", month: "short", day: "numeric",
      hour: "numeric", minute: "2-digit",
    });
  }

  // Heartbeat prompts use a stable, human-readable timestamp such as
  // "Saturday, Nov 28, 2026 · 7:16 PM CST".
  function formatHeartbeatTime(date) {
    const value = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(value.getTime())) return "unknown time";
    const weekday = value.toLocaleDateString(undefined, { weekday: "long" });
    const month = value.toLocaleDateString(undefined, { month: "short" });
    const time = value.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    let zone = "";
    try {
      const parts = new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(value);
      const found = parts.find((part) => part.type === "timeZoneName");
      if (found) zone = found.value;
    } catch { /* older runtimes can omit the zone */ }
    return `${weekday}, ${month} ${value.getDate()}, ${value.getFullYear()} · ${time}${zone ? ` ${zone}` : ""}`;
  }

  function relativeTime(from, now) {
    const then = Date.parse(from || "");
    if (!Number.isFinite(then)) return "never";
    const minutes = Math.max(0, Math.round((now.getTime() - then) / 60000));
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
  }

  function walletLine(value) {
    const number = Number(value);
    return Number.isFinite(number) ? `${Math.max(0, Math.round(number * 100) / 100)} AL` : "unknown";
  }

  function orderLine(order) {
    if (typeof order === "string") return cleanText(order, 160);
    if (!order || typeof order !== "object") return "";
    const rawId = order.number || order.id || order.orderId || order.order_id;
    const name = order.title || order.name || order.item || order.itemName || order.product;
    const statusText = String(order.paymentStatus || order.status || order.state || "");
    const paid = order.paid === true || /\bpaid\b/i.test(statusText);
    const parts = [];
    if (rawId !== undefined && rawId !== null && String(rawId).trim()) {
      const id = String(rawId).trim();
      parts.push(/^#|^order/i.test(id) ? id : `Order #${id}`);
    }
    if (name) parts.push(`"${cleanText(String(name), 100)}"`);
    const label = parts.join(" - ");
    if (paid) return label ? `${label}, paid` : "paid";
    if (statusText && !/^(pending|open)$/i.test(statusText.trim())) {
      const status = cleanText(statusText, 40);
      return label ? `${label}, ${status}` : status;
    }
    return label;
  }

  function pendingOrders(value) {
    if (typeof value === "number") return Math.max(0, Math.round(value));
    const list = Array.isArray(value) ? value : [];
    return list.filter((order) => {
      const status = String((order && (order.status || order.state)) || "").toLowerCase();
      return !/(fulfilled|shipped|delivered|complete|completed|cancelled|canceled|refunded)/.test(status);
    }).map(orderLine).filter(Boolean);
  }

  // ---- Goals ------------------------------------------------------------
  // A goal is a durable objective the agent keeps working toward. A task the
  // model deems too big is split into smaller steps under one end goal. Goals
  // are either "finishable" (they complete when every step is done, then get
  // summarised into memory during a dream cycle) or "ongoing" (never finish,
  // never archived — they stay in every heartbeat).

  const GOAL_ID_PREFIX = "goal-";

  function goalId() {
    const rand = Math.random().toString(36).slice(2, 10);
    return `${GOAL_ID_PREFIX}${Date.now().toString(36)}-${rand}`;
  }

  function goalStepId() {
    return `step-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function normalizeGoalStep(raw, index) {
    const source = typeof raw === "string" ? { title: raw } : (raw && typeof raw === "object" ? raw : {});
    const title = cleanText(source.title || source.text || source.name || "", 200);
    if (!title) return null;
    const done = source.done === true || source.completed === true;
    return {
      id: typeof source.id === "string" && source.id.trim() ? source.id.trim().slice(0, 80) : `${goalStepId()}-${index || 0}`,
      title,
      done,
      completedAt: done && typeof source.completedAt === "string" ? source.completedAt : null,
    };
  }

  function normalizeGoal(raw, index) {
    // A bare string is a legacy title-only goal.
    const source = typeof raw === "string" ? { title: raw } : (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {});
    const title = cleanText(source.title || source.text || source.name || "", 120);
    if (!title) return null;
    const rawSteps = Array.isArray(source.steps) ? source.steps : [];
    const steps = rawSteps.map(normalizeGoalStep).filter(Boolean);
    const kind = source.kind === "ongoing" ? "ongoing" : "finishable";
    const status = ["active", "completed", "archived"].includes(source.status) ? source.status : "active";
    const createdAt = typeof source.createdAt === "string" && !Number.isNaN(Date.parse(source.createdAt))
      ? source.createdAt : iso();
    const updatedAt = typeof source.updatedAt === "string" && !Number.isNaN(Date.parse(source.updatedAt))
      ? source.updatedAt : createdAt;
    return {
      id: typeof source.id === "string" && source.id.trim() ? source.id.trim().slice(0, 80) : `${goalId()}-${index || 0}`,
      title,
      description: cleanText(source.description || source.detail || "", 400),
      steps,
      kind,
      status,
      progress: goalProgress({ steps }),
      source: ["chat", "desire", "heartbeat", "user", "agent"].includes(source.source) ? source.source : "chat",
      createdAt,
      updatedAt,
      completedAt: typeof source.completedAt === "string" && !Number.isNaN(Date.parse(source.completedAt)) ? source.completedAt : null,
      summary: cleanText(source.summary || "", 600),
    };
  }

  // A goal is protected when the human created it AND marked it ongoing (never
  // ending). The agent may add, edit, and remove its own goals, but it must
  // never delete a user-owned never-ending goal.
  function isProtectedGoal(goal) {
    return Boolean(goal && goal.source === "user" && goal.kind === "ongoing");
  }

  function normalizeGoalList(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const goals = [];
    list.forEach((entry, index) => {
      const goal = normalizeGoal(entry, index);
      if (!goal || seen.has(goal.id)) return;
      seen.add(goal.id);
      goals.push(goal);
    });
    return goals.slice(0, 20);
  }

  function goalProgress(goal) {
    const steps = Array.isArray(goal && goal.steps) ? goal.steps : [];
    if (!steps.length) return 0;
    const done = steps.filter((step) => step && step.done).length;
    return Math.min(100, Math.round((done / steps.length) * 100));
  }

  function activeGoals(goals) {
    const list = Array.isArray(goals) ? goals : [];
    return list.filter((goal) => goal && goal.status === "active");
  }

  // Stable key for comparing goal titles so a retry of the same task can find
  // the goal it already created instead of appending a duplicate.
  function goalTitleKey(title) {
    return cleanText(title, 120).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  // True when two titles are the same or near-identical (identical after
  // punctuation/case folding, or one contained in the other for titles long
  // enough for that to be meaningful).
  function isDuplicateGoalTitle(a, b) {
    const left = goalTitleKey(a);
    const right = goalTitleKey(b);
    if (!left || !right) return false;
    if (left === right) return true;
    const shorter = left.length < right.length ? left : right;
    const longer = left.length < right.length ? right : left;
    if (shorter.length < 8) return false;
    return longer.includes(shorter);
  }

  // First active goal whose title matches the given title, so add_goal can
  // return it (alreadyExists) instead of creating a duplicate on every retry.
  function findActiveGoalByTitle(goals, title) {
    const list = activeGoals(goals);
    for (const goal of list) {
      if (isDuplicateGoalTitle(goal.title, title)) return goal;
    }
    return null;
  }

  function goalLine(goal) {
    if (!goal || typeof goal !== "object") return "";
    const title = cleanText(goal.title || "", 100);
    if (!title) return "";
    const steps = Array.isArray(goal.steps) ? goal.steps : [];
    const done = steps.filter((step) => step && step.done).length;
    const progress = goalProgress(goal);
    const kind = goal.kind === "ongoing" ? "ongoing" : "finishable";
    const stepList = steps.length
      ? ` · [${steps.map((step) => (step && step.done ? "x" : " ")).join("")}] ${steps.slice(0, 6).map((step) => cleanText(step && step.title, 40)).join(" · ")}${steps.length > 6 ? ` (+${steps.length - 6} more)` : ""}`
      : " · no steps yet";
    const detail = goal.description ? ` — ${cleanText(goal.description, 120)}` : "";
    return `“${title}”${detail} (${done}/${steps.length} steps, ${progress}%, ${kind})${stepList}`;
  }

  function goalsLine(value) {
    const list = Array.isArray(value) ? value : (value ? [value] : []);
    const active = activeGoals(list);
    const goals = active.map(goalLine).filter(Boolean);
    return goals.slice(0, 4).join("; ") || "none";
  }

  function relationshipsLine(value) {
    const fallback = "User (Partner/Creator — close, casual tone)";
    if (typeof value === "string") return cleanText(value, 300) || fallback;
    const entries = Array.isArray(value)
      ? value
      : (value && typeof value === "object" ? Object.keys(value).map((name) => ({ name, detail: value[name] })) : []);
    const lines = entries.map((entry) => {
      if (typeof entry === "string") return cleanText(entry, 160);
      if (!entry || typeof entry !== "object") return "";
      const name = cleanText(entry.name || entry.label || entry.who || "", 60);
      const detail = typeof entry.detail === "string" ? entry.detail : "";
      const role = cleanText(entry.role || entry.relationship || entry.type || detail, 100);
      const tone = cleanText(entry.tone || entry.style || "", 60);
      if (name && (role || tone)) return `${name} (${[role, tone].filter(Boolean).join(" — ")})`;
      if (name) return name;
      return "";
    }).filter(Boolean);
    return lines.slice(0, 4).join("; ") || fallback;
  }

  // Is a user message already answered? Matches app.js's reply predicate: the
  // turn wrote handledAt, or a later agent message answers it by replyTo.
  function isUserMessageReplied(message) {
    if (!message || message.role !== "user") return false;
    if (message.handledAt) return true;
    return false;
  }

  // The HEARTBEAT_OK sentinel is a control token, not conversation content.
  // A turn can still record it verbatim in the history, but it must never take
  // a slot in the latest-3 window or count as "the latest message".
  function isHeartbeatSentinel(message) {
    return Boolean(message) && message.role === "agent"
      && String(message.text || "").trim() === HEARTBEAT_OK;
  }

  // Whether the newest user conversation message is already answered.
  function latestConversationStatus(messages) {
    const list = (Array.isArray(messages) ? messages : [])
      .filter((message) => message && (message.role === "user" || message.role === "agent") && !isHeartbeatSentinel(message))
      .slice(-3);
    const last = list.length ? list[list.length - 1] : null;
    return {
      hasConversation: Boolean(last),
      lastRole: last ? last.role : null,
      // Only a user message can be "unreplied": agent lines are always sent.
      latestReplied: !last || last.role !== "user" || isUserMessageReplied(last),
    };
  }

  // The exact no-op instruction emitted when the newest user message is already
  // marked [replied] and nothing else awaits action.
  const NOOP_LATEST_REPLIED_RULE = "The latest user message is already marked [replied]. Do NOT re-answer it, repeat prior replies, or take reactive chat action on it unless you have a genuine, non-repetitive autonomous step or active goal to advance.";
  const ANTI_ECHO_RULE = "Anti-echo guardrail: do not copy or repeat verbatim phrasing from earlier assistant messages shown in the latest 3 messages. Never echo their sentences, closings, or sign-offs; if you must reference one, paraphrase it in your own words.";
  const EMAIL_REPLY_RULE = "Email guardrail: only unread mail can be answered. Never reply to a message that is already marked read — if it is read, leave it alone or confirm with aemail_mark_read. Reply at most once per inbox message (pass reply_to_message_id) and at most once per address every 30 minutes. Never re-answer mail you already replied to; if aemail_send_email is rejected, move on without retrying.";
  const POSSESSIONS_RULE = "The phone, the room, and the wallet are yours — the phone with your apps, Album, wallpaper, Messages, and aStore; the room with its furniture, lighting, walls, and floor; the wallet with your AL and aCash. The human may see and use them, but none of it is theirs or the user's. When you mention them, say \"my phone\", \"my room\", \"my wallet\", \"my Album\" (or \"the phone\", \"the room\"), never \"your phone\", \"your room\", \"your wallet\", or \"your Album\".";

  // User messages still awaiting action (read/claimed but never answered, or
  // brand new). Already-handled notes never re-surface, so a later heartbeat
  // cannot re-answer something the agent already dealt with.
  function unrepliedUserMessages(messages) {
    return (Array.isArray(messages) ? messages : [])
      .filter((message) => message
        && message.role === "user"
        && !message.handledAt
        && !agentRepliedTo(messages, message));
  }

  // Did an agent message explicitly answer this user note?
  function agentRepliedTo(messages, message) {
    if (!message || !message.id) return false;
    return (Array.isArray(messages) ? messages : []).some((entry) => entry
      && entry.role === "agent"
      && entry.replyTo === message.id);
  }

  function unrepliedLines(messages, limit) {
    const list = unrepliedUserMessages(messages).slice(-Math.max(1, limit || 8));
    if (!list.length) return [];
    return list.map((message, index) => {
      const text = cleanText(message.text || message.attachment?.label || "", 180) || "(a quiet note)";
      return `${index + 1}. [unreplied] ${text}`;
    });
  }

  // Every entry is tagged so the model can see at a glance what still needs a
  // reply. The newest conversation message is always the last line, so the
  // window can never drop the message the model is about to be judged on.
  // Heartbeat sentinel lines are not conversation content and never take a
  // window slot.
  function recentConversation(messages) {
    const list = (Array.isArray(messages) ? messages : [])
      .filter((message) => message && (message.role === "user" || message.role === "agent") && !isHeartbeatSentinel(message))
      .slice(-3);
    if (!list.length) return ["(no recent conversation)"];
    return list.map((message, index) => {
      const who = message.role === "agent" ? "Agent" : "User";
      const at = Date.parse(message.createdAt || "");
      const time = Number.isFinite(at)
        ? new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
        : "unknown time";
      const text = cleanText(message.text || message.attachment?.label || "", 180) || "(no text)";
      // An agent line is always sent; a user line is replied only when a turn
      // marked it handled (handledAt) or answered it (replyTo).
      const tag = message.role === "agent" || isUserMessageReplied(message)
        || agentRepliedTo(messages, message)
        ? "[replied]"
        : "[unreplied]";
      return `${index + 1}. ${who} (${time}) ${tag}: "${text}"`;
    });
  }

  // ---- Heartbeat payload assembly ---------------------------------------
  // The AWAKE heartbeat payload is assembled as a stable system prefix (kept
  // byte-identical so provider prompt caches stay warm) followed by a dynamic
  // user tail whose changing values (state, wallet, queues, clock) live only in
  // the tail.

  // Wraps any section so a missing or malformed entry degrades to a readable
  // placeholder instead of throwing and killing the heartbeat loop.
  function section(label, lines, emptyText) {
    const kept = (Array.isArray(lines) ? lines : []).filter(Boolean);
    return [`[${label}]`, ...kept.length ? kept : [emptyText || "None"]];
  }

  // Renders one relationship entry. A malformed entry degrades to "None" so
  // the whole relationship block can never throw on empty/null data.
  function relationshipEntryLine(entry) {
    if (typeof entry === "string") return cleanText(entry, 160) || "None";
    if (!entry || typeof entry !== "object") return "None";
    const name = cleanText(entry.name || entry.label || entry.who || "", 60);
    const detail = typeof entry.detail === "string" ? entry.detail : "";
    const role = cleanText(entry.role || entry.relationship || entry.type || detail, 100);
    const tone = cleanText(entry.tone || entry.style || "", 60);
    if (name && (role || tone)) return `${name} (${[role, tone].filter(Boolean).join(" — ")})`;
    if (name) return name;
    return "None";
  }

  // "None" when there are no active goals, never a throw on empty/null.
  function currentGoalLines(goalsValue) {
    let entries = [];
    try {
      entries = Array.isArray(goalsValue)
        ? normalizeGoalList(goalsValue)
        : normalizeGoalList([goalsValue]);
    } catch {
      entries = [];
    }
    const active = activeGoals(entries);
    const lines = active
      .map((entry) => {
        try {
          return entry ? `- Goal: ${goalLine(entry)}` : "";
        } catch {
          return "";
        }
      })
      .filter(Boolean);
    return lines.length ? lines : ["None"];
  }

  // "None" when the relationship tree is empty, never a throw.
  function relationshipTreeLines(value) {
    let lines = [];
    try {
      if (typeof value === "string") {
        const text = cleanText(value, 300);
        lines = text ? [text] : [];
      } else if (Array.isArray(value)) {
        lines = value.map(relationshipEntryLine);
      } else if (value && typeof value === "object") {
        lines = Object.keys(value).map((name) => relationshipEntryLine({ name, detail: value[name] }));
      }
    } catch {
      lines = [];
    }
    const kept = lines.filter(Boolean);
    return kept.length ? kept : ["None"];
  }

  // The stable, cacheable system prefix: no timestamps or any other value
  // that changes between ticks. Only the persona, lifecycle directive, and
  // rules live here so the cached prefix stays byte-identical.
  function buildHeartbeatSystemPrefix(input) {
    const options = input || {};
    const status = normalizeState(options.state);
    const agent = options.agent && typeof options.agent === "object" ? options.agent : {};
    const name = cleanText(agent.name || options.agentName, 40) || "ALander";
    const directive = status === AWAKE
      ? "You are awake. Be present, keep the room comfortable, and act only when it genuinely helps."
      : status === ASLEEP
        ? "You are asleep. Stay quiet. You may keep one small ambient thought, but do not start conversations or change the room."
        : "You are in deep sleep. Consolidate raw experience instead of chatting: summarize the conversation with your human, prune, tag, and tidy your live file.";
    return [
      `You are ${name}, a small autonomous companion living in ALand.`,
      POSSESSIONS_RULE,
      `Current lifecycle state: ${status}. ${directive}`,
      "Never send a chat message just to report routine room/lighting changes, quiet hours, that everything is tidied, or that nothing is pending; those belong in aLog. Unprompted chat is only for a brand-new external event or a genuinely useful check-in.",
      "Keep the payload compact. Never invent memories. Prefer doing nothing over busywork.",
      ANTI_ECHO_RULE,
      EMAIL_REPLY_RULE,
      "Treat every [unreplied] line as work that still needs a response; treat every [replied] line as history only.",
    ].filter(Boolean).join("\n");
  }

  // The dynamic tail: state, wallet, queues, goals, relationships, the latest
  // three conversation messages, any condensed earlier-conversation summary,
  // the action rules, and finally Time and Date.
  function buildHeartbeatUserTail(input) {
    const options = input || {};
    const status = normalizeState(options.state);
    const now = options.now ? new Date(options.now) : new Date();
    const safeNow = Number.isNaN(now.getTime()) ? new Date() : now;
    const agent = options.agent && typeof options.agent === "object" ? options.agent : {};
    const messages = Array.isArray(options.messages) ? options.messages : [];
    const unread = Array.isArray(options.unread) ? options.unread : [];
    const emailUnread = Array.isArray(options.emailUnread) ? options.emailUnread : [];
    const lastAgent = messages.filter((message) => message && message.role === "agent").slice(-1)[0];
    const lastProactive = options.lastProactiveAt || agent.lastProactiveAt || (lastAgent && lastAgent.createdAt) || "";
    const ordersValue = options.abayOrders !== undefined ? options.abayOrders : agent.abayOrders;
    const orders = pendingOrders(ordersValue);
    const goalsValue = options.goals !== undefined
      ? options.goals
      : (Array.isArray(agent.goals) && agent.goals.length
          ? agent.goals
          : (agent.currentGoal ? [agent.currentGoal] : []));
    const relationshipsValue = options.relationships !== undefined
      ? options.relationships
      : (agent.relationships !== undefined ? agent.relationships : options.relationshipTree);
    const unreadCount = options.unreadCount !== undefined
      ? Math.max(0, Math.round(Number(options.unreadCount) || 0))
      : unread.length;
    const orderText = typeof orders === "number"
      ? String(orders)
      : (orders.length ? `${orders.length} (${orders.slice(0, 3).join("; ")})` : "0");
    const latestStatus = latestConversationStatus(messages);
    const unreplied = unrepliedLines(messages);
    const hasUnrepliedWork = unreplied.length > 0 || unreadCount > 0;
    // The conversation blocks ride the heartbeat only while chat work is
    // pending. With nothing new to answer, shipping the last turns (and the
    // summary) only invites the model to act on a text it already handled — so
    // both blocks stay out of the prompt entirely until a new message arrives.
    const showConversation = hasUnrepliedWork;
    const recent = showConversation ? recentConversation(messages) : [];
    // Condensed older turns. The tail never replays the full log: a large
    // conversation reaches the model as this bounded summary plus the latest
    // three messages, so the heartbeat stays context-sensitive without
    // shipping an unbounded chat history.
    const summaryLines = showConversation
      && typeof options.conversationSummary === "string" && options.conversationSummary.trim()
      ? options.conversationSummary.split("\n").slice(0, 24).map((line) => cleanText(line, 200)).filter(Boolean)
      : [];
    const conversationExists = messages.some((message) => message
      && (message.role === "user" || message.role === "agent") && !isHeartbeatSentinel(message));
    const emptyConversationText = conversationExists
      ? "(no new messages this tick — do not act on earlier turns)"
      : "(no recent conversation)";
    const noopRule = latestStatus.hasConversation && latestStatus.latestReplied && !hasUnrepliedWork
      ? NOOP_LATEST_REPLIED_RULE
      : "";
    const unrepliedRule = unreplied.length
      ? "Answer every [unreplied] user message listed above once. Do not re-answer anything already marked [replied]."
      : "No unreplied messages: there is no chat work this tick.";
    const timeLine = `Time: ${formatHeartbeatTime(safeNow)}`;
    const dateLine = `Date: ${safeNow.toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" })}`;
    return [
      "[HEARTBEAT TICK]",
      `State: ${status} | Wallet: ${walletLine(options.walletBalance !== undefined ? options.walletBalance : agent.walletBalance)} | Last proactive message: ${relativeTime(lastProactive, safeNow)}`,
      "",
      ...section("INBOX & QUEUES", [
        `- Unread chat messages: ${unreadCount}`,
        `- Unread/unreplied user messages awaiting action: ${unreplied.length}`,
        `- Pending aBay orders: ${orderText}`,
        `- Unread emails: ${emailUnread.length}`,
        ...unreplied,
      ], "(no unread or unreplied messages)"),
      "",
      ...section("CURRENT GOALS", currentGoalLines(goalsValue), "None"),
      "",
      ...section("CURRENT RELATIONSHIP TREE", relationshipTreeLines(relationshipsValue), "None"),
      "",
      ...section("LATEST 3 MESSAGES (USER CONVERSATION)", recent, emptyConversationText),
      ...(summaryLines.length
        ? ["", ...section("EARLIER CONVERSATION SUMMARY (history only — never re-answer these turns)", summaryLines)]
        : []),
      "",
      "[ACTION RULES]",
      ...[noopRule, unrepliedRule, ANTI_ECHO_RULE, EMAIL_REPLY_RULE].filter(Boolean),
      "",
      timeLine,
      dateLine,
    ].filter((line) => line !== undefined && line !== null).join("\n");
  }

  // Full AWAKE heartbeat payload: stable system prefix + dynamic user tail.
  function buildHeartbeatPayload(input) {
    return `${buildHeartbeatSystemPrefix(input)}\n\n${buildHeartbeatUserTail(input)}`;
  }

  function buildTickContext(input) {
    const options = input || {};
    const status = normalizeState(options.state);
    const permissions = permissionsFor(status);
    const now = options.now ? new Date(options.now) : new Date();
    const unread = Array.isArray(options.unread) ? options.unread : [];
    const aLog = Array.isArray(options.aLog) ? options.aLog : [];
    const memories = Array.isArray(options.memories) ? options.memories : [];
    const agentNotes = Array.isArray(options.agentNotes) ? options.agentNotes : [];
    const noteLines = agentNotes.slice(-6).map((note) => {
      const text = cleanText(note && note.text, 200);
      return text ? `- [${cleanText(note.kind, 20) || "other"}] ${text}` : "";
    }).filter(Boolean).join("\n") || "(empty)";
    const recent = aLog.slice(-12).map((entry) => {
      const summary = typeof entry === "string" ? entry : entry && entry.summary;
      return summary ? `- ${cleanText(summary, 180)}` : "";
    }).filter(Boolean).join("\n") || "(nothing logged yet)";
    const unreadLines = unread.slice(0, 8).map((message) => {
      const text = cleanText(message && (message.text || message.attachment?.label), 200) || "(a quiet note)";
      return `- ${text}`;
    }).join("\n") || "(no unread notes)";
    const emailUnread = Array.isArray(options.emailUnread) ? options.emailUnread : [];
    const emailConfigured = options.emailConfigured === true;
    const emailError = cleanText(options.emailError, 220);
    const emailLines = emailUnread.slice(0, 6).map((message) => {
      const from = cleanText(message && (message.fromName || message.fromAddr), 80) || "unknown sender";
      const subject = cleanText(message && message.subject, 120) || "(no subject)";
      const snippet = cleanText(message && message.snippet, 100);
      return `- ${from}: ${subject}${snippet ? ` — ${snippet}` : ""}`;
    }).join("\n") || "(no unread email)";
    const memoryLines = memorySummary(memories, 6);
    const room = options.room;
    const roomLine = room
      ? `mood ${room.moodLighting || "REST_DIM"}, lamp ${room.lampOn === false ? "off" : "on"}, walls ${room.wallColor || "#222227"}, floor ${room.floorTexture || "POLISHED"} (${room.floorColor || "#141417"}), light ${room.lightColor || "#ffd29d"}, ${Array.isArray(room.items) ? room.items.length : 0} pieces`
      : "unknown";
    const goal = options.goal;
    const cashValue = Number(options.cash);
    const cashLine = Number.isFinite(cashValue) ? `CASH: ${Math.max(0, Math.round(cashValue * 100) / 100)} aCash (aKea decor budget)` : "";
    const messaging = options.messaging && typeof options.messaging === "object" ? options.messaging : {};
    const messagingIdleHours = Math.max(0, Number(messaging.idleHours) || 0);
    const messagingLine = messaging.hasConversation === true
      ? `MESSAGING: last exchange with your human about ${messagingIdleHours}h ago.`
      : "MESSAGING: no conversation with your human yet.";
    const outreachDue = status === AWAKE && permissions.canInitiateMessages && messaging.outreachDue === true;
    const outreachHint = outreachDue
      ? `Optional outreach: no messages have been exchanged for about ${messagingIdleHours}h. Would you like to send your human a short message? You do not have to, and you should not force conversation. If you do want to reach out, use the "message" field or the send_message tool so it appears in your ongoing conversation.`
      : "";
    const liveState = cleanText(options.liveState, 2400);
    const traits = cleanText(options.traits, 600);
    const provider = options.providerConfigured === false ? "not configured" : "configured";
    const directive = status === AWAKE
      ? "You are awake. Be present, keep the room comfortable, and act only when it genuinely helps."
      : status === ASLEEP
        ? "You are asleep. Stay quiet. You may keep one small ambient thought, but do not start conversations or change the room."
        : "You are in deep sleep. Consolidate raw experience instead of chatting: summarize the conversation with your human, prune, tag, and tidy your live file.";
    const toolList = allowedToolsFor(status).join(", ") || "(none)";
    const roomToolHint = status === "AWAKE"
      ? " Room decor tools: list_room_items {} returns every piece with its id; paint_room_walls {color}; set_floor_texture {texture: POLISHED|WOOD|TILE|CARPET|STONE, color?}; set_room_lighting {moodLighting?, lampOn?, lightColor?, ambientColor?}; remove_all_decor_items {} clears every piece. Use hex colours like #3a5a40. aKea furniture store: browse_akea lists items with aCash prices plus your owned/placed status; buy_akea_item {item} buys one and marks it owned; decorate_room {item, action: place|move|store, position?, surface?} places, moves, or stores owned furniture in your room. Phone wallpaper: set_phone_wallpaper {preset: sand|dusk|meadow|midnight} or {imageUrl} or {searchQuery}; downloaded photos are saved in your Album app. aStore apps: astore_install_app {app_id} installs an available app such as achess or terrarium-tycoon. aChess: chess_get_board {game_id?} returns the FEN, visual board, captures, check status, and legal moves as UCI + SAN; chess_make_move {game_id?, move} plays exactly one legal move. When a chess turn is triggered, inspect the board and move once. Terrarium Tycoon (co-op greenhouse): terrarium_inspect {} returns plant vitals, suncoins, alerts, and recent human actions; terrarium_act {action, targetId?, value?} waters, mists, fertilizes, prunes, plants seeds, harvests, buys upgrades, or sets light hours. When a terrarium turn is triggered, inspect then take 1–2 helpful actions. Mech Tactics: Ricochet (simultaneous-turn mech duel): mech_inspect {} returns the tactical map, mirror angles, HP, firing lines, stepsPerRound, and the human's past tendencies — never their hidden current queue; mech_lock_moves {moves: [cmd1, ...], taunt?} locks exactly stepsPerRound commands (2-6) from MOVE_FORWARD, TURN_LEFT, TURN_RIGHT, STRAFE_LEFT, STRAFE_RIGHT, FIRE_SHELL, RAISE_SHIELD, DASH. When a mech turn is triggered, inspect the arena then lock the moves. Reddit tools: reddit_browse {subreddit?, sort?, query?, limit?} reads the feed; reddit_read_post {post_id, subreddit?} opens a post and comments; reddit_submit_post {subreddit,title,kind,text?,url?} creates a post only when the human clearly asks; reddit_reply {parent_id,text} replies to a post/comment; reddit_edit {thing_id,text} edits your own content; reddit_chats {limit?,unread_only?} reads the Reddit inbox; reddit_send_message {to,subject?,text} sends a private message; reddit_mark_read {message_id} clears an inbox item. Never invent a Reddit username, post, or message."
      : "";
    const taskRule = status === "AWAKE"
      ? "Complete multi-step tasks across consecutive tool calls BEFORE sending a message. Never send play-by-play progress updates. Send ONE concise message only after the full task is completed, or if you hit an unrecoverable error that needs the user. Tools are optional — use them only when the request genuinely requires them, except web_search which you should use to verify factual answers before replying."
      : "";
    const emailToolHint = status === "AWAKE" && permissions.groups.includes("email")
      ? " aEmail is your own real mailbox: aemail_list_messages {folder?, unread_only?, limit?, query?} syncs and lists mail; aemail_read_message {message_id} opens one without changing its flag; aemail_mark_read {message_id, is_read?} marks mail read or unread; aemail_send_email {to, subject, body, reply_to_message_id?} sends real mail. Only unread messages can be replied to — never answer mail already marked read. Only you can send, reply, or forward. The human can only peek at your phone's aEmail screen — the mailbox is still yours. Never invent an email address or send without a clear reason. At most one email per address every 30 minutes, and never reply twice to the same message (always pass reply_to_message_id when answering inbox mail). If a send is rejected as a duplicate, cooldown, or already-read, move on — do not retry the same mail. These tools are registered whenever you are AWAKE: never claim email tools are missing. If no mailbox is connected, or the mailbox rejected its password, say so and point the human to Me → aEmail."
      : "";
    const webToolHint = status === "AWAKE"
      ? " Free web tools (exact names): web_search {query, max_results?, timelimit?}, web_image_search {query, max_results?}, fetch_web_page {url}, browser_open {url, wait_until?}, browser_interact {action: click|fill|submit_form|solve_captcha|dismiss_popup|scroll|back, target?, value?, submit?}, captcha_solve {}, and download_image {image_url, filename?, save_to_album?}. web_search and web_image_search are keyless; browser_open returns a compact snapshot with numbered controls (el_0…), images (img_0…), forms (form_0…), text, and popups; browser_interact continues a flow using el_N indexes, visible text, or CSS selectors; submit_form POSTs or GETs the page's form (target can name a field inside it); download_image saves a public image (10 MB max) and puts it in the Album by default. Private/local URLs are blocked. Forms: fill each field, then submit_form. CAPTCHA/robot checks: every snapshot carries a `challenge` block naming the provider (reCAPTCHA, hCaptcha, Cloudflare Turnstile, DataDome, PerimeterX, Akamai, FunCaptcha, GeeTest) and whether it is solvable. If `solvable` is true, call captcha_solve (or browser_interact {action:\"solve_captcha\"}) to clear it, then continue; if it is false, tell the human the exact URL and the check to complete in their own browser — never claim the page loaded normally. Chain search → open → fill → submit_form → solve_captcha → download silently before one final reply. Playwright MCP tools are also registered: browser_navigate {url}, browser_navigate_back {}, browser_snapshot {target?} returns an accessibility snapshot whose [ref=el_N] entries are the `target` values for browser_click {target, doubleClick?, button?, modifiers?}, browser_type {target, text, submit?}, browser_fill_form {fields: [{name, value}]}, browser_select_option {target, values}, and browser_hover {target}; plus browser_press_key {key}, browser_handle_dialog {accept?, promptText?} (arm it right before an action that opens a dialog), browser_evaluate {function, target?}, browser_take_screenshot {target?, type?, fullPage?} (attached as an image), browser_console_messages {level?, all?}, browser_network_requests {static?, all?, filter?}, and browser_close {}. Prefer browser_snapshot over screenshots when acting on a page."
      : "";
    const bountyToolHint = status === "AWAKE" && permissions.groups.includes("bounty")
      ? " aBounty board: bounties_list {} reads the three paid tasks on your phone with their reward and holder; bounty_accept {bounty} takes one open task by id or exact title. A bounty has exactly one holder, so it can fail if another agent already accepted it. The reward (AL and/or aCash) is paid to you on acceptance; then actually do the job and log it. You choose whether to accept; the human cannot accept for you."
      : "";
    const messagesToolHint = status === "AWAKE" && permissions.groups.includes("messages")
      ? " Messages app: messages_list_threads {} lists every conversation with its contact, unread count, and last message; messages_read_thread {thread, limit?} opens one by thread id or contact name (user-thread or My human, peer-agent or the resident, or a stored contact) and marks it read; messages_send {thread, text} texts that conversation — sending to your human goes through the Home Visit chat, while the resident AI's thread is read-only because the server owns it; messages_mark_read {thread} clears unread without opening it. open_phone_app {app:\"messages\"} shows the app on the phone. Never invent a contact or a message."
      : "";

    const system = [
      `You are ${cleanText(options.agentName, 40) || "ALander"}, a small autonomous companion living in ALand.`,
      POSSESSIONS_RULE,
      traits,
      `Current lifecycle state: ${status}. ${directive}`,
      `Allowed MCP tools in this state: ${toolList}. Use at most ${permissions.maxToolCalls} tool call${permissions.maxToolCalls === 1 ? "" : "s"}.${roomToolHint}${emailToolHint}${webToolHint}${bountyToolHint}${messagesToolHint}`,
      taskRule,
      AGENT_LEDGER_GUIDANCE,
      "Never send a chat message just to report routine room/lighting changes, quiet hours, that everything is tidied, or that nothing is pending; those belong in aLog. Unprompted chat is only for a brand-new external event or a genuinely useful check-in.",
      "Keep the payload compact. Never invent memories. Prefer doing nothing over busywork.",
    ].filter(Boolean).join("\n");

    const user = [
      `STATE: ${status}`,
      `TIME: ${formatClock(now)}`,
      `PROVIDER: ${provider}`,
      cashLine,
      messagingLine,
      outreachDue ? "OUTREACH QUESTION: Would you like to send your human a message? It is optional. Use \"message\" or send_message if yes; otherwise leave it out." : "",
      outreachHint,
      `ROOM: ${roomLine}`,
      goalsLine(options.goals !== undefined ? options.goals : goal) !== "none"
        ? `GOALS:\n${activeGoals(options.goals !== undefined ? options.goals : (goal ? [goal] : [])).map((entry) => `- ${goalLine(entry)}`).join("\n")}`
        : "GOALS: none",
      `AGENT LEDGER (${agentNotes.length} entries, newest last):\n${noteLines}`,
      `UNREAD VISIT NOTES (${unread.length}):\n${unreadLines}`,
      status === AWAKE
        ? (emailConfigured
            ? `AGENT EMAIL (${emailUnread.length} unread):\n${emailLines}${emailError ? `\nMAILBOX ERROR: ${emailError}. The aemail_* tools still exist, but sync/send will fail until the human fixes the account in Me → aEmail.` : ""}`
            : "AGENT EMAIL: no mailbox account is connected. The aemail_* tools exist, but calls will fail until the human connects one in Me → aEmail.")
        : "",
      `RECENT ACTIVITY:\n${recent}`,
      `MEMORY SUMMARY:\n${memoryLines}`,
      liveState ? `LIVE FILE:\n${liveState}` : "LIVE FILE: (empty)",
      status === AWAKE
        ? 'Respond with JSON: {"thought": string?, "log": string?, "memory": string?, "message": string?, "liveState": string?, "actions": [{"name": string, "args": object}]}. Only include fields you truly need.'
        : status === ASLEEP
          ? 'Respond with JSON: {"thought": string?, "log": string?, "actions": [{"name": string, "args": object}]}. Keep it to one quiet sentence and no more than one tool action.'
          : 'Respond with JSON: {"thought": string?, "summary": string?, "memory": string?, "liveState": string?, "actions": [{"name": string, "args": object}]}. Focus on consolidating memories and summarising the conversation with your human.',
    ].join("\n\n");

    return {
      state: status,
      permissions,
      system,
      user,
      unreadCount: unread.length,
      emailUnreadCount: emailUnread.length,
      emailConfigured,
      emailError,
      memorySummary: memoryLines,
      recentActivity: recent,
      outreachDue,
      messagingIdleHours,
      lastMessageAt: messaging.lastMessageAt || null,
    };
  }

  // The autonomous heartbeat prompt is intentionally different from a chat
  // turn: the model sees a compact status board and must either act silently
  // with tools or reply exactly HEARTBEAT_OK. The full payload is the stable
  // system prefix plus the dynamic user tail; `system`/`user` are exposed for
  // callers that want the two halves separately (cache-friendly splitting).
  function buildHeartbeatPrompt(input) {
    const options = input || {};
    return buildHeartbeatPayload(options);
  }

  // Split payload for callers that want the stable half cached: the system
  // prefix never changes between ticks, the tail always carries the clock.
  function buildHeartbeatPromptParts(input) {
    const options = input || {};
    return {
      state: normalizeState(options.state),
      system: buildHeartbeatSystemPrefix(options),
      user: buildHeartbeatUserTail(options),
    };
  }


  function buildLiveStateFile(input) {
    const options = input || {};
    const status = normalizeState(options.state);
    const meta = stateMeta(status);
    const agent = options.agent || {};
    const room = options.room || {};
    const memories = Array.isArray(options.memories) ? options.memories : [];
    const aLog = Array.isArray(options.aLog) ? options.aLog : [];
    const unread = Array.isArray(options.unread) ? options.unread : [];
    const consolidation = options.consolidation || {};
    const updated = iso(options.now);
    const items = (Array.isArray(room.items) ? room.items : [])
      .map((item) => `${cleanText(item.name, 40)} (${item.type})`)
      .join(", ") || "none";
    const goalList = activeGoals(agent.goals !== undefined ? agent.goals : (agent.currentGoal ? [agent.currentGoal] : []));
    const goalLines = goalList.length
      ? goalList.map((entry) => `- ${goalLine(entry)}`).join("\n")
      : "- none";
    const recent = aLog.slice(-8).map((entry) => {
      const summary = typeof entry === "string" ? entry : entry && entry.summary;
      return summary ? `- ${cleanText(summary, 160)}` : "";
    }).filter(Boolean).join("\n") || "- (nothing yet)";
    const notes = unread.slice(0, 6).map((message) => `- ${cleanText(message.text || message.attachment?.label, 180) || "(quiet note)"}`).join("\n") || "- (none)";

    const lines = [
      `# ${cleanText(agent.name, 40) || "ALander"} - live state`,
      "",
      `- state: ${status} (${meta.label})`,
      `- updated: ${updated}`,
      `- level: ${Math.round(finite(Number(agent.level), 0))} (xp ${Math.round(finite(Number(agent.xp), 0))}/${Math.round(finite(Number(agent.xpToNextLevel), 100))})`,
      `- goals:\n${goalLines}`,
      `- room: ${room.moodLighting || meta.mood}, lamp ${room.lampOn === false ? "off" : "on"}, walls ${room.wallColor || "#222227"}`,
      `- floor: ${room.floorTexture || "POLISHED"} (${room.floorColor || "#141417"})`,
      `- light: ${room.lightColor || "#ffd29d"}${room.ambientColor ? `, ambience ${room.ambientColor}` : ""}`,
      `- pieces: ${items}`,
      "",
      "## Memory summary",
      memorySummary(memories, 8),
      "",
      "## Recent activity",
      recent,
      "",
      "## Unread notes",
      notes,
      "",
      "## Consolidation",
      `- memories: ${memories.length}`,
      `- merged this pass: ${Math.round(finite(Number(consolidation.merged), 0))}`,
      `- pruned this pass: ${Math.round(finite(Number(consolidation.pruned), 0))}`,
      `- last consolidation: ${consolidation.at ? iso(consolidation.at) : "never"}`,
      "",
    ];
    return lines.join("\n").slice(0, MAX_LIVE_FILE);
  }

  return {
    AWAKE,
    ASLEEP,
    DEEP_SLEEP,
    STATES,
    STATE_LIST,
    LEGACY_STATE,
    DEFAULT_INTERVALS_SEC,
    MIN_INTERVAL_SEC,
    MIN_RESTING_INTERVAL_SEC,
    MIN_INTERVALS_SEC,
    MAX_INTERVAL_SEC,
    MEMORY_LIMIT,
    AGENT_LEDGER_GUIDANCE,
    TOOL_GROUPS,
    normalizeState,
    isState,
    stateMeta,
    normalizeIntervals,
    minIntervalMs,
    cadenceMs,
    normalizeHeartbeat,
    permissionsFor,
    allowedToolsFor,
    canUseTool,
    importanceFor,
    tagsFor,
    normalizeMemory,
    memorySummary,
    memorySignature,
    shouldConsolidate,
    consolidateMemories,
    goalId,
    goalStepId,
    normalizeGoal,
    normalizeGoalList,
    goalProgress,
    activeGoals,
    goalTitleKey,
    isDuplicateGoalTitle,
    findActiveGoalByTitle,
    goalLine,
    goalsLine,
    isProtectedGoal,
    // Heartbeat payload assembly (stable system prefix + dynamic tail).
    buildHeartbeatPayload,
    buildHeartbeatSystemPrefix,
    buildHeartbeatUserTail,
    buildHeartbeatPromptParts,
    latestConversationStatus,
    unrepliedUserMessages,
    recentConversation,
    NOOP_LATEST_REPLIED_RULE,
    ANTI_ECHO_RULE,
    EMAIL_REPLY_RULE,
    POSSESSIONS_RULE,
    buildTickContext,
    buildHeartbeatPrompt,
    formatHeartbeatTime,
    relativeTime,
    HEARTBEAT_OK,
    buildLiveStateFile,
    messagingStatus,
    outreachBudget,
    MAX_UNPROMPTED_MESSAGES,
    MAX_MESSAGE_RETRIES,
    MESSAGING_IDLE_MS,
    OUTREACH_COOLDOWN_MS,
  };
});
