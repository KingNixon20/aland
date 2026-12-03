const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Lifecycle = require("../lifecycle.js");
const MCP = require("../mcp.js");
const TextGuard = require("../text-guard.js");
const PhoneMessages = require("../phone-messages.js");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");

test("code page ships a movable divider, collapsible files, and agent chat", () => {
  assert.match(html, /id="code-resizer"/);
  assert.match(html, /id="code-toggle-files"/);
  assert.match(html, /id="code-toggle-chat"/);
  assert.match(html, /id="code-chat"/);
  assert.match(html, /id="code-chat-form"/);
  assert.match(html, /id="code-chat-log"/);
  assert.match(css, /\.code-resizer/);
  assert.match(css, /\.code-body\.files-collapsed/);
  assert.match(css, /\.code-body\.with-chat/);
});

test("agent coding chat is separate from the Home conversation and can edit files", async () => {
  const now = new Date().toISOString();
  const state = {
    agent: {
      name: "ALander", status: "AWAKE", level: 1, xp: 0, xpToNextLevel: 100,
      walletBalance: 10, cashBalance: 0, lastActiveAt: now, goals: [], traits: [],
      remindedTopics: {}, outreachCount: 0,
    },
    heartbeat: { paused: false, tickCount: 0, skippedTicks: 0, intervalsSec: {} },
    messages: [{
      id: "home-1", role: "user", text: "hello from home",
      createdAt: now, status: "REPLIED", handledAt: now,
    }],
    codeChat: [],
    memories: [], aLog: [],
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], messagesReadAt: {},
      calendarEvents: [], liveState: "", liveStateUpdatedAt: null, installedApps: [],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [], albumPhotos: [],
      wallpaper: { kind: "preset", preset: "sand", at: null },
    },
    room: { items: [] },
  };
  const chatPrompts = [];
  const codeWrites = [];
  let chatCalls = 0;
  const context = {
    console, Date, Math, JSON, clearTimeout, AbortController,
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t?.unref) t.unref(); return t; },
    async fetch(url, init) {
      const value = String(url);
      if (value.includes("/api/provider")) {
        return { ok: true, status: 200, async json() { return { configured: true, provider: "fake", label: "Fake", model: "fake" }; } };
      }
      if (value.includes("/api/code/files") && (!init || !init.method || init.method === "GET")) {
        return { ok: true, status: 200, async json() { return { files: [{ path: "README.md", size: 12 }] }; } };
      }
      if (value.includes("/api/code/file") && init && init.method === "PUT") {
        const body = JSON.parse(init.body || "{}");
        codeWrites.push(body);
        return { ok: true, status: 200, async json() { return { ok: true, file: { path: body.path, size: String(body.content || "").length } }; } };
      }
      if (value.includes("/api/chat")) {
        chatPrompts.push(JSON.parse(init.body || "{}"));
        chatCalls += 1;
        const payload = chatCalls === 1
          ? {
            text: "",
            toolCalls: [{
              id: "c1",
              function: {
                name: "write_code_file",
                arguments: JSON.stringify({ path: "notes.md", content: "# notes\n" }),
              },
            }],
            usage: { prompt: 10, completion: 5, total: 15 },
          }
          : {
            text: "Created notes.md with a short intro.",
            usage: { prompt: 10, completion: 5, total: 15 },
          };
        return { ok: true, status: 200, async json() { return payload; } };
      }
      return { ok: true, status: 200, async json() { return {}; } };
    },
    state,
    saveState() {}, render() {}, showToast() {},
    location: { origin: "https://aland.test" },
    document: { addEventListener() {}, hidden: false },
    ALandLifecycle: Lifecycle,
    ALandMCP: MCP,
    ALandPhoneMessages: PhoneMessages,
    ALandTextGuard: TextGuard,
    ALandTrace: { push() {} },
    ALandBilling: { charge: (tokens) => ({ billable: tokens, total: tokens, cost: 0 }) },
    ALandHost: {
      chatMessageId: () => `m-${Math.random()}`,
      normalizeChatMessage: (message) => message,
      getAkeaState: () => ({ installed: true, currency: "aCash", balance: 0, items: [] }),
    },
  };
  context.window = context;
  context.globalThis = context;
  const listeners = {};
  context.addEventListener = (type, listener) => { (listeners[type] = listeners[type] || []).push(listener); };
  context.dispatchEvent = (event) => { for (const listener of listeners[event.type] || []) listener(event); };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, "agent.js"), "utf8"), context, { filename: "agent.js" });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.ok(context.ALandCodeChat, "coding chat API is exported");
  const result = await context.ALandCodeChat.send("Create notes.md with a short intro.");
  assert.equal(result.ok, true);
  assert.match(result.text, /notes\.md|workspace|Updated/i);
  assert.ok(codeWrites.some((write) => write.path === "notes.md"), "agent wrote into the sandbox");
  // Home conversation is untouched — no new home-chat bubbles.
  assert.equal(state.messages.filter((m) => m.role === "agent").length, 0);
  assert.equal(state.messages.length, 1);
  // Provider saw a coding-focused prompt.
  assert.match(chatPrompts[0].system || chatPrompts[0].prompt || JSON.stringify(chatPrompts[0]), /coding workspace|list_code_files|sandbox/i);
});
