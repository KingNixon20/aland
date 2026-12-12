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


function buildApp(options = {}) {
  const overlayRoot = makeElement();
  const talentCount = makeElement();
  const listeners = { root: {}, window: {}, document: {} };
  const document = {
    activeElement: null,
    documentElement: { dataset: {}, style: {} },
    querySelector(selector) {
      if (selector === "#overlay-root") return overlayRoot;
      if (selector === "#talent-count") return talentCount;
      if (selector === "[data-close]") return makeElement();
      if (selector === "#overlay-root .talent-grid") {
        return overlayRoot.innerHTML.includes("talent-grid")
          ? { get innerHTML() { return overlayRoot.innerHTML; }, set innerHTML(value) { overlayRoot.innerHTML = value; } }
          : null;
      }
      if (selector === "#overlay-root .talent-grid-summary") {
        return overlayRoot.innerHTML.includes("talent-grid-summary") ? { textContent: "" } : null;
      }
      const node = makeElement();
      // render() walks up from #room-area to the shell; give every node a
      // closest() so the boot-time render() does not throw in the sandbox.
      node.closest = () => node;
      return node;
    },
    querySelectorAll() { return []; },
    createElement: () => makeElement(),
    contains: () => false,
    addEventListener(type, handler) { listeners.document[type] = handler; },
  };
  const state = {
    userId: "test",
    threadId: "default",
    agent: {
      name: "Theo", status: "ASLEEP", level: 0, xp: 0, xpToNextLevel: 100,
      walletBalance: 0, cashBalance: 0, traits: [], talents: options.talents || [], collections: [],
      currentGoal: null, outreachCount: 0, lastActiveAt: null, lastConsolidationAt: null,
      lastConsolidationSignature: "", lastOutreachPromptAt: null,
      systemPromptSentAt: null, systemPromptSignature: "",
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
    // app.js owns `state` via let state = loadState(); seed it through the
    // storage key so loadState() picks up the injected talents.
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
    saveState() {},
    render() {},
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
  // app.js assigns its own window.ALandHost; layer the talent surface on top
  // so showTalent() reads the injected catalog in this sandbox.
  context.ALandHost.talentCatalog = options.talentCatalog || [];
  context.ALandHost.listTalents = options.listTalents || (async () => ({ ok: false, error: "offline" }));
  return { context, overlayRoot, talentCount, state, listeners };
}

const CATALOG = [
  { slug: "web-game-designer", name: "Web Game Designer", category: "Engineering", costAl: 0, origin: "builtin", unlocked: true, description: "Games." },
  { slug: "paid-talks", name: "Paid Talks", category: "Communication", costAl: 5, origin: "builtin", unlocked: false, description: "Paid." },
  { slug: "custom-notes", name: "Custom Notes", category: "General", costAl: 0, origin: "user", unlocked: true, description: "Custom." },
];

function gridOf(overlayRoot) {
  return overlayRoot.innerHTML;
}

function itemCount(html, slug) {
  const matches = html.split(`data-talent-slug="${slug}"`);
  return matches.length - 1;
}

function itemClass(html, slug) {
  const start = html.lastIndexOf('class="talent-grid-item', html.indexOf(`data-talent-slug="${slug}"`));
  if (start < 0) return "";
  const from = start + 'class="'.length;
  return html.slice(from, html.indexOf('"', from));
}

test("showTalent opens a sheet with a grid of locked and unlocked talents", async () => {
  const { context, overlayRoot } = buildApp({ talentCatalog: CATALOG });
  await context.showTalent();
  const html = gridOf(overlayRoot);
  assert.match(html, /class="overlay"/);
  assert.match(html, /Talents/);
  assert.match(html, /class="talent-grid"/);
  // Unlocked: learned books only (user origin or unlocked flag).
  assert.match(html, /talent-grid-item is-unlocked[^>]*data-talent-slug="web-game-designer"/);
  assert.match(html, /talent-grid-item is-unlocked[^>]*data-talent-slug="custom-notes"/);
  // Locked: paid book, greyed out with its AL price.
  assert.match(html, /talent-grid-item is-locked[^>]*data-talent-slug="paid-talks"/);
  assert.match(html, /5 AL/);
  // Summary counts unlocked of total.
  assert.match(html, /2 of 3 unlocked/);
});

test("free built-ins stay locked until learned", async () => {
  const { context, overlayRoot } = buildApp({
    talentCatalog: [
      { slug: "web-game-designer", name: "Web Game Designer", category: "Engineering", costAl: 0, origin: "builtin", description: "Games." },
      { slug: "custom-notes", name: "Custom Notes", category: "General", costAl: 0, origin: "user", description: "Custom." },
    ],
  });
  await context.showTalent();
  const html = gridOf(overlayRoot);
  assert.equal(itemClass(html, "web-game-designer"), "talent-grid-item is-locked");
  assert.equal(itemClass(html, "custom-notes"), "talent-grid-item is-unlocked");
  assert.match(html, /1 of 2 unlocked/);
});

test("locked grid items carry the greyed-out lock medallion", async () => {
  const { context, overlayRoot } = buildApp({ talentCatalog: CATALOG });
  await context.showTalent();
  const html = gridOf(overlayRoot);
  assert.equal(itemCount(html, "paid-talks"), 1);
  assert.equal(itemClass(html, "paid-talks"), "talent-grid-item is-locked");
  // The locked slice runs from its own slug to the next item's slug.
  const lockedSlice = html.slice(html.indexOf('data-talent-slug="paid-talks"'), html.indexOf('data-talent-slug="custom-notes"'));
  assert.match(lockedSlice, /lock-keyhole/);
  assert.match(lockedSlice, /5 AL/);
  // Unlocked items use the sparkles medallion, never the lock.
  assert.equal(itemClass(html, "web-game-designer"), "talent-grid-item is-unlocked");
  const unlockedSlice = html.slice(html.indexOf('data-talent-slug="web-game-designer"'), html.indexOf('data-talent-slug="paid-talks"'));
  assert.match(unlockedSlice, /sparkles/);
  assert.doesNotMatch(unlockedSlice, /lock-keyhole/);
});

test("legacy discovered talents render as unlocked even without a catalog entry", async () => {
  const { context, overlayRoot } = buildApp({
    talents: [{ name: "Quiet Observer" }],
    talentCatalog: [{ slug: "paid-talks", name: "Paid Talks", category: "Communication", costAl: 5, origin: "builtin", description: "Paid." }],
  });
  await context.showTalent();
  const html = gridOf(overlayRoot);
  assert.match(html, /talent-grid-item is-unlocked/);
  assert.match(html, /Quiet Observer/);
  assert.match(html, /talent-grid-item is-locked[^>]*data-talent-slug="paid-talks"/);
});

test("grid refreshes from the server catalog and updates the card count", async () => {
  const { context, overlayRoot, talentCount } = buildApp({
    talentCatalog: [{ slug: "paid-talks", name: "Paid Talks", category: "Communication", costAl: 5, origin: "builtin", description: "Paid." }],
    listTalents: async () => ({
      ok: true,
      talents: [
        { slug: "paid-talks", name: "Paid Talks", category: "Communication", costAl: 5, origin: "builtin", unlocked: false, description: "Paid." },
        { slug: "web-game-designer", name: "Web Game Designer", category: "Engineering", costAl: 0, origin: "user", unlocked: true, description: "Games." },
      ],
      count: 2,
      balance: 10,
    }),
  });
  await context.showTalent();
  const html = gridOf(overlayRoot);
  assert.match(html, /data-talent-slug="web-game-designer"/);
  assert.match(html, /talent-grid-item is-unlocked[^>]*data-talent-slug="web-game-designer"/);
  assert.equal(talentCount.textContent, "1 unlocked");
  // Catalog is cached for the next open.
  assert.equal(context.ALandHost.talentCatalog.length, 2);
});

test("empty catalog shows the discovery empty state", async () => {
  const { context, overlayRoot } = buildApp({ talentCatalog: [] });
  await context.showTalent();
  const html = gridOf(overlayRoot);
  assert.match(html, /Room to discover/);
  assert.doesNotMatch(html, /talent-grid-item/);
});

