const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const RoomSchema = require("../room-schema.js");
const AKea = require("../akea.js");
const Traits = require("../traits.js");

function makeElement() {
  const classes = new Set();
  const attrs = new Map();
  return {
    innerHTML: "",
    textContent: "",
    value: "",
    className: "",
    hidden: false,
    required: false,
    disabled: false,
    placeholder: "",
    name: "",
    type: "",
    form: null,
    scrollTop: 0,
    scrollHeight: 0,
    offsetWidth: 320,
    offsetHeight: 640,
    offsetLeft: 0,
    offsetTop: 0,
    offsetParent: null,
    dataset: {},
    style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ""; } },
    classList: {
      add(...names) { names.forEach((name) => classes.add(name)); },
      remove(...names) { names.forEach((name) => classes.delete(name)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) classes.add(name);
        else classes.delete(name);
      },
      contains(name) { return classes.has(name); },
    },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    removeAttribute(name) { attrs.delete(name); },
    toggleAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    focus() {},
    blur() {},
    contains() { return false; },
    closest() { return null; },
    matches() { return false; },
    remove() {},
    replaceChildren() {},
    setSelectionRange() {},
    selectionStart: null,
    querySelector() { return makeElement(); },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

function buildApp(options = {}) {
  const nodes = new Map();
  const nodeFor = (selector) => {
    if (!nodes.has(selector)) {
      const node = makeElement();
      node.closest = () => node;
      nodes.set(selector, node);
    }
    return nodes.get(selector);
  };
  nodeFor("#overlay-root");
  nodeFor("#toast");
  nodeFor("#me-body");
  nodeFor("#me-email-panel");
  let savedBlob = null;
  const listeners = { document: {}, window: {} };
  const on = (store) => (type, handler) => {
    if (!store[type]) store[type] = [];
    store[type].push(handler);
  };
  const body = makeElement();
  const document = {
    activeElement: null,
    documentElement: { dataset: {}, style: {} },
    body,
    querySelector: nodeFor,
    querySelectorAll() { return []; },
    createElement: () => makeElement(),
    contains: () => false,
    addEventListener: on(listeners.document),
  };
  const state = {
    userId: "test",
    threadId: "default",
    agent: {
      name: "Theo", status: "AWAKE", level: 3, xp: 40, xpToNextLevel: 100,
      walletBalance: 0, cashBalance: 0, traits: [], talents: [], collections: [],
      currentGoal: null, goals: [], outreachCount: 0, lastActiveAt: null,
      lastConsolidationAt: null, lastConsolidationSignature: "", lastOutreachPromptAt: null,
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: { paused: false, tickCount: 0, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 } },
    messages: [],
    aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [], agentNotes: [],
    room: { items: [] },
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], messagesReadAt: {}, calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null, installedApps: [],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [], astoreProducts: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark", chatTheme: "apple" },
    billing: { totalTokens: 0 },
    achievements: { unlocked: {}, stats: {} },
  };
  const calls = [];
  const fetchMock = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
    if (String(url) === "/api/email/config") {
      return {
        ok: true,
        status: 200,
        json: async () => (options.emailConfig !== undefined
          ? options.emailConfig
          : {
            configured: false,
            enabled: false,
            provider: "imap",
            emailAddress: "",
            username: "",
            displayName: "",
            imapHost: "",
            imapPort: 993,
            smtpHost: "",
            smtpPort: 587,
            inboxId: "",
            hasPassword: false,
            hasApiKey: false,
            lastSyncedAt: null,
          }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    matchMedia: () => ({ matches: false }),
    fetch: options.fetch || fetchMock,
    MutationObserver: class MutationObserver {
      constructor() {}
      observe() {}
      disconnect() {}
    },
    localStorage: {
      getItem: (key) => (key === "aland.state.v1:test" || key === "aland.state.v1" ? JSON.stringify(state) : null),
      setItem(key, value) {
        if (key !== "aland.state.v1:test" && key !== "aland.state.v1") return;
        try { savedBlob = JSON.parse(value); } catch { /* keep last */ }
      },
      removeItem() {},
    },
    navigator: { language: "en-US", mediaDevices: null },
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    history: { state: null, pushState(next) { this.state = next; }, back() {} },
    document,
    FormData: class FormData {
      constructor(form) { this.form = form; }
      get() { return null; }
      getAll() { return []; }
    },
    escapeHTML: (value) => String(value ?? ""),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    formatAL: (value) => String(value ?? 0),
    formatCash: (value) => String(value ?? 0),
    roomStateOf: () => state.agent.status,
    ALandRoomSchema: RoomSchema,
    ALandAKea: AKea,
    ALandTraits: Traits,
  };
  context.window = context;
  context.addEventListener = on(listeners.window);
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), context, { filename: "app.js" });
  vm.runInContext('state = loadState("test");', context);
  return { context, body, state, nodes, listeners, calls, toast: () => nodes.get("#toast").textContent };
}

