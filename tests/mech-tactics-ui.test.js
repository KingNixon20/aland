const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const RoomSchema = require("../room-schema.js");
const AKea = require("../akea.js");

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
    scrollHeight: 0,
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
      if (force === undefined) {
        if (attributes.has(name)) attributes.delete(name);
        else attributes.set(name, "");
      } else if (force) attributes.set(name, "");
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
      if (!children.has(selector)) children.set(selector, makeElement());
      return children.get(selector);
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 640 }; },
  };
}

const FRESH_STATE = () => ({
  ok: true,
  matchId: "m1",
  roundNumber: 1,
  phase: "planning",
  winner: null,
  waitingForTheo: false,
  grid: {
    width: 9, height: 11, walls: [[0, 0]], crates: [[4, 5]], hazards: [[2, 2]],
    mirrors: [{ x: 6, y: 5, slash: "/" }], pickups: [{ x: 7, y: 7, kind: "repair" }],
  },
  humanMech: { x: 4, y: 9, dir: "N", hp: 3, shieldActive: false, lockedQueue: null, banter: "" },
  theoMech: { x: 4, y: 1, dir: "S", hp: 3, shieldActive: false, lockedQueue: null, locked: false, trashTalk: "" },
  lastRoundReplay: null,
  history: [],
  stats: { humanWins: 0, theoWins: 0, draws: 0 },
  commands: ["MOVE_FORWARD", "TURN_LEFT", "TURN_RIGHT", "STRAFE_LEFT", "STRAFE_RIGHT", "FIRE_SHELL", "RAISE_SHIELD", "DASH"],
  stepsPerRound: 3,
  maxHp: 3,
});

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
    agent: {
      name: "Theo", status: "ASLEEP", level: 0, xp: 0, xpToNextLevel: 100,
      walletBalance: 0, cashBalance: 0, traits: [], talents: [], collections: [],
      currentGoal: null, outreachCount: 0, lastActiveAt: null, lastConsolidationAt: null,
      lastConsolidationSignature: "", lastOutreachPromptAt: null,
      systemPromptSentAt: null, systemPromptSignature: "",
    },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 } },
    messages: [], aLog: [], traceLog: [], memories: [], inbox: [], visitMessages: [],
    room: { items: [] },
    phoneWorkspace: {
      notes: [], drafts: [], contacts: [], messagesThreads: [], calendarEvents: [],
      liveState: "", liveStateUpdatedAt: null,
      installedApps: options.installedApps ? [...options.installedApps] : [],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [], astoreProducts: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: {},
  };
  const toasts = [];
  const requests = [];
  let mechState = options.mechState ? JSON.parse(JSON.stringify(options.mechState)) : FRESH_STATE();
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    matchMedia: () => ({ matches: false }),
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    history: { state: null, pushState(next) { this.state = next; }, back() {} },
    document,
    state,
    escapeHTML: (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character])),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    formatAL: (value) => String(value ?? 0),
    formatCash: (value) => String(value ?? 0),
    saveState() {},
    render() {},
    showToast: (message) => toasts.push(message),
    roomStateOf: () => state.agent.status,
    ALandRoomSchema: RoomSchema,
    ALandAKea: AKea,
    ALandHost: {
      buyAkeaItem() { return { ok: false, error: "not needed" }; },
      setPhoneWallpaper({ preset }) {
        state.phoneWorkspace.wallpaper = { kind: "preset", preset, at: new Date().toISOString() };
        return { ok: true, preset };
      },
    },
  };
  context.window = context;
  context.addEventListener = (type, handler) => { listeners.window[type] = handler; };
  context.dispatchEvent = () => {};
  context.setInterval = () => 0;
  context.clearInterval = () => {};
  context.cancelAnimationFrame = () => {};
  context.performance = { now: () => Date.now() };
  context.fetch = async (url, init = {}) => {
    const raw = String(url || "");
    const method = String(init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ path: raw, method, body });
    if (raw.includes("/api/apps/mech-tactics/state") && method === "GET") {
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(mechState)) };
    }
    if (raw.includes("/api/apps/mech-tactics/action") && method === "POST") {
      if (body && body.action === "submit_queue" && body.actor === "human") {
        mechState.humanMech.lockedQueue = body.queue;
        mechState.waitingForTheo = true;
        if (options.onHumanLock) mechState = options.onHumanLock(mechState) || mechState;
      }
      if (body && body.action === "submit_queue" && body.actor === "theo") {
        mechState.theoMech.lockedQueue = body.queue;
        mechState.theoMech.locked = true;
        if (body.banter) mechState.theoMech.trashTalk = body.banter;
        if (options.onTheoLock) mechState = options.onTheoLock(mechState) || mechState;
      }
      if (body && body.action === "new_match") {
        mechState = FRESH_STATE();
        mechState.stepsPerRound = [2, 3, 4, 5, 6].includes(Number(body.steps)) ? Number(body.steps) : 3;
      }
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(mechState)) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return {
    phone: context.ALandPhone, root, state, listeners, toasts, requests,
    getMechState: () => mechState,
  };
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("Mech Tactics is listed uninstalled in aStore and installs onto the home grid", () => {
  const { phone, root, listeners, state } = buildPhone();
  phone.open();
  phone.openApp("astore");
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-astore-install="mech-tactics"/);
  assert.match(markup, /Mech Tactics/);

  listeners.root.click(click(targetFor("[data-astore-install]", { astoreInstall: "mech-tactics" })));
  assert.deepEqual([...state.phoneWorkspace.installedApps], ["mech-tactics"]);
  assert.match(root.querySelector(".phone-app-grid").innerHTML, /data-phone-app="mech-tactics"/);
  assert.match(root.querySelector(".phone-app-grid").innerHTML, /Mech Tactics/);
});

