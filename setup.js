// First-login setup screen. Loaded after auth.js and traits.js.
// Collects the companion name, starter balances, up to four traits, and an
// optional provider connection, then saves everything through /api/onboarding.
(() => {
  const screen = document.querySelector("#setup-screen");
  const form = document.querySelector("#setup-form");
  if (!screen || !form) return;
  const Traits = window.ALandTraits;
  const nameInput = document.querySelector("#setup-agent-name");
  const tokenInput = document.querySelector("#setup-token-balance");
  const cashInput = document.querySelector("#setup-acash-balance");
  const traitList = document.querySelector("#setup-traits");
  const traitCount = document.querySelector("#setup-trait-count");
  const errorBox = document.querySelector("#setup-error");
  const submitButton = document.querySelector("#setup-submit");
  const providerConnected = document.querySelector("#setup-provider-connected");
  const providerSummary = document.querySelector("#setup-provider-summary");
  const providerFields = document.querySelector("#setup-provider-fields");
  const providerSelect = document.querySelector("#setup-provider-id");
  const providerNote = document.querySelector("#setup-provider-note");
  const providerBase = document.querySelector("#setup-provider-base");
  const providerModel = document.querySelector("#setup-provider-model");
  const providerKey = document.querySelector("#setup-provider-key");
  const FALLBACK_PROVIDERS = [
    { id: "gemini", label: "Google Gemini · free tier", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.0-flash", requiresKey: true, keyHint: "Google AI Studio API key", note: "Free-tier key from Google AI Studio." },
    { id: "openrouter", label: "OpenRouter · free models", baseUrl: "https://openrouter.ai/api/v1", model: "meta-llama/llama-3.3-70b-instruct:free", requiresKey: true, keyHint: "OpenRouter API key", note: "Use a model id ending in :free." },
    { id: "groq", label: "Groq · free tier", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.1-8b-instant", requiresKey: true, keyHint: "Groq API key", note: "Fast free tier for open models." },
    { id: "mimo", label: "Xiaomi MiMo · token plan", baseUrl: "https://token-plan-sgp.xiaomimimo.com/v1", model: "mimo-v2.6-flash", requiresKey: true, keyHint: "MiMo token-plan API key", note: "Xiaomi MiMo OpenAI-compatible endpoint for the token plan (tp-… keys). Model mimo-v2.6-flash." },
    { id: "ollama", label: "Ollama / LM Studio · local, no key", baseUrl: "http://localhost:11434/v1", model: "llama3.2", requiresKey: false, keyHint: "Not needed for local models", note: "Run the server on the same machine as Ollama." },
    { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", requiresKey: true, keyHint: "OpenAI API key", note: "Paid API." },
    { id: "anthropic", label: "Anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", requiresKey: true, keyHint: "Anthropic API key", note: "Paid API using the Anthropic Messages format." },
    { id: "custom", label: "Custom OpenAI-compatible", baseUrl: "", model: "", requiresKey: true, keyHint: "API key or token", note: "Any OpenAI-compatible chat-completions endpoint." },
  ];
  let account = null;
  let catalog = FALLBACK_PROVIDERS;
  let providerInfo = null;
  let selectedTraits = [];
  let busy = false;

  const value = (input) => String(input?.value || "").trim();
  const number = (input) => Math.max(0, Math.min(1000000000, Math.round(Number(input?.value) || 0)));

  function setError(message) {
    if (errorBox) errorBox.textContent = message || "";
  }

  function setBusy(next) {
    busy = next;
    if (submitButton) submitButton.disabled = next;
    screen.setAttribute("aria-busy", next ? "true" : "false");
  }

  function renderTraits() {
    if (!traitList || !Traits) return;
    const atLimit = selectedTraits.length >= Traits.MAX_TRAITS;
    traitList.innerHTML = Traits.LIST.map((trait) => {
      const selected = selectedTraits.includes(trait.id);
      return `<button class="setup-trait ${selected ? "selected" : ""} ${!selected && atLimit ? "unavailable" : ""}" type="button" data-setup-trait="${trait.id}" aria-pressed="${selected}">
        <span class="setup-trait-icon">${icon(trait.icon)}</span>
        <span class="setup-trait-copy"><strong>${escapeHTML(trait.label)}</strong><small>${escapeHTML(trait.note)}</small></span>
      </button>`;
    }).join("");
    if (traitCount) traitCount.textContent = `${selectedTraits.length} / ${Traits.MAX_TRAITS}`;
    refreshIcons();
  }

  function presetHasSavedKey(id) {
    if (id === "custom") return false;
    return Array.isArray(providerInfo?.savedProviders) && providerInfo.savedProviders.includes(id);
  }

  function applyProviderPreset(id) {
    const preset = catalog.find((entry) => entry.id === id) || catalog[0];
    if (!preset) return;
    if (providerBase) providerBase.value = preset.baseUrl || "";
    if (providerModel) providerModel.value = preset.model || "";
    if (providerNote) providerNote.textContent = preset.note || "";
    if (providerKey) {
      providerKey.value = "";
      const saved = presetHasSavedKey(preset.id);
      providerKey.required = preset.requiresKey !== false && !saved;
      providerKey.placeholder = saved
        ? "Saved on the server. Leave blank to keep it."
        : (preset.keyHint || "Paste your key");
    }
  }

  function renderProviderCatalog() {
    if (!providerSelect) return;
    providerSelect.innerHTML = catalog.map((preset) => `<option value="${escapeHTML(preset.id)}">${escapeHTML(preset.label)}</option>`).join("");
    applyProviderPreset(catalog[0]?.id);
  }

  function showProviderConnected(info) {
    providerInfo = info;
    if (providerConnected) providerConnected.hidden = false;
    if (providerFields) providerFields.hidden = true;
    if (providerSummary) {
      const label = info?.label || info?.provider || "Provider";
      const model = info?.model ? ` · ${info.model}` : "";
      providerSummary.textContent = `${label}${model}`;
    }
  }

  async function loadProvider() {
    providerInfo = null;
    try {
      const res = await fetch("/api/provider");
      if (!res.ok) throw new Error("provider status unavailable");
      const data = await res.json();
      if (Array.isArray(data.providers) && data.providers.length) catalog = data.providers;
      providerInfo = data;
      if (data.configured) {
        showProviderConnected(data);
        return;
      }
    } catch { /* fall back to the built-in catalog and a blank form */ }
    if (providerConnected) providerConnected.hidden = true;
    if (providerFields) providerFields.hidden = false;
    renderProviderCatalog();
  }


  function open(nextAccount) {
    if (!nextAccount) return;
    account = nextAccount;
    const profile = nextAccount.profile || {};
    if (nameInput) nameInput.value = profile.agentName || nextAccount.agentName || "ALander";
    if (tokenInput) tokenInput.value = String(Math.max(0, Math.round(Number(profile.tokenBalance) || 0)));
    if (cashInput) cashInput.value = String(Math.max(0, Math.round(Number(profile.acashBalance) || 0)));
    selectedTraits = Traits ? Traits.normalize(profile.traits || []) : [];
    renderTraits();
    setError("");
    if (nextAccount.providerConfigured) {
      showProviderConnected({ provider: "saved", label: "Provider already connected" });
    } else {
      if (providerConnected) providerConnected.hidden = true;
      if (providerFields) providerFields.hidden = false;
    }
    loadProvider();
    document.body.classList.add("setup-open");
    screen.removeAttribute("inert");
    screen.setAttribute("aria-hidden", "false");
    window.setTimeout(() => nameInput?.focus({ preventScroll: true }), 120);
  }

  function close() {
    document.body.classList.remove("setup-open");
    screen.setAttribute("aria-hidden", "true");
    screen.setAttribute("inert", "");
    setBusy(false);
  }

  function providerPayload() {
    if (providerInfo?.configured || (providerFields && providerFields.hidden)) return null;
    const base = value(providerBase);
    const model = value(providerModel);
    const key = value(providerKey);
    if (!base && !model && !key) return null;
    if (!base || !model) throw new Error("Provider base URL and model are both required, or leave the provider section blank.");
    const preset = catalog.find((entry) => entry.id === (providerSelect?.value || "")) || catalog[0];
    if (preset?.requiresKey !== false && !key && !presetHasSavedKey(preset.id)) {
      throw new Error("Paste the API key for the selected provider, or leave the provider section blank.");
    }
    const payload = {
      provider: providerSelect?.value || preset.id,
      baseUrl: base,
      model,
      apiKey: key,
    };
    if (preset?.protocol) payload.kind = preset.protocol;
    if (payload.provider === "custom") payload.requiresKey = true;
    return payload;
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const agentName = value(nameInput);
    if (!agentName) { setError("Give your companion a name."); return; }
    if (selectedTraits.length > (Traits?.MAX_TRAITS || 4)) { setError("Choose at most four traits."); return; }
    let provider = null;
    try {
      provider = providerPayload();
    } catch (error) {
      setError(error.message);
      return;
    }
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          agentName,
          tokenBalance: number(tokenInput),
          acashBalance: number(cashInput),
          traits: selectedTraits,
          ...(provider ? { provider } : {}),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || `Setup failed (${res.status})`);
      const nextUser = payload.user || account;
      if (account?.profile) account.profile.onboardingCompleted = true;
      if (account) account.providerConfigured = Boolean(nextUser.providerConfigured);
      window.__ALandAuthUser = nextUser;
      const profile = nextUser.profile || {};
      state.userId = nextUser.id || state.userId;
      state.agent = state.agent || {};
      state.agent.name = profile.agentName || agentName;
      state.agent.walletBalance = profile.tokenBalance ?? number(tokenInput);
      state.agent.cashBalance = profile.acashBalance ?? number(cashInput);
      state.agent.traits = Array.isArray(profile.traits) ? profile.traits : selectedTraits;
      state.agent.systemPromptSentAt = null;
      state.agent.systemPromptSignature = "";
      if (typeof saveState === "function") saveState();
      if (typeof render === "function") render();
      if (provider) await window.refreshProvider?.();
      window.ALandHeartbeat?.scheduleNext?.();
      close();
      showToast?.("Your ALander is ready");
      window.dispatchEvent(new CustomEvent("aland:onboarding-complete", { detail: { user: nextUser } }));
    } catch (error) {
      setError(error.message || "Could not save the setup.");
    } finally {
      setBusy(false);
    }
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-setup-trait]");
    if (!button || screen.getAttribute("aria-hidden") === "true") return;
    const id = button.dataset.setupTrait;
    if (!Traits?.find(id)) return;
    if (selectedTraits.includes(id)) {
      selectedTraits = selectedTraits.filter((trait) => trait !== id);
    } else if (selectedTraits.length < Traits.MAX_TRAITS) {
      selectedTraits = [...selectedTraits, id];
    } else {
      setError("You can choose up to four traits.");
      return;
    }
    setError("");
    renderTraits();
  });

  if (providerSelect) providerSelect.addEventListener("change", () => applyProviderPreset(providerSelect.value));
  form.addEventListener("submit", submit);

  window.ALandSetup = { open, close, isOpen: () => screen.getAttribute("aria-hidden") === "false" };
})();

