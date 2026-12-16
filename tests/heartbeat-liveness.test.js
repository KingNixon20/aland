/* Heartbeat liveness: the beat must survive long tool turns, unlock side
 * effects, and storage failures. A regression here reads as "tick stopped
 * happening" in the live app, so these probe the real app.js + agent.js
 * environment (the real render/saveState run inside tick()'s finally). */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const RoomSchema = require("../room-schema.js");
const AKea = require("../akea.js");
const Traits = require("../traits.js");
const Lifecycle = require("../lifecycle.js");
const MCP = require("../mcp.js");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jsonResponse = (payload) => ({ ok: true, status: 200, async json() { return payload; } });

function makeElement() {
  const classes = new Set();
  return {
    innerHTML: "", textContent: "", value: "", className: "", hidden: false,
    scrollTop: 0, scrollHeight: 0, offsetWidth: 320, offsetHeight: 640,
    offsetLeft: 0, offsetTop: 0, offsetParent: null, dataset: {},
    style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ""; } },
    classList: {
      add(...n) { n.forEach((x) => classes.add(x)); },
      remove(...n) { n.forEach((x) => classes.delete(x)); },
      toggle() {}, contains: (x) => classes.has(x),
    },
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {}, toggleAttribute() {},
    addEventListener() {}, appendChild() {}, focus() {}, blur() {}, contains() { return false; },
    closest() { return null; }, matches() { return false; }, remove() {}, replaceChildren() {},
    setSelectionRange() {}, selectionStart: null,
    querySelector() { return makeElement(); }, querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

