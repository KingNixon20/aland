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
  const before = requests.length;
  listeners.root.click(click(targetFor("[data-world-refresh]", {})));
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(requests.length > before, "refresh should issue a fresh request");
  assert.ok(requests.slice(before).some((request) => request.url === "/api/world/agents"));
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

function jsonResponse(payload) {
  return { ok: true, status: 200, async json() { return payload; } };
}

function resident(id, overrides = {}) {
  return {
    id,
    name: "",
    roleLabel: "Autonomous resident AI",
    isResident: true,
    isSelf: false,
    threadId: id === "peer" ? "peer-agent" : id,
    state: "ASLEEP",
    stateLabel: "Asleep",
    birthday: "2026-11-28",
    lastActiveAt: null,
    nextBeatAt: "2026-12-01T00:00:00.000Z",
    actions: [],
    config: { enabled: true, intervalSec: 14400, maxTokens: 700, model: "" },
    ...overrides,
  };
}

function managerServer() {
  const agents = [
    {
      id: "companion", name: "Theo", roleLabel: "This phone's ALander", isSelf: true,
      state: "AWAKE", stateLabel: "Awake", birthday: "2026-11-27",
      lastActiveAt: null, nextBeatAt: null, actions: [],
    },
    resident("peer", { name: "Moss" }),
    resident("resident-abcd1234", { state: "AWAKE", stateLabel: "Waking", config: { enabled: true, intervalSec: 3600, maxTokens: 700, model: "small-model" } }),
  ];
  const calls = [];

  async function fetchImpl(url, init = {}) {
    const method = String(init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });
    if (url === "/api/world/agents") {
      return jsonResponse({ ok: true, maxResidents: null, agents });
    }
    if (url === "/api/residents" && method === "POST") {
      const id = "resident-new1234";
      agents.push(resident(id, {
        name: String(body?.name || ""),
        state: "AWAKE",
        stateLabel: "Waking",
        config: {
          enabled: body?.enabled !== false,
          intervalSec: Number(body?.intervalSec) || 14400,
          maxTokens: 700,
          model: String(body?.model || ""),
        },
      }));
      return jsonResponse({ ok: true, resident: agents.at(-1), world: { ok: true, maxResidents: null, agents } });
    }
    if (url.startsWith("/api/residents/") && method === "PUT") {
      const id = decodeURIComponent(url.split("/").pop());
      const agent = agents.find((entry) => entry.id === id);
      if (agent) {
        if (body?.name !== undefined) agent.name = body.name;
        if (body?.enabled !== undefined) agent.config.enabled = body.enabled;
        if (body?.intervalSec !== undefined) agent.config.intervalSec = body.intervalSec;
        if (body?.model !== undefined) agent.config.model = body.model;
      }
      return jsonResponse({ ok: true, resident: agent || null, world: { ok: true, maxResidents: null, agents } });
    }
    if (url.startsWith("/api/residents/") && method === "DELETE") {
      const id = decodeURIComponent(url.split("/").pop());
      const index = agents.findIndex((entry) => entry.id === id);
      if (index >= 0) agents.splice(index, 1);
      return jsonResponse({ ok: true, resident: null, world: { ok: true, maxResidents: null, agents } });
    }
    return jsonResponse({ ok: true, agents });
  }

  return { fetch: fetchImpl, calls, agents };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));


test("ALand manages autonomous agents and leaves the companion out", async () => {
  const server = managerServer();
  const { root } = await openWorld({ fetch: server.fetch });
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  const manager = markup.split('<section class="phone-world-manager"')[1] || "";
  assert.match(manager, /Manage the world/);
  assert.match(manager, /AUTONOMOUS AGENTS/);
  assert.match(manager, /data-world-resident="peer"/);
  assert.match(manager, /data-world-resident="resident-abcd1234"/);
  assert.doesNotMatch(manager, /data-world-resident="companion"/);
  assert.match(manager, /every 4 hours/);
  assert.match(manager, /every 1 hour/);
  assert.match(manager, /Unnamed resident/);
  assert.match(manager, /2 autonomous agents · no limit/);
  assert.match(manager, /data-world-add/);
  assert.match(manager, /data-world-edit="resident-abcd1234"/);
  assert.match(manager, /data-world-remove="resident-abcd1234"/);
});

