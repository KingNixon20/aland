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
      if (!children.has(selector)) children.set(selector, makeElement());
      return children.get(selector);
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

function buildPhone() {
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
  return { phone: context.ALandPhone, root, scheduled, state, context };
}

test("opening the phone covers the home screen with an AOS boot screen", () => {
  const { phone, root } = buildPhone();
  phone.open();
  assert.equal(root.classList.contains("is-booting"), true);
  assert.match(root.innerHTML, /class="phone-boot"/);
  assert.match(root.innerHTML, /class="phone-boot-logo"/);
  assert.match(root.innerHTML, /class="phone-boot-letter">A</);
  assert.match(root.innerHTML, /class="phone-boot-letter">O</);
  assert.match(root.innerHTML, /class="phone-boot-letter">S</);
  assert.match(root.innerHTML, /class="phone-boot-track"/);
  assert.match(root.innerHTML, /class="phone-boot-fill"/);
  assert.doesNotMatch(root.innerHTML, /Powering on/);
  assert.doesNotMatch(root.innerHTML, /ALand OS/);
  assert.doesNotMatch(root.innerHTML, /Theo's Phone/);
  assert.equal(root.querySelector("[data-phone-boot]").getAttribute("aria-hidden"), undefined);
});

test("the boot screen lasts between 2.5 and 4 seconds and then reveals home", () => {
  const { phone, root, scheduled } = buildPhone();
  phone.open();
  const bootTimer = scheduled.find((timer) => timer.fn.name === "finishBoot");
  assert.ok(bootTimer, "boot completion timer should be scheduled");
  assert.ok(bootTimer.ms >= 2500, `boot ran for ${bootTimer.ms}ms`);
  assert.ok(bootTimer.ms <= 4000, `boot ran for ${bootTimer.ms}ms`);
  assert.equal(root.style.values.get("--phone-boot-duration"), `${bootTimer.ms}ms`);

  for (const timer of scheduled) timer.fn();
  assert.equal(root.classList.contains("is-booting"), false);
  assert.equal(root.querySelector("[data-phone-boot]").getAttribute("aria-hidden"), "true");
});

test("closing the phone cancels the boot sequence so the next open starts fresh", () => {
  const { phone, root } = buildPhone();
  phone.open();
  phone.close();
  assert.equal(root.classList.contains("is-booting"), false);
  phone.open();
  assert.equal(root.classList.contains("is-booting"), true);
});

test("opening an app ends the boot screen immediately", () => {
  const { phone, root } = buildPhone();
  phone.open();
  assert.equal(root.classList.contains("is-booting"), true);
  phone.openApp("wallet");
  assert.equal(root.classList.contains("is-booting"), false);
  assert.equal(phone.currentApp(), "wallet");
});


test("availableApps lists the phone's own apps for the desire catalog", () => {
  const { phone } = buildPhone();
  const apps = phone.availableApps();
  assert.ok(apps.length > 4);
  assert.ok(apps.some((app) => app.id === "adate" && app.label === "aDate"));
  assert.ok(apps.some((app) => app.id === "astore"));
  assert.ok(apps.some((app) => app.id === "wallet"));
  assert.equal(phone.launch("not-real").ok, false);
  const uninstalled = phone.launch("akea");
  assert.equal(uninstalled.ok, false);
  assert.match(uninstalled.error, /not installed/);
});

test("launch queues an app while the phone is closed and opens it after boot", () => {
  const { phone, root, scheduled } = buildPhone();
  const queued = phone.launch("aemail");
  assert.equal(queued.ok, true);
  assert.equal(queued.queued, true);
  assert.equal(phone.isOpen(), false);

  phone.open();
  const bootTimer = scheduled.find((timer) => timer.fn.name === "finishBoot");
  assert.ok(bootTimer);
  bootTimer.fn();
  assert.equal(phone.currentApp(), "aemail");
  assert.equal(root.classList.contains("is-app"), true);
});

test("the aLog widget still shows only the latest activity journal entry", () => {
  const { phone, root, state } = buildPhone();
  state.aLog.push({ at: "2026-01-01T12:00:00.000Z", summary: "Watered the plant", icon: "sparkles" });
  state.traceLog.push({ at: "2026-01-01T12:01:00.000Z", kind: "heartbeat", title: "Heartbeat #1 · AWAKE", detail: "Tick started." });
  phone.open();
  assert.match(root.innerHTML, /Watered the plant/);
  assert.doesNotMatch(root.innerHTML, /Heartbeat #1/);
  assert.match(root.innerHTML, /phone-widget-label">aLog/);
});

test("the Live Activity app shows the activity journal and the full log", () => {
  const { phone, root, state } = buildPhone();
  state.aLog.push({ at: "2026-01-01T12:00:00.000Z", summary: "Watered the plant", icon: "sparkles" });
  state.traceLog.push(
    { at: "2026-01-01T12:01:00.000Z", kind: "heartbeat", title: "Heartbeat #1 · AWAKE", detail: "Tick started." },
    { at: "2026-01-01T12:02:00.000Z", kind: "tool", title: "Tool call", detail: "remember args" },
  );
  phone.open();
  phone.openApp("alog");
  assert.equal(phone.currentApp(), "alog");
  const shell = root.querySelector("#phone-app-shell");
  assert.match(shell.innerHTML, /Live Activity/);
  assert.match(shell.innerHTML, /Watered the plant/);
  assert.match(shell.innerHTML, /Heartbeat #1 · AWAKE/);
  assert.match(shell.innerHTML, /Tool call/);
  assert.match(shell.innerHTML, /data-kind="heartbeat"/);
  assert.match(shell.innerHTML, /data-kind="tool"/);
  // Newest first: the tool call is the latest event.
  const toolAt = shell.innerHTML.indexOf("Tool call");
  const plantAt = shell.innerHTML.indexOf("Watered the plant");
  assert.ok(toolAt >= 0 && plantAt >= 0 && toolAt < plantAt);
});

test("aMonitor shows the same live log as aLog", () => {
  const { phone, root, state } = buildPhone();
  state.aLog.push({ at: "2026-01-01T12:00:00.000Z", summary: "Watered the plant", icon: "sparkles" });
  state.traceLog.push({ at: "2026-01-01T12:01:00.000Z", kind: "heartbeat", title: "Heartbeat #1 · AWAKE", detail: "Tick started." });
  phone.open();
  phone.openApp("live");
  assert.equal(phone.currentApp(), "live");
  const shell = root.querySelector("#phone-app-shell");
  assert.match(shell.innerHTML, /aMonitor/);
  assert.match(shell.innerHTML, /Watered the plant/);
  assert.match(shell.innerHTML, /Heartbeat #1 · AWAKE/);
  assert.match(shell.innerHTML, /data-kind="heartbeat"/);
  assert.match(shell.innerHTML, /data-app="live"/);
});
