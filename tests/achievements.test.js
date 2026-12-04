const test = require("node:test");
const assert = require("node:assert/strict");
const Achievements = require("../achievements.js");

function seedState(overrides = {}) {
  return {
    messages: [],
    memories: [],
    agentNotes: [],
    aLog: [],
    billing: { totalTokens: 0 },
    heartbeat: { tickCount: 0 },
    room: { items: [] },
    agent: { level: 0, cashBalance: 0, goals: [], talents: [] },
    phoneWorkspace: {
      albumPhotos: [], akeaPurchases: [], astoreProducts: [], installedApps: [],
    },
    achievements: { unlocked: {}, stats: {} },
    ...overrides,
  };
}

function userMessage(text, at) {
  return { id: `u-${at}-${text.length}`, role: "user", text, createdAt: at };
}

function agentMessage(text, at) {
  return { id: `a-${at}`, role: "agent", text, createdAt: at };
}

// Local-time ISO timestamp: hour buckets (night owl / early bird) are defined
// in the user's own timezone, so fixtures must pin the local clock explicitly.
function localAt(month, day, hour, minute = 0, second = 0) {
  return new Date(2026, month, day, hour, minute, second).toISOString();
}

test("catalog has unique ids, known tiers, and reachable targets", () => {
  assert.equal(Achievements.CASH_REWARD, 50, "each unlock pays 50 aCash");
  const ids = new Set();
  for (const entry of Achievements.LIST) {
    assert.ok(entry.id && !ids.has(entry.id), `duplicate or missing id: ${entry.id}`);
    ids.add(entry.id);
    assert.ok(Achievements.TIERS.includes(entry.tier), `bad tier on ${entry.id}`);
    assert.ok(Achievements.CATEGORIES.includes(entry.category), `bad category on ${entry.id}`);
    assert.ok(entry.title && entry.description && entry.icon, `incomplete entry ${entry.id}`);
    assert.ok(Number.isFinite(entry.target) && entry.target >= 1, `bad target on ${entry.id}`);
  }
  assert.ok(Achievements.LIST.length >= 30, "catalog should feel full-fledged");
});

test("statsFor derives chat, room, and economy counts from state", () => {
  const state = seedState({
    messages: [
      userMessage("hello", localAt(1, 1, 1)), // 1 AM — night owl
      userMessage("what now?", localAt(1, 2, 12)),
      userMessage("x".repeat(600), localAt(1, 2, 12, 30)),
      userMessage("more.", localAt(1, 2, 13)),
      agentMessage("hi", localAt(1, 2, 12)),
      agentMessage("y".repeat(2100), localAt(1, 2, 12)),
      userMessage("later", localAt(1, 10, 6, 30)), // 6:30 AM — early bird
    ],
    heartbeat: { tickCount: 42 },
    memories: [{ text: "a" }, { text: "b" }],
    agentNotes: [{ text: "n1", autonomous: true }, { text: "n2", autonomous: true }, { text: "n3" }],
    room: { items: [{ id: 1 }, { id: 2 }, { id: 3 }] },
    agent: { level: 7, cashBalance: 250, goals: [{ status: "active" }, { status: "completed" }, { status: "completed" }], talents: ["a", "b"] },
    billing: { totalTokens: 5000 },
    phoneWorkspace: {
      albumPhotos: [{ id: 1 }],
      akeaPurchases: [{ price: 30 }, { price: 20.5 }],
      astoreProducts: [{ title: "p" }],
      installedApps: ["akea", "chess"],
    },
  });
  const stats = Achievements.statsFor(state);
  assert.equal(stats.textsSent, 5);
  assert.equal(stats.textsReceived, 2);
  assert.equal(stats.totalMessages, 7);
  assert.equal(stats.questions, 1);
  assert.equal(stats.longMsgs, 1);
  assert.equal(stats.wallTexts, 1);
  assert.equal(stats.nightMsgs, 1);
  assert.equal(stats.earlyMsgs, 1);
  assert.equal(stats.aroundClock, 1);
  assert.equal(stats.activeDays, 3);
  assert.equal(stats.maxMsgsPerDay, 3);
  assert.equal(stats.heartbeats, 42);
  assert.equal(stats.selfNotes, 2);
  assert.equal(stats.roomItems, 3);
  assert.equal(stats.photos, 1);
  assert.equal(stats.notes, 3);
  assert.equal(stats.purchases, 2);
  assert.equal(stats.spent, 50.5);
  assert.equal(stats.cashHeld, 250);
  assert.equal(stats.tokensBurned, 5000);
  assert.equal(stats.products, 1);
  assert.equal(stats.level, 7);
  assert.equal(stats.memories, 2);
  assert.equal(stats.goalsTotal, 3);
  assert.equal(stats.goalsDone, 2);
  assert.equal(stats.talents, 2);
  assert.equal(stats.appsInstalled, 2);
});