function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("emailSettingsMarkup always ships the provider dropdown", async () => {
  const harness = buildApp();
  const markup = await vm.runInContext(
    `emailSettingsMarkup({ configured: false, provider: "imap", hasPassword: false, hasApiKey: false })`,
    harness.context
  );
  assert.match(markup, /data-email-provider-select/);
  assert.match(markup, /id="email-config-form"/);
  for (const id of ["google", "yahoo", "outlook", "imap", "agentmail"]) {
    assert.match(markup, new RegExp(`value="${id}"`), `provider ${id} is in the dropdown`);
  }
});

test("emailSettingsMarkup for agentmail shows only the API fields", async () => {
  const harness = buildApp();
  const markup = await vm.runInContext(
    `emailSettingsMarkup({ configured: true, provider: "agentmail", emailAddress: "x@agentmail.to", hasApiKey: true, hasPassword: false })`,
    harness.context
  );
  assert.match(markup, /data-email-provider-select/);
  assert.match(markup, /<option value="agentmail" selected>/);
  assert.match(markup, /data-email-fields-api/);
  assert.match(markup, /data-email-fields-imap hidden/);
  assert.match(markup, /name="apiKey"/);
});

test("refreshEmailSettingsPanel paints the form when the fetch succeeds", async () => {
  const harness = buildApp();
  // Give the panel a real-enough innerHTML sink and querySelector for #email-config-form.
  const panel = harness.nodes.get("#me-email-panel");
  let painted = "";
  Object.defineProperty(panel, "innerHTML", {
    get() { return painted; },
    set(value) { painted = String(value); },
    configurable: true,
  });
  panel.querySelector = (selector) => {
    if (selector === "#email-config-form" && painted.includes("email-config-form")) {
      return {
        dataset: {},
        querySelector: () => makeElement(),
        querySelectorAll: () => [],
      };
    }
    return null;
  };
  await harness.context.refreshEmailSettingsPanel();
  await settle();
  assert.match(painted, /data-email-provider-select/, "the dropdown is painted");
  assert.match(painted, /id="email-config-form"/, "the form is painted");
  assert.doesNotMatch(painted, /Could not load the agent mailbox/);
});

test("refreshEmailSettingsPanel still paints the form when the fetch fails", async () => {
  const harness = buildApp({
    fetch: async () => { throw new TypeError("Failed to fetch"); },
  });
  const panel = harness.nodes.get("#me-email-panel");
  let painted = "";
  Object.defineProperty(panel, "innerHTML", {
    get() { return painted; },
    set(value) { painted = String(value); },
    configurable: true,
  });
  panel.querySelector = (selector) => {
    if (selector === "#email-config-form" && painted.includes("email-config-form")) {
      return {
        dataset: {},
        querySelector: () => makeElement(),
        querySelectorAll: () => [],
      };
    }
    return null;
  };
  await harness.context.refreshEmailSettingsPanel();
  await settle();
  assert.match(painted, /Could not load the saved mailbox/);
  assert.match(painted, /Failed to fetch/);
  assert.match(painted, /data-email-provider-select/, "the dropdown stays visible even when fetch fails");
  assert.match(painted, /id="email-config-form"/, "the form stays usable when fetch fails");
});

test("emailSettingsMarkup does not throw on a garbage lastSyncedAt", async () => {
  const harness = buildApp();
  await assert.doesNotReject(async () => {
    await vm.runInContext(
      `emailSettingsMarkup({ configured: true, provider: "google", emailAddress: "a@b.c", lastSyncedAt: "not-a-date", hasPassword: true })`,
      harness.context
    );
  });
});
