const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const RoomSchema = require("../room-schema.js");
const AKea = require("../akea.js");
const Traits = require("../traits.js");
const MCP = require("../mcp.js");

function makeElement() {
  const classes = new Set();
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
    setAttribute() {},
    getAttribute() { return null; },
    removeAttribute() {},
    toggleAttribute() {},
    addEventListener() {},
    appendChild() {},
    focus() {},
    blur() {},
    contains() { return false; },
    closest() { return null; },
    matches() { return false; },
    querySelector() { return makeElement(); },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

class FakeFormData {
  constructor(values) {
    this.map = new Map(Object.entries(values || {}).map(([key, value]) => [key, String(value)]));
  }
  get(name) { return this.map.has(name) ? this.map.get(name) : null; }
  getAll(name) { return this.map.has(name) ? [this.map.get(name)] : []; }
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
    customTools: options.customTools || [],
    billing: { totalTokens: 0 },
    achievements: { unlocked: {}, stats: {} },
  };
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    matchMedia: () => ({ matches: false }),
    MutationObserver: class MutationObserver { observe() {} disconnect() {} },
    FormData: FakeFormData,
    localStorage: {
      getItem: (key) => (key === "aland.state.v1:test" || key === "aland.state.v1" ? JSON.stringify(state) : null),
      setItem(key, value) {
        if (key !== "aland.state.v1:test" && key !== "aland.state.v1") return;
        try { savedBlob = JSON.parse(value); } catch { /* keep last good */ }
      },
      removeItem() {},
    },
    navigator: { language: "en-US", mediaDevices: null },
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    history: { state: null, pushState(next) { this.state = next; }, back() {} },
    document,
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character])),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    formatAL: (value) => String(value ?? 0),
    formatCash: (value) => String(value ?? 0),
    roomStateOf: () => state.agent.status,
    ALandRoomSchema: RoomSchema,
    ALandAKea: AKea,
    ALandTraits: Traits,
    ALandMCP: MCP,
  };
  context.window = context;
  context.addEventListener = on(listeners.window);
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), context, { filename: "app.js" });
  vm.runInContext('state = loadState("test"); render();', context);
  return {
    context,
    body,
    state,
    nodes,
    listeners,
    toast: () => nodes.get("#toast").textContent,
    meBody: () => nodes.get("#me-body").innerHTML,
    saved: () => savedBlob,
  };
}

function click(harness, target) {
  const handlers = harness.listeners.document.click || [];
  assert.ok(handlers.length > 0, "document click handler must be registered");
  for (const handler of handlers) handler({ target });
}

function button(attrs) {
  const node = makeElement("button");
  Object.assign(node.dataset, attrs.dataset || {});
  node.closest = (selector) => (selector === "button" ? node : null);
  node.hasAttribute = (name) => {
    if (name === "data-close") return false;
    return name.replace(/^data-/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase()) in node.dataset;
  };
  node.matches = (selector) => {
    if (selector.startsWith("[data-") && selector.endsWith("]")) {
      const key = selector.replace(/^\[data-/, "").replace(/\]$/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      return key in node.dataset;
    }
    return false;
  };
  return node;
}

test("Settings lists custom MCP tools with toggle, edit and delete controls", () => {
  const harness = buildApp({
    customTools: [{
      id: "custom-weather",
      name: "weather_lookup",
      description: "Look up the weather",
      endpoint: "https://example.com/w",
      enabled: true,
      parameters: { type: "object", properties: { city: { type: "string" } } },
    }],
  });
  harness.context.renderMeScreen();
  const html = harness.meBody();
  assert.match(html, /id="me-tools-title"[^>]*>Custom MCP tools</);
  assert.match(html, /weather_lookup/);
  assert.match(html, /Look up the weather/);
  assert.match(html, /data-custom-tool-toggle="custom-weather"/);
  assert.match(html, /data-custom-tool-edit="custom-weather"/);
  assert.match(html, /data-custom-tool-delete="custom-weather"/);
  assert.match(html, /id="custom-tool-form"/);
});

test("adding a custom tool from Settings registers it and re-renders the list", () => {
  const harness = buildApp();
  harness.context.renderMeScreen();
  const form = { id: "custom-tool-form", dataset: { editingId: "" } };
  const values = new FakeFormData({
    name: "Weather_Lookup",
    description: "Look up the weather",
    parameters: JSON.stringify({ type: "object", properties: { city: { type: "string" } } }),
    endpoint: "https://example.com/w",
    allowWhenResting: "on",
  });
  assert.equal(typeof harness.context.saveCustomToolForm, "function");
  harness.context.saveCustomToolForm(form, values);
  const saved = harness.saved();
  assert.ok(saved.customTools.length >= 1, "tool persists with companion state");
  assert.equal(saved.customTools[0].name, "weather_lookup");
  assert.equal(saved.customTools[0].enabled, true);
  assert.equal(saved.customTools[0].allowWhenResting, true);
  assert.match(harness.meBody(), /weather_lookup/);
  assert.match(harness.toast(), /added/);
  assert.ok(MCP.listCustomTools().some((tool) => tool.name === "weather_lookup"));
});

test("toggling and deleting a custom tool updates state and the MCP registry", () => {
  const harness = buildApp({
    customTools: [{
      id: "custom-weather",
      name: "weather_lookup",
      description: "Look up the weather",
      enabled: true,
      parameters: { type: "object", properties: {} },
    }],
  });
  harness.context.renderMeScreen();
  click(harness, button({ dataset: { customToolToggle: "custom-weather" } }));
  assert.equal(harness.saved().customTools[0].enabled, false);
  assert.ok(!MCP.listCustomTools().some((tool) => tool.name === "weather_lookup" && tool.enabled));
  assert.match(harness.toast(), /disabled/);

  harness.context.window.confirm = () => true;
  click(harness, button({ dataset: { customToolDelete: "custom-weather" } }));
  assert.equal(harness.saved().customTools.length, 0);
  assert.ok(!MCP.listCustomTools().some((tool) => tool.name === "weather_lookup"));
  assert.match(harness.toast(), /deleted/);
});

test("editing a custom tool replaces it in place", () => {
  const harness = buildApp({
    customTools: [{
      id: "custom-weather",
      name: "weather_lookup",
      description: "Old blurb",
      enabled: true,
      parameters: { type: "object", properties: {} },
    }],
  });
  harness.context.renderMeScreen();
  click(harness, button({ dataset: { customToolEdit: "custom-weather" } }));
  assert.match(harness.meBody(), /data-editing-id="custom-weather"/);
  const form = { id: "custom-tool-form", dataset: { editingId: "custom-weather" } };
  harness.context.saveCustomToolForm(form, new FakeFormData({
    name: "weather_lookup",
    description: "Fresh blurb",
    parameters: "{}",
    endpoint: "",
  }));
  const saved = harness.saved();
  assert.equal(saved.customTools.length, 1);
  assert.equal(saved.customTools[0].id, "custom-weather");
  assert.equal(saved.customTools[0].description, "Fresh blurb");
  assert.match(harness.toast(), /updated/);
});
