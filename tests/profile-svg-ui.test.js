const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const RoomSchema = require("../room-schema.js");
const AKea = require("../akea.js");
const Traits = require("../traits.js");

const DATA_URI_PREFIX = "data:image/svg+xml;utf8,";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">\n  <circle cx="128" cy="128" r="120"/>\n</svg>';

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
    selectionStart: null,
    querySelector(selector) {
      if (!children.has(selector)) children.set(selector, makeElement());
      return children.get(selector);
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

function buildApp(options = {}) {
  // Stable avatar nodes so render()'s markup swap can be asserted after a call.
  const avatars = { ".avatar-agent": makeElement(), ".chat-avatar": makeElement() };
  const listeners = { root: {}, window: {}, document: {} };
  const document = {
    activeElement: null,
    documentElement: { dataset: {}, style: {} },
    querySelector(selector) {
      if (avatars[selector]) return avatars[selector];
      const node = makeElement();
      node.closest = () => node;
      return node;
    },
    querySelectorAll(selector) {
      if (selector === ".avatar-agent, .chat-avatar") return [avatars[".avatar-agent"], avatars[".chat-avatar"]];
      return [];
    },
    createElement: () => makeElement(),
    contains: () => false,
    addEventListener(type, handler) { listeners.document[type] = handler; },
  };
  const state = {
    userId: "test",
    threadId: "default",
    agent: {
      name: "Theo", status: "ASLEEP", level: 0, xp: 0, xpToNextLevel: 100,
      walletBalance: 0, cashBalance: 0, traits: [], talents: [], collections: [],
      currentGoal: null, outreachCount: 0, lastActiveAt: null, lastConsolidationAt: null,
      lastConsolidationSignature: "", lastOutreachPromptAt: null,
      systemPromptSentAt: null, systemPromptSignature: "",
      profileSvg: options.profileSvg || "",
      profileSvgDataUri: options.profileSvgDataUri || "",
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
      setItem() {},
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
    showToast() {},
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
  return { context, avatars, state, listeners };
}

test("set_profile_svg rejects markup that is not a complete svg block", async () => {
  const { context } = buildApp();
  for (const svgCode of ["hello", "<svg viewBox='0 0 256 256'>", "</svg>", "", "  "]) {
    const result = await context.ALandHost.setProfileSvg({ svgCode });
    assert.equal(result.ok, false, JSON.stringify(svgCode));
    assert.match(result.error, /<svg/);
  }
  const missing = await context.ALandHost.setProfileSvg({});
  assert.equal(missing.ok, false);
  const agent = context.ALandHost.getState().agent;
  assert.equal(agent.profileSvg, "");
  assert.equal(agent.profileSvgDataUri, "");
});

test("set_profile_svg saves the SVG, builds a utf8 data URI, and confirms", async () => {
  const { context } = buildApp();
  const result = await context.ALandHost.setProfileSvg({ svgCode: `  ${SVG}  ` });
  assert.equal(result.ok, true);
  assert.match(result.message, /Profile picture set/);
  assert.equal(result.bytes, SVG.length);
  const agent = context.ALandHost.getState().agent;
  assert.equal(agent.profileSvg, SVG, "the trimmed raw SVG is kept as-is");
  assert.ok(agent.profileSvgDataUri.startsWith(DATA_URI_PREFIX));
  assert.equal(decodeURIComponent(agent.profileSvgDataUri.slice(DATA_URI_PREFIX.length)), SVG);
});

test("set_profile_svg also files the portrait into the phone Album", async () => {
  const { context } = buildApp();
  const result = await context.ALandHost.setProfileSvg({ svgCode: SVG });
  assert.equal(result.ok, true);
  assert.equal(result.album && result.album.ok, true, JSON.stringify(result.album));
  assert.match(result.message, /Album/);
  const photos = context.ALandHost.getState().phoneWorkspace.albumPhotos;
  assert.equal(photos.length, 1);
  assert.match(photos[0].title, /profile picture/i);
  const src = photos[0].dataUrl || photos[0].src || "";
  assert.ok(src.startsWith("data:image/svg+xml") || src.startsWith("/api/images/"), src.slice(0, 40));
  assert.ok(context.ALandHost.getState().agent.profileSvgCreatedAt, "first-wake marker is stamped");
});

test("set_profile_svg refuses to replace an existing portrait", async () => {
  const { context } = buildApp();
  const first = await context.ALandHost.setProfileSvg({ svgCode: SVG });
  assert.equal(first.ok, true);
  const again = await context.ALandHost.setProfileSvg({
    svgCode: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256"/></svg>',
  });
  assert.equal(again.ok, false);
  assert.equal(again.alreadySet, true);
  assert.match(again.error, /already set/i);
  const agent = context.ALandHost.getState().agent;
  assert.equal(agent.profileSvg, SVG, "the original SVG stays in place");
  assert.equal(context.ALandHost.getState().phoneWorkspace.albumPhotos.length, 1, "no second Album entry");
});

test("the saved avatar renders as a safe img in the home and chat headers", async () => {
  const { context, avatars } = buildApp();
  await context.ALandHost.setProfileSvg({ svgCode: SVG });
  for (const selector of [".avatar-agent", ".chat-avatar"]) {
    const html = avatars[selector].innerHTML;
    assert.match(html, /^<img class="agent-avatar-img" src="data:image\/svg\+xml;utf8,/);
    assert.ok(!html.includes("<circle"), `${selector} must not carry live SVG markup`);
    assert.ok(html.includes(encodeURIComponent('<circle cx="128"')), `${selector} carries the encoded avatar`);
  }
});

test("without a profile picture the sparkles icon stays", () => {
  const { context, avatars } = buildApp();
  context.render();
  for (const selector of [".avatar-agent", ".chat-avatar"]) {
    assert.equal(avatars[selector].innerHTML, '<i data-lucide="sparkles"></i>');
  }
});
