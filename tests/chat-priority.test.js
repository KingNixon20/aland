const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Lifecycle = require("../lifecycle.js");
const MCP = require("../mcp.js");
const TextGuard = require("../text-guard.js");
const Preferences = require("../preferences.js");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jsonResponse = (payload) => ({ ok: true, status: 200, async json() { return payload; } });

function createStore(options = {}) {
  const store = {
    entries: options.entries ? [...options.entries] : [],
    state: {
      cooldown: 0,
      daily_count: 0,
      daily_date: new Date().toISOString().slice(0, 10),
      last_decay_at: new Date().toISOString(),
      last_andie_post_at: new Date().toISOString(),
      last_social_at: null,
      config: {},
      ...(options.state || {}),
    },
    appends: [],
    decisions: [],
    writes: [],
  };
  return {
    ...Preferences,
    store,
    async readHeartbeatState() { return { ok: true, state: { ...store.state } }; },
    async writeHeartbeatState(patch) {
      store.writes.push(patch);
      Object.assign(store.state, patch);
      return { ok: true, state: { ...store.state } };
    },
    async readPreferences() { return { ok: true, entries: store.entries }; },
    async appendPreference(entry) { store.appends.push(entry); store.entries.push(entry); return { ok: true }; },
    async decayPreferences() { return { ok: true }; },
    async logDecision(entry) { store.decisions.push(entry); return { ok: true }; },
  };
}

// Drives the real agent.js heartbeat in a VM. The first /api/chat call is the
// desire check (purpose "desire"); every later call is a chat turn whose text
// is taken from chatResponses in order.
async function runScenario(options = {}) {
  const preferences = options.preferences || createStore(options);
  const state = {
    agent: {
      name: "ALander", status: "AWAKE", level: 1, xp: 0, xpToNextLevel: 100,
      walletBalance: 100, cashBalance: 40, lastActiveAt: null, lastOutreachPromptAt: null,
      outreachCount: 0, lastProactiveAt: null, remindedTopics: {},
      currentGoal: null, lastConsolidationAt: null, lastConsolidationSignature: "",
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: { paused: false, tickCount: 0, skippedTicks: 0, intervalsSec: {}, lastTickAt: null },
    messages: options.messages !== undefined ? options.messages : [],
    memories: [], aLog: [],
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null, installedApps: ["akea"],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [], astoreProducts: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    room: {
      moodLighting: "DAYLIGHT_SOFT", lampOn: true, wallColor: "#222227",
      floorColor: "#141417", floorTexture: "POLISHED", lightColor: "#ffd29d",
      ambientColor: null, items: [],
    },
  };
  const traces = [];
  const chatPrompts = [];
  const hostCalls = [];
  const apiCalls = [];
  const desireText = options.desireText === undefined
    ? JSON.stringify({ act: false, action: null, args: {}, intensity: 1, reason: "content", memory_append: null })
    : options.desireText;
  const chatResponses = Array.isArray(options.chatResponses) ? [...options.chatResponses] : [];
  let messageSequence = 0;
  const context = {
    console, Date, Math, JSON, clearTimeout, AbortController,
    setTimeout: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      if (timer && typeof timer.unref === "function") timer.unref();
      return timer;
    },
    async fetch(url, init) {
      const value = String(url);
      apiCalls.push(value);
      if (value.includes("/api/provider")) {
        return jsonResponse({ configured: true, provider: "fake", label: "Fake provider", model: "fake-model" });
      }
      if (value.includes("/api/email/config")) return jsonResponse({ configured: false });
      if (value.includes("/api/chat")) {
        let body = {};
        try { body = JSON.parse(init.body); } catch { body = {}; }
        chatPrompts.push(body);
        if (body.purpose === "desire") {
          if (options.desireDelayMs) await wait(options.desireDelayMs);
          return jsonResponse({ text: desireText, usage: { prompt: 5, completion: 5, total: 10 } });
        }
        const text = chatResponses.length ? chatResponses.shift() : "";
        return jsonResponse({ text, usage: { prompt: 5, completion: 5, total: 15 } });
      }
      return jsonResponse({});
    },
    state, saveState() {}, render() {}, showToast() {},
    document: { addEventListener() {}, hidden: false },
    ALandLifecycle: Lifecycle,
    ALandMCP: MCP,
    ALandTextGuard: TextGuard,
    ALandPreferences: preferences,
    ALandTrace: { push: (entry) => traces.push(entry) },
    ALandBilling: {},
    ALandHost: {
      chatMessageId: () => `agent-${++messageSequence}`,
      normalizeChatMessage: (message, index) => ({
        id: message.id || `message-${index}`,
        role: message.role,
        text: message.text,
        createdAt: message.createdAt,
        status: message.status,
        ...(message.revealAt ? { revealAt: message.revealAt } : {}),
        ...(message.attachment ? { attachment: message.attachment } : {}),
      }),
      andieSearch: async () => ({ ok: true, posts: [{ id: "andie-post-1", title: "A real post", authorName: "Moss", commentCount: 2 }], comments: [] }),
      andiePost: async (args) => {
        hostCalls.push(["andie_post", args]);
        return { ok: true, post: { id: "andie-post-2", title: args.title, community: args.community } };
      },
      getAkeaState: () => ({ installed: true, currency: "aCash", balance: 40, items: [] }),
      abayListOrders: async () => ({ ok: true, purchases: [] }),
      agentNetwork: async () => {
        apiCalls.push("agentNetwork");
        return { ok: true, inbox: [], agents: [], chats: [] };
      },
    },
  };
  context.window = context;
  context.globalThis = context;
  const listeners = {};
  context.addEventListener = (type, listener) => { (listeners[type] = listeners[type] || []).push(listener); };
  context.dispatchEvent = (event) => { for (const listener of listeners[event.type] || []) listener(event); };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "agent.js"), "utf8"), context, { filename: "agent.js" });
  await wait(25);
  if (options.autoTick !== false) context.ALandHeartbeat.tick();
  await wait(options.waitMs || 300);
  return { state, traces, chatPrompts, hostCalls, apiCalls, context, preferences, listeners, chatResponses };
}

