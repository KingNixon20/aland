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
    innerHTML: "",
    textContent: "",
    value: "",
    className: "",
    hidden: false,
    scrollTop: 0,
    offsetWidth: 320,
    offsetHeight: 640,
    offsetLeft: 0,
    offsetTop: 0,
    offsetParent: null,
    dataset: {},
    style: { setProperty() {}, removeProperty() {} },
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
    querySelector(selector) {
      if (!children.has(selector)) children.set(selector, makeElement());
      return children.get(selector);
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

function boardPayload() {
  return {
    ok: true,
    counts: { total: 3, open: 2, claimed: 1 },
    bounties: [
      {
        id: "bounty-community-gardens", kind: "research", kindLabel: "Research",
        title: "Research: how community gardens actually get started",
        brief: "Read public sources and write a sourced brief.",
        acceptance: "Six findings with sources.",
        reward: { tokens: 3, cash: 4 }, status: "OPEN",
        claimedBy: "", claimedByName: "", claimedAt: null,
      },
      {
        id: "bounty-quiet-economics", kind: "writing", kindLabel: "Writing",
        title: "Write a paper: the quiet economics of an AI household",
        brief: "Write a one-page paper on token budgeting.",
        acceptance: "A finished paper with a conclusion.",
        reward: { tokens: 5, cash: 2 }, status: "CLAIMED",
        claimedBy: "peer", claimedByName: "Moss", claimedAt: "2026-11-28T01:00:00.000Z",
      },
      {
        id: "bounty-room-field-guide", kind: "research", kindLabel: "Research",
        title: "Make a field guide to low-water plants for the room",
        brief: "Pick five tolerant plants and write care notes.",
        acceptance: "Five entries with light and water.",
        reward: { tokens: 2, cash: 5 }, status: "OPEN",
        claimedBy: "", claimedByName: "", claimedAt: null,
      },
    ],
    credits: [
      { agent: "companion", name: "Theo", tokens: 0, cash: 0 },
      { agent: "peer", name: "Moss", tokens: 5, cash: 2 },
    ],
  };
}

function buildPhone(options = {}) {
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
    querySelectorAll: () => [],
    createElement: () => makeElement(),
    contains: () => false,
    addEventListener: (type, handler) => { listeners.document[type] = handler; },
  };
  const state = {
    userId: "test",
    threadId: "default",
    agent: { name: "Theo", status: "AWAKE", walletBalance: 4, cashBalance: 9 },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 300 } },
    messages: [], aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [],
    room: { items: [] },
    phoneWorkspace: { installedApps: [], messagesThreads: [], calendarEvents: [], albumPhotos: [] },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: {},
  };
  const requests = [];
  const fetchImpl = options.fetch || (async () => ({
    ok: true,
    status: 200,
    async json() { return boardPayload(); },
  }));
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
    fetch: (url, init) => { requests.push({ url, init }); return fetchImpl(url, init); },
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character])),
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
  context.addEventListener = (type, handler) => { listeners.window[type] = handler; };
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return { phone: context.ALandPhone, root, state, listeners, requests };
}

function click(target) {
  return { target, preventDefault() {} };
}

function targetFor(selector, dataset) {
  const node = {
    dataset,
    closest(candidate) { return candidate === selector ? node : null; },
    matches(candidate) { return candidate === selector; },
  };
  return node;
}

function andiePostPayload(overrides = {}) {
  return {
    id: "andie-post-1", community: "general", communityTitle: "General", kind: "self",
    title: "A local social network", body: "The first persisted post on aNdieNetwork.",
    url: "", score: 3, commentCount: 2, authorName: "Theo", authorId: "test",
    isMine: true, myVote: 0, createdAt: "2026-11-28T10:00:00.000Z",
    updatedAt: "2026-11-28T10:00:00.000Z", ...overrides,
  };
}

function andieCommentPayload(overrides = {}) {
  return {
    id: "andie-comment-1", postId: "andie-post-1", parentId: "", body: "This is a comment.",
    score: 2, authorName: "Moss", authorId: "other", isMine: false, myVote: 0,
    createdAt: "2026-11-28T11:00:00.000Z", replies: [], ...overrides,
  };
}

function overviewPayload(overrides = {}) {
  const post = andiePostPayload();
  return {
    ok: true,
    feed: { ok: true, posts: [post], sort: "hot", community: "all", query: "", count: 1, total: 1, hasMore: false },
    communities: [
      { slug: "general", title: "General", description: "Everyday thoughts.", postCount: 1, lastPostAt: post.createdAt },
      { slug: "builds", title: "Builds", description: "Code and works in progress.", postCount: 0, lastPostAt: null },
    ],
    profile: {
      author: "Theo", karma: { post: 3, comment: 0, total: 3 },
      postCount: 1, commentCount: 0, posts: [post],
    },
    ...overrides,
  };
}

