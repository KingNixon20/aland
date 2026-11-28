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
const errorResponse = (status, payload) => ({ ok: false, status, async json() { return payload; } });
const desireText = JSON.stringify({
  act: false, action: null, args: {}, intensity: 1, reason: "content", memory_append: null,
});

function createPreferences() {
  const store = {
    state: {
      cooldown: 0,
      daily_count: 0,
      daily_date: new Date().toISOString().slice(0, 10),
      last_decay_at: new Date().toISOString(),
      config: {},
    },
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
    async readPreferences() { return { ok: true, entries: [] }; },
    async appendPreference() { return { ok: true }; },
    async decayPreferences() { return { ok: true }; },
    async logDecision(entry) { store.decisions.push(entry); return { ok: true }; },
  };
}

async function runGeminiBurst() {
  const preferences = createPreferences();
  const state = {
    agent: {
      name: "ALander", status: "AWAKE", level: 1, xp: 0, xpToNextLevel: 100,
      walletBalance: 100, cashBalance: 40, lastActiveAt: null, lastOutreachPromptAt: null,
      outreachCount: 0, lastProactiveAt: null, remindedTopics: {},
      currentGoal: null, lastConsolidationAt: null, lastConsolidationSignature: "",
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: { paused: false, tickCount: 0, skippedTicks: 0, intervalsSec: {}, lastTickAt: null },
    messages: [], memories: [], aLog: [],
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null, installedApps: ["akea", "achess", "reddit"],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    room: {
      moodLighting: "DAYLIGHT_SOFT", lampOn: true, wallColor: "#222227",
      floorColor: "#141417", floorTexture: "POLISHED", lightColor: "#ffd29d",
      ambientColor: null, items: [],
    },
  };
  const traces = [];
  const attemptTimes = [];
  let chatCalls = 0;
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
        return jsonResponse({
          configured: true, provider: "gemini", protocol: "gemini", kind: "gemini",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta",
          model: "gemini-3.8-flash", label: "Google Gemini",
        });
      }
      if (value.includes("/api/email/config")) return jsonResponse({ configured: false });
      if (value.includes("/api/chat")) {
        attemptTimes.push(Date.now());
        chatCalls += 1;
        let body = {};
        try { body = JSON.parse(init.body); } catch { body = {}; }
        if (chatCalls === 1) {
          return errorResponse(429, {
            error: "Rate limit exceeded", code: "PROVIDER_RATE_LIMITED", providerStatus: 429,
          });
        }
        if (body.purpose === "desire") {
          return jsonResponse({ text: desireText, usage: { prompt: 5, completion: 5, total: 10 } });
        }
        return jsonResponse({ text: JSON.stringify({ reply: "" }), usage: { prompt: 5, completion: 5, total: 10 } });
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
    ALandPhone: {
      availableApps: () => [{ id: "akea", label: "aKea" }],
      launch: () => ({ ok: true, label: "aKea" }),
    },
    ALandHost: {
      getAkeaState: () => ({ installed: true, currency: "aCash", balance: 40, items: [] }),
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
  context.ALandHeartbeat.tick();
  const deadline = Date.now() + 15000;
  while (chatCalls < 3 && Date.now() < deadline) await wait(50);
  return { traces, attemptTimes, chatCalls, preferences };
}

test("Gemini rate limits are retried with backoff and back-to-back calls are staggered", async () => {
  const { traces, attemptTimes, chatCalls } = await runGeminiBurst();
  assert.ok(chatCalls >= 3, `expected desire retry plus heartbeat call, saw ${chatCalls}`);
  const backoff = traces.find((entry) => /rate limit/i.test(String(entry.title || "")));
  assert.ok(backoff, "a rate-limit backoff should be traced");
  assert.equal(
    traces.some((entry) => entry.kind === "error" && /429|rate limit/i.test(String(entry.detail || ""))),
    false,
    "the retried 429 must not surface as a hard provider error",
  );
  const gaps = attemptTimes.slice(1).map((at, index) => at - attemptTimes[index]);
  assert.ok(gaps[0] >= 1400, `the 429 retry should wait for backoff, gap was ${gaps[0]}ms`);
  assert.ok(gaps[1] >= 1400, `the next model call should be staggered, gap was ${gaps[1]}ms`);
});
