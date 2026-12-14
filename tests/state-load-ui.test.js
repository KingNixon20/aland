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
    selectionStart: null,
    querySelector(selector) {
      if (!children.has(selector)) children.set(selector, makeElement());
      return children.get(selector);
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

// Boots the real app.js against a seeded localStorage blob so loadState()'s
// normalization can be asserted: the rolling conversation summary must survive
// a reload with its signature intact, and the Album must apply its retention
// cap to whatever the previous session saved.
function buildApp(options = {}) {
  const overlayRoot = makeElement();
  const listeners = { root: {}, window: {}, document: {} };
  const document = {
    activeElement: null,
    documentElement: { dataset: {}, style: {} },
    querySelector(selector) {
      if (selector === "#overlay-root") return overlayRoot;
      const node = makeElement();
      // render() walks up from #room-area to the shell; give every node a
      // closest() so the boot-time render() does not throw in the sandbox.
      node.closest = () => node;
      return node;
    },
    querySelectorAll() { return []; },
    createElement: () => makeElement(),
    contains() { return false; },
    addEventListener(type, handler) { listeners.document[type] = handler; },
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
      ...(options.conversationSummary !== undefined ? { conversationSummary: options.conversationSummary } : {}),
    },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 } },
    messages: [], aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [],
    room: { items: [] },
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null, installedApps: options.installedApps || [],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [], astoreProducts: options.astoreProducts || [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: options.albumPhotos || [],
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
    // app.js boots from defaults; auth keys the cache per account. Seed the
    // account-scoped slot and rehydrate through loadState("test") so the
    // loader's normalization is what the assertions see.
    localStorage: {
      getItem: (key) => (key === "aland.state.v1:test" || key === "aland.state.v1" ? JSON.stringify(state) : null),
      setItem() {
        // Simulates a browser whose localStorage cache is already full.
        if (options.failSetItem) throw new Error("quota exceeded");
      },
      removeItem() {},
    },
    navigator: { language: "en-US", mediaDevices: null },
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    history: { state: null, pushState(next) { this.state = next; }, back() {} },
    document,
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character])),
    icon: () => "",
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
  // Hydrate the signed-in account's cache the same way auth.js does.
  vm.runInContext("state = loadState(\"test\")", context);
  return {
    context,
    loadedSummary: () => vm.runInContext("state.agent.conversationSummary", context),
    loadedAlbum: () => vm.runInContext("state.phoneWorkspace.albumPhotos", context),
    loadedInstalledApps: () => vm.runInContext("state.phoneWorkspace.installedApps", context),
    loadedProducts: () => vm.runInContext("state.phoneWorkspace.astoreProducts", context),
  };
}

test("loadState keeps the rolling summary signature so reuse survives a reload", () => {
  const { loadedSummary } = buildApp({
    conversationSummary: {
      text: "- human: we planned the shop restock",
      count: 12,
      signature: "12:m-11",
      at: "2026-11-29T01:00:00Z",
    },
  });
  const loaded = loadedSummary();
  assert.equal(loaded.signature, "12:m-11", "the signature must survive the loader");
  assert.equal(loaded.count, 12);
  assert.match(loaded.text, /shop restock/);
});

test("an unsigned summary from an older build still loads unsigned so it is rebuilt on sight", () => {
  const { loadedSummary } = buildApp({
    conversationSummary: {
      text: "- human: stale blob",
      count: 3,
      at: "2026-11-29T01:00:00Z",
    },
  });
  const loaded = loadedSummary();
  assert.equal(loaded.signature, "", "unsigned summaries stay unsigned for the rebuild-on-sight path");
  assert.equal(loaded.count, 3);
});

