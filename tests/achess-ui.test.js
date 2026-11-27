const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function makeElement() {
  const children = new Map();
  const classes = new Set();
  const attributes = new Map();
  return {
    innerHTML: "", textContent: "", value: "", className: "", hidden: false,
    scrollTop: 0, scrollHeight: 0, offsetWidth: 320, offsetHeight: 640,
    offsetLeft: 0, offsetTop: 0, offsetParent: null, dataset: {},
    style: { setProperty() {}, removeProperty() {} },
    classList: {
      add(...names) { names.forEach((name) => classes.add(name)); },
      remove(...names) { names.forEach((name) => classes.delete(name)); },
      toggle(name, force) {
        if (force === undefined) { if (classes.has(name)) classes.delete(name); else classes.add(name); }
        else if (force) classes.add(name); else classes.delete(name);
      },
      contains(name) { return classes.has(name); },
    },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name); },
    removeAttribute(name) { attributes.delete(name); },
    toggleAttribute(name, force) {
      if (force === undefined) { if (attributes.has(name)) attributes.delete(name); else attributes.set(name, ""); }
      else if (force) attributes.set(name, ""); else attributes.delete(name);
    },
    addEventListener() {}, removeEventListener() {}, appendChild() {}, focus() {}, blur() {},
    contains() { return false; }, closest() { return null; }, matches() { return false; },
    remove() {}, replaceChildren() {}, setSelectionRange() {}, selectionStart: 0,
    querySelector(selector) {
      if (!children.has(selector)) children.set(selector, makeElement());
      return children.get(selector);
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

function gamePayload(overrides = {}) {
  return {
    id: "game-1", fen: "start", userColor: "WHITE", turn: "USER", status: "ACTIVE",
    winner: null, check: false, checkSquare: null, lastMove: null,
    squares: {
      e2: { piece: "P", unicode: "♙", type: "pawn", color: "WHITE" },
      e7: { piece: "p", unicode: "♟", type: "pawn", color: "BLACK" },
    },
    legalMoves: [{ uci: "e2e4", san: "e4", from: "e2", to: "e4", promotion: null, capture: false }],
    legalMovesByFrom: { e2: [{ uci: "e2e4", san: "e4", to: "e4", promotion: null, capture: false }] },
    capturedByUser: [], capturedByAgent: [], history: [], visual: [],
    ...overrides,
  };
}

function buildPhone() {
  const root = makeElement();
  const listeners = { root: {}, window: {}, document: {} };
  root.addEventListener = (type, handler) => { listeners.root[type] = handler; };
  root.querySelector = (selector) => {
    if (selector === "#phone-os") return root;
    if (!root._children) root._children = new Map();
    if (!root._children.has(selector)) root._children.set(selector, makeElement());
    return root._children.get(selector);
  };
  const document = {
    activeElement: null,
    querySelector: (selector) => (selector === "#phone-os" ? root : makeElement()),
    querySelectorAll: () => [], createElement: () => makeElement(), contains: () => false,
    addEventListener: (type, handler) => { listeners.document[type] = handler; },
  };
  const state = {
    userId: "test", threadId: "default",
    agent: {
      name: "ALander", status: "AWAKE", level: 0, xp: 0, xpToNextLevel: 100,
      walletBalance: 0, cashBalance: 0, traits: [], talents: [], collections: [],
      currentGoal: null, outreachCount: 0, lastActiveAt: null, lastConsolidationAt: null,
      lastConsolidationSignature: "", lastOutreachPromptAt: null,
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 300 } },
    messages: [], aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [],
    room: { items: [] },
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null, installedApps: ["achess", "reddit"],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
  };
  const requests = [];
  let current = null;
  const fetch = async (url, options = {}) => {
    requests.push({ url, options });
    if (url === "/api/games/chess/current" && (!options.method || options.method === "GET")) {
      return { ok: true, status: 200, json: async () => ({ game: current, stats: { wins: 0, losses: 0, draws: 0 } }) };
    }
    if (url === "/api/games/chess" && options.method === "POST") {
      current = gamePayload();
      return { ok: true, status: 200, json: async () => ({ game: current, stats: { wins: 0, losses: 0, draws: 0 } }) };
    }
    if (/\/api\/games\/chess\/game-1\/move$/.test(url)) {
      const body = JSON.parse(options.body || "{}");
      current = gamePayload({
        turn: "AGENT", lastMove: { from: body.from, to: body.to },
        squares: { e7: { piece: "p", unicode: "♟", type: "pawn", color: "BLACK" } },
        legalMoves: [], legalMovesByFrom: {},
        history: [{ san: "e4", uci: "e2e4", by: "USER" }],
      });
      return { ok: true, status: 200, json: async () => ({ game: current, move: { san: "e4" }, stats: { wins: 0, losses: 0, draws: 0 } }) };
    }
    if (/\/api\/games\/chess\/game-1$/.test(url)) {
      return { ok: true, status: 200, json: async () => ({ game: current, stats: { wins: 0, losses: 0, draws: 0 } }) };
    }
    if (url === "/api/reddit/config") {
      return { ok: true, status: 200, json: async () => ({ config: {
        configured: true, userConnected: true, username: "alander", clientId: "client-1",
        hasSecret: true, hasPassword: true, hasRefreshToken: false, lastError: "", authMode: "password",
      } }) };
    }
    if (url.startsWith("/api/reddit/feed")) {
      return { ok: true, status: 200, json: async () => ({
        posts: [
          { id: "p1", name: "t3_p1", subreddit: "AskReddit", author: "someone", title: "A good question", selftext: "Tell me things.", url: "https://reddit.com/p1", permalink: "", score: 42, comments: 2, created: Math.floor(Date.now() / 1000) - 60, thumbnail: "", isSelf: true, over18: false, flair: "Discussion", domain: "self.AskReddit", stickied: false, edited: false },
          { id: "p2", name: "t3_p2", subreddit: "news", author: "reporter", title: "A headline", selftext: "", url: "https://example.com/story", permalink: "", score: 10, comments: 1, created: Math.floor(Date.now() / 1000) - 3600, thumbnail: "", isSelf: false, over18: false, flair: "", domain: "example.com", stickied: false, edited: false },
        ],
        after: "next", subreddit: "popular", sort: "hot", query: "", authenticated: true,
        config: { configured: true, userConnected: true, username: "alander", lastError: "" },
      }) };
    }
    if (url.startsWith("/api/reddit/post")) {
      return { ok: true, status: 200, json: async () => ({
        post: { id: "p1", name: "t3_p1", subreddit: "AskReddit", author: "someone", title: "A good question", selftext: "Tell me things.", score: 42, comments: 2, created: Math.floor(Date.now() / 1000) - 60, isSelf: true, flair: "", domain: "" },
        comments: [{ id: "c1", name: "t1_c1", author: "commenter", body: "First!", score: 3, created: Math.floor(Date.now() / 1000) - 30, depth: 0 }],
      }) };
    }
    if (url.startsWith("/api/reddit/inbox")) {
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: "m1", name: "t4_m1", author: "bob", subject: "Hello", body: "Hi there", created: Math.floor(Date.now() / 1000) - 60, unread: true }] }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const context = {
    state, document, localStorage: { getItem() { return null; }, setItem() {} },
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    Math, Date, JSON, Intl, Promise, URLSearchParams,

    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
    fetch,
    queueSync: () => {}, showToast() {}, escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    icon: () => "<svg></svg>", refreshIcons() {}, pushTrace() {}, saveState() {},
    formatCash: (value) => String(value), formatAL: (value) => String(value),
    ALandHost: { syncPhoneApps: async () => ({ ok: true }) },
    ALandRoom3D: { unmountItemPreview() {} },
  };
  context.window = context;
  context.addEventListener = (type, handler) => { listeners.window[type] = handler; };
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return { phone: context.ALandPhone, root, state, listeners, requests };
}

