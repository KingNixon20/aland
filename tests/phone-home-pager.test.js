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
    scrollLeft: 0,
    clientWidth: 320,
    clientHeight: 640,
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

function buildPhone() {
  const root = makeElement();
  const scheduled = [];
  const listeners = { root: {}, window: {}, document: {} };
  const dots = [makeElement(), makeElement()];
  const dotsWrap = makeElement();
  const pager = makeElement();
  const pagerListeners = {};
  pager.addEventListener = (type, handler) => { pagerListeners[type] = handler; };
  pager.removeEventListener = (type) => { delete pagerListeners[type]; };

  root.addEventListener = (type, handler) => { listeners.root[type] = handler; };
  root.querySelector = (selector) => {
    if (selector === "#phone-os") return root;
    if (selector === "[data-phone-pager]") return pager;
    if (selector === "[data-phone-page-dots]") return dotsWrap;
    if (!root._children) root._children = new Map();
    if (!root._children.has(selector)) root._children.set(selector, makeElement());
    return root._children.get(selector);
  };
  root.querySelectorAll = (selector) => (selector === ".phone-page-dot" ? dots : []);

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
      liveState: "", liveStateUpdatedAt: null, installedApps: [],
      akeaPurchases: [], akeaOwned: [], akeaPlacements: [],
      wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [],
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: {},
  };
  const context = {
    console, Date, Math, JSON, Intl, Promise, Set, Map, Number, String, Array, Object,
    setTimeout: (fn, ms = 0) => {
      scheduled.push({ fn, ms });
      return scheduled.length;
    },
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
    showToast() {},
    roomStateOf: () => state.agent.status,
    ALandRoomSchema: RoomSchema,
    ALandAKea: AKea,
    ALandHost: {},
  };
  context.window = context;
  context.addEventListener = (type, handler) => { listeners.window[type] = handler; };
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return { phone: context.ALandPhone, root, scheduled, dots, dotsWrap, pager, pagerListeners, listeners };
}


test("home screen pages horizontally between two swipeable pages", () => {
  const { phone, root } = buildPhone();
  phone.open();
  assert.match(root.innerHTML, /class="phone-home-pager" data-phone-pager/);
  assert.match(root.innerHTML, /data-phone-page="0"/);
  assert.match(root.innerHTML, /data-phone-page="1"/);
  // The first page is the real home screen: widgets plus the app grid.
  const firstPage = root.innerHTML.slice(
    root.innerHTML.indexOf('data-phone-page="0"'),
    root.innerHTML.indexOf('data-phone-page="1"'),
  );
  assert.match(firstPage, /phone-widget-row/);
  assert.match(firstPage, /class="phone-app-grid"/);
});

test("the second home page is an app page ready for more icons", () => {
  const { phone, root } = buildPhone();
  phone.open();
  const secondPage = root.innerHTML.slice(root.innerHTML.indexOf('data-phone-page="1"'));
  const pageEnd = secondPage.indexOf("phone-page-dots");
  const pageMarkup = pageEnd >= 0 ? secondPage.slice(0, pageEnd) : secondPage;
  // Page 1 is a real apps page (empty grid is the drop target), not a dead shell.
  assert.match(pageMarkup, /data-home-grid="1"/);
  assert.match(pageMarkup, /phone-app-grid/);
});

test("default home layout packs apps with no gaps and at least two pages", () => {
  const { phone, root } = buildPhone();
  phone.open();
  const pages = phone.homePages();
  assert.ok(pages.length >= 2, "at least two pages");
  assert.equal(phone.isHomeCustomLayout(), false);
  // Tight packing: first page holds the default GRID_ORDER apps in order.
  assert.deepEqual(
    [...pages[0]],
    ["abounty", "abay", "adate", "astore", "album", "andiework", "acall", "aemail", "abackups", "settings"],
  );
  assert.deepEqual([...pages[1]], []);
  // Dots match the page count (2 by default).
  assert.equal((root.innerHTML.match(/class="phone-page-dot[ "]/g) || []).length, 2);
});

test("custom layout can place apps across pages and updates the dots", () => {
  const { phone, root } = buildPhone();
  phone.open();
  phone.setHomePages([
    ["abounty", "abay"],
    ["settings", "album"],
    ["adate"],
  ]);
  assert.equal(phone.isHomeCustomLayout(), true);
  const pages = phone.homePages();
  assert.deepEqual(
    pages.map((page) => [...page]),
    [["abounty", "abay"], ["settings", "album"], ["adate"]],
  );
  // Dots are rebuilt for 3 pages; the mock keeps them on the dots host.
  const dotsWrap = root.querySelector("[data-phone-page-dots]");
  assert.equal(dotsWrap.getAttribute("aria-label"), "Home screen 1 of 3");
  const pager = root.querySelector("[data-phone-pager]");
  assert.match(pager.innerHTML, /data-phone-page="2"/);
  assert.match(pager.innerHTML, /data-home-grid="2"/);
});

test("the page dots sit under the pager and above the dock", () => {
  const { phone, root } = buildPhone();
  phone.open();
  const pagerAt = root.innerHTML.indexOf("phone-home-pager");
  const dotsAt = root.innerHTML.indexOf("phone-page-dots");
  const dockAt = root.innerHTML.indexOf("phone-dock-wrap");
  assert.ok(pagerAt >= 0 && dotsAt > pagerAt, "dots should come after the pager");
  assert.ok(dockAt > dotsAt, "dots should sit above the dock");
  const dotsMarkup = root.innerHTML.slice(dotsAt, dockAt);
  assert.equal((dotsMarkup.match(/class="phone-page-dot[ "]/g) || []).length, 2);
  assert.match(dotsMarkup, /class="phone-page-dot is-active"/);
  assert.equal(root.querySelector("[data-phone-page-dots]").getAttribute("aria-label"), "Home screen 1 of 2");
});

