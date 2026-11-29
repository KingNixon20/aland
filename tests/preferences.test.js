const test = require("node:test");
const assert = require("node:assert/strict");
const Preferences = require("../preferences.js");

test("preference lines round-trip through the documented schema", () => {
  const entry = {
    at: "2026-11-27T10:00:00.000Z",
    type: "curiosity",
    subject: "the aKea store",
    note: "Wonders what the new rugs look like.",
    intensity: 4,
  };
  const line = Preferences.formatEntry(entry);
  assert.equal(line,
    "[2026-11-27T10:00:00.000Z] | TYPE: curiosity | SUBJECT: the aKea store | NOTE: Wonders what the new rugs look like. | INTENSITY: 4");
  assert.deepEqual(Preferences.parseLine(line), entry);
});

test("pipes and newlines cannot break the line schema", () => {
  const line = Preferences.formatEntry({
    at: "2026-11-27T10:00:00.000Z",
    type: "curiosity",
    subject: "store | shelves",
    note: "line one\nline two",
    intensity: 2,
  });
  assert.equal(line.split(" | ").length, 5);
  const parsed = Preferences.parseLine(line);
  assert.equal(parsed.subject, "store / shelves");
  assert.equal(parsed.note, "line one line two");
});

test("readPreferences returns only the most recent entries in order", () => {
  const text = [
    Preferences.formatEntry({ at: "2026-01-01T00:00:00.000Z", type: "want", note: "one", intensity: 1 }),
    Preferences.formatEntry({ at: "2026-01-02T00:00:00.000Z", type: "want", note: "two", intensity: 2 }),
    Preferences.formatEntry({ at: "2026-01-03T00:00:00.000Z", type: "want", note: "three", intensity: 3 }),
  ].join("\n");
  const entries = Preferences.readPreferencesFromText(text, 2);
  assert.deepEqual(entries.map((entry) => entry.note), ["two", "three"]);
});

test("appendPreferenceToText adds one entry and enforces the schema", () => {
  const result = Preferences.appendPreferenceToText("", {
    type: "aversion",
    subject: "loud fans",
    note: "Dislikes the drone of a desk fan.",
    intensity: 2,
  });
  assert.equal(result.ok, true);
  assert.equal(result.count, 1);
  assert.equal(Preferences.parsePreferences(result.text).length, 1);
  assert.equal(Preferences.appendPreferenceToText(result.text, { note: "" }).ok, false);
});

test("decayPreferences lowers old intensity and drops entries at zero", () => {
  const now = Date.parse("2026-02-01T00:00:00.000Z");
  const text = [
    Preferences.formatEntry({ at: "2026-01-01T00:00:00.000Z", type: "curiosity", note: "definitely old", intensity: 2 }),
    Preferences.formatEntry({ at: "2026-01-20T00:00:00.000Z", type: "want", note: "five days old", intensity: 5 }),
    Preferences.formatEntry({ at: "2026-01-10T00:00:00.000Z", type: "preference", note: "dropped at zero", intensity: 1 }),
  ].join("\n");
  const decayed = Preferences.decayPreferencesInText(text, 7, now);
  assert.equal(decayed.dropped, 1);
  assert.equal(decayed.decayed, 2);
  const entries = Preferences.parsePreferences(decayed.text);
  assert.deepEqual(entries.map((entry) => [entry.note, entry.intensity]), [
    ["definitely old", 1],
    ["five days old", 4],
  ]);
});

test("seeding produces a valid baseline self", () => {
  const entries = Preferences.parsePreferences(Preferences.seedPreferences("2026-11-27T00:00:00.000Z"));
  assert.equal(entries.length, 5);
  assert.ok(entries.some((entry) => entry.type === "curiosity"));
  assert.ok(entries.some((entry) => entry.type === "preference"));
  assert.ok(entries.some((entry) => entry.type === "aversion"));
});

test("config normalizes to safe defaults and clamps tuning knobs", () => {
  assert.deepEqual(Preferences.normalizeConfig({}), Preferences.DEFAULT_CONFIG);
  const config = Preferences.normalizeConfig({
    autonomous_enabled: false,
    autonomous_cooldown: 99,
    min_intensity: 9,
    max_autonomous_per_day: -3,
    decay_days: 0,
    max_tokens: 5000,
    model: "cheap-model",
  });
  assert.equal(config.autonomous_enabled, false);
  assert.equal(config.autonomous_cooldown, 99);
  assert.equal(config.min_intensity, 5);
  assert.equal(config.max_autonomous_per_day, 0);
  assert.equal(config.decay_days, 1);
  assert.equal(config.max_tokens, 1000);
  assert.equal(config.model, "cheap-model");
});

