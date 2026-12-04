const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// The dev dashboard renders agent-authored log text into HTML. Its behaviour
// lives in dev.js (an external file — the app CSP blocks inline scripts), and
// that is what the page actually ships, so the escaping is tested against it.
const html = fs.readFileSync(path.join(__dirname, "..", "dev.html"), "utf8");
const script = fs.readFileSync(path.join(__dirname, "..", "dev.js"), "utf8");
const helpers = script.slice(script.indexOf("function esc("), script.indexOf("function showGate("));

function loadHelpers() {
  const context = { document: { getElementById: () => null } };
  vm.createContext(context);
  vm.runInContext(helpers + "\nthis.api = { esc, fmtTime, statusPill, snippetMarkup, cardMarkup, entryMarkup };", context);
  return context.api;
}

const api = loadHelpers();

test("dev.html loads its behaviour from a same-origin file, not an inline block", () => {
  // The app CSP is `script-src 'self'` — an inline <script> never runs, and
  // the gate form then falls back to a native submit that leaks the value.
  assert.ok(!/<script>(?!\s*<\/script>)/.test(html), "no inline script blocks");
  assert.ok(/<script src="\/dev\.js[^"]*" defer><\/script>/.test(html),
    "dev.js must be referenced as an external same-origin script");
});

test("dev.html wires every element its script looks up", () => {
  const ids = new Set();
  const pattern = /id="([^"]+)"/g;
  let match;
  while ((match = pattern.exec(html))) ids.add(match[1]);
  const used = new Set();
  const lookup = /getElementById\("([^"]+)"\)/g;
  while ((match = lookup.exec(script))) used.add(match[1]);
  for (const id of used) {
    assert.ok(ids.has(id), `#${id} is looked up but never rendered`);
  }
});

test("dev.html calls only routes the server exposes", () => {
  const called = new Set();
  const pattern = /"(\/api\/dev\/[a-z0-9/_-]+)/g;
  let match;
  while ((match = pattern.exec(script))) called.add(match[1]);
  const routes = new Set([
    "/api/dev/unlock", "/api/dev/lock", "/api/dev/overview",
    "/api/dev/log", "/api/dev/server-log", "/api/dev/control",
  ]);
  assert.ok(called.size >= 6, "expected the page to reach every gate route");
  for (const route of called) {
    assert.ok(routes.has(route), `${route} has no server route`);
  }
});

test("agent-authored log text is escaped in the detail log", () => {
  const markup = api.entryMarkup([
    { at: "2026-01-01T00:00:00.000Z", kind: "activity", text: "<script>alert(1)</script>" },
    { at: "2026-01-01T00:00:01.000Z", kind: "trace", text: '<img src=x onerror="steal()">' },
  ]);
  assert.ok(!markup.includes("<script>"), "a raw script tag must never appear");
  assert.ok(markup.includes("&lt;script&gt;"));
  assert.ok(!markup.includes("<img"), "a raw img tag must never appear");
});

test("agent names and ids are escaped in the list card", () => {
  const markup = api.cardMarkup(
    {
      agentId: '"><script>bad',
      kind: "companion",
      name: "<b>bold</b>",
      status: "AWAKE",
      statusLabel: "Awake",
      logCount: 2,
      snippet: [{ at: "2026-01-01T00:00:00.000Z", text: "<i>note</i>" }],
    },
    'user"><u',
  );
  assert.ok(!markup.includes("<script>"));
  assert.ok(!markup.includes("<b>"));
  assert.ok(!markup.includes("<i>note"));
  assert.ok(markup.includes("&lt;b&gt;"));
  assert.ok(markup.includes('class="card"'), "the card stays clickable");
  assert.ok(markup.includes("data-user=") && markup.includes("data-agent="));
});

test("the list card carries the click-through hooks and a bounded snippet", () => {
  const snippet = [];
  for (let index = 0; index < 10; index += 1) {
    snippet.push({ at: `2026-01-01T00:00:0${index}.000Z`, text: `entry ${index}` });
  }
  const markup = api.cardMarkup(
    { agentId: "resident-abc123", kind: "resident", name: "Sprout", status: "ASLEEP",
      statusLabel: "Asleep", beatCount: 3, logCount: 10, snippet },
    "user-1",
  );
  assert.ok(markup.includes('data-user="user-1"'));
  assert.ok(markup.includes('data-agent="resident-abc123"'));
  assert.ok(markup.includes("Sprout"));
  assert.ok(markup.includes("10 entries"));
});

test("an empty log and an empty roster degrade to plain notes", () => {
  assert.ok(api.snippetMarkup([]).includes("no log entries yet"));
  assert.ok(api.snippetMarkup(null).includes("no log entries yet"));
  assert.ok(api.entryMarkup([]).includes("no log entries yet"));
});

test("status pills slugify the state for styling without leaking markup", () => {
  assert.ok(api.statusPill("DEEP_SLEEP").includes('class="pill deep_sleep"'));
  assert.ok(api.statusPill('<svg onload=1>').includes("&lt;svg"));
  assert.ok(!api.statusPill('<svg onload=1>').includes("<svg"));
});