test("quick draws and comeback gaps are computed from message times", () => {
  const burst = [localAt(2, 1, 10), localAt(2, 1, 10, 0, 20), localAt(2, 1, 10, 0, 50)];
  const far = localAt(2, 20, 10);
  const state = seedState({
    messages: [...burst.map((at) => userMessage("hi", at)), userMessage("back", far)],
  });
  const stats = Achievements.statsFor(state);
  assert.equal(stats.quickDraws, 1);
  assert.equal(stats.comebackDays, 18);
});

test("evaluate unlocks earned badges once and keeps timestamps", () => {
  const at = localAt(3, 1, 12);
  const state = seedState({
    messages: [userMessage("first!", at)],
  });
  const fresh = Achievements.evaluate(state, { at });
  const ids = fresh.map((entry) => entry.id);
  assert.ok(ids.includes("first_words"), "first message unlocks First Words");
  assert.ok(!ids.includes("night_owl"), "a noon message is not a night owl");
  const record = state.achievements.unlocked.first_words;
  assert.equal(record.at, at);
  // A second pass must not re-unlock the same badge.
  const again = Achievements.evaluate(state, { at });
  assert.equal(again.length, 0);
});

test("1000 texts unlocks the Thousand Texts badge retroactively", () => {
  const messages = [];
  for (let index = 0; index < 1000; index += 1) {
    messages.push(userMessage("ping", `2026-05-01T10:00:${String(index % 60).padStart(2, "0")}.000Z`));
  }
  const state = seedState({ messages });
  const fresh = Achievements.evaluate(state);
  const ids = fresh.map((entry) => entry.id);
  assert.ok(ids.includes("chatterbox"));
  assert.ok(ids.includes("thousand_texts"));
});

test("1000 received replies unlocks Thousand Replies", () => {
  const messages = [];
  for (let index = 0; index < 1000; index += 1) {
    messages.push(agentMessage("pong", `2026-05-02T10:00:${String(index % 60).padStart(2, "0")}.000Z`));
  }
  const state = seedState({ messages });
  const ids = Achievements.evaluate(state).map((entry) => entry.id);
  assert.ok(ids.includes("good_listener"));
  assert.ok(ids.includes("thousand_replies"));
});

test("counter achievements unlock from bumped stats", () => {
  const state = seedState();
  assert.equal(Achievements.bump(state, "toolCalls", 1), 1);
  assert.equal(Achievements.bump(state, "toolCalls", 2), 3);
  assert.equal(state.achievements.stats.toolCalls, 3);
  Achievements.bump(state, "deliveredOrders", 1);
  const ids = Achievements.evaluate(state).map((entry) => entry.id);
  assert.ok(ids.includes("first_sale"), "a delivered order unlocks First Sale");
  assert.ok(!ids.includes("tool_master"), "3 tool calls is not Tool Master yet");
  Achievements.bump(state, "toolCalls", 97);
  const later = Achievements.evaluate(state).map((entry) => entry.id);
  assert.ok(later.includes("tool_master"), "100 tool calls unlock Tool Master");
});

test("normalize keeps known badges and clamps counters", () => {
  const normalized = Achievements.normalize({
    unlocked: {
      first_words: { at: "2026-01-01T00:00:00.000Z" },
      bogus_badge: { at: "2026-01-01T00:00:00.000Z" },
    },
    stats: { toolCalls: -5, deliveredOrders: 2.7, socialPosts: "x", deepSleeps: 4 },
  });
  assert.deepEqual(Object.keys(normalized.unlocked), ["first_words"]);
  assert.equal(normalized.stats.toolCalls, 0);
  assert.equal(normalized.stats.deliveredOrders, 3);
  assert.equal(normalized.stats.socialPosts, 0);
  assert.equal(normalized.stats.deepSleeps, 4);
  const empty = Achievements.normalize(undefined);
  assert.deepEqual(empty, { unlocked: {}, stats: { toolCalls: 0, deliveredOrders: 0, socialPosts: 0, deepSleeps: 0 } });
});

test("progressFor reports earned fraction and clamps percentage", () => {
  const entry = { id: "t", title: "T", description: "d", icon: "star", tier: "bronze", category: "Home", stat: "notes", target: 10 };
  const progress = Achievements.progressFor(entry, { notes: 4 });
  assert.equal(progress.current, 4);
  assert.equal(progress.pct, 40);
  assert.equal(progress.earned, false);
  const full = Achievements.progressFor(entry, { notes: 50 });
  assert.equal(full.pct, 100);
  assert.equal(full.earned, true);
});

test("summary counts unlocks by tier", () => {
  const state = seedState({
    messages: [userMessage("hi", "2026-06-01T12:00:00.000Z")],
  });
  Achievements.evaluate(state);
  const summary = Achievements.summary(state);
  assert.equal(summary.total, Achievements.LIST.length);
  assert.ok(summary.unlocked >= 1);
  assert.equal(summary.byTier.bronze, summary.unlocked);
});
