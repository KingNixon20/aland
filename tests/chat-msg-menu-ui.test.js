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
    href: "",
    download: "",
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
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
    removeChild() {},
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
    getBoundingClientRect() { return { left: 0, top: 200, width: 280, height: 60 }; },
    click() { node.clicked = (node.clicked || 0) + 1; },
  };
  return node;
}

// Builds the minimal DOM chat.js queries on boot, with hooks for the
// long-press message menu (clipboard, sheets, pointer events).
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
  const sheets = [];
  const copied = [];

  const document = {
    activeElement: null,
    documentElement: { dataset: {}, style: {}, clientWidth: 390, clientHeight: 780 },
    querySelector(selector) {
      if (selector && selector.startsWith("#")) return byId(selector.slice(1));
      // Anything else (e.g. "[data-overlay]") is treated as absent so keydown
      // handlers keep running in tests.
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
      name: options.agentName || "Theo",
      status: options.status || "AWAKE",
      level: 1, xp: 0, xpToNextLevel: 100,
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
      clipboard: { writeText: (text) => { copied.push(text); return Promise.resolve(); } },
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
    showSheet: (eyebrow, title, subtitle, content) => sheets.push({ eyebrow, title, subtitle, content }),
    closeSheet() {},
    showCall() {},
    stopDictation() {},
    roomStateOf: () => state.agent.status,
    providerConnected: () => Boolean(options.providerConnected),
    normalizeChatAttachment: (raw) => raw || null,
    state,
  };
  context.window = context;
  context.addEventListener = (type, handler) => { documentListeners[`window:${type}`] = handler; };
  context.removeEventListener = () => {};
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "chat.js"), "utf8"), context, { filename: "chat.js" });

  return {
    context, state, byId, created, appended, toasts, sheets, copied, documentListeners,
  };
}

function message(overrides) {
  return {
    id: overrides.id || `msg-${Math.random().toString(36).slice(2, 8)}`,
    role: "user",
    text: "",
    createdAt: new Date().toISOString(),
    status: "SENT",
    ...overrides,
  };
}

// A fake event target that answers closest() the way the real menu markup does.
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

function bubbleFor(id) {
  const bubble = makeElement("article");
  bubble.dataset.messageId = id;
  return bubble;
}

function openMenuViaLongPress(harness, id) {
  const bubble = bubbleFor(id);
  harness.byId("chat-stream").dispatch("pointerdown", {
    target: targetNode({ ".chat-msg[data-message-id]": bubble }),
    pointerType: "touch",
    clientX: 120,
    clientY: 300,
  });
  return bubble;
}

function openMenuViaContextMenu(harness, id) {
  const bubble = bubbleFor(id);
  harness.byId("chat-stream").dispatch("contextmenu", {
    target: targetNode({ ".chat-msg[data-message-id]": bubble }),
    clientX: 120,
    clientY: 300,
  });
  return bubble;
}

function menuNode(harness) {
  return harness.appended.find((node) => node.className === "chat-msg-menu") || null;
}

function clickMenuAction(harness, action) {
  harness.documentListeners.click({
    target: targetNode({ "[data-msg-menu]": { dataset: { msgMenu: action } } }),
  });
}

const seed = [
  message({ id: "u1", role: "user", text: "Hello there", createdAt: "2026-01-05T10:00:00.000Z" }),
  message({ id: "a1", role: "agent", text: "Hi! How can I help?", createdAt: "2026-01-05T10:00:05.000Z" }),
  message({ id: "s1", role: "system", text: "Theo woke up.", createdAt: "2026-01-05T10:01:00.000Z" }),
];

test("rendered user and agent bubbles carry data-message-id, system rows do not", () => {
  const harness = buildChat({ messages: seed });
  harness.context.ALandChat.open();
  const html = harness.byId("chat-stream").innerHTML;
  assert.match(html, /data-message-id="u1"/);
  assert.match(html, /data-message-id="a1"/);
  assert.doesNotMatch(html, /data-message-id="s1"/);
});

test("press-and-hold on a bubble opens the iOS-style Copy / Edit / Delete menu", () => {
  const harness = buildChat({ messages: seed });
  harness.context.ALandChat.open();
  const bubble = openMenuViaLongPress(harness, "u1");
  const menu = menuNode(harness);
  assert.ok(menu, "the menu was appended to the body");
  assert.match(menu.innerHTML, /data-msg-menu="copy"/);
  assert.match(menu.innerHTML, /data-msg-menu="edit"/);
  assert.match(menu.innerHTML, /data-msg-menu="delete"/);
  assert.match(menu.innerHTML, /chat-msg-menu-item-danger/, "Delete is styled as destructive");
  assert.equal(menu.getAttribute("role"), "menu");
  assert.equal(bubble.classList.contains("is-menu-target"), true, "the pressed bubble is highlighted");
  assert.ok(harness.appended.some((node) => node.className === "chat-msg-menu-backdrop"), "a tap-away backdrop is shown");
});