test("a custom home layout still shows apps installed after the layout was saved", () => {
  const { phone, root, listeners, state } = buildPhone();
  // The human dragged icons around before installing anything new — from then
  // on the layout is custom and must not swallow later installs.
  state.phoneWorkspace.homeLayout = {
    custom: true,
    pages: [["abounty", "astore"], ["album"], [], []],
  };
  phone.open();
  phone.openApp("astore");
  listeners.root.click(click(targetFor("[data-astore-install]", { astoreInstall: "mech-tactics" })));
  const grid = root.querySelector(".phone-app-grid").innerHTML;
  assert.match(grid, /data-phone-app="mech-tactics"/);
  // The custom order of the existing icons is preserved.
  assert.ok(grid.indexOf("abounty") < grid.indexOf("astore"), "custom order kept");
});

test("the menu screen shows the title, animated backdrop, music toggle, and actions-per-turn picker", async () => {
  const { phone, root } = buildPhone({ installedApps: ["mech-tactics"] });
  phone.open();
  phone.openApp("mech-tactics");
  await settle();
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-mech-menu-canvas/);
  assert.match(markup, /Mech Tactics/);
  assert.match(markup, /Ricochet/);
  assert.match(markup, /data-mech-sound/);
  assert.match(markup, /Actions per turn/);
  assert.match(markup, /data-mech-steps="2"/);
  assert.match(markup, /data-mech-steps="3"/);
  assert.match(markup, /data-mech-steps="4"/);
  assert.match(markup, /data-mech-steps="5"/);
  assert.match(markup, /data-mech-steps="6"/);
  assert.match(markup, /data-mech-start/);
  assert.match(markup, /Start Duel/);
});

