const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Lifecycle = require("../lifecycle.js");
const MCP = require("../mcp.js");
const TextGuard = require("../text-guard.js");
const Preferences = require("../preferences.js");
const PhoneMessages = require("../phone-messages.js");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jsonResponse = (payload) => ({ ok: true, status: 200, async json() { return payload; } });

// Lightweight in-memory Preferences store so the desire phase can run without
// a server. Mirrors the store used by desire-phase.test.js.
function createStore(options = {}) {
  const store = {
    entries: [],
    state: {
      cooldown: 0,
      daily_count: 0,
      daily_date: new Date().toISOString().slice(0, 10),
      last_decay_at: new Date().toISOString(),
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

function bootAgent(options = {}) {
  const state = {
    agent: {
      name: "ALander", status: "AWAKE", level: 1, xp: 0, xpToNextLevel: 100,
      walletBalance: 100, cashBalance: 40, lastActiveAt: null, lastOutreachPromptAt: null,
      outreachCount: 0, lastProactiveAt: null, remindedTopics: {},
      currentGoal: null, goals: [], lastConsolidationAt: null, lastConsolidationSignature: "",
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: { paused: false, tickCount: 0, skippedTicks: 0, intervalsSec: {}, lastTickAt: null },
    messages: [], memories: [], aLog: [],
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
  if (options.goals) state.agent.goals = options.goals;
  if (options.currentGoal) state.agent.currentGoal = options.currentGoal;
  const preferences = options.preferences || createStore(options);
  const traces = [];
  const savedStates = [];
  const chatPrompts = [];
  const context = {
    console, Date, Math, JSON, clearTimeout, AbortController,
    setTimeout: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      if (timer && typeof timer.unref === "function") timer.unref();
      return timer;
    },
    async fetch(url, init) {
      const value = String(url);
      if (value.includes("/api/provider")) {
        return jsonResponse({ configured: true, provider: "fake", label: "Fake", model: "fake-model" });
      }
      if (value.includes("/api/email/config")) return jsonResponse({ configured: false });
      if (value.includes("/api/chat")) {
        let body = {};
        try { body = JSON.parse(init.body); } catch { body = {}; }
        chatPrompts.push(body);
        const queued = options.chatResponses && options.chatResponses.length ? options.chatResponses.shift() : null;
        if (queued) {
          return jsonResponse({
            text: typeof queued === "string" ? queued : JSON.stringify(queued),
            usage: { prompt: 5, completion: 5, total: 10 },
          });
        }
        return jsonResponse({ text: JSON.stringify({ reply: "" }), usage: { prompt: 5, completion: 5, total: 10 } });
      }
      return jsonResponse({});
    },
    state,
    saveState() { savedStates.push(JSON.parse(JSON.stringify(state))); },
    render() {}, showToast() {},
    location: { origin: "https://aland.test" },
    document: { addEventListener() {}, hidden: false },
    ALandLifecycle: Lifecycle,
    ALandMCP: MCP,
    ALandTextGuard: TextGuard,
    ALandPhoneMessages: PhoneMessages,
    ALandPreferences: preferences,
    ALandTrace: { push: (entry) => traces.push(entry) },
    ALandBilling: {},
    ALandHost: {
      chatMessageId: () => "agent-1",
      normalizeChatMessage: (message, index) => ({ id: message.id || `message-${index}`, ...message }),
      getAkeaState: () => ({ installed: true, currency: "aCash", balance: 40, items: [] }),
      andieSearch: async () => ({ ok: true, posts: [] }),
      andiePost: async (args) => ({ ok: true, post: { id: "p1", title: args.title } }),
      abayListOrders: async () => ({ ok: true, purchases: [] }),
      agentNetwork: async () => ({ ok: true, agents: [], inbox: [], chats: [] }),
    },
  };
  context.window = context;
  context.globalThis = context;
  const listeners = {};
  context.addEventListener = (type, listener) => { (listeners[type] = listeners[type] || []).push(listener); };
  context.dispatchEvent = (event) => { for (const listener of listeners[event.type] || []) listener(event); };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "agent.js"), "utf8"), context, { filename: "agent.js" });
  return { context, state, traces, savedStates, chatPrompts, preferences, hb: context.ALandHeartbeat };
}

test("normalizeGoal builds a goal with steps and derived progress", () => {
  const goal = Lifecycle.normalizeGoal({
    title: "Build a plant simulation",
    description: "A tiny WebGL scene.",
    steps: ["Model the pot", "Grow the stem", "Add light"],
  });
  assert.ok(goal);
  assert.equal(goal.title, "Build a plant simulation");
  assert.equal(goal.steps.length, 3);
  assert.equal(goal.kind, "finishable");
  assert.equal(goal.status, "active");
  assert.equal(goal.progress, 0);
  assert.ok(goal.id.startsWith("goal-"));
  assert.equal(Lifecycle.goalProgress({ steps: [{ done: true }, { done: false }, { done: true }] }), 67);
});

test("normalizeGoalList drops invalid entries and caps the list", () => {
  const goals = Lifecycle.normalizeGoalList([
    { title: "One" },
    { title: "" },
    "not-an-object",
    { title: "Two" },
  ]);
  assert.ok(goals.length >= 2);
  assert.ok(goals.every((goal) => goal.title));
  const capped = Lifecycle.normalizeGoalList(Array.from({ length: 30 }, (_, i) => ({ title: `G${i}` })));
  assert.equal(capped.length, 20);
});

test("a split task is appended to the goal list, not replaced", async () => {
  const { hb, state } = bootAgent();
  hb.addGoal({ title: "Existing goal", steps: ["a"] });
  assert.equal(state.agent.goals.length, 1);
  hb.addGoal({ title: "Big task", description: "Too big, split it", steps: ["one", "two", "three"] });
  assert.equal(state.agent.goals.length, 2, "the split goal is added alongside the existing one");
  const titles = state.agent.goals.map((goal) => goal.title);
  assert.deepEqual(titles, ["Existing goal", "Big task"]);
  const split = state.agent.goals[1];
  assert.equal(split.steps.length, 3);
  assert.equal(split.progress, 0);
});

test("updateGoal marks steps done and derives progress", async () => {
  const { hb, state } = bootAgent();
  const goal = hb.addGoal({ title: "Ship it", steps: ["design", "build", "test"] });
  hb.updateGoal(goal.id, { completedSteps: ["design", "build"] });
  const updated = state.agent.goals.find((entry) => entry.id === goal.id);
  assert.equal(updated.steps.filter((step) => step.done).length, 2);
  assert.equal(updated.progress, 67);
});

test("a finishable goal completes when every step is done", async () => {
  const { hb, state } = bootAgent();
  const goal = hb.addGoal({ title: "Finishable", steps: ["one", "two"] });
  hb.updateGoal(goal.id, { completedSteps: ["one"] });
  assert.equal(state.agent.goals[0].status, "active");
  hb.updateGoal(goal.id, { completedSteps: ["two"] });
  assert.equal(state.agent.goals[0].status, "completed");
  assert.equal(state.agent.goals[0].progress, 100);
  assert.ok(state.agent.goals[0].completedAt);
  assert.match(state.agent.goals[0].summary, /Finishable/);
});

test("an ongoing goal never completes even when all steps are done", async () => {
  const { hb, state } = bootAgent();
  const goal = hb.addGoal({ title: "Keep the room tidy", kind: "ongoing", steps: ["daily sweep"] });
  hb.updateGoal(goal.id, { completedSteps: ["daily sweep"] });
  assert.equal(state.agent.goals[0].status, "active", "ongoing goals stay active");
  assert.equal(state.agent.goals[0].kind, "ongoing");
  hb.completeGoal(goal.id);
  assert.equal(state.agent.goals[0].status, "active");
});

test("the user can flip a goal between ongoing and finishable", async () => {
  const { hb, state } = bootAgent();
  const goal = hb.addGoal({ title: "Toggle me", steps: ["step"] });
  assert.equal(state.agent.goals[0].kind, "finishable");
  hb.updateGoal(goal.id, { kind: "ongoing" });
  assert.equal(state.agent.goals[0].kind, "ongoing");
  hb.updateGoal(goal.id, { kind: "finishable" });
  assert.equal(state.agent.goals[0].kind, "finishable");
});

test("the dream cycle archives completed goals into memory", async () => {
  const { hb, state } = bootAgent();
  const goal = hb.addGoal({ title: "Remember me", steps: ["do it"] });
  hb.updateGoal(goal.id, { completedSteps: ["do it"] });
  assert.equal(state.agent.goals[0].status, "completed");
  assert.equal(state.memories.length, 0, "no memory until the dream cycle");
  const archived = hb.archiveCompletedGoals();
  assert.equal(archived.length, 1);
  assert.equal(state.agent.goals[0].status, "archived");
  assert.ok(state.memories.some((memory) => /Goal completed: .*Remember me/.test(memory.text)));
  assert.ok(state.memories.some((memory) => (memory.tags || []).includes("completed")));
  assert.equal(hb.archiveCompletedGoals().length, 0, "second pass is a no-op");
});

test("the heartbeat prompt includes every active goal with steps and progress", () => {
  const { hb } = bootAgent();
  const a = hb.addGoal({ title: "Goal A", steps: ["a1", "a2"] });
  hb.addGoal({ title: "Goal B", kind: "ongoing", steps: ["b1"] });
  hb.updateGoal(a.id, { completedSteps: ["a1"] });
  const prompt = Lifecycle.buildHeartbeatPrompt({
    state: "AWAKE",
    now: new Date(),
    goals: hb.activeGoals(),
    messages: [],
  });
  assert.match(prompt, /Goal: .*Goal A/);
  assert.match(prompt, /Goal: .*Goal B/);
  assert.match(prompt, /1\/2 steps/);
  assert.match(prompt, /50%/);
  assert.match(prompt, /ongoing/);
});

test("the goals line shows steps and progress for the tick context", () => {
  const { hb } = bootAgent();
  hb.addGoal({ title: "Visible goal", description: "Show me", steps: ["s1"] });
  const block = Lifecycle.goalsLine(hb.activeGoals());
  assert.match(block, /Visible goal/);
  assert.match(block, /Show me/);
  assert.match(block, /0\/1 steps/);
});

test("a chat turn that emits a goal with steps adds it to the list", async () => {
  const goalPayload = JSON.stringify({
    reply: "On it.",
    goal: {
      title: "Build a plant sim",
      description: "A tiny scene",
      steps: ["model", "animate", "ship"],
    },
  });
  const { hb, state } = bootAgent({ chatResponses: [goalPayload] });
  state.messages.push({
    id: "u1", role: "user", text: "Build me a plant simulation",
    createdAt: new Date().toISOString(), status: "QUEUED", attempts: 0, retryAt: 0,
  });
  await wait(30);
  hb.tick();
  const deadline = Date.now() + 3000;
  while (!state.agent.goals.length && Date.now() < deadline) await wait(20);
  assert.equal(state.agent.goals.length, 1, "the chat goal was added");
  assert.equal(state.agent.goals[0].title, "Build a plant sim");
  assert.equal(state.agent.goals[0].steps.length, 3);
  assert.equal(state.agent.goals[0].source, "chat");
  assert.ok(state.agent.currentGoal, "currentGoal pointer follows the active goal");
});

test("the continue_goal intent is offered when any active goal exists", async () => {
  const { hb, chatPrompts } = bootAgent();
  assert.equal(hb.activeGoals().length, 0);
  hb.addGoal({ title: "To continue", steps: ["x"] });
  await wait(30);
  hb.tick();
  const deadline = Date.now() + 3000;
  while (!chatPrompts.some((prompt) => prompt.purpose === "desire") && Date.now() < deadline) await wait(20);
  const desire = chatPrompts.find((prompt) => prompt.purpose === "desire");
  assert.ok(desire, "a desire check should run");
  assert.match(desire.user, /continue_goal/);
  assert.match(desire.user, /To continue/);
});

// ---- Agent goal management (MCP tools) --------------------------------

test("the agent can add a goal through the MCP tool", async () => {
  const { hb, state } = bootAgent();
  const result = await hb.__mcpInvoke("add_goal", { title: "Agent goal", steps: ["a", "b"] });
  assert.equal(result.ok, true);
  assert.equal(state.agent.goals.length, 1);
  assert.equal(state.agent.goals[0].title, "Agent goal");
  assert.equal(state.agent.goals[0].source, "agent");
  assert.equal(state.agent.goals[0].steps.length, 2);
});

test("the agent can edit a goal through the MCP tool", async () => {
  const { hb, state } = bootAgent();
  hb.addGoal({ title: "Old title", steps: ["one"] });
  const id = state.agent.goals[0].id;
  const result = await hb.__mcpInvoke("edit_goal", { id, title: "New title", completedSteps: ["one"] });
  assert.equal(result.ok, true);
  assert.equal(state.agent.goals[0].title, "New title");
  assert.equal(state.agent.goals[0].steps[0].done, true);
});

test("the agent can remove its own goal through the MCP tool", async () => {
  const { hb, state } = bootAgent();
  hb.addGoal({ title: "Agent-owned", source: "agent" });
  const id = state.agent.goals[0].id;
  const result = await hb.__mcpInvoke("remove_goal", { id });
  assert.equal(result.ok, true);
  assert.equal(state.agent.goals.length, 0);
});

test("the agent cannot remove a user-added ongoing (never-ending) goal", async () => {
  const { hb, state } = bootAgent();
  const goal = hb.addGoal({ title: "Human's forever goal", kind: "ongoing", source: "user" });
  const result = await hb.__mcpInvoke("remove_goal", { id: goal.id });
  assert.equal(result.ok, false, "the agent must not delete a protected goal");
  assert.match(result.error, /user-added, never-ending/i);
  assert.equal(state.agent.goals.length, 1, "the goal is still there");
});

test("the agent CAN remove a user goal that is finishable, or an ongoing agent goal", async () => {
  const { hb, state } = bootAgent();
  // user + finishable → removable
  const finishable = hb.addGoal({ title: "User finishable", kind: "finishable", source: "user" });
  assert.equal((await hb.__mcpInvoke("remove_goal", { id: finishable.id })).ok, true);
  // agent + ongoing → removable
  const ongoing = hb.addGoal({ title: "Agent ongoing", kind: "ongoing", source: "agent" });
  assert.equal((await hb.__mcpInvoke("remove_goal", { id: ongoing.id })).ok, true);
  assert.equal(state.agent.goals.length, 0);
});

test("the user UI path (force) can remove a protected goal", async () => {
  const { hb, state } = bootAgent();
  const goal = hb.addGoal({ title: "Protected", kind: "ongoing", source: "user" });
  const forced = hb.removeGoal(goal.id, { force: true });
  assert.equal(forced.ok, true);
  assert.equal(state.agent.goals.length, 0);
  // and the non-force path still refuses
  const goal2 = hb.addGoal({ title: "Protected 2", kind: "ongoing", source: "user" });
  const refused = hb.removeGoal(goal2.id);
  assert.equal(refused.ok, false);
  assert.equal(state.agent.goals.length, 1);
});

test("isProtectedGoal only matches user + ongoing", () => {
  assert.equal(Lifecycle.isProtectedGoal({ source: "user", kind: "ongoing" }), true);
  assert.equal(Lifecycle.isProtectedGoal({ source: "user", kind: "finishable" }), false);
  assert.equal(Lifecycle.isProtectedGoal({ source: "agent", kind: "ongoing" }), false);
  assert.equal(Lifecycle.isProtectedGoal({ source: "chat", kind: "ongoing" }), false);
  assert.equal(Lifecycle.isProtectedGoal(null), false);
});