test("right-click on a bubble opens the same menu", () => {
  const harness = buildChat({ messages: seed });
  harness.context.ALandChat.open();
  openMenuViaContextMenu(harness, "a1");
  const menu = menuNode(harness);
  assert.ok(menu, "the menu was appended to the body");
  assert.match(menu.innerHTML, /data-msg-menu="copy"/);
});

test("holding outside a message bubble opens nothing", () => {
  const harness = buildChat({ messages: seed });
  harness.context.ALandChat.open();
  harness.byId("chat-stream").dispatch("pointerdown", {
    target: targetNode({}),
    pointerType: "touch",
    clientX: 10,
    clientY: 10,
  });
  assert.equal(menuNode(harness), null);
});

test("Copy puts the message text on the clipboard and toasts", async () => {
  const harness = buildChat({ messages: seed });
  harness.context.ALandChat.open();
  const bubble = openMenuViaContextMenu(harness, "u1");
  clickMenuAction(harness, "copy");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(harness.copied, ["Hello there"]);
  assert.ok(harness.toasts.includes("Copied"));
  assert.equal(bubble.classList.contains("is-menu-target"), false, "the menu closes after the action");
});

test("Edit opens a sheet and saving rewrites the message in place", () => {
  const harness = buildChat({ messages: seed });
  harness.context.ALandChat.open();
  openMenuViaContextMenu(harness, "a1");
  clickMenuAction(harness, "edit");
  assert.equal(harness.sheets.length, 1);
  assert.equal(harness.sheets[0].eyebrow, "EDIT MESSAGE");
  assert.match(harness.sheets[0].content, /Hi! How can I help\?/, "the sheet is prefilled with the message text");

  harness.byId("msg-edit-input").value = "Hi! How can I help today?";
  harness.documentListeners.click({
    target: targetNode({ "[data-msg-edit-save]": { dataset: { msgEditSave: "a1" } } }),
  });
  const edited = harness.state.messages.find((entry) => entry.id === "a1");
  assert.equal(edited.text, "Hi! How can I help today?");
  assert.ok(harness.toasts.includes("Message updated"));
});

test("saving an empty edit is rejected when the message has no attachment", () => {
  const harness = buildChat({ messages: seed });
  harness.context.ALandChat.open();
  openMenuViaContextMenu(harness, "u1");
  clickMenuAction(harness, "edit");
  harness.byId("msg-edit-input").value = "   ";
  harness.documentListeners.click({
    target: targetNode({ "[data-msg-edit-save]": { dataset: { msgEditSave: "u1" } } }),
  });
  const kept = harness.state.messages.find((entry) => entry.id === "u1");
  assert.equal(kept.text, "Hello there", "the original text survives");
  assert.ok(harness.toasts.includes("A message needs some text."));
});

test("Delete asks first and removes the message on confirm", () => {
  const harness = buildChat({ messages: seed });
  harness.context.ALandChat.open();
  openMenuViaContextMenu(harness, "a1");
  clickMenuAction(harness, "delete");
  assert.equal(harness.sheets.length, 1);
  assert.equal(harness.sheets[0].eyebrow, "DELETE MESSAGE");
  assert.equal(harness.state.messages.length, 3, "nothing is removed before confirming");

  harness.documentListeners.click({
    target: targetNode({ "[data-msg-delete]": { dataset: { msgDelete: "a1" } } }),
  });
  assert.deepEqual(harness.state.messages.map((entry) => entry.id), ["u1", "s1"]);
  assert.ok(harness.toasts.includes("Message deleted"));
});

test("Escape dismisses the open menu", () => {
  const harness = buildChat({ messages: seed });
  harness.context.ALandChat.open();
  const bubble = openMenuViaContextMenu(harness, "u1");
  assert.equal(bubble.classList.contains("is-menu-target"), true);
  harness.documentListeners.keydown({ key: "Escape" });
  assert.equal(bubble.classList.contains("is-menu-target"), false);
});

test("styles.css ships the iOS-style menu capsule", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8");
  assert.match(css, /\.chat-msg-menu \{/, "the capsule rule exists");
  assert.match(css, /\.chat-msg-menu-item-danger/, "destructive item styling exists");
  assert.match(css, /\.chat-msg-menu-caret/, "the caret pointing at the bubble exists");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^\n]*chat-msg-menu/, "reduced motion covers the menu");
});
