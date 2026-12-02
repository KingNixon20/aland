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
  const frames = [];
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
    billing: {},
  };
  const toasts = [];
  const purchases = [];
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
    cancelAnimationFrame() {},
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
      buyAkeaItem(itemId) {
        const result = AKea.purchase(itemId, state.agent.cashBalance, { owned: state.phoneWorkspace.akeaOwned });
        if (!result.ok) return result;
        purchases.push(itemId);
        state.agent.cashBalance = result.balance;
        state.phoneWorkspace.akeaOwned.push(result.catalogId);
        state.phoneWorkspace.akeaPurchases.push({ itemId: result.catalogId, name: result.item.name, price: result.price });
        return result;
      },
      setPhoneWallpaper({ preset }) {
        state.phoneWorkspace.wallpaper = { kind: "preset", preset, at: new Date().toISOString() };
        return { ok: true, preset };
      },
    },
  };
  context.window = context;
  context.addEventListener = (type, handler) => { listeners.window[type] = handler; };
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return { phone: context.ALandPhone, root, state, listeners, purchases, toasts, frames };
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



test("GET starts an iOS-style simulated install with a progress ring", () => {
  const { phone, root, state, listeners, frames } = buildPhone();
  phone.open();
  phone.openApp("astore");

  listeners.root.click(click(targetFor("[data-astore-install]", { astoreInstall: "akea" })));

  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /astore-pill is-installing/);
  assert.match(markup, /data-astore-install-progress="akea"/);
  assert.match(markup, /role="progressbar"/);
  assert.match(markup, /data-astore-cancel="akea"/);
  assert.equal(phone.isInstalling("akea"), true);
  assert.equal(phone.installProgress("akea"), 0);
  assert.deepEqual([...state.phoneWorkspace.installedApps], []);
  assert.match(root.querySelector(".phone-app-grid").innerHTML, /is-installing/);
  assert.match(root.querySelector(".phone-app-grid").innerHTML, /data-phone-app="akea"/);

  assert.equal(frames.length, 1);
  frames.shift()(1000);
  frames.shift()(2100);
  assert.equal(phone.installProgress("akea"), 0.5);
  assert.equal(phone.isInstalling("akea"), true);

  frames.shift()(3200);
  assert.equal(phone.isInstalling("akea"), false);
  assert.deepEqual([...state.phoneWorkspace.installedApps], ["akea"]);
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /OPEN/);
  assert.doesNotMatch(markup, /data-astore-install="akea"/);
  assert.doesNotMatch(root.querySelector(".phone-app-grid").innerHTML, /is-installing/);
  assert.match(root.querySelector(".phone-app-grid").innerHTML, /data-phone-app="akea"/);
});

test("tapping the progress ring cancels the simulated install", () => {
  const { phone, root, state, listeners, frames } = buildPhone();
  phone.open();
  phone.openApp("astore");

  listeners.root.click(click(targetFor("[data-astore-install]", { astoreInstall: "achess" })));
  frames.shift()(1000);
  frames.shift()(1500);
  assert.equal(phone.isInstalling("achess"), true);

  listeners.root.click(click(targetFor("[data-astore-cancel]", { astoreCancel: "achess" })));
  assert.equal(phone.isInstalling("achess"), false);
  assert.deepEqual([...state.phoneWorkspace.installedApps], []);
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /GET/);
  assert.doesNotMatch(markup, /is-installing/);
  assert.doesNotMatch(root.querySelector(".phone-app-grid").innerHTML, /data-phone-app="achess"/);

  const queued = frames.shift();
  if (queued) queued(4000);
  assert.equal(phone.isInstalling("achess"), false);
  assert.deepEqual([...state.phoneWorkspace.installedApps], []);
});

test("the Updates tab shows apps that are installing", () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("astore");
  listeners.root.click(click(targetFor("[data-astore-install]", { astoreInstall: "reddit" })));
  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "updates" })));
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Installing/);
  assert.match(markup, /in progress/);
  assert.match(markup, /Downloading from aStore/);
  assert.match(markup, /data-astore-cancel="reddit"/);

});
