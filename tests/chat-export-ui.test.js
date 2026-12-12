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
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
    click() { node.clicked = (node.clicked || 0) + 1; },
  };
  return node;
}


// Builds a minimal DOM with the chat screen markup chat.js queries on boot.
function buildChat(options = {}) {
  const elements = new Map();
  const byId = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  const screen = byId("chat-screen");
  const documentListeners = {};
  const created = [];
  const appended = [];
  const attached = [];
  const revoked = [];
  const toasts = [];
  let objectUrlCount = 0;

  const document = {
    activeElement: null,
    documentElement: { dataset: {}, style: {} },
    querySelector(selector) {
      if (selector && selector.startsWith("#")) return byId(selector.slice(1));
      return makeElement();
    },
    querySelectorAll() { return [] },
    createElement(tag) {
      const node = makeElement(tag);
      created.push(node);
      return node;
    },
    body: {
      appendChild(node) { appended.push(node); attached.push(node); },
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
    matchMedia: () => ({ matches: false }),
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    localStorage: {
      getItem: (key) => (key === "aland.state.v1:test" || key === "aland.state.v1" ? JSON.stringify(state) : null),
      setItem() {},
      removeItem() {},
    },
    navigator: { language: "en-US", mediaDevices: null },
    document,
    Blob: class Blob {
      constructor(parts, init) { this.parts = parts; this.type = init?.type || ""; }
    },
    URL: {
      createObjectURL() { objectUrlCount += 1; return `blob:test-${objectUrlCount}`; },
      revokeObjectURL(url) { revoked.push(url); },
    },
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character])),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    saveState() {},
    render() {},
    showToast: (message) => toasts.push(message),
    roomStateOf: () => state.agent.status,
    providerConnected: () => Boolean(options.providerConnected),
    showSheet() {},
    closeSheet() {},
    showCall() {},
    stopDictation() {},
    normalizeChatAttachment: (raw) => raw || null,
    state,
  };
  context.window = context;
  context.addEventListener = (type, handler) => { documentListeners[`window:${type}`] = handler; };
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "chat.js"), "utf8"), context, { filename: "chat.js" });

  return {
    context, state, byId, created, appended, attached, revoked, toasts,
    get objectUrlCount() { return objectUrlCount; },
    documentListeners,
    screen,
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

test("index.html puts a download button in the chat header next to the archive icon", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const header = html.match(/<span class="chat-header-actions">[\s\S]*?<\/span>/);
  assert.ok(header, "chat header actions block exists");
  const block = header[0];
  assert.match(block, /id="chat-menu"[\s\S]*?data-lucide="archive"/, "archive icon is present");
  assert.match(block, /id="chat-export"[\s\S]*?data-lucide="download"/, "download button is present");
  assert.match(block, /chat-menu[\s\S]*chat-export/, "download sits next to the archive icon");
});

test("the chat module binds a click handler on the export button", () => {
  const { byId } = buildChat();
  assert.equal(typeof byId("chat-export").listeners?.click, "function");
});

test("buildTranscript renders a plaintext log of the visible conversation", () => {
  const { context } = buildChat({
    messages: [
      message({ id: "u1", role: "user", text: "Hello there", createdAt: "2026-01-05T10:00:00.000Z" }),
      message({ id: "a1", role: "agent", text: "Hi! How can I help?", createdAt: "2026-01-05T10:00:05.000Z" }),
      message({ id: "s1", role: "system", text: "Theo woke up.", createdAt: "2026-01-05T10:01:00.000Z" }),
      message({ id: "a2", role: "agent", text: "Held back", revealAt: "2999-01-01T00:00:00.000Z" }),
    ],
  });
  const transcript = context.ALandChat.buildTranscript();
  assert.match(transcript, /^Chat with Theo$/m);
  assert.match(transcript, /^Exported /m);
  assert.match(transcript, /\[.*\] Theo:/);
  assert.match(transcript, /Hi! How can I help\?/);
  assert.match(transcript, /\[.*\] You:/);
  assert.match(transcript, /Hello there/);
  assert.match(transcript, /\[.*\] System:/);
  assert.match(transcript, /Theo woke up\./);
  assert.doesNotMatch(transcript, /Held back/, "unrevealed messages are excluded");
});

test("buildTranscript notes attachments and an empty conversation", () => {
  const empty = buildChat({ messages: [] });
  assert.match(empty.context.ALandChat.buildTranscript(), /No messages yet\./);

  const withAttachment = buildChat({
    messages: [
      message({ id: "u1", role: "user", text: "Look", attachment: { type: "image", url: "data:image/png;base64,AAA" } }),
      message({ id: "a1", role: "agent", text: "", attachment: { type: "tool", label: "searching" } }),
    ],
  });
  const transcript = withAttachment.context.ALandChat.buildTranscript();
  assert.match(transcript, /\[Photo attached\]/);
  assert.match(transcript, /\[Tool: searching\]/);
});

test("exportTranscript downloads a .txt blob and toasts", () => {
  const harness = buildChat({ agentName: "Nova", messages: [message({ role: "user", text: "Hi" })] });
  harness.context.ALandChat.exportTranscript();
  assert.equal(harness.objectUrlCount, 1);
  const anchor = harness.created.find((node) => node.tagName === "a");
  assert.ok(anchor, "an anchor element was created");
  assert.match(anchor.download, /^chat-nova-\d{4}-\d{2}-\d{2}\.txt$/);
  // The anchor is appended then removed within the same call, so it must not
  // linger in the body afterwards.
  assert.equal(harness.appended.includes(anchor), false, "anchor was detached after clicking");
  assert.equal(harness.attached.includes(anchor), true, "anchor was attached to the body");
  assert.deepEqual(harness.revoked, ["blob:test-1"], "the object URL was revoked");
  assert.deepEqual(harness.toasts, ["Transcript downloaded"]);
});

test("the export button click triggers the download", () => {
  const harness = buildChat({ messages: [message({ role: "user", text: "Hi" })] });
  harness.byId("chat-export").dispatch("click");
  assert.equal(harness.objectUrlCount, 1);
  assert.deepEqual(harness.toasts, ["Transcript downloaded"]);
});

test("the chat menu offers a download transcript action", () => {
  const harness = buildChat({ messages: [message({ role: "user", text: "Hi" })] });
  const { context, byId, documentListeners } = harness;
  byId("chat-menu").dispatch("click");
  const handler = documentListeners.click;
  assert.equal(typeof handler, "function");
  let closed = 0;
  // chat.js calls the global closeSheet(); the harness exposes it on context,
  // so replacing it here records the call.
  context.closeSheet = () => { closed += 1; };
  handler({
    target: {
      closest: (selector) => (selector === "[data-chat-menu-action]" ? { dataset: { chatMenuAction: "export" } } : null),
    },
  });
  assert.equal(closed, 1, "the sheet closes before downloading");
  assert.equal(harness.objectUrlCount, 1);
  assert.deepEqual(harness.toasts, ["Transcript downloaded"]);
});
