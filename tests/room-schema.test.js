const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../room-schema.js");

function extraItems(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `decor-plant-${index}`,
    type: "PLANT",
    name: `Plant ${index}`,
    surface: "FLOOR",
    position: [1, 0, 1],
    palette: { primary: "#4f6a4d" },
    placedBy: "AGENT",
    createdAt: new Date(Date.now() - 100000 + index).toISOString(),
  }));
}

test("new small-object types and photo artwork are supported", () => {
  for (const type of ["VASE", "CLOCK", "CANDLE", "BOOKS", "TRINKET", "SOFA", "DESK", "ETAGERE"]) {
    assert.ok(schema.DECOR_TYPES.includes(type), type);
  }
  const room = schema.createInitialRoom();
  const result = schema.applyTool(room, "place_decor_item", {
    type: "ARTWORK",
    surface: "WALL_BACK",
    position: [0, 1.7, -2.27],
    name: "1954 advert",
    imageUrl: "https://upload.wikimedia.org/wikipedia/commons/a/a0/example.jpg",
    imageAspect: 0.585,
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.item.imageAspect, 0.585);
  assert.match(result.item.imageUrl, /wikimedia/);
  const invalid = schema.applyTool(room, "place_decor_item", {
    type: "ARTWORK", surface: "WALL_BACK", position: [0, 1.7, -2.27],
    imageUrl: "javascript:alert(1)",
  });
  assert.equal(invalid.ok, false);
});

test("createInitialRoom is sparse and safe", () => {
  const room = schema.createInitialRoom();
  assert.equal(room.moodLighting, "REST_DIM");
  assert.equal(room.lampOn, true);
  assert.equal(room.wallColor, schema.DEFAULT_FINISHES.wallColor);
  assert.equal(room.floorColor, schema.DEFAULT_FINISHES.floorColor);
  assert.equal(room.floorTexture, "POLISHED");
  assert.equal(room.lightColor, "#ffd29d");
  assert.equal(room.ambientColor, null);
  assert.equal(room.items.length, 2);
  const byType = Object.fromEntries(room.items.map((item) => [item.type, item]));
  assert.deepEqual(Object.keys(byType).sort(), ["CHAIR", "LAMP"]);
  for (const item of room.items) {
    assert.equal(item.surface, "FLOOR");
    assert.equal(item.locked, false);
    assert.equal(item.placedBy, "SYSTEM_INIT");
    assert.equal(item.position[1], 0);
    assert.ok(Number.isFinite(Date.parse(item.createdAt)));
  }
  assert.equal(byType.CHAIR.id, schema.STARTER_CHAIR_ID);
  assert.equal(byType.LAMP.id, schema.STARTER_LAMP_ID);
  assert.ok(byType.CHAIR.position[0] < 0, "chair sits left of centre");
  assert.ok(byType.LAMP.position[0] > 0, "lamp sits near the chair's right side");
});

test("moodForStatus maps every agent state and migrates legacy ones", () => {
  assert.equal(schema.moodForStatus("AWAKE"), "DAYLIGHT_SOFT");
  assert.equal(schema.moodForStatus("ASLEEP"), "REST_DIM");
  assert.equal(schema.moodForStatus("DEEP_SLEEP"), "DREAM_TINT");
  assert.equal(schema.moodForStatus("DEEP_REST"), "REST_DIM");
  assert.equal(schema.moodForStatus("WORKING"), "DAYLIGHT_SOFT");
  assert.equal(schema.moodForStatus("DREAMING"), "DREAM_TINT");
  assert.equal(schema.moodForStatus("UNKNOWN"), "REST_DIM");
  assert.equal(schema.normalizeStatus("DREAMING"), "DEEP_SLEEP");
  assert.equal(schema.normalizeStatus("WORKING"), "AWAKE");
  assert.equal(schema.normalizeStatus("DEEP_REST"), "ASLEEP");
  assert.equal(schema.normalizeStatus("NOPE"), "ASLEEP");
});

test("skyForStatus keeps awake daylight and rest/deep-sleep night moods", () => {
  assert.deepEqual(schema.skyForStatus("AWAKE"), { day: 1, dusk: 0, night: 0 });
  assert.deepEqual(schema.skyForStatus("ASLEEP"), { day: 0, dusk: 1, night: 0 });
  assert.deepEqual(schema.skyForStatus("DEEP_SLEEP"), { day: 0, dusk: 0, night: 1 });
  assert.deepEqual(schema.skyForStatus("DREAMING"), { day: 0, dusk: 0, night: 1 });
  assert.deepEqual(schema.skyForStatus("UNKNOWN"), { day: 0, dusk: 1, night: 0 });
});

test("normalizeRoom seeds a missing room from the agent status", () => {
  const room = schema.normalizeRoom(null, { status: "AWAKE" });
  assert.equal(room.moodLighting, "DAYLIGHT_SOFT");
  assert.equal(room.items.length, 2);
  assert.equal(room.lampOn, true);
  assert.equal(room.floorTexture, "POLISHED");
});

test("normalizeRoom repairs room finishes and keeps valid values", () => {
  const broken = schema.normalizeRoom({
    wallColor: "not-a-colour",
    floorColor: "#abc",
    floorTexture: "LAVA",
    lightColor: "#00ff00",
    ambientColor: "nope",
  });
  assert.equal(broken.wallColor, schema.DEFAULT_FINISHES.wallColor);
  assert.equal(broken.floorColor, "#abc");
  assert.equal(broken.floorTexture, "POLISHED");
  assert.equal(broken.lightColor, "#00ff00");
  assert.equal(broken.ambientColor, null);
  const valid = schema.normalizeRoom({
    wallColor: "#334455",
    floorColor: "#665544",
    floorTexture: "WOOD",
    lightColor: "#ffaa33",
    ambientColor: "#223344",
  });
  assert.equal(valid.wallColor, "#334455");
  assert.equal(valid.floorColor, "#665544");
  assert.equal(valid.floorTexture, "WOOD");
  assert.equal(valid.lightColor, "#ffaa33");
  assert.equal(valid.ambientColor, "#223344");
});

test("normalizeRoom repairs malformed data and keeps valid extras", () => {
  const raw = {
    moodLighting: "NOT_A_MOOD",
    lampOn: false,
    items: [
      { type: "NOPE" },
      { id: "art", type: "ARTWORK", name: "A print", surface: "WALL_LEFT", position: [0, 1.4, 0.3], palette: { primary: "not-a-colour" } },
      { id: "lamp-2", type: "LAMP", position: [40, 0, -99], scale: [0.01, 9, 1] },
      { id: "lamp-2", type: "PLANT", position: [1, 0, 1] },
    ],
  };
  const room = schema.normalizeRoom(raw, { status: "DREAMING" });
  assert.equal(room.moodLighting, "DREAM_TINT");
  assert.equal(room.lampOn, false);
  assert.equal(room.items.length, 2, "artwork + lamp-2");
  assert.equal(room.items.filter((item) => item.id === "lamp-2").length, 1, "duplicate ids collapse");
  const art = room.items.find((item) => item.id === "art");
  assert.equal(art.surface, "WALL_LEFT");
  assert.deepEqual(art.rotation.map((value) => Math.round(value * 100) / 100), [0, 1.57, 0]);
  assert.equal(art.palette.primary, schema.DEFAULT_PALETTES.ARTWORK.primary);
  assert.equal(art.position[0], schema.ROOM_BOUNDS.minX + schema.ROOM_BOUNDS.wallInset);
  const lamp2 = room.items.find((item) => item.id === "lamp-2");
  assert.ok(lamp2.position[0] <= schema.ROOM_BOUNDS.maxX - schema.ROOM_BOUNDS.floorInset);
  assert.ok(lamp2.position[2] >= schema.ROOM_BOUNDS.minZ + schema.ROOM_BOUNDS.floorInset);
  assert.deepEqual(lamp2.scale, [0.25, 3, 1]);
  assert.equal(lamp2.locked, false);
});

test("starter ids are ordinary editable items", () => {
  const room = schema.normalizeRoom({
    items: [
      { id: schema.STARTER_CHAIR_ID, type: "PLANT", locked: true, position: [1, 0, 1] },
      { id: schema.STARTER_LAMP_ID, type: "TABLE", locked: true, position: [2, 0, 1] },
    ],
  });
  const chair = room.items.find((item) => item.id === schema.STARTER_CHAIR_ID);
  const lamp = room.items.find((item) => item.id === schema.STARTER_LAMP_ID);
  assert.equal(chair.type, "PLANT");
  assert.equal(chair.locked, false);
  assert.equal(lamp.type, "TABLE");
  assert.equal(lamp.locked, false);
  assert.equal(room.items.length, 2);
});

test("an explicit empty room stays empty", () => {
  const room = schema.normalizeRoom({ items: [] });
  assert.deepEqual(room.items, []);
});

test("normalization is idempotent and does not mutate input", () => {
  const input = {
    moodLighting: "WARM_EVENING",
    lampOn: true,
    items: [{ id: "plant", type: "PLANT", surface: "FLOOR", position: [1, 0, 1] }],
  };
  const snapshot = JSON.stringify(input);
  const once = schema.normalizeRoom(input);
  const twice = schema.normalizeRoom(once);
  assert.deepEqual(twice, once);
  assert.equal(JSON.stringify(input), snapshot);
});

test("normalizeRoom caps the room at MAX_ITEMS", () => {
  const raw = { items: extraItems(schema.MAX_ITEMS + 5) };
  const room = schema.normalizeRoom(raw);
  assert.equal(room.items.length, schema.MAX_ITEMS);
});

test("place_decor_item validates and snaps deterministically", () => {
  const room = schema.createInitialRoom();
  const result = schema.applyTool(room, "place_decor_item", {
    type: "PLANT",
    surface: "FLOOR",
    position: [99, 5, -99],
    palette: { primary: "#587a56" },
    name: "A fern",
  });
  assert.equal(result.ok, true);
  assert.equal(result.item.type, "PLANT");
  assert.equal(result.item.name, "A fern");
  assert.equal(result.item.placedBy, "AGENT");
  assert.equal(result.item.locked, false);
  assert.equal(result.item.position[0], schema.ROOM_BOUNDS.maxX - schema.ROOM_BOUNDS.floorInset);
  assert.equal(result.item.position[1], 0);
  assert.equal(result.item.position[2], schema.ROOM_BOUNDS.minZ + schema.ROOM_BOUNDS.floorInset);
  assert.equal(result.room.items.length, 3);
});

test("place_decor_item rejects invalid requests", () => {
  const room = schema.createInitialRoom();
  const cases = [
    [{}, "type"],
    [{ type: "THRONE", surface: "FLOOR", position: [0, 0, 0] }, "type"],
    [{ type: "PLANT", surface: "ROOF", position: [0, 0, 0] }, "surface"],
    [{ type: "PLANT", surface: "FLOOR", position: [0, 0] }, "position"],
    [{ type: "PLANT", surface: "FLOOR", position: [0, "x", 0] }, "position"],
    [{ type: "PLANT", surface: "FLOOR", position: [0, 0, 0], rotation: [0, 0] }, "rotation"],
    [{ type: "PLANT", surface: "FLOOR", position: [0, 0, 0], scale: [1, 1, 1, 1] }, "scale"],
    [{ type: "PLANT", surface: "FLOOR", position: [0, 0, 0], palette: { primary: "green" } }, "palette"],
    [{ type: "PLANT", surface: "FLOOR", position: [0, 0, 0], name: "x".repeat(41) }, "name"],
    [{ type: "PLANT", surface: "FLOOR", position: [0, 0, 0], extra: true }, "unknown field"],
  ];
  for (const [args, message] of cases) {
    const result = schema.applyTool(room, "place_decor_item", args);
    assert.equal(result.ok, false, JSON.stringify(args));
    assert.match(result.error, new RegExp(message));
  }
});

test("place_decor_item enforces the item cap", () => {
  const room = schema.normalizeRoom({ items: extraItems(schema.MAX_ITEMS) });
  assert.equal(room.items.length, schema.MAX_ITEMS);
  const result = schema.applyTool(room, "place_decor_item", { type: "RUG", surface: "FLOOR", position: [0, 0, 0] });
  assert.equal(result.ok, false);
  assert.match(result.error, /maximum/);
});

test("starter pieces can be moved and removed like any other item", () => {
  const room = schema.createInitialRoom();
  const moved = schema.applyTool(room, "move_decor_item", { id: schema.STARTER_CHAIR_ID, position: [0, 0, 0] });
  const removed = schema.applyTool(moved.room, "remove_decor_item", { id: schema.STARTER_LAMP_ID });
  assert.equal(moved.ok, true);
  assert.deepEqual(moved.item.position, [0, 0, 0]);
  assert.equal(removed.ok, true);
  assert.equal(removed.removed, schema.STARTER_LAMP_ID);
  assert.equal(removed.room.items.some((item) => item.id === schema.STARTER_LAMP_ID), false);
});

test("list_room_items exposes every item id and transform", () => {
  const room = schema.createInitialRoom();
  const listed = schema.applyTool(room, "list_room_items", {});
  assert.equal(listed.ok, true);
  assert.equal(listed.count, 2);
  assert.deepEqual(listed.items.map((item) => item.id), [schema.STARTER_CHAIR_ID, schema.STARTER_LAMP_ID]);
  assert.ok(listed.items.every((item) => Array.isArray(item.position) && Array.isArray(item.rotation) && Array.isArray(item.scale)));
});

test("remove_all_decor_items clears every object in the room", () => {
  const room = schema.createInitialRoom();
  const placed = schema.applyTool(room, "place_decor_item", {
    type: "PLANT", surface: "FLOOR", position: [1, 0, 1],
  });
  const cleared = schema.applyTool(placed.room, "remove_all_decor_items", {});
  assert.equal(cleared.ok, true);
  assert.equal(cleared.count, 3);
  assert.deepEqual(cleared.room.items, []);
  assert.equal(schema.normalizeRoom(cleared.room).items.length, 0);
});

test("move_decor_item updates movable items and snaps across surfaces", () => {
  const placed = schema.applyTool(schema.createInitialRoom(), "place_decor_item", {
    type: "TABLE", surface: "FLOOR", position: [1, 0, 1],
  });
  const id = placed.item.id;
  const moved = schema.applyTool(placed.room, "move_decor_item", {
    id, surface: "WALL_BACK", position: [0, 1.8, 0], scale: [1.2, 1, 1],
  });
  assert.equal(moved.ok, true);
  assert.equal(moved.item.surface, "WALL_BACK");
  assert.equal(moved.item.position[2], schema.ROOM_BOUNDS.minZ + schema.ROOM_BOUNDS.wallInset);
  assert.deepEqual(moved.item.scale, [1.2, 1, 1]);
  const missing = schema.applyTool(moved.room, "move_decor_item", { id: "nope", position: [0, 0, 0] });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /no item/);
});