test("social config clamps the aNdie cadence and daily budget", () => {
  const config = Preferences.normalizeConfig({ social_interval_minutes: 1, max_social_per_day: 99 });
  assert.equal(config.social_interval_minutes, 15);
  assert.equal(config.max_social_per_day, 10);
  const relaxed = Preferences.normalizeConfig({ social_interval_minutes: 9999, max_social_per_day: -1 });
  assert.equal(relaxed.social_interval_minutes, 1440);
  assert.equal(relaxed.max_social_per_day, 0);
});

test("socialOpportunity respects the interval, retry delay, and daily cap", () => {
  const now = Date.parse("2026-11-29T12:00:00.000Z");
  const config = Preferences.normalizeConfig({});
  const first = Preferences.socialOpportunity({}, config, now);
  assert.equal(first.due, true);
  assert.equal(first.count, 0);
  assert.equal(first.remainingToday, 3);

  const recent = Preferences.socialOpportunity({
    last_social_at: "2026-11-29T11:30:00.000Z",
  }, config, now);
  assert.equal(recent.due, false);
  assert.match(recent.reason, /minutes ago/);

  const retrying = Preferences.socialOpportunity({
    last_social_at: "2026-11-29T09:00:00.000Z",
    last_social_attempt_at: "2026-11-29T11:55:00.000Z",
  }, config, now);
  assert.equal(retrying.due, false);
  assert.match(retrying.reason, /attempt/);

  const capped = Preferences.socialOpportunity({
    social_date: "2026-11-29",
    social_count: 3,
    last_social_at: "2026-11-29T09:00:00.000Z",
  }, config, now);
  assert.equal(capped.due, false);
  assert.match(capped.reason, /budget/);

  const nextDay = Preferences.socialOpportunity({
    social_date: "2026-11-28",
    social_count: 3,
    last_social_at: "2026-11-29T09:00:00.000Z",
  }, config, now);
  assert.equal(nextDay.count, 0);
  assert.equal(nextDay.due, true);
});

test("parseDecision accepts strict JSON and rejects malformed decisions", () => {
  const ok = Preferences.parseDecision('```json\n{"act": true, "action": "buy_akea_item", "args": {"item": "plant-kaktus"}, "intensity": 4, "reason": "wants a plant", "memory_append": "Bought a cactus."}\n```');
  assert.equal(ok.ok, true);
  assert.equal(ok.decision.action, "buy_akea_item");
  assert.equal(ok.decision.args.item, "plant-kaktus");
  assert.equal(ok.decision.intensity, 4);

  for (const bad of ["not json", '{"act": true}', '{"act": true, "action": "", "intensity": 3}', '{"act": true, "action": "x", "intensity": 8}']) {
    const parsed = Preferences.parseDecision(bad);
    assert.equal(parsed.ok, false, bad);
    assert.equal(parsed.decision.act, false, bad);
  }

  const trailingComma = Preferences.parseDecision('{"act": false, "action": null, "args": {}, "intensity": 1, "reason": "resting", "memory_append": null,}');
  assert.equal(trailingComma.ok, true);
  assert.equal(trailingComma.decision.act, false);
  assert.equal(trailingComma.decision.reason, "resting");

  const unclosedFence = Preferences.parseDecision('```json\n{"act": true, "action": "log_activity", "args": {"text": "tea"}, "intensity": 3, "reason": "break", "memory_append": null}');
  assert.equal(unclosedFence.ok, true);
  assert.equal(unclosedFence.decision.action, "log_activity");

  const extraBraces = Preferences.parseDecision('Here is my decision:\n{"act": false, "action": null, "args": {}, "intensity": 1, "reason": "nothing to do", "memory_append": null}\nNote: {no action needed}.');
  assert.equal(extraBraces.ok, true);
  assert.equal(extraBraces.decision.act, false);
  assert.equal(extraBraces.decision.reason, "nothing to do");
});

