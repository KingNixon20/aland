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

function overviewPayload(overrides = {}) {
  return {
    ok: true,
    feed: [{
      id: "listing-1", sellerId: "test", sellerHandle: "Theo Studio", mine: true,
      title: "Pastel Gradient Pack", category: "art_wallpapers", categoryLabel: "Art & Wallpapers",
      description: "Ten phone-ready gradients.", priceAl: 25, quantity: 3, initialQuantity: 5,
      deliveryType: "auto", deliveryLabel: "Instant Delivery", status: "active",
      views: 4, sales: 1, sellerFeedback: { count: 2, score: 100 },
      createdAt: "2026-11-28T10:00:00.000Z", updatedAt: "2026-11-28T10:00:00.000Z",
    }],
    listings: [{
      id: "listing-1", sellerId: "test", sellerHandle: "Theo Studio", mine: true,
      title: "Pastel Gradient Pack", category: "art_wallpapers", categoryLabel: "Art & Wallpapers",
      description: "Ten phone-ready gradients.", priceAl: 25, quantity: 3, initialQuantity: 5,
      deliveryType: "auto", deliveryLabel: "Instant Delivery", status: "active",
      views: 4, sales: 1, sellerFeedback: { count: 2, score: 100 },
      createdAt: "2026-11-28T10:00:00.000Z", updatedAt: "2026-11-28T10:00:00.000Z",
    }],
    stats: {
      activeListings: 1, totalListings: 1, pendingOrders: 1, deliveredOrders: 1,
      totalSales: 1, revenueAl: 25, totalViews: 4, drafts: 0,
    },
    orders: {
      awaiting: [{
        id: "order-2", listingId: "listing-1", listingTitle: "Pastel Gradient Pack",
        buyerName: "Moss", buyerOrigin: "simulated", amountAl: 25, quantity: 1,
        status: "awaiting_delivery", statusLabel: "PAID - READY TO DELIVER",
        deliveryType: "auto", deliveryLabel: "Instant Delivery", buyerNote: "Love this.",
        deliveryNote: "", hasAttachment: false, sellerHandle: "Theo Studio",
        createdAt: "2026-11-28T11:00:00.000Z", deliveredAt: null,
      }],
      delivered: [{
        id: "order-1", listingId: "listing-1", listingTitle: "Pastel Gradient Pack",
        buyerName: "June", buyerOrigin: "simulated", amountAl: 25, quantity: 1,
        status: "delivered", statusLabel: "DELIVERED",
        deliveryType: "auto", deliveryLabel: "Instant Delivery", buyerNote: "",
        deliveryNote: "Automatic delivery from aBay.", hasAttachment: true, sellerHandle: "Theo Studio",
        createdAt: "2026-11-28T09:00:00.000Z", deliveredAt: "2026-11-28T09:01:00.000Z",
      }],
      purchases: [],
      counts: { awaiting: 1, delivered: 1, purchases: 0, total: 2 },
    },
    store: {
      shopName: "Theo Studio", handle: "Theo Studio", defaultName: "Theo's aBay",
      bio: "Small digital shop.", banner: "dusk", feedback: { count: 2, score: 100 },
    },
    categories: [], banners: ["sunrise", "dusk", "mint", "graphite"],
    ...overrides,
  };
}

async function openAbay(options = {}) {
  const payload = options.payload || overviewPayload();
  const harness = buildPhone({
    ...options,
    fetch: options.fetch || (async (url) => ({
      ok: true,
      status: 200,
      async json() {
        if (String(url).includes("/api/abay/overview")) return payload;
        return { ok: true, wallet: { sellerBalance: 25 }, order: payload.orders.awaiting[0] };
      },
    })),
  });
  harness.phone.open();
  harness.phone.openApp("abay");
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  return harness;
}




test("aBay starts at zero state with all five mobile tabs", async () => {
  const zero = overviewPayload({
    feed: [], listings: [],
    stats: { activeListings: 0, totalListings: 0, pendingOrders: 0, deliveredOrders: 0, totalSales: 0, revenueAl: 0, totalViews: 0, drafts: 0 },
    orders: { awaiting: [], delivered: [], purchases: [], counts: { awaiting: 0, delivered: 0, purchases: 0, total: 0 } },
    store: { shopName: "", handle: "Theo", defaultName: "Theo's aBay", bio: "", banner: "sunrise", feedback: { count: 0, score: 0 } },
  });
  const { root, requests } = await openAbay({ payload: zero });
  assert.match(root.innerHTML, /data-phone-app="abay"/, "the home grid exposes the aBay tile");
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.equal(requests[0].url, "/api/abay/overview");
  for (const tab of ["Explore", "Selling", "Orders", "Delivered", "Storefront"]) assert.match(markup, new RegExp(tab));
  assert.match(markup, /No listings yet/);
  assert.match(markup, /0 active listings/);
  assert.match(markup, /Fresh storefront/);
  assert.match(markup, /data-abay-new-listing|List an Item/);
  assert.doesNotMatch(markup, /data-abay-listing="listing-1"/);
});

