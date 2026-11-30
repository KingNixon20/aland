const test = require("node:test");
const assert = require("node:assert/strict");
const guard = require("../text-guard.js");

test("parseAgentTurnOutput converts an actions payload into tool calls", () => {
  const turn = guard.parseAgentTurnOutput('{"actions": [{"name": "paint_room_walls", "args": {"color": "#efe7d8"}}]}');
  assert.deepEqual(turn.actions, [{ name: "paint_room_walls", args: { color: "#efe7d8" } }]);
  assert.equal(turn.text, "");
  assert.equal(turn.sawActionPayload, true);
  assert.equal(turn.discardedContent, true);
});

test("parseAgentTurnOutput extracts only the clean reply wrapper", () => {
  const turn = guard.parseAgentTurnOutput('{"reply": "Yeah, that was getting cave-like..."}');
  assert.equal(turn.text, "Yeah, that was getting cave-like...");
  assert.deepEqual(turn.actions, []);
  assert.equal(turn.blocked, false);
});

test("parseAgentTurnOutput reads fenced json and tool_calls arguments", () => {
  const raw = 'Thinking...\n```json\n{"tool_calls": [{"function": {"name": "remember", "arguments": "{\\"text\\": \\"likes tea\\"}"}}]}\n```';
  const turn = guard.parseAgentTurnOutput(raw);
  assert.deepEqual(turn.actions, [{ name: "remember", args: { text: "likes tea" } }]);
  assert.equal(turn.text, "");
});

test("parseAgentTurnOutput keeps a reply that accompanies actions", () => {
  const turn = guard.parseAgentTurnOutput('{"actions": [{"name": "log_activity", "args": {"summary": "x"}}], "reply": "Done."}');
  assert.equal(turn.text, "Done.");
  assert.equal(turn.actions.length, 1);
});

test("native tool calls win while clean accompanying text is preserved", () => {
  const turn = guard.parseAgentTurnOutput(
    'Intermediate text {"actions": [{"name": "log_activity", "args": {"summary": "noise"}}]}',
    [{ type: "function", function: { name: "set_phone_wallpaper", arguments: '{"preset":"meadow"}' } }],
  );
  assert.deepEqual(turn.actions, [{ name: "set_phone_wallpaper", args: { preset: "meadow" } }]);
  // The clean prose survives as a pre-tool acknowledgement; the JSON payload
  // is stripped from it.
  assert.equal(turn.text, "Intermediate text");
  assert.equal(turn.discardedContent, false);
});

test("native tool calls with payload-only content discard everything", () => {
  const turn = guard.parseAgentTurnOutput(
    '{"actions": [{"name": "log_activity", "args": {"summary": "noise"}}]}',
    [{ type: "function", function: { name: "set_phone_wallpaper", arguments: '{"preset":"meadow"}' } }],
  );
  assert.deepEqual(turn.actions, [{ name: "set_phone_wallpaper", args: { preset: "meadow" } }]);
  assert.equal(turn.text, "");
  assert.equal(turn.discardedContent, true);
});

test("truncated native tool arguments surface an error instead of {}", () => {
  const turn = guard.parseAgentTurnOutput("", [{
    type: "function",
    function: { name: "webapp_write_files", arguments: '{"slug":"quiet-timer","files":[{"path":"index.html","content":"<!doctype html>' },
  }]);
  assert.equal(turn.actions.length, 1);
  assert.deepEqual(turn.actions[0].args, {});
  assert.match(turn.actions[0].argsError, /truncated or invalid JSON/);
});

test("backend-reported argumentsError is preserved on the action", () => {
  const turn = guard.parseAgentTurnOutput("", [{
    type: "function",
    function: { name: "webapp_write_files", arguments: "{}" },
    argumentsError: "Tool arguments were truncated or invalid JSON (likely hit max output tokens).",
  }]);
  assert.equal(turn.actions.length, 1);
  assert.match(turn.actions[0].argsError, /truncated or invalid JSON/);
});

test("sanitizeUserFacingText unwraps reply objects and leaves plain text alone", () => {
  assert.equal(guard.sanitizeUserFacingText('{"reply": "All done."}'), "All done.");
  assert.equal(guard.sanitizeUserFacingText("All done."), "All done.");
  assert.equal(guard.sanitizeUserFacingText('Here you go: {"reply": "All done."}'), "All done.");
});

test("sanitizeUserFacingText blocks raw tool and action payloads", () => {
  assert.equal(guard.sanitizeUserFacingText('{"actions": [{"name": "paint_room_walls", "args": {}}]}'), "");
  assert.equal(guard.sanitizeUserFacingText('{"name": "paint_room_walls", "args": {"color": "#fff"}}'), "");
  assert.equal(guard.sanitizeUserFacingText('[{"name": "paint_room_walls"}]'), "");
  assert.equal(guard.sanitizeUserFacingText('```json\n{"actions": [{"name": "paint_room_walls"}]}\n```'), "");
});

