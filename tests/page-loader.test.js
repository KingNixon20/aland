const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");

function makeClassList() {
  const names = new Set();
  return {
    add(...next) { next.forEach((name) => names.add(name)); },
    remove(...next) { next.forEach((name) => names.delete(name)); },
    toggle(name, force) {
      if (force === undefined) {
        if (names.has(name)) names.delete(name);
        else names.add(name);
      } else if (force) names.add(name);
      else names.delete(name);
    },
    contains(name) { return names.has(name); },
  };
}

function makeNode() {
  const attributes = new Map();
  const children = new Map();
  return {
    hidden: false,
    textContent: "",
    style: { transform: "" },
    classList: makeClassList(),
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name); },
    removeAttribute(name) { attributes.delete(name); },
    querySelector(selector) {
      if (!children.has(selector)) children.set(selector, makeNode());
      return children.get(selector);
    },
  };
}

function buildLoader({ readyState = "interactive" } = {}) {
  const overlay = makeNode();
  const body = makeNode();
  const timers = [];
  let nextId = 1;
  let loadHandler = null;
  const document = {
    readyState,
    body,
    getElementById: (id) => (id === "app-loader" ? overlay : null),
  };
  const context = {
    console,
    document,
    setTimeout: (fn, ms = 0) => {
      const id = nextId++;
      timers.push({ id, fn, ms, kind: "timeout", active: true });
      return id;
    },
    setInterval: (fn, ms = 0) => {
      const id = nextId++;
      timers.push({ id, fn, ms, kind: "interval", active: true });
      return id;
    },
    clearTimeout: (id) => { const timer = timers.find((item) => item.id === id); if (timer) timer.active = false; },
    clearInterval: (id) => { const timer = timers.find((item) => item.id === id); if (timer) timer.active = false; },
  };
  context.window = context;
  context.addEventListener = (type, handler) => { if (type === "load") loadHandler = handler; };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "loader.js"), "utf8"), context, { filename: "loader.js" });
  return {
    loader: context.ALandPageLoader,
    overlay,
    body,
    timers,
    fireLoad() {
      assert.ok(loadHandler, "loader.js should listen for the window load event");
      loadHandler();
    },
    hasTimer(ms) { return timers.some((timer) => timer.active && timer.ms === ms); },
    runTimers(ms) {
      for (const timer of timers.filter((item) => item.active && item.ms === ms)) {
        if (timer.kind === "timeout") timer.active = false;
        timer.fn();
      }
    },
  };
}

test("index.html paints the loader before the app or the auth gate", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const loaderAt = html.indexOf('id="app-loader"');
  assert.ok(loaderAt >= 0, "index.html should contain the loader overlay");
  assert.ok(loaderAt < html.indexOf('id="auth-gate"'), "loader must paint above the auth gate");
  assert.ok(loaderAt < html.indexOf('id="app"'), "loader must paint above the app shell");
  assert.match(html.slice(loaderAt, loaderAt + 220), /role="status"/);
  assert.match(html, /data-app-loader-fill/);
  assert.match(html, /data-app-loader-status/);
  assert.match(html, /<script src="loader\.js\?v=1" defer><\/script>/);
});

test("the loader asset is served and precached", () => {
  const server = fs.readFileSync(path.join(ROOT, "server.py"), "utf8");
  assert.match(server, /"\/loader\.js": "loader\.js"/);
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.match(sw, /\n {2}"\/loader\.js",\n/);
});

test("the loader covers the screen and creeps without finishing", () => {
  const { loader, overlay, body, timers } = buildLoader();
  assert.equal(overlay.hidden, false);
  assert.equal(body.classList.contains("is-page-loading"), true);
  assert.equal(loader.progress(), 0);
  assert.equal(overlay.querySelector("[data-app-loader-status]").textContent, "Waking the room…");

  const tick = timers.find((timer) => timer.kind === "interval");
  assert.ok(tick, "progress should tick on an interval");
  assert.equal(tick.ms, 140);
  tick.fn();
  const afterTick = loader.progress();
  assert.ok(afterTick > 0 && afterTick < 0.2, `first tick should creep gently, got ${afterTick}`);
  assert.match(overlay.querySelector("[data-app-loader-fill]").style.transform, /^scaleX\(0\.[0-9]{3}\)$/);
});

test("the bar creeps toward ninety percent while the page loads", () => {
  const { loader, runTimers } = buildLoader();
  runTimers(140);
  const first = loader.progress();
  assert.ok(first > 0, `progress should advance, got ${first}`);
  assert.ok(first < 0.9, `progress should never finish on its own, got ${first}`);
  for (let i = 0; i < 80; i += 1) runTimers(140);
  assert.ok(loader.progress() <= 0.9, "creep should be capped below 100%");
});

test("the loader holds four seconds after load, then fades out", () => {
  const { loader, overlay, body, fireLoad, hasTimer, runTimers } = buildLoader();
  fireLoad();

  assert.equal(loader.holdMs, 4000);
  assert.equal(loader.progress(), 1);
  assert.equal(overlay.querySelector("[data-app-loader-status]").textContent, "Almost home…");
  assert.equal(loader.isHidden(), false, "must not hide the instant the page loads");
  assert.ok(hasTimer(4000), "should schedule the hide for four seconds after load");

  // Creep ticks no longer move the finished bar.
  runTimers(140);
  assert.equal(loader.progress(), 1);

  runTimers(4000);
  assert.equal(loader.isHidden(), true);
  assert.equal(overlay.classList.contains("is-done"), true);
  assert.equal(overlay.getAttribute("aria-hidden"), "true");
  assert.equal(body.classList.contains("is-page-loading"), false);
  assert.equal(overlay.hidden, false, "the overlay stays in place until the fade ends");

  runTimers(520);
  assert.equal(overlay.hidden, true, "the overlay leaves the layout after fading");
});

test("a page that never fires load still releases the loader", () => {
  const { loader, overlay, runTimers } = buildLoader();
  runTimers(15000);
  assert.equal(loader.isHidden(), true);
  runTimers(520);
  assert.equal(overlay.hidden, true);
});

test("the hide is idempotent and clears its timers", () => {
  const { loader, overlay, fireLoad, runTimers, timers } = buildLoader();
  fireLoad();
  loader.hide();
  runTimers(4000);
  runTimers(520);
  assert.equal(overlay.hidden, true);
  const active = timers.filter((timer) => timer.active && timer.kind === "timeout");
  assert.deepEqual(active.map((timer) => timer.ms).sort((a, b) => a - b), []);
});
