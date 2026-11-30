const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const RoomSchema = require("../room-schema.js");
const AKea = require("../akea.js");

const ROOT_RECT = { left: 12, top: 40, width: 320, height: 640 };

function makeElement(rect) {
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
    style: {
      values: new Map(),
      setProperty(name, value) { this.values.set(name, value); },
      removeProperty(name) { this.values.delete(name); },
    },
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
    selectionStart: 0,
    querySelector(selector) {
      if (!children.has(selector)) children.set(selector, makeElement(rect));
      return children.get(selector);
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return rect; },
  };
}


function buildPhone(options = {}) {
  const root = makeElement(ROOT_RECT);
  const scheduled = [];
  const listeners = { root: {}, window: {}, document: {} };
  root.addEventListener = (type, handler) => { listeners.root[type] = handler; };
  root.querySelector = (selector) => {
    if (selector === "#phone-os") return root;
    // A tile that is not on the current home page (a queued heartbeat launch)
    // must resolve to nothing so the shell falls back to its neutral origin.
    if (options.missingTiles && selector.includes("data-phone-app=\"")) return undefined;
    if (!root._children) root._children = new Map();
    if (!root._children.has(selector)) root._children.set(selector, makeElement(ROOT_RECT));
    return root._children.get(selector);
  };
  const document = {
    activeElement: null,
    querySelector: (selector) => (selector === "#phone-os" ? root : makeElement(ROOT_RECT)),
    querySelectorAll: () => [],
    createElement: () => makeElement(ROOT_RECT),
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
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: {},
  };
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: (fn, ms = 0) => {
      scheduled.push({ fn, ms });
      return scheduled.length;
    },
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
    showToast() {},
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
  return { phone: context.ALandPhone, root, scheduled };
}

// A tile as the click handler hands it to openApp: the button plus the icon
// inside it, both with real geometry so the launch maths can be checked.
function makeTile(iconRect, id = "wallet") {
  const icon = makeElement(iconRect);
  const tile = makeElement(iconRect);
  tile.dataset.phoneApp = id;
  tile.closest = (selector) => (selector === "[data-phone-app]" ? tile : null);
  tile.querySelector = () => icon;
  return tile;
}

function openBootedPhone(options) {
  const harness = buildPhone(options);
  harness.phone.open();
  for (const timer of [...harness.scheduled]) timer.fn();
  harness.scheduled.length = 0;
  return harness;
}

test("opening an app grows the shell out of the tapped tile", () => {
  const { phone, root } = openBootedPhone();
  const tile = makeTile({ left: 52, top: 140, width: 62, height: 62 });

  phone.openApp("wallet", { source: tile });

  const shell = root.querySelector("#phone-app-shell");
  // Icon centre measured against the phone (12+160, 40+320), not the viewport.
  assert.equal(shell.style.values.get("--phone-app-origin-x"), "-89px");
  assert.equal(shell.style.values.get("--phone-app-origin-y"), "-189px");
  assert.equal(shell.style.values.get("--phone-app-origin-scale"), "0.194");
  // The radius is divided by the scale so the shrink lands on a tile-shaped corner.
  assert.equal(shell.style.values.get("--phone-app-origin-radius"), "83px");
  assert.equal(root.classList.contains("is-app"), true);
  assert.equal(root.classList.contains("is-app-launching"), true);
});

test("the launch animation clears itself so later re-renders do not replay it", () => {
  const { phone, root, scheduled } = openBootedPhone();
  phone.openApp("alog");
  assert.equal(root.classList.contains("is-app-launching"), true);

  const launchTimer = scheduled.find((timer) => timer.ms === 720);
  assert.ok(launchTimer, "the launch cleanup timer should be scheduled");
  launchTimer.fn();
  assert.equal(root.classList.contains("is-app-launching"), false);
});

test("closing an app keeps the origin so the shell shrinks back to its tile", () => {
  const { phone, root } = openBootedPhone();
  const tile = makeTile({ left: 52, top: 140, width: 62, height: 62 });
  phone.openApp("wallet", { source: tile });

  phone.closeApp();

  const shell = root.querySelector("#phone-app-shell");
  assert.equal(root.classList.contains("is-app"), false);
  assert.equal(root.classList.contains("is-app-launching"), false);
  assert.equal(shell.style.values.get("--phone-app-origin-scale"), "0.194");
});

test("switching straight to another app stays full-screen while the content cross-fades", () => {
  const { phone, root } = openBootedPhone();
  const tile = makeTile({ left: 52, top: 140, width: 62, height: 62 });
  phone.openApp("wallet", { source: tile });

  phone.openApp("alog", { source: makeTile({ left: 52, top: 140, width: 62, height: 62 }, "alog") });

  const shell = root.querySelector("#phone-app-shell");
  assert.equal(shell.style.values.get("--phone-app-origin-x"), "0px");
  assert.equal(shell.style.values.get("--phone-app-origin-y"), "0px");
  assert.equal(shell.style.values.get("--phone-app-origin-scale"), "1");
  assert.equal(shell.style.values.get("--phone-app-origin-radius"), "0px");
  assert.equal(root.classList.contains("is-app"), true);
  assert.equal(phone.currentApp(), "alog");
});

test("a launch with no visible tile falls back to a gentle rise", () => {
  const { phone, root } = openBootedPhone({ missingTiles: true });
  phone.openApp("wallet");

  const shell = root.querySelector("#phone-app-shell");
  assert.equal(shell.style.values.get("--phone-app-origin-scale"), "0.97");
  assert.equal(shell.style.values.get("--phone-app-origin-y"), "20px");
});

test("closing the phone stops the launch animation", () => {
  const { phone, root } = openBootedPhone();
  phone.openApp("wallet");
  assert.equal(root.classList.contains("is-app-launching"), true);

  phone.close();

  assert.equal(root.classList.contains("is-open"), false);
  assert.equal(root.classList.contains("is-app"), false);
  assert.equal(root.classList.contains("is-app-launching"), false);
});

test("the stylesheet ships the tile-anchored launch choreography", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8");
  assert.match(css, /\.phone-os-app \{[^}]*--phone-app-origin-scale/);
  assert.match(css, /\.phone-os\.is-app \.phone-os-app \{[^}]*transform: translate\(0, 0\) scale\(1\)/);
  assert.match(css, /\.phone-os\.is-app \.phone-os-home \{ transform: scale\(\.97\)/);
  assert.match(css, /@keyframes phone-app-chrome-in/);
  assert.match(css, /@keyframes phone-app-content-in/);
  assert.match(css, /\.phone-os\.is-app-launching \.phone-app-viewport/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\n  \.phone-os-app/);
});
