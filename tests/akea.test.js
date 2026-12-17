const test = require("node:test");
const assert = require("node:assert/strict");
const akea = require("../akea.js");
const roomSchema = require("../room-schema.js");

test("aKea catalog includes rugs, lights, furniture, plants, objects, trinkets, and photo art", () => {
  const items = akea.catalog();
  assert.equal(items.length, 59);
  assert.equal(items.filter((item) => item.category === "rug").length, 3);
  assert.equal(items.filter((item) => item.category === "light").length, 7);
  assert.equal(items.filter((item) => item.category === "furniture").length, 24);
  assert.equal(items.filter((item) => item.category === "decor").length, 19);
  assert.equal(items.filter((item) => item.category === "trinket").length, 6);
  assert.equal(items.filter((item) => item.type === "PLANT").length, 4);
  assert.equal(items.filter((item) => item.type === "ARTWORK").length, 5);
  assert.equal(items.filter((item) => item.type === "TRINKET").length, 6);
  assert.equal(new Set(items.map((item) => item.id)).size, 59);
  for (const id of [
    "shelf-bara", "plant-gronska", "chair-snurr", "art-ramfjall",
    "table-lisabo", "chair-poang", "shelf-lack", "cabinet-hemnes",
    "plant-fiddle", "plant-kaktus",
    "object-vase-iris", "object-clock-vacker", "object-candle-laga", "object-books-stack",
    "light-opal-globe", "light-arc-brass", "light-film-sconce",
    "art-cola-1954", "art-dolomites-1928", "art-casino-1920",
    "object-trinket-lumen-orb", "object-trinket-glimmer-gems", "object-trinket-stilla-stones",
    "object-trinket-brygga-teapot", "object-trinket-van-figurine", "object-trinket-snarta-sculpture",
    "object-candle-tealights", "object-candle-taper", "object-vase-lerga",
    "object-books-diktsamling", "plant-hangsbro", "art-nattgeometri",
    "sofa-solstrale", "ottoman-moln", "desk-skriv", "mirror-spel",
    "barcart-skanek", "screen-vav", "bench-bank", "sideboard-flode",
    "pedestal-kolon", "etagere-hylla",
    "armchair-vinge", "table-runda", "daybed-solvag", "nightstand-natt",
    "wardrobe-svala", "media-bild", "vanity-spegel", "stool-hogd",
    "chest-kista", "bookcase-bokhylla",
  ]) {
    const item = akea.find(id);
    assert.ok(item, id);
    assert.ok(item.price > 0);
    assert.ok(item.description);
    assert.ok(item.position.length === 3);
  }
  assert.equal(akea.find("BÄRA Modular Shelf").id, "shelf-bara");
  assert.equal(akea.find("HEMNES Dresser").type, "CABINET");
  assert.equal(akea.find("SOLSTRÅLE Curved Sofa").type, "SOFA");
  assert.equal(akea.find("SKRIV Walnut Writing Desk").type, "DESK");
  assert.equal(akea.find("HYLLA Open Étagère").type, "ETAGERE");
  for (const type of ["SOFA", "OTTOMAN", "DESK", "MIRROR", "BAR_CART", "SCREEN", "BENCH", "SIDEBOARD", "PEDESTAL", "ETAGERE",
    "ARMCHAIR", "COFFEE_TABLE", "DAYBED", "NIGHTSTAND", "WARDROBE", "MEDIA_CONSOLE", "VANITY", "STOOL", "CHEST", "BOOKCASE"]) {
    assert.ok(roomSchema.DECOR_TYPES.includes(type), type);
  }
  assert.equal(akea.find("VINGE Leather Wingback Armchair").type, "ARMCHAIR");
  assert.equal(akea.find("RUNDA Travertine Coffee Table").type, "COFFEE_TABLE");
  assert.equal(akea.find("BOKHYLLA Tall Bookcase").type, "BOOKCASE");
  for (const id of ["art-cola-1954", "art-dolomites-1928", "art-casino-1920"]) {
    const art = akea.find(id);
    assert.match(art.imageUrl, /^https:\/\//);
    assert.ok(art.imageAspect > 0);
    assert.match(art.imageCredit, /Public domain/);
  }
});

test("refined collection pieces place with their dedicated furniture types", () => {
  let room = roomSchema.createInitialRoom();
  for (const id of ["sofa-solstrale", "desk-skriv", "mirror-spel", "sideboard-flode", "pedestal-kolon"]) {
    const placed = akea.decorate(room, id, "place", {
      owned: [id],
      placements: [],
      status: "AWAKE",
      now: "2026-11-26T12:00:00.000Z",
    });
    assert.equal(placed.ok, true, id);
    assert.ok(roomSchema.DECOR_TYPES.includes(placed.item.type), id);
    assert.ok(placed.item.palette.primary.startsWith("#"), id);
    room = placed.room;
  }
});

test("heritage collection pieces place with their dedicated furniture types", () => {
  let room = roomSchema.createInitialRoom();
  for (const id of [
    "armchair-vinge", "table-runda", "daybed-solvag", "nightstand-natt",
    "wardrobe-svala", "media-bild", "vanity-spegel", "stool-hogd",
    "chest-kista", "bookcase-bokhylla",
  ]) {
    const placed = akea.decorate(room, id, "place", {
      owned: [id],
      placements: [],
      status: "AWAKE",
      now: "2026-11-26T12:00:00.000Z",
    });
    assert.equal(placed.ok, true, id);
    assert.ok(roomSchema.DECOR_TYPES.includes(placed.item.type), id);
    assert.ok(placed.item.palette.primary.startsWith("#"), id);
    room = placed.room;
  }
});

test("photo artwork keeps its image URL when placed in the room", () => {
  const room = roomSchema.createInitialRoom();
  const placed = akea.decorate(room, "art-cola-1954", "place", {
    owned: ["art-cola-1954"],
    placements: [],
    status: "AWAKE",
    now: "2026-11-26T12:00:00.000Z",
  });
  assert.equal(placed.ok, true);
  assert.equal(placed.item.type, "ARTWORK");
  assert.match(placed.item.imageUrl, /^https:\/\/upload\.wikimedia\.org\//);
  assert.equal(placed.item.imageAspect, 0.585);
});

test("trinket purchases keep their variant when placed in the room", () => {
  const room = roomSchema.createInitialRoom();
  const placed = akea.decorate(room, "object-trinket-glimmer-gems", "place", {
    owned: ["object-trinket-glimmer-gems"],
    placements: [],
    status: "AWAKE",
    now: "2026-11-26T12:00:00.000Z",
  });
  assert.equal(placed.ok, true);
  assert.equal(placed.item.type, "TRINKET");
  assert.equal(placed.item.variant, "GEM_CLUSTER");
  assert.ok(roomSchema.TRINKET_VARIANTS.includes(placed.item.variant));
});

test("purchase charges aCash and marks the item owned without placing it", () => {
  const item = akea.find("shelf-bara");
  const result = akea.purchase(item.id, 40, { owned: [] });
  assert.equal(result.ok, true);
  assert.equal(result.price, item.price);
  assert.equal(result.balance, 20);
  assert.equal(result.item.name, "BÄRA Modular Shelf");
  assert.equal(result.room, undefined);
});

test("purchase refuses unknown, unaffordable, and duplicate items", () => {
  assert.equal(akea.purchase("nope", 100).ok, false);
  const poor = akea.purchase("chair-snurr", 3, { owned: [] });
  assert.equal(poor.ok, false);
  assert.match(poor.error, /costs 24 aCash/);
  const owned = akea.purchase("chair-snurr", 100, { owned: ["chair-snurr"] });
  assert.equal(owned.ok, false);
  assert.match(owned.error, /already owned/);
});

test("decorate places, moves, and stores owned items", () => {
  const room = roomSchema.createInitialRoom();
  const owned = ["plant-gronska"];
  const placed = akea.decorate(room, "plant-gronska", "place", {
    owned,
    placements: [],
    status: "AWAKE",
    now: "2026-11-26T12:00:00.000Z",
  });
  assert.equal(placed.ok, true);
  assert.equal(placed.action, "place");
  assert.equal(placed.item.type, "PLANT");
  assert.equal(placed.item.placedBy, "AGENT");
  assert.equal(placed.room.items.length, room.items.length + 1);
  assert.equal(placed.placement.itemId, "plant-gronska");

  const moved = akea.decorate(placed.room, "plant-gronska", "move", {
    owned,
    placements: [placed.placement],
    position: [-1.9, 0, 1.4],
  });
  assert.equal(moved.ok, true);
  assert.equal(moved.item.id, placed.placement.decorId);
  assert.deepEqual(moved.item.position, [-1.9, 0, 1.4]);

  const stored = akea.decorate(moved.room, "plant-gronska", "store", {
    owned,
    placements: [placed.placement],
  });
  assert.equal(stored.ok, true);
  assert.equal(stored.action, "store");
  assert.equal(stored.room.items.length, room.items.length);
  assert.equal(stored.removed, placed.placement.decorId);
});

test("decorate requires ownership and available room space", () => {
  const room = roomSchema.createInitialRoom();
  const unowned = akea.decorate(room, "shelf-bara", "place", { owned: [], placements: [] });
  assert.equal(unowned.ok, false);
  assert.match(unowned.error, /not owned/);
  const notPlaced = akea.decorate(room, "shelf-bara", "store", { owned: ["shelf-bara"], placements: [] });
  assert.equal(notPlaced.ok, false);
  assert.match(notPlaced.error, /not placed/);
  const fullRoom = {
    ...room,
    items: Array.from({ length: roomSchema.MAX_ITEMS }, (_, index) => ({
      id: `filler-${index}`,
      type: "PLANT",
      name: `Plant ${index}`,
      surface: "FLOOR",
      position: [0, 0, 0],
    })),
  };
  const full = akea.decorate(fullRoom, "shelf-bara", "place", { owned: ["shelf-bara"], placements: [] });
  assert.equal(full.ok, false);
  assert.match(full.error, /room is full/);
});

test("all four original aKea furniture items place through the room schema", () => {
  let room = roomSchema.createInitialRoom();
  const owned = [];
  const placements = [];
  let cash = 100;
  for (const id of ["shelf-bara", "plant-gronska", "chair-snurr", "art-ramfjall"]) {
    const bought = akea.purchase(id, cash, { owned });
    assert.equal(bought.ok, true, id);
    cash = bought.balance;
    owned.push(bought.catalogId);
    const placed = akea.decorate(room, id, "place", { owned, placements, status: "AWAKE" });
    assert.equal(placed.ok, true, id);
    assert.ok(["SHELF", "PLANT", "CHAIR", "ARTWORK"].includes(placed.item.type));
    room = placed.room;
    placements.push(placed.placement);
  }
  assert.equal(room.items.length, 6);
  assert.equal(cash, 33);
});

test("the four new furniture pieces and two plants can be bought and placed", () => {
  let room = roomSchema.createInitialRoom();
  const owned = [];
  const placements = [];
  let cash = 200;
  const newItems = [
    ["table-lisabo", "TABLE"],
    ["chair-poang", "CHAIR"],
    ["shelf-lack", "SHELF"],
    ["cabinet-hemnes", "CABINET"],
    ["plant-fiddle", "PLANT"],
    ["plant-kaktus", "PLANT"],
  ];
  for (const [id, type] of newItems) {
    const bought = akea.purchase(id, cash, { owned });
    assert.equal(bought.ok, true, id);
    assert.equal(bought.balance, cash - bought.price);
    cash = bought.balance;
    owned.push(bought.catalogId);
    const placed = akea.decorate(room, id, "place", { owned, placements, status: "AWAKE" });
    assert.equal(placed.ok, true, id);
    assert.equal(placed.item.type, type, id);
    assert.equal(placed.item.placedBy, "AGENT");
    room = placed.room;
    placements.push(placed.placement);
  }
  assert.equal(room.items.length, 8);
  assert.equal(placedCount(placements), 6);
  assert.equal(cash, 63);
});

function placedCount(placements) {
  return placements.filter((entry) => entry && entry.decorId).length;
}

test("aCash formatting keeps whole amounts clean", () => {
  assert.equal(akea.formatCash(12), "12");
  assert.equal(akea.formatCash(12.5), "12.50");
  assert.equal(akea.formatCash(-3), "0");
});
