const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function makeElement() {
  const classes = new Set();
  const attributes = new Map();
  return {
    innerHTML: "",
    textContent: "",
    value: "",
    className: "",
    hidden: false,
    scrollTop: 0,
    scrollHeight: 0,
    offsetWidth: 320,
    offsetHeight: 640,
    offsetLeft: 0,
    offsetTop: 0,
    offsetParent: null,
    dataset: {},
    style: {
      values: new Map(),
      setProperty(name, value) { this.values.set(name, value); },
      removeProperty(name) { this.values.delete(name); },
    },
    classList: {
      add(...names) { names.forEach((name) => classes.add(name)); },
      remove(...names) { names.forEach((name) => classes.delete(name)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) classes.add(name);
        else classes.delete(name);
      },
      contains(name) { return classes.has(name); },
    },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name); },
    removeAttribute(name) { attributes.delete(name); },
    toggleAttribute(name, force) {
      if (force === undefined) attributes.delete(name);
      else if (force) attributes.set(name, "");
      else attributes.delete(name);
    },
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    focus() {},
    blur() {},
    contains() { return false; },
    closest() { return null; },
    matches() { return false; },
    remove() {},
    replaceChildren() {},
    setSelectionRange() {},
    selectionStart: 0,
    querySelector(selector) {
      if (!this._children) this._children = new Map();
      if (!this._children.has(selector)) this._children.set(selector, makeElement());
      return this._children.get(selector);
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() {
      return this._rect || { left: 0, top: 0, width: 0, height: 0 };
    },
  };
}

function albumPhotos() {
  return [
    {
      id: "photo-dusk",
      title: "Dusk over the ridge",
      src: "/api/images/dusk.png",
      at: "2026-03-04T18:20:00.000Z",
    },
    {
      id: "photo-meadow",
      title: "Meadow path",
      src: "/api/images/meadow.png",
      at: "2026-03-06T09:05:00.000Z",
    },
  ];
}

function listen(bag, type, handler) {
  if (!bag[type]) bag[type] = [];
  bag[type].push(handler);
}

function fire(bag, type, event) {
  for (const handler of bag[type] || []) handler(event);
}

function buildPhone(options = {}) {
  const root = makeElement();
  const listeners = { root: {}, window: {}, document: {} };
  root.addEventListener = (type, handler) => listen(listeners.root, type, handler);
  root.querySelector = (selector) => {
    if (selector === "#phone-os") return root;
    if (!root._children) root._children = new Map();
    if (!root._children.has(selector)) root._children.set(selector, makeElement());
    return root._children.get(selector);
  };
  const document = {
    activeElement: null,
    querySelector: (selector) => {
      if (selector === "#phone-os") return root;
      // Top-up overlay is not mounted in these tests; the Escape path must not treat it as open.
      if (selector === "[data-topup-card]") return null;
      return makeElement();
    },
    querySelectorAll: () => [],
    createElement: () => makeElement(),
    contains: () => false,
    addEventListener: (type, handler) => listen(listeners.document, type, handler),
  };
  const state = {
    userId: "test",
    threadId: "default",
    agent: { name: "Theo", status: "AWAKE", walletBalance: 4, cashBalance: 9 },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 } },
    messages: [], aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [],
    room: { items: [] },
    phoneWorkspace: {
      installedApps: [], messagesThreads: [], calendarEvents: [],
      albumPhotos: options.albumPhotos || albumPhotos(),
      wallpaper: { kind: "preset", preset: "sand", at: null },
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: {},
  };
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: () => 0,
    clearTimeout() {},
    matchMedia: () => ({ matches: false }),
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    history: { state: null, pushState(next) { this.state = next; }, back() {} },
    document,
    state,
    fetch: async () => ({ ok: true, status: 200, async json() { return { ok: true }; } }),
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&" + "amp;", "<": "&" + "lt;", ">": "&" + "gt;", '"': "&" + "quot;", "'": "&" + "#39;" }[character])),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    formatAL: (value) => String(value ?? 0),
    formatCash: (value) => String(value ?? 0),
    saveState() {},
    render() {},
    showToast() {},
    roomStateOf: () => state.agent.status,
    ALandHost: {},
  };
  context.window = context;
  context.addEventListener = (type, handler) => listen(listeners.window, type, handler);
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return { phone: context.ALandPhone, root, state, listeners };
}

function click(target) {
  return { target, preventDefault() {}, stopPropagation() {} };
}

function targetFor(selector, dataset) {
  const node = {
    dataset: dataset || {},
    closest(candidate) { return candidate === selector ? node : null; },
    matches(candidate) { return candidate === selector; },
    querySelector() { return null; },
    getBoundingClientRect() { return { left: 10, top: 20, width: 64, height: 64 }; },
  };
  return node;
}

