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

// Boots agent.js with a fetch that aborts the request with a reason, so the
// AbortSignal diagnostic path (owner + elapsed + signal.reason) can be
// asserted end to end.
function bootAgent(options = {}) {
  const state = {
    agent: {
      name: "ALander", status: "AWAKE", level: 1, xp: 0, xpToNextLevel: 100,
      walletBalance: 100, cashBalance: 40, lastActiveAt: null, lastOutreachPromptAt: null,
      outreachCount: 0, lastProactiveAt: null, remindedTopics: {},
      currentGoal: null, lastConsolidationAt: null, lastConsolidationSignature: "",
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: { paused: false, tickCount: 0, skippedTicks: 0, intervalsSec: {}, lastTickAt: null },
    messages: [{
      id: "user-1", role: "user", text: "hello",
      createdAt: new Date().toISOString(), status: "QUEUED", attempts: 0, retryAt: 0,
    }],
    memories: [], aLog: [],
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], messagesReadAt: {},
      calendarEvents: [], liveState: "", liveStateUpdatedAt: null, installedApps: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    room: { items: [] },
  };
  const traces = [];
  const consoleLines = [];
  const listeners = {};
  const controllers = [];
  const context = {
    __controllers: controllers,
    console: {
      ...console,
      warn: (...args) => consoleLines.push(args.join(" ")),
      log: (...args) => consoleLines.push(args.join(" ")),
    },
    Date, Math, JSON, clearTimeout,
    // Patch AbortController so the test can abort the exact controller that
    // callModel created, even though it lives inside the VM realm.
    AbortController: class PatchedAbortController extends AbortController {
      constructor(...args) {
        super(...args);
        context.__controllers.push(this);
      }
    },
    setTimeout: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      if (timer && typeof timer.unref === "function") timer.unref();
      return timer;
    },
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    dispatchEvent: (event) => { for (const fn of listeners[event.type] || []) fn(event); },
    async fetch(url, init) {
      const value = String(url);
      if (value.includes("/api/provider")) {
        return { ok: true, status: 200, async json() { return { configured: true, provider: "custom", label: "Custom", model: "mimo-v2.6-flash" }; } };
      }
      if (value.includes("/api/chat")) {
        context.__lastChatInit = init;
        const reason = options.abortReason === undefined ? "superseded_by_new_request" : options.abortReason;
        if (reason !== null) {
          setTimeout(() => {
            const ctrl = controllers[controllers.length - 1];
            try { ctrl.abort(reason); } catch { /* already aborted */ }
          }, 250);
        }
        return await new Promise((resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      }
      return { ok: true, async json() { return {}; } };
    },
    state, saveState() {}, render() {}, showToast() {},
    location: { origin: "https://aland.test" },
    document: { addEventListener() {}, hidden: false },
    ALandLifecycle: Lifecycle,
    ALandMCP: MCP,
    ALandPhoneMessages: PhoneMessages,
    ALandTextGuard: TextGuard,
    ALandTrace: { push: (entry) => traces.push(entry) },
    ALandBilling: {},
    ALandHost: {
      chatMessageId: () => "agent-1",
      normalizeChatMessage: (message, index) => ({ id: message.id || `message-${index}`, ...message }),
      getAkeaState: () => ({ installed: true, currency: "aCash", balance: 40, items: [] }),
    },
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "agent.js"), "utf8"), context, { filename: "agent.js" });
  return { context, state, traces, consoleLines, getLastChatInit: () => context.__lastChatInit };
}


test("an abort with a reason logs owner, elapsed ms, and signal.reason", async () => {
  const { context, traces, consoleLines, getLastChatInit } = bootAgent({ abortReason: "superseded_by_new_request" });
  await wait(30);
  context.ALandHeartbeat.tick();
  const deadline = Date.now() + 4000;
  while (!traces.some((entry) => /AbortSignal fired/i.test(String(entry.title || ""))) && Date.now() < deadline) await wait(20);

  const abortTrace = traces.find((entry) => /AbortSignal fired/i.test(String(entry.title || "")));
  assert.ok(abortTrace, `an abort trace should be recorded, saw: ${JSON.stringify(traces.map((t) => t.title))}`);
  assert.match(String(abortTrace.detail), /signal owner "\w+" aborted after \d+ms/);
  assert.match(String(abortTrace.detail), /signal\.reason="superseded_by_new_request"/);
  assert.match(String(abortTrace.detail), /budget 300000ms/);
  assert.match(String(abortTrace.detail), /model mimo-v2\.6-flash/);
  assert.ok(abortTrace.meta && abortTrace.meta.owner, "the trace meta should name the owner");
  assert.ok(Number.isFinite(abortTrace.meta.elapsedMs), "the trace meta should carry elapsed ms");
  assert.equal(abortTrace.meta.reason, "superseded_by_new_request");

  // The console.warn line carries the same detail for server-side log scraping.
  const warnLine = consoleLines.find((line) => /ALand provider/.test(line));
  assert.ok(warnLine, `a console.warn diagnostic should be emitted, saw: ${JSON.stringify(consoleLines)}`);
  assert.match(warnLine, /signal\.reason="superseded_by_new_request"/);

  // The request headers carry the owner + start so the server can log the pair.
  const init = getLastChatInit();
  assert.ok(init && init.headers, "the chat fetch should carry headers");
  // handleChatMessage calls runTaskLoop with event "chat", so the owner is chat.
  assert.equal(init.headers["X-ALand-Request-Owner"], "chat");
  assert.ok(Number.isFinite(Number(init.headers["X-ALand-Request-Start"])), "the start header should be a timestamp");

  // Wait for the retry loop to exhaust so the readable error is surfaced.
  const errorDeadline = Date.now() + 4000;
  while (!traces.some((entry) => entry.kind === "error" && /Provider timed out/i.test(String(entry.detail || ""))) && Date.now() < errorDeadline) await wait(50);

  // The surfaced error is the readable timeout message, never the raw abort text.
  const errorTrace = traces.find((entry) => entry.kind === "error");
  assert.ok(errorTrace, `the exhausted retry should surface one provider error, saw: ${JSON.stringify(traces.map((t) => t.title))}`);
  assert.match(String(errorTrace.detail), /Provider timed out waiting for first token/);
  assert.match(String(errorTrace.detail), /signal\.reason="superseded_by_new_request" after \d+ms/);
  assert.ok(
    !traces.some((entry) => /signal is aborted without reason/i.test(String(entry.detail || ""))),
    "the raw abort text must never reach aLog",
  );
});

test("the timeout abort reason names the budget so a bare .abort() is impossible", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "agent.js"), "utf8");
  assert.ok(
    /const ABORT_REASON_TIMEOUT = `chat_request_timeout_after_\$\{PROVIDER_TIMEOUT_MS\}ms`;/.test(source),
    "the abort reason must embed the 300000ms budget",
  );
  assert.ok(source.includes("ctrl.abort(ABORT_REASON_TIMEOUT)"), "the timeout abort must pass the reason");
  assert.ok(!/ctrl\.abort\(\)/.test(source), "no bare ctrl.abort() may remain");
});