function targetFor(selector, dataset) {
  const node = {
    dataset,
    closest(candidate) { return candidate === selector ? node : null; },
    matches(candidate) { return candidate === selector; },
  };
  return node;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function click(target) {
  return { target, preventDefault() {} };
}

test("aChess loads a zero-state lobby with side choice and record pill", async () => {
  const { phone, root } = buildPhone();
  phone.open();
  phone.openApp("achess");
  await tick();
  await tick();
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /aChess/);
  assert.match(markup, /0W - 0L - 0D/);
  assert.match(markup, /Play as White/);
  assert.match(markup, /Play as Black/);
  assert.match(markup, /Random/);
  assert.match(markup, /data-achess-start/);
  assert.match(markup, /Every move is validated/);
  phone.closeApp();
});

test("starting a match renders a tap-to-move board and submits a legal move", async () => {
  const { phone, root, listeners, requests } = buildPhone();
  phone.open();
  phone.openApp("achess");
  await tick();
  listeners.root.click(click(targetFor("[data-achess-start]", {})));
  await tick();
  await tick();
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.equal((markup.match(/data-achess-square=/g) || []).length, 64);
  assert.match(markup, /Your Turn/);
  assert.match(markup, /Move history/);
  assert.match(markup, /Resign/);
  assert.match(markup, /New Game/);
  assert.match(markup, /achess-piece is-white/);
  assert.match(markup, /achess-piece is-black/);

  listeners.root.click(click(targetFor("[data-achess-square]", { achessSquare: "e2" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /is-selected/);
  assert.match(markup, /achess-legal-dot/);

  listeners.root.click(click(targetFor("[data-achess-square]", { achessSquare: "e4" })));
  await tick();
  await tick();
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /ALander is thinking/);
  assert.match(markup, /e4/);
  assert.ok(requests.some((entry) => /\/api\/games\/chess\/game-1\/move$/.test(entry.url)));
  phone.closeApp();
});

test("Reddit app loads a mobile feed with posts and tabs", async () => {
  const { phone, root } = buildPhone();
  phone.open();
  phone.openApp("reddit");
  await tick();
  await tick();
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /reddit-portal-head/);
  assert.match(markup, /Popular right now/);
  assert.match(markup, /A good question/);
  assert.match(markup, /r\/AskReddit/);
  assert.match(markup, /data-reddit-view="inbox"/);
  assert.match(markup, /data-reddit-view="compose"/);
  assert.match(markup, /data-reddit-view="settings"/);
  assert.match(markup, /Search Reddit/);
  phone.closeApp();
});

test("Reddit post detail and inbox render real data", async () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("reddit");
  await tick();
  await tick();
  listeners.root.click(click(targetFor("[data-reddit-post]", { redditPost: "p1", redditPostSub: "AskReddit" })));
  await tick();
  await tick();
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /A good question/);
  assert.match(markup, /First!/);
  assert.match(markup, /Add a comment/);
  assert.match(markup, /t3_p1/);

  listeners.root.click(click(targetFor("[data-reddit-view]", { redditView: "inbox" })));
  await tick();
  await tick();
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Hello/);
  assert.match(markup, /u\/bob/);
  assert.match(markup, /data-reddit-message="m1"/);
  phone.closeApp();
});

test("side selector updates the lobby copy before the first move", async () => {
  const { phone, root, listeners } = buildPhone();
  phone.open();
  phone.openApp("achess");
  await tick();
  listeners.root.click(click(targetFor("[data-achess-side]", { achessSide: "BLACK" })));
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /ALander opens as White/);
  assert.match(markup, /data-achess-side="BLACK"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-achess-side="BLACK"/);
  phone.closeApp();
});

