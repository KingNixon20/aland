const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const RoomSchema = require("../room-schema.js");
const AKea = require("../akea.js");
const Traits = require("../traits.js");

function makeElement() {
  const classes = new Set();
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
    setAttribute() {},
    getAttribute() { return null; },
    removeAttribute() {},
    toggleAttribute() {},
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
    querySelector() { return makeElement(); },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

function buildApp(options = {}) {
  const overlayRoot = makeElement();
  const toastNode = makeElement();
  const nodes = new Map([["#overlay-root", overlayRoot], ["#toast", toastNode]]);
  let savedBlob = null;
  const listeners = { root: {}, window: {}, document: {} };
  const on = (store) => (type, handler) => {
    if (!store[type]) store[type] = [];
    store[type].push(handler);
  };
  const document = {
    activeElement: null,
    documentElement: { dataset: {}, style: {} },
    querySelector(selector) {
      if (!nodes.has(selector)) {
        const node = makeElement();
        // render() walks up from #room-area to the shell; give every node a
        // closest() so the boot-time render() does not throw in the sandbox.
        node.closest = () => node;
        nodes.set(selector, node);
      }
      return nodes.get(selector);
    },
    querySelectorAll() { return []; },
    createElement: () => makeElement(),
    contains: () => false,
    addEventListener: on(listeners.document),
  };
  const state = {
    userId: "test",
    threadId: "default",
    agent: {
      name: "Theo", status: "AWAKE", level: 3, xp: 40, xpToNextLevel: 100,
      walletBalance: 0, cashBalance: 0, traits: [], talents: [], collections: [],
      currentGoal: null, goals: [], outreachCount: 0, lastActiveAt: null,
      lastConsolidationAt: null, lastConsolidationSignature: "", lastOutreachPromptAt: null,
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: { paused: false, tickCount: options.tickCount ?? 12, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 } },
    messages: options.messages || [],
    aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [], agentNotes: [],
    room: { items: [] },
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null, installedApps: [],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [], astoreProducts: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: { totalTokens: 0 },
    achievements: options.achievements || { unlocked: {}, stats: {} },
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
    localStorage: {
      getItem: (key) => (key === "aland.state.v1:test" || key === "aland.state.v1" ? JSON.stringify(state) : null),
      setItem(key, value) {
        if (key !== "aland.state.v1:test" && key !== "aland.state.v1") return;
        try { savedBlob = JSON.parse(value); } catch { /* keep the last good blob */ }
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
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    formatAL: (value) => String(value ?? 0),
    formatCash: (value) => String(value ?? 0),
    saveState() {},
    render() {},
    roomStateOf: () => state.agent.status,
    ALandRoomSchema: RoomSchema,
    ALandAKea: AKea,
    ALandTraits: Traits,
  };
  context.window = context;
  context.addEventListener = on(listeners.window);
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "achievements.js"), "utf8"), context, { filename: "achievements.js" });
  // app.js boots with render() → syncAchievements(), so unlock side effects
  // (toast + journal + persisted state) land while the script is evaluated.
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), context, { filename: "app.js" });
  vm.runInContext('state = loadState("test"); render();', context);
  return {
    context,
    overlayRoot,
    toastNode,
    state,
    listeners,
    saved: () => savedBlob,
  };
}

function clickLevelLine(harness) {
  const handlers = harness.listeners.document.click || [];
  assert.ok(handlers.length > 0, "the document click handler must be registered");
  const target = {
    matches: () => false,
    closest: (selector) => (selector === ".level-line" ? makeElement() : null),
  };
  for (const handler of handlers) handler({ target });
}

function noonIso() {
  return new Date(2026, 2, 1, 12).toISOString();
}

test("clicking the level line opens the achievements page", () => {
  const harness = buildApp();
  clickLevelLine(harness);
  const html = harness.overlayRoot.innerHTML;
  assert.match(html, /class="overlay"/);
  assert.match(html, />Achievements</);
  assert.match(html, /MILESTONES &amp; BADGES/);
  assert.match(html, /class="ach-grid"/);
});

test("the badge grid shows unlocked and greyed-out locked achievements", () => {
  const at = noonIso();
  const harness = buildApp({
    messages: [{ id: "u1", role: "user", text: "hello there", createdAt: at }],
    achievements: {
      unlocked: { first_words: { at } },
      stats: {},
    },
  });
  harness.context.showAchievements();
  const html = harness.overlayRoot.innerHTML;
  assert.match(html, /ach-item is-unlocked[^>]*data-ach="first_words"/);
  assert.match(html, /ach-item is-locked[^>]*data-ach="thousand_texts"/);
  // Locked badges stay visible in the grid with live progress, not hidden.
  const lockedSlice = html.slice(html.indexOf('data-ach="thousand_texts"'));
  assert.match(lockedSlice.slice(0, 700), /1\/1000/);
  assert.match(html, /tier-prism/);
  assert.match(html, /of \d+ unlocked/);
});

test("unlocking a badge toasts, journals to aLog, and pays 50 aCash", () => {
  const harness = buildApp({
    messages: [{ id: "u1", role: "user", text: "first!", createdAt: noonIso() }],
    tickCount: 0,
  });
  // Boot render() already evaluated: First Words is earned by the seeded text.
  const saved = harness.saved();
  assert.ok(saved, "saveState should have persisted the unlock");
  assert.ok(saved.achievements.unlocked.first_words, "First Words should be unlocked");
  assert.equal(saved.agent.cashBalance, 50, "each unlock pays 50 aCash");
  assert.equal(saved.aLog.length, 1);
  assert.match(saved.aLog[0].summary, /Achievement unlocked: First Words \(\+50 aCash\)/);
  assert.match(harness.toastNode.textContent, /Achievement unlocked: First Words/);
  assert.match(harness.toastNode.textContent, /\+50 aCash/);
  // A later sync must not re-earn, re-pay, or re-toast the same badge.
  assert.equal(harness.context.syncAchievements().length, 0);
  assert.equal(harness.saved().agent.cashBalance, 50, "no double payout");
  assert.equal(harness.toastNode.textContent.match(/Achievement unlocked/g).length, 1);
});

