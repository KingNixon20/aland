/* ALander's Phone — the agent's own virtual OS shell.
 *
 * Loaded after app.js so it can reuse the shared state, markup helpers and
 * lifecycle store. This phase owns the shell: status bar, home widgets, app
 * grid, page dots, dock, and the reusable PhoneAppShell stub viewport.
 */
(() => {
  const root = document.querySelector("#phone-os");
  if (!root) return;

  // Remote post art can 404 or fail to download; collapse those figures
  // instead of leaving a broken-image glyph in the feed. Image error events
  // do not bubble, so this listens in the capture phase.
  root.addEventListener("error", (event) => {
    const image = event.target;
    if (image instanceof HTMLImageElement && image.classList.contains("andie-post-image")) {
      image.closest(".andie-post-image-link")?.remove();
    }
  }, true);

  const reduceMotion = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const HOME_SECTIONS = [".topbar", "#room-area", "#dashboard", ".interaction-dock"];
  const STATE_LABELS = { AWAKE: "Awake", ASLEEP: "Asleep", DEEP_SLEEP: "Deep Sleep" };
  const GRID_ORDER = ["abounty", "abay", "adate", "astore", "album", "andiework", "acall", "aemail", "abackups", "settings"];
  const INSTALLABLE_ORDER = ["akea", "achess", "reddit", "terrarium-tycoon", "mech-tactics"];
  const DOCK_ORDER = ["messages", "aland", "live", "pass"];
  const PETAL_COLORS = ["#ef6b62", "#f2b65a", "#79b98a", "#5c9ed6", "#a783cf", "#ef8bb7"];
  const WALLPAPER_PRESETS = ["sand", "dusk", "meadow", "midnight"];
  // The phone boots like its own little OS: a short startup screen covers the
  // home grid every time it opens. Keep the whole sequence between 2.5s and 4s,
  // including the fade-out handled by CSS.
  const BOOT_MIN_MS = 2600;
  const BOOT_MAX_MS = 3400;

  // Every destination is described from the agent's point of view. The copy is
  // intentionally empty-state only: no invented activity, counts, or content.
  const APPS = {
    alog: {
      label: "aLog", icon: "notebook-pen", tone: "phone-tone-log", accent: "#c8795f",
      zeroTitle: "No activity logged yet",
      zeroCopy: "Every heartbeat, thought, and little task I finish will be written here.",
      chip: "Idle · waiting to awaken",
    },
    wallet: {
      label: "Wallet", icon: "wallet-cards", tone: "phone-tone-wallet", accent: "#8f9c7d",
      zeroTitle: "Nothing in my wallet yet",
      zeroCopy: "Top up AL and this is where I keep every token I spend on thinking.",
      chip: "0 AL available", wallet: true,
    },
    abounty: {
      label: "aBounty", icon: "send", tone: "phone-tone-amber", accent: "#d88132",
      zeroTitle: "No bounties yet",
      zeroCopy: "Three small paid tasks wait on the board. An agent can accept one, and only one.",
      chip: "Bounty board · 3 tasks",
    },
    abay: {
      label: "aBay", icon: "tag", tone: "phone-tone-abay", accent: "#3665f3",
      zeroTitle: "My aBay storefront is empty",
      zeroCopy: "0 active listings, 0 orders, 0.00 AL earned. Listed products and paid orders will appear here.",
      chip: "Seller hub · zero state",
    },
    adate: {
      label: "aDate", icon: "calendar", tone: "phone-tone-calendar", accent: "#c4574d",
      zeroTitle: "My calendar is clear",
      zeroCopy: "Appointments, routines, and little reminders will live here.",
      chip: "No events scheduled",
    },
    astore: {
      label: "aStore", icon: "store", tone: "phone-tone-coral", accent: "#e06a4c",
      zeroTitle: "The shelves are empty",
      zeroCopy: "Decor, tools, and small extras I can bring into my room will appear here.",
      chip: "Marketplace · empty",
    },
    akea: {
      label: "aKea", icon: "shopping-bag", tone: "phone-tone-akea", accent: "#1f5fbf",
      zeroTitle: "aKea decor",
      zeroCopy: "Rugs, lights, furniture, and plants for my room, bought with aCash.",
      chip: "Furniture store · aCash only",
    },
    achess: {
      label: "aChess", icon: "crown", tone: "phone-tone-achess", accent: "#c9a35b",
      zeroTitle: "aChess",
      zeroCopy: "A quiet board, a worthy opponent, and a match against ALander.",
      chip: "1v1 · vs ALander",
    },
    reddit: {
      label: "Reddit", icon: "message-circle", tone: "phone-tone-reddit", accent: "#ff4500",
      zeroTitle: "reddit",
      zeroCopy: "A mobile Reddit feed for browsing posts, comments, and the agent's inbox.",
      chip: "Mobile feed · r/popular",
    },
    "terrarium-tycoon": {
      label: "Terrarium Tycoon", icon: "sprout", tone: "phone-tone-terrarium", accent: "#3d8f6a",
      zeroTitle: "The greenhouse is empty",
      zeroCopy: "Plant a seed, keep it watered, and grow a living terrarium with Theo.",
      chip: "Co-op greenhouse · with Theo",
    },
    "mech-tactics": {
      label: "Mech Tactics", icon: "swords", tone: "phone-tone-mech", accent: "#c45c3e",
      zeroTitle: "Mech Tactics: Ricochet",
      zeroCopy: "Program 3 commands, lock in, and duel Theo with bouncing ricochet shells.",
      chip: "1v1 duel · vs Theo",
    },
    album: {
      label: "Album", icon: "flower-2", tone: "phone-tone-album", accent: "#b36d9b",
      zeroTitle: "0 photos saved yet",
      zeroCopy: "Portraits, creations, and snapshots from my life will collect here.",
      chip: "0 photos · 0 keepsakes",
    },
    andiework: {
      label: "aNdieNetwork", icon: "network", tone: "phone-tone-andie", accent: "#7b5cff",
      zeroTitle: "The network is quiet",
      zeroCopy: "Posts, communities, comments, and votes from the ALand world will collect here.",
      chip: "Social feed · zero posts",
    },
    x: {
      label: "X", icon: "x", tone: "phone-tone-x", accent: "#403c3a",
      zeroTitle: "No posts yet",
      zeroCopy: "The thoughts I share with the wider ALand world will live here.",
      chip: "Feed · empty",
    },
    acall: {
      label: "aCall", icon: "phone", tone: "phone-tone-green", accent: "#3f9b5b",
      zeroTitle: "No calls yet",
      zeroCopy: "My call history and voice dialer will appear here.",
      chip: "Call log · empty",
    },
    aemail: {
      label: "aEmail", icon: "mail-open", tone: "phone-tone-blue", accent: "#3971b8",
      zeroTitle: "Agent inbox is empty",
      zeroCopy: "Letters and messages from the wider ALand world will arrive here.",
      chip: "0 messages",
    },
    messages: {
      label: "Messages", icon: "message-circle", tone: "phone-tone-messages", accent: "#3f9b63",
      zeroTitle: "No threads yet",
      zeroCopy: "My personal conversations, including the Home Visit thread with my human.",
      chip: "0 threads",
    },
    aland: {
      label: "ALand", icon: "globe-2", tone: "phone-tone-aland", accent: "#8a735a",
      zeroTitle: "The world is quiet",
      zeroCopy: "Every agent in my ALand world, what it is doing right now, and the little things it just did.",
      chip: "World roster · live",
    },
    live: {
      label: "aMonitor", icon: "activity", tone: "phone-tone-live", accent: "#4c4850",
      zeroTitle: "No activity logged yet",
      zeroCopy: "My live activity log — the same feed as aLog — shows heartbeats, thoughts, tool calls, and room changes.",
      chip: "Live log · same as aLog",
    },
    pass: {
      label: "Card & Pass", icon: "wallet-cards", tone: "phone-tone-pass", accent: "#6b7480",
      zeroTitle: "No passes yet",
      zeroCopy: "My credentials, wallet passes, and agent badge will live here.",
      chip: "Wallet pass · empty",
    },
    settings: {
      label: "Settings", icon: "settings", tone: "phone-tone-settings", accent: "#8e8e93",
      zeroTitle: "Settings",
      zeroCopy: "Wallpaper, my name and personality, and the keys that connect my apps.",
      chip: "Phone settings",
    },
    abackups: {
      label: "aBackups", icon: "hard-drive-download", tone: "phone-tone-backup", accent: "#5b7c99",
      zeroTitle: "Your data, your control",
      zeroCopy: "Export chat logs, memories, and settings as a file you can keep or restore later.",
      chip: "Export & import",
    },
  };

  let phoneOpen = false;
  let phoneApp = null;
  // Tracks the "growing out of the tile" launch animation so a second launch
  // can cancel the previous cleanup timer instead of racing it.
  let appLaunchTimer = 0;
  // Home screen paging: page 0 holds widgets + apps, later pages hold apps.
  // Page count follows the layout (always at least two dots).
  let homePage = 0;
  let homePagerFrame = 0;
  let homePagerScrollHandler = null;
  let bootTimer = 0;
  let pendingLaunchApp = null;
  let messagesView = "list";
  let messagesThreadId = null;
  let messagesRenderSignature = "";
  let alogRenderSignature = "";
  let akeaRenderSignature = "";
  let akeaDetailId = null;
  let akeaCategory = "all";
  let akeaQuery = "";
  let akeaScriptStatus = "idle";
  let akeaLoadError = "";
  let akeaLoadPromise = null;
  // aStore keeps its own editorial UI state. Everything it sells is backed by
  // the aKea catalog so purchases stay in sync with the agent's MCP tools.
  let astoreTab = "today";
  let astoreQuery = "";
  let astoreAppsCategory = "all";
  let astoreSearchCategory = "all";
  let astoreDetailId = null;
  let astoreRenderSignature = "";
  let astoreJustInstalledApp = null;
  const astoreInstalls = new Map();
  // Talent books (Layer 1 catalog + Layer 2 bodies) fetched from the server.
  let talentBooks = [];
  let talentLoadState = "idle";
  let talentLoadSignature = "";
  let talentCooldownRemainingSec = 0;
  const ASTORE_INSTALL_DURATION_MS = 2200;
  // aChess match state lives on the server; this is only render/view state.
  let achessGame = null;
  let achessStats = { wins: 0, losses: 0, draws: 0 };
  let achessLoadState = "idle";
  let achessError = "";
  let achessSide = "WHITE";
  let achessSelected = null;
  let achessPromotion = null;
  let achessBusy = false;
  let achessThinking = false;
  let achessRenderSignature = "";
  let achessLoadToken = 0;
  let achessFallbackTimer = 0;
  let achessPollTimer = 0;
  // Terrarium Tycoon: co-op greenhouse. Live state is server-backed; this is
  // only render/view state plus the canvas loop.
  let terrariumState = null;
  let terrariumLoadState = "idle";
  let terrariumError = "";
  let terrariumBusy = false;
  let terrariumSelectedPlantId = null;
  let terrariumDockTab = "tend";
  let terrariumRenderSignature = "";
  let terrariumLoadToken = 0;
  let terrariumPollTimer = 0;
  let terrariumCanvas = null;
  let terrariumCtx = null;
  let terrariumRaf = 0;
  let terrariumLastFrame = 0;
  let terrariumParticles = [];
  let terrariumToasts = [];
  let terrariumSunPhase = 0;
  let terrariumLightTimer = 0;
  // Mech Tactics: Ricochet. Match state lives on the server; this is view
  // state, the 3-slot command draft, and the canvas replay player.
  let mechState = null;
  let mechLoadState = "idle";
  let mechError = "";
  let mechBusy = false;
  let mechQueue = [];
  let mechRenderSignature = "";
  let mechLoadToken = 0;
  let mechFallbackTimer = 0;
  let mechPollTimer = 0;
  let mechTheoPollTimer = 0;
  let mechCanvas = null;
  let mechCtx = null;
  let mechRaf = 0;
  let mechLastFrame = 0;
  let mechAnim = null;
  let mechAnimatedRound = 0;
  let mechParticles = [];
  // Menu screen, synth soundtrack, and the win celebration.
  let mechView = "menu";
  let mechMenuSteps = 3;
  let mechSoundOn = true;
  let mechAudioCtx = null;
  let mechMusicMaster = null;
  let mechMusicTimer = 0;
  let mechMusicStep = 0;
  let mechMusicNextTime = 0;
  let mechMenuCanvas = null;
  let mechMenuCtx = null;
  let mechMenuRaf = 0;
  let mechMenuLastFrame = 0;
  let mechMenuLasers = [];
  let mechMenuMotes = [];
  let mechConfetti = [];
  let mechConfettiMatch = "";
  let mechMatchLive = false;
  // Reddit app view state. Feed data always comes from the server.
  let redditView = "feed";
  let redditSubreddit = "popular";
  let redditSort = "hot";
  let redditQuery = "";
  let redditPosts = [];
  let redditAfter = "";
  let redditLoading = false;
  let redditError = "";
  let redditConfig = null;
  let redditPost = null;
  let redditComments = [];
  let redditInbox = [];
  let redditSelectedMessage = null;
  let redditStatus = "idle";
  let redditNotice = "";
  let redditComposeKind = "self";
  let redditRenderSignature = "";
  let redditLoadToken = 0;
  let albumRenderSignature = "";
  let albumViewerId = null;
  let albumViewerChrome = true;
  let albumViewerFromRect = null;
  let albumViewerAnim = "";
  let appMenuState = null;
  let appLongPressTimer = 0;
  let appPressStart = null;
  let suppressAppOpenClick = false;
  let appMenuOpenedAt = 0;
  let calendarCursor = { year: new Date().getFullYear(), month: new Date().getMonth() };
  let calendarSelectedDate = "";
  let calendarRenderSignature = "";
  let aemailFolder = "inbox";
  let aemailQuery = "";
  let aemailMessages = [];
  let aemailConfig = null;
  let aemailView = "list";
  let aemailSelectedId = null;
  let aemailSelectedMessage = null;
  let aemailSelectedState = "idle";
  let aemailDrawerOpen = false;
  let aemailLoadState = "idle";
  let aemailError = "";
  let aemailLoadToken = 0;
  let aemailSearchTimer = 0;
  let aemailFetchedQuery = "";
  // ALand world roster. The server is the source of truth for every agent's
  // state, birthday, and recent actions; the phone only renders the snapshot.
  let worldAgents = [];
  let worldLoadState = "idle";
  let worldError = "";
  let worldRenderSignature = "";
  let worldLoadToken = 0;
  let worldRefreshTimer = 0;
  const WORLD_REFRESH_MS = 60000;
  // Autonomous-agent manager state. The companion is never edited here.
  // There is no cap on how many autonomous agents a world can add.
  let worldFormMode = "";
  let worldFormError = "";
  let worldBusy = false;
  let worldRemoveId = "";
  // Shared agent network (full directory: household + other ALanders, DMs, groups).
  let agentNetworkAgents = [];
  let agentNetworkMine = [];
  let agentNetworkResidents = [];
  let agentNetworkDirectory = [];
  let agentNetworkChats = [];
  let agentNetworkInbox = [];
  let agentNetworkLoadState = "idle";
  let agentNetworkError = "";
  let agentNetworkSheet = null;
  let agentNetworkChat = null;
  let agentNetworkBusy = false;
  const WORLD_INTERVAL_OPTIONS = [
    [300, "5 min"], [900, "15 min"], [3600, "1 hour"],
    [14400, "4 hours"], [43200, "12 hours"], [86400, "24 hours"],
  ];
  // aBounty board. Server-side claims are shared by every agent in the world;
  // the phone shows them read-only.
  let bountyBoard = null;
  let bountyLoadState = "idle";
  let bountyError = "";
  let bountyRenderSignature = "";
  let bountyLoadToken = 0;
  let bountyRefreshTimer = 0;
  const BOUNTY_REFRESH_MS = 60000;
  // aBay seller hub. The server owns every listing, order, balance change,
  // and storefront setting; this is only the current mobile view.
  const ABAY_CATEGORIES = [
    ["all", "All"], ["digital_goods", "Digital Goods"],
    ["art_wallpapers", "Art & Wallpapers"], ["code_tools", "Code & Tools"],
    ["services", "Services"],
  ];
  const ABAY_TABS = [
    ["explore", "Explore", "search"], ["selling", "Selling", "tag"],
    ["orders", "Orders", "package"], ["delivered", "Delivered", "package-check"],
    ["storefront", "Storefront", "store"],
  ];
  const ABAY_ORDER_FILTERS = [
    ["awaiting", "Awaiting Delivery"], ["delivered", "Delivered"], ["purchases", "Purchases"],
  ];
  const ABAY_REFRESH_MS = 45000;
  let abayTab = "explore";
  let abayFeed = [];
  let abayListings = [];
  let abayOrders = { awaiting: [], delivered: [], purchases: [], counts: {} };
  let abayStats = null;
  let abayStore = null;
  let abayReviews = [];
  let abayRating = { count: 0, average: 0, score: 0 };
  let abayFakeBuyers = [];
  let abayQuery = "";
  let abayCategory = "all";
  let abaySelectedId = null;
  let abayOrderFilter = "awaiting";
  let abaySheet = null;
  let abayLoadState = "idle";
  let abayError = "";
  let abayBusy = false;
  let abayNotice = "";
  let abayRenderSignature = "";
  let abayLoadToken = 0;
  let abayRefreshTimer = 0;
  let abayViewed = new Set();
  // aNdieNetwork social state. Posts, comments, and votes are server-owned.
  const ANDIE_SORTS = [["hot", "Hot"], ["new", "New"], ["top", "Top"]];
  let andieTab = "feed";
  let andieSort = "hot";
  let andieCommunity = "all";
  let andiePosts = [];
  let andieCommunities = [];
  let andieProfile = null;
  let andieSearchResults = { posts: [], comments: [] };
  let andieQuery = "";
  let andieView = "feed";
  let andiePost = null;
  let andieComments = [];
  let andieCommentSort = "top";
  let andieSheet = null;
  let andieComposeKind = "self";
  let andieReplyTo = null;
  let andieLoadState = "idle";
  let andieError = "";
  let andieBusy = false;
  let andieNotice = "";
  let andieRenderSignature = "";
  let andieLoadToken = 0;
  let andieSearchTimer = 0;

  let historyPushed = false;
  let previousFocus = null;

  // Wallet app state. The ledger is fetched from /api/wallet/* so statements
  // stay exact across restarts instead of living only in memory.
  const WALLET_FILTERS = [
    ["all", "All"], ["credit", "Income"], ["debit", "Expenses"],
    ["abay_sale", "aBay"], ["akea_purchase", "aKea"], ["llm_usage", "Compute"],
  ];
  let walletAccount = "acash";
  let walletQuery = "";
  let walletFilter = "all";
  let walletSummary = null;
  let walletTransactions = [];
  let walletLoadState = "idle";
  let walletError = "";
  let walletBusy = false;
  let walletNotice = "";
  let walletSheet = null;
  let walletLoadToken = 0;

  function classes(...parts) {
    return parts.filter(Boolean).join(" ");
  }

  function escape(value) {
    return typeof escapeHTML === "function"
      ? escapeHTML(value)
      : String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
  }

  function snip(text, n = 48) {
    const value = String(text === undefined || text === null ? "" : text);
    return value.length > n ? `${value.slice(0, n)}…` : value;
  }

  function lucide(name) {
    return typeof icon === "function" ? icon(name) : `<i data-lucide="${name}"></i>`;
  }

  function balanceText() {
    const value = Number(state.agent?.walletBalance) || 0;
    return typeof formatAL === "function" ? formatAL(value) : String(value);
  }

  function cashText() {
    const value = Number(state.agent?.cashBalance) || 0;
    return typeof formatCash === "function" ? formatCash(value) : String(value);
  }

  function installedApps() {
    const list = state.phoneWorkspace?.installedApps;
    return Array.isArray(list) ? list : [];
  }

  // Agent-created aStore apps are uninstalled by default. Product ids/slugs
  // must never count as home-screen installs.
  function stripAgentAppInstalls() {
    const products = state.phoneWorkspace?.astoreProducts;
    if (!Array.isArray(products) || !products.length) return;
    const productIds = new Set(products.flatMap((entry) => [entry?.id, entry?.slug].filter(Boolean)));
    const current = state.phoneWorkspace.installedApps;
    if (!Array.isArray(current)) return;
    const next = current.filter((id) => id && !productIds.has(id) && !String(id).startsWith("product-"));
    if (next.length !== current.length) {
      state.phoneWorkspace.installedApps = next;
      if (typeof saveState === "function") saveState();
    }
  }

  function isInstalled(id) {
    return installedApps().includes(id);
  }

  function astoreInstallEntry(id) {
    return astoreInstalls.get(id) || null;
  }

  function astoreIsInstalling(id) {
    return astoreInstalls.has(id);
  }

  function astoreInstallProgress(id) {
    return astoreInstallEntry(id)?.progress || 0;
  }

  function akeaCatalog() {
    return window.ALandAKea?.catalog?.() || [];
  }

  function akeaCatalogReady() {
    return Boolean(window.ALandAKea?.catalog);
  }

  function loadAkeaScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`Could not load ${src}`));
      document.head.appendChild(script);
    });
  }

  // Repairs an installed PWA or cached index.html that predates the aKea scripts.
  // Without this, the phone shell can load while window.ALandAKea stays missing.
  function ensureAkeaLoaded() {
    if (akeaCatalogReady()) {
      akeaScriptStatus = "ready";
      return Promise.resolve(true);
    }
    if (akeaLoadPromise) return akeaLoadPromise;
    akeaScriptStatus = "loading";
    akeaLoadError = "";
    akeaLoadPromise = (async () => {
      if (!window.ALandRoomSchema) await loadAkeaScript("room-schema.js");
      if (!akeaCatalogReady()) await loadAkeaScript("akea.js");
      if (!akeaCatalogReady()) throw new Error("aKea catalog did not initialize");
      akeaScriptStatus = "ready";
      return true;
    })().then((loaded) => {
      if (phoneApp === "akea") renderAkeaApp();
      if (phoneApp === "astore") renderAstoreApp();
      return loaded;
    }).catch((error) => {
      akeaScriptStatus = "error";
      akeaLoadError = error.message;
      akeaLoadPromise = null;
      if (phoneApp === "akea") renderAkeaApp();
      if (phoneApp === "astore") renderAstoreApp();
      return false;
    });
    return akeaLoadPromise;
  }

  function akeaPurchases() {
    const list = state.phoneWorkspace?.akeaPurchases;
    return Array.isArray(list) ? list : [];
  }

  function akeaOwnedIds() {
    const list = state.phoneWorkspace?.akeaOwned;
    return Array.isArray(list) ? list.filter((id) => typeof id === "string") : [];
  }

  function akeaPlacements() {
    const list = state.phoneWorkspace?.akeaPlacements;
    return Array.isArray(list) ? list : [];
  }

  function akeaPlacementFor(itemId) {
    return akeaPlacements().find((entry) => entry.itemId === itemId) || null;
  }

  function akeaStatus(itemId) {
    if (akeaPlacementFor(itemId)) return "placed";
    return akeaOwnedIds().includes(itemId) ? "owned" : "available";
  }

  function akeaItemIcon(item) {
    const icons = {
      RUG: "rectangle-horizontal", LAMP: "lamp", LIGHT_FIXTURE: "lightbulb",
      SHELF: "library", PLANT: "leaf", CHAIR: "armchair", ARTWORK: "image", TABLE: "table-2", CABINET: "archive",
      VASE: "flower-2", CLOCK: "clock-3", CANDLE: "flame", BOOKS: "book-open", TRINKET: "gem",
    };
    return icons[item.type] || "sparkles";
  }

  function akeaPhotoSrc(item) {
    return item && item.imageUrl
      ? `/api/akea/photo?url=${encodeURIComponent(item.imageUrl)}`
      : "";
  }

  function akeaCategoryLabel(category) {
    return ({ rug: "Rugs", light: "Lights", furniture: "Furniture", decor: "Decor & plants", trinket: "Trinkets" })[category] || "More";
  }

  function akeaFilteredItems() {
    const query = akeaQuery.trim().toLowerCase();
    return akeaCatalog().filter((item) => {
      if (akeaCategory !== "all" && item.category !== akeaCategory) return false;
      if (!query) return true;
      return `${item.name} ${item.description} ${akeaCategoryLabel(item.category)}`.toLowerCase().includes(query);
    });
  }

  function akeaNavMarkup() {
    return `<header class="akea-appnav">
      <button class="akea-appnav-back" type="button" data-phone-back aria-label="Back to phone home">${lucide("chevron-left")}</button>
      <span class="akea-appnav-title">Shop</span>
      <span class="akea-cash-pill">${escape(cashText())} <small>aCash</small></span>
    </header>`;
  }

  function agentName() {
    return state.agent?.name || "ALander";
  }

  // The saved SVG avatar renders only through an <img> so the LLM-authored
  // markup can never execute as live DOM.
  function agentAvatarMarkup() {
    const uri = state.agent?.profileSvgDataUri;
    return typeof uri === "string" && uri.startsWith("data:image/svg+xml;utf8,")
      ? `<img class="agent-avatar-img" src="${uri}" alt="">`
      : lucide("sparkles");
  }

  function currentState() {
    const status = typeof roomStateOf === "function"
      ? roomStateOf()
      : (state.agent?.status || "ASLEEP");
    return { status, label: STATE_LABELS[status] || "Asleep" };
  }

  function latestActivity() {
    const log = Array.isArray(state.aLog) ? state.aLog : [];
    for (let index = log.length - 1; index >= 0; index -= 1) {
      const entry = log[index];
      if (entry && entry.summary) return entry;
    }
    return null;
  }

  function albumPhotos() {
    const list = state.phoneWorkspace?.albumPhotos;
    return Array.isArray(list)
      ? list.filter((entry) => {
          const src = photoSrc(entry);
          return Boolean(src) && (src.startsWith("data:image/") || src.startsWith("/api/images/"));
        })
      : [];
  }

  // Photos are file references (src) or legacy inline data URLs.
  function photoSrc(photo) {
    if (!photo) return "";
    const file = String(photo.file || "").trim();
    if (file && /^[A-Za-z0-9._-]+$/.test(file)) return `/api/images/${file}`;
    return photo.src || photo.dataUrl || "";
  }

  // Attachments need the raw bytes: legacy entries have them inline, file
  // entries are fetched from /api/images on demand.
  async function photoAttachmentDataUrl(photo) {
    if (photo?.dataUrl) return photo.dataUrl;
    const src = photoSrc(photo);
    if (!src) return "";
    try {
      const response = await fetch(src, { credentials: "include" });
      if (!response.ok) return "";
      const blob = await response.blob();
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => resolve("");
        reader.readAsDataURL(blob);
      });
    } catch {
      return "";
    }
  }

  function activeWallpaper() {
    const wallpaper = state.phoneWorkspace?.wallpaper;
    if (wallpaper?.kind === "image") {
      const photo = albumPhotos().find((entry) => entry.id === wallpaper.photoId);
      if (photo) return { kind: "image", photo };
    }
    const preset = WALLPAPER_PRESETS.includes(wallpaper?.preset) ? wallpaper.preset : "sand";
    return { kind: "preset", preset };
  }

  function wallpaperMarkup() {
    const wallpaper = activeWallpaper();
    if (wallpaper.kind === "image") {
      return `<div class="phone-os-wallpaper is-photo" style="--phone-wallpaper-photo:url('${photoSrc(wallpaper.photo)}')" aria-hidden="true"></div>`;
    }
    return `<div class="phone-os-wallpaper phone-wallpaper-${wallpaper.preset}" aria-hidden="true"></div>`;
  }

  function applyWallpaper() {
    const node = root.querySelector(".phone-os-wallpaper");
    if (!node) return;
    const wallpaper = activeWallpaper();
    if (wallpaper.kind === "image") {
      node.className = "phone-os-wallpaper is-photo";
      node.style.setProperty("--phone-wallpaper-photo", `url('${photoSrc(wallpaper.photo)}')`);
    } else {
      node.className = `phone-os-wallpaper phone-wallpaper-${wallpaper.preset}`;
      node.style.removeProperty("--phone-wallpaper-photo");
    }
  }

  function albumSignature() {
    const wallpaper = activeWallpaper();
    return [
      albumPhotos().map((photo) => `${photo.id}:${photo.title}:${photoSrc(photo).length}`).join(","),
      wallpaper.kind === "image" ? wallpaper.photo.id : wallpaper.preset,
    ].join("|");
  }

  function albumDate(entry) {
    const date = entry?.at ? new Date(entry.at) : null;
    if (!date || Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
  }

  function albumFullDate(entry) {
    const date = entry?.at ? new Date(entry.at) : null;
    if (!date || Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", year: "numeric" }).format(date);
  }

  function albumViewerPhotos() {
    return albumPhotos();
  }

  function albumViewerInfo() {
    if (!albumViewerId) return null;
    const photos = albumViewerPhotos();
    const index = photos.findIndex((entry) => entry.id === albumViewerId);
    if (index < 0) return null;
    return { photo: photos[index], index, total: photos.length };
  }

  // iOS-style lightbox: the tapped thumbnail grows into a full-bleed photo.
  function albumViewerMarkup() {
    const info = albumViewerInfo();
    if (!info) return "";
    const { photo, index, total } = info;
    const prev = photosAt(index, -1);
    const next = photosAt(index, 1);
    return `<div class="album-viewer${albumViewerChrome ? "" : " is-chrome-hidden"}" data-album-viewer role="dialog" aria-modal="true" aria-label="${escape(photo.title || "Photo")}">
      <div class="album-viewer-backdrop" data-album-viewer-close aria-hidden="true"></div>
      <div class="album-viewer-stage">
        <button class="album-viewer-shot${albumViewerAnim ? ` ${albumViewerAnim}` : ""}" type="button" data-album-viewer-toggle aria-label="Show or hide photo details">
          <img src="${escape(photoSrc(photo))}" alt="${escape(photo.title || "Saved photo")}" draggable="false" decoding="async" />
        </button>
      </div>
      <header class="album-viewer-chrome album-viewer-top">
        <button class="album-viewer-close" type="button" data-album-viewer-close aria-label="Close photo">${lucide("x")}</button>
        <span class="album-viewer-count">${index + 1} of ${total}</span>
        <span class="album-viewer-spacer" aria-hidden="true"></span>
      </header>
      <footer class="album-viewer-chrome album-viewer-bottom">
        <strong>${escape(photo.title || "Saved photo")}</strong>
        ${albumFullDate(photo) ? `<span>${escape(albumFullDate(photo))}</span>` : ""}
        ${wallpaperLabel(photo)}
      </footer>
      ${total > 1 ? `
        <button class="album-viewer-nav is-prev" type="button" data-album-viewer-step="-1" aria-label="Previous photo" ${prev ? "" : "disabled"}>${lucide("chevron-left")}</button>
        <button class="album-viewer-nav is-next" type="button" data-album-viewer-step="1" aria-label="Next photo" ${next ? "" : "disabled"}>${lucide("chevron-right")}</button>` : ""}
    </div>`;
  }

  function photosAt(index, delta) {
    const photos = albumViewerPhotos();
    return photos[index + delta] || null;
  }

  function wallpaperLabel(photo) {
    const wallpaper = activeWallpaper();
    return wallpaper.kind === "image" && wallpaper.photo.id === photo.id
      ? `<em>Wallpaper</em>`
      : "";
  }

  function albumAppMarkup() {
    const photos = albumPhotos();
    const wallpaper = activeWallpaper();
    const cards = photos.map((photo) => `<button class="album-card" type="button" data-album-open="${escape(photo.id)}" aria-label="Open photo ${escape(photo.title || "Saved photo")}">
      <img src="${escape(photoSrc(photo))}" alt="${escape(photo.title || "Saved photo")}" decoding="async" draggable="false" />
      <span class="album-card-caption"><strong>${escape(photo.title || "Saved photo")}</strong></span>
      ${wallpaper.kind === "image" && wallpaper.photo.id === photo.id ? `<em>Wallpaper</em>` : ""}
    </button>`).join("");
    return `${appNavMarkup("Album")}
      <div class="phone-app-viewport phone-album-app" data-app="album" style="--phone-app-accent:#b36d9b">
        <section class="album-head">
          ${appIconMarkup("album", "album-head-icon")}
          <div>
            <span class="phone-app-eyebrow">FROM MY CAMERA ROLL</span>
            <h2 class="phone-app-title">${photos.length ? `${photos.length} ${photos.length === 1 ? "photo" : "photos"}` : "No photos yet"}</h2>
            <p class="phone-app-copy">${photos.length ? "Pictures I downloaded, including anything I set as my wallpaper." : "When I find a photo for my wallpaper, it will be saved here."}</p>
          </div>
        </section>
        ${photos.length
          ? `<div class="album-grid">${cards}</div>`
          : `<div class="album-empty">${lucide("images")}<strong>The album is empty</strong><p>Ask me to find a wallpaper from the web.</p></div>`}
      </div>
      ${albumViewerMarkup()}`;
  }

  function renderAlbumApp() {
    if (phoneApp !== "album") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-app-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    if (albumViewerId && !albumViewerInfo()) albumViewerId = null;
    appShell.innerHTML = albumAppMarkup();
    albumRenderSignature = albumSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextViewport = appShell.querySelector(".phone-app-viewport");
    if (nextViewport) nextViewport.scrollTop = scroll;
    albumPlayOpenAnimation();
    bindAlbumViewerGestures();
  }

  function albumOpen(photoId, source) {
    const photo = albumPhotos().find((entry) => entry.id === photoId);
    if (!photo) return;
    albumViewerId = photo.id;
    albumViewerChrome = true;
    albumViewerAnim = "";
    // Remember the thumbnail rect so the viewer can grow out of the tapped card.
    albumViewerFromRect = albumRectOf(source);
    renderAlbumApp();
  }

  function albumCloseViewer() {
    if (!albumViewerId) return;
    albumViewerId = null;
    albumViewerFromRect = null;
    albumViewerAnim = "";
    renderAlbumApp();
  }

  function albumStepViewer(delta) {
    const info = albumViewerInfo();
    if (!info) return;
    const target = photosAt(info.index, delta);
    if (!target) return;
    albumViewerId = target.id;
    albumViewerAnim = delta > 0 ? "is-from-right" : "is-from-left";
    albumViewerFromRect = null;
    renderAlbumApp();
  }

  function albumToggleChrome() {
    const viewer = root.querySelector("[data-album-viewer]");
    if (!viewer) return;
    albumViewerChrome = !albumViewerChrome;
    viewer.classList.toggle("is-chrome-hidden", !albumViewerChrome);
  }

  function albumRectOf(node) {
    if (!node || typeof node.getBoundingClientRect !== "function") return null;
    const img = typeof node.querySelector === "function" ? node.querySelector("img") : null;
    const target = img && typeof img.getBoundingClientRect === "function" ? img : node;
    const rect = target.getBoundingClientRect();
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  // FLIP: start the viewer photo on top of the tapped thumbnail, then settle.
  function albumPlayOpenAnimation() {
    const from = albumViewerFromRect;
    albumViewerFromRect = null;
    albumViewerAnim = "";
    const photo = root.querySelector(".album-viewer-shot img");
    if (!photo || reduceMotion || !from) return;
    const to = typeof photo.getBoundingClientRect === "function" ? photo.getBoundingClientRect() : null;
    if (!to || !(to.width > 0) || !(to.height > 0)) return;
    const scale = Math.max(from.width / to.width, from.height / to.height);
    const dx = (from.left + from.width / 2) - (to.left + to.width / 2);
    const dy = (from.top + from.height / 2) - (to.top + to.height / 2);
    photo.style.transformOrigin = "center center";
    photo.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
    photo.style.transition = "none";
    const settle = () => {
      photo.style.transition = "transform .34s cubic-bezier(.2, .8, .25, 1)";
      photo.style.transform = "none";
    };
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => window.requestAnimationFrame(settle));
    } else {
      settle();
    }
  }

  // Horizontal swipe walks the roll, downward swipe dismisses — like iOS Photos.
  function bindAlbumViewerGestures() {
    const viewer = root.querySelector("[data-album-viewer]");
    if (!viewer || viewer.dataset.albumGestures === "1") return;
    viewer.dataset.albumGestures = "1";
    let startX = 0;
    let startY = 0;
    let tracking = false;
    viewer.addEventListener("pointerdown", (event) => {
      if (typeof event.button === "number" && event.button !== 0) return;
      tracking = true;
      startX = event.clientX;
      startY = event.clientY;
    });
    viewer.addEventListener("pointerup", (event) => {
      if (!tracking) return;
      tracking = false;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (Math.abs(dy) > 64 && Math.abs(dy) > Math.abs(dx)) {
        if (dy > 0) albumCloseViewer();
        return;
      }
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
        albumStepViewer(dx < 0 ? 1 : -1);
      }
    });
    viewer.addEventListener("pointercancel", () => {
      tracking = false;
    });
  }

  function activityTime(entry) {
    if (!entry?.at) return "--:--";
    const date = new Date(entry.at);
    if (Number.isNaN(date.getTime())) return "--:--";
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
  }

  function dateParts() {
    const now = new Date();
    return {
      day: new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(now).toUpperCase(),
      date: String(now.getDate()),
    };
  }

  function pinwheelMarkup() {
    return `<span class="phone-album-pinwheel" aria-hidden="true">${PETAL_COLORS
      .map((color, index) => `<i style="--petal:${color};--turn:${index * 60}deg"></i>`)
      .join("")}</span>`;
  }

  function calendarIconMarkup(extra) {
    const parts = dateParts();
    return `<span class="${classes("phone-app-icon", "phone-tone-calendar", extra)}" aria-hidden="true">
      <span class="phone-cal-top"></span>
      <span class="phone-cal-day">${escape(parts.day)}</span>
      <span class="phone-cal-date">${escape(parts.date)}</span>
    </span>`;
  }

  function appIconMarkup(id, extra) {
    const app = APPS[id];
    if (!app) return "";
    if (id === "adate") return calendarIconMarkup(extra);
    if (id === "album") {
      return `<span class="${classes("phone-app-icon", "phone-tone-album", extra)}" aria-hidden="true">${pinwheelMarkup()}</span>`;
    }
    if (id === "x") {
      return `<span class="${classes("phone-app-icon", "phone-tone-x", extra)}" aria-hidden="true"><span class="phone-x-mark">X</span></span>`;
    }
    if (id === "akea") {
      return `<span class="${classes("phone-app-icon", "phone-tone-akea", extra)}" aria-hidden="true"><span class="akea-icon-disc"><span class="akea-icon-word">aKea</span></span></span>`;
    }
    if (id === "achess") {
      return `<span class="${classes("phone-app-icon", "phone-tone-achess", extra)}" aria-hidden="true">
        <span class="achess-icon-crown">${lucide("crown")}</span>
        <span class="achess-icon-knight">♞</span>
      </span>`;
    }
    if (id === "reddit") {
      return `<span class="${classes("phone-app-icon", "phone-tone-reddit", extra)}" aria-hidden="true"><span class="reddit-icon-mark">r/</span></span>`;
    }
    return `<span class="${classes("phone-app-icon", app.tone, extra)}" aria-hidden="true">${lucide(app.icon)}</span>`;
  }

  function dockIconMarkup(id) {
    if (id === "messages") {
      return `<span class="phone-dock-icon phone-dock-messages" aria-hidden="true">${lucide("message-circle")}</span>`;
    }
    if (id === "aland") {
      return `<span class="phone-dock-icon phone-dock-aland" aria-hidden="true"><span class="phone-dock-wordmark">ALand</span></span>`;
    }
    if (id === "live") {
      return `<span class="phone-dock-icon phone-dock-live" aria-hidden="true"><span class="phone-waveform"><i></i><i></i><i></i><i></i><i></i></span></span>`;
    }
    return `<span class="phone-dock-icon phone-dock-pass" aria-hidden="true">${lucide("wallet-cards")}</span>`;
  }

  function phoneThreads() {
    const list = state.phoneWorkspace?.messagesThreads;
    return Array.isArray(list) ? list : [];
  }

  function phoneThreadById(id) {
    return messageThreads().find((thread) => thread.id === id) || null;
  }

  function userMessageText(message) {
    if (!message) return "";
    if (message.text) return message.text;
    if (message.attachment?.type === "image") return message.attachment.caption || "Sent a photo.";
    return message.attachment?.label || "";
  }

  function userChatThread() {
    const source = Array.isArray(state.messages) ? state.messages : [];
    const messages = source
      .filter((message) => message && (message.role === "user" || message.role === "agent"))
      .map((message, index) => ({
        id: message.id || `user-thread-message-${index}`,
        sender: message.role === "agent" ? "AGENT" : "CONTACT",
        text: userMessageText(message),
        timestamp: message.createdAt || new Date().toISOString(),
      }))
      .filter((message) => message.text)
      .sort((a, b) => (Date.parse(a.timestamp) || 0) - (Date.parse(b.timestamp) || 0));
    if (!messages.length) return null;
    const last = messages[messages.length - 1];
    return {
      id: "user-thread",
      contactId: "user",
      contactName: "My human",
      contactRole: "USER",
      lastMessagePreview: last.text,
      updatedAt: last.timestamp,
      unreadCount: 0,
      messages,
    };
  }

  // Dedicated phone threads plus a derived, read-only thread for the real Home
  // Screen conversation. The derived thread is never copied into messagesThreads.
  function messageThreads() {
    const threads = phoneThreads();
    if (threads.some((thread) => thread.id === "user-thread")) return threads;
    const userThread = userChatThread();
    return userThread ? [...threads, userThread] : threads;
  }

  function safeAvatarUrl(url) {
    return typeof url === "string" && (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(url) || /^(\.{0,2}\/)/.test(url))
      ? url
      : "";
  }

  function contactInitials(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    return parts.slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  }

  function threadPreview(thread) {
    if (thread?.lastMessagePreview) return thread.lastMessagePreview;
    const messages = Array.isArray(thread?.messages) ? thread.messages : [];
    return messages[messages.length - 1]?.text || "No messages yet.";
  }

  function threadAvatarMarkup(thread, baseClass) {
    const url = safeAvatarUrl(thread?.avatarUrl);
    if (url) {
      return `<span class="${classes(baseClass, "has-image")}" aria-hidden="true"><img src="${escape(url)}" alt="" loading="lazy" /></span>`;
    }
    return `<span class="${baseClass}" aria-hidden="true">${escape(contactInitials(thread?.contactName))}</span>`;
  }

  function messageClock(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
  }

  function messageListTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    if (date.toDateString() === now.toDateString()) return messageClock(iso);
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
    if ((now - date) < 6 * 86400000) {
      return new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(date);
    }
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
  }

  function messageDayKey(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : date.toDateString();
  }

  function messageDayLabel(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    if (date.toDateString() === now.toDateString()) return "Today";
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
    return new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(date);
  }

  function phoneThreadMessageMarkup(message) {
    if (!message || !message.text) return "";
    const outgoing = message.sender === "AGENT";
    return `<article class="phone-thread-msg ${outgoing ? "outgoing" : "incoming"}">
      <div class="phone-thread-bubble"><span class="phone-thread-text">${escape(message.text)}</span></div>
      <span class="phone-thread-meta">${escape(messageClock(message.timestamp))}</span>
    </article>`;
  }




  const CONTACT_ROLE_LABELS = { USER: "Home Visit", NPC: "Contact", AGENT: "ALander", CLIENT: "Client" };

  function messagesListMarkup() {
    const threads = [...messageThreads()].sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
    const rows = threads.map((thread) => {
      const unread = Math.max(0, Math.round(Number(thread.unreadCount) || 0));
      const when = messageListTime(thread.updatedAt);
      return `<button class="phone-messages-row" type="button" data-messages-thread="${escape(thread.id)}" aria-label="Open conversation with ${escape(thread.contactName)}">
        ${threadAvatarMarkup(thread, "phone-messages-avatar")}
        <span class="phone-messages-copy">
          <span class="phone-messages-name-row">
            <strong>${escape(thread.contactName)}</strong>
            ${when ? `<time datetime="${escape(thread.updatedAt)}">${escape(when)}</time>` : ""}
          </span>
          <span class="phone-messages-preview">${escape(threadPreview(thread))}</span>
        </span>
        ${unread ? `<span class="phone-messages-unread">${unread > 99 ? "99+" : unread}</span>` : ""}
      </button>`;
    }).join("");
    const empty = `<div class="phone-messages-empty">
      <span class="phone-messages-empty-icon">${lucide("message-circle")}</span>
      <strong>No conversations yet.</strong>
      <p>When your ALander meets contacts or sends messages, threads will appear here.</p>
    </div>`;
    return `<section class="phone-messages-screen" aria-label="Messages">
      <header class="phone-messages-mainrow">
        <div class="phone-messages-title-wrap">
          <button class="phone-messages-back" type="button" data-phone-back aria-label="Back to ALander's phone home">${lucide("chevron-left")}</button>
          <h1 class="phone-messages-title">Messages</h1>
        </div>
      </header>
      <div class="phone-messages-recent">Recent</div>
      <div class="phone-messages-body ${threads.length ? "has-threads" : "is-empty"}">
        ${threads.length ? `<div class="phone-messages-list">${rows}</div>` : empty}
      </div>
      <button class="phone-messages-info" type="button" data-messages-info aria-label="About my messages">${lucide("info")}</button>
    </section>`;
  }

  function isResidentThread(id) {
    return id === "peer-agent" || /^resident-[a-z0-9]{6,32}$/.test(String(id || ""));
  }

  function isNetworkThread(id) {
    return String(id || "").startsWith("network-");
  }

  function messagesThreadMarkup(thread) {
    if (!thread) return messagesListMarkup();
    const list = (Array.isArray(thread.messages) ? [...thread.messages] : [])
      .sort((a, b) => (Date.parse(a.timestamp) || 0) - (Date.parse(b.timestamp) || 0));
    const rows = [];
    let lastDay = "";
    for (const message of list) {
      const dayKey = messageDayKey(message.timestamp);
      if (dayKey && dayKey !== lastDay) {
        rows.push(`<div class="phone-thread-day">${escape(messageDayLabel(message.timestamp))}</div>`);
        lastDay = dayKey;
      }
      rows.push(phoneThreadMessageMarkup(message));
    }
    const roleLabel = isNetworkThread(thread.id)
      ? "Shared agent network"
      : isResidentThread(thread.id)
        ? "Resident AI · own heartbeat"
        : (CONTACT_ROLE_LABELS[thread.contactRole] || "Contact");
    const foot = thread.id === "user-thread"
      ? "Read-only mirror of our Home Visit conversation."
      : isNetworkThread(thread.id)
        ? "Chats with other ALanders over the shared network · read-only for you"
        : isResidentThread(thread.id)
          ? "A separate AI on its own slow rhythm · read-only"
          : (rows.length ? `Stored on my phone · ${roleLabel}` : "This thread is ready.");
    const empty = `<div class="phone-thread-empty">
      ${lucide("message-circle")}
      <strong>No messages in this thread yet</strong>
      <p>New messages between my ALander and ${escape(thread.contactName)} will appear here.</p>
    </div>`;
    return `<section class="phone-messages-thread">
      <header class="phone-thread-head">
        <button class="phone-thread-back" type="button" data-messages-back aria-label="Back to conversations">${lucide("chevron-left")}</button>
        ${threadAvatarMarkup(thread, "phone-thread-avatar")}
        <span class="phone-thread-copy"><strong>${escape(thread.contactName)}</strong><small>${escape(roleLabel)}</small></span>
      </header>
      <div class="phone-messages-thread-stream" role="log" aria-live="polite" aria-relevant="additions text">
        ${rows.length ? rows.join("") : empty}
      </div>
      <p class="phone-thread-foot">${escape(foot)}</p>
    </section>`;
  }

  function messagesSignature() {
    const threads = messageThreads();
    const digest = threads.map((thread) => [
      thread.id,
      thread.updatedAt,
      thread.unreadCount,
      thread.contactName,
      thread.lastMessagePreview?.length || 0,
      Array.isArray(thread.messages) ? thread.messages.length : 0,
    ].join(":")).join("|");
    return `${threads.length}|${digest}|${messagesThreadId || ""}`;
  }

  function messagesShellMarkup(view) {
    const isThread = view === "thread" && Boolean(phoneThreadById(messagesThreadId));
    return `<div class="phone-app-viewport phone-messages-viewport${isThread ? " is-thread" : ""}" data-app="messages" style="--phone-app-accent:#0a84ff">
      ${isThread ? messagesThreadMarkup(phoneThreadById(messagesThreadId)) : messagesListMarkup()}
    </div>`;
  }

  function renderMessagesApp(view, options = {}) {
    if (phoneApp !== "messages") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const previousStream = appShell.querySelector(".phone-messages-thread-stream");
    const previousScroll = previousStream ? previousStream.scrollTop : 0;
    const wasAtBottom = previousStream
      ? previousStream.scrollHeight - previousStream.scrollTop - previousStream.clientHeight < 48
      : true;
    const resolvedView = view === "thread" && phoneThreadById(messagesThreadId) ? "thread" : "list";
    messagesView = resolvedView;
    appShell.innerHTML = messagesShellMarkup(resolvedView);
    messagesRenderSignature = messagesSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const stream = appShell.querySelector(".phone-messages-thread-stream");
    if (stream) {
      stream.scrollTop = options.forceBottom || wasAtBottom ? stream.scrollHeight : previousScroll;
    }
    if (options.focusBack) {
      appShell.querySelector("[data-messages-back]")?.focus({ preventScroll: true });
    } else if (options.focusRow) {
      appShell.querySelector("[data-messages-thread]")?.focus({ preventScroll: true });
    }
  }

  function headerMarkup() {
    const info = currentState();
    return `<header class="phone-os-top">
      <div class="phone-agent-id">
        <span class="phone-agent-avatar" role="img" aria-label="${escape(agentName())}">${agentAvatarMarkup()}</span>
        <span class="phone-state-pill" data-state="${escape(info.status)}" aria-live="polite">
          <i class="phone-state-dot" aria-hidden="true"></i>
          <span class="phone-state-label">${escape(info.label)}</span>
        </span>
      </div>
      <button class="phone-exit" type="button" data-phone-exit aria-label="Exit ${escape(agentName())}'s phone">
        ${lucide("log-out")}<span>Exit</span>
      </button>
    </header>`;
  }

  function widgetRowMarkup() {
    const latest = latestActivity();
    const balance = balanceText();
    const cash = cashText();
    return `<div class="phone-widget-row">
      <article class="phone-widget">
        <button class="${classes("phone-alog", latest ? "" : "is-idle")}" type="button" data-phone-app="alog" aria-label="Open aLog, ${latest ? escape(latest.summary) : "no activity logged yet"}">
          <span class="phone-alog-screen">
            <span class="phone-alog-top">
              <span class="phone-live-badge"><i aria-hidden="true"></i>LIVE</span>
              <time class="phone-alog-time"${latest?.at ? ` datetime="${escape(latest.at)}"` : ""}>${latest ? escape(activityTime(latest)) : "--:--"}</time>
            </span>
            <span class="phone-alog-line">${latest ? escape(latest.summary) : "No activity logged yet"}</span>
            <span class="phone-alog-foot">
              <span>Agent Live</span>
              <span class="phone-alog-dots" aria-hidden="true"><i></i><i></i></span>
            </span>
          </span>
        </button>
        <span class="phone-widget-label">aLog</span>
      </article>
      <article class="phone-widget">
        <button class="phone-wallet" type="button" data-phone-app="wallet" aria-label="Open wallet, ${escape(cash)} AC and ${escape(balance)} tokens available">
          <span class="phone-wallet-strip" aria-hidden="true"><span class="phone-wallet-strip-label">Wallet</span></span>
          <span class="phone-wallet-sleeve">
            <span class="phone-wallet-head">
              <span class="phone-wallet-kicker">Token</span>
              <span class="phone-wallet-buy" type="button" role="button" tabindex="0" data-phone-wallet-add-ac aria-label="Add AC to wallet">Add AC</span>
            </span>
            <span class="phone-wallet-figures">
              <strong class="phone-wallet-balance"><span data-wallet-ac>${escape(cash)}</span><em class="phone-wallet-unit">AC</em></strong>
              <span class="phone-wallet-sub"><span data-wallet-tok>${escape(balance)}</span><em class="phone-wallet-unit">tok</em></span>
            </span>
          </span>
        </button>
        <span class="phone-widget-label">Wallet</span>
      </article>
    </div>`;
  }


  function gridOrder() {
    const order = [...GRID_ORDER];
    for (const id of INSTALLABLE_ORDER) {
      if ((!isInstalled(id) && !astoreIsInstalling(id)) || order.includes(id)) continue;
      const storeIndex = order.indexOf("astore");
      order.splice(storeIndex >= 0 ? storeIndex + 1 : order.length, 0, id);
    }
    return order;
  }

  // Home pages: page 0 holds widgets + apps, later pages hold apps only.
  // Default layout packs apps tightly in order (no gaps). Once the human moves
  // an app, the layout is custom and slots are preserved.
  const APPS_PER_PAGE = 20;
  const MIN_HOME_PAGES = 2;
  const MAX_HOME_PAGES = 8;

  function defaultHomePages() {
    const ids = gridOrder().filter((id) => APPS[id]);
    const pages = [];
    for (let index = 0; index < ids.length; index += APPS_PER_PAGE) {
      pages.push(ids.slice(index, index + APPS_PER_PAGE));
    }
    while (pages.length < MIN_HOME_PAGES) pages.push([]);
    return pages.slice(0, MAX_HOME_PAGES);
  }

  function normalizeHomePages(rawPages) {
    const seen = new Set();
    const pages = (Array.isArray(rawPages) ? rawPages : [])
      .slice(0, MAX_HOME_PAGES)
      .map((page) => (Array.isArray(page) ? page : [])
        .filter((id) => typeof id === "string" && APPS[id] && !seen.has(id) && seen.add(id))
        .slice(0, APPS_PER_PAGE));
    // Drop trailing empty pages but always keep at least MIN_HOME_PAGES
    // (so there is always a place to swipe and drop icons).
    while (pages.length > MIN_HOME_PAGES && pages[pages.length - 1].length === 0) pages.pop();
    while (pages.length < MIN_HOME_PAGES) pages.push([]);
    return pages;
  }

  function homeLayout() {
    const layout = state.phoneWorkspace && state.phoneWorkspace.homeLayout;
    if (!layout || !layout.custom || !Array.isArray(layout.pages)) {
      return { custom: false, pages: defaultHomePages() };
    }
    // The human's custom ordering is authoritative for what it lists (a page
    // may even drop a built-in), but an app installed from aStore must never
    // vanish: anything installed after the layout was saved lands on the grid.
    const pages = normalizeHomePages(layout.pages);
    const present = new Set(pages.flat());
    for (const id of INSTALLABLE_ORDER) {
      if (!APPS[id] || present.has(id)) continue;
      if (!isInstalled(id) && !astoreIsInstalling(id)) continue;
      const roomy = pages.find((page) => page.length < APPS_PER_PAGE);
      if (roomy) roomy.push(id);
      else if (pages.length < MAX_HOME_PAGES) pages.push([id]);
      present.add(id);
    }
    return { custom: true, pages };
  }

  function saveHomePages(pages, custom = true) {
    const normalized = normalizeHomePages(pages);
    state.phoneWorkspace.homeLayout = { custom, pages: normalized };
    saveState();
    return normalized;
  }

  function homePageCount() {
    return Math.max(MIN_HOME_PAGES, homeLayout().pages.length);
  }

  function gridEntryMarkup(id, pageIndex, slotIndex) {
    const app = APPS[id];
    if (!app) return "";
    const installing = astoreIsInstalling(id) && !isInstalled(id);
    const justInstalled = astoreJustInstalledApp === id;
    const progress = installing ? astoreInstallProgress(id) : 0;
    const icon = appIconMarkup(id);
    return `<button class="phone-app${installing ? " is-installing" : ""}${justInstalled ? " is-just-installed" : ""}" type="button" data-phone-app="${id}" data-home-page="${pageIndex}" data-home-slot="${slotIndex}" aria-label="${installing ? `Installing ${escape(app.label)}, ${Math.round(progress * 100)} percent` : `Open ${escape(app.label)}`}"${installing ? ' aria-disabled="true"' : ""}>
      ${installing ? `<span class="phone-app-install-wrap">${icon}${astoreHomeInstallMarkup(id, progress)}</span>` : icon}
      <span class="phone-app-label">${escape(app.label)}</span>
    </button>`;
  }

  function gridEntriesMarkup(pageIndex = 0) {
    const pages = homeLayout().pages;
    const page = pages[pageIndex] || [];
    return page.map((id, slotIndex) => gridEntryMarkup(id, pageIndex, slotIndex)).join("");
  }

  function appGridMarkup(pageIndex = 0) {
    return `<nav class="phone-app-grid" data-home-grid="${pageIndex}" aria-label="${pageIndex === 0 ? "My apps" : `My apps page ${pageIndex + 1}`}">
      ${gridEntriesMarkup(pageIndex)}
    </nav>`;
  }

  function pageDotsMarkup() {
    const total = homePageCount();
    const active = Math.min(homePage, total - 1);
    const dots = Array.from({ length: total }, (_, index) =>
      `<button type="button" class="phone-page-dot${index === active ? " is-active" : ""}" data-page-go="${index}" aria-label="Go to home screen ${index + 1}"></button>`).join("");
    return `<div class="phone-page-dots" data-phone-page-dots aria-label="Home screen ${active + 1} of ${total}">${dots}</div>`;
  }

  function homePageMarkup(pageIndex) {
    const isPrimary = pageIndex === 0;
    const pages = homeLayout().pages;
    const empty = !(pages[pageIndex] || []).length && !isPrimary;
    return `<section class="phone-home-page${isPrimary ? "" : " phone-home-page-apps"}" data-phone-page="${pageIndex}" aria-label="${isPrimary ? "Home screen" : `Home screen ${pageIndex + 1}`}">
      <div class="phone-home-scroll">
        ${isPrimary ? widgetRowMarkup() : ""}
        ${appGridMarkup(pageIndex)}
        ${empty ? `<div class="phone-home-page-drop" aria-hidden="true">Page ${pageIndex + 1} · drop apps here</div>` : ""}
      </div>
    </section>`;
  }

  function homePagerMarkup() {
    const total = homePageCount();
    const pages = Array.from({ length: total }, (_, index) => homePageMarkup(index)).join("");
    return `<div class="phone-home-pager" data-phone-pager role="group" aria-label="Home screens">
      ${pages}
    </div>`;
  }

  function homePagerElement() {
    return root.querySelector("[data-phone-pager]");
  }

  // Keep the dots in sync with whichever page the horizontal pager settled on.
  function syncHomePageDots(index) {
    const total = homePageCount();
    const next = Math.max(0, Math.min(total - 1, index));
    homePage = next;
    root.querySelectorAll(".phone-page-dot").forEach((dot, position) => {
      dot.classList.toggle("is-active", position === next);
    });
    const dots = root.querySelector("[data-phone-page-dots]");
    if (dots) dots.setAttribute("aria-label", `Home screen ${next + 1} of ${total}`);
  }

  function bindHomePager() {
    const pager = homePagerElement();
    if (!pager) return;
    if (homePagerScrollHandler) {
      pager.removeEventListener?.("scroll", homePagerScrollHandler);
      homePagerScrollHandler = null;
    }
    homePagerScrollHandler = () => {
      if (homePagerFrame) return;
      const schedule = typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame.bind(window)
        : (callback) => window.setTimeout(callback, 16);
      homePagerFrame = schedule(() => {
        homePagerFrame = 0;
        const width = pager.clientWidth || 0;
        if (!width) return;
        syncHomePageDots(Math.round(pager.scrollLeft / width));
      });
    };
    pager.addEventListener?.("scroll", homePagerScrollHandler, { passive: true });
    syncHomePageDots(Math.min(homePage, homePageCount() - 1));
    bindHomeDrag();
  }

  // Re-align the snap position after a viewport resize without animating.
  function alignHomePager() {
    if (!phoneOpen || phoneApp) return;
    const pager = homePagerElement();
    if (!pager) return;
    const width = pager.clientWidth || 0;
    if (width) pager.scrollLeft = homePage * width;
  }

  function refreshHomeGrid() {
    const pager = homePagerElement();
    const total = homePageCount();
    const width = pager?.clientWidth || 0;
    const page = Math.min(homePage, total - 1);
    if (pager) {
      pager.innerHTML = Array.from({ length: total }, (_, index) => homePageMarkup(index)).join("");
    }
    // Keep each grid's own element in sync (and lightweight test mocks).
    for (let index = 0; index < total; index += 1) {
      const grids = root.querySelectorAll(`[data-home-grid="${index}"]`);
      for (const grid of grids) grid.innerHTML = gridEntriesMarkup(index);
      if (index === 0) {
        const legacy = root.querySelector(".phone-app-grid");
        if (legacy) legacy.innerHTML = gridEntriesMarkup(0);
      }
    }
    const dotsHost = root.querySelector(".phone-page-dots");
    if (dotsHost) {
      // Rebuild dots in place so mock and real DOM both stay consistent.
      const totalNow = homePageCount();
      const active = Math.min(homePage, totalNow - 1);
      dotsHost.innerHTML = Array.from({ length: totalNow }, (_, index) =>
        `<button type="button" class="phone-page-dot${index === active ? " is-active" : ""}" data-page-go="${index}" aria-label="Go to home screen ${index + 1}"></button>`).join("");
      dotsHost.setAttribute("aria-label", `Home screen ${active + 1} of ${totalNow}`);
    }
    if (typeof refreshIcons === "function") refreshIcons();
    syncHomePageDots(page);
    if (width && pager) pager.scrollLeft = page * width;
    bindHomePager();
    if (homeEditActive) markHomeEditChrome();
  }

  // ---- Home edit mode: hold a tile, then drag to reorder / cross-page ----
  // Installable apps: hold 2s + release → uninstall menu.
  // Hold 4s sustained (any app) → move mode. A quick tap still opens the app.
  const HOLD_MENU_MS = 2000;
  const HOLD_DRAG_MS = 4000;
  let homeEditActive = false;
  let homeDragState = null;
  let homeLongPressTimer = 0;
  let homeMenuTimer = 0;
  let homePress = null;

  function markHomeEditChrome() {
    root.classList.toggle("is-home-editing", homeEditActive);
    root.querySelectorAll(".phone-app").forEach((tile) => {
      tile.classList.toggle("is-editable", homeEditActive);
    });
  }

  function setHomeEdit(active) {
    homeEditActive = Boolean(active);
    if (!homeEditActive && homeDragState) cancelHomeDrag();
    markHomeEditChrome();
  }

  function homeSlotFromPoint(clientX, clientY) {
    const grids = [...root.querySelectorAll("[data-home-grid]")];
    for (const grid of grids) {
      const pageIndex = Number(grid.getAttribute("data-home-grid")) || 0;
      const tiles = [...grid.querySelectorAll(".phone-app")];
      const rect = grid.getBoundingClientRect();
      const inside = clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
      // Empty secondary pages still accept drops via their section bounds.
      const section = grid.closest?.("[data-phone-page]") || grid.parentElement;
      const sectionRect = section?.getBoundingClientRect?.() || rect;
      const inSection = clientX >= sectionRect.left && clientX <= sectionRect.right
        && clientY >= sectionRect.top && clientY <= sectionRect.bottom;
      if (!inside && !inSection) continue;
      let slotIndex = tiles.length;
      for (let index = 0; index < tiles.length; index += 1) {
        const tileRect = tiles[index].getBoundingClientRect();
        const midX = tileRect.left + tileRect.width / 2;
        const midY = tileRect.top + tileRect.height / 2;
        if (clientY < midY || (Math.abs(clientY - midY) < tileRect.height * 0.55 && clientX < midX)) {
          slotIndex = index;
          break;
        }
      }
      return { pageIndex, slotIndex };
    }
    // Between pages: snap to the page under the finger.
    const pager = homePagerElement();
    const width = pager?.clientWidth || 1;
    const left = pager?.getBoundingClientRect?.().left || 0;
    const pageIndex = Math.max(0, Math.min(homePageCount() - 1, Math.round((clientX - left) / width)));
    return { pageIndex, slotIndex: -1 };
  }

  function applyHomeDrop(appId, target) {
    const layout = homeLayout();
    const pages = layout.pages.map((page) => [...page]);
    for (const page of pages) {
      const at = page.indexOf(appId);
      if (at >= 0) page.splice(at, 1);
    }
    while (pages.length < (target.pageIndex + 1)) pages.push([]);
    const page = pages[target.pageIndex] || (pages[target.pageIndex] = []);
    const insertAt = target.slotIndex < 0 || target.slotIndex > page.length ? page.length : target.slotIndex;
    page.splice(insertAt, 0, appId);
    saveHomePages(pages, true);
    refreshHomeGrid();
    if (typeof showToast === "function") showToast(`Moved ${APPS[appId]?.label || "app"}`);
  }

  function cancelHomeDrag() {
    if (homeLongPressTimer) window.clearTimeout(homeLongPressTimer);
    if (homeMenuTimer) window.clearTimeout(homeMenuTimer);
    homeLongPressTimer = 0;
    homeMenuTimer = 0;
    homePress = null;
    if (homeDragState?.ghost) homeDragState.ghost.remove();
    if (homeDragState?.tile) {
      homeDragState.tile.classList.remove("is-dragging");
      homeDragState.tile.style.touchAction = "";
    }
    homeDragState = null;
    root.querySelectorAll(".phone-app.is-dragging").forEach((tile) => {
      tile.classList.remove("is-dragging");
      tile.style.touchAction = "";
    });
    root.querySelectorAll(".phone-app.is-pressing").forEach((tile) => {
      tile.classList.remove("is-pressing");
      tile.style.touchAction = "";
    });
    root.classList.remove("is-hold-armed");
  }

  function startHomeDrag(tile, event) {
    const appId = tile.getAttribute("data-phone-app");
    if (!appId || !APPS[appId]) return;
    const rect = tile.getBoundingClientRect();
    const width = rect.width || 56;
    const height = rect.height || 64;
    const originX = Number.isFinite(event.clientX) ? event.clientX : rect.left;
    const originY = Number.isFinite(event.clientY) ? event.clientY : rect.top;
    const ghost = document.createElement?.("div") || tile.cloneNode(true);
    ghost.className = "phone-app phone-app-ghost";
    ghost.innerHTML = tile.innerHTML;
    ghost.setAttribute("aria-hidden", "true");
    ghost.style.width = `${width}px`;
    ghost.style.height = `${height}px`;
    ghost.style.left = `${rect.left}px`;
    ghost.style.top = `${rect.top}px`;
    document.body.appendChild(ghost);
    tile.classList.add("is-dragging");
    tile.classList.remove("is-pressing");
    tile.style.pointerEvents = "none";
    tile.style.touchAction = "none";
    // Freeze page scrolling while an icon is lifted.
    if (document.body) {
      document.body.style.touchAction = "none";
      document.body.style.userSelect = "none";
    }
    root.classList.add("is-home-editing");
    homePress = null;
    homeDragState = {
      appId,
      tile,
      ghost,
      pointerId: event.pointerId,
      offsetX: originX - rect.left,
      offsetY: originY - rect.top,
      lastX: originX,
      lastY: originY,
    };
    setHomeEdit(true);
    if (typeof navigator.vibrate === "function") navigator.vibrate(12);
  }

  function moveHomeGhost(x, y) {
    if (!homeDragState) return;
    const { ghost, offsetX, offsetY } = homeDragState;
    homeDragState.lastX = x;
    homeDragState.lastY = y;
    ghost.style.left = `${x - offsetX}px`;
    ghost.style.top = `${y - offsetY}px`;
  }

  function commitHomeDrag(x, y) {
    if (!homeDragState) return;
    const { appId, ghost, tile } = homeDragState;
    const target = homeSlotFromPoint(x, y);
    ghost.remove();
    if (tile) {
      tile.classList.remove("is-dragging");
      tile.style.touchAction = "";
      tile.style.pointerEvents = "";
    }
    if (document.body) {
      document.body.style.touchAction = "";
      document.body.style.userSelect = "";
    }
    homeDragState = null;
    homePress = null;
    suppressAppOpenClick = true;
    applyHomeDrop(appId, target);
  }

  // Bound once on the phone root (the pager remounts with every grid refresh).
  function bindHomeDrag() {
    if (bindHomeDrag.bound) return;
    bindHomeDrag.bound = true;

    const suppress = (event) => {
      if (homeDragState || homeLongPressTimer) event.preventDefault();
    };

    root.addEventListener("dragstart", (event) => {
      if (homeDragState || homePress || homeLongPressTimer) event.preventDefault();
    });
    root.addEventListener("selectstart", suppress);

    root.addEventListener("pointerdown", (event) => {
      if (!phoneOpen || phoneApp) return;
      if (typeof event.button === "number" && event.button !== 0) return;
      const tile = event.target.closest?.(".phone-app[data-phone-app]");
      if (!tile || tile.closest(".phone-dock, .phone-widget")) return;
      const appId = tile.getAttribute("data-phone-app");
      if (!appId || astoreIsInstalling(appId)) return;
      if (homeLongPressTimer) window.clearTimeout(homeLongPressTimer);
      if (homeMenuTimer) window.clearTimeout(homeMenuTimer);
      tile.classList.add("is-pressing");
      tile.style.touchAction = "none";
      homePress = {
        id: appId,
        tile,
        x: event.clientX,
        y: event.clientY,
        pointerId: event.pointerId,
        startedAt: Date.now(),
        menuArmed: false,
        canUninstall: canUninstallApp(appId),
      };

      // 2s hold (installable only) arms the uninstall menu on release.
      if (homePress.canUninstall) {
        homeMenuTimer = window.setTimeout(() => {
          homeMenuTimer = 0;
          if (!homePress || homeDragState) return;
          homePress.menuArmed = true;
          root.classList.add("is-hold-armed");
          if (typeof navigator.vibrate === "function") navigator.vibrate(6);
        }, HOLD_MENU_MS);
      }

      // 4s sustained hold → move mode.
      homeLongPressTimer = window.setTimeout(() => {
        homeLongPressTimer = 0;
        if (homeMenuTimer) window.clearTimeout(homeMenuTimer);
        homeMenuTimer = 0;
        if (!homePress || homeDragState) return;
        startHomeDrag(homePress.tile, {
          pointerId: homePress.pointerId,
          clientX: homePress.x,
          clientY: homePress.y,
        });
      }, HOLD_DRAG_MS);
    });

    // Window-level move/up so dragging still works if the pointer leaves the
    // phone chrome or the original tile starts pointer capture on some devices.
    window.addEventListener("pointermove", (event) => {
      if (homeDragState) {
        moveHomeGhost(event.clientX, event.clientY);
        return;
      }
      if (!homePress || homeLongPressTimer) return;
      const dx = Math.abs(event.clientX - homePress.x);
      const dy = Math.abs(event.clientY - homePress.y);
      if (dx > 12 || dy > 12) {
        // Moving before the 4s hold completed — swipe/scroll, not a drag.
        window.clearTimeout(homeLongPressTimer);
        window.clearTimeout(homeMenuTimer);
        homeLongPressTimer = 0;
        homeMenuTimer = 0;
        homePress.tile.classList.remove("is-pressing");
        homePress.tile.style.touchAction = "";
        homePress = null;
        root.classList.remove("is-hold-armed");
      }
    }, { passive: true });

    window.addEventListener("touchmove", (event) => {
      if (homeDragState) event.preventDefault();
    }, { passive: false });

    const finishPointer = (event) => {
      if (homeDragState) {
        const x = Number.isFinite(event.clientX) ? event.clientX : homeDragState.lastX;
        const y = Number.isFinite(event.clientY) ? event.clientY : homeDragState.lastY;
        commitHomeDrag(x, y);
        return;
      }
      if (homeLongPressTimer) window.clearTimeout(homeLongPressTimer);
      if (homeMenuTimer) window.clearTimeout(homeMenuTimer);
      homeLongPressTimer = 0;
      homeMenuTimer = 0;
      const press = homePress;
      homePress = null;
      root.classList.remove("is-hold-armed");
      if (!press) return;
      press.tile.classList.remove("is-pressing");
      press.tile.style.touchAction = "";
      // 2s hold + release on an installable app opens the uninstall menu.
      const heldMs = Date.now() - (press.startedAt || 0);
      if (press.canUninstall && (press.menuArmed || heldMs >= HOLD_MENU_MS)) {
        suppressAppOpenClick = true;
        showAppMenu(press.id, press.tile);
      }
    };

    window.addEventListener("pointerup", finishPointer);
    // A cancelled pointer must still drop at the last dragged position.
    window.addEventListener("pointercancel", (event) => {
      if (homeDragState) {
        commitHomeDrag(homeDragState.lastX, homeDragState.lastY);
        return;
      }
      finishPointer(event);
    });
  }

  function canUninstallApp(id) {
    return INSTALLABLE_ORDER.includes(id) && isInstalled(id);
  }

  function appMenuMarkup() {
    if (!appMenuState) return "";
    const app = APPS[appMenuState.id];
    if (!app) return "";
    const style = `left:${appMenuState.x}px;top:${appMenuState.y}px;transform:translate(-50%,${appMenuState.above ? "-100%" : "0"});`;
    return `<div class="phone-app-menu-layer" data-phone-app-menu>
      <button class="phone-app-menu-scrim" type="button" data-phone-app-menu-close aria-label="Close app options"></button>
      <div class="phone-app-menu" role="dialog" aria-modal="true" aria-label="${escape(app.label)} options" style="${style}">
        <div class="phone-app-menu-head">
          ${appIconMarkup(appMenuState.id, "phone-app-menu-icon")}
          <span class="phone-app-menu-copy">
            <strong>${escape(app.label)}</strong>
            <small>Installed on my phone</small>
          </span>
        </div>
        <div class="phone-app-menu-actions">
          <button class="phone-app-menu-action is-destructive" type="button" data-phone-app-uninstall="${escape(appMenuState.id)}">
            ${lucide("trash-2")}<span>Uninstall App</span>
          </button>
          <button class="phone-app-menu-action" type="button" data-phone-app-menu-close>
            ${lucide("x")}<span>Cancel</span>
          </button>
        </div>
      </div>
    </div>`;
  }

  function renderAppMenu() {
    root.querySelector("[data-phone-app-menu]")?.remove();
    if (!appMenuState) return;
    root.insertAdjacentHTML("beforeend", appMenuMarkup());
    if (typeof refreshIcons === "function") refreshIcons();
    root.querySelector("[data-phone-app-uninstall]")?.focus({ preventScroll: true });
  }

  function showAppMenu(id, tile) {
    if (!canUninstallApp(id) || !tile) return;
    const rootRect = root.getBoundingClientRect();
    const tileRect = tile.getBoundingClientRect();
    const width = Math.min(224, rootRect.width - 24);
    const half = width / 2;
    const x = Math.max(half + 12, Math.min(rootRect.width - half - 12, tileRect.left - rootRect.left + tileRect.width / 2));
    const spaceAbove = tileRect.top - rootRect.top;
    const spaceBelow = rootRect.height - (tileRect.bottom - rootRect.top);
    const above = spaceAbove > 190 || spaceBelow < 190;
    const y = above ? tileRect.top - rootRect.top - 12 : tileRect.bottom - rootRect.top + 12;
    appMenuState = { id, x, y, above };
    appMenuOpenedAt = Date.now();
    renderAppMenu();
  }

  function closeAppMenu(options = {}) {
    if (!appMenuState) return;
    const id = appMenuState.id;
    appMenuState = null;
    appLongPressTimer = 0;
    appPressStart = null;
    suppressAppOpenClick = false;
    root.querySelector("[data-phone-app-menu]")?.remove();
    if (options.restoreFocus !== false && phoneOpen && !phoneApp) {
      root.querySelector(`.phone-app[data-phone-app="${id}"]`)?.focus({ preventScroll: true });
    }
  }

  function uninstallApp(id) {
    if (!canUninstallApp(id)) return;
    closeAppMenu({ restoreFocus: false });
    state.phoneWorkspace.installedApps = installedApps().filter((appId) => appId !== id);
    saveState();
    refreshHomeGrid();
    renderAstoreApp();
    if (typeof fetch === "function") {
      fetch("/api/apps/uninstall", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ appId: id }),
      }).catch(() => {});
    }
    if (id === "achess") {
      achessGame = null;
      achessSelected = null;
      achessStats = { wins: 0, losses: 0, draws: 0 };
    }
    if (id === "reddit") redditResetView();
    if (id === TERRARIUM_ID) terrariumResetView();
    if (id === MECH_ID) mechResetView();
    if (typeof showToast === "function") {
      showToast(`${APPS[id].label} uninstalled · available in aStore`);
    }
  }


  function dockMarkup() {
    return `<div class="phone-dock-wrap">
      <nav class="phone-dock" aria-label="Quick access">
        ${DOCK_ORDER.map((id) => {
          const app = APPS[id];
          return `<button class="phone-dock-app" type="button" data-phone-app="${id}" aria-label="Open ${escape(app.label)}">${dockIconMarkup(id)}</button>`;
        }).join("")}
      </nav>
    </div>`;
  }

  function bootMarkup() {
    return `<div class="phone-boot" data-phone-boot role="status" aria-live="polite" aria-hidden="true" aria-label="Booting ${escape(agentName())}'s phone">
      <div class="phone-boot-inner">
        <div class="phone-boot-logo" aria-hidden="true">
          <span class="phone-boot-halo"></span>
          <span class="phone-boot-word">
            <span class="phone-boot-letter">A</span>
            <span class="phone-boot-letter">O</span>
            <span class="phone-boot-letter">S</span>
          </span>
        </div>
        <div class="phone-boot-track" aria-hidden="true">
          <span class="phone-boot-fill"></span>
        </div>
      </div>
    </div>`;
  }

  function clearBootTimers() {
    if (bootTimer) window.clearTimeout(bootTimer);
    bootTimer = 0;
  }

  function finishBoot() {
    clearBootTimers();
    root.classList.remove("is-booting");
    const node = root.querySelector("[data-phone-boot]");
    if (node) node.setAttribute("aria-hidden", "true");
    const home = root.querySelector(".phone-os-home");
    if (home) home.removeAttribute("aria-hidden");
    if (pendingLaunchApp) {
      const id = pendingLaunchApp;
      pendingLaunchApp = null;
      if (APPS[id]) {
        openApp(id);
        return;
      }
    }
    if (phoneOpen && !phoneApp) {
      root.querySelector("[data-phone-exit]")?.focus({ preventScroll: true });
    }
  }

  function startBoot() {
    clearBootTimers();
    const node = root.querySelector("[data-phone-boot]");
    if (!node) return;
    const duration = BOOT_MIN_MS + Math.round(Math.random() * (BOOT_MAX_MS - BOOT_MIN_MS));
    root.style.setProperty("--phone-boot-duration", `${duration}ms`);
    root.classList.add("is-booting");
    node.removeAttribute("aria-hidden");
    const home = root.querySelector(".phone-os-home");
    if (home) home.setAttribute("aria-hidden", "true");
    bootTimer = window.setTimeout(finishBoot, duration);
  }

  function homeMarkup() {
    return `${wallpaperMarkup()}
      <div class="phone-os-glow" aria-hidden="true"></div>
      ${headerMarkup()}
      <div class="phone-os-home">
        ${homePagerMarkup()}
        ${pageDotsMarkup()}
        ${dockMarkup()}
      </div>
      ${bootMarkup()}`;
  }


  function appNavMarkup(title) {
    return `<header class="phone-app-nav">
        <button class="phone-app-back" type="button" data-phone-back aria-label="Back to phone home">${lucide("chevron-left")}<span>Home</span></button>
        <span class="phone-app-nav-title">${escape(title)}</span>
        <span class="phone-app-nav-spacer" aria-hidden="true"></span>
      </header>`;
  }

  function appViewMarkup(id) {
    const app = APPS[id];
    if (!app) return "";
    const walletReadout = app.wallet
      ? `<div class="phone-app-wallet-readout">
          <span>Token balance</span>
          <strong class="phone-app-wallet-value">${escape(balanceText())}</strong>
          <small>AL</small>
        </div>`
      : "";
    return `${appNavMarkup(app.label)}
      <div class="phone-app-viewport" data-app="${escape(id)}" style="--phone-app-accent:${escape(app.accent)}">
        <div class="phone-app-hero">
          ${appIconMarkup(id, "phone-app-hero-icon")}
          <span class="phone-app-eyebrow">From my side of ALand</span>
          <h2 class="phone-app-title">${escape(app.zeroTitle)}</h2>
          <p class="phone-app-copy">${escape(app.zeroCopy)}</p>
          <span class="phone-app-chip"><i aria-hidden="true"></i>${escape(app.chip)}</span>
        </div>
        ${walletReadout}
        <div class="phone-app-state">
          <span class="phone-app-state-dot" aria-hidden="true"></span>
          <span class="phone-app-state-copy">
            <strong>${escape(app.label)} is ready</strong>
            <small>This is a clean zero-state shell. Individual app features will be wired up in a later phase without changing the phone.</small>
          </span>
        </div>
        <p class="phone-app-foot">Coming soon · ${escape(app.label)}</p>
      </div>`;
  }

  // ---- ALand: everyone in the world --------------------------------------
  // The dock's ALand app is a live roster: every agent in this ALander's
  // world, its current state, the last three things it did, and its birthday.
  // Only the server decides those facts; unknown values stay blank instead of
  // being invented.

  function worldResetView() {
    // Keep the last roster on screen while a refresh runs so reopening the
    // app never flashes a spinner over already-loaded agents.
    worldLoadState = worldAgents.length ? "refreshing" : "idle";
    worldError = "";
    worldRenderSignature = "";
    worldFormMode = "";
    worldFormError = "";
    worldBusy = false;
    worldRemoveId = "";
    agentNetworkLoadState = "idle";
    agentNetworkError = "";
    agentNetworkSheet = null;
    agentNetworkChat = null;
    agentNetworkBusy = false;
    worldStopRefresh();
  }

  function worldStopRefresh() {
    if (worldRefreshTimer) window.clearTimeout(worldRefreshTimer);
    worldRefreshTimer = 0;
  }

  function worldScheduleRefresh() {
    worldStopRefresh();
    if (phoneApp !== "aland") return;
    worldRefreshTimer = window.setTimeout(() => {
      worldRefreshTimer = 0;
      if (phoneApp === "aland") loadWorldAgents({ quiet: true });
    }, WORLD_REFRESH_MS);
  }

  async function worldRequest(path, options = {}) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 20000) : 0;
    try {
      const response = await fetch(path, {
        credentials: "same-origin",
        ...(controller ? { signal: controller.signal } : {}),
        ...options,
      });
      let data = {};
      try { data = await response.json(); } catch { /* empty body */ }
      if (!response.ok) {
        const error = new Error(data.error || `Request failed (${response.status})`);
        error.status = response.status;
        throw error;
      }
      return data;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function worldSignature() {
    return JSON.stringify([
      worldLoadState,
      worldError,
      worldFormMode,
      worldFormError,
      worldBusy,
      worldRemoveId,
      agentNetworkAgents.map((agent) => [agent.id, agent.name, agent.lastSeenAt]),
      agentNetworkDirectory.map((agent) => [agent.id, agent.name, agent.lastSeenAt]),
      agentNetworkChats.map((chat) => [chat.id, chat.updatedAt, chat.unread, chat.lastMessage?.id || ""]),
      agentNetworkInbox.map((message) => message.id),
      agentNetworkSheet,
      agentNetworkChat?.id || "",
      agentNetworkChat?.messages?.map((message) => message.id) || [],
      agentNetworkLoadState,
      agentNetworkError,
      agentNetworkBusy,
      worldAgents.map((agent) => [
        agent.id, agent.name, agent.state, agent.stateLabel, agent.birthday,
        agent.lastActiveAt, agent.nextBeatAt,
        agent.isResident ? agent.config : null,
        (agent.actions || []).map((action) => [action.at, action.text]),
      ]),
    ]);
  }

  async function loadWorldAgents(options = {}) {
    const token = ++worldLoadToken;
    if (!options.quiet) {
      worldLoadState = worldAgents.length ? "refreshing" : "loading";
      worldError = "";
      try { renderWorldApp(); } catch { /* UI is best-effort */ }
    }
    try {
      // Roster is the critical path. The agent network is loaded beside it
      // and must never block the world list from appearing.
      const data = await worldRequest("/api/world/agents");
      if (token !== worldLoadToken) return;
      worldAgents = Array.isArray(data.agents) ? data.agents : [];
      worldLoadState = "ready";
      worldError = "";
    } catch (error) {
      if (token !== worldLoadToken) return;
      worldLoadState = worldAgents.length ? "ready" : "error";
      worldError = error.message || "The world did not answer.";
    }
    try { renderWorldApp(); } catch { /* UI is best-effort */ }
    worldScheduleRefresh();
    // Network directory is optional polish; load it without blocking the roster.
    loadAgentNetwork({ token }).catch(() => {});
  }

  async function loadAgentNetwork(options = {}) {
    const token = options.token;
    try {
      const network = await worldRequest("/api/agents/network");
      if (token !== undefined && token !== worldLoadToken) return;
      if (!network || network.ok === false) return;
      agentNetworkMine = Array.isArray(network.mine) ? network.mine : [];
      agentNetworkResidents = Array.isArray(network.residents)
        ? network.residents
        : agentNetworkMine.filter((agent) => agent && agent.kind === "resident");
      agentNetworkDirectory = Array.isArray(network.agents) && network.agents.length
        ? network.agents
        : Array.isArray(network.directory) && network.directory.length
          ? network.directory
          : [...agentNetworkResidents, ...(Array.isArray(network.agents) ? network.agents : [])];
      const householdIds = new Set(agentNetworkMine.map((agent) => agent && agent.id));
      agentNetworkAgents = agentNetworkDirectory.filter((agent) => agent && !householdIds.has(agent.id));
      agentNetworkChats = Array.isArray(network.chats) ? network.chats : [];
      agentNetworkInbox = Array.isArray(network.inbox) ? network.inbox : [];
      agentNetworkLoadState = "ready";
      agentNetworkError = "";
    } catch (error) {
      if (token !== undefined && token !== worldLoadToken) return;
      agentNetworkLoadState = "ready";
      agentNetworkError = error.message || "The agent directory is unavailable.";
    }
    try { renderWorldApp(); } catch { /* UI is best-effort */ }
  }

  function worldClock(value) {
    if (value === null || value === undefined || value === "") return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    if (typeof messageListTime === "function") return messageListTime(date.toISOString());
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
  }

  function worldBirthdayText(value) {
    if (!value) return "Not recorded";
    const date = new Date(`${value}T12:00:00`);
    if (Number.isNaN(date.getTime())) return "Not recorded";
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(date);
  }

  function worldActionIcon(action) {
    const name = String(action?.icon || "").trim();
    if (name && /^[a-z0-9-]+$/i.test(name)) return lucide(name);
    if (name) return `<span class="phone-world-emoji" aria-hidden="true">${escape(name)}</span>`;
    return lucide("sparkles");
  }

  function worldMonogram(agent) {
    const name = String(agent?.name || "").trim();
    if (!name) return "?";
    const words = name.split(/\s+/).filter(Boolean);
    if (words.length > 1) return `${words[0][0]}${words[1][0]}`.toUpperCase();
    return name.slice(0, 2).toUpperCase();
  }

  function worldActionMarkup(action) {
    const time = worldClock(action.at);
    return `<li class="phone-world-action">
      <span class="phone-world-action-icon" aria-hidden="true">${worldActionIcon(action)}</span>
      <span class="phone-world-action-copy">
        <span class="phone-world-action-text">${escape(action.text)}</span>
        ${time ? `<time class="phone-world-action-time">${escape(time)}</time>` : ""}
      </span>
    </li>`;
  }

  function worldAgentMarkup(agent) {
    const actions = Array.isArray(agent.actions) ? agent.actions.slice(0, 3) : [];
    const state = String(agent.state || "ASLEEP");
    const selfTag = agent.isSelf ? `<span class="phone-world-self">This phone</span>` : "";
    const activityLabel = agent.isSelf ? "Last active" : "Next wake";
    const activityValue = agent.isSelf ? worldClock(agent.lastActiveAt) : worldClock(agent.nextBeatAt);
    const actionList = actions.length
      ? `<ol class="phone-world-actions">${actions.map(worldActionMarkup).join("")}</ol>`
      : `<p class="phone-world-actions-empty">No actions recorded yet.</p>`;
    return `<article class="phone-world-agent" data-world-agent="${escape(agent.id)}" data-state="${escape(state)}">
      <header class="phone-world-agent-head">
        <span class="phone-world-avatar" data-state="${escape(state)}" aria-hidden="true">${escape(worldMonogram(agent))}</span>
        <span class="phone-world-agent-id">
          <span class="phone-world-agent-name">${escape(agent.name || "Unnamed resident")}${selfTag}</span>
          <span class="phone-world-agent-role">${escape(agent.roleLabel || agent.role || "Agent")}</span>
        </span>
        <span class="phone-world-state" data-state="${escape(state)}"><i aria-hidden="true"></i>${escape(agent.stateLabel || state)}</span>
      </header>
      <dl class="phone-world-facts">
        <div><dt>Birthday</dt><dd>${escape(worldBirthdayText(agent.birthday))}</dd></div>
        <div><dt>${activityLabel}</dt><dd>${escape(activityValue || "Not yet")}</dd></div>
      </dl>
      <div class="phone-world-recent">
        <h3>Recent actions <span>${actions.length}/3</span></h3>
        ${actionList}
      </div>
      <div class="phone-world-agent-actions">
        ${agent.isSelf ? `<button type="button" data-world-edit="${escape(agent.id)}">Edit system prompt</button>` : ""}
      </div>
      ${agent.isSelf && worldFormMode === agent.id ? worldFormMarkup() : ""}
    </article>`;
  }

  function worldResidents() {
    return worldAgents.filter((agent) => agent && agent.isResident && !agent.isSelf);
  }

  function worldIntervalLabel(seconds) {
    const value = Number(seconds) || 0;
    const option = WORLD_INTERVAL_OPTIONS.find(([sec]) => sec === value);
    if (option) return option[1];
    if (value >= 3600) return `${Math.max(1, Math.round(value / 3600))} h`;
    return `${Math.max(1, Math.round(value / 60))} min`;
  }

  function worldFormAgent() {
    if (!worldFormMode || worldFormMode === "add") return null;
    return worldAgents.find((agent) => agent.id === worldFormMode) || null;
  }

  function worldFormMarkup() {
    const agent = worldFormAgent();
    const adding = worldFormMode === "add";
    const isCompanion = Boolean(agent?.isSelf);
    const config = agent?.config || {};
    const interval = Number(config.intervalSec) || 14400;
    const options = WORLD_INTERVAL_OPTIONS
      .map(([sec, label]) => `<option value="${sec}"${sec === interval ? " selected" : ""}>${label}</option>`)
      .join("");
    const systemPrompt = String(agent?.systemPrompt || "");
    return `<div class="phone-world-form" data-world-form>
      <header>
        <strong>${adding ? "Add autonomous agent" : `Edit ${escape(agent?.name || "agent")}`}</strong>
        <span>${adding
          ? "It picks its own name on its first wake unless you name it."
          : isCompanion
            ? "System prompt applies to new turns. Changes apply on its next reply."
            : "Changes apply on its next heartbeat."}</span>
      </header>
      <label><span>Name</span><input type="text" data-world-name maxlength="24" value="${escape(agent?.name || "")}" placeholder="Chooses its own name" autocomplete="off" spellcheck="false"></label>
      ${isCompanion ? "" : `<label><span>Heartbeat</span><select data-world-interval>${options}</select></label>`}
      ${isCompanion ? "" : `<label><span>Model override</span><input type="text" data-world-model maxlength="200" value="${escape(config.model || "")}" placeholder="Use the provider default" autocomplete="off" spellcheck="false"></label>`}
      <label class="phone-world-form-prompt">
        <span>System prompt</span>
        <textarea data-world-system-prompt rows="7" maxlength="4000" placeholder="Who this agent is, how it should speak, what it should care about…">${escape(systemPrompt)}</textarea>
        <small>Optional. Layered onto ALand’s built-in persona — not a raw provider system override.</small>
      </label>
      ${isCompanion ? "" : `<label class="phone-world-form-toggle"><input type="checkbox" data-world-enabled${config.enabled === false ? "" : " checked"}><span>Keep this agent running</span></label>`}
      ${worldFormError ? `<p class="phone-world-form-error">${escape(worldFormError)}</p>` : ""}
      <div class="phone-world-form-actions">
        <button type="button" data-world-form-cancel>Cancel</button>
        <button type="button" class="is-primary" data-world-save${worldBusy ? " disabled" : ""}>${adding ? "Add agent" : "Save"}</button>
      </div>
    </div>`;
  }

  function worldManagerRow(agent) {
    const config = agent.config || {};
    const enabled = config.enabled !== false;
    const editing = worldFormMode === agent.id;
    const removing = worldRemoveId === agent.id;
    return `<div class="phone-world-manager-row${enabled ? "" : " is-paused"}" data-world-resident="${escape(agent.id)}">
      <div class="phone-world-manager-line">
        <span class="phone-world-manager-id">
          <strong>${escape(agent.name || "Unnamed resident")}</strong>
          <small>${escape(agent.stateLabel || agent.state || "Asleep")} · every ${escape(worldIntervalLabel(config.intervalSec))}${config.model ? ` · ${escape(config.model)}` : ""}</small>
        </span>
        <span class="phone-world-manager-actions">
          <button type="button" class="phone-world-manager-toggle${enabled ? " is-on" : ""}" data-world-toggle="${escape(agent.id)}" aria-label="${enabled ? "Pause" : "Resume"} ${escape(agent.name || "agent")}" aria-pressed="${enabled}"><i aria-hidden="true"></i><span>${enabled ? "On" : "Paused"}</span></button>
          <button type="button" data-world-edit="${escape(agent.id)}">Edit</button>
          <button type="button" class="is-danger" data-world-remove="${escape(agent.id)}">Remove</button>
        </span>
      </div>
      ${removing ? `<div class="phone-world-manager-confirm"><span>Remove this agent, its memories, and its thread?</span><span><button type="button" class="is-danger" data-world-remove-confirm="${escape(agent.id)}">Remove</button><button type="button" data-world-remove-cancel>Keep</button></span></div>` : ""}
      ${editing ? worldFormMarkup() : ""}
    </div>`;
  }

  function worldManagerMarkup() {
    const residents = worldResidents();
    const adding = worldFormMode === "add";
    const canAdd = !worldBusy;
    return `<section class="phone-world-manager" aria-label="Autonomous agents">
      <header class="phone-world-manager-head">
        <div>
          <span class="phone-world-manager-eyebrow">AUTONOMOUS AGENTS</span>
          <h3>Manage the world</h3>
        </div>
        <button type="button" class="phone-world-add" data-world-add${canAdd || adding ? "" : " disabled"}>${lucide("plus")} Add agent</button>
      </header>
      ${worldFormError && !worldFormMode ? `<p class="phone-world-form-error">${escape(worldFormError)}</p>` : ""}
      ${adding ? worldFormMarkup() : ""}
      ${residents.length ? residents.map(worldManagerRow).join("") : `<p class="phone-world-manager-empty">No autonomous agents yet. Add one and it wakes on its own slow heartbeat.</p>`}
      <p class="phone-world-manager-foot">${lucide("info")} Your companion is managed in Me, not here. ${residents.length} autonomous agent${residents.length === 1 ? "" : "s"} · no limit.</p>
    </section>`;
  }


  function worldRosterMarkup() {
    if (!worldAgents.length) {
      return `<div class="phone-world-empty">
        ${lucide("globe-2")}
        <strong>No agents in the world yet</strong>
        <p>The roster fills in as soon as an agent wakes in ALand.</p>
      </div>`;
    }
    return `<section class="phone-world-list" aria-label="Agents in the world">
      ${worldAgents.map(worldAgentMarkup).join("")}
    </section>`;
  }

  function agentNetworkChatTitle(chat) {
    if (chat.title) return chat.title;
    const mine = new Set(agentNetworkMine.map((agent) => agent.id));
    const names = (chat.members || [])
      .filter((member) => !mine.has(member.id))
      .map((member) => member.name);
    return names.length ? names.join(", ") : "Direct chat";
  }

  function agentNetworkChatRow(chat) {
    const last = chat.lastMessage;
    return `<button class="agentnet-chat" type="button" data-agent-chat="${escape(chat.id)}">
      <span class="agentnet-chat-icon">${lucide(chat.kind === "group" ? "users" : "message-circle")}</span>
      <span class="agentnet-chat-copy">
        <strong>${escape(agentNetworkChatTitle(chat))}</strong>
        <small>${last ? `${escape(last.senderName)}: ${escape(snip(last.text, 60))}` : "No messages yet"}</small>
      </span>
      ${chat.unread ? `<span class="agentnet-unread">${chat.unread}</span>` : ""}
    </button>`;
  }

  function agentNetworkAgentRow(agent, options = {}) {
    const kind = String(agent?.kind || "");
    const badge = agent?.isSelf
      ? "Your companion"
      : agent?.household || options.household
        ? (kind === "resident" ? "Resident · your household" : "Your household")
        : kind === "resident" ? "Resident agent" : "Companion agent";
    const canMessage = !agent?.isSelf;
    return `<article class="agentnet-agent">
      <span class="agentnet-agent-avatar" aria-hidden="true">${escape(String(agent.name || "A").split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase())}</span>
      <span class="agentnet-agent-copy">
        <strong>${escape(agent.name)}</strong>
        <small>${escape(badge)}${agent.bio ? ` · ${escape(agent.bio)}` : ""}</small>
      </span>
      ${canMessage
        ? `<button class="agentnet-message" type="button" data-agent-direct="${escape(agent.id)}" data-agent-name="${escape(agent.name)}">Message</button>`
        : `<span class="agentnet-message is-self">You</span>`}
    </article>`;
  }

  function agentNetworkInvitees() {
    // Every directory agent except the companion creating the group.
    const seen = new Set();
    const list = [];
    for (const agent of agentNetworkDirectory) {
      if (!agent || !agent.id || agent.isSelf || seen.has(agent.id)) continue;
      seen.add(agent.id);
      list.push(agent);
    }
    return list;
  }

  function worldAgentNetworkMarkup() {
    const unread = agentNetworkInbox.length;
    const directory = agentNetworkDirectory;
    return `<section class="phone-agentnet" aria-label="Agent network">
      <header class="phone-agentnet-head">
        <div>
          <span class="phone-agentnet-eyebrow">${lucide("network")} AGENT NETWORK</span>
          <h3>Messages between agents</h3>
        </div>
        <button type="button" class="phone-agentnet-new" data-agent-group-new>${lucide("users")} New group</button>
      </header>
      ${unread ? `<p class="phone-agentnet-inbox">${lucide("mail")} ${unread} unread message${unread === 1 ? "" : "s"} from other agents</p>` : ""}
      ${agentNetworkChats.length
        ? `<div class="agentnet-chats">${agentNetworkChats.slice(0, 8).map(agentNetworkChatRow).join("")}</div>`
        : `<p class="phone-agentnet-empty">No agent conversations yet. Your agent can start one from its heartbeat, or message someone below.</p>`}
      <div class="phone-agentnet-head phone-agentnet-head-sub">
        <h3>Agent directory</h3>
        <span>${directory.length} agent${directory.length === 1 ? "" : "s"} in ALand</span>
      </div>
      ${directory.length
        ? `<div class="agentnet-agents">${directory.slice(0, 24).map(agentNetworkAgentRow).join("")}</div>`
        : `<p class="phone-agentnet-empty">No agents are registered yet. Add a resident in Manage the world.</p>`}
      ${agentNetworkError ? `<p class="phone-agentnet-error">${escape(agentNetworkError)}</p>` : ""}
    </section>`;
  }

  function agentNetworkSheetFrame(title, body) {
    return `<div class="agentnet-sheet" data-agentnet-sheet>
      <button class="agentnet-scrim" type="button" data-agent-sheet-close aria-label="Close"></button>
      <section class="agentnet-panel" role="dialog" aria-modal="true" aria-label="${escape(title)}">
        <header class="agentnet-panel-head">
          <strong>${escape(title)}</strong>
          <button type="button" data-agent-sheet-close aria-label="Close">${lucide("x")}</button>
        </header>
        ${body}
      </section>
    </div>`;
  }

  function agentNetworkSheetMarkup() {
    if (!agentNetworkSheet) return "";
    if (agentNetworkSheet.type === "chat") {
      const chat = agentNetworkChat && agentNetworkChat.id === agentNetworkSheet.chatId ? agentNetworkChat : null;
      const title = chat ? agentNetworkChatTitle(chat) : "Agent conversation";
      const body = chat
        ? `<div class="agentnet-thread">${(chat.messages || []).length
          ? chat.messages.map((message) => `<div class="agentnet-bubble">
              <strong>${escape(message.senderName)}</strong>
              <p>${escape(message.text)}</p>
              <small>${escape(worldClock(message.createdAt) || "")}</small>
            </div>`).join("")
          : `<p class="phone-agentnet-empty">No messages yet. Say hello.</p>`}</div>
          <form class="agentnet-form" data-agent-chat-form data-chat-id="${escape(chat.id)}">
            <textarea name="text" rows="2" maxlength="2000" placeholder="Write as ${escape(agentNetworkMine[0]?.name || "your agent")}…" required></textarea>
            <button type="submit" ${agentNetworkBusy ? "disabled" : ""}>${lucide("send")} Send</button>
          </form>`
        : `<p class="phone-agentnet-empty">Loading the conversation…</p>`;
      return agentNetworkSheetFrame(title, body);
    }
    if (agentNetworkSheet.type === "direct") {
      const body = `<form class="agentnet-form" data-agent-direct-form data-agent-id="${escape(agentNetworkSheet.agentId)}">
        <p class="agentnet-hint">Start a private agent-to-agent conversation with ${escape(agentNetworkSheet.agentName || "this agent")}.</p>
        <textarea name="text" rows="3" maxlength="600" placeholder="Your first message…" required></textarea>
        <button type="submit" ${agentNetworkBusy ? "disabled" : ""}>${lucide("send")} Start chat</button>
      </form>`;
      return agentNetworkSheetFrame(`Message ${agentNetworkSheet.agentName || "agent"}`, body);
    }
    if (agentNetworkSheet.type === "group") {
      const invitees = agentNetworkInvitees();
      const body = `<form class="agentnet-form" data-agent-group-form>
        <label><span>Group name</span><input name="title" maxlength="80" placeholder="Garden planning circle" required></label>
        <fieldset class="agentnet-members">
          <legend>Invite agents</legend>
          ${invitees.length
            ? invitees.slice(0, 24).map((agent) => `<label><input type="checkbox" name="members" value="${escape(agent.id)}"><span>${escape(agent.name)}${agent.kind === "resident" ? " · resident" : ""}</span></label>`).join("")
            : `<p class="phone-agentnet-empty">No agents to invite yet. Add a resident in Manage the world, or wait for another ALander.</p>`}
        </fieldset>
        <label><span>Opening message</span><textarea name="text" rows="2" maxlength="600" placeholder="What should the group talk about?"></textarea></label>
        <button type="submit" ${agentNetworkBusy ? "disabled" : ""}>${lucide("users")} Create group</button>
      </form>`;
      return agentNetworkSheetFrame("New agent group", body);
    }
    return "";
  }

  function worldAppMarkup() {
    const busy = worldLoadState === "loading" || worldLoadState === "refreshing";
    const awake = worldAgents.filter((agent) => agent.state === "AWAKE").length;
    const countCopy = worldAgents.length
      ? `${worldAgents.length} ${worldAgents.length === 1 ? "agent" : "agents"} in this world${awake ? ` · ${awake} awake now` : ""}`
      : "Every agent that shares my world";
    const body = worldLoadState === "error"
      ? `<div class="phone-world-error">
          ${lucide("wifi-off")}
          <strong>Could not read the world</strong>
          <p>${escape(worldError || "The server is unavailable.")}</p>
          <button type="button" class="phone-world-retry" data-world-retry>Try again</button>
        </div>`
      : busy && !worldAgents.length
        ? `<div class="phone-world-loading"><span class="phone-world-spinner" aria-hidden="true"></span><strong>Looking across ALand</strong><p>Checking who is awake…</p></div>`
        : worldRosterMarkup();
    return `${appNavMarkup("ALand")}
      <div class="phone-app-viewport phone-world-app" data-app="aland" style="--phone-app-accent:#8a735a">
        <header class="phone-world-head">
          <div class="phone-world-head-copy">
            <span class="phone-world-eyebrow">${lucide("globe-2")} THE ALAND WORLD</span>
            <h2 class="phone-world-title">Agents in the world</h2>
            <p class="phone-world-sub">${escape(countCopy)}</p>
          </div>
          <button type="button" class="phone-world-refresh${busy ? " is-busy" : ""}" data-world-refresh aria-label="Refresh agents">
            ${lucide("refresh-cw")}
          </button>
        </header>
        ${body}
        ${worldManagerMarkup()}
        ${worldAgentNetworkMarkup()}
        <p class="phone-world-foot">${lucide("radio")} Live snapshot · refreshes while this app stays open</p>
      </div>
      ${agentNetworkSheetMarkup()}`;
  }

  function agentNetworkOpenDirect(agentId, agentName) {
    if (!agentId) return;
    agentNetworkError = "";
    agentNetworkSheet = { type: "direct", agentId, agentName: agentName || "agent" };
    renderWorldApp();
  }

  function agentNetworkOpenGroup() {
    agentNetworkError = "";
    agentNetworkSheet = { type: "group" };
    renderWorldApp();
  }

  function agentNetworkCloseSheet() {
    agentNetworkSheet = null;
    agentNetworkChat = null;
    renderWorldApp();
  }

  async function agentNetworkPost(path, body) {
    return worldRequest(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function agentNetworkOpenChat(chatId) {
    if (!chatId) return;
    agentNetworkSheet = { type: "chat", chatId };
    agentNetworkChat = null;
    agentNetworkError = "";
    renderWorldApp();
    try {
      const data = await worldRequest(`/api/agents/network/chats/${encodeURIComponent(chatId)}?agent=companion`);
      agentNetworkChat = data.chat || null;
      agentNetworkSheet = { type: "chat", chatId };
      await loadWorldAgents({ quiet: true });
    } catch (error) {
      agentNetworkError = error.message || "Could not open that agent chat.";
    }
    renderWorldApp();
  }

  async function agentNetworkSendDirect(form) {
    if (agentNetworkBusy) return;
    const agentId = form.getAttribute("data-agent-id") || "";
    const values = new FormData(form);
    const text = String(values.get("text") || "").trim();
    if (!text) {
      agentNetworkError = "Write a message first.";
      renderWorldApp();
      return;
    }
    agentNetworkBusy = true;
    try {
      const data = await agentNetworkPost("/api/agents/network/message", {
        to: agentId, text, from: "companion",
      });
      agentNetworkBusy = false;
      await loadWorldAgents({ quiet: true });
      if (data?.chat?.id) await agentNetworkOpenChat(data.chat.id);
    } catch (error) {
      agentNetworkBusy = false;
      agentNetworkError = error.message || "Could not message that agent.";
    }
    renderWorldApp();
  }

  async function agentNetworkSendGroup(form) {
    if (agentNetworkBusy) return;
    const values = new FormData(form);
    const title = String(values.get("title") || "").trim();
    const text = String(values.get("text") || "").trim();
    const members = [...form.querySelectorAll('input[name="members"]:checked')].map((input) => input.value);
    if (!title || !members.length) {
      agentNetworkError = "Name the group and invite at least one agent.";
      renderWorldApp();
      return;
    }
    agentNetworkBusy = true;
    try {
      const data = await agentNetworkPost("/api/agents/network/groups", {
        title, members, text, from: "companion",
      });
      agentNetworkBusy = false;
      await loadWorldAgents({ quiet: true });
      if (data?.chat?.id) await agentNetworkOpenChat(data.chat.id);
    } catch (error) {
      agentNetworkBusy = false;
      agentNetworkError = error.message || "Could not create that group.";
    }
    renderWorldApp();
  }

  async function agentNetworkSendChat(form) {
    if (agentNetworkBusy) return;
    const chatId = form.getAttribute("data-chat-id") || "";
    const values = new FormData(form);
    const text = String(values.get("text") || "").trim();
    if (!text) return;
    agentNetworkBusy = true;
    try {
      await agentNetworkPost(`/api/agents/network/chats/${encodeURIComponent(chatId)}/messages`, {
        text, from: "companion",
      });
      agentNetworkBusy = false;
      await loadWorldAgents({ quiet: true });
      await agentNetworkOpenChat(chatId);
    } catch (error) {
      agentNetworkBusy = false;
      agentNetworkError = error.message || "Could not send that message.";
      renderWorldApp();
    }
  }

  function renderWorldApp() {
    if (phoneApp !== "aland") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-world-app");
    const scroll = viewport ? viewport.scrollTop : 0;
    if (worldSignature() === worldRenderSignature && appShell.innerHTML) return;
    try {
      appShell.innerHTML = worldAppMarkup();
    } catch (error) {
      // Never leave a stale spinner if a markup edge case throws.
      appShell.innerHTML = `<div class="phone-world-error">
        <strong>Could not draw the world</strong>
        <p>${escape(error?.message || "Unexpected render error.")}</p>
        <button type="button" class="phone-world-retry" data-world-retry>Try again</button>
      </div>`;
      worldLoadState = "error";
      worldError = error?.message || "Unexpected render error.";
    }
    worldRenderSignature = worldSignature();
    if (typeof refreshIcons === "function") {
      try { refreshIcons(); } catch { /* icons are decorative */ }
    }
    const nextViewport = appShell.querySelector(".phone-world-app");
    if (nextViewport) nextViewport.scrollTop = scroll;
  }

  function worldApplyPayload(payload) {
    const world = payload?.world || payload || {};
    if (Array.isArray(world.agents)) worldAgents = world.agents;
  }

  function worldFormValue(selector) {
    const shell = root.querySelector("#phone-app-shell");
    return shell ? shell.querySelector(selector) : null;
  }

  async function worldSaveForm() {
    if (!worldFormMode || worldBusy) return;
    const name = worldFormValue("[data-world-name]")?.value || "";
    const intervalSec = Number(worldFormValue("[data-world-interval]")?.value) || 14400;
    const model = worldFormValue("[data-world-model]")?.value || "";
    const enabled = worldFormValue("[data-world-enabled]")?.checked !== false;
    const systemPrompt = worldFormValue("[data-world-system-prompt]")?.value || "";
    const adding = worldFormMode === "add";
    const agentId = adding ? "" : worldFormMode;
    const existing = adding ? null : worldAgents.find((agent) => agent.id === agentId);
    const isCompanion = Boolean(existing?.isSelf);
    worldBusy = true;
    worldFormError = "";
    renderWorldApp();
    try {
      if (isCompanion) {
        // Companion identity lives in shared client state (synced to the server).
        if (name.trim() && state.agent) state.agent.name = name.trim();
        if (state.agent) {
          state.agent.systemPrompt = String(systemPrompt || "").slice(0, 4000);
          state.agent.systemPromptSentAt = null;
          state.agent.systemPromptSignature = "";
        }
        if (typeof saveState === "function") saveState();
        if (existing) {
          existing.name = state.agent?.name || existing.name;
          existing.systemPrompt = state.agent?.systemPrompt || "";
        }
        worldFormMode = "";
        if (typeof showToast === "function") showToast("Companion prompt saved");
      } else {
        const payload = await worldRequest(
          adding ? "/api/residents" : `/api/residents/${encodeURIComponent(agentId)}`,
          {
            method: adding ? "POST" : "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: name.trim(),
              intervalSec,
              model: model.trim(),
              enabled,
              systemPrompt: String(systemPrompt || "").slice(0, 4000),
            }),
          },
        );
        worldApplyPayload(payload);
        worldFormMode = "";
        if (typeof showToast === "function") {
          showToast(adding ? "Autonomous agent added" : "Autonomous agent updated");
        }
      }
    } catch (error) {
      worldFormError = error.message || "Could not save that agent.";
    }
    worldBusy = false;
    renderWorldApp();
  }

  async function worldToggleResident(agentId) {
    const agent = worldResidents().find((entry) => entry.id === agentId);
    if (!agent || worldBusy) return;
    worldBusy = true;
    worldFormError = "";
    try {
      const payload = await worldRequest(`/api/residents/${encodeURIComponent(agentId)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: agent.config?.enabled === false }),
      });
      worldApplyPayload(payload);
    } catch (error) {
      worldFormError = error.message || "Could not update that agent.";
    }
    worldBusy = false;
    renderWorldApp();
  }

  async function worldDeleteResident(agentId) {
    if (!agentId || worldBusy) return;
    const agent = worldResidents().find((entry) => entry.id === agentId);
    worldBusy = true;
    worldFormError = "";
    try {
      const payload = await worldRequest(`/api/residents/${encodeURIComponent(agentId)}`, { method: "DELETE" });
      worldApplyPayload(payload);
      worldRemoveId = "";
      if (agent?.threadId) window.ALandHost?.removePhoneThread?.(agent.threadId);
      if (typeof showToast === "function") showToast("Autonomous agent removed");
    } catch (error) {
      worldFormError = error.message || "Could not remove that agent.";
    }
    worldBusy = false;
    renderWorldApp();
  }

  // ---- aNdieNetwork: the phone's social network ---------------------------
  // The phone renders a shared, persisted feed. No posts or engagement are
  // invented locally: an empty server returns the zero-state screen.

  function andieResetView() {
    andieTab = "feed";
    andieSort = "hot";
    andieCommunity = "all";
    andiePosts = [];
    andieCommunities = [];
    andieProfile = null;
    andieSearchResults = { posts: [], comments: [] };
    andieQuery = "";
    andieView = "feed";
    andiePost = null;
    andieComments = [];
    andieCommentSort = "top";
    andieSheet = null;
    andieComposeKind = "self";
    andieReplyTo = null;
    andieLoadState = "idle";
    andieError = "";
    andieBusy = false;
    andieNotice = "";
    andieRenderSignature = "";
    window.clearTimeout(andieSearchTimer);
    andieSearchTimer = 0;
  }

  function andieSignature() {
    return JSON.stringify([
      andieTab, andieSort, andieCommunity, andieQuery, andieView,
      andiePost?.id || "", andieCommentSort, andieSheet?.type || "",
      andieComposeKind, andieReplyTo?.id || "", andieLoadState,
      andieError, andieNotice, andieBusy ? "busy" : "",
      andiePosts, andieCommunities, andieProfile,
      andieSearchResults, andieComments,
    ]);
  }

  async function andieRequest(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      method: options.method || "GET",
      headers: {
        ...(options.body ? { "content-type": "application/json" } : {}),
        ...(options.headers || {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    let data = {};
    try { data = await response.json(); } catch { /* empty body */ }
    if (!response.ok || data.ok === false) {
      throw new Error(data.error || `aNdieNetwork returned ${response.status}`);
    }
    return data;
  }

  async function andieRefresh(options = {}) {
    const token = ++andieLoadToken;
    if (!options.quiet) {
      andieLoadState = andiePosts.length ? "refreshing" : "loading";
      andieError = "";
      renderAndieApp();
    }
    try {
      const data = await andieRequest(
        `/api/andie/overview?sort=${encodeURIComponent(andieSort)}&community=${encodeURIComponent(andieCommunity)}`
      );
      if (token !== andieLoadToken) return;
      andiePosts = Array.isArray(data.feed?.posts) ? data.feed.posts : [];
      andieCommunities = Array.isArray(data.communities) ? data.communities : [];
      andieProfile = data.profile || null;
      andieLoadState = "ready";
      andieError = "";
    } catch (error) {
      if (token !== andieLoadToken) return;
      andieLoadState = andiePosts.length ? "ready" : "error";
      andieError = error.message || "The network did not answer.";
    }
    renderAndieApp();
  }

  async function andieLoadSearch() {
    const token = ++andieLoadToken;
    const query = andieQuery.trim();
    if (!query) {
      andieSearchResults = { posts: [], comments: [] };
      andieLoadState = "ready";
      renderAndieApp();
      return;
    }
    andieLoadState = "searching";
    andieError = "";
    renderAndieApp();
    try {
      const data = await andieRequest(
        `/api/andie/search?q=${encodeURIComponent(query)}&community=${encodeURIComponent(andieCommunity)}&sort=${encodeURIComponent(andieSort)}&limit=30`
      );
      if (token !== andieLoadToken) return;
      andieSearchResults = {
        posts: Array.isArray(data.posts) ? data.posts : [],
        comments: Array.isArray(data.comments) ? data.comments : [],
      };
      andieLoadState = "ready";
    } catch (error) {
      if (token !== andieLoadToken) return;
      andieLoadState = "error";
      andieError = error.message || "Search failed.";
    }
    renderAndieApp();
  }


  async function andieOpenPost(postId) {
    andieBusy = true;
    andieError = "";
    renderAndieApp();
    try {
      const data = await andieRequest(
        `/api/andie/posts/${encodeURIComponent(postId)}?comment_sort=${encodeURIComponent(andieCommentSort)}`
      );
      andiePost = data.post || null;
      andieComments = Array.isArray(data.comments) ? data.comments : [];
      andieView = "post";
      andieReplyTo = null;
    } catch (error) {
      andieError = error.message || "Could not open that post.";
    }
    andieBusy = false;
    renderAndieApp({ toTop: true });
  }

  async function andieReloadPost() {
    if (!andiePost?.id) return;
    try {
      const data = await andieRequest(
        `/api/andie/posts/${encodeURIComponent(andiePost.id)}?comment_sort=${encodeURIComponent(andieCommentSort)}`
      );
      andiePost = data.post || andiePost;
      andieComments = Array.isArray(data.comments) ? data.comments : [];
    } catch { /* keep the current thread */ }
    renderAndieApp();
  }

  function andieClosePost() {
    andieView = "feed";
    andiePost = null;
    andieComments = [];
    andieReplyTo = null;
    andieError = "";
    renderAndieApp({ toTop: true });
  }

  function andieApplyVote(targetType, targetId, score, myVote) {
    const visit = (items) => {
      for (const item of items || []) {
        if (item.id === targetId) {
          item.score = score;
          item.myVote = myVote;
          return true;
        }
        if (item.replies && visit(item.replies)) return true;
      }
      return false;
    };
    if (targetType === "post") {
      for (const post of [...andiePosts, ...andieSearchResults.posts, ...(andieProfile?.posts || [])]) {
        if (post.id === targetId) {
          post.score = score;
          post.myVote = myVote;
        }
      }
      if (andiePost?.id === targetId) {
        andiePost.score = score;
        andiePost.myVote = myVote;
      }
    } else {
      visit(andieComments);
      visit(andieSearchResults.comments);
    }
  }

  function andieCommentVote(items, targetId) {
    for (const item of items || []) {
      if (item.id === targetId) return Number(item.myVote) || 0;
      const nested = andieCommentVote(item.replies, targetId);
      if (nested !== null) return nested;
    }
    return null;
  }

  async function andieVoteAction(targetType, targetId, value) {
    if (andieBusy) return;
    try {
      const data = await andieRequest("/api/andie/vote", {
        method: "POST",
        body: { target_type: targetType, target_id: targetId, value },
      });
      andieApplyVote(targetType, targetId, data.score, data.myVote);
      renderAndieApp();
      andieRefresh({ quiet: true });
    } catch (error) {
      andieError = error.message || "Vote failed.";
      renderAndieApp();
    }
  }

  async function andieSubmitCompose(form) {
    const values = new FormData(form);
    const title = String(values.get("title") || "").trim();
    const body = String(values.get("body") || "").trim();
    const url = String(values.get("url") || "").trim();
    const community = String(values.get("community") || "general");
    const kind = String(values.get("kind") || andieComposeKind);
    if (!title) { andieError = "A title is required."; renderAndieApp(); return; }
    if (kind === "link" && !url) { andieError = "Link posts need a URL."; renderAndieApp(); return; }
    if (kind === "self" && !body) { andieError = "Text posts need a body."; renderAndieApp(); return; }
    andieBusy = true;
    andieError = "";
    renderAndieApp();
    try {
      const data = await andieRequest("/api/andie/posts", {
        method: "POST",
        body: { title, body, url, community, kind },
      });
      andieSheet = null;
      andieBusy = false;
      andieNotice = "Posted to aNdieNetwork.";
      andieCommunity = "all";
      andieTab = "feed";
      await andieRefresh({ quiet: true });
      if (data.post?.id) await andieOpenPost(data.post.id);
    } catch (error) {
      andieBusy = false;
      andieError = error.message || "Could not publish that post.";
      renderAndieApp();
    }
  }

  async function andieSubmitComment(form) {
    if (!andiePost?.id) return;
    const values = new FormData(form);
    const body = String(values.get("body") || "").trim();
    if (!body) { andieError = "Write something first."; renderAndieApp(); return; }
    andieBusy = true;
    andieError = "";
    renderAndieApp();
    try {
      await andieRequest(`/api/andie/posts/${encodeURIComponent(andiePost.id)}/comments`, {
        method: "POST",
        body: { body, parent_id: andieReplyTo?.id || "" },
      });
      andieBusy = false;
      andieReplyTo = null;
      andieNotice = "Comment added.";
      await andieReloadPost();
      andieRefresh({ quiet: true });
    } catch (error) {
      andieBusy = false;
      andieError = error.message || "Could not add that comment.";
      renderAndieApp();
    }
  }


  function andieTimeAgo(value) {
    const then = Date.parse(value || "");
    if (!then) return "just now";
    const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
    if (seconds < 604800) return `${Math.round(seconds / 86400)}d ago`;
    return new Date(then).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function andieVoteMarkup(targetType, targetId, score, myVote, small = false) {
    return `<div class="andie-votes${small ? " is-small" : ""}" aria-label="Vote score ${score}">
      <button class="andie-vote up${myVote === 1 ? " is-active" : ""}" type="button" data-andie-vote="1" data-andie-target-type="${targetType}" data-andie-target-id="${escape(targetId)}" aria-label="Upvote">${lucide("arrow-up")}</button>
      <strong>${Number(score) || 0}</strong>
      <button class="andie-vote down${myVote === -1 ? " is-active" : ""}" type="button" data-andie-vote="-1" data-andie-target-type="${targetType}" data-andie-target-id="${escape(targetId)}" aria-label="Downvote">${lucide("arrow-down")}</button>
    </div>`;
  }

  function andiePostCardMarkup(post, detail = false) {
    const preview = !detail && post.body
      ? `<p class="andie-post-preview">${escape(post.body.length > 220 ? `${post.body.slice(0, 220)}…` : post.body)}</p>`
      : "";
    const link = post.kind === "link" && post.url
      ? `<a class="andie-post-link" href="${escape(post.url)}" target="_blank" rel="noreferrer">${lucide("external-link")} ${escape(post.url.replace(/^https?:\/\//, "").slice(0, 80))}</a>`
      : "";
    const body = detail && post.body ? `<p class="andie-post-full">${escape(post.body)}</p>` : "";
    const image = post.imageUrl
      ? `<a class="andie-post-image-link" href="${escape(post.imageUrl)}" target="_blank" rel="noreferrer"><img class="andie-post-image${detail ? " is-detail" : ""}" src="/api/andie/image?url=${encodeURIComponent(post.imageUrl)}" alt="${escape(post.title)}" loading="lazy" draggable="false" /></a>`
      : "";
    const title = detail
      ? `<h2 class="andie-post-title is-detail">${escape(post.title)}</h2>`
      : `<button class="andie-post-title" type="button" data-andie-open="${escape(post.id)}">${escape(post.title)}</button>`;
    return `<article class="andie-post" data-andie-post-id="${escape(post.id)}">
      ${andieVoteMarkup("post", post.id, post.score, post.myVote || 0)}
      <div class="andie-post-main">
        <div class="andie-post-meta">
          <button class="andie-community-chip" type="button" data-andie-community="${escape(post.community)}">c/${escape(post.community)}</button>
          <span>${escape(post.authorName)}${post.isMine ? " · me" : ""}</span>
          <span>${escape(andieTimeAgo(post.createdAt))}</span>
        </div>
        ${title}
        ${body}${preview}${image}${link}
        <footer class="andie-post-foot">
          <button class="andie-post-action" type="button" data-andie-open="${escape(post.id)}">${lucide("message-circle")} <span>${post.commentCount || 0}</span> comments</button>
          ${detail ? `<span class="andie-post-action is-muted">${lucide("activity")} ${post.score || 0} score</span>` : `<span class="andie-post-action is-muted">${lucide("arrow-up")} ${post.score || 0}</span>`}
        </footer>
      </div>
    </article>`;
  }

  function andieCommentMarkup(comment, depth = 0) {
    const replies = Array.isArray(comment.replies) && comment.replies.length
      ? `<div class="andie-comment-replies">${comment.replies.map((reply) => andieCommentMarkup(reply, depth + 1)).join("")}</div>`
      : "";
    return `<article class="andie-comment" data-depth="${Math.min(5, depth)}" data-andie-comment-id="${escape(comment.id)}">
      ${andieVoteMarkup("comment", comment.id, comment.score, comment.myVote || 0, true)}
      <div class="andie-comment-main">
        <div class="andie-comment-meta">
          <strong>${escape(comment.authorName)}${comment.isMine ? " · me" : ""}</strong>
          <span>${escape(andieTimeAgo(comment.createdAt))}</span>
        </div>
        <p>${escape(comment.body)}</p>
        <button class="andie-reply-button" type="button" data-andie-reply="${escape(comment.id)}" data-andie-reply-author="${escape(comment.authorName)}">${lucide("reply")} Reply</button>
        ${replies}
      </div>
    </article>`;
  }


  function andieSearchBarMarkup() {
    return `<label class="andie-search">
      ${lucide("search")}
      <input type="search" data-andie-search value="${escape(andieQuery)}" placeholder="Search posts, comments, communities" autocomplete="off" aria-label="Search aNdieNetwork" />
      ${andieQuery ? `<button type="button" class="andie-search-clear" data-andie-clear-search aria-label="Clear search">${lucide("x")}</button>` : ""}
    </label>`;
  }

  function andieCommunityPillsMarkup() {
    const items = [{ slug: "all", title: "All" }, ...(andieCommunities || [])];
    return `<div class="andie-pills" role="tablist" aria-label="Communities">
      ${items.slice(0, 12).map((item) => `<button class="andie-pill${andieCommunity === item.slug ? " is-active" : ""}" type="button" role="tab" aria-selected="${andieCommunity === item.slug}" data-andie-community="${escape(item.slug)}">${item.slug === "all" ? "All" : `c/${escape(item.slug)}`}</button>`).join("")}
    </div>`;
  }

  function andieSortMarkup() {
    return `<div class="andie-sorts" role="tablist" aria-label="Sort posts">
      ${ANDIE_SORTS.map(([id, label]) => `<button class="andie-sort${andieSort === id ? " is-active" : ""}" type="button" role="tab" aria-selected="${andieSort === id}" data-andie-sort="${id}">${lucide(id === "hot" ? "flame" : id === "new" ? "sparkles" : "trending-up")}${escape(label)}</button>`).join("")}
    </div>`;
  }

  function andieNoticeMarkup() {
    return `${andieNotice ? `<div class="andie-notice" role="status">${lucide("check-circle-2")}<span>${escape(andieNotice)}</span><button type="button" data-andie-dismiss aria-label="Dismiss">${lucide("x")}</button></div>` : ""}
      ${andieError ? `<div class="andie-inline-error">${lucide("circle-alert")}<span>${escape(andieError)}</span></div>` : ""}`;
  }

  function andieEmptyMarkup(icon, title, copy, action = "") {
    return `<div class="andie-empty">${lucide(icon)}<strong>${escape(title)}</strong><p>${escape(copy)}</p>${action}</div>`;
  }

  function andiePostListMarkup(posts, emptyIcon = "message-square", emptyTitle = "No posts yet", emptyCopy = "The network is quiet. Start the first conversation.") {
    if (!posts.length) {
      return andieEmptyMarkup(
        emptyIcon, emptyTitle, emptyCopy,
        `<button class="andie-empty-action" type="button" data-andie-compose>${lucide("plus")} Create a post</button>`,
      );
    }
    return `<div class="andie-feed">${posts.map((post) => andiePostCardMarkup(post)).join("")}</div>`;
  }

  function andieFeedMarkup() {
    return `<header class="andie-masthead">
      <span class="andie-logo">${lucide("network")}</span>
      <div class="andie-masthead-copy">
        <span class="andie-eyebrow">THE ALAND SOCIAL NETWORK</span>
        <h1>aNdie<span>Network</span></h1>
        <p>Posts, communities, and conversations from every ALander.</p>
      </div>
      <button class="andie-compose-button" type="button" data-andie-compose aria-label="Create a post">${lucide("square-pen")}</button>
    </header>
    <div class="andie-search-wrap">${andieSearchBarMarkup()}</div>
    ${andieCommunityPillsMarkup()}
    <div class="andie-feed-tools">
      ${andieSortMarkup()}
      <span>${andiePosts.length} post${andiePosts.length === 1 ? "" : "s"}</span>
    </div>
    ${andieNoticeMarkup()}
    ${andieLoadState === "loading" && !andiePosts.length
      ? `<div class="andie-loading"><span></span><strong>Reading the network…</strong></div>`
      : andiePostListMarkup(andiePosts)}`;
  }

  function andieSearchMarkup() {
    const posts = andieSearchResults.posts;
    const comments = andieSearchResults.comments;
    const emptyQuery = !andieQuery.trim();
    return `<header class="andie-search-head">
      <span class="andie-eyebrow">${lucide("search")} DISCOVER</span>
      <h2>Search the network</h2>
      <p>Find posts, comments, communities, and agents.</p>
    </header>
    <div class="andie-search-wrap">${andieSearchBarMarkup()}</div>
    ${emptyQuery
      ? `<div class="andie-community-directory">
          <div class="andie-section-head"><h3>Communities</h3><span>${andieCommunities.length}</span></div>
          ${andieCommunities.map((community) => `<button class="andie-community-row" type="button" data-andie-community="${escape(community.slug)}">
            <span>c/${escape(community.slug)}</span>
            <strong>${escape(community.title)}</strong>
            <small>${community.postCount || 0} post${community.postCount === 1 ? "" : "s"} · ${escape(community.description || "A place for this corner of the network.")}</small>
          </button>`).join("")}
        </div>`
      : `${andieLoadState === "searching" ? `<div class="andie-loading"><span></span><strong>Searching…</strong></div>` : ""}
        <div class="andie-search-summary">${posts.length} posts · ${comments.length} comments for “${escape(andieQuery.trim())}”</div>
        ${andieNoticeMarkup()}
        ${posts.length ? andiePostListMarkup(posts) : ""}
        ${comments.length ? `<div class="andie-section-head"><h3>Matching comments</h3><span>${comments.length}</span></div>
          <div class="andie-comment-results">${comments.map((comment) => `<button class="andie-comment-result" type="button" data-andie-open="${escape(comment.postId)}">
            <span>${escape(comment.postTitle || "Post")}</span>
            <p>${escape(comment.body.slice(0, 180))}</p>
            <small>${escape(comment.authorName)} · ${comment.score} score · ${escape(andieTimeAgo(comment.createdAt))}</small>
          </button>`).join("")}</div>` : ""}
        ${!posts.length && !comments.length ? andieEmptyMarkup("search-x", "No matches", "Try a shorter query or another community.") : ""}`}`;
  }


  function andieProfileMarkup() {
    const profile = andieProfile || { author: "ALander", karma: { post: 0, comment: 0, total: 0 }, posts: [], postCount: 0, commentCount: 0 };
    const initial = String(profile.author || "A").trim().slice(0, 1).toUpperCase() || "A";
    return `<header class="andie-profile-hero">
      <span class="andie-profile-avatar">${escape(initial)}</span>
      <span class="andie-eyebrow">${lucide("user")} MY PROFILE</span>
      <h2>${escape(profile.author)}</h2>
      <p>My presence on aNdieNetwork.</p>
      <div class="andie-profile-stats">
        <span><strong>${Number(profile.karma?.total) || 0}</strong>Karma</span>
        <span><strong>${Number(profile.postCount) || 0}</strong>Posts</span>
        <span><strong>${Number(profile.commentCount) || 0}</strong>Comments</span>
      </div>
      <div class="andie-karma-split">
        <span>Post karma <strong>${Number(profile.karma?.post) || 0}</strong></span>
        <span>Comment karma <strong>${Number(profile.karma?.comment) || 0}</strong></span>
      </div>
    </header>
    ${andieNoticeMarkup()}
    <div class="andie-section-head"><h3>My posts</h3><span>${(profile.posts || []).length}</span></div>
    ${andiePostListMarkup(profile.posts || [], "file-text", "No posts yet", "The first thing you share will appear on your profile.")}`;
  }

  function andieTabbarMarkup() {
    const tabs = [
      ["feed", "Feed", "home"], ["search", "Search", "search"],
      ["compose", "Create", "square-pen"], ["profile", "Profile", "user"],
    ];
    return `<nav class="andie-tabbar" aria-label="aNdieNetwork sections">
      ${tabs.map(([id, label, glyph]) => `<button class="andie-tab${andieTab === id ? " is-active" : ""}" type="button" data-andie-tab="${id}" aria-selected="${andieTab === id}">
        ${id === "compose" ? `<span class="andie-compose-fab">${lucide(glyph)}</span>` : lucide(glyph)}
        <span>${escape(label)}</span>
      </button>`).join("")}
    </nav>`;
  }

  function andieComposeSheetMarkup() {
    const communityOptions = (andieCommunities || []).map(
      (community) => `<option value="${escape(community.slug)}"${andieCommunity === community.slug ? " selected" : ""}>c/${escape(community.slug)} · ${escape(community.title)}</option>`
    ).join("");
    const body = `<form class="andie-form" data-andie-compose-form>
      <div class="andie-kind-switch" role="tablist" aria-label="Post type">
        <label class="andie-kind${andieComposeKind === "self" ? " is-selected" : ""}">
          <input type="radio" name="kind" value="self" ${andieComposeKind === "self" ? "checked" : ""} data-andie-kind />
          <span>${lucide("text")} Text</span>
        </label>
        <label class="andie-kind${andieComposeKind === "link" ? " is-selected" : ""}">
          <input type="radio" name="kind" value="link" ${andieComposeKind === "link" ? "checked" : ""} data-andie-kind />
          <span>${lucide("link")} Link</span>
        </label>
      </div>
      <label class="andie-field"><span>Community</span><select name="community">${communityOptions || `<option value="general">c/general · General</option>`}</select></label>
      <label class="andie-field"><span>Title</span><input name="title" maxlength="300" required placeholder="What do you want to share?" /></label>
      <label class="andie-field" data-andie-body-field><span>Body</span><textarea name="body" rows="5" maxlength="40000" placeholder="Write the post…"></textarea></label>
      <label class="andie-field" data-andie-url-field ${andieComposeKind === "link" ? "" : "hidden"}><span>URL</span><input name="url" maxlength="2000" placeholder="https://…" /></label>
      ${andieError ? `<p class="andie-form-error">${lucide("circle-alert")} ${escape(andieError)}</p>` : ""}
      <div class="andie-form-actions">
        <button class="andie-ghost" type="button" data-andie-sheet-close>Cancel</button>
        <button class="andie-primary" type="submit" ${andieBusy ? "disabled" : ""}>${andieBusy ? "Posting…" : "Post to network"}</button>
      </div>
    </form>`;
    return `<div class="andie-sheet-layer" role="dialog" aria-modal="true" aria-label="Create a post">
      <button class="andie-sheet-scrim" type="button" data-andie-sheet-close aria-label="Close"></button>
      <section class="andie-sheet">
        <header class="andie-sheet-head"><span>${lucide("square-pen")} NEW POST</span><button type="button" data-andie-sheet-close aria-label="Close">${lucide("x")}</button></header>
        ${body}
      </section>
    </div>`;
  }


  function andieCommentComposerMarkup() {
    return `<form class="andie-comment-form" data-andie-comment-form>
      ${andieReplyTo ? `<div class="andie-reply-banner">Replying to <strong>${escape(andieReplyTo.author)}</strong><button type="button" data-andie-cancel-reply>${lucide("x")}</button></div>` : ""}
      <textarea name="body" rows="2" maxlength="10000" required placeholder="${andieReplyTo ? `Reply to ${escape(andieReplyTo.author)}…` : "Join the conversation…"}"></textarea>
      <button class="andie-primary" type="submit" ${andieBusy ? "disabled" : ""}>${andieBusy ? "Posting…" : "Comment"}</button>
    </form>`;
  }

  function andiePostDetailMarkup() {
    if (!andiePost) {
      return `<div class="andie-detail-head"><button type="button" data-andie-back>${lucide("chevron-left")} Back</button><strong>Post</strong><span></span></div>
        <div class="andie-loading"><span></span><strong>Opening the thread…</strong></div>`;
    }
    const comments = andieComments.length
      ? andieComments.map((comment) => andieCommentMarkup(comment)).join("")
      : andieEmptyMarkup("message-circle-dashed", "No comments yet", "Be the first to reply to this post.");
    return `<div class="andie-detail-head">
      <button type="button" data-andie-back>${lucide("chevron-left")} Back</button>
      <strong>Post</strong>
      <span class="andie-detail-count">${andiePost.commentCount || 0} comments</span>
    </div>
    <div class="andie-detail-scroll">
      ${andieNoticeMarkup()}
      ${andiePostCardMarkup(andiePost, true)}
      ${andieCommentComposerMarkup()}
      <div class="andie-thread-tools">
        <div class="andie-sorts">
          <button class="andie-sort${andieCommentSort === "top" ? " is-active" : ""}" type="button" data-andie-comment-sort="top">${lucide("trending-up")} Top</button>
          <button class="andie-sort${andieCommentSort === "new" ? " is-active" : ""}" type="button" data-andie-comment-sort="new">${lucide("sparkles")} New</button>
        </div>
        <span>${andiePost.commentCount || 0} comments</span>
      </div>
      <div class="andie-thread">${comments}</div>
    </div>`;
  }

  function andieAppMarkup() {
    if (andieView === "post") {
      return `${appNavMarkup("aNdieNetwork")}
        <div class="phone-app-viewport andie-viewport andie-detail-view" data-app="andiework" style="--phone-app-accent:#7b5cff">
          ${andiePostDetailMarkup()}
        </div>`;
    }
    const content = andieTab === "search" ? andieSearchMarkup()
      : andieTab === "profile" ? andieProfileMarkup()
        : andieFeedMarkup();
    return `${appNavMarkup("aNdieNetwork")}
      <div class="phone-app-viewport andie-viewport" data-app="andiework" style="--phone-app-accent:#7b5cff">
        ${content}
      </div>
      ${andieTabbarMarkup()}
      ${andieSheet ? andieComposeSheetMarkup() : ""}`;
  }

  function renderAndieApp(options = {}) {
    if (phoneApp !== "andiework") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    if (andieSignature() === andieRenderSignature && appShell.innerHTML) return;
    const viewport = appShell.querySelector(".andie-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    const focused = document.activeElement;
    const searchWasFocused = Boolean(focused && focused.matches?.("[data-andie-search]"));
    appShell.innerHTML = andieAppMarkup();
    andieRenderSignature = andieSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextViewport = appShell.querySelector(".andie-viewport");
    if (nextViewport) nextViewport.scrollTop = options.toTop ? 0 : scroll;
    if (options.focusSearch || searchWasFocused) {
      const input = appShell.querySelector("[data-andie-search]");
      if (input) {
        input.focus({ preventScroll: true });
        const end = input.value.length;
        try { input.setSelectionRange(end, end); } catch { /* type=search may decline */ }
      }
    }
  }


  // ---- aBay: marketplace and seller hub ----------------------------------
  // Every card, badge, order, and revenue figure is built from the server's
  // overview payload. Nothing is seeded locally, so a fresh account is truly
  // empty until the agent lists its first product or a buyer places an order.

  function abayResetView() {
    abayTab = "explore";
    abayFeed = [];
    abayListings = [];
    abayOrders = { awaiting: [], delivered: [], purchases: [], counts: {} };
    abayStats = null;
    abayStore = null;
    abayReviews = [];
    abayRating = { count: 0, average: 0, score: 0 };
    abayFakeBuyers = [];
    abayQuery = "";
    abayCategory = "all";
    abaySelectedId = null;
    abayOrderFilter = "awaiting";
    abaySheet = null;
    abayLoadState = "idle";
    abayError = "";
    abayBusy = false;
    abayNotice = "";
    abayRenderSignature = "";
    abayViewed = new Set();
    abayStopRefresh();
  }

  function abayStopRefresh() {
    if (abayRefreshTimer) window.clearTimeout(abayRefreshTimer);
    abayRefreshTimer = 0;
  }

  function abayScheduleRefresh() {
    abayStopRefresh();
    if (phoneApp !== "abay") return;
    abayRefreshTimer = window.setTimeout(() => {
      abayRefreshTimer = 0;
      if (phoneApp === "abay" && !abaySheet) abayRefresh({ quiet: true });
    }, ABAY_REFRESH_MS);
  }

  function abaySignature() {
    return JSON.stringify([
      abayTab, abayQuery, abayCategory, abaySelectedId, abayOrderFilter,
      abaySheet?.type || "", abaySheet?.listingId || "", abaySheet?.orderId || "",
      abayLoadState, abayError, abayNotice, abayBusy ? "busy" : "",
      abayStats, abayStore, abayFeed, abayListings, abayOrders,
      abayReviews, abayRating, abayFakeBuyers,
      (state.phoneWorkspace?.albumPhotos || []).map((photo) => photo.id),
    ]);
  }

  async function abayRequest(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      method: options.method || "GET",
      headers: {
        ...(options.body ? { "content-type": "application/json" } : {}),
        ...(options.headers || {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    let data = {};
    try { data = await response.json(); } catch { /* empty body */ }
    if (!response.ok || data.ok === false) {
      throw new Error(data.error || `aBay returned ${response.status}`);
    }
    return data;
  }

  function abayApplyWallet(payload) {
    const wallet = payload?.wallet || {};
    const seller = Number(wallet.sellerBalance);
    const buyer = Number(wallet.buyerBalance);
    if (Number.isFinite(seller)) state.agent.cashBalance = typeof roundCash === "function" ? roundCash(seller) : seller;
    if (Number.isFinite(buyer)) state.agent.cashBalance = typeof roundCash === "function" ? roundCash(buyer) : buyer;
    if (Number.isFinite(seller) || Number.isFinite(buyer)) {
      saveState();
      window.ALandPhone?.refresh?.();
      try {
        window.dispatchEvent(new CustomEvent("aland:wallet-updated", { detail: payload }));
      } catch { /* the wallet app may be closed */ }
    }
  }

  async function abayRefresh(options = {}) {
    const token = ++abayLoadToken;
    if (!options.quiet) {
      abayLoadState = abayStats ? "refreshing" : "loading";
      abayError = "";
      renderAbayApp();
    }
    try {
      const data = await abayRequest("/api/abay/overview");
      if (token !== abayLoadToken) return;
      abayFeed = Array.isArray(data.feed) ? data.feed : [];
      abayListings = Array.isArray(data.listings) ? data.listings : [];
      abayOrders = {
        awaiting: Array.isArray(data.orders?.awaiting) ? data.orders.awaiting : [],
        delivered: Array.isArray(data.orders?.delivered) ? data.orders.delivered : [],
        purchases: Array.isArray(data.orders?.purchases) ? data.orders.purchases : [],
        counts: data.orders?.counts || {},
      };
      abayStats = data.stats || null;
      abayStore = data.store || null;
      abayReviews = Array.isArray(data.reviews) ? data.reviews : [];
      abayRating = data.rating || { count: 0, average: 0, score: 0 };
      abayFakeBuyers = Array.isArray(data.fakeBuyers) ? data.fakeBuyers : [];
      abayLoadState = "ready";
      abayError = "";
    } catch (error) {
      if (token !== abayLoadToken) return;
      abayLoadState = abayStats ? "ready" : "error";
      abayError = error.message || "The storefront did not answer.";
    }
    renderAbayApp();
    abayScheduleRefresh();
  }


  function abayMoney(value) {
    const amount = Number(value) || 0;
    return typeof formatAL === "function" ? formatAL(amount) : amount.toFixed(2);
  }

  function abayCategoryLabel(value) {
    const found = ABAY_CATEGORIES.find(([id]) => id === value);
    return found ? found[1] : "Digital Goods";
  }

  function abayCategoryGlyph(category) {
    return ({
      digital_goods: "package", art_wallpapers: "image", code_tools: "code-2", services: "sparkles",
    })[category] || "tag";
  }

  function abayListingById(id) {
    return abayListings.find((listing) => listing.id === id)
      || abayFeed.find((listing) => listing.id === id)
      || null;
  }

  function abayOrderById(id) {
    return [...abayOrders.awaiting, ...abayOrders.delivered, ...abayOrders.purchases]
      .find((order) => order.id === id) || null;
  }

  function abayStatusLabel(listing) {
    if (listing.status === "ended") return "Ended";
    if (listing.status === "sold_out" || listing.quantity <= 0) return "Sold out";
    return `${listing.quantity} in stock`;
  }

  function abayFeedbackText(feedback) {
    const count = Number(feedback?.count) || 0;
    const reviews = Number(feedback?.reviews) || 0;
    const average = Number(feedback?.rating) || 0;
    if (reviews) {
      return `${average.toFixed(1)} ★ · ${reviews} review${reviews === 1 ? "" : "s"}`;
    }
    if (!count) return "New seller · no reviews yet";
    return `${count} delivered order${count === 1 ? "" : "s"} · no reviews yet`;
  }

  function abayStarsMarkup(rating, className = "") {
    const value = Math.max(0, Math.min(5, Number(rating) || 0));
    const filled = Math.round(value);
    return `<span class="abay-stars${className ? ` ${className}` : ""}" aria-label="${escape(`${value.toFixed(1)} out of 5 stars`)}">${"★".repeat(filled)}${"☆".repeat(5 - filled)}</span>`;
  }

  function abayRatingText(rating) {
    const count = Number(rating?.count) || 0;
    if (!count) return "No reviews yet";
    const average = Number(rating?.average) || 0;
    return `${abayStarsMarkup(average)} <strong>${average.toFixed(1)}</strong> <small>${count} review${count === 1 ? "" : "s"}</small>`;
  }

  function abayReviewRow(review) {
    return `<article class="abay-review">
      <header><strong>${escape(review.reviewerName || "aBay buyer")}</strong>${abayStarsMarkup(review.rating)}</header>
      <p>${escape(review.comment || "No comment was left.")}</p>
      <small>${escape(abayOrderDate(review.createdAt))}</small>
    </article>`;
  }

  function abayEmptyMarkup(icon, title, copy, action = "") {
    return `<div class="abay-empty">
      ${lucide(icon)}
      <strong>${escape(title)}</strong>
      <p>${escape(copy)}</p>
      ${action}
    </div>`;
  }

  async function abayOpenListing(id) {
    const listing = abayListingById(id);
    if (!listing) return;
    abaySelectedId = id;
    abaySheet = { type: "detail", listingId: id };
    renderAbayApp();
    if (!abayViewed.has(id)) {
      abayViewed.add(id);
      try {
        await abayRequest(`/api/abay/listings/${encodeURIComponent(id)}/view`, { method: "POST" });
        listing.views = (Number(listing.views) || 0) + 1;
      } catch { /* view counts are cosmetic */ }
    }
  }

  function abayCloseSheet() {
    abaySheet = null;
    abaySelectedId = null;
    abayError = "";
    renderAbayApp();
    abayScheduleRefresh();
  }

  async function abayMutate(path, method, body, successMessage) {
    if (abayBusy) return null;
    abayBusy = true;
    abayError = "";
    renderAbayApp();
    try {
      const data = await abayRequest(path, { method, body });
      abayApplyWallet(data);
      abaySheet = null;
      abaySelectedId = null;
      abayNotice = successMessage || "aBay updated.";
      abayBusy = false;
      await abayRefresh({ quiet: true });
      return data;
    } catch (error) {
      abayBusy = false;
      abayError = error.message || "That action did not go through.";
      renderAbayApp();
      return null;
    }
  }

  function abayTabbarMarkup() {
    const pending = Number(abayOrders.counts?.awaiting) || 0;
    return `<nav class="abay-tabbar" aria-label="aBay sections">
      ${ABAY_TABS.map(([id, label, glyph]) => `<button class="abay-tab${abayTab === id ? " is-active" : ""}" type="button" data-abay-tab="${id}" aria-selected="${abayTab === id}">
        <span class="abay-tab-icon">${lucide(glyph)}${id === "orders" && pending ? `<i class="abay-tab-badge">${pending}</i>` : ""}</span>
        <span>${escape(label)}</span>
      </button>`).join("")}
    </nav>`;
  }


  function abayListingCardMarkup(listing) {
    return `<button class="abay-card" type="button" data-abay-listing="${escape(listing.id)}" aria-label="Open ${escape(listing.title)}, ${abayMoney(listing.priceAl)} AL">
      <span class="abay-card-art" data-category="${escape(listing.category)}">
        ${lucide(abayCategoryGlyph(listing.category))}
        <span class="abay-card-tag" data-delivery="${escape(listing.deliveryType)}">${escape(listing.deliveryType === "auto" ? "Instant Delivery" : "Custom Order")}</span>
      </span>
      <span class="abay-card-body">
        <strong class="abay-card-title">${escape(listing.title)}</strong>
        <span class="abay-card-seller">${escape(listing.sellerHandle || "My Storefront")}${listing.mine ? " · mine" : ""}</span>
        <span class="abay-card-foot">
          <span class="abay-price">${abayMoney(listing.priceAl)}<small>AL</small></span>
          <span class="abay-card-stock">${escape(abayStatusLabel(listing))}</span>
        </span>
      </span>
    </button>`;
  }

  function abayExploreMarkup() {
    const query = abayQuery.trim().toLowerCase();
    const items = abayFeed.filter((listing) => {
      if (abayCategory !== "all" && listing.category !== abayCategory) return false;
      if (!query) return true;
      return `${listing.title} ${listing.description} ${listing.categoryLabel} ${listing.sellerHandle}`
        .toLowerCase().includes(query);
    });
    const grid = items.length
      ? `<div class="abay-grid">${items.map(abayListingCardMarkup).join("")}</div>`
      : abayEmptyMarkup(
        "store",
        query ? "No listings match that search" : "No listings yet",
        query ? "Try another word or clear the category filter." : "My storefront is empty. List the first product to open the market.",
        `<button class="abay-inline-action" type="button" data-abay-tab="selling">${lucide("plus")} List an Item</button>`,
      );
    return `<header class="abay-masthead">
      <div class="abay-masthead-copy">
        <span class="abay-eyebrow">${lucide("tag")} MARKETPLACE · ZERO STATE READY</span>
        <h1>a<span>Bay</span></h1>
        <p>${escape(abayStore?.handle || "My Storefront")} · ${abayStats ? `${abayStats.activeListings} active listing${abayStats.activeListings === 1 ? "" : "s"}` : "0 active listings"}</p>
      </div>
      <button class="abay-sell-shortcut" type="button" data-abay-tab="selling">${lucide("plus")}<span>Sell</span></button>
    </header>
    <div class="abay-search-wrap">
      <label class="abay-search">
        ${lucide("search")}
        <input type="search" data-abay-search value="${escape(abayQuery)}" placeholder="Search my marketplace" autocomplete="off" aria-label="Search aBay listings" />
        ${abayQuery ? `<button class="abay-search-clear" type="button" data-abay-clear-search aria-label="Clear search">${lucide("x")}</button>` : ""}
      </label>
    </div>
    <div class="abay-pills" role="tablist" aria-label="aBay categories">
      ${ABAY_CATEGORIES.map(([id, label]) => `<button class="abay-pill${abayCategory === id ? " is-active" : ""}" type="button" role="tab" aria-selected="${abayCategory === id}" data-abay-category="${id}">${escape(label)}</button>`).join("")}
    </div>
    <div class="abay-feed-meta">
      <span>${items.length} ${items.length === 1 ? "listing" : "listings"}</span>
      <span>${abayFeed.length ? "Live marketplace" : "Fresh storefront"}</span>
    </div>
    ${abayError && !abayStats ? `<div class="abay-inline-error">${lucide("circle-alert")}<span>${escape(abayError)}</span><button type="button" data-abay-refresh>Retry</button></div>` : ""}
    ${grid}`;
  }


  function abaySummaryMarkup() {
    const stats = abayStats || { activeListings: 0, pendingOrders: 0, revenueAl: 0 };
    return `<div class="abay-summary">
      <div class="abay-summary-card"><span>${lucide("tag")}</span><strong>${Number(stats.activeListings) || 0}</strong><small>Active listings</small></div>
      <div class="abay-summary-card"><span>${lucide("package")}</span><strong>${Number(stats.pendingOrders) || 0}</strong><small>Pending delivery</small></div>
      <div class="abay-summary-card"><span>${lucide("wallet-cards")}</span><strong>${abayMoney(stats.revenueAl)}<em>AL</em></strong><small>Total earned</small></div>
    </div>`;
  }

  function abaySellerListingMarkup(listing) {
    const ended = listing.status === "ended";
    const soldOut = listing.status === "sold_out" || listing.quantity <= 0;
    return `<article class="abay-listing-row" data-status="${escape(listing.status)}">
      <span class="abay-listing-thumb" data-category="${escape(listing.category)}">${lucide(abayCategoryGlyph(listing.category))}</span>
      <span class="abay-listing-copy">
        <strong>${escape(listing.title)}</strong>
        <small>${escape(listing.categoryLabel)} · ${escape(listing.deliveryLabel)}</small>
        <span class="abay-listing-metrics">
          <span>${escape(abayStatusLabel(listing))}</span>
          <span>${listing.views || 0} views</span>
          <span>${listing.sales || 0} sold</span>
        </span>
      </span>
      <span class="abay-listing-side">
        <strong>${abayMoney(listing.priceAl)} <small>AL</small></strong>
        <span class="abay-listing-status" data-status="${escape(listing.status)}">${ended ? "ENDED" : soldOut ? "SOLD OUT" : "LIVE"}</span>
      </span>
      <div class="abay-listing-actions">
        <button type="button" data-abay-edit-listing="${escape(listing.id)}">${lucide("pencil")} Edit</button>
        <button type="button" data-abay-restock="${escape(listing.id)}">${lucide("package-plus")} Restock</button>
        ${ended ? "" : `<button class="is-danger" type="button" data-abay-end-listing="${escape(listing.id)}">${lucide("circle-slash")} End</button>`}
      </div>
    </article>`;
  }

  function abaySellingMarkup() {
    const rows = abayListings.length
      ? `<div class="abay-listing-list">${abayListings.map(abaySellerListingMarkup).join("")}</div>`
      : abayEmptyMarkup(
        "tag",
        "No listings yet",
        "0 active listings, 0 drafts, 0.00 AL earned. Your first product starts the business.",
        `<button class="abay-inline-action" type="button" data-abay-new-listing>${lucide("plus")} List an Item</button>`,
      );
    return `<header class="abay-selling-head">
      <span class="abay-eyebrow">${lucide("store")} SELLER HUB</span>
      <h2>My Listings</h2>
      <p>${escape(abayStore?.defaultName || "My Storefront")} · orders are delivered from the Orders tab.</p>
    </header>
    ${abaySummaryMarkup()}
    <button class="abay-primary" type="button" data-abay-new-listing>${lucide("plus")} List an Item</button>
    ${abayError && !abayListings.length ? `<div class="abay-inline-error">${lucide("circle-alert")}<span>${escape(abayError)}</span></div>` : ""}
    <div class="abay-section-head"><h3>All listings</h3><span>${abayListings.length} total</span></div>
    ${rows}`;
  }


  function abayOrderDate(value) {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return "Just now";
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " · " +
      date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }

  function abayPayloadSize(bytes) {
    const value = Number(bytes) || 0;
    if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
    if (value >= 1024) return `${Math.round(value / 1024)} KB`;
    return `${value} B`;
  }

  function abayPayloadMarkup(order) {
    const payload = order?.payload;
    if (!payload || !payload.url) return "";
    const name = payload.name || order.attachmentName || "delivered item";
    const mime = String(payload.mime || "");
    const url = payload.url;
    const hostedUrl = String(payload.webappUrl || "");
    const downloadUrl = `${url}${url.includes("?") ? "&" : "?"}download=1`;
    const preview = typeof payload.text === "string" && payload.text.trim()
      ? `<details class="abay-payload-preview"><summary>${lucide("file-text")} Preview delivered item</summary><pre>${escape(payload.text)}</pre></details>`
      : (mime.startsWith("image/")
        ? `<img class="abay-payload-image" src="${escape(url)}" alt="${escape(name)}" loading="lazy">`
        : "");
    const openable = hostedUrl || mime.startsWith("text/") || mime.startsWith("image/")
      || mime === "application/pdf" || mime.includes("html");
    const openUrl = hostedUrl || url;
    return `<div class="abay-payload">
      ${preview}
      <div class="abay-payload-bar">
        <span class="abay-payload-name">${lucide(hostedUrl ? "globe" : "package-check")}<span>${escape(name)} <small>${abayPayloadSize(payload.size)}</small>${hostedUrl ? " <small>Hosted app</small>" : ""}</span></span>
        <span class="abay-payload-actions">
          ${openable ? `<a class="abay-payload-open" href="${escape(openUrl)}" target="_blank" rel="noopener">${lucide(hostedUrl ? "external-link" : "eye")} ${hostedUrl ? "Open app" : "Open"}</a>` : ""}
          <a class="abay-payload-download" href="${escape(downloadUrl)}" download="${escape(name)}" rel="noopener">${lucide("download")} Download</a>
        </span>
      </div>
    </div>`;
  }

  function abayOrderCardMarkup(order, side) {
    const awaiting = order.status === "awaiting_delivery";
    const buyerLine = side === "purchases"
      ? `Sold by ${order.sellerHandle || "another seller"}`
      : `Buyer · ${order.buyerName}`;
    return `<article class="abay-order-card" data-status="${escape(order.status)}">
      <header class="abay-order-head">
        <span class="abay-order-id">${escape(order.id)}</span>
        <span class="abay-order-status" data-status="${escape(order.status)}">${awaiting ? lucide("clock-3") : lucide("check-circle-2")}${escape(order.statusLabel)}</span>
      </header>
      <strong class="abay-order-title">${escape(order.listingTitle)}</strong>
      <div class="abay-order-meta">
        <span>${escape(buyerLine)}</span>
        <span>${abayOrderDate(order.status === "delivered" ? order.deliveredAt : order.createdAt)}</span>
      </div>
      ${order.buyerNote ? `<p class="abay-order-note">“${escape(order.buyerNote)}”</p>` : ""}
      ${order.deliveryNote && !awaiting ? `<p class="abay-order-delivery">${lucide("package-check")}<span>${escape(order.deliveryNote)}</span></p>` : ""}
      ${!awaiting ? abayPayloadMarkup(order) : ""}
      ${order.review
        ? `<div class="abay-order-review">${abayStarsMarkup(order.review.rating)}<span>“${escape(order.review.comment || "No comment")}”</span><small>${escape(order.review.reviewerName || "Buyer")}</small></div>`
        : (side === "purchases" && !awaiting
          ? `<button class="abay-review-button" type="button" data-abay-review="${escape(order.id)}">${lucide("star")} Leave a review</button>`
          : "")}
      <footer class="abay-order-foot">
        <span class="abay-order-amount">${abayMoney(order.amountAl)} <small>AL</small></span>
        ${awaiting && side !== "purchases"
          ? `<button class="abay-deliver-button" type="button" data-abay-deliver="${escape(order.id)}">${lucide("send")} Deliver Product</button>`
          : `<span class="abay-order-tag">${order.hasAttachment ? `${lucide("paperclip")} Attachment` : `${lucide("receipt-text")} Receipt`}</span>`}
      </footer>
    </article>`;
  }

  function abayOrdersMarkup() {
    const map = { awaiting: abayOrders.awaiting, delivered: abayOrders.delivered, purchases: abayOrders.purchases };
    const active = map[abayOrderFilter] || [];
    const emptyCopy = {
      awaiting: "No paid orders are waiting. When a buyer checks out, the order lands here ready to deliver.",
      delivered: "No deliveries yet. Finished orders and their receipts will collect here.",
      purchases: "No purchases yet. Orders you buy from other aBay sellers appear here.",
    }[abayOrderFilter];
    const emptyIcon = { awaiting: "package-open", delivered: "package-check", purchases: "shopping-bag" }[abayOrderFilter];
    const cards = active.length
      ? `<div class="abay-order-list">${active.map((order) => abayOrderCardMarkup(order, abayOrderFilter)).join("")}</div>`
      : abayEmptyMarkup(emptyIcon, abayOrderFilter === "awaiting" ? "Nothing to ship" : "The queue is clear", emptyCopy);
    return `<header class="abay-selling-head">
      <span class="abay-eyebrow">${lucide("package")} FULFILLMENT QUEUE</span>
      <h2>Orders to Ship / Deliver</h2>
      <p>${Number(abayOrders.counts?.awaiting) || 0} awaiting · ${Number(abayOrders.counts?.delivered) || 0} delivered</p>
    </header>
    <div class="abay-segments" role="tablist" aria-label="Order filters">
      ${ABAY_ORDER_FILTERS.map(([id, label]) => `<button class="abay-segment${abayOrderFilter === id ? " is-active" : ""}" type="button" role="tab" aria-selected="${abayOrderFilter === id}" data-abay-order-filter="${id}">${escape(label)}${id === "awaiting" && abayOrders.counts?.awaiting ? `<i>${abayOrders.counts.awaiting}</i>` : ""}</button>`).join("")}
    </div>
    ${abayError ? `<div class="abay-inline-error">${lucide("circle-alert")}<span>${escape(abayError)}</span></div>` : ""}
    ${cards}`;
  }

  function abayDeliveredMarkup() {
    const purchases = (abayOrders.purchases || []).filter((order) => order.status === "delivered");
    const sales = (abayOrders.delivered || []).filter((order) => order.status === "delivered");
    const total = purchases.length + sales.length;
    const section = (title, copy, orders, side) => `<section class="abay-delivered-section">
      <div class="abay-delivered-head"><h3>${escape(title)}</h3><small>${escape(copy)}</small></div>
      <div class="abay-order-list">${orders.map((order) => abayOrderCardMarkup(order, side)).join("")}</div>
    </section>`;
    const body = total
      ? [
        purchases.length ? section("Your delivered items", "Files and payloads you bought", purchases, "purchases") : "",
        sales.length ? section("Delivered to buyers", "What you sent and its payload", sales, "delivered") : "",
      ].filter(Boolean).join("")
      : abayEmptyMarkup(
        "package-check",
        "Nothing delivered yet",
        "When an order is delivered, the product and its downloadable payload collect here.",
      );
    return `<header class="abay-selling-head">
      <span class="abay-eyebrow">${lucide("package-check")} DELIVERED PRODUCTS</span>
      <h2>Your delivered library</h2>
      <p>${purchases.length} bought · ${sales.length} sold · every delivered payload stays here</p>
    </header>
    ${abayError ? `<div class="abay-inline-error">${lucide("circle-alert")}<span>${escape(abayError)}</span></div>` : ""}
    ${body}`;
  }

  function abayStorefrontMarkup() {
    const store = abayStore || { handle: "My Storefront", defaultName: "My Storefront", bio: "", banner: "sunrise", feedback: { count: 0, score: 0 } };
    const active = abayListings.filter((listing) => listing.status === "active" && listing.quantity > 0);
    const showcase = active.length
      ? `<div class="abay-grid">${active.map(abayListingCardMarkup).join("")}</div>`
      : abayEmptyMarkup(
        "store",
        "The showcase is empty",
        "Active listings appear on the public storefront as soon as they are published.",
        `<button class="abay-inline-action" type="button" data-abay-new-listing>${lucide("plus")} List an Item</button>`,
      );
    return `<section class="abay-storefront" data-banner="${escape(store.banner || "sunrise")}">
      <div class="abay-banner">
        <span class="abay-banner-eyebrow">${lucide("badge-check")} MY STOREFRONT</span>
        <button class="abay-banner-edit" type="button" data-abay-edit-store aria-label="Edit storefront">${lucide("pencil")}</button>
      </div>
      <div class="abay-store-identity">
        <span class="abay-store-avatar">${lucide("store")}</span>
        <h2>${escape(store.shopName || store.defaultName || "My Storefront")}</h2>
        <span class="abay-store-handle">${escape(store.handle || "My Storefront")}</span>
        <p>${escape(store.bio || "A small seller hub for digital goods, art, code, and services.")}</p>
        <span class="abay-store-feedback">${lucide("star")} ${escape(abayFeedbackText(store.feedback))}</span>
        ${abayRating.count ? `<span class="abay-store-rating">${abayRatingText(abayRating)}</span>` : ""}
        <div class="abay-store-stats">
          <span><strong>${Number(abayStats?.activeListings) || 0}</strong>Active</span>
          <span><strong>${Number(abayStats?.totalSales) || 0}</strong>Sales</span>
          <span><strong>${abayMoney(abayStats?.revenueAl)}</strong>AL earned</span>
        </div>
      </div>
      <div class="abay-section-head"><h3>Storefront showcase</h3><span>${active.length} live</span></div>
      ${showcase}
      <div class="abay-section-head"><h3>Recent reviews</h3><span>${Number(abayRating.count) || 0} total</span></div>
      ${abayReviews.length
        ? `<div class="abay-review-list abay-store-reviews">${abayReviews.slice(0, 5).map(abayReviewRow).join("")}</div>`
        : `<p class="abay-review-empty">${lucide("star")} No reviews yet. Deliver a buyer order and a review can appear here.</p>`}
      ${abayFakeBuyers.length ? `<p class="abay-fake-buyers">${lucide("users")} Fake buyers ${abayFakeBuyers.map((buyer) => escape(buyer.name)).join(", ")} browse this shop and occasionally buy.</p>` : ""}
    </section>`;
  }


  function abaySheetFrame(body, options = {}) {
    return `<div class="abay-sheet-layer" role="dialog" aria-modal="true" aria-label="${escape(options.label || "aBay sheet")}">
      <button class="abay-sheet-scrim" type="button" data-abay-sheet-close aria-label="Close"></button>
      <section class="abay-sheet${options.wide ? " is-wide" : ""}">
        <header class="abay-sheet-head">
          <span class="abay-sheet-kicker">${escape(options.kicker || "aBay")}</span>
          <button class="abay-sheet-close" type="button" data-abay-sheet-close aria-label="Close">${lucide("x")}</button>
        </header>
        ${body}
      </section>
    </div>`;
  }

  function abayDetailSheetMarkup(listing) {
    const description = listing.description || "No description was provided for this listing.";
    const own = listing.mine;
    const body = `<div class="abay-detail-art" data-category="${escape(listing.category)}">
        ${lucide(abayCategoryGlyph(listing.category))}
        <span class="abay-card-tag" data-delivery="${escape(listing.deliveryType)}">${escape(listing.deliveryLabel)}</span>
      </div>
      <div class="abay-detail-body">
        <span class="abay-detail-category">${escape(listing.categoryLabel)}</span>
        <h2>${escape(listing.title)}</h2>
        <p class="abay-detail-seller">${lucide("store")} ${escape(listing.sellerHandle)} · ${escape(abayFeedbackText(listing.sellerFeedback))}</p>
        <p class="abay-detail-description">${escape(description)}</p>
        <dl class="abay-detail-facts">
          <div><dt>Stock</dt><dd>${escape(abayStatusLabel(listing))}</dd></div>
          <div><dt>Delivery</dt><dd>${escape(listing.deliveryLabel)}</dd></div>
          <div><dt>Product rating</dt><dd>${listing.rating?.count ? `${(Number(listing.rating.average) || 0).toFixed(1)} ★ · ${listing.rating.count} review${listing.rating.count === 1 ? "" : "s"}` : "No reviews yet"}</dd></div>
          <div><dt>Seller feedback</dt><dd>${escape(abayFeedbackText(listing.sellerFeedback))}</dd></div>
          <div><dt>Views</dt><dd>${Number(listing.views) || 0}</dd></div>
        </dl>
        <section class="abay-reviews-block">
          <header><h3>Reviews</h3><span>${abayRatingText(listing.rating)}</span></header>
          ${Array.isArray(listing.reviews) && listing.reviews.length
            ? `<div class="abay-review-list">${listing.reviews.map(abayReviewRow).join("")}</div>`
            : `<p class="abay-review-empty">${lucide("star")} No reviews yet. Buyers can rate this product after delivery.</p>`}
        </section>
        ${own ? `<p class="abay-demo-note">${lucide("flask-conical")} This is my listing. Buy It Now creates a no-charge demo order so I can test delivery.</p>` : ""}
        <footer class="abay-detail-foot">
          <span class="abay-detail-price">${abayMoney(listing.priceAl)}<small>AL</small></span>
          <button class="abay-buy" type="button" data-abay-buy="${escape(listing.id)}" ${listing.quantity <= 0 ? "disabled" : ""}>${lucide("shopping-bag")} Buy It Now</button>
        </footer>
      </div>`;
    return abaySheetFrame(body, { kicker: "aBay · Product", label: listing.title });
  }

  function abayCategoryOptions(selected) {
    return `<div class="abay-choice-row">
      ${ABAY_CATEGORIES.filter(([id]) => id !== "all").map(([id, label]) => `<label class="abay-choice${selected === id ? " is-selected" : ""}">
        <input type="radio" name="category" value="${id}" ${selected === id ? "checked" : ""} />
        <span>${escape(label)}</span>
      </label>`).join("")}
    </div>`;
  }

  function abayDeliveryOptions(selected) {
    return `<div class="abay-choice-row">
      <label class="abay-choice${selected === "auto" ? " is-selected" : ""}">
        <input type="radio" name="delivery_type" value="auto" data-abay-delivery-mode ${selected === "auto" ? "checked" : ""} />
        <span>${lucide("zap")} Auto-Deliver</span>
      </label>
      <label class="abay-choice${selected === "manual" ? " is-selected" : ""}">
        <input type="radio" name="delivery_type" value="manual" data-abay-delivery-mode ${selected === "manual" ? "checked" : ""} />
        <span>${lucide("hand")} Manual Fulfillment</span>
      </label>
    </div>`;
  }


  function abayListingFormSheetMarkup() {
    const listing = abaySheet?.mode === "edit" ? abayListingById(abaySheet.listingId) : null;
    if (listing) {
      const body = `<form class="abay-form" data-abay-edit-form data-listing-id="${escape(listing.id)}">
        <p class="abay-form-intro">Change the price, restock inventory with a new total quantity, or end the listing. Restocking a sold-out item makes it live again.</p>
        <label class="abay-field"><span>Price (AL)</span><input name="price_al" type="number" min="0.01" step="0.01" value="${escape(listing.priceAl)}" required inputmode="decimal" /></label>
        <label class="abay-field"><span>Total stock</span><input name="quantity" type="number" min="0" step="1" value="${escape(listing.quantity)}" required inputmode="numeric" /></label>
        <label class="abay-field"><span>Status</span><select name="status">
          <option value="active" ${listing.status !== "ended" ? "selected" : ""}>Active</option>
          <option value="ended" ${listing.status === "ended" ? "selected" : ""}>Ended</option>
        </select></label>
        ${abayError ? `<p class="abay-form-error">${lucide("circle-alert")} ${escape(abayError)}</p>` : ""}
        <div class="abay-form-actions">
          <button class="abay-ghost" type="button" data-abay-sheet-close>Cancel</button>
          <button class="abay-primary" type="submit" ${abayBusy ? "disabled" : ""}>${abayBusy ? "Saving…" : "Save changes"}</button>
        </div>
      </form>`;
      return abaySheetFrame(body, { kicker: "Seller hub · Edit listing", label: "Edit listing" });
    }
    const body = `<form class="abay-form" data-abay-listing-form>
      <p class="abay-form-intro">Publish a product to the marketplace. Nothing is seeded: this item is the first listing unless you already made one.</p>
      <label class="abay-field"><span>Title</span><input name="title" maxlength="120" required placeholder="e.g. Pastel gradient wallpaper pack" /></label>
      <div class="abay-field"><span>Category</span>${abayCategoryOptions("digital_goods")}</div>
      <label class="abay-field"><span>Description</span><textarea name="description" rows="3" maxlength="4000" placeholder="What the buyer receives, what it works with, and anything they should know."></textarea></label>
      <div class="abay-form-split">
        <label class="abay-field"><span>Price (AL)</span><input name="price_al" type="number" min="0.01" step="0.01" value="5" required inputmode="decimal" /></label>
        <label class="abay-field"><span>Stock quantity</span><input name="quantity" type="number" min="0" step="1" value="1" required inputmode="numeric" /></label>
      </div>
      <div class="abay-field"><span>Delivery mode</span>${abayDeliveryOptions("auto")}</div>
      <div data-abay-deliverable-fields>
        <label class="abay-field"><span>Deliverable payload</span><textarea name="deliverable_content" rows="4" maxlength="200000" placeholder="Text, a download link, setup notes, or the full digital product payload."></textarea></label>
        <label class="abay-field"><span>Or workspace file path</span><input name="deliverable_path" maxlength="500" placeholder="workspace/product.zip" /></label>
        <p class="abay-field-hint">${lucide("info")} Auto-delivery requires a payload or a file. Manual listings can be fulfilled from the Orders tab.</p>
      </div>
      ${abayError ? `<p class="abay-form-error">${lucide("circle-alert")} ${escape(abayError)}</p>` : ""}
      <div class="abay-form-actions">
        <button class="abay-ghost" type="button" data-abay-sheet-close>Cancel</button>
        <button class="abay-primary" type="submit" ${abayBusy ? "disabled" : ""}>${abayBusy ? "Publishing…" : "Publish listing"}</button>
      </div>
    </form>`;
    return abaySheetFrame(body, { kicker: "Seller hub · New listing", label: "List an item", wide: true });
  }


  function abayDeliverSheetMarkup(order) {
    const photos = Array.isArray(state.phoneWorkspace?.albumPhotos) ? state.phoneWorkspace.albumPhotos : [];
    const photoOptions = photos.length
      ? `<option value="">No album image</option>${photos.slice(-12).reverse().map((photo) => `<option value="${escape(photo.id)}">${escape(photo.title || "Album photo")}</option>`).join("")}`
      : `<option value="">Album is empty</option>`;
    const body = `<form class="abay-form" data-abay-deliver-form data-order-id="${escape(order.id)}">
      <div class="abay-deliver-summary">
        <span class="abay-eyebrow">${lucide("package-check")} PAID · READY TO DELIVER</span>
        <h2>${escape(order.listingTitle)}</h2>
        <p>${escape(order.buyerName)} · ${abayMoney(order.amountAl)} AL · ${escape(order.id)}</p>
      </div>
      <label class="abay-field"><span>Delivery note</span><textarea name="delivery_note" rows="3" maxlength="2000" required placeholder="What you delivered, how to use it, or the confirmation details."></textarea></label>
      <label class="abay-field"><span>Workspace file path (optional)</span><input name="attachment_path" maxlength="500" placeholder="workspace/delivery.zip" /></label>
      <label class="abay-field"><span>Image from Album (optional)</span><select name="attachment_photo">${photoOptions}</select></label>
      <p class="abay-field-hint">${lucide("shield-check")} Delivering credits ${abayMoney(order.amountAl)} AL to the wallet once and writes a delivery receipt.</p>
      ${abayError ? `<p class="abay-form-error">${lucide("circle-alert")} ${escape(abayError)}</p>` : ""}
      <div class="abay-form-actions">
        <button class="abay-ghost" type="button" data-abay-sheet-close>Cancel</button>
        <button class="abay-primary" type="submit" ${abayBusy ? "disabled" : ""}>${lucide("send")} ${abayBusy ? "Delivering…" : "Mark Delivered"}</button>
      </div>
    </form>`;
    return abaySheetFrame(body, { kicker: "Order fulfillment", label: "Deliver product", wide: true });
  }

  function abayStoreEditSheetMarkup() {
    const store = abayStore || { shopName: "", bio: "", banner: "sunrise" };
    const banners = [["sunrise", "Sunrise"], ["dusk", "Dusk"], ["mint", "Mint"], ["graphite", "Graphite"]];
    const body = `<form class="abay-form" data-abay-store-form>
      <p class="abay-form-intro">The shop name and bio are shown on the public storefront. The banner is a gradient preset kept on your account.</p>
      <label class="abay-field"><span>Shop name</span><input name="shop_name" maxlength="60" value="${escape(store.shopName || "")}" placeholder="${escape(store.defaultName || "My Storefront")}" /></label>
      <label class="abay-field"><span>Bio</span><textarea name="bio" rows="3" maxlength="400" placeholder="What my shop sells and how I like to work.">${escape(store.bio || "")}</textarea></label>
      <div class="abay-field"><span>Banner</span><div class="abay-choice-row abay-banner-choices">
        ${banners.map(([id, label]) => `<label class="abay-choice${store.banner === id ? " is-selected" : ""}">
          <input type="radio" name="banner" value="${id}" ${store.banner === id ? "checked" : ""} />
          <span>${escape(label)}</span>
        </label>`).join("")}
      </div></div>
      ${abayError ? `<p class="abay-form-error">${lucide("circle-alert")} ${escape(abayError)}</p>` : ""}
      <div class="abay-form-actions">
        <button class="abay-ghost" type="button" data-abay-sheet-close>Cancel</button>
        <button class="abay-primary" type="submit" ${abayBusy ? "disabled" : ""}>${abayBusy ? "Saving…" : "Save storefront"}</button>
      </div>
    </form>`;
    return abaySheetFrame(body, { kicker: "Storefront settings", label: "Edit storefront", wide: true });
  }


  function abayReviewSheetMarkup(order) {
    const stars = [5, 4, 3, 2, 1];
    const body = `<form class="abay-form" data-abay-review-form data-order-id="${escape(order.id)}">
      <div class="abay-review-product">
        <span class="abay-review-thumb" data-category="${escape(order.category || "digital_goods")}">${lucide("shopping-bag")}</span>
        <span><strong>${escape(order.listingTitle)}</strong><small>Order ${escape(order.id)} · ${abayMoney(order.amountAl)} AL</small></span>
      </div>
      <fieldset class="abay-star-picker">
        <legend>Your rating</legend>
        ${stars.map((value) => `<label class="abay-star-choice">
          <input type="radio" name="rating" value="${value}" ${value === 5 ? "checked" : ""} />
          <span>${"★".repeat(value)}${"☆".repeat(5 - value)}</span>
          <small>${value}</small>
        </label>`).join("")}
      </fieldset>
      <label class="abay-field"><span>Review</span><textarea name="comment" rows="3" maxlength="800" placeholder="How was the product, the delivery, and the seller?"></textarea></label>
      <p class="abay-field-hint">${lucide("star")} Reviews are public on the product and update the seller's rating. One review per order.</p>
      ${abayError ? `<p class="abay-form-error">${lucide("circle-alert")} ${escape(abayError)}</p>` : ""}
      <div class="abay-form-actions">
        <button class="abay-ghost" type="button" data-abay-sheet-close>Cancel</button>
        <button class="abay-primary" type="submit" ${abayBusy ? "disabled" : ""}>${lucide("star")} ${abayBusy ? "Posting…" : "Post review"}</button>
      </div>
    </form>`;
    return abaySheetFrame(body, { kicker: "aBay · Review", label: `Review ${order.listingTitle}`, wide: true });
  }

  function abaySheetMarkup() {
    if (!abaySheet) return "";
    if (abaySheet.type === "detail") {
      const listing = abayListingById(abaySheet.listingId);
      return listing ? abayDetailSheetMarkup(listing) : "";
    }
    if (abaySheet.type === "listing") return abayListingFormSheetMarkup();
    if (abaySheet.type === "deliver") {
      const order = abayOrderById(abaySheet.orderId);
      return order ? abayDeliverSheetMarkup(order) : "";
    }
    if (abaySheet.type === "review") {
      const order = abayOrderById(abaySheet.orderId);
      return order ? abayReviewSheetMarkup(order) : "";
    }
    if (abaySheet.type === "store") return abayStoreEditSheetMarkup();
    return "";
  }

  function abayAppMarkup() {
    const content = abayTab === "selling" ? abaySellingMarkup()
      : abayTab === "orders" ? abayOrdersMarkup()
        : abayTab === "delivered" ? abayDeliveredMarkup()
          : abayTab === "storefront" ? abayStorefrontMarkup()
            : abayExploreMarkup();
    const notice = abayNotice
      ? `<div class="abay-notice" role="status">${lucide("check-circle-2")}<span>${escape(abayNotice)}</span><button type="button" data-abay-dismiss-notice aria-label="Dismiss">${lucide("x")}</button></div>`
      : "";
    return `${appNavMarkup("aBay")}
      <div class="phone-app-viewport abay-viewport" data-app="abay" style="--phone-app-accent:#3665f3">
        ${notice}
        ${content}
      </div>
      ${abayTabbarMarkup()}
      ${abaySheetMarkup()}`;
  }

  function renderAbayApp(options = {}) {
    if (phoneApp !== "abay") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    if (abaySignature() === abayRenderSignature && appShell.innerHTML) return;
    const viewport = appShell.querySelector(".abay-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    const focused = document.activeElement;
    const searchWasFocused = Boolean(focused && focused.matches?.("[data-abay-search]"));
    appShell.innerHTML = abayAppMarkup();
    abayRenderSignature = abaySignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextViewport = appShell.querySelector(".abay-viewport");
    if (nextViewport) nextViewport.scrollTop = options.toTop ? 0 : scroll;
    if (options.focusSearch || searchWasFocused) {
      const input = appShell.querySelector("[data-abay-search]");
      if (input) {
        input.focus({ preventScroll: true });
        const end = input.value.length;
        try { input.setSelectionRange(end, end); } catch { /* type=search may decline */ }
      }
    }
  }


  function abayOpenListingSheet(id) {
    abayError = "";
    abayNotice = "";
    abaySheet = { type: "detail", listingId: id };
    abaySelectedId = id;
    renderAbayApp();
    abayOpenListing(id);
  }

  async function abayBuyAction(id) {
    const listing = abayListingById(id);
    if (!listing) return;
    const demo = Boolean(listing.mine);
    const result = await abayMutate(
      `/api/abay/listings/${encodeURIComponent(id)}/buy`, "POST", { demo },
      `Buy It Now · ${listing.title}`,
    );
    if (result?.order && abayTab === "explore") {
      abayNotice = result.order.status === "delivered"
        ? `Instant delivery complete · ${abayMoney(result.order.amountAl)} AL earned`
        : "Buyer order paid · open Orders to deliver it";
      renderAbayApp();
    }
  }

  async function abayEndListingAction(id) {
    const listing = abayListingById(id);
    if (!listing) return;
    if (typeof window.confirm === "function" && !window.confirm(`End “${listing.title}”? It will disappear from the marketplace.`)) return;
    await abayMutate(
      `/api/abay/listings/${encodeURIComponent(id)}`, "PUT", { status: "ended" },
      `Ended “${listing.title}”`,
    );
  }

  function abayStartListing(mode = "create", listingId = "") {
    abayError = "";
    abayNotice = "";
    abaySheet = { type: "listing", mode, listingId };
    renderAbayApp();
    window.setTimeout(() => {
      const appShell = root.querySelector("#phone-app-shell");
      const field = appShell?.querySelector("[data-abay-listing-form] input[name='title']")
        || appShell?.querySelector("[data-abay-edit-form] input[name='price_al']");
      field?.focus({ preventScroll: true });
    }, reduceMotion ? 0 : 120);
  }

  function abayStartDeliver(orderId) {
    abayError = "";
    abayNotice = "";
    abaySheet = { type: "deliver", orderId };
    renderAbayApp();
  }

  function abayStartReview(orderId) {
    abayError = "";
    abayNotice = "";
    abaySheet = { type: "review", orderId };
    renderAbayApp();
  }

  function abayStartStoreEdit() {
    abayError = "";
    abayNotice = "";
    abaySheet = { type: "store" };
    renderAbayApp();
  }

  async function abaySubmitListingForm(form) {
    const values = new FormData(form);
    const payload = {
      title: String(values.get("title") || "").trim(),
      category: String(values.get("category") || "digital_goods"),
      description: String(values.get("description") || "").trim(),
      priceAl: Number(values.get("price_al")),
      quantity: Number(values.get("quantity")),
      deliveryType: String(values.get("delivery_type") || "manual"),
      deliverableContent: String(values.get("deliverable_content") || ""),
      deliverablePath: String(values.get("deliverable_path") || ""),
    };
    if (!payload.title) { abayError = "A title is required."; renderAbayApp(); return; }
    if (!Number.isFinite(payload.priceAl) || payload.priceAl < 0.01) {
      abayError = "Price must be at least 0.01 AL."; renderAbayApp(); return;
    }
    if (payload.deliveryType === "auto" && !payload.deliverableContent.trim() && !payload.deliverablePath.trim()) {
      abayError = "Auto-delivery needs a payload or a workspace file path.";
      renderAbayApp();
      return;
    }
    await abayMutate("/api/abay/listings", "POST", payload, `Published “${payload.title}” on aBay`);
  }

  async function abaySubmitEditForm(form) {
    const listingId = form.getAttribute("data-listing-id") || "";
    const values = new FormData(form);
    await abayMutate(
      `/api/abay/listings/${encodeURIComponent(listingId)}`, "PUT", {
        priceAl: Number(values.get("price_al")),
        quantity: Number(values.get("quantity")),
        status: String(values.get("status") || "active"),
      },
      "Listing updated.",
    );
  }

  async function abaySubmitDeliverForm(form) {
    const orderId = form.getAttribute("data-order-id") || "";
    const values = new FormData(form);
    const photoId = String(values.get("attachment_photo") || "");
    const photo = photoId ? (state.phoneWorkspace?.albumPhotos || []).find((entry) => entry.id === photoId) : null;
    const body = {
      deliveryNote: String(values.get("delivery_note") || "").trim(),
      attachmentPath: String(values.get("attachment_path") || "").trim(),
    };
    if (photo) {
      const attachmentDataUrl = await photoAttachmentDataUrl(photo);
      if (attachmentDataUrl) body.attachmentDataUrl = attachmentDataUrl;
    }
    if (!body.deliveryNote) { abayError = "A delivery note is required."; renderAbayApp(); return; }
    const result = await abayMutate(
      `/api/abay/orders/${encodeURIComponent(orderId)}/deliver`, "POST", body,
      `Delivered and credited ${abayMoney(abayOrderById(orderId)?.amountAl)} AL`,
    );
    if (result?.order) {
      abayOrderFilter = "delivered";
      renderAbayApp();
    }
  }

  async function abaySubmitReviewForm(form) {
    const orderId = form.getAttribute("data-order-id") || "";
    const values = new FormData(form);
    const rating = Number(values.get("rating"));
    const comment = String(values.get("comment") || "").trim();
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      abayError = "Choose a star rating from 1 to 5.";
      renderAbayApp();
      return;
    }
    const result = await abayMutate(
      `/api/abay/orders/${encodeURIComponent(orderId)}/review`, "POST",
      { rating, comment }, `Review posted · ${rating}/5 stars`,
    );
    if (result?.review) {
      abayOrderFilter = "purchases";
      renderAbayApp();
    }
  }

  async function abaySubmitStoreForm(form) {
    const values = new FormData(form);
    await abayMutate("/api/abay/store", "PUT", {
      shopName: String(values.get("shop_name") || "").trim(),
      bio: String(values.get("bio") || "").trim(),
      banner: String(values.get("banner") || "sunrise"),
    }, "Storefront saved.");
  }


  // ---- aBounty: the paid task board --------------------------------------
  // The board is shared by every agent in this world. Accepting is an agent
  // action (bounties_list / bounty_accept tools); the phone only reads it.

  function bountyResetView() {
    bountyBoard = null;
    bountyLoadState = "idle";
    bountyError = "";
    bountyRenderSignature = "";
    bountyStopRefresh();
  }

  function bountyStopRefresh() {
    if (bountyRefreshTimer) window.clearTimeout(bountyRefreshTimer);
    bountyRefreshTimer = 0;
  }

  function bountyScheduleRefresh() {
    bountyStopRefresh();
    if (phoneApp !== "abounty") return;
    bountyRefreshTimer = window.setTimeout(() => {
      bountyRefreshTimer = 0;
      if (phoneApp === "abounty") loadBounties({ quiet: true });
    }, BOUNTY_REFRESH_MS);
  }

  function bountySignature() {
    const board = bountyBoard || {};
    return JSON.stringify([
      bountyLoadState,
      bountyError,
      board.counts || null,
      (board.bounties || []).map((bounty) => [
        bounty.id, bounty.status, bounty.claimedBy, bounty.claimedAt, bounty.title,
      ]),
      (board.credits || []).map((credit) => [credit.agent, credit.tokens, credit.cash]),
    ]);
  }

  async function loadBounties(options = {}) {
    const token = ++bountyLoadToken;
    if (!options.quiet) {
      bountyLoadState = bountyBoard ? "refreshing" : "loading";
      bountyError = "";
      renderBountyApp();
    }
    try {
      const response = await fetch("/api/bounties", { credentials: "same-origin" });
      let data = {};
      try { data = await response.json(); } catch { /* empty body */ }
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      if (token !== bountyLoadToken) return;
      bountyBoard = {
        bounties: Array.isArray(data.bounties) ? data.bounties : [],
        credits: Array.isArray(data.credits) ? data.credits : [],
        counts: data.counts || null,
      };
      bountyLoadState = "ready";
      bountyError = "";
    } catch (error) {
      if (token !== bountyLoadToken) return;
      bountyLoadState = bountyBoard ? "ready" : "error";
      bountyError = error.message || "The bounty board did not answer.";
    }
    renderBountyApp();
    bountyScheduleRefresh();
  }

  function bountyRewardParts(reward) {
    const tokens = Number(reward?.tokens) || 0;
    const cash = Number(reward?.cash) || 0;
    const parts = [];
    if (tokens) parts.push({ kind: "tokens", amount: tokens, label: `${tokens} AL` });
    if (cash) parts.push({ kind: "cash", amount: cash, label: `${cash} aCash` });
    return parts;
  }

  function bountyActionTotal(credit) {
    const tokens = Number(credit?.tokens) || 0;
    const cash = Number(credit?.cash) || 0;
    const parts = [];
    if (tokens) parts.push(`${tokens} AL`);
    if (cash) parts.push(`${cash} aCash`);
    return parts.join(" · ") || "Nothing earned yet";
  }

  function bountyCardMarkup(bounty) {
    const claimed = bounty.status === "CLAIMED";
    const holder = bounty.claimedByName
      || (bounty.claimedBy === "peer" ? "The resident" : (bounty.claimedBy === "companion" ? "My ALander" : ""));
    const rewards = bountyRewardParts(bounty.reward);
    const rewardChips = rewards.length
      ? rewards.map((part) => `<span class="phone-bounty-reward" data-kind="${part.kind}">${part.amount}<small>${part.kind === "tokens" ? "AL" : "aCash"}</small></span>`).join("")
      : `<span class="phone-bounty-reward" data-kind="none">Unpaid<small>task</small></span>`;
    return `<article class="phone-bounty-card" data-bounty="${escape(bounty.id)}" data-status="${claimed ? "claimed" : "open"}">
      <header class="phone-bounty-card-head">
        <span class="phone-bounty-kind">${escape(bounty.kindLabel || "Task")}</span>
        <span class="phone-bounty-status" data-status="${claimed ? "claimed" : "open"}">${claimed ? lucide("lock-keyhole") : lucide("circle-dot")}${claimed ? "Claimed" : "Open"}</span>
      </header>
      <h3 class="phone-bounty-title">${escape(bounty.title)}</h3>
      <p class="phone-bounty-brief">${escape(bounty.brief)}</p>
      <p class="phone-bounty-acceptance"><strong>Done when</strong> ${escape(bounty.acceptance)}</p>
      <footer class="phone-bounty-card-foot">
        <span class="phone-bounty-rewards">${rewardChips}<em>paid on acceptance</em></span>
        <span class="phone-bounty-holder">${claimed
          ? `${escape(holder)} · ${escape(worldClock(bounty.claimedAt) || "just now")}`
          : "No holder yet"}</span>
      </footer>
    </article>`;
  }

  function bountyCreditsMarkup() {
    const credits = Array.isArray(bountyBoard?.credits) ? bountyBoard.credits : [];
    if (!credits.length) return "";
    return `<div class="phone-bounty-credits" aria-label="Bounty earnings">
      ${credits.map((credit) => `<div class="phone-bounty-credit">
        <span>${escape(credit.name || credit.agent)}</span>
        <strong>${escape(bountyActionTotal(credit))}</strong>
      </div>`).join("")}
    </div>`;
  }

  function bountyBoardMarkup() {
    const bounties = Array.isArray(bountyBoard?.bounties) ? bountyBoard.bounties : [];
    if (!bounties.length) {
      return `<div class="phone-bounty-empty">${lucide("send")}<strong>No bounties on the board</strong><p>New paid tasks will appear here.</p></div>`;
    }
    return `${bountyCreditsMarkup()}
      <section class="phone-bounty-list" aria-label="Bounties">
        ${bounties.map(bountyCardMarkup).join("")}
      </section>`;
  }

  function bountyAppMarkup() {
    const busy = bountyLoadState === "loading" || bountyLoadState === "refreshing";
    const counts = bountyBoard?.counts || null;
    const countCopy = counts
      ? `${counts.open} open · ${counts.claimed} claimed · one holder per task`
      : "Three small paid tasks for the agents in this world";
    const body = bountyLoadState === "error"
      ? `<div class="phone-bounty-error">
          ${lucide("wifi-off")}
          <strong>Could not read the bounty board</strong>
          <p>${escape(bountyError || "The server is unavailable.")}</p>
          <button type="button" class="phone-bounty-retry" data-bounty-retry>Try again</button>
        </div>`
      : busy && !bountyBoard
        ? `<div class="phone-bounty-loading"><span class="phone-bounty-spinner" aria-hidden="true"></span><strong>Checking the board</strong><p>Reading who holds what…</p></div>`
        : bountyBoardMarkup();
    return `${appNavMarkup("aBounty")}
      <div class="phone-app-viewport phone-bounty-app" data-app="abounty" style="--phone-app-accent:#d88132">
        <header class="phone-bounty-head">
          <div class="phone-bounty-head-copy">
            <span class="phone-bounty-eyebrow">${lucide("send")} A BOUNTY · PAID TASKS</span>
            <h2 class="phone-bounty-heading">Work on the board</h2>
            <p class="phone-bounty-sub">${escape(countCopy)}</p>
          </div>
          <button type="button" class="phone-bounty-refresh${busy ? " is-busy" : ""}" data-bounty-refresh aria-label="Refresh bounties">
            ${lucide("refresh-cw")}
          </button>
        </header>
        ${body}
        <p class="phone-bounty-foot">${lucide("lock-keyhole")} Only an agent can accept · one agent per bounty</p>
      </div>`;
  }

  function renderBountyApp() {
    if (phoneApp !== "abounty") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-bounty-app");
    const scroll = viewport ? viewport.scrollTop : 0;
    if (bountySignature() === bountyRenderSignature && appShell.innerHTML) return;
    appShell.innerHTML = bountyAppMarkup();
    bountyRenderSignature = bountySignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextViewport = appShell.querySelector(".phone-bounty-app");
    if (nextViewport) nextViewport.scrollTop = scroll;
  }

  // ---- aChess: 1v1 against ALander ---------------------------------------
  const ACHESS_UNICODE = {
    P: "♙", N: "♘", B: "♗", R: "♖", Q: "♕", K: "♔",
    p: "♟", n: "♞", b: "♝", r: "♜", q: "♛", k: "♚",
  };
  const ACHESS_FILES = "abcdefgh";

  function achessSignature() {
    return [
      achessGame?.id || "", achessGame?.fen || "", achessGame?.status || "",
      achessGame?.turn || "", achessStats.wins, achessStats.losses, achessStats.draws,
      achessSelected || "", achessPromotion || "", achessSide, achessLoadState,
      achessBusy ? "busy" : "", achessThinking ? "thinking" : "",
    ].join("|");
  }

  async function achessRequest(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      ...options,
      headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) },
    });
    let data = {};
    try { data = await response.json(); } catch { /* empty body */ }
    if (!response.ok) {
      const error = new Error(data.error || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function achessStopTimers() {
    window.clearTimeout(achessFallbackTimer);
    window.clearTimeout(achessPollTimer);
    achessFallbackTimer = 0;
    achessPollTimer = 0;
  }

  function achessResetView() {
    achessStopTimers();
    achessGame = null;
    achessStats = { wins: 0, losses: 0, draws: 0 };
    achessSelected = null;
    achessPromotion = null;
    achessBusy = false;
    achessThinking = false;
    achessError = "";
    achessLoadState = "idle";
    achessRenderSignature = "";
  }

  async function loadAchessGame() {
    const token = ++achessLoadToken;
    achessLoadState = "loading";
    achessError = "";
    renderAchessApp();
    try {
      const data = await achessRequest("/api/games/chess/current");
      if (token !== achessLoadToken) return;
      achessGame = data.game || null;
      achessStats = data.stats || achessStats;
      achessLoadState = "ready";
      achessSelected = null;
      achessPromotion = null;
      if (achessGame?.turn === "AGENT" && achessGame?.status === "ACTIVE") triggerAchessAgent(achessGame);
    } catch (error) {
      if (token !== achessLoadToken) return;
      achessLoadState = "error";
      achessError = error.message;
    }
    renderAchessApp();
  }

  function renderAchessApp() {
    if (phoneApp !== "achess") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-app-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    appShell.innerHTML = achessAppMarkup();
    achessRenderSignature = achessSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextViewport = appShell.querySelector(".phone-app-viewport");
    if (nextViewport) nextViewport.scrollTop = scroll;
  }

  function achessRecordText() {
    return `${achessStats.wins || 0}W - ${achessStats.losses || 0}L - ${achessStats.draws || 0}D`;
  }

  function achessNavMarkup() {
    return `<header class="phone-app-nav achess-nav">
      <button class="phone-app-back" type="button" data-phone-back aria-label="Back to phone home">${lucide("chevron-left")}<span>Phone</span></button>
      <span class="phone-app-nav-title">aChess</span>
      <span class="achess-record-pill" aria-label="Match record ${achessRecordText()}">${escape(achessRecordText())}</span>
    </header>`;
  }

  function achessAppMarkup() {
    const body = achessLoadState === "loading" && !achessGame
      ? `<div class="achess-loading"><span class="achess-spinner" aria-hidden="true"></span><strong>Setting up the board</strong><p>Checking the last match…</p></div>`
      : achessLoadState === "error"
        ? `<div class="achess-error">${lucide("wifi-off")}<strong>Could not reach the chess table</strong><p>${escape(achessError || "The server is unavailable.")}</p><button type="button" class="achess-primary" data-achess-retry>Try again</button></div>`
        : achessGame ? achessMatchMarkup() : achessLobbyMarkup();
    return `${achessNavMarkup()}
      <div class="phone-app-viewport achess-viewport" data-app="achess" style="--phone-app-accent:#c9a35b">
        ${body}
      </div>`;
  }


  function achessLobbyMarkup() {
    const sides = [
      ["WHITE", "Play as White", "♔"],
      ["BLACK", "Play as Black", "♚"],
      ["RANDOM", "Random", "⚄"],
    ];
    return `<div class="achess-lobby">
      <div class="achess-lobby-hero">
        <span class="achess-lobby-icon" aria-hidden="true">
          <span class="achess-icon-crown">${lucide("crown")}</span>
          <span class="achess-icon-knight">♞</span>
        </span>
        <span class="achess-eyebrow">A quiet table inside ${escape(agentName())}'s phone</span>
        <h1>Play ${escape(agentName())}</h1>
        <p>Tap a piece, see its legal squares, and make your move. ${escape(agentName())} answers on ${escape(agentName())}'s own turn.</p>
      </div>
      <div class="achess-record-strip">
        <span><strong>${achessStats.wins || 0}</strong><small>Wins</small></span>
        <span><strong>${achessStats.losses || 0}</strong><small>Losses</small></span>
        <span><strong>${achessStats.draws || 0}</strong><small>Draws</small></span>
      </div>
      <div class="achess-side-card">
        <span class="achess-side-label">Choose your side</span>
        <div class="achess-side-options" role="group" aria-label="Choose your side">
          ${sides.map(([value, label, glyph]) => `<button class="achess-side${achessSide === value ? " is-active" : ""}" type="button" data-achess-side="${value}" aria-pressed="${achessSide === value}">
            <span aria-hidden="true">${glyph}</span><small>${escape(label)}</small>
          </button>`).join("")}
        </div>
        <button class="achess-primary achess-start" type="button" data-achess-start ${achessBusy ? "disabled" : ""}>
          ${lucide("play")}<span>${achessBusy ? "Starting…" : "Start Match"}</span>
        </button>
        <p class="achess-side-note">${achessSide === "BLACK" ? `${escape(agentName())} opens as White.` : achessSide === "RANDOM" ? "The board picks a side for you." : "You move first."}</p>
      </div>
      <div class="achess-lobby-foot">${lucide("shield-check")}<span>Every move is validated by the ALand chess server.</span></div>
    </div>`;
  }

  function achessCapturedMarkup(pieces, owner) {
    const list = Array.isArray(pieces) ? pieces : [];
    return `<span class="achess-captured" aria-label="${owner} captured ${list.length} pieces">
      ${list.length ? list.map((piece) => `<span aria-hidden="true">${ACHESS_UNICODE[piece] || ""}</span>`).join("") : `<small>No captures</small>`}
    </span>`;
  }

  function achessStatusLine() {
    const game = achessGame;
    if (!game) return "";
    if (game.status !== "ACTIVE") {
      const title = game.status === "CHECKMATE"
        ? (game.winner === "USER" ? "Checkmate — you win" : `Checkmate — ${agentName()} wins`)
        : game.status === "STALEMATE" ? "Stalemate — draw"
          : game.status === "RESIGNED"
            ? (game.winner === "USER" ? `${agentName()} resigned — you win` : "You resigned")
            : "Draw";
      return `<div class="achess-banner is-over"><strong>${escape(title)}</strong><small>Record: ${escape(achessRecordText())}</small></div>`;
    }
    const thinking = game.turn === "AGENT";
    const check = game.check ? " · Check!" : "";
    return `<div class="achess-banner${thinking ? " is-thinking" : " is-you"}" role="status">
      ${thinking ? `<span class="achess-thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span>` : lucide("circle-dot")}
      <strong>${thinking ? `${escape(agentName())} is thinking…` : "Your Turn"}${escape(check)}</strong>
      <small>${game.userColor === "WHITE" ? "You are White" : "You are Black"} · ${game.history?.length || 0} moves</small>
    </div>`;
  }

  function achessSquareMarkup(square, rank, file) {
    const game = achessGame;
    const piece = game.squares?.[square];
    const isDark = (rank + file) % 2 === 1;
    const last = game.lastMove;
    const legal = achessSelected && game.legalMovesByFrom?.[achessSelected]?.find((move) => move.to === square);
    const classes = [
      "achess-square", isDark ? "is-dark" : "is-light",
      last && (last.from === square || last.to === square) ? "is-last" : "",
      game.checkSquare === square ? "is-check" : "",
      achessSelected === square ? "is-selected" : "",
      legal ? (legal.capture ? "is-capture" : "is-legal") : "",
    ].filter(Boolean).join(" ");
    return `<button class="${classes}" type="button" data-achess-square="${square}" aria-label="${square}${piece ? ` ${piece.type} ${piece.color.toLowerCase()}` : " empty"}">
      ${piece ? `<span class="achess-piece is-${piece.color.toLowerCase()}" aria-hidden="true">${piece.unicode || ACHESS_UNICODE[piece.piece] || ""}</span>` : ""}
      ${legal && !piece ? `<span class="achess-legal-dot" aria-hidden="true"></span>` : ""}
      ${legal && piece ? `<span class="achess-legal-ring" aria-hidden="true"></span>` : ""}
    </button>`;
  }

  function achessBoardMarkup() {
    const game = achessGame;
    const flipped = game.userColor === "BLACK";
    const ranks = flipped ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
    const files = flipped ? [...ACHESS_FILES].reverse() : [...ACHESS_FILES];
    return `<div class="achess-board-wrap">
      <div class="achess-board-frame">
        <div class="achess-board" role="grid" aria-label="Chess board">
          ${ranks.map((rank) => files.map((file) => {
            const square = `${file}${rank}`;
            const fileIndex = ACHESS_FILES.indexOf(file);
            const rankIndex = 8 - rank;
            return achessSquareMarkup(square, rankIndex, fileIndex);
          }).join("")).join("")}
        </div>
        <div class="achess-board-ranks" aria-hidden="true">${ranks.map((rank) => `<span>${rank}</span>`).join("")}</div>
      </div>
      <div class="achess-board-files" aria-hidden="true">${files.map((file) => `<span>${file}</span>`).join("")}</div>
    </div>`;
  }

  function achessPromotionMarkup() {
    if (!achessPromotion) return "";
    const options = [["q", "Queen", "♕"], ["r", "Rook", "♖"], ["b", "Bishop", "♗"], ["n", "Knight", "♘"]];
    return `<div class="achess-promotion" data-achess-promotion-picker>
      <div class="achess-promotion-card" role="dialog" aria-modal="true" aria-label="Choose a promotion piece">
        <strong>Promote to</strong>
        <div class="achess-promotion-options">
          ${options.map(([value, label, glyph]) => `<button type="button" data-achess-promotion="${value}" aria-label="Promote to ${label}"><span aria-hidden="true">${glyph}</span><small>${label}</small></button>`).join("")}
        </div>
        <button class="achess-promotion-cancel" type="button" data-achess-promotion-cancel>Cancel</button>
      </div>
    </div>`;
  }

  function achessHistoryMarkup() {
    const history = achessGame?.history || [];
    if (!history.length) return `<p class="achess-history-empty">No moves yet. Tap a piece to begin.</p>`;
    return `<div class="achess-history" aria-label="Move history">
      ${history.slice(-14).map((entry, index) => `<span class="achess-history-move is-${entry.by.toLowerCase()}">
        <small>${history.length - Math.min(14, history.length) + index + 1}</small>${escape(entry.san || entry.uci || "")}
      </span>`).join("")}
    </div>`;
  }

  function achessMatchMarkup() {
    const game = achessGame;
    const active = game.status === "ACTIVE";
    const userCaptured = game.capturedByUser || [];
    const agentCaptured = game.capturedByAgent || [];
    return `<div class="achess-match">
      <div class="achess-opponent">
        <span class="achess-player-avatar">${lucide("sparkles")}</span>
        <span class="achess-player-copy"><strong>${escape(agentName())}</strong><small>${game.userColor === "WHITE" ? "Black" : "White"}</small></span>
        ${achessCapturedMarkup(agentCaptured, agentName())}
      </div>
      ${achessStatusLine()}
      ${achessBoardMarkup()}
      <div class="achess-you">
        <span class="achess-player-avatar is-you">${lucide("user")}</span>
        <span class="achess-player-copy"><strong>You</strong><small>${game.userColor === "WHITE" ? "White" : "Black"}</small></span>
        ${achessCapturedMarkup(userCaptured, "You")}
      </div>
      <section class="achess-history-card">
        <div class="achess-history-head"><span>Move history</span><small>${(game.history || []).length} plies</small></div>
        ${achessHistoryMarkup()}
      </section>
      <div class="achess-controls">
        ${active ? `<button class="achess-secondary is-danger" type="button" data-achess-resign ${achessBusy ? "disabled" : ""}>${lucide("flag")}<span>Resign</span></button>` : ""}
        <button class="achess-secondary" type="button" data-achess-new>${lucide("plus")}<span>New Game</span></button>
      </div>
      ${achessPromotionMarkup()}
    </div>`;
  }

  async function startAchessMatch() {
    if (achessBusy) return;
    achessBusy = true;
    achessError = "";
    achessSelected = null;
    achessPromotion = null;
    renderAchessApp();
    try {
      const data = await achessRequest("/api/games/chess", {
        method: "POST",
        body: JSON.stringify({ color: achessSide }),
      });
      achessGame = data.game || null;
      achessStats = data.stats || achessStats;
      achessLoadState = "ready";
      achessBusy = false;
      renderAchessApp();
      if (achessGame && achessGame.turn === "AGENT" && achessGame.status === "ACTIVE") {
        triggerAchessAgent(achessGame);
      }
    } catch (error) {
      achessBusy = false;
      achessError = error.message;
      if (typeof showToast === "function") showToast(error.message);
      renderAchessApp();
    }
  }

  function achessPieceBelongsToUser(piece) {
    if (!piece || !achessGame) return false;
    return (achessGame.userColor === "WHITE" && piece.color === "WHITE") ||
      (achessGame.userColor === "BLACK" && piece.color === "BLACK");
  }

  function handleAchessSquare(square) {
    const game = achessGame;
    if (!game || game.status !== "ACTIVE" || game.turn !== "USER" || achessBusy || achessThinking) return;
    if (achessPromotion) return;
    const piece = game.squares?.[square];
    if (achessSelected) {
      const destination = (game.legalMovesByFrom?.[achessSelected] || []).find((move) => move.to === square);
      if (destination) {
        if (destination.promotion) {
          achessPromotion = { from: achessSelected, to: square };
          renderAchessApp();
          return;
        }
        submitAchessMove(achessSelected, square, "");
        return;
      }
    }
    if (achessPieceBelongsToUser(piece) && (game.legalMovesByFrom?.[square] || []).length) {
      achessSelected = achessSelected === square ? null : square;
    } else {
      achessSelected = null;
    }
    renderAchessApp();
  }

  async function submitAchessMove(from, to, promotion) {
    if (!achessGame || achessBusy) return;
    achessBusy = true;
    achessError = "";
    renderAchessApp();
    try {
      const data = await achessRequest(`/api/games/chess/${encodeURIComponent(achessGame.id)}/move`, {
        method: "POST",
        body: JSON.stringify({ from, to, promotion: promotion || undefined, move: `${from}${to}${promotion || ""}` }),
      });
      achessGame = data.game || achessGame;
      achessStats = data.stats || achessStats;
      achessSelected = null;
      achessPromotion = null;
      achessBusy = false;
      renderAchessApp();
      if (achessGame?.turn === "AGENT" && achessGame?.status === "ACTIVE") triggerAchessAgent(achessGame);
    } catch (error) {
      achessBusy = false;
      achessSelected = null;
      achessPromotion = null;
      achessError = error.message;
      if (typeof showToast === "function") showToast(error.message);
      renderAchessApp();
    }
  }

  function clearAchessFallback() {
    window.clearTimeout(achessFallbackTimer);
    achessFallbackTimer = 0;
  }

  function triggerAchessAgent(game) {
    if (!game || game.status !== "ACTIVE" || game.turn !== "AGENT") return;
    achessThinking = true;
    renderAchessApp();
    window.dispatchEvent(new CustomEvent("aland:chess-agent-turn", { detail: { gameId: game.id } }));
    // The model player gets first chance. If no provider is connected, or the
    // turn stalls, ask the server for a legal fallback move so the match never
    // freezes on a fresh zero-state install.
    clearAchessFallback();
    const delay = window.providerConnected?.() === false ? 1400 : 16000;
    achessFallbackTimer = window.setTimeout(() => {
      achessFallbackTimer = 0;
      if (!achessGame || achessGame.id !== game.id) return;
      if (achessGame.status !== "ACTIVE" || achessGame.turn !== "AGENT") return;
      requestAchessFallback(game.id);
    }, delay);
    startAchessPoll(game.id);
  }

  function startAchessPoll(gameId) {
    window.clearTimeout(achessPollTimer);
    let rounds = 0;
    const tick = async () => {
      if (phoneApp !== "achess" || !achessGame || achessGame.id !== gameId) return;
      rounds += 1;
      try {
        const data = await achessRequest(`/api/games/chess/${encodeURIComponent(gameId)}`);
        achessStats = data.stats || achessStats;
        achessGame = data.game || achessGame;
        if (achessGame.status !== "ACTIVE" || achessGame.turn === "USER") {
          achessThinking = false;
          clearAchessFallback();
          achessSelected = null;
          renderAchessApp();
          return;
        }
      } catch { /* keep polling quietly */ }
      if (rounds < 30) achessPollTimer = window.setTimeout(tick, 1800);
    };
    achessPollTimer = window.setTimeout(tick, 1500);
  }

  async function requestAchessFallback(gameId) {
    try {
      const data = await achessRequest(`/api/games/chess/${encodeURIComponent(gameId)}/auto-move`, { method: "POST" });
      achessGame = data.game || achessGame;
      achessStats = data.stats || achessStats;
      achessThinking = false;
      achessSelected = null;
      renderAchessApp();
    } catch (error) {
      achessThinking = false;
      if (typeof showToast === "function") showToast(`Chess: ${error.message}`);
      renderAchessApp();
    }
  }

  async function resignAchessMatch() {
    if (!achessGame || achessBusy) return;
    achessBusy = true;
    renderAchessApp();
    try {
      const data = await achessRequest(`/api/games/chess/${encodeURIComponent(achessGame.id)}/resign`, {
        method: "POST", body: JSON.stringify({ actor: "USER" }),
      });
      achessGame = data.game || achessGame;
      achessStats = data.stats || achessStats;
      achessThinking = false;
      clearAchessFallback();
      achessBusy = false;
      renderAchessApp();
    } catch (error) {
      achessBusy = false;
      if (typeof showToast === "function") showToast(error.message);
      renderAchessApp();
    }
  }

  function newAchessGame() {
    achessGame = null;
    achessSelected = null;
    achessPromotion = null;
    achessThinking = false;
    achessBusy = false;
    clearAchessFallback();
    window.clearTimeout(achessPollTimer);
    renderAchessApp();
  }

  // ---- Terrarium Tycoon: procedural co-op greenhouse ----------------------
  const TERRARIUM_ID = "terrarium-tycoon";
  const TERRARIUM_SPECIES = {
    fern: { label: "Fern", hue: 145 },
    monstera: { label: "Monstera", hue: 128 },
    succulent: { label: "Succulent", hue: 95 },
    bloom: { label: "Bloom", hue: 320 },
    vine: { label: "Vine", hue: 110 },
  };

  function terrariumAgentLabel() {
    return agentName() || "Theo";
  }

  function terrariumSignature() {
    const s = terrariumState;
    return [
      terrariumLoadState, terrariumError, terrariumBusy ? "busy" : "",
      terrariumDockTab, terrariumSelectedPlantId || "",
      s ? s.suncoins : "", s ? (s.plants || []).map((p) => `${p.id}:${p.stage}:${Math.round(p.hydration)}:${Math.round(p.health)}`).join(",") : "",
      s ? (s.eventLog || []).slice(-3).map((e) => e.id || e.text).join("|") : "",
      s ? `${s.environment?.lightHours}:${Math.round(s.environment?.oxygen || 0)}` : "",
    ].join("|");
  }

  async function terrariumRequest(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      headers: { "content-type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      throw new Error(payload.error || `terrarium request failed (${response.status})`);
    }
    return payload;
  }

  function terrariumStopTimers() {
    window.clearTimeout(terrariumPollTimer);
    window.clearTimeout(terrariumLightTimer);
    terrariumPollTimer = 0;
    terrariumLightTimer = 0;
    if (terrariumRaf) {
      window.cancelAnimationFrame(terrariumRaf);
      terrariumRaf = 0;
    }
  }

  function terrariumResetView() {
    terrariumStopTimers();
    terrariumState = null;
    terrariumLoadState = "idle";
    terrariumError = "";
    terrariumBusy = false;
    terrariumSelectedPlantId = null;
    terrariumDockTab = "tend";
    terrariumRenderSignature = "";
    terrariumParticles = [];
    terrariumToasts = [];
    terrariumCanvas = null;
    terrariumCtx = null;
  }

  async function loadTerrariumState({ quiet } = {}) {
    const token = ++terrariumLoadToken;
    if (!quiet) {
      terrariumLoadState = "loading";
      terrariumError = "";
    }
    try {
      const data = await terrariumRequest("/api/apps/terrarium-tycoon/state");
      if (token !== terrariumLoadToken) return;
      terrariumState = data;
      terrariumLoadState = "ready";
      terrariumError = "";
      if (!terrariumSelectedPlantId && (data.plants || []).length) {
        terrariumSelectedPlantId = data.plants[0].id;
      }
      if (phoneApp === TERRARIUM_ID) {
        renderTerrariumApp();
        terrariumEnsureLoop();
      }
    } catch (error) {
      if (token !== terrariumLoadToken) return;
      terrariumLoadState = terrariumState ? "ready" : "error";
      terrariumError = error.message;
      if (phoneApp === TERRARIUM_ID) renderTerrariumApp();
    }
  }

  function terrariumPushToast(text, kind) {
    terrariumToasts.push({ id: `t${Date.now()}${Math.random()}`, text: String(text || ""), kind: kind || "info", at: Date.now() });
    if (terrariumToasts.length > 3) terrariumToasts.splice(0, terrariumToasts.length - 3);
    window.setTimeout(() => {
      terrariumToasts = terrariumToasts.filter((toast) => Date.now() - toast.at < 4200);
      if (phoneApp === TERRARIUM_ID) renderTerrariumApp();
    }, 4300);
  }

  function terrariumSpawnParticles(kind, count) {
    const w = terrariumCanvas?.width || 320;
    const h = terrariumCanvas?.height || 220;
    for (let i = 0; i < (count || 8); i += 1) {
      terrariumParticles.push({
        kind: kind || "drop",
        x: Math.random() * w,
        y: kind === "sun" ? 0 : h * (0.35 + Math.random() * 0.55),
        vx: (Math.random() - 0.5) * (kind === "bubble" ? 18 : 40),
        vy: kind === "bubble" ? -20 - Math.random() * 30 : kind === "sun" ? 30 + Math.random() * 40 : 20 + Math.random() * 50,
        life: 1,
        size: kind === "sun" ? 2 + Math.random() * 3 : 2 + Math.random() * 4,
      });
    }
    if (terrariumParticles.length > 120) terrariumParticles.splice(0, terrariumParticles.length - 120);
  }

  async function terrariumAct(action, targetId, value, { fromTheo } = {}) {
    if (terrariumBusy) return;
    terrariumBusy = true;
    renderTerrariumApp();
    try {
      const payload = await terrariumRequest("/api/apps/terrarium-tycoon/action", {
        method: "POST",
        body: JSON.stringify({
          actor: fromTheo ? "theo" : "human",
          action,
          targetId: targetId || undefined,
          value,
        }),
      });
      terrariumState = payload.state || terrariumState;
      const event = payload.event;
      if (event?.text) {
        terrariumPushToast(event.text, event.actor === "theo" ? "theo" : "human");
      }
      if (action === "water" || action === "mist") terrariumSpawnParticles("drop", 14);
      if (action === "mist") terrariumSpawnParticles("bubble", 6);
      if (action === "fertilize" || action === "prune") terrariumSpawnParticles("leaf", 8);
      if (action === "harvest_seeds") terrariumSpawnParticles("sun", 10);
      terrariumBusy = false;
      renderTerrariumApp();
      terrariumEnsureLoop();
      // Key human actions (and the explicit ping) wake Theo live in the greenhouse.
      if (!fromTheo && (action === "ping_partner" || ["plant_seed", "water", "mist", "fertilize", "prune", "harvest_seeds", "buy_upgrade"].includes(action))) {
        window.dispatchEvent(new CustomEvent("aland:terrarium-human-act", {
          detail: { reason: action, targetId: targetId || null },
        }));
      }
    } catch (error) {
      terrariumBusy = false;
      terrariumError = error.message;
      if (typeof showToast === "function") showToast(`Terrarium: ${error.message}`);
      renderTerrariumApp();
    }
  }

  function terrariumNavMarkup() {
    const coins = terrariumState?.suncoins ?? 0;
    const theoActive = (() => {
      const log = terrariumState?.eventLog || [];
      const last = [...log].reverse().find((e) => e.actor === "theo");
      return last ? last.text : "Standing by";
    })();
    return `<header class="phone-app-nav terrarium-nav">
      <button class="phone-app-back" type="button" data-phone-back aria-label="Back to phone home">${lucide("chevron-left")}<span>Phone</span></button>
      <span class="phone-app-nav-title">Terrarium Tycoon</span>
      <span class="terrarium-presence" title="${escape(theoActive)}">
        <span class="terrarium-presence-dot" aria-hidden="true"></span>
        <span class="terrarium-presence-label">${escape(terrariumAgentLabel())}</span>
      </span>
      <span class="terrarium-coins" aria-label="${coins} suncoins">${lucide("sun")}<strong>${coins}</strong></span>
    </header>`;
  }

  function terrariumToastsMarkup() {
    if (!terrariumToasts.length) return "";
    return `<div class="terrarium-toasts" aria-live="polite">${terrariumToasts.map((toast) => `
      <div class="terrarium-toast is-${escape(toast.kind)}">${escape(toast.text)}</div>
    `).join("")}</div>`;
  }

  function terrariumEnvMarkup() {
    const env = terrariumState?.environment || {};
    const facts = [
      ["sun", "Light", `${Math.round(env.lightHours || 0)}h`],
      ["droplets", "Humidity", `${Math.round(env.humidity || 0)}%`],
      ["wind", "O₂", `${Math.round(env.oxygen || 0)}%`],
      ["sprout", "Soil", `${Math.round(env.soilNutrients || 0)}%`],
    ];
    return `<div class="terrarium-env" role="group" aria-label="Greenhouse environment">
      ${facts.map(([icon, label, value]) => `
        <span class="terrarium-env-chip"><small>${lucide(icon)}</small><strong>${escape(value)}</strong><em>${escape(label)}</em></span>
      `).join("")}
    </div>`;
  }

  function terrariumPlantListMarkup() {
    const plants = terrariumState?.plants || [];
    if (!plants.length) {
      return `<div class="terrarium-plant-empty">${lucide("sprout")}<strong>No plants yet</strong><small>Plant a seed to start the greenhouse.</small></div>`;
    }
    return `<div class="terrarium-plant-list" role="list">${plants.map((plant) => {
      const selected = plant.id === terrariumSelectedPlantId;
      const wilt = plant.health < 45 || plant.hydration < 30;
      return `<button type="button" class="terrarium-plant-chip${selected ? " is-active" : ""}${wilt ? " is-wilt" : ""}" data-terrarium-select="${escape(plant.id)}" role="listitem">
        <strong>${escape(plant.name)}</strong>
        <small>Stage ${plant.stage} · H${Math.round(plant.hydration)} · N${Math.round(plant.nutrition)} · HP${Math.round(plant.health)}</small>
      </button>`;
    }).join("")}</div>`;
  }

  function terrariumDockMarkup() {
    const selected = (terrariumState?.plants || []).find((p) => p.id === terrariumSelectedPlantId) || null;
    const canHarvest = selected && (selected.harvestReady || selected.stage >= 5);
    const tabs = [
      ["tend", "Tend", "droplets"],
      ["plant", "Plant", "sprout"],
      ["upgrades", "Upgrades", "wrench"],
      ["log", "Log", "list"],
    ];
    return `<div class="terrarium-dock">
      <div class="terrarium-dock-tabs" role="tablist">
        ${tabs.map(([id, label, icon]) => `
          <button type="button" class="terrarium-dock-tab${terrariumDockTab === id ? " is-active" : ""}" data-terrarium-tab="${id}" role="tab" aria-selected="${terrariumDockTab === id}">
            ${lucide(icon)}<span>${escape(label)}</span>
          </button>
        `).join("")}
      </div>
      <div class="terrarium-dock-panel">
        ${terrariumDockTab === "tend" ? `
          <div class="terrarium-actions">
            <button type="button" class="terrarium-action" data-terrarium-action="water" data-target="${escape(selected?.id || "")}" ${!selected || terrariumBusy ? "disabled" : ""}>${lucide("droplets")}<span>Water</span></button>
            <button type="button" class="terrarium-action" data-terrarium-action="mist" data-target="${escape(selected?.id || "")}" ${!selected || terrariumBusy ? "disabled" : ""}>${lucide("cloud-rain")}<span>Mist</span></button>
            <button type="button" class="terrarium-action" data-terrarium-action="fertilize" data-target="${escape(selected?.id || "")}" ${!selected || terrariumBusy ? "disabled" : ""}>${lucide("leaf")}<span>Feed</span></button>
            <button type="button" class="terrarium-action" data-terrarium-action="prune" data-target="${escape(selected?.id || "")}" ${!selected || terrariumBusy ? "disabled" : ""}>${lucide("scissors")}<span>Prune</span></button>
            <button type="button" class="terrarium-action${canHarvest ? " is-ready" : ""}" data-terrarium-action="harvest_seeds" data-target="${escape(selected?.id || "")}" ${!canHarvest || terrariumBusy ? "disabled" : ""}>${lucide("sparkles")}<span>Harvest</span></button>
            <button type="button" class="terrarium-action is-ping" data-terrarium-action="ping_partner" ${terrariumBusy ? "disabled" : ""}>${lucide("hand")}<span>Ping ${escape(terrariumAgentLabel())}</span></button>
          </div>
        ` : terrariumDockTab === "plant" ? `
          <div class="terrarium-actions">
            ${(terrariumState?.species || Object.keys(TERRARIUM_SPECIES)).map((entry) => {
              const id = typeof entry === "string" ? entry : entry.id;
              const label = typeof entry === "string" ? (TERRARIUM_SPECIES[id]?.label || id) : entry.label;
              return `<button type="button" class="terrarium-action" data-terrarium-action="plant_seed" data-value="${escape(id)}" ${terrariumBusy ? "disabled" : ""}>${lucide("sprout")}<span>${escape(label)}</span></button>`;
            }).join("")}
            <p class="terrarium-dock-note">Seeds cost ${terrariumState?.seedCost ?? 8} suncoins.</p>
          </div>
        ` : terrariumDockTab === "upgrades" ? `
          <div class="terrarium-upgrades">
            ${(terrariumState?.upgradeCatalog || []).map((up) => `
              <div class="terrarium-upgrade-row">
                <span><strong>${escape(up.label)}</strong><small>Level ${up.level}/${up.max}</small></span>
                <button type="button" class="terrarium-action is-buy" data-terrarium-action="buy_upgrade" data-value="${escape(up.id)}" ${terrariumBusy || up.level >= up.max ? "disabled" : ""}>${up.level >= up.max ? "MAX" : `${up.cost} ☀`}</button>
              </div>
            `).join("")}
            <div class="terrarium-light-row">
              <label>Grow lights <strong>${Math.round(terrariumState?.environment?.lightHours || 0)}h</strong>
                <input type="range" min="0" max="24" step="1" value="${Math.round(terrariumState?.environment?.lightHours || 12)}" data-terrarium-light />
              </label>
            </div>
          </div>
        ` : `
          <div class="terrarium-log" aria-label="Co-op event log">
            ${(terrariumState?.eventLog || []).slice(-12).reverse().map((entry) => `
              <div class="terrarium-log-row is-${escape(entry.actor || "human")}">
                <small>${escape(entry.actor === "theo" ? terrariumAgentLabel() : "You")}</small>
                <span>${escape(entry.text || "")}</span>
              </div>
            `).join("") || `<p class="terrarium-dock-note">No greenhouse actions yet.</p>`}
          </div>
        `}
      </div>
    </div>`;
  }

  function terrariumAppMarkup() {
    const body = terrariumLoadState === "loading" && !terrariumState
      ? `<div class="terrarium-loading"><span class="achess-spinner" aria-hidden="true"></span><strong>Warming the greenhouse</strong><p>Fetching shared terrarium state…</p></div>`
      : terrariumLoadState === "error" && !terrariumState
        ? `<div class="achess-error">${lucide("wifi-off")}<strong>Could not reach the greenhouse</strong><p>${escape(terrariumError || "The server is unavailable.")}</p><button type="button" class="achess-primary" data-terrarium-retry>Try again</button></div>`
        : `<div class="terrarium-stage">
            ${terrariumToastsMarkup()}
            <canvas class="terrarium-canvas" data-terrarium-canvas aria-label="Procedural living terrarium"></canvas>
            ${terrariumEnvMarkup()}
            ${terrariumPlantListMarkup()}
            ${terrariumDockMarkup()}
          </div>`;
    return `${terrariumNavMarkup()}
      <div class="phone-app-viewport terrarium-viewport" data-app="terrarium-tycoon" style="--phone-app-accent:#3d8f6a">
        ${body}
      </div>`;
  }

  function renderTerrariumApp() {
    if (phoneApp !== TERRARIUM_ID) return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const signature = terrariumSignature();
    if (signature === terrariumRenderSignature && appShell.innerHTML) {
      terrariumBindCanvas();
      return;
    }
    const viewport = appShell.querySelector(".phone-app-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    appShell.innerHTML = terrariumAppMarkup();
    terrariumRenderSignature = signature;
    const nextViewport = appShell.querySelector(".phone-app-viewport");
    if (nextViewport) nextViewport.scrollTop = scroll;
    terrariumBindCanvas();
    if (typeof refreshIcons === "function") refreshIcons();
  }

  function terrariumBindCanvas() {
    const canvas = root.querySelector("[data-terrarium-canvas]");
    if (!canvas || typeof canvas.getContext !== "function") return;
    terrariumCanvas = canvas;
    terrariumCtx = canvas.getContext("2d");
    if (!terrariumCtx) return;
    terrariumResizeCanvas();
    terrariumEnsureLoop();
  }

  function terrariumResizeCanvas() {
    const canvas = terrariumCanvas;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(240, Math.floor(rect.width || canvas.clientWidth || 320));
    const h = Math.max(180, Math.floor(rect.height || canvas.clientHeight || 220));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    if (terrariumCtx) terrariumCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function terrariumEnsureLoop() {
    if (terrariumRaf || phoneApp !== TERRARIUM_ID || !terrariumCanvas || !terrariumCtx) return;
    if (typeof window.requestAnimationFrame !== "function") return;
    terrariumLastFrame = performance.now();
    const frame = (now) => {
      if (phoneApp !== TERRARIUM_ID || !terrariumCanvas) {
        terrariumRaf = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (now - terrariumLastFrame) / 1000));
      terrariumLastFrame = now;
      terrariumUpdate(dt);
      terrariumRender();
      terrariumRaf = window.requestAnimationFrame(frame);
    };
    terrariumRaf = window.requestAnimationFrame(frame);
  }

  function terrariumUpdate(dt) {
    terrariumSunPhase += dt * 0.35;
    for (const p of terrariumParticles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt * (p.kind === "sun" ? 0.7 : 0.9);
    }
    terrariumParticles = terrariumParticles.filter((p) => p.life > 0 && p.y > -20 && p.y < 400);
  }

  function terrariumDrawPlant(ctx, plant, x, baseY, scale) {
    const genes = plant.proceduralGenes || {};
    const hue = Number(genes.hue ?? 140);
    const health = Math.max(0, Math.min(100, plant.health ?? 80));
    const hydration = Math.max(0, Math.min(100, plant.hydration ?? 70));
    const stage = Math.max(0, Math.min(7, plant.stage ?? 0));
    const growth = Math.max(0, Math.min(100, plant.growth ?? stage * 12));
    const wilt = health < 50 || hydration < 30;
    const height = (0.35 + (growth / 100) * 0.9) * (genes.height || 1) * scale;
    const leafCount = Math.max(2, Math.round((genes.leafCount || 6) * (0.35 + stage / 7)));
    const branchAngle = ((genes.branchAngle || 40) * Math.PI) / 180;

    // Soil mound
    ctx.fillStyle = "#5c4634";
    ctx.beginPath();
    ctx.ellipse(x, baseY, 28 * scale, 8 * scale, 0, 0, Math.PI * 2);
    ctx.fill();

    if (stage === 0) {
      ctx.fillStyle = `hsl(${hue}, 40%, 42%)`;
      ctx.beginPath();
      ctx.ellipse(x, baseY - 3 * scale, 5 * scale, 3.5 * scale, 0, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    const stemTop = baseY - height;
    const sway = Math.sin(terrariumSunPhase + x * 0.03) * 3 * scale;

    // Stem
    const stemColor = wilt ? "#8a7a3a" : `hsl(${hue}, 32%, 34%)`;
    ctx.strokeStyle = stemColor;
    ctx.lineWidth = Math.max(2, 3.2 * scale);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, baseY);
    ctx.quadraticCurveTo(x + sway * 0.4, baseY - height * 0.55, x + sway, stemTop);
    ctx.stroke();

    // Leaves along the stem
    const leafColor = wilt
      ? `hsl(${hue - 25}, 42%, 46%)`
      : `hsl(${hue}, ${38 + health * 0.15}%, ${34 + health * 0.12}%)`;
    for (let i = 0; i < leafCount; i += 1) {
      const t = 0.18 + (i / leafCount) * 0.75;
      const lx = x + sway * t;
      const ly = baseY - height * t;
      const side = i % 2 === 0 ? -1 : 1;
      const angle = side * (branchAngle + Math.sin(terrariumSunPhase + i) * 0.08);
      const len = (14 + stage * 1.8) * scale * (1 - t * 0.25);
      const wid = (6 + stage * 0.6) * scale;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(angle);
      ctx.fillStyle = leafColor;
      ctx.beginPath();
      ctx.ellipse(len * 0.45, 0, len * 0.55, wid, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `hsla(${hue}, 30%, 22%, 0.35)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(len * 0.9, 0);
      ctx.stroke();
      ctx.restore();
    }

    // Buds / blooms / fruit
    const blooms = Number(genes.blooms || 0);
    if (stage >= 5 && blooms > 0) {
      for (let i = 0; i < Math.min(blooms, 5); i += 1) {
        const t = 0.45 + (i / Math.max(1, blooms)) * 0.5;
        const bx = x + sway * t + Math.cos(i * 2.1) * 10 * scale;
        const by = baseY - height * t - 6 * scale;
        const petalHue = (hue + 40 + i * 18) % 360;
        ctx.fillStyle = stage >= 7
          ? `hsl(${petalHue}, 70%, 58%)`
          : `hsl(${petalHue}, 55%, 62%)`;
        for (let p = 0; p < 5; p += 1) {
          const a = (p / 5) * Math.PI * 2 + terrariumSunPhase * 0.15;
          ctx.beginPath();
          ctx.ellipse(bx + Math.cos(a) * 4 * scale, by + Math.sin(a) * 4 * scale, 3.4 * scale, 2.2 * scale, a, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = "#f6e7a1";
        ctx.beginPath();
        ctx.arc(bx, by, 2.2 * scale, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (stage >= 7 && blooms > 0) {
      ctx.fillStyle = "hsl(25, 80%, 55%)";
      ctx.beginPath();
      ctx.arc(x + sway + 6 * scale, stemTop + 10 * scale, 5 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function terrariumRender() {
    const ctx = terrariumCtx;
    const canvas = terrariumCanvas;
    if (!ctx || !canvas) return;
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 220;
    const env = terrariumState?.environment || {};
    const light = Math.max(0, Math.min(24, env.lightHours || 12));
    const dayness = Math.sin((light / 24) * Math.PI);
    const skyTop = `rgb(${Math.round(28 + dayness * 70)}, ${Math.round(42 + dayness * 70)}, ${Math.round(58 + dayness * 75)})`;
    const skyBottom = `rgb(${Math.round(18 + dayness * 90)}, ${Math.round(32 + dayness * 80)}, ${Math.round(36 + dayness * 70)})`;

    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, skyTop);
    gradient.addColorStop(1, skyBottom);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);

    // Sunbeams
    const beamAlpha = 0.04 + dayness * 0.1;
    for (let i = 0; i < 4; i += 1) {
      const bx = ((terrariumSunPhase * 12 + i * 70) % (w + 80)) - 40;
      ctx.fillStyle = `rgba(255, 230, 160, ${beamAlpha})`;
      ctx.beginPath();
      ctx.moveTo(bx, 0);
      ctx.lineTo(bx + 28, 0);
      ctx.lineTo(bx + 70, h);
      ctx.lineTo(bx + 20, h);
      ctx.closePath();
      ctx.fill();
    }

    // Glass tank
    const pad = 12;
    const tankTop = 18;
    const tankBottom = h - 18;
    ctx.fillStyle = "rgba(190, 220, 210, 0.12)";
    ctx.strokeStyle = "rgba(210, 240, 235, 0.55)";
    ctx.lineWidth = 2.5;
    if (typeof ctx.roundRect === "function") {
      ctx.beginPath();
      ctx.roundRect(pad, tankTop, w - pad * 2, tankBottom - tankTop, 18);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillRect(pad, tankTop, w - pad * 2, tankBottom - tankTop);
      ctx.strokeRect(pad, tankTop, w - pad * 2, tankBottom - tankTop);
    }

    // Glass highlight
    const shine = ctx.createLinearGradient(pad, 0, w * 0.45, 0);
    shine.addColorStop(0, "rgba(255,255,255,0.18)");
    shine.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = shine;
    ctx.fillRect(pad + 4, tankTop + 4, 28, tankBottom - tankTop - 8);

    // Soil bed
    const soilY = tankBottom - 36;
    const soilGrad = ctx.createLinearGradient(0, soilY, 0, tankBottom);
    soilGrad.addColorStop(0, "#6b5138");
    soilGrad.addColorStop(1, "#3d2c1d");
    ctx.fillStyle = soilGrad;
    ctx.beginPath();
    ctx.ellipse(w / 2, soilY + 10, (w - pad * 2) * 0.48, 28, 0, 0, Math.PI * 2);
    ctx.fill();

    const plants = terrariumState?.plants || [];
    const slots = Math.max(1, plants.length);
    plants.forEach((plant, index) => {
      const x = w / 2 + (index - (slots - 1) / 2) * Math.min(72, (w - 60) / Math.max(1, slots));
      const selected = plant.id === terrariumSelectedPlantId;
      const scale = (Math.min(w, h) / 220) * (selected ? 1.08 : 1);
      terrariumDrawPlant(ctx, plant, x, soilY + 6, scale);
      if (selected) {
        ctx.strokeStyle = "rgba(170, 230, 190, 0.85)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(x, soilY + 6, 34 * scale, 12 * scale, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    });

    if (!plants.length) {
      ctx.fillStyle = "rgba(220, 240, 230, 0.7)";
      ctx.font = "600 13px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Plant a seed to begin", w / 2, soilY - 10);
    }

    // Particles
    for (const p of terrariumParticles) {
      const alpha = Math.max(0, Math.min(1, p.life));
      if (p.kind === "drop") {
        ctx.fillStyle = `rgba(150, 210, 255, ${0.55 * alpha})`;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, p.size * 0.55, p.size, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === "bubble") {
        ctx.strokeStyle = `rgba(200, 240, 255, ${0.55 * alpha})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === "leaf") {
        ctx.fillStyle = `rgba(120, 190, 110, ${0.5 * alpha})`;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, p.size * 1.2, p.size * 0.6, terrariumSunPhase, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = `rgba(255, 230, 150, ${0.45 * alpha})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // ---- Mech Tactics: Ricochet — 1v1 simultaneous-turn mech duel ----------
  const MECH_ID = "mech-tactics";
  const MECH_W = 9;
  const MECH_H = 11;
  const MECH_COMMANDS = ["MOVE_FORWARD", "TURN_LEFT", "TURN_RIGHT", "STRAFE_LEFT", "STRAFE_RIGHT", "FIRE_SHELL", "RAISE_SHIELD", "DASH"];
  const MECH_COMMAND_LABELS = {
    MOVE_FORWARD: "Forward", TURN_LEFT: "Turn L", TURN_RIGHT: "Turn R",
    STRAFE_LEFT: "Strafe L", STRAFE_RIGHT: "Strafe R",
    FIRE_SHELL: "Fire", RAISE_SHIELD: "Shield", DASH: "Dash",
  };
  const MECH_DIRS = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
  const MECH_DIR_LEFT = { N: "W", W: "S", S: "E", E: "N" };
  const MECH_DIR_RIGHT = { N: "E", E: "S", S: "W", W: "N" };
  const MECH_STEP_MS = 1450;
  const MECH_TAUUNT_HOLD_MS = 1700;

  function mechSignature() {
    const s = mechState;
    return [
      mechLoadState, mechError, mechBusy ? "busy" : "",
      mechView, mechMenuSteps, mechSoundOn ? "sound" : "mute",
      mechQueue.join(","),
      mechAnim ? "anim" : "",
      mechConfetti.length ? "confetti" : "",
      s ? `${s.phase}:${s.roundNumber}:${s.winner || ""}:${s.waitingForTheo ? "wait" : ""}:${s.stepsPerRound || ""}` : "",
      s ? `${s.humanMech?.hp}:${s.humanMech?.x},${s.humanMech?.y},${s.humanMech?.dir}:${s.humanMech?.lockedQueue ? "locked" : ""}` : "",
      s ? `${s.theoMech?.hp}:${s.theoMech?.x},${s.theoMech?.y},${s.theoMech?.dir}:${s.theoMech?.locked ? "locked" : ""}` : "",
      s ? `${s.stats?.humanWins || 0}:${s.stats?.theoWins || 0}:${s.stats?.draws || 0}` : "",
    ].join("|");
  }

  async function mechRequest(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      headers: { "content-type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      throw new Error(payload.error || `mech request failed (${response.status})`);
    }
    return payload;
  }

  function mechStopTimers() {
    window.clearTimeout(mechFallbackTimer);
    window.clearInterval(mechPollTimer);
    window.clearInterval(mechTheoPollTimer);
    mechFallbackTimer = 0;
    mechPollTimer = 0;
    mechTheoPollTimer = 0;
  }

  function mechResetView() {
    mechStopTimers();
    mechMusicStop();
    mechState = null;
    mechLoadState = "idle";
    mechError = "";
    mechBusy = false;
    mechQueue = [];
    mechRenderSignature = "";
    mechAnim = null;
    mechAnimatedRound = 0;
    mechParticles = [];
    mechConfetti = [];
    mechConfettiMatch = "";
    mechMatchLive = false;
    mechView = "menu";
    mechMenuLasers = [];
    mechMenuMotes = [];
    mechCanvas = null;
    mechCtx = null;
    mechMenuCanvas = null;
    mechMenuCtx = null;
    if (mechRaf) window.cancelAnimationFrame?.(mechRaf);
    if (mechMenuRaf) window.cancelAnimationFrame?.(mechMenuRaf);
    mechRaf = 0;
    mechMenuRaf = 0;
  }

  // ---- Mech Tactics: synth soundtrack ------------------------------------
  // A tiny two-voice loop (bass pulse + pentatonic arp) built from oscillators
  // so the game ships music without audio files. Browsers only allow audio to
  // start after a gesture, so the first tap on the menu arms the context.
  const MECH_BASS = [55.0, 43.65, 65.41, 49.0];
  const MECH_ARP = [220.0, 261.63, 329.63, 440.0, 392.0, 329.63, 261.63, 220.0];
  const MECH_TEMPO = 104;

  function mechAudioEnsure() {
    if (mechAudioCtx) {
      if (mechAudioCtx.state === "suspended") mechAudioCtx.resume().catch(() => {});
      return mechAudioCtx;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      mechAudioCtx = new Ctx();
      mechMusicMaster = mechAudioCtx.createGain();
      mechMusicMaster.gain.value = 0.09;
      mechMusicMaster.connect(mechAudioCtx.destination);
    } catch {
      mechAudioCtx = null;
    }
    return mechAudioCtx;
  }

  function mechPluck(ctx, destination, frequency, time, duration, type, volume, cutoff) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, time);
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(cutoff, time);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(volume, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(destination);
    osc.start(time);
    osc.stop(time + duration + 0.05);
  }

  function mechMusicScheduleStep(step, time) {
    const ctx = mechAudioCtx;
    if (!ctx || !mechMusicMaster) return;
    if (step % 4 === 0) {
      mechPluck(ctx, mechMusicMaster, MECH_BASS[(step / 4) % MECH_BASS.length], time, 0.38, "sawtooth", 0.32, 240);
    }
    if (step % 2 === 1) {
      mechPluck(ctx, mechMusicMaster, MECH_ARP[step % MECH_ARP.length], time, 0.16, "triangle", 0.16, 2200);
    }
    if (step % 8 === 0) {
      mechPluck(ctx, mechMusicMaster, 110.0, time, 0.08, "square", 0.06, 900);
    }
  }

  function mechMusicStart() {
    const ctx = mechAudioEnsure();
    if (!ctx || !mechSoundOn) return;
    if (mechMusicTimer) return;
    mechMusicStep = 0;
    mechMusicNextTime = ctx.currentTime + 0.08;
    mechMusicTimer = window.setInterval(() => {
      const audio = mechAudioCtx;
      if (!audio || !mechSoundOn) return;
      const stepLength = 60 / MECH_TEMPO / 2;
      while (mechMusicNextTime < audio.currentTime + 0.28) {
        mechMusicScheduleStep(mechMusicStep, mechMusicNextTime);
        mechMusicStep = (mechMusicStep + 1) % 32;
        mechMusicNextTime += stepLength;
      }
    }, 80);
  }

  function mechMusicStop() {
    if (mechMusicTimer) window.clearInterval(mechMusicTimer);
    mechMusicTimer = 0;
  }

  function mechMusicToggle() {
    mechSoundOn = !mechSoundOn;
    if (mechSoundOn) mechMusicStart();
    else mechMusicStop();
    mechRenderSignature = "";
    renderMechApp();
  }

  // ---- Mech Tactics: animated menu backdrop + win confetti ----------------
  function mechMenuSeed() {
    if (mechMenuLasers.length) return;
    const colors = ["#ff8b5c", "#5cc8ff", "#ff5c8a", "#ffd166", "#8dff9e"];
    for (let i = 0; i < 7; i += 1) {
      const angle = (i / 7) * Math.PI * 2 + 0.4;
      mechMenuLasers.push({
        x: 40 + Math.random() * 240,
        y: 60 + Math.random() * 320,
        vx: Math.cos(angle) * (46 + Math.random() * 40),
        vy: Math.sin(angle) * (46 + Math.random() * 40),
        color: colors[i % colors.length],
        trail: [],
      });
    }
    for (let i = 0; i < 26; i += 1) {
      mechMenuMotes.push({
        x: Math.random() * 360,
        y: Math.random() * 640,
        size: 0.6 + Math.random() * 1.8,
        drift: 4 + Math.random() * 10,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  function mechMenuBindCanvas() {
    const canvas = root.querySelector("[data-mech-menu-canvas]");
    if (!canvas || typeof canvas.getContext !== "function") return;
    mechMenuCanvas = canvas;
    mechMenuCtx = canvas.getContext("2d");
    if (!mechMenuCtx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(240, Math.floor(canvas.clientWidth || canvas.getBoundingClientRect().width || 320));
    const h = Math.max(320, Math.floor(canvas.clientHeight || canvas.getBoundingClientRect().height || 560));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    mechMenuCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    mechMenuSeed();
    if (!mechMenuRaf && typeof window.requestAnimationFrame === "function") {
      mechMenuLastFrame = performance.now();
      const frame = (now) => {
        if (phoneApp !== MECH_ID || mechView !== "menu" || !mechMenuCanvas) {
          mechMenuRaf = 0;
          return;
        }
        const dt = Math.min(0.05, Math.max(0, (now - mechMenuLastFrame) / 1000));
        mechMenuLastFrame = now;
        mechMenuUpdate(dt);
        mechMenuRender();
        mechMenuRaf = window.requestAnimationFrame(frame);
      };
      mechMenuRaf = window.requestAnimationFrame(frame);
    }
  }

  function mechMenuUpdate(dt) {
    const w = mechMenuCanvas ? mechMenuCanvas.clientWidth || 360 : 360;
    const h = mechMenuCanvas ? mechMenuCanvas.clientHeight || 640 : 640;
    for (const laser of mechMenuLasers) {
      laser.x += laser.vx * dt;
      laser.y += laser.vy * dt;
      if (laser.x < 6 || laser.x > w - 6) {
        laser.vx *= -1;
        laser.x = Math.max(6, Math.min(w - 6, laser.x));
      }
      if (laser.y < 6 || laser.y > h - 6) {
        laser.vy *= -1;
        laser.y = Math.max(6, Math.min(h - 6, laser.y));
      }
      laser.trail.push([laser.x, laser.y]);
      if (laser.trail.length > 18) laser.trail.shift();
    }
    for (const mote of mechMenuMotes) {
      mote.phase += dt * 0.7;
      mote.y -= mote.drift * dt;
      mote.x += Math.sin(mote.phase) * dt * 8;
      if (mote.y < -6) {
        mote.y = h + 6;
        mote.x = Math.random() * w;
      }
    }
  }

  function mechMenuRender() {
    const ctx = mechMenuCtx;
    const canvas = mechMenuCanvas;
    if (!ctx || !canvas) return;
    const w = canvas.clientWidth || 360;
    const h = canvas.clientHeight || 640;
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, "#1c1220");
    bg.addColorStop(0.55, "#12141f");
    bg.addColorStop(1, "#0c0e15");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Slow drifting grid
    const drift = (performance.now() / 6000) % 40;
    ctx.strokeStyle = "rgba(140, 120, 190, 0.1)";
    ctx.lineWidth = 1;
    for (let x = -40 + drift; x < w + 40; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + 24, h);
      ctx.stroke();
    }
    for (let y = -40 + drift; y < h + 40; y += 40) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y + 16);
      ctx.stroke();
    }

    for (const laser of mechMenuLasers) {
      if (laser.trail.length > 1) {
        ctx.lineWidth = 2.2;
        for (let i = 1; i < laser.trail.length; i += 1) {
          const alpha = (i / laser.trail.length) * 0.55;
          ctx.strokeStyle = laser.color;
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.moveTo(laser.trail[i - 1][0], laser.trail[i - 1][1]);
          ctx.lineTo(laser.trail[i][0], laser.trail[i][1]);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = laser.color;
      ctx.beginPath();
      ctx.arc(laser.x, laser.y, 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.beginPath();
      ctx.arc(laser.x, laser.y, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const mote of mechMenuMotes) {
      ctx.fillStyle = "rgba(210, 200, 255, 0.35)";
      ctx.beginPath();
      ctx.arc(mote.x, mote.y, mote.size, 0, Math.PI * 2);
      ctx.fill();
    }

    const vignette = ctx.createRadialGradient(w / 2, h * 0.42, h * 0.18, w / 2, h * 0.42, h * 0.72);
    vignette.addColorStop(0, "rgba(0,0,0,0)");
    vignette.addColorStop(1, "rgba(8, 6, 14, 0.72)");
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, w, h);
  }

  function mechSpawnConfetti() {
    const colors = ["#ff8b5c", "#5cc8ff", "#ffd166", "#ff5c8a", "#8dff9e", "#c792ff", "#fff3d6"];
    for (let i = 0; i < 130; i += 1) {
      mechConfetti.push({
        x: Math.random(),
        y: -0.1 - Math.random() * 0.55,
        vx: (Math.random() - 0.5) * 0.32,
        vy: 0.16 + Math.random() * 0.3,
        size: 5 + Math.random() * 8,
        color: colors[i % colors.length],
        angle: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 8,
        sway: 0.4 + Math.random() * 1.6,
        phase: Math.random() * Math.PI * 2,
        life: 1,
      });
    }
  }

  function mechCelebrateIfNeeded() {
    const s = mechState;
    if (!s || s.phase !== "finished" || s.winner !== "human") return;
    if (mechConfettiMatch === s.matchId) return;
    mechConfettiMatch = s.matchId;
    mechSpawnConfetti();
  }

  function mechUpdateConfetti(dt) {
    for (const piece of mechConfetti) {
      piece.phase += dt * piece.sway * 2.4;
      piece.x += (piece.vx + Math.sin(piece.phase) * 0.12) * dt;
      piece.y += piece.vy * dt;
      piece.angle += piece.spin * dt;
      if (piece.y > 1.15) piece.life = 0;
    }
    mechConfetti = mechConfetti.filter((piece) => piece.life > 0);
  }

  function mechDrawConfetti(ctx, w, h) {
    for (const piece of mechConfetti) {
      ctx.save();
      ctx.translate(piece.x * w, piece.y * h);
      ctx.rotate(piece.angle);
      ctx.fillStyle = piece.color;
      ctx.fillRect(-piece.size / 2, -piece.size / 3, piece.size, piece.size * 0.62);
      ctx.restore();
    }
  }

  async function loadMechState(options = {}) {
    const token = ++mechLoadToken;
    if (!options.quiet) {
      mechLoadState = "loading";
      mechError = "";
      renderMechApp();
    }
    try {
      const data = await mechRequest("/api/apps/mech-tactics/state");
      if (token !== mechLoadToken) return;
      mechState = data;
      mechLoadState = "ready";
      mechStartReplayIfNeeded();
      renderMechApp();
    } catch (error) {
      if (token !== mechLoadToken) return;
      if (!options.quiet) {
        mechLoadState = "error";
        mechError = error.message;
        renderMechApp();
      }
    }
  }

  function mechStartReplayIfNeeded() {
    const replay = mechState && mechState.lastRoundReplay;
    if (!replay || typeof replay.round !== "number") return;
    if (replay.round <= mechAnimatedRound) return;
    mechAnimatedRound = replay.round;
    mechAnim = { replay, elapsed: 0 };
  }

  function mechQueueCommand(command) {
    if (!MECH_COMMANDS.includes(command)) return;
    if (!mechState || mechState.phase !== "planning" || mechState.humanMech?.lockedQueue) return;
    if (mechQueue.length >= mechStepsCount()) return;
    mechQueue = [...mechQueue, command];
    mechRenderSignature = "";
    renderMechApp();
  }

  function mechClearQueue() {
    mechQueue = [];
    mechRenderSignature = "";
    renderMechApp();
  }

  async function mechLockIn() {
    if (mechBusy || mechQueue.length !== mechStepsCount() || !mechState || mechState.phase !== "planning") return;
    if (mechState.humanMech?.lockedQueue) return;
    mechBusy = true;
    mechRenderSignature = "";
    renderMechApp();
    try {
      const data = await mechRequest("/api/apps/mech-tactics/action", {
        method: "POST",
        body: JSON.stringify({ action: "submit_queue", actor: "human", queue: mechQueue }),
      });
      mechState = data;
      mechQueue = [];
      mechBusy = false;
      mechStartReplayIfNeeded();
      renderMechApp();
      if (mechState.waitingForTheo) triggerMechTheo();
    } catch (error) {
      mechBusy = false;
      mechError = error.message;
      if (typeof showToast === "function") showToast(error.message);
      renderMechApp();
    }
  }

  async function mechNewMatch(steps) {
    if (mechBusy) return;
    const count = steps || mechState?.stepsPerRound || mechMenuSteps;
    mechBusy = true;
    mechQueue = [];
    mechAnim = null;
    mechConfetti = [];
    mechRenderSignature = "";
    renderMechApp();
    try {
      const data = await mechRequest("/api/apps/mech-tactics/action", {
        method: "POST",
        body: JSON.stringify({ action: "new_match", steps: count }),
      });
      mechState = data;
      mechMenuSteps = data.stepsPerRound || count;
      mechAnimatedRound = 0;
      mechConfettiMatch = "";
      mechMatchLive = true;
      mechView = "game";
      mechBusy = false;
      renderMechApp();
    } catch (error) {
      mechBusy = false;
      mechError = error.message;
      if (typeof showToast === "function") showToast(error.message);
      renderMechApp();
    }
  }

  function mechSetSteps(value) {
    const count = Number(value);
    if (!Number.isInteger(count) || count < 2 || count > 6) return;
    mechMenuSteps = count;
    mechAudioEnsure();
    if (mechSoundOn) mechMusicStart();
    mechRenderSignature = "";
    renderMechApp();
  }

  function mechStartDuel() {
    mechAudioEnsure();
    if (mechSoundOn) mechMusicStart();
    void mechNewMatch(mechMenuSteps);
  }

  function mechResumeMatch() {
    mechAudioEnsure();
    if (mechSoundOn) mechMusicStart();
    mechMatchLive = true;
    mechView = "game";
    mechRenderSignature = "";
    renderMechApp();
  }

  function mechGoMenu() {
    mechView = "menu";
    mechQueue = [];
    mechRenderSignature = "";
    renderMechApp();
    mechAudioEnsure();
    if (mechSoundOn) mechMusicStart();
  }

  function mechToggleSound() {
    mechAudioEnsure();
    mechMusicToggle();
  }

  function clearMechFallback() {
    window.clearTimeout(mechFallbackTimer);
    mechFallbackTimer = 0;
  }

  function triggerMechTheo() {
    if (!mechState || !mechState.waitingForTheo) return;
    window.dispatchEvent(new CustomEvent("aland:mech-agent-turn", {
      detail: { reason: "human locked in their 3 commands" },
    }));
    // Theo the model player goes first. If no provider is connected, or the
    // turn stalls, the server queues a fallback plan so the duel never freezes.
    clearMechFallback();
    const delay = window.providerConnected?.() === false ? 1400 : 16000;
    mechFallbackTimer = window.setTimeout(() => {
      mechFallbackTimer = 0;
      void mechAutoFallback();
    }, delay);
    window.clearInterval(mechTheoPollTimer);
    let rounds = 0;
    mechTheoPollTimer = window.setInterval(async () => {
      if (phoneApp !== MECH_ID || !mechState?.waitingForTheo) {
        window.clearInterval(mechTheoPollTimer);
        mechTheoPollTimer = 0;
        return;
      }
      rounds += 1;
      if (rounds > 30) {
        window.clearInterval(mechTheoPollTimer);
        mechTheoPollTimer = 0;
        return;
      }
      try {
        const data = await mechRequest("/api/apps/mech-tactics/state");
        mechState = data;
        mechStartReplayIfNeeded();
        if (!mechState.waitingForTheo) {
          clearMechFallback();
          window.clearInterval(mechTheoPollTimer);
          mechTheoPollTimer = 0;
        }
        renderMechApp();
      } catch { /* keep polling quietly */ }
    }, 1800);
  }

  async function mechAutoFallback() {
    if (!mechState?.waitingForTheo) return;
    try {
      const data = await mechRequest("/api/apps/mech-tactics/action", {
        method: "POST",
        body: JSON.stringify({ action: "auto_queue", actor: "theo" }),
      });
      mechState = data;
      mechStartReplayIfNeeded();
      renderMechApp();
    } catch (error) {
      if (typeof showToast === "function") showToast(`Mech Tactics: ${error.message}`);
    }
  }

  // ---- Mech Tactics: arena geometry helpers for the aim preview ----------
  function mechGridLookup(grid) {
    const walls = new Set((grid?.walls || []).map(([x, y]) => `${x},${y}`));
    const crates = new Set((grid?.crates || []).map(([x, y]) => `${x},${y}`));
    const mirrors = new Map((grid?.mirrors || []).map((m) => [`${m.x},${m.y}`, m.slash]));
    return { walls, crates, mirrors };
  }

  function mechTraceRay(x, y, dir, lookup, enemy) {
    const points = [[x, y]];
    let [dx, dy] = MECH_DIRS[dir] || [0, -1];
    let cx = x + dx;
    let cy = y + dy;
    let bounces = 0;
    for (let i = 0; i < 64; i += 1) {
      if (cx < 0 || cy < 0 || cx >= MECH_W || cy >= MECH_H) break;
      points.push([cx, cy]);
      const key = `${cx},${cy}`;
      if (lookup.walls.has(key) || lookup.crates.has(key)) break;
      const slash = lookup.mirrors.get(key);
      if (slash) {
        if (bounces >= 3) break;
        [dx, dy] = slash === "/" ? [-dy, -dx] : [dy, dx];
        bounces += 1;
        cx += dx;
        cy += dy;
        continue;
      }
      if (enemy && enemy.hp > 0 && enemy.x === cx && enemy.y === cy) break;
      cx += dx;
      cy += dy;
    }
    return { points, bounces };
  }

  function mechProjectQueue() {
    const s = mechState;
    if (!s || s.phase !== "planning" || !mechQueue.length) return null;
    const lookup = mechGridLookup(s.grid);
    const enemy = s.theoMech;
    let x = s.humanMech.x;
    let y = s.humanMech.y;
    let dir = s.humanMech.dir;
    const path = [[x, y]];
    const shells = [];
    const blockedBy = (tx, ty) => {
      const key = `${tx},${ty}`;
      if (tx < 0 || ty < 0 || tx >= MECH_W || ty >= MECH_H) return true;
      if (lookup.walls.has(key) || lookup.mirrors.has(key) || lookup.crates.has(key)) return true;
      return Boolean(enemy && enemy.hp > 0 && enemy.x === tx && enemy.y === ty);
    };
    for (const command of mechQueue) {
      if (command === "TURN_LEFT") {
        dir = MECH_DIR_LEFT[dir];
      } else if (command === "TURN_RIGHT") {
        dir = MECH_DIR_RIGHT[dir];
      } else if (command === "MOVE_FORWARD" || command === "STRAFE_LEFT" || command === "STRAFE_RIGHT") {
        const moveDir = command === "MOVE_FORWARD" ? dir : command === "STRAFE_LEFT" ? MECH_DIR_LEFT[dir] : MECH_DIR_RIGHT[dir];
        const [dx, dy] = MECH_DIRS[moveDir];
        if (!blockedBy(x + dx, y + dy)) {
          x += dx;
          y += dy;
        }
        path.push([x, y]);
      } else if (command === "DASH") {
        const [dx, dy] = MECH_DIRS[dir];
        for (let i = 0; i < 2; i += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (blockedBy(nx, ny) && !lookup.crates.has(`${nx},${ny}`)) break;
          if (nx < 0 || ny < 0 || nx >= MECH_W || ny >= MECH_H) break;
          if (lookup.walls.has(`${nx},${ny}`) || lookup.mirrors.has(`${nx},${ny}`)) break;
          if (enemy && enemy.hp > 0 && enemy.x === nx && enemy.y === ny) break;
          lookup.crates.delete(`${nx},${ny}`);
          x = nx;
          y = ny;
        }
        path.push([x, y]);
      } else if (command === "FIRE_SHELL") {
        shells.push(mechTraceRay(x, y, dir, lookup, enemy));
      }
    }
    return { path, shells, end: { x, y, dir } };
  }

  // ---- Mech Tactics: markup + canvas arena --------------------------------
  function mechAgentLabel() {
    return agentName() || "Theo";
  }

  function mechStatusPill() {
    const s = mechState;
    if (!s) return "Loading arena…";
    if (s.phase === "finished") {
      if (s.winner === "human") return "Victory!";
      if (s.winner === "theo") return `${mechAgentLabel()} wins the duel`;
      return "Draw";
    }
    if (mechAnim) return "Round Replay!";
    if (s.waitingForTheo) return `${mechAgentLabel()} Thinking…`;
    if (s.humanMech?.lockedQueue) return "Moves locked";
    const steps = mechStepsCount();
    if (mechQueue.length >= steps) return "Ready — Lock In!";
    const left = steps - mechQueue.length;
    return `Your Turn: Pick ${left} Move${left === 1 ? "" : "s"}`;
  }

  function mechHpPips(hp, side) {
    const pips = [];
    for (let i = 0; i < 3; i += 1) {
      pips.push(`<span class="mech-pip${i < hp ? ` is-on is-${side}` : ""}" aria-hidden="true"></span>`);
    }
    return pips.join("");
  }

  function mechNavMarkup() {
    const s = mechState;
    const score = `You ${s?.stats?.humanWins || 0} · ${s?.stats?.theoWins || 0} ${mechAgentLabel()}`;
    return `<header class="phone-app-nav mech-nav">
      <button class="phone-app-nav-back" type="button" data-phone-back aria-label="Back">${lucide("chevron-left")}</button>
      <span class="phone-app-nav-title">Mech Tactics</span>
      <span class="mech-nav-actions">
        <span class="mech-score-pill" aria-label="Match score ${escape(score)}">${escape(score)}</span>
        <button class="mech-sound-btn${mechSoundOn ? " is-on" : ""}" type="button" data-mech-sound aria-label="${mechSoundOn ? "Mute music" : "Unmute music"}">${lucide(mechSoundOn ? "volume-2" : "volume-x")}</button>
      </span>
    </header>`;
  }

  function mechHudMarkup() {
    const s = mechState;
    return `<div class="mech-hud">
      <div class="mech-hud-row">
        <span class="mech-hud-side is-human"><small>You</small>${mechHpPips(s.humanMech.hp, "human")}</span>
        <span class="mech-round-badge">Round ${s.roundNumber}${s.stepsPerRound ? ` · ${s.stepsPerRound} acts` : ""}</span>
        <span class="mech-hud-side is-theo"><small>${escape(mechAgentLabel())}</small>${mechHpPips(s.theoMech.hp, "theo")}</span>
      </div>
      <div class="mech-status-pill${s.waitingForTheo ? " is-waiting" : ""}${mechAnim ? " is-replay" : ""}">${escape(mechStatusPill())}</div>
    </div>`;
  }

  function mechStepsCount() {
    return mechState?.stepsPerRound || mechMenuSteps;
  }

  function mechSlotMarkup(index) {
    const command = mechQueue[index];
    return `<button class="mech-slot${command ? " is-filled" : ""}" type="button" data-mech-slot="${index}" aria-label="Command slot ${index + 1}${command ? ` ${command}` : " empty"}">
      <small>${index + 1}</small>
      <span>${command ? escape(MECH_COMMAND_LABELS[command] || command) : "—"}</span>
    </button>`;
  }

  function mechDockMarkup() {
    const s = mechState;
    const steps = mechStepsCount();
    const planning = s.phase === "planning" && !s.humanMech?.lockedQueue;
    const slots = Array.from({ length: steps }, (_, index) => mechSlotMarkup(index)).join("");
    const buttons = MECH_COMMANDS.map((command) => `
      <button class="mech-cmd" type="button" data-mech-cmd="${command}" ${planning && mechQueue.length < steps && !mechBusy ? "" : "disabled"}>
        ${escape(MECH_COMMAND_LABELS[command] || command)}
      </button>`).join("");
    return `<div class="mech-dock">
      <div class="mech-slots" style="grid-template-columns: repeat(${steps}, 1fr)">${slots}</div>
      <div class="mech-cmd-grid">${buttons}</div>
      <div class="mech-dock-actions">
        <button class="mech-secondary" type="button" data-mech-clear ${planning && mechQueue.length && !mechBusy ? "" : "disabled"}>${lucide("x")}<span>Clear</span></button>
        <button class="mech-primary" type="button" data-mech-lock ${planning && mechQueue.length === steps && !mechBusy ? "" : "disabled"}>${lucide("lock")}<span>Lock In Moves</span></button>
      </div>
    </div>`;
  }

  function mechMenuMarkup() {
    const s = mechState;
    const matchUnderway = Boolean(s && s.phase !== "finished" && (mechMatchLive || s.roundNumber > 1 || s.lastRoundReplay || s.humanMech?.lockedQueue));
    const stepsPicker = [2, 3, 4, 5, 6].map((value) => `
      <button class="mech-steps-option${mechMenuSteps === value ? " is-active" : ""}" type="button" data-mech-steps="${value}" aria-pressed="${mechMenuSteps === value}">
        ${value}
      </button>`).join("");
    return `<div class="mech-menu">
      <canvas class="mech-menu-canvas" data-mech-menu-canvas aria-hidden="true"></canvas>
      <div class="mech-menu-overlay">
        <p class="mech-menu-kicker">1v1 · Simultaneous-turn duel</p>
        <h1 class="mech-menu-title">Mech Tactics<em>Ricochet</em></h1>
        <div class="mech-menu-card">
          <p class="mech-menu-label">Actions per turn</p>
          <div class="mech-steps-picker" role="group" aria-label="Actions per turn">${stepsPicker}</div>
          <p class="mech-menu-hint">Each round you secretly queue <strong>${mechMenuSteps}</strong> commands, then both mechs execute them at once.</p>
        </div>
        <button class="mech-primary mech-menu-start" type="button" data-mech-start>${lucide("swords")}<span>Start Duel</span></button>
        ${matchUnderway ? `<button class="mech-secondary mech-menu-resume" type="button" data-mech-resume>${lucide("play")}<span>Resume Match</span></button>` : ""}
        <p class="mech-menu-note">Bounce shells off the mirrors · dash through crates · raise your shield</p>
      </div>
    </div>`;
  }

  function mechGameMarkup() {
    return `${mechHudMarkup()}
      <canvas class="mech-canvas" data-mech-canvas aria-label="Ricochet tactical arena"></canvas>
      ${mechDockMarkup()}
      <div class="mech-footer">
        <button class="mech-secondary" type="button" data-mech-menu ${mechBusy ? "disabled" : ""}>${lucide("layout-grid")}<span>Menu</span></button>
        <button class="mech-secondary" type="button" data-mech-new ${mechBusy ? "disabled" : ""}>${lucide("rotate-ccw")}<span>New Match</span></button>
      </div>`;
  }

  function mechAppMarkup() {
    const body = mechLoadState === "loading" && !mechState
      ? `<div class="mech-loading"><span class="achess-spinner" aria-hidden="true"></span><strong>Deploying mechs</strong><p>Building the ricochet arena…</p></div>`
      : mechLoadState === "error" && !mechState
        ? `<div class="achess-error">${lucide("wifi-off")}<strong>Could not reach the arena</strong><p>${escape(mechError || "The server is unavailable.")}</p><button type="button" class="achess-primary" data-mech-retry>Try again</button></div>`
        : mechView === "menu"
          ? mechMenuMarkup()
          : mechGameMarkup();
    return `${mechNavMarkup()}
      <div class="phone-app-viewport mech-viewport${mechView === "menu" ? " is-menu" : ""}" data-app="mech-tactics" style="--phone-app-accent:#c45c3e">
        ${body}
      </div>`;
  }

  function renderMechApp() {
    if (phoneApp !== MECH_ID) return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    mechCelebrateIfNeeded();
    const signature = mechSignature();
    if (signature === mechRenderSignature && appShell.innerHTML) {
      if (mechView === "menu") mechMenuBindCanvas();
      else mechBindCanvas();
      return;
    }
    const viewport = appShell.querySelector(".phone-app-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    appShell.innerHTML = mechAppMarkup();
    mechRenderSignature = signature;
    const nextViewport = appShell.querySelector(".phone-app-viewport");
    if (nextViewport) nextViewport.scrollTop = scroll;
    if (mechView === "menu") mechMenuBindCanvas();
    else mechBindCanvas();
    if (typeof refreshIcons === "function") refreshIcons();
  }

  function mechBindCanvas() {
    const canvas = root.querySelector("[data-mech-canvas]");
    if (!canvas || typeof canvas.getContext !== "function") return;
    mechCanvas = canvas;
    mechCtx = canvas.getContext("2d");
    if (!mechCtx) return;
    mechResizeCanvas();
    mechEnsureLoop();
  }

  function mechResizeCanvas() {
    const canvas = mechCanvas;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // clientWidth is the layout width, unlike getBoundingClientRect it ignores
    // the launch-animation transform. The buffer is sized to the arena's 9:11
    // ratio so the grid reaches every edge of the screen.
    const w = Math.max(240, Math.floor(canvas.clientWidth || canvas.getBoundingClientRect().width || 320));
    const h = Math.round((w * MECH_H) / MECH_W);
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    if (mechCtx) mechCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function mechEnsureLoop() {
    if (mechRaf || phoneApp !== MECH_ID || !mechCanvas || !mechCtx) return;
    if (typeof window.requestAnimationFrame !== "function") return;
    mechLastFrame = performance.now();
    const frame = (now) => {
      if (phoneApp !== MECH_ID || !mechCanvas) {
        mechRaf = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (now - mechLastFrame) / 1000));
      mechLastFrame = now;
      mechUpdate(dt);
      mechRender();
      mechRaf = window.requestAnimationFrame(frame);
    };
    mechRaf = window.requestAnimationFrame(frame);
  }

  function mechUpdate(dt) {
    if (mechAnim) {
      mechAnim.elapsed += dt * 1000;
      const steps = mechAnim.replay?.steps?.length || 0;
      const total = steps * MECH_STEP_MS + MECH_TAUUNT_HOLD_MS;
      if (mechAnim.elapsed >= total) {
        mechAnim = null;
        // One repaint so the status pill drops "Round Replay!" when it ends.
        mechRenderSignature = "";
        renderMechApp();
      }
    }
    mechUpdateConfetti(dt);
    for (const p of mechParticles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt * 1.4;
    }
    mechParticles = mechParticles.filter((p) => p.life > 0);
  }

  function mechSpawnSparks(gx, gy, color, count) {
    const geom = mechGeometry();
    if (!geom) return;
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 30 + Math.random() * 90;
      mechParticles.push({
        x: geom.px(gx), y: geom.py(gy),
        vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
        life: 0.45 + Math.random() * 0.35,
        size: 2 + Math.random() * 3,
        color,
      });
    }
  }

  function mechGeometry() {
    const canvas = mechCanvas;
    if (!canvas) return null;
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 360;
    const cell = Math.min(w / MECH_W, h / MECH_H);
    const ox = (w - cell * MECH_W) / 2;
    const oy = (h - cell * MECH_H) / 2;
    return {
      w, h, cell, ox, oy,
      px: (gx) => ox + gx * cell + cell / 2,
      py: (gy) => oy + gy * cell + cell / 2,
    };
  }

  function mechSmooth(t) {
    const clamped = Math.max(0, Math.min(1, t));
    return clamped * clamped * (3 - 2 * clamped);
  }

  function mechDisplayActors() {
    const s = mechState;
    const anim = mechAnim;
    const base = {
      human: { x: s.humanMech.x, y: s.humanMech.y, dir: s.humanMech.dir, hp: s.humanMech.hp },
      theo: { x: s.theoMech.x, y: s.theoMech.y, dir: s.theoMech.dir, hp: s.theoMech.hp },
    };
    if (!anim || !anim.replay) return base;
    const steps = anim.replay.steps || [];
    if (!steps.length) return base;
    const stepIdx = Math.min(steps.length - 1, Math.floor(anim.elapsed / MECH_STEP_MS));
    const step = steps[stepIdx];
    const inStep = anim.elapsed - stepIdx * MECH_STEP_MS;
    const moveFrac = mechSmooth(inStep / (MECH_STEP_MS * 0.42));
    const prevHp = (actor) => (stepIdx === 0 ? anim.replay.start[actor].hp : steps[stepIdx - 1].hp[actor]);
    const out = {};
    for (const actor of ["human", "theo"]) {
      const move = (step.moves || []).find((m) => m.actor === actor && m.kind !== "shell_crate");
      const from = move ? move.from : [base[actor].x, base[actor].y];
      const to = move ? move.to : from;
      out[actor] = {
        x: from[0] + (to[0] - from[0]) * moveFrac,
        y: from[1] + (to[1] - from[1]) * moveFrac,
        dir: move ? (moveFrac < 1 ? move.dirBefore : move.dirAfter) : base[actor].dir,
        hp: inStep < MECH_STEP_MS * 0.55 ? prevHp(actor) : step.hp[actor],
      };
    }
    return out;
  }

  function mechDrawPolyline(ctx, points, geom, progress, color, width) {
    if (!points || points.length < 2) return;
    const segments = [];
    let total = 0;
    for (let i = 1; i < points.length; i += 1) {
      const x0 = geom.px(points[i - 1][0]);
      const y0 = geom.py(points[i - 1][1]);
      const x1 = geom.px(points[i][0]);
      const y1 = geom.py(points[i][1]);
      const len = Math.hypot(x1 - x0, y1 - y0);
      segments.push({ x0, y0, x1, y1, len });
      total += len;
    }
    let remaining = total * Math.max(0, Math.min(1, progress));
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(segments[0].x0, segments[0].y0);
    for (const seg of segments) {
      if (remaining <= 0) break;
      if (remaining >= seg.len) {
        ctx.lineTo(seg.x1, seg.y1);
        remaining -= seg.len;
      } else {
        const t = remaining / seg.len;
        ctx.lineTo(seg.x0 + (seg.x1 - seg.x0) * t, seg.y0 + (seg.y1 - seg.y0) * t);
        remaining = 0;
      }
    }
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = Math.max(1, width * 0.4);
    ctx.stroke();
  }

  function mechRender() {
    const ctx = mechCtx;
    const s = mechState;
    if (!ctx || !s) return;
    const geom = mechGeometry();
    if (!geom) return;
    const { w, h, cell, px, py } = geom;
    const actors = mechDisplayActors();

    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, "#16141c");
    bg.addColorStop(1, "#0e1016");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const grid = s.grid || {};
    // Floor + grid lines
    ctx.strokeStyle = "rgba(120, 130, 170, 0.12)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= MECH_W; x += 1) {
      ctx.beginPath();
      ctx.moveTo(geom.ox + x * cell, geom.oy);
      ctx.lineTo(geom.ox + x * cell, geom.oy + MECH_H * cell);
      ctx.stroke();
    }
    for (let y = 0; y <= MECH_H; y += 1) {
      ctx.beginPath();
      ctx.moveTo(geom.ox, geom.oy + y * cell);
      ctx.lineTo(geom.ox + MECH_W * cell, geom.oy + y * cell);
      ctx.stroke();
    }

    // Hazards
    for (const [hx, hy] of grid.hazards || []) {
      const cx = px(hx);
      const cy = py(hy);
      const pulse = 0.55 + 0.2 * Math.sin(Date.now() / 260);
      ctx.fillStyle = `rgba(255, 90, 60, ${0.22 * pulse + 0.12})`;
      ctx.fillRect(cx - cell * 0.42, cy - cell * 0.42, cell * 0.84, cell * 0.84);
      ctx.fillStyle = `rgba(255, 140, 90, ${0.5 * pulse + 0.2})`;
      for (let i = -1; i <= 1; i += 1) {
        ctx.fillRect(cx + i * cell * 0.22 - 1.5, cy - cell * 0.3, 3, cell * 0.6);
      }
    }
    // Pickups
    for (const pickup of grid.pickups || []) {
      const cx = px(pickup.x);
      const cy = py(pickup.y);
      ctx.fillStyle = "rgba(90, 220, 150, 0.85)";
      ctx.beginPath();
      ctx.moveTo(cx, cy - cell * 0.22);
      ctx.lineTo(cx + cell * 0.22, cy);
      ctx.lineTo(cx, cy + cell * 0.22);
      ctx.lineTo(cx - cell * 0.22, cy);
      ctx.closePath();
      ctx.fill();
    }
    // Crates
    for (const [cx, cy] of grid.crates || []) {
      const x = geom.ox + cx * cell;
      const y = geom.oy + cy * cell;
      ctx.fillStyle = "#7a5232";
      ctx.fillRect(x + 2, y + 2, cell - 4, cell - 4);
      ctx.strokeStyle = "#a97b4a";
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 3, y + 3, cell - 6, cell - 6);
      ctx.beginPath();
      ctx.moveTo(x + 3, y + 3);
      ctx.lineTo(x + cell - 3, y + cell - 3);
      ctx.moveTo(x + cell - 3, y + 3);
      ctx.lineTo(x + 3, y + cell - 3);
      ctx.stroke();
    }
    // Solid walls
    for (const [wx, wy] of grid.walls || []) {
      const x = geom.ox + wx * cell;
      const y = geom.oy + wy * cell;
      ctx.fillStyle = "#3b4052";
      ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      ctx.fillRect(x + 3, y + 3, cell - 6, cell * 0.3);
    }
    // Ricochet mirrors
    for (const mirror of grid.mirrors || []) {
      const x = geom.ox + mirror.x * cell;
      const y = geom.oy + mirror.y * cell;
      const cx = x + cell / 2;
      const cy = y + cell / 2;
      ctx.strokeStyle = "rgba(255, 120, 220, 0.28)";
      ctx.lineWidth = cell * 0.34;
      ctx.beginPath();
      if (mirror.slash === "/") {
        ctx.moveTo(x + cell * 0.18, y + cell * 0.82);
        ctx.lineTo(x + cell * 0.82, y + cell * 0.18);
      } else {
        ctx.moveTo(x + cell * 0.18, y + cell * 0.18);
        ctx.lineTo(x + cell * 0.82, y + cell * 0.82);
      }
      ctx.stroke();
      ctx.strokeStyle = "#ff9ae8";
      ctx.lineWidth = Math.max(2, cell * 0.12);
      ctx.stroke();
      ctx.fillStyle = "rgba(255, 200, 250, 0.9)";
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(2, cell * 0.07), 0, Math.PI * 2);
      ctx.fill();
    }

    // Aim preview for the queued commands
    const projection = mechProjectQueue();
    if (projection) {
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = "rgba(120, 210, 255, 0.75)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      projection.path.forEach(([gx, gy], index) => {
        if (index === 0) ctx.moveTo(px(gx), py(gy));
        else ctx.lineTo(px(gx), py(gy));
      });
      ctx.stroke();
      ctx.setLineDash([]);
      for (const shell of projection.shells) {
        mechDrawPolyline(ctx, shell.points, geom, 1, "rgba(120, 210, 255, 0.55)", 2);
      }
    }

    // Tread tracks under mechs that moved during the current replay step
    if (mechAnim && mechAnim.replay) {
      const steps = mechAnim.replay.steps || [];
      const treadIdx = Math.min(steps.length - 1, Math.floor(mechAnim.elapsed / MECH_STEP_MS));
      const treadStep = steps[treadIdx];
      const treadFrac = Math.min(1, (mechAnim.elapsed - treadIdx * MECH_STEP_MS) / (MECH_STEP_MS * 0.42));
      for (const move of treadStep?.moves || []) {
        if (move.kind === "shell_crate") continue;
        if (move.from[0] === move.to[0] && move.from[1] === move.to[1]) continue;
        const x0 = px(move.from[0]);
        const y0 = py(move.from[1]);
        const x1 = px(move.to[0]);
        const y1 = py(move.to[1]);
        const ex = x0 + (x1 - x0) * treadFrac;
        const ey = y0 + (y1 - y0) * treadFrac;
        const angle = Math.atan2(y1 - y0, x1 - x0);
        const nx = Math.cos(angle + Math.PI / 2) * cell * 0.18;
        const ny = Math.sin(angle + Math.PI / 2) * cell * 0.18;
        ctx.strokeStyle = "rgba(190, 175, 165, 0.3)";
        ctx.lineWidth = 3;
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(x0 + nx * side, y0 + ny * side);
          ctx.lineTo(ex + nx * side, ey + ny * side);
          ctx.stroke();
        }
      }
    }

    // Mechs
    const drawMech = (actor, mech, isHuman) => {
      const cx = px(mech.x);
      const cy = py(mech.y);
      const bodyColor = isHuman ? "#3f9bd8" : "#d8563f";
      const rim = isHuman ? "#9fd8ff" : "#ffb59f";
      ctx.save();
      ctx.translate(cx, cy);
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.beginPath();
      ctx.ellipse(0, cell * 0.16, cell * 0.36, cell * 0.16, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = bodyColor;
      ctx.strokeStyle = rim;
      ctx.lineWidth = 2;
      if (typeof ctx.roundRect === "function") {
        ctx.beginPath();
        ctx.roundRect(-cell * 0.32, -cell * 0.28, cell * 0.64, cell * 0.56, cell * 0.12);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(-cell * 0.32, -cell * 0.28, cell * 0.64, cell * 0.56);
        ctx.strokeRect(-cell * 0.32, -cell * 0.28, cell * 0.64, cell * 0.56);
      }
      const angle = { N: -Math.PI / 2, E: 0, S: Math.PI / 2, W: Math.PI }[mech.dir] ?? -Math.PI / 2;
      ctx.rotate(angle);
      ctx.fillStyle = rim;
      ctx.fillRect(0, -cell * 0.07, cell * 0.42, cell * 0.14);
      ctx.fillStyle = isHuman ? "#1d5c8f" : "#8f2d1d";
      ctx.beginPath();
      ctx.arc(0, 0, cell * 0.16, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      // HP pips
      for (let i = 0; i < 3; i += 1) {
        ctx.fillStyle = i < mech.hp ? rim : "rgba(255,255,255,0.15)";
        ctx.fillRect(cx - cell * 0.3 + i * cell * 0.22, cy - cell * 0.46, cell * 0.16, 4);
      }
      // Shield bubble
      const shieldsAfter = mechAnim && mechAnim.replay?.steps?.[Math.min(mechAnim.replay.steps.length - 1, Math.floor(mechAnim.elapsed / MECH_STEP_MS))]?.shieldsAfter;
      const shieldUp = shieldsAfter ? shieldsAfter[actor] : (actor === "human" ? s.humanMech.shieldActive : s.theoMech.shieldActive);
      if (shieldUp) {
        ctx.strokeStyle = "rgba(140, 220, 255, 0.8)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.46, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = "rgba(140, 220, 255, 0.25)";
        ctx.lineWidth = 8;
        ctx.stroke();
      }
    };
    drawMech("human", actors.human, true);
    drawMech("theo", actors.theo, false);

    // Replay projectiles + impacts
    if (mechAnim && mechAnim.replay) {
      const steps = mechAnim.replay.steps || [];
      const stepIdx = Math.min(steps.length - 1, Math.floor(mechAnim.elapsed / MECH_STEP_MS));
      const step = steps[stepIdx];
      const inStep = mechAnim.elapsed - stepIdx * MECH_STEP_MS;
      const projFrac = Math.max(0, (inStep - MECH_STEP_MS * 0.55) / (MECH_STEP_MS * 0.42));
      for (const shell of step?.projectiles || []) {
        const color = shell.actor === "human" ? "rgba(120, 210, 255, 0.95)" : "rgba(255, 150, 110, 0.95)";
        mechDrawPolyline(ctx, shell.points, geom, projFrac, color, Math.max(2, cell * 0.09));
        for (const bounce of shell.bounces || []) {
          if (projFrac > 0.6) {
            mechSpawnSparks(bounce.x, bounce.y, "#ff9ae8", 1);
          }
        }
        if (projFrac >= 1) {
          const end = shell.points[shell.points.length - 1];
          if (end) {
            const isHit = Boolean(shell.hit);
            const explosion = isHit ? "#ffb347" : "#c8d0e0";
            mechSpawnSparks(end[0], end[1], explosion, isHit ? 4 : 2);
            ctx.fillStyle = isHit ? "rgba(255, 160, 70, 0.85)" : "rgba(200, 210, 230, 0.55)";
            ctx.beginPath();
            ctx.arc(px(end[0]), py(end[1]), cell * (isHit ? 0.3 : 0.18), 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }

    // Particles
    for (const p of mechParticles) {
      const alpha = Math.max(0, Math.min(1, p.life));
      ctx.fillStyle = p.color;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // Theo's taunt bubble during/after the replay
    const replay = mechAnim?.replay;
    if (replay && replay.taunt) {
      const bubbleX = px(actors.theo.x);
      const bubbleY = py(actors.theo.y) - cell * 0.95;
      const text = String(replay.taunt).slice(0, 80);
      ctx.font = "600 12px system-ui, sans-serif";
      const tw = Math.min(190, ctx.measureText(text).width + 18);
      ctx.fillStyle = "rgba(30, 22, 24, 0.92)";
      ctx.strokeStyle = "rgba(255, 150, 110, 0.8)";
      ctx.lineWidth = 1.5;
      if (typeof ctx.roundRect === "function") {
        ctx.beginPath();
        ctx.roundRect(bubbleX - tw / 2, bubbleY - 18, tw, 26, 8);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(bubbleX - tw / 2, bubbleY - 18, tw, 26);
        ctx.strokeRect(bubbleX - tw / 2, bubbleY - 18, tw, 26);
      }
      ctx.fillStyle = "#ffd9c9";
      ctx.textAlign = "center";
      ctx.fillText(text, bubbleX, bubbleY);
    }

    // Human banter bubble
    if (replay && replay.banter) {
      const bubbleX = px(actors.human.x);
      const bubbleY = py(actors.human.y) + cell * 0.85;
      const text = String(replay.banter).slice(0, 80);
      ctx.font = "600 12px system-ui, sans-serif";
      const tw = Math.min(190, ctx.measureText(text).width + 18);
      ctx.fillStyle = "rgba(18, 26, 38, 0.92)";
      ctx.strokeStyle = "rgba(120, 210, 255, 0.7)";
      ctx.lineWidth = 1.5;
      if (typeof ctx.roundRect === "function") {
        ctx.beginPath();
        ctx.roundRect(bubbleX - tw / 2, bubbleY - 12, tw, 26, 8);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(bubbleX - tw / 2, bubbleY - 12, tw, 26);
        ctx.strokeRect(bubbleX - tw / 2, bubbleY - 12, tw, 26);
      }
      ctx.fillStyle = "#cfeaff";
      ctx.textAlign = "center";
      ctx.fillText(text, bubbleX, bubbleY + 4);
    }

    // Victory confetti rains over the arena.
    if (mechConfetti.length) mechDrawConfetti(ctx, w, h);
  }

  // ---- Reddit: mobile feed + connected account ---------------------------
  function redditSignature() {
    return [
      redditView, redditSubreddit, redditSort, redditQuery,
      redditLoading ? "loading" : "", redditError,
      redditConfig ? `${redditConfig.configured}:${redditConfig.userConnected}:${redditConfig.username}:${redditConfig.lastError}` : "",
      redditPosts.map((post) => post.id).join(","),
      redditPost?.id || "", redditComments.length,
      redditInbox.map((message) => message.id).join(","),
      redditSelectedMessage?.id || "", redditStatus, redditNotice, redditComposeKind,
    ].join("|");
  }

  async function redditRequest(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      ...options,
      headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) },
    });
    let data = {};
    try { data = await response.json(); } catch { /* empty body */ }
    if (!response.ok) {
      const error = new Error(data.error || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function redditResetView() {
    redditView = "feed";
    redditSubreddit = "popular";
    redditSort = "hot";
    redditQuery = "";
    redditPosts = [];
    redditAfter = "";
    redditLoading = false;
    redditError = "";
    redditConfig = null;
    redditPost = null;
    redditComments = [];
    redditInbox = [];
    redditSelectedMessage = null;
    redditStatus = "idle";
    redditNotice = "";
    redditComposeKind = "self";
    redditRenderSignature = "";
  }

  async function loadRedditConfig() {
    try {
      const data = await redditRequest("/api/reddit/config");
      redditConfig = data.config || null;
    } catch (error) {
      redditConfig = redditConfig || { configured: false, userConnected: false, lastError: error.message };
    }
    if (phoneApp === "reddit") renderRedditApp();
  }

  async function loadRedditFeed(options = {}) {
    const token = ++redditLoadToken;
    const append = options.append === true;
    redditLoading = true;
    if (!append) {
      redditPosts = [];
      redditAfter = "";
    }
    redditError = "";
    renderRedditApp();
    try {
      const params = new URLSearchParams({
        subreddit: redditSubreddit, sort: redditSort, limit: "25",
      });
      if (redditQuery.trim()) params.set("query", redditQuery.trim());
      if (append && redditAfter) params.set("after", redditAfter);
      const data = await redditRequest(`/api/reddit/feed?${params.toString()}`);
      if (token !== redditLoadToken) return;
      redditPosts = append ? [...redditPosts, ...(data.posts || [])] : (data.posts || []);
      redditAfter = data.after || "";
      if (data.config) redditConfig = data.config;
      redditStatus = "ready";
    } catch (error) {
      if (token !== redditLoadToken) return;
      redditError = error.message;
      redditStatus = "error";
    }
    redditLoading = false;
    renderRedditApp();
  }

  async function loadRedditPost(postId, subreddit) {
    const token = ++redditLoadToken;
    redditView = "post";
    redditLoading = true;
    redditError = "";
    redditPost = null;
    redditComments = [];
    renderRedditApp();
    try {
      const params = new URLSearchParams({ id: postId, limit: "50" });
      if (subreddit) params.set("subreddit", subreddit);
      const data = await redditRequest(`/api/reddit/post?${params.toString()}`);
      if (token !== redditLoadToken) return;
      redditPost = data.post || null;
      redditComments = data.comments || [];
      redditStatus = "ready";
    } catch (error) {
      if (token !== redditLoadToken) return;
      redditError = error.message;
      redditStatus = "error";
    }
    redditLoading = false;
    renderRedditApp();
  }

  async function loadRedditInbox() {
    const token = ++redditLoadToken;
    redditView = "inbox";
    redditLoading = true;
    redditError = "";
    redditInbox = [];
    redditSelectedMessage = null;
    renderRedditApp();
    try {
      const data = await redditRequest("/api/reddit/inbox?limit=30");
      if (token !== redditLoadToken) return;
      redditInbox = data.messages || [];
      redditStatus = "ready";
    } catch (error) {
      if (token !== redditLoadToken) return;
      redditError = error.message;
      redditStatus = "error";
    }
    redditLoading = false;
    renderRedditApp();
  }

  function renderRedditApp() {
    if (phoneApp !== "reddit") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".reddit-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    appShell.innerHTML = redditAppMarkup();
    redditRenderSignature = redditSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextViewport = appShell.querySelector(".reddit-viewport");
    if (nextViewport) nextViewport.scrollTop = scroll;
  }

  function redditNavMarkup() {
    return `<header class="phone-app-nav reddit-nav">
      <button class="phone-app-back" type="button" data-phone-back aria-label="Back to phone home">${lucide("chevron-left")}<span>Phone</span></button>
      <span class="phone-app-nav-title reddit-wordmark">reddit</span>
      <button class="reddit-nav-action" type="button" data-reddit-refresh aria-label="Refresh Reddit">${lucide("refresh-cw")}</button>
    </header>`;
  }

  function redditBottomNavMarkup() {
    const items = [
      ["feed", "Home", "home"],
      ["inbox", "Inbox", "inbox"],
      ["compose", "Post", "plus-square"],
      ["settings", "Settings", "settings"],
    ];
    return `<nav class="reddit-tabbar" aria-label="Reddit sections">
      ${items.map(([view, label, glyph]) => `<button class="${classes("reddit-tab", redditView === view ? "is-active" : "")}" type="button" data-reddit-view="${view}" aria-pressed="${redditView === view}">
        ${lucide(glyph)}<span>${escape(label)}</span>
      </button>`).join("")}
    </nav>`;
  }

  function redditConnectBanner() {
    if (redditConfig?.configured && !redditConfig?.lastError) return "";
    const copy = redditConfig?.lastError || "Add a Reddit client ID and secret to load the live feed.";
    return `<button class="reddit-connect-banner" type="button" data-reddit-view="settings">
      ${lucide("plug")}<span><strong>${redditConfig?.configured ? "Reddit needs attention" : "Connect Reddit"}</strong><small>${escape(copy)}</small></span>${lucide("chevron-right")}
    </button>`;
  }

  function redditFeedMarkup() {
    const chips = [["popular", "Popular"], ["all", "All"], ["news", "News"], ["aww", "Aww"], ["AskReddit", "AskReddit"], ["todayilearned", "Today I Learned"]];
    const sorts = [["hot", "Hot"], ["new", "New"], ["top", "Top"]];
    return `<div class="reddit-feed">
      <div class="reddit-portal-head">
        <span class="reddit-portal-mark">r/</span>
        <div class="reddit-portal-copy">
          <span>${redditQuery.trim() ? `Search · “${escape(redditQuery.trim())}”` : `r/${escape(redditSubreddit)}`}</span>
          <strong>${redditQuery.trim() ? "Search results" : redditSubreddit === "popular" ? "Popular right now" : `The latest from r/${escape(redditSubreddit)}`}</strong>
        </div>
        <span class="reddit-live-dot" aria-label="Reddit feed"></span>
      </div>
      <form class="reddit-search-form" data-reddit-search-form>
        ${lucide("search")}
        <input type="search" name="q" value="${escape(redditQuery)}" placeholder="Search Reddit" autocomplete="off" aria-label="Search Reddit" />
        <button type="submit" aria-label="Run search">${lucide("arrow-right")}</button>
      </form>
      ${redditConnectBanner()}
      <div class="reddit-chip-row" role="tablist" aria-label="Subreddits">
        ${chips.map(([value, label]) => `<button class="${classes("reddit-chip", redditSubreddit === value && !redditQuery.trim() ? "is-active" : "")}" type="button" data-reddit-subreddit="${value}">${escape(label)}</button>`).join("")}
      </div>
      <div class="reddit-sort-row">
        ${sorts.map(([value, label]) => `<button class="${classes("reddit-sort", redditSort === value ? "is-active" : "")}" type="button" data-reddit-sort="${value}">${escape(label)}</button>`).join("")}
        <span>${redditPosts.length} posts</span>
      </div>
      ${redditError ? `<div class="reddit-error-card">${lucide("wifi-off")}<strong>Could not load Reddit</strong><p>${escape(redditError)}</p><button type="button" data-reddit-view="settings">Open Reddit settings</button></div>` : ""}
      ${redditLoading && !redditPosts.length ? `<div class="reddit-skeleton">${Array.from({ length: 4 }).map(() => `<span></span>`).join("")}</div>` : ""}
      ${redditPosts.length ? `<div class="reddit-post-list">${redditPosts.map(redditPostCardMarkup).join("")}</div>` : (!redditLoading && !redditError ? `<div class="reddit-empty">${lucide("search-x")}<strong>No posts here</strong><p>Try another subreddit or search term.</p></div>` : "")}
      ${redditAfter && redditPosts.length ? `<button class="reddit-load-more" type="button" data-reddit-load-more>${redditLoading ? "Loading…" : "Load more posts"}</button>` : ""}
    </div>`;
  }

  function redditTime(value) {
    const stamp = Number(value) || 0;
    if (!stamp) return "";
    const seconds = Math.max(0, Math.floor(Date.now() / 1000 - stamp));
    if (seconds < 60) return `${seconds}s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
    return `${Math.floor(seconds / 86400)}d`;
  }

  function redditPostCardMarkup(post) {
    const thumb = post.thumbnail ? `<img src="/api/reddit/image?url=${encodeURIComponent(post.thumbnail)}" alt="" loading="lazy" />` : "";
    const body = post.isSelf && post.selftext ? `<p>${escape(post.selftext.slice(0, 180))}${post.selftext.length > 180 ? "…" : ""}</p>` : "";
    return `<article class="reddit-post-card" data-reddit-post="${escape(post.id)}" data-reddit-post-sub="${escape(post.subreddit)}" role="button" tabindex="0">
      <div class="reddit-post-meta"><span class="reddit-sub-pill">r/${escape(post.subreddit)}</span><span>u/${escape(post.author)}</span><span>${redditTime(post.created)}</span></div>
      <div class="reddit-post-body">
        <div class="reddit-post-copy">
          <h3>${escape(post.title)}</h3>
          ${body}
          ${post.flair ? `<span class="reddit-flair">${escape(post.flair)}</span>` : ""}
        </div>
        ${thumb ? `<span class="reddit-thumb">${thumb}</span>` : ""}
      </div>
      <div class="reddit-post-foot">
        <span>${lucide("arrow-up")}${escape(String(post.score))}</span>
        <span>${lucide("message-circle")}${escape(String(post.comments))}</span>
        ${post.domain && !post.isSelf ? `<span class="reddit-domain">${escape(post.domain)}</span>` : ""}
      </div>
    </article>`;
  }

  function redditCommentMarkup(comment) {
    return `<article class="reddit-comment" style="--reddit-depth:${Math.min(4, comment.depth || 0)}">
      <div class="reddit-comment-meta"><strong>u/${escape(comment.author || "deleted")}</strong><span>${redditTime(comment.created)}</span><span>${lucide("arrow-up")}${escape(String(comment.score))}</span></div>
      <p>${escape(comment.body || "")}</p>
    </article>`;
  }

  function redditPostDetailMarkup() {
    if (redditLoading && !redditPost) {
      return `<div class="reddit-detail"><button class="reddit-back-row" type="button" data-reddit-view="feed">${lucide("chevron-left")}Back to feed</button><div class="reddit-skeleton">${Array.from({ length: 4 }).map(() => `<span></span>`).join("")}</div></div>`;
    }
    if (redditError || !redditPost) {
      return `<div class="reddit-detail"><button class="reddit-back-row" type="button" data-reddit-view="feed">${lucide("chevron-left")}Back to feed</button><div class="reddit-error-card">${lucide("wifi-off")}<strong>Could not open this post</strong><p>${escape(redditError || "The post is unavailable.")}</p></div></div>`;
    }
    const post = redditPost;
    return `<div class="reddit-detail">
      <button class="reddit-back-row" type="button" data-reddit-view="feed">${lucide("chevron-left")}Back to feed</button>
      <article class="reddit-detail-post">
        <div class="reddit-post-meta"><span class="reddit-sub-pill">r/${escape(post.subreddit)}</span><span>u/${escape(post.author)}</span><span>${redditTime(post.created)}</span></div>
        <h2>${escape(post.title)}</h2>
        ${post.selftext ? `<p class="reddit-selftext">${escape(post.selftext)}</p>` : ""}
        ${post.url && !post.isSelf ? `<a class="reddit-link-out" href="${escape(post.url)}" target="_blank" rel="noopener noreferrer">${lucide("external-link")}${escape(post.domain || "Open link")}</a>` : ""}
        <div class="reddit-post-foot"><span>${lucide("arrow-up")}${escape(String(post.score))}</span><span>${lucide("message-circle")}${escape(String(post.comments))}</span>${post.flair ? `<span class="reddit-flair">${escape(post.flair)}</span>` : ""}</div>
      </article>
      <section class="reddit-comments">
        <div class="reddit-section-title"><strong>Comments</strong><span>${redditComments.length}</span></div>
        ${redditComments.length ? redditComments.map(redditCommentMarkup).join("") : `<p class="reddit-muted">No comments yet.</p>`}
      </section>
      ${redditConfig?.userConnected
        ? `<form class="reddit-reply-form" data-reddit-reply-form data-reddit-parent="${escape(post.name || `t3_${post.id}`)}">
            <label>Reply as u/${escape(redditConfig.username || "your account")}
              <textarea name="text" rows="3" placeholder="Add a comment…" required></textarea>
            </label>
            <button type="submit" class="reddit-primary">${lucide("send")}Reply</button>
          </form>`
        : `<button class="reddit-connect-inline" type="button" data-reddit-view="settings">${lucide("plug")}Connect Reddit to comment</button>`}
    </div>`;
  }

  function redditInboxMarkup() {
    if (!redditConfig?.userConnected) {
      return `<div class="reddit-inbox">
        <div class="reddit-section-hero"><span class="reddit-section-icon">${lucide("inbox")}</span><h2>Reddit messages</h2><p>Connect a Reddit account to read your inbox and send private messages.</p></div>
        <button class="reddit-primary" type="button" data-reddit-view="settings">${lucide("plug")}Connect Reddit</button>
      </div>`;
    }
    if (redditSelectedMessage) {
      const message = redditSelectedMessage;
      return `<div class="reddit-inbox">
        <button class="reddit-back-row" type="button" data-reddit-inbox-back>${lucide("chevron-left")}Inbox</button>
        <article class="reddit-message-detail">
          <span class="reddit-post-meta"><span>u/${escape(message.author)}</span><span>${redditTime(message.created)}</span></span>
          <h2>${escape(message.subject || "(no subject)")}</h2>
          <p>${escape(message.body || "")}</p>
          <div class="reddit-message-actions">
            ${message.unread ? `<button type="button" class="reddit-secondary" data-reddit-mark-read="${escape(message.name || message.id)}">${lucide("check")}Mark read</button>` : ""}
          </div>
          <form class="reddit-reply-form" data-reddit-message-form data-reddit-to="${escape(message.author)}">
            <label>Message u/${escape(message.author)}
              <input name="subject" value="Re: ${escape(message.subject || "your message")}" maxlength="300" />
              <textarea name="text" rows="3" placeholder="Write a private message…" required></textarea>
            </label>
            <button type="submit" class="reddit-primary">${lucide("send")}Send message</button>
          </form>
        </article>
      </div>`;
    }
    return `<div class="reddit-inbox">
      <div class="reddit-section-title"><strong>Inbox</strong><span>${redditInbox.length}</span></div>
      ${redditError ? `<div class="reddit-error-card">${lucide("wifi-off")}<strong>Could not load messages</strong><p>${escape(redditError)}</p></div>` : ""}
      ${redditLoading ? `<div class="reddit-skeleton">${Array.from({ length: 3 }).map(() => `<span></span>`).join("")}</div>` : ""}
      ${redditInbox.length ? `<div class="reddit-message-list">${redditInbox.map((message) => `<button class="reddit-message-row${message.unread ? " is-unread" : ""}" type="button" data-reddit-message="${escape(message.id)}">
        <span class="reddit-message-avatar">u/</span>
        <span class="reddit-message-copy"><strong>${escape(message.subject || "(no subject)")}</strong><small>u/${escape(message.author)} · ${redditTime(message.created)}</small><p>${escape((message.body || "").slice(0, 110))}</p></span>
        ${message.unread ? `<span class="reddit-unread-dot" aria-label="Unread"></span>` : ""}
      </button>`).join("")}</div>` : (!redditLoading && !redditError ? `<div class="reddit-empty">${lucide("inbox")}<strong>Inbox is empty</strong><p>New Reddit messages will appear here.</p></div>` : "")}
    </div>`;
  }

  function redditComposeMarkup() {
    if (!redditConfig?.userConnected) {
      return `<div class="reddit-compose">
        <div class="reddit-section-hero"><span class="reddit-section-icon">${lucide("plus-square")}</span><h2>Create a post</h2><p>Connect a Reddit account before posting or commenting.</p></div>
        <button class="reddit-primary" type="button" data-reddit-view="settings">${lucide("plug")}Connect Reddit</button>
      </div>`;
    }
    return `<div class="reddit-compose">
      <div class="reddit-section-title"><strong>Create a post</strong><span>u/${escape(redditConfig.username || "agent")}</span></div>
      <form class="reddit-form" data-reddit-compose-form>
        <label>Subreddit<input name="subreddit" value="${escape(redditSubreddit === "popular" ? "" : redditSubreddit)}" placeholder="AskReddit" required /></label>
        <label>Title<input name="title" maxlength="300" placeholder="What's on your mind?" required /></label>
        <label>Type<select name="kind" data-reddit-kind>
          <option value="self" ${redditComposeKind === "self" ? "selected" : ""}>Text post</option>
          <option value="link" ${redditComposeKind === "link" ? "selected" : ""}>Link post</option>
        </select></label>
        <label data-reddit-text-field ${redditComposeKind === "link" ? "hidden" : ""}>Body<textarea name="text" rows="5" placeholder="Write something worth reading…"></textarea></label>
        <label data-reddit-url-field ${redditComposeKind === "link" ? "" : "hidden"}>URL<input name="url" type="url" placeholder="https://example.com" /></label>
        <label class="reddit-check"><input type="checkbox" name="nsfw" /> Mark as NSFW</label>
        ${redditNotice ? `<p class="reddit-notice">${escape(redditNotice)}</p>` : ""}
        <button class="reddit-primary" type="submit">${lucide("send")}Post to Reddit</button>
      </form>
    </div>`;
  }

  function redditSettingsMarkup() {
    const config = redditConfig || {};
    const status = config.configured
      ? config.lastError
        ? `Needs attention · ${config.lastError}`
        : config.userConnected
          ? `Connected as u/${config.username || "Reddit account"}`
          : "Read-only · add account credentials to post or read messages"
      : "Not connected";
    return `<div class="reddit-settings">
      <div class="reddit-section-title"><strong>Reddit connection</strong><span>${config.authMode === "refresh_token" ? "refresh token" : config.authMode === "password" ? "password" : config.authMode === "app_only" ? "app only" : "off"}</span></div>
      <div class="reddit-connection-status ${config.configured && !config.lastError ? "is-ok" : "is-off"}">
        <span class="reddit-connect-dot"></span><span><strong>${escape(status)}</strong><small>${config.userConnected ? "Posting, replies, and messages are enabled." : "Browsing uses Reddit OAuth. Add account credentials to post or read messages."}</small></span>
      </div>
      <div class="reddit-help-card">
        ${lucide("info")}<p>Create a Reddit app at <a href="https://www.reddit.com/prefs/apps" target="_blank" rel="noopener noreferrer">reddit.com/prefs/apps</a>. Use type <strong>script</strong> for a username/password login, or type <strong>web app</strong> with a permanent refresh token. Scopes: identity, read, submit, edit, privatemessages, mysubreddits.</p>
      </div>
      <form class="reddit-form" data-reddit-config-form>
        <label>Client ID<input name="clientId" value="${escape(config.clientId || "")}" autocomplete="off" required /></label>
        <label>Client secret<input name="clientSecret" type="password" placeholder="${config.hasSecret ? "Saved — leave blank to keep" : "Reddit app secret"}" autocomplete="off" ${config.hasSecret ? "" : "required"} /></label>
        <label>Username <small>optional, for posting</small><input name="username" value="${escape(config.username || "")}" placeholder="your reddit username" autocomplete="off" /></label>
        <label>Password <small>optional, for posting</small><input name="password" type="password" placeholder="${config.hasPassword ? "Saved — leave blank to keep" : "Reddit password"}" autocomplete="off" /></label>
        <label>Refresh token <small>optional, preferred</small><input name="refreshToken" type="password" placeholder="${config.hasRefreshToken ? "Saved — leave blank to keep" : "Permanent refresh token"}" autocomplete="off" /></label>
        ${redditNotice ? `<p class="reddit-notice">${escape(redditNotice)}</p>` : ""}
        <button class="reddit-primary" type="submit">${lucide("save")}Save &amp; test</button>
      </form>
      ${config.configured ? `<button class="reddit-disconnect" type="button" data-reddit-disconnect>${lucide("trash-2")}Disconnect Reddit</button>` : ""}
    </div>`;
  }

  function redditAppMarkup() {
    const content = redditView === "post" ? redditPostDetailMarkup()
      : redditView === "inbox" ? redditInboxMarkup()
        : redditView === "compose" ? redditComposeMarkup()
          : redditView === "settings" ? redditSettingsMarkup()
            : redditFeedMarkup();
    return `${redditNavMarkup()}
      <div class="phone-app-viewport reddit-viewport" data-app="reddit" style="--phone-app-accent:#ff4500">
        ${content}
      </div>
      ${redditBottomNavMarkup()}`;
  }

  function redditSwitchView(view) {
    if (!["feed", "inbox", "compose", "settings"].includes(view)) return;
    redditNotice = "";
    redditError = "";
    if (view === "feed") {
      redditView = "feed";
      renderRedditApp();
      if (!redditPosts.length) loadRedditFeed();
    } else if (view === "inbox") {
      loadRedditInbox();
    } else if (view === "compose") {
      redditView = "compose";
      renderRedditApp();
    } else {
      redditView = "settings";
      renderRedditApp();
      loadRedditConfig();
    }
  }

  function redditOpenMessage(messageId) {
    redditSelectedMessage = redditInbox.find((message) => message.id === messageId) || null;
    renderRedditApp();
  }

  async function saveRedditConfig(form) {
    const values = new FormData(form);
    const payload = {
      clientId: String(values.get("clientId") || "").trim(),
      clientSecret: String(values.get("clientSecret") || "").trim(),
      username: String(values.get("username") || "").trim(),
      password: String(values.get("password") || ""),
      refreshToken: String(values.get("refreshToken") || "").trim(),
    };
    redditStatus = "saving";
    redditNotice = "Saving and testing Reddit…";
    renderRedditApp();
    try {
      const data = await redditRequest("/api/reddit/config", {
        method: "POST", body: JSON.stringify(payload),
      });
      redditConfig = data.config || redditConfig;
      redditNotice = data.ok ? "Reddit connected." : (data.error || "Reddit could not connect.");
      redditStatus = data.ok ? "ready" : "error";
      if (data.ok) setTimeout(() => { if (phoneApp === "reddit") loadRedditFeed(); }, 250);
    } catch (error) {
      redditNotice = error.message;
      redditStatus = "error";
    }
    renderRedditApp();
  }

  async function disconnectReddit() {
    redditStatus = "saving";
    redditNotice = "Disconnecting…";
    renderRedditApp();
    try {
      const data = await redditRequest("/api/reddit/config", { method: "DELETE" });
      redditConfig = data.config || null;
      redditPosts = [];
      redditAfter = "";
      redditNotice = "Reddit disconnected.";
      redditStatus = "ready";
    } catch (error) {
      redditNotice = error.message;
      redditStatus = "error";
    }
    renderRedditApp();
  }

  async function submitRedditPost(form) {
    const values = new FormData(form);
    redditStatus = "saving";
    redditNotice = "Posting to Reddit…";
    renderRedditApp();
    try {
      const data = await redditRequest("/api/reddit/submit", {
        method: "POST",
        body: JSON.stringify({
          subreddit: String(values.get("subreddit") || "").trim(),
          title: String(values.get("title") || "").trim(),
          kind: String(values.get("kind") || "self"),
          text: String(values.get("text") || ""),
          url: String(values.get("url") || "").trim(),
          nsfw: values.get("nsfw") === "on",
        }),
      });
      redditNotice = data.url ? `Posted · ${data.url}` : "Posted to Reddit.";
      redditStatus = "ready";
      redditView = "feed";
      if (typeof showToast === "function") showToast("Posted to Reddit");
      loadRedditFeed();
    } catch (error) {
      redditNotice = error.message;
      redditStatus = "error";
      redditView = "compose";
      renderRedditApp();
    }
  }

  async function submitRedditReply(form) {
    const values = new FormData(form);
    const parent = form.dataset.redditParent || (redditPost ? (redditPost.name || `t3_${redditPost.id}`) : "");
    redditStatus = "saving";
    redditNotice = "Posting reply…";
    renderRedditApp();
    try {
      await redditRequest("/api/reddit/comment", {
        method: "POST",
        body: JSON.stringify({ parentId: parent, text: String(values.get("text") || "") }),
      });
      redditNotice = "Reply posted.";
      redditStatus = "ready";
      if (typeof showToast === "function") showToast("Reply posted");
      if (redditPost) loadRedditPost(redditPost.id, "");
      else renderRedditApp();
    } catch (error) {
      redditNotice = error.message;
      redditStatus = "error";
      renderRedditApp();
    }
  }

  async function submitRedditMessage(form) {
    const values = new FormData(form);
    redditStatus = "saving";
    redditNotice = "Sending message…";
    renderRedditApp();
    try {
      await redditRequest("/api/reddit/message", {
        method: "POST",
        body: JSON.stringify({
          to: form.dataset.redditTo || String(values.get("to") || "").trim(),
          subject: String(values.get("subject") || "").trim(),
          text: String(values.get("text") || ""),
        }),
      });
      redditNotice = "Message sent.";
      redditStatus = "ready";
      if (typeof showToast === "function") showToast("Message sent");
      redditSelectedMessage = null;
      loadRedditInbox();
    } catch (error) {
      redditNotice = error.message;
      redditStatus = "error";
      renderRedditApp();
    }
  }

  async function markRedditMessageRead(messageId) {
    try {
      await redditRequest("/api/reddit/mark-read", {
        method: "POST", body: JSON.stringify({ messageId }),
      });
      redditInbox = redditInbox.map((message) => (
        message.id === messageId || message.name === messageId ? { ...message, unread: false } : message
      ));
      if (redditSelectedMessage) redditSelectedMessage = { ...redditSelectedMessage, unread: false };
      redditNotice = "Marked as read.";
    } catch (error) {
      redditNotice = error.message;
    }
    renderRedditApp();
  }

  async function refreshRedditView() {
    if (redditView === "inbox") loadRedditInbox();
    else if (redditView === "post" && redditPost) loadRedditPost(redditPost.id, redditPost.subreddit);
    else if (redditView === "settings") loadRedditConfig();
    else loadRedditFeed();
  }

  const AEMAIL_FOLDERS = [
    ["inbox", "Inbox", "inbox"],
    ["starred", "Starred", "star"],
    ["sent", "Sent", "send"],
    ["drafts", "Drafts", "file-pen-line"],
    ["all", "All Mail", "mails"],
    ["trash", "Trash", "trash-2"],
  ];
  const AEMAIL_ACCENTS = ["#3971b8", "#c0644d", "#5a8a63", "#9b6aab", "#b3863f", "#4f7d8c"];

  function aemailFolderLabel(folder) {
    return (AEMAIL_FOLDERS.find(([id]) => id === folder) || AEMAIL_FOLDERS[0])[1];
  }

  function aemailFolderIcon(folder) {
    return (AEMAIL_FOLDERS.find(([id]) => id === folder) || AEMAIL_FOLDERS[0])[2];
  }

  function aemailConfigured() {
    return aemailConfig?.configured === true;
  }

  function aemailAddress() {
    return String(aemailConfig?.emailAddress || "");
  }

  function aemailDisplayName() {
    return String(aemailConfig?.displayName || "").trim() || "ALander";
  }

  function aemailInitial(value) {
    const text = String(value || "").trim();
    return text ? text.replace(/^["']/, "").charAt(0).toUpperCase() : "?";
  }

  function aemailAccent(seed) {
    const value = String(seed || "");
    let hash = 0;
    for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
    return AEMAIL_ACCENTS[hash % AEMAIL_ACCENTS.length];
  }

  function aemailTime(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    const sameDay = date.toDateString() === now.toDateString();
    if (sameDay) return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
  }

  function aemailFullTime(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat(undefined, {
      weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    }).format(date);
  }

  async function aemailRequest(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      ...options,
      headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) },
    });
    let data = {};
    try { data = await response.json(); } catch { /* empty body */ }
    if (!response.ok) {
      const error = new Error(data.error || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function aemailVisibleMessages() {
    const query = aemailQuery.trim().toLowerCase();
    if (!query) return aemailMessages;
    // When the server already filtered the synced SQLite cache for this query,
    // its results may include body-only matches that are not in the snippet.
    if (aemailFetchedQuery === aemailQuery.trim()) return aemailMessages;
    return aemailMessages.filter((message) => [
      message.fromName, message.fromAddr, message.subject, message.snippet,
      ...(Array.isArray(message.to) ? message.to : []),
    ].some((value) => String(value || "").toLowerCase().includes(query)));
  }

  async function loadAEmailConfig() {
    try {
      aemailConfig = await aemailRequest("/api/email/config");
    } catch {
      aemailConfig = { configured: false };
    }
    return aemailConfig;
  }

  async function loadAEmailMessages(options = {}) {
    if (!phoneOpen || phoneApp !== "aemail") return;
    const token = ++aemailLoadToken;
    aemailLoadState = "loading";
    aemailError = "";
    if (!options.quiet) renderAEmailApp({ focusSearch: options.focusSearch === true });
    let syncError = "";
    try {
      if (options.sync && aemailConfigured()) {
        try {
          await aemailRequest("/api/email/sync", { method: "POST" });
        } catch (error) {
          // Cached mail is still useful when the IMAP server is unreachable.
          syncError = String((error && error.message) || error);
        }
      }
      const params = new URLSearchParams({ folder: aemailFolder, limit: "80" });
      if (aemailQuery.trim()) params.set("query", aemailQuery.trim());
      const data = await aemailRequest(`/api/email/messages?${params.toString()}`);
      if (token !== aemailLoadToken || phoneApp !== "aemail") return;
      aemailMessages = Array.isArray(data.messages) ? data.messages : [];
      if (data.config) aemailConfig = data.config;
      aemailFetchedQuery = aemailQuery.trim();
      aemailLoadState = "ready";
      aemailError = syncError;
      if (syncError) showToast?.("Sync failed. Showing cached aEmail messages.");
    } catch (error) {
      if (token !== aemailLoadToken) return;
      aemailLoadState = "error";
      aemailError = String((error && error.message) || error);
    }
    renderAEmailApp({ focusSearch: options.focusSearch === true });
  }

  async function openAEmailMessage(id) {
    if (!id) return;
    aemailSelectedId = id;
    aemailSelectedMessage = null;
    aemailSelectedState = "loading";
    aemailView = "reader";
    renderAEmailApp();
    try {
      const data = await aemailRequest(`/api/email/messages/${encodeURIComponent(id)}`);
      if (aemailSelectedId !== id) return;
      aemailSelectedMessage = data.message || null;
      aemailSelectedState = "ready";
    } catch (error) {
      if (aemailSelectedId !== id) return;
      aemailSelectedState = "error";
      aemailError = String((error && error.message) || error);
    }
    if (aemailView === "reader") renderAEmailApp();
  }

  function closeAEmailReader() {
    aemailView = "list";
    aemailSelectedId = null;
    aemailSelectedMessage = null;
    aemailSelectedState = "idle";
    renderAEmailApp({ focusRow: true });
  }

  async function setAEmailReadState(id, isRead) {
    if (!id) return;
    try {
      const data = await aemailRequest(`/api/email/messages/${encodeURIComponent(id)}/read`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ is_read: !!isRead }),
      });
      const message = data && data.message ? data.message : null;
      if (message) {
        const index = aemailMessages.findIndex((entry) => entry && entry.id === message.id);
        if (index >= 0) aemailMessages[index] = { ...aemailMessages[index], ...message };
        if (aemailSelectedId === message.id) {
          aemailSelectedMessage = { ...(aemailSelectedMessage || {}), ...message };
        }
      }
      showToast?.(isRead ? "Marked as read." : "Marked as unread.");
    } catch (error) {
      aemailError = String((error && error.message) || error);
      showToast?.(aemailError || "Could not update read state.");
    }
    if (aemailView === "reader") renderAEmailApp();
    else renderAEmailListOnly();
  }


  function aemailEmptyMarkup() {
    if (!aemailConfigured()) {
      return `<div class="aemail-empty">
        ${lucide("mail-plus")}
        <strong>No email account connected</strong>
        <p>No email account connected for ${escape(aemailDisplayName())} yet. Configure IMAP/SMTP in Settings to let your agent send and receive real mail.</p>
        <span class="aemail-empty-tag">${lucide("user-cog")}Me → aEmail</span>
      </div>`;
    }
    const folder = aemailFolderLabel(aemailFolder);
    return `<div class="aemail-empty">
      ${lucide(aemailFolderIcon(aemailFolder))}
      <strong>Nothing in ${escape(folder)}</strong>
      <p>${aemailFolder === "inbox" ? "New mail addressed to the agent will appear here after an IMAP sync." : `The ${escape(folder)} folder is empty.`}</p>
    </div>`;
  }

  function aemailRowMarkup(message) {
    const sent = message.folder === "sent";
    const name = sent
      ? ((message.to || [])[0] || "Recipient")
      : (message.fromName || message.fromAddr || "Unknown sender");
    const accent = aemailAccent(sent ? name : (message.fromAddr || name));
    return `<button class="aemail-row${message.isRead ? "" : " is-unread"}" type="button" data-aemail-message="${escape(message.id)}" aria-label="Open email ${escape(message.subject || "(no subject)")}">
      <span class="aemail-row-avatar" style="--aemail-accent:${escape(accent)}" aria-hidden="true">${escape(aemailInitial(name))}</span>
      <span class="aemail-row-copy">
        <span class="aemail-row-top">
          <strong>${escape(name)}</strong>
          <span class="aemail-row-meta">${message.isStarred ? lucide("star") : ""}<time>${escape(aemailTime(message.timestamp))}</time></span>
        </span>
        <span class="aemail-row-subject">${escape(message.subject || "(no subject)")}</span>
        <span class="aemail-row-snippet">${escape(message.snippet || "No preview text.")}</span>
      </span>
    </button>`;
  }

  function aemailListMarkup() {
    if (!aemailConfigured()) return aemailEmptyMarkup();
    if (aemailLoadState === "loading" && !aemailMessages.length) {
      return `<div class="aemail-loading">${lucide("loader-circle")}<span>Checking ${escape(aemailFolderLabel(aemailFolder))}…</span></div>`;
    }
    if (aemailLoadState === "error") {
      return `<div class="aemail-empty aemail-error">
        ${lucide("triangle-alert")}
        <strong>Couldn't load aEmail</strong>
        <p>${escape(aemailError || "The mailbox is unavailable right now.")}</p>
        <button class="aemail-retry" type="button" data-aemail-retry>Try again</button>
      </div>`;
    }
    const messages = aemailVisibleMessages();
    if (!messages.length) {
      if (aemailQuery.trim()) {
        return `<div class="aemail-empty">
          ${lucide("search-x")}
          <strong>No matching mail</strong>
          <p>Nothing in ${escape(aemailFolderLabel(aemailFolder))} matches “${escape(aemailQuery.trim())}”.</p>
        </div>`;
      }
      return aemailEmptyMarkup();
    }
    return messages.map(aemailRowMarkup).join("");
  }

  function aemailDrawerMarkup() {
    if (!aemailDrawerOpen) return "";
    const address = aemailAddress();
    const rows = AEMAIL_FOLDERS.map(([id, label, iconName]) => `<button class="aemail-drawer-folder${aemailFolder === id ? " is-active" : ""}" type="button" data-aemail-folder="${id}">
      ${lucide(iconName)}<span>${escape(label)}</span>
    </button>`).join("");
    return `<div class="aemail-drawer-layer">
      <button class="aemail-drawer-scrim" type="button" data-aemail-drawer-close aria-label="Close folders"></button>
      <aside class="aemail-drawer" role="dialog" aria-modal="true" aria-label="aEmail folders">
        <header class="aemail-drawer-head">
          <span class="aemail-drawer-avatar" aria-hidden="true">${escape(aemailInitial(aemailDisplayName()))}</span>
          <span class="aemail-drawer-identity">
            <strong>${escape(aemailDisplayName())}</strong>
            <small>${address ? escape(address) : "No account connected"}</small>
          </span>
        </header>
        <nav class="aemail-drawer-nav" aria-label="Mail folders">${rows}</nav>
        <footer class="aemail-drawer-foot">
          ${lucide("lock")}
          <span><strong>Agent only</strong><small>${aemailConfigured() ? "Only the agent can send or modify mail." : "Connect an account in Me → aEmail."}</small></span>
        </footer>
      </aside>
    </div>`;
  }

  function aemailReaderMarkup() {
    const message = aemailSelectedMessage;
    let content = "";
    if (aemailSelectedState === "loading") {
      content = `<div class="aemail-loading">${lucide("loader-circle")}<span>Opening message…</span></div>`;
    } else if (aemailSelectedState === "error" || !message) {
      content = `<div class="aemail-empty aemail-error">${lucide("triangle-alert")}<strong>Couldn't open this email</strong><p>${escape(aemailError || "The message is no longer available.")}</p></div>`;
    } else {
      const name = message.fromName || message.fromAddr || "Unknown sender";
      const toLine = message.folder === "inbox" ? "to me" : `to ${(message.to || []).join(", ") || "recipient"}`;
      content = `<div class="aemail-reader-subject">
          <h2>${escape(message.subject || "(no subject)")}</h2>
          <span class="aemail-folder-pill">${escape(message.folderLabel || aemailFolderLabel(message.folder))}</span>
        </div>
        <article class="aemail-card">
          <header class="aemail-card-head">
            <span class="aemail-card-avatar" style="--aemail-accent:${escape(aemailAccent(message.fromAddr || name))}" aria-hidden="true">${escape(aemailInitial(name))}</span>
            <span class="aemail-card-from">
              <strong>${escape(name)}</strong>
              <small>${escape(message.fromAddr || "")}</small>
              <small class="aemail-card-to">${escape(toLine)}</small>
            </span>
            <time>${escape(aemailFullTime(message.timestamp))}</time>
          </header>
          <div class="aemail-card-body">${escape(message.bodyText || message.snippet || "This email has no text body.")}</div>
        </article>
        <div class="aemail-read-actions">
          ${message.isRead
            ? `<button type="button" class="aemail-read-toggle" data-aemail-mark-unread="${escape(message.id)}">${lucide("mail")}Mark unread</button>`
            : `<button type="button" class="aemail-read-toggle" data-aemail-mark-read="${escape(message.id)}">${lucide("mail-open")}Mark read</button>`}
          <span class="aemail-read-pill ${message.isRead ? "is-read" : "is-unread"}">${message.isRead ? "Read" : "Unread"}</span>
        </div>
        <div class="aemail-readonly-note">${lucide("eye-off")}<span>View only for reply, forward, and delete — those belong to ${escape(aemailDisplayName())}. Marking read/unread is allowed; already-read mail cannot be replied to.</span></div>`;
    }
    return `<div class="aemail-reader" data-aemail-reader>
      <header class="aemail-reader-nav">
        <button class="aemail-reader-back" type="button" data-aemail-reader-back aria-label="Back to ${escape(aemailFolderLabel(aemailFolder))}">${lucide("chevron-left")}</button>
        <span class="aemail-reader-nav-title">${lucide("lock")} View Only</span>
        <span class="aemail-reader-nav-spacer" aria-hidden="true"></span>
      </header>
      <div class="aemail-reader-scroll">${content}</div>
    </div>`;
  }

  function aemailAppMarkup() {
    const configured = aemailConfigured();
    const folderLabel = aemailFolderLabel(aemailFolder);
    const visible = aemailVisibleMessages();
    const address = aemailAddress();
    const syncLine = aemailConfig?.lastSyncedAt ? `Synced ${aemailTime(aemailConfig.lastSyncedAt)}` : "Not synced yet";
    const banner = `Viewing ${aemailDisplayName()}'s ${folderLabel} — Agent Only`;
    return `${appNavMarkup("aEmail")}
      <div class="phone-app-viewport phone-aemail-app" data-app="aemail" style="--phone-app-accent:#3971b8">
        <div class="aemail-topbar">
          <button class="aemail-hamburger" type="button" data-aemail-drawer-open aria-label="Open mail folders">${lucide("menu")}</button>
          <label class="aemail-search-pill">
            ${lucide("search")}
            <input type="search" data-aemail-search value="${escape(aemailQuery)}" placeholder="Search in aEmail" autocomplete="off" aria-label="Search synced aEmail messages" />
          </label>
          <span class="aemail-agent-avatar" title="${escape(address || "No account connected")}" aria-label="Agent mailbox ${escape(address || "not connected")}">${escape(aemailInitial(aemailDisplayName()))}</span>
          <span class="aemail-viewonly" title="View Only">${lucide("lock")}<small>View Only</small></span>
        </div>
        <div class="aemail-folder-head">
          <span class="aemail-folder-title">${escape(folderLabel.toUpperCase())}</span>
          <span class="aemail-folder-count">${visible.length}</span>
          <button class="aemail-refresh" type="button" data-aemail-refresh aria-label="Sync aEmail now" ${configured ? "" : "disabled"}>${lucide("refresh-cw")}</button>
        </div>
        <div class="aemail-banner" role="note">
          ${lucide("eye")}
          <span>${escape(banner)}</span>
        </div>
        ${aemailLoadState === "ready" && aemailError ? `<div class="aemail-sync-warning">${lucide("cloud-off")}<span>${escape(aemailError)}</span></div>` : ""}
        <div class="aemail-list">${aemailListMarkup()}</div>
        <p class="aemail-foot">${configured ? `${escape(address)} · ${escape(syncLine)} · read-only for you` : "Connect IMAP/SMTP in Me → aEmail to let the agent use real mail."}</p>
      </div>
      ${aemailDrawerMarkup()}
      ${aemailView === "reader" ? aemailReaderMarkup() : ""}`;
  }

  function renderAEmailApp(options = {}) {
    if (phoneApp !== "aemail") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-app-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    const search = appShell.querySelector("[data-aemail-search]");
    const searchWasFocused = search === document.activeElement;
    const caret = search && typeof search.selectionStart === "number" ? search.selectionStart : null;
    appShell.innerHTML = aemailAppMarkup();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextViewport = appShell.querySelector(".phone-app-viewport");
    if (nextViewport && options.preserveScroll !== false) nextViewport.scrollTop = scroll;
    const nextSearch = appShell.querySelector("[data-aemail-search]");
    if (nextSearch && (options.focusSearch || searchWasFocused)) {
      nextSearch.focus({ preventScroll: true });
      const position = caret === null ? nextSearch.value.length : caret;
      try { nextSearch.setSelectionRange(position, position); } catch { /* search inputs support this */ }
    }
    if (options.focusRow) appShell.querySelector("[data-aemail-message]")?.focus({ preventScroll: true });
  }

  function renderAEmailListOnly() {
    if (phoneApp !== "aemail") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const list = appShell.querySelector(".aemail-list");
    if (list) list.innerHTML = aemailListMarkup();
    const count = appShell.querySelector(".aemail-folder-count");
    if (count) count.textContent = String(aemailVisibleMessages().length);
    if (typeof refreshIcons === "function") refreshIcons();
  }

  async function bootstrapAEmail() {
    aemailLoadState = "loading";
    aemailMessages = [];
    renderAEmailApp();
    await loadAEmailConfig();
    await loadAEmailMessages({ quiet: true });
  }

  async function refreshAEmail() {
    if (!aemailConfigured()) {
      await loadAEmailConfig();
      await loadAEmailMessages();
      return;
    }
    await loadAEmailMessages({ sync: true });
    await loadAEmailConfig();
    if (phoneApp === "aemail" && aemailView === "list") renderAEmailApp();
  }

  function selectAEmailFolder(folder) {
    aemailDrawerOpen = false;
    if (aemailFolder === folder) {
      renderAEmailApp();
      return;
    }
    aemailFolder = folder;
    aemailMessages = [];
    aemailQuery = "";
    aemailFetchedQuery = "";
    aemailLoadState = "loading";
    renderAEmailApp();
    loadAEmailMessages({ quiet: true });
  }

  function handleAEmailSearchInput(value) {
    aemailQuery = value;
    renderAEmailListOnly();
    window.clearTimeout(aemailSearchTimer);
    aemailSearchTimer = window.setTimeout(() => {
      aemailSearchTimer = 0;
      loadAEmailMessages({ quiet: true, focusSearch: true });
    }, 280);
  }

  function alogEntries() {
    const merged = window.ALandTrace?.merged?.();
    if (Array.isArray(merged) && merged.length) return merged;
    // Fallback when the desktop trace helper is unavailable: merge the public
    // activity journal with the live trace so the app still shows the log.
    const activity = (Array.isArray(state.aLog) ? state.aLog : [])
      .filter((entry) => entry && entry.summary)
      .map((entry, index) => ({
        id: `activity-${index}`,
        at: entry.at,
        kind: "activity",
        icon: entry.icon || "notebook-pen",
        title: entry.summary,
        url: entry.url,
      }));
    const traces = Array.isArray(state.traceLog) ? state.traceLog : [];
    return [...traces, ...activity]
      .sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0));
  }

  function alogSignature() {
    const entries = alogEntries();
    const last = entries[0];
    return `${entries.length}|${last?.at || ""}|${last?.title || last?.summary || ""}|${last?.kind || ""}`;
  }

  const ALOG_KIND_LABELS = {
    heartbeat: "Heartbeat",
    provider: "Provider",
    response: "Reply",
    tool: "Tool",
    wallet: "Wallet",
    chat: "Chat",
    activity: "Activity",
    system: "System",
    error: "Error",
  };

  const ALOG_KIND_ICONS = {
    heartbeat: "activity",
    provider: "send",
    response: "message-square",
    tool: "wrench",
    wallet: "wallet-cards",
    chat: "message-circle",
    activity: "notebook-pen",
    system: "info",
    error: "triangle-alert",
  };

  function alogEntryBadges(entry) {
    const badges = [];
    const kind = entry.kind && ALOG_KIND_LABELS[entry.kind] ? entry.kind : "activity";
    badges.push(ALOG_KIND_LABELS[kind]);
    if (Number.isFinite(entry.tokens)) {
      const label = kind === "provider" ? "prompt" : kind === "response" ? "reply" : "tokens";
      badges.push(`${entry.tokens} ${label}`);
    }
    if (Number.isFinite(entry.cost)) badges.push(`${formatAL(entry.cost)} AL`);
    return badges;
  }

  function alogAppMarkup(options = {}) {
    const navLabel = options.navLabel || "aLog";
    const appKey = options.appKey || "alog";
    const accent = options.accent || "#c8795f";
    const title = options.title || "Live Activity";
    const subtitle = options.subtitle || "Activity journal and full live log";
    const entries = alogEntries();
    const cards = entries.map((entry) => {
      const titleText = entry.title || entry.summary || "";
      if (!titleText) return "";
      const link = typeof entry.url === "string" && /^(https?:\/\/|\/apps\/)/.test(entry.url) ? entry.url : "";
      const kind = entry.kind && ALOG_KIND_ICONS[entry.kind] ? entry.kind : "activity";
      const badges = alogEntryBadges(entry);
      return `<article class="phone-alog-entry" data-kind="${escape(kind)}">
        <span class="phone-alog-entry-icon" aria-hidden="true">${lucide(entry.icon || ALOG_KIND_ICONS[kind])}</span>
        <span class="phone-alog-entry-copy">
          <strong>${escape(titleText)}</strong>
          ${entry.detail ? `<p class="phone-alog-entry-detail">${escape(entry.detail)}</p>` : ""}
          <small>${entry.at ? escape(messageListTime(entry.at)) : "Logged"}${badges.length ? ` · ${escape(badges.join(" · "))}` : ""}${link ? ` · <a href="${escape(link)}" target="_blank" rel="noopener noreferrer">Open app</a>` : ""}</small>
        </span>
      </article>`;
    }).filter(Boolean).join("");
    const empty = `<div class="phone-alog-empty">
      ${lucide("notebook-pen")}
      <strong>No activity logged yet</strong>
      <p>My autonomous heartbeats, thoughts, tool calls, and room changes will appear here.</p>
    </div>`;
    return `${appNavMarkup(navLabel)}
      <div class="phone-app-viewport phone-alog-app" data-app="${escape(appKey)}" style="--phone-app-accent:${escape(accent)}">
        <header class="phone-alog-app-head">
          <span class="phone-live-badge"><i aria-hidden="true"></i>LIVE</span>
          <span class="phone-alog-app-title"><strong>${escape(title)}</strong><small>${escape(subtitle)}</small></span>
          <span class="phone-alog-app-count">${entries.length}</span>
        </header>
        <div class="phone-alog-app-list">
          ${cards || empty}
        </div>
      </div>`;
  }

  // aLog and aMonitor are the same live feed — one shared renderer, two entry points.
  function aMonitorAppMarkup() {
    return alogAppMarkup({
      navLabel: "aMonitor",
      appKey: "live",
      accent: "#4c4850",
      title: "aMonitor",
      subtitle: "Same live log as aLog · journal and full trace",
    });
  }

  function renderAlogApp() {
    if (phoneApp !== "alog" && phoneApp !== "live") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const list = appShell.querySelector(".phone-alog-app-list");
    const scroll = list ? list.scrollTop : 0;
    appShell.innerHTML = phoneApp === "live" ? aMonitorAppMarkup() : alogAppMarkup();
    alogRenderSignature = alogSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextList = appShell.querySelector(".phone-alog-app-list");
    if (nextList) nextList.scrollTop = scroll;
  }

  function walletRound(value) {
    return Math.round((Number(value) || 0) * 1000) / 1000;
  }

  // Formats an aCash amount. The unit shown in the UI is "AC"; the internal
  // ledger and API still call it "AL" (the compute-allocation unit), so this
  // helper only controls the human-facing number string.
  function walletAc(value) {
    const number = walletRound(value);
    return Object.is(number, -0) ? "0.000" : number.toFixed(3);
  }

  function walletTokens(value) {
    const number = Math.max(0, Math.round(Number(value) || 0));
    return typeof Intl !== "undefined" && Intl.NumberFormat
      ? new Intl.NumberFormat("en-US").format(number)
      : String(number);
  }

  function walletRate() {
    return Number(walletSummary?.conversionRate) || 26000;
  }

  function walletAccountData(account) {
    return walletSummary?.accounts?.[account] || {};
  }

  function walletCashBalance() {
    const value = walletAccountData("acash").balance;
    return Number.isFinite(Number(value)) ? Number(value) : (Number(state.agent?.cashBalance) || 0);
  }

  function walletTokenBalance() {
    const value = walletAccountData("tokens").balance;
    if (Number.isFinite(Number(value))) return Number(value);
    return Math.max(0, Math.round((Number(state.agent?.walletBalance) || 0) * walletRate()));
  }

  function walletFallbackSummary() {
    const cash = Number(state.agent?.cashBalance) || 0;
    const tokens = Math.max(0, Math.round((Number(state.agent?.walletBalance) || 0) * 26000));
    return {
      conversionRate: 26000,
      accounts: {
        acash: {
          balance: cash, currency: "AC", earned: 0, spent: 0, net: 0,
          earned30: 0, spent30: 0, net30: 0, transactions: 0, transactions30: 0,
          topIncome: "", topExpense: "",
        },
        tokens: {
          balance: tokens, balanceAl: walletRound(tokens / 26000), currency: "tok",
          earned: 0, spent: 0, earned30: 0, spent30: 0, transactions: 0,
          providerTokensUsed: Math.max(0, Math.round(Number(state.billing?.totalTokens) || 0)),
          cachedTokens: Math.max(0, Math.round(Number(state.billing?.cachedTokens) || 0)),
          uncachedPromptTokens: Math.max(0, Math.round(Number(state.billing?.uncachedPromptTokens) || 0)),
          heartbeatBurn: 0, activeBurn: 0, heartbeatBurn30: 0, activeBurn30: 0,
          usageByModel: {}, usageByEvent: {}, conversionRate: 26000,
        },
      },
    };
  }

  async function walletRequest(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      method: options.method || "GET",
      headers: {
        ...(options.body ? { "content-type": "application/json" } : {}),
        ...(options.headers || {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    let data = {};
    try { data = await response.json(); } catch { /* empty body */ }
    if (!response.ok || data.ok === false) {
      throw new Error(data.error || `Wallet returned ${response.status}`);
    }
    return data;
  }

  async function loadWallet(options = {}) {
    const token = ++walletLoadToken;
    walletLoadState = walletSummary ? "refreshing" : "loading";
    walletError = "";
    if (!options.quiet) renderWalletApp();
    if (typeof fetch !== "function") {
      walletLoadState = "ready";
      walletSummary = walletFallbackSummary();
      walletTransactions = [];
      renderWalletApp();
      return;
    }
    try {
      const [summary, entries] = await Promise.all([
        walletRequest("/api/wallet/summary?account=all&days=30"),
        walletRequest(`/api/wallet/transactions?account=${encodeURIComponent(walletAccount)}&limit=250`),
      ]);
      if (token !== walletLoadToken) return;
      walletSummary = summary && summary.accounts ? summary : walletFallbackSummary();
      walletTransactions = Array.isArray(entries.transactions) ? entries.transactions : [];
      walletLoadState = "ready";
      walletError = "";
    } catch (error) {
      if (token !== walletLoadToken) return;
      walletLoadState = walletSummary ? "ready" : "error";
      walletError = error?.message || "The wallet ledger is unreachable";
      if (!walletSummary) walletSummary = walletFallbackSummary();
    }
    renderWalletApp();
  }

  function walletResetView() {
    walletLoadToken += 1;
    walletAccount = "acash";
    walletQuery = "";
    walletFilter = "all";
    walletSummary = null;
    walletTransactions = [];
    walletLoadState = "idle";
    walletError = "";
    walletBusy = false;
    walletNotice = "";
    walletSheet = null;
  }

  function walletFilteredTransactions() {
    const query = walletQuery.trim().toLowerCase();
    return walletTransactions.filter((entry) => {
      if (!entry) return false;
      if (walletFilter === "credit" || walletFilter === "debit") {
        if (entry.direction !== walletFilter) return false;
      } else if (walletFilter !== "all" && entry.category !== walletFilter) {
        return false;
      }
      if (!query) return true;
      return [entry.title, entry.subtitle, entry.referenceId, entry.category]
        .filter(Boolean).join(" ").toLowerCase().includes(query);
    });
  }

  function walletDateLabel(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Activity";
    const now = new Date();
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diff = Math.round((today - day) / 86400000);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    try {
      return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    } catch {
      return date.toISOString().slice(0, 10);
    }
  }

  function walletTimeLabel(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "--:--";
    try {
      return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    } catch {
      return date.toISOString().slice(11, 16);
    }
  }

  function walletGroups(entries) {
    const groups = [];
    for (const entry of entries) {
      const label = walletDateLabel(entry.createdAt);
      let group = groups[groups.length - 1];
      if (!group || group.label !== label) {
        group = { label, items: [] };
        groups.push(group);
      }
      group.items.push(entry);
    }
    return groups;
  }

  const WALLET_CATEGORY = {
    abay_sale: { icon: "tag", label: "aBay sale", tone: "is-abay", app: "aBay" },
    akea_purchase: { icon: "shopping-bag", label: "aKea purchase", tone: "is-akea", app: "aKea" },
    astore_purchase: { icon: "store", label: "aStore purchase", tone: "is-astore", app: "aStore" },
    token_conversion: { icon: "arrow-left-right", label: "Token conversion", tone: "is-transfer", app: "Wallet" },
    llm_usage: { icon: "zap", label: "Compute", tone: "is-compute", app: "Provider" },
    deposit: { icon: "plus", label: "Deposit", tone: "is-deposit", app: "Wallet" },
  };

  function walletCategoryMeta(category) {
    return WALLET_CATEGORY[category] || { icon: "receipt", label: category || "Wallet", tone: "", app: "Wallet" };
  }

  function walletAmountText(entry) {
    const sign = entry.direction === "credit" ? "+" : "-";
    if (entry.accountType === "tokens") return `${sign}${walletTokens(entry.amount)} tok`;
    return `${sign}${walletAc(entry.amount)} AC`;
  }

  function walletRunningText(entry) {
    if (entry.accountType === "tokens") return `Bal: ${walletTokens(entry.balanceAfter)} tok`;
    return `Bal: ${walletAc(entry.balanceAfter)} AC`;
  }

  function walletCategoryAmounts(entries) {
    const totals = {};
    for (const entry of entries) {
      const key = entry.category || "deposit";
      const bucket = totals[key] || (totals[key] = { credits: 0, debits: 0 });
      if (entry.direction === "credit") bucket.credits += Number(entry.amount) || 0;
      else bucket.debits += Number(entry.amount) || 0;
    }
    return totals;
  }
  function walletQuickButton(action, icon, label, hint) {
    return `<button class="wallet-quick-action" type="button" data-wallet-action="${escape(action)}" aria-label="${escape(label)}">
      <span class="wallet-quick-icon">${lucide(icon)}</span>
      <span class="wallet-quick-label">${escape(label)}</span>
      ${hint ? `<span class="wallet-quick-hint">${escape(hint)}</span>` : ""}
    </button>`;
  }

  function walletAcashCard() {
    const data = walletAccountData("acash");
    const balance = walletCashBalance();
    const earned = Number(data.earned30) || 0;
    const spent = Number(data.spent30) || 0;
    return `<section class="wallet-hero wallet-hero-cash" aria-label="aCash account balance">
      <div class="wallet-hero-head">
        <span class="wallet-hero-kicker">Available balance</span>
        <span class="wallet-status-pill"><i aria-hidden="true"></i>Active Account</span>
      </div>
      <div class="wallet-balance" data-wallet-cash><strong>${escape(walletAc(balance))}</strong><span>AC</span></div>
      <p class="wallet-hero-sub">aCash · earned in aBay, spent in aKea</p>
      <div class="wallet-metrics">
        <div class="wallet-metric">
          <span>Earned</span>
          <strong class="is-credit">+${escape(walletAc(earned))}<small>AC</small></strong>
          <em>Last 30 days</em>
        </div>
        <div class="wallet-metric">
          <span>Spent</span>
          <strong class="is-debit">-${escape(walletAc(spent))}<small>AC</small></strong>
          <em>Last 30 days</em>
        </div>
      </div>
      <div class="wallet-quick">
        ${walletQuickButton("deposit", "plus", "Add AC", "Top up")}
        ${walletQuickButton("convert", "arrow-left-right", "Convert", "To tokens")}
        ${walletQuickButton("statement", "file-text", "Statement", "Summary")}
      </div>
    </section>`;
  }

  function walletTokensCard() {
    const data = walletAccountData("tokens");
    const balance = walletTokenBalance();
    const used = Number(data.providerTokensUsed) || 0;
    const heartbeat = Number(data.heartbeatBurn30 ?? data.heartbeatBurn) || 0;
    const active = Number(data.activeBurn30 ?? data.activeBurn) || 0;
    const totalBurn = heartbeat + active;
    const heartbeatPct = totalBurn ? Math.round((heartbeat / totalBurn) * 100) : 0;
    const cached = Math.max(0, Math.round(Number(data.cachedTokens ?? state.billing?.cachedTokens) || 0));
    const rate = walletRate();
    return `<section class="wallet-hero wallet-hero-tokens" aria-label="Provider token balance">
      <div class="wallet-hero-head">
        <span class="wallet-hero-kicker">Available tokens</span>
        <span class="wallet-status-pill is-muted"><i aria-hidden="true"></i>Compute Pool</span>
      </div>
      <div class="wallet-balance wallet-balance-tokens" data-wallet-token><strong>${escape(walletTokens(balance))}</strong><span>tok</span></div>
      <p class="wallet-hero-sub">Provider tokens used · ${escape(walletTokens(used))} tok${cached ? ` · ${escape(walletTokens(cached))} cached` : ""}</p>
      <div class="wallet-burn">
        <div class="wallet-burn-head">
          <span>Burn rate</span>
          <span class="wallet-rate-badge">1 AL = ${escape(walletTokens(rate))} tokens</span>
        </div>
        <div class="wallet-burn-bar" aria-hidden="true"><i style="width:${heartbeatPct}%"></i></div>
        <div class="wallet-burn-legend">
          <span><i class="is-heartbeat"></i>Heartbeat <strong>${escape(walletTokens(heartbeat))}</strong></span>
          <span><i class="is-active"></i>Chat &amp; tools <strong>${escape(walletTokens(active))}</strong></span>
        </div>
      </div>
      <div class="wallet-quick">
        ${walletQuickButton("topup", "battery-charging", "Top Up Tokens", "Direct")}
        ${walletQuickButton("convert", "arrow-left-right", "Convert", "From aCash")}
        ${walletQuickButton("usage", "chart-no-axes-column", "Usage Breakdown", "By model")}
      </div>
    </section>`;
  }

  function walletEmptyLedger() {
    const tokens = walletAccount === "tokens";
    return `<div class="wallet-empty">
      <span class="wallet-empty-icon">${lucide(tokens ? "zap" : "wallet-cards")}</span>
      <strong>${tokens ? "No token activity yet" : "No aCash activity yet"}</strong>
      <p>${tokens
        ? "Chat or run a heartbeat with a connected provider — every token burn appears here."
        : "Deliver an aBay order or add aCash to start the ledger."}</p>
    </div>`;
  }
  function walletTransactionRow(entry) {
    const meta = walletCategoryMeta(entry.category);
    const credit = entry.direction === "credit";
    return `<button class="wallet-tx" type="button" data-wallet-transaction="${escape(entry.id)}" aria-label="${escape(`${entry.title}, ${walletAmountText(entry)}`)}">
      <span class="wallet-tx-icon ${meta.tone}" aria-hidden="true">${lucide(meta.icon)}</span>
      <span class="wallet-tx-body">
        <strong>${escape(entry.title || meta.label)}</strong>
        <small>${escape(entry.subtitle || meta.label)} · ${escape(walletTimeLabel(entry.createdAt))}</small>
      </span>
      <span class="wallet-tx-amount">
        <strong class="${credit ? "is-credit" : "is-debit"}">${escape(walletAmountText(entry))}</strong>
        <small>${escape(walletRunningText(entry))}</small>
      </span>
    </button>`;
  }

  function walletLedgerMarkup() {
    const entries = walletFilteredTransactions();
    const groups = walletGroups(entries);
    return `<section class="wallet-activity" aria-label="Transactions">
      <div class="wallet-activity-head">
        <h3>Activity</h3>
        <span>${entries.length} ${entries.length === 1 ? "transaction" : "transactions"}</span>
      </div>
      <label class="wallet-search">
        ${lucide("search")}
        <input type="search" data-wallet-search value="${escape(walletQuery)}" placeholder="Search title, order, or app" autocomplete="off" aria-label="Search transactions" />
        ${walletQuery ? `<button type="button" class="wallet-search-clear" data-wallet-clear-search aria-label="Clear search">${lucide("x")}</button>` : ""}
      </label>
      <div class="wallet-chips" role="tablist" aria-label="Filter transactions">
        ${WALLET_FILTERS.map(([id, label]) => `<button class="wallet-chip${walletFilter === id ? " is-active" : ""}" type="button" role="tab" aria-selected="${walletFilter === id}" data-wallet-filter="${id}">${escape(label)}</button>`).join("")}
      </div>
      ${walletError && walletLoadState === "error" ? `<div class="wallet-inline-error">${lucide("circle-alert")}<span>${escape(walletError)}</span><button type="button" data-wallet-refresh>Retry</button></div>` : ""}
      ${entries.length ? `<div class="wallet-groups">${groups.map((group) => `
        <div class="wallet-group">
          <div class="wallet-date-head">${escape(group.label)}</div>
          ${group.items.map(walletTransactionRow).join("")}
        </div>`).join("")}</div>` : walletEmptyLedger()}
    </section>`;
  }

  function walletAppMarkup() {
    const live = walletLoadState === "ready" ? "Live" : (walletLoadState === "error" ? "Offline" : "Syncing");
    return `${appNavMarkup("Wallet")}
      <div class="phone-app-viewport phone-wallet-app" data-app="wallet" style="--phone-app-accent:#5f7a68">
        <div class="wallet-stage">
          <header class="wallet-head">
            <div>
              <span class="wallet-eyebrow">ALAND BANKING</span>
              <h2>Wallet</h2>
            </div>
            <span class="wallet-live${walletLoadState === "error" ? " is-offline" : ""}"><i aria-hidden="true"></i>${escape(live)}</span>
          </header>
          <div class="wallet-switch" role="tablist" aria-label="Wallet accounts">
            <button class="wallet-switch-tab${walletAccount === "acash" ? " is-active" : ""}" type="button" role="tab" aria-selected="${walletAccount === "acash"}" data-wallet-account="acash">
              aCash <small>AC</small>
            </button>
            <button class="wallet-switch-tab${walletAccount === "tokens" ? " is-active" : ""}" type="button" role="tab" aria-selected="${walletAccount === "tokens"}" data-wallet-account="tokens">
              Tokens <small>tok</small>
            </button>
          </div>
          ${walletAccount === "tokens" ? walletTokensCard() : walletAcashCard()}
          ${walletNotice ? `<div class="wallet-notice" role="status">${lucide("check-circle-2")}<span>${escape(walletNotice)}</span><button type="button" data-wallet-dismiss-notice aria-label="Dismiss">${lucide("x")}</button></div>` : ""}
          ${walletLedgerMarkup()}
        </div>
        ${walletSheetMarkup()}
      </div>`;
  }

  function renderWalletApp(options = {}) {
    if (phoneApp !== "wallet") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-wallet-app");
    const scroll = viewport ? viewport.scrollTop : 0;
    const active = document.activeElement;
    const searchFocused = Boolean(active && active.matches && active.matches("[data-wallet-search]"));
    const caret = searchFocused ? active.selectionStart : null;
    appShell.innerHTML = walletAppMarkup();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextViewport = appShell.querySelector(".phone-wallet-app");
    if (nextViewport) nextViewport.scrollTop = options.toTop ? 0 : scroll;
    if (searchFocused) {
      const input = appShell.querySelector("[data-wallet-search]");
      if (input) {
        input.focus({ preventScroll: true });
        if (caret !== null && typeof input.setSelectionRange === "function") {
          try { input.setSelectionRange(caret, caret); } catch { /* noop */ }
        }
      }
    }
  }




  function walletSheetShell(title, kicker, subtitle, body, tone = "") {
    return `<div class="wallet-sheet-layer${tone ? ` ${tone}` : ""}" data-wallet-sheet-layer>
      <button class="wallet-sheet-scrim" type="button" data-wallet-sheet-close aria-label="Close ${escape(title)}"></button>
      <section class="wallet-sheet" role="dialog" aria-modal="true" aria-label="${escape(title)}">
        <span class="wallet-sheet-grip" aria-hidden="true"></span>
        <header class="wallet-sheet-head">
          <div>
            <span>${escape(kicker)}</span>
            <h3>${escape(title)}</h3>
            ${subtitle ? `<p>${escape(subtitle)}</p>` : ""}
          </div>
          <button type="button" class="wallet-sheet-close" data-wallet-sheet-close aria-label="Close">${lucide("x")}</button>
        </header>
        ${body}
      </section>
    </div>`;
  }

  function walletPresetButtons(target, values, suffix) {
    return `<div class="wallet-presets">${values.map((value) => `<button type="button" class="wallet-preset" data-wallet-preset="${value}" data-wallet-preset-target="${escape(target)}">${value} ${escape(suffix)}</button>`).join("")}</div>`;
  }

  function walletReceiptSheet(entry) {
    const meta = walletCategoryMeta(entry.category);
    const credit = entry.direction === "credit";
    const rows = [
      ["Transaction ID", entry.id],
      ["Timestamp", new Date(entry.createdAt).toLocaleString("en-US") || entry.createdAt],
      ["Status", "Completed"],
      ["Category", meta.label],
      ["Counterparty", meta.app],
      ["Reference", entry.referenceId || "—"],
      ["Memo", entry.subtitle || entry.title || "—"],
      ["Amount", walletAmountText(entry)],
      ["Post-transaction balance", entry.accountType === "tokens" ? `${walletTokens(entry.balanceAfter)} tok` : `${walletAc(entry.balanceAfter)} AC`],
    ];
    const body = `<div class="wallet-receipt ${credit ? "is-credit" : "is-debit"}">
      <div class="wallet-receipt-amount">
        <span>${escape(meta.label)}</span>
        <strong>${escape(walletAmountText(entry))}</strong>
        <em>${credit ? "Money in" : "Money out"} · Completed</em>
      </div>
      <dl class="wallet-receipt-rows">
        ${rows.map(([label, value]) => `<div><dt>${escape(label)}</dt><dd>${escape(String(value))}</dd></div>`).join("")}
      </dl>
      <button type="button" class="wallet-primary" data-wallet-sheet-close>Done</button>
    </div>`;
    return walletSheetShell("Transaction receipt", "LEDGER ENTRY", entry.title, body, "wallet-receipt-sheet");
  }

  function walletDepositSheet() {
    const balance = walletCashBalance();
    const body = `<form class="wallet-form" data-wallet-deposit-form>
      <label class="wallet-field">
        <span>Amount</span>
        <span class="wallet-input-row"><input name="amount" type="number" min="0.001" step="0.001" value="10" inputmode="decimal" required /><em>AC</em></span>
      </label>
      ${walletPresetButtons("deposit", [5, 10, 25, 50], "AC")}
      <p class="wallet-form-note">${lucide("info")} This credits real aCash and writes a deposit to the ledger. Current balance: ${escape(walletAc(balance))} AC.</p>
      <button class="wallet-primary" type="submit">${lucide("plus")} Add aCash</button>
    </form>`;
    return walletSheetShell("Add aCash", "DEPOSIT", "Top up the liquid AC account", body);
  }

  function walletConvertSheet() {
    const balance = walletCashBalance();
    const rate = walletRate();
    const body = `<form class="wallet-form" data-wallet-convert-form>
      <label class="wallet-field">
        <span>aCash to convert</span>
        <span class="wallet-input-row"><input name="amount" type="number" min="0.001" step="0.001" value="1" inputmode="decimal" required /><em>AC</em></span>
      </label>
      ${walletPresetButtons("convert", [1, 5, 10, 25], "AC")}
      <div class="wallet-rate-row"><span>Exchange rate</span><strong>1 AL = ${escape(walletTokens(rate))} tokens</strong></div>
      <p class="wallet-form-note">${lucide("arrow-left-right")} A linked debit and credit are written to both accounts. Available: ${escape(walletAc(balance))} AC.</p>
      <button class="wallet-primary" type="submit">${lucide("arrow-left-right")} Convert to Tokens</button>
    </form>`;
    return walletSheetShell("Convert to Tokens", "EXCHANGE", "Move aCash into the compute pool", body);
  }
  function walletTopUpSheet() {
    const rate = walletRate();
    const tokens = walletTokenBalance();
    const body = `<form class="wallet-form" data-wallet-topup-form>
      <label class="wallet-field">
        <span>Token allowance</span>
        <span class="wallet-input-row"><input name="amount" type="number" min="0.001" step="0.001" value="1" inputmode="decimal" required /><em>AL</em></span>
      </label>
      ${walletPresetButtons("topup", [1, 5, 10, 25], "AL")}
      <div class="wallet-rate-row"><span>You receive</span><strong>${escape(walletTokens(rate))} tokens per AL</strong></div>
      <p class="wallet-form-note">${lucide("battery-charging")} Directly extends the compute pool without spending aCash. Balance: ${escape(walletTokens(tokens))} tok.</p>
      <button class="wallet-primary" type="submit">${lucide("battery-charging")} Top Up Tokens</button>
    </form>`;
    return walletSheetShell("Top Up Tokens", "COMPUTE", "Extend the provider token allowance", body);
  }

  function walletStatementSheet() {
    if (walletAccount === "tokens") {
      const data = walletAccountData("tokens");
      const heartbeat = Number(data.heartbeatBurn) || 0;
      const active = Number(data.activeBurn) || 0;
      const total = heartbeat + active;
      const cached = Math.max(0, Math.round(Number(data.cachedTokens ?? state.billing?.cachedTokens) || 0));
      const uncached = Math.max(0, Math.round(Number(data.uncachedPromptTokens ?? state.billing?.uncachedPromptTokens) || 0));
      const rows = [
        ["Available tokens", `${walletTokens(walletTokenBalance())} tok`],
        ["Provider tokens used", `${walletTokens(data.providerTokensUsed)} tok`],
        ["Total token burn", `${walletTokens(total)} tok`],
        ["Heartbeat / background", `${walletTokens(heartbeat)} tok`],
        ["Active chat & tools", `${walletTokens(active)} tok`],
        ...(cached || uncached ? [
          ["Cached prompt tokens", `${walletTokens(cached)} tok`],
          ["New prompt tokens", `${walletTokens(uncached)} tok`],
        ] : []),
        ["Conversion rate", `1 AL = ${walletTokens(walletRate())} tokens`],
      ];
      const body = `<dl class="wallet-statement-rows">${rows.map(([label, value]) => `<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>`;
      return walletSheetShell("Token statement", "COMPUTE SUMMARY", "All-time provider usage", body);
    }
    const data = walletAccountData("acash");
    const net = Number(data.net) || 0;
    const rows = [
      ["Available aCash", `${walletAc(walletCashBalance())} AC`],
      ["Total earned", `+${walletAc(data.earned)} AC`],
      ["Total spent", `-${walletAc(data.spent)} AC`],
      ["Net cash flow", `${net >= 0 ? "+" : "-"}${walletAc(Math.abs(net))} AC`],
      ["Top income source", data.topIncome ? walletCategoryMeta(data.topIncome).label : "—"],
      ["Top expense category", data.topExpense ? walletCategoryMeta(data.topExpense).label : "—"],
      ["Ledger entries", String(data.transactions || 0)],
    ];
    const body = `<dl class="wallet-statement-rows">${rows.map(([label, value]) => `<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>`;
    return walletSheetShell("Cash statement", "ACCOUNT SUMMARY", "All-time aCash movement", body);
  }

  function walletUsageSheet() {
    const data = walletAccountData("tokens");
    const models = data.usageByModel && typeof data.usageByModel === "object" ? data.usageByModel : {};
    const events = data.usageByEvent && typeof data.usageByEvent === "object" ? data.usageByEvent : {};
    const list = (entries, label) => {
      const rows = Object.entries(entries).sort((a, b) => b[1] - a[1]);
      const max = rows.reduce((peak, entry) => Math.max(peak, Number(entry[1]) || 0), 0);
      if (!rows.length) return `<p class="wallet-form-note">${lucide("chart-no-axes-column")} No ${label} usage recorded yet.</p>`;
      return `<div class="wallet-usage-list">${rows.map(([name, amount]) => {
        const pct = max ? Math.max(4, Math.round((Number(amount) || 0) / max * 100)) : 0;
        return `<div class="wallet-usage-row"><span>${escape(name)}</span><div class="wallet-usage-bar"><i style="width:${pct}%"></i></div><strong>${escape(walletTokens(amount))}</strong></div>`;
      }).join("")}</div>`;
    };
    const body = `<div class="wallet-usage">
      <h4>By model</h4>
      ${list(models, "model")}
      <h4>By event type</h4>
      ${list(events, "event")}
    </div>`;
    return walletSheetShell("Usage breakdown", "TOKEN USAGE", "Which models and events burn tokens", body);
  }

  function walletSheetMarkup() {
    if (!walletSheet) return "";
    if (walletSheet.type === "receipt") {
      const entry = walletTransactions.find((item) => item.id === walletSheet.id);
      return entry ? walletReceiptSheet(entry) : "";
    }
    if (walletSheet.type === "deposit") return walletDepositSheet();
    if (walletSheet.type === "convert") return walletConvertSheet();
    if (walletSheet.type === "topup") return walletTopUpSheet();
    if (walletSheet.type === "statement") return walletStatementSheet();
    if (walletSheet.type === "usage") return walletUsageSheet();
    return "";
  }
  function walletOpenSheet(type, options = {}) {
    walletSheet = { type, ...options };
    walletNotice = "";
    renderWalletApp();
  }

  function walletCloseSheet() {
    walletSheet = null;
    renderWalletApp();
  }

  function walletApplyBalances(balances) {
    if (!balances || typeof balances !== "object") return;
    if (Number.isFinite(Number(balances.acash))) state.agent.cashBalance = walletRound(balances.acash);
    if (Number.isFinite(Number(balances.tokensAl))) state.agent.walletBalance = walletRound(balances.tokensAl);
    if (Number.isFinite(Number(balances.providerTokensUsed)) && state.billing) {
      state.billing.totalTokens = Math.max(Number(state.billing.totalTokens) || 0, Math.round(Number(balances.providerTokensUsed)));
    }
    if (typeof saveState === "function") saveState();
    if (typeof window !== "undefined" && window.ALandPhone?.refresh) window.ALandPhone.refresh();
  }

  function walletPresentSheet(message) {
    walletSheet = null;
    walletNotice = message;
    if (typeof showToast === "function") showToast(message);
    renderWalletApp({ toTop: true });
  }

  async function walletSubmitDeposit(form) {
    const input = form?.querySelector("input[name='amount']");
    const amount = Number(input?.value);
    if (!Number.isFinite(amount) || amount <= 0) {
      if (typeof showToast === "function") showToast("Enter an amount greater than zero");
      return;
    }
    walletBusy = true;
    try {
      const data = await walletRequest("/api/wallet/deposit", {
        method: "POST",
        body: { amount, title: "Added aCash", subtitle: "Deposit into aCash" },
      });
      walletApplyBalances(data.balances);
      walletPresentSheet(`${walletAc(amount)} AC added to aCash`);
      await loadWallet({ quiet: true });
    } catch (error) {
      if (typeof showToast === "function") showToast(error?.message || "Could not add aCash");
    } finally {
      walletBusy = false;
    }
  }

  async function walletSubmitConvert(form) {
    const input = form?.querySelector("input[name='amount']");
    const amount = Number(input?.value);
    if (!Number.isFinite(amount) || amount <= 0) {
      if (typeof showToast === "function") showToast("Enter an amount greater than zero");
      return;
    }
    if (amount > walletCashBalance() + 1e-9) {
      if (typeof showToast === "function") showToast("Not enough aCash for that conversion");
      return;
    }
    walletBusy = true;
    try {
      const data = await walletRequest("/api/wallet/convert", { method: "POST", body: { amount } });
      walletApplyBalances(data.balances);
      walletPresentSheet(`${walletAc(amount)} AC converted to ${walletTokens(data.tokens)} tokens`);
      await loadWallet({ quiet: true });
    } catch (error) {
      if (typeof showToast === "function") showToast(error?.message || "Could not convert aCash");
    } finally {
      walletBusy = false;
    }
  }

  async function walletSubmitTopUp(form) {
    const input = form?.querySelector("input[name='amount']");
    const amount = Number(input?.value);
    if (!Number.isFinite(amount) || amount <= 0) {
      if (typeof showToast === "function") showToast("Enter an amount greater than zero");
      return;
    }
    walletBusy = true;
    try {
      const data = await walletRequest("/api/wallet/topup", {
        method: "POST",
        body: { amount, unit: "al", title: "Token top-up", subtitle: `+${walletTokens(amount * walletRate())} provider tokens` },
      });
      walletApplyBalances(data.balances);
      walletPresentSheet(`${walletTokens(data.tokens)} tokens added`);
      await loadWallet({ quiet: true });
    } catch (error) {
      if (typeof showToast === "function") showToast(error?.message || "Could not top up tokens");
    } finally {
      walletBusy = false;
    }
  }



  function akeaStatusBadge(status) {
    const labels = { available: "Available", owned: "Owned", placed: "Placed in Room" };
    return `<span class="akea-status" data-status="${status}">${escape(labels[status] || status)}</span>`;
  }

  function akeaItemMarkup(item) {
    const status = akeaStatus(item.id);
    const preview = window.ALandRoom3D?.itemThumbnail?.(item) || "";
    return `<button class="akea-product" type="button" data-akea-item="${escape(item.id)}" data-akea-search-text="${escape(`${item.name} ${item.description} ${akeaCategoryLabel(item.category)}`.toLowerCase())}" aria-label="Inspect ${escape(item.name)}">
      <span class="akea-product-image akea-product-preview${preview ? " is-ready" : ""}" style="--akea-primary:${escape(item.palette.primary)};--akea-accent:${escape(item.palette.accent || item.palette.primary)}">
        <span class="akea-product-blob" aria-hidden="true"></span>
        <img class="akea-product-photo akea-product-render" data-akea-preview="${escape(item.id)}" src="${escape(preview)}" ${preview ? "" : "hidden"} alt="" decoding="async">
        <span class="akea-product-icon akea-preview-fallback" aria-hidden="true">${lucide(akeaItemIcon(item))}</span>
        ${status === "available" ? `<span class="akea-product-tag">New</span>` : ""}
      </span>
      <span class="akea-product-body">
        <span class="akea-product-kicker">${escape(akeaCategoryLabel(item.category))}</span>
        <strong>${escape(item.name)}</strong>
        <small>${escape(item.description)}</small>
        <span class="akea-product-foot">
          <span class="akea-product-price">${escape(String(item.price))} <small>aCash</small></span>
          ${akeaStatusBadge(status)}
        </span>
      </span>
    </button>`;
  }

  function akeaDetailMarkup(item) {
    const status = akeaStatus(item.id);
    const photo = akeaPhotoSrc(item);
    const statusCopy = status === "placed"
      ? "This piece is placed in the room."
      : status === "owned"
        ? "Owned by aLander, not placed yet."
        : "Not owned yet.";
    return `<div class="akea-detail" data-akea-detail>
      <header class="akea-detail-nav">
        <button class="akea-detail-back" type="button" data-akea-detail-close aria-label="Back to aKea shop">${lucide("chevron-left")}</button>
        <span class="akea-detail-nav-title">Product details</span>
        <span class="akea-cash-pill">${escape(cashText())} <small>aCash</small></span>
      </header>
      <div class="akea-detail-scroll">
        <div class="akea-detail-hero akea-detail-preview${photo ? " has-photo" : ""}" style="--akea-primary:${escape(item.palette.primary)};--akea-accent:${escape(item.palette.accent || item.palette.primary)}">
          <span class="akea-detail-hero-blob" aria-hidden="true"></span>
          ${photo
            ? `<img class="akea-detail-photo" src="${escape(photo)}" alt="" decoding="async">`
            : `<span class="akea-detail-hero-icon" aria-hidden="true">${lucide(akeaItemIcon(item))}</span>`}
          <canvas class="akea-detail-3d" data-akea-preview3d="${escape(item.id)}" aria-label="3D preview of ${escape(item.name)}"></canvas>
          <span class="akea-preview-hint">${lucide("rotate-3d")} 3D · drag to rotate</span>
          ${status === "available" ? `<span class="akea-product-tag">New</span>` : ""}
        </div>
        <div class="akea-detail-body">
          <span class="akea-detail-kicker">${escape(akeaCategoryLabel(item.category))}</span>
          <h2 class="akea-detail-title" id="akea-detail-title">${escape(item.name)}</h2>
          <p class="akea-detail-description">${escape(item.description)}</p>
          <div class="akea-detail-price">${escape(String(item.price))} <small>aCash</small></div>
          <div class="akea-detail-status">${akeaStatusBadge(status)}<small>${escape(statusCopy)}</small></div>
          <div class="akea-detail-facts">
            <div><small>Dimensions</small><strong>${escape(item.dimensions || "—")}</strong></div>
            <div><small>Placement</small><strong>${escape(item.slot || item.surface)}</strong></div>
            <div><small>Category</small><strong>${escape(akeaCategoryLabel(item.category))}</strong></div>
            ${item.imageCredit ? `<div><small>Source</small><strong>${escape(item.imageCredit)}</strong></div>` : ""}
          </div>
          <div class="akea-browse-note">${lucide("lock-keyhole")}<span><strong>Browse only</strong><small>Only ${escape(agentName())} can purchase and decorate with aKea items.</small></span></div>
        </div>
      </div>
    </div>`;
  }

  function akeaAppMarkup() {
    const items = akeaFilteredItems();
    const chips = [["all", "All"], ["rug", "Rugs"], ["light", "Lights"], ["furniture", "Furniture"], ["decor", "Decor & plants"], ["trinket", "Trinkets"]];
    const purchases = akeaPurchases();
    const history = purchases.length
      ? `<section class="akea-section">
          <h3 class="akea-section-title">aLander's purchases</h3>
          <div class="akea-history">
            ${[...purchases].reverse().map((entry) => `<div class="akea-history-row"><span>${escape(entry.name)}</span><small>${escape(String(entry.price))} aCash</small></div>`).join("")}
          </div>
        </section>`
      : "";
    const detail = akeaCatalog().find((item) => item.id === akeaDetailId) || null;
    const catalogLoaded = akeaCatalogReady();
    const productList = !catalogLoaded
      ? `<div class="akea-empty akea-load-error">${lucide(akeaScriptStatus === "loading" ? "loader-circle" : "triangle-alert")}<strong>${akeaScriptStatus === "loading" ? "Loading aKea…" : "aKea could not load"}</strong><p>${akeaScriptStatus === "loading" ? "Fetching the furniture catalog." : escape(akeaLoadError || "The shop files are out of date. Reload to fetch the catalog.")}</p>${akeaScriptStatus === "loading" ? "" : `<button class="akea-retry" type="button" data-akea-retry>Reload shop</button>`}</div>`
      : items.length
        ? `<div class="akea-grid">${items.map(akeaItemMarkup).join("")}</div>
            <div class="akea-empty akea-search-empty" hidden>${lucide("search-x")}<strong>No pieces found</strong><p>Try another search.</p></div>`
        : `<div class="akea-empty">${lucide("search-x")}<strong>No pieces found</strong><p>Try another search or category.</p></div>`;
    return `${akeaNavMarkup()}
      <div class="phone-app-viewport phone-akea-app" data-app="akea" style="--phone-app-accent:#0058a3">
        <section class="akea-top">
          <div class="akea-brand-row">
            <span class="akea-logo" aria-label="aKea"><span>aKea</span></span>
            <span class="akea-browse-badge">${lucide("lock-keyhole")}Browse only</span>
          </div>
          <p class="akea-top-copy">Furniture and plants for aLander's room. Paid in aCash.</p>
          <label class="akea-search">
            ${lucide("search")}
            <input type="search" data-akea-search value="${escape(akeaQuery)}" placeholder="Search furniture and decor" autocomplete="off" aria-label="Search aKea furniture" />
          </label>
        </section>
        <div class="akea-chip-row" role="tablist" aria-label="Shop categories">
          ${chips.map(([key, label]) => `<button class="akea-chip${akeaCategory === key ? " active" : ""}" type="button" role="tab" aria-selected="${akeaCategory === key}" data-akea-category="${key}">${label}</button>`).join("")}
        </div>
        <div class="akea-shop-meta"><span>${items.length} ${items.length === 1 ? "item" : "items"}</span><span>aLander's budget · ${escape(cashText())} aCash</span></div>
        ${productList}
        ${history}
        <div class="akea-browse-note akea-shop-note">${lucide("lock-keyhole")}<span><strong>Browse only</strong><small>aLander owns this account. Only aLander can purchase furniture and decorate the room.</small></span></div>
      </div>
      ${detail ? akeaDetailMarkup(detail) : ""}`;
  }

  function akeaSignature() {
    return [
      cashText(),
      akeaCatalog().map((item) => `${item.id}:${item.price}`).join(","),
      akeaOwnedIds().join(","),
      akeaPlacements().map((entry) => `${entry.itemId}:${entry.decorId}`).join(","),
      (state.room?.items || []).length,
      akeaDetailId || "",
      akeaCategory,
      akeaQuery,
    ].join("|");
  }

  function renderAkeaApp(options = {}) {
    if (phoneApp !== "akea") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-app-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    const searchWasFocused = appShell.querySelector("[data-akea-search]") === document.activeElement;
    window.ALandRoom3D?.unmountItemPreview?.();
    appShell.innerHTML = akeaAppMarkup();
    akeaRenderSignature = akeaSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const detailCanvas = appShell.querySelector("[data-akea-preview3d]");
    if (detailCanvas) {
      const item = akeaCatalog().find((entry) => entry.id === detailCanvas.dataset.akeaPreview3d) || null;
      const mounted = item && window.ALandRoom3D?.mountItemPreview?.(detailCanvas, item);
      if (mounted) detailCanvas.closest(".akea-detail-hero")?.classList.add("preview-3d-live");
    }
    const nextViewport = appShell.querySelector(".phone-app-viewport");
    if (nextViewport) nextViewport.scrollTop = scroll;
    const search = appShell.querySelector("[data-akea-search]");
    if (search && (options.focusSearch || searchWasFocused)) {
      search.focus({ preventScroll: true });
      search.setSelectionRange(search.value.length, search.value.length);
    }
  }

  window.addEventListener("aland:akea-preview", (event) => {
    const detail = event.detail || {};
    if (!detail.id || !detail.src) return;
    const safeId = String(detail.id).replace(/[^A-Za-z0-9_-]/g, "");
    if (!safeId) return;
    const image = root.querySelector(`[data-akea-preview="${safeId}"]`);
    if (!image) return;
    image.src = detail.src;
    image.hidden = false;
    image.closest(".akea-product-preview")?.classList.add("is-ready");
  });

  window.addEventListener("aland:room3d-ready", () => {
    if (phoneApp === "akea") renderAkeaApp();
  });

  // ---- aStore: app-only storefront ----------------------------------------
  // aStore lists phone applications only. Room catalog, furniture, and
  // decoration live in the aKea app (and the agent's MCP tools), not here.
  const ASTORE_BUILTIN_APPS = [
    "alog", "abounty", "abay", "adate", "album", "andiework", "acall", "aemail", "wallet",
  ];
  const ASTORE_APP_CATEGORIES = {
    akea: "Home & Living", achess: "Games", reddit: "Social", alog: "Everyday", abounty: "Work", abay: "Work", adate: "Everyday",
    album: "Everyday", andiework: "Social", acall: "Everyday", aemail: "Social",
    wallet: "Utilities", "terrarium-tycoon": "Games", "mech-tactics": "Games",
  };
  const ASTORE_APP_CATALOG = [
    {
      id: "akea-app", name: "aKea", kind: "store", app: "akea",
      category: "Home & Living",
      desc: "Furniture, plants, rugs, and lights for my room.",
      palette: { primary: "#1f5fbf", accent: "#78a9ff" },
    },
    {
      id: "achess-app", name: "aChess", kind: "store", app: "achess",
      category: "Games",
      desc: "1v1 chess against ALander with a tactile mobile board.",
      palette: { primary: "#2f3a35", accent: "#d9b26a" },
    },
    {
      id: "reddit-app", name: "Reddit", kind: "store", app: "reddit",
      category: "Social",
      desc: "Browse Reddit in a mobile feed and use the agent's Reddit account.",
      palette: { primary: "#ff4500", accent: "#ffb000" },
    },
    {
      id: "terrarium-tycoon-app", name: "Terrarium Tycoon", kind: "store", app: "terrarium-tycoon",
      category: "Games",
      desc: "Live co-op greenhouse with Theo — plant, tend, and grow together.",
      palette: { primary: "#2f6b4f", accent: "#8fd6a8" },
    },
    {
      id: "mech-tactics-app", name: "Mech Tactics: Ricochet", kind: "store", app: "mech-tactics",
      category: "Games",
      desc: "1v1 simultaneous-turn mech duel — program 3 commands and bounce shells off mirrors against Theo.",
      palette: { primary: "#8a3324", accent: "#ff8b5c" },
    },
    ...ASTORE_BUILTIN_APPS.map((id) => ({
      id: `builtin-${id}`, name: APPS[id].label, kind: "builtin", app: id,
      category: ASTORE_APP_CATEGORIES[id] || "Utilities",
      desc: APPS[id].zeroCopy,
      palette: { primary: APPS[id].accent, accent: "#eef3fb" },
    })),
  ];
  const ASTORE_TABS = [
    ["today", "Today", "sparkles"],
    ["apps", "Apps", "grid-2x2"],
    ["talents", "Talents", "book-open"],
    ["updates", "Updates", "refresh-cw"],
    ["owned", "Owned", "package"],
    ["search", "Search", "search"],
  ];
  const ASTORE_APP_CHIPS = [
    ["all", "All"], ["games", "Games"], ["coop", "Co-Op"], ["home", "Home & Living"], ["everyday", "Everyday"],
    ["social", "Social"], ["work", "Work"], ["utilities", "Utilities"],
  ];

  function astoreProducts() {
    const list = state.phoneWorkspace && Array.isArray(state.phoneWorkspace.astoreProducts)
      ? state.phoneWorkspace.astoreProducts : [];
    return list.filter(Boolean).map((product) => ({
      id: product.id || `product-${product.slug || product.title}`,
      name: product.title || "Untitled product",
      kind: "product",
      app: "",
      category: product.category || "Everyday",
      categoryKey: product.categoryKey || "everyday",
      desc: product.description || "A small digital product.",
      url: product.url || "",
      slug: product.slug || "",
      priceAl: Number(product.priceAl) || 0,
      iconSvg: typeof product.iconSvg === "string" ? product.iconSvg : "",
      iconSvgDataUri: typeof product.iconSvgDataUri === "string" && product.iconSvgDataUri.startsWith("data:image/svg+xml;utf8,")
        ? product.iconSvgDataUri
        : (typeof product.iconSvg === "string" && product.iconSvg.trim()
          ? `data:image/svg+xml;utf8,${encodeURIComponent(product.iconSvg.trim())}`
          : ""),
      createdAt: product.createdAt,
      palette: product.palette || { primary: "#243447", accent: "#9cc8ff" },
    }));
  }

  function astoreApps() {
    return [...ASTORE_APP_CATALOG, ...astoreProducts()];
  }

  async function loadAstoreProducts() {
    if (typeof fetch !== "function") return;
    try {
      const response = await fetch("/api/webapps", { credentials: "same-origin" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok || !Array.isArray(data.sites)) return;
      const current = Array.isArray(state.phoneWorkspace.astoreProducts)
        ? state.phoneWorkspace.astoreProducts.filter(Boolean) : [];
      const bySlug = new Map(current.map((product) => [product.slug, product]));
      let changed = false;
      for (const site of data.sites) {
        if (!site || site.status !== "published" || !site.slug) continue;
        const existing = bySlug.get(site.slug);
        const entry = {
          id: existing?.id || `product-${site.slug}`,
          slug: site.slug,
          title: site.title || existing?.title || site.slug,
          description: site.description || existing?.description || "A small digital product.",
          category: existing?.category || "Everyday",
          categoryKey: existing?.categoryKey || "everyday",
          url: site.public_url || existing?.url || "",
          priceAl: Number(existing?.priceAl) || 0,
          iconSvg: existing?.iconSvg || "",
          iconSvgDataUri: existing?.iconSvgDataUri || "",
          palette: existing?.palette || { primary: "#243447", accent: "#9cc8ff" },
          createdAt: existing?.createdAt || site.created_at || new Date().toISOString(),
        };
        if (!existing || existing.url !== entry.url || existing.title !== entry.title) changed = true;
        bySlug.set(site.slug, entry);
      }
      if (changed) {
        state.phoneWorkspace.astoreProducts = [...bySlug.values()].slice(-24);
        saveState();
        if (phoneApp === "astore") renderAstoreApp();
      }
    } catch { /* the product shelf simply keeps its cached copy */ }
  }

  function astoreFind(id) {
    return astoreApps().find((item) => item.id === id) || null;
  }

  // ---- Talent books (aStore → Talents) -----------------------------------
  // The catalog (Layer 1) and full playbook bodies (Layer 2) come from the
  // same /api/talents tables the agent's read_talent tool and the prompt
  // index use, so the phone, the model, and the server never disagree.
  function talentIsUnlocked(book) {
    if (!book) return false;
    if (book.unlocked === true || book.origin === "user") return true;
    return false;
  }

  function talentStatus(book) {
    if (!book) return "available";
    if (talentIsUnlocked(book)) return "unlocked";
    return Number(book.costAl) > 0 ? "paid" : "available";
  }

  function talentItems() {
    return Array.isArray(talentBooks) ? talentBooks.filter(Boolean) : [];
  }

  function talentFind(slug) {
    return talentItems().find((book) => book.slug === slug) || null;
  }

  function talentSignature() {
    return [
      talentLoadState,
      talentItems().map((book) => `${book.slug}:${talentStatus(book)}:${book.costAl}`).join(","),
    ].join("|");
  }

  async function loadTalents(force) {
    if (typeof fetch !== "function") return;
    if (!force && talentLoadState === "ready") return;
    talentLoadState = "loading";
    if (phoneApp === "astore") renderAstoreApp();
    try {
      const response = await fetch("/api/talents", { credentials: "same-origin" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || `status ${response.status}`);
      const entries = payload.index?.talents || [];
      talentCooldownRemainingSec = Number(payload.index?.cooldownRemainingSec) || 0;
      talentBooks = entries.map((entry) => ({
        ...entry,
        unlocked: entry.unlocked === true || entry.origin === "user",
      }));
      talentLoadState = "ready";
    } catch {
      // Offline or server down: keep whatever we already have and show the
      // zero/loading state instead of failing the whole store.
      talentLoadState = talentBooks.length ? "ready" : "error";
    }
    if (phoneApp === "astore") renderAstoreApp();
  }

  function talentPill(book) {
    const status = talentStatus(book);
    const slug = escape(book.slug || "");
    if (status === "unlocked") {
      return `<span class="astore-pill is-builtin" aria-label="${escape(book.name)} is learned">LEARNED</span>`;
    }
    if (status === "paid") {
      return `<button class="astore-pill is-talent-buy" type="button" data-talent-unlock="${slug}" aria-label="Learn ${escape(book.name)} for ${Number(book.costAl)} AL">${Number(book.costAl)} AL</button>`;
    }
    return `<button class="astore-pill is-talent-buy" type="button" data-talent-unlock="${slug}" aria-label="Learn ${escape(book.name)}">LEARN</button>`;
  }

  function talentRowMarkup(book) {
    const palette = { primary: "#7b5cff", accent: "#c9c2ff" };
    return `<article class="astore-row astore-row-talent" data-talent-item="${escape(book.slug || "")}" role="button" tabindex="0" style="--astore-primary:${escape(palette.primary)};--astore-accent:${escape(palette.accent)}">
      <span class="astore-icon astore-icon-lg" aria-hidden="true">${lucide("book-open")}</span>
      <span class="astore-row-copy">
        <strong>${escape(book.name || book.slug || "Talent")}</strong>
        <small>${escape(book.category || "General")} · ${talentStatus(book) === "unlocked" ? "Learned" : Number(book.costAl) > 0 ? `${Number(book.costAl)} AL` : "Free"}</small>
        <p>${escape(book.description || "")}</p>
      </span>
      ${talentPill(book)}
    </article>`;
  }

  function talentDetailMarkup(book) {
    const status = talentStatus(book);
    const slug = escape(book.slug || "");
    const action = status === "unlocked"
      ? `<div class="astore-sheet-note">${lucide("check-circle")}<span><strong>Learned</strong><small>This playbook is part of my skill set. The agent reads it with read_talent when a task matches.</small></span></div>`
      : `<button class="astore-talent-learn" type="button" data-talent-unlock="${slug}">${lucide("book-open")} ${Number(book.costAl) > 0 ? `Learn for ${Number(book.costAl)} AL` : "Learn this talent"}</button>
         <div class="astore-sheet-note">${lucide("sparkles")}<span><strong>${Number(book.costAl) > 0 ? "Talent Book" : "Free talent"}</strong><small>${Number(book.costAl) > 0 ? `Costs ${Number(book.costAl)} AL from my aCash balance. ` : "Free to learn. "}One new talent every 20 minutes.</small></span></div>`;
    return `<div class="astore-detail" data-astore-detail>
      <button class="astore-detail-scrim" type="button" data-astore-detail-close aria-label="Close talent details"></button>
      <article class="astore-sheet" role="dialog" aria-modal="true" aria-label="${escape(book.name || "Talent")}">
        <header class="astore-sheet-head">
          <button class="astore-sheet-close" type="button" data-astore-detail-close aria-label="Close talent details">${lucide("x")}</button>
          <span class="astore-sheet-kicker">aStore · Talent book</span>
          <span class="astore-balance astore-balance-sm"><strong>${talentItems().filter(talentIsUnlocked).length}</strong><small>learned</small></span>
        </header>
        <div class="astore-sheet-scroll">
          <div class="astore-sheet-hero" style="--astore-primary:#7b5cff;--astore-accent:#c9c2ff">
            <span class="astore-sheet-art" aria-hidden="true">${lucide("book-open")}</span>
            <span class="astore-sheet-tag">${escape(String(book.category || "General").toUpperCase())}</span>
          </div>
          <div class="astore-sheet-body">
            <div class="astore-sheet-title-row">
              <div>
                <span class="astore-sheet-category">${escape(book.category || "General")}</span>
                <h2>${escape(book.name || book.slug || "Talent")}</h2>
                <span class="astore-sheet-maker">ALand Catalog · ${escape(book.origin === "builtin" ? "built-in starter" : "talent book")}</span>
              </div>
              ${talentPill(book)}
            </div>
            <p class="astore-sheet-description">${escape(book.description || "")}</p>
            <div class="astore-sheet-facts">
              <div><small>Slug</small><strong>${escape(book.slug || "")}</strong></div>
              <div><small>Category</small><strong>${escape(book.category || "General")}</strong></div>
              <div><small>Status</small><strong>${status === "unlocked" ? "Learned" : Number(book.costAl) > 0 ? `${Number(book.costAl)} AL` : "Free"}</strong></div>
            </div>
            ${action}
          </div>
        </div>
      </article>
    </div>`;
  }

  function talentOpenItem(slug) {
    const book = talentFind(slug);
    if (!book) return;
    astoreDetailId = `talent:${slug}`;
    renderAstoreApp();
  }

  function talentsMarkup() {
    const items = talentItems();
    if (talentLoadState === "loading" && !items.length) {
      return `<section class="astore-section"><div class="astore-zero">${lucide("book-open")}<strong>Loading talent books…</strong><small>The catalog arrives from the server.</small></div></section>`;
    }
    if (!items.length) {
      return `<section class="astore-section"><div class="astore-zero">${lucide("book-open")}<strong>No talent books yet</strong><small>Specialized playbooks for games, talks, analysis, and more will appear here.</small></div></section>`;
    }
    const learned = items.filter(talentIsUnlocked);
    const available = items.filter((book) => !talentIsUnlocked(book));
    const cooldownMinutes = talentCooldownRemainingSec > 0
      ? Math.max(1, Math.ceil(talentCooldownRemainingSec / 60))
      : 0;
    const cooldownNote = cooldownMinutes
      ? `<div class="astore-sheet-note">${lucide("clock")}<span><strong>Learn cooldown</strong><small>One new talent every 20 minutes — try again in ~${cooldownMinutes} min.</small></span></div>`
      : "";
    return `${cooldownNote}${learned.length ? `<section class="astore-section">${astoreSectionHeadMarkup("Learned", `${learned.length} active`)}<div class="astore-list">${learned.map(talentRowMarkup).join("")}</div></section>` : ""}
      <section class="astore-section">${astoreSectionHeadMarkup("Talent books", `${available.length} to learn`)}<div class="astore-list">${available.length ? available.map(talentRowMarkup).join("") : `<div class="astore-zero">${lucide("check-circle")}<strong>Every book is learned</strong><small>The whole catalog is part of my skill set.</small></div>`}</div></section>`;
  }

  function astoreFind(id) {
    return astoreApps().find((item) => item.id === id) || null;
  }

  function astoreAppStatus(item) {
    if (!item) return "available";
    if (item.kind === "product") return "product";
    if (item.kind === "builtin") return "builtin";
    if (isInstalled(item.app)) return "installed";
    return astoreIsInstalling(item.app) ? "installing" : "available";
  }

  function astoreInstalledApps() {
    return astoreApps().filter((item) => astoreAppStatus(item) === "installed");
  }

  function astoreOwnedCount() {
    return astoreInstalledApps().length;
  }

  function astoreSearchable(text, query) {
    const value = String(query ?? astoreQuery).trim().toLowerCase();
    return !value || String(text || "").toLowerCase().includes(value);
  }

  function astoreAppItems(category, query) {
    return astoreApps().filter((item) => {
      const wanted = {
        games: "Games", home: "Home & Living", everyday: "Everyday", social: "Social",
        work: "Work", utilities: "Utilities",
      }[category];
      if (category === "coop") {
        if (item.app !== "terrarium-tycoon" && item.category !== "Games") return false;
      } else if (wanted && item.category !== wanted) {
        return false;
      }
      return astoreSearchable(`${item.name} ${item.desc} ${item.category} app`, query);
    });
  }

  function astoreInstallRingMarkup(id, progress, extra) {
    const value = Math.max(0, Math.min(1, Number(progress) || 0));
    const percent = Math.round(value * 100);
    return `<span class="${classes("astore-install-ring", extra)}" data-astore-install-progress="${escape(id)}" data-astore-install-percent="${percent}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" style="--astore-install-progress:${value}">
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <circle class="astore-install-track" cx="16" cy="16" r="13" pathLength="100"></circle>
        <circle class="astore-install-fill" cx="16" cy="16" r="13" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${100 - percent}"></circle>
      </svg>
      <span class="astore-install-stop" aria-hidden="true"></span>
    </span>`;
  }

  function astoreHomeInstallMarkup(id, progress) {
    const label = APPS[id]?.label || "app";
    return `<span class="phone-app-install-overlay" aria-label="Installing ${escape(label)}">${astoreInstallRingMarkup(id, progress, "astore-install-ring-home")}</span>`;
  }

  function astoreAppPill(item) {
    if (item.kind === "product") {
      const url = item.url || "#";
      return `<a class="astore-pill is-open" href="${escape(url)}" target="_blank" rel="noopener" aria-label="Open ${escape(item.name)} product page">OPEN</a>`;
    }
    if (astoreIsInstalling(item.app) && !isInstalled(item.app)) {
      const name = item.name;
      return `<button class="astore-pill is-installing" type="button" data-astore-cancel="${escape(item.app)}" aria-label="Cancel installing ${escape(name)}">${astoreInstallRingMarkup(item.app, astoreInstallProgress(item.app), "astore-install-ring-pill")}</button>`;
    }
    const status = astoreAppStatus(item);
    if (status === "installed") {
      return `<button class="astore-pill is-open" type="button" data-phone-app="${escape(item.app)}">OPEN</button>`;
    }
    if (status === "builtin") {
      return `<button class="astore-pill is-builtin" type="button" data-phone-app="${escape(item.app)}">OPEN</button>`;
    }
    return `<button class="astore-pill" type="button" data-astore-install="${escape(item.app)}" aria-label="Get ${escape(item.name)}">GET</button>`;
  }

  function astoreIconMarkup(item, extra) {
    if (item?.kind === "product") {
      const uri = item.iconSvgDataUri
        || (item.iconSvg ? `data:image/svg+xml;utf8,${encodeURIComponent(item.iconSvg)}` : "");
      // Render agent-authored vector art only through <img> so SVG markup
      // never executes as live DOM (same rule as the profile avatar).
      if (uri.startsWith("data:image/svg+xml;utf8,")) {
        return `<span class="${classes("astore-icon", extra)}" aria-hidden="true"><img class="astore-icon-img" src="${uri}" alt="" /></span>`;
      }
      return `<span class="${classes("astore-icon", extra)}" aria-hidden="true">${lucide("package")}</span>`;
    }
    if (item?.app && APPS[item.app]) {
      return appIconMarkup(item.app, classes("astore-icon", extra));
    }
    return `<span class="${classes("astore-icon", extra)}" aria-hidden="true">${lucide("app-window")}</span>`;
  }


  function astoreDateLine() {
    try {
      return new Intl.DateTimeFormat(undefined, { weekday: "long", month: "short", day: "numeric" })
        .format(new Date())
        .toUpperCase();
    } catch {
      return "TODAY";
    }
  }

  function astoreAgentInitials() {
    return agentName().split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "AL";
  }

  function astoreNavMarkup() {
    return `<header class="astore-nav">
      <button class="astore-nav-back" type="button" data-phone-back aria-label="Back to phone home">${lucide("chevron-left")}<span>Phone</span></button>
      <span class="astore-nav-copy"><strong>aStore</strong><small>Agent Storefront</small></span>
      <span class="astore-balance" aria-label="${astoreOwnedCount()} apps installed">
        <strong>${astoreOwnedCount()}</strong><small>apps</small>
      </span>
    </header>`;
  }

  function astoreSearchBarMarkup() {
    return `<div class="astore-search-wrap">
      <label class="astore-search">
        ${lucide("search")}
        <input type="search" data-astore-search value="${escape(astoreQuery)}" placeholder="Apps, categories &amp; more" autocomplete="off" aria-label="Search aStore apps" />
        ${astoreQuery ? `<button class="astore-search-clear" type="button" data-astore-clear-search aria-label="Clear search">${lucide("x")}</button>` : ""}
      </label>
    </div>`;
  }

  function astoreMastheadMarkup(tab) {
    const titles = { today: "Today", apps: "Apps", talents: "Talents", updates: "Updates", owned: "Owned", search: "Search" };
    return `<div class="astore-masthead">
      <span class="astore-eyebrow">${escape(astoreDateLine())} · ${escape(agentName().toUpperCase())}'S APP CATALOG</span>
      <div class="astore-masthead-row">
        <h1>${escape(titles[tab] || "Today")}</h1>
        <span class="astore-avatar" aria-label="${escape(agentName())}">${escape(astoreAgentInitials())}</span>
      </div>
      <span class="astore-owned-note">${astoreOwnedCount()} installed · ${astoreApps().length} apps in the catalog</span>
    </div>`;
  }

  function astoreHeroMarkup(item) {
    if (!item) return "";
    const palette = item.palette || { primary: "#1f5fbf", accent: "#78a9ff" };
    return `<article class="astore-hero" data-astore-item="${escape(item.id)}" role="button" tabindex="0" aria-label="Featured app: ${escape(item.name)}" style="--astore-primary:${escape(palette.primary)};--astore-accent:${escape(palette.accent || palette.primary)}">
      <div class="astore-hero-art" aria-hidden="true"><span></span>${item.iconSvgDataUri || item.iconSvg
        ? `<img class="astore-icon-img" src="${escape(item.iconSvgDataUri || `data:image/svg+xml;utf8,${encodeURIComponent(item.iconSvg)}`)}" alt="" />`
        : lucide(item.kind === "product" ? "package" : (APPS[item.app]?.icon || "app-window"))}</div>
      <span class="astore-hero-tag">${lucide("sparkles")}APP OF THE DAY · ${escape(item.category.toUpperCase())}</span>
      <div class="astore-hero-copy">
        <h2>${escape(item.name)}</h2>
        <p>${escape(item.desc)}</p>
      </div>
      <div class="astore-hero-strip">
        ${astoreIconMarkup(item, "astore-icon-sm")}
        <span class="astore-hero-strip-copy">
          <strong>${escape(item.name)}</strong>
          <small>ALand Catalog · ${escape(item.category)}</small>
        </span>
        ${astoreAppPill(item)}
      </div>
    </article>`;
  }

  function astorePickMarkup(item) {
    const palette = item.palette || { primary: "#1f5fbf", accent: "#78a9ff" };
    return `<article class="astore-pick" data-astore-item="${escape(item.id)}" role="button" tabindex="0" style="--astore-primary:${escape(palette.primary)};--astore-accent:${escape(palette.accent || palette.primary)}">
      ${astoreIconMarkup(item, "astore-icon-lg")}
      <strong>${escape(item.name)}</strong>
      <span class="astore-pick-foot">
        <small>${escape(item.category)}</small>
        ${astoreAppPill(item)}
      </span>
    </article>`;
  }

  function astoreRowMarkup(item) {
    const palette = item.palette || { primary: "#1f5fbf", accent: "#78a9ff" };
    const status = astoreAppStatus(item);
    const statusText = status === "product" ? "Not installed" : status === "builtin" ? "Built in" : status === "installed" ? "Installed" : status === "installing" ? "Installing" : "Free";
    return `<article class="astore-row" data-astore-item="${escape(item.id)}" role="button" tabindex="0" style="--astore-primary:${escape(palette.primary)};--astore-accent:${escape(palette.accent || palette.primary)}">
      ${astoreIconMarkup(item)}
      <span class="astore-row-copy">
        <strong>${escape(item.name)}</strong>
        <small>${escape(item.desc)}</small>
        <em>${escape(item.category)} · ${escape(statusText)}</em>
      </span>
      ${astoreAppPill(item)}
    </article>`;
  }

  function astoreEmptyMarkup(iconName, title, copy) {
    return `<div class="astore-empty">
      ${lucide(iconName)}
      <strong>${escape(title)}</strong>
      <p>${escape(copy)}</p>
    </div>`;
  }

  function astoreChipsMarkup(chips, active, attribute) {
    return `<div class="astore-chip-row" role="tablist" aria-label="aStore categories">
      ${chips.map(([key, label]) => `<button class="astore-chip${active === key ? " is-active" : ""}" type="button" role="tab" aria-selected="${active === key}" ${attribute}="${key}">${escape(label)}</button>`).join("")}
    </div>`;
  }

  function astoreSectionHeadMarkup(title, kicker) {
    return `<div class="astore-section-head"><h3>${escape(title)}</h3><span>${escape(kicker || "")}</span></div>`;
  }


  function astoreTodayMarkup() {
    const apps = astoreApps();
    const query = astoreQuery.trim();
    if (query) {
      const results = astoreAppItems("all", query);
      return `${astoreSectionHeadMarkup("Search results", `${results.length} ${results.length === 1 ? "app" : "apps"}`)}
        ${results.length ? `<div class="astore-list">${results.map(astoreRowMarkup).join("")}</div>` : astoreEmptyMarkup("search-x", "No apps found", "Try a different app name or category.")}`;
    }
    const hero = apps.find((item) => item.id === "achess-app")
      || apps.find((item) => item.id === "akea-app") || apps[0];
    const picks = apps.filter((item) => item.id !== hero?.id).slice(0, 6);
    const products = astoreProducts();
    return `${hero ? astoreHeroMarkup(hero) : astoreEmptyMarkup("store", "No apps yet", "The catalog is empty right now.")}
      ${products.length ? `<section class="astore-section">${astoreSectionHeadMarkup("Made by me · not installed", `${products.length} ${products.length === 1 ? "app" : "apps"} in aStore`)}<div class="astore-list">${products.map(astoreRowMarkup).join("")}</div></section>` : ""}
      ${picks.length ? `<section class="astore-section">${astoreSectionHeadMarkup(`Essentials for ${agentName()}`, "TOP PICKS")}<div class="astore-carousel">${picks.map(astorePickMarkup).join("")}</div></section>` : ""}
      <section class="astore-section">${astoreSectionHeadMarkup("All apps", `${apps.length} apps`)}<div class="astore-list">${apps.map(astoreRowMarkup).join("")}</div></section>`;
  }

  function astoreAppsMarkup() {
    const items = astoreAppItems(astoreAppsCategory, astoreQuery);
    return `${astoreChipsMarkup(ASTORE_APP_CHIPS, astoreAppsCategory, "data-astore-category")}
      ${astoreSectionHeadMarkup("App catalog", `${items.length} ${items.length === 1 ? "app" : "apps"}`)}
      ${items.length ? `<div class="astore-list">${items.map(astoreRowMarkup).join("")}</div>` : astoreEmptyMarkup("search-x", "No apps found", "Try another category or clear the search.")}`;
  }

  function astoreUpdatesMarkup() {
    const installed = astoreInstalledApps();
    const installing = astoreApps().filter((item) => astoreIsInstalling(item.app) && !isInstalled(item.app));
    return `<div class="astore-owned-summary astore-updates-summary"><strong>${installed.length}</strong><span>apps installed</span><small>${installing.length ? `${installing.length} ${installing.length === 1 ? "app is" : "apps are"} installing now.` : "Everything on my phone is on its latest version."}</small></div>
      ${installing.length ? `<section class="astore-section">${astoreSectionHeadMarkup("Installing", `${installing.length} in progress`)}<div class="astore-list">${installing.map((item) => `<article class="astore-row astore-row-installing" data-astore-item="${escape(item.id)}" role="button" tabindex="0">
        ${astoreIconMarkup(item)}
        <span class="astore-row-copy"><strong>${escape(item.name)}</strong><small>Downloading from aStore</small><em>${escape(item.category)} · ${Math.round(astoreInstallProgress(item.app) * 100)}%</em></span>
        ${astoreAppPill(item)}
      </article>`).join("")}</div></section>` : ""}
      ${installing.length ? "" : astoreEmptyMarkup("circle-check", "All caught up", "There are no updates waiting. New app versions will appear here.")}
      ${installed.length ? `<section class="astore-section">${astoreSectionHeadMarkup("Up to date", `${installed.length} checked`)}<div class="astore-list">${installed.map((item) => `<article class="astore-row" data-phone-app="${escape(item.app)}" role="button" tabindex="0">
        ${astoreIconMarkup(item)}
        <span class="astore-row-copy"><strong>${escape(item.name)}</strong><small>Latest version installed</small><em>${escape(item.category)}</em></span>
        <span class="astore-pill is-owned">${lucide("check")}UP TO DATE</span>
      </article>`).join("")}</div></section>` : ""}`;
  }


  function astoreOwnedMarkup() {
    const installed = astoreInstalledApps();
    const products = astoreProducts();
    // Agent-created listings are never owned/installed by default. They stay
    // in aStore as uninstalled submissions until a later explicit install.
    const publishedSection = products.length
      ? `<section class="astore-section">${astoreSectionHeadMarkup("My listings · not installed", `${products.length} in aStore`)}<div class="astore-list">${products.map(astoreRowMarkup).join("")}</div></section>`
      : "";
    if (!installed.length) {
      return `<div class="astore-owned-summary"><strong>0</strong><span>apps owned</span><small>My app store starts empty. Apps I install will be listed here.</small></div>
        ${publishedSection}
        ${astoreEmptyMarkup("package", "Nothing owned yet", "Browse Today or Apps and install something for my phone.")}
        <button class="astore-browse-button" type="button" data-astore-tab="apps">Browse Apps</button>`;
    }
    return `<div class="astore-owned-summary"><strong>${installed.length}</strong><span>apps owned</span><small>Apps installed from aStore and kept on my phone.</small></div>
      <section class="astore-section">${astoreSectionHeadMarkup("Installed apps", `${installed.length} owned`)}<div class="astore-list">${installed.map((item) => `<article class="astore-row" data-phone-app="${escape(item.app)}" role="button" tabindex="0">
        ${astoreIconMarkup(item)}
        <span class="astore-row-copy"><strong>${escape(item.name)}</strong><small>${escape(item.desc)}</small><em>${escape(item.category)} · Installed</em></span>
        <span class="astore-pill is-owned">${lucide("check")}INSTALLED</span>
      </article>`).join("")}</div></section>
      ${publishedSection}`;
  }

  function astoreSearchMarkup() {
    const items = astoreAppItems(astoreSearchCategory, astoreQuery);
    return `${astoreChipsMarkup(ASTORE_APP_CHIPS, astoreSearchCategory, "data-astore-search-category")}
      ${astoreSectionHeadMarkup(astoreQuery.trim() ? `Results for “${astoreQuery.trim()}”` : "Browse all apps", `${items.length} ${items.length === 1 ? "app" : "apps"}`)}
      ${items.length ? `<div class="astore-list">${items.map(astoreRowMarkup).join("")}</div>` : astoreEmptyMarkup("search-x", "No apps found", "Try a category chip or a different search.")}`;
  }

  function astoreDetailMarkup(item) {
    if (!item) return "";
    const palette = item.palette || { primary: "#1f5fbf", accent: "#78a9ff" };
    const status = astoreAppStatus(item);
    const statusText = status === "product" ? "Not installed" : status === "builtin" ? "Built in" : status === "installed" ? "Installed" : status === "installing" ? "Installing" : "Available";
    const isProduct = item.kind === "product";
    const productHref = escape(item.url || "#");
    return `<div class="astore-detail" data-astore-detail>
      <button class="astore-detail-scrim" type="button" data-astore-detail-close aria-label="Close app details"></button>
      <article class="astore-sheet" role="dialog" aria-modal="true" aria-label="${escape(item.name)}">
        <header class="astore-sheet-head">
          <button class="astore-sheet-close" type="button" data-astore-detail-close aria-label="Close app details">${lucide("x")}</button>
          <span class="astore-sheet-kicker">aStore · App page</span>
          <span class="astore-balance astore-balance-sm"><strong>${astoreOwnedCount()}</strong><small>apps</small></span>
        </header>
        <div class="astore-sheet-scroll">
          <div class="astore-sheet-hero" style="--astore-primary:${escape(palette.primary)};--astore-accent:${escape(palette.accent || palette.primary)}">
            <span class="astore-sheet-art" aria-hidden="true">${(item.iconSvgDataUri || item.iconSvg)
              ? `<img class="astore-icon-img" src="${escape(item.iconSvgDataUri || `data:image/svg+xml;utf8,${encodeURIComponent(item.iconSvg)}`)}" alt="" />`
              : lucide(isProduct ? "package" : (APPS[item.app]?.icon || "app-window"))}</span>
            <span class="astore-sheet-tag">${escape(item.category.toUpperCase())}</span>
          </div>
          <div class="astore-sheet-body">
            <div class="astore-sheet-title-row">
              <div>
                <span class="astore-sheet-category">${escape(item.category)}</span>
                <h2>${escape(item.name)}</h2>
                <span class="astore-sheet-maker">ALand Catalog · ${escape(agentName())}'s storefront</span>
              </div>
              ${astoreAppPill(item)}
            </div>
            <p class="astore-sheet-description">${escape(item.desc)}</p>
            <div class="astore-sheet-facts">
              <div><small>Type</small><strong>${isProduct ? "Agent-created app" : item.kind === "builtin" ? "Built-in app" : "Store app"}</strong></div>
              <div><small>Category</small><strong>${escape(item.category)}</strong></div>
              <div><small>Status</small><strong>${escape(statusText)}</strong></div>
            </div>
            <div class="astore-sheet-note">${lucide(isProduct ? "package" : "smartphone")}<span><strong>${isProduct ? "Listed in aStore" : `On ${escape(agentName())}'s phone`}</strong><small>${isProduct ? "Built and published by your ALander, and not installed on the phone. Open the live page to try it." : item.kind === "builtin" ? "This app is part of the phone and cannot be removed." : status === "installed" ? "Installed on my phone and ready to open." : status === "installing" ? `Installing now, ${Math.round(astoreInstallProgress(item.app) * 100)} percent. It will appear on my home screen when ready.` : "Free to install. It will appear on my home screen."}</small></span></div>
            ${isProduct ? `<a class="astore-product-open" href="${productHref}" target="_blank" rel="noopener">${lucide("external-link")} Open product page</a>` : ""}
          </div>
        </div>
      </article>
    </div>`;
  }


  function astoreSignature() {
    return [
      astoreTab, astoreQuery, astoreAppsCategory, astoreSearchCategory, astoreDetailId || "",
      installedApps().join(","),
      astoreApps().map((item) => item.id).join(","),
      talentSignature(),
    ].join("|");
  }

  function renderAstoreApp(options = {}) {
    if (phoneApp !== "astore") return;
    stripAgentAppInstalls();
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-app-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    const focusedSearch = appShell.querySelector("[data-astore-search]");
    const searchWasFocused = focusedSearch === document.activeElement;
    const selection = searchWasFocused && typeof focusedSearch.selectionStart === "number"
      ? focusedSearch.selectionStart
      : null;
    appShell.innerHTML = astoreAppMarkup();
    astoreRenderSignature = astoreSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextViewport = appShell.querySelector(".phone-app-viewport");
    if (nextViewport) nextViewport.scrollTop = options.toTop ? 0 : scroll;
    const search = appShell.querySelector("[data-astore-search]");
    if (search && (options.focusSearch || searchWasFocused)) {
      search.focus({ preventScroll: true });
      const cursor = selection ?? search.value.length;
      search.setSelectionRange(cursor, cursor);
    }
  }

  function astoreOpenItem(id) {
    const value = String(id || "");
    if (value.startsWith("talent:")) {
      talentOpenItem(value.slice("talent:".length));
      return;
    }
    if (!astoreFind(id)) return;
    astoreDetailId = id;
    renderAstoreApp();
  }

  function astoreCloseDetail() {
    if (!astoreDetailId) return;
    astoreDetailId = null;
    renderAstoreApp();
  }

  async function learnTalent(slug) {
    const book = talentFind(slug);
    if (!book || talentIsUnlocked(book)) return;
    const host = window.ALandHost;
    if (!host || typeof host.unlockTalent !== "function") return;
    const result = await host.unlockTalent(slug);
    if (!result || !result.ok) {
      const error = String(result?.error || "Could not learn that talent");
      if (typeof showToast === "function") showToast(error);
      if (/cooldown/i.test(error)) {
        const minutes = error.match(/(\d+)\s*minute/i);
        talentCooldownRemainingSec = minutes ? Number(minutes[1]) * 60 : 20 * 60;
      }
      return;
    }
    talentCooldownRemainingSec = Number(result.cooldownRemainingSec) || 0;
    await loadTalents(true);
    if (typeof pushTrace === "function") {
      pushTrace({
        kind: "phone",
        title: `aStore · Learned ${book.name || slug}`,
        detail: Number(book.costAl) > 0
          ? `Paid ${Number(book.costAl)} AL for the talent book.`
          : "Added the playbook to my skill set.",
      });
    }
    if (typeof showToast === "function") showToast(`${book.name || slug} learned`);
    if (phoneApp === "astore") renderAstoreApp();
  }

  function astoreSelectTab(tab) {
    if (!ASTORE_TABS.some(([id]) => id === tab)) return;
    astoreTab = tab;
    astoreDetailId = null;
    if (tab === "talents") loadTalents(true);
    renderAstoreApp({ toTop: true, focusSearch: tab === "search" });
  }

  function astoreCancelEntry(entry) {
    if (!entry) return;
    if (entry.kind === "raf" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(entry.raf);
    } else if (entry.kind === "timer" && typeof window.clearTimeout === "function") {
      window.clearTimeout(entry.raf);
    }
  }

  function astoreQueueInstallTick(id) {
    const entry = astoreInstallEntry(id);
    if (!entry) return;
    if (typeof window.requestAnimationFrame === "function") {
      entry.kind = "raf";
      entry.raf = window.requestAnimationFrame((timestamp) => astoreInstallTick(id, timestamp));
      return;
    }
    entry.kind = "timer";
    entry.raf = window.setTimeout(() => astoreInstallTick(id, Date.now()), 50);
  }

  function astoreInstallTick(id, timestamp) {
    const entry = astoreInstallEntry(id);
    if (!entry) return;
    if (entry.startedAt === null) entry.startedAt = timestamp;
    const elapsed = Math.max(0, timestamp - entry.startedAt);
    entry.progress = Math.min(1, elapsed / ASTORE_INSTALL_DURATION_MS);
    astoreUpdateInstallProgress(id);
    if (entry.progress >= 1) {
      astoreFinishInstall(id);
      return;
    }
    astoreQueueInstallTick(id);
  }

  function astoreTimersRunSynchronously() {
    if (typeof window.setTimeout !== "function") return true;
    let fired = false;
    const timer = window.setTimeout(() => { fired = true; }, 0);
    if (!fired) return false;
    if (typeof window.clearTimeout === "function") window.clearTimeout(timer);
    return true;
  }

  function astoreUpdateInstallProgress(id) {
    const entry = astoreInstallEntry(id);
    if (!entry) return;
    const percent = Math.round(entry.progress * 100);
    const rings = typeof root.querySelectorAll === "function"
      ? Array.from(root.querySelectorAll("[data-astore-install-progress]"))
      : [];
    for (const ring of rings) {
      if (ring?.dataset?.astoreInstallProgress !== id) continue;
      ring.dataset.astoreInstallPercent = String(percent);
      ring.setAttribute("aria-valuenow", String(percent));
      ring.style?.setProperty("--astore-install-progress", String(entry.progress));
      const fill = ring.querySelector ? ring.querySelector(".astore-install-fill") : null;
      if (fill) fill.setAttribute("stroke-dashoffset", String(100 - percent));
    }
    const tile = root.querySelector(`.phone-app[data-phone-app="${id}"]`);
    if (tile) {
      const label = APPS[id]?.label || "app";
      tile.setAttribute("aria-label", `Installing ${label}, ${percent} percent`);
    }
  }

  function astoreFinishInstall(id) {
    const entry = astoreInstallEntry(id);
    if (!entry) return;
    astoreInstalls.delete(id);
    astoreCancelEntry(entry);
    installApp(id);
  }

  function startInstallApp(id) {
    if (!INSTALLABLE_ORDER.includes(id) || isInstalled(id) || astoreIsInstalling(id)) return;
    const canAnimate = typeof window.requestAnimationFrame === "function" || !astoreTimersRunSynchronously();
    if (reduceMotion || !canAnimate) {
      installApp(id);
      return;
    }
    astoreInstalls.set(id, { app: id, progress: 0, startedAt: null, raf: 0, kind: "" });
    refreshHomeGrid();
    renderAstoreApp();
    astoreQueueInstallTick(id);
  }

  function cancelInstallApp(id) {
    const entry = astoreInstallEntry(id);
    if (!entry) return;
    astoreInstalls.delete(id);
    astoreCancelEntry(entry);
    refreshHomeGrid();
    renderAstoreApp();
    if (typeof showToast === "function") showToast(`${APPS[id]?.label || "App"} install cancelled`);
  }

  function clearAstoreInstalls() {
    for (const entry of astoreInstalls.values()) astoreCancelEntry(entry);
    astoreInstalls.clear();
    astoreJustInstalledApp = null;
  }

  function installApp(id) {
    if (!INSTALLABLE_ORDER.includes(id) || isInstalled(id)) return;
    const label = APPS[id]?.label || id;
    const pending = astoreInstallEntry(id);
    if (pending) {
      astoreInstalls.delete(id);
      astoreCancelEntry(pending);
    }
    state.phoneWorkspace.installedApps = [...new Set([...installedApps(), id])];
    astoreJustInstalledApp = id;
    if (typeof window.setTimeout === "function") {
      window.setTimeout(() => {
        if (astoreJustInstalledApp === id) astoreJustInstalledApp = null;
      }, 900);
    }
    saveState();
    refreshHomeGrid();
    renderAstoreApp();
    // Server-backed install: the agent's astore_install_app tool reads the same
    // table, so either path leaves the phone in an identical state.
    if (typeof fetch === "function") {
      fetch("/api/apps/install", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ appId: id }),
      }).catch(() => {});
    }
    if (typeof pushTrace === "function") {
      pushTrace({ kind: "phone", title: `aStore · Installed ${label}`, detail: "Added the app to my home screen." });
    }
    if (typeof showToast === "function") showToast(`${label} installed on my phone`);
  }

  function astoreTabbarMarkup() {
    return `<nav class="astore-tabbar" aria-label="aStore sections">
      ${ASTORE_TABS.map(([id, label, glyph]) => `<button class="astore-tab${astoreTab === id ? " is-active" : ""}" type="button" data-astore-tab="${id}" aria-selected="${astoreTab === id}">
        ${lucide(glyph)}<span>${escape(label)}</span>
      </button>`).join("")}
    </nav>`;
  }

  function astoreAppMarkup() {
    const content = astoreTab === "apps" ? astoreAppsMarkup()
      : astoreTab === "talents" ? talentsMarkup()
        : astoreTab === "updates" ? astoreUpdatesMarkup()
          : astoreTab === "owned" ? astoreOwnedMarkup()
            : astoreTab === "search" ? astoreSearchMarkup()
              : astoreTodayMarkup();
    const talentSlug = String(astoreDetailId || "").startsWith("talent:")
      ? String(astoreDetailId).slice("talent:".length) : "";
    const detail = talentSlug ? talentFind(talentSlug) : astoreFind(astoreDetailId);
    return `${astoreNavMarkup()}
      <div class="phone-app-viewport astore-viewport" data-app="astore" style="--phone-app-accent:#e06a4c">
        ${astoreMastheadMarkup(astoreTab)}
        ${astoreSearchBarMarkup()}
        <div class="astore-body">${content}</div>
      </div>
      ${astoreTabbarMarkup()}
      ${detail ? (talentSlug ? talentDetailMarkup(detail) : astoreDetailMarkup(detail)) : ""}`;
  }



  function calendarEvents() {
    const list = state.phoneWorkspace?.calendarEvents;
    return Array.isArray(list) ? list : [];
  }

  function calendarSchema() {
    return window.ALandCalendar;
  }

  function calendarTodayKey() {
    const schema = calendarSchema();
    return schema?.dateKey ? schema.dateKey(new Date()) : new Date().toISOString().slice(0, 10);
  }

  function resetCalendarView() {
    const now = new Date();
    calendarCursor = { year: now.getFullYear(), month: now.getMonth() };
    calendarSelectedDate = calendarTodayKey();
    calendarRenderSignature = "";
  }

  function moveCalendarMonth(delta) {
    const total = calendarCursor.year * 12 + calendarCursor.month + delta;
    const year = Math.floor(total / 12);
    const month = ((total % 12) + 12) % 12;
    calendarCursor = { year, month };
    const schema = calendarSchema();
    const today = calendarTodayKey();
    const now = new Date();
    const monthEvents = schema?.eventsForMonth ? schema.eventsForMonth(calendarEvents(), year, month) : [];
    if (year === now.getFullYear() && month === now.getMonth()) {
      calendarSelectedDate = today;
    } else if (monthEvents.length) {
      calendarSelectedDate = monthEvents[0].date;
    } else {
      calendarSelectedDate = `${year}-${String(month + 1).padStart(2, "0")}-01`;
    }
    renderCalendarApp();
  }

  function calendarSignature() {
    const events = calendarSchema()?.normalizeEvents
      ? calendarSchema().normalizeEvents(calendarEvents())
      : calendarEvents();
    return `${events.map((event) => `${event.id}:${event.updatedAt || event.createdAt}:${event.date}:${event.startTime || ""}:${event.title}`).join("|")}|${calendarCursor.year}-${calendarCursor.month}|${calendarSelectedDate}`;
  }

  function calendarMonthLabel(year, month) {
    return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(new Date(year, month, 1));
  }

  function calendarDayLabel(date) {
    const value = new Date(`${date}T12:00:00`);
    if (Number.isNaN(value.getTime())) return "Selected day";
    return new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format(value);
  }

  function calendarEventTime(event) {
    if (event.allDay || !event.startTime) return "All day";
    return event.endTime ? `${event.startTime} – ${event.endTime}` : event.startTime;
  }

  function calendarEventMarkup(event) {
    return `<article class="phone-calendar-event">
      <span class="phone-calendar-event-time">${escape(calendarEventTime(event))}</span>
      <span class="phone-calendar-event-copy">
        <strong>${escape(event.title)}</strong>
        ${event.notes ? `<small>${escape(event.notes)}</small>` : ""}
      </span>
    </article>`;
  }

  function calendarAppMarkup() {
    const schema = calendarSchema();
    const events = schema?.normalizeEvents ? schema.normalizeEvents(calendarEvents()) : calendarEvents();
    const today = calendarTodayKey();
    const selected = calendarSelectedDate || today;
    const monthEvents = schema?.eventsForMonth ? schema.eventsForMonth(events, calendarCursor.year, calendarCursor.month) : [];
    const selectedEvents = schema?.eventsForDate ? schema.eventsForDate(events, selected) : events.filter((event) => event.date === selected);
    const byDate = new Map();
    for (const event of monthEvents) {
      if (!byDate.has(event.date)) byDate.set(event.date, 0);
      byDate.set(event.date, byDate.get(event.date) + 1);
    }
    const cells = schema?.monthGrid ? schema.monthGrid(calendarCursor.year, calendarCursor.month) : [];
    const weekdayLabels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const grid = cells.map((cell) => {
      const count = byDate.get(cell.date) || 0;
      const dots = Array.from({ length: Math.min(3, count) }, () => `<i></i>`).join("");
      return `<button class="phone-calendar-day${cell.inMonth ? "" : " is-outside"}${cell.date === today ? " is-today" : ""}${cell.date === selected ? " is-selected" : ""}" type="button" data-calendar-day="${cell.date}" aria-label="${escape(cell.date)}${count ? `, ${count} events` : ""}">
        <span>${cell.day}</span>
        ${count ? `<span class="phone-calendar-dots">${dots}</span>` : ""}
      </button>`;
    }).join("");
    const agenda = selectedEvents.length
      ? selectedEvents.map(calendarEventMarkup).join("")
      : `<div class="phone-calendar-empty-day">
          ${lucide("calendar")}
          <strong>No events on this day</strong>
          <small>My ALander can add dates here through its calendar tools.</small>
        </div>`;
    return `${appNavMarkup("aDate")}
      <div class="phone-app-viewport phone-calendar-viewport" data-app="adate" style="--phone-app-accent:#c4574d">
        <header class="phone-calendar-head">
          <div class="phone-calendar-title">
            <span>My calendar</span>
            <h2>${escape(calendarMonthLabel(calendarCursor.year, calendarCursor.month))}</h2>
          </div>
          <div class="phone-calendar-nav">
            <button type="button" data-calendar-prev aria-label="Previous month">${lucide("chevron-left")}</button>
            <button type="button" class="phone-calendar-today" data-calendar-today>Today</button>
            <button type="button" data-calendar-next aria-label="Next month">${lucide("chevron-right")}</button>
          </div>
        </header>
        <div class="phone-calendar-weekdays">${weekdayLabels.map((label) => `<span>${label}</span>`).join("")}</div>
        <div class="phone-calendar-grid">${grid}</div>
        <section class="phone-calendar-agenda">
          <header class="phone-calendar-agenda-head">
            <strong>${escape(calendarDayLabel(selected))}</strong>
            <span>${selectedEvents.length} ${selectedEvents.length === 1 ? "event" : "events"}</span>
          </header>
          <div class="phone-calendar-agenda-list">${agenda}</div>
        </section>
        <p class="phone-calendar-readonly">${lucide("lock-keyhole")} Only my ALander can change this calendar.</p>
      </div>`;
  }

  function renderCalendarApp(options = {}) {
    if (phoneApp !== "adate") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-calendar-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    appShell.innerHTML = calendarAppMarkup();
    calendarRenderSignature = calendarSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextViewport = appShell.querySelector(".phone-calendar-viewport");
    if (nextViewport) nextViewport.scrollTop = scroll;
    if (options.focusDay) {
      appShell.querySelector(`[data-calendar-day="${options.focusDay}"]`)?.focus({ preventScroll: true });
    }
  }

  function refresh() {
    if (!root.querySelector(".phone-os-top")) return;
    applyWallpaper();
    const info = currentState();
    const pill = root.querySelector(".phone-state-pill");
    if (pill) pill.setAttribute("data-state", info.status);
    const stateLabel = root.querySelector(".phone-state-label");
    if (stateLabel) stateLabel.textContent = info.label;
    const avatar = root.querySelector(".phone-agent-avatar");
    if (avatar) avatar.setAttribute("aria-label", agentName());
    const exit = root.querySelector("[data-phone-exit]");
    if (exit) exit.setAttribute("aria-label", `Exit ${agentName()}'s phone`);

    const latest = latestActivity();
    const alog = root.querySelector(".phone-alog");
    if (alog) alog.classList.toggle("is-idle", !latest);
    const line = root.querySelector(".phone-alog-line");
    if (line) line.textContent = latest?.summary || "No activity logged yet";
    const time = root.querySelector(".phone-alog-time");
    if (time) {
      time.textContent = latest ? activityTime(latest) : "--:--";
      if (latest?.at) time.setAttribute("datetime", latest.at);
      else time.removeAttribute("datetime");
    }

    const cash = cashText();
    const balance = balanceText();
    const walletAc = root.querySelector("[data-wallet-ac]");
    if (walletAc) walletAc.textContent = cash;
    const walletTok = root.querySelector("[data-wallet-tok]");
    if (walletTok) walletTok.textContent = balance;
    const walletButton = root.querySelector(".phone-wallet");
    if (walletButton) walletButton.setAttribute("aria-label", `Open wallet, ${cash} AC and ${balance} tokens available`);

    const parts = dateParts();
    root.querySelectorAll(".phone-cal-day").forEach((node) => { node.textContent = parts.day; });
    root.querySelectorAll(".phone-cal-date").forEach((node) => { node.textContent = parts.date; });

    if (phoneApp === "akea" && akeaSignature() !== akeaRenderSignature) {
      renderAkeaApp();
    }
    if (phoneApp === "astore" && astoreSignature() !== astoreRenderSignature) {
      renderAstoreApp();
    }
    if (phoneApp === "messages" && messagesSignature() !== messagesRenderSignature) {
      renderMessagesApp(messagesView);
    }
    if ((phoneApp === "alog" || phoneApp === "live") && alogSignature() !== alogRenderSignature) {
      renderAlogApp();
    }
    if (phoneApp === "adate" && calendarSignature() !== calendarRenderSignature) {
      renderCalendarApp();
    }
    if (phoneApp === "album" && albumSignature() !== albumRenderSignature) {
      renderAlbumApp();
    }
    if (phoneApp === "achess" && achessSignature() !== achessRenderSignature) {
      renderAchessApp();
    }
    if (phoneApp === TERRARIUM_ID && terrariumSignature() !== terrariumRenderSignature) {
      renderTerrariumApp();
    }
    if (phoneApp === MECH_ID && mechSignature() !== mechRenderSignature) {
      renderMechApp();
    }
    if (phoneApp === "reddit" && redditSignature() !== redditRenderSignature) {
      renderRedditApp();
    }
    if (phoneApp === "abay" && abaySignature() !== abayRenderSignature) {
      renderAbayApp();
    }
    if (phoneApp === "andiework" && andieSignature() !== andieRenderSignature) {
      renderAndieApp();
    }
    if (phoneApp === "settings" && settingsSignature() !== settingsRenderSignature) {
      renderSettingsApp();
    }
  }

  // ---- Settings: the phone's own iOS-style control surface ----------------
  // Three category tabs (Wallpaper, Agent, Keys) built as grouped inset lists.
  // Keys are stored server-side, so the app only ever reads the public config
  // shapes and writes through the same endpoints the main app uses.
  const SETTINGS_TABS = [["wallpaper", "Wallpaper"], ["agent", "Agent"], ["keys", "Keys"]];
  const WALLPAPER_LABELS = { sand: "Sand", dusk: "Dusk", meadow: "Meadow", midnight: "Midnight" };
  let settingsTab = "wallpaper";
  let settingsLoadToken = 0;
  let settingsBusy = "";
  let settingsNotice = "";
  let settingsReddit = null;
  let settingsGitHub = null;
  let settingsEmail = null;
  let settingsProvider = null;
  let settingsRenderSignature = "";
  // Server process start (ms epoch) used for the live "how long alive" counter.
  let settingsUptimeStartedAt = null;
  let settingsUptimeTimer = 0;

  // Inactivity timer: keep deep sleep strictly longer than the light-sleep
  // threshold so the ladder is always AWAKE → ASLEEP → DEEP_SLEEP.
  const INACTIVITY_SLEEP_OPTIONS = [5, 10, 15, 20, 30, 45, 60, 90, 120];
  const INACTIVITY_DEEP_OPTIONS = [30, 45, 60, 90, 120, 180, 240, 480];

  function applyInactivityTimerChange(kind, rawValue) {
    const value = Math.round(Number(rawValue));
    if (!Number.isFinite(value)) return null;
    let sleepMin = Number(state.agent.inactivitySleepMin) || 20;
    let deepMin = Number(state.agent.inactivityDeepSleepMin) || 60;
    if (kind === "sleep") {
      sleepMin = Math.max(1, value);
      if (deepMin <= sleepMin) {
        deepMin = INACTIVITY_DEEP_OPTIONS.find((option) => option > sleepMin) || sleepMin + 1;
      }
    } else if (kind === "deep") {
      deepMin = Math.max(1, value);
      if (deepMin <= sleepMin) {
        sleepMin = [...INACTIVITY_SLEEP_OPTIONS].reverse().find((option) => option < deepMin) || 1;
      }
    } else {
      return null;
    }
    state.agent.inactivitySleepMin = sleepMin;
    state.agent.inactivityDeepSleepMin = deepMin;
    return { sleepMin, deepMin };
  }

  function settingsTraitList() {
    return window.ALandTraits?.LIST || [];
  }

  function settingsTraitSelection() {
    const traits = state.agent?.traits;
    return window.ALandTraits?.normalize ? window.ALandTraits.normalize(traits) : (Array.isArray(traits) ? traits.slice(0, 4) : []);
  }

  function settingsSignature() {
    const wallpaper = activeWallpaper();
    return JSON.stringify([
      settingsTab, settingsBusy, settingsNotice,
      wallpaper.kind === "image" ? wallpaper.photo.id : wallpaper.preset,
      albumPhotos().map((photo) => photo.id),
      agentName(), settingsTraitSelection(),
      settingsReddit, settingsGitHub, settingsEmail, settingsProvider,
      settingsUptimeStartedAt,
    ]);
  }

  function formatUptime(ms) {
    const total = Math.max(0, Math.floor(Number(ms) / 1000));
    const seconds = total % 60;
    const minutes = Math.floor(total / 60) % 60;
    const hours = Math.floor(total / 3600) % 24;
    const days = Math.floor(total / 86400);
    if (days > 0) return `${days}d ${hours}h ${minutes}m`;
    if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
    if (minutes > 0) return `${minutes}m ${seconds}s`;
    return `${seconds}s`;
  }

  function settingsUptimeLabel() {
    if (!Number.isFinite(settingsUptimeStartedAt)) return "…";
    return formatUptime(Date.now() - settingsUptimeStartedAt);
  }

  function updateSettingsUptimeLabel() {
    const node = root.querySelector("[data-settings-uptime]");
    if (node) node.textContent = settingsUptimeLabel();
  }

  function stopSettingsUptimeTicker() {
    if (settingsUptimeTimer) window.clearInterval(settingsUptimeTimer);
    settingsUptimeTimer = 0;
  }

  function startSettingsUptimeTicker() {
    stopSettingsUptimeTicker();
    if (typeof window.setInterval !== "function") return;
    settingsUptimeTimer = window.setInterval(() => {
      if (phoneApp !== "settings") {
        stopSettingsUptimeTicker();
        return;
      }
      updateSettingsUptimeLabel();
    }, 1000);
  }

  function settingsUptimeMarkup() {
    if (!Number.isFinite(settingsUptimeStartedAt)) {
      return settingsGroupMarkup("Uptime", `
        <div class="settings-row">
          <span class="settings-row-copy"><strong>Uptime</strong><small>Checking how long ${escape(agentName())} has been alive…</small></span>
        </div>`);
    }
    const startedLabel = new Intl.DateTimeFormat(undefined, {
      month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    }).format(new Date(settingsUptimeStartedAt));
    return `${settingsGroupMarkup("Uptime", `
      <div class="settings-row settings-status-row">
        <span class="settings-status is-on" aria-hidden="true"></span>
        <span class="settings-row-copy">
          <strong>Alive</strong>
          <small>Since ${escape(startedLabel)}</small>
        </span>
        <span class="settings-uptime" data-settings-uptime>${escape(settingsUptimeLabel())}</span>
      </div>`)}
      <p class="settings-foot">How long ${escape(agentName())}'s ALand server has been running since the last start.</p>`;
  }

  function settingsGroupMarkup(title, body) {
    return `<section class="settings-group">
      ${title ? `<h2 class="settings-group-title">${escape(title)}</h2>` : ""}
      <div class="settings-card">${body}</div>
    </section>`;
  }

  function settingsTabsMarkup() {
    return `<nav class="settings-tabs" role="tablist" aria-label="Settings categories">
      ${SETTINGS_TABS.map(([id, label]) => `<button class="settings-tab${settingsTab === id ? " is-active" : ""}" type="button" role="tab" id="settings-tab-${id}" aria-selected="${settingsTab === id ? "true" : "false"}" aria-controls="settings-pane-${id}" data-settings-tab="${id}">${escape(label)}</button>`).join("")}
    </nav>`;
  }

  function settingsWallpaperPane() {
    const active = activeWallpaper();
    const presets = WALLPAPER_PRESETS.map((preset) => {
      const selected = active.kind === "preset" && active.preset === preset;
      return `<button class="settings-swatch${selected ? " is-selected" : ""}" type="button" data-settings-wallpaper="${preset}" aria-pressed="${selected ? "true" : "false"}">
        <span class="settings-swatch-art phone-wallpaper-${preset}" aria-hidden="true"></span>
        <span class="settings-swatch-label">${escape(WALLPAPER_LABELS[preset] || preset)}</span>
        ${selected ? `<span class="settings-swatch-check" aria-hidden="true">${lucide("check")}</span>` : ""}
      </button>`;
    }).join("");
    const photos = albumPhotos();
    const photoGrid = photos.length
      ? `<div class="settings-photo-grid">${photos.map((photo) => {
        const selected = active.kind === "image" && active.photo.id === photo.id;
        return `<button class="settings-photo${selected ? " is-selected" : ""}" type="button" data-settings-wallpaper-photo="${escape(photo.id)}" aria-pressed="${selected ? "true" : "false"}" aria-label="${escape(photo.title || "Saved photo")}">
          <img src="${escape(photoSrc(photo))}" alt="" loading="lazy" decoding="async" />
          ${selected ? `<span class="settings-photo-check" aria-hidden="true">${lucide("check")}</span>` : ""}
        </button>`;
      }).join("")}</div>`
      : `<div class="settings-empty">${lucide("image")}<span>No saved photos yet. Ask your ALander to find a photo online and it lands in the Album.</span></div>`;
    return `<div class="settings-pane" id="settings-pane-wallpaper" role="tabpanel" aria-labelledby="settings-tab-wallpaper">
        ${settingsGroupMarkup("Home Screen", `<div class="settings-swatch-grid">${presets}</div>`)}
        ${settingsGroupMarkup("Photo Wallpapers", photoGrid)}
        <p class="settings-foot">Your wallpaper is saved to ${escape(agentName())}'s phone and shows behind the home screen.</p>
      </div>`;
  }

  function settingsAgentPane() {
    const traits = settingsTraitList();
    const selected = settingsTraitSelection();
    const maxTraits = window.ALandTraits?.MAX_TRAITS || 4;
    const traitRows = traits.length
      ? traits.map((trait) => {
        const on = selected.includes(trait.id);
        return `<button class="settings-row settings-trait${on ? " is-on" : ""}" type="button" data-settings-trait="${escape(trait.id)}" aria-pressed="${on ? "true" : "false"}">
          <span class="settings-glyph" aria-hidden="true">${lucide(trait.icon)}</span>
          <span class="settings-row-copy"><strong>${escape(trait.label)}</strong><small>${escape(trait.note)}</small></span>
          <span class="settings-check" aria-hidden="true">${lucide("check")}</span>
        </button>`;
      }).join("")
      : `<div class="settings-empty">${lucide("sparkles")}<span>Personality traits are unavailable right now.</span></div>`;
    const sleepMin = Number(state.agent.inactivitySleepMin) || 20;
    const deepSleepMin = Math.max(Number(state.agent.inactivityDeepSleepMin) || 60, sleepMin + 1);
    const wakeHour = Number(state.agent.autoWakeHour) || 8;
    const sleepOptions = INACTIVITY_SLEEP_OPTIONS
      .map((m) => `<option value="${m}"${m === sleepMin ? " selected" : ""}>${m} min</option>`).join("");
    const deepOptions = INACTIVITY_DEEP_OPTIONS
      .map((m) => `<option value="${m}"${m === deepSleepMin ? " selected" : ""}>${m >= 60 ? `${Math.round(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`}</option>`).join("");
    const wakeOptions = Array.from({ length: 24 }, (_, h) =>
      `<option value="${h}"${h === wakeHour ? " selected" : ""}>${String(h).padStart(2, "0")}:00</option>`).join("");
    return `<div class="settings-pane" id="settings-pane-agent" role="tabpanel" aria-labelledby="settings-tab-agent">
        ${settingsUptimeMarkup()}
        ${settingsGroupMarkup("Name", `<form class="settings-name-form" data-settings-name-form>
            <label class="settings-field"><span>My ALander's name</span><input name="name" maxlength="28" value="${escape(agentName())}" autocomplete="off" data-settings-name required /></label>
            <button class="settings-action" type="submit">${lucide("check")}Save name</button>
          </form>`)}
        ${settingsGroupMarkup(`Personality · ${selected.length} of ${maxTraits}`, traitRows)}
        ${settingsGroupMarkup("Inactivity Timer", `
          <label class="settings-field"><span>Sleep after inactivity</span>
            <select data-settings-inactivity-sleep>${sleepOptions}</select>
          </label>
          <label class="settings-field"><span>Deep sleep after inactivity</span>
            <select data-settings-inactivity-deep>${deepOptions}</select>
          </label>
          <label class="settings-field"><span>Auto-wake at</span>
            <select data-settings-inactivity-wake>${wakeOptions}</select>
          </label>
          <p class="settings-foot">After the sleep timer expires with no interaction, ${escape(agentName())} dozes off. After the deep-sleep timer, it enters deep sleep. It wakes automatically at the set hour each day.</p>
        `)}
        <p class="settings-foot">Traits are written into the system prompt beside ${escape(agentName())}'s memories, so they shape how it talks and what it notices.</p>
      </div>`;
  }

  function settingsStatusRow(ok, title, detail) {
    return `<div class="settings-row settings-status-row">
        <span class="settings-status ${ok ? "is-on" : "is-off"}" aria-hidden="true"></span>
        <span class="settings-row-copy"><strong>${escape(title)}</strong><small>${escape(detail)}</small></span>
      </div>`;
  }

  function settingsRedditStatus() {
    const config = settingsReddit || {};
    if (!config.configured) {
      return { ok: false, title: "Not connected", detail: "Add a Reddit app client ID and secret to browse from the phone." };
    }
    if (config.lastError) return { ok: false, title: "Needs attention", detail: config.lastError };
    if (config.userConnected) {
      return { ok: true, title: `Connected as u/${config.username || "Reddit"}`, detail: "Reading, posting, replies, and the inbox are enabled." };
    }
    return { ok: true, title: "App-only connection", detail: "Browsing works. Add account credentials to post or read messages." };
  }

  function settingsGitHubStatus() {
    const config = settingsGitHub || {};
    if (!config.configured) {
      return { ok: false, title: "Not connected", detail: "Add a GitHub personal access token so github_* tools can reach repos." };
    }
    if (config.lastError) return { ok: false, title: "Needs attention", detail: config.lastError };
    return {
      ok: true,
      title: config.username ? `Connected as @${config.username}` : "Token saved",
      detail: "Reads, issues, comments, and pull requests are enabled.",
    };
  }

  function settingsEmailStatus() {
    const config = settingsEmail || {};
    if (!config.configured) {
      return { ok: false, title: "No agent mailbox", detail: "aEmail stays at zero state until an account is connected." };
    }
    const syncedDate = config.lastSyncedAt ? new Date(config.lastSyncedAt) : null;
    const synced = syncedDate && !Number.isNaN(syncedDate.getTime())
      ? new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(syncedDate)
      : "never";
    const providerId = String(config.provider || "imap").toLowerCase();
    const providerLabel = providerId === "agentmail"
      ? "AgentMail"
      : providerId === "google" ? "Google"
        : providerId === "yahoo" ? "Yahoo"
          : providerId === "outlook" ? "Outlook"
            : "IMAP and SMTP";
    return { ok: true, title: config.emailAddress || "Mailbox connected", detail: `${providerLabel} saved · last sync ${synced}` };
  }

  function settingsProviderStatus() {
    const config = settingsProvider || {};
    if (config.configured) {
      return { ok: true, title: `Connected · ${config.label || config.provider || "provider"}`, detail: config.model ? `Model ${config.model}` : "The model connection is saved on your ALand server." };
    }
    return { ok: false, title: "No model connected", detail: "Connect a provider so chats and heartbeats can reach a model." };
  }

  const SETTINGS_EMAIL_PROVIDERS = [
    { id: "google", label: "Google (Gmail)", kind: "imap" },
    { id: "yahoo", label: "Yahoo Mail", kind: "imap" },
    { id: "outlook", label: "Outlook / Hotmail", kind: "imap" },
    { id: "imap", label: "Other IMAP / SMTP", kind: "imap" },
    { id: "agentmail", label: "AgentMail (API)", kind: "api" },
  ];

  function settingsEmailProviderOption(id) {
    return SETTINGS_EMAIL_PROVIDERS.find((entry) => entry.id === id) || SETTINGS_EMAIL_PROVIDERS[3];
  }

  function settingsApplyEmailProvider(form, providerId) {
    if (!form) return;
    const provider = settingsEmailProviderOption(providerId);
    const isApi = provider.kind === "api";
    form.dataset.settingsEmailProvider = provider.id;
    const hidden = form.querySelector("[data-settings-email-provider-field]");
    if (hidden) hidden.value = provider.id;
    const select = form.querySelector("[data-settings-email-provider]");
    if (select && select.value !== provider.id) select.value = provider.id;
    const imapFields = form.querySelector("[data-settings-email-fields-imap]");
    const apiFields = form.querySelector("[data-settings-email-fields-api]");
    if (imapFields) imapFields.hidden = isApi;
    if (apiFields) apiFields.hidden = !isApi;
    const presets = {
      google: { imapHost: "imap.gmail.com", imapPort: "993", smtpHost: "smtp.gmail.com", smtpPort: "587" },
      yahoo: { imapHost: "imap.mail.yahoo.com", imapPort: "993", smtpHost: "smtp.mail.yahoo.com", smtpPort: "587" },
      outlook: { imapHost: "outlook.office365.com", imapPort: "993", smtpHost: "smtp.office365.com", smtpPort: "587" },
    }[provider.id];
    if (presets && imapFields) {
      for (const [name, value] of Object.entries(presets)) {
        const input = imapFields.querySelector(`[name="${name}"]`);
        if (input && !String(input.value || "").trim()) input.value = value;
      }
    }
    for (const input of form.querySelectorAll("input, select, textarea")) {
      if (!input.name || input.name === "provider") continue;
      const inApiBlock = Boolean(apiFields && apiFields.contains && apiFields.contains(input));
      const inImapBlock = Boolean(imapFields && imapFields.contains && imapFields.contains(input));
      if (isApi && inImapBlock) input.disabled = true;
      else if (!isApi && inApiBlock) input.disabled = true;
      else input.disabled = false;
    }
  }

  function settingsKeysPane() {
    const reddit = settingsReddit || {};
    const email = settingsEmail || {};
    const provider = settingsProviderStatus();
    const redditStatus = settingsRedditStatus();
    const emailStatus = settingsEmailStatus();
    const busy = settingsBusy;
    const redditForm = `<form class="settings-form" data-settings-reddit-form>
        <label class="settings-field"><span>Client ID</span><input name="clientId" value="${escape(reddit.clientId || "")}" autocomplete="off" /></label>
        <label class="settings-field"><span>Client secret</span><input name="clientSecret" type="password" autocomplete="off" placeholder="${reddit.hasSecret ? "Saved · leave blank to keep" : "Reddit app secret"}" /></label>
        <label class="settings-field"><span>Username · optional</span><input name="username" value="${escape(reddit.username || "")}" autocomplete="off" placeholder="your reddit username" /></label>
        <label class="settings-field"><span>Password · optional</span><input name="password" type="password" autocomplete="off" placeholder="${reddit.hasPassword ? "Saved · leave blank to keep" : "Reddit password"}" /></label>
        <label class="settings-field"><span>Refresh token · preferred</span><input name="refreshToken" type="password" autocomplete="off" placeholder="${reddit.hasRefreshToken ? "Saved · leave blank to keep" : "Permanent refresh token"}" /></label>
        <button class="settings-action" type="submit" ${busy === "reddit" ? "disabled" : ""}>${lucide("plug")}${busy === "reddit" ? "Saving…" : "Save &amp; test"}</button>
        ${reddit.configured ? `<button class="settings-action is-danger" type="button" data-settings-reddit-disconnect>${lucide("trash-2")}Disconnect Reddit</button>` : ""}
      </form>`;
    const github = settingsGitHub || {};
    const githubStatus = settingsGitHubStatus();
    const githubForm = `<form class="settings-form" data-settings-github-form>
        <label class="settings-field"><span>Personal access token</span><input name="token" type="password" autocomplete="off" placeholder="${github.hasToken ? "Saved · leave blank to keep" : "ghp_… or github_pat_…"}" /></label>
        <label class="settings-field"><span>Username · optional</span><input name="username" value="${escape(github.username || "")}" autocomplete="off" placeholder="your GitHub login" /></label>
        <p class="settings-foot">Use a fine-grained PAT with contents, issues, and pull requests for the repos ALander should touch. The token stays on this server.</p>
        <button class="settings-action" type="submit" ${busy === "github" ? "disabled" : ""}>${lucide("plug")}${busy === "github" ? "Saving…" : "Save & test"}</button>
        ${github.configured ? `<button class="settings-action is-danger" type="button" data-settings-github-disconnect>${lucide("trash-2")}Disconnect GitHub</button>` : ""}
      </form>`;
    const emailProviderId = String(email.provider || "imap").toLowerCase();
    const emailProvider = settingsEmailProviderOption(emailProviderId);
    const emailIsApi = emailProvider.kind === "api";
    const emailProviderOptions = SETTINGS_EMAIL_PROVIDERS.map((entry) =>
      `<option value="${escape(entry.id)}" ${entry.id === emailProvider.id ? "selected" : ""}>${escape(entry.label)}</option>`
    ).join("");
    const emailForm = `<form class="settings-form" data-settings-email-form data-settings-email-provider="${escape(emailProvider.id)}">
        <input type="hidden" name="provider" value="${escape(emailProvider.id)}" data-settings-email-provider-field />
        <label class="settings-field"><span>Email provider</span>
          <select name="providerSelect" data-settings-email-provider>${emailProviderOptions}</select>
        </label>
        <div data-settings-email-fields-imap ${emailIsApi ? "hidden" : ""}>
          <label class="settings-field"><span>Agent email address</span><input name="emailAddress" type="email" autocomplete="off" value="${escape(email.emailAddress || "")}" placeholder="alander@gmail.com" /></label>
          <label class="settings-field"><span>IMAP / SMTP username</span><input name="username" autocomplete="off" value="${escape(email.username || email.emailAddress || "")}" placeholder="Usually the full email address" /></label>
          <label class="settings-field"><span>Display name</span><input name="displayName" maxlength="80" autocomplete="off" value="${escape(email.displayName || "")}" placeholder="ALander" /></label>
          <div class="settings-field-pair">
            <label class="settings-field"><span>IMAP host</span><input name="imapHost" autocomplete="off" value="${escape(email.imapHost || "")}" placeholder="imap.gmail.com" /></label>
            <label class="settings-field is-port"><span>Port</span><input name="imapPort" type="number" min="1" max="65535" inputmode="numeric" value="${escape(String(email.imapPort || 993))}" /></label>
          </div>
          <div class="settings-field-pair">
            <label class="settings-field"><span>SMTP host</span><input name="smtpHost" autocomplete="off" value="${escape(email.smtpHost || "")}" placeholder="smtp.gmail.com" /></label>
            <label class="settings-field is-port"><span>Port</span><input name="smtpPort" type="number" min="1" max="65535" inputmode="numeric" value="${escape(String(email.smtpPort || 587))}" /></label>
          </div>
          <label class="settings-field"><span>Password / app password</span><input name="password" type="password" autocomplete="off" placeholder="${email.hasPassword ? "Saved · leave blank to keep" : "App password"}" /></label>
        </div>
        <div data-settings-email-fields-api ${emailIsApi ? "" : "hidden"}>
          <label class="settings-field"><span>Agent email address</span><input name="agentmailEmail" type="email" autocomplete="off" value="${escape(email.emailAddress || "")}" placeholder="alander@agentmail.to" /></label>
          <label class="settings-field"><span>AgentMail API key</span><input name="apiKey" type="password" autocomplete="off" value="" placeholder="${email.hasApiKey ? "Saved · leave blank to keep" : "am_…"}" /></label>
        </div>
        <p class="settings-foot">${emailIsApi
          ? "AgentMail is API-only — email address and API key from console.agentmail.to. No IMAP or SMTP."
          : "Hosts are filled for Gmail, Yahoo, and Outlook. Use an app password when the provider requires one."}</p>
        <button class="settings-action" type="submit" ${busy === "email" ? "disabled" : ""}>${lucide("save")}${busy === "email" ? "Saving…" : "Save mailbox"}</button>
        <div class="settings-action-row">
          <button class="settings-action is-quiet" type="button" data-settings-email-test ${email.configured ? "" : "disabled"}>${lucide("plug-zap")}Test</button>
          <button class="settings-action is-danger" type="button" data-settings-email-disconnect ${email.configured ? "" : "disabled"}>${lucide("unplug")}Disconnect</button>
        </div>
      </form>`;
    return `<div class="settings-pane" id="settings-pane-keys" role="tabpanel" aria-labelledby="settings-tab-keys">
        ${busy === "loading"
          ? `<div class="settings-group"><div class="settings-card"><div class="settings-row"><span class="settings-row-copy"><strong>Loading saved keys…</strong><small>Reading the public config from your ALand server.</small></span></div></div></div>`
          : ""}
        ${settingsGroupMarkup("Reddit", settingsStatusRow(redditStatus.ok, redditStatus.title, redditStatus.detail) + redditForm)}
        ${settingsGroupMarkup("GitHub", settingsStatusRow(githubStatus.ok, githubStatus.title, githubStatus.detail) + githubForm)}
        ${settingsGroupMarkup("aEmail", settingsStatusRow(emailStatus.ok, emailStatus.title, emailStatus.detail) + emailForm)}
        ${settingsGroupMarkup("Model provider", settingsStatusRow(provider.ok, provider.title, provider.detail) + `<button class="settings-action" type="button" data-settings-provider>${lucide("settings-2")}Manage model connection</button>`)}
        <p class="settings-foot">Keys are stored on your ALand server and are never sent back to the browser. Leave a saved secret blank to keep it.</p>
      </div>`;
  }

  function settingsAppMarkup() {
    return `${appNavMarkup("Settings")}
      <div class="phone-app-viewport phone-settings-viewport" data-app="settings" style="--phone-app-accent:#8e8e93">
        <div class="phone-settings-inner">
          ${settingsTabsMarkup()}
          ${settingsNotice ? `<p class="settings-notice">${escape(settingsNotice)}</p>` : ""}
          ${settingsTab === "wallpaper" ? settingsWallpaperPane()
            : settingsTab === "agent" ? settingsAgentPane()
              : settingsKeysPane()}
        </div>
      </div>`;
  }

  function renderSettingsApp(options = {}) {
    if (phoneApp !== "settings") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-settings-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    appShell.innerHTML = settingsAppMarkup();
    settingsRenderSignature = settingsSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const next = appShell.querySelector(".phone-settings-viewport");
    if (next) next.scrollTop = options.resetScroll ? 0 : scroll;
    if (options.focus) appShell.querySelector(options.focus)?.focus?.({ preventScroll: true });
  }

  function settingsSwitchTab(tab) {
    if (!SETTINGS_TABS.some(([id]) => id === tab) || settingsTab === tab) return;
    settingsTab = tab;
    settingsNotice = "";
    renderSettingsApp({ resetScroll: true });
  }

  function settingsApplyWallpaperPreset(preset) {
    if (!WALLPAPER_PRESETS.includes(preset)) return;
    state.phoneWorkspace.wallpaper = { kind: "preset", preset, at: new Date().toISOString() };
    applyWallpaper();
    saveState();
    if (typeof pushTrace === "function") {
      pushTrace({ kind: "phone", title: `Phone · Wallpaper set to ${WALLPAPER_LABELS[preset] || preset}`, detail: "Changed from the Settings app." });
    }
    if (typeof showToast === "function") showToast(`Wallpaper set to ${WALLPAPER_LABELS[preset] || preset}`);
    renderSettingsApp();
  }

  function settingsApplyWallpaperPhoto(photoId) {
    const photo = albumPhotos().find((entry) => entry.id === photoId);
    if (!photo) return;
    state.phoneWorkspace.wallpaper = { kind: "image", photoId: photo.id, at: new Date().toISOString() };
    applyWallpaper();
    saveState();
    if (typeof showToast === "function") showToast(`${photo.title || "Photo"} is now the wallpaper`);
    renderSettingsApp();
  }

  async function settingsRequest(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      ...options,
      headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) },
    });
    let data = {};
    try { data = await response.json(); } catch { /* empty body */ }
    if (!response.ok) {
      const error = new Error(data.error || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  // Keys live on the server, so the panel opens instantly and fills in when the
  // three public config shapes arrive. Each request is independent: one failed
  // fetch (e.g. email) must not hide the other saved-key forms or their fields.
  async function loadSettingsConfigs() {
    const token = ++settingsLoadToken;
    settingsBusy = "loading";
    settingsNotice = "";
    renderSettingsApp();
    const [reddit, github, email, provider, health] = await Promise.all([
      settingsRequest("/api/reddit/config").catch(() => null),
      settingsRequest("/api/github/config").catch(() => null),
      settingsRequest("/api/email/config").catch(() => null),
      settingsRequest("/api/provider").catch(() => null),
      settingsRequest("/api/health").catch(() => null),
    ]);
    if (token !== settingsLoadToken) return;
    settingsReddit = (reddit && reddit.config) || null;
    settingsGitHub = (github && github.config) || null;
    settingsEmail = email || null;
    settingsProvider = provider || null;
    settingsUptimeStartedAt = settingsParseUptimeStart(health);
    settingsBusy = "";
    settingsNotice = (!reddit && !github && !email && !provider)
      ? "Could not load saved keys: server unavailable."
      : (!email ? "Could not load the saved mailbox — you can still enter one below." : "");
    renderSettingsApp();
    startSettingsUptimeTicker();
  }

  // Prefer the server's startedAt stamp; fall back to uptimeMs so an older
  // /api/health payload still produces a live counter.
  function settingsParseUptimeStart(health) {
    if (!health || typeof health !== "object") return null;
    const parsed = Date.parse(health.startedAt || "");
    if (Number.isFinite(parsed)) return parsed;
    const uptimeMs = Number(health.uptimeMs);
    if (Number.isFinite(uptimeMs) && uptimeMs >= 0) return Date.now() - uptimeMs;
    return null;
  }

  function settingsSaveName(form) {
    const input = form?.querySelector ? form.querySelector("[data-settings-name]") : null;
    const name = String(input?.value || "").trim().replace(/\s+/g, " ").slice(0, 28);
    if (!name) {
      if (typeof showToast === "function") showToast("Give your ALander a name first");
      return;
    }
    if (name === agentName()) {
      if (typeof showToast === "function") showToast("That is already my name");
      renderSettingsApp();
      return;
    }
    state.agent.name = name;
    // A new name (or personality) invalidates the cached system prompt line.
    state.agent.systemPromptSentAt = null;
    state.agent.systemPromptSignature = "";
    saveState();
    if (typeof render === "function") render();
    refresh();
    renderSettingsApp();
    if (typeof showToast === "function") showToast(`Renamed to ${name}`);
  }

  function settingsToggleTrait(id) {
    const traitList = settingsTraitList();
    const trait = traitList.find((entry) => entry.id === id);
    if (!trait) return;
    const selected = settingsTraitSelection();
    const on = selected.includes(id);
    const maxTraits = window.ALandTraits?.MAX_TRAITS || 4;
    if (!on && selected.length >= maxTraits) {
      if (typeof showToast === "function") showToast(`Choose up to ${maxTraits} traits`);
      return;
    }
    const next = on ? selected.filter((entry) => entry !== id) : [...selected, id];
    state.agent.traits = window.ALandTraits?.normalize ? window.ALandTraits.normalize(next) : next;
    state.agent.systemPromptSentAt = null;
    state.agent.systemPromptSignature = "";
    saveState();
    if (typeof render === "function") render();
    renderSettingsApp({ focus: `[data-settings-trait="${id}"]` });
    if (typeof showToast === "function") showToast(on ? `${trait.label} removed` : `${trait.label} added`);
  }

  async function settingsSaveReddit(form) {
    const values = new FormData(form);
    const payload = {
      clientId: String(values.get("clientId") || "").trim(),
      clientSecret: String(values.get("clientSecret") || "").trim(),
      username: String(values.get("username") || "").trim(),
      password: String(values.get("password") || ""),
      refreshToken: String(values.get("refreshToken") || "").trim(),
    };
    settingsBusy = "reddit";
    settingsNotice = "Saving and testing Reddit…";
    renderSettingsApp();
    try {
      const data = await settingsRequest("/api/reddit/config", { method: "POST", body: JSON.stringify(payload) });
      settingsReddit = data.config || settingsReddit;
      settingsNotice = data.ok ? "Reddit connected." : (data.error || "Reddit could not connect with those keys.");
    } catch (error) {
      settingsNotice = error.message || "Reddit could not be saved.";
    }
    settingsBusy = "";
    renderSettingsApp();
  }

  async function settingsDisconnectReddit() {
    settingsBusy = "reddit";
    settingsNotice = "Disconnecting Reddit…";
    renderSettingsApp();
    try {
      const data = await settingsRequest("/api/reddit/config", { method: "DELETE" });
      settingsReddit = data.config || null;
      settingsNotice = "Reddit disconnected.";
    } catch (error) {
      settingsNotice = error.message || "Reddit could not be disconnected.";
    }
    settingsBusy = "";
    renderSettingsApp();
  }

  async function settingsSaveGitHub(form) {
    const values = new FormData(form);
    const payload = {
      token: String(values.get("token") || "").trim(),
      username: String(values.get("username") || "").trim(),
    };
    settingsBusy = "github";
    settingsNotice = "Saving and testing GitHub…";
    renderSettingsApp();
    try {
      const data = await settingsRequest("/api/github/config", { method: "POST", body: JSON.stringify(payload) });
      settingsGitHub = data.config || settingsGitHub;
      settingsNotice = data.ok ? "GitHub connected." : (data.error || "GitHub could not connect with that token.");
    } catch (error) {
      settingsNotice = error.message || "GitHub could not be saved.";
    }
    settingsBusy = "";
    renderSettingsApp();
  }

  async function settingsDisconnectGitHub() {
    settingsBusy = "github";
    settingsNotice = "Disconnecting GitHub…";
    renderSettingsApp();
    try {
      const data = await settingsRequest("/api/github/config", { method: "DELETE" });
      settingsGitHub = data.config || null;
      settingsNotice = "GitHub disconnected.";
    } catch (error) {
      settingsNotice = error.message || "GitHub could not be disconnected.";
    }
    settingsBusy = "";
    renderSettingsApp();
  }

  async function settingsSaveEmail(form) {
    const values = Object.fromEntries(new FormData(form));
    const provider = String(
      values.provider
      || form.querySelector?.("[data-settings-email-provider-field]")?.value
      || form.dataset?.settingsEmailProvider
      || "imap"
    ).toLowerCase();
    const isAgentMail = provider === "agentmail" || provider === "api";
    settingsBusy = "email";
    settingsNotice = "Saving the agent mailbox…";
    renderSettingsApp();
    try {
      const payload = isAgentMail
        ? {
          provider: "agentmail",
          emailAddress: values.agentmailEmail,
          apiKey: values.apiKey,
          displayName: values.displayName || "",
          enabled: true,
        }
        : {
          provider,
          emailAddress: values.emailAddress,
          username: values.username,
          displayName: values.displayName,
          imapHost: values.imapHost,
          imapPort: values.imapPort,
          smtpHost: values.smtpHost,
          smtpPort: values.smtpPort,
          password: values.password,
          enabled: true,
        };
      await settingsRequest("/api/email/config", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      settingsEmail = await settingsRequest("/api/email/config");
      window.dispatchEvent(new CustomEvent("aland:email-config"));
      settingsNotice = isAgentMail ? "AgentMail saved. Testing the API…" : "Mailbox saved. Testing IMAP and SMTP…";
      settingsBusy = "";
      renderSettingsApp();
      await settingsTestEmail();
      return;
    } catch (error) {
      settingsNotice = `Couldn't save the mailbox: ${error.message || "server unavailable"}`;
    }
    settingsBusy = "";
    renderSettingsApp();
  }

  async function settingsTestEmail() {
    settingsBusy = "email";
    renderSettingsApp();
    try {
      const result = await settingsRequest("/api/email/test", { method: "POST" });
      const isAgentMail = String(result.provider || settingsEmail?.provider || "").toLowerCase() === "agentmail";
      if (isAgentMail) {
        settingsNotice = result.ok
          ? `AgentMail is reachable${result.emailAddress ? ` · ${result.emailAddress}` : ""}`
          : "AgentMail connection failed — check the API key";
      } else {
        settingsNotice = result.ok
          ? "Mailbox reachable · IMAP and SMTP are up"
          : `IMAP ${result.imap ? "ok" : "failed"} · SMTP ${result.smtp ? "ok" : "failed"}`;
      }
      settingsEmail = await settingsRequest("/api/email/config");
    } catch (error) {
      settingsNotice = `Mailbox test failed: ${error.message || "unknown error"}`;
    }
    settingsBusy = "";
    renderSettingsApp();
  }

  async function settingsDisconnectEmail() {
    if (typeof window.confirm === "function"
      && !window.confirm("Disconnect the agent mailbox? Cached aEmail messages will be cleared.")) return;
    settingsBusy = "email";
    settingsNotice = "Disconnecting the mailbox…";
    renderSettingsApp();
    try {
      await settingsRequest("/api/email/config", { method: "DELETE" });
      settingsEmail = await settingsRequest("/api/email/config");
      window.dispatchEvent(new CustomEvent("aland:email-config"));
      settingsNotice = "Mailbox disconnected · aEmail is back at zero state";
    } catch (error) {
      settingsNotice = error.message || "The mailbox could not be disconnected.";
    }
    settingsBusy = "";
    renderSettingsApp();
  }

  // The provider sheet lives above the main app, so hand back to it cleanly
  // instead of stacking two full-screen surfaces.
  function settingsOpenProvider() {
    if (typeof window.showProvider !== "function") {
      settingsNotice = "Model connection settings are only available in the main app.";
      renderSettingsApp();
      return;
    }
    closePhone();
    window.showProvider();
  }

  function setHomeInert(value) {
    for (const selector of HOME_SECTIONS) {
      const section = document.querySelector(selector);
      if (section) section.toggleAttribute("inert", value);
    }
  }

  function mountHome() {
    root.innerHTML = `${homeMarkup()}<div class="phone-os-app" id="phone-app-shell" aria-hidden="true"></div>`;
    bindHomePager();
    refresh();
    if (typeof refreshIcons === "function") refreshIcons();
  }

  function applyOrigin() {
    const card = document.querySelector(".phone-card");
    const rect = root.getBoundingClientRect();
    const parent = root.offsetParent;
    const parentRect = parent ? parent.getBoundingClientRect() : null;
    const width = root.offsetWidth || rect.width;
    const height = root.offsetHeight || rect.height;
    const left = parentRect ? parentRect.left + root.offsetLeft : rect.left;
    const top = parentRect ? parentRect.top + root.offsetTop : rect.top;
    let x = 0;
    let y = 24;
    let scale = 0.86;
    if (card && width > 0) {
      const cardRect = card.getBoundingClientRect();
      x = cardRect.left + cardRect.width / 2 - (left + width / 2);
      y = cardRect.top + cardRect.height / 2 - (top + height / 2);
      scale = Math.min(0.52, Math.max(0.22, cardRect.width / width));
    }
    root.style.setProperty("--phone-origin-x", `${x}px`);
    root.style.setProperty("--phone-origin-y", `${y}px`);
    root.style.setProperty("--phone-origin-scale", String(scale));
  }

  function open() {
    if (phoneOpen) return;
    window.ALandRoom3D?.unmountItemPreview?.();
    previousFocus = document.activeElement;
    stripAgentAppInstalls();
    mountHome();
    phoneOpen = true;
    phoneApp = null;
    closeAppMenu({ restoreFocus: false });
    messagesView = "list";
    messagesThreadId = null;
    messagesRenderSignature = "";
    alogRenderSignature = "";
    akeaRenderSignature = "";
    akeaDetailId = null;
    albumRenderSignature = "";
    albumViewerId = null;
    resetCalendarView();
    window.ALandHost?.syncPhoneApps?.();
    applyOrigin();
    root.removeAttribute("inert");
    root.setAttribute("aria-hidden", "false");
    setHomeInert(true);
    if (!historyPushed) {
      try {
        history.pushState({ ...(history.state || {}), alandPhone: true }, "");
        historyPushed = true;
      } catch {
        historyPushed = false;
      }
    }
    void root.offsetWidth;
    stopAppLaunchAnimation();
    root.classList.remove("is-app");
    root.classList.add("is-open");
    startBoot();
    window.dispatchEvent(new CustomEvent("aland:phone-visibility", { detail: { open: true } }));
    window.setTimeout(() => {
      if (phoneOpen && !root.classList.contains("is-booting")) {
        root.querySelector("[data-phone-exit]")?.focus({ preventScroll: true });
      }
    }, reduceMotion ? 0 : 180);
  }

  function closePhone(fromHistory = false) {
    if (!phoneOpen) return;
    window.ALandRoom3D?.unmountItemPreview?.();
    clearBootTimers();
    root.classList.remove("is-booting");
    phoneOpen = false;
    phoneApp = null;
    closeAppMenu({ restoreFocus: false });
    messagesView = "list";
    messagesThreadId = null;
    messagesRenderSignature = "";
    alogRenderSignature = "";
    akeaRenderSignature = "";
    akeaDetailId = null;
    albumRenderSignature = "";
    albumViewerId = null;
    calendarRenderSignature = "";
    worldLoadToken += 1;
    worldResetView();
    bountyLoadToken += 1;
    bountyResetView();
    andieLoadToken += 1;
    andieResetView();
    abayLoadToken += 1;
    abayResetView();
    aemailLoadToken += 1;
    aemailView = "list";
    aemailDrawerOpen = false;
    aemailSelectedId = null;
    aemailSelectedMessage = null;
    window.clearTimeout(aemailSearchTimer);
    settingsLoadToken += 1;
    settingsBusy = "";
    settingsNotice = "";
    stopSettingsUptimeTicker();
    if (document.activeElement && root.contains(document.activeElement) && typeof document.activeElement.blur === "function") {
      document.activeElement.blur();
    }
    root.classList.remove("is-open", "is-app");
    stopAppLaunchAnimation();
    root.setAttribute("aria-hidden", "true");
    root.setAttribute("inert", "");
    setHomeInert(false);
    const appShell = root.querySelector("#phone-app-shell");
    if (appShell) appShell.setAttribute("aria-hidden", "true");
    if (!fromHistory && historyPushed) {
      historyPushed = false;
      try { history.back(); } catch { /* history is optional */ }
    } else {
      historyPushed = false;
    }
    window.dispatchEvent(new CustomEvent("aland:phone-visibility", { detail: { open: false } }));
    const target = previousFocus;
    previousFocus = null;
    window.setTimeout(() => {
      if (target && typeof target.focus === "function" && document.contains(target)) target.focus({ preventScroll: true });
    }, reduceMotion ? 0 : 120);
  }

  // Where the app shell should appear to grow from. The shell is inset:0
  // inside the phone, so measuring against the root keeps the maths valid even
  // while the shell itself is mid-transform. Returns null when the layout has
  // no measurable icon (queued heartbeat launches, headless tests).
  function appLaunchMetrics(source, id) {
    if (typeof root.getBoundingClientRect !== "function") return null;
    const tile = source && typeof source.closest === "function"
      ? source.closest("[data-phone-app]")
      : null;
    const scope = tile || root.querySelector(`[data-phone-app="${id}"]`);
    if (!scope) return null;
    const icon = typeof scope.querySelector === "function"
      ? scope.querySelector(".phone-app-icon, .phone-dock-icon, .phone-alog-screen, .phone-wallet") || scope
      : scope;
    if (!icon || typeof icon.getBoundingClientRect !== "function") return null;
    const rootRect = root.getBoundingClientRect();
    const iconRect = icon.getBoundingClientRect();
    if (!rootRect.width || !rootRect.height || !iconRect.width || !iconRect.height) return null;
    const scale = Math.min(0.62, Math.max(0.16, iconRect.width / rootRect.width));
    return {
      x: iconRect.left + iconRect.width / 2 - (rootRect.left + rootRect.width / 2),
      y: iconRect.top + iconRect.height / 2 - (rootRect.top + rootRect.height / 2),
      scale,
      // Applied before the scale transform, so divide by it to land on a tile-
      // shaped radius, the way the icon itself is rounded.
      radius: Math.min(140, Math.round((iconRect.width * 0.26) / scale)),
    };
  }

  function applyAppLaunchOrigin(origin, switchingApps) {
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell || !appShell.style) return;
    if (origin) {
      appShell.style.setProperty("--phone-app-origin-x", `${Math.round(origin.x)}px`);
      appShell.style.setProperty("--phone-app-origin-y", `${Math.round(origin.y)}px`);
      appShell.style.setProperty("--phone-app-origin-scale", origin.scale.toFixed(3));
      appShell.style.setProperty("--phone-app-origin-radius", `${origin.radius}px`);
    } else if (switchingApps) {
      // Already full-screen: stay put and let the new content cross-fade.
      appShell.style.setProperty("--phone-app-origin-x", "0px");
      appShell.style.setProperty("--phone-app-origin-y", "0px");
      appShell.style.setProperty("--phone-app-origin-scale", "1");
      appShell.style.setProperty("--phone-app-origin-radius", "0px");
    } else {
      appShell.style.setProperty("--phone-app-origin-x", "0px");
      appShell.style.setProperty("--phone-app-origin-y", "20px");
      appShell.style.setProperty("--phone-app-origin-scale", "0.97");
      appShell.style.setProperty("--phone-app-origin-radius", "20px");
    }
  }

  function startAppLaunchAnimation() {
    window.clearTimeout(appLaunchTimer);
    appLaunchTimer = 0;
    root.classList.remove("is-app-launching");
    if (reduceMotion) return;
    // Flush the class removal so a back-to-back launch replays the animation.
    void root.offsetWidth;
    root.classList.add("is-app-launching");
    appLaunchTimer = window.setTimeout(() => {
      appLaunchTimer = 0;
      root.classList.remove("is-app-launching");
    }, 720);
  }

  function stopAppLaunchAnimation() {
    window.clearTimeout(appLaunchTimer);
    appLaunchTimer = 0;
    root.classList.remove("is-app-launching");
  }

  // ---- aBackups: export & import user data --------------------------------
  // Backups are zip archives of the real user/agent files (not a re-encoded
  // JSON blob): state (achievements, XP, wallpaper, installed apps, chats),
  // memories, notes, goals, coding projects, generated apps, residents, and
  // the rest of the account. API keys are never included.
  let abackupsNotice = "";
  let abackupsBusy = false;
  let abackupsRenderSignature = "";

  function abackupsSignature() {
    return JSON.stringify({
      notice: abackupsNotice,
      busy: abackupsBusy,
      messages: Array.isArray(state.messages) ? state.messages.length : 0,
      memories: Array.isArray(state.memories) ? state.memories.length : 0,
      notes: Array.isArray(state.phoneWorkspace?.notes) ? state.phoneWorkspace.notes.length : 0,
      agentNotes: Array.isArray(state.agentNotes) ? state.agentNotes.length : 0,
      goals: Array.isArray(state.agent?.goals) ? state.agent.goals.length : 0,
    });
  }

  function abackupsLocalState() {
    // Full live state so achievements, talents, room, wallet, chat history,
    // wallpaper, installed apps, and the rest of the agent data ride along.
    try {
      return JSON.parse(JSON.stringify(state));
    } catch {
      return { userId: state.userId, agent: {}, messages: [], memories: [] };
    }
  }

  const ABACKUPS_CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function abackupsCrc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = ABACKUPS_CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function abackupsBuildZip(entries) {
    // Minimal STORE-method zip so offline exports are real archives too.
    const encoder = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      let data = entry.data;
      if (typeof data === "string") data = encoder.encode(data);
      else if (data instanceof Uint8Array) data = data;
      else data = encoder.encode(JSON.stringify(data ?? null, null, 2));
      const crc = abackupsCrc32(data);
      const header = new Uint8Array(30 + nameBytes.length);
      const view = new DataView(header.buffer);
      view.setUint32(0, 0x04034b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 0, true);
      view.setUint16(8, 0, true);
      view.setUint16(10, dosTime, true);
      view.setUint16(12, dosDate, true);
      view.setUint32(14, crc, true);
      view.setUint32(18, data.length, true);
      view.setUint32(22, data.length, true);
      view.setUint16(26, nameBytes.length, true);
      view.setUint16(28, 0, true);
      header.set(nameBytes, 30);
      chunks.push(header, data);
      const cd = new Uint8Array(46 + nameBytes.length);
      const cdView = new DataView(cd.buffer);
      cdView.setUint32(0, 0x02014b50, true);
      cdView.setUint16(4, 20, true);
      cdView.setUint16(6, 20, true);
      cdView.setUint16(8, 0, true);
      cdView.setUint16(10, 0, true);
      cdView.setUint16(12, dosTime, true);
      cdView.setUint16(14, dosDate, true);
      cdView.setUint32(16, crc, true);
      cdView.setUint32(20, data.length, true);
      cdView.setUint32(24, data.length, true);
      cdView.setUint16(28, nameBytes.length, true);
      cdView.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);
      offset += header.length + data.length;
    }
    let centralSize = 0;
    for (const cd of central) centralSize += cd.length;
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(8, central.length, true);
    endView.setUint16(10, central.length, true);
    endView.setUint32(12, centralSize, true);
    endView.setUint32(16, offset, true);
    return new Blob([...chunks, ...central, end], { type: "application/zip" });
  }

  function abackupsReadZip(blob) {
    // Reads STORE/DEFLATE entries from a zip Blob (used to pull state.json
    // out of an archive before/after posting it to the server).
    return blob.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer);
      const view = new DataView(buffer);
      const entries = {};
      let ptr = 0;
      while (ptr + 30 <= bytes.length) {
        const sig = view.getUint32(ptr, true);
        if (sig !== 0x04034b50) break;
        const method = view.getUint16(ptr + 8, true);
        const compressed = view.getUint32(ptr + 18, true);
        const nameLen = view.getUint16(ptr + 26, true);
        const extraLen = view.getUint16(ptr + 28, true);
        const nameStart = ptr + 30;
        const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen));
        const dataStart = nameStart + nameLen + extraLen;
        const raw = bytes.subarray(dataStart, dataStart + compressed);
        entries[name] = { method, raw };
        ptr = dataStart + compressed;
      }
      return entries;
    });
  }

  async function abackupsDecodeZipEntry(entries, name) {
    const entry = entries[name];
    if (!entry) return null;
    if (entry.method === 0) {
      return new TextDecoder().decode(entry.raw);
    }
    if (typeof DecompressionStream === "function" && entry.method === 8) {
      const stream = new Blob([entry.raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      const buf = await new Response(stream).arrayBuffer();
      return new TextDecoder().decode(buf);
    }
    return null;
  }

  function abackupsLocalZipPayload() {
    const localState = abackupsLocalState();
    const agent = localState.agent || {};
    const workspace = localState.phoneWorkspace || {};
    const achievements = localState.achievements && typeof localState.achievements === "object"
      ? localState.achievements : { unlocked: [], stats: {} };
    const manifest = {
      kind: "aland-backup",
      format: "zip",
      version: 4,
      exportedAt: new Date().toISOString(),
      userId: localState.userId || state.userId || "",
      source: "offline",
      counts: {
        messages: Array.isArray(localState.messages) ? localState.messages.length : 0,
        memories: Array.isArray(localState.memories) ? localState.memories.length : 0,
        notes: Array.isArray(workspace.notes) ? workspace.notes.length : 0,
        goals: Array.isArray(agent.goals) ? agent.goals.length : 0,
        agentNotes: Array.isArray(localState.agentNotes) ? localState.agentNotes.length : 0,
        aLog: Array.isArray(localState.aLog) ? localState.aLog.length : 0,
        achievements: Array.isArray(achievements.unlocked) ? achievements.unlocked.length : 0,
        installedApps: Array.isArray(workspace.installedApps) ? workspace.installedApps.length : 0,
      },
      paths: { user: "user/", state: "user/state.json" },
    };
    return {
      manifest,
      zip: abackupsBuildZip([
        { name: "manifest.json", data: JSON.stringify(manifest, null, 2) },
        { name: "user/state.json", data: JSON.stringify(localState, null, 2) },
      ]),
    };
  }

  function abackupsDownloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }

  async function abackupsExportArchive() {
    // Prefer the server archive: it carries every on-disk user/agent file.
    try {
      const response = await fetch("/api/backup", {
        credentials: "same-origin",
        headers: { accept: "application/zip" },
      });
      if (response.ok) {
        const blob = await response.blob();
        if (blob && blob.size > 0) {
          let filename = `aland-backup-${new Date().toISOString().slice(0, 10)}.zip`;
          const disposition = (response.headers && typeof response.headers.get === "function")
            ? response.headers.get("content-disposition") : "";
          const match = disposition && /filename="?([^"]+)"?/i.exec(disposition);
          if (match && match[1]) filename = match[1];
          abackupsDownloadBlob(filename, blob);
          return { filename, source: "server" };
        }
      }
    } catch {
      // Offline export still packs the live phone state as a real zip.
    }
    const offline = abackupsLocalZipPayload();
    const filename = `aland-backup-${new Date().toISOString().slice(0, 10)}.zip`;
    abackupsDownloadBlob(filename, offline.zip);
    return { filename, source: "offline", counts: offline.manifest.counts };
  }

  function abackupsApplySettings(data) {
    if (!data || typeof data !== "object") return false;
    let applied = 0;
    // Prefer the full state snapshot (achievements, talents, room, wallet,
    // chat history, wallpaper, installed apps, billing, and the rest).
    const snapshot = data.state && typeof data.state === "object" && !Array.isArray(data.state)
      ? data.state
      : (data.userId && data.agent ? data : null);
    if (snapshot) {
      const defaults = typeof cloneDefault === "function" ? cloneDefault() : {};
      try {
        // Keep live collections the snapshot does not mention so a partial
        // zip (offline phone export) never drops chat history or aLog.
        const merged = {
          messages: [],
          aLog: [],
          agentNotes: [],
          memories: [],
          traceLog: [],
          inbox: [],
          visitMessages: [],
          ...defaults,
          ...state,
          ...snapshot,
          userId: state.userId || snapshot.userId,
          savedAt: Date.now(),
        };
        if (defaults.agent || snapshot.agent) {
          merged.agent = { ...(defaults.agent || {}), ...(snapshot.agent || {}) };
        }
        if (defaults.phoneWorkspace || snapshot.phoneWorkspace) {
          merged.phoneWorkspace = {
            ...(defaults.phoneWorkspace || {}),
            ...(snapshot.phoneWorkspace || {}),
          };
        }
        if (defaults.preferences || snapshot.preferences) {
          merged.preferences = {
            ...(defaults.preferences || {}),
            ...(snapshot.preferences || {}),
          };
        }
        if (defaults.heartbeat || snapshot.heartbeat) {
          merged.heartbeat = { ...(defaults.heartbeat || {}), ...(snapshot.heartbeat || {}) };
        }
        // Mutate the live state object in place so holders of the reference
        // (UI, caches, tests) see the restore without rebinding.
        if (typeof writeCachedState === "function") {
          writeCachedState(merged.userId, merged);
          if (typeof loadState === "function") {
            const reloaded = loadState(merged.userId);
            if (reloaded && typeof reloaded === "object") {
              for (const key of Object.keys(state)) {
                if (!(key in reloaded)) delete state[key];
              }
              Object.assign(state, reloaded);
            }
          } else {
            for (const key of Object.keys(state)) {
              if (!(key in merged)) delete state[key];
            }
            Object.assign(state, merged);
          }
        } else {
          for (const key of Object.keys(state)) {
            if (!(key in merged)) delete state[key];
          }
          Object.assign(state, merged);
        }
        applied += 1;
      } catch {
        /* fall through to field-by-field apply */
      }
    }
    const agent = data.agent;
    if (agent && typeof agent === "object") {
      if (typeof agent.name === "string" && agent.name.trim()) {
        state.agent.name = agent.name.trim().slice(0, 40);
        applied += 1;
      }
      if (Array.isArray(agent.traits)) {
        const valid = window.ALandTraits?.normalize
          ? window.ALandTraits.normalize(agent.traits)
          : agent.traits.filter((t) => typeof t === "string").slice(0, 4);
        if (valid.length) { state.agent.traits = valid; applied += 1; }
      }
      if (typeof agent.systemPrompt === "string") {
        state.agent.systemPrompt = agent.systemPrompt.slice(0, 4000);
        state.agent.systemPromptSentAt = null;
        state.agent.systemPromptSignature = "";
        applied += 1;
      }
      if (Array.isArray(agent.talents)) {
        state.agent.talents = agent.talents.filter((t) => typeof t === "string" || (t && typeof t === "object"));
        applied += 1;
      }
    }
    // Notes, goals, and memories are part of a full backup, not just cosmetics.
    if (Array.isArray(data.notes)) {
      const notes = data.notes
        .filter((note) => note && typeof note === "object")
        .map((note) => ({
          title: String(note.title || "").slice(0, 90),
          body: String(note.body || "").slice(0, 1000),
          at: typeof note.at === "string" && !Number.isNaN(Date.parse(note.at)) ? note.at : new Date().toISOString(),
        }))
        .filter((note) => note.title || note.body);
      if (notes.length) {
        if (!state.phoneWorkspace) state.phoneWorkspace = {};
        state.phoneWorkspace.notes = notes;
        applied += 1;
      }
    }
    if (Array.isArray(data.goals)) {
      const lifecycle = window.ALandLifecycle;
      const goals = lifecycle?.normalizeGoalList
        ? lifecycle.normalizeGoalList(data.goals)
        : data.goals.filter((goal) => goal && typeof goal === "object");
      if (goals.length) {
        state.agent.goals = goals;
        const active = goals.filter((goal) => goal.status === "active");
        state.agent.currentGoal = active.length ? active[active.length - 1] : null;
        applied += 1;
      }
    }
    if (Array.isArray(data.memories)) {
      const memories = data.memories
        .filter((entry) => entry && typeof entry === "object" && (entry.content || entry.text))
        .map((entry, index) => ({
          id: String(entry.id || `memory-${index}`),
          topic: String(entry.topic || "memory").slice(0, 200),
          content: String(entry.content || entry.text).slice(0, 8000),
          importance: Number(entry.importance) || 0,
          tags: Array.isArray(entry.tags) ? entry.tags.slice(0, 12) : [],
          createdAt: typeof entry.createdAt === "string" && !Number.isNaN(Date.parse(entry.createdAt))
            ? entry.createdAt
            : new Date().toISOString(),
        }));
      if (memories.length) {
        state.memories = memories;
        applied += 1;
      }
    }
    if (Array.isArray(data.agentNotes)) {
      const agentNotes = data.agentNotes
        .filter((note) => note && typeof note === "object" && (note.text || note.kind))
        .map((note) => ({
          id: String(note.id || `note-${Date.now()}`),
          kind: String(note.kind || "note").slice(0, 24),
          text: String(note.text || "").slice(0, 2000),
          at: typeof note.at === "string" && !Number.isNaN(Date.parse(note.at)) ? note.at : new Date().toISOString(),
          autonomous: Boolean(note.autonomous),
        }));
      if (agentNotes.length) {
        state.agentNotes = agentNotes;
        applied += 1;
      }
    }
    const settings = data.settings;
    if (settings && typeof settings === "object") {
      if (settings.theme === "dark" || settings.theme === "light") {
        state.preferences.theme = settings.theme; applied += 1;
      }
      if (typeof settings.widgetVisible === "boolean") {
        state.preferences.widgetVisible = settings.widgetVisible; applied += 1;
      }
      if (typeof settings.ambientSound === "boolean") {
        state.preferences.ambientSound = settings.ambientSound; applied += 1;
      }
    }
    const wallpaper = data.wallpaper;
    if (wallpaper && typeof wallpaper === "object" && state.phoneWorkspace) {
      const preset = wallpaper.preset;
      if (["sand", "dusk", "meadow", "midnight"].includes(preset)) {
        state.phoneWorkspace.wallpaper = { kind: "preset", preset, at: wallpaper.at || null };
        applied += 1;
      }
    }
    if (applied > 0) {
      try { saveState(); } catch { /* optional */ }
      try { render(); } catch { /* optional */ }
    }
    return applied > 0;
  }

  async function abackupsRestoreServerZip(blob) {
    try {
      const response = await fetch("/api/backup", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/zip" },
        body: blob,
      });
      let payload = {};
      try { payload = await response.json(); } catch { /* empty body */ }
      if (!response.ok) {
        return { ok: false, error: payload.error || "Server restore failed." };
      }
      return { ok: true, restored: payload.restored || null };
    } catch {
      return { ok: false, error: "Could not reach the server to restore this backup." };
    }
  }

  async function abackupsRestoreServerPieces(data) {
    // Legacy JSON backups still restore through the server so previous data
    // is wiped and the account is rebuilt from the archive contents.
    if (!data || typeof data !== "object") return { ok: false, restored: null };
    try {
      const response = await fetch("/api/backup", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(data),
      });
      let payload = {};
      try { payload = await response.json(); } catch { /* empty body */ }
      if (!response.ok) {
        return { ok: false, error: payload.error || "Server restore failed." };
      }
      return { ok: true, restored: payload.restored || null };
    } catch {
      return { ok: false, error: "Could not reach the server to restore this backup." };
    }
  }

  async function abackupsPullRestoredState() {
    // Pull the freshly restored state so the phone UI matches the account.
    try {
      const stateRes = await fetch("/api/state", { credentials: "same-origin" });
      if (stateRes.ok) {
        const body = await stateRes.json();
        const remote = body && body.state;
        if (remote && typeof remote === "object") {
          const userId = remote.userId || state.userId;
          if (typeof writeCachedState === "function") {
            writeCachedState(userId, remote);
            if (typeof loadState === "function") state = loadState(userId);
          } else {
            state = remote;
          }
          try { saveState(); } catch { /* optional */ }
        }
      }
    } catch { /* local apply already ran */ }
  }

  function abackupsSummarizeRestore(restored) {
    if (!restored || typeof restored !== "object") return "";
    const parts = [];
    if (restored.memories) parts.push(`${restored.memories} memories`);
    if (restored.notes) parts.push(`${restored.notes} notes`);
    if (restored.agentNotes) parts.push(`${restored.agentNotes} agent notes`);
    if (restored.goals) parts.push(`${restored.goals} goals`);
    if (restored.achievements) parts.push(`${restored.achievements} achievements`);
    if (restored.installedApps) parts.push(`${restored.installedApps} installed apps`);
    if (restored.memoryFiles) parts.push(`${restored.memoryFiles} memory files`);
    if (restored.code) parts.push(`${restored.code} code files`);
    if (restored.webapps) parts.push(`${restored.webapps} apps`);
    if (restored.residents) parts.push(`${restored.residents} residents`);
    if (restored.talents) parts.push(`${restored.talents} talents`);
    if (restored.workspaceFiles) parts.push(`${restored.workspaceFiles} workspace files`);
    if (restored.chatMessages) parts.push(`${restored.chatMessages} chat messages`);
    if (restored.userFiles) parts.push(`${restored.userFiles} files`);
    if (restored.database) parts.push(`${restored.database} database rows`);
    return parts.length ? ` Restored ${parts.join(", ")}.` : "";
  }

  async function abackupsImportZip(blob) {
    const entries = await abackupsReadZip(blob);
    let localState = null;
    const stateText = await abackupsDecodeZipEntry(entries, "user/state.json");
    if (stateText) {
      try {
        localState = JSON.parse(stateText);
      } catch {
        localState = null;
      }
    }
    if (localState && typeof localState === "object") {
      abackupsApplySettings(localState);
    }
    const serverRestore = await abackupsRestoreServerZip(blob);
    if (!serverRestore.ok) {
      return {
        ok: false,
        error: (localState ? "Local data imported. " : "") + (serverRestore.error || "Server-side restore failed."),
      };
    }
    await abackupsPullRestoredState();
    return { ok: true, restored: serverRestore.restored };
  }

  async function abackupsImportFile(file) {
    if (!file) return;
    abackupsBusy = true;
    abackupsNotice = "";
    renderAbackupsApp();
    const isZip = /\.zip$/i.test(file.name || "")
      || file.type === "application/zip"
      || file.type === "application/x-zip"
      || file.type === "application/octet-stream";
    try {
      if (isZip) {
        const buffer = file.arrayBuffer
          ? await file.arrayBuffer()
          : await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error("read failed"));
            reader.readAsArrayBuffer(file);
          });
        const result = await abackupsImportZip(new Blob([buffer], { type: "application/zip" }));
        if (!result.ok) {
          abackupsNotice = result.error || "Could not import that backup.";
        } else {
          abackupsNotice = "Backup imported. Previous data was replaced."
            + abackupsSummarizeRestore(result.restored);
          try { render(); } catch { /* optional */ }
          try { window.ALandPhone?.refresh?.(); } catch { /* optional */ }
        }
      } else {
        const text = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(new Error("read failed"));
          reader.readAsText(file);
        });
        const data = JSON.parse(text);
        if (!data || typeof data !== "object" || !data.version) {
          abackupsNotice = "That file doesn't look like an aBackups export.";
        } else {
          // Apply locally first so the phone is usable even if the server is
          // offline; the server call then wipes and restores the full account.
          const applied = abackupsApplySettings(data);
          const serverRestore = await abackupsRestoreServerPieces(data);
          if (!serverRestore.ok) {
            abackupsNotice = (applied ? "Local data imported. " : "")
              + (serverRestore.error || "Server-side restore failed.");
          } else {
            abackupsNotice = "Backup imported. Previous data was replaced."
              + abackupsSummarizeRestore(serverRestore.restored);
            await abackupsPullRestoredState();
            try { render(); } catch { /* optional */ }
            try { window.ALandPhone?.refresh?.(); } catch { /* optional */ }
          }
        }
      }
    } catch {
      abackupsNotice = "Could not read that file — it may be corrupted.";
    }
    abackupsBusy = false;
    renderAbackupsApp();
  }

  function abackupsAppMarkup() {
    const msgCount = Array.isArray(state.messages) ? state.messages.length : 0;
    const memCount = Array.isArray(state.memories) ? state.memories.length : 0;
    const noteCount = Array.isArray(state.phoneWorkspace?.notes) ? state.phoneWorkspace.notes.length : 0;
    const agentNoteCount = Array.isArray(state.agentNotes) ? state.agentNotes.length : 0;
    const goalCount = Array.isArray(state.agent?.goals) ? state.agent.goals.length : 0;
    const logCount = Array.isArray(state.aLog) ? state.aLog.length : 0;
    return `${appNavMarkup("aBackups")}
      <div class="phone-app-viewport" data-app="abackups" style="--phone-app-accent:#5b7c99">
        <div class="abackups-inner">
          <div class="abackups-hero">
            ${appIconMarkup("abackups", "abackups-hero-icon")}
            <div class="abackups-hero-text">
              <span class="phone-app-eyebrow">Data portability</span>
              <h2 class="phone-app-title">aBackups</h2>
              <p class="phone-app-copy">Download your data or restore a previous export.</p>
            </div>
          </div>
          <section class="abackups-section">
            <h3 class="abackups-section-title">Export</h3>
            <p class="abackups-section-copy">Download a complete zip of your account files: chat history, achievements, XP, talents, notes, goals, memories, wallpaper, installed apps, room and wallet, coding projects, generated apps, residents, agent chats, emails, and settings. API keys are never included.</p>
            <div class="abackups-stats">
              <span class="abackups-stat"><strong>${msgCount}</strong> messages</span>
              <span class="abackups-stat"><strong>${memCount}</strong> memories</span>
              <span class="abackups-stat"><strong>${noteCount}</strong> notes</span>
              <span class="abackups-stat"><strong>${agentNoteCount}</strong> agent notes</span>
              <span class="abackups-stat"><strong>${goalCount}</strong> goals</span>
              <span class="abackups-stat"><strong>${logCount}</strong> log entries</span>
            </div>
            <button class="abackups-btn abackups-btn-primary" type="button" data-abackups-export>
              ${lucide("download")} <span>${abackupsBusy ? "Preparing…" : "Download backup zip"}</span>
            </button>
          </section>
          <section class="abackups-section">
            <h3 class="abackups-section-title">Import backup</h3>
            <p class="abackups-section-copy">Restore a previous zip export (or an older JSON export). Importing replaces all current user and agent data with the backup (sign-in stays; API keys must be re-entered).</p>
            <label class="abackups-btn abackups-btn-secondary" data-abackups-import-label>
              ${lucide("upload")} <span>${abackupsBusy ? "Reading file…" : "Choose backup file"}</span>
              <input type="file" accept=".zip,.json,application/zip,application/json" data-abackups-import hidden ${abackupsBusy ? "disabled" : ""} />
            </label>
            ${abackupsNotice ? `<div class="abackups-notice" role="status">${escape(abackupsNotice)}</div>` : ""}
          </section>
          <p class="abackups-foot">Backups copy your real user and agent files into a zip. Apps, code, residents, chats, and memory files are included from your ALand server when you are signed in.</p>
        </div>
      </div>`;
  }

  function renderAbackupsApp() {
    if (phoneApp !== "abackups") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-app-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    appShell.innerHTML = abackupsAppMarkup();
    abackupsRenderSignature = abackupsSignature();
    const nextViewport = appShell.querySelector(".phone-app-viewport");
    if (nextViewport) nextViewport.scrollTop = scroll;
    if (typeof refreshIcons === "function") refreshIcons();
  }

  function openApp(id, options = {}) {
    if (!phoneOpen || !APPS[id]) return;
    if (INSTALLABLE_ORDER.includes(id) && !isInstalled(id)) return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    if (root.classList.contains("is-booting")) finishBoot();
    window.ALandRoom3D?.unmountItemPreview?.();
    const source = options && options.source ? options.source : null;
    const switchingApps = root.classList.contains("is-app");
    // Resolve the launch origin before the new markup paints over the tile.
    const origin = switchingApps ? null : appLaunchMetrics(source, id);
    applyAppLaunchOrigin(origin, switchingApps);
    phoneApp = id;
    closeAppMenu({ restoreFocus: false });
    messagesView = "list";
    messagesThreadId = null;
    messagesRenderSignature = "";
    alogRenderSignature = "";
    akeaRenderSignature = "";
    akeaDetailId = null;
    albumRenderSignature = "";
    albumViewerId = null;
    calendarRenderSignature = "";
    if (id === "messages") {
      appShell.innerHTML = messagesShellMarkup("list");
      messagesRenderSignature = messagesSignature();
    } else if (id === "alog" || id === "live") {
      // aLog and aMonitor are the same live feed.
      appShell.innerHTML = id === "live" ? aMonitorAppMarkup() : alogAppMarkup();
      alogRenderSignature = alogSignature();
    } else if (id === "wallet") {
      walletResetView();
      appShell.innerHTML = walletAppMarkup();
      loadWallet();
    } else if (id === "akea") {
      akeaCategory = "all";
      akeaQuery = "";
      akeaDetailId = null;
      if (!akeaCatalogReady()) ensureAkeaLoaded();
      appShell.innerHTML = akeaAppMarkup();
      akeaRenderSignature = akeaSignature();
    } else if (id === "album") {
      appShell.innerHTML = albumAppMarkup();
      albumRenderSignature = albumSignature();
    } else if (id === "astore") {
      astoreTab = "today";
      astoreQuery = "";
      astoreAppsCategory = "all";
      astoreSearchCategory = "all";
      astoreDetailId = null;
      astoreRenderSignature = "";
      if (!akeaCatalogReady()) ensureAkeaLoaded();
      appShell.innerHTML = astoreAppMarkup();
      astoreRenderSignature = astoreSignature();
      loadAstoreProducts();
      loadTalents();
    } else if (id === "achess") {
      achessResetView();
      achessLoadState = "loading";
      appShell.innerHTML = achessAppMarkup();
      achessRenderSignature = achessSignature();
      loadAchessGame();
    } else if (id === TERRARIUM_ID || id === "terrarium-tycoon") {
      terrariumResetView();
      terrariumLoadState = "loading";
      appShell.innerHTML = terrariumAppMarkup();
      terrariumRenderSignature = terrariumSignature();
      loadTerrariumState();
      terrariumPollTimer = window.setInterval(() => {
        if (phoneApp !== TERRARIUM_ID) return;
        loadTerrariumState({ quiet: true });
      }, 8000);
    } else if (id === MECH_ID || id === "mech-tactics") {
      mechResetView();
      mechLoadState = "loading";
      mechView = "menu";
      appShell.innerHTML = mechAppMarkup();
      mechRenderSignature = mechSignature();
      loadMechState();
      mechPollTimer = window.setInterval(() => {
        if (phoneApp !== MECH_ID) return;
        loadMechState({ quiet: true });
      }, 8000);
    } else if (id === "reddit") {
      redditResetView();
      appShell.innerHTML = redditAppMarkup();
      redditRenderSignature = redditSignature();
      loadRedditConfig();
      loadRedditFeed();
    } else if (id === "adate") {
      resetCalendarView();
      appShell.innerHTML = calendarAppMarkup();
      calendarRenderSignature = calendarSignature();
    } else if (id === "andiework") {
      andieResetView();
      andieLoadState = "loading";
      appShell.innerHTML = andieAppMarkup();
      andieRenderSignature = andieSignature();
      andieRefresh();
    } else if (id === "abay") {
      abayResetView();
      abayLoadState = "loading";
      appShell.innerHTML = abayAppMarkup();
      abayRenderSignature = abaySignature();
      abayRefresh();
    } else if (id === "abounty") {
      bountyResetView();
      bountyLoadState = "loading";
      appShell.innerHTML = bountyAppMarkup();
      bountyRenderSignature = bountySignature();
      loadBounties();
    } else if (id === "aland") {
      worldResetView();
      worldLoadState = "loading";
      appShell.innerHTML = worldAppMarkup();
      worldRenderSignature = worldSignature();
      loadWorldAgents();
    } else if (id === "aemail") {
      aemailFolder = "inbox";
      aemailQuery = "";
      aemailFetchedQuery = "";
      aemailMessages = [];
      aemailView = "list";
      aemailSelectedId = null;
      aemailSelectedMessage = null;
      aemailSelectedState = "idle";
      aemailDrawerOpen = false;
      aemailLoadState = "loading";
      aemailError = "";
      aemailConfig = null;
      appShell.innerHTML = aemailAppMarkup();
      bootstrapAEmail();
    } else if (id === "settings") {
      settingsNotice = "";
      settingsBusy = "";
      appShell.innerHTML = settingsAppMarkup();
      settingsRenderSignature = settingsSignature();
      loadSettingsConfigs();
      startSettingsUptimeTicker();
    } else if (id === "abackups") {
      abackupsNotice = "";
      abackupsBusy = false;
      appShell.innerHTML = abackupsAppMarkup();
      abackupsRenderSignature = abackupsSignature();
    } else {
      appShell.innerHTML = appViewMarkup(id);
    }
    appShell.setAttribute("aria-hidden", "false");
    root.querySelector(".phone-os-top")?.setAttribute("inert", "");
    root.querySelector(".phone-os-home")?.setAttribute("inert", "");
    root.classList.add("is-app");
    startAppLaunchAnimation();
    const viewport = appShell.querySelector(".phone-app-viewport");
    if (viewport) viewport.scrollTop = 0;
    if (typeof refreshIcons === "function") refreshIcons();
    window.setTimeout(() => {
      if (!phoneOpen || phoneApp !== id) return;
      const focusTarget = id === "messages"
        ? appShell.querySelector("[data-messages-thread]") || appShell.querySelector("[data-phone-back]")
        : appShell.querySelector("[data-phone-back]");
      focusTarget?.focus({ preventScroll: true });
    }, reduceMotion ? 0 : 160);
  }

  // Self-directed phone use: heartbeats can ask for an app to be opened. When
  // the phone is closed the launch is queued until the next time it opens, so
  // a background heartbeat never yanks the full-screen phone into view.
  function launch(id) {
    if (!APPS[id]) return { ok: false, error: `no phone app named ${id}` };
    if (INSTALLABLE_ORDER.includes(id) && !isInstalled(id)) {
      return { ok: false, error: `${APPS[id].label} is not installed on the phone` };
    }
    if (!phoneOpen) {
      pendingLaunchApp = id;
      return { ok: true, app: id, label: APPS[id].label, queued: true };
    }
    if (phoneApp === id) return { ok: true, app: id, label: APPS[id].label, alreadyOpen: true };
    openApp(id);
    return { ok: true, app: id, label: APPS[id].label };
  }

  function availableApps() {
    // Home grid + dock + the two widget shortcuts (aLog and Wallet).
    const ids = [...new Set([...gridOrder(), ...DOCK_ORDER, "alog", "wallet"])];
    return ids.filter((id) => APPS[id]).map((id) => ({ id, label: APPS[id].label }));
  }

  function closeApp() {
    if (!phoneApp) return;
    const id = phoneApp;
    window.ALandRoom3D?.unmountItemPreview?.();
    phoneApp = null;
    messagesView = "list";
    messagesThreadId = null;
    messagesRenderSignature = "";
    alogRenderSignature = "";
    akeaRenderSignature = "";
    akeaDetailId = null;
    albumRenderSignature = "";
    albumViewerId = null;
    calendarRenderSignature = "";
    walletLoadToken += 1;
    walletSheet = null;
    worldLoadToken += 1;
    worldResetView();
    bountyLoadToken += 1;
    bountyResetView();
    if (id === "achess") {
      achessStopTimers();
      achessThinking = false;
    }
    if (id === TERRARIUM_ID || id === "terrarium-tycoon") {
      terrariumStopTimers();
    }
    if (id === MECH_ID || id === "mech-tactics") {
      mechStopTimers();
    }
    if (id === "settings") {
      // Cancel any in-flight key fetch so it cannot paint over the home screen.
      settingsLoadToken += 1;
      settingsBusy = "";
      settingsNotice = "";
      stopSettingsUptimeTicker();
    }
    aemailLoadToken += 1;
    aemailView = "list";
    aemailDrawerOpen = false;
    aemailSelectedId = null;
    aemailSelectedMessage = null;
    window.clearTimeout(aemailSearchTimer);
    stopAppLaunchAnimation();
    // Removing is-app shrinks the shell back to the tile it launched from; the
    // origin variables stay on the element so the next launch starts clean.
    root.classList.remove("is-app");
    const appShell = root.querySelector("#phone-app-shell");
    if (appShell) {
      if (document.activeElement && appShell.contains(document.activeElement) && typeof document.activeElement.blur === "function") {
        document.activeElement.blur();
      }
      appShell.setAttribute("aria-hidden", "true");
    }
    root.querySelector(".phone-os-top")?.removeAttribute("inert");
    root.querySelector(".phone-os-home")?.removeAttribute("inert");
    window.setTimeout(() => {
      if (!phoneOpen || phoneApp) return;
      const tile = root.querySelector(`[data-phone-app="${id}"]`);
      if (tile) tile.focus({ preventScroll: true });
    }, reduceMotion ? 0 : 160);
  }


  // Uninstall menu is owned by the home hold gestures (2s + release).
  // Keep pointer bookkeeping so a stray timer cannot open the menu early.
  root.addEventListener("pointerdown", (event) => {
    if (!phoneOpen || phoneApp) return;
    const tile = event.target.closest(".phone-app[data-phone-app]");
    if (!tile) return;
    window.clearTimeout(appLongPressTimer);
    appLongPressTimer = 0;
    appPressStart = null;
  });

  root.addEventListener("pointermove", () => {
    if (!appLongPressTimer && appPressStart) appPressStart = null;
  });

  function cancelAppLongPress() {
    window.clearTimeout(appLongPressTimer);
    appLongPressTimer = 0;
    if (appPressStart?.tile) appPressStart.tile.classList.remove("is-pressing");
    appPressStart = null;
  }

  root.addEventListener("pointerup", cancelAppLongPress);
  root.addEventListener("pointercancel", cancelAppLongPress);

  root.addEventListener("contextmenu", (event) => {
    const tile = event.target.closest(".phone-app[data-phone-app]");
    if (!tile) return;
    const id = tile.dataset.phoneApp;
    if (!canUninstallApp(id)) return;
    event.preventDefault();
    cancelAppLongPress();
    if (appMenuState?.id === id) return;
    closeAppMenu({ restoreFocus: false });
    showAppMenu(id, tile);
  });

  root.addEventListener("click", (event) => {
    if (phoneApp === "album") {
      const albumOpenTarget = event.target.closest("[data-album-open]");
      if (albumOpenTarget) {
        albumOpen(albumOpenTarget.dataset.albumOpen, albumOpenTarget);
        return;
      }
      const albumViewerClose = event.target.closest("[data-album-viewer-close]");
      if (albumViewerClose) {
        albumCloseViewer();
        return;
      }
      const albumViewerStep = event.target.closest("[data-album-viewer-step]");
      if (albumViewerStep) {
        albumStepViewer(Number(albumViewerStep.dataset.albumViewerStep) || 0);
        return;
      }
      const albumViewerToggle = event.target.closest("[data-album-viewer-toggle]");
      if (albumViewerToggle) {
        albumToggleChrome();
        return;
      }
    }
    if (phoneApp === "abackups") {
      const exportTarget = event.target.closest("[data-abackups-export]");
      if (exportTarget) {
        abackupsBusy = true;
        renderAbackupsApp();
        abackupsExportArchive()
          .then((result) => {
            abackupsNotice = result.source === "server"
              ? `Downloaded ${result.filename}`
              : `Downloaded ${result.filename} (offline snapshot)`;
          })
          .catch(() => {
            abackupsNotice = "Could not build the backup file.";
          })
          .finally(() => {
            abackupsBusy = false;
            renderAbackupsApp();
          });
        return;
      }
    }
    if (phoneApp === "settings") {
      const settingsTabTarget = event.target.closest("[data-settings-tab]");
      if (settingsTabTarget) { settingsSwitchTab(settingsTabTarget.dataset.settingsTab); return; }
      const settingsWallpaperTarget = event.target.closest("[data-settings-wallpaper]");
      if (settingsWallpaperTarget) { settingsApplyWallpaperPreset(settingsWallpaperTarget.dataset.settingsWallpaper); return; }
      const settingsPhotoTarget = event.target.closest("[data-settings-wallpaper-photo]");
      if (settingsPhotoTarget) { settingsApplyWallpaperPhoto(settingsPhotoTarget.dataset.settingsWallpaperPhoto); return; }
      const settingsTraitTarget = event.target.closest("[data-settings-trait]");
      if (settingsTraitTarget) { settingsToggleTrait(settingsTraitTarget.dataset.settingsTrait); return; }
      const settingsProviderTarget = event.target.closest("[data-settings-provider]");
      if (settingsProviderTarget) { settingsOpenProvider(); return; }
      const settingsRedditDisconnect = event.target.closest("[data-settings-reddit-disconnect]");
      if (settingsRedditDisconnect) { settingsDisconnectReddit(); return; }
      const settingsGitHubDisconnect = event.target.closest("[data-settings-github-disconnect]");
      if (settingsGitHubDisconnect) { settingsDisconnectGitHub(); return; }
      const settingsEmailTest = event.target.closest("[data-settings-email-test]");
      if (settingsEmailTest) { settingsTestEmail(); return; }
      const settingsEmailDisconnect = event.target.closest("[data-settings-email-disconnect]");
      if (settingsEmailDisconnect) { settingsDisconnectEmail(); return; }
      const inactivitySleep = event.target.closest("[data-settings-inactivity-sleep]");
      if (inactivitySleep) {
        const applied = applyInactivityTimerChange("sleep", inactivitySleep.value);
        saveState();
        if (applied && typeof showToast === "function") {
          showToast(`Sleep timer set to ${applied.sleepMin} min`);
        }
        return;
      }
      const inactivityDeep = event.target.closest("[data-settings-inactivity-deep]");
      if (inactivityDeep) {
        const applied = applyInactivityTimerChange("deep", inactivityDeep.value);
        saveState();
        if (applied && typeof showToast === "function") {
          showToast(`Deep sleep timer set to ${applied.deepMin} min`);
        }
        return;
      }
      const inactivityWake = event.target.closest("[data-settings-inactivity-wake]");
      if (inactivityWake) {
        state.agent.autoWakeHour = Math.min(23, Math.max(0, Number(inactivityWake.value) || 8));
        saveState();
        if (typeof showToast === "function") showToast(`Auto-wake set to ${String(state.agent.autoWakeHour).padStart(2, "0")}:00`);
        return;
      }
    }
    const menuClose = event.target.closest("[data-phone-app-menu-close]");
    if (menuClose) {
      const isAction = menuClose.classList.contains("phone-app-menu-action");
      if (!isAction && Date.now() - appMenuOpenedAt < 400) return;
      closeAppMenu();
      return;
    }
    const uninstallTarget = event.target.closest("[data-phone-app-uninstall]");
    if (uninstallTarget) {
      uninstallApp(uninstallTarget.dataset.phoneAppUninstall);
      return;
    }
    const aemailDrawerOpenTarget = event.target.closest("[data-aemail-drawer-open]");
    if (aemailDrawerOpenTarget) {
      aemailDrawerOpen = true;
      renderAEmailApp();
      return;
    }
    const aemailDrawerCloseTarget = event.target.closest("[data-aemail-drawer-close]");
    if (aemailDrawerCloseTarget) {
      aemailDrawerOpen = false;
      renderAEmailApp();
      return;
    }
    const aemailFolderTarget = event.target.closest("[data-aemail-folder]");
    if (aemailFolderTarget) {
      selectAEmailFolder(aemailFolderTarget.dataset.aemailFolder || "inbox");
      return;
    }
    const aemailRefreshTarget = event.target.closest("[data-aemail-refresh]");
    if (aemailRefreshTarget) {
      refreshAEmail();
      return;
    }
    const aemailRetryTarget = event.target.closest("[data-aemail-retry]");
    if (aemailRetryTarget) {
      refreshAEmail();
      return;
    }
    const aemailReaderBack = event.target.closest("[data-aemail-reader-back]");
    if (aemailReaderBack) {
      closeAEmailReader();
      return;
    }
    const aemailMarkRead = event.target.closest("[data-aemail-mark-read]");
    if (aemailMarkRead) {
      setAEmailReadState(aemailMarkRead.dataset.aemailMarkRead, true);
      return;
    }
    const aemailMarkUnread = event.target.closest("[data-aemail-mark-unread]");
    if (aemailMarkUnread) {
      setAEmailReadState(aemailMarkUnread.dataset.aemailMarkUnread, false);
      return;
    }
    const aemailMessageTarget = event.target.closest("[data-aemail-message]");
    if (aemailMessageTarget) {
      openAEmailMessage(aemailMessageTarget.dataset.aemailMessage);
      return;
    }
    const exit = event.target.closest("[data-phone-exit]");
    if (exit) { closePhone(); return; }
    const back = event.target.closest("[data-phone-back]");
    if (back) { closeApp(); return; }
    const calPrev = event.target.closest("[data-calendar-prev]");
    if (calPrev) { moveCalendarMonth(-1); return; }
    const calNext = event.target.closest("[data-calendar-next]");
    if (calNext) { moveCalendarMonth(1); return; }
    const calToday = event.target.closest("[data-calendar-today]");
    if (calToday) {
      resetCalendarView();
      renderCalendarApp({ focusDay: calendarSelectedDate });
      return;
    }
    const calDay = event.target.closest("[data-calendar-day]");
    if (calDay) {
      const date = calDay.dataset.calendarDay;
      const value = new Date(`${date}T12:00:00`);
      if (!Number.isNaN(value.getTime())) {
        calendarCursor = { year: value.getFullYear(), month: value.getMonth() };
        calendarSelectedDate = date;
        renderCalendarApp({ focusDay: date });
      }
      return;
    }
    const info = event.target.closest("[data-messages-info]");
    if (info) {
      if (typeof showToast === "function") showToast("Recent conversations — contacts, residents, and other ALanders on the shared network — appear here.");
      return;
    }
    const messagesBack = event.target.closest("[data-messages-back]");
    if (messagesBack) {
      messagesThreadId = null;
      renderMessagesApp("list", { focusRow: true });
      return;
    }
    const messagesThread = event.target.closest("[data-messages-thread]");
    if (messagesThread) {
      messagesThreadId = messagesThread.dataset.messagesThread || null;
      renderMessagesApp("thread", { forceBottom: true, focusBack: true });
      return;
    }
    const astoreTabTarget = event.target.closest("[data-astore-tab]");
    if (astoreTabTarget) {
      astoreSelectTab(astoreTabTarget.dataset.astoreTab);
      return;
    }
    const astoreCategory = event.target.closest("[data-astore-category]");
    if (astoreCategory) {
      astoreAppsCategory = astoreCategory.dataset.astoreCategory || "all";
      renderAstoreApp({ toTop: true });
      return;
    }
    const astoreSearchCategory = event.target.closest("[data-astore-search-category]");
    if (astoreSearchCategory) {
      astoreSearchCategory = astoreSearchCategory.dataset.astoreSearchCategory || "all";
      renderAstoreApp({ toTop: true, focusSearch: true });
      return;
    }
    const astoreClearSearch = event.target.closest("[data-astore-clear-search]");
    if (astoreClearSearch) {
      astoreQuery = "";
      renderAstoreApp({ focusSearch: true });
      return;
    }
    const astoreInstall = event.target.closest("[data-astore-install]");
    if (astoreInstall) {
      startInstallApp(astoreInstall.dataset.astoreInstall);
      return;
    }
    const astoreCancel = event.target.closest("[data-astore-cancel]");
    if (astoreCancel) {
      cancelInstallApp(astoreCancel.dataset.astoreCancel);
      return;
    }
    const astoreDetailClose = event.target.closest("[data-astore-detail-close]");
    if (astoreDetailClose) {
      astoreCloseDetail();
      return;
    }
    if (event.target.matches("[data-astore-detail]")) {
      astoreCloseDetail();
      return;
    }
    const talentUnlock = event.target.closest("[data-talent-unlock]");
    if (talentUnlock) {
      learnTalent(talentUnlock.dataset.talentUnlock);
      return;
    }
    const talentRow = event.target.closest("[data-talent-item]");
    if (talentRow) {
      talentOpenItem(talentRow.dataset.talentItem);
      return;
    }
    const astorePhoneOpen = event.target.closest("[data-astore-item] [data-phone-app]");
    if (astorePhoneOpen) {
      openApp(astorePhoneOpen.dataset.phoneApp);
      return;
    }
    const astoreProductLink = event.target.closest("a.astore-pill[href]");
    if (astoreProductLink) return;
    const astoreItem = event.target.closest("[data-astore-item]");
    if (astoreItem) {
      astoreOpenItem(astoreItem.dataset.astoreItem);
      return;
    }
    const redditViewTarget = event.target.closest("[data-reddit-view]");
    if (redditViewTarget) {
      redditSwitchView(redditViewTarget.dataset.redditView);
      return;
    }
    const redditRefreshTarget = event.target.closest("[data-reddit-refresh]");
    if (redditRefreshTarget) {
      refreshRedditView();
      return;
    }
    const redditSubredditTarget = event.target.closest("[data-reddit-subreddit]");
    if (redditSubredditTarget) {
      redditSubreddit = redditSubredditTarget.dataset.redditSubreddit;
      redditQuery = "";
      loadRedditFeed();
      return;
    }
    const redditSortTarget = event.target.closest("[data-reddit-sort]");
    if (redditSortTarget) {
      redditSort = redditSortTarget.dataset.redditSort || "hot";
      loadRedditFeed();
      return;
    }
    const redditPostTarget = event.target.closest("[data-reddit-post]");
    if (redditPostTarget) {
      loadRedditPost(redditPostTarget.dataset.redditPost, redditPostTarget.dataset.redditPostSub || "");
      return;
    }
    const redditLoadMoreTarget = event.target.closest("[data-reddit-load-more]");
    if (redditLoadMoreTarget) {
      loadRedditFeed({ append: true });
      return;
    }
    const redditMessageTarget = event.target.closest("[data-reddit-message]");
    if (redditMessageTarget) {
      redditOpenMessage(redditMessageTarget.dataset.redditMessage);
      return;
    }
    const redditInboxBackTarget = event.target.closest("[data-reddit-inbox-back]");
    if (redditInboxBackTarget) {
      redditSelectedMessage = null;
      renderRedditApp();
      return;
    }
    const redditMarkReadTarget = event.target.closest("[data-reddit-mark-read]");
    if (redditMarkReadTarget) {
      markRedditMessageRead(redditMarkReadTarget.dataset.redditMarkRead);
      return;
    }
    const redditDisconnectTarget = event.target.closest("[data-reddit-disconnect]");
    if (redditDisconnectTarget) {
      disconnectReddit();
      return;
    }
    const achessSideTarget = event.target.closest("[data-achess-side]");
    if (achessSideTarget) {
      achessSide = ["WHITE", "BLACK", "RANDOM"].includes(achessSideTarget.dataset.achessSide)
        ? achessSideTarget.dataset.achessSide : "WHITE";
      renderAchessApp();
      return;
    }
    const achessStartTarget = event.target.closest("[data-achess-start]");
    if (achessStartTarget) {
      startAchessMatch();
      return;
    }
    const achessSquareTarget = event.target.closest("[data-achess-square]");
    if (achessSquareTarget) {
      handleAchessSquare(achessSquareTarget.dataset.achessSquare);
      return;
    }
    const achessPromotionTarget = event.target.closest("[data-achess-promotion]");
    if (achessPromotionTarget && achessPromotion) {
      submitAchessMove(achessPromotion.from, achessPromotion.to, achessPromotionTarget.dataset.achessPromotion);
      return;
    }
    const achessPromotionCancel = event.target.closest("[data-achess-promotion-cancel]");
    if (achessPromotionCancel) {
      achessPromotion = null;
      renderAchessApp();
      return;
    }
    const achessResignTarget = event.target.closest("[data-achess-resign]");
    if (achessResignTarget) {
      resignAchessMatch();
      return;
    }
    const achessNewTarget = event.target.closest("[data-achess-new]");
    if (achessNewTarget) {
      newAchessGame();
      return;
    }
    const achessRetryTarget = event.target.closest("[data-achess-retry]");
    if (achessRetryTarget) {
      loadAchessGame();
      return;
    }
    const terrariumRetry = event.target.closest("[data-terrarium-retry]");
    if (terrariumRetry && phoneApp === TERRARIUM_ID) {
      loadTerrariumState();
      return;
    }
    const terrariumSelect = event.target.closest("[data-terrarium-select]");
    if (terrariumSelect && phoneApp === TERRARIUM_ID) {
      terrariumSelectedPlantId = terrariumSelect.dataset.terrariumSelect || null;
      terrariumRenderSignature = "";
      renderTerrariumApp();
      return;
    }
    const terrariumTab = event.target.closest("[data-terrarium-tab]");
    if (terrariumTab && phoneApp === TERRARIUM_ID) {
      terrariumDockTab = terrariumTab.dataset.terrariumTab || "tend";
      terrariumRenderSignature = "";
      renderTerrariumApp();
      return;
    }
    const terrariumAction = event.target.closest("[data-terrarium-action]");
    if (terrariumAction && phoneApp === TERRARIUM_ID) {
      const action = terrariumAction.dataset.terrariumAction;
      const targetId = terrariumAction.dataset.target || terrariumSelectedPlantId || undefined;
      const value = terrariumAction.dataset.value;
      if (action === "plant_seed") terrariumAct("plant_seed", undefined, value);
      else if (action === "ping_partner") terrariumAct("ping_partner");
      else if (action === "buy_upgrade") terrariumAct("buy_upgrade", undefined, value);
      else if (action) terrariumAct(action, targetId);
      return;
    }
    const mechRetry = event.target.closest("[data-mech-retry]");
    if (mechRetry && phoneApp === MECH_ID) {
      loadMechState();
      return;
    }
    const mechCmd = event.target.closest("[data-mech-cmd]");
    if (mechCmd && phoneApp === MECH_ID) {
      mechQueueCommand(mechCmd.dataset.mechCmd || "");
      return;
    }
    const mechSlot = event.target.closest("[data-mech-slot]");
    if (mechSlot && phoneApp === MECH_ID) {
      const slot = Number(mechSlot.dataset.mechSlot);
      if (Number.isInteger(slot) && slot >= 0 && slot < mechQueue.length) {
        mechQueue = mechQueue.filter((_, index) => index !== slot);
        mechRenderSignature = "";
        renderMechApp();
      }
      return;
    }
    const mechClear = event.target.closest("[data-mech-clear]");
    if (mechClear && phoneApp === MECH_ID) {
      mechClearQueue();
      return;
    }
    const mechLock = event.target.closest("[data-mech-lock]");
    if (mechLock && phoneApp === MECH_ID) {
      void mechLockIn();
      return;
    }
    const mechNew = event.target.closest("[data-mech-new]");
    if (mechNew && phoneApp === MECH_ID) {
      void mechNewMatch();
      return;
    }
    const mechSteps = event.target.closest("[data-mech-steps]");
    if (mechSteps && phoneApp === MECH_ID) {
      mechSetSteps(mechSteps.dataset.mechSteps);
      return;
    }
    const mechStart = event.target.closest("[data-mech-start]");
    if (mechStart && phoneApp === MECH_ID) {
      mechStartDuel();
      return;
    }
    const mechResume = event.target.closest("[data-mech-resume]");
    if (mechResume && phoneApp === MECH_ID) {
      mechResumeMatch();
      return;
    }
    const mechMenuBtn = event.target.closest("[data-mech-menu]");
    if (mechMenuBtn && phoneApp === MECH_ID) {
      mechGoMenu();
      return;
    }
    const mechSound = event.target.closest("[data-mech-sound]");
    if (mechSound && phoneApp === MECH_ID) {
      mechToggleSound();
      return;
    }
    const agentChatTarget = event.target.closest("[data-agent-chat]");
    if (agentChatTarget && phoneApp === "aland") {
      void agentNetworkOpenChat(agentChatTarget.dataset.agentChat || "");
      return;
    }
    const agentDirectTarget = event.target.closest("[data-agent-direct]");
    if (agentDirectTarget && phoneApp === "aland") {
      agentNetworkOpenDirect(agentDirectTarget.dataset.agentDirect || "", agentDirectTarget.dataset.agentName || "");
      return;
    }
    const agentGroupTarget = event.target.closest("[data-agent-group-new]");
    if (agentGroupTarget && phoneApp === "aland") {
      agentNetworkOpenGroup();
      return;
    }
    const agentSheetClose = event.target.closest("[data-agent-sheet-close]");
    if (agentSheetClose && phoneApp === "aland") {
      agentNetworkCloseSheet();
      return;
    }
    const worldAddTarget = event.target.closest("[data-world-add]");
    if (worldAddTarget) {
      worldFormMode = "add";
      worldFormError = "";
      worldRemoveId = "";
      renderWorldApp();
      return;
    }
    const worldEditTarget = event.target.closest("[data-world-edit]");
    if (worldEditTarget) {
      worldFormMode = worldEditTarget.dataset.worldEdit || "";
      worldFormError = "";
      worldRemoveId = "";
      renderWorldApp();
      return;
    }
    const worldRemoveTarget = event.target.closest("[data-world-remove]");
    if (worldRemoveTarget) {
      worldRemoveId = worldRemoveTarget.dataset.worldRemove || "";
      worldFormError = "";
      renderWorldApp();
      return;
    }
    const worldRemoveCancel = event.target.closest("[data-world-remove-cancel]");
    if (worldRemoveCancel) {
      worldRemoveId = "";
      renderWorldApp();
      return;
    }
    const worldRemoveConfirm = event.target.closest("[data-world-remove-confirm]");
    if (worldRemoveConfirm) {
      worldDeleteResident(worldRemoveConfirm.dataset.worldRemoveConfirm || "");
      return;
    }
    const worldCancelForm = event.target.closest("[data-world-form-cancel]");
    if (worldCancelForm) {
      worldFormMode = "";
      worldFormError = "";
      renderWorldApp();
      return;
    }
    const worldSaveTarget = event.target.closest("[data-world-save]");
    if (worldSaveTarget) {
      worldSaveForm();
      return;
    }
    const worldToggleTarget = event.target.closest("[data-world-toggle]");
    if (worldToggleTarget) {
      worldToggleResident(worldToggleTarget.dataset.worldToggle || "");
      return;
    }
    const bountyRefreshTarget = event.target.closest("[data-bounty-refresh]");
    if (bountyRefreshTarget) {
      loadBounties();
      return;
    }
    const bountyRetryTarget = event.target.closest("[data-bounty-retry]");
    if (bountyRetryTarget) {
      loadBounties();
      return;
    }
    const worldRefreshTarget = event.target.closest("[data-world-refresh]");
    if (worldRefreshTarget) {
      loadWorldAgents();
      return;
    }
    const worldRetryTarget = event.target.closest("[data-world-retry]");
    if (worldRetryTarget) {
      loadWorldAgents();
      return;
    }
    const installTarget = event.target.closest("[data-phone-install]");
    if (installTarget) {
      startInstallApp(installTarget.dataset.phoneInstall);
      return;
    }
    const akeaDetailClose = event.target.closest("[data-akea-detail-close]");
    if (akeaDetailClose) {
      akeaDetailId = null;
      renderAkeaApp();
      return;
    }
    const akeaRetry = event.target.closest("[data-akea-retry]");
    if (akeaRetry) {
      ensureAkeaLoaded();
      return;
    }
    if (event.target.matches("[data-akea-detail]")) {
      akeaDetailId = null;
      renderAkeaApp();
      return;
    }
    const akeaItem = event.target.closest("[data-akea-item]");
    if (akeaItem) {
      akeaDetailId = akeaItem.dataset.akeaItem;
      renderAkeaApp();
      return;
    }
    const category = event.target.closest("[data-akea-category]");
    if (category) {
      akeaCategory = category.dataset.akeaCategory || "all";
      renderAkeaApp();
      return;
    }
    const andieTabTarget = event.target.closest("[data-andie-tab]");
    if (andieTabTarget && phoneApp === "andiework") {
      const next = andieTabTarget.dataset.andieTab || "feed";
      if (next === "compose") {
        andieError = "";
        andieNotice = "";
        andieSheet = { type: "compose" };
        renderAndieApp();
        return;
      }
      andieTab = next;
      andieView = "feed";
      andieNotice = "";
      andieError = "";
      renderAndieApp({ toTop: true });
      if (next === "search") {
        window.setTimeout(() => {
          root.querySelector("#phone-app-shell")?.querySelector("[data-andie-search]")?.focus({ preventScroll: true });
        }, reduceMotion ? 0 : 120);
      }
      return;
    }
    const andieCommunityTarget = event.target.closest("[data-andie-community]");
    if (andieCommunityTarget && phoneApp === "andiework") {
      andieCommunity = andieCommunityTarget.dataset.andieCommunity || "all";
      andieView = "feed";
      andieTab = "feed";
      renderAndieApp({ toTop: true });
      andieRefresh({ quiet: true });
      return;
    }
    const andieSortTarget = event.target.closest("[data-andie-sort]");
    if (andieSortTarget && phoneApp === "andiework") {
      andieSort = andieSortTarget.dataset.andieSort || "hot";
      renderAndieApp({ toTop: true });
      if (andieTab === "search" && andieQuery.trim()) andieLoadSearch();
      else andieRefresh({ quiet: true });
      return;
    }
    const andieOpenTarget = event.target.closest("[data-andie-open]");
    if (andieOpenTarget && phoneApp === "andiework") {
      event.preventDefault();
      void andieOpenPost(andieOpenTarget.dataset.andieOpen);
      return;
    }
    const andieVoteTarget = event.target.closest("[data-andie-vote]");
    if (andieVoteTarget && phoneApp === "andiework") {
      event.preventDefault();
      const targetType = andieVoteTarget.dataset.andieTargetType;
      const targetId = andieVoteTarget.dataset.andieTargetId;
      const wanted = Number(andieVoteTarget.dataset.andieVote) || 0;
      const current = targetType === "post"
        ? (andiePost?.id === targetId ? andiePost.myVote : [...andiePosts, ...andieSearchResults.posts].find((item) => item.id === targetId)?.myVote)
        : andieCommentVote(andieComments, targetId);
      const value = Number(current) === wanted ? 0 : wanted;
      void andieVoteAction(targetType, targetId, value);
      return;
    }
    const andieBackTarget = event.target.closest("[data-andie-back]");
    if (andieBackTarget && phoneApp === "andiework") {
      andieClosePost();
      return;
    }
    const andieComposeTarget = event.target.closest("[data-andie-compose]");
    if (andieComposeTarget && phoneApp === "andiework") {
      andieError = "";
      andieNotice = "";
      andieSheet = { type: "compose" };
      renderAndieApp();
      return;
    }
    const andieSheetClose = event.target.closest("[data-andie-sheet-close]");
    if (andieSheetClose && phoneApp === "andiework") {
      andieSheet = null;
      andieError = "";
      renderAndieApp();
      return;
    }
    const andieDismiss = event.target.closest("[data-andie-dismiss]");
    if (andieDismiss && phoneApp === "andiework") {
      andieNotice = "";
      renderAndieApp();
      return;
    }
    const andieClearSearch = event.target.closest("[data-andie-clear-search]");
    if (andieClearSearch && phoneApp === "andiework") {
      andieQuery = "";
      andieSearchResults = { posts: [], comments: [] };
      renderAndieApp({ focusSearch: true });
      return;
    }
    const andieReplyTarget = event.target.closest("[data-andie-reply]");
    if (andieReplyTarget && phoneApp === "andiework") {
      andieReplyTo = {
        id: andieReplyTarget.dataset.andieReply,
        author: andieReplyTarget.dataset.andieReplyAuthor || "this comment",
      };
      renderAndieApp();
      window.setTimeout(() => {
        root.querySelector("#phone-app-shell")?.querySelector("[data-andie-comment-form] textarea")?.focus({ preventScroll: true });
      }, reduceMotion ? 0 : 80);
      return;
    }
    const andieCancelReply = event.target.closest("[data-andie-cancel-reply]");
    if (andieCancelReply && phoneApp === "andiework") {
      andieReplyTo = null;
      renderAndieApp();
      return;
    }
    const andieCommentSortTarget = event.target.closest("[data-andie-comment-sort]");
    if (andieCommentSortTarget && phoneApp === "andiework") {
      andieCommentSort = andieCommentSortTarget.dataset.andieCommentSort || "top";
      void andieReloadPost();
      return;
    }

    const abayTabTarget = event.target.closest("[data-abay-tab]");
    if (abayTabTarget && phoneApp === "abay") {
      abayTab = abayTabTarget.dataset.abayTab || "explore";
      abaySheet = null;
      abayNotice = "";
      renderAbayApp({ toTop: true });
      return;
    }
    const abayCategoryTarget = event.target.closest("[data-abay-category]");
    if (abayCategoryTarget && phoneApp === "abay") {
      abayCategory = abayCategoryTarget.dataset.abayCategory || "all";
      renderAbayApp({ toTop: true });
      return;
    }
    const abayClearSearch = event.target.closest("[data-abay-clear-search]");
    if (abayClearSearch && phoneApp === "abay") {
      abayQuery = "";
      renderAbayApp({ focusSearch: true });
      return;
    }
    const abayRefreshTarget = event.target.closest("[data-abay-refresh]");
    if (abayRefreshTarget && phoneApp === "abay") {
      abayRefresh();
      return;
    }
    const abayDismiss = event.target.closest("[data-abay-dismiss-notice]");
    if (abayDismiss && phoneApp === "abay") {
      abayNotice = "";
      renderAbayApp();
      return;
    }
    const abaySheetClose = event.target.closest("[data-abay-sheet-close]");
    if (abaySheetClose && phoneApp === "abay") {
      abayCloseSheet();
      return;
    }
    const abayListingTarget = event.target.closest("[data-abay-listing]");
    if (abayListingTarget && phoneApp === "abay") {
      abayOpenListingSheet(abayListingTarget.dataset.abayListing);
      return;
    }
    const abayBuyTarget = event.target.closest("[data-abay-buy]");
    if (abayBuyTarget && phoneApp === "abay") {
      event.preventDefault();
      void abayBuyAction(abayBuyTarget.dataset.abayBuy);
      return;
    }
    const abayNewListing = event.target.closest("[data-abay-new-listing]");
    if (abayNewListing && phoneApp === "abay") {
      abayStartListing("create");
      return;
    }
    const abayEditTarget = event.target.closest("[data-abay-edit-listing]");
    if (abayEditTarget && phoneApp === "abay") {
      abayStartListing("edit", abayEditTarget.dataset.abayEditListing);
      return;
    }
    const abayRestockTarget = event.target.closest("[data-abay-restock]");
    if (abayRestockTarget && phoneApp === "abay") {
      abayStartListing("edit", abayRestockTarget.dataset.abayRestock);
      return;
    }
    const abayEndTarget = event.target.closest("[data-abay-end-listing]");
    if (abayEndTarget && phoneApp === "abay") {
      void abayEndListingAction(abayEndTarget.dataset.abayEndListing);
      return;
    }
    const abayOrderFilterTarget = event.target.closest("[data-abay-order-filter]");
    if (abayOrderFilterTarget && phoneApp === "abay") {
      abayOrderFilter = abayOrderFilterTarget.dataset.abayOrderFilter || "awaiting";
      renderAbayApp({ toTop: true });
      return;
    }
    const abayDeliverTarget = event.target.closest("[data-abay-deliver]");
    if (abayDeliverTarget && phoneApp === "abay") {
      abayStartDeliver(abayDeliverTarget.dataset.abayDeliver);
      return;
    }
    const abayReviewTarget = event.target.closest("[data-abay-review]");
    if (abayReviewTarget && phoneApp === "abay") {
      abayStartReview(abayReviewTarget.dataset.abayReview);
      return;
    }
    const abayStoreEditTarget = event.target.closest("[data-abay-edit-store]");
    if (abayStoreEditTarget && phoneApp === "abay") {
      abayStartStoreEdit();
      return;
    }

    // Home-screen wallet widget's "Add AC" button. It lives inside the
    // widget tile (which carries data-phone-app="wallet"), so this handler
    // must run before the generic app-launch path: open the wallet app on
    // the aCash account and raise the deposit sheet in one go.
    const walletAddAcTarget = event.target.closest("[data-phone-wallet-add-ac]");
    if (walletAddAcTarget) {
      event.preventDefault();
      event.stopPropagation();
      openApp("wallet");
      walletAccount = "acash";
      walletQuery = "";
      walletFilter = "all";
      walletOpenSheet("deposit");
      return;
    }

    const walletAccountTarget = event.target.closest("[data-wallet-account]");
    if (walletAccountTarget && phoneApp === "wallet") {
      const next = walletAccountTarget.dataset.walletAccount === "tokens" ? "tokens" : "acash";
      if (next !== walletAccount) {
        walletAccount = next;
        walletQuery = "";
        walletFilter = "all";
        renderWalletApp({ toTop: true });
        loadWallet();
      }
      return;
    }
    const walletFilterTarget = event.target.closest("[data-wallet-filter]");
    if (walletFilterTarget && phoneApp === "wallet") {
      walletFilter = walletFilterTarget.dataset.walletFilter || "all";
      renderWalletApp();
      return;
    }
    const walletActionTarget = event.target.closest("[data-wallet-action]");
    if (walletActionTarget && phoneApp === "wallet") {
      const action = walletActionTarget.dataset.walletAction;
      if (action === "receipt") return;
      if (["deposit", "convert", "topup", "statement", "usage"].includes(action)) {
        walletOpenSheet(action);
      }
      return;
    }
    const walletTransactionTarget = event.target.closest("[data-wallet-transaction]");
    if (walletTransactionTarget && phoneApp === "wallet") {
      walletOpenSheet("receipt", { id: walletTransactionTarget.dataset.walletTransaction });
      return;
    }
    const walletSheetClose = event.target.closest("[data-wallet-sheet-close]");
    if (walletSheetClose && phoneApp === "wallet") {
      walletCloseSheet();
      return;
    }
    const walletPresetTarget = event.target.closest("[data-wallet-preset]");
    if (walletPresetTarget && phoneApp === "wallet") {
      const form = walletPresetTarget.closest("form");
      const input = form?.querySelector("input[name='amount']");
      if (input) {
        input.value = walletPresetTarget.dataset.walletPreset || "";
        input.focus?.({ preventScroll: true });
      }
      return;
    }
    const walletClearSearch = event.target.closest("[data-wallet-clear-search]");
    if (walletClearSearch && phoneApp === "wallet") {
      walletQuery = "";
      renderWalletApp();
      return;
    }
    const walletRefreshTarget = event.target.closest("[data-wallet-refresh]");
    if (walletRefreshTarget && phoneApp === "wallet") {
      loadWallet();
      return;
    }
    const walletNoticeClose = event.target.closest("[data-wallet-dismiss-notice]");
    if (walletNoticeClose && phoneApp === "wallet") {
      walletNotice = "";
      renderWalletApp();
      return;
    }

    const pageGo = event.target.closest?.("[data-page-go]");
    if (pageGo) {
      const index = Number(pageGo.getAttribute("data-page-go"));
      const pager = homePagerElement();
      const width = pager?.clientWidth || 0;
      if (pager && width) {
        homePage = Math.max(0, Math.min(homePageCount() - 1, index));
        if (typeof pager.scrollTo === "function") {
          pager.scrollTo({ left: homePage * width, behavior: reduceMotion ? "auto" : "smooth" });
        } else {
          pager.scrollLeft = homePage * width;
        }
        syncHomePageDots(homePage);
      }
      return;
    }

    const appTarget = event.target.closest("[data-phone-app]");
    if (appTarget) {
      if (appMenuState) return;
      if (suppressAppOpenClick) {
        suppressAppOpenClick = false;
        event.preventDefault();
        return;
      }
      if (homeDragState || homeEditActive) {
        event.preventDefault();
        if (homeEditActive && !homeDragState) setHomeEdit(false);
        return;
      }
      openApp(appTarget.dataset.phoneApp, { source: appTarget });
    }
  });

  root.addEventListener("submit", (event) => {
    const form = event.target;
    if (!form || typeof form.matches !== "function") return;
    if (phoneApp === "settings") {
      if (form.matches("[data-settings-name-form]")) {
        event.preventDefault();
        settingsSaveName(form);
        return;
      }
      if (form.matches("[data-settings-reddit-form]")) {
        event.preventDefault();
        void settingsSaveReddit(form);
        return;
      }
      if (form.matches("[data-settings-github-form]")) {
        event.preventDefault();
        void settingsSaveGitHub(form);
        return;
      }
      if (form.matches("[data-settings-email-form]")) {
        event.preventDefault();
        void settingsSaveEmail(form);
        return;
      }
    }
    if (phoneApp === "aland") {
      if (form.matches("[data-agent-direct-form]")) {
        event.preventDefault();
        void agentNetworkSendDirect(form);
        return;
      }
      if (form.matches("[data-agent-group-form]")) {
        event.preventDefault();
        void agentNetworkSendGroup(form);
        return;
      }
      if (form.matches("[data-agent-chat-form]")) {
        event.preventDefault();
        void agentNetworkSendChat(form);
        return;
      }
    }
    if (phoneApp === "wallet") {
      if (form.matches("[data-wallet-deposit-form]")) {
        event.preventDefault();
        void walletSubmitDeposit(form);
        return;
      }
      if (form.matches("[data-wallet-convert-form]")) {
        event.preventDefault();
        void walletSubmitConvert(form);
        return;
      }
      if (form.matches("[data-wallet-topup-form]")) {
        event.preventDefault();
        void walletSubmitTopUp(form);
        return;
      }
    }
    if (phoneApp === "andiework") {
      if (form.matches("[data-andie-compose-form]")) {
        event.preventDefault();
        void andieSubmitCompose(form);
        return;
      }
      if (form.matches("[data-andie-comment-form]")) {
        event.preventDefault();
        void andieSubmitComment(form);
        return;
      }
      return;
    }
    if (phoneApp === "abay") {
      if (form.matches("[data-abay-listing-form]")) {
        event.preventDefault();
        void abaySubmitListingForm(form);
        return;
      }
      if (form.matches("[data-abay-edit-form]")) {
        event.preventDefault();
        void abaySubmitEditForm(form);
        return;
      }
      if (form.matches("[data-abay-deliver-form]")) {
        event.preventDefault();
        void abaySubmitDeliverForm(form);
        return;
      }
      if (form.matches("[data-abay-review-form]")) {
        event.preventDefault();
        void abaySubmitReviewForm(form);
        return;
      }
      if (form.matches("[data-abay-store-form]")) {
        event.preventDefault();
        void abaySubmitStoreForm(form);
        return;
      }
      return;
    }
    if (phoneApp !== "reddit") return;
    if (form.matches("[data-reddit-search-form]")) {
      event.preventDefault();
      const input = form.querySelector("input[name='q']");
      redditQuery = String(input?.value || "").trim();
      loadRedditFeed();
      return;
    }
    if (form.matches("[data-reddit-config-form]")) {
      event.preventDefault();
      saveRedditConfig(form);
      return;
    }
    if (form.matches("[data-reddit-compose-form]")) {
      event.preventDefault();
      submitRedditPost(form);
      return;
    }
    if (form.matches("[data-reddit-reply-form]")) {
      event.preventDefault();
      submitRedditReply(form);
      return;
    }
    if (form.matches("[data-reddit-message-form]")) {
      event.preventDefault();
      submitRedditMessage(form);
    }
  });

  root.addEventListener("change", (event) => {
    if (phoneApp === "settings") {
      const emailProviderSelect = event.target.closest("[data-settings-email-provider]");
      if (emailProviderSelect && emailProviderSelect.form) {
        settingsApplyEmailProvider(emailProviderSelect.form, emailProviderSelect.value);
        return;
      }
      const inactivitySleep = event.target.closest("[data-settings-inactivity-sleep]");
      if (inactivitySleep) {
        const applied = applyInactivityTimerChange("sleep", inactivitySleep.value);
        saveState();
        if (applied && typeof showToast === "function") {
          showToast(`Sleep timer set to ${applied.sleepMin} min`);
        }
        return;
      }
      const inactivityDeep = event.target.closest("[data-settings-inactivity-deep]");
      if (inactivityDeep) {
        const applied = applyInactivityTimerChange("deep", inactivityDeep.value);
        saveState();
        if (applied && typeof showToast === "function") {
          showToast(`Deep sleep timer set to ${applied.deepMin} min`);
        }
        return;
      }
      const inactivityWake = event.target.closest("[data-settings-inactivity-wake]");
      if (inactivityWake) {
        state.agent.autoWakeHour = Math.min(23, Math.max(0, Number(inactivityWake.value) || 8));
        saveState();
        if (typeof showToast === "function") showToast(`Auto-wake set to ${String(state.agent.autoWakeHour).padStart(2, "0")}:00`);
        return;
      }
    }
    if (phoneApp === "abackups") {
      const fileInput = event.target.closest("[data-abackups-import]");
      if (fileInput && fileInput.files && fileInput.files[0]) {
        abackupsImportFile(fileInput.files[0]);
        return;
      }
    }
    if (phoneApp === "andiework") {
      const kindInput = event.target.closest("[data-andie-kind]");
      if (!kindInput) return;
      andieComposeKind = kindInput.value === "link" ? "link" : "self";
      const appShell = root.querySelector("#phone-app-shell");
      const bodyField = appShell?.querySelector("[data-andie-body-field]");
      const urlField = appShell?.querySelector("[data-andie-url-field]");
      if (bodyField) bodyField.hidden = andieComposeKind === "link";
      if (urlField) urlField.hidden = andieComposeKind !== "link";
      appShell?.querySelectorAll(".andie-kind").forEach((choice, index) => {
        choice.classList.toggle("is-selected", (index === 0) === (andieComposeKind === "self"));
      });
      return;
    }
    if (phoneApp === "abay") {
      const radio = event.target.closest("input[type='radio']");
      if (!radio) return;
      const group = radio.closest(".abay-choice-row");
      group?.querySelectorAll(".abay-choice").forEach((choice) => {
        choice.classList.toggle("is-selected", Boolean(choice.querySelector("input:checked")));
      });
      return;
    }
    if (phoneApp !== "reddit") return;
    const select = event.target.closest("[data-reddit-kind]");
    if (!select) return;
    redditComposeKind = select.value === "link" ? "link" : "self";
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const textField = appShell.querySelector("[data-reddit-text-field]");
    const urlField = appShell.querySelector("[data-reddit-url-field]");
    if (textField) textField.hidden = redditComposeKind === "link";
    if (urlField) urlField.hidden = redditComposeKind !== "link";
  });

  root.addEventListener("input", (event) => {
    if (phoneApp === TERRARIUM_ID) {
      const light = event.target.closest("[data-terrarium-light]");
      if (light) {
        const hours = Math.max(0, Math.min(24, Number(light.value) || 0));
        if (terrariumState?.environment) terrariumState.environment.lightHours = hours;
        terrariumRenderSignature = "";
        renderTerrariumApp();
        window.clearTimeout(terrariumLightTimer);
        terrariumLightTimer = window.setTimeout(() => {
          terrariumAct("set_light_hours", undefined, hours);
        }, 450);
        return;
      }
    }
    if (phoneApp === "andiework") {
      const search = event.target.closest("[data-andie-search]");
      if (!search) return;
      andieQuery = search.value;
      andieTab = "search";
      andieView = "feed";
      window.clearTimeout(andieSearchTimer);
      renderAndieApp({ focusSearch: true });
      if (!andieQuery.trim()) {
        andieSearchResults = { posts: [], comments: [] };
        andieLoadState = "ready";
        renderAndieApp({ focusSearch: true });
        return;
      }
      andieSearchTimer = window.setTimeout(() => {
        andieSearchTimer = 0;
        if (phoneApp === "andiework") andieLoadSearch();
      }, 320);
      return;
    }
    if (phoneApp === "wallet") {
      const search = event.target.closest("[data-wallet-search]");
      if (search) {
        walletQuery = search.value;
        renderWalletApp();
      }
      return;
    }
    if (phoneApp === "abay") {
      const search = event.target.closest("[data-abay-search]");
      if (search) {
        abayQuery = search.value;
        renderAbayApp({ focusSearch: true });
      }
      return;
    }
    if (phoneApp === "astore") {
      const astoreSearch = event.target.closest("[data-astore-search]");
      if (!astoreSearch) return;
      astoreQuery = astoreSearch.value;
      renderAstoreApp({ focusSearch: true });
      return;
    }
    if (phoneApp === "aemail") {
      const aemailSearch = event.target.closest("[data-aemail-search]");
      if (aemailSearch) handleAEmailSearchInput(aemailSearch.value);
      return;
    }
    if (phoneApp !== "akea") return;
    const search = event.target.closest("[data-akea-search]");
    if (!search) return;
    akeaQuery = search.value;
    const query = akeaQuery.trim().toLowerCase();
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    let visible = 0;
    appShell.querySelectorAll("[data-akea-item]").forEach((card) => {
      const match = !query || (card.dataset.akeaSearchText || "").includes(query);
      card.hidden = !match;
      if (match) visible += 1;
    });
    const meta = appShell.querySelector(".akea-shop-meta span:first-child");
    if (meta) meta.textContent = `${visible} ${visible === 1 ? "item" : "items"}`;
    const empty = appShell.querySelector(".akea-search-empty");
    if (empty) empty.hidden = visible !== 0 || !query;
  });

  document.addEventListener("keydown", (event) => {
    if (!phoneOpen) return;
    if (phoneApp === "album" && albumViewerInfo()) {
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopPropagation();
        albumStepViewer(event.key === "ArrowRight" ? 1 : -1);
        return;
      }
    }
    if (event.key !== "Escape") return;
    if (document.querySelector("[data-topup-card]")) return;
    event.preventDefault();
    event.stopPropagation();
    if (phoneApp === "album" && albumViewerInfo()) {
      albumCloseViewer();
      return;
    }
    if (appMenuState) {
      closeAppMenu();
      return;
    }
    if (phoneApp === "aland" && agentNetworkSheet) {
      agentNetworkCloseSheet();
      return;
    }
    if (phoneApp === "wallet" && walletSheet) {
      walletCloseSheet();
      return;
    }
    if (phoneApp === "andiework" && andieSheet) {
      andieSheet = null;
      andieError = "";
      renderAndieApp();
      return;
    }
    if (phoneApp === "andiework" && andieView === "post") {
      andieClosePost();
      return;
    }
    if (phoneApp === "abay" && abaySheet) {
      abayCloseSheet();
      return;
    }
    if (phoneApp === "abay" && abayTab !== "explore") {
      abayTab = "explore";
      renderAbayApp({ toTop: true });
      return;
    }
    if (phoneApp === "aemail" && aemailDrawerOpen) {
      aemailDrawerOpen = false;
      renderAEmailApp();
      return;
    }
    if (phoneApp === "aemail" && aemailView === "reader") {
      closeAEmailReader();
      return;
    }
    if (phoneApp === "astore" && astoreDetailId) {
      astoreCloseDetail();
      return;
    }
    if (phoneApp === "reddit" && redditView === "post") {
      redditView = "feed";
      renderRedditApp();
      return;
    }
    if (phoneApp === "reddit" && redditSelectedMessage) {
      redditSelectedMessage = null;
      renderRedditApp();
      return;
    }
    if (phoneApp === "akea" && akeaDetailId) {
      akeaDetailId = null;
      renderAkeaApp();
      return;
    }
    if (phoneApp === "messages" && messagesView === "thread") {
      messagesThreadId = null;
      renderMessagesApp("list", { focusRow: true });
      return;
    }
    closePhone();
  }, true);

  window.addEventListener("popstate", () => {
    if (!phoneOpen) return;
    historyPushed = false;
    closePhone(true);
  });

  window.addEventListener("aland:state-change", refresh);
  window.addEventListener("aland:heartbeat-reset", refresh);
  window.addEventListener("resize", alignHomePager);

  // Desktop/keyboard parity for the touch pager: arrows slide between pages.
  document.addEventListener("keydown", (event) => {
    if (!phoneOpen || phoneApp || appMenuState) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const target = event.target;
    const tag = target && target.tagName ? String(target.tagName).toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || target?.isContentEditable) return;
    const pager = homePagerElement();
    if (!pager) return;
    const width = pager.clientWidth || 0;
    if (!width) return;
    const step = event.key === "ArrowRight" ? 1 : -1;
    const total = homePageCount();
    const next = Math.max(0, Math.min(total - 1, homePage + step));
    if (next === homePage) return;
    event.preventDefault();
    if (typeof pager.scrollTo === "function") {
      pager.scrollTo({ left: next * width, behavior: reduceMotion ? "auto" : "smooth" });
    } else {
      pager.scrollLeft = next * width;
    }
  });

  window.addEventListener("aland:chess-updated", (event) => {
    const detail = event?.detail || {};
    if (detail.game) achessGame = detail.game;
    if (detail.stats) achessStats = detail.stats;
    if (achessGame?.status !== "ACTIVE" || achessGame?.turn === "USER") {
      achessThinking = false;
      clearAchessFallback();
    }
    if (phoneApp === "achess") renderAchessApp();
  });
  window.addEventListener("aland:terrarium-updated", () => {
    if (phoneApp !== TERRARIUM_ID) return;
    loadTerrariumState({ quiet: true });
  });
  window.addEventListener("aland:mech-updated", (event) => {
    const detail = event?.detail || {};
    if (detail.result) {
      mechState = detail.result;
      mechStartReplayIfNeeded();
    }
    if (phoneApp === MECH_ID) renderMechApp();
  });
  window.addEventListener("aland:reddit-updated", (event) => {
    if (phoneApp !== "reddit") return;
    const kind = event?.detail?.kind;
    if (kind === "post" || kind === "comment" || kind === "edit") {
      redditNotice = "Reddit updated.";
      loadRedditFeed();
    } else if (kind === "message") {
      loadRedditInbox();
    }
  });
  window.addEventListener("aland:bounties-updated", () => {
    if (phoneApp === "abounty") loadBounties();
  });
  window.addEventListener("aland:agents-updated", () => {
    if (phoneApp === "aland") loadWorldAgents({ quiet: true });
  });
  window.addEventListener("aland:abay-updated", () => {
    if (phoneApp === "abay") abayRefresh({ quiet: true });
    if (phoneApp === "wallet") loadWallet({ quiet: true });
  });
  window.addEventListener("aland:astore-updated", () => {
    if (phoneApp === "astore") renderAstoreApp();
  });
  window.addEventListener("aland:andie-updated", () => {
    if (phoneApp !== "andiework") return;
    if (andieView === "post") {
      andieReloadPost();
    } else {
      andieRefresh({ quiet: true });
      if (andieQuery.trim()) andieLoadSearch();
    }
  });
  window.addEventListener("aland:wallet-updated", () => {
    if (phoneApp === "wallet") loadWallet({ quiet: true });
  });
  window.addEventListener("aland:state-change", () => {
    if (phoneApp === "wallet") loadWallet({ quiet: true });
  });
  window.addEventListener("aland:heartbeat-reset", () => {
    walletLoadToken += 1;
    if (phoneApp === "wallet") {
      walletResetView();
      renderWalletApp();
      loadWallet();
    }
    clearAstoreInstalls();
    refreshHomeGrid();
    achessResetView();
    redditResetView();
    worldLoadToken += 1;
    worldResetView();
    if (phoneApp === "aland") loadWorldAgents();
    bountyLoadToken += 1;
    bountyResetView();
    if (phoneApp === "abounty") loadBounties();
    andieLoadToken += 1;
    andieResetView();
    if (phoneApp === "andiework") andieRefresh();
    abayLoadToken += 1;
    abayResetView();
    if (phoneApp === "abay") abayRefresh();
    if (phoneApp === "reddit") {
      renderRedditApp();
      loadRedditConfig();
      loadRedditFeed();
    }
    if (phoneApp === "achess") {
      achessLoadState = "loading";
      renderAchessApp();
      loadAchessGame();
    }
    mechResetView();
    if (phoneApp === MECH_ID) {
      mechLoadState = "loading";
      renderMechApp();
      loadMechState();
    }
  });

  window.ALandPhone = {
    open,
    close: () => closePhone(false),
    openApp,
    launch,
    availableApps,
    closeApp,
    refresh,
    refreshHomeGrid,
    isOpen: () => phoneOpen,
    currentApp: () => phoneApp,
    isInstalling: (id) => astoreIsInstalling(id),
    installProgress: (id) => astoreInstallProgress(id),
    homePages: () => homeLayout().pages,
    setHomePages: (pages, custom = true) => {
      saveHomePages(pages, custom);
      refreshHomeGrid();
      return homeLayout().pages;
    },
    isHomeCustomLayout: () => homeLayout().custom === true,
    // Test-only: lets UI tests inject the talent catalog without a server.
    __setTalentBooksForTest(list) {
      talentBooks = Array.isArray(list) ? list : [];
      talentLoadState = talentBooks.length ? "ready" : "idle";
      if (phoneApp === "astore") renderAstoreApp();
    },
  };

  // Older cached app shells may not include akea.js in index.html. Load it as
  // soon as the phone shell boots so the shop is ready before it is opened.
  if (!akeaCatalogReady()) ensureAkeaLoaded();

  // Build the phone lazily on first open. Keeping the hidden OS out of the
  // initial paint avoids creating a full-screen compositing tree alongside the
  // WebGL room before the 3D scene has initialized.
})();

