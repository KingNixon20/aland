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
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    offsetWidth: 320,
    offsetHeight: 640,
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
  const toasts = [];
  const openedAt = [];
  const document = {
    activeElement: null,
    documentElement: { dataset: {}, style: {} },
    querySelector(selector) {
      if (selector && selector.startsWith("#")) return byId(selector.slice(1));
      return makeElement();
    },
    querySelectorAll() { return []; },
    createElement(tag) { return makeElement(tag); },
    body: { appendChild() {}, removeChild() {} },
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
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object, RegExp,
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
    navigator: { language: "en-US", mediaDevices: null },
    document,
    Blob: class Blob {
      constructor(parts, init) { this.parts = parts; this.type = init?.type || ""; }
    },
    URL: { createObjectURL() { return "blob:test"; }, revokeObjectURL() {} },
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character])),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    saveState() {},
    render() {},
    showToast: (message) => toasts.push(message),
    roomStateOf: () => state.agent.status,
    providerConnected: () => false,
    showSheet() {},
    closeSheet() {},
    showCall() {},
    stopDictation() {},
    normalizeChatAttachment: (raw) => {
      if (!raw || typeof raw !== "object") return null;
      if (raw.type !== "file") return raw;
      const paths = (Array.isArray(raw.paths) ? raw.paths : (raw.path ? [raw.path] : []))
        .map((entry) => String(entry || "").trim())
        .filter(Boolean);
      return { type: "file", paths, label: paths.length === 1 ? paths[0] : `${paths.length} files` };
    },
    openCodeAt: (path) => { openedAt.push(path); },
    setView: () => {},
    state,
  };
  context.window = context;
  context.addEventListener = () => {};
  context.removeEventListener = () => {};
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "chat.js"), "utf8"), context, { filename: "chat.js" });

  return { context, state, byId, toasts, openedAt, documentListeners };
}

function message(overrides) {
  return {
    id: overrides.id || `msg-${Math.random().toString(36).slice(2, 8)}`,
    role: "user",
    text: "",
    createdAt: "2026-01-05T10:00:00.000Z",
    status: "SENT",
    ...overrides,
  };
}

function streamHTML(harness) {
  harness.context.ALandChat.open();
  return harness.byId("chat-stream").innerHTML;
}

function fileChipTarget(path) {
  return {
    closest(selector) {
      return selector === "[data-chat-file-path]"
        ? { getAttribute: (name) => (name === "data-chat-file-path" ? path : null), dataset: { chatFilePath: path } }
        : null;
    },
  };
}

test("a file attachment renders one tappable chip per path", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({
        id: "f1",
        role: "agent",
        text: "Done — open it below.",
        attachment: { type: "file", paths: ["src/app.py", "README.md"], label: "2 files" },
      }),
    ],
  }));
  assert.match(html, /data-chat-file-path="src\/app\.py"/);
  assert.match(html, /data-chat-file-path="README\.md"/);
  assert.match(html, /chat-chip-file/);
});

test("a download attachment renders a zip download chip in chat", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({
        id: "d1",
        role: "agent",
        text: "Here's project.zip — tap to download.",
        attachment: {
          type: "download",
          url: "/api/media/zips/project.zip",
          name: "project.zip",
          label: "project.zip",
          size: 2048,
        },
      }),
    ],
  }));
  assert.match(html, /chat-chip-download/);
  assert.match(html, /href="\/api\/media\/zips\/project\.zip"/);
  assert.match(html, /download="project\.zip"/);
  assert.match(html, /project\.zip/);
});

test("a file-only agent message shows the chips without a full bubble", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({
        id: "f2",
        role: "agent",
        text: "",
        attachment: { type: "file", paths: ["scratch.py"], label: "scratch.py" },
      }),
    ],
  }));
  assert.match(html, /chat-tool-chip-msg/);
  assert.match(html, /data-chat-file-path="scratch\.py"/);
});

test("clicking a file chip opens the Code tab on that path and leaves the chat", () => {
  const harness = buildChat({
    messages: [
      message({
        id: "f3",
        role: "agent",
        text: "Made this.",
        attachment: { type: "file", paths: ["src/lib/notes.txt"], label: "src/lib/notes.txt" },
      }),
    ],
  });
  harness.context.ALandChat.open();
  harness.documentListeners.click({ target: fileChipTarget("src/lib/notes.txt") });
  assert.deepEqual(harness.openedAt, ["src/lib/notes.txt"]);
  assert.equal(harness.context.ALandChat.isOpen(), false);
});

test("backticked workspace paths in message text become file links", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u1", role: "agent", text: "Saved the routine to `habits/morning.py` for you." }),
    ],
  }));
  assert.match(html, /<button type="button" class="chat-file-link" data-chat-file-path="habits\/morning\.py"/);
  assert.match(html, /habits\/morning\.py/);
});

test("bare code paths in message text become file links", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u2", role: "agent", text: "See src/app.py and README.md for the details." }),
    ],
  }));
  assert.match(html, /data-chat-file-path="src\/app\.py"/);
  assert.match(html, /data-chat-file-path="README\.md"/);
});

test("non-path tokens are left as plain text", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u3", role: "agent", text: "Visit example.com later, e.g. tomorrow." }),
    ],
  }));
  assert.equal(html.includes("chat-file-link"), false);
  assert.match(html, /example\.com/);
});

test("URLs still win: a linked URL is not re-wrapped as a file chip", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u4", role: "agent", text: "Grab https://example.com/app.js when ready." }),
    ],
  }));
  assert.match(html, /<a href="https:\/\/example\.com\/app\.js" target="_blank"/);
  assert.equal(html.includes('data-chat-file-path="app.js"'), false);
});

test("clicking an in-text file link opens the Code tab on that path", () => {
  const harness = buildChat({
    messages: [
      message({ id: "u5", role: "agent", text: "Open `src/notes.md` to review." }),
    ],
  });
  harness.context.ALandChat.open();
  harness.documentListeners.click({ target: fileChipTarget("src/notes.md") });
  assert.deepEqual(harness.openedAt, ["src/notes.md"]);
});

test("the transcript export lists attached workspace files", () => {
  const harness = buildChat({
    messages: [
      message({
        id: "f4",
        role: "agent",
        text: "All set.",
        attachment: { type: "file", paths: ["src/app.py", "src/util.py"], label: "2 files" },
      }),
    ],
  });
  harness.context.ALandChat.open();
  const transcript = harness.context.ALandChat.buildTranscript();
  assert.match(transcript, /\[File: src\/app\.py\]/);
  assert.match(transcript, /\[File: src\/util\.py\]/);
});

test("paths that escape the workspace are not linked", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u6", role: "agent", text: "Compare `../secrets.txt` and `/etc/passwd`." }),
    ],
  }));
  assert.equal(html.includes("chat-file-link"), false);
  assert.equal(html.includes("data-chat-file-path"), false);
});