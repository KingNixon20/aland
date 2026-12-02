const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Lifecycle = require("../lifecycle.js");
const MCP = require("../mcp.js");
const TextGuard = require("../text-guard.js");
const PhoneMessages = require("../phone-messages.js");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jsonResponse = (payload) => ({ ok: true, status: 200, async json() { return payload; } });

// Boots agent.js in a VM whose /api/chat endpoint can be scripted to fail
// mid-loop. Each entry in options.chatResponses is consumed in order; an
// { error, __throw } entry makes that call throw, simulating a provider
// failure at a specific silent-tool step.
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
    messages: options.messages !== undefined ? options.messages : [],
    memories: [], aLog: [],
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], messagesReadAt: {},
      calendarEvents: [], liveState: "", liveStateUpdatedAt: null, installedApps: ["akea"],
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
  const responses = (options.chatResponses || []).slice();
  let chatCalls = 0;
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
      if (value.includes("/api/provider")) {
        return jsonResponse({ configured: true, provider: "fake", label: "Fake", model: "fake-model" });
      }
      if (value.includes("/api/email/config")) return jsonResponse({ configured: false });
      if (value.includes("/api/chat")) {
        let body = {};
        try { body = JSON.parse(init.body); } catch { body = {}; }
        chatPrompts.push(body);
        chatCalls += 1;
        const entry = responses.length
          ? responses.shift()
          : (options.defaultResponse !== undefined
            ? options.defaultResponse
            : JSON.stringify({ reply: "" }));
        if (entry && entry.__throw) throw entry.__throw;
        if (entry && typeof entry === "object" && entry.error) {
          const error = new Error(entry.error);
          if (entry.name) error.name = entry.name;
          if (entry.code) error.code = entry.code;
          throw error;
        }
        const text = typeof entry === "string" ? entry : (entry && entry.text) || JSON.stringify({ reply: "" });
        return jsonResponse({
          text,
          ...(entry && typeof entry === "object" && entry.toolCalls ? { toolCalls: entry.toolCalls } : {}),
          usage: entry && typeof entry === "object" && entry.usage
            ? entry.usage
            : { prompt: 5, completion: 5, total: 10 },
        });
      }
      if (value.includes("/api/webapps")) {
        let body = {};
        try { body = JSON.parse(init.body || "{}"); } catch { body = {}; }
        if (value.endsWith("/scaffold")) return jsonResponse({ ok: true, slug: body.slug || "plant-sim", title: body.title, status: "draft" });
        if (value.endsWith("/files")) return jsonResponse({ ok: true, slug: body.slug || "plant-sim", written: [], count: 0 });
        return jsonResponse({ ok: true, sites: [], count: 0 });
      }
      if (value.includes("/api/code/")) return jsonResponse({ ok: true, files: [{ path: "README.md", size: 12 }] });
      return jsonResponse({});
    },
    state, saveState() {}, render() {}, showToast() {},
    location: { origin: "https://aland.test" },
    document: { addEventListener() {}, hidden: false },
    ALandLifecycle: Lifecycle,
    ALandMCP: MCP,
    ALandTextGuard: TextGuard,
    ALandPhoneMessages: PhoneMessages,
    ALandTrace: { push: (entry) => traces.push(entry) },
    ALandBilling: { charge: (tokens) => ({ billable: tokens, total: tokens, cost: 0 }) },
    ALandHost: {
      chatMessageId: () => `agent-${++messageSequence}`,
      normalizeChatMessage: (message, index) => ({ id: message.id || `message-${index}`, ...message }),
      getAkeaState: () => ({ installed: true, currency: "aCash", balance: 40, items: [] }),
      andieSearch: async () => ({ ok: true, posts: [] }),
      andiePost: async () => ({ ok: true, post: { id: "p1" } }),
      abayListOrders: async () => ({ ok: true, purchases: [] }),
      agentNetwork: async () => ({ ok: true, agents: [], inbox: [], chats: [] }),
      setAgentStatus(next) { state.agent.status = next; },
    },
  };
  context.window = context;
  context.globalThis = context;
  const listeners = {};
  context.addEventListener = (type, listener) => { (listeners[type] = listeners[type] || []).push(listener); };
  context.dispatchEvent = (event) => { for (const listener of listeners[event.type] || []) listener(event); };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "agent.js"), "utf8"), context, { filename: "agent.js" });
  return { context, state, traces, chatPrompts, hb: context.ALandHeartbeat, getChatCalls: () => chatCalls };
}

function userNote(id, text, overrides = {}) {
  return {
    id, role: "user", text,
    createdAt: overrides.createdAt || new Date().toISOString(),
    status: "QUEUED", attempts: 0, retryAt: 0,
    ...overrides,
  };
}

test("a mid-loop provider failure claims the note instead of leaving it unread", async () => {
  // Step 1 returns a tool call (webapp_scaffold); step 2 throws a provider
  // error mid-loop. The note must be claimed (readAt set) and NOT left as an
  // unread message that the next heartbeat would replay.
  const note = userNote("u1", "Nice! Now make a plant sim game webapp", { createdAt: "2026-12-01T21:30:00.000Z" });
  const { state, traces, hb, getChatCalls } = bootAgent({
    messages: [note],
    chatResponses: [
      JSON.stringify({ actions: [{ name: "webapp_scaffold", args: { slug: "plant-sim", title: "Plant Sim" } }] }),
      { __throw: new Error("network dropped mid-turn") },
    ],
  });
  await wait(25);
  hb.tick();
  const deadline = Date.now() + 5000;
  while (!state.messages.some((m) => m.role === "agent" && /Paused while working on/.test(m.text || "")) && Date.now() < deadline) await wait(20);
  await wait(150);

  const claimed = state.messages.find((message) => message.id === "u1");
  assert.ok(claimed, "the note is still in state");
  assert.ok(claimed.readAt, "the note was claimed (readAt set) as soon as the turn started");
  assert.equal(claimed.status, "READ", "the note is READ, not QUEUED/SENT");
  assert.equal(claimed.unread, undefined, "the unread flag is cleared on claim");
  // At most one automatic retry is queued; the note is never a fresh unread.
  assert.equal(claimed.retryCount, 1, "exactly one automatic retry was used");
  assert.ok((claimed.retryAt || 0) > Date.now() - 1, "a retry window is scheduled");
  assert.ok(getChatCalls() >= 2, "the loop ran at least one tool step before failing");
  // A status message was posted so the pause is visible, not silent.
  const statusMessages = state.messages.filter((message) => message.role === "agent" && /Paused while working on/.test(message.text || ""));
  assert.equal(statusMessages.length, 1, "exactly one pause status message was posted");
  assert.match(statusMessages[0].text, /plant sim/i, "the status names the task it paused on");
  assert.match(statusMessages[0].text, /tool step/i, "the status reports the tool progress");
  assert.ok(traces.some((entry) => entry.title === "Chat turn paused · retry queued"), "the pause was traced");
});

test("the claimed note is not replayed on later heartbeats once retries are spent", async () => {
  // First turn fails (queues retry 1). After the retry window, a second turn
  // runs; if it fails again the note is finalized (handledAt) so no further
  // heartbeat can ever replay it.
  const note = userNote("u1", "Make a plant sim", { createdAt: "2026-12-01T21:30:00.000Z" });
  const { state, hb, getChatCalls, chatPrompts } = bootAgent({
    messages: [note],
    chatResponses: [
      { __throw: new Error("provider exploded") }, // attempt 1
      { __throw: new Error("provider exploded again") }, // attempt 2 (the one retry)
    ],
    defaultResponse: JSON.stringify({ reply: "unreachable" }),
  });
  await wait(25);
  hb.tick();
  const firstDeadline = Date.now() + 5000;
  while (!(state.messages.find((m) => m.id === "u1") || {}).retryCount && Date.now() < firstDeadline) await wait(20);
  const afterFirst = state.messages.find((m) => m.id === "u1");
  assert.equal(afterFirst.retryCount, 1, "one retry queued after the first failure");
  assert.ok(!afterFirst.handledAt, "still unhandled while the retry is pending");
  // Fast-forward the retry window and let the next tick claim it again.
  afterFirst.retryAt = Date.now() - 1;
  hb.tick();
  const secondDeadline = Date.now() + 5000;
  while (!(state.messages.find((m) => m.id === "u1") || {}).handledAt && Date.now() < secondDeadline) await wait(20);
  const afterSecond = state.messages.find((m) => m.id === "u1");
  assert.ok(afterSecond.handledAt, "after the single retry the note is finalized (handledAt)");
  assert.equal(afterSecond.retryCount, 1, "retry count is capped at the single allowed retry");
  assert.equal(afterSecond.unread, undefined, "never left unread");
  const handledAtAfterSecond = afterSecond.handledAt;
  const callsAfterSecond = getChatCalls();
  // Further ticks must not re-claim the note: it stays finalized and its text
  // is never re-sent as a fresh user turn. (Autonomous desire/heartbeat work
  // may still call the model — that is unrelated to replaying this note.)
  hb.tick();
  hb.tick();
  await wait(200);
  const noteAfter = state.messages.find((m) => m.id === "u1");
  assert.equal(noteAfter.handledAt, handledAtAfterSecond, "handledAt is stable across heartbeats");
  assert.equal(noteAfter.retryCount, 1, "retry count does not grow on later heartbeats");
  assert.equal(noteAfter.unread, undefined, "the note never returns to unread");
  assert.equal(noteAfter.status, "READ", "the note stays READ");
  // No chat prompt after the retry re-sends the note text as a new user turn.
  const promptsAfter = chatPrompts.slice(callsAfterSecond);
  assert.ok(
    !promptsAfter.some((p) => /\[1\/1\]|Make a plant sim/.test(p.user || "") && /New message from you/.test(JSON.stringify(p))),
    "a finalized note is never re-claimed as a fresh turn",
  );
});

test("all queued unread notes are batched into one chronological turn", async () => {
  // UNREAD: 2 — the older plant-sim request AND the later question must both
  // be claimed together, in chronological order, so the newer question is not
  // starved behind the older one.
  const older = userNote("u-old", "Nice! Now make a plant sim game webapp", { createdAt: "2026-12-01T21:30:00.000Z" });
  const newer = userNote("u-new", "Whats the address for the webapp youve made so far?", { createdAt: "2026-12-01T22:15:00.000Z" });
  const { state, chatPrompts, hb } = bootAgent({
    messages: [newer, older], // deliberately out of order in the array
    chatResponses: [JSON.stringify({ reply: "Both answered." })],
  });
  await wait(25);
  hb.tick();
  const deadline = Date.now() + 5000;
  while (!state.messages.some((m) => m.role === "agent" && m.text === "Both answered.") && Date.now() < deadline) await wait(20);

  const reply = state.messages.find((m) => m.role === "agent" && m.text === "Both answered.");
  assert.ok(reply, "one reply covers the batch");
  // The prompt contains both notes, older first, in the [N/M] batch block.
  const chatPrompt = chatPrompts.find((p) => /\[1\/2\]/.test(p.user || ""));
  assert.ok(chatPrompt, "the batched prompt includes both notes as [N/M]");
  const promptText = chatPrompt.user || "";
  const oldIndex = promptText.indexOf("[1/2]");
  const newIndex = promptText.indexOf("[2/2]");
  assert.ok(oldIndex >= 0 && newIndex >= 0, "both notes are numbered in the batch");
  assert.ok(oldIndex < newIndex, "notes are ordered oldest-first in the batch block");
  assert.match(promptText.slice(oldIndex, newIndex), /plant sim/i, "[1/2] is the older plant-sim request");
  assert.match(promptText.slice(newIndex), /Whats the address/, "[2/2] is the later question");
  // Both are claimed and finalized.
  for (const id of ["u-old", "u-new"]) {
    const message = state.messages.find((m) => m.id === id);
    assert.ok(message.readAt, `${id} was claimed`);
    assert.ok(message.handledAt, `${id} was finalized`);
    assert.equal(message.unread, undefined, `${id} is not unread`);
    assert.equal(message.status, "REPLIED", `${id} is marked replied`);
  }
});

test("add_goal deduplicates a near-identical active goal and returns alreadyExists", async () => {
  const { hb, state } = bootAgent();
  const first = await hb.__mcpInvoke("add_goal", { title: "Build a plant sim game", steps: ["scaffold"] });
  assert.equal(first.ok, true);
  assert.equal(state.agent.goals.length, 1);
  assert.ok(!first.result.alreadyExists, "the first add is not a duplicate");

  const second = await hb.__mcpInvoke("add_goal", { title: "Build a plant sim game!", steps: ["scaffold"] });
  assert.equal(second.ok, true);
  assert.equal(second.result.alreadyExists, true, "a near-identical title is reported as alreadyExists");
  assert.equal(second.result.goal.id, first.result.goal.id, "the existing goal is returned");
  assert.equal(state.agent.goals.length, 1, "no duplicate goal was created");

  const third = await hb.__mcpInvoke("add_goal", { title: "build a plant sim game" });
  assert.equal(third.result.alreadyExists, true, "case/punctuation-insensitive match dedupes");
  assert.equal(state.agent.goals.length, 1);

  // A genuinely different title still creates a new goal.
  const other = await hb.__mcpInvoke("add_goal", { title: "Learn chess openings" });
  assert.ok(!other.result.alreadyExists);
  assert.equal(state.agent.goals.length, 2);
});

test("a completed goal no longer blocks a new goal with the same title", async () => {
  const { hb, state } = bootAgent();
  const first = await hb.__mcpInvoke("add_goal", { title: "Ship the plant sim" });
  await hb.__mcpInvoke("edit_goal", { id: first.result.goal.id, complete: true });
  assert.equal(state.agent.goals[0].status, "completed");
  const again = await hb.__mcpInvoke("add_goal", { title: "Ship the plant sim" });
  assert.ok(!again.result.alreadyExists, "a completed goal does not dedupe a fresh one");
  assert.equal(state.agent.goals.length, 2);
});