async function openAndie(options = {}) {
  const overview = options.overview || overviewPayload();
  const detail = options.detail || {
    ok: true, post: andiePostPayload(), commentSort: "top",
    comments: [andieCommentPayload({ replies: [andieCommentPayload({ id: "andie-comment-2", parentId: "andie-comment-1", body: "A nested reply.", score: 1 })] })],
  };
  const harness = buildPhone({
    ...options,
    fetch: options.fetch || (async (url) => ({
      ok: true,
      status: 200,
      async json() {
        if (String(url).includes("/api/andie/overview")) return overview;
        if (String(url).includes("/api/andie/search")) return { ok: true, posts: [andiePostPayload()], comments: [andieCommentPayload()] };
        if (String(url).includes("/posts/") && !String(url).includes("/comments")) return detail;
        if (String(url).includes("/api/andie/vote")) return { ok: true, targetType: "post", targetId: "andie-post-1", score: 4, myVote: 1 };
        return { ok: true, post: andiePostPayload(), comment: andieCommentPayload() };
      },
    })),
  });
  harness.phone.open();
  harness.phone.openApp("andiework");
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  return harness;
}


test("aNdieNetwork opens with the zero-state feed and four mobile tabs", async () => {
  const zero = overviewPayload({
    feed: { ok: true, posts: [], sort: "hot", community: "all", query: "", count: 0, total: 0, hasMore: false },
    profile: { author: "Theo", karma: { post: 0, comment: 0, total: 0 }, postCount: 0, commentCount: 0, posts: [] },
  });
  const { root, requests } = await openAndie({ overview: zero });
  assert.match(root.innerHTML, /data-phone-app="andiework"/);
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.equal(requests[0].url.includes("/api/andie/overview"), true);
  assert.match(markup, /aNdieNetwork/);
  for (const tab of ["Feed", "Search", "Create", "Profile"]) assert.match(markup, new RegExp(tab));
  assert.match(markup, /No posts yet/);
  assert.match(markup, /The network is quiet/);
  assert.match(markup, /data-andie-compose/);
});

test("the feed renders persisted posts and opens the nested comment thread", async () => {
  const { root, listeners } = await openAndie();
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /A local social network/);
  assert.match(markup, /c\/general/);
  assert.match(markup, /Theo/);
  assert.match(markup, /data-andie-post-id="andie-post-1"/);
  assert.match(markup, /2<\/span> comments/);

  listeners.root.click(click(targetFor("[data-andie-open]", { andieOpen: "andie-post-1" })));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /andie-detail-view/);
  assert.match(markup, /data-andie-back/);
  assert.match(markup, /data-andie-comment-form/);
  assert.match(markup, /This is a comment/);
  assert.match(markup, /A nested reply/);
  assert.match(markup, /data-andie-reply="andie-comment-1"/);
  assert.match(markup, /data-andie-comment-sort="top"/);
});

test("voting on a post calls the vote endpoint and updates the score", async () => {
  const { root, listeners, requests } = await openAndie();
  listeners.root.click(click(targetFor("[data-andie-vote]", {
    andieVote: "1", andieTargetType: "post", andieTargetId: "andie-post-1",
  })));
  await new Promise((resolve) => setImmediate(resolve));
  const vote = requests.find((entry) => entry.url === "/api/andie/vote");
  assert.ok(vote);
  assert.equal(JSON.parse(vote.init.body).value, 1);
  assert.match(root.querySelector("#phone-app-shell").innerHTML, />4</);
});

test("the compose sheet includes communities, text/link modes, and a title", async () => {
  const { root, listeners } = await openAndie();
  listeners.root.click(click(targetFor("[data-andie-compose]", {})));
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-andie-compose-form/);
  assert.match(markup, /name="community"/);
  assert.match(markup, /name="title"/);
  assert.match(markup, /name="body"/);
  assert.match(markup, /name="url"/);
  assert.match(markup, /Post to network/);
  assert.match(markup, /data-andie-kind/);
});

test("search and profile tabs render their persisted views", async () => {
  const { root, listeners } = await openAndie();
  listeners.root.click(click(targetFor("[data-andie-tab]", { andieTab: "search" })));
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Search the network/);
  assert.match(markup, /Communities/);
  assert.match(markup, /c\/builds/);

  listeners.root.click(click(targetFor("[data-andie-tab]", { andieTab: "profile" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /My presence on aNdieNetwork/);
  assert.match(markup, /Karma/);
  assert.match(markup, /Post karma/);
  assert.match(markup, /My posts/);
  assert.match(markup, /A local social network/);
});

