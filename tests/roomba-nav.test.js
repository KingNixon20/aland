const test = require("node:test");
const assert = require("node:assert/strict");
const RoombaNav = require("../roomba-nav.js");

function stepFor(state, seconds, obstacles) {
  let steps = Math.round(seconds / 0.016);
  for (let index = 0; index < steps; index += 1) RoombaNav.step(state, 0.016, obstacles);
  return state;
}

test("buildObstacles keeps walkable furniture and drops rugs", () => {
  const obstacles = RoombaNav.buildObstacles([
    { type: "CHAIR", position: [-1, 0, 0.2], scale: [1, 1, 1] },
    { type: "RUG", position: [0, 0, 0], scale: [1, 1, 1] },
    { type: "LAMP", position: [0.4, 0, -0.5], scale: [1, 1, 1] },
    { type: "ARTWORK", position: [-1, 1.7, -2.2], scale: [1, 1, 1] },
    { type: "CABINET", position: [2, 0, 1], scale: [1, 1, 1] },
  ]);
  assert.equal(obstacles.length, 3);
  assert.ok(obstacles.some((entry) => entry.kind === "circle"));
  assert.ok(obstacles.some((entry) => entry.kind === "box"));
});

test("the roomba stays inside the walkable floor bounds", () => {
  const state = RoombaNav.createState({ x: 0, z: 0, heading: 0.4, radius: 0.22 });
  stepFor(state, 20, []);
  assert.ok(state.x >= state.minX - 0.001 && state.x <= state.maxX + 0.001);
  assert.ok(state.z >= state.minZ - 0.001 && state.z <= state.maxZ + 0.001);
});

test("the roomba never drives through a chair placed in its path", () => {
  const state = RoombaNav.createState({ x: -2.2, z: 0.2, heading: 0, radius: 0.22, cruiseSpeed: 0.7 });
  const obstacles = RoombaNav.buildObstacles([
    { type: "CHAIR", position: [-1.25, 0, 0.2], scale: [1, 1, 1] },
    { type: "LAMP", position: [0.42, 0, -0.55], scale: [1, 1, 1] },
    { type: "TABLE", position: [1.2, 0, 1.1], scale: [1, 1, 1] },
    { type: "CABINET", position: [2.05, 0, -0.2], scale: [1, 1, 1] },
  ]);
  stepFor(state, 25, obstacles);
  for (const obstacle of obstacles) {
    const clearance = RoombaNav.nearestBlockedDistance(state.x, state.z, state.radius, [obstacle]);
    assert.ok(clearance > -0.02, `clearance ${clearance.toFixed(3)} too tight on ${obstacle.kind}`);
  }
});

test("footprints scale with the placed item", () => {
  const small = RoombaNav.footprintOf({ type: "TABLE", position: [0, 0, 0], scale: [0.5, 0.5, 0.5] });
  const large = RoombaNav.footprintOf({ type: "TABLE", position: [0, 0, 0], scale: [1.4, 1, 1.4] });
  assert.ok(small.radius < large.radius);
});

test("the roomba escapes room corners instead of grinding in place", () => {
  const corners = [
    [-3.0, -1.9, 0],
    [3.0, -1.9, Math.PI],
    [-3.0, 1.9, -1],
    [3.0, 1.9, Math.PI / 2],
  ];
  const obstacles = RoombaNav.buildObstacles([
    { type: "CHAIR", position: [-1.25, 0, 0.2], scale: [1, 1, 1] },
    { type: "LAMP", position: [0.42, 0, -0.55], scale: [1, 1, 1] },
    { type: "TABLE", position: [1.2, 0, 1.1], scale: [1, 1, 1] },
    { type: "CABINET", position: [2.05, 0, -0.2], scale: [1, 1, 1] },
    { type: "BOOKS", position: [-2.35, 0, -1.95], scale: [1, 1, 1] },
    { type: "VASE", position: [2.85, 0, 1.55], scale: [1, 1, 1] },
  ]);
  for (const [x, z, heading] of corners) {
    const state = RoombaNav.createState({ x, z, heading, radius: 0.22, cruiseSpeed: 0.55 });
    let lowSpeed = 0;
    let still = 0;
    const seen = new Set();
    for (let index = 0; index < 1800; index += 1) {
      const beforeX = state.x;
      const beforeZ = state.z;
      RoombaNav.step(state, 0.016, obstacles);
      if (state.speed < 0.1) lowSpeed += 1;
      if (Math.hypot(state.x - beforeX, state.z - beforeZ) < 0.002) still += 1;
      seen.add(`${state.x.toFixed(1)}|${state.z.toFixed(1)}`);
    }
    // After ~29s of roaming the bot should have left the corner and kept moving.
    assert.ok(lowSpeed / 1800 < 0.2, `corner ${x},${z} spent ${(lowSpeed / 18).toFixed(1)}% at low speed`);
    assert.ok(still / 1800 < 0.25, `corner ${x},${z} was stationary too often`);
    assert.ok(seen.size > 40, `corner ${x},${z} did not travel (cells=${seen.size})`);
    const wall = RoombaNav.wallMargin(state.x, state.z, state.radius, state.bounds);
    assert.ok(wall > -0.02, `corner ${x},${z} ended inside a wall (${wall})`);
  }
});

test("free-heading search prefers open floor over staring into a corner", () => {
  const state = RoombaNav.createState({ x: -3.0, z: -1.9, heading: Math.PI * 0.75, radius: 0.22 });
  const heading = RoombaNav.pickFreeHeading(state, []);
  // Facing the room interior (toward +x/+z from the back-left corner).
  assert.ok(Math.cos(heading) > 0, `expected a +x escape heading, got ${heading}`);
  assert.ok(Math.sin(heading) > -0.2, `expected a heading that is not into the back wall, got ${heading}`);
});