test("a batch of unlocks pays 50 aCash per badge", () => {
  // One text + one heartbeat earns First Words and First Pulse together.
  const harness = buildApp({
    messages: [{ id: "u1", role: "user", text: "first!", createdAt: noonIso() }],
    tickCount: 1,
  });
  const saved = harness.saved();
  assert.ok(saved.achievements.unlocked.first_words);
  assert.ok(saved.achievements.unlocked.first_pulse);
  assert.equal(saved.agent.cashBalance, 100, "two badges = 2 × 50 aCash");
  assert.match(harness.toastNode.textContent, /\+100 aCash/);
});

test("every catalog entry renders as a badge in the grid", () => {
  const harness = buildApp();
  harness.context.showAchievements();
  const html = harness.overlayRoot.innerHTML;
  for (const entry of harness.context.ALandAchievements.LIST) {
    assert.ok(html.includes(`data-ach="${entry.id}"`), `missing badge for ${entry.id}`);
    assert.ok(html.includes(entry.title), `missing title for ${entry.id}`);
  }
});

function confettiElement(tag = "div") {
  const children = [];
  const attrs = new Map();
  const styles = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    className: "",
    children,
    parentElement: null,
    get childElementCount() { return children.length; },
    style: {
      left: "",
      setProperty(name, value) { styles.set(name, String(value)); },
      getPropertyValue(name) { return styles.get(name) || ""; },
      removeProperty(name) { styles.delete(name); },
    },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    removeAttribute(name) { attrs.delete(name); },
    classList: {
      add(...names) { el.className = [...new Set([...el.className.split(/\s+/).filter(Boolean), ...names])].join(" "); },
      remove(...names) {
        const drop = new Set(names);
        el.className = el.className.split(/\s+/).filter((name) => name && !drop.has(name)).join(" ");
      },
      contains(name) { return el.className.split(/\s+/).includes(name); },
    },
    appendChild(child) {
      child.parentElement = el;
      children.push(child);
      return child;
    },
    replaceChildren(...next) {
      children.length = 0;
      for (const child of next) {
        child.parentElement = el;
        children.push(child);
      }
    },
    remove() {
      if (!el.parentElement) return;
      const list = el.parentElement.children;
      const index = list.indexOf(el);
      if (index >= 0) list.splice(index, 1);
      el.parentElement = null;
    },
    querySelector(selector) {
      for (const child of children) {
        if (selector.includes("confetti-layer") && String(child.className || "").includes("confetti-layer")) return child;
        if (selector.includes("confetti-bit") && String(child.className || "").includes("confetti-bit")) return child;
      }
      return null;
    },
    querySelectorAll() { return []; },
  };
  return el;
}

function loadConfettiHelper() {
  const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const start = source.indexOf("// ---- Achievement confetti");
  assert.ok(start >= 0, "app.js must define the achievement confetti helper");
  const end = source.indexOf("// ---- Home visit", start);
  assert.ok(end > start, "confetti helper must be a self-contained block");
  const shell = confettiElement();
  const timers = [];
  const context = {
    console, Date, Math, Number, String, Array, Object,
    document: {
      querySelector(selector) {
        if (selector === ".app-shell" || selector === "#app" || selector === "body") return shell;
        return null;
      },
      createElement(tag) { return confettiElement(tag); },
      body: shell,
    },
    window: null,
    matchMedia: () => ({ matches: false }),
    // Keep cleanup timers pending so the bits are still on the shell for asserts.
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(source.slice(start, end), context, { filename: "confetti-snippet.js" });
  return { context, shell, timers };
}

test("celebrateConfetti rains bits over the homescreen shell", () => {
  const { context, shell } = loadConfettiHelper();
  const spawned = vm.runInContext('celebrateConfetti({ count: 20, durationMs: 1000 })', context);
  assert.equal(spawned, 20);
  const layer = shell.querySelector(".confetti-layer");
  assert.ok(layer, "a confetti layer is mounted on the home shell");
  assert.equal(layer.getAttribute("aria-hidden"), "true");
  assert.equal(layer.childElementCount, 20, "every confetti bit lands in the layer");
  assert.ok(layer.children.every((bit) => bit.className === "confetti-bit"));
  assert.ok(layer.children.every((bit) => bit.style.getPropertyValue("--confetti-color")));
  assert.ok(layer.children.every((bit) => bit.style.getPropertyValue("--confetti-duration")));

  context.matchMedia = () => ({ matches: true });
  assert.equal(vm.runInContext('celebrateConfetti({ count: 12 })', context), 0, "reduced motion skips the rain");
});

test("unlocking a badge also drops confetti", () => {
  const harness = buildApp({
    messages: [{ id: "u1", role: "user", text: "first!", createdAt: noonIso() }],
    tickCount: 0,
  });
  const spy = [];
  harness.context.celebrateConfetti = (options) => { spy.push(options); return 42; };
  // Drop the already-earned badge so syncAchievements takes the fresh-unlock path.
  vm.runInContext("delete state.achievements.unlocked.first_words", harness.context);
  harness.context.syncAchievements();
  assert.equal(spy.length, 1, "the confetti celebration fires on unlock");
  assert.ok(spy[0] && spy[0].count >= 42);
});
