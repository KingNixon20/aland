// ALand account gate. Loaded after app.js and before sync.js.
// It owns the macOS-style sign-in / create-account screen, session boot, and
// the handoff of the authenticated user id into the app's saved state.
(() => {
  const gate = document.querySelector("#auth-gate");
  if (!gate) return;

  const signinForm = document.querySelector("#auth-signin-form");
  const signupForm = document.querySelector("#auth-signup-form");
  const signinError = document.querySelector("#auth-signin-error");
  const signupError = document.querySelector("#auth-signup-error");
  const pill = document.querySelector("#auth-mode-pill");
  const subtitle = document.querySelector("#auth-subtitle");
  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });
  let user = null;
  let busy = false;
  let readyResolved = false;
  let mode = "signin";

  const authUser = () => user;

  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: "include",
      ...options,
      headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) },
    });
    let data = {};
    try { data = await response.json(); } catch { /* empty or non-JSON error */ }
    if (!response.ok) {
      const error = new Error(data.error || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function setServerStatus(online, label) {
    const dots = [document.querySelector("#auth-node-dot"), document.querySelector("#auth-foot-dot")].filter(Boolean);
    for (const dot of dots) {
      dot.classList.toggle("is-online", online === true);
      dot.classList.toggle("is-offline", online === false);
    }
    const nodeLabel = document.querySelector("#auth-node-label");
    const footLabel = document.querySelector("#auth-foot-status");
    if (nodeLabel) nodeLabel.textContent = online ? "local node" : "offline";
    if (footLabel) footLabel.textContent = label || (online ? "Local server connected" : "Server unreachable");
  }

  async function checkHealth() {
    try {
      const data = await api("/api/health");
      setServerStatus(data.ok === true, "Local server connected · sessions encrypted at rest");
      return true;
    } catch {
      setServerStatus(false, "Server unreachable. Start server.py, then retry.");
      return false;
    }
  }

  function updateClock() {
    const clock = document.querySelector("#auth-clock");
    if (!clock) return;
    const now = new Date();
    clock.textContent = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(now);
    clock.title = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format(now);
  }

  function setError(target, message) {
    if (!target) return;
    target.textContent = message || "";
    target.classList.remove("is-shaking");
    if (message) {
      void target.offsetWidth;
      target.classList.add("is-shaking");
    }
  }

  function setBusy(value) {
    busy = value;
    for (const button of gate.querySelectorAll("button[type='submit']")) button.disabled = value;
    gate.setAttribute("aria-busy", value ? "true" : "false");
  }

  function setMode(next) {
    mode = next === "signup" ? "signup" : "signin";
    const isSignup = mode === "signup";
    signinForm.hidden = isSignup;
    signupForm.hidden = !isSignup;
    pill.classList.toggle("is-signup", isSignup);
    for (const button of gate.querySelectorAll("[data-auth-mode]")) {
      const active = button.dataset.authMode === mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    }
    if (subtitle) subtitle.textContent = isSignup ? "Create a new little home" : "Sign in to your little home";
    setError(signinError, "");
    setError(signupError, "");
    const focusTarget = isSignup ? signupForm.querySelector("input[name='displayName']") : signinForm.querySelector("input[name='identifier']");
    window.setTimeout(() => focusTarget?.focus({ preventScroll: true }), 120);
  }

  function showGate() {
    document.body.classList.add("auth-locked");
    gate.removeAttribute("inert");
    gate.setAttribute("aria-hidden", "false");
  }

  function hideGate() {
    document.body.classList.remove("auth-locked");
    gate.setAttribute("aria-hidden", "true");
    gate.setAttribute("inert", "");
  }

  // Drops the pre-user-scoped cache key. Only adopt it when it clearly belongs
  // to the account signing in — otherwise discard it so another person's
  // Album/state never becomes this session's starting point.
  function adoptLegacyCache(accountId) {
    try {
      const legacy = localStorage.getItem(STORAGE_KEY);
      if (!legacy) return;
      const scoped = typeof stateStorageKey === "function" ? stateStorageKey(accountId) : STORAGE_KEY;
      if (!localStorage.getItem(scoped)) {
        try {
          const parsed = JSON.parse(legacy);
          if (parsed && typeof parsed === "object" && String(parsed.userId || "") === String(accountId || "")) {
            localStorage.setItem(scoped, legacy);
          }
        } catch { /* discard unreadable cache */ }
      }
      localStorage.removeItem(STORAGE_KEY);
    } catch { /* ignore */ }
  }

  function hydrateState(remote, account) {
    const defaults = cloneDefault();
    defaults.userId = account.id;
    defaults.threadId = "default";
    adoptLegacyCache(account.id);
    if (remote && typeof remote === "object" && !Array.isArray(remote)) {
      const merged = {
        ...defaults,
        ...remote,
        userId: account.id,
        threadId: remote.threadId || "default",
        agent: { ...defaults.agent, ...(remote.agent || {}) },
        heartbeat: { ...defaults.heartbeat, ...(remote.heartbeat || {}) },
        phoneWorkspace: { ...defaults.phoneWorkspace, ...(remote.phoneWorkspace || {}) },
        preferences: { ...defaults.preferences, ...(remote.preferences || {}) },
      };
      try {
        if (typeof writeCachedState === "function") writeCachedState(account.id, merged);
        else localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
        state = loadState(account.id);
      } catch {
        state = merged;
      }
    } else {
      state = loadState(account.id) || defaults;
    }
    state.userId = account.id;
    state.threadId = state.threadId || "default";
    if (!state.agent || typeof state.agent !== "object") state.agent = defaults.agent;
    if (!state.room) state.room = defaults.room;
  }

  async function enter(account) {
    if (!account || !account.id) return;
    user = account;
    // Publish the account before hydrating so any loadState() call keys correctly.
    window.__ALandAuthUser = account;
    let remote = null;
    try {
      const payload = await api("/api/state");
      remote = payload?.state || null;
    } catch (error) {
      if (error.status === 401) {
        user = null;
        window.__ALandAuthUser = null;
        showGate();
        return;
      }
      showToast?.("Signed in. Loading the local state failed; using this browser's copy.");
    }
    hydrateState(remote, account);
    if (typeof applyTheme === "function") applyTheme(state.preferences?.theme);
    if (typeof render === "function") render();
    hideGate();
    setError(signinError, "");
    setError(signupError, "");
    if (typeof saveState === "function") saveState();
    window.ALandHeartbeat?.scheduleNext?.();
    window.ALandSync?.boot?.();
    window.dispatchEvent(new CustomEvent("aland:auth", { detail: { user: account } }));
    const needsSetup = account.profile && account.profile.onboardingCompleted === false;
    if (needsSetup && window.ALandSetup?.open) window.ALandSetup.open(account);
    if (!readyResolved) {
      readyResolved = true;
      resolveReady(account);
    }
    if (!needsSetup) showToast?.(`Welcome${account.displayName ? `, ${account.displayName}` : ""}`);
  }

  async function boot() {
    await checkHealth();
    try {
      const payload = await api("/api/auth/me");
      if (payload?.user) {
        await enter(payload.user);
        return payload.user;
      }
    } catch (error) {
      if (error.status !== 401) showToast?.(error.message);
    }
    showGate();
    if (!readyResolved) {
      readyResolved = true;
      resolveReady(null);
    }
    return null;
  }

  async function signOut() {
    const accountId = user?.id || window.__ALandAuthUser?.id || "";
    try { await api("/api/auth/logout", { method: "POST" }); } catch { /* clear locally regardless */ }
    user = null;
    window.__ALandAuthUser = null;
    try {
      if (typeof clearCachedState === "function") clearCachedState(accountId);
      else localStorage.removeItem(STORAGE_KEY);
    } catch { /* ignore */ }
    try {
      state = cloneDefault();
      if (typeof render === "function") render();
    } catch { /* render will recover on the next boot */ }
    window.dispatchEvent(new CustomEvent("aland:heartbeat-reset"));
    window.dispatchEvent(new CustomEvent("aland:conversation-cleared", { detail: { reason: "signed out" } }));
    showGate();
    setMode("signin");
    signinForm.reset();
    signupForm.reset();
    showToast?.("Signed out");
  }

  async function deleteAccount() {
    const accountId = user?.id || window.__ALandAuthUser?.id || "";
    await api("/api/account", { method: "DELETE" });
    user = null;
    window.__ALandAuthUser = null;
    try {
      if (typeof clearCachedState === "function") clearCachedState(accountId);
      else localStorage.removeItem(STORAGE_KEY);
    } catch { /* ignore */ }
    try {
      state = cloneDefault();
      if (typeof render === "function") render();
    } catch { /* render will recover on the next boot */ }
    window.dispatchEvent(new CustomEvent("aland:heartbeat-reset"));
    window.dispatchEvent(new CustomEvent("aland:conversation-cleared", { detail: { reason: "account deleted" } }));
    showGate();
    setMode("signin");
    signinForm.reset();
    signupForm.reset();
    showToast?.("Account deleted");
  }

  async function resetAccount() {
    await api("/api/account/reset", { method: "POST" });
    return true;
  }

  async function submitSignin(event) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(signinForm);
    const identifier = String(values.get("identifier") || "").trim();
    const password = String(values.get("password") || "");
    if (!identifier || !password) {
      setError(signinError, "Enter your username or email and password.");
      return;
    }
    setError(signinError, "");
    setBusy(true);
    try {
      const payload = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier, password, remember: values.get("remember") === "on" }),
      });
      await enter(payload.user);
    } catch (error) {
      setError(signinError, error.message || "Could not sign in.");
      signinForm.querySelector("input[name='password']")?.select?.();
    } finally {
      setBusy(false);
    }
  }

  async function submitSignup(event) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(signupForm);
    const displayName = String(values.get("displayName") || "").trim();
    const username = String(values.get("username") || "").trim();
    const email = String(values.get("email") || "").trim();
    const password = String(values.get("password") || "");
    const confirmPassword = String(values.get("confirmPassword") || "");
    if (!displayName) { setError(signupError, "Choose a display name."); return; }
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$/.test(username)) {
      setError(signupError, "Username must be 3–32 letters, numbers, dots, dashes or underscores.");
      return;
    }
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      setError(signupError, "Enter a valid email address, or leave it empty.");
      return;
    }
    if (password.length < 8) { setError(signupError, "Use at least 8 characters for your password."); return; }
    if (password !== confirmPassword) { setError(signupError, "The passwords do not match."); return; }
    setError(signupError, "");
    setBusy(true);
    try {
      const payload = await api("/api/auth/signup", {
        method: "POST",
        body: JSON.stringify({ displayName, username, email, password, remember: true }),
      });
      signupForm.reset();
      setMode("signin");
      await enter(payload.user);
      showToast?.("Account created at zero state");
    } catch (error) {
      setError(signupError, error.message || "Could not create the account.");
    } finally {
      setBusy(false);
    }
  }

  gate.addEventListener("click", (event) => {
    const modeButton = event.target.closest("[data-auth-mode]");
    if (modeButton) {
      setMode(modeButton.dataset.authMode);
      return;
    }
    if (event.target.closest("#auth-retry")) {
      checkHealth().then((online) => {
        if (online) boot();
        else setError(mode === "signup" ? signupError : signinError, "The local server is not answering yet.");
      });
      return;
    }
    if (event.target.closest("#auth-switch-user")) {
      signinForm.reset();
      signupForm.reset();
      setMode("signin");
      setError(signinError, "");
      setError(signupError, "");
      signinForm.querySelector("input[name='identifier']")?.focus({ preventScroll: true });
    }
  });

  signinForm.addEventListener("submit", submitSignin);
  signupForm.addEventListener("submit", submitSignup);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) checkHealth();
  });

  window.ALandAuth = {
    ready,
    user: authUser,
    isSignedIn: () => Boolean(user),
    signIn: enter,
    signOut,
    deleteAccount,
    resetAccount,
    refresh: boot,
    show: showGate,
  };

  updateClock();
  window.setInterval(updateClock, 15000);
  window.setInterval(checkHealth, 30000);
  setMode("signin");
  boot();
})();

