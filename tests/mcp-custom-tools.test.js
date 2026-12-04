const test = require("node:test");
const assert = require("node:assert/strict");
const MCP = require("../mcp.js");

const host = {
  logActivity: async (payload) => ({ ok: true, ...payload }),
  invokeCustomTool: async (def, args) => ({ ok: true, echoed: { name: def.name, args } }),
};

test("setCustomTools registers enabled tools and rejects built-in names", () => {
  MCP.setCustomTools([
    { id: "t1", name: "Weather_Lookup", description: "Look up weather", endpoint: "https://example.com/w" },
    { id: "t2", name: "remember", description: "shadow a built-in", endpoint: "https://example.com/m" },
    { id: "t3", name: "notes_only", description: "No endpoint", enabled: false },
    { id: "t4", name: "bad endpoint", description: "x", endpoint: "ftp://nope" },
  ]);
  const list = MCP.listCustomTools();
  assert.equal(list.length, 2);
  assert.equal(list[0].name, "weather_lookup");
  assert.equal(list[0].enabled, true);
  assert.equal(list[1].name, "notes_only");
  assert.equal(list[1].enabled, false);

  const awake = MCP.toolsForState("AWAKE").map((tool) => tool.name);
  assert.ok(awake.includes("weather_lookup"));
  assert.ok(!awake.includes("notes_only"), "disabled tools stay out of the model tool list");
  const asleep = MCP.toolsForState("ASLEEP").map((tool) => tool.name);
  assert.ok(!asleep.includes("weather_lookup"), "custom tools stay asleep unless allowWhenResting");
  MCP.setCustomTools([{ name: "rest_ok", description: "works while resting", allowWhenResting: true }]);
  assert.ok(MCP.toolsForState("ASLEEP").some((tool) => tool.name === "rest_ok"));
});

test("invoke runs a custom tool through the host adapter", async () => {
  MCP.setCustomTools([{ id: "t1", name: "weather_lookup", description: "Look up weather", endpoint: "https://example.com/w" }]);
  const result = await MCP.invoke(host, "weather_lookup", { city: "Oslo" }, { state: "AWAKE" });
  assert.equal(result.ok, true);
  assert.equal(result.custom, true);
  assert.equal(result.tool, "weather_lookup");
  assert.deepEqual(result.result.echoed.args, { city: "Oslo" });
});

test("custom tools refuse disabled and resting calls", async () => {
  MCP.setCustomTools([{ id: "t1", name: "weather_lookup", description: "Look up weather", enabled: false }]);
  const disabled = await MCP.invoke(host, "weather_lookup", {}, { state: "AWAKE" });
  assert.equal(disabled.ok, false);
  assert.match(disabled.error, /disabled/);

  MCP.setCustomTools([{ id: "t1", name: "weather_lookup", description: "Look up weather", enabled: true }]);
  const resting = await MCP.invoke(host, "weather_lookup", {}, { state: "ASLEEP" });
  assert.equal(resting.ok, false);
  assert.match(resting.error, /AWAKE/);
});

test("custom tools validate required arguments", async () => {
  MCP.setCustomTools([{
    id: "t1",
    name: "weather_lookup",
    description: "Look up weather",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["city"],
      properties: { city: { type: "string", maxLength: 40 } },
    },
  }]);
  const missing = await MCP.invoke(host, "weather_lookup", {}, { state: "AWAKE" });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /city is required/);
  const unknown = await MCP.invoke(host, "weather_lookup", { city: "Oslo", nope: 1 }, { state: "AWAKE" });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /unknown field/);
});

test("adaptToolsForProvider exposes enabled custom tools to the model", () => {
  MCP.setCustomTools([{ name: "weather_lookup", description: "Look up weather" }]);
  const openai = MCP.adaptToolsForProvider("openai", "AWAKE");
  const tool = openai.find((entry) => entry.function?.name === "weather_lookup");
  assert.ok(tool);
  assert.equal(tool.function.description, "Look up weather");
  const anthropic = MCP.adaptToolsForProvider("anthropic", "AWAKE");
  assert.ok(anthropic.some((entry) => entry.name === "weather_lookup"));
  MCP.setCustomTools([]);
});
