/* ALander's Phone — the agent's own virtual OS shell.
 *
 * Loaded after app.js so it can reuse the shared state, markup helpers and
 * lifecycle store. This phase owns the shell: status bar, home widgets, app
 * grid, page dots, dock, and the reusable PhoneAppShell stub viewport.
 */
(() => {
  const root = document.querySelector("#phone-os");
  if (!root) return;

  const reduceMotion = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const HOME_SECTIONS = [".topbar", "#room-area", "#dashboard", ".interaction-dock"];
  const STATE_LABELS = { AWAKE: "Awake", ASLEEP: "Asleep", DEEP_SLEEP: "Deep Sleep" };
  const GRID_ORDER = ["abounty", "adate", "astore", "album", "andiework", "acall", "aemail"];
  const INSTALLABLE_ORDER = ["akea"];
  const DOCK_ORDER = ["messages", "aland", "live", "pass"];
  const PETAL_COLORS = ["#ef6b62", "#f2b65a", "#79b98a", "#5c9ed6", "#a783cf", "#ef8bb7"];
  const WALLPAPER_PRESETS = ["sand", "dusk", "meadow", "midnight"];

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
      zeroCopy: "Tasks I can take on around ALand will land on this board.",
      chip: "Bounty board · empty",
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
    album: {
      label: "Album", icon: "flower-2", tone: "phone-tone-album", accent: "#b36d9b",
      zeroTitle: "0 photos saved yet",
      zeroCopy: "Portraits, creations, and snapshots from my life will collect here.",
      chip: "0 photos · 0 keepsakes",
    },
    andiework: {
      label: "aNdiework", icon: "handshake", tone: "phone-tone-sky", accent: "#3d80bd",
      zeroTitle: "No work lined up",
      zeroCopy: "Freelance jobs and collaborations I take on will show up here.",
      chip: "No active work",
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
      zeroCopy: "My portal to community rooms, other ALanders, and bounties will open here.",
      chip: "Portal · idle",
    },
    live: {
      label: "Live Monitor", icon: "activity", tone: "phone-tone-live", accent: "#4c4850",
      zeroTitle: "Not projecting yet",
      zeroCopy: "When I go live, my stream and audience view will appear here.",
      chip: "Offline",
    },
    pass: {
      label: "Card & Pass", icon: "wallet-cards", tone: "phone-tone-pass", accent: "#6b7480",
      zeroTitle: "No passes yet",
      zeroCopy: "My credentials, wallet passes, and agent badge will live here.",
      chip: "Wallet pass · empty",
    },
  };

  let phoneOpen = false;
  let phoneApp = null;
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
  let albumRenderSignature = "";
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
  let historyPushed = false;
  let previousFocus = null;

  function classes(...parts) {
    return parts.filter(Boolean).join(" ");
  }

  function escape(value) {
    return typeof escapeHTML === "function"
      ? escapeHTML(value)
      : String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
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

  function isInstalled(id) {
    return installedApps().includes(id);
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
      VASE: "flower-2", CLOCK: "clock-3", CANDLE: "flame", BOOKS: "book-open",
    };
    return icons[item.type] || "sparkles";
  }

  function akeaPhotoSrc(item) {
    return item && item.imageUrl
      ? `/api/akea/photo?url=${encodeURIComponent(item.imageUrl)}`
      : "";
  }

  function akeaCategoryLabel(category) {
    return ({ rug: "Rugs", light: "Lights", furniture: "Furniture", decor: "Decor & plants" })[category] || "More";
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
      ? list.filter((entry) => entry && typeof entry.dataUrl === "string" && /^data:image\//i.test(entry.dataUrl))
      : [];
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
      return `<div class="phone-os-wallpaper is-photo" style="--phone-wallpaper-photo:url('${wallpaper.photo.dataUrl}')" aria-hidden="true"></div>`;
    }
    return `<div class="phone-os-wallpaper phone-wallpaper-${wallpaper.preset}" aria-hidden="true"></div>`;
  }

  function applyWallpaper() {
    const node = root.querySelector(".phone-os-wallpaper");
    if (!node) return;
    const wallpaper = activeWallpaper();
    if (wallpaper.kind === "image") {
      node.className = "phone-os-wallpaper is-photo";
      node.style.setProperty("--phone-wallpaper-photo", `url('${wallpaper.photo.dataUrl}')`);
    } else {
      node.className = `phone-os-wallpaper phone-wallpaper-${wallpaper.preset}`;
      node.style.removeProperty("--phone-wallpaper-photo");
    }
  }

  function albumSignature() {
    const wallpaper = activeWallpaper();
    return [
      albumPhotos().map((photo) => `${photo.id}:${photo.title}:${photo.dataUrl.length}`).join(","),
      wallpaper.kind === "image" ? wallpaper.photo.id : wallpaper.preset,
    ].join("|");
  }

  function albumDate(entry) {
    const date = entry?.at ? new Date(entry.at) : null;
    if (!date || Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
  }

  function albumAppMarkup() {
    const photos = albumPhotos();
    const wallpaper = activeWallpaper();
    const cards = photos.map((photo) => `<figure class="album-card">
      <img src="${photo.dataUrl}" alt="${escape(photo.title || "Saved photo")}" loading="lazy" />
      <figcaption>
        <strong>${escape(photo.title || "Saved photo")}</strong>
        <span>${escape(albumDate(photo))}${photo.sourceUrl ? " · web" : ""}</span>
        ${wallpaper.kind === "image" && wallpaper.photo.id === photo.id ? `<em>Wallpaper</em>` : ""}
      </figcaption>
    </figure>`).join("");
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
      </div>`;
  }

  function renderAlbumApp() {
    if (phoneApp !== "album") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const viewport = appShell.querySelector(".phone-app-viewport");
    const scroll = viewport ? viewport.scrollTop : 0;
    appShell.innerHTML = albumAppMarkup();
    albumRenderSignature = albumSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextViewport = appShell.querySelector(".phone-app-viewport");
    if (nextViewport) nextViewport.scrollTop = scroll;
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
    const roleLabel = CONTACT_ROLE_LABELS[thread.contactRole] || "Contact";
    const foot = thread.id === "user-thread"
      ? "Read-only mirror of our Home Visit conversation."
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
        <span class="phone-agent-avatar" role="img" aria-label="${escape(agentName())}">${lucide("sparkles")}</span>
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
        <button class="phone-wallet" type="button" data-phone-app="wallet" aria-label="Open wallet, ${escape(balance)} AL and ${escape(cashText())} aCash available">
          <span class="phone-wallet-strip" aria-hidden="true"></span>
          <span class="phone-wallet-sleeve">
            <span class="phone-wallet-head">
              <span class="phone-wallet-kicker">Token</span>
              <span class="phone-wallet-buy">Buy</span>
            </span>
            <strong class="phone-wallet-balance">${escape(balance)}</strong>
            <span class="phone-wallet-note">AL available · <span data-wallet-widget-cash>${escape(cashText())} aCash</span></span>
          </span>
        </button>
        <span class="phone-widget-label">Wallet</span>
      </article>
    </div>`;
  }


  function gridOrder() {
    const order = [...GRID_ORDER];
    for (const id of INSTALLABLE_ORDER) {
      if (!isInstalled(id) || order.includes(id)) continue;
      const storeIndex = order.indexOf("astore");
      order.splice(storeIndex >= 0 ? storeIndex + 1 : order.length, 0, id);
    }
    return order;
  }

  function gridEntriesMarkup() {
    return gridOrder().map((id) => {
      const app = APPS[id];
      return `<button class="phone-app" type="button" data-phone-app="${id}" aria-label="Open ${escape(app.label)}">
        ${appIconMarkup(id)}
        <span class="phone-app-label">${escape(app.label)}</span>
      </button>`;
    }).join("");
  }

  function appGridMarkup() {
    return `<nav class="phone-app-grid" aria-label="My apps">
      ${gridEntriesMarkup()}
    </nav>
    <div class="phone-page-dots" aria-label="Home screen 1 of 2">
      <span class="phone-page-dot is-active"></span>
      <span class="phone-page-dot"></span>
    </div>`;
  }

  function refreshHomeGrid() {
    const grid = root.querySelector(".phone-app-grid");
    if (!grid) return;
    grid.innerHTML = gridEntriesMarkup();
    if (typeof refreshIcons === "function") refreshIcons();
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

  function homeMarkup() {
    return `${wallpaperMarkup()}
      <div class="phone-os-glow" aria-hidden="true"></div>
      ${headerMarkup()}
      <div class="phone-os-home">
        <div class="phone-home-scroll">
          ${widgetRowMarkup()}
          ${appGridMarkup()}
        </div>
        ${dockMarkup()}
      </div>`;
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

  // ---- aEmail (agent-owned, read-only for the human) ----------------------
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
        <div class="aemail-readonly-note">${lucide("eye-off")}<span>View only. Reply, forward, and delete belong to ${escape(aemailDisplayName())}.</span></div>`;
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

  function alogSignature() {
    const log = Array.isArray(state.aLog) ? state.aLog : [];
    const last = log[log.length - 1];
    return `${log.length}|${last?.at || ""}|${last?.summary || ""}`;
  }

  function alogAppMarkup() {
    const log = Array.isArray(state.aLog) ? [...state.aLog].reverse() : [];
    const entries = log.map((entry) => {
      if (!entry?.summary) return "";
      return `<article class="phone-alog-entry">
        <span class="phone-alog-entry-icon" aria-hidden="true">${lucide(entry.icon || "sparkles")}</span>
        <span class="phone-alog-entry-copy">
          <strong>${escape(entry.summary)}</strong>
          <small>${entry.at ? escape(messageListTime(entry.at)) : "Logged"}</small>
        </span>
      </article>`;
    }).filter(Boolean).join("");
    const empty = `<div class="phone-alog-empty">
      ${lucide("notebook-pen")}
      <strong>No activity logged yet</strong>
      <p>My autonomous heartbeats, thoughts, and room changes will appear here.</p>
    </div>`;
    return `${appNavMarkup("aLog")}
      <div class="phone-app-viewport phone-alog-app" data-app="alog" style="--phone-app-accent:#c8795f">
        <header class="phone-alog-app-head">
          <span class="phone-live-badge"><i aria-hidden="true"></i>LIVE</span>
          <span class="phone-alog-app-title"><strong>Agent Live</strong><small>Synced from my autonomous activity log</small></span>
          <span class="phone-alog-app-count">${log.length}</span>
        </header>
        <div class="phone-alog-app-list">
          ${entries || empty}
        </div>
      </div>`;
  }

  function renderAlogApp() {
    if (phoneApp !== "alog") return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    const list = appShell.querySelector(".phone-alog-app-list");
    const scroll = list ? list.scrollTop : 0;
    appShell.innerHTML = alogAppMarkup();
    alogRenderSignature = alogSignature();
    if (typeof refreshIcons === "function") refreshIcons();
    const nextList = appShell.querySelector(".phone-alog-app-list");
    if (nextList) nextList.scrollTop = scroll;
  }

  function walletAppMarkup() {
    return `${appNavMarkup("Wallet")}
      <div class="phone-app-viewport phone-wallet-app" data-app="wallet" style="--phone-app-accent:#8f9c7d">
        <div class="phone-app-hero">
          ${appIconMarkup("wallet", "phone-app-hero-icon")}
          <span class="phone-app-eyebrow">MY BALANCES</span>
          <h2 class="phone-app-title">Two kinds of money</h2>
          <p class="phone-app-copy">AL tokens pay for thinking. aCash lives in its own account for decorating my room.</p>
          <span class="phone-app-chip"><i aria-hidden="true"></i><span data-wallet-chip>${escape(`${balanceText()} AL · ${cashText()} aCash`)}</span></span>
        </div>
        <div class="phone-wallet-balance-list">
          <div class="phone-app-wallet-readout">
            <span>Token balance</span>
            <strong class="phone-app-wallet-value" data-wallet-token>${escape(balanceText())}</strong>
            <small>AL</small>
          </div>
          <div class="phone-app-wallet-readout phone-cash-readout">
            <span>aCash balance</span>
            <strong class="phone-app-wallet-value phone-cash-value" data-wallet-cash>${escape(cashText())}</strong>
            <small>aCash</small>
          </div>
        </div>
        <div class="phone-app-state">
          <span class="phone-app-state-dot" aria-hidden="true"></span>
          <span class="phone-app-state-copy">
            <strong>Separate accounts</strong>
            <small>aCash is only spent on aKea furniture and decor. Token billing never touches this balance.</small>
          </span>
        </div>
        <p class="phone-app-foot">AL pays for thinking · aCash pays for aKea</p>
      </div>`;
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
    const chips = [["all", "All"], ["rug", "Rugs"], ["light", "Lights"], ["furniture", "Furniture"], ["decor", "Decor & plants"]];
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
    const image = root.querySelector(`[data-akea-preview="${escape(detail.id)}"]`);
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
    "alog", "abounty", "adate", "album", "andiework", "acall", "aemail", "x", "wallet",
  ];
  const ASTORE_APP_CATEGORIES = {
    akea: "Home & Living", alog: "Everyday", abounty: "Work", adate: "Everyday",
    album: "Everyday", andiework: "Work", acall: "Everyday", aemail: "Social",
    x: "Social", wallet: "Utilities",
  };
  const ASTORE_APP_CATALOG = [
    {
      id: "akea-app", name: "aKea", kind: "store", app: "akea",
      category: "Home & Living",
      desc: "Furniture, plants, rugs, and lights for my room.",
      palette: { primary: "#1f5fbf", accent: "#78a9ff" },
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
    ["updates", "Updates", "refresh-cw"],
    ["owned", "Owned", "package"],
    ["search", "Search", "search"],
  ];
  const ASTORE_APP_CHIPS = [
    ["all", "All"], ["home", "Home & Living"], ["everyday", "Everyday"],
    ["social", "Social"], ["work", "Work"], ["utilities", "Utilities"],
  ];

  function astoreApps() {
    return ASTORE_APP_CATALOG;
  }

  function astoreFind(id) {
    return astoreApps().find((item) => item.id === id) || null;
  }

  function astoreAppStatus(item) {
    if (!item) return "available";
    if (item.kind === "builtin") return "builtin";
    return isInstalled(item.app) ? "installed" : "available";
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
        home: "Home & Living", everyday: "Everyday", social: "Social",
        work: "Work", utilities: "Utilities",
      }[category];
      if (wanted && item.category !== wanted) return false;
      return astoreSearchable(`${item.name} ${item.desc} ${item.category} app`, query);
    });
  }

  function astoreAppPill(item) {
    const status = astoreAppStatus(item);
    if (status === "installed") {
      return `<button class="astore-pill is-open" type="button" data-phone-app="${escape(item.app)}">OPEN</button>`;
    }
    if (status === "builtin") {
      return `<button class="astore-pill is-builtin" type="button" data-phone-app="${escape(item.app)}">OPEN</button>`;
    }
    return `<button class="astore-pill" type="button" data-astore-install="${escape(item.app)}">GET</button>`;
  }

  function astoreIconMarkup(item, extra) {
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
    const titles = { today: "Today", apps: "Apps", updates: "Updates", owned: "Owned", search: "Search" };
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
      <div class="astore-hero-art" aria-hidden="true"><span></span>${lucide(APPS[item.app]?.icon || "app-window")}</div>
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
    const statusText = status === "builtin" ? "Built in" : status === "installed" ? "Installed" : "Free";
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
    const hero = apps.find((item) => item.id === "akea-app") || apps[0];
    const picks = apps.filter((item) => item.id !== hero?.id).slice(0, 6);
    return `${hero ? astoreHeroMarkup(hero) : astoreEmptyMarkup("store", "No apps yet", "The catalog is empty right now.")}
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
    return `<div class="astore-owned-summary astore-updates-summary"><strong>${installed.length}</strong><span>apps installed</span><small>Everything on my phone is on its latest version.</small></div>
      ${astoreEmptyMarkup("circle-check", "All caught up", "There are no updates waiting. New app versions will appear here.")}
      ${installed.length ? `<section class="astore-section">${astoreSectionHeadMarkup("Up to date", `${installed.length} checked`)}<div class="astore-list">${installed.map((item) => `<article class="astore-row" data-phone-app="${escape(item.app)}" role="button" tabindex="0">
        ${astoreIconMarkup(item)}
        <span class="astore-row-copy"><strong>${escape(item.name)}</strong><small>Latest version installed</small><em>${escape(item.category)}</em></span>
        <span class="astore-pill is-owned">${lucide("check")}UP TO DATE</span>
      </article>`).join("")}</div></section>` : ""}`;
  }


  function astoreOwnedMarkup() {
    const installed = astoreInstalledApps();
    if (!installed.length) {
      return `<div class="astore-owned-summary"><strong>0</strong><span>apps owned</span><small>My app store starts empty. Apps I install will be listed here.</small></div>
        ${astoreEmptyMarkup("package", "Nothing owned yet", "Browse Today or Apps and install something for my phone.")}
        <button class="astore-browse-button" type="button" data-astore-tab="apps">Browse Apps</button>`;
    }
    return `<div class="astore-owned-summary"><strong>${installed.length}</strong><span>apps owned</span><small>Apps installed from aStore and kept on my phone.</small></div>
      <section class="astore-section">${astoreSectionHeadMarkup("Installed apps", `${installed.length} owned`)}<div class="astore-list">${installed.map((item) => `<article class="astore-row" data-phone-app="${escape(item.app)}" role="button" tabindex="0">
        ${astoreIconMarkup(item)}
        <span class="astore-row-copy"><strong>${escape(item.name)}</strong><small>${escape(item.desc)}</small><em>${escape(item.category)} · Installed</em></span>
        <span class="astore-pill is-owned">${lucide("check")}INSTALLED</span>
      </article>`).join("")}</div></section>`;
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
    const statusText = status === "builtin" ? "Built in" : status === "installed" ? "Installed" : "Available";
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
            <span class="astore-sheet-art" aria-hidden="true">${lucide(APPS[item.app]?.icon || "app-window")}</span>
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
              <div><small>Type</small><strong>${item.kind === "builtin" ? "Built-in app" : "Store app"}</strong></div>
              <div><small>Category</small><strong>${escape(item.category)}</strong></div>
              <div><small>Status</small><strong>${escape(statusText)}</strong></div>
            </div>
            <div class="astore-sheet-note">${lucide("smartphone")}<span><strong>On ${escape(agentName())}'s phone</strong><small>${item.kind === "builtin" ? "This app is part of the phone and cannot be removed." : status === "installed" ? "Installed on my phone and ready to open." : "Free to install. It will appear on my home screen."}</small></span></div>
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
    ].join("|");
  }

  function renderAstoreApp(options = {}) {
    if (phoneApp !== "astore") return;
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
    if (!astoreFind(id)) return;
    astoreDetailId = id;
    renderAstoreApp();
  }

  function astoreCloseDetail() {
    if (!astoreDetailId) return;
    astoreDetailId = null;
    renderAstoreApp();
  }

  function astoreSelectTab(tab) {
    if (!ASTORE_TABS.some(([id]) => id === tab)) return;
    astoreTab = tab;
    astoreDetailId = null;
    renderAstoreApp({ toTop: true, focusSearch: tab === "search" });
  }

  function installApp(id) {
    if (id !== "akea" || isInstalled(id)) return;
    state.phoneWorkspace.installedApps = [...installedApps(), id];
    saveState();
    refreshHomeGrid();
    renderAstoreApp();
    if (typeof pushTrace === "function") {
      pushTrace({ kind: "phone", title: "aStore · Installed aKea", detail: "Added the room-shopping app to my home screen." });
    }
    if (typeof showToast === "function") showToast("aKea installed on my phone");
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
      : astoreTab === "updates" ? astoreUpdatesMarkup()
        : astoreTab === "owned" ? astoreOwnedMarkup()
          : astoreTab === "search" ? astoreSearchMarkup()
            : astoreTodayMarkup();
    const detail = astoreFind(astoreDetailId);
    return `${astoreNavMarkup()}
      <div class="phone-app-viewport astore-viewport" data-app="astore" style="--phone-app-accent:#e06a4c">
        ${astoreMastheadMarkup(astoreTab)}
        ${astoreSearchBarMarkup()}
        <div class="astore-body">${content}</div>
      </div>
      ${astoreTabbarMarkup()}
      ${detail ? astoreDetailMarkup(detail) : ""}`;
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

    const balance = balanceText();
    const walletBalance = root.querySelector(".phone-wallet-balance");
    if (walletBalance) walletBalance.textContent = balance;
    const widgetCash = root.querySelector("[data-wallet-widget-cash]");
    if (widgetCash) widgetCash.textContent = `${cashText()} aCash`;
    const walletButton = root.querySelector(".phone-wallet");
    if (walletButton) walletButton.setAttribute("aria-label", `Open wallet, ${balance} AL and ${cashText()} aCash available`);

    const parts = dateParts();
    root.querySelectorAll(".phone-cal-day").forEach((node) => { node.textContent = parts.day; });
    root.querySelectorAll(".phone-cal-date").forEach((node) => { node.textContent = parts.date; });

    if (phoneApp === "wallet") {
      const token = root.querySelector("[data-wallet-token]");
      if (token) token.textContent = balance;
      const cash = root.querySelector("[data-wallet-cash]");
      if (cash) cash.textContent = cashText();
      const chip = root.querySelector("[data-wallet-chip]");
      if (chip) chip.textContent = `${balance} AL · ${cashText()} aCash`;
    }
    if (phoneApp === "akea" && akeaSignature() !== akeaRenderSignature) {
      renderAkeaApp();
    }
    if (phoneApp === "astore" && astoreSignature() !== astoreRenderSignature) {
      renderAstoreApp();
    }
    if (phoneApp === "messages" && messagesSignature() !== messagesRenderSignature) {
      renderMessagesApp(messagesView);
    }
    if (phoneApp === "alog" && alogSignature() !== alogRenderSignature) {
      renderAlogApp();
    }
    if (phoneApp === "adate" && calendarSignature() !== calendarRenderSignature) {
      renderCalendarApp();
    }
    if (phoneApp === "album" && albumSignature() !== albumRenderSignature) {
      renderAlbumApp();
    }
  }

  function setHomeInert(value) {
    for (const selector of HOME_SECTIONS) {
      const section = document.querySelector(selector);
      if (section) section.toggleAttribute("inert", value);
    }
  }

  function mountHome() {
    root.innerHTML = `${homeMarkup()}<div class="phone-os-app" id="phone-app-shell" aria-hidden="true"></div>`;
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
    resetCalendarView();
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
    root.classList.remove("is-app");
    root.classList.add("is-open");
    window.dispatchEvent(new CustomEvent("aland:phone-visibility", { detail: { open: true } }));
    window.setTimeout(() => {
      if (phoneOpen) root.querySelector("[data-phone-exit]")?.focus({ preventScroll: true });
    }, reduceMotion ? 0 : 180);
  }

  function closePhone(fromHistory = false) {
    if (!phoneOpen) return;
    window.ALandRoom3D?.unmountItemPreview?.();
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
    calendarRenderSignature = "";
    aemailLoadToken += 1;
    aemailView = "list";
    aemailDrawerOpen = false;
    aemailSelectedId = null;
    aemailSelectedMessage = null;
    window.clearTimeout(aemailSearchTimer);
    if (document.activeElement && root.contains(document.activeElement) && typeof document.activeElement.blur === "function") {
      document.activeElement.blur();
    }
    root.classList.remove("is-open", "is-app");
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

  function openApp(id) {
    if (!phoneOpen || !APPS[id]) return;
    const appShell = root.querySelector("#phone-app-shell");
    if (!appShell) return;
    window.ALandRoom3D?.unmountItemPreview?.();
    phoneApp = id;
    closeAppMenu({ restoreFocus: false });
    messagesView = "list";
    messagesThreadId = null;
    messagesRenderSignature = "";
    alogRenderSignature = "";
    akeaRenderSignature = "";
    akeaDetailId = null;
    albumRenderSignature = "";
    calendarRenderSignature = "";
    if (id === "messages") {
      appShell.innerHTML = messagesShellMarkup("list");
      messagesRenderSignature = messagesSignature();
    } else if (id === "alog") {
      appShell.innerHTML = alogAppMarkup();
      alogRenderSignature = alogSignature();
    } else if (id === "wallet") {
      appShell.innerHTML = walletAppMarkup();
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
    } else if (id === "adate") {
      resetCalendarView();
      appShell.innerHTML = calendarAppMarkup();
      calendarRenderSignature = calendarSignature();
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
    } else {
      appShell.innerHTML = appViewMarkup(id);
    }
    appShell.setAttribute("aria-hidden", "false");
    root.querySelector(".phone-os-top")?.setAttribute("inert", "");
    root.querySelector(".phone-os-home")?.setAttribute("inert", "");
    root.classList.add("is-app");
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
    calendarRenderSignature = "";
    aemailLoadToken += 1;
    aemailView = "list";
    aemailDrawerOpen = false;
    aemailSelectedId = null;
    aemailSelectedMessage = null;
    window.clearTimeout(aemailSearchTimer);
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


  root.addEventListener("pointerdown", (event) => {
    if (!phoneOpen || phoneApp) return;
    if (typeof event.button === "number" && event.button !== 0) return;
    const tile = event.target.closest(".phone-app[data-phone-app]");
    if (!tile) return;
    const id = tile.dataset.phoneApp;
    if (!canUninstallApp(id)) return;
    window.clearTimeout(appLongPressTimer);
    appPressStart = { x: event.clientX, y: event.clientY, id, tile };
    tile.classList.add("is-pressing");
    appLongPressTimer = window.setTimeout(() => {
      appLongPressTimer = 0;
      const press = appPressStart;
      appPressStart = null;
      if (!press || !phoneOpen || phoneApp) return;
      press.tile.classList.remove("is-pressing");
      suppressAppOpenClick = true;
      if (typeof navigator.vibrate === "function") navigator.vibrate(8);
      showAppMenu(press.id, press.tile);
    }, 500);
  });

  root.addEventListener("pointermove", (event) => {
    if (!appLongPressTimer || !appPressStart) return;
    if (Math.hypot(event.clientX - appPressStart.x, event.clientY - appPressStart.y) > 10) {
      window.clearTimeout(appLongPressTimer);
      appLongPressTimer = 0;
      appPressStart.tile.classList.remove("is-pressing");
      appPressStart = null;
    }
  });

  function cancelAppLongPress() {
    window.clearTimeout(appLongPressTimer);
    appLongPressTimer = 0;
    if (appPressStart) appPressStart.tile.classList.remove("is-pressing");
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
      if (typeof showToast === "function") showToast("Recent conversations from my own phone will appear here.");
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
      installApp(astoreInstall.dataset.astoreInstall);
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
    const astorePhoneOpen = event.target.closest("[data-astore-item] [data-phone-app]");
    if (astorePhoneOpen) {
      openApp(astorePhoneOpen.dataset.phoneApp);
      return;
    }
    const astoreItem = event.target.closest("[data-astore-item]");
    if (astoreItem) {
      astoreOpenItem(astoreItem.dataset.astoreItem);
      return;
    }
    const installTarget = event.target.closest("[data-phone-install]");
    if (installTarget) {
      installApp(installTarget.dataset.phoneInstall);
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
    const appTarget = event.target.closest("[data-phone-app]");
    if (appTarget) {
      if (appMenuState) return;
      if (suppressAppOpenClick) {
        suppressAppOpenClick = false;
        event.preventDefault();
        return;
      }
      openApp(appTarget.dataset.phoneApp);
    }
  });

  root.addEventListener("input", (event) => {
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
    if (event.key !== "Escape" || !phoneOpen) return;
    if (document.querySelector("[data-topup-card]")) return;
    event.preventDefault();
    event.stopPropagation();
    if (appMenuState) {
      closeAppMenu();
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

  window.ALandPhone = {
    open,
    close: () => closePhone(false),
    openApp,
    closeApp,
    refresh,
    isOpen: () => phoneOpen,
    currentApp: () => phoneApp,
  };

  // Older cached app shells may not include akea.js in index.html. Load it as
  // soon as the phone shell boots so the shop is ready before it is opened.
  if (!akeaCatalogReady()) ensureAkeaLoaded();

  // Build the phone lazily on first open. Keeping the hidden OS out of the
  // initial paint avoids creating a full-screen compositing tree alongside the
  // WebGL room before the 3D scene has initialized.
})();

