const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const RoomSchema = require("../room-schema.js");
const AKea = require("../akea.js");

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
    querySelector(selector) {
      if (!children.has(selector)) children.set(selector, makeElement());
      return children.get(selector);
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

function buildPhone() {
  const root = makeElement();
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
    },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 300 } },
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
  const toasts = [];
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: (fn) => { fn(); return 0; },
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
    saveState() {},
    render() {},
    showToast: (message) => toasts.push(message),
    roomStateOf: () => state.agent.status,
    ALandRoomSchema: RoomSchema,
    ALandAKea: AKea,
    ALandHost: {
      buyAkeaItem() { return { ok: false, error: "not used" }; },
      setPhoneWallpaper() { return { ok: true }; },
    },
  };
  context.window = context;
  context.addEventListener = (type, handler) => { listeners.window[type] = handler; };
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return { phone: context.ALandPhone, root, state, listeners, toasts };
}

function click(target) {
  return { target, preventDefault() {} };
}

function targetFor(selector, dataset) {
  const node = {
    dataset,
    closest(candidate) { return candidate === selector ? node : null; },
    matches(candidate) { return candidate === selector; },
  };
  return node;
}

const TALENT_CATALOG = [
  { slug: "web-game-designer", name: "Web Game Designer", category: "Engineering", costAl: 0, origin: "builtin", description: "Build polished HTML5 Canvas games.", unlocked: true },
  { slug: "paid-talks", name: "Paid Talks", category: "Communication", costAl: 5, origin: "builtin", description: "A paid playbook.", unlocked: false },
  { slug: "custom-notes", name: "Custom Notes", category: "General", costAl: 0, origin: "user", description: "My private playbook.", unlocked: true },
];

test("aStore exposes a Talents tab alongside the app tabs", () => {
  const { phone, root } = buildPhone();
  phone.open();
  phone.openApp("astore");
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  for (const tab of ["today", "apps", "talents", "updates", "owned", "search"]) {
    assert.match(markup, new RegExp(`data-astore-tab="${tab}"`));
  }
});

test("Talents tab shows learned books and books still to learn", () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("astore");
  phone.__setTalentBooksForTest(TALENT_CATALOG);
  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "talents" })));
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  // Learned: free built-in + custom user book.
  assert.match(markup, /Learned/);
  assert.match(markup, /Web Game Designer/);
  assert.match(markup, /Custom Notes/);
  // Paid book still available with its AL price.
  assert.match(markup, /Paid Talks/);
  assert.match(markup, /data-talent-unlock="paid-talks"/);
  assert.match(markup, />5 AL</);
  assert.doesNotMatch(markup, /data-talent-unlock="web-game-designer"/);
  assert.match(markup, /1 to learn/);
});

test("opening a talent row shows its detail sheet with learn action", () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("astore");
  phone.__setTalentBooksForTest(TALENT_CATALOG);
  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "talents" })));
  listeners.root.click(click(targetFor("[data-talent-item]", { talentItem: "paid-talks" })));
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-astore-detail/);
  assert.match(markup, /Talent book/);
  assert.match(markup, /Learn for 5 AL/);
  assert.match(markup, /paid-talks/);
  // Learned book shows the learned state instead of a purchase button.
  listeners.root.click(click(targetFor("[data-astore-detail-close]", {})));
  listeners.root.click(click(targetFor("[data-talent-item]", { talentItem: "custom-notes" })));
  const learnedMarkup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(learnedMarkup, /Learned/);
  assert.doesNotMatch(learnedMarkup, /Learn for/);
});

test("Talents tab shows a zero state before the catalog loads", () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("astore");
  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "talents" })));
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /No talent books yet|Loading talent books/);
  assert.doesNotMatch(markup, /Web Game Designer/);
});
