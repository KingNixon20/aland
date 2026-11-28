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

function pickLoaderLine({ random = () => 0.42, storage = new Map() } = {}) {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const match = html.match(/<script>([\s\S]*?aland\.loader\.line[\s\S]*?)<\/script>/);
  assert.ok(match, "index.html should pick the loader line inline, before first paint");
  const node = { textContent: "" };
  const context = {
    console,
    Math: { floor: Math.floor, random },
    Number,
    String,
    document: { getElementById: (id) => (id === "app-loader-text" ? node : null) },
    window: null,
  };
  context.window = context;
  context.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)); },
  };
  vm.createContext(context);
  vm.runInContext(match[1], context, { filename: "app-loader-line.js" });
  return { text: node.textContent, script: match[1] };
}

test("index.html paints the loader before the app or the auth gate", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const loaderAt = html.indexOf('id="app-loader"');
  assert.ok(loaderAt >= 0, "index.html should contain the loader overlay");
  assert.ok(loaderAt < html.indexOf('id="auth-gate"'), "loader must paint above the auth gate");
  assert.ok(loaderAt < html.indexOf('id="app"'), "loader must paint above the app shell");
  assert.match(html.slice(loaderAt, loaderAt + 220), /role="status"/);
  assert.match(html, /class="app-loader-bubbles"/);
  assert.equal((html.match(/class="app-loader-bubble /g) || []).length, 4);
  assert.match(html, /<span class="app-loader-text" id="app-loader-text">[^<]+<\/span>/);
  assert.match(html, /<script src="loader\.js\?v=2" defer><\/script>/);
});

test("the loader asset is served and precached", () => {
  const server = fs.readFileSync(path.join(ROOT, "server.py"), "utf8");
  assert.match(server, /"\/loader\.js": "loader\.js"/);
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.match(sw, /\n {2}"\/loader\.js",\n/);
});

test("the loader covers the screen with a witty label", () => {
  const { loader, overlay, body } = buildLoader();
  assert.equal(overlay.hidden, false);
  assert.equal(overlay.classList.contains("is-done"), false);
  assert.equal(body.classList.contains("is-page-loading"), true);
  assert.equal(loader.isHidden(), false);
});

test("the loading screen is plain black with oversized drifting blur bubbles", () => {
  const css = fs.readFileSync(path.join(ROOT, "styles.css"), "utf8");
  const loaderRule = (css.match(/\.app-loader \{[^}]*\}/) || [""])[0];
  assert.match(loaderRule, /background: #000;/);
  assert.doesNotMatch(loaderRule, /radial-gradient/, "the background itself should stay plain black");

  const bubbleRule = (css.match(/\.app-loader-bubble \{[^}]*\}/) || [""])[0];
  assert.match(bubbleRule, /filter: blur\(64px\)/);
  for (const size of ["96vmax", "88vmax", "78vmax", "84vmax"]) {
    assert.match(css, new RegExp(`width: ${size}`), `expected an overly large ${size} bubble`);
  }
  for (const keyframe of ["app-loader-drift-a", "app-loader-drift-b", "app-loader-drift-c", "app-loader-drift-d"]) {
    assert.match(css, new RegExp(keyframe), `expected the ${keyframe} drift animation`);
  }
  // The motion has to be visible during a ~5s screen: fast loops, real travel.
  assert.match(css, /animation: app-loader-drift-a 7s /);
  assert.match(css, /animation: app-loader-drift-b 9s /);
  const driftA = (css.match(/@keyframes app-loader-drift-a \{[^@]*\}/) || [""])[0];
  assert.match(driftA, /translate3d\(-7vmax, -5vmax, 0\)/, "bubble A should start offset");
  assert.match(driftA, /translate3d\(9vmax, 7vmax, 0\)/, "bubble A should travel far enough to see");
  assert.match(driftA, /opacity: \.34/);
  assert.match(driftA, /opacity: \.62/);
  const driftB = (css.match(/@keyframes app-loader-drift-b \{[^@]*\}/) || [""])[0];
  assert.match(driftB, /translate3d\(8vmax, 6vmax, 0\)/);
  assert.match(driftB, /translate3d\(-9vmax, -6vmax, 0\)/);
  assert.match(css, /\.app-loader-text \{[^}]*animation: app-loader-text-breathe 4\.5s/);
});

test("the loader shows a different witty line on every load", () => {
  const storage = new Map();
  const first = pickLoaderLine({ random: () => 0.42, storage });
  const second = pickLoaderLine({ random: () => 0.42, storage });

  assert.ok(first.text && second.text, "the picker should always write a line");
  assert.notEqual(first.text, second.text, "a repeat of the previous load should be skipped");
  assert.doesNotMatch(`${first.text} ${second.text}`, /Priming the mortal engine/);

  const pool = [...first.script.matchAll(/"([^"]+)"/g)]
    .map((match) => match[1])
    .filter((line) => line !== "aland.loader.line" && line !== "app-loader-text");
  assert.ok(new Set(pool).size >= 10, `expected a pool of witty lines, got ${new Set(pool).size}`);
  assert.ok(pool.includes(first.text), `${first.text} should come from the pool`);
  assert.ok(pool.includes(second.text), `${second.text} should come from the pool`);
});

test("the loader holds four seconds after load, then fades out", () => {
  const { loader, overlay, body, fireLoad, hasTimer, runTimers } = buildLoader();
  fireLoad();

  assert.equal(loader.holdMs, 4000);
  assert.equal(loader.isHidden(), false, "must not hide the instant the page loads");
  assert.ok(hasTimer(4000), "should schedule the hide for four seconds after load");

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
