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
    clientHeight: 0,
    offsetWidth: 320,
    offsetHeight: 640,
    offsetLeft: 0,
    offsetTop: 0,
    offsetParent: null,
    href: "",
    download: "",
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
    addEventListener() {},
    removeEventListener() {},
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
    click() {},
  };
}


function buildApp(options = {}) {
  const overlayRoot = makeElement();
  const toastEl = makeElement();
  const listeners = { root: {}, window: {}, document: {} };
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
      if (selector === "#overlay-root") return overlayRoot;
      if (selector === "#toast") return toastEl;
      const node = makeElement();
      node.closest = () => node;
      return node;
    },
    querySelectorAll() { return []; },
    createElement(tag) {
      const node = makeElement();
      node.tagName = tag;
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
    addEventListener(type, handler) { listeners.document[type] = handler; },
    contains: () => false,
  };
  const state = {
    userId: "test",
    threadId: "default",
    agent: {
      name: "Theo", status: "AWAKE", level: 1, xp: 0, xpToNextLevel: 100,
      walletBalance: 10, cashBalance: 0, traits: [], talents: [], collections: [],
      currentGoal: null, outreachCount: 0, lastActiveAt: null, lastConsolidationAt: null,
      lastConsolidationSignature: "", lastOutreachPromptAt: null,
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 } },
    messages: [], aLog: [], traceLog: options.traceLog || [], memories: [], inbox: [], visitMessages: [],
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
    MutationObserver: class MutationObserver { constructor() {} observe() {} disconnect() {} },
    localStorage: {
      getItem: (key) => (key === "aland.state.v1:test" || key === "aland.state.v1" ? JSON.stringify(state) : null),
      setItem() {},
      removeItem() {},
    },
    navigator: { language: "en-US", mediaDevices: null },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    history: { state: null, pushState(next) { this.state = next; }, back() {} },
    document,
    Blob: class Blob { constructor(parts, init) { this.parts = parts; this.type = init?.type || ""; } },
    URL: {
      createObjectURL() { objectUrlCount += 1; return `blob:test-${objectUrlCount}`; },
      revokeObjectURL(url) { revoked.push(url); },
    },
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character])),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    formatAL: (value) => String(value ?? 0),
    formatCash: (value) => String(value ?? 0),
    saveState() {},
    render() {},
    showToast: (message) => toasts.push(message),
    roomStateOf: () => state.agent.status,
    ALandRoomSchema: RoomSchema,
    ALandAKea: AKea,
    ALandTraits: Traits,
  };
  context.window = context;
  context.addEventListener = (type, handler) => { listeners.window[type] = handler; };
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), context, { filename: "app.js" });
  vm.runInContext('state = loadState("test"); render();', context);
  return {
    context, state, overlayRoot, toastEl, listeners, created, appended, attached, revoked, toasts,
    get objectUrlCount() { return objectUrlCount; },
  };
}

function iso(minutesAgo) {
  return new Date(Date.now() - minutesAgo * 60000).toISOString();
}

function trace(overrides) {
  return {
    id: overrides.id || `trace-${Math.random().toString(36).slice(2, 8)}`,
    at: overrides.at || iso(0),
    kind: "system",
    title: "Event",
    ...overrides,
  };
}

test("the log toolbar exposes a last-5-min download button", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  assert.match(html, /data-export-log/, "export control exists in the toolbar markup");
  assert.match(html, /data-export-log[^>]*>\$\{icon\("download"\)\}Last 5 min/, "it renders a download icon and label");
});

test("logTranscript keeps timestamps and every sent prompt inside the window", () => {
  const { context } = buildApp({
    traceLog: [
      trace({ id: "old", at: iso(30), kind: "chat", title: "Old message", meta: { user: "should not appear" } }),
      trace({ id: "in1", at: iso(4), kind: "provider", title: "Sent to OpenAI", detail: "Model gpt-4o-mini", meta: { model: "gpt-4o-mini", system: "You are Theo.", user: "Hello there" } }),
      trace({ id: "in2", at: iso(1), kind: "chat", title: "New message from you", meta: { user: "Recent prompt" } }),
    ],
  });
  const text = context.logTranscript(context.mergedLogEntries(), { windowMs: 5 * 60 * 1000 });
  assert.match(text, /^ALand log export$/m);
  assert.match(text, /Window: last 5 minute\(s\)/);
  assert.match(text, /\(provider\) Sent to OpenAI/);
  assert.match(text, /--- sent system prompt ---/);
  assert.match(text, /You are Theo\./);
  assert.match(text, /--- sent user prompt ---/);
  assert.match(text, /Hello there/);
  assert.match(text, /Recent prompt/);
  assert.doesNotMatch(text, /should not appear/, "entries older than the window are excluded");
  assert.doesNotMatch(text, /Old message/);
  // Every retained entry carries a full locale timestamp.
  assert.match(text, /\[\d{1,2}\/\d{1,2}\/\d{2,4}/);
});

test("logTranscript reports an empty window cleanly", () => {
  const { context } = buildApp({ traceLog: [trace({ at: iso(30), title: "Old" })] });
  const text = context.logTranscript(context.mergedLogEntries(), { windowMs: 5 * 60 * 1000 });
  assert.match(text, /No log entries in this window\./);
});

test("exportRecentLog downloads a .txt with the recent log and toasts", () => {
  const harness = buildApp({
    traceLog: [trace({ at: iso(1), kind: "chat", title: "Ping", meta: { user: "hi" } })],
  });
  harness.context.exportRecentLog();
  assert.equal(harness.objectUrlCount, 1);
  const anchor = harness.created.find((node) => node.tagName === "a");
  assert.ok(anchor, "an anchor element was created");
  assert.match(anchor.download, /^aland-log-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.txt$/);
  assert.equal(harness.attached.includes(anchor), true, "anchor was attached to the body");
  assert.equal(harness.appended.includes(anchor), false, "anchor was detached after clicking");
  assert.deepEqual(harness.revoked, ["blob:test-1"], "the object URL was revoked");
  assert.equal(harness.toastEl.textContent, "Last 5 minutes of log downloaded");
});

test("the blob carries the transcript text", () => {
  let captured = null;
  class CapturingBlob {
    constructor(parts, init) { captured = { parts, type: init?.type }; }
  }
  const harness = buildApp({ traceLog: [trace({ at: iso(1), title: "Ping" })] });
  harness.context.Blob = CapturingBlob;
  harness.context.exportRecentLog();
  assert.ok(captured, "a Blob was constructed");
  assert.equal(captured.type, "text/plain;charset=utf-8");
  assert.match(captured.parts[0], /ALand log export/);
  assert.match(captured.parts[0], /\(system\) Ping/);
});