function agentReplies(state) {
  return state.messages.filter((message) => message.role === "agent").map((message) => message.text);
}

test("a user message queued while background work runs is answered first", async () => {
  // Start with no pending message so the first tick enters the idle autonomous
  // path (desire check first). The message is then pushed while the desire
  // provider call is in flight, and must be answered before any autonomous
  // work (social moment, autonomous tick) runs.
  const preferences = createStore();
  const scenario = await runScenario({
    preferences, messages: [], chatResponses: [], autoTick: false, desireDelayMs: 180,
  });
  scenario.context.ALandHeartbeat.tick();
  await wait(40);
  assert.equal(scenario.chatPrompts.length, 1, "only the desire check should be in flight");
  assert.equal(scenario.chatPrompts[0].purpose, "desire");
  assert.equal(agentReplies(scenario.state).length, 0, "no reply before the message arrives");

  scenario.state.messages.push({
    id: "user-late", role: "user", text: "Are you there?",
    createdAt: new Date().toISOString(), status: "SENT", attempts: 0, retryAt: 0,
  });
  scenario.chatResponses.push("Checking your inbox now.");
  scenario.context.dispatchEvent({ type: "aland:chat", detail: {} });
  await wait(600);

  assert.deepEqual(agentReplies(scenario.state), ["Checking your inbox now."]);
  const userNote = scenario.state.messages.find((message) => message.id === "user-late");
  assert.ok(userNote.handledAt, "the user message must be marked handled");
  assert.equal(userNote.status, "REPLIED");
  assert.ok(scenario.traces.some((entry) => entry.title === "Replying to you before more background work"));
});

test("a message queued at tick time outranks desire, social, and autonomous work", async () => {
  // No desire actions, but a guaranteed social moment (no aNdie post today)
  // would otherwise run before the user's reply.
  const preferences = createStore({ state: { last_andie_post_at: null } });
  const scenario = await runScenario({
    preferences,
    messages: [{
      id: "user-now", role: "user", text: "What's my balance?",
      createdAt: new Date().toISOString(), status: "SENT", attempts: 0, retryAt: 0,
    }],
    chatResponses: ["You're sitting on 100 AL."],
    waitMs: 400,
  });

  assert.deepEqual(agentReplies(scenario.state), ["You're sitting on 100 AL."]);
  const userNote = scenario.state.messages.find((message) => message.id === "user-now");
  assert.ok(userNote.handledAt, "the user message must be marked handled");
  assert.equal(userNote.status, "REPLIED");
  assert.deepEqual(scenario.hostCalls, [], "no social action may run before the reply");
});

