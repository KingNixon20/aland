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
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [], astoreProducts: [],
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
  context.setInterval = (fn) => { fn(); return 0; };
  context.clearInterval = () => {};
  context.performance = { now: () => Date.now() };
  context.fetch = async (url, options = {}) => {
    const path = String(url || "");
    const method = String(options.method || "GET").toUpperCase();
    if (path.includes("/api/apps/terrarium-tycoon/state") && method === "GET") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          suncoins: 30,
          plants: [{
            id: "p1", name: "Fern #1", species: "fern", stage: 1, growth: 12,
            hydration: 70, nutrition: 65, health: 90, harvestReady: false, tendedBy: "human",
            proceduralGenes: { leafCount: 7, hue: 140, branchAngle: 40, blooms: 0, height: 1 },
          }],
          environment: { lightHours: 12, humidity: 55, oxygen: 70, soilNutrients: 62, temperatureF: 72 },
          upgrades: { autoMisterLevel: 0, oxygenFilterLevel: 0, growLightRigLevel: 0, nutrientDripLevel: 0 },
          eventLog: [{ id: "e1", at: "2026-12-04T00:00:00Z", actor: "human", text: "You planted Fern #1", kind: "plant" }],
          upgradeCatalog: [{ id: "autoMisterLevel", label: "Auto Mister", level: 0, max: 3, cost: 40 }],
          species: [{ id: "fern", label: "Fern" }],
          seedCost: 8,
          alerts: [],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return { phone: context.ALandPhone, root, state, listeners, purchases, toasts };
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


test("aStore opens in zero state with Today, search, hero, and five app tabs", () => {
  const { phone, root } = buildPhone();
  phone.open();
  phone.openApp("astore");
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /astore-nav/);
  assert.match(markup, /Agent Storefront/);
  assert.match(markup, /data-astore-search/);
  assert.match(markup, /astore-hero/);
  assert.match(markup, /APP OF THE DAY/);
  assert.match(markup, /0 installed/);
  assert.match(markup, /data-astore-install="akea"/);
  for (const tab of ["today", "apps", "updates", "owned", "search"]) {
    assert.match(markup, new RegExp(`data-astore-tab="${tab}"`));
  }
  assert.doesNotMatch(markup, /aCash/);
  assert.doesNotMatch(markup, /ROOM &amp; GEAR/);
  assert.doesNotMatch(markup, /Ember Weave Rug/);
  assert.doesNotMatch(markup, /data-astore-buy/);
});

test("Owned starts empty, Updates is caught up, and Apps lists only apps", () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("astore");
  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "owned" })));
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Nothing owned yet/);
  assert.match(markup, /0<\/strong><span>apps owned/);

  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "updates" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /All caught up/);

  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "apps" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /App catalog/);
  assert.match(markup, /data-astore-install="akea"/);
  assert.match(markup, /builtin-wallet/);
  assert.doesNotMatch(markup, /Room catalog|Lighting|Rugs|Decor/);
  assert.doesNotMatch(markup, /aCash|Ember Weave Rug|chair-poang/);
});

test("installing aKea from Apps moves Owned from 0 to 1", () => {
  const { phone, root, state, listeners } = buildPhone();
  phone.open();
  phone.openApp("astore");
  assert.deepEqual([...state.phoneWorkspace.installedApps], []);
  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "apps" })));
  listeners.root.click(click(targetFor("[data-astore-install]", { astoreInstall: "akea" })));
  assert.deepEqual([...state.phoneWorkspace.installedApps], ["akea"]);
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /OPEN/);
  assert.doesNotMatch(markup, /data-astore-install="akea"/);

  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "owned" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /1<\/strong><span>apps owned/);
  assert.match(markup, /INSTALLED/);

  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "updates" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /UP TO DATE/);
});

test("aChess is listed uninstalled in aStore and installs onto the home grid", () => {
  const { phone, root, state, listeners } = buildPhone();
  assert.deepEqual([...state.phoneWorkspace.installedApps], []);
  phone.open();
  phone.openApp("astore");
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-astore-install="achess"/);
  assert.match(markup, /aChess/);
  assert.match(markup, /Games/);

  listeners.root.click(click(targetFor("[data-astore-install]", { astoreInstall: "achess" })));
  assert.deepEqual([...state.phoneWorkspace.installedApps], ["achess"]);
  assert.match(root.querySelector("#phone-app-shell").innerHTML, /data-phone-app="achess"[^>]*>[\s\S]*OPEN/);
  assert.match(root.querySelector(".phone-app-grid").innerHTML, /data-phone-app="achess"/);
  assert.match(root.querySelector(".phone-app-grid").innerHTML, /aChess/);
});

test("Reddit is listed uninstalled in aStore and installs onto the home grid", () => {
  const { phone, root, state, listeners } = buildPhone();
  assert.deepEqual([...state.phoneWorkspace.installedApps], []);
  phone.open();
  phone.openApp("astore");
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-astore-install="reddit"/);
  assert.match(markup, /Reddit/);

  listeners.root.click(click(targetFor("[data-astore-install]", { astoreInstall: "reddit" })));
  assert.deepEqual([...state.phoneWorkspace.installedApps], ["reddit"]);
  assert.match(root.querySelector(".phone-app-grid").innerHTML, /data-phone-app="reddit"/);
  assert.match(root.querySelector(".phone-app-grid").innerHTML, /Reddit/);
});