test("choosing actions per turn updates the menu and the arena opens with matching slots", async () => {
  const { phone, root, listeners, requests } = buildPhone({ installedApps: ["mech-tactics"] });
  phone.open();
  phone.openApp("mech-tactics");
  await settle();

  listeners.root.click(click(targetFor("[data-mech-steps]", { mechSteps: "6" })));
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /queue <strong>6<\/strong> commands/);

  listeners.root.click(click(targetFor("[data-mech-start]", {})));
  await settle();
  const submission = requests.find((entry) => entry.body?.action === "new_match");
  assert.ok(submission, "start duel posts new_match");
  assert.equal(submission.body.steps, 6);
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /mech-hud/);
  assert.match(markup, /Your Turn: Pick 6 Moves/);
  for (let index = 0; index < 6; index += 1) {
    assert.match(markup, new RegExp(`data-mech-slot="${index}"`));
  }
  assert.match(markup, /6 acts/);
});

test("queuing commands fills the slots and locks in to wake Theo", async () => {
  const { phone, root, listeners, requests } = buildPhone({ installedApps: ["mech-tactics"] });
  phone.open();
  phone.openApp("mech-tactics");
  await settle();
  listeners.root.click(click(targetFor("[data-mech-start]", {})));
  await settle();

  listeners.root.click(click(targetFor("[data-mech-cmd]", { mechCmd: "TURN_LEFT" })));
  listeners.root.click(click(targetFor("[data-mech-cmd]", { mechCmd: "MOVE_FORWARD" })));
  listeners.root.click(click(targetFor("[data-mech-cmd]", { mechCmd: "FIRE_SHELL" })));
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Turn L/);
  assert.match(markup, /Forward/);
  assert.match(markup, /Fire/);
  assert.match(markup, /Ready — Lock In!/);

  listeners.root.click(click(targetFor("[data-mech-lock]", {})));
  await settle();
  const submission = requests.find((entry) => entry.path.includes("/api/apps/mech-tactics/action") && entry.body?.action === "submit_queue");
  assert.ok(submission, "lock-in posts the queue");
  assert.deepEqual(submission.body.queue, ["TURN_LEFT", "MOVE_FORWARD", "FIRE_SHELL"]);
  assert.equal(submission.body.actor, "human");
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Theo Thinking/);
});

test("clear empties the queued slots", async () => {
  const { phone, root, listeners } = buildPhone({ installedApps: ["mech-tactics"] });
  phone.open();
  phone.openApp("mech-tactics");
  await settle();
  listeners.root.click(click(targetFor("[data-mech-start]", {})));
  await settle();
  listeners.root.click(click(targetFor("[data-mech-cmd]", { mechCmd: "DASH" })));
  assert.match(root.querySelector("#phone-app-shell").innerHTML, /Dash/);
  listeners.root.click(click(targetFor("[data-mech-clear]", {})));
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.doesNotMatch(markup, /Ready — Lock In!/);
  assert.match(markup, /Your Turn: Pick 3 Moves/);
});

test("the Menu button returns to the title screen mid-match", async () => {
  const { phone, root, listeners } = buildPhone({ installedApps: ["mech-tactics"] });
  phone.open();
  phone.openApp("mech-tactics");
  await settle();
  listeners.root.click(click(targetFor("[data-mech-start]", {})));
  await settle();
  assert.match(root.querySelector("#phone-app-shell").innerHTML, /mech-hud/);
  listeners.root.click(click(targetFor("[data-mech-menu]", {})));
  await settle();
  assert.match(root.querySelector("#phone-app-shell").innerHTML, /data-mech-resume/);
  assert.match(root.querySelector("#phone-app-shell").innerHTML, /Resume Match/);
});

