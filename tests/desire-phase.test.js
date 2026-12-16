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

async function runDesire(options = {}) {
  const preferences = options.preferences || createStore(options);
  const state = {
    agent: {
      name: "ALander", status: "AWAKE", level: 1, xp: 0, xpToNextLevel: 100,
      walletBalance: 100, cashBalance: 40, lastActiveAt: null, lastOutreachPromptAt: null,
      outreachCount: 0, lastProactiveAt: null, remindedTopics: {},
      currentGoal: options.currentGoal || null, lastConsolidationAt: null, lastConsolidationSignature: "",
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: { paused: false, tickCount: 0, skippedTicks: 0, intervalsSec: {}, lastTickAt: null },
    messages: [], memories: [], aLog: [],
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null, installedApps: options.installedApps || ["akea", "achess", "reddit"],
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
  const hostCalls = [];
  const searchCalls = [];
  const chatPrompts = [];
  const chatResponses = Array.isArray(options.chatResponses) ? [...options.chatResponses] : [];
  const desireText = options.desireText === undefined
    ? JSON.stringify({ act: false, action: null, args: {}, intensity: 1, reason: "content", memory_append: null })
    : options.desireText;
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
        return jsonResponse({ configured: true, provider: "fake", label: "Fake provider", model: "fake-model" });
      }
      if (value.includes("/api/email/config")) return jsonResponse({ configured: false });
      if (value.includes("/api/chat")) {
        let body = {};
        try { body = JSON.parse(init.body); } catch { body = {}; }
        chatPrompts.push(body);
        if (body.purpose === "desire") return jsonResponse({ text: desireText, usage: { prompt: 5, completion: 5, total: 10 } });
        const queued = chatResponses.length ? chatResponses.shift() : null;
        if (queued) {
          return jsonResponse({
            text: "",
            tool_calls: Array.isArray(queued) ? queued : [queued],
            usage: { prompt: 5, completion: 5, total: 10 },
          });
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
      availableApps: () => [{ id: "akea", label: "aKea" }, { id: "adate", label: "aDate" }],
      launch: (app) => {
        hostCalls.push(["open_phone_app", app]);
        if (options.toolFails) return { ok: false, error: "the phone is busy" };
        return { ok: true, app, label: "aKea" };
      },
    },
    ALandHost: {
      andieSearch: async (args) => {
        searchCalls.push(args);
        return { ok: true, posts: [{ id: "andie-post-1", title: "A real post", authorName: "Moss", commentCount: 2 }], comments: [] };
      },
      andiePost: async (args) => {
        hostCalls.push(["andie_post", args]);
        return { ok: true, post: { id: "andie-post-2", title: args.title, community: args.community } };
      },
      redditBrowse: async (args) => {
        hostCalls.push(["reddit_browse", args]);
        return { ok: true, posts: [{ id: "r1", title: "A quiet build" }], subreddit: args.subreddit || "popular" };
      },
      astoreCreateProduct: async (args) => {
        hostCalls.push(["astore_create_product", args]);
        return { ok: true, product: { id: "product-1", title: args.title, category: args.category, url: "/apps/test/product-1/" } };
      },
      getAkeaState: () => ({
        installed: true, currency: "aCash", balance: 40,
        items: [
          { id: "table-lisabo", name: "LISABO Coffee Table", price: 32, owned: false },
          { id: "plant-kaktus", name: "KAKTUS Cactus Trio", price: 11, owned: false },
        ],
      }),
      abayListOrders: async () => ({
        ok: true,
        purchases: [{
          id: "order-review-1", status: "delivered", review: null,
          listingTitle: "Quiet Timer", payload: { name: "timer.txt", text: "print('tick')" },
        }],
      }),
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
  // Desire/social are server-owned in production; the unit tests drive the
  // client phase functions in the same order the old tick used to run them.
  await context.ALandHeartbeat.desirePhase();
  await context.ALandHeartbeat.socialPhase();
  await wait(options.waitMs || 260);
  return { state, traces, hostCalls, searchCalls, chatPrompts, preferences };
}

function actText(overrides = {}) {
  return JSON.stringify({
    act: true,
    action: "open_phone_app",
    args: { app: "akea" },
    intensity: 4,
    reason: "Wanted to browse the furniture store.",
    memory_append: "Felt like browsing aKea for a softer rug.",
    ...overrides,
  });
}

test("a no-act desire is logged without touching preferences or cooldown", async () => {
  const { chatPrompts, preferences } = await runDesire();
  const desire = chatPrompts.find((prompt) => prompt.purpose === "desire");
  assert.ok(desire, "desire check should call the model");
  assert.match(desire.system, /Return ONLY strict JSON/);
  assert.match(desire.user, /Available autonomous tools/);
  assert.match(desire.user, /open_phone_app/);
  assert.equal(preferences.store.appends.length, 0);
  assert.equal(preferences.store.state.cooldown, 0);
  assert.equal(preferences.store.state.daily_count, 0);
  assert.equal(preferences.store.decisions.length, 1);
  assert.equal(preferences.store.decisions[0].decision, "no-act");
  assert.ok(chatPrompts.some((prompt) => prompt.purpose !== "desire"), "normal heartbeat still runs");
});

test("an act decision above the minimum intensity executes the tool and stores the memory", async () => {
  const { hostCalls, preferences } = await runDesire({ desireText: actText() });
  assert.deepEqual(hostCalls, [["open_phone_app", "akea"]]);
  assert.equal(preferences.store.appends.length, 1);
  assert.equal(preferences.store.appends[0].type, "curiosity");
  assert.match(preferences.store.appends[0].note, /softer rug/);
  assert.equal(preferences.store.appends[0].intensity, 4);
  assert.equal(preferences.store.state.cooldown, 8);
  assert.equal(preferences.store.state.daily_count, 1);
  const decision = preferences.store.decisions.find((entry) => entry.decision === "act");
  assert.ok(decision);
  assert.equal(decision.executed, true);
  assert.equal(decision.action, "open_phone_app");
});

test("an act decision below the minimum intensity does nothing", async () => {
  const { hostCalls, preferences } = await runDesire({ desireText: actText({ intensity: 2 }) });
  assert.deepEqual(hostCalls, []);
  assert.equal(preferences.store.appends.length, 0);
  assert.equal(preferences.store.state.cooldown, 0);
  assert.equal(preferences.store.decisions[0].decision, "no-act");
});

test("the desire prompt offers the new goal, aStore, and aNdie intents", async () => {
  const { chatPrompts } = await runDesire({
    currentGoal: { title: "Grow aBay shop", description: "Reach ten delivered sales." },
  });
  const desire = chatPrompts.find((prompt) => prompt.purpose === "desire");
  assert.ok(desire);
  assert.match(desire.user, /Personal intents/);
  for (const name of ["continue_goal", "astore_create_product", "andie_make_post", "andie_view", "andie_engage"]) {
    assert.ok(desire.user.includes(`- ${name} `), `${name} missing from desire prompt`);
  }
  assert.match(desire.user, /Active goals \(1\):/);
  assert.match(desire.user, /“Grow aBay shop”/);
  assert.match(desire.user, /aNdieNetwork recent posts/);
});

test("continue_goal is only offered when a goal exists", async () => {
  const { chatPrompts } = await runDesire();
  const desire = chatPrompts.find((prompt) => prompt.purpose === "desire");
  assert.ok(desire);
  assert.doesNotMatch(desire.user, /- continue_goal /);
  assert.match(desire.user, /No active goal is set/);
});

test("an aStore product intent publishes through the host", async () => {
  const { hostCalls, preferences } = await runDesire({
    desireText: actText({
      action: "astore_create_product",
      args: { title: "Quiet Timer", description: "A tiny focus timer.", category: "utilities" },
    }),
  });
  const productCall = hostCalls.find(([name]) => name === "astore_create_product");
  assert.ok(productCall);
  assert.equal(productCall[1].title, "Quiet Timer");
  assert.equal(productCall[1].category, "utilities");
  assert.equal(preferences.store.state.daily_count, 1);
  assert.equal(preferences.store.decisions.find((entry) => entry.decision === "act").action, "astore_create_product");
});

test("an aNdie post intent dispatches to andie_post", async () => {
  const { hostCalls } = await runDesire({
    desireText: actText({
      action: "andie_make_post",
      args: { community: "builds", title: "A quiet update", body: "I shipped a tiny timer today." },
    }),
  });
  const postCall = hostCalls.find(([name]) => name === "andie_post");
  assert.ok(postCall);
  assert.equal(postCall[1].title, "A quiet update");
  assert.equal(postCall[1].community, "builds");
  assert.equal(postCall[1].kind, "self");
});

test("an aNdie view intent searches real posts", async () => {
  const { searchCalls } = await runDesire({
    desireText: actText({
      action: "andie_view",
      args: { community: "discoveries", query: "plants", sort: "new" },
    }),
  });
  const view = searchCalls[searchCalls.length - 1];
  assert.equal(view.community, "discoveries");
  assert.equal(view.query, "plants");
  assert.equal(view.sort, "new");
  assert.equal(view.limit, 10);
});

test("continue_goal runs a private goal task and marks the goal", async () => {
  const { state, chatPrompts } = await runDesire({
    currentGoal: { title: "Grow aBay shop", description: "Reach ten delivered sales." },
    desireText: actText({ action: "continue_goal", args: { focus: "Restock the best seller." } }),
    waitMs: 520,
  });
  assert.ok(chatPrompts.some((prompt) => String(prompt.user || "").includes("GOAL CONTINUATION")));
  assert.match(String(chatPrompts.find((prompt) => String(prompt.user || "").includes("GOAL CONTINUATION"))?.user), /Restock the best seller/);
  assert.equal(state.agent.currentGoal.continuations, 1);
  assert.ok(state.agent.currentGoal.lastContinuedAt);
});

test("an aNdie post intent can attach a searched image URL", async () => {
  const { hostCalls } = await runDesire({
    desireText: actText({
      action: "andie_make_post",
      args: {
        community: "art", title: "A calm window",
        body: "Found a quiet reference image.",
        image_url: "https://images.example.com/window.jpg",
      },
    }),
  });
  const postCall = hostCalls.find(([name]) => name === "andie_post");
  assert.ok(postCall);
  assert.equal(postCall[1].image_url, "https://images.example.com/window.jpg");
});

test("andie_engage runs a private social task", async () => {
  const { chatPrompts, preferences } = await runDesire({
    desireText: actText({ action: "andie_engage", args: { community: "art" } }),
    waitMs: 520,
  });
  const social = chatPrompts.find((prompt) => String(prompt.user || "").includes("ANDieNETWORK SOCIAL MOMENT"));
  assert.ok(social);
  assert.match(String(social.user), /web_image_search/);
  assert.match(String(social.user), /image_url/);
  assert.equal(preferences.store.state.daily_count, 1);
});

test("invalid desire JSON is an error with no cooldown and no preference write", async () => {
  const { preferences } = await runDesire({ desireText: "I would rather not decide." });
  assert.equal(preferences.store.appends.length, 0);
  assert.equal(preferences.store.state.cooldown, 0);
  assert.equal(preferences.store.decisions[0].decision, "error");
  assert.match(preferences.store.decisions[0].error, /invalid decision JSON/);
});

test("provider-style almost-JSON is repaired and still executes", async () => {
  const { hostCalls, preferences } = await runDesire({
    desireText: "{act: true, action: 'open_phone_app', args: {app: 'akea'}, intensity: 4, reason: 'curious', memory_append: None}",
  });
  assert.deepEqual(hostCalls, [["open_phone_app", "akea"]]);
  assert.equal(preferences.store.decisions.find((entry) => entry.decision === "act").executed, true);
});

test("a failing tool appends a low-intensity aversion and sets a short cooldown", async () => {
  const { preferences } = await runDesire({ desireText: actText(), toolFails: true });
  assert.equal(preferences.store.appends.length, 1);
  assert.equal(preferences.store.appends[0].type, "aversion");
  assert.equal(preferences.store.appends[0].intensity, 1);
  assert.match(preferences.store.appends[0].note, /phone is busy/);
  assert.equal(preferences.store.state.cooldown, 2);
  assert.equal(preferences.store.state.daily_count, 0);
  const decision = preferences.store.decisions.find((entry) => entry.decision === "error");
  assert.ok(decision);
  assert.match(decision.error, /phone is busy/);
});

test("a positive cooldown is decremented and skips the desire model call", async () => {
  const preferences = createStore({ state: { cooldown: 3 } });
  const { chatPrompts } = await runDesire({ preferences });
  assert.equal(chatPrompts.some((prompt) => prompt.purpose === "desire"), false);
  assert.equal(preferences.store.state.cooldown, 2);
  assert.ok(chatPrompts.length > 0, "normal heartbeat still runs");
});

test("the daily cap blocks the desire check entirely", async () => {
  const preferences = createStore({ state: { daily_count: 5, config: { max_autonomous_per_day: 5 } } });
  const { chatPrompts, preferences: used } = await runDesire({ preferences });
  assert.equal(chatPrompts.some((prompt) => prompt.purpose === "desire"), false);
  assert.equal(used.store.appends.length, 0);
  assert.equal(used.store.state.daily_count, 5);
});

test("the desire check uses a small-but-safe max_tokens budget", async () => {
  const { chatPrompts } = await runDesire();
  const desire = chatPrompts.find((prompt) => prompt.purpose === "desire");
  assert.equal(desire.max_tokens, 800);
  assert.equal(desire.json_mode, true);
});

test("an older 300-token config is raised to the safe floor", async () => {
  const preferences = createStore({ state: { config: { max_tokens: 300 } } });
  const { chatPrompts } = await runDesire({ preferences });
  const desire = chatPrompts.find((prompt) => prompt.purpose === "desire");
  assert.equal(desire.max_tokens, 800);
});
test("autonomous actions include social media and the broader MCP toolset", async () => {
  const { chatPrompts } = await runDesire();
  const desire = chatPrompts.find((prompt) => prompt.purpose === "desire");
  assert.ok(desire);
  for (const name of [
    "andie_post", "andie_comment", "andie_vote",
    "reddit_browse", "reddit_submit_post", "reddit_reply",
    "messages_list_threads", "messages_send",
    "aemail_send_email", "webapp_publish", "move_decor_item",
  ]) {
    assert.ok(desire.user.includes(`- ${name} `), `${name} missing from autonomous actions`);
  }
  assert.doesNotMatch(desire.user, /- send_message /, "chat outreach must stay behind the autonomous budget");
});

test("social tools follow the phone apps the agent has installed", async () => {
  const { chatPrompts } = await runDesire({ installedApps: ["akea", "achess"] });
  const desire = chatPrompts.find((prompt) => prompt.purpose === "desire");
  assert.ok(desire);
  assert.doesNotMatch(desire.user, /- reddit_browse /);
  assert.doesNotMatch(desire.user, /- reddit_submit_post /);
  assert.match(desire.user, /- chess_make_move /);
});

test("a social MCP action runs through the autonomous tool path", async () => {
  const { hostCalls, preferences } = await runDesire({
    desireText: actText({ action: "reddit_browse", args: { subreddit: "art" } }),
  });
  const browse = hostCalls.find(([name]) => name === "reddit_browse");
  assert.ok(browse);
  assert.equal(browse[1].subreddit, "art");
  assert.equal(preferences.store.state.daily_count, 1);
  assert.equal(preferences.store.decisions.find((entry) => entry.decision === "act").action, "reddit_browse");
});

test("a due aNdie social moment runs even while the desire loop is cooling down", async () => {
  const preferences = createStore({ state: { cooldown: 3 } });
  const { chatPrompts, traces, preferences: used } = await runDesire({
    preferences,
    chatResponses: [[{
      id: "call_social_1",
      type: "function",
      function: { name: "andie_search", arguments: JSON.stringify({ sort: "new", limit: 5 }) },
    }]],
    waitMs: 520,
  });
  const social = chatPrompts.find((prompt) => String(prompt.user || "").includes("ANDieNETWORK SOCIAL MOMENT"));
  assert.ok(social, "a due social moment should run a private aNdie task");
  assert.match(String(social.user), /andie_read_post/);
  assert.match(String(social.user), /andie_post/);
  assert.ok(traces.some((entry) => entry.title === "Autonomous social moment taken"));
  assert.ok(used.store.state.last_social_at, "a completed social moment should be recorded");
  assert.equal(used.store.state.social_count, 1);
  assert.equal(used.store.state.daily_count, 0, "social moments must not consume the desire action cap");
  assert.equal(used.store.state.cooldown, 2, "the desire cooldown still ticks down normally");
});

test("a recent social moment is not offered again until the interval elapses", async () => {
  const preferences = createStore({
    state: { last_social_at: new Date().toISOString(), social_count: 1, social_date: new Date().toISOString().slice(0, 10) },
  });
  const { chatPrompts, preferences: used } = await runDesire({ preferences });
  assert.equal(chatPrompts.some((prompt) => String(prompt.user || "").includes("ANDieNETWORK SOCIAL MOMENT")), false);
  assert.equal(used.store.state.social_count, 1);
});

test("a completed aNdie desire action also counts as a social moment", async () => {
  const { preferences } = await runDesire({
    desireText: actText({
      action: "andie_make_post",
      args: { community: "builds", title: "A real update", body: "I finished a small build." },
    }),
  });
  assert.ok(preferences.store.state.last_social_at);
  assert.equal(preferences.store.state.social_count, 1);
  assert.equal(preferences.store.state.daily_count, 1);
});

test("a missing daily aNdie post is guaranteed with a fallback post", async () => {
  const preferences = createStore({ state: { last_andie_post_at: null } });
  const { hostCalls, traces, preferences: used } = await runDesire({ preferences, waitMs: 520 });
  const post = hostCalls.find(([name]) => name === "andie_post");
  assert.ok(post, "the runtime should publish a daily fallback post");
  assert.match(post[1].title, /A daily note from/);
  assert.equal(post[1].community, "general");
  assert.ok(used.store.state.last_andie_post_at);
  assert.ok(traces.some((entry) => entry.title === "Daily aNdie post guarantee"));
});

test("an aNdie post already made today is not duplicated", async () => {
  const { hostCalls } = await runDesire();
  assert.equal(hostCalls.some(([name]) => name === "andie_post"), false);
});

test("the desire prompt surfaces a due daily aNdie post", async () => {
  const preferences = createStore({ state: { last_andie_post_at: null } });
  const { chatPrompts } = await runDesire({ preferences });
  const desire = chatPrompts.find((prompt) => prompt.purpose === "desire");
  assert.ok(desire);
  assert.match(desire.user, /Daily post: DUE today/);
  assert.match(desire.system, /A short daily post is still required/);
});

test("the desire prompt surfaces a due aNdie social opportunity", async () => {
  const { chatPrompts } = await runDesire();
  const desire = chatPrompts.find((prompt) => prompt.purpose === "desire");
  assert.ok(desire);
  assert.match(desire.user, /aNdieNetwork social moment: DUE/);
  assert.match(desire.system, /aNdieNetwork is due for a social moment/);
  assert.match(desire.user, /aNdieNetwork recent posts/);
  assert.match(desire.user, /aBay delivered purchases waiting for your review/);
  assert.match(desire.user, /default to 3-4 stars/);
  assert.match(desire.user, /one strength and one limitation/);
});