test("Terrarium Tycoon is listed under Games / Co-Op and installs onto the home grid", () => {
  const { phone, root, state, listeners } = buildPhone();
  assert.deepEqual([...state.phoneWorkspace.installedApps], []);
  phone.open();
  phone.openApp("astore");
  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "apps" })));
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-astore-install="terrarium-tycoon"/);
  assert.match(markup, /Terrarium Tycoon/);
  assert.match(markup, /Co-Op/);
  assert.match(markup, /Games/);

  listeners.root.click(click(targetFor("[data-astore-install]", { astoreInstall: "terrarium-tycoon" })));
  assert.deepEqual([...state.phoneWorkspace.installedApps], ["terrarium-tycoon"]);
  assert.match(root.querySelector(".phone-app-grid").innerHTML, /data-phone-app="terrarium-tycoon"/);
  assert.match(root.querySelector(".phone-app-grid").innerHTML, /Terrarium Tycoon/);
});

test("Terrarium Tycoon opens the co-op greenhouse with canvas, dock, and event log", async () => {
  const { phone, root, state, listeners } = buildPhone();
  state.phoneWorkspace.installedApps = ["terrarium-tycoon"];
  phone.open();
  phone.openApp("terrarium-tycoon");
  await new Promise((resolve) => setTimeout(resolve, 0));
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Terrarium Tycoon/);
  assert.match(markup, /data-terrarium-canvas/);
  assert.match(markup, /data-terrarium-action="water"/);
  assert.match(markup, /data-terrarium-action="ping_partner"/);
  assert.match(markup, /Ping Theo/);
  assert.match(markup, /Fern #1/);

  listeners.root.click(click(targetFor("[data-terrarium-tab]", { terrariumTab: "plant" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-terrarium-action="plant_seed"/);

  listeners.root.click(click(targetFor("[data-terrarium-tab]", { terrariumTab: "log" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /You planted Fern #1/);
});

test("search finds aChess by name and Games category", () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("astore");
  const searchTarget = targetFor("[data-astore-search]", {});
  searchTarget.value = "chess";
  listeners.root.input({ target: searchTarget });
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Search results/);
  assert.match(markup, /aChess/);
});

test("search filters app names and app rows open the detail sheet", () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("astore");
  const searchTarget = targetFor("[data-astore-search]", {});
  searchTarget.value = "mail";
  listeners.root.input({ target: searchTarget });
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Search results/);
  assert.match(markup, /aEmail/);
  assert.doesNotMatch(markup, /aKea/);
  assert.doesNotMatch(markup, /aCash|Ember Weave Rug/);

  listeners.root.click(click(targetFor("[data-astore-item]", { astoreItem: "builtin-aemail" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /astore-sheet/);
  assert.match(markup, /aEmail/);
  assert.match(markup, /Built-in app/);
  assert.match(markup, /Social/);
  assert.doesNotMatch(markup, /aCash/);
});

test("built-in app OPEN buttons open the phone app", () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("astore");
  const openTarget = targetFor("[data-astore-item] [data-phone-app]", { phoneApp: "wallet" });
  listeners.root.click(click(openTarget));
  assert.equal(phone.currentApp(), "wallet");
});

test("published aStore products appear in Today, Apps, Owned, and the product sheet", () => {
  const { phone, root, state, listeners } = buildPhone();
  state.phoneWorkspace.astoreProducts = [{
    id: "product-quiet-timer", slug: "quiet-timer", title: "Quiet Timer",
    description: "A tiny focus timer.", category: "Utilities", categoryKey: "utilities",
    url: "/apps/test/quiet-timer/", priceAl: 0, createdAt: "2026-11-28T10:00:00.000Z",
  }];
  phone.open();
  phone.openApp("astore");
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Made by me · not installed/);
  assert.match(markup, /Quiet Timer/);
  assert.match(markup, /href="\/apps\/test\/quiet-timer\/"/);
  assert.match(markup, /Not installed/);
  assert.doesNotMatch(markup, /Published product/);

  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "owned" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /My listings · not installed/);
  assert.match(markup, /Quiet Timer/);
  assert.doesNotMatch(markup, /INSTALLED/);

  listeners.root.click(click(targetFor("[data-astore-item]", { astoreItem: "product-quiet-timer" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Not installed/);
  assert.match(markup, /not installed on the phone/);
  assert.match(markup, /Open product page/);
  assert.match(markup, /href="\/apps\/test\/quiet-timer\/"/);
});

test("agent-created aStore apps stay uninstalled and render a vector icon", () => {
  const { phone, root, state, listeners } = buildPhone();
  const iconSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="128" cy="128" r="120"/></svg>';
  state.phoneWorkspace.installedApps = ["product-quiet-timer", "quiet-timer", "akea"];
  state.phoneWorkspace.astoreProducts = [{
    id: "product-quiet-timer", slug: "quiet-timer", title: "Quiet Timer",
    description: "A tiny focus timer.", category: "Utilities", categoryKey: "utilities",
    url: "/apps/test/quiet-timer/", priceAl: 0, iconSvg,
    createdAt: "2026-11-28T10:00:00.000Z",
  }];
  phone.open();
  phone.openApp("astore");
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data:image\/svg\+xml;utf8,/);
  assert.match(markup, /astore-icon-img/);
  assert.match(markup, /Not installed/);
  assert.ok(!state.phoneWorkspace.installedApps.includes("product-quiet-timer"),
    "product ids must not stay in installedApps");
  assert.ok(!state.phoneWorkspace.installedApps.includes("quiet-timer"),
    "product slugs must not stay in installedApps");
  assert.ok(state.phoneWorkspace.installedApps.includes("akea"),
    "real store installs must be preserved");
  listeners.root.click(click(targetFor("[data-astore-tab]", { astoreTab: "owned" })));
  const owned = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(owned, /My listings · not installed/);
  assert.match(owned, /Quiet Timer/);
  assert.match(owned, /Not installed/);
  assert.doesNotMatch(owned, /Quiet Timer[\s\S]*INSTALLED/);
});