function buildCombined(options = {}) {
  const overlayRoot = makeElement();
  const nodes = new Map([["#overlay-root", overlayRoot]]);
  const traces = [];
  let savedBlob = null;
  let failSaves = false;
  const listeners = { window: {}, document: {} };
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
        node.closest = () => node;
        nodes.set(selector, node);
      }
      return nodes.get(selector);
    },
    querySelectorAll() { return []; },
    createElement: () => makeElement(),
    contains: () => false,
    addEventListener: on(listeners.document),
    hidden: false,
  };
  const now = new Date().toISOString();
  // Mutable clock: `advanceClock` slides Date.now() forward without waiting, so
  // stall windows (BUSY_STALL_MS) can expire inside a test run.
  let clockOffset = 0;
  const NativeDate = Date;
  function DateShim(...args) {
    if (!args.length) return new NativeDate(NativeDate.now() + clockOffset);
    return new NativeDate(...args);
  }
  DateShim.now = () => NativeDate.now() + clockOffset;
  DateShim.parse = NativeDate.parse;
  DateShim.UTC = NativeDate.UTC;
  DateShim.prototype = NativeDate.prototype;
  const stateSeed = {
    userId: "test", threadId: "default",
    agent: {
      name: "Theo", status: "AWAKE", level: 3, xp: 0, xpToNextLevel: 100,
      walletBalance: 100, cashBalance: 0, traits: [], talents: [], collections: [],
      currentGoal: null, goals: [], outreachCount: 0, lastActiveAt: now,
      lastConsolidationAt: null, lastConsolidationSignature: "", lastOutreachPromptAt: null,
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: {
      paused: false, tickCount: 0, skippedTicks: 0,
      intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 }, lastTickAt: null,
    },
    messages: options.messages || [{
      id: "user-1", role: "user", text: "build me a tiny page",
      createdAt: now, status: "QUEUED", attempts: 0, retryAt: 0,
    }],
    memories: [], aLog: [], traceLog: [], inbox: [], visitMessages: [], agentNotes: [],
    room: {
      moodLighting: "DAYLIGHT_SOFT", lampOn: true, wallColor: "#222227",
      floorColor: "#141417", floorTexture: "POLISHED", lightColor: "#ffd29d",
      ambientColor: null, items: [],
    },
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], messagesReadAt: {},
      calendarEvents: [], liveState: "", liveStateUpdatedAt: null, installedApps: ["akea"],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [], astoreProducts: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: { totalTokens: 0, totalSpent: 0, calls: 0, cachedTokens: 0, uncachedPromptTokens: 0, accounting: "provider" },
    achievements: { unlocked: {}, stats: {} },
    abayOrders: [], codeChat: [],
  };
  const responses = [
    options.firstResponse !== undefined ? options.firstResponse : JSON.stringify({ reply: "done" }),
    ...(options.responses || []),
  ];
  let chatCalls = 0;
  const context = {
    console, Date: DateShim, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    clearTimeout, AbortController,
    setTimeout: (fn, ms) => {
      // fastTimers compresses multi-second timeouts (tool-call bound, busy
      // watchdog, sync bound) so stall-recovery paths can run in milliseconds.
      const delay = options.fastTimers && ms >= 15000 ? 30 : ms;
      const timer = setTimeout(fn, delay);
      if (timer && typeof timer.unref === "function") timer.unref();
      return timer;
    },
    matchMedia: () => ({ matches: false }),
    MutationObserver: class MutationObserver { observe() {} disconnect() {} },
    async fetch(url, init) {
      const value = String(url);
      if (value.includes("/api/provider")) {
        return jsonResponse({ configured: true, provider: "fake", label: "Fake", model: "fake-model" });
      }
      if (value.includes("/api/abay/orders") && options.hangAbay) {
        return new Promise(() => {});
      }
      if (value.includes("/api/chat")) {
        if (options.hangFirstChat && chatCalls === 0) {
          chatCalls += 1;
          return new Promise(() => {});
        }
        if (options.slowChatMs) await wait(options.slowChatMs);
        const entry = responses[Math.min(chatCalls, responses.length - 1)];
        chatCalls += 1;
        const text = typeof entry === "string" ? entry : (entry?.text || "");
        const toolCalls = entry && typeof entry === "object" ? entry.toolCalls : undefined;
        return jsonResponse({ text, ...(toolCalls ? { toolCalls } : {}), usage: { prompt: 10, completion: 5, total: 15 } });
      }
      return jsonResponse({});
    },
    localStorage: {
      getItem: (key) => (key === "aland.state.v1:test" || key === "aland.state.v1" ? JSON.stringify(stateSeed) : null),
      setItem(key, value) {
        if (key !== "aland.state.v1:test" && key !== "aland.state.v1") return;
        if (failSaves) throw new Error("quota exceeded");
        try { savedBlob = JSON.parse(value); } catch { /* keep last */ }
      },
      removeItem() {},
    },
    navigator: { language: "en-US", mediaDevices: null },
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    history: { state: null, pushState(next) { this.state = next; }, back() {} },
    document,
    location: { origin: "https://aland.test" },
    ALandLifecycle: Lifecycle,
    ALandMCP: MCP,
    ALandRoomSchema: RoomSchema,
    ALandAKea: AKea,
    ALandTraits: Traits,
    ALandPhoneMessages: { list: () => ({ ok: true, threads: [] }), read: () => ({ ok: true }), send: () => ({ ok: true }) },
    ALandTextGuard: { sanitizeUserFacingText: (t) => String(t || "").trim() },
    ALandTrace: { push: (entry) => traces.push(entry), changed() {} },
    ALandBilling: { charge: (tokens) => ({ billable: tokens, total: tokens, cost: 0 }) },
    ALandHost: {
      chatMessageId: () => `agent-${Math.random().toString(16).slice(2)}`,
      normalizeChatMessage: (message) => message,
      getAkeaState: () => ({ installed: true, currency: "aCash", balance: 200, items: [] }),
      buyAkeaItem: async () => ({ ok: true }),
      decorateAkeaItem: async () => ({ ok: true }),
      setPhoneWallpaper: async () => ({ ok: true }),
      downloadImage: async () => ({ ok: true }),
      setAgentStatus(next) {
        const changed = stateSeed.agent.status !== next;
        stateSeed.agent.status = next;
        if (changed) {
          try {
            context.dispatchEvent(new CustomEvent("aland:state-change", { detail: { state: next } }));
          } catch { /* ignore */ }
        }
      },
      requestHeartbeat() {},
    },
  };
  context.window = context;
  context.globalThis = context;
  context.addEventListener = on(listeners.window);
  context.dispatchEvent = (event) => {
    for (const listener of listeners.window[event.type] || []) listener(event);
    for (const listener of listeners.document[event.type] || []) listener(event);
  };
  vm.createContext(context);
  for (const file of ["achievements.js", "app.js", "agent.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  vm.runInContext('state = loadState("test"); render();', context);
  // app.js replaces window.ALandTrace with its own store; re-wrap `push` so the
  // harness's `traces` array captures every entry the assertions inspect.
  const realPush = context.ALandTrace.push.bind(context.ALandTrace);
  context.ALandTrace.push = (entry) => { traces.push(entry); return realPush(entry); };
  return {
    context,
    traces,
    saved: () => savedBlob,
    failSaves: () => { failSaves = true; },
    advanceClock: (ms) => { clockOffset += ms; },
    listeners,
  };
}

function tickStarts(traces) {
  return traces.filter((entry) => /^Heartbeat #\d+/.test(entry.title || ""));
}

test("the beat survives a multi-step webapp tool turn in the real app shell", async () => {
  const toolCall = {
    id: "c1", type: "function",
    function: { name: "webapp_scaffold", arguments: JSON.stringify({ slug: "probe-app", title: "Probe" }) },
  };
  const { context, saved } = buildCombined({
    firstResponse: { text: "", toolCalls: [toolCall] },
    responses: [JSON.stringify({ reply: "Built it." })],
    slowChatMs: 150,
  });
  await wait(40);
  context.ALandHeartbeat.tick();
  await wait(50);
  context.ALandHeartbeat.request(0); // mid-turn: must defer, not kill the chain
  await wait(900);
  const status = context.ALandHeartbeat.status();
  assert.equal(status.busy, false, "turn should have finished");
  const next = Date.parse(status.nextTickAt || "");
  assert.ok(Number.isFinite(next) && next > Date.now() - 80,
    `chain must be armed after the turn, nextTickAt=${status.nextTickAt}`);
  const logBefore = tickStarts((saved() && saved().traceLog) || []).length;
  context.ALandHeartbeat.request(0);
  await wait(250);
  const realLog = tickStarts((saved() && saved().traceLog) || []);
  assert.ok(realLog.length > logBefore,
    `a tick after the turn must run (chain alive) before=${logBefore} after=${realLog.length}`);
});

test("achievement unlock side effects cannot swallow the reschedule", async () => {
  // 1000 texts => batch unlock at the first render inside tick()'s finally.
  const messages = [];
  for (let i = 0; i < 1000; i += 1) {
    messages.push({
      id: `u${i}`, role: "user", text: `ping ${i}`,
      createdAt: new Date(2026, 0, 1 + (i % 3), 12, i % 60).toISOString(),
      status: "READ", attempts: 0, retryAt: 0,
    });
  }
  const { context } = buildCombined({
    messages,
    firstResponse: JSON.stringify({ reply: "hi" }),
  });
  await wait(40);
  context.ALandHeartbeat.tick();
  await wait(500);
  const status = context.ALandHeartbeat.status();
  assert.equal(status.busy, false, "turn should have finished");
  const next = Date.parse(status.nextTickAt || "");
  assert.ok(Number.isFinite(next) && next > Date.now() - 80,
    `chain must be armed despite unlock side effects, nextTickAt=${status.nextTickAt}`);
});

test("a failing saveState cannot kill the heartbeat chain", async () => {
  const { context, failSaves } = buildCombined({ messages: [] });
  await wait(40);
  failSaves();
  // scheduleNext must arm the beat before persisting — persistence is best-effort.
  context.ALandHeartbeat.scheduleNext();
  const before = context.ALandHeartbeat.status().tickCount;
  context.ALandHeartbeat.request(0);
  await wait(250);
  const status = context.ALandHeartbeat.status();
  assert.ok(status.tickCount > before,
    "the tick must still run when localStorage throws");
  const next = Date.parse(status.nextTickAt || "");
  assert.ok(Number.isFinite(next) && next > Date.now() - 80,
    `the beat must stay armed when persistence fails, nextTickAt=${status.nextTickAt}`);
});

test("wake reclaims a stalled turn even when the watchdog timer never fired", async () => {
  // Browser timer throttling freezes the watchdog's setTimeout along with the
  // turn: the wall clock, not the timer, must decide on wake.
  const { context, traces, advanceClock } = buildCombined({
    hangFirstChat: true,
    messages: [{
      id: "user-1", role: "user", text: "build me a tiny page",
      createdAt: new Date().toISOString(), status: "QUEUED", attempts: 0, retryAt: 0,
    }],
  });
  await wait(40);
  context.ALandHeartbeat.tick();
  await wait(60);
  assert.equal(context.ALandHeartbeat.status().busy, true, "the turn should be holding the beat");
  // Slide the wall clock past the stall window without letting timers fire.
  advanceClock(13 * 60 * 1000);
  const stallsBefore = traces.filter((entry) => entry.title === "Tool turn stalled").length;
  context.dispatchEvent({ type: "visibilitychange" });
  await wait(80);
  const stallsAfter = traces.filter((entry) => entry.title === "Tool turn stalled").length;
  assert.equal(stallsAfter, stallsBefore + 1,
    "the wake must reclaim the stalled turn immediately (timer-independent)");
  const ticks = traces.filter((entry) => /^Heartbeat #/.test(entry.title || ""));
  assert.ok(ticks.length >= 2,
    `the wake must fire the overdue beat (got ${ticks.length} tick starts)`);
});

test("a queued Tick now runs the beat as soon as the turn finishes", async () => {
  const { context, traces } = buildCombined({
    firstResponse: JSON.stringify({ reply: "done" }),
    slowChatMs: 150,
    messages: [{
      id: "user-1", role: "user", text: "hello",
      createdAt: new Date().toISOString(), status: "QUEUED", attempts: 0, retryAt: 0,
    }],
  });
  await wait(40);
  context.ALandHeartbeat.tick();
  await wait(40);
  // The Tick now button goes through ALandHost.requestHeartbeat → requestWhenIdle:
  // it queues behind the turn instead of firing into the busy skip.
  context.ALandHost.requestHeartbeat(0);
  assert.equal(context.ALandHeartbeat.status().busy, true, "the turn still holds the beat");
  // The follow-up tick is queued behind the turn and may start a moment after
  // the first turn releases busy. Wait for two beat starts, not just quiet.
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const ticks = traces.filter((entry) => /^Heartbeat #/.test(entry.title || ""));
    if (ticks.length >= 2 && !context.ALandHeartbeat.status().busy) break;
    await wait(25);
  }
  const status = context.ALandHeartbeat.status();
  assert.equal(status.busy, false, `the turn should have finished (busy=${status.busy}, tickCount=${status.tickCount})`);
  const ticks = traces.filter((entry) => /^Heartbeat #/.test(entry.title || ""));
  assert.ok(ticks.length >= 2,
    `the queued tick must run right after the turn (got ${ticks.length} tick starts)`);
  const spam = traces.filter((entry) => /while finishing the previous tick/.test(entry.detail || ""));
  assert.equal(spam.length, 0, "the queued tick must not reintroduce busy-tick spam");
});

test("a hung aBay order sync cannot park the beat", async () => {
  const { context } = buildCombined({
    hangAbay: true,
    fastTimers: true,
    messages: [],
  });
  await wait(40);
  context.ALandHeartbeat.tick();
  // request(0) is async: wait until the beat actually starts (tickCount moves),
  // then until the bounded sync releases it. Server-owned scheduling only
  // records nextTickAt when a beat finishes — it does not arm a local timer.
  const deadline = Date.now() + 2000;
  while (context.ALandHeartbeat.status().tickCount < 1 && Date.now() < deadline) await wait(10);
  while (context.ALandHeartbeat.status().busy && Date.now() < deadline) await wait(20);
  const status = context.ALandHeartbeat.status();
  assert.equal(status.busy, false, "the bounded sync must not hold the beat open");
  assert.ok(status.tickCount >= 1, "the beat must have started");
  const next = Date.parse(status.nextTickAt || "");
  assert.ok(Number.isFinite(next) && next > Date.now() - 80,
    `the beat must record its next slot after a wedged sync, nextTickAt=${status.nextTickAt}`);
});

test("no second turn can start while a tick is inside its pre-busy syncs", async () => {
  const { context, traces } = buildCombined({
    hangAbay: true,
    messages: [],
  });
  await wait(40);
  context.ALandHeartbeat.tick();
  await wait(40);
  assert.equal(context.ALandHeartbeat.status().busy, true,
    "the tick must claim the beat before its sync side-calls");
  // A second kick mid-sync must skip, not start a concurrent turn.
  context.ALandHeartbeat.request(0);
  await wait(40);
  const ticks = traces.filter((entry) => /^Heartbeat #/.test(entry.title || ""));
  assert.equal(ticks.length, 1, "a mid-sync kick must not start a second tick body");
  assert.ok(context.ALandHeartbeat.status().skippedTicks >= 1,
    "the mid-sync kick must be counted as a skipped beat");
});

test("an orphaned turn's late finally cannot clobber the reclaimed chain", async () => {
  // Hung tool + wake-time reclaim: the wake bumps the turn's epoch and re-arms
  // the beat, then the hung promise settles and the zombie turn's finally runs.
  // It must not schedule again (that would stack a second chain) — only the
  // reclaiming side may re-arm.
  let releaseTool = null;
  const toolPromise = new Promise((resolve) => {
    releaseTool = () => resolve({ ok: true, preset: "sand" });
  });
  const { context, traces, advanceClock } = buildCombined({
    firstResponse: {
      text: "",
      toolCalls: [{
        id: "c1", type: "function",
        function: { name: "set_phone_wallpaper", arguments: JSON.stringify({ preset: "sand" }) },
      }],
    },
    responses: [JSON.stringify({ reply: "Wallpaper is set." })],
    slowChatMs: 30,
    messages: [{
      id: "user-1", role: "user", text: "change the wallpaper",
      createdAt: new Date().toISOString(), status: "QUEUED", attempts: 0, retryAt: 0,
    }],
  });
  context.ALandHost.setPhoneWallpaper = () => toolPromise;
  await wait(40);
  context.ALandHeartbeat.tick();
  await wait(80); // model call lands, tool hangs
  assert.equal(context.ALandHeartbeat.status().busy, true, "the hung tool must hold the beat");
  // Wall-clock stall reclaim (the watchdog timer itself stays frozen).
  advanceClock(13 * 60 * 1000);
  context.dispatchEvent({ type: "visibilitychange" });
  await wait(300); // reclaim + the kick-off turn finishes and re-arms
  assert.ok(traces.some((entry) => entry.title === "Tool turn stalled"),
    "the wake must reclaim the stalled turn");
  const afterReclaim = traces.filter((entry) => /^Next heartbeat in/.test(entry.title || "")).length;
  releaseTool();
  await wait(300); // the zombie turn finishes and its finally runs
  const afterZombie = traces.filter((entry) => /^Next heartbeat in/.test(entry.title || "")).length;
  assert.equal(afterZombie, afterReclaim,
    "the orphaned turn's finally must not re-arm the chain the watchdog already armed");
  const status = context.ALandHeartbeat.status();
  const next = Date.parse(status.nextTickAt || "");
  assert.ok(Number.isFinite(next) && next > Date.now() - 80,
    `the reclaimed chain must stay armed, nextTickAt=${status.nextTickAt}`);
});
