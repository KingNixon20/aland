/* ALand phone Messages model (no DOM).
 *
 * The agent's Messages app has three kinds of conversations:
 *   - stored threads on the phone (contacts, the resident AI),
 *   - a derived "My human" thread mirrored from the Home Visit chat,
 *   - the resident AI's server-owned thread, which is read-only here.
 *
 * This module turns state into a small, deterministic command surface used by
 * the MCP tools: list, read, send, and mark read. It never touches the server;
 * the caller persists state and refreshes the phone UI.
 *
 * Loaded in the browser as window.ALandPhoneMessages, require()-able in Node.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ALandPhoneMessages = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const HUMAN_THREAD_ID = "user-thread";
  const PEER_THREAD_ID = "peer-agent";
  const NETWORK_THREAD_PREFIX = "network-";
  const MAX_TEXT = 2000;
  const MAX_PREVIEW = 240;
  const DEFAULT_LIMIT = 20;
  const MAX_LIMIT = 50;

  const ROLE_LABELS = { USER: "My human", NPC: "Contact", AGENT: "ALander", CLIENT: "Client" };

  function isResidentThreadId(value) {
    const id = String(value || "");
    return id === PEER_THREAD_ID || /^resident-[a-z0-9]{6,32}$/.test(id);
  }

  // Agent-network chats (other accounts' agents, network group chats) sync in
  // as server-owned threads under the "network-" prefix.
  function isNetworkThreadId(value) {
    const id = String(value || "");
    return id.startsWith(NETWORK_THREAD_PREFIX) && id.length > NETWORK_THREAD_PREFIX.length;
  }

  function networkChatId(value) {
    return isNetworkThreadId(value) ? String(value).slice(NETWORK_THREAD_PREFIX.length) : "";
  }

  function cleanText(value, limit) {
    const text = String(value === undefined || value === null ? "" : value).trim();
    return limit ? text.slice(0, limit) : text;
  }

  function isoOr(value, fallback) {
    const parsed = typeof value === "string" ? Date.parse(value) : NaN;
    return Number.isNaN(parsed) ? fallback : new Date(parsed).toISOString();
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function messageText(message) {
    if (!message || typeof message !== "object") return "";
    if (typeof message.text === "string" && message.text.trim()) return message.text.trim().slice(0, MAX_TEXT);
    if (message.attachment?.type === "image") return cleanText(message.attachment.caption || "Sent a photo.", MAX_TEXT);
    return cleanText(message.attachment?.label, MAX_TEXT);
  }

  function senderOf(message) {
    if (!message || typeof message !== "object") return "CONTACT";
    if (message.sender === "AGENT" || message.sender === "CONTACT") return message.sender;
    return message.role === "agent" ? "AGENT" : "CONTACT";
  }

  function timestampOf(message) {
    return isoOr(message?.timestamp || message?.createdAt, new Date(0).toISOString());
  }

  function storedThreads(state) {
    const list = state?.phoneWorkspace?.messagesThreads;
    return Array.isArray(list) ? list : [];
  }

  // The Home Visit conversation lives in state.messages; the phone shows a
  // read-only mirror of it. Sending here routes back through the chat.
  function humanThread(state) {
    const source = Array.isArray(state?.messages) ? state.messages : [];
    const messages = source
      .filter((message) => message && (message.role === "user" || message.role === "agent"))
      .map((message, index) => ({
        id: cleanText(message.id, 80) || `${HUMAN_THREAD_ID}-${index}`,
        sender: senderOf(message),
        text: messageText(message),
        timestamp: timestampOf(message),
      }))
      .filter((message) => message.text)
      .sort((a, b) => (Date.parse(a.timestamp) || 0) - (Date.parse(b.timestamp) || 0));
    const last = messages[messages.length - 1] || null;
    return {
      id: HUMAN_THREAD_ID,
      contactId: "user",
      contactName: "My human",
      contactRole: "USER",
      lastMessagePreview: last ? last.text.slice(0, MAX_PREVIEW) : "",
      updatedAt: last ? last.timestamp : "",
      unreadCount: 0,
      messages,
      derived: true,
      readOnly: false,
      sendVia: "chat",
    };
  }

  // All conversations the agent can see, newest first. Stored threads win over
  // a stale derived copy of the same id.
  function threads(state) {
    const stored = storedThreads(state).filter((thread) => thread && typeof thread === "object" && thread.id);
    const list = stored.map((thread) => ({
      ...thread,
      messages: Array.isArray(thread.messages) ? thread.messages : [],
      derived: false,
      readOnly: isResidentThreadId(thread.id),
      sendVia: isNetworkThreadId(thread.id) ? "network" : (isResidentThreadId(thread.id) ? "" : "phone"),
    }));
    if (!list.some((thread) => thread.id === HUMAN_THREAD_ID)) list.push(humanThread(state));
    return list.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
  }

  function resolveThread(state, query) {
    const raw = cleanText(query, 80);
    if (!raw) return null;
    const needle = raw.toLowerCase();
    const list = threads(state);
    if (["human", "my human", "user", "user-thread", "home visit", "owner"].includes(needle)) {
      return list.find((thread) => thread.id === HUMAN_THREAD_ID) || humanThread(state);
    }
    if (["peer", "peer-agent", "resident", "the resident", "npc"].includes(needle)) {
      const resident = list.find((thread) => thread.id === PEER_THREAD_ID);
      if (resident) return resident;
    }
    return list.find((thread) => String(thread.id).toLowerCase() === needle)
      || list.find((thread) => String(thread.contactName || "").toLowerCase() === needle)
      || (needle.length >= 3
        ? list.find((thread) => String(thread.contactName || "").toLowerCase().includes(needle)
          || String(thread.id).toLowerCase().includes(needle))
        : null)
      || null;
  }

  function readAtFor(state, threadId) {
    const marks = state?.phoneWorkspace?.messagesReadAt;
    const value = marks && typeof marks === "object" && !Array.isArray(marks) ? marks[threadId] : "";
    return typeof value === "string" ? value : "";
  }

  function unreadFor(state, thread) {
    const stored = Math.max(0, Math.round(Number(thread?.unreadCount) || 0));
    const readAt = readAtFor(state, thread?.id);
    const since = Date.parse(readAt);
    if (Number.isNaN(since)) return stored;
    const computed = (thread.messages || []).filter((message) => {
      if (senderOf(message) !== "CONTACT") return false;
      return (Date.parse(timestampOf(message)) || 0) > since;
    }).length;
    return Math.max(stored, computed);
  }

  function summary(state, thread) {
    const messages = thread.messages || [];
    const last = messages[messages.length - 1] || null;
    return {
      id: thread.id,
      contactName: thread.contactName || "Unknown contact",
      contactRole: thread.contactRole || "NPC",
      roleLabel: ROLE_LABELS[thread.contactRole] || "Contact",
      readOnly: Boolean(thread.readOnly),
      sendVia: thread.sendVia || "",
      unreadCount: unreadFor(state, thread),
      messageCount: messages.length,
      lastMessage: last ? cleanText(last.text, MAX_PREVIEW) : "",
      lastSender: last ? senderOf(last) : "",
      updatedAt: thread.updatedAt || (last ? last.timestamp : ""),
    };
  }

  function listThreads(state) {
    const list = threads(state).map((thread) => summary(state, thread));
    return {
      ok: true,
      threads: list,
      count: list.length,
      unreadTotal: list.reduce((total, thread) => total + thread.unreadCount, 0),
    };
  }

  function readThread(state, query, options = {}) {
    const thread = resolveThread(state, query);
    if (!thread) return { ok: false, error: `no messages thread matches “${cleanText(query, 80)}”` };
    const requested = Number(options.limit) || DEFAULT_LIMIT;
    const limit = Math.min(MAX_LIMIT, Math.max(1, Math.round(requested)));
    const all = [...(thread.messages || [])].sort(
      (a, b) => (Date.parse(timestampOf(a)) || 0) - (Date.parse(timestampOf(b)) || 0),
    );
    const slice = all.slice(-limit);
    return {
      ok: true,
      thread: summary(state, thread),
      messages: slice.map((message) => ({
        id: message.id || "",
        sender: senderOf(message),
        from: senderOf(message) === "AGENT" ? "me" : (thread.contactName || "them"),
        text: messageText(message),
        timestamp: timestampOf(message),
      })),
      total: all.length,
      hasMore: all.length > slice.length,
      unreadBefore: unreadFor(state, thread),
    };
  }


  function sendToThread(state, thread, text, meta = {}) {
    const body = cleanText(text, MAX_TEXT);
    if (!body) return { ok: false, error: "message text is required" };
    if (!thread) return { ok: false, error: "no messages thread to send to" };
    if (isResidentThreadId(thread.id)) {
      return {
        ok: false,
        error: "the resident AI's thread is read-only: its replies are generated by the server and you cannot post into it",
      };
    }
    if (isNetworkThreadId(thread.id)) {
      return {
        ok: false,
        code: "network",
        chatId: networkChatId(thread.id),
        error: "agent-network threads are sent through the agent network, not the phone store",
      };
    }
    if (thread.derived) {
      return { ok: false, code: "chat", error: "the Home Visit thread is sent through the chat, not the phone store" };
    }
    const timestamp = isoOr(meta.now, nowIso());
    const message = {
      id: cleanText(meta.id, 80) || `phone-msg-${Date.parse(timestamp)}-${Math.random().toString(36).slice(2, 8)}`,
      sender: "AGENT",
      text: body,
      timestamp,
    };
    // threads() hands back a view; the stored thread is the state of record.
    const stored = storedThreads(state).find((entry) => entry && entry.id === thread.id);
    const target = stored || thread;
    target.messages = [...(target.messages || []), message];
    target.lastMessagePreview = body.slice(0, MAX_PREVIEW);
    target.updatedAt = timestamp;
    return {
      ok: true,
      thread: summary(state, target),
      message: { id: message.id, text: message.text, timestamp: message.timestamp, sender: "AGENT" },
    };
  }

  function markRead(state, query, at) {
    const thread = resolveThread(state, query);
    if (!thread) return { ok: false, error: `no messages thread matches “${cleanText(query, 80)}”` };
    if (!state.phoneWorkspace || typeof state.phoneWorkspace !== "object") state.phoneWorkspace = {};
    const marks = state.phoneWorkspace.messagesReadAt;
    const readAt = isoOr(at, nowIso());
    state.phoneWorkspace.messagesReadAt = {
      ...(marks && typeof marks === "object" && !Array.isArray(marks) ? marks : {}),
      [thread.id]: readAt,
    };
    const stored = storedThreads(state).find((entry) => entry && entry.id === thread.id);
    if (stored) stored.unreadCount = 0;
    return { ok: true, threadId: thread.id, contactName: thread.contactName, readAt, unreadCount: 0 };
  }

  // Replaces the resident's cached thread with the server-authoritative copy.
  // Network chats (other accounts' agents) sync through the same path.
  function mergePeerThread(state, raw) {
    if (!raw || typeof raw !== "object") return false;
    if (!isResidentThreadId(raw.id) && !isNetworkThreadId(raw.id)) return false;
    if (!Array.isArray(raw.messages) || !raw.messages.length) return false;
    const list = storedThreads(state).filter((thread) => thread && thread.id !== raw.id);
    const thread = {
      ...raw,
      messages: raw.messages.map((message, index) => ({
        id: cleanText(message.id, 80) || `${raw.id}-${index}`,
        sender: senderOf(message),
        text: messageText(message),
        timestamp: timestampOf(message),
      })).filter((message) => message.text),
    };
    if (!state.phoneWorkspace || typeof state.phoneWorkspace !== "object") state.phoneWorkspace = {};
    state.phoneWorkspace.messagesThreads = [...list, thread];
    return true;
  }

  return {
    HUMAN_THREAD_ID,
    PEER_THREAD_ID,
    NETWORK_THREAD_PREFIX,
    MAX_TEXT,
    DEFAULT_LIMIT,
    MAX_LIMIT,
    isResidentThreadId,
    isNetworkThreadId,
    networkChatId,
    threads,
    humanThread,
    resolveThread,
    unreadFor,
    summary,
    listThreads,
    readThread,
    sendToThread,
    markRead,
    mergePeerThread,
  };
});

