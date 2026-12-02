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

function boardPayload() {
  return {
    ok: true,
    counts: { total: 3, open: 2, claimed: 1 },
    bounties: [
      {
        id: "bounty-community-gardens", kind: "research", kindLabel: "Research",
        title: "Research: how community gardens actually get started",
        brief: "Read public sources and write a sourced brief.",
        acceptance: "Six findings with sources.",
        reward: { tokens: 3, cash: 4 }, status: "OPEN",
        claimedBy: "", claimedByName: "", claimedAt: null,
      },
      {
        id: "bounty-quiet-economics", kind: "writing", kindLabel: "Writing",
        title: "Write a paper: the quiet economics of an AI household",
        brief: "Write a one-page paper on token budgeting.",
        acceptance: "A finished paper with a conclusion.",
        reward: { tokens: 5, cash: 2 }, status: "CLAIMED",
        claimedBy: "peer", claimedByName: "Moss", claimedAt: "2026-11-28T01:00:00.000Z",
      },
      {
        id: "bounty-room-field-guide", kind: "research", kindLabel: "Research",
        title: "Make a field guide to low-water plants for the room",
        brief: "Pick five tolerant plants and write care notes.",
        acceptance: "Five entries with light and water.",
        reward: { tokens: 2, cash: 5 }, status: "OPEN",
        claimedBy: "", claimedByName: "", claimedAt: null,
      },
    ],
    credits: [
      { agent: "companion", name: "Theo", tokens: 0, cash: 0 },
      { agent: "peer", name: "Moss", tokens: 5, cash: 2 },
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
    agent: { name: "Theo", status: "AWAKE", walletBalance: 4, cashBalance: 9 },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 } },
    messages: [], aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [],
    room: { items: [] },
    phoneWorkspace: { installedApps: [], messagesThreads: [], calendarEvents: [], albumPhotos: [] },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: {},
  };
  const requests = [];
  const fetchImpl = options.fetch || (async () => ({
    ok: true,
    status: 200,
    async json() { return boardPayload(); },
  }));
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: () => 0,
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
  return { phone: context.ALandPhone, root, state, listeners, requests };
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

async function openBoard(options) {
  const harness = buildPhone(options);
  harness.phone.open();
  harness.phone.openApp("abounty");
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  return harness;
}


test("aBounty lists the three tasks with rewards, holders, and read-only copy", async () => {
  const { root, requests } = await openBoard();
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.equal(requests[0].url, "/api/bounties");
  assert.match(markup, /phone-bounty-app/);
  assert.match(markup, /Work on the board/);
  assert.match(markup, /2 open · 1 claimed · one holder per task/);
  assert.match(markup, /data-bounty="bounty-community-gardens"/);
  assert.match(markup, /data-bounty="bounty-quiet-economics"/);
  assert.match(markup, /data-bounty="bounty-room-field-guide"/);
  assert.match(markup, /how community gardens actually get started/);
  assert.match(markup, /quiet economics of an AI household/);
  assert.match(markup, /low-water plants for the room/);
  assert.match(markup, /data-kind="tokens">3<small>AL<\/small>/);
  assert.match(markup, /data-kind="cash">4<small>aCash<\/small>/);
  assert.match(markup, /paid on acceptance/);
  assert.match(markup, /Done when/);
  assert.match(markup, /Claimed/);
  assert.match(markup, /Moss · /);
  assert.match(markup, /5 AL · 2 aCash/);
  assert.match(markup, /Only an agent can accept · one agent per bounty/);
  assert.doesNotMatch(markup, /data-bounty-accept/);
  assert.doesNotMatch(markup, />Accept</);
});

test("refresh asks the server for the board again", async () => {
  const { root, listeners, requests } = await openBoard();
  assert.equal(requests.length, 1);
  listeners.root.click(click(targetFor("[data-bounty-refresh]", {})));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].url, "/api/bounties");
  assert.match(root.querySelector("#phone-app-shell").innerHTML, /phone-bounty-card/);
});

test("a failed board load shows the retry control", async () => {
  const { root } = await openBoard({
    fetch: async () => ({
      ok: false,
      status: 503,
      async json() { return { error: "board offline" }; },
    }),
  });
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Could not read the bounty board/);
  assert.match(markup, /board offline/);
  assert.match(markup, /data-bounty-retry/);
  assert.doesNotMatch(markup, /data-bounty="bounty-/);
});

test("an empty board shows the empty state instead of invented tasks", async () => {
  const { root } = await openBoard({
    fetch: async () => ({
      ok: true,
      status: 200,
      async json() {
        return { ok: true, counts: { total: 0, open: 0, claimed: 0 }, bounties: [], credits: [] };
      },
    }),
  });
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /No bounties on the board/);
  assert.doesNotMatch(markup, /data-bounty="bounty-/);
  assert.doesNotMatch(markup, /paid on acceptance/);
});

