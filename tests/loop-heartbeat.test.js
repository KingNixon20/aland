const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Heartbeat = require("../loop-heartbeat.js");

const libraryPath = path.join(__dirname, "..", "guidance", "loop-guidance.json");
const rawLibrary = JSON.parse(fs.readFileSync(libraryPath, "utf8"));

function makeInjector(options = {}) {
  return Heartbeat.createInjector({
    library: options.library || Heartbeat.loadLibrary(rawLibrary, options.overlay),
    tokenCount: options.tokenCount,
    now: () => 1700000000000,
    onInject: options.onInject,
  });
}

function run(injector, events) {
  const out = [];
  for (const event of events) {
    injector.observe(event);
    const message = injector.poll();
    if (message) out.push(message);
  }
  return out;
}

test("library loads and every entry is well-formed", () => {
  const library = Heartbeat.loadLibrary(rawLibrary);
  assert.ok(library.reminders.length >= 15, "reminder library should be substantial");
  for (const entry of library.reminders) {
    assert.ok(entry.id, "entry needs an id");
    assert.ok(Heartbeat.TRIGGERS.includes(entry.trigger), `${entry.id} has a known trigger`);
    assert.ok(entry.text.length > 10, `${entry.id} has real text`);
  }
  assert.ok(library.preamble, "the loop preamble exists");
});

test("loop preamble is injected once at task start and is short", () => {
  const injector = makeInjector();
  const first = injector.startTask({ kind: "coding" });
  const second = injector.startTask({ kind: "coding" });
  assert.ok(first, "startTask returns the preamble");
  assert.equal(first.trigger, "task_start");
  assert.ok(first.tokens <= 150, `preamble is <=150 tokens (got ${first.tokens})`);
  assert.ok(second, "each new task gets a fresh preamble");
  assert.equal(first.id, second.id);
});

test("every N turns fires a periodic nudge", () => {
  const injector = makeInjector({ overlay: { config: { cleanTurnsForDecay: 999 } } });
  injector.startTask({});
  const events = [];
  for (let i = 0; i < 12; i += 1) events.push({ type: "turn" });
  const messages = run(injector, events);
  const periodic = messages.filter((m) => m.trigger === "periodic");
  assert.ok(periodic.length >= 2, `expected periodic beats at turn 5 and 10, got ${periodic.length}`);
  assert.ok(messages.every((m) => m.tokens < 300), "each injection stays under 300 tokens");
});

test("failed tool call fires the post-error reminder with retry count", () => {
  const injector = makeInjector();
  injector.startTask({});
  run(injector, [{ type: "turn" }]);
  const messages = run(injector, [
    { type: "tool_result", name: "run_tests", ok: false, error: "AssertionError: 2 != 3" },
  ]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].trigger, "tool_failure");
  assert.match(messages[0].text, /retry #1/i);
  assert.match(messages[0].text, /do not rerun it unchanged|do not re-run/i);
});

test("repeated identical tool calls are detected", () => {
  const injector = makeInjector();
  injector.startTask({});
  const args = { path: "src/app.js", line: 40 };
  const messages = run(injector, [
    { type: "tool_call", name: "read_code_file", args },
    { type: "tool_result", name: "read_code_file", ok: true, lines: 40, bytes: 900 },
    { type: "tool_call", name: "read_code_file", args },
  ]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].trigger, "repeated_tool_call");
  assert.match(messages[0].text, /read_code_file/);
});

test("large read detection triggers on lines and on bytes", () => {
  const injector = makeInjector();
  injector.startTask({});
  const byLines = run(injector, [
    { type: "read", file: "src/big.js", lines: 5000, bytes: 1200 },
  ]);
  assert.equal(byLines.length, 1);
  assert.equal(byLines[0].trigger, "large_read");
  assert.match(byLines[0].text, /src\/big\.js/);

  const injector2 = makeInjector();
  injector2.startTask({});
  const byBytes = run(injector2, [
    { type: "tool_result", name: "webapp_read_file", ok: true, file: "app.js", lines: 100, bytes: 40000 },
  ]);
  assert.equal(byBytes.length, 1);
  assert.equal(byBytes[0].trigger, "large_read");
});

