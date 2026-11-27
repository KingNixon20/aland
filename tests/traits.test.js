const test = require("node:test");
const assert = require("node:assert/strict");
const traits = require("../traits.js");

test("traits expose ten choices and normalize to four unique known ids", () => {
  assert.equal(traits.LIST.length, 10);
  assert.equal(traits.MAX_TRAITS, 4);
  assert.deepEqual(traits.normalize(["warm", "warm", "curious", "unknown", "calm", "tidy", "honest"]),
    ["warm", "curious", "calm", "tidy"]);
  assert.deepEqual(traits.normalize("warm"), []);
  assert.equal(traits.find("dreamy").label, "Dreamy");
  assert.equal(traits.find("missing"), null);
});

test("trait prompt lines include labels and instructions", () => {
  const line = traits.promptLine(["curious", "honest"]);
  assert.match(line, /Personality traits chosen by your human: Curious, Honest\./);
  assert.match(line, /Stay curious/);
  assert.match(line, /candid and honest/);
  assert.equal(traits.promptLine([]), "");
  assert.equal(traits.promptLine(["invalid"]), "");
});
