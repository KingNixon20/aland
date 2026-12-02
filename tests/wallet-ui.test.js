const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const RoomSchema = require("../room-schema.js");
const AKea = require("../akea.js");

function makeElement() {
  const classes = new Set();
  const attributes = new Map();
  return {
    innerHTML: "", textContent: "", value: "", className: "", hidden: false,
    scrollTop: 0, scrollHeight: 0, offsetWidth: 320, offsetHeight: 640,
    offsetLeft: 0, offsetTop: 0, offsetParent: null, dataset: {},
    style: { values: new Map(), setProperty(name, value) { this.values.set(name, value); }, removeProperty(name) { this.values.delete(name); } },
    classList: {
      add(...names) { names.forEach((name) => classes.add(name)); },
      remove(...names) { names.forEach((name) => classes.delete(name)); },
      toggle(name, force) {
        if (force === undefined) { if (classes.has(name)) classes.delete(name); else classes.add(name); }
        else if (force) classes.add(name);
        else classes.delete(name);
      },
      contains(name) { return classes.has(name); },
    },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name); },
    removeAttribute(name) { attributes.delete(name); },
    toggleAttribute(name, force) {
      if (force === undefined) { if (attributes.has(name)) attributes.delete(name); else attributes.set(name, ""); }
      else if (force) attributes.set(name, "");
      else attributes.delete(name);
    },
    addEventListener() {}, removeEventListener() {}, appendChild() {},
    focus() {}, blur() {}, contains() { return false; }, closest() { return null; },
    matches() { return false; }, remove() {}, replaceChildren() {}, setSelectionRange() {},
    selectionStart: 0,
    querySelector() { return makeElement(); },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

function buildPhone(stateOverrides = {}) {
  const root = makeElement();
  const scheduled = [];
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
      name: "Theo", status: "ASLEEP", level: 0, xp: 0, xpToNextLevel: 100,
      walletBalance: 0, cashBalance: 0, traits: [], talents: [], collections: [],
      currentGoal: null, outreachCount: 0, lastActiveAt: null, lastConsolidationAt: null,
      lastConsolidationSignature: "", lastOutreachPromptAt: null,
      systemPromptSentAt: null, systemPromptSignature: "",
      ...(stateOverrides.agent || {}),
    },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 } },
    messages: [], aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [],
    room: { items: [] },
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null, installedApps: [],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: { totalTokens: 0 },
  };
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: (fn, ms = 0) => { scheduled.push({ fn, ms }); return scheduled.length; },
    clearTimeout() {},
    matchMedia: () => ({ matches: false }),
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    history: { state: null, pushState(next) { this.state = next; }, back() {} },
    document,
    state,
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character])),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    formatAL: (value) => String(value ?? 0),
    formatCash: (value) => String(value ?? 0),
    saveState() {}, render() {}, showToast() {},
    roomStateOf: () => state.agent.status,
    ALandRoomSchema: RoomSchema,
    ALandAKea: AKea,
    ALandHost: {},
  };
  context.window = context;
  context.addEventListener = (type, handler) => { listeners.window[type] = handler; };
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return { phone: context.ALandPhone, root, scheduled, listeners, state };
}

function click(listeners, selector, dataset) {
  const handler = listeners.root.click;
  assert.ok(handler, "click handler should be registered");
  handler({
    target: {
      closest: (name) => (name === selector ? { dataset } : null),
      matches: () => false,
    },
    preventDefault() {},
  });
}

test("wallet opens with a dual-account switcher and zero-state aCash card", () => {
  const { phone, root } = buildPhone();
  phone.open();
  phone.openApp("wallet");
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-wallet-account="acash"/);
  assert.match(markup, /data-wallet-account="tokens"/);
  assert.match(markup, /Available balance/);
  assert.match(markup, /Active Account/);
  assert.match(markup, /0\.000/);
  assert.match(markup, /Add AC/);
  assert.match(markup, /Convert/);
  assert.match(markup, /Statement/);
  assert.match(markup, /data-wallet-search/);
  assert.match(markup, /data-wallet-filter="abay_sale"/);
  assert.match(markup, /No aCash activity yet/);
});

test("switching to tokens shows the compute pool, burn strip, and rate badge", () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("wallet");
  click(listeners, "[data-wallet-account]", { walletAccount: "tokens" });
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Available tokens/);
  assert.match(markup, /Provider tokens used/);
  assert.match(markup, /1 AL = 26,000 tokens/);
  assert.match(markup, /Heartbeat/);
  assert.match(markup, /Chat &amp; tools/);
  assert.match(markup, /Top Up Tokens/);
  assert.match(markup, /Usage Breakdown/);
  assert.match(markup, /No token activity yet/);
});

test("opening a receipt without fetched rows keeps the ledger intact", () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("wallet");
  click(listeners, "[data-wallet-transaction]", { walletTransaction: "tx-1" });
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /wallet-stage/);
  assert.match(markup, /data-wallet-account="acash"/);
});
test("the token wallet surfaces cached prompt tokens", () => {
  const { phone, root, state, listeners } = buildPhone();
  state.billing.totalTokens = 25200;
  state.billing.cachedTokens = 24000;
  state.billing.uncachedPromptTokens = 1200;
  phone.open();
  phone.openApp("wallet");
  click(listeners, "[data-wallet-account]", { walletAccount: "tokens" });
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Provider tokens used/);
  assert.match(markup, /cached/);
});