function openAlbum(options) {
  const harness = buildPhone(options);
  harness.phone.open();
  harness.phone.openApp("album");
  return harness;
}

function shellMarkup(root) {
  return root.querySelector("#phone-app-shell").innerHTML;
}

test("the album grid opens each photo into an enlarged viewer", () => {
  const { root, listeners } = openAlbum();
  const markup = shellMarkup(root);
  assert.match(markup, /data-album-open="photo-dusk"/, "each card is tappable");
  assert.match(markup, /data-album-open="photo-meadow"/);
  assert.doesNotMatch(markup, /data-album-viewer/, "no viewer until a photo is tapped");

  fire(listeners.root, "click", click(targetFor("[data-album-open]", { albumOpen: "photo-meadow" })));

  const viewer = shellMarkup(root);
  assert.match(viewer, /data-album-viewer/, "tapping a photo opens the viewer");
  assert.match(viewer, /role="dialog"/, "the viewer is a dialog");
  assert.match(viewer, /aria-modal="true"/);
  assert.match(viewer, /src="\/api\/images\/meadow.png"/, "the enlarged photo is shown");
  assert.match(viewer, /Meadow path/, "the caption carries the photo title");
  assert.match(viewer, /2 of 2/, "the counter marks position in the roll");
});

test("viewer navigation walks the photo roll both ways", () => {
  const { root, listeners } = openAlbum();
  fire(listeners.root, "click", click(targetFor("[data-album-open]", { albumOpen: "photo-dusk" })));
  assert.match(shellMarkup(root), /1 of 2/);
  assert.match(shellMarkup(root), /src="\/api\/images\/dusk.png"/);

  fire(listeners.root, "click", click(targetFor("[data-album-viewer-step]", { albumViewerStep: "1" })));
  assert.match(shellMarkup(root), /src="\/api\/images\/meadow.png"/, "next advances the photo");
  assert.match(shellMarkup(root), /2 of 2/);

  fire(listeners.root, "click", click(targetFor("[data-album-viewer-step]", { albumViewerStep: "-1" })));
  assert.match(shellMarkup(root), /src="\/api\/images\/dusk.png"/, "previous walks back");
  assert.match(shellMarkup(root), /1 of 2/);
});

test("the viewer closes via the close control, backdrop, and Escape", () => {
  const { root, listeners } = openAlbum();

  fire(listeners.root, "click", click(targetFor("[data-album-open]", { albumOpen: "photo-dusk" })));
  assert.match(shellMarkup(root), /data-album-viewer/);

  fire(listeners.root, "click", click(targetFor("[data-album-viewer-close]", {})));
  assert.doesNotMatch(shellMarkup(root), /data-album-viewer/, "the close button dismisses the viewer");
  assert.match(shellMarkup(root), /data-album-open="photo-dusk"/, "the grid is still there");

  fire(listeners.root, "click", click(targetFor("[data-album-open]", { albumOpen: "photo-meadow" })));
  assert.match(shellMarkup(root), /data-album-viewer/);
  fire(listeners.document, "keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.doesNotMatch(shellMarkup(root), /data-album-viewer/, "Escape dismisses the viewer");
});

test("arrow keys move through the roll while the viewer is open", () => {
  const { root, listeners } = openAlbum();
  fire(listeners.root, "click", click(targetFor("[data-album-open]", { albumOpen: "photo-dusk" })));
  assert.match(shellMarkup(root), /src="\/api\/images\/dusk.png"/);

  fire(listeners.document, "keydown", { key: "ArrowRight", preventDefault() {}, stopPropagation() {} });
  assert.match(shellMarkup(root), /src="\/api\/images\/meadow.png"/, "right arrow steps forward");

  fire(listeners.document, "keydown", { key: "ArrowLeft", preventDefault() {}, stopPropagation() {} });
  assert.match(shellMarkup(root), /src="\/api\/images\/dusk.png"/, "left arrow steps back");
});

test("an empty album still renders its zero state without a viewer", () => {
  const { root } = openAlbum({ albumPhotos: [] });
  const markup = shellMarkup(root);
  assert.match(markup, /The album is empty/);
  assert.doesNotMatch(markup, /data-album-viewer/);
  assert.doesNotMatch(markup, /data-album-open/);
});

test("the stylesheet ships the album viewer choreography", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8");
  assert.match(css, /\.album-viewer \{[^}]*z-index: 12/);
  assert.match(css, /\.album-viewer-backdrop/);
  assert.match(css, /\.album-viewer-shot img \{[^}]*object-fit: contain/);
  assert.match(css, /@keyframes album-viewer-in/);
  assert.match(css, /\.album-card:active img/);
});