test("the dots animate to the page the user scrolled to", () => {
  const { phone, dots, dotsWrap, pager, pagerListeners, scheduled } = buildPhone();
  phone.open();
  assert.equal(dots[0].classList.contains("is-active"), true);
  assert.equal(dots[1].classList.contains("is-active"), false);

  // Simulate a swipe that settles on the blank second page.
  pager.scrollLeft = 320;
  pagerListeners.scroll();
  for (const timer of scheduled) timer.fn();

  assert.equal(dots[0].classList.contains("is-active"), false);
  assert.equal(dots[1].classList.contains("is-active"), true);
  assert.equal(dotsWrap.getAttribute("aria-label"), "Home screen 2 of 2");

  // Swiping back updates the indicator again.
  pager.scrollLeft = 0;
  pagerListeners.scroll();
  for (const timer of scheduled) timer.fn();
  assert.equal(dots[0].classList.contains("is-active"), true);
  assert.equal(dots[1].classList.contains("is-active"), false);
  assert.equal(dotsWrap.getAttribute("aria-label"), "Home screen 1 of 2");
});

test("the home screen wallet widget shows an Add AC button", () => {
  const { phone, root } = buildPhone();
  phone.open();
  const widget = root.innerHTML.slice(
    root.innerHTML.indexOf("phone-widget-row"),
    root.innerHTML.indexOf("phone-app-grid"),
  );
  assert.match(widget, /data-phone-wallet-add-ac/);
  assert.match(widget, />Add AC</);
  assert.match(widget, /data-phone-app="wallet"/);
});

test("the wallet widget is contained to the aLog card footprint in the stylesheet", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8");
  // Both widget cells share one vertical extent: the card's 1:1 footprint plus
  // the label row. Without it the wallet card runs taller than aLog and spills
  // down over the app icons below the widget row.
  assert.match(css, /\.phone-widget \{[^}]*box-sizing: border-box/);
  assert.match(css, /\.phone-widget \{[^}]*overflow: hidden/);
  assert.match(css, /\.phone-widget \{[^}]*aspect-ratio: 1 \/ calc\(/);
  assert.match(css, /\.phone-wallet \{[^}]*box-sizing: border-box/);
  // The wallet card shares aLog's slightly-shorter-than-square footprint
  // (1 / 0.9) so both columns align and the row has no extra vertical room.
  assert.match(css, /\.phone-alog \{[^}]*aspect-ratio: 1 \/ 0\.9/);
  assert.match(css, /\.phone-wallet \{[^}]*aspect-ratio: 1 \/ 0\.9/);
  assert.match(css, /\.phone-wallet \{[^}]*overflow: hidden/);
  // The sleeve is the lower frosted section: it must clip its own contents.
  assert.match(css, /\.phone-wallet-sleeve \{[^}]*min-height: 0/);
  assert.match(css, /\.phone-wallet-sleeve \{[^}]*overflow: hidden/);
  assert.match(css, /\.phone-wallet-sleeve \{[^}]*padding: 10px 12px/);
  // Two stacked, unit-labelled figures: a large AC balance and a smaller tok
  // balance, both tabular so digits line up.
  assert.match(css, /\.phone-wallet-figures \{/);
  assert.match(css, /\.phone-wallet-balance \{[^}]*font-size: clamp\(1\.35rem, 6\.2vw, 1\.85rem\)/);
  assert.match(css, /\.phone-wallet-balance \{[^}]*line-height: 1\.05/);
  assert.match(css, /\.phone-wallet-balance \{[^}]*font-variant-numeric: tabular-nums/);
  assert.match(css, /\.phone-wallet-sub \{[^}]*font-variant-numeric: tabular-nums/);
  assert.match(css, /\.phone-wallet-unit \{/);
  // The metallic strip carries the WALLET lettering above the gold chip.
  assert.match(css, /\.phone-wallet-strip-label \{/);
  // The strip is a fixed-height top band; the sleeve starts below its exposed
  // edge (margin-top: 20px) and overlaps the strip's lower ~30px so the
  // WALLET label stays visible while the balance sits on the frosted card.
  assert.match(css, /\.phone-wallet-strip \{[^}]*height: 50px/);
  assert.match(css, /\.phone-wallet-sleeve \{[^}]*margin: 20px 12px 8px/);
  // The metallic card graphic sits *behind* the frosted sleeve as an absolute
  // backdrop (matching the webapp wallet panel), never stacked above the
  // numbers as a separate flex row.
  assert.match(css, /\.phone-wallet-strip \{[^}]*position: absolute/);
  assert.match(css, /\.phone-wallet-strip \{[^}]*z-index: 0/);
  assert.match(css, /\.phone-wallet-sleeve \{[^}]*position: relative/);
  assert.match(css, /\.phone-wallet-sleeve \{[^}]*z-index: 1/);
});

test("clicking Add AC on the home widget opens the wallet deposit sheet", () => {
  const { phone, root, listeners, state } = buildPhone();
  phone.open();
  // Simulate a click on the Add AC button inside the wallet widget.
  const handler = listeners.root.click;
  handler({
    target: {
      closest: (name) => {
        if (name === "[data-phone-wallet-add-ac]") return { dataset: {} };
        return null;
      },
      matches: () => false,
    },
    preventDefault() {},
    stopPropagation() {},
  });
  // The wallet app should now be open on the acash account with the deposit sheet.
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-wallet-deposit-form/);
  assert.match(markup, /Add aCash/);
});