test("remove_decor_item removes only unlocked items", () => {
  const placed = schema.applyTool(schema.createInitialRoom(), "place_decor_item", {
    type: "PLANT", surface: "FLOOR", position: [1, 0, 1],
  });
  const removed = schema.applyTool(placed.room, "remove_decor_item", { id: placed.item.id });
  assert.equal(removed.ok, true);
  assert.equal(removed.room.items.length, 2);
  const missing = schema.applyTool(removed.room, "remove_decor_item", { id: "nope" });
  assert.equal(missing.ok, false);
});

test("set_room_lighting validates mood, lamp state, and light colours", () => {
  const room = schema.createInitialRoom();
  const mood = schema.applyTool(room, "set_room_lighting", { moodLighting: "DREAM_TINT" });
  assert.equal(mood.ok, true);
  assert.equal(mood.room.moodLighting, "DREAM_TINT");
  assert.equal(mood.room.lampOn, true);
  const lamp = schema.applyTool(mood.room, "set_room_lighting", { lampOn: false });
  assert.equal(lamp.ok, true);
  assert.equal(lamp.room.lampOn, false);
  const tint = schema.applyTool(lamp.room, "set_room_lighting", { lightColor: "#ffcc88", ambientColor: "#334455" });
  assert.equal(tint.ok, true);
  assert.equal(tint.room.lightColor, "#ffcc88");
  assert.equal(tint.room.ambientColor, "#334455");
  for (const args of [{}, { moodLighting: "STROBE" }, { lampOn: "yes" }, { lightColor: "amber" }, { ambientColor: "#12" }, { extra: 1 }]) {
    assert.equal(schema.applyTool(room, "set_room_lighting", args).ok, false, JSON.stringify(args));
  }
  assert.equal(schema.applyTool(room, "nope", {}).ok, false);
});