test("pre-compaction reminder asks for durable state", () => {
  const injector = makeInjector();
  injector.startTask({});
  const messages = run(injector, [{ type: "pre_compaction" }]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].trigger, "pre_compaction");
  assert.match(messages[0].text, /persist/i);
});

test("plan switch and idle both surface plan re-anchoring", () => {
  const a = makeInjector();
  a.startTask({});
  const switched = run(a, [{ type: "plan_switch", plan: "build parser" }]);
  assert.equal(switched[0].trigger, "idle_or_plan_switch");

  const b = makeInjector();
  b.startTask({});
  const idle = run(b, [{ type: "idle" }]);
  assert.equal(idle[0].trigger, "idle_or_plan_switch");
});

test("no identical reminder is injected twice consecutively", () => {
  const injector = makeInjector();
  injector.startTask({});
  const messages = [];
  for (let i = 0; i < 30; i += 1) {
    injector.observe({ type: "turn" });
    injector.observe({ type: "tool_result", name: `tool_${i % 2}`, ok: false, error: "boom" });
    const message = injector.poll();
    if (message) messages.push(message);
  }
  assert.ok(messages.length > 5, "the run produced several injections");
  for (let i = 1; i < messages.length; i += 1) {
    assert.notEqual(messages[i].id, messages[i - 1].id, "consecutive reminders must differ");
    assert.notEqual(messages[i].text, messages[i - 1].text, "consecutive text must differ");
  }
});

test("rotation prefers the least recently used reminder in a pool", () => {
  const library = Heartbeat.loadLibrary({
    version: 1,
    reminders: [
      { id: "a", trigger: "periodic", priority: 50, text: "Rule A", category: "loop" },
      { id: "b", trigger: "periodic", priority: 50, text: "Rule B", category: "loop" },
      { id: "c", trigger: "periodic", priority: 50, text: "Rule C", category: "loop" },
    ],
  });
  const injector = Heartbeat.createInjector({
    library: Heartbeat.loadLibrary({
      version: 1,
      config: { cadenceTurns: 1, cleanTurnsForDecay: 999 },
      reminders: [
        { id: "a", trigger: "periodic", priority: 50, text: "Rule A", category: "loop" },
        { id: "b", trigger: "periodic", priority: 50, text: "Rule B", category: "loop" },
        { id: "c", trigger: "periodic", priority: 50, text: "Rule C", category: "loop" },
      ],
    }),
    now: () => 1,
  });
  injector.startTask({});
  const seen = [];
  for (let i = 1; i <= 6; i += 1) {
    injector.observe({ type: "turn" });
    const message = injector.poll();
    if (message) seen.push(message.id);
  }
  assert.ok(seen.length >= 3, "got several periodic beats");
  assert.deepEqual(new Set(seen.slice(0, 3)), new Set(["a", "b", "c"]), "picks every pool member before reusing");
  for (let i = 1; i < seen.length; i += 1) {
    assert.notEqual(seen[i], seen[i - 1], "never repeats a reminder back-to-back");
  }
});

test("clean behavior downshifts to one-line and then skips the beat", () => {
  const injector = makeInjector();
  injector.startTask({});
  const messages = [];
  for (let i = 1; i <= 30; i += 1) {
    injector.observe({ type: "turn" });
    const message = injector.poll();
    if (message) messages.push(message);
  }
  const oneLiners = messages.filter((m) => m.oneLine);
  assert.ok(oneLiners.length >= 1, "a clean loop downshifts to one-line reminders");
  assert.ok(messages.length <= 6, "a clean loop eventually skips beats (decay)");
});

test("repeated violations escalate guidance to warning to hard rule", () => {
  const injector = makeInjector();
  injector.startTask({});
  const severities = [];
  for (let i = 1; i <= 8; i += 1) {
    injector.observe({ type: "turn" });
    injector.observe({ type: "tool_result", name: "run_tests", ok: false, error: "fail" });
    const message = injector.poll();
    if (message && message.trigger === "tool_failure") severities.push(message.severity);
  }
  assert.ok(severities.includes("guidance"), "starts with guidance");
  assert.ok(severities.includes("warning"), "escalates to warning");
  assert.ok(severities.includes("hard"), "escalates to hard rule");
});