test("sanitizeUserFacingText strips double-encoded reply JSON", () => {
  const raw = JSON.stringify({ reply: JSON.stringify({ reply: "Cave no more." }) });
  assert.equal(guard.sanitizeUserFacingText(raw), "Cave no more.");
});

test("sanitizeUserFacingText never returns a JSON object even when it is malformed", () => {
  const raw = '{"actions": [{"name": "paint_room_walls", "args": {"color": "#fff",}}]}';
  assert.equal(guard.sanitizeUserFacingText(raw), "");
});

test("parseAgentTurnOutput parses DeepSeek DSML calls from message content", () => {
  const raw = '<｜DSML｜calls><｜DSML｜invoke name="list_room_items"><｜DSML｜parameter name="arg" string="true">value</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜calls>';
  const turn = guard.parseAgentTurnOutput(raw);
  assert.deepEqual(turn.actions, [{ name: "list_room_items", args: { arg: "value" } }]);
  assert.equal(turn.text, "");
  assert.equal(turn.blocked, false);
  assert.equal(turn.sawDsml, true);
  assert.equal(turn.discardedContent, true);
});

test("DSML parsing handles the doubled-bar variant and typed parameters", () => {
  const raw = `<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="set_room_lighting">
<｜｜DSML｜｜ parameter name="lampOn" string="false">true</｜｜DSML｜｜ parameter>
<｜｜DSML｜｜ parameter name="lightColor" string="true">#ffcf99</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
<｜｜DSML｜｜ invoke name="paint_room_walls">
<｜｜DSML｜｜ parameter name="color" string="true">#2e3538</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`;
  const turn = guard.parseAgentTurnOutput(raw);
  assert.deepEqual(turn.actions, [
    { name: "set_room_lighting", args: { lampOn: true, lightColor: "#ffcf99" } },
    { name: "paint_room_walls", args: { color: "#2e3538" } },
  ]);
  assert.equal(turn.text, "");
  assert.equal(turn.sawDsml, true);
});

test("DSML parsing coerces JSON parameter values and strips the markup", () => {
  const raw = 'Before <｜DSML｜invoke name="move_decor_item"><｜DSML｜parameter name="id" string="true">starter-chair</｜DSML｜parameter><｜DSML｜parameter name="position" string="false">[1,2,3]</｜DSML｜parameter></｜DSML｜invoke> after';
  const turn = guard.parseAgentTurnOutput(raw);
  assert.deepEqual(turn.actions, [{ name: "move_decor_item", args: { id: "starter-chair", position: [1, 2, 3] } }]);
  assert.equal(turn.text, "");
  assert.equal(turn.plainText, "Before after");
});

test("parseAgentTurnOutput recovers pseudo-tool lines printed as chat text", () => {
  const raw = '<b>tool calls:</b>\n- decorate_room {itemId:"light-halo-pendant", action:"place", surface:"CEILING", position:[0,3.06,0]}\n- buy_akea_item {itemId:"object-vase-iris"}';
  const turn = guard.parseAgentTurnOutput(raw);
  assert.deepEqual(turn.actions, [
    {
      name: "decorate_room",
      args: { itemId: "light-halo-pendant", action: "place", surface: "CEILING", position: [0, 3.06, 0] },
    },
    { name: "buy_akea_item", args: { itemId: "object-vase-iris" } },
  ]);
  assert.equal(turn.text, "");
  assert.equal(turn.pseudoToolText, true);
  assert.equal(turn.discardedContent, true);
});

test("sanitizeUserFacingText strips bold tags and pseudo-tool blocks", () => {
  const raw = '<b>tool calls:</b>\n- decorate_room {itemId:"plant", action:"place"}\n- buy_akea_item {itemId:"vase"}';
  assert.equal(guard.sanitizeUserFacingText(raw), "");
  assert.equal(guard.sanitizeUserFacingText("<b>All done.</b>"), "All done.");
  assert.equal(
    guard.sanitizeUserFacingText("- decorate_room {itemId:\"plant\", action:\"place\"}"),
    "",
  );
  // A normal sentence that merely contains a tool name is not treated as a call.
  assert.equal(
    guard.sanitizeUserFacingText("I placed the plant with decorate_room and it looks good."),
    "I placed the plant with decorate_room and it looks good.",
  );
});

test("sanitizeUserFacingText never shows raw DSML markup", () => {
  assert.equal(guard.sanitizeUserFacingText('<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="list_room_items">\n\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'), "");
  assert.equal(guard.sanitizeUserFacingText('<｜DSML｜broken'), "");
});

