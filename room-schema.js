/* ALand 3D room schema.
 *
 * Pure, dependency-free module. It owns:
 *   - the declarative RoomEnvironmentState / RoomDecorItem contract
 *   - the sparse starter room (one chair, one lamp)
 *   - normalization / migration for persisted state
 *   - deterministic room tools for the future autonomy loop
 *
 * In the browser it is loaded as a classic script before app.js and exposed as
 * window.ALandRoomSchema. In Node it is require()-able for tests.
 */
(function (root, factory) {
  const commonJs = typeof module === "object" && module.exports && typeof window === "undefined";
  if (commonJs) module.exports = factory();
  else root.ALandRoomSchema = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const ROOM_SURFACES = ["FLOOR", "WALL_BACK", "WALL_LEFT", "WALL_RIGHT", "CEILING"];
  const DECOR_TYPES = ["CHAIR", "LAMP", "PLANT", "RUG", "TABLE", "SHELF", "CABINET", "ARTWORK", "LIGHT_FIXTURE",
    "VASE", "CLOCK", "CANDLE", "BOOKS", "TRINKET",
    "SOFA", "OTTOMAN", "DESK", "MIRROR", "BAR_CART", "SCREEN", "BENCH", "SIDEBOARD", "PEDESTAL", "ETAGERE",
    "ARMCHAIR", "COFFEE_TABLE", "DAYBED", "NIGHTSTAND", "WARDROBE", "MEDIA_CONSOLE", "VANITY", "STOOL", "CHEST", "BOOKCASE"];
  const TRINKET_VARIANTS = ["SCULPTURE", "GEM_CLUSTER", "GLOBE", "STONE_STACK", "TEAPOT", "FIGURINE"];
  const MOOD_LIGHTING = ["REST_DIM", "DAYLIGHT_SOFT", "WARM_EVENING", "DREAM_TINT"];
  const FLOOR_TEXTURES = ["POLISHED", "WOOD", "TILE", "CARPET", "STONE"];
  const PLACED_BY = ["SYSTEM_INIT", "USER", "AGENT"];

  const DEFAULT_FINISHES = Object.freeze({
    wallColor: "#222227",
    floorColor: "#141417",
    floorTexture: "POLISHED",
    lightColor: "#ffd29d",
    ambientColor: null,
  });

  const ROOM_BOUNDS = Object.freeze({
    minX: -3.4, maxX: 3.4,
    minZ: -2.3, maxZ: 2.3,
    floorY: 0, ceilingY: 3.1,
    wallInset: 0.03, floorInset: 0.16,
  });
  const MAX_ITEMS = 24;
  const STARTER_CHAIR_ID = "starter-chair";
  const STARTER_LAMP_ID = "starter-lamp";

  const SURFACE_NORMALS = Object.freeze({
    FLOOR: [0, 1, 0],
    WALL_BACK: [0, 0, 1],
    WALL_LEFT: [1, 0, 0],
    WALL_RIGHT: [-1, 0, 0],
    CEILING: [0, -1, 0],
  });

  const SURFACE_ROTATION = Object.freeze({
    FLOOR: [0, 0, 0],
    WALL_BACK: [0, 0, 0],
    WALL_LEFT: [0, Math.PI / 2, 0],
    WALL_RIGHT: [0, -Math.PI / 2, 0],
    CEILING: [0, 0, 0],
  });

  const DEFAULT_SURFACE = Object.freeze({
    CHAIR: "FLOOR", LAMP: "FLOOR", PLANT: "FLOOR", RUG: "FLOOR", TABLE: "FLOOR",
    SHELF: "WALL_BACK", CABINET: "FLOOR", ARTWORK: "WALL_BACK", LIGHT_FIXTURE: "CEILING",
    VASE: "FLOOR", CLOCK: "WALL_BACK", CANDLE: "FLOOR", BOOKS: "FLOOR", TRINKET: "FLOOR",
    SOFA: "FLOOR", OTTOMAN: "FLOOR", DESK: "FLOOR", MIRROR: "FLOOR", BAR_CART: "FLOOR",
    SCREEN: "FLOOR", BENCH: "FLOOR", SIDEBOARD: "FLOOR", PEDESTAL: "FLOOR", ETAGERE: "FLOOR",
    ARMCHAIR: "FLOOR", COFFEE_TABLE: "FLOOR", DAYBED: "FLOOR", NIGHTSTAND: "FLOOR", WARDROBE: "FLOOR",
    MEDIA_CONSOLE: "FLOOR", VANITY: "FLOOR", STOOL: "FLOOR", CHEST: "FLOOR", BOOKCASE: "FLOOR",
  });

  const DEFAULT_NAMES = Object.freeze({
    CHAIR: "Lounge chair", LAMP: "Standing lamp", PLANT: "Potted plant", RUG: "Soft rug",
    TABLE: "Side table", SHELF: "Wall shelf", CABINET: "Dresser", ARTWORK: "Framed artwork", LIGHT_FIXTURE: "Light fixture",
    VASE: "Ceramic vase", CLOCK: "Wall clock", CANDLE: "Candle holder", BOOKS: "Book stack",
    TRINKET: "Tabletop trinket",
    SOFA: "Sofa", OTTOMAN: "Ottoman", DESK: "Writing desk", MIRROR: "Floor mirror",
    BAR_CART: "Bar cart", SCREEN: "Room screen", BENCH: "Bench", SIDEBOARD: "Sideboard",
    PEDESTAL: "Pedestal", ETAGERE: "Étagère",
    ARMCHAIR: "Armchair", COFFEE_TABLE: "Coffee table", DAYBED: "Daybed", NIGHTSTAND: "Nightstand",
    WARDROBE: "Wardrobe", MEDIA_CONSOLE: "Media console", VANITY: "Dressing vanity",
    STOOL: "Counter stool", CHEST: "Storage chest", BOOKCASE: "Bookcase",
  });

  const DEFAULT_PALETTES = Object.freeze({
    CHAIR: { primary: "#6d5d50", accent: "#8a7a68" },
    LAMP: { primary: "#2c2b30", accent: "#f3d7ad", emissive: "#ffd29d" },
    PLANT: { primary: "#4f6a4d", accent: "#7b8f66" },
    RUG: { primary: "#4a3a35", accent: "#7a5c4b" },
    TABLE: { primary: "#5a4434", accent: "#8b6a4e" },
    SHELF: { primary: "#4b3b30", accent: "#a87b4f" },
    CABINET: { primary: "#e3ddd2", accent: "#b9a98f" },
    ARTWORK: { primary: "#3a3330", accent: "#c8a06a" },
    LIGHT_FIXTURE: { primary: "#2c2b30", accent: "#f3d7ad", emissive: "#ffd29d" },
    VASE: { primary: "#7f8f86", accent: "#d8cbb8" },
    CLOCK: { primary: "#3b3a3e", accent: "#b98c52" },
    CANDLE: { primary: "#c6a46a", accent: "#f2dfb8", emissive: "#ffc477" },
    BOOKS: { primary: "#7a3f36", accent: "#c7a766" },
    TRINKET: { primary: "#7d6b57", accent: "#c9b291" },
    SOFA: { primary: "#6b5344", accent: "#c4a882" },
    OTTOMAN: { primary: "#c9b8a4", accent: "#8a7360" },
    DESK: { primary: "#4a3426", accent: "#b08d57" },
    MIRROR: { primary: "#b08d57", accent: "#d7e0e4" },
    BAR_CART: { primary: "#b08d57", accent: "#2f2c31" },
    SCREEN: { primary: "#b7a07a", accent: "#5c4632" },
    BENCH: { primary: "#8a7a68", accent: "#4a3426" },
    SIDEBOARD: { primary: "#c4b09a", accent: "#b08d57" },
    PEDESTAL: { primary: "#d9d2c5", accent: "#8a7360" },
    ETAGERE: { primary: "#2f2c31", accent: "#b08d57" },
    ARMCHAIR: { primary: "#6b4a3a", accent: "#c4a882" },
    COFFEE_TABLE: { primary: "#d8d0c2", accent: "#5c4632" },
    DAYBED: { primary: "#7a6a58", accent: "#c9b8a4" },
    NIGHTSTAND: { primary: "#4a3426", accent: "#b08d57" },
    WARDROBE: { primary: "#c4b09a", accent: "#b08d57" },
    MEDIA_CONSOLE: { primary: "#3a2f28", accent: "#b08d57" },
    VANITY: { primary: "#d4c4b0", accent: "#b08d57" },
    STOOL: { primary: "#5c4030", accent: "#2f2c31" },
    CHEST: { primary: "#6b3f2e", accent: "#b08d57" },
    BOOKCASE: { primary: "#7a5a3e", accent: "#2f2c31" },
  });

  const STATUS_MOOD = Object.freeze({
    AWAKE: "DAYLIGHT_SOFT",
    ASLEEP: "REST_DIM",
    DEEP_SLEEP: "DREAM_TINT",
  });

  // Older saves used four states. Keep them readable while migrating forward.
  const LEGACY_STATUS_MOOD = Object.freeze({
    DEEP_REST: "REST_DIM",
    WORKING: "DAYLIGHT_SOFT",
    DREAMING: "DREAM_TINT",
  });
  const LEGACY_STATUS = Object.freeze({
    DEEP_REST: "ASLEEP",
    WORKING: "AWAKE",
    DREAMING: "DEEP_SLEEP",
  });

  const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function finite(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  function vector(value, fallback) {
    if (!Array.isArray(value) || value.length !== 3) return fallback.slice();
    return [finite(value[0], fallback[0]), finite(value[1], fallback[1]), finite(value[2], fallback[2])];
  }

  function validHex(value) {
    return typeof value === "string" && HEX.test(value) ? value : null;
  }

  function newId(type) {
    const uuid = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : null;
    return uuid ? `decor-${uuid}` : `decor-${String(type).toLowerCase()}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function normalizeStatus(status) {
    if (STATUS_MOOD[status]) return status;
    return LEGACY_STATUS[status] || "ASLEEP";
  }

  function moodForStatus(status) {
    return STATUS_MOOD[status] || LEGACY_STATUS_MOOD[status] || "REST_DIM";
  }

  function skyForStatus(status) {
    const resolved = normalizeStatus(status);
    return {
      day: resolved === "AWAKE" ? 1 : 0,
      dusk: resolved === "ASLEEP" ? 1 : 0,
      night: resolved === "DEEP_SLEEP" ? 1 : 0,
    };
  }

  function defaultSurfaceForType(type) {
    return DEFAULT_SURFACE[type] || "FLOOR";
  }

  function normalizePalette(raw, type) {
    const fallback = DEFAULT_PALETTES[type] || { primary: "#5a5a5f" };
    const palette = { primary: validHex(raw && raw.primary) || fallback.primary };
    const accent = validHex(raw && raw.accent) || fallback.accent;
    const emissive = validHex(raw && raw.emissive) || fallback.emissive;
    if (accent) palette.accent = accent;
    if (emissive) palette.emissive = emissive;
    return palette;
  }

  function snapPosition(surface, rawPosition, type) {
    const point = vector(rawPosition, [0, 0, 0]);
    const minX = ROOM_BOUNDS.minX + ROOM_BOUNDS.floorInset;
    const maxX = ROOM_BOUNDS.maxX - ROOM_BOUNDS.floorInset;
    const minZ = ROOM_BOUNDS.minZ + ROOM_BOUNDS.floorInset;
    const maxZ = ROOM_BOUNDS.maxZ - ROOM_BOUNDS.floorInset;
    if (surface === "FLOOR") {
      return [clamp(point[0], minX, maxX), ROOM_BOUNDS.floorY, clamp(point[2], minZ, maxZ)];
    }
    if (surface === "CEILING") {
      return [clamp(point[0], minX, maxX), ROOM_BOUNDS.ceilingY - 0.04, clamp(point[2], minZ, maxZ)];
    }
    if (surface === "WALL_BACK") {
      return [clamp(point[0], ROOM_BOUNDS.minX + 0.2, ROOM_BOUNDS.maxX - 0.2), clamp(point[1], 0.24, 2.86), ROOM_BOUNDS.minZ + ROOM_BOUNDS.wallInset];
    }
    if (surface === "WALL_LEFT") {
      return [ROOM_BOUNDS.minX + ROOM_BOUNDS.wallInset, clamp(point[1], 0.24, 2.86), clamp(point[2], minZ, maxZ)];
    }
    if (surface === "WALL_RIGHT") {
      return [ROOM_BOUNDS.maxX - ROOM_BOUNDS.wallInset, clamp(point[1], 0.24, 2.86), clamp(point[2], minZ, maxZ)];
    }
    return [point[0], point[1], point[2]];
  }

  function normalizeRotation(raw, surface) {
    return vector(raw, SURFACE_ROTATION[surface] || [0, 0, 0]).map((value) => finite(value, 0));
  }

  function normalizeScale(raw) {
    return vector(raw, [1, 1, 1]).map((value) => clamp(finite(value, 1), 0.25, 3));
  }

  function normalizeImageUrl(raw) {
    if (typeof raw !== "string") return "";
    const value = raw.trim().slice(0, 1000);
    if (!value) return "";
    try {
      const parsed = new URL(value);
      if (!["http:", "https:"].includes(parsed.protocol)) return "";
      if (parsed.username || parsed.password) return "";
      return parsed.toString();
    } catch {
      return "";
    }
  }

  function normalizeImageAspect(raw) {
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) return 1.4;
    return Math.round(clamp(value, 0.25, 4) * 1000) / 1000;
  }

  function normalizeVariant(raw, type) {
    if (type !== "TRINKET") return "";
    return TRINKET_VARIANTS.includes(raw) ? raw : "SCULPTURE";
  }

  function normalizeItem(raw, index) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const type = DECOR_TYPES.includes(raw.type) ? raw.type : null;
    if (!type) return null;
    const surface = ROOM_SURFACES.includes(raw.surface) ? raw.surface : defaultSurfaceForType(type);
    const id = typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim().slice(0, 80)
      : `${type.toLowerCase()}-${index + 1}`;
    const name = typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim().slice(0, 40)
      : DEFAULT_NAMES[type];
    const placedBy = PLACED_BY.includes(raw.placedBy)
      ? raw.placedBy
      : (id === STARTER_CHAIR_ID || id === STARTER_LAMP_ID ? "SYSTEM_INIT" : "USER");
    const createdAt = typeof raw.createdAt === "string" && !Number.isNaN(Date.parse(raw.createdAt))
      ? new Date(raw.createdAt).toISOString()
      : new Date().toISOString();
    return {
      id,
      type,
      name,
      surface,
      position: snapPosition(surface, raw.position, type),
      rotation: normalizeRotation(raw.rotation, surface),
      scale: normalizeScale(raw.scale),
      palette: normalizePalette(raw.palette, type),
      variant: normalizeVariant(raw.variant, type),
      imageUrl: normalizeImageUrl(raw.imageUrl),
      imageAspect: normalizeImageAspect(raw.imageAspect),
      locked: raw.locked === true,
      placedBy,
      createdAt,
    };
  }

  function starterChair(createdAt) {
    return {
      id: STARTER_CHAIR_ID,
      type: "CHAIR",
      name: DEFAULT_NAMES.CHAIR,
      surface: "FLOOR",
      position: [-1.25, 0, 0.2],
      rotation: [0, 0.42, 0],
      scale: [1, 1, 1],
      palette: { ...DEFAULT_PALETTES.CHAIR },
      locked: false,
      placedBy: "SYSTEM_INIT",
      createdAt: createdAt || new Date().toISOString(),
    };
  }

  function starterLamp(createdAt) {
    return {
      id: STARTER_LAMP_ID,
      type: "LAMP",
      name: DEFAULT_NAMES.LAMP,
      surface: "FLOOR",
      position: [0.42, 0, -0.55],
      rotation: [0, -0.2, 0],
      scale: [1, 1, 1],
      palette: { ...DEFAULT_PALETTES.LAMP },
      locked: false,
      placedBy: "SYSTEM_INIT",
      createdAt: createdAt || new Date().toISOString(),
    };
  }

  function createInitialRoom(mood) {
    const createdAt = new Date().toISOString();
    return {
      moodLighting: MOOD_LIGHTING.includes(mood) ? mood : "REST_DIM",
      lampOn: true,
      wallColor: DEFAULT_FINISHES.wallColor,
      floorColor: DEFAULT_FINISHES.floorColor,
      floorTexture: DEFAULT_FINISHES.floorTexture,
      lightColor: DEFAULT_FINISHES.lightColor,
      ambientColor: DEFAULT_FINISHES.ambientColor,
      items: [starterChair(createdAt), starterLamp(createdAt)],
    };
  }

  function normalizeRoom(raw, options) {
    const settings = options || {};
    const fallbackMood = moodForStatus(settings.status);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return createInitialRoom(fallbackMood);

    const hadItems = Array.isArray(raw.items);
    let items = hadItems
      ? raw.items.map((item, index) => normalizeItem(item, index)).filter(Boolean)
      : [starterChair(), starterLamp()];
    const seen = new Set();
    items = items.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
    items.sort((a, b) => (Date.parse(a.createdAt) - Date.parse(b.createdAt)) || a.id.localeCompare(b.id));
    for (const item of items) {
      if (item.id === STARTER_CHAIR_ID || item.id === STARTER_LAMP_ID) item.locked = false;
    }
    if (items.length > MAX_ITEMS) items = items.slice(0, MAX_ITEMS);
    return {
      moodLighting: MOOD_LIGHTING.includes(raw.moodLighting) ? raw.moodLighting : fallbackMood,
      lampOn: raw.lampOn !== false,
      wallColor: validHex(raw.wallColor) || DEFAULT_FINISHES.wallColor,
      floorColor: validHex(raw.floorColor) || DEFAULT_FINISHES.floorColor,
      floorTexture: FLOOR_TEXTURES.includes(raw.floorTexture) ? raw.floorTexture : DEFAULT_FINISHES.floorTexture,
      lightColor: validHex(raw.lightColor) || DEFAULT_FINISHES.lightColor,
      ambientColor: validHex(raw.ambientColor),
      items,
    };
  }


  function fail(error) {
    return { ok: false, error };
  }

  function rejectUnknown(args, allowed) {
    for (const key of Object.keys(args)) {
      if (!allowed.includes(key)) return `unknown field: ${key}`;
    }
    return null;
  }

  function validateVector(value) {
    return Array.isArray(value) && value.length === 3 && value.every((entry) => typeof entry === "number" && Number.isFinite(entry));
  }

  function validatePaletteArgs(palette) {
    if (palette === undefined) return null;
    if (!palette || typeof palette !== "object" || Array.isArray(palette)) return "palette must be an object";
    for (const key of ["primary", "accent", "emissive"]) {
      if (palette[key] !== undefined && !validHex(palette[key])) return `palette.${key} must be a hex colour`;
    }
    return null;
  }

  function buildToolItem(args, placedBy) {
    if (!DECOR_TYPES.includes(args.type)) return { error: `type must be one of ${DECOR_TYPES.join(", ")}` };
    if (!ROOM_SURFACES.includes(args.surface)) return { error: `surface must be one of ${ROOM_SURFACES.join(", ")}` };
    if (!validateVector(args.position)) return { error: "position must be [x, y, z] numbers" };
    if (args.rotation !== undefined && !validateVector(args.rotation)) return { error: "rotation must be [x, y, z] numbers" };
    if (args.scale !== undefined && !validateVector(args.scale)) return { error: "scale must be [x, y, z] numbers" };
    const paletteError = validatePaletteArgs(args.palette);
    if (paletteError) return { error: paletteError };
    if (args.name !== undefined && (typeof args.name !== "string" || args.name.length > 40)) return { error: "name must be a string of 40 characters or fewer" };
    if (args.imageUrl !== undefined && !normalizeImageUrl(args.imageUrl)) return { error: "imageUrl must be a public http(s) address" };
    if (args.variant !== undefined && !TRINKET_VARIANTS.includes(args.variant)) {
      return { error: `variant must be one of ${TRINKET_VARIANTS.join(", ")}` };
    }
    const item = normalizeItem({
      id: newId(args.type),
      type: args.type,
      surface: args.surface,
      name: args.name,
      position: args.position,
      rotation: args.rotation,
      scale: args.scale,
      palette: args.palette,
      variant: args.variant,
      imageUrl: args.imageUrl,
      imageAspect: args.imageAspect,
      locked: false,
      placedBy,
      createdAt: new Date().toISOString(),
    }, 0);
    return item ? { item } : { error: "could not build a valid item" };
  }

  const PLACE_FIELDS = ["type", "surface", "position", "rotation", "scale", "palette", "name", "variant", "imageUrl", "imageAspect"];
  const MOVE_FIELDS = ["id", "surface", "position", "rotation", "scale"];
  const LIGHT_FIELDS = ["moodLighting", "lampOn", "lightColor", "ambientColor"];
  const WALL_FIELDS = ["color"];
  const FLOOR_FIELDS = ["texture", "color"];


  function applyTool(roomInput, name, args) {
    if (typeof name !== "string" || !name) return fail("tool name is required");
    if (!args || typeof args !== "object" || Array.isArray(args)) return fail("tool arguments must be an object");
    const room = normalizeRoom(roomInput);

    if (name === "place_decor_item") {
      const unknown = rejectUnknown(args, PLACE_FIELDS);
      if (unknown) return fail(unknown);
      if (room.items.length >= MAX_ITEMS) return fail(`room already holds the maximum of ${MAX_ITEMS} items`);
      const built = buildToolItem(args, "AGENT");
      if (built.error) return fail(built.error);
      room.items.push(built.item);
      const next = normalizeRoom(room);
      return { ok: true, room: next, item: next.items.find((item) => item.id === built.item.id) };
    }

    if (name === "move_decor_item") {
      const unknown = rejectUnknown(args, MOVE_FIELDS);
      if (unknown) return fail(unknown);
      if (typeof args.id !== "string" || !args.id) return fail("id is required");
      const index = room.items.findIndex((item) => item.id === args.id);
      if (index < 0) return fail(`no item with id ${args.id}`);
      const current = room.items[index];
      if (args.surface !== undefined && !ROOM_SURFACES.includes(args.surface)) return fail(`surface must be one of ${ROOM_SURFACES.join(", ")}`);
      if (args.position !== undefined && !validateVector(args.position)) return fail("position must be [x, y, z] numbers");
      if (args.rotation !== undefined && !validateVector(args.rotation)) return fail("rotation must be [x, y, z] numbers");
      if (args.scale !== undefined && !validateVector(args.scale)) return fail("scale must be [x, y, z] numbers");
      const changingSurface = args.surface !== undefined && args.surface !== current.surface;
      const rotation = args.rotation !== undefined
        ? args.rotation
        : (changingSurface ? (SURFACE_ROTATION[args.surface] || [0, 0, 0]) : undefined);
      const nextItem = normalizeItem({
        ...current,
        ...(args.surface !== undefined ? { surface: args.surface } : {}),
        ...(args.position !== undefined ? { position: args.position } : {}),
        ...(rotation ? { rotation } : {}),
        ...(args.scale !== undefined ? { scale: args.scale } : {}),
      }, index);
      room.items[index] = nextItem;
      const next = normalizeRoom(room);
      return { ok: true, room: next, item: next.items.find((item) => item.id === args.id) };
    }

    if (name === "remove_decor_item") {
      const unknown = rejectUnknown(args, ["id"]);
      if (unknown) return fail(unknown);
      if (typeof args.id !== "string" || !args.id) return fail("id is required");
      const target = room.items.find((item) => item.id === args.id);
      if (!target) return fail(`no item with id ${args.id}`);
      const next = normalizeRoom({ ...room, items: room.items.filter((item) => item.id !== args.id) });
      return { ok: true, room: next, removed: args.id };
    }

    if (name === "remove_all_decor_items") {
      const unknown = rejectUnknown(args, []);
      if (unknown) return fail(unknown);
      const removed = room.items.map((item) => item.id);
      const next = normalizeRoom({ ...room, items: [] });
      return { ok: true, room: next, removed, count: removed.length };
    }

    if (name === "list_room_items") {
      const unknown = rejectUnknown(args, []);
      if (unknown) return fail(unknown);
      return {
        ok: true,
        count: room.items.length,
        items: room.items.map((item) => ({
          id: item.id,
          type: item.type,
          name: item.name,
          surface: item.surface,
          position: item.position.slice(),
          rotation: item.rotation.slice(),
          scale: item.scale.slice(),
          locked: item.locked,
          placedBy: item.placedBy,
        })),
      };
    }

    if (name === "set_room_lighting") {
      const unknown = rejectUnknown(args, LIGHT_FIELDS);
      if (unknown) return fail(unknown);
      if (args.moodLighting === undefined && args.lampOn === undefined
          && args.lightColor === undefined && args.ambientColor === undefined) {
        return fail("provide moodLighting, lampOn, lightColor, or ambientColor");
      }
      if (args.moodLighting !== undefined && !MOOD_LIGHTING.includes(args.moodLighting)) return fail(`moodLighting must be one of ${MOOD_LIGHTING.join(", ")}`);
      if (args.lampOn !== undefined && typeof args.lampOn !== "boolean") return fail("lampOn must be a boolean");
      if (args.lightColor !== undefined && !validHex(args.lightColor)) return fail("lightColor must be a hex colour");
      if (args.ambientColor !== undefined && !validHex(args.ambientColor)) return fail("ambientColor must be a hex colour");
      const next = normalizeRoom({
        ...room,
        moodLighting: args.moodLighting !== undefined ? args.moodLighting : room.moodLighting,
        lampOn: args.lampOn !== undefined ? args.lampOn : room.lampOn,
        lightColor: args.lightColor !== undefined ? args.lightColor : room.lightColor,
        ambientColor: args.ambientColor !== undefined ? args.ambientColor : room.ambientColor,
      });
      return { ok: true, room: next };
    }

    if (name === "paint_room_walls") {
      const unknown = rejectUnknown(args, WALL_FIELDS);
      if (unknown) return fail(unknown);
      if (!validHex(args.color)) return fail("color must be a hex colour");
      const next = normalizeRoom({ ...room, wallColor: args.color });
      return { ok: true, room: next };
    }

    if (name === "set_floor_texture") {
      const unknown = rejectUnknown(args, FLOOR_FIELDS);
      if (unknown) return fail(unknown);
      if (!FLOOR_TEXTURES.includes(args.texture)) return fail(`texture must be one of ${FLOOR_TEXTURES.join(", ")}`);
      if (args.color !== undefined && !validHex(args.color)) return fail("color must be a hex colour");
      const next = normalizeRoom({
        ...room,
        floorTexture: args.texture,
        ...(args.color !== undefined ? { floorColor: args.color } : {}),
      });
      return { ok: true, room: next };
    }

    return fail(`unknown room tool: ${name}`);
  }


  const VECTOR3 = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 };
  const PALETTE_SCHEMA = {
    type: "object",
    additionalProperties: false,
    properties: {
      primary: { type: "string", pattern: "^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$" },
      accent: { type: "string", pattern: "^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$" },
      emissive: { type: "string", pattern: "^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$" },
    },
  };

  const TOOL_DEFINITIONS = [
    {
      name: "place_decor_item",
      description: "Place one new decor item in your room. Positions are world-space metres and snap to the chosen surface. TRINKET items accept a variant (SCULPTURE, GEM_CLUSTER, GLOBE, STONE_STACK, TEAPOT, FIGURINE) that picks the small-object shape. The starter chair and lamp are protected and should not be duplicated.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["type", "surface", "position"],
        properties: {
          type: { type: "string", enum: DECOR_TYPES },
          surface: { type: "string", enum: ROOM_SURFACES },
          position: VECTOR3,
          rotation: VECTOR3,
          scale: VECTOR3,
          palette: PALETTE_SCHEMA,
          name: { type: "string", maxLength: 40 },
          variant: { type: "string", enum: TRINKET_VARIANTS },
          imageUrl: { type: "string", maxLength: 1000 },
          imageAspect: { type: "number", minimum: 0.25, maximum: 4 },
        },
      },
    },
    {
      name: "move_decor_item",
      description: "Move, rotate, rescale or re-surface any existing room item, including the original chair and lamp.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: { type: "string" },
          surface: { type: "string", enum: ROOM_SURFACES },
          position: VECTOR3,
          rotation: VECTOR3,
          scale: VECTOR3,
        },
      },
    },
    {
      name: "remove_decor_item",
      description: "Remove any item from your room by id, including the original chair and lamp.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: { id: { type: "string" } },
      },
    },
    {
      name: "remove_all_decor_items",
      description: "Remove every item and piece of furniture from your room, including the original chair and lamp. Use intentionally when clearing the whole room.",
      parameters: { type: "object", additionalProperties: false, properties: {} },
    },
    {
      name: "list_room_items",
      description: "List every object in your room with its id, type, name, surface, position, rotation, and scale. Use this to discover ids before moving or removing specific pieces.",
      parameters: { type: "object", additionalProperties: false, properties: {} },
    },
    {
      name: "set_room_lighting",
      description: "Set your room's mood lighting, turn the lamp on or off, and/or tint the lamp and ambient light with hex colours.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          moodLighting: { type: "string", enum: MOOD_LIGHTING },
          lampOn: { type: "boolean" },
          lightColor: { type: "string", pattern: "^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$" },
          ambientColor: { type: "string", pattern: "^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$" },
        },
      },
    },
    {
      name: "paint_room_walls",
      description: "Paint every wall in your room with a hex colour. Choose calm, livable tones that suit it.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["color"],
        properties: {
          color: { type: "string", pattern: "^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$" },
        },
      },
    },
    {
      name: "set_floor_texture",
      description: "Change your room's floor material and optionally its hex colour. Textures are polished, wood, tile, carpet, or stone.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["texture"],
        properties: {
          texture: { type: "string", enum: FLOOR_TEXTURES },
          color: { type: "string", pattern: "^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$" },
        },
      },
    },
  ];

  function adaptToolsForProvider(kind) {
    if (kind === "anthropic") {
      return TOOL_DEFINITIONS.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }));
    }
    return TOOL_DEFINITIONS.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));
  }

  return {
    ROOM_BOUNDS,
    ROOM_SURFACES,
    DECOR_TYPES,
    TRINKET_VARIANTS,
    MOOD_LIGHTING,
    FLOOR_TEXTURES,
    DEFAULT_FINISHES,
    PLACED_BY,
    MAX_ITEMS,
    STARTER_CHAIR_ID,
    STARTER_LAMP_ID,
    SURFACE_NORMALS,
    SURFACE_ROTATION,
    DEFAULT_SURFACE,
    DEFAULT_NAMES,
    DEFAULT_PALETTES,
    TOOL_DEFINITIONS,
    createInitialRoom,
    normalizeRoom,
    normalizeItem,
    moodForStatus,
    skyForStatus,
    normalizeStatus,
    defaultSurfaceForType,
    applyTool,
    adaptToolsForProvider,
  };
});

