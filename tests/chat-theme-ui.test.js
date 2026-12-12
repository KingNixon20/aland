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
    remove() {},
    replaceChildren() {},
    setSelectionRange() {},
    selectionStart: null,
    querySelector() { return makeElement(); },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

// Boots the real app.js in a VM (same shape as tests/achievements-ui.test.js),
// keeping every queried node addressable so the Me screen can be inspected.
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
      name: options.agentName || "Theo", status: "AWAKE", level: 3, xp: 40, xpToNextLevel: 100,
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
    preferences: {
      widgetVisible: true,
      ambientSound: false,
      theme: "dark",
      chatTheme: options.chatTheme !== undefined ? options.chatTheme : "apple",
    },
    billing: { totalTokens: 0 },
    achievements: { unlocked: {}, stats: {} },
  };
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    matchMedia: () => ({ matches: false }),
    MutationObserver: class MutationObserver {
      constructor() {}
      observe() {}
      disconnect() {}
    },
    localStorage: {
      getItem: (key) => (key === "aland.state.v1:test" || key === "aland.state.v1" ? JSON.stringify(state) : null),
      setItem(key, value) {
        if (key !== "aland.state.v1:test" && key !== "aland.state.v1") return;
        try { savedBlob = JSON.parse(value); } catch { /* keep the last good blob */ }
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

function fireChange(harness, value) {
  const handlers = harness.listeners.document.change || [];
  assert.ok(handlers.length > 0, "the document change handler must be registered");
  const target = {
    closest: (selector) => (selector === "#chat-theme-select" ? { value } : null),
  };
  for (const handler of handlers) handler({ target });
}

test("the Me tab ships a Chat theme panel with a seven-theme dropdown and live preview", () => {
  const harness = buildApp();
  harness.context.renderMeScreen();
  const html = harness.meBody();
  assert.match(html, /id="me-chat-theme-title"[^>]*>Chat theme</, "the panel has a Chat theme heading");
  assert.match(html, /id="chat-theme-select"/, "the theme dropdown exists");
  for (const value of ["nova", "win95", "wxp", "vista", "w10", "apple", "andy"]) {
    assert.match(html, new RegExp(`<option value="${value}"`), `the ${value} theme is selectable`);
  }
  assert.match(html, /class="chat-theme-preview" data-chat-theme="apple"/, "the preview shows the active theme");
});

test("picking a theme restyles the chat surface, saves, and toasts", () => {
  const harness = buildApp();
  harness.context.renderMeScreen();
  fireChange(harness, "nova");
  assert.equal(harness.body.dataset.chatTheme, "nova", "the chat surface token set is switched");
  assert.equal(harness.saved().preferences.chatTheme, "nova", "the choice persists with the companion state");
  assert.equal(harness.toast(), "Chat theme set to Nova");
  const html = harness.meBody();
  assert.match(html, /<option value="nova" selected>/, "the dropdown reflects the new choice");
  assert.match(html, /class="chat-theme-preview" data-chat-theme="nova"/, "the preview repaints with the new theme");
});

test("an unknown saved chatTheme falls back to Apple", () => {
  const harness = buildApp({ chatTheme: "banana" });
  harness.context.renderMeScreen();
  assert.equal(harness.body.dataset.chatTheme, "apple", "the applied theme is normalized at boot");
  const html = harness.meBody();
  assert.match(html, /<option value="apple" selected>/);
  assert.doesNotMatch(html, /value="banana"/);
});

test("styles.css ships all seven chat theme materials and the preview skin", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8");
  for (const theme of ["apple", "nova", "win95", "wxp", "vista", "w10", "andy"]) {
    assert.match(css, new RegExp(`\\[data-chat-theme="${theme}"\\] \\{`), `the ${theme} material block exists`);
  }
  assert.match(css, /\.chat-screen \{[^}]*background: var\(--chat-bg\)/, "the chat screen paints from theme tokens");
  assert.match(css, /\.message-bar \{[^}]*background: var\(--chat-bar-bg\)/, "the home message bar paints from theme tokens");
  assert.match(css, /\.chat-theme-preview \{/, "the Me-tab preview skin exists");
  assert.match(css, /--chat-bubble-user-bg/, "bubbles are token-driven so themes can recolor them");
});