test("injection token budget and session overhead stay bounded", () => {
  const tokens = [];
  const injector = makeInjector({
    tokenCount: Heartbeat.estimateTokens,
    onInject: (entry) => tokens.push(entry.tokens),
  });
  injector.startTask({});
  injector.observe({ type: "usage", tokens: 20000 });
  for (let i = 1; i <= 40; i += 1) {
    injector.observe({ type: "turn" });
    injector.observe({ type: "usage", tokens: 400 });
    injector.poll();
  }
  const stats = injector.stats();
  for (const count of tokens) assert.ok(count < 300, "per-injection budget holds");
  assert.ok(stats.overheadRatio < 0.02, `overhead ${stats.overheadRatio} stays under 2%`);
});

test("user overlay and AGENTS.md hook add custom reminders", () => {
  const overlay = Heartbeat.parseAgentsMd([
    "# Agent rules",
    "## loop-heartbeat",
    "- Always cite file:line when reporting edits.",
    "- Never touch vendor/ files.",
    "## other section",
    "- This bullet is ignored.",
  ].join("\n"));
  assert.equal(overlay.reminders.length, 2);
  assert.match(overlay.reminders[0].text, /file:line/);

  const library = Heartbeat.loadLibrary(rawLibrary, overlay);
  const ids = library.reminders.map((entry) => entry.id);
  assert.ok(ids.includes("custom.agents_md.1"));

  const merged = Heartbeat.loadLibrary(rawLibrary, {
    reminders: [{ id: "loop.error_once", trigger: "tool_failure", priority: 99, text: "CUSTOM ERROR RULE" }],
  });
  const overridden = merged.reminders.find((entry) => entry.id === "loop.error_once");
  assert.equal(overridden.text, "CUSTOM ERROR RULE");
});

test("categories can be disabled via config", () => {
  const library = Heartbeat.loadLibrary(rawLibrary, { config: { categories: { interaction: false } } });
  const injector = Heartbeat.createInjector({ library, now: () => 1 });
  injector.startTask({});
  const messages = run(injector, [{ type: "idle" }]);
  assert.ok(messages.length <= 1);
  if (messages.length) assert.notEqual(messages[0].category, "interaction");
});

test("all guidance text comes from the library, not the module", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "loop-heartbeat.js"), "utf8");
  const sample = rawLibrary.reminders.map((entry) => entry.text.slice(20, 60));
  for (const fragment of sample) {
    if (fragment.length < 20) continue;
    assert.ok(!source.includes(fragment), `module must not hardcode "${fragment}"`);
  }
  // A custom library drives every byte of output text.
  const custom = Heartbeat.loadLibrary({
    version: 1,
    preamble: { id: "p", trigger: "task_start", priority: 100, text: "CUSTOM PREAMBLE TEXT" },
    reminders: [{ id: "r", trigger: "tool_failure", priority: 99, text: "CUSTOM REMINDER TEXT" }],
  });
  const injector = Heartbeat.createInjector({ library: custom, now: () => 1 });
  assert.equal(injector.startTask({}).text, "CUSTOM PREAMBLE TEXT");
  injector.observe({ type: "tool_result", name: "x", ok: false, error: "e" });
  assert.equal(injector.poll().text, "CUSTOM REMINDER TEXT");
});

test("debug log records trigger, reminder id, and tokens for every injection", () => {
  const seen = [];
  const injector = makeInjector({ onInject: (entry) => seen.push(entry) });
  injector.startTask({});
  run(injector, [
    { type: "turn" },
    { type: "tool_result", name: "run_tests", ok: false, error: "boom" },
    { type: "read", file: "big.js", lines: 900, bytes: 30000 },
  ]);
  const log = injector.debugLog();
  assert.ok(log.length >= 3, "preamble + events are logged");
  for (const entry of log) {
    assert.ok(entry.trigger, "record has a trigger");
    assert.ok(entry.reminderId, "record has a reminder id");
    assert.ok(entry.tokens >= 0, "record has a token count");
    assert.ok(entry.text, "record keeps the text for audit");
  }
  assert.equal(seen.length, log.length, "onInject sees every injection");
});

test("format wraps text in system-reminder tags", () => {
  const injector = makeInjector();
  const message = injector.startTask({});
  const formatted = injector.format(message);
  assert.match(formatted, /^<system-reminder>/);
  assert.match(formatted, /<\/system-reminder>$/);
  assert.ok(formatted.includes(message.text));
});