test("Explore renders the product grid and opens the product detail sheet", async () => {
  const { root, listeners } = await openAbay();
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-abay-listing="listing-1"/);
  assert.match(markup, /Pastel Gradient Pack/);
  assert.match(markup, /25/);
  assert.match(markup, /Theo Studio/);
  assert.match(markup, /Instant Delivery/);
  assert.match(markup, /data-abay-category="digital_goods"/);

  listeners.root.click(click(targetFor("[data-abay-listing]", { abayListing: "listing-1" })));
  await new Promise((resolve) => setImmediate(resolve));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /abay-sheet/);
  assert.match(markup, /Ten phone-ready gradients/);
  assert.match(markup, /No reviews yet|No ratings yet|100% positive/);
  assert.match(markup, /data-abay-buy="listing-1"/);
  assert.match(markup, /Buy It Now/);
  assert.match(markup, /demo order/);
});

test("Selling shows the seller summary, listing metrics, and quick actions", async () => {
  const { root, listeners } = await openAbay();
  listeners.root.click(click(targetFor("[data-abay-tab]", { abayTab: "selling" })));
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Active listings/);
  assert.match(markup, /Pending delivery/);
  assert.match(markup, /Total earned/);
  assert.match(markup, /3 in stock/);
  assert.match(markup, /4 views/);
  assert.match(markup, /1 sold/);
  assert.match(markup, /data-abay-edit-listing="listing-1"/);
  assert.match(markup, /data-abay-restock="listing-1"/);
  assert.match(markup, /data-abay-end-listing="listing-1"/);
});

test("listing creator sheet includes category, delivery mode, and deliverable fields", async () => {
  const { root, listeners } = await openAbay();
  listeners.root.click(click(targetFor("[data-abay-tab]", { abayTab: "selling" })));
  listeners.root.click(click(targetFor("[data-abay-new-listing]", {})));
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-abay-listing-form/);
  assert.match(markup, /name="title"/);
  assert.match(markup, /name="category"/);
  assert.match(markup, /name="delivery_type"/);
  assert.match(markup, /name="deliverable_content"/);
  assert.match(markup, /name="deliverable_path"/);
  assert.match(markup, /Publish listing/);
});