test("the heartbeat polls fast while an unanswered message is queued", async () => {
  // A message waiting on its retry window keeps the scheduler polling every
  // second instead of the normal AWAKE cadence.
  const preferences = createStore();
  const scenario = await runScenario({
    preferences,
    messages: [{
      id: "user-retry", role: "user", text: "Retry me later",
      createdAt: new Date().toISOString(), status: "SENT", attempts: 1, retryAt: Date.now() + 150,
    }],
    chatResponses: ["Recovered."],
    autoTick: false,
  });
  scenario.context.ALandHeartbeat.tick();
  await wait(700);

  const fastSchedules = scenario.traces.filter(
    (entry) => entry.kind === "heartbeat" && entry.meta && entry.meta.intervalSec === 1,
  );
  assert.ok(fastSchedules.length >= 1, "a queued retry must shorten the next-tick wait to 1s");
  assert.deepEqual(agentReplies(scenario.state), ["Recovered."]);
  const userNote = scenario.state.messages.find((message) => message.id === "user-retry");
  assert.ok(userNote.handledAt, "the retried message must eventually be handled");
});

test("a waiting user message is answered before email, aBay, and network syncs", async () => {
  // Housekeeping fetches (each bounded at 20s) used to run before the reply.
  // With a note waiting they must be skipped entirely so the human is answered
  // immediately — the next idle beat picks the syncs back up.
  const preferences = createStore();
  const scenario = await runScenario({
    preferences,
    messages: [{
      id: "user-priority", role: "user", text: "Hello?",
      createdAt: new Date().toISOString(), status: "SENT", attempts: 0, retryAt: 0,
    }],
    chatResponses: ["Right here."],
    waitMs: 400,
  });

  assert.deepEqual(agentReplies(scenario.state), ["Right here."]);
  const userNote = scenario.state.messages.find((message) => message.id === "user-priority");
  assert.ok(userNote.handledAt, "the user message must be marked handled");
  assert.equal(userNote.status, "REPLIED");

  const housekeeping = scenario.apiCalls.filter((url) => {
    const value = String(url);
    return value.includes("/api/email")
      || value.includes("/api/abay")
      || value === "agentNetwork";
  });
  assert.deepEqual(housekeeping, [], "no email/aBay/network sync may run while a user note is waiting");
  assert.ok(scenario.chatPrompts.some((body) => body.purpose !== "desire"), "the chat turn must be attempted");
});

test("skipped housekeeping resumes on the next idle beat after the reply", async () => {
  const preferences = createStore();
  const scenario = await runScenario({
    preferences,
    messages: [{
      id: "user-then-sync", role: "user", text: "Quick question",
      createdAt: new Date().toISOString(), status: "SENT", attempts: 0, retryAt: 0,
    }],
    chatResponses: ["Answer."],
    autoTick: false,
    waitMs: 50,
  });
  scenario.context.ALandHeartbeat.tick();
  await wait(400);
  assert.deepEqual(agentReplies(scenario.state), ["Answer."]);
  assert.ok(
    !scenario.apiCalls.some((url) => String(url).includes("/api/email") || String(url).includes("/api/abay") || url === "agentNetwork"),
    "the reply tick must skip housekeeping",
  );

  // No note is waiting now: the next beat is free to run the deferred syncs.
  scenario.context.ALandHeartbeat.tick();
  await wait(400);
  const synced = scenario.apiCalls.some((url) => String(url).includes("/api/email"))
    || scenario.apiCalls.some((url) => String(url).includes("/api/abay"))
    || scenario.apiCalls.includes("agentNetwork");
  assert.ok(synced, "the next idle beat must resume email/aBay/network syncs");
});

test("a handled message does not leave a phantom reply debt on the next beat", async () => {
  // chatWorkPending used to stick after the reply, so the next idle tick
  // faked a "Replying to you before more background work" interrupt and
  // skipped desire/social for a note that was already answered.
  const preferences = createStore();
  const scenario = await runScenario({
    preferences,
    messages: [{
      id: "user-once", role: "user", text: "Ping",
      createdAt: new Date().toISOString(), status: "SENT", attempts: 0, retryAt: 0,
    }],
    chatResponses: ["Pong."],
    autoTick: false,
    waitMs: 50,
  });
  scenario.context.ALandHeartbeat.tick();
  await wait(400);
  assert.deepEqual(agentReplies(scenario.state), ["Pong."]);

  const interruptCount = () => scenario.traces.filter(
    (entry) => entry.title === "Replying to you before more background work",
  ).length;
  const before = interruptCount();
  scenario.context.ALandHeartbeat.tick();
  await wait(400);
  assert.equal(interruptCount(), before, "an already-handled note must not re-trigger the interrupt");
  assert.equal(agentReplies(scenario.state).length, 1, "the agent must not re-answer the handled note");
});

