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

  function centerHeading(state) {
    const cx = (state.minX + state.maxX) / 2;
    const cz = (state.minZ + state.maxZ) / 2;
    return Math.atan2(cz - state.z, cx - state.x);
  }

  function wallGaps(state) {
    return {
      left: state.x - state.minX,
      right: state.maxX - state.x,
      back: state.z - state.minZ,
      front: state.maxZ - state.z,
    };
  }

  function cornered(state) {
    const gaps = wallGaps(state);
    const nearX = Math.min(gaps.left, gaps.right) < 0.38;
    const nearZ = Math.min(gaps.back, gaps.front) < 0.38;
    return nearX && nearZ;
  }

  function wallRepulsionHeading(state) {
    const gaps = wallGaps(state);
    const margin = 0.55;
    let sx = 0;
    let sz = 0;
    if (gaps.left < margin) sx += (margin - gaps.left) / margin;
    if (gaps.right < margin) sx -= (margin - gaps.right) / margin;
    if (gaps.back < margin) sz += (margin - gaps.back) / margin;
    if (gaps.front < margin) sz -= (margin - gaps.front) / margin;
    if (sx === 0 && sz === 0) return null;
    return Math.atan2(sz, sx);
  }

  function pickFreeHeading(state, obstacles) {
    const lookAhead = state.radius + 0.52;
    const retreat = centerHeading(state);
    const repulse = wallRepulsionHeading(state);
    let best = state.heading;
    let bestScore = -Infinity;
    for (let index = 0; index < 16; index += 1) {
      const heading = wrapAngle(state.heading + (index / 16) * Math.PI * 2 - Math.PI);
      const clearance = probeClearance(state, heading, obstacles, lookAhead);
      const near = Math.abs(wrapAngle(heading - state.heading));
      let score = clearance * 1.8 - near * 0.12;
      // Prefer drifting toward the room center whenever walls are close.
      score += Math.cos(wrapAngle(heading - retreat)) * 0.22;
      if (repulse !== null) score += Math.cos(wrapAngle(heading - repulse)) * 0.28;
      if (cornered(state)) score += Math.cos(wrapAngle(heading - retreat)) * 0.55;
      if (score > bestScore) {
        bestScore = score;
        best = heading;
      }
    }
    return best;
  }

  function step(state, dt, obstacles) {
    if (!state) return state;
    const delta = clamp(finite(dt, 0.016), 0, 0.05);
    const list = Array.isArray(obstacles) ? obstacles : [];

    state.wanderPhase += delta * 0.55;
    state.exploreTimer -= delta;
    if (state.avoidTimer > 0) state.avoidTimer -= delta;

    const lookAhead = state.radius + 0.42;
    const center = probeClearance(state, state.heading, list, lookAhead);
    const left = probeClearance(state, state.heading + 0.42, list, lookAhead * 0.95);
    const right = probeClearance(state, state.heading - 0.42, list, lookAhead * 0.95);
    const wallHere = wallMargin(state.x, state.z, state.radius, state.bounds);
    const obstacleHere = nearestBlockedDistance(state.x, state.z, state.radius, list);
    const clearance = Math.min(wallHere, obstacleHere);
    const pinned = cornered(state);

    let desiredHeading = state.heading;
    let desiredSpeed = state.cruiseSpeed;
    let recovering = false;

    if (state.exploreTimer <= 0 && !pinned) {
      desiredHeading = wrapAngle(state.heading + (Math.random() > 0.5 ? 1 : -1) * (0.35 + Math.random() * 0.55));
      state.exploreTimer = 2.4 + Math.random() * 3.2;
    }

    const blockedCenter = center < 0.04;
    const blockedLeft = left < 0.03;
    const blockedRight = right < 0.03;

    if (pinned || blockedCenter || clearance < 0.05 || state.stuckTimer > 0.45) {
      recovering = true;
      desiredHeading = pickFreeHeading(state, list);
      // Back up out of the pinch, then swing toward free space.
      desiredSpeed = state.cruiseSpeed * (pinned || state.stuckTimer > 0.45 ? 0.28 : 0.4);
      state.avoidTimer = Math.max(state.avoidTimer, 0.28);
      state.avoidTurn = wrapAngle(desiredHeading - state.heading);
    } else if (blockedLeft || blockedRight) {
      recovering = true;
      desiredHeading = pickFreeHeading(state, list);
      desiredSpeed = state.cruiseSpeed * 0.62;
      state.avoidTimer = Math.max(state.avoidTimer, 0.18);
      state.avoidTurn = wrapAngle(desiredHeading - state.heading);
    } else {
      const repulse = wallRepulsionHeading(state);
      if (repulse !== null && wallHere < 0.28) {
        desiredHeading = wrapAngle(state.heading + clamp(wrapAngle(repulse - state.heading), -0.9, 0.9) * 0.55);
      } else {
        desiredHeading = wrapAngle(state.heading + Math.sin(state.wanderPhase) * 0.12);
      }
    }

    // Steer toward the chosen heading with a hard clamp so a corner cannot
    // spin the bot in place forever.
    const headingError = wrapAngle(desiredHeading - state.heading);
    const turnRate = recovering ? 4.8 : 2.2;
    state.turn += (headingError * turnRate - state.turn) * clamp(delta * 8, 0, 1);
    state.turn = clamp(state.turn, -3.6, 3.6);
    state.heading = wrapAngle(state.heading + state.turn * delta);

    // Never crawl: keep a little pace except for a brief reverse-like dwell
    // while the free-heading search settles in a tight corner.
    const minSpeed = recovering ? state.cruiseSpeed * 0.18 : state.cruiseSpeed * 0.42;
    const targetSpeed = Math.max(desiredSpeed, minSpeed);
    if (clearance < 0.015 && recovering) {
      // In an actual overlap: inch backward along the escape heading instead
      // of grinding forward into the pinch.
      const escapeHeading = pickFreeHeading(state, list);
      const escape = clamp(-clearance + 0.02, 0, 0.06);
      state.x = clamp(state.x + Math.cos(escapeHeading) * escape, state.minX, state.maxX);
      state.z = clamp(state.z + Math.sin(escapeHeading) * escape, state.minZ, state.maxZ);
      state.heading = wrapAngle(escapeHeading);
      state.turn *= 0.4;
      state.speed = state.cruiseSpeed * 0.12;
      state.stuckTimer += delta;
      if (state.stuckTimer > 0.9) {
        // Last-resort teleport-free reorientation: face the room center and
        // clear the sticky timer so the next frames drive out cleanly.
        state.heading = centerHeading(state);
        state.turn = 0;
        state.stuckTimer = 0.2;
      }
    } else {
      const speed = state.speed + (targetSpeed - state.speed) * clamp(delta * 5, 0, 1);
      state.speed = Math.max(0, speed);
      const stepDistance = state.speed * delta;
      const nextX = state.x + Math.cos(state.heading) * stepDistance;
      const nextZ = state.z + Math.sin(state.heading) * stepDistance;
      const nextClearance = Math.min(
        wallMargin(nextX, nextZ, state.radius, state.bounds),
        nearestBlockedDistance(nextX, nextZ, state.radius, list),
      );
      if (nextClearance >= -0.002) {
        state.x = clamp(nextX, state.minX, state.maxX);
        state.z = clamp(nextZ, state.minZ, state.maxZ);
      } else {
        state.x = clamp(nextX, state.minX, state.maxX);
        state.z = clamp(nextZ, state.minZ, state.maxZ);
        state.stuckTimer += delta * 1.4;
        state.speed *= 0.55;
      }
    }

    const moved = Math.hypot(state.x - state.lastX, state.z - state.lastZ);
    if (moved > 0.012) {
      state.lastX = state.x;
      state.lastZ = state.z;
      state.stuckTimer = Math.max(0, state.stuckTimer - delta * 1.8);
    } else {
      state.stuckTimer += delta * 0.55;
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
    pickFreeHeading,
    wallMargin,
    nearestBlockedDistance,
    wrapAngle,
  };
});
