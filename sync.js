// Server persistence. localStorage stays as an instant cache; the server copy is the durable one.
(() => {
  let ready = false, timer, warned = false;
  let chatClearTimer;
  let booting = false;
  const signedIn = () => window.ALandAuth?.isSignedIn?.() === true;
  const warn = () => { if (!warned) { warned = true; showToast("Server unreachable. Saving in this browser only."); } };

  async function push() {
    if (!signedIn()) return;
    try {
      const res = await fetch("/api/state", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(state) });
      if (!res.ok) throw new Error(`status ${res.status}`);
      warned = false;
    } catch { warn(); }
  }

  // Chats are addressed by the authenticated session; the server ignores any
  // client-supplied user id and writes only to this user's JSONL file.
  async function clearChats() {
    if (!signedIn()) return;
    try {
      const threadId = encodeURIComponent(state.threadId || "default");
      await fetch(`/api/chats?threadId=${threadId}`, { method: "DELETE" });
    } catch { /* the chat file keeps its rows until the server is reachable */ }
  }

  // The resident peer agent lives on the server and writes its conversation on
  // a slow heartbeat. Poll its read-only thread so new messages appear in the
  // phone's Messages app without reloading. The user never replies from here.
  const PEER_POLL_MS = 60 * 1000;
  let peerTimer;

  function threadSignature(thread) {
    if (!thread || !thread.id) return "";
    const messages = Array.isArray(thread.messages) ? thread.messages : [];
    const last = messages[messages.length - 1];
    return [thread.id, thread.contactName, thread.updatedAt, messages.length, last?.id || ""].join("|");
  }

  function applyPeerThread(thread) {
    if (!thread || !thread.id || !Array.isArray(thread.messages) || !thread.messages.length) return false;
    if (!state.phoneWorkspace || typeof state.phoneWorkspace !== "object") state.phoneWorkspace = {};
    const list = Array.isArray(state.phoneWorkspace.messagesThreads) ? state.phoneWorkspace.messagesThreads : [];
    const existing = list.find((entry) => entry && entry.id === thread.id) || null;
    if (threadSignature(existing) === threadSignature(thread)) return false;
    const next = list.filter((entry) => !entry || entry.id !== thread.id);
    next.push(thread);
    state.phoneWorkspace.messagesThreads = next;
    try {
      if (typeof writeCachedState === "function") writeCachedState(state.userId, state);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch { /* cache only */ }
    if (typeof render === "function") render();
    window.ALandPhone?.refresh?.();
    return true;
  }

  async function pollPeer() {
    if (!signedIn()) return;
    try {
      const res = await fetch("/api/peer-agent");
      if (!res.ok) return;
      const payload = await res.json();
      const threads = Array.isArray(payload?.threads)
        ? payload.threads
        : (payload?.thread ? [payload.thread] : []);
      for (const thread of threads) applyPeerThread(thread);
    } catch { /* a missed poll is harmless; the next one catches up */ }
  }

  function startPeerPolling() {
    clearInterval(peerTimer);
    peerTimer = setInterval(pollPeer, PEER_POLL_MS);
    pollPeer();
  }

  window.queueSync = () => { if (!ready || !signedIn()) return; clearTimeout(timer); timer = setTimeout(push, 400); };
  window.queueChatClear = () => {
    if (!ready || !signedIn()) return;
    clearTimeout(chatClearTimer);
    chatClearTimer = setTimeout(clearChats, 300);
  };
  window.addEventListener("aland:conversation-cleared", () => window.queueChatClear());

  async function boot() {
    if (!signedIn() || booting) return false;
    booting = true;
    try {
      const res = await fetch("/api/state");
      if (!res.ok) throw new Error(`status ${res.status}`);
      const { state: remote } = await res.json();
      const remoteAt = remote?.savedAt || 0;
      const accountId = window.ALandAuth?.user?.()?.id || remote.userId;
      if (remote && remoteAt > (state.savedAt || 0)) {
        const snapshot = {
          ...remote,
          userId: accountId || remote.userId,
        };
        if (typeof writeCachedState === "function") writeCachedState(snapshot.userId, snapshot);
        else localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
        state = loadState(snapshot.userId);
        render();
      }
      ready = true;
      startPeerPolling();
      if ((state.savedAt || 0) > remoteAt) push(); // first run after upgrading, or offline edits
    } catch { warn(); }
    window.refreshProvider?.();
    booting = false;
    return ready;
  }

  window.ALandSync = { boot, push };

  (async () => {
    const account = await window.ALandAuth?.ready;
    if (account) boot();
  })();
})();