test("adding an agent posts the form and renders the new resident", async () => {
  const server = managerServer();
  const { root, listeners } = await openWorld({ fetch: server.fetch });
  listeners.root.click(click(targetFor("[data-world-add]", {})));
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Add autonomous agent/);
  assert.match(markup, /data-world-form/);
  assert.match(markup, /data-world-name/);
  assert.match(markup, /data-world-interval/);

  const shell = root.querySelector("#phone-app-shell");
  shell.querySelector("[data-world-name]").value = "Sage";
  shell.querySelector("[data-world-interval]").value = "3600";
  shell.querySelector("[data-world-model]").value = "";
  shell.querySelector("[data-world-enabled]").checked = true;
  listeners.root.click(click(targetFor("[data-world-save]", {})));
  await flush();
  await flush();

  const posted = server.calls.find((call) => call.method === "POST");
  assert.equal(posted.url, "/api/residents");
  assert.deepEqual(posted.body, { name: "Sage", intervalSec: 3600, model: "", enabled: true });
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-world-resident="resident-new1234"/);
  assert.match(markup, /Sage/);
  assert.doesNotMatch(markup, /data-world-form/);
});

test("editing an agent sends its new settings", async () => {
  const server = managerServer();
  const { root, listeners } = await openWorld({ fetch: server.fetch });
  listeners.root.click(click(targetFor("[data-world-edit]", { worldEdit: "resident-abcd1234" })));
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Edit agent/);

  const shell = root.querySelector("#phone-app-shell");
  shell.querySelector("[data-world-name]").value = "Juniper";
  shell.querySelector("[data-world-interval]").value = "900";
  shell.querySelector("[data-world-model]").value = "small-model";
  shell.querySelector("[data-world-enabled]").checked = false;
  listeners.root.click(click(targetFor("[data-world-save]", {})));
  await flush();
  await flush();

  const put = server.calls.find((call) => call.method === "PUT");
  assert.equal(put.url, "/api/residents/resident-abcd1234");
  assert.deepEqual(put.body, { name: "Juniper", intervalSec: 900, model: "small-model", enabled: false });
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Juniper/);
  assert.doesNotMatch(markup, /data-world-form/);
});

test("pausing an agent updates it and shows the paused state", async () => {
  const server = managerServer();
  const { root, listeners } = await openWorld({ fetch: server.fetch });
  listeners.root.click(click(targetFor("[data-world-toggle]", { worldToggle: "peer" })));
  await flush();
  await flush();
  const put = server.calls.find((call) => call.method === "PUT" && call.url.endsWith("/peer"));
  assert.deepEqual(put.body, { enabled: false });
  assert.match(root.querySelector("#phone-app-shell").innerHTML, /Paused/);
});

test("removing an agent asks for confirmation then deletes it", async () => {
  const server = managerServer();
  const { root, listeners } = await openWorld({ fetch: server.fetch });
  listeners.root.click(click(targetFor("[data-world-remove]", { worldRemove: "resident-abcd1234" })));
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Remove this agent, its memories, and its thread\?/);

  listeners.root.click(click(targetFor("[data-world-remove-confirm]", { worldRemoveConfirm: "resident-abcd1234" })));
  await flush();
  await flush();
  const deleted = server.calls.find((call) => call.method === "DELETE");
  assert.equal(deleted.url, "/api/residents/resident-abcd1234");
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.doesNotMatch(markup, /data-world-resident="resident-abcd1234"/);
  assert.match(markup, /1 autonomous agent · no limit/);
});

