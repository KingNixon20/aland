/* ALand roomba navigation.
 *
 * Pure, dependency-free module. It owns the floor-plan the little vacuum uses:
 * wall bounds, furniture footprints, and a bounce-and-turn step that never
 * drives through an obstacle. room3d.js draws the mesh and calls step() once
 * per frame; Node tests can drive the same math without WebGL.
 *
 * In the browser it is loaded as an ES module. In Node it is require()-able.
 */
(function (root, factory) {
  const commonJs = typeof module === "object" && module.exports && typeof window === "undefined";
  if (commonJs) module.exports = factory();
  else root.ALandRoombaNav = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULT_BOUNDS = Object.freeze({
    minX: -3.4, maxX: 3.4,
    minZ: -2.3, maxZ: 2.3,
    floorInset: 0.16,
  });

  // Approximate floor footprints (meters) for collision. Rugs and wall/ceiling
  // pieces are walkable or out of the way, so they are not listed.
  const FOOTPRINTS = Object.freeze({
    CHAIR: { kind: "circle", radius: 0.55 },
    LAMP: { kind: "circle", radius: 0.28 },
    PLANT: { kind: "circle", radius: 0.28 },
    TABLE: { kind: "circle", radius: 0.48 },
    CABINET: { kind: "box", halfX: 0.58, halfZ: 0.32 },
    VASE: { kind: "circle", radius: 0.2 },
    CANDLE: { kind: "circle", radius: 0.16 },
    BOOKS: { kind: "circle", radius: 0.22 },
    SHELF: { kind: "circle", radius: 0.01 },
    ARTWORK: { kind: "circle", radius: 0.01 },
    CLOCK: { kind: "circle", radius: 0.01 },
    LIGHT_FIXTURE: { kind: "circle", radius: 0.01 },
    RUG: { kind: "circle", radius: 0.01 },
  });

  const WALKABLE_TYPES = new Set(["CHAIR", "LAMP", "PLANT", "TABLE", "CABINET", "VASE", "CANDLE", "BOOKS"]);

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function finite(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  function wrapAngle(angle) {
    let next = angle;
    while (next > Math.PI) next -= Math.PI * 2;
    while (next < -Math.PI) next += Math.PI * 2;
    return next;
  }

  function footprintOf(item) {
    if (!item || !WALKABLE_TYPES.has(item.type)) return null;
    const spec = FOOTPRINTS[item.type];
    if (!spec) return null;
    const scale = Array.isArray(item.scale) ? Math.max(0.25, finite(item.scale[0], 1)) : 1;
    const position = Array.isArray(item.position) ? item.position : [0, 0, 0];
    const x = finite(position[0], 0);
    const z = finite(position[2], 0);
    if (spec.kind === "box") {
      return {
        kind: "box",
        minX: x - spec.halfX * scale,
        maxX: x + spec.halfX * scale,
        minZ: z - spec.halfZ * scale,
        maxZ: z + spec.halfZ * scale,
      };
    }
    return { kind: "circle", x, z, radius: spec.radius * scale };
  }

  function buildObstacles(items) {
    const obstacles = [];
    if (!Array.isArray(items)) return obstacles;
    for (const item of items) {
      const footprint = footprintOf(item);
      if (footprint) obstacles.push(footprint);
    }
    return obstacles;
  }

  function distanceToObstacle(x, z, radius, obstacle) {
    if (obstacle.kind === "circle") {
      const dx = x - obstacle.x;
      const dz = z - obstacle.z;
      return Math.hypot(dx, dz) - obstacle.radius - radius;
    }
    const closestX = clamp(x, obstacle.minX, obstacle.maxX);
    const closestZ = clamp(z, obstacle.minZ, obstacle.maxZ);
    const dx = x - closestX;
    const dz = z - closestZ;
    if (dx === 0 && dz === 0) {
      const toLeft = x - obstacle.minX;
      const toRight = obstacle.maxX - x;
      const toBack = z - obstacle.minZ;
      const toFront = obstacle.maxZ - z;
      return Math.min(toLeft, toRight, toBack, toFront) - radius;
    }
    return Math.hypot(dx, dz) - radius;
  }

  function nearestBlockedDistance(x, z, radius, obstacles) {
    let nearest = Infinity;
    for (const obstacle of obstacles) {
      const distance = distanceToObstacle(x, z, radius, obstacle);
      if (distance < nearest) nearest = distance;
    }
    return nearest;
  }

  function wallMargin(x, z, radius, bounds) {
    const minX = bounds.minX + bounds.floorInset + radius;
    const maxX = bounds.maxX - bounds.floorInset - radius;
    const minZ = bounds.minZ + bounds.floorInset + radius;
    const maxZ = bounds.maxZ - bounds.floorInset - radius;
    return Math.min(x - minX, maxX - x, z - minZ, maxZ - z);
  }

  function createState(options = {}) {
    const bounds = { ...DEFAULT_BOUNDS, ...(options.bounds || {}) };
    const radius = clamp(finite(options.radius, 0.22), 0.12, 0.5);
    const minX = bounds.minX + bounds.floorInset + radius;
    const maxX = bounds.maxX - bounds.floorInset - radius;
    const minZ = bounds.minZ + bounds.floorInset + radius;
    const maxZ = bounds.maxZ - bounds.floorInset - radius;
    const x = clamp(finite(options.x, (minX + maxX) / 2), minX, maxX);
    const z = clamp(finite(options.z, (minZ + maxZ) / 2 + 0.35), minZ, maxZ);
    return {
      x,
      z,
      heading: finite(options.heading, -0.65),
      speed: 0,
      turn: 0,
      radius,
      bounds,
      minX,
      maxX,
      minZ,
      maxZ,
      cruiseSpeed: clamp(finite(options.cruiseSpeed, 0.52), 0.12, 1.2),
      avoidTimer: 0,
      avoidTurn: 0,
      exploreTimer: 1.4 + Math.random() * 2.2,
      wanderPhase: Math.random() * Math.PI * 2,
      stuckTimer: 0,
      lastX: x,
      lastZ: z,
    };
  }

  function probeClearance(state, heading, obstacles, lookAhead) {
    const distance = lookAhead;
    const px = state.x + Math.cos(heading) * distance;
    const pz = state.z + Math.sin(heading) * distance;
    const wall = wallMargin(px, pz, state.radius, state.bounds);
    const obstacle = nearestBlockedDistance(px, pz, state.radius, obstacles);
    return Math.min(wall, obstacle);
  }

  function step(state, dt, obstacles) {
    if (!state) return state;
    const delta = clamp(finite(dt, 0.016), 0, 0.05);
    const list = Array.isArray(obstacles) ? obstacles : [];

    state.wanderPhase += delta * 0.55;
    state.exploreTimer -= delta;
    if (state.avoidTimer > 0) state.avoidTimer -= delta;

    const lookAhead = state.radius + 0.38;
    const center = probeClearance(state, state.heading, list, lookAhead);
    const left = probeClearance(state, state.heading + 0.55, list, lookAhead * 0.92);
    const right = probeClearance(state, state.heading - 0.55, list, lookAhead * 0.92);
    const wallHere = wallMargin(state.x, state.z, state.radius, state.bounds);
    const obstacleHere = nearestBlockedDistance(state.x, state.z, state.radius, list);
    const clearance = Math.min(wallHere, obstacleHere);

    let desiredTurn = Math.sin(state.wanderPhase) * 0.18;
    let desiredSpeed = state.cruiseSpeed;

    if (state.exploreTimer <= 0) {
      desiredTurn += (Math.random() > 0.5 ? 1 : -1) * (0.55 + Math.random() * 0.7);
      state.exploreTimer = 2.2 + Math.random() * 3.4;
    }

    const blockedCenter = center < 0.02;
    const blockedLeft = left < 0.02;
    const blockedRight = right < 0.02;

    if (blockedCenter || clearance < 0.04) {
      const turnAway = (left > right ? 1 : -1) * (1.35 + Math.random() * 0.85);
      state.avoidTurn = turnAway;
      state.avoidTimer = 0.34 + Math.random() * 0.42;
      desiredSpeed = state.cruiseSpeed * 0.22;
    } else if (blockedLeft || blockedRight) {
      const turnAway = blockedLeft && blockedRight
        ? (Math.random() > 0.5 ? 1 : -1) * 1.1
        : blockedLeft
          ? -0.95
          : 0.95;
      state.avoidTurn = turnAway;
      state.avoidTimer = Math.max(state.avoidTimer, 0.22);
      desiredSpeed = state.cruiseSpeed * 0.55;
    }

    if (state.avoidTimer > 0) {
      desiredTurn += state.avoidTurn * clamp(state.avoidTimer * 2.4, 0.35, 1.6);
      if (clearance < 0.01) desiredSpeed = Math.min(desiredSpeed, 0.08);
    }

    // Soft wall repulsion keeps the bot off the baseboards even in open floor.
    const wallSteer =
      (wallMargin(state.x + 0.22, state.z, state.radius, state.bounds) - wallHere) * 1.4 +
      (wallHere < 0.16 ? (state.x > (state.minX + state.maxX) / 2 ? -0.8 : 0.8) : 0);
    desiredTurn += clamp(wallSteer, -1.2, 1.2);

    state.turn += (desiredTurn - state.turn) * clamp(delta * 7.5, 0, 1);
    state.heading = wrapAngle(state.heading + state.turn * delta * 2.35);

    const speed = state.speed + (desiredSpeed - state.speed) * clamp(delta * 4.2, 0, 1);
    state.speed = Math.max(0, speed);
    const stepDistance = state.speed * delta;
    const nextX = state.x + Math.cos(state.heading) * stepDistance;
    const nextZ = state.z + Math.sin(state.heading) * stepDistance;

    const nextClearance = Math.min(
      wallMargin(nextX, nextZ, state.radius, state.bounds),
      nearestBlockedDistance(nextX, nextZ, state.radius, list),
    );

    if (nextClearance >= -0.005) {
      state.x = clamp(nextX, state.minX, state.maxX);
      state.z = clamp(nextZ, state.minZ, state.maxZ);
      state.stuckTimer = Math.max(0, state.stuckTimer - delta);
    } else {
      // Nudge out of the overlap, spin, and try a new heading next frame.
      const escape = clamp(-nextClearance + 0.01, 0, 0.08);
      const escapeX = state.x - Math.cos(state.heading) * escape * 0.4;
      const escapeZ = state.z - Math.sin(state.heading) * escape * 0.4;
      state.x = clamp(escapeX, state.minX, state.maxX);
      state.z = clamp(escapeZ, state.minZ, state.maxZ);
      state.avoidTurn = (Math.random() > 0.5 ? 1 : -1) * (1.2 + Math.random());
      state.avoidTimer = 0.4 + Math.random() * 0.35;
      state.speed *= 0.35;
      state.stuckTimer += delta;
      if (state.stuckTimer > 1.2) {
        state.heading = wrapAngle(state.heading + Math.PI * (0.45 + Math.random() * 0.7));
        state.stuckTimer = 0;
      }
    }

    const moved = Math.hypot(state.x - state.lastX, state.z - state.lastZ);
    if (moved > 0.002) {
      state.lastX = state.x;
      state.lastZ = state.z;
    }

    return state;
  }

  return {
    DEFAULT_BOUNDS,
    FOOTPRINTS,
    WALKABLE_TYPES,
    buildObstacles,
    footprintOf,
    createState,
    step,
    probeClearance,
    wallMargin,
    nearestBlockedDistance,
    wrapAngle,
  };
});
