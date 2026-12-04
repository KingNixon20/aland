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
