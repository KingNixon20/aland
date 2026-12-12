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
    normalizeChatAttachment: (raw) => raw || null,
    state,
  };
  context.window = context;
  context.addEventListener = () => {};
  context.removeEventListener = () => {};
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "chat.js"), "utf8"), context, { filename: "chat.js" });

  return { context, state, byId, toasts };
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

test("http and https URLs in a message become external links", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u1", role: "user", text: "See http://example.com/a and https://example.org/b?x=1" }),
    ],
  }));
  assert.match(html, /<a href="http:\/\/example\.com\/a" target="_blank" rel="noopener noreferrer">http:\/\/example\.com\/a<\/a>/);
  assert.match(html, /<a href="https:\/\/example\.org\/b\?x=1" target="_blank" rel="noopener noreferrer">https:\/\/example\.org\/b\?x=1<\/a>/);
});

test("www links become https links in both href and label", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "a1", role: "agent", text: "Try www.example.com today" }),
    ],
  }));
  assert.match(html, /<a href="https:\/\/www\.example\.com" target="_blank" rel="noopener noreferrer">www\.example\.com<\/a>/);
  assert.match(html, /today/);
});

test("trailing sentence punctuation stays outside the link", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u1", role: "user", text: "Read https://example.com/page." }),
    ],
  }));
  assert.match(html, /<a href="https:\/\/example\.com\/page"[^>]*>https:\/\/example\.com\/page<\/a>\./);
});

test("a closing paren is kept in the URL only when the URL opened one", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u1", role: "user", text: "See (https://en.wikipedia.org/wiki/Link_(film)) and (https://example.com/x)." }),
    ],
  }));
  assert.match(html, /<a href="https:\/\/en\.wikipedia\.org\/wiki\/Link_\(film\)"[^>]*>https:\/\/en\.wikipedia\.org\/wiki\/Link_\(film\)<\/a>\)/);
  assert.match(html, /<a href="https:\/\/example\.com\/x"[^>]*>https:\/\/example\.com\/x<\/a>\)\./);
});

test("message text without URLs is still escaped HTML", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u1", role: "user", text: "<script>alert(1)</script> & friends" }),
    ],
  }));
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; friends/);
});

test("URL-looking text without a real host is left unlinked", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u1", role: "user", text: "Say www. or https:// for details" }),
    ],
  }));
  assert.doesNotMatch(html, /<a /);
  assert.match(html, /Say www\. or https:\/\/ for details/);
});

test("YouTube watch links render as a locked-down nocookie embed player", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "a1", role: "agent", text: "Watch https://www.youtube.com/watch?v=dQw4w9WgXcQ now" }),
    ],
  }));
  assert.match(html, /chat-video-embed/);
  assert.match(html, /<iframe[^>]+src="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ"/);
  assert.doesNotMatch(html, /iframe[^>]+src="https:\/\/www\.youtube\.com\/watch/);
});

test("youtu.be short links also become YouTube embeds", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u1", role: "user", text: "See https://youtu.be/dQw4w9WgXcQ" }),
    ],
  }));
  assert.match(html, /https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/);
});

test("Vimeo links render as a Vimeo player iframe", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "a1", role: "agent", text: "Clip: https://vimeo.com/76979871" }),
    ],
  }));
  assert.match(html, /https:\/\/player\.vimeo\.com\/video\/76979871/);
});

test("direct mp4 links render as a native video player", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u1", role: "user", text: "File https://cdn.example.com/clip.mp4 ready" }),
    ],
  }));
  assert.match(html, /<video controls playsinline preload="metadata" src="https:\/\/cdn\.example\.com\/clip\.mp4"/);
});

test("a video attachment plays inline without needing the URL in the text", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({
        id: "a1",
        role: "agent",
        text: "Here you go",
        attachment: { type: "video", url: "/api/media/videos/1-demo.mp4", caption: "Demo clip" },
      }),
    ],
  }));
  assert.match(html, /<video controls playsinline preload="metadata" src="\/api\/media\/videos\/1-demo\.mp4"/);
  assert.match(html, /Demo clip/);
});

test("non-video links stay plain anchors and do not spawn a player", () => {
  const html = streamHTML(buildChat({
    messages: [
      message({ id: "u1", role: "user", text: "Read https://example.com/article" }),
    ],
  }));
  assert.match(html, /<a href="https:\/\/example\.com\/article"/);
  assert.doesNotMatch(html, /chat-video/);
  assert.doesNotMatch(html, /<iframe/);
});