test("parseDecision repairs provider-style almost-JSON", () => {
  const loose = Preferences.parseDecision(
    "{act: true, action: 'log_activity', args: {text: 'tea'}, intensity: '4', reason: \"it's nice\", memory_append: None}",
  );
  assert.equal(loose.ok, true);
  assert.equal(loose.decision.act, true);
  assert.equal(loose.decision.action, "log_activity");
  assert.equal(loose.decision.args.text, "tea");
  assert.equal(loose.decision.intensity, 4);
  assert.equal(loose.decision.reason, "it's nice");
  assert.equal(loose.decision.memory_append, null);

  const smartQuotes = Preferences.parseDecision(
    "{“act”: “false”, “action”: null, “args”: {}, “intensity”: 1, “reason”: “resting”, “memory_append”: null}",
  );
  assert.equal(smartQuotes.ok, true);
  assert.equal(smartQuotes.decision.act, false);

  const wrapped = Preferences.parseDecision(JSON.stringify({
    decision: { act: false, action: null, args: {}, intensity: 1, reason: "wrapped", memory_append: null },
  }));
  assert.equal(wrapped.ok, true);
  assert.equal(wrapped.decision.reason, "wrapped");
});

test("parseDecision survives raw newlines and truncated model output", () => {
  const multiline = Preferences.parseDecision(
    '{"act": false, "action": null, "args": {}, "intensity": 1, "reason": "line one\nline two", "memory_append": null}',
  );
  assert.equal(multiline.ok, true);
  assert.equal(multiline.decision.reason, "line one line two");

  const truncated = Preferences.parseDecision(
    '```json\n{"act": false, "action": null, "args": {}, "intensity": 1, "reason": "resting',
  );
  assert.equal(truncated.ok, true);
  assert.equal(truncated.decision.act, false);
  assert.equal(truncated.decision.reason, "resting");

  assert.equal(Preferences.parseDecision("").ok, false);
});

test("buildDesirePrompt includes the exact tool names, preferences and events", () => {
  const prompt = Preferences.buildDesirePrompt({
    agentName: "Theo",
    entries: Preferences.parsePreferences(Preferences.seedPreferences("2026-11-27T00:00:00.000Z")),
    actions: [
      { name: "open_phone_app", description: "Open an app", parameters: { type: "object", properties: { app: { type: "string" } } } },
      { name: "buy_akea_item", description: "Buy furniture", parameters: { type: "object", properties: { item: { type: "string" } } } },
      { name: "decorate_room", description: "Place decor", parameters: { type: "object", properties: { item: { type: "string" } } } },
    ],
    digest: "New mail from Sam: lunch tomorrow?",
    config: { min_intensity: 3 },
    remainingToday: 2,
  });
  assert.match(prompt.system, /Return ONLY strict JSON/);
  assert.match(prompt.system, /"memory_append"/);
  for (const name of ["open_phone_app", "buy_akea_item", "decorate_room"]) {
    assert.ok(prompt.user.includes(`- ${name} `), `${name} missing from prompt`);
  }
  assert.match(prompt.user, /warm, low lighting/);
  assert.match(prompt.user, /New mail from Sam/);
  assert.match(prompt.user, /remaining actions today=2/);
});

test("buildDesirePrompt lists personal intents alongside autonomous tools", () => {
  const prompt = Preferences.buildDesirePrompt({
    agentName: "Theo",
    entries: [],
    actions: [{ name: "open_phone_app", description: "Open an app", parameters: {} }],
    intents: [
      { name: "continue_goal", description: "Continue a goal", parameters: {} },
      { name: "astore_create_product", description: "Publish to aStore", parameters: {} },
      { name: "andie_make_post", description: "Post to aNdieNetwork", parameters: {} },
      { name: "andie_view", description: "Read aNdieNetwork", parameters: {} },
      { name: "andie_engage", description: "Comment on aNdieNetwork", parameters: {} },
    ],
    digest: "Current goal: Grow the shop.",
  });
  assert.match(prompt.user, /Personal intents/);
  assert.match(prompt.user, /Available autonomous tools/);
  for (const name of ["continue_goal", "astore_create_product", "andie_make_post", "andie_view", "andie_engage"]) {
    assert.ok(prompt.user.includes(`- ${name} `), `${name} missing from intent list`);
  }
  assert.match(prompt.system, /Prefer a personal intent/);
});


