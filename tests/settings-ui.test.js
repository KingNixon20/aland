const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const RoomSchema = require("../room-schema.js");
const AKea = require("../akea.js");
const Traits = require("../traits.js");

function makeElement() {
  const children = new Map();
  const classes = new Set();
  const attributes = new Map();
  return {
    innerHTML: "",
    textContent: "",
    value: "",
    className: "",
    hidden: false,
    scrollTop: 0,
    scrollHeight: 0,
    offsetWidth: 320,
    offsetHeight: 640,
    offsetLeft: 0,
    offsetTop: 0,
    offsetParent: null,
    dataset: {},
    style: { setProperty() {}, removeProperty() {} },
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
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name); },
    removeAttribute(name) { attributes.delete(name); },
    toggleAttribute(name, force) {
      if (force === undefined) {
        if (attributes.has(name)) attributes.delete(name);
        else attributes.set(name, "");
      } else if (force) attributes.set(name, "");
      else attributes.delete(name);
    },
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
    selectionStart: 0,
    querySelector(selector) {
      if (!children.has(selector)) children.set(selector, makeElement());
      return children.get(selector);
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

// Minimal FormData stand-in: the phone only ever reads fields by name and
// converts the whole form with Object.fromEntries.
class FakeFormData {
  constructor(form) {
    this.entries = Object.entries(form && form.values ? form.values : {}).map(([key, value]) => [key, String(value)]);
    this.map = new Map(this.entries);
  }
  get(name) { return this.map.has(name) ? this.map.get(name) : null; }
  [Symbol.iterator]() { return this.entries[Symbol.iterator](); }
}

function buildPhone(options = {}) {
  const root = makeElement();
  const listeners = { root: {}, window: {}, document: {} };
  root.addEventListener = (type, handler) => { listeners.root[type] = handler; };
  root.querySelector = (selector) => {
    if (selector === "#phone-os") return root;
    if (!root._children) root._children = new Map();
    if (!root._children.has(selector)) root._children.set(selector, makeElement());
    return root._children.get(selector);
  };
  const document = {
    activeElement: null,
    querySelector: (selector) => (selector === "#phone-os" ? root : makeElement()),
    querySelectorAll: () => [],
    createElement: () => makeElement(),
    contains: () => false,
    addEventListener: (type, handler) => { listeners.document[type] = handler; },
  };
  const state = {
    userId: "test",
    threadId: "default",
    agent: {
      name: "Theo", status: "ASLEEP", level: 3, xp: 0, xpToNextLevel: 100,
      walletBalance: 0, cashBalance: 0, traits: [], talents: [], collections: [],
      currentGoal: null, outreachCount: 0, lastActiveAt: null, lastConsolidationAt: null,
      lastConsolidationSignature: "", lastOutreachPromptAt: null,
      systemPromptSentAt: 123, systemPromptSignature: "prompt-v1",
    },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 } },
    messages: [], aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [],
    room: { items: [] },
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null, installedApps: [],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [], astoreProducts: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: {},
  };
  const toasts = [];
  const traces = [];
  const calls = [];
  const provider = { opened: 0 };
  const redditConfig = {
    configured: true, clientId: "client-123", hasSecret: true, username: "alander",
    hasPassword: false, hasRefreshToken: true, userConnected: true, authMode: "refresh_token", lastError: "",
  };
  let emailConfig = options.emailConfig || {
    configured: true, enabled: true, emailAddress: "alander@example.com", username: "alander@example.com",
    displayName: "ALander", imapHost: "imap.example.com", imapPort: 993,
    smtpHost: "smtp.example.com", smtpPort: 587, hasPassword: true,
    lastSyncedAt: "2026-11-29T10:00:00.000Z",
  };
  const providerConfig = { configured: true, label: "OpenAI", provider: "openai", model: "gpt-4o-mini", providers: [] };
  const healthStartedAt = Date.now() - 3_661_000; // 1h 1m 1s ago
  function jsonResponse(data, ok = true) {
    return { ok, status: ok ? 200 : 500, json: async () => data };
  }
  async function fetchMock(url, options = {}) {
    const method = options.method || "GET";
    calls.push({ url, method, body: options.body ? JSON.parse(options.body) : null });
    if (url === "/api/health") {
      return jsonResponse({
        ok: true,
        service: "ALand",
        auth: true,
        startedAt: new Date(healthStartedAt).toISOString(),
        uptimeMs: Date.now() - healthStartedAt,
      });
    }
    if (url === "/api/reddit/config") {
      if (method === "POST") {
        const payload = JSON.parse(options.body || "{}");
        redditConfig.clientId = payload.clientId || redditConfig.clientId;
        return jsonResponse({ ok: true, config: redditConfig });
      }
      if (method === "DELETE") return jsonResponse({ ok: true, config: { configured: false } });
      return jsonResponse({ ok: true, config: redditConfig });
    }
    if (url === "/api/email/config") {
      if (method === "POST") {
        const payload = JSON.parse(options.body || "{}");
        emailConfig = {
          ...emailConfig, ...payload, configured: true,
          hasPassword: Boolean(payload.password) || emailConfig.hasPassword && payload.password !== "",
          hasApiKey: Boolean(payload.apiKey) || Boolean(emailConfig.hasApiKey && !payload.apiKey),
          emailAddress: payload.emailAddress || emailConfig.emailAddress,
          username: payload.username || payload.emailAddress || emailConfig.username,
          provider: payload.provider || emailConfig.provider || "imap",
          imapHost: payload.imapHost ?? emailConfig.imapHost,
          smtpHost: payload.smtpHost ?? emailConfig.smtpHost,
        };
        return jsonResponse({ ok: true, config: emailConfig });
      }
      if (method === "DELETE") {
        emailConfig = { configured: false, enabled: false, emailAddress: "", username: "", displayName: "", imapHost: "", imapPort: 993, smtpHost: "", smtpPort: 587, hasPassword: false, lastSyncedAt: null };
        return jsonResponse({ ok: true });
      }
      return jsonResponse(emailConfig);
    }
    if (url === "/api/email/test") return jsonResponse({ ok: true, imap: true, smtp: true });
    if (url === "/api/provider") return jsonResponse(providerConfig);
    return jsonResponse({ ok: true });
  }

  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object, FormData: FakeFormData,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    matchMedia: () => ({ matches: false }),
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    history: { state: null, pushState(next) { this.state = next; }, back() {} },
    document,
    state,
    fetch: fetchMock,
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character])),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    formatAL: (value) => String(value ?? 0),
    formatCash: (value) => String(value ?? 0),
    saveState() {},
    render() {},
    showToast: (message) => toasts.push(message),
    pushTrace: (entry) => traces.push(entry),
    roomStateOf: () => state.agent.status,
    ALandRoomSchema: RoomSchema,
    ALandAKea: AKea,
    ALandTraits: Traits,
    ALandHost: {},
    showProvider() { provider.opened += 1; },
  };
  context.window = context;
  context.addEventListener = (type, handler) => { listeners.window[type] = handler; };
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return { phone: context.ALandPhone, root, state, listeners, toasts, traces, calls, provider };
}

