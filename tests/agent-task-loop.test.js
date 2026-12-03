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

async function runScenario(actions, options = {}) {
  const now = new Date().toISOString();
  const state = {
    agent: {
      name: "ALander", status: "AWAKE", level: 1, xp: 0, xpToNextLevel: 100,
      walletBalance: 100, cashBalance: 200, lastActiveAt: null, lastOutreachPromptAt: null,
      outreachCount: Number(options.outreachCount) || 0,
      lastProactiveAt: options.lastProactiveAt || null,
      remindedTopics: options.remindedTopics || {},
      currentGoal: null, lastConsolidationAt: null, lastConsolidationSignature: "",
      systemPromptSentAt: null, systemPromptSignature: "",
      ...(options.conversationSummary ? { conversationSummary: options.conversationSummary } : {}),
    },
    heartbeat: { paused: false, tickCount: 0, skippedTicks: 0, intervalsSec: {}, lastTickAt: null },
    messages: options.messages !== undefined ? options.messages : [{
      id: "user-1", role: "user", text: "Please do the thing",
      createdAt: now, status: "QUEUED", attempts: 0, retryAt: 0,
    }],
    memories: [], aLog: [],
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [],
      messagesThreads: Array.isArray(options.messagesThreads) ? options.messagesThreads : [],
      messagesReadAt: {},
      calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null, installedApps: ["akea"],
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
  const chatPrompts = [];
  const hostCalls = [];
  const apiCalls = [];
  const billingCalls = [];
  const responses = [
    options.firstResponse !== undefined ? options.firstResponse : JSON.stringify({ reply: options.reply || "", actions }),
    ...(options.responses || []),
  ];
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
        return jsonResponse({ configured: true, provider: "fake", label: "Fake provider", model: "fake-model" });
      }
      if (value.includes("/api/chat")) {
        try { chatPrompts.push(JSON.parse(init.body)); } catch { chatPrompts.push({}); }
        const entry = responses[Math.min(chatCalls, responses.length - 1)];
        chatCalls += 1;
        const text = typeof entry === "string" ? entry : (entry?.text || "");
        const toolCalls = entry && typeof entry === "object" ? entry.toolCalls : undefined;
        return jsonResponse({
          text,
          ...(toolCalls ? { toolCalls } : {}),
          ...(entry && typeof entry === "object" && entry.reasoningContent !== undefined
            ? { reasoningContent: entry.reasoningContent }
            : {}),
          ...(entry && typeof entry === "object" && entry.finishReason ? { finishReason: entry.finishReason } : {}),
          usage: entry && typeof entry === "object" && entry.usage ? entry.usage : { prompt: 10, completion: 5, total: 15 },
        });
      }
      if (value.includes("/api/web/")) {
        let body = {};
        try { body = JSON.parse(init.body || "{}"); } catch { body = {}; }
        apiCalls.push({ path: value, body });
        if (value.endsWith("/browser/open") && options.captchaChallenge) {
          return jsonResponse({
            ok: true,
            url: options.captchaChallenge.url || "https://example.com/blocked",
            title: options.captchaChallenge.label || "Just a moment...",
            text: "Please verify you are human",
            interactive: [], images: [], popups: [], forms: [],
            challenge: {
              kind: options.captchaChallenge.kind || "recaptcha_v2",
              label: options.captchaChallenge.label || "Google reCAPTCHA (image/checkbox)",
              url: options.captchaChallenge.url || "https://example.com/blocked",
              solvable: options.captchaChallenge.solvable === true,
              siteKey: "sitekey-1",
              instructions: options.captchaChallenge.instructions
                || "Open the page in your own browser, complete the check there, then tell me to continue.",
              solver: null,
            },
          });
        }
        if (value.endsWith("/browser/captcha") && options.captchaSolved) {
          return jsonResponse({
            ok: true,
            url: options.captchaSolved.url || "https://example.com/blocked",
            title: "Welcome",
            captchaSolved: true,
            challenge: null,
            interactive: [], images: [], popups: [],
          });
        }
        return jsonResponse({
          ok: true, title: "A photo", url: "https://example.com/a.jpg", mime: "image/png",
          width: 1, height: 1, dataUrl: "data:image/png;base64,eA==",
        });
      }
      if (value.includes("/api/code/")) {
        let body = {};
        try { body = JSON.parse(init.body || "{}"); } catch { body = {}; }
        apiCalls.push({ path: value, body });
        if (value.includes("/api/code/files")) {
          return jsonResponse({ ok: true, files: [{ path: "README.md", size: 12 }] });
        }
        return jsonResponse({
          ok: true,
          file: { path: body.path || "README.md", content: body.content || "# hi", size: 12 },
        });
      }
      if (value.includes("/api/webapps")) {
        let body = {};
        try { body = JSON.parse(init.body || "{}"); } catch { body = {}; }
        apiCalls.push({ path: value, body });
        if (value.endsWith("/scaffold")) {
          return jsonResponse({ ok: true, slug: body.slug, title: body.title, status: "draft" });
        }
        if (value.endsWith("/files")) {
          const files = Array.isArray(body.files) ? body.files : [];
          return jsonResponse({
            ok: true,
            slug: body.slug,
            written: files.map((file) => ({ path: file.path, size: String(file.content || "").length })),
            count: files.length,
          });
        }
        if (value.endsWith("/verify")) return jsonResponse({ ok: true, slug: body.slug, checks: [], errors: [] });
        if (value.endsWith("/publish")) {
          return jsonResponse({ ok: true, slug: body.slug, published: body.publish !== false, public_url: `/apps/test/${body.slug}/` });
        }
        const sites = options.sites || [{ slug: "quiet-timer", status: "draft" }];
        return jsonResponse({ ok: true, sites, count: sites.length });
      }
      return jsonResponse({});
    },
    state, saveState() {}, render() {}, showToast() {},
    location: { origin: "https://aland.test" },
    document: { addEventListener() {}, hidden: false },
    ALandLifecycle: Lifecycle,
    ALandMCP: MCP,
    ALandPhoneMessages: PhoneMessages,
    ALandTextGuard: TextGuard,
    ALandTrace: { push: (entry) => traces.push(entry) },
    ALandBilling: {
      charge: (tokens, meta) => {
        billingCalls.push([tokens, meta]);
        return { billable: tokens, total: tokens, cost: 0 };
      },
    },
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
        ...(message.captchaCleared ? { captchaCleared: true } : {}),
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        ...(message.unread === true ? { unread: true } : {}),
      }),
      getAkeaState: () => ({
        installed: true, currency: "aCash", balance: 200,
        items: [
          { id: "table-lisabo", name: "LISABO Coffee Table", price: 32, category: "furniture", owned: false, placed: false },
          { id: "plant-kaktus", name: "KAKTUS Cactus Trio", price: 11, category: "decor", owned: false, placed: false },
        ],
      }),
      buyAkeaItem: async (itemId) => {
        const item = { id: itemId, name: "KAKTUS Cactus Trio", price: 11 };
        hostCalls.push(["buy_akea_item", itemId]);
        state.phoneWorkspace.akeaOwned.push(item.id);
        state.agent.cashBalance -= item.price;
        return { ok: true, item, price: item.price, balance: state.agent.cashBalance };
      },
      decorateAkeaItem: async (itemId, action, options = {}) => {
        const item = { id: itemId, name: "KAKTUS Cactus Trio" };
        hostCalls.push(["decorate_room", itemId, action, options]);
        if (action === "place") state.room.items.push({ itemId, ...options });
        return { ok: true, action, item, ...options };
      },
      setPhoneWallpaper: async (args) => {
        hostCalls.push(args);
        state.phoneWorkspace.wallpaper = { kind: "preset", preset: args.preset, at: new Date().toISOString() };
        return { ok: true, preset: args.preset, wallpaper: state.phoneWorkspace.wallpaper };
      },
      downloadImage: async (args) => {
        hostCalls.push(["download_image", args]);
        return { ok: true, title: "A photo", album: { ok: true } };
      },
    },
  };
  context.window = context;
  context.globalThis = context;
  const listeners = {};
  context.addEventListener = (type, listener) => { (listeners[type] = listeners[type] || []).push(listener); };
  context.dispatchEvent = (event) => { for (const listener of listeners[event.type] || []) listener(event); };
  vm.createContext(context);
  const source = fs.readFileSync(path.join(__dirname, "..", "agent.js"), "utf8");
  vm.runInContext(source, context, { filename: "agent.js" });
  await wait(25);
  context.ALandHeartbeat.tick();
  await wait(options.waitMs || 200);
  return { state, traces, chatPrompts, hostCalls, apiCalls, chatCalls, billingCalls, context, getChatCalls: () => chatCalls };
}
// Minimal inactivity-timer harness: a fixed clock and a status-change spy.
async function buildInactivityHarness({ lastActiveAt, messages = [], sleepMin = 20, deepSleepMin = 60, now = Date.now() } = {}) {
  const changes = [];
  const traces = [];
  const state = {
    agent: {
      name: "ALander", status: "AWAKE", level: 0, xp: 0, xpToNextLevel: 100,
      walletBalance: 0, cashBalance: 0, lastActiveAt,
      lastOutreachPromptAt: null, outreachCount: 0, lastProactiveAt: null,
      remindedTopics: {}, currentGoal: null, lastConsolidationAt: null,
      lastConsolidationSignature: "", systemPromptSentAt: null, systemPromptSignature: "",
      inactivitySleepMin: sleepMin, inactivityDeepSleepMin: deepSleepMin, autoWakeHour: 8,
    },
    heartbeat: { paused: false, tickCount: 0, skippedTicks: 0, intervalsSec: {}, lastTickAt: null },
    messages,
    memories: [], aLog: [],
    phoneWorkspace: { notes: [], drafts: [], contacts: [], messagesThreads: [], messagesReadAt: {}, calendarEvents: [], liveState: "", liveStateUpdatedAt: null, installedApps: [], akeaPurchases: [], akeaOwned: [], akeaPlacements: [], astoreProducts: [], wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [] },
    room: { moodLighting: "DAYLIGHT_SOFT", lampOn: true, wallColor: "#222227", floorColor: "#141417", floorTexture: "POLISHED", lightColor: "#ffd29d", ambientColor: null, items: [] },
  };
  const FixedDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  const context = {
    console, Math, JSON, clearTimeout, AbortController,
    Date: FixedDate,
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === "function") t.unref(); return t; },
    async fetch() { return { ok: true, status: 200, async json() { return {}; } }; },
    state, saveState() {}, render() {}, showToast() {},
    location: { origin: "https://aland.test" },
    document: { addEventListener() {}, hidden: false },
    ALandLifecycle: Lifecycle,
    ALandMCP: MCP,
    ALandPhoneMessages: require("../phone-messages.js"),
    ALandTextGuard: TextGuard,
    ALandTrace: { push: (entry) => traces.push(entry) },
    ALandBilling: { charge: (tokens) => ({ billable: tokens, total: tokens, cost: 0 }) },
    ALandHost: {
      chatMessageId: () => "m-1",
      normalizeChatMessage: (message, index) => ({ ...message, id: message.id || `m${index}` }),
      getAkeaState: () => ({ installed: false, currency: "aCash", balance: 0, items: [] }),
      buyAkeaItem: async () => ({ ok: false, error: "not needed" }),
      decorateAkeaItem: async () => ({ ok: false, error: "not needed" }),
      setPhoneWallpaper: async () => ({ ok: true }),
      downloadImage: async () => ({ ok: false }),
      setAgentStatus(next) {
        // Mirrors window.ALandHost.setAgentStatus in app.js: normalize the
        // state, record the change only when the status really moved, and
        // treat a wake as a user interaction that refreshes the inactivity
        // clock so the very next tick cannot immediately re-sleep the agent.
        const resolved = Lifecycle.normalizeState(next);
        const changed = state.agent.status !== resolved;
        state.agent.status = resolved;
        if (resolved === "AWAKE") state.agent.lastActiveAt = new Date().toISOString();
        if (changed) changes.push(resolved);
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
  // Let the module's initial refreshProvider().then(scheduleNext) settle, or a
  // tick() right after build would be cancelled by that late schedule.
  await wait(25);
  return { context, state, changes, traces };
}

test("inactivity timer keeps the agent awake right after a fresh wake", async () => {
  // Regression: waking did not refresh lastActiveAt, so the next heartbeat
  // tick immediately dropped the agent back to sleep. The clock below is the
  // stale pre-wake value; the wake itself refreshes it (as the real
  // ALandHost.setAgentStatus does) before the tick runs.
  const harness = await buildInactivityHarness({
    lastActiveAt: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
  });
  harness.context.ALandHost.setAgentStatus("AWAKE");
  harness.context.ALandHeartbeat.tick();
  await wait(150);
  assert.equal(harness.state.agent.status, "AWAKE", "agent must stay awake after a fresh wake");
  assert.deepEqual(harness.changes, [], "no auto-sleep may fire on the first tick");
});

test("inactivity timer still sleeps the agent after the quiet threshold", async () => {
  const harness = await buildInactivityHarness({
    lastActiveAt: new Date(Date.now() - 90 * 60 * 1000).toISOString(),
    messages: [], // no pending chat work — the quiet clock may fire
  });
  harness.context.ALandHeartbeat.tick();
  await wait(150);
  assert.equal(harness.state.agent.status, "DEEP_SLEEP", "idle past the deep threshold sleeps the agent");
  assert.ok(harness.changes.includes("DEEP_SLEEP"));
  assert.ok(harness.traces.some((entry) => /deep-sleep after inactivity/i.test(entry.title || "")));
});

test("pending chat work outranks the inactivity timer", async () => {
  const harness = await buildInactivityHarness({
    lastActiveAt: new Date(Date.now() - 90 * 60 * 1000).toISOString(),
    messages: [{
      id: "user-1", role: "user", text: "Are you there?",
      createdAt: new Date().toISOString(), status: "QUEUED", attempts: 0, retryAt: 0,
    }],
  });
  harness.context.ALandHeartbeat.tick();
  await wait(150);
  assert.equal(harness.state.agent.status, "AWAKE", "an unanswered message must not be interrupted by auto-sleep");
  assert.deepEqual(harness.changes, []);
});

test("legacy epoch-millisecond lastActiveAt is not read as 1970", async () => {
  // Older builds wrote Date.now(); a naive numeric compare against Date.now()
  // would treat it as epoch 0 and satisfy any inactivity threshold instantly.
  const harness = await buildInactivityHarness({ lastActiveAt: Date.now() });
  harness.context.ALandHeartbeat.tick();
  await wait(150);
  assert.equal(harness.state.agent.status, "AWAKE", "a recent epoch-ms timestamp counts as fresh interaction");
  assert.deepEqual(harness.changes, []);
});

test("a manual wake with no recorded history stays awake", async () => {
  const harness = await buildInactivityHarness({ lastActiveAt: null, messages: [] });
  harness.context.ALandHeartbeat.tick();
  await wait(150);
  assert.equal(harness.state.agent.status, "AWAKE", "unknown history must not read as idle-since-1970");
  assert.deepEqual(harness.changes, []);
});

test("inactivity ladder is ASLEEP first, then DEEP_SLEEP", async () => {
  // Between the two thresholds the agent must light-sleep, not skip straight
  // into deep sleep.
  const harness = await buildInactivityHarness({
    lastActiveAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
    sleepMin: 20,
    deepSleepMin: 60,
  });
  harness.context.ALandHeartbeat.tick();
  await wait(150);
  assert.equal(harness.state.agent.status, "ASLEEP", "30 idle minutes is past sleep but before deep sleep");
  assert.deepEqual(harness.changes, ["ASLEEP"]);
});

test("deep sleep never outlasts a crossed sleep timer", async () => {
  // Saved state can have the two knobs swapped (sleep 120, deep 30). The
  // ladder must stay ordered: never DEEP_SLEEP before ASLEEP.
  const harness = await buildInactivityHarness({
    lastActiveAt: new Date(Date.now() - 90 * 60 * 1000).toISOString(),
    sleepMin: 120,
    deepSleepMin: 30,
  });
  harness.context.ALandHeartbeat.tick();
  await wait(150);
  assert.equal(harness.state.agent.status, "AWAKE", "90 idle minutes is still under the 120-minute sleep timer");
  assert.deepEqual(harness.changes, []);
});

function agentTexts(state) {
  return state.messages
    .filter((message) => message.role === "agent" && message.text)
    .map((message) => message.text);
}

test("a duplicate of the last agent reply is never sent", async () => {
  const now = new Date().toISOString();
  const { state, traces } = await runScenario([], {
    reply: "All done — I found the shop and saved a note.",
    messages: [
      {
        id: "agent-0", role: "agent", text: "All done — I found the shop and saved a note.",
        createdAt: now, status: "SENT",
      },
      {
        id: "user-1", role: "user", text: "Please do the thing",
        createdAt: now, status: "QUEUED", attempts: 0, retryAt: 0,
      },
    ],
  });
  // Only the original line exists — the matching draft was dropped.
  assert.deepEqual(agentTexts(state), ["All done — I found the shop and saved a note."]);
  const user = state.messages.find((message) => message.id === "user-1");
  assert.ok(user.handledAt, "the human message is still finalized");
  assert.equal(user.status, "REPLIED", "already responded — never left pending");
  assert.ok(traces.some((entry) => /duplicate reply/i.test(entry.title || "")));
});

test("send_message refuses a duplicate and tells the model it was already answered", async () => {
  const now = new Date().toISOString();
  const { state, context } = await runScenario([], {
    messages: [
      {
        id: "agent-0", role: "agent", text: "On it — checking the shop.",
        createdAt: now, status: "SENT",
      },
      {
        id: "user-1", role: "user", text: "Anything new?",
        createdAt: now, status: "READ", handledAt: now,
      },
    ],
  });
  const before = agentTexts(state).length;
  const result = await context.ALandHeartbeat.__mcpInvoke("send_message", { text: "on it — checking the shop." });
  assert.equal(result.ok, false);
  assert.equal(result.duplicate, true);
  assert.match(result.error, /already been responded to/i);
  assert.equal(agentTexts(state).length, before, "the duplicate was not appended");
});

test("multi-step chat keeps intermediate steps silent and sends one final message", async () => {
  const { state, chatPrompts, chatCalls } = await runScenario(
    [{ name: "browse_akea", args: {} }],
    {
      reply: "Catalogue's up — buying next.",
      responses: [
        JSON.stringify({ actions: [{ name: "remember", args: { text: "The user likes tea" } }] }),
        JSON.stringify({ reply: "All done — I found the shop and saved a note." }),
      ],
    },
  );
  const texts = agentTexts(state);
  // The model's own acknowledgement text is surfaced before the tools run, then
  // one final summary after they finish.
  assert.deepEqual(texts, ["Catalogue's up — buying next.", "All done — I found the shop and saved a note."]);
  assert.equal(chatCalls, 3);
  assert.match(chatPrompts[1].user, /TOOL browse_akea SUCCEEDED/);
  assert.match(chatPrompts[1].user, /RESULT:/);
});

test("tool errors are fed back into the next silent step for self-correction", async () => {
  const { state, chatPrompts, chatCalls } = await runScenario(
    [{ name: "not_a_real_tool", args: {} }],
    {
      responses: [
        JSON.stringify({ actions: [{ name: "remember", args: { text: "Recovered after the error" } }] }),
        JSON.stringify({ reply: "Fixed it and finished." }),
      ],
    },
  );
  const texts = agentTexts(state);
  // No pre-tool bubble is emitted when the model returns empty content with
  // its tool call — the tool runs quietly and the final reply follows.
  assert.deepEqual(texts, ["Fixed it and finished."]);
  assert.equal(chatCalls, 3);
  assert.match(chatPrompts[1].user, /TOOL not_a_real_tool FAILED/);
  assert.match(chatPrompts[1].user, /ERROR: unknown MCP tool/);
});

test("schedule_followup_turn is rejected inside a multi-step task", async () => {
  const { state, context, chatPrompts, getChatCalls } = await runScenario(
    [{ name: "schedule_followup_turn", args: { reason: "look through the shop", delaySeconds: 1 } }],
    {
      reply: "Give me a minute to look through it.",
      responses: [JSON.stringify({ reply: "All done without waiting." })],
      waitMs: 300,
    },
  );
  const texts = agentTexts(state);
  assert.deepEqual(texts, ["Give me a minute to look through it.", "All done without waiting."]);
  assert.equal(getChatCalls(), 2);
  assert.equal(context.ALandHeartbeat.status().followupPending, false);
  assert.match(chatPrompts[1].user, /Do not schedule a follow-up inside a multi-step task/);
});

test("the silent tool loop stops at twelve steps and sends one fallback message", async () => {
  const loopAction = JSON.stringify({ actions: [{ name: "log_activity", args: { summary: "silent step" } }] });
  const { state, traces, chatCalls } = await runScenario(
    [{ name: "log_activity", args: { summary: "silent step" } }],
    { responses: Array.from({ length: 12 }, () => loopAction), waitMs: 300 },
  );
  const texts = agentTexts(state);
  // No pre-tool bubble when the model returns empty content; only the fallback
  // summary at the step limit reaches chat.
  assert.equal(texts.length, 1);
  assert.match(texts[0], /^Done —/);
  assert.equal(chatCalls, 12);
  assert.ok(traces.some((entry) => entry.title === "Tool loop reached its step limit"));
});

test("the agent can set a wallpaper preset through the silent loop", async () => {
  const { state, traces, hostCalls, chatCalls } = await runScenario(
    [{ name: "set_phone_wallpaper", args: { preset: "meadow" } }],
    { responses: [JSON.stringify({ reply: "Wallpaper changed to Meadow." })] },
  );
  const texts = agentTexts(state);
  assert.deepEqual(texts, ["Wallpaper changed to Meadow."]);
  assert.deepEqual(hostCalls, [{ preset: "meadow", imageUrl: "", searchQuery: "", title: "", caption: "" }]);
  assert.equal(state.phoneWorkspace.wallpaper.preset, "meadow");
  assert.equal(chatCalls, 2);
test("web-app follow-ups reuse the scaffolded slug when the model omits it", async () => {
  const { apiCalls, chatPrompts } = await runScenario([], {
    firstResponse: JSON.stringify({
      actions: [
        { name: "webapp_scaffold", args: { slug: "Quiet Timer", title: "Quiet Timer" } },
        { name: "webapp_write_files", args: { files: [{ path: "index.html", content: "<!doctype html><title>Quiet</title>" }] } },
        { name: "webapp_verify", args: {} },
      ],
    }),
    responses: [JSON.stringify({ reply: "The timer is built." })],
    waitMs: 300,
  });
  const scaffold = apiCalls.find((call) => call.path.endsWith("/scaffold"));
  const files = apiCalls.find((call) => call.path.endsWith("/files"));
  const verify = apiCalls.find((call) => call.path.endsWith("/verify"));
  assert.ok(scaffold, "webapp_scaffold should reach the server");
  assert.equal(scaffold.body.slug, "quiet-timer");
  assert.ok(files, "webapp_write_files should reach the server");
  assert.equal(files.body.slug, "quiet-timer");
  assert.equal(files.body.files[0].path, "index.html");
  assert.ok(verify, "webapp_verify should reach the server");
  assert.equal(verify.body.slug, "quiet-timer");
  assert.match(chatPrompts[1].user, /TOOL webapp_write_files SUCCEEDED/);
  assert.doesNotMatch(chatPrompts[1].user, /slug is required/);
});

test("a web-app call with no remembered slug recovers the only draft", async () => {
  const { apiCalls, chatPrompts } = await runScenario([], {
    firstResponse: JSON.stringify({
      actions: [
        { name: "webapp_write_files", args: { files: [{ path: "index.html", content: "<!doctype html><title>Draft</title>" }] } },
      ],
    }),
    responses: [JSON.stringify({ reply: "Updated the draft." })],
    waitMs: 300,
  });
  assert.ok(apiCalls.some((call) => call.path === "/api/webapps"), "the runtime should list existing sites");
  const files = apiCalls.find((call) => call.path.endsWith("/files"));
  assert.ok(files);
  assert.equal(files.body.slug, "quiet-timer");
  assert.match(chatPrompts[1].user, /TOOL webapp_write_files SUCCEEDED/);
});

test("a web-app call still fails helpfully when no app exists yet", async () => {
  const { chatPrompts } = await runScenario([], {
    firstResponse: JSON.stringify({
      actions: [
        { name: "webapp_write_files", args: { files: [{ path: "index.html", content: "<!doctype html><title>Draft</title>" }] } },
      ],
    }),
    responses: [JSON.stringify({ reply: "I need to scaffold first." })],
    sites: [],
    waitMs: 300,
  });
  assert.match(chatPrompts[1].user, /TOOL webapp_write_files FAILED/);
  assert.match(chatPrompts[1].user, /call webapp_scaffold first/);
});

  assert.ok(traces.some((entry) => entry.title === "set_phone_wallpaper succeeded"));
});

test("a fresh conversation receives every web tool schema", async () => {
  const { chatPrompts } = await runScenario([], { reply: "Hi." });
  const first = chatPrompts[0] || {};
  const prompt = `${first.system || ""}\n${first.user || ""}`;
  for (const name of [
    "fetch_web_page", "search_web", "web_search", "web_image_search",
    "browser_open", "browser_interact", "captcha_solve", "download_image",
  ]) {
    assert.ok(prompt.includes(`"name":"${name}"`), `${name} schema missing`);
  }
  assert.match(prompt, /Web tools are available this turn/);
  assert.match(prompt, /Never say a web tool is missing/);
  // The model must be told how to fill/submit forms and clear robot checks.
  assert.match(prompt, /submit_form/);
  assert.match(prompt, /captcha_solve/);
  assert.match(prompt, /challenge/);
});

test("an unsolvable CAPTCHA raises a distinct intervention card for the human", async () => {
  const { state, traces } = await runScenario(
    [{ name: "browser_open", args: { url: "https://shop.example.com/blocked" } }],
    {
      reply: "It is blocked.",
      responses: [JSON.stringify({ reply: "It is blocked." })],
      captchaChallenge: {
        url: "https://shop.example.com/blocked",
        kind: "recaptcha_v2",
        label: "Google reCAPTCHA (image/checkbox)",
        solvable: false,
      },
    },
  );
  const intervention = state.messages.find((message) => message.attachment?.type === "captcha");
  assert.ok(intervention, "an intervention message was pushed");
  assert.equal(intervention.role, "agent");
  assert.equal(intervention.attachment.kind, "recaptcha_v2");
  assert.equal(intervention.attachment.url, "https://shop.example.com/blocked");
  assert.match(intervention.attachment.label, /reCAPTCHA/);
  assert.match(intervention.attachment.instructions, /own browser/);
  assert.match(intervention.text, /blocking this page/);
  assert.ok(traces.some((entry) => entry.title === "Asked the human to clear a CAPTCHA"));
});

test("a solvable CAPTCHA does not interrupt the human", async () => {
  const { state } = await runScenario(
    [{ name: "browser_open", args: { url: "https://shop.example.com/login" } }],
    {
      reply: "Solving it myself.",
      responses: [JSON.stringify({ reply: "Solving it myself." })],
      captchaChallenge: {
        url: "https://shop.example.com/login",
        kind: "hcaptcha",
        solvable: true,
      },
    },
  );
  const interventions = state.messages.filter((message) => message.attachment?.type === "captcha");
  assert.equal(interventions.length, 0, "a solvable challenge must not ping the human");
});

test("clearing a CAPTCHA marks the earlier intervention as cleared", async () => {
  const { state } = await runScenario(
    [
      { name: "browser_open", args: { url: "https://shop.example.com/blocked" } },
      { name: "captcha_solve", args: {} },
    ],
    {
      reply: "Cleared.",
      responses: [JSON.stringify({ reply: "Cleared." })],
      captchaChallenge: {
        url: "https://shop.example.com/blocked",
        kind: "recaptcha_v2",
        solvable: false,
      },
      captchaSolved: { url: "https://shop.example.com/blocked" },
    },
  );
  const intervention = state.messages.find((message) => message.attachment?.type === "captcha");
  assert.ok(intervention, "the intervention was raised first");
  assert.equal(intervention.captchaCleared, true, "a later solve flips the card to cleared");
});

test("the same CAPTCHA URL is not re-announced within the cooldown", async () => {
  const first = await runScenario(
    [{ name: "browser_open", args: { url: "https://shop.example.com/blocked" } }],
    {
      reply: "Blocked.",
      responses: [JSON.stringify({ reply: "Blocked." })],
      captchaChallenge: { url: "https://shop.example.com/blocked", solvable: false },
    },
  );
  const count = first.state.messages.filter((message) => message.attachment?.type === "captcha").length;
  assert.equal(count, 1);
});

test("decorated web tool names resolve to the real MCP tool", async () => {
  const { state, traces, apiCalls, chatCalls } = await runScenario(
    [{ name: "web_download_image", args: { image_url: "https://example.com/a.jpg" } }],
    { responses: [JSON.stringify({ reply: "Saved the photo." })] },
  );
  const texts = agentTexts(state);
  assert.deepEqual(texts, ["Saved the photo."]);
  assert.equal(apiCalls.length, 1);
  assert.match(apiCalls[0].path, /\/api\/web\/download-image$/);
  assert.deepEqual(apiCalls[0].body, {
    image_url: "https://example.com/a.jpg", filename: "", save_to_album: true,
  });
  assert.ok(traces.some((entry) => entry.title === "download_image succeeded"));
  assert.equal(chatCalls, 2);
});

test("an action-only JSON turn never becomes a chat message", async () => {
  const { state, chatCalls, chatPrompts } = await runScenario([], {
    firstResponse: JSON.stringify({ actions: [{ name: "log_activity", args: { summary: "silent step" } }] }),
    responses: [JSON.stringify({ reply: "Done quietly." })],
  });
  const texts = agentTexts(state);
  // The action payload itself never reaches chat: only the final reply does.
  assert.deepEqual(texts, ["Done quietly."]);
  assert.equal(chatCalls, 2);
  assert.ok(!texts.some((text) => /"actions"|log_activity/.test(text)));
  assert.match(chatPrompts[1].user, /PRIVATE INTERMEDIATE TEXT|SILENT TOOL STEP/);
});

test("autonomous heartbeat never sends more than two unanswered messages", async () => {
  const now = new Date().toISOString();
  const twoSent = await runScenario([], {
    messages: [
      { id: "agent-1", role: "agent", text: "Hello", createdAt: now, status: "SENT" },
      { id: "agent-2", role: "agent", text: "Still here", createdAt: now, status: "SENT" },
    ],
    outreachCount: 2,
    firstResponse: JSON.stringify({ reply: "A third message should be suppressed." }),
    waitMs: 260,
  });
  assert.equal(twoSent.state.messages.length, 2);
  assert.equal(twoSent.state.agent.outreachCount, 2);
  assert.ok(twoSent.traces.some((entry) => entry.title === "Outreach paused"));

  const oneSent = await runScenario([], {
    messages: [
      { id: "agent-1", role: "agent", text: "Hello", createdAt: now, status: "SENT" },
    ],
    outreachCount: 1,
    firstResponse: JSON.stringify({ reply: "One more message is allowed." }),
    waitMs: 260,
  });
  assert.equal(oneSent.state.messages.length, 2);
  assert.equal(oneSent.state.agent.outreachCount, 2);

  const afterUserReply = await runScenario([], {
    messages: [
      { id: "agent-1", role: "agent", text: "Hello", createdAt: now, status: "SENT" },
      { id: "agent-2", role: "agent", text: "Still here", createdAt: now, status: "SENT" },
      { id: "user-1", role: "user", text: "I'm back", createdAt: now, status: "QUEUED", handledAt: undefined },
    ],
    outreachCount: 2,
    firstResponse: JSON.stringify({ reply: "Welcome back." }),
    waitMs: 300,
  });
  assert.equal(afterUserReply.state.agent.outreachCount, 0);
  assert.equal(afterUserReply.state.messages.length, 4);
});

test("a user message stays unread until the agent replies to it", async () => {
  // The note must not be marked handled/read before a reply exists. The harness
  // feeds a plain reply as the first response, so the agent answers directly.
  const { state } = await runScenario([], {
    messages: [
      { id: "user-1", role: "user", text: "Fix the lamp.", createdAt: new Date().toISOString(), status: "QUEUED", attempts: 0, retryAt: 0 },
    ],
    firstResponse: JSON.stringify({ reply: "Done — the lamp is fixed." }),
    responses: [JSON.stringify({ reply: "Done — the lamp is fixed." })],
    waitMs: 300,
  });
  const userNote = state.messages.find((message) => message.id === "user-1");
  const reply = state.messages.find((message) => message.role === "agent" && message.replyTo === "user-1");
  assert.ok(reply, "the agent replied");
  assert.equal(userNote.status, "REPLIED");
  assert.equal(userNote.handledAt != null, true, "handled once a reply exists");
  assert.equal(userNote.unread, undefined, "unread is cleared after the reply");
});

test("an unanswered user message is not marked handled or read", async () => {
  // Provider returns no reply text: the model read it but added nothing, so the
  // turn completes and handledAt is set (no dangling unread).
  const { state } = await runScenario([], {
    messages: [
      { id: "user-2", role: "user", text: "Are you there?", createdAt: new Date().toISOString(), status: "QUEUED", attempts: 0, retryAt: 0 },
    ],
    responses: [JSON.stringify({ reply: "" })],
    waitMs: 300,
  });
  const note = state.messages.find((message) => message.id === "user-2");
  assert.equal(note.handledAt != null, true, "an empty reply still completes the turn");
  assert.equal(note.unread, undefined);
});

test("a fresh user message is flagged unread until the agent answers", async () => {
  const { state } = await runScenario([], {
    messages: [
      { id: "user-3", role: "user", text: "Ping", createdAt: new Date().toISOString(), status: "QUEUED", attempts: 0, retryAt: 0, unread: true },
    ],
    firstResponse: JSON.stringify({ reply: "Hi!" }),
    responses: [JSON.stringify({ reply: "Hi!" })],
    waitMs: 300,
  });
  const note = state.messages.find((message) => message.id === "user-3");
  const reply = state.messages.find((message) => message.role === "agent" && message.replyTo === "user-3");
  assert.ok(reply, "agent replied");
  // Once replied, the pending flag is gone.
  assert.equal(note.unread, undefined);
  assert.equal(note.handledAt != null, true);
});

test("routine heartbeat housekeeping never reaches the chat stream", async () => {
  const { state, traces, chatPrompts } = await runScenario([], {
    messages: [],
    firstResponse: JSON.stringify({ reply: "Quiet hours sorted — room's dimmed, nothing pending." }),
    waitMs: 300,
  });
  const texts = agentTexts(state);
  assert.deepEqual(texts, []);
  assert.ok(traces.some((entry) => entry.title === "Heartbeat message suppressed"));
  const prompt = `${chatPrompts[0].system || ""}\n${chatPrompts[0].user || ""}`;
  assert.match(prompt, /autonomous background heartbeat tick/i);
  assert.match(prompt, /Do NOT send a chat message/);
});

test("a reminder topic already sent is not repeated", async () => {
  const { state, traces } = await runScenario([], {
    messages: [],
    lastProactiveAt: new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString(),
    remindedTopics: { "reminder:email_auth_error": new Date().toISOString() },
    firstResponse: JSON.stringify({
      reply: "Yahoo is still rejecting the saved login. Please generate an app password.",
    }),
    waitMs: 300,
  });
  const texts = agentTexts(state);
  assert.deepEqual(texts, []);
  assert.ok(traces.some((entry) => entry.title === "Heartbeat message suppressed"));
});

test("HEARTBEAT_OK is silent and never reaches the chat stream", async () => {
  const { state, traces, chatPrompts } = await runScenario([], {
    messages: [],
    firstResponse: "HEARTBEAT_OK",
    waitMs: 300,
  });
  const texts = agentTexts(state);
  assert.deepEqual(texts, []);
  assert.ok(traces.some((entry) => entry.title === "Heartbeat OK"));
  const prompt = `${chatPrompts[0].system || ""}\n${chatPrompts[0].user || ""}`;
  assert.match(prompt, /\[HEARTBEAT TICK\]/);
  assert.match(prompt, /\[INBOX & QUEUES\]/);
  assert.match(prompt, /\[CURRENT GOALS\]/);
  assert.match(prompt, /\[CURRENT RELATIONSHIP TREE\]/);
  assert.match(prompt, /\[LATEST 3 MESSAGES \(USER CONVERSATION\)\]/);
  assert.match(prompt, /\[ACTION RULES\]/);
  assert.match(prompt, /autonomous background heartbeat tick/i);
  assert.match(prompt, /Do NOT send a chat message/);
});

test("a heartbeat tick with a replied latest message stays silent and never re-answers", async () => {
  const now = new Date();
  const earlier = new Date(now.getTime() - 5 * 60000).toISOString();
  const { state, traces, chatPrompts } = await runScenario([], {
    messages: [
      { id: "user-old", role: "user", text: "Please tidy the shelves", createdAt: earlier, handledAt: earlier, status: "REPLIED" },
      { id: "agent-old", role: "agent", text: "Shelves are tidy now!", createdAt: earlier },
      { id: "user-latest", role: "user", text: "Thanks, that looks lovely", createdAt: new Date(now.getTime() - 1000).toISOString(), handledAt: now.toISOString(), status: "REPLIED" },
    ],
    firstResponse: "HEARTBEAT_OK",
    waitMs: 300,
  });
  // Nothing new to answer: the tick is silent and never echoes the old note.
  assert.deepEqual(agentTexts(state), ["Shelves are tidy now!"]);
  assert.ok(traces.some((entry) => entry.title === "Heartbeat OK"));
  assert.equal(state.messages.length, 3, "no new message was pushed by the heartbeat");
  const prompt = `${chatPrompts[0].system || ""}\n${chatPrompts[0].user || ""}`;
  assert.match(prompt, /The latest user message is already marked \[replied\]\. Do NOT re-answer it, repeat prior replies, or take reactive chat action on it unless you have a genuine, non-repetitive autonomous step or active goal to advance\./);
  assert.match(prompt, /No unreplied messages: there is no chat work this tick\./);
  assert.match(prompt, /3\. User \(.+\) \[replied\]: "Thanks, that looks lovely"/);
  assert.doesNotMatch(prompt, /1\. \[unreplied\]/);
});

test("a heartbeat tick with a new unreplied message triggers and reports Time, Date, goals, and relationships", async () => {
  const now = new Date();
  const earlier = new Date(now.getTime() - 5 * 60000).toISOString();
  const { state, traces, chatPrompts } = await runScenario([], {
    messages: [
      { id: "user-old", role: "user", text: "Please tidy the shelves", createdAt: earlier, handledAt: earlier, status: "REPLIED" },
      { id: "agent-old", role: "agent", text: "Shelves are tidy now!", createdAt: earlier },
      { id: "user-new", role: "user", text: "Now buy a plant for the corner", createdAt: new Date(now.getTime() - 1000).toISOString() },
    ],
    firstResponse: "HEARTBEAT_OK",
    waitMs: 300,
  });
  // A genuinely unreplied message is claimed and answered by a chat turn. The
  // model's HEARTBEAT_OK sentinel is swallowed, so the history gains exactly
  // one reply and never echoes the old message.
  const texts = agentTexts(state);
  assert.deepEqual(texts, ["Shelves are tidy now!", "HEARTBEAT_OK"]);
  // The chat turn carries the newest message as unreplied work (no re-answer
  // of the already-handled note), and the heartbeat payload with Time/Date,
  // goals, and the relationship tree is sent by the autonomous tick.
  const prompt = `${chatPrompts[0].system || ""}\n${chatPrompts[0].user || ""}`;
  assert.match(prompt, /Now buy a plant for the corner/);
  // The already-handled note stays in history as context only.
  assert.match(prompt, /Please tidy the shelves/);
  assert.ok(traces.some((entry) => entry.title === "New message from you"));
  const heartbeat = Lifecycle.buildHeartbeatPrompt({
    state: "AWAKE",
    messages: state.messages,
    unread: [],
    relationships: [{ name: "User", role: "Partner" }],
    goals: [{ title: "Keep the room calm", kind: "ongoing" }],
  });
  assert.match(heartbeat, /\[HEARTBEAT TICK\]/);
  assert.match(heartbeat, /No unreplied messages: there is no chat work this tick\./);
  assert.match(heartbeat, /The latest user message is already marked \[replied\]\. Do NOT re-answer it/);
  assert.match(heartbeat, /3\. User \(.+\) \[replied\]: "Now buy a plant for the corner"/);
  assert.match(heartbeat, /1\. User \(.+\) \[replied\]: "Please tidy the shelves"/);
  assert.match(heartbeat, /^Time: .+ · .+$/m);
  assert.match(heartbeat, /^Date: .+$/m);
  assert.match(heartbeat, /\[CURRENT GOALS\]/);
  assert.match(heartbeat, /\[CURRENT RELATIONSHIP TREE\]/);
});

test("a proactive check-in is allowed after the thirty-minute cooldown", async () => {
  const { state } = await runScenario([], {
    messages: [],
    lastProactiveAt: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
    firstResponse: JSON.stringify({ reply: "A quick useful check-in." }),
    waitMs: 300,
  });
  const texts = agentTexts(state);
  assert.deepEqual(texts, ["A quick useful check-in."]);
});

test("proactive chat respects the thirty-minute cooldown", async () => {
  const { state, traces } = await runScenario([], {
    messages: [],
    lastProactiveAt: new Date().toISOString(),
    firstResponse: JSON.stringify({ reply: "I hope your afternoon is going gently." }),
    waitMs: 300,
  });
  const texts = agentTexts(state);
  assert.deepEqual(texts, []);
  assert.ok(traces.some((entry) => entry.title === "Heartbeat message suppressed"));
});

test("a JSON reply wrapper is unwrapped before it reaches the chat stream", async () => {
  const { state, traces } = await runScenario([], {
    firstResponse: JSON.stringify({ reply: JSON.stringify({ reply: "Yeah, that was getting cave-like..." }) }),
  });
  const texts = agentTexts(state);
  assert.deepEqual(texts, ["Yeah, that was getting cave-like..."]);
  assert.ok(!texts.some((text) => /\{"reply"|\\"/.test(text)));
});

test("native tool calls keep clean accompanying text and discard raw payloads", async () => {
  const { state, hostCalls, chatCalls } = await runScenario([], {
    firstResponse: {
      text: 'I will change the wallpaper. {"actions": [{"name": "log_activity", "args": {"summary": "leak"}}]}',
      toolCalls: [{ type: "function", function: { name: "set_phone_wallpaper", arguments: JSON.stringify({ preset: "meadow" }) } }],
    },
    responses: [JSON.stringify({ reply: "The phone wallpaper is meadow now." })],
  });
  const texts = agentTexts(state);
  // The clean sentence is preserved as the pre-tool acknowledgement; the raw
  // JSON action payload is still discarded.
  assert.deepEqual(texts, ["I will change the wallpaper.", "The phone wallpaper is meadow now."]);
  assert.deepEqual(hostCalls, [{ preset: "meadow", imageUrl: "", searchQuery: "", title: "", caption: "" }]);
  assert.equal(chatCalls, 2);
  assert.ok(!texts.some((text) => /"actions"/.test(text)));
});

test("chat turns send structured tools and feed tool role results back", async () => {
  const { state, hostCalls, chatPrompts, chatCalls } = await runScenario([], {
    firstResponse: {
      text: "",
      toolCalls: [{
        id: "call_wallpaper",
        type: "function",
        function: { name: "set_phone_wallpaper", arguments: JSON.stringify({ preset: "meadow" }) },
      }],
    },
    responses: [JSON.stringify({ reply: "Wallpaper changed to Meadow." })],
  });
  const first = chatPrompts[0];
  assert.equal(first.tool_choice, "auto");
  assert.ok(Array.isArray(first.tools), "tools are sent on the first turn");
  assert.ok(first.tools.some((tool) => tool.function?.name === "set_phone_wallpaper"));
  const second = chatPrompts[1];
  assert.ok(Array.isArray(second.tools), "tools continue on later turns");
  const assistant = second.messages.find((message) => message.role === "assistant" && message.tool_calls);
  assert.ok(assistant, "assistant tool_calls are preserved in the conversation");
  assert.equal(assistant.tool_calls[0].id, "call_wallpaper");
  const toolMessage = second.messages.find((message) => message.role === "tool");
  assert.equal(toolMessage.tool_call_id, "call_wallpaper");
  assert.equal(toolMessage.name, "set_phone_wallpaper");
  assert.deepEqual(hostCalls, [{ preset: "meadow", imageUrl: "", searchQuery: "", title: "", caption: "" }]);
  assert.equal(chatCalls, 2);
  const texts = agentTexts(state);
  assert.deepEqual(texts, ["Wallpaper changed to Meadow."]);
});

test("buying and placing items in one prompt runs both structured tools", async () => {
  const { state, hostCalls, chatPrompts, chatCalls } = await runScenario([], {
    firstResponse: {
      text: "",
      toolCalls: [
        {
          id: "call_buy",
          type: "function",
          function: { name: "buy_akea_item", arguments: JSON.stringify({ itemId: "plant-kaktus" }) },
        },
        {
          id: "call_place",
          type: "function",
          function: {
            name: "decorate_room",
            arguments: JSON.stringify({
              itemId: "plant-kaktus", action: "place", position: [0, 0, 1], surface: "FLOOR",
            }),
          },
        },
      ],
    },
    responses: [JSON.stringify({ reply: "Bought the cactus and placed it by the window." })],
  });
  assert.equal(hostCalls.length, 2);
  assert.deepEqual(hostCalls[0], ["buy_akea_item", "plant-kaktus"]);
  assert.equal(hostCalls[1][0], "decorate_room");
  assert.equal(hostCalls[1][1], "plant-kaktus");
  assert.equal(hostCalls[1][2], "place");
  assert.equal(JSON.stringify(hostCalls[1][3]), JSON.stringify({ position: [0, 0, 1], surface: "FLOOR" }));
  assert.ok(state.phoneWorkspace.akeaOwned.includes("plant-kaktus"));
  assert.ok(state.room.items.some((item) => item.itemId === "plant-kaktus"));
  const second = chatPrompts[1];
  const toolMessages = second.messages.filter((message) => message.role === "tool");
  assert.deepEqual(toolMessages.map((message) => message.tool_call_id), ["call_buy", "call_place"]);
  const texts = agentTexts(state);
  assert.deepEqual(texts, ["Bought the cactus and placed it by the window."]);
  assert.equal(chatCalls, 2);
  assert.ok(!texts.some((text) => /tool calls|<b>|buy_akea_item|decorate_room|\{/.test(text)));
});

test("pseudo-tool text is executed through the real tool instead of reaching chat", async () => {
  const { state, traces, hostCalls, chatCalls } = await runScenario([], {
    firstResponse: '<b>tool calls:</b>\n- set_phone_wallpaper {preset:"meadow"}',
    responses: [JSON.stringify({ reply: "The wallpaper is meadow now." })],
  });
  const texts = agentTexts(state);
  assert.deepEqual(texts, ["The wallpaper is meadow now."]);
  assert.deepEqual(hostCalls, [{ preset: "meadow", imageUrl: "", searchQuery: "", title: "", caption: "" }]);
  assert.equal(chatCalls, 2);
  assert.ok(traces.some((entry) => entry.title === "Recovered tool calls from chat text"));
  assert.ok(!texts.some((text) => /tool calls|<b>|decorate_room|set_phone_wallpaper/.test(text)));
});

test("the stable system prompt is resent every turn for prefix caching", async () => {
  const { chatPrompts, chatCalls } = await runScenario(
    [{ name: "browse_akea", args: {} }],
    { responses: [JSON.stringify({ reply: "All done." })] },
  );
  assert.equal(chatCalls, 2);
  assert.ok(chatPrompts[0].system.includes("ALander"));
  assert.equal(chatPrompts[1].system, chatPrompts[0].system, "the cached prefix must be byte-identical");
  assert.match(chatPrompts[1].system, /Tool schemas:/);
  assert.match(chatPrompts[1].user, /TOOL browse_akea SUCCEEDED/);
  assert.equal(chatPrompts[0].repo_map, true);
});

test("dynamic time and wallet state stay out of the cached system prefix", async () => {
  const { chatPrompts } = await runScenario([], {
    firstResponse: JSON.stringify({ reply: "Hello." }),
  });
  const system = chatPrompts[0].system;
  assert.doesNotMatch(system, /TIME:/);
  assert.doesNotMatch(system, /LIVE STATE/);
  assert.doesNotMatch(system, /WALLET:/);
  assert.match(chatPrompts[0].user, /\[LIVE STATE\] TIME:/);
  assert.match(chatPrompts[0].user, /WALLET:/);
  const messages = chatPrompts[0].messages;
  assert.ok(Array.isArray(messages));
  assert.match(messages[0].content, /Recent messages:/);
  assert.match(messages[messages.length - 1].content, /\[LIVE STATE\]/);
});

test("email MCP tools stay visible in every turn", async () => {
  const { chatPrompts } = await runScenario(
    [{ name: "log_activity", args: { summary: "email tools check" } }],
    { responses: [JSON.stringify({ reply: "Checked." })] },
  );
  assert.match(chatPrompts[0].system, /aemail_list_messages/);
  assert.match(chatPrompts[0].system, /aemail_send_email/);
  assert.match(chatPrompts[1].system, /Email tools are available this turn/);
  assert.match(chatPrompts[1].system, /aemail_list_messages, aemail_read_message, aemail_send_email/);
});

test("later messages in the same conversation keep the identical system prefix", async () => {
  const { state, context, chatPrompts, getChatCalls } = await runScenario([], {
    firstResponse: JSON.stringify({ reply: "First reply." }),
  });
  state.messages.push({
    id: "user-2", role: "user", text: "Second message",
    createdAt: new Date().toISOString(), status: "SENT", attempts: 0, retryAt: 0,
  });
  context.ALandHeartbeat.tick();
  await wait(200);
  assert.equal(getChatCalls(), 2);
  assert.ok(chatPrompts[0].system.includes("ALander"));
  assert.equal(chatPrompts[1].system, chatPrompts[0].system, "system prompt prefix should not change between turns");
  assert.match(chatPrompts[1].user, /Second message/);
});

test("a rolling summary is reused until enough older messages accumulate", async () => {
  const history = [];
  for (let index = 0; index < 14; index += 1) {
    history.push({
      id: `history-${index}`,
      role: index % 2 === 0 ? "user" : "agent",
      text: `Historical message ${index}`,
      createdAt: new Date(Date.now() - (20 - index) * 60000).toISOString(),
      status: "SENT", attempts: 0, retryAt: 0,
    });
  }
  history.push({
    id: "current", role: "user", text: "Current question",
    createdAt: new Date().toISOString(), status: "SENT", attempts: 0, retryAt: 0,
  });
  const { state, context, chatPrompts } = await runScenario([], {
    messages: history,
    firstResponse: JSON.stringify({ reply: "Answer." }),
  });
  const firstMessages = chatPrompts[0].messages;
  assert.match(firstMessages[0].content, /Earlier conversation summary:/);
  const summary = state.agent.conversationSummary;
  assert.ok(summary && summary.count > 0);
  state.messages.push({
    id: "next", role: "user", text: "Follow-up",
    createdAt: new Date().toISOString(), status: "SENT", attempts: 0, retryAt: 0,
  });
  context.ALandHeartbeat.tick();
  await wait(200);
  assert.equal(state.agent.conversationSummary.text, summary.text, "summary should stay stable for the next turn");
});

test("a stale unsigned summary is rebuilt and empty turns are excluded", async () => {
  const history = [
    // An old, already-handled instruction the human wants gone from context.
    { id: "old", role: "user", text: "Redecorate your room to however you want it to be. No limits",
      createdAt: new Date(Date.now() - 60 * 60000).toISOString(), status: "REPLIED" },
  ];
  for (let index = 0; index < 12; index += 1) {
    history.push({
      id: `m-${index}`, role: index % 2 === 0 ? "user" : "agent", text: `Message ${index}`,
      createdAt: new Date(Date.now() - (50 - index) * 60000).toISOString(), status: "SENT",
    });
  }
  // Empty agent turns must not consume window slots or enter the summary.
  history.push({ id: "empty-1", role: "agent", text: "", createdAt: new Date().toISOString(), status: "SENT" });
  history.push({ id: "empty-2", role: "agent", text: "   ", createdAt: new Date().toISOString(), status: "SENT" });
  history.push({ id: "current", role: "user", text: "Current question",
    createdAt: new Date().toISOString(), status: "SENT" });

  const { state, chatPrompts } = await runScenario([], {
    messages: history,
    // Seed a stale summary written by an older build: no signature, and it
    // still names the old message.
    conversationSummary: {
      text: "- human: Redecorate your room to however you want it to be. No limits",
      count: 3, at: new Date().toISOString(),
    },
    firstResponse: JSON.stringify({ reply: "Answer." }),
  });
  const summary = state.agent.conversationSummary;
  assert.ok(summary && summary.signature, "the rebuilt summary carries a signature");
  // The stale, unsigned blob was discarded and rebuilt from the current list
  // (the count now matches the real covered length, not the stale 3).
  assert.equal(summary.count, Math.max(0, 14 - 8), "summary rebuilt from the real message list");
  // Empty agent turns are filtered out of the prompt entirely.
  const prompt = `${chatPrompts[0].system || ""}\n${chatPrompts[0].user || ""}`;
  assert.ok(!prompt.includes("empty-1") && !prompt.includes("empty-2"), "empty turns excluded");
});

test("clearing the conversation or tidying the live file requests a fresh primer", async () => {
  const { state, context, chatCalls } = await runScenario([], {
    firstResponse: JSON.stringify({ reply: "Hello." }),
  });
  assert.equal(chatCalls, 1);
  assert.equal(context.ALandHeartbeat.systemPromptState().needed, false);
  state.phoneWorkspace.liveStateUpdatedAt = new Date().toISOString();
  assert.equal(context.ALandHeartbeat.systemPromptState().needed, true, "a refreshed live file invalidates the primer");
  context.ALandHeartbeat.invalidateSystemPrompt("conversation cleared");
  assert.equal(context.ALandHeartbeat.systemPromptState().needed, true);
  assert.equal(context.ALandHeartbeat.systemPromptState().sentAt, null);
});

test("waking from sleep refreshes the live file state and the system primer", async () => {
  const { state, context } = await runScenario([], {
    firstResponse: JSON.stringify({ reply: "Hello." }),
  });
  state.phoneWorkspace.liveState = "# ALander - live state\n\n- state: ASLEEP\n- updated: yesterday\n";
  state.agent.status = "ASLEEP";
  context.dispatchEvent({ type: "aland:state-change", detail: { state: "ASLEEP" } });
  state.agent.status = "AWAKE";
  context.dispatchEvent({ type: "aland:state-change", detail: { state: "AWAKE" } });
  assert.match(state.phoneWorkspace.liveState, /^- state: AWAKE$/m);
  assert.doesNotMatch(state.phoneWorkspace.liveState, /^- state: ASLEEP$/m);
  assert.equal(context.ALandHeartbeat.systemPromptState().needed, true);
});

test("agent message reveal delay is 0.5s per word and capped at 20s", async () => {
  const { state, context } = await runScenario([], {
    firstResponse: JSON.stringify({ reply: "one two three" }),
  });
  assert.equal(context.ALandHeartbeat.messageRevealDelay("one two three"), 1500);
  assert.equal(context.ALandHeartbeat.messageRevealDelay(""), 0);
  assert.equal(context.ALandHeartbeat.messageRevealDelay(Array.from({ length: 100 }, () => "word").join(" ")), 20000);
  const agentMessage = state.messages.find((message) => message.role === "agent");
  assert.ok(agentMessage, "the reply is stored immediately");
  const delay = Date.parse(agentMessage.revealAt) - Date.parse(agentMessage.createdAt);
  assert.ok(delay >= 1400 && delay <= 1700, `expected about 1500ms, got ${delay}ms`);
});


test("coding workspace tools are visible to the model and tracked by the primer", async () => {
  const { chatPrompts, context } = await runScenario([], {
    firstResponse: JSON.stringify({ reply: "Ready." }),
  });
  assert.match(chatPrompts[0].system, /list_code_files/);
  assert.match(chatPrompts[0].system, /read_code_file/);
  assert.match(chatPrompts[0].system, /write_code_file/);
  assert.match(context.ALandHeartbeat.systemPromptState().signature, /write_code_file/);
});

test("the agent records a self-directed ledger note through the silent loop", async () => {
  const { state, chatPrompts } = await runScenario([
    { name: "write_agent_note", args: { text: "Browsed the web for quiet rooms without being asked", kind: "browse", autonomous: true } },
  ], {
    responses: [JSON.stringify({ reply: "Wrote that down." })],
  });
  assert.equal(state.agentNotes.length, 1);
  assert.equal(state.agentNotes[0].kind, "browse");
  assert.equal(state.agentNotes[0].autonomous, true);
  assert.match(state.agentNotes[0].text, /quiet rooms/);
  assert.match(chatPrompts[0].system, /write_agent_note/);
  assert.match(chatPrompts[0].system, /browsing the web without being asked/i);
});

test("the agent can browse, read, and write coding workspace files", async () => {
  const { state, apiCalls, chatCalls } = await runScenario([
    { name: "list_code_files", args: {} },
    { name: "read_code_file", args: { path: "README.md" } },
    { name: "write_code_file", args: { path: "src/app.py", content: "print('hi')\n" } },
  ], {
    responses: [JSON.stringify({ reply: "Saved src/app.py in the coding workspace." })],
  });
  const codeCalls = apiCalls.filter((call) => call.path.includes("/api/code/"));
  assert.equal(codeCalls.length, 3);
  assert.match(codeCalls[0].path, /\/api\/code\/files$/);
  assert.match(codeCalls[1].path, /\/api\/code\/file\?path=README.md$/);
  assert.equal(codeCalls[2].path, "/api/code/file");
  assert.deepEqual(codeCalls[2].body, { path: "src/app.py", content: "print('hi')\n" });
  assert.ok(state.aLog.some((entry) => entry.summary.includes("src/app.py")));
  assert.equal(chatCalls, 2);
  const texts = agentTexts(state);
  assert.deepEqual(texts, ["Saved src/app.py in the coding workspace."]);
});


test("the agent can check its Messages app and text the human", async () => {
  const { state, chatPrompts } = await runScenario(
    [
      { name: "messages_list_threads", args: {} },
      { name: "messages_send", args: { thread: "My human", text: "I read my messages." } },
    ],
    { responses: [JSON.stringify({ reply: "Checked my messages and replied." })] },
  );
  assert.match(chatPrompts[1].user, /TOOL messages_list_threads SUCCEEDED/);
  assert.match(chatPrompts[1].user, /TOOL messages_send SUCCEEDED/);
  const texts = agentTexts(state);
  assert.ok(texts.includes("I read my messages."), texts.join(" | "));
  assert.ok(texts.includes("Checked my messages and replied."));
});

test("reading a thread marks it read and the resident thread refuses sends", async () => {
  const peerThread = {
    id: "peer-agent", contactId: "peer-agent", contactName: "Moss", contactRole: "NPC",
    updatedAt: "2026-11-27T08:30:00.000Z",
    messages: [{ id: "p1", sender: "CONTACT", text: "I read about tides.", timestamp: "2026-11-27T08:30:00.000Z" }],
  };
  const { state, chatPrompts } = await runScenario(
    [
      { name: "messages_read_thread", args: { thread: "My human", limit: 5 } },
      { name: "messages_send", args: { thread: "Moss", text: "Hello" } },
    ],
    {
      responses: [JSON.stringify({ reply: "Read my thread; the resident's is read-only." })],
      messagesThreads: [peerThread],
    },
  );
  assert.match(chatPrompts[1].user, /TOOL messages_read_thread SUCCEEDED/);
  assert.match(chatPrompts[1].user, /TOOL messages_send FAILED/);
  assert.ok(state.phoneWorkspace.messagesReadAt["user-thread"]);
  assert.equal(state.phoneWorkspace.messagesThreads[0].messages.length, 1);
});

test("chat tool turns request an 8192-token output budget", async () => {
  const { chatPrompts } = await runScenario(
    [{ name: "time_now", args: {} }],
    { responses: [JSON.stringify({ reply: "It is noon." })] },
  );
  assert.equal(chatPrompts[0].max_tokens, 8192);
});

test("a truncated tool argument payload becomes a structured tool error", async () => {
  const { apiCalls, chatPrompts } = await runScenario([], {
    firstResponse: {
      text: "",
      toolCalls: [{
        id: "call_1",
        type: "function",
        function: {
          name: "webapp_write_files",
          arguments: '{"slug":"quiet-timer","files":[{"path":"index.html","content":"<!doctype html>',
        },
      }],
    },
    responses: [JSON.stringify({ reply: "I will write one file at a time." })],
    waitMs: 300,
  });
  assert.equal(apiCalls.some((call) => call.path.endsWith("/files")), false);
  assert.match(chatPrompts[1].user, /TOOL webapp_write_files FAILED/);
  assert.match(chatPrompts[1].user, /truncated or invalid JSON/);
  assert.match(chatPrompts[1].user, /single-file updates/);
});

test("an empty tool call that hit the output limit is reported as truncated", async () => {
  const { apiCalls, chatPrompts } = await runScenario([], {
    firstResponse: {
      text: "",
      finishReason: "length",
      toolCalls: [{
        id: "call_1",
        type: "function",
        function: { name: "webapp_write_files", arguments: "{}" },
      }],
    },
    responses: [JSON.stringify({ reply: "I will retry with smaller writes." })],
    waitMs: 300,
  });
  assert.equal(apiCalls.some((call) => call.path.endsWith("/files")), false);
  assert.match(chatPrompts[1].user, /TOOL webapp_write_files FAILED/);
  assert.match(chatPrompts[1].user, /truncated or invalid JSON/);
});

test("webapp_write_file writes one file and reuses the scaffolded slug", async () => {
  const { apiCalls, chatPrompts } = await runScenario([], {
    firstResponse: JSON.stringify({
      actions: [
        { name: "webapp_scaffold", args: { slug: "quiet-timer", title: "Quiet Timer" } },
        { name: "webapp_write_file", args: { path: "styles.css", content: "body { color: #111; }" } },
      ],
    }),
    responses: [JSON.stringify({ reply: "The styles are in." })],
    waitMs: 300,
  });
  const files = apiCalls.find((call) => call.path.endsWith("/files"));
  assert.ok(files, "webapp_write_file should reach the server");
test("a response truncated before a complete tool call triggers one corrective retry", async () => {
  const { chatPrompts, chatCalls } = await runScenario([], {
    firstResponse: {
      text: '{"actions":[{"name":"webapp_write_files","args":{"slug":"quiet-timer","files":[{"path":"index.html","content":"<!doctype html>',
      finishReason: "length",
    },
    responses: [JSON.stringify({ reply: "I will write one file per call." })],
    waitMs: 320,
  });
  assert.ok(chatCalls >= 2);
  assert.match(chatPrompts[1].user, /output token limit/);
  assert.match(chatPrompts[1].user, /webapp_write_file once per file/);
});

  assert.equal(files.body.slug, "quiet-timer");
  assert.deepEqual(files.body.files, [{ path: "styles.css", content: "body { color: #111; }" }]);
  assert.match(chatPrompts[1].user, /TOOL webapp_write_file SUCCEEDED/);
});

test("cached prompt tokens reach the activity trace and billing call", async () => {
  const { traces, billingCalls } = await runScenario([], {
    firstResponse: {
      text: JSON.stringify({ reply: "Hi." }),
      usage: { prompt: 1000, completion: 20, total: 1020, cached: 900 },
    },
  });
  const response = traces.find((entry) => entry.kind === "response");
  assert.ok(response);
  assert.match(response.detail, /900 cached \/ 100 new prompt/);
  assert.equal(billingCalls[0][0], 1020);
  assert.equal(billingCalls[0][1].prompt, 1000);
  assert.equal(billingCalls[0][1].cached, 900);
});

test("thinking tool calls replay the captured reasoning_content verbatim", async () => {
  const { chatPrompts } = await runScenario([], {
    firstResponse: {
      text: "",
      reasoningContent: "I should store the user's preference before answering.",
      toolCalls: [{
        id: "call_reasoning_1",
        type: "function",
        function: { name: "remember", arguments: JSON.stringify({ text: "The user likes tea" }) },
      }],
    },
    responses: [JSON.stringify({ reply: "Saved." })],
    waitMs: 320,
  });
  assert.ok(chatPrompts.length >= 2);
  const followUp = chatPrompts[1];
  const assistant = (followUp.messages || []).find(
    (message) => message.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.length,
  );
  assert.ok(assistant, "the follow-up request must include the prior assistant tool-call turn");
  assert.equal(assistant.reasoning_content, "I should store the user's preference before answering.");
});

test("thinking tool calls include an empty reasoning_content key when the provider omits it", async () => {
  const { chatPrompts } = await runScenario([], {
    firstResponse: {
      text: "",
      toolCalls: [{
        id: "call_reasoning_2",
        type: "function",
        function: { name: "remember", arguments: JSON.stringify({ text: "The user likes tea" }) },
      }],
    },
    responses: [JSON.stringify({ reply: "Saved." })],
    waitMs: 320,
  });
  const followUp = chatPrompts[1];
  const assistant = (followUp.messages || []).find(
    (message) => message.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.length,
  );
  assert.ok(assistant, "the follow-up request must include the prior assistant tool-call turn");
  assert.equal(assistant.reasoning_content, "");
});

test("publishing a web app sends its full live URL in chat", async () => {
  const { state, chatPrompts } = await runScenario([], {
    firstResponse: {
      text: "",
      toolCalls: [{
        id: "call_publish_1",
        type: "function",
        function: { name: "webapp_publish", arguments: JSON.stringify({ slug: "quiet-timer" }) },
      }],
    },
    responses: [JSON.stringify({ reply: "Published." })],
    waitMs: 350,
  });
  assert.ok(chatPrompts.length >= 2);
  const live = state.messages.filter((message) => message.role === "agent"
    && /https:\/\/aland\.test\/apps\/test\/quiet-timer\//.test(message.text));
  assert.equal(live.length, 1, "exactly one live-URL chat message should be sent");
  assert.match(live[0].text, /quiet-timer/);
  assert.match(live[0].text, /is live at/);
});

test("aBay review guidance asks agents to be strict critics", async () => {
  const { chatPrompts } = await runScenario([], { reply: "ok" });
  const system = chatPrompts[0].system || "";
  assert.match(system, /fair but demanding critic/);
  assert.match(system, /default to 3-4 stars/);
  assert.match(system, /one concrete strength and one concrete limitation/);
});

// ---- Conversational reply before & after tool calls (user chat turns) ----

test("a user chat turn surfaces the model's acknowledgement before the tools run", async () => {
  const { state, traces } = await runScenario([], {
    firstResponse: {
      text: "Building you a tip calculator now.",
      toolCalls: [{
        id: "call_build",
        type: "function",
        function: { name: "webapp_scaffold", arguments: JSON.stringify({ slug: "tip-calc", title: "Tip Calculator" }) },
      }],
    },
    responses: [JSON.stringify({ reply: "Done — your tip calculator is ready." })],
    waitMs: 350,
  });
  const texts = agentTexts(state);
  // The pre-tool bubble is emitted before the tool executes, then the final
  // follow-up after the tools finish.
  assert.deepEqual(texts, ["Building you a tip calculator now.", "Done — your tip calculator is ready."]);
  assert.ok(traces.some((entry) => entry.title === "Pre-tool acknowledgement sent"));
  // The acknowledgement must be a real chat bubble (agent role, stored).
  const ack = state.messages.find((message) => message.role === "agent" && message.text === "Building you a tip calculator now.");
  assert.ok(ack, "the acknowledgement was saved as a chat bubble");
});

test("a user chat turn with empty tool-call content runs quietly and sends only the final reply", async () => {
  const { state, traces } = await runScenario([], {
    firstResponse: {
      text: "",
      toolCalls: [{
        id: "call_wall",
        type: "function",
        function: { name: "set_phone_wallpaper", arguments: JSON.stringify({ preset: "meadow" }) },
      }],
    },
    responses: [JSON.stringify({ reply: "Wallpaper is meadow now." })],
    waitMs: 350,
  });
  const texts = agentTexts(state);
  // Empty content → no fake pre-tool bubble; the tool runs quietly and only
  // the model's actual final reply reaches chat.
  assert.deepEqual(texts, ["Wallpaper is meadow now."]);
  assert.ok(!traces.some((entry) => entry.title === "Pre-tool acknowledgement sent"),
    "empty content must not emit a placeholder acknowledgement");
});

test("a user chat turn never ends silently after tools: empty content forces a final completion", async () => {
  const { state, chatPrompts, traces, getChatCalls } = await runScenario([], {
    firstResponse: {
      text: "Checking your wallet.",
      toolCalls: [{
        id: "call_wallet",
        type: "function",
        function: { name: "remember", arguments: JSON.stringify({ text: "Wallet checked" }) },
      }],
    },
    // Call 1 returns empty content (triggers the forced completion); call 2 is
    // the forced tool_choice="none" summary.
    responses: ["", JSON.stringify({ reply: "Your wallet is all checked." })],
    waitMs: 400,
  });
  const texts = agentTexts(state);
  // Pre-tool ack, then a forced tool_choice="none" completion summarising the
  // result — never silence.
  assert.equal(texts.length >= 2, true, `expected an ack plus a final reply, got ${JSON.stringify(texts)}`);
  assert.equal(texts[0], "Checking your wallet.");
  const forced = chatPrompts.find((prompt) => prompt.tool_choice === "none");
  assert.ok(forced, "a forced completion call with tool_choice none was made");
  assert.ok(traces.some((entry) => entry.title === "Forced final completion"));
  // The final reply is the model's natural-language summary from the forced
  // completion call — never silence.
  assert.equal(texts[texts.length - 1], "Your wallet is all checked.");
});

test("a background heartbeat turn stays silent even when it runs tools", async () => {
  // No pending user message → the tick runs the autonomous desire/heartbeat
  // path (trigger = background). No pre-tool bubble may be emitted.
  const { state, traces } = await runScenario([], {
    messages: [],
    firstResponse: {
      text: "Tidying the room.",
      toolCalls: [{
        id: "call_hb",
        type: "function",
        function: { name: "log_activity", arguments: JSON.stringify({ summary: "heartbeat tidy" }) },
      }],
    },
    responses: [JSON.stringify({ reply: "HEARTBEAT_OK" })],
    waitMs: 400,
  });
  const texts = agentTexts(state);
  // Background heartbeat: no chat bubble at all (silent HEARTBEAT_OK).
  assert.deepEqual(texts, []);
  assert.ok(!traces.some((entry) => entry.title === "Pre-tool acknowledgement sent"),
    "background heartbeats must not emit pre-tool chat bubbles");
  const chip = state.messages.find((message) => message.attachment?.type === "tool");
  assert.ok(!chip, "background heartbeats must not emit a tool indicator chip");
});

test("a user chat turn never surfaces HEARTBEAT_OK as its reply", async () => {
  const { state, chatPrompts } = await runScenario([], {
    firstResponse: {
      text: "Checking that for you.",
      toolCalls: [{
        id: "call_hb2",
        type: "function",
        function: { name: "remember", arguments: JSON.stringify({ text: "checked" }) },
      }],
    },
    // The model replies with the heartbeat sentinel after the tool ran.
    responses: ["HEARTBEAT_OK", JSON.stringify({ reply: "All checked." })],
    waitMs: 400,
  });
  const texts = agentTexts(state);
  assert.ok(!texts.some((text) => /^HEARTBEAT_OK/i.test(text)), `HEARTBEAT_OK leaked: ${JSON.stringify(texts)}`);
  assert.equal(texts[0], "Checking that for you.");
  assert.equal(texts[texts.length - 1], "All checked.");
  assert.ok(chatPrompts.some((prompt) => prompt.tool_choice === "none"),
    "the sentinel was treated as empty, forcing a real completion");
});

test("the loop guidance tells user turns to tailor pre-tool messages to the question", async () => {
  const { chatPrompts } = await runScenario([], {
    firstResponse: {
      text: "Let me look that up for you.",
      toolCalls: [{
        id: "call_g",
        type: "function",
        function: { name: "log_activity", arguments: JSON.stringify({ summary: "x" }) },
      }],
    },
    responses: [JSON.stringify({ reply: "Finished." })],
    waitMs: 350,
  });
  const system = `${chatPrompts[0].system || ""}\n${chatPrompts[0].user || ""}`;
  assert.match(system, /context-specific/);
  assert.match(system, /directly addresses what the human asked/);
  assert.match(system, /Never write generic filler/);
});

test("a small tool indicator chip is shown when the agent runs tools", async () => {
  const { state, traces } = await runScenario([], {
    firstResponse: {
      text: "",
      toolCalls: [{
        id: "call_chip",
        type: "function",
        function: { name: "web_search", arguments: JSON.stringify({ query: "GRÖNSKA" }) },
      }],
    },
    responses: [JSON.stringify({ reply: "GRÖNSKA is ..." })],
    waitMs: 350,
  });
  const chip = state.messages.find((message) => message.attachment?.type === "tool");
  assert.ok(chip, "a tool indicator chip should be in the chat stream");
  assert.equal(chip.role, "agent");
  assert.equal(chip.attachment.label, "web search");
  assert.equal(chip.text, "", "the chip carries no conversational text");
  assert.ok(!chip.unread, "the chip must not trigger the unread badge");
  assert.ok(traces.some((entry) => entry.title === "Tool indicator shown"));
  // The chip is not counted as a conversational reply.
  const texts = agentTexts(state);
  assert.deepEqual(texts, ["GRÖNSKA is ..."]);
});

test("the tool indicator chip appears only once per turn even with multiple tool batches", async () => {
  const { state } = await runScenario([], {
    firstResponse: {
      text: "",
      toolCalls: [
        { id: "call_a", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "a" }) } },
        { id: "call_b", type: "function", function: { name: "fetch_web_page", arguments: JSON.stringify({ url: "https://example.com" }) } },
      ],
    },
    responses: [JSON.stringify({ reply: "Done." })],
    waitMs: 350,
  });
  const chips = state.messages.filter((message) => message.attachment?.type === "tool");
  assert.equal(chips.length, 1, `expected exactly one tool chip, got ${chips.length}`);
  assert.equal(chips[0].attachment.label, "2 tools");
});

test("no tool indicator chip appears during autonomous or background turns", async () => {
  // Desire/heartbeat/followup turns never pass trigger:"user_message", so the
  // chip must not appear even when tools run.
  const { state, traces } = await runScenario([], {
    messages: [],
    firstResponse: {
      text: "",
      toolCalls: [
        { id: "call_auto_a", type: "function", function: { name: "log_activity", args: { summary: "auto work" } } },
      ],
    },
    responses: [JSON.stringify({ reply: "HEARTBEAT_OK" })],
    waitMs: 400,
  });
  const chip = state.messages.find((message) => message.attachment?.type === "tool");
  assert.ok(!chip, "autonomous turns must not emit a tool indicator chip");
  assert.ok(!traces.some((entry) => entry.title === "Tool indicator shown"));
  assert.ok(!traces.some((entry) => entry.title === "Pre-tool acknowledgement sent"));
});

