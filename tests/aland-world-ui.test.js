const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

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
      if (force === undefined) attributes.delete(name);
      else if (force) attributes.set(name, "");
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
    querySelector(selector) {
      if (!children.has(selector)) children.set(selector, makeElement());
      return children.get(selector);
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

function worldPayload() {
  return {
    ok: true,
    count: 2,
    agents: [
      {
        id: "companion", name: "Theo", role: "Companion",
        roleLabel: "This phone's ALander", isSelf: true,
        state: "AWAKE", stateLabel: "Awake", birthday: "2026-11-27",
        lastActiveAt: 1795827493515, nextBeatAt: null,
        actions: [
          { at: "2026-11-28T01:16:27.520Z", text: "Third newest action", kind: "log", icon: "sparkles" },
          { at: "2026-11-28T01:16:25.888Z", text: "Second newest action", kind: "log", icon: "\u{1F319}" },
          { at: "2026-11-28T01:16:25.868Z", text: "Oldest of the three", kind: "log", icon: "sparkles" },
          { at: "2026-11-28T01:00:00.000Z", text: "Should be cut off", kind: "log", icon: "sparkles" },
        ],
      },
      {
        id: "peer", name: "Moss", role: "Resident",
        roleLabel: "Independent resident AI", isSelf: false,
        state: "ASLEEP", stateLabel: "Asleep", birthday: "2026-11-28",
        lastActiveAt: null, nextBeatAt: "2026-11-28T04:20:22.000Z",
        actions: [],
      },
    ],
  };
}


function buildPhone(options = {}) {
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
    agent: { name: "Theo", status: "AWAKE", walletBalance: 0, cashBalance: 0 },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 300 } },
    messages: [], aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [],
    room: { items: [] },
    phoneWorkspace: { installedApps: [], messagesThreads: [], calendarEvents: [], albumPhotos: [] },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: {},
  };
  const requests = [];
  const timers = [];
  const fetchImpl = options.fetch || (async () => ({
    ok: true,
    status: 200,
    async json() { return worldPayload(); },
  }));
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout() {},
    matchMedia: () => ({ matches: false }),
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    history: { state: null, pushState(next) { this.state = next; }, back() {} },
    document,
    state,
    fetch: (url, init) => { requests.push({ url, init }); return fetchImpl(url, init); },
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character])),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    formatAL: (value) => String(value ?? 0),
    formatCash: (value) => String(value ?? 0),
    saveState() {},
    render() {},
    showToast() {},
    roomStateOf: () => state.agent.status,
    ALandHost: {},
  };
  context.window = context;
  context.addEventListener = (type, handler) => { listeners.window[type] = handler; };
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return { phone: context.ALandPhone, root, state, listeners, requests, timers };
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

async function openWorld(options) {
  const harness = buildPhone(options);
  harness.phone.open();
  harness.phone.openApp("aland");
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  return harness;
}

test("ALand app lists every agent with state, birthday, and three recent actions", async () => {
  const { root, requests } = await openWorld();
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.equal(requests[0].url, "/api/world/agents");
  assert.match(markup, /phone-world-app/);
  assert.match(markup, /Agents in the world/);
  assert.match(markup, /2 agents in this world · 1 awake now/);
  assert.match(markup, /data-world-agent="companion"/);
  assert.match(markup, /data-world-agent="peer"/);
  assert.match(markup, /Theo/);
  assert.match(markup, /This phone/);
  assert.match(markup, /Awake/);
  assert.match(markup, /Moss/);
  assert.match(markup, /Asleep/);
  assert.match(markup, /Birthday<\/dt><dd>Nov 27, 2026<\/dd>/);
  assert.match(markup, /Birthday<\/dt><dd>Nov 28, 2026<\/dd>/);
  assert.match(markup, /Third newest action/);
  assert.match(markup, /Second newest action/);
  assert.match(markup, /Oldest of the three/);
  assert.doesNotMatch(markup, /Should be cut off/);
  assert.match(markup, /Recent actions <span>3\/3<\/span>/);
  assert.match(markup, /No actions recorded yet/);
  assert.match(markup, /data-world-refresh/);
});

test("refresh button asks the server for a fresh roster", async () => {
  const { root, listeners, requests } = await openWorld();
  assert.equal(requests.length, 1);
  listeners.root.click(click(targetFor("[data-world-refresh]", {})));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].url, "/api/world/agents");
  assert.match(root.querySelector("#phone-app-shell").innerHTML, /phone-world-agent/);
});

test("a failed load keeps the retry button and the error message", async () => {
  const { root } = await openWorld({
    fetch: async () => ({
      ok: false,
      status: 503,
      async json() { return { error: "world offline" }; },
    }),
  });
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Could not read the world/);
  assert.match(markup, /world offline/);
  assert.match(markup, /data-world-retry/);
  assert.doesNotMatch(markup, /data-world-agent=/);
});

test("an unborn resident shows no invented birthday or actions", async () => {
  const { root } = await openWorld({
    fetch: async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          ok: true,
          agents: [
            {
              id: "companion", name: "Theo", roleLabel: "This phone's ALander", isSelf: true,
              state: "ASLEEP", stateLabel: "Asleep", birthday: "", lastActiveAt: null,
              nextBeatAt: null, actions: [],
            },
            {
              id: "peer", name: "", roleLabel: "Independent resident AI", isSelf: false,
              state: "ASLEEP", stateLabel: "Not yet woken", birthday: "", lastActiveAt: null,
              nextBeatAt: null, actions: [],
            },
          ],
        };
      },
    }),
  });
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Not recorded/);
  assert.match(markup, /Not yet woken/);
  assert.match(markup, /Unnamed resident/);
  assert.match(markup, /No actions recorded yet/);
  assert.doesNotMatch(markup, /Birthday<\/dt><dd>[A-Z][a-z]{2} \d/);
});
