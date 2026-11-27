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
      if (remote && remoteAt > (state.savedAt || 0)) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
          ...remote,
          userId: window.ALandAuth?.user?.()?.id || remote.userId,
        }));
        state = loadState();
        render();
      }
      ready = true;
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