test("the Album keeps up to 100 photos and drops the oldest beyond that", () => {
  const seeded = Array.from({ length: 120 }, (_, index) => ({
    id: `photo-${index + 1}`,
    dataUrl: "data:image/png;base64,AAAA",
    title: `Photo ${index + 1}`,
    at: new Date(2026, 2, 1, 12, index).toISOString(),
  }));
  const { loadedAlbum } = buildApp({ albumPhotos: seeded });
  const photos = loadedAlbum();
  assert.equal(photos.length, 100, "the retention cap is 100 photos");
  assert.equal(photos[0].id, "photo-21", "the oldest 20 rolled off");
  assert.equal(photos[photos.length - 1].id, "photo-120", "the newest photos are kept in order");
});

test("file-backed album entries keep their reference and cost no state budget", () => {
  const seeded = Array.from({ length: 120 }, (_, index) => ({
    id: `photo-${index + 1}`,
    file: `shot-${index + 1}.png`,
    title: `Photo ${index + 1}`,
    at: new Date(2026, 2, 1, 12, index).toISOString(),
  }));
  const { loadedAlbum } = buildApp({ albumPhotos: seeded });
  const photos = loadedAlbum();
  assert.equal(photos.length, 100, "the count cap applies the same way");
  assert.equal(photos[0].src, "/api/images/shot-21.png", "references resolve to /api/images");
  assert.equal(photos[photos.length - 1].src, "/api/images/shot-120.png");
  assert.equal(photos[0].dataUrl, undefined, "no image bytes live in the state payload");
});

test("a full localStorage cache never breaks saveState", () => {
  const { context } = buildApp({ failSetItem: true });
  assert.doesNotThrow(() => vm.runInContext("saveState()", context),
    "the server copy is the durable one; a full cache must not break a save");
});

test("agent-created aStore apps load uninstalled and keep a vector icon", () => {
  const iconSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256"/></svg>';
  const { loadedInstalledApps, loadedProducts } = buildApp({
    installedApps: ["akea", "product-quiet-timer", "quiet-timer"],
    astoreProducts: [{
      id: "product-quiet-timer", slug: "quiet-timer", title: "Quiet Timer",
      description: "A tiny focus timer.", category: "Utilities", categoryKey: "utilities",
      url: "/apps/test/quiet-timer/", priceAl: 0, iconSvg,
      createdAt: "2026-11-28T10:00:00.000Z",
    }],
  });
  const installed = loadedInstalledApps();
  assert.deepEqual([...installed], ["akea"], "product ids and slugs must not load as installed");
  const products = loadedProducts();
  assert.equal(products.length, 1);
  assert.equal(products[0].iconSvg, iconSvg);
  assert.ok(products[0].iconSvgDataUri.startsWith("data:image/svg+xml;utf8,"));
});

test("astoreCreateProduct rejects a non-SVG icon before it builds the app", async () => {
  const { context } = buildApp();
  const result = await vm.runInContext(
    `window.ALandHost.astoreCreateProduct({ title: "Quiet Timer", icon_svg: "not svg" })`,
    context,
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /icon_svg must start with <svg/);
});

test("astoreCreateProduct keeps the listing uninstalled and stores the vector icon", async () => {
  const iconSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="128" cy="128" r="120"/></svg>';
  const { context } = buildApp();
  vm.runInContext(`
    window.__fetchCalls = [];
    window.fetch = async (url, options = {}) => {
      window.__fetchCalls.push(String(url));
      return {
        ok: true,
        json: async () => ({ ok: true, site: { public_url: "/apps/test/quiet-timer/" }, verification: { ok: true } }),
      };
    };
  `, context);
  const result = await vm.runInContext(
    `window.ALandHost.astoreCreateProduct({
      title: "Quiet Timer",
      description: "A tiny focus timer.",
      category: "utilities",
      icon_svg: ${JSON.stringify(iconSvg)},
    })`,
    context,
  );
  assert.equal(result.ok, true);
  assert.equal(result.installed, false, "agent-created apps must not be auto-installed");
  assert.equal(result.product.iconSvg, iconSvg);
  assert.ok(result.product.iconSvgDataUri.startsWith("data:image/svg+xml;utf8,"));
  const installed = vm.runInContext("state.phoneWorkspace.installedApps", context);
  assert.deepEqual([...installed], [], "create must leave the home screen install list empty");
});