function click(target) {
  return { target, preventDefault() {} };
}

function targetFor(selector, dataset) {
  const node = {
    dataset: dataset || {},
    closest(candidate) { return candidate === selector ? node : null; },
    matches(candidate) { return candidate === selector; },
  };
  return node;
}

async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function shell(root) {
  return root.querySelector("#phone-app-shell").innerHTML;
}

test("the home grid shows a Settings app with a grey gear tile", () => {
  const { phone, root } = buildPhone();
  phone.open();
  const markup = root.innerHTML;
  assert.match(markup, /data-phone-app="settings"/);
  assert.match(markup, /Open Settings/);
  assert.match(markup, /phone-tone-settings/);
  assert.match(markup, /data-lucide="settings"/);
});

test("Settings opens on the wallpaper tab as iOS grouped lists", () => {
  const { phone, root } = buildPhone();
  phone.open();
  phone.openApp("settings");
  const markup = shell(root);
  assert.match(markup, /phone-settings-viewport/);
  assert.match(markup, /role="tablist"/);
  for (const tab of ["wallpaper", "agent", "keys"]) {
    assert.match(markup, new RegExp(`data-settings-tab="${tab}"`));
  }
  assert.match(markup, /settings-group-title">Home Screen</);
  assert.match(markup, /settings-group-title">Photo Wallpapers</);
  for (const preset of ["sand", "dusk", "meadow", "midnight"]) {
    assert.match(markup, new RegExp(`data-settings-wallpaper="${preset}"`));
  }
  assert.match(markup, /settings-swatch is-selected" type="button" data-settings-wallpaper="sand"/);
  assert.match(markup, /No saved photos yet/);
});

test("choosing a wallpaper preset saves it to the phone", () => {
  const { phone, root, state, listeners, toasts, traces } = buildPhone();
  phone.open();
  phone.openApp("settings");
  listeners.root.click(click(targetFor("[data-settings-wallpaper]", { settingsWallpaper: "dusk" })));
  assert.equal(state.phoneWorkspace.wallpaper.kind, "preset");
  assert.equal(state.phoneWorkspace.wallpaper.preset, "dusk");
  assert.match(shell(root), /settings-swatch is-selected" type="button" data-settings-wallpaper="dusk"/);
  assert.ok(toasts.some((message) => /Dusk/.test(message)), "the change is confirmed with a toast");
  assert.equal(traces.length, 1);
  assert.match(traces[0].title, /Wallpaper set to Dusk/);
});

test("the Agent tab shows the name field and every personality trait", () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("settings");
  listeners.root.click(click(targetFor("[data-settings-tab]", { settingsTab: "agent" })));
  const markup = shell(root);
  assert.match(markup, /data-settings-name/);
  assert.match(markup, /value="Theo"/);
  assert.match(markup, /Personality · 0 of 4/);
  for (const trait of Traits.LIST) {
    assert.match(markup, new RegExp(`data-settings-trait="${trait.id}"`));
  }
  assert.equal((markup.match(/data-settings-trait=/g) || []).length, Traits.LIST.length);
});

test("the Agent tab shows a live uptime counter from the server start time", async () => {
  const { phone, root, listeners, calls } = buildPhone();
  phone.open();
  phone.openApp("settings");
  await settle();
  listeners.root.click(click(targetFor("[data-settings-tab]", { settingsTab: "agent" })));
  const markup = shell(root);
  assert.ok(calls.some((call) => call.url === "/api/health" && call.method === "GET"), "health is loaded for the counter");
  assert.match(markup, /settings-group-title">Uptime</);
  assert.match(markup, /settings-status is-on/);
  assert.match(markup, /data-settings-uptime/);
  assert.match(markup, /1h 1m \d+s/, "the counter formats the server uptime");
  assert.match(markup, /Since /);
  assert.match(markup, /running since the last start/);
});

test("renaming the agent saves the name and invalidates the cached prompt", () => {
  const { phone, root, listeners, state, toasts } = buildPhone();
  phone.open();
  phone.openApp("settings");
  listeners.root.click(click(targetFor("[data-settings-tab]", { settingsTab: "agent" })));
  const form = {
    values: { name: "  Nova  " },
    matches(selector) { return selector === "[data-settings-name-form]"; },
    querySelector(selector) { return selector === "[data-settings-name]" ? { value: "  Nova  " } : null; },
  };
  listeners.root.submit({ preventDefault() {}, target: form });
  assert.equal(state.agent.name, "Nova");
  assert.equal(state.agent.systemPromptSignature, "");
  assert.equal(state.agent.systemPromptSentAt, null);
  assert.match(shell(root), /value="Nova"/);
  assert.ok(toasts.some((message) => /Renamed to Nova/.test(message)));
});

test("personality taps toggle traits and stop at four", () => {
  const { phone, root, listeners, state, toasts } = buildPhone();
  phone.open();
  phone.openApp("settings");
  listeners.root.click(click(targetFor("[data-settings-tab]", { settingsTab: "agent" })));
  for (const id of ["curious", "warm", "playful", "calm"]) {
    listeners.root.click(click(targetFor("[data-settings-trait]", { settingsTrait: id })));
  }
  assert.deepEqual(state.agent.traits, ["curious", "warm", "playful", "calm"]);
  listeners.root.click(click(targetFor("[data-settings-trait]", { settingsTrait: "creative" })));
  assert.equal(state.agent.traits.length, 4);
  assert.ok(!state.agent.traits.includes("creative"));
  assert.ok(toasts.some((message) => /up to 4/.test(message)));
  listeners.root.click(click(targetFor("[data-settings-trait]", { settingsTrait: "warm" })));
  assert.deepEqual(state.agent.traits, ["curious", "playful", "calm"]);
});


test("the Keys tab fills in the saved Reddit, aEmail and provider configs", async () => {
  const { phone, root, listeners, calls } = buildPhone();
  phone.open();
  phone.openApp("settings");
  await settle();
  listeners.root.click(click(targetFor("[data-settings-tab]", { settingsTab: "keys" })));
  const markup = shell(root);
  assert.match(markup, /settings-status is-on/);
  assert.match(markup, /Connected as u\/alander/);
  assert.match(markup, /value="client-123"/);
  assert.match(markup, /alander@example\.com/);
  assert.match(markup, /Connected · OpenAI/);
  assert.match(markup, /Model gpt-4o-mini/);
  assert.match(markup, /data-settings-reddit-form/);
  assert.match(markup, /data-settings-email-form/);
  assert.ok(calls.some((call) => call.url === "/api/reddit/config" && call.method === "GET"));
  assert.ok(calls.some((call) => call.url === "/api/email/config" && call.method === "GET"));
  assert.ok(calls.some((call) => call.url === "/api/provider" && call.method === "GET"));
});

test("the Keys tab aEmail form offers AgentMail and hides IMAP fields for it", async () => {
  const { phone, root, listeners } = buildPhone({
    emailConfig: {
      configured: true, enabled: true, emailAddress: "theo@agentmail.to",
      username: "theo@agentmail.to", displayName: "Theo",
      provider: "agentmail", hasApiKey: true, hasPassword: false,
      imapHost: "", imapPort: 993, smtpHost: "", smtpPort: 587,
      lastSyncedAt: "2026-12-12T10:00:00.000Z",
    },
  });
  phone.open();
  phone.openApp("settings");
  await settle();
  listeners.root.click(click(targetFor("[data-settings-tab]", { settingsTab: "keys" })));
  const markup = shell(root);
  assert.match(markup, /data-settings-email-provider/);
  assert.match(markup, /value="agentmail"[^>]*selected/);
  assert.match(markup, /name="apiKey"/);
  assert.match(markup, /name="agentmailEmail"/);
  assert.match(markup, /data-settings-email-fields-imap hidden/);
  assert.match(markup, /data-settings-email-fields-api/);
  assert.match(markup, /AgentMail is API-only/);
});

test("saving AgentMail posts only the email and API key", async () => {
  const { phone, root, listeners, calls } = buildPhone();
  phone.open();
  phone.openApp("settings");
  await settle();
  listeners.root.click(click(targetFor("[data-settings-tab]", { settingsTab: "keys" })));
  const form = {
    dataset: { settingsEmailProvider: "agentmail" },
    values: {
      provider: "agentmail",
      agentmailEmail: "theo@agentmail.to",
      apiKey: "am_test_key",
      displayName: "",
    },
    matches(selector) { return selector === "[data-settings-email-form]"; },
  };
  listeners.root.submit({ preventDefault() {}, target: form });
  await settle();
  const post = calls.find((call) => call.url === "/api/email/config" && call.method === "POST");
  assert.ok(post, "the mailbox save hits /api/email/config");
  assert.equal(post.body.provider, "agentmail");
  assert.equal(post.body.emailAddress, "theo@agentmail.to");
  assert.equal(post.body.apiKey, "am_test_key");
  assert.equal(post.body.imapHost, undefined);
  assert.equal(post.body.smtpHost, undefined);
  assert.equal(post.body.password, undefined);
});

test("saving Reddit keys posts them and reports the connection", async () => {
  const { phone, root, listeners, calls } = buildPhone();
  phone.open();
  phone.openApp("settings");
  await settle();
  listeners.root.click(click(targetFor("[data-settings-tab]", { settingsTab: "keys" })));
  const form = {
    values: { clientId: "abc-123", clientSecret: "shh", username: "alander", password: "", refreshToken: "" },
    matches(selector) { return selector === "[data-settings-reddit-form]"; },
  };
  listeners.root.submit({ preventDefault() {}, target: form });
  await settle();
  const post = calls.find((call) => call.url === "/api/reddit/config" && call.method === "POST");
  assert.ok(post, "the Reddit config should be posted");
  assert.deepEqual(post.body, {
    clientId: "abc-123", clientSecret: "shh", username: "alander", password: "", refreshToken: "",
  });
  assert.match(shell(root), /Reddit connected\./);
});

test("saving the mailbox posts IMAP/SMTP settings and then tests them", async () => {
  const { phone, root, listeners, calls } = buildPhone();
  phone.open();
  phone.openApp("settings");
  await settle();
  listeners.root.click(click(targetFor("[data-settings-tab]", { settingsTab: "keys" })));
  const form = {
    values: {
      emailAddress: "nova@example.com", username: "nova@example.com", displayName: "Nova",
      imapHost: "imap.example.com", imapPort: "993", smtpHost: "smtp.example.com",
      smtpPort: "587", password: "app-pass",
    },
    matches(selector) { return selector === "[data-settings-email-form]"; },
  };
  listeners.root.submit({ preventDefault() {}, target: form });
  await settle();
  const post = calls.find((call) => call.url === "/api/email/config" && call.method === "POST");
  assert.ok(post, "the mailbox config should be posted");
  assert.equal(post.body.emailAddress, "nova@example.com");
  assert.equal(post.body.imapHost, "imap.example.com");
  assert.equal(post.body.smtpHost, "smtp.example.com");
  assert.equal(post.body.smtpPort, "587");
  assert.equal(post.body.enabled, true);
  assert.ok(calls.some((call) => call.url === "/api/email/test" && call.method === "POST"));
  assert.match(shell(root), /Mailbox reachable · IMAP and SMTP are up/);
});

test("disconnecting Reddit clears the saved keys", async () => {
  const { phone, root, listeners, calls } = buildPhone();
  phone.open();
  phone.openApp("settings");
  await settle();
  listeners.root.click(click(targetFor("[data-settings-tab]", { settingsTab: "keys" })));
  listeners.root.click(click(targetFor("[data-settings-reddit-disconnect]", {})));
  await settle();
  assert.ok(calls.some((call) => call.url === "/api/reddit/config" && call.method === "DELETE"));
  assert.match(shell(root), /Reddit disconnected\./);
});

test("the model row hands back to the main app's provider sheet", () => {
  const { phone, listeners, provider } = buildPhone();
  phone.open();
  phone.openApp("settings");
  listeners.root.click(click(targetFor("[data-settings-tab]", { settingsTab: "keys" })));
  listeners.root.click(click(targetFor("[data-settings-provider]", {})));
  assert.equal(phone.isOpen(), false);
  assert.equal(provider.opened, 1);
});

test("the stylesheet ships the iOS grouped Settings look", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8");
  assert.match(css, /\.phone-tone-settings \{[^}]*linear-gradient/);
  assert.match(css, /\.phone-settings-viewport \{[^}]*background: #f2f2f7/);
  assert.match(css, /\.settings-tabs \{[^}]*border-radius: 9px/);
  assert.match(css, /\.settings-card \{[^}]*background: #fff/);
  assert.match(css, /\.settings-trait\.is-on \.settings-check \{ color: #007aff/);
  assert.match(css, /\.settings-swatch-grid \{[^}]*grid-template-columns/);
  assert.match(css, /\.settings-action\.is-danger \{ color: #ff3b30/);
  assert.match(css, /\.settings-uptime \{[^}]*tabular-nums/);
});