test("paint_room_walls updates the wall colour and rejects bad input", () => {
  const room = schema.createInitialRoom();
  const painted = schema.applyTool(room, "paint_room_walls", { color: "#3a5a40" });
  assert.equal(painted.ok, true);
  assert.equal(painted.room.wallColor, "#3a5a40");
  assert.equal(painted.room.items.length, room.items.length);
  for (const args of [{}, { color: "green" }, { color: "#12345" }, { color: "#334455", extra: 1 }]) {
    assert.equal(schema.applyTool(room, "paint_room_walls", args).ok, false, JSON.stringify(args));
  }
  assert.equal(schema.applyTool(room, "paint_room_walls", { color: "#abc" }).room.wallColor, "#abc");
});

test("set_floor_texture changes the material and optional colour", () => {
  const room = schema.createInitialRoom();
  const wood = schema.applyTool(room, "set_floor_texture", { texture: "WOOD", color: "#5a4030" });
  assert.equal(wood.ok, true);
  assert.equal(wood.room.floorTexture, "WOOD");
  assert.equal(wood.room.floorColor, "#5a4030");
  const tile = schema.applyTool(wood.room, "set_floor_texture", { texture: "TILE" });
  assert.equal(tile.ok, true);
  assert.equal(tile.room.floorTexture, "TILE");
  assert.equal(tile.room.floorColor, "#5a4030", "colour stays when only the texture changes");
  for (const args of [{}, { texture: "LAVA" }, { texture: "WOOD", color: "brown" }, { texture: "WOOD", extra: 1 }]) {
    assert.equal(schema.applyTool(room, "set_floor_texture", args).ok, false, JSON.stringify(args));
  }
  for (const texture of schema.FLOOR_TEXTURES) {
    assert.equal(schema.applyTool(room, "set_floor_texture", { texture }).ok, true, texture);
  }
});

