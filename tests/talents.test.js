const test = require("node:test");
const assert = require("node:assert/strict");
const MCP = require("../mcp.js");
const Lifecycle = require("../lifecycle.js");

test("talent tools exist in the catalog with the talents group", () => {
  const listTool = MCP.TOOL_DEFINITIONS.find((tool) => tool.name === "list_talents");
  const readTool = MCP.TOOL_DEFINITIONS.find((tool) => tool.name === "read_talent");
  assert.ok(listTool, "list_talents tool is registered");
  assert.ok(readTool, "read_talent tool is registered");
  assert.equal(listTool.group, "talents");
  assert.equal(readTool.group, "talents");
  assert.deepEqual(readTool.parameters.required, ["slug"]);
  assert.equal(readTool.parameters.properties.slug.maxLength, 60);
});

test("talent tools are available in every lifecycle state", () => {
  for (const status of ["AWAKE", "ASLEEP", "DEEP_SLEEP"]) {
    const names = MCP.toolsForState(status).map((tool) => tool.name);
    assert.ok(names.includes("list_talents"), `list_talents available in ${status}`);
    assert.ok(names.includes("read_talent"), `read_talent available in ${status}`);
  }
});

test("read_talent dispatches through the host with a validated slug", async () => {
  const calls = [];
  const host = {
    listTalents: () => ({ ok: true, talents: [], count: 0 }),
    readTalent: (args) => { calls.push(args); return { ok: true, talent: { slug: args.slug } }; },
  };
  const ok = await MCP.invoke(host, "read_talent", { slug: "web-game-designer" }, { state: "AWAKE" });
  assert.equal(ok.ok, true);
  assert.equal(ok.result.talent.slug, "web-game-designer");
  assert.deepEqual(calls, [{ slug: "web-game-designer" }]);
  // A missing slug is rejected by schema validation before reaching the host.
  const missing = await MCP.invoke(host, "read_talent", {}, { state: "AWAKE" });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /slug/);
  assert.equal(calls.length, 1);
});

test("list_talents returns the host catalog payload unchanged", async () => {
  const payload = { ok: true, talents: [{ slug: "web-game-designer", name: "Web Game Designer" }], count: 1, balance: 42 };
  const result = await MCP.invoke(hostFor(payload), "list_talents", {}, { state: "AWAKE" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.result, payload);
});

function hostFor(payload) {
  return { listTalents: () => payload };
}

test("lifecycle tool group mapping includes talents", () => {
  const groups = Lifecycle.TOOL_GROUPS;
  assert.ok(Array.isArray(groups.talents), "talents group exists");
  assert.deepEqual(groups.talents, ["list_talents", "read_talent"]);
});

