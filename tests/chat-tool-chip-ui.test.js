const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function makeElement(tag = "div") {
  const children = new Map();
  const classes = new Set();
  const attributes = new Map();
  const listeners = {};
  const node = {
    tagName: tag,
    innerHTML: "",
    textContent: "",
    value: "",
    className: "",
    hidden: false,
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
    getAttribute(name) { return attributes.has(name) ? attributes.get(name) : null; },
    removeAttribute(name) { attributes.delete(name); },
    toggleAttribute(name, force) {
      if (force === undefined) {
        if (attributes.has(name)) attributes.delete(name);
        else attributes.set(name, "");
      } else if (force) attributes.set(name, "");
      else attributes.delete(name);
    },
    addEventListener(type, handler) { listeners[type] = handler; },
    listeners,
    removeEventListener() {},
    dispatch(type, event = {}) {
      const handler = listeners[type];
      if (handler) handler({ preventDefault() {}, ...event });
    },
    appendChild() {},
    focus() {},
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
    getBoundingClientRect() { return { left: 0, top: 200, width: 280, height: 60 }; },
    click() {},
  };
  return node;
}

function buildChat(options = {}) {
  const elements = new Map();
  const byId = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  const documentListeners = {};
  const created = [];
  const appended = [];
  const toasts = [];
  const document = {
    activeElement: null,
    documentElement: { dataset: {}, style: {}, clientWidth: 390, clientHeight: 780 },
    querySelector(selector) {
      if (selector && selector.startsWith("#")) return byId(selector.slice(1));
      return null;
    },
    querySelectorAll() { return []; },
    createElement(tag) {
      const node = makeElement(tag);
      created.push(node);
      return node;
    },
    body: {
      appendChild(node) { appended.push(node); },
      removeChild(node) {
        const index = appended.indexOf(node);
        if (index >= 0) appended.splice(index, 1);
      },
    },
    addEventListener(type, handler) { documentListeners[type] = handler; },
    contains: () => false,
  };

  const state = {
    userId: "test",
    threadId: "default",
    agent: {
      name: "Theo", status: "AWAKE", level: 1, xp: 0, xpToNextLevel: 100,
      walletBalance: 0, cashBalance: 0, traits: [], talents: [], collections: [],
      currentGoal: null, outreachCount: 0, lastActiveAt: null, lastConsolidationAt: null,
      lastConsolidationSignature: "", lastOutreachPromptAt: null,
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 } },
    messages: options.messages ? [...options.messages] : [],
    aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [],
    room: { items: [] },
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null, installedApps: [], akeaPurchases: [],
      akeaOwned: [], akeaPlacements: [], astoreProducts: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: {},
  };

  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    requestAnimationFrame: (fn) => { fn(); return 0; },
    matchMedia: () => ({ matches: false }),
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    localStorage: {
      getItem: (key) => (key === "aland.state.v1:test" || key === "aland.state.v1" ? JSON.stringify(state) : null),
      setItem() {},
      removeItem() {},
    },
    navigator: {
      language: "en-US",
      mediaDevices: null,
      clipboard: { writeText: () => Promise.resolve() },
    },
    document,
    Blob: class Blob {
      constructor(parts, init) { this.parts = parts; this.type = init?.type || ""; }
    },
    URL: {
      createObjectURL() { return "blob:test"; },
      revokeObjectURL() {},
    },
    innerWidth: 390,
    innerHeight: 780,
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character])),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    saveState() {},
    render() {},
    showToast: (message) => toasts.push(message),
    showSheet() {},
    closeSheet() {},
    showCall() {},
    stopDictation() {},
    roomStateOf: () => state.agent.status,
    providerConnected: () => false,
    normalizeChatAttachment: (raw) => {
      if (!raw || raw.type !== "tool") return raw || null;
      return {
        type: "tool",
        label: raw.label,
        ...(Array.isArray(raw.tools) ? { tools: raw.tools.map((tool) => ({ name: tool.name, args: tool.args || {} })) } : {}),
      };
    },
    state,
  };
  context.window = context;
  context.addEventListener = () => {};
  context.removeEventListener = () => {};
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "chat.js"), "utf8"), context, { filename: "chat.js" });
  return { context, state, byId, documentListeners, toasts };
}

function toolChipMessage(overrides = {}) {
  return {
    id: overrides.id || "tool-1",
    role: "agent",
    text: "",
    createdAt: "2026-01-06T12:00:00.000Z",
    status: "SENT",
    attachment: {
      type: "tool",
      label: "web search",
      tools: [{ name: "web_search", args: { query: "GRÖNSKA" } }],
      ...(overrides.attachment || {}),
    },
  };
}

function targetNode(map) {
  return {
    closest(selector) {
      for (const [needle, node] of Object.entries(map)) {
        if (selector === needle) return node;
      }
      return null;
    },
  };
}

test("a tool chip renders collapsed with the tool name and arguments ready to expand", () => {
  const harness = buildChat({ messages: [toolChipMessage()] });
  harness.context.ALandChat.open();
  const html = harness.byId("chat-stream").innerHTML;
  assert.match(html, /class="chat-tool-chip"/);
  assert.match(html, /data-chat-tool-toggle/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /web search/);
  assert.match(html, /web_search/);
  assert.match(html, /GRÖNSKA/);
  assert.match(html, /class="chat-tool-details" hidden/);
});

test("clicking a tool chip expands it and clicking again collapses it", () => {
  const harness = buildChat({ messages: [toolChipMessage()] });
  harness.context.ALandChat.open();

  const button = makeElement("button");
  const details = makeElement("div");
  const root = makeElement("div");
  button.getAttribute = (name) => (name === "aria-expanded" ? (button.expanded ? "true" : "false") : null);
  button.setAttribute = (name, value) => {
    if (name === "aria-expanded") button.expanded = value === "true";
  };
  button.expanded = false;
  button.closest = (selector) => (selector === "[data-chat-tool-chip]" ? root : null);
  root.querySelector = (selector) => (selector === ".chat-tool-details" ? details : null);
  root.classList.toggle = (name, force) => {
    if (name === "is-expanded") root.expanded = Boolean(force);
  };
  const toggleTarget = targetNode({ "[data-chat-tool-toggle]": button, "[data-chat-tool-chip]": root });

  harness.documentListeners.click({ target: toggleTarget });
  assert.equal(button.expanded, true, "chip should expand on first click");
  assert.equal(root.expanded, true);
  assert.equal(details.getAttribute("hidden"), null, "details should be visible when expanded");

  harness.documentListeners.click({ target: toggleTarget });
  assert.equal(button.expanded, false, "chip should collapse on second click");
  assert.equal(root.expanded, false);
  assert.equal(details.getAttribute("hidden"), "");
});

test("legacy tool chips without saved tools still expand to a readable empty state", () => {
  const harness = buildChat({
    messages: [toolChipMessage({
      attachment: { type: "tool", label: "3 tools", tools: undefined },
    })],
  });
  harness.context.ALandChat.open();
  const html = harness.byId("chat-stream").innerHTML;
  assert.match(html, /3 tools/);
  assert.match(html, /No argument details saved/);
});