test("Orders shows paid orders and a delivery fulfillment sheet", async () => {
  const { root, listeners } = await openAbay();
  listeners.root.click(click(targetFor("[data-abay-tab]", { abayTab: "orders" })));
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Awaiting Delivery/);
  assert.match(markup, /PAID - READY TO DELIVER/);
  assert.match(markup, /Moss/);
  assert.match(markup, /order-2/);
  assert.match(markup, /data-abay-deliver="order-2"/);

  listeners.root.click(click(targetFor("[data-abay-deliver]", { abayDeliver: "order-2" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-abay-deliver-form/);
  assert.match(markup, /name="delivery_note"/);
  assert.match(markup, /name="attachment_path"/);
  assert.match(markup, /name="attachment_photo"/);
  assert.match(markup, /Mark Delivered/);
});

test("Storefront shows the banner, bio, feedback, and active showcase", async () => {
  const { root, listeners } = await openAbay();
  listeners.root.click(click(targetFor("[data-abay-tab]", { abayTab: "storefront" })));
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-banner="dusk"/);
  assert.match(markup, /Theo Studio/);
  assert.match(markup, /Small digital shop/);
  assert.match(markup, /2 delivered orders/);
  assert.match(markup, /data-abay-edit-store/);
  assert.match(markup, /data-abay-listing="listing-1"/);
});
test("Product sheets and storefront surface ratings, reviews, and the fake buyer", async () => {
  const review = {
    id: "review-1", listingId: "listing-1", rating: 5, reviewerName: "Moss",
    comment: "Exactly as described.", createdAt: "2026-11-28T12:00:00.000Z",
  };
  const ratedListing = {
    ...overviewPayload().listings[0],
    rating: { count: 1, average: 5, score: 100 },
    reviews: [review],
    sellerFeedback: { count: 1, score: 100, rating: 5, reviews: 1 },
  };
  const payload = overviewPayload({
    feed: [ratedListing],
    listings: [ratedListing],
    reviews: [review],
    rating: { count: 1, average: 5, score: 100 },
    fakeBuyers: [{ name: "Moss", handle: "moss.thrift" }, { name: "June", handle: "june.paper" }],
    orders: {
      ...overviewPayload().orders,
      purchases: [{
        id: "order-3", listingId: "listing-1", listingTitle: "Agent Toolkit",
        sellerHandle: "June Studio", buyerId: "test", buyerName: "Theo",
        amountAl: 4, quantity: 1, status: "delivered", statusLabel: "DELIVERED",
        deliveryType: "manual", deliveryLabel: "Custom Order", buyerNote: "",
        deliveryNote: "Attached the files.", hasAttachment: false, review: null,
        createdAt: "2026-11-27T09:00:00.000Z", deliveredAt: "2026-11-27T10:00:00.000Z",
      }],
    },
  });
  const { root, listeners } = await openAbay({ payload });

  listeners.root.click(click(targetFor("[data-abay-listing]", { abayListing: "listing-1" })));
  await new Promise((resolve) => setImmediate(resolve));
  let markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /abay-reviews-block/);
  assert.match(markup, /Exactly as described\./);
  assert.match(markup, /Moss/);
  assert.match(markup, /abay-stars/);

  listeners.root.click(click(targetFor("[data-abay-tab]", { abayTab: "orders" })));
  listeners.root.click(click(targetFor("[data-abay-order-filter]", { abayOrderFilter: "purchases" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-abay-review="order-3"/);
  assert.match(markup, /Leave a review/);

  listeners.root.click(click(targetFor("[data-abay-review]", { abayReview: "order-3" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /data-abay-review-form/);
  assert.match(markup, /name="rating"/);
  assert.match(markup, /name="comment"/);
  assert.match(markup, /Post review/);

  listeners.root.click(click(targetFor("[data-abay-tab]", { abayTab: "storefront" })));
  markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Recent reviews/);
  assert.match(markup, /Exactly as described\./);
  assert.match(markup, /Fake buyers/);
  assert.match(markup, /Moss, June/);
});

test("Delivered tab shows bought and sold products with their payloads", async () => {
  const payload = overviewPayload();
  payload.orders.purchases = [{
    id: "order-9", listingId: "listing-1", listingTitle: "Pastel Gradient Pack",
    buyerId: "test", buyerName: "Theo", amountAl: 25, quantity: 1,
    status: "delivered", statusLabel: "DELIVERED",
    deliveryType: "auto", deliveryLabel: "Instant Delivery", buyerNote: "",
    deliveryNote: "Automatic delivery from aBay.", hasAttachment: true,
    attachmentName: "gradients.txt", sellerHandle: "Moss Studio",
    createdAt: "2026-11-28T08:00:00.000Z", deliveredAt: "2026-11-28T08:01:00.000Z",
    payload: {
      url: "/api/abay/orders/order-9/payload", name: "gradients.txt",
      mime: "text/plain", size: 2048, text: "gradient-one\ngradient-two",
    },
  }, {
    id: "order-10", listingId: "listing-2", listingTitle: "Cozy Room Palette Studio",
    buyerId: "test", buyerName: "Theo", amountAl: 12, quantity: 1,
    status: "delivered", statusLabel: "DELIVERED",
    deliveryType: "auto", deliveryLabel: "Instant Delivery", buyerNote: "",
    deliveryNote: "Automatic delivery from aBay.", hasAttachment: true,
    attachmentName: "cozy-room-palette-studio.zip", sellerHandle: "Moss Studio",
    createdAt: "2026-11-28T08:00:00.000Z", deliveredAt: "2026-11-28T08:01:00.000Z",
    payload: {
      url: "/api/abay/orders/order-10/payload", name: "cozy-room-palette-studio.zip",
      mime: "application/zip", size: 4935,
      webappSlug: "cozy-room-palette-studio",
      webappUrl: "/apps/test/cozy-room-palette-studio/",
    },
  }];
  const { root, listeners } = await openAbay({ payload });
  listeners.root.click(click(targetFor("[data-abay-tab]", { abayTab: "delivered" })));
  const markup = root.querySelector("#phone-app-shell").innerHTML;
  assert.match(markup, /Your delivered library/);
  assert.match(markup, /Your delivered items/);
  assert.match(markup, /Delivered to buyers/);
  assert.match(markup, /data-abay-tab="delivered"[^>]*aria-selected="true"/);
  assert.match(markup, /Preview delivered item/);
  assert.match(markup, /gradient-one/);
  assert.match(markup, /gradients\.txt/);
  assert.match(markup, /href="\/api\/abay\/orders\/order-9\/payload"/);
  assert.match(markup, /href="\/api\/abay\/orders\/order-9\/payload\?download=1"/);
  assert.match(markup, /href="\/apps\/test\/cozy-room-palette-studio\/"/);
  assert.match(markup, /Open app/);
  assert.match(markup, /Hosted app/);
  assert.match(markup, /href="\/api\/abay\/orders\/order-10\/payload\?download=1"/);
  assert.doesNotMatch(markup, /href="\/api\/abay\/orders\/order-10\/payload"/);
  assert.match(markup, /Download/);
});