test("a resolved round shows the replay status and keeps the round counter visible", async () => {
  const resolved = FRESH_STATE();
  resolved.waitingForTheo = false;
  resolved.humanMech.lockedQueue = ["FIRE_SHELL", "FIRE_SHELL", "FIRE_SHELL"];
  resolved.theoMech.lockedQueue = ["RAISE_SHIELD", "TURN_LEFT", "DASH"];
  resolved.theoMech.locked = true;
  resolved.theoMech.trashTalk = "too slow";
  resolved.lastRoundReplay = {
    round: 1,
    start: {
      human: { x: 4, y: 9, dir: "N", hp: 3 },
      theo: { x: 4, y: 1, dir: "S", hp: 3 },
    },
    steps: [{
      step: 1,
      commands: { human: "FIRE_SHELL", theo: "RAISE_SHIELD" },
      moves: [
        { actor: "human", kind: "idle", from: [4, 9], to: [4, 9], dirBefore: "N", dirAfter: "N", brokeCrate: false, blocked: false },
        { actor: "theo", kind: "idle", from: [4, 1], to: [4, 1], dirBefore: "S", dirAfter: "S", brokeCrate: false, blocked: false },
      ],
      shields: [{ actor: "theo", raised: true }],
      projectiles: [{ actor: "human", origin: [4, 9], points: [[4, 9], [4, 8], [4, 2], [4, 1]], bounces: [], hit: "theo", destroyedCrate: null, shielded: true }],
      damage: [],
      hp: { human: 3, theo: 3 },
      shieldsAfter: { human: false, theo: false },
    }],
    end: {
      human: { x: 4, y: 9, dir: "N", hp: 3 },
      theo: { x: 4, y: 1, dir: "S", hp: 3 },
    },
    commands: { human: ["FIRE_SHELL", "FIRE_SHELL", "FIRE_SHELL"], theo: ["RAISE_SHIELD", "TURN_LEFT", "DASH"] },
    winner: null,
    taunt: "too slow",
    banter: "",
  };
  const { phone, root, listeners } = buildPhone({ installedApps: ["mech-tactics"], mechState: resolved });
  phone.open();
  phone.openApp("mech-tactics");
  await settle();
  assert.match(root.querySelector("#phone-app-shell").innerHTML, /Resume Match/);
  listeners.root.click(click(targetFor("[data-mech-resume]", {})));
  await settle();
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Round Replay!/);
  assert.match(markup, /Round 1/);
});

test("New Match requests a fresh arena with the chosen steps", async () => {
  const { phone, root, listeners, requests } = buildPhone({ installedApps: ["mech-tactics"] });
  phone.open();
  phone.openApp("mech-tactics");
  await settle();
  listeners.root.click(click(targetFor("[data-mech-steps]", { mechSteps: "2" })));
  listeners.root.click(click(targetFor("[data-mech-start]", {})));
  await settle();
  const submission = requests.find((entry) => entry.path.includes("/api/apps/mech-tactics/action") && entry.body?.action === "new_match");
  assert.ok(submission, "start duel posts a new_match action");
  assert.equal(submission.body.steps, 2);
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Your Turn: Pick 2 Moves/);
  assert.match(markup, /data-mech-slot="1"/);
  assert.doesNotMatch(markup, /data-mech-slot="2"/);
});

test("winning the match shows the victory pill, confetti, and a New Match control", async () => {
  const { phone, root, listeners } = buildPhone({
    installedApps: ["mech-tactics"],
    onHumanLock: (match) => {
      match.waitingForTheo = false;
      match.phase = "finished";
      match.winner = "human";
      match.theoMech.hp = 0;
      match.stats = { humanWins: 1, theoWins: 0, draws: 0 };
      return match;
    },
  });
  phone.open();
  phone.openApp("mech-tactics");
  await settle();
  listeners.root.click(click(targetFor("[data-mech-start]", {})));
  await settle();
  for (const command of ["FIRE_SHELL", "FIRE_SHELL", "FIRE_SHELL"]) {
    listeners.root.click(click(targetFor("[data-mech-cmd]", { mechCmd: command })));
  }
  listeners.root.click(click(targetFor("[data-mech-lock]", {})));
  await settle();
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Victory!/);
  assert.match(markup, /data-mech-new/);
  assert.match(markup, /New Match/);
  assert.match(markup, /You 1/);
});