test("moving a floor item to a wall adopts the wall orientation", () => {
  const placed = schema.applyTool(schema.createInitialRoom(), "place_decor_item", {
    type: "ARTWORK", surface: "FLOOR", position: [1, 0, 1],
  });
  const moved = schema.applyTool(placed.room, "move_decor_item", {
    id: placed.item.id, surface: "WALL_LEFT", position: [0, 1.6, 0],
  });
  assert.equal(moved.ok, true);
  assert.deepEqual(moved.item.rotation.map((value) => Math.round(value * 100) / 100), [0, 1.57, 0]);
});

test("tool definitions and provider adapters are complete", () => {
  assert.deepEqual(schema.TOOL_DEFINITIONS.map((tool) => tool.name), [
    "place_decor_item", "move_decor_item", "remove_decor_item", "remove_all_decor_items",
    "list_room_items", "set_room_lighting", "paint_room_walls", "set_floor_texture",
  ]);
  for (const tool of schema.TOOL_DEFINITIONS) {
    assert.equal(tool.parameters.type, "object");
    assert.equal(tool.parameters.additionalProperties, false);
    assert.ok(tool.description.length > 20);
  }
  const anthropic = schema.adaptToolsForProvider("anthropic");
  assert.equal(anthropic[0].input_schema.type, "object");
  assert.equal(anthropic[0].name, "place_decor_item");
  const openai = schema.adaptToolsForProvider("openai");
  assert.equal(openai[0].type, "function");
  assert.equal(openai[0].function.name, "place_decor_item");
});

