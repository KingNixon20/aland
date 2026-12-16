const STORAGE_KEY = "aland.state.v1";
// State cache is per-account so one browser profile can hold several users
// without one person's Album, wallpaper, or messages appearing in another's.
function stateStorageKey(userId) {
  const id = String(userId || "").trim();
  return id && id !== "default" ? `${STORAGE_KEY}:${id}` : STORAGE_KEY;
}
const TRACE_LIMIT = 200;
const TOPUP_COOLDOWN_MS = 120000;
const TRACE_KINDS = ["heartbeat", "provider", "response", "tool", "wallet", "chat", "activity", "system", "error"];
const AGENT_NOTE_KINDS = ["browse", "meeting", "discovery", "promise", "action", "other"];
// Kept before loadState(): it normalizes saved wallpaper and album data at boot.
const WALLPAPER_PRESETS = Object.freeze(["sand", "dusk", "meadow", "midnight"]);
// The Album keeps the newest ALBUM_PHOTO_LIMIT photos within ALBUM_DATA_LIMIT
// characters of image data; anything older rolls off when a new photo lands.
const ALBUM_PHOTO_LIMIT = 100;
const ALBUM_DATA_LIMIT = 15000000;

/**
 * Mirrors the Home Visit schema. Visit notes live only in `state.visitMessages`
 * and never in `state.inbox` or `state.phoneWorkspace`.
 *
 * @typedef {"LEFT_WHILE_RESTING"|"QUEUED"|"READ"|"REPLIED"} VisitMessageStatus
 * @typedef {"ASLEEP"|"AWAKE"|"DEEP_SLEEP"} RoomState
 * @typedef {{ type: "note_tag"|"gift_attempt", label: string }} VisitAttachment
 * @typedef {Object} VisitMessage
 * @property {string} id
 * @property {"user"|"agent"} sender
 * @property {string} text
 * @property {string} createdAt
 * @property {VisitMessageStatus} status
 * @property {RoomState} roomStateAtSend
 * @property {VisitAttachment} [attachment]
 * @property {string} [handledAt] processed during a heartbeat tick
 * @property {string} [readAt] marked READ during a heartbeat tick
 * @property {string} [replyTo] id of the visit note an agent reply answers
 * @property {number} [retryAt] next retry after a provider error
 * @property {number} [attempts] provider attempts so far
 * @property {number} [retryCount] automatic retries used for this note (max 1);
 *   a note is claimed (readAt set) when a turn starts, so a failed turn is
 *   retried at most once instead of replayed as a fresh unread message
 * @property {boolean} [unread] true while an agent message is unseen, or while a
 *   user message is still waiting for the agent's reply
 */

// Room states shared by the visit interface and the autonomy loop.
const ROOM_STATES = {
  AWAKE: { label: "Awake", short: "Awake", glyph: "sun", copy: "The window is bright. {name} is up and about." },
  ASLEEP: { label: "Asleep", short: "Asleep", glyph: "moon", copy: "The blinds are down. {name} is asleep in the quiet." },
  DEEP_SLEEP: { label: "Deep sleep", short: "Deep sleep", glyph: "cloud-moon", copy: "{name} is deep in sleep, sorting the day into memory." },
};

// Whole-skin themes for the messaging panels only (chat screen, long-press
// menu, home message bar). The rest of the webapp never changes with these.
const CHAT_THEMES = [
  { id: "nova", label: "Nova", blurb: "Purple nebula glass, star dust and glowing gradient bubbles — a spacey midnight feel." },
  { id: "win95", label: "95", blurb: "Teal desktop, navy title bar, grey chrome and hard bevels — a crisp 1995 window." },
  { id: "wxp", label: "Wxp", blurb: "Luna blue chrome, bliss-green hills and glossy XP buttons — a 2001 desktop chat." },
  { id: "vista", label: "Vista", blurb: "Aero glass over an aurora sky — glossy translucent panels and highlights." },
  { id: "w10", label: "W10", blurb: "Flat Fluent chrome, sharp edges and one accent blue — a clean Windows 10 panel." },
  { id: "apple", label: "Apple", blurb: "iOS Messages: clean white air, one strong blue, soft rounded bubbles." },
  { id: "andy", label: "Andy", blurb: "Holo-era Android Messaging: grey canvas, green outgoing bubbles and Roboto chrome." },
];
const VISIT_STATUSES = ["LEFT_WHILE_RESTING", "QUEUED", "READ", "REPLIED"];
const CHAT_STATUSES = ["QUEUED", "SENT", "READ", "REPLIED"];
const PHONE_THREAD_ROLES = ["USER", "NPC", "AGENT", "CLIENT"];
const PHONE_THREAD_SENDERS = ["AGENT", "CONTACT"];
const VISIT_STATUS_META = {
  LEFT_WHILE_RESTING: { label: "Left while resting", hint: "Waiting for next heartbeat", tone: "resting" },
  QUEUED: { label: "Waiting for next heartbeat", hint: "Queued for the autonomy loop", tone: "queued" },
  READ: { label: "Read", hint: "", tone: "read" },
  REPLIED: { label: "Replied", hint: "", tone: "replied" },
};

const DEFAULT_STATE = {
  userId: "default",
  threadId: "default",
  agent: {
    name: "ALander",
    level: 0,
    xp: 0,
    xpToNextLevel: 100,
    status: "ASLEEP",
    walletBalance: 0,
    cashBalance: 0,
    currentGoal: null,
    goals: [],
    talents: [],
    collections: [],
    traits: [],
    profileSvg: "",
    profileSvgDataUri: "",
    firstWakeProfileDone: false,
    decor: { theme: "default_charcoal", items: [] },
    lastActiveAt: null,
    lastConsolidationAt: null,
    lastConsolidationSignature: "",
    lastOutreachPromptAt: null,
    outreachCount: 0,
    lastProactiveAt: null,
    remindedTopics: {},
    systemPrompt: "",
    systemPromptSentAt: null,
    systemPromptSignature: "",
    conversationSummary: null,
    inactivitySleepMin: 20,
    inactivityDeepSleepMin: 60,
    autoWakeHour: 8,
  },
  heartbeat: {
    paused: false,
    intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 },
    lastTickAt: null,
    nextTickAt: null,
    lastTickState: null,
    tickCount: 0,
    skippedTicks: 0,
    lastError: "",
    lastConsolidationAt: null,
    lastAmbientAt: null,
  },
  aLog: [],
  agentNotes: [],
  abayOrders: [],
  traceLog: [],
  billing: { totalTokens: 0, totalSpent: 0, calls: 0, cachedTokens: 0, uncachedPromptTokens: 0, accounting: "provider" },
  inbox: [],
  memories: [],
  visitMessages: [],
  messages: [],
  codeChat: [],
  room: null,
  phoneWorkspace: { notes: [], drafts: [], contacts: [], messagesThreads: [], messagesReadAt: {}, calendarEvents: [], liveState: "", liveStateUpdatedAt: null, installedApps: [], akeaPurchases: [], akeaOwned: [], akeaPlacements: [], astoreProducts: [], wallpaper: { kind: "preset", preset: "sand", at: null }, albumPhotos: [] },
  preferences: { widgetVisible: true, ambientSound: false, theme: "dark", chatTheme: "apple" },
  customTools: [],
  achievements: {
    unlocked: {},
    stats: { toolCalls: 0, deliveredOrders: 0, socialPosts: 0, deepSleeps: 0 },
  },
};

// Start from defaults; auth.js hydrates the signed-in account's cache next.
// Never read the shared/unscoped cache here — it may belong to another user.
let state = cloneDefault();
window.ALandMCP?.setCustomTools?.(state.customTools || []);
let toastTimer;
let microphoneStream;
let audioContext;
let phoneTab = "notes";
let customToolsEditingId = "";

// Home visit UI state (kept out of the saved schema, apart from the messages themselves).
let visitDraft = "";
let visitDraftAttachment = null;
let visitPopoverPane = "menu";
let visitSheetOpen = false;
let visitRenderedIds = new Set();
let visitStreamSignature = null;

function cloneDefault() {
  const next = JSON.parse(JSON.stringify(DEFAULT_STATE));
  const schema = window.ALandRoomSchema;
  next.room = schema ? schema.createInitialRoom() : { moodLighting: "REST_DIM", lampOn: true, wallColor: "#222227", floorColor: "#141417", floorTexture: "POLISHED", lightColor: "#ffd29d", ambientColor: null, items: [] };
  return next;
}

function statusForRoomState(roomState) {
  return roomState === "AWAKE" ? "QUEUED" : "LEFT_WHILE_RESTING";
}

function roomStateOf() {
  const status = state.agent.status;
  if (ROOM_STATES[status]) return status;
  return window.ALandLifecycle?.normalizeState(status) || "ASLEEP";
}

function roomCopy(room) {
  return String(room.copy).replace("{name}", state.agent.name);
}

function normalizeVisitMessage(message, index) {
  const sender = message?.sender === "agent" ? "agent" : "user";
  const requestedRoomState = message?.roomStateAtSend;
  const roomStateAtSend = ROOM_STATES[requestedRoomState]
    ? requestedRoomState
    : (window.ALandLifecycle?.normalizeState(requestedRoomState) || "ASLEEP");
  const status = VISIT_STATUSES.includes(message?.status) ? message.status : statusForRoomState(roomStateAtSend);
  const normalized = {
    id: String(message?.id || `visit-${message?.createdAt || index}-${index}`),
    sender,
    text: sender === "agent"
      ? sanitizeUserFacingText(typeof message?.text === "string" ? message.text : "")
      : (typeof message?.text === "string" ? message.text : ""),
    createdAt: message?.createdAt || new Date().toISOString(),
    status,
    roomStateAtSend,
  };
  if (message?.attachment && typeof message.attachment === "object") {
    normalized.attachment = {
      type: message.attachment.type === "gift_attempt" ? "gift_attempt" : "note_tag",
      label: String(message.attachment.label || "A small tag"),
    };
  }
  for (const key of ["handledAt", "readAt", "replyTo", "retryAt", "attempts", "retryCount"]) {
    if (message?.[key] !== undefined && message[key] !== null) normalized[key] = message[key];
  }
  return normalized;
}

function chatMessageId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeToolArgs(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw).slice(0, 12)) {
    const name = String(key).slice(0, 40);
    if (value === null || value === undefined) out[name] = null;
    else if (typeof value === "number" || typeof value === "boolean") out[name] = value;
    else if (typeof value === "string") out[name] = value.slice(0, 400);
    else if (Array.isArray(value)) out[name] = value.slice(0, 10).map((entry) => (typeof entry === "string" ? entry.slice(0, 200) : entry));
    else out[name] = String(value).slice(0, 200);
  }
  return out;
}

// Workspace-relative file paths only: no leading slash, no "..", no empty or
// dot segments. Chat file chips carry one of these and open the Code tab on it.
function normalizeCodeWorkspacePath(raw) {
  let text = String(raw == null ? "" : raw).trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!text || text.length > 200) return "";
  if (text.startsWith("/") || /[\u0000-\u001f]/.test(text)) return "";
  const segments = text.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return "";
  return text;
}

function normalizeChatAttachment(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.type === "file") {
    const rawPaths = Array.isArray(raw.paths) ? raw.paths : (raw.path ? [raw.path] : []);
    const paths = [];
    for (const entry of rawPaths.slice(0, 8)) {
      const path = normalizeCodeWorkspacePath(entry);
      if (path && !paths.includes(path)) paths.push(path);
    }
    if (!paths.length) return null;
    return { type: "file", paths, label: paths.length === 1 ? paths[0] : `${paths.length} files` };
  }
  if (raw.type === "image") {
    const url = typeof raw.url === "string" ? raw.url : "";
    if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(url) || url.length > 1600000) return null;
    const caption = typeof raw.caption === "string" ? raw.caption.trim().slice(0, 120) : "";
    return { type: "image", url, ...(caption ? { caption } : {}) };
  }
  if (raw.type === "video") {
    // Public https video links, YouTube/Vimeo watch URLs, or a local
    // /api/media/videos/… file the agent downloaded into the workspace.
    const url = typeof raw.url === "string" ? raw.url.trim() : "";
    if (!url || url.length > 1000) return null;
    const isLocal = /^\/api\/media\/videos\/[A-Za-z0-9._-]+$/.test(url);
    const isHttps = /^https:\/\//i.test(url);
    if (!isLocal && !isHttps) return null;
    const caption = typeof raw.caption === "string" ? raw.caption.trim().slice(0, 120) : "";
    return { type: "video", url, ...(caption ? { caption } : {}) };
  }
  if (raw.type === "download") {
    // Downloadable package shared in chat (create_zip shareUrl).
    const url = typeof raw.url === "string" ? raw.url.trim() : "";
    if (!url || url.length > 1000) return null;
    const isLocal = /^\/api\/media\/zips\/[A-Za-z0-9._-]+$/.test(url);
    const isHttps = /^https:\/\//i.test(url);
    if (!isLocal && !isHttps) return null;
    const name = typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim().slice(0, 120)
      : (url.split("/").pop() || "download.zip").slice(0, 120);
    const label = typeof raw.label === "string" && raw.label.trim()
      ? raw.label.trim().slice(0, 120)
      : name;
    const size = Number(raw.size);
    return {
      type: "download",
      url,
      name,
      label,
      ...(Number.isFinite(size) && size > 0 ? { size: Math.round(size) } : {}),
    };
  }
  if (raw.type === "captcha") {
    // A CAPTCHA/robot-check intervention request. The agent cannot clear this
    // one itself, so it asks the human with a distinct, prominent card.
    const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 80) : "";
    const kind = typeof raw.kind === "string" ? raw.kind.trim().slice(0, 40) : "";
    const url = typeof raw.url === "string" ? raw.url.trim().slice(0, 800) : "";
    const instructions = typeof raw.instructions === "string" ? raw.instructions.trim().slice(0, 600) : "";
    if (!label && !kind && !instructions) return null;
    return {
      type: "captcha",
      ...(kind ? { kind } : {}),
      ...(label ? { label } : {}),
      ...(url ? { url } : {}),
      ...(instructions ? { instructions } : {}),
    };
  }
  if (raw.type === "tool") {
    // A small, quiet indicator that the agent is running tools. Not a full
    // bubble — rendered as a subtle chip in chat. Optional `tools` carries the
    // name + arguments so the chip can expand into a readable receipt.
    const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 80) : "";
    if (!label) return null;
    const tools = [];
    if (Array.isArray(raw.tools)) {
      for (const entry of raw.tools.slice(0, 8)) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const name = typeof entry.name === "string" ? entry.name.trim().slice(0, 80) : "";
        if (!name) continue;
        const args = normalizeToolArgs(entry.args);
        tools.push({ name, args });
      }
    }
    return { type: "tool", label, ...(tools.length ? { tools } : {}) };
  }
  const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 80) : "";
  const caption = typeof raw.caption === "string" ? raw.caption.trim().slice(0, 120) : "";
  if (!label && !caption) return null;
  return { type: "card", label: label || caption, ...(caption && caption !== label ? { caption } : {}) };
}

function sanitizeUserFacingText(text) {
  const value = typeof text === "string" ? text : "";
  if (!value.trim()) return "";
  const guard = window.ALandTextGuard;
  return guard?.sanitizeUserFacingText ? guard.sanitizeUserFacingText(value) : value.trim();
}

function normalizeChatMessage(message, index) {
  if (!message || typeof message !== "object" || Array.isArray(message)) return null;
  const role = message.role === "agent" || message.role === "user" || message.role === "system" ? message.role : null;
  if (!role) return null;
  const rawText = typeof message.text === "string" ? message.text.trim().slice(0, 2000) : "";
  const text = role === "agent" || role === "system" ? sanitizeUserFacingText(rawText).slice(0, 2000) : rawText;
  const attachment = normalizeChatAttachment(message.attachment);
  if (!text && !attachment) return null;
  const createdAt = typeof message.createdAt === "string" && !Number.isNaN(Date.parse(message.createdAt))
    ? new Date(message.createdAt).toISOString()
    : new Date().toISOString();
  const status = CHAT_STATUSES.includes(message.status) ? message.status : "SENT";
  const normalized = {
    id: typeof message.id === "string" && message.id.trim() ? message.id.trim().slice(0, 80) : `chat-${createdAt}-${index}`,
    role,
    text,
    createdAt,
    status,
  };
  const normalizedRoomState = ROOM_STATES[message.roomStateAtSend]
    ? message.roomStateAtSend
    : window.ALandLifecycle?.normalizeState(message.roomStateAtSend);
  if (normalizedRoomState) normalized.roomStateAtSend = normalizedRoomState;
  if (message.quote && typeof message.quote === "object") {
    const quoteText = typeof message.quote.text === "string" ? message.quote.text.trim().slice(0, 280) : "";
    const quoteName = typeof message.quote.name === "string" ? message.quote.name.trim().slice(0, 40) : "";
    if (quoteText) normalized.quote = { text: quoteText, ...(quoteName ? { name: quoteName } : {}) };
  }
  if (attachment) normalized.attachment = attachment;
  for (const key of ["handledAt", "readAt", "replyTo", "retryAt", "attempts", "retryCount"]) {
    if (message[key] !== undefined && message[key] !== null) normalized[key] = message[key];
  }
  if (message.captchaCleared === true) {
    normalized.captchaCleared = true;
    if (typeof message.captchaClearedAt === "string" && !Number.isNaN(Date.parse(message.captchaClearedAt))) {
      normalized.captchaClearedAt = new Date(message.captchaClearedAt).toISOString();
    }
  }
  if (Number.isFinite(message.tokens) && message.tokenSource === "provider") {
    normalized.tokens = Math.max(0, Math.round(message.tokens));
    normalized.tokenSource = "provider";
  }
  if (typeof message.revealAt === "string" && !Number.isNaN(Date.parse(message.revealAt))) {
    normalized.revealAt = new Date(message.revealAt).toISOString();
  }
  if (message.unread === true) normalized.unread = true;
  if (Number.isFinite(message.cost)) normalized.cost = Math.max(0, Math.round(message.cost * 1000) / 1000);
  return normalized;
}

function chatMessageFromVisit(visit, index) {
  const status = visit.sender === "agent"
    ? "SENT"
    : visit.status === "REPLIED" ? "REPLIED" : visit.status === "READ" ? "READ" : visit.status === "QUEUED" || visit.status === "LEFT_WHILE_RESTING" ? "QUEUED" : "SENT";
  return normalizeChatMessage({
    id: visit.id,
    role: visit.sender === "agent" ? "agent" : "user",
    text: visit.text,
    createdAt: visit.createdAt,
    status,
    roomStateAtSend: visit.roomStateAtSend,
    ...(visit.attachment ? { attachment: { type: "card", label: visit.attachment.label } } : {}),
    ...(visit.replyTo ? { replyTo: visit.replyTo } : {}),
    ...(visit.handledAt ? { handledAt: visit.handledAt } : {}),
    ...(visit.readAt ? { readAt: visit.readAt } : {}),
    ...(visit.retryAt ? { retryAt: visit.retryAt } : {}),
    ...(visit.attempts ? { attempts: visit.attempts } : {}),
  }, index);
}


function normalizePhoneThreadMessage(message, index) {
  if (!message || typeof message !== "object" || Array.isArray(message)) return null;
  const text = typeof message.text === "string" ? message.text.trim().slice(0, 2000) : "";
  if (!text) return null;
  const parsed = typeof message.timestamp === "string" ? Date.parse(message.timestamp) : NaN;
  const timestamp = Number.isNaN(parsed) ? new Date().toISOString() : new Date(parsed).toISOString();
  return {
    id: typeof message.id === "string" && message.id.trim() ? message.id.trim().slice(0, 80) : `phone-msg-${timestamp}-${index}`,
    sender: PHONE_THREAD_SENDERS.includes(message.sender) ? message.sender : "CONTACT",
    text,
    timestamp,
  };
}

function normalizePhoneThread(thread, index) {
  if (!thread || typeof thread !== "object" || Array.isArray(thread)) return null;
  const now = new Date().toISOString();
  const id = typeof thread.id === "string" && thread.id.trim()
    ? thread.id.trim().slice(0, 80)
    : `phone-thread-${now}-${index}`;
  const contactName = typeof thread.contactName === "string" && thread.contactName.trim()
    ? thread.contactName.trim().slice(0, 80)
    : "Unknown contact";
  const contactId = typeof thread.contactId === "string" && thread.contactId.trim()
    ? thread.contactId.trim().slice(0, 80)
    : `contact-${index}`;
  const parsed = typeof thread.updatedAt === "string" ? Date.parse(thread.updatedAt) : NaN;
  const updatedAt = Number.isNaN(parsed) ? now : new Date(parsed).toISOString();
  const messages = Array.isArray(thread.messages)
    ? thread.messages.map(normalizePhoneThreadMessage).filter(Boolean)
    : [];
  const last = messages[messages.length - 1];
  const preview = typeof thread.lastMessagePreview === "string" && thread.lastMessagePreview.trim()
    ? thread.lastMessagePreview.trim().slice(0, 240)
    : (last?.text || "");
  const normalized = {
    id,
    contactId,
    contactName,
    contactRole: PHONE_THREAD_ROLES.includes(thread.contactRole) ? thread.contactRole : "NPC",
    lastMessagePreview: preview,
    updatedAt,
    unreadCount: Math.max(0, Math.min(9999, Math.round(Number(thread.unreadCount) || 0))),
    messages,
  };
  if (typeof thread.avatarUrl === "string" && thread.avatarUrl.trim()) {
    const avatar = thread.avatarUrl.trim();
    if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(avatar)) {
      if (avatar.length <= 1600000) normalized.avatarUrl = avatar;
    } else if (/^(\.{0,2}\/)/.test(avatar)) {
      normalized.avatarUrl = avatar.slice(0, 500);
    }
  }
  return normalized;
}

function migrateLegacyInbox(next) {
  const legacy = Array.isArray(next.inbox) ? next.inbox : [];
  const notes = legacy.filter((entry) => entry && (entry.text || entry.attachment));
  next.inbox = legacy.filter((entry) => !entry || (!entry.text && !entry.attachment));
  const migrated = [];
  notes.forEach((entry, index) => {
    const createdAt = entry.at || new Date().toISOString();
    const id = `legacy-visit-${createdAt}-${index}`;
    migrated.push(normalizeVisitMessage({
      id,
      sender: "user",
      text: entry.text ? String(entry.text) : "",
      createdAt,
      status: entry.reply ? "REPLIED" : entry.handledAt ? "READ" : "QUEUED",
      roomStateAtSend: "AWAKE",
      handledAt: entry.handledAt,
      ...(entry.attachment ? { attachment: { type: "note_tag", label: String(entry.attachment) } } : {}),
    }, index));
    if (entry.reply) {
      migrated.push(normalizeVisitMessage({
        id: `${id}-reply`,
        sender: "agent",
        text: String(entry.reply),
        createdAt: entry.handledAt || entry.at || createdAt,
        status: "REPLIED",
        roomStateAtSend: "AWAKE",
        replyTo: id,
        handledAt: entry.handledAt,
      }, index + 0.5));
    }
  });
  next.visitMessages = [...(Array.isArray(next.visitMessages) ? next.visitMessages : []), ...migrated];
}

function normalizeMemoryList(list) {
  const lifecycle = window.ALandLifecycle;
  if (!Array.isArray(list)) return [];
  if (!lifecycle) return list.filter((entry) => entry && entry.text);
  return list.map((entry, index) => lifecycle.normalizeMemory(entry, index)).filter(Boolean);
}

function albumPhotoId() {
  return window.crypto?.randomUUID ? `photo-${window.crypto.randomUUID()}` : `photo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function isAlbumImageDataUrl(raw) {
  return /^data:image\/(png|jpe?g|webp|gif|svg\+xml)[;,]/i.test(String(raw || "").trim());
}

function normalizeAlbumPhotos(list) {
  if (!Array.isArray(list)) return [];
  return list.map((entry) => {
    if (!entry || typeof entry !== "object") return null;
    // Photos are either server files (referenced by name) or legacy inline
    // data URLs kept for entries saved before files existed. The state payload
    // only ever carries the file reference form.
    const rawFile = String(entry.file || "").trim();
    const file = rawFile && /^[A-Za-z0-9._-]+$/.test(rawFile) ? rawFile.slice(0, 120) : "";
    const dataUrl = typeof entry.dataUrl === "string" ? entry.dataUrl.trim() : "";
    if (!file && (!isAlbumImageDataUrl(dataUrl) || dataUrl.length > ALBUM_DATA_LIMIT)) return null;
    return {
      id: typeof entry.id === "string" && entry.id.trim() ? entry.id.trim().slice(0, 80) : albumPhotoId(),
      ...(file
        ? { file, src: `/api/images/${file}` }
        : { dataUrl }),
      title: typeof entry.title === "string" ? entry.title.trim().slice(0, 120) : "Saved photo",
      caption: typeof entry.caption === "string" ? entry.caption.trim().slice(0, 240) : "",
      sourceUrl: typeof entry.sourceUrl === "string" ? entry.sourceUrl.slice(0, 800) : "",
      at: typeof entry.at === "string" && !Number.isNaN(Date.parse(entry.at)) ? entry.at : new Date().toISOString(),
    };
  }).filter(Boolean);
}

function trimAlbumPhotos(photos) {
  const list = Array.isArray(photos) ? photos : [];
  const kept = [];
  let total = 0;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const photo = list[index];
    if (!photo || (!photo.dataUrl && !photo.file)) continue;
    if (kept.length >= ALBUM_PHOTO_LIMIT) break;
    // File-backed photos cost no state budget; only legacy inline bytes count.
    const weight = photo.dataUrl ? photo.dataUrl.length : 0;
    if (total + weight > ALBUM_DATA_LIMIT) continue;
    kept.unshift(photo);
    total += weight;
  }
  return kept;
}

function normalizeWallpaper(value, photos) {
  const list = Array.isArray(photos) ? photos : [];
  const at = typeof value?.at === "string" && !Number.isNaN(Date.parse(value.at)) ? value.at : null;
  if (value?.kind === "image" && typeof value.photoId === "string" && list.some((photo) => photo.id === value.photoId)) {
    return { kind: "image", photoId: value.photoId, at };
  }
  const preset = WALLPAPER_PRESETS.includes(value?.preset)
    ? value.preset
    : (WALLPAPER_PRESETS.includes(value?.presetId) ? value.presetId : "sand");
  return { kind: "preset", preset, at };
}

function compressWallpaperImage(dataUrl) {
  if (typeof document === "undefined" || typeof Image === "undefined") return Promise.resolve(dataUrl);
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      try {
        const scale = Math.min(1, 1440 / image.width, 2560 / image.height);
        const width = Math.max(1, Math.round(image.width * scale));
        const height = Math.max(1, Math.round(image.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        context.fillStyle = "#111";
        context.fillRect(0, 0, width, height);
        context.drawImage(image, 0, 0, width, height);
        let quality = 0.82;
        let output = canvas.toDataURL("image/jpeg", quality);
        while (output.length > 900000 && quality > 0.34) {
          quality -= 0.12;
          output = canvas.toDataURL("image/jpeg", quality);
        }
        resolve(output.length < dataUrl.length ? output : dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    image.onerror = () => resolve(dataUrl);
    image.src = dataUrl;
  });
}

// Persists client-only image bytes as a workspace/images file so the album can
// keep a reference instead of the base64 blob inside the state payload.
// Returns null when the server is unreachable so the caller can fall back to
// inline storage.
async function uploadAlbumImage(dataUrl) {
  try {
    const res = await fetch("/api/images", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dataUrl }),
    });
    if (!res.ok) return null;
    const payload = await res.json().catch(() => ({}));
    return payload && payload.ok && payload.file ? payload : null;
  } catch {
    return null;
  }
}

function reconcileAkeaState(target) {
  const workspace = target?.phoneWorkspace;
  if (!workspace) return;
  const purchases = Array.isArray(workspace.akeaPurchases) ? workspace.akeaPurchases : [];
  const roomIds = new Set((target.room?.items || []).map((item) => item.id));
  const known = (id) => !window.ALandAKea?.find || Boolean(window.ALandAKea.find(id));

  const owned = new Set();
  for (const id of Array.isArray(workspace.akeaOwned) ? workspace.akeaOwned : []) {
    if (typeof id === "string" && id.trim() && known(id)) owned.add(id);
  }
  for (const entry of purchases) {
    if (entry?.itemId && known(entry.itemId)) owned.add(entry.itemId);
  }

  const placements = [];
  const seen = new Set();
  for (const entry of Array.isArray(workspace.akeaPlacements) ? workspace.akeaPlacements : []) {
    if (!entry || typeof entry.itemId !== "string" || typeof entry.decorId !== "string") continue;
    if (!owned.has(entry.itemId) || !roomIds.has(entry.decorId) || seen.has(entry.itemId)) continue;
    placements.push({
      itemId: entry.itemId,
      decorId: entry.decorId,
      at: typeof entry.at === "string" && !Number.isNaN(Date.parse(entry.at)) ? entry.at : new Date().toISOString(),
    });
    seen.add(entry.itemId);
  }
  // Migrate older purchases that were auto-placed before decorate_room existed.
  for (const entry of purchases) {
    if (!entry?.itemId || !entry.decorId || !roomIds.has(entry.decorId) || seen.has(entry.itemId)) continue;
    if (!owned.has(entry.itemId)) continue;
    placements.push({ itemId: entry.itemId, decorId: entry.decorId, at: entry.at || new Date().toISOString() });
    seen.add(entry.itemId);
  }
  // Recover a missing placement link by matching agent-placed room items to the catalog.
  const store = window.ALandAKea;
  if (store?.find) {
    for (const roomItem of target.room?.items || []) {
      if (roomItem.placedBy !== "AGENT") continue;
      const catalogItem = store.find(roomItem.name);
      if (!catalogItem || !owned.has(catalogItem.id) || seen.has(catalogItem.id)) continue;
      placements.push({ itemId: catalogItem.id, decorId: roomItem.id, at: roomItem.createdAt || new Date().toISOString() });
      seen.add(catalogItem.id);
    }
  }

  workspace.akeaOwned = [...owned];
  workspace.akeaPlacements = placements;
}

function readCachedState(userId) {
  const wanted = String(userId || "").trim();
  if (!wanted || wanted === "default") return null;
  try {
    const raw = localStorage.getItem(stateStorageKey(wanted));
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return null;
    const cachedUser = String(saved.userId || "").trim();
    // A cache written for someone else — or with no owner — must never hydrate
    // this account. In-flight chats stay with their author.
    if (cachedUser !== wanted) return null;
    return saved;
  } catch {
    return null;
  }
}

function writeCachedState(userId, snapshot) {
  const wanted = String(userId || "").trim();
  if (!wanted || wanted === "default") return;
  try {
    localStorage.setItem(stateStorageKey(wanted), JSON.stringify(snapshot));
  } catch { /* cache only */ }
}

function clearCachedState(userId) {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  const wanted = String(userId || "").trim();
  if (wanted && wanted !== "default") {
    try { localStorage.removeItem(stateStorageKey(wanted)); } catch { /* ignore */ }
  }
}

function loadState(userIdHint) {
  try {
    const userId = String(userIdHint || window.__ALandAuthUser?.id || "").trim();
    const saved = readCachedState(userId);
    if (!saved) return cloneDefault();
    const defaults = cloneDefault();
    const lifecycle = window.ALandLifecycle;
    const next = {
      ...defaults,
      ...saved,
      agent: { ...defaults.agent, ...saved.agent, decor: { ...defaults.agent.decor, ...saved.agent?.decor } },
      heartbeat: {
        ...defaults.heartbeat,
        ...saved.heartbeat,
        intervalsSec: { ...defaults.heartbeat.intervalsSec, ...saved.heartbeat?.intervalsSec },
      },
      phoneWorkspace: { ...defaults.phoneWorkspace, ...saved.phoneWorkspace },
      preferences: { ...defaults.preferences, ...saved.preferences },
      aLog: Array.isArray(saved.aLog) ? saved.aLog : [],
      agentNotes: (Array.isArray(saved.agentNotes) ? saved.agentNotes : [])
        .filter((note) => note && typeof note.text === "string" && note.text.trim())
        .map((note, index) => ({
          id: typeof note.id === "string" && note.id.trim() ? note.id.trim().slice(0, 80) : `note-${index}`,
          text: note.text.trim().slice(0, 400),
          kind: AGENT_NOTE_KINDS.includes(note.kind) ? note.kind : "other",
          autonomous: note.autonomous === true,
          at: typeof note.at === "string" && !Number.isNaN(Date.parse(note.at)) ? note.at : new Date().toISOString(),
        }))
        .slice(-200),
      traceLog: Array.isArray(saved.traceLog)
        ? saved.traceLog.map((entry) => normalizeTraceEntry(entry)).filter(Boolean).slice(-TRACE_LIMIT)
        : [],
      billing: (() => {
        const savedBilling = saved.billing && typeof saved.billing === "object" && !Array.isArray(saved.billing) ? saved.billing : {};
        const providerAccounting = savedBilling.accounting === "provider";
        return {
          totalTokens: providerAccounting ? Math.max(0, Math.round(Number(savedBilling.totalTokens ?? defaults.billing.totalTokens) || 0)) : 0,
          totalSpent: providerAccounting ? Math.max(0, roundAL(savedBilling.totalSpent ?? defaults.billing.totalSpent)) : 0,
          calls: providerAccounting ? Math.max(0, Math.round(Number(savedBilling.calls ?? defaults.billing.calls) || 0)) : 0,
          cachedTokens: providerAccounting ? Math.max(0, Math.round(Number(savedBilling.cachedTokens ?? defaults.billing.cachedTokens) || 0)) : 0,
          uncachedPromptTokens: providerAccounting ? Math.max(0, Math.round(Number(savedBilling.uncachedPromptTokens ?? defaults.billing.uncachedPromptTokens) || 0)) : 0,
          accounting: "provider",
        };
      })(),
      inbox: Array.isArray(saved.inbox) ? saved.inbox : [],
      codeChat: (Array.isArray(saved.codeChat) ? saved.codeChat : [])
        .filter((entry) => entry && typeof entry === "object")
        .slice(-200),
      abayOrders: (Array.isArray(saved.abayOrders) ? saved.abayOrders : [])
        .filter((order) => order && typeof order === "object")
        .slice(-50),
      memories: normalizeMemoryList(saved.memories),
    };
    next.agent.status = lifecycle ? lifecycle.normalizeState(next.agent.status) : (ROOM_STATES[next.agent.status] ? next.agent.status : "ASLEEP");
    if (typeof next.userId !== "string" || !next.userId.trim()) next.userId = "default";
    if (typeof next.threadId !== "string" || !next.threadId.trim()) next.threadId = "default";
    if (next.preferences.theme !== "light" && next.preferences.theme !== "dark") next.preferences.theme = "dark";
    next.preferences.chatTheme = normalizeChatTheme(next.preferences.chatTheme);
    next.agent.cashBalance = Math.max(0, roundCash(next.agent.cashBalance));
    next.customTools = normalizeCustomToolList(saved.customTools);
    next.phoneWorkspace.installedApps = Array.isArray(next.phoneWorkspace.installedApps)
      ? [...new Set(next.phoneWorkspace.installedApps
        .filter((id) => typeof id === "string" && id.trim())
        .map((id) => id.trim().slice(0, 40))
        // Agent-created aStore apps are uninstalled by default. Product ids and
        // slugs must never linger in the home-screen install list.
        .filter((id) => !id.startsWith("product-") && id !== "product"))].slice(0, 12)
      : [];
    next.phoneWorkspace.akeaPurchases = Array.isArray(next.phoneWorkspace.akeaPurchases)
      ? next.phoneWorkspace.akeaPurchases
        .filter((entry) => entry && typeof entry === "object" && typeof entry.itemId === "string")
        .map((entry) => ({
          itemId: entry.itemId.slice(0, 60),
          name: typeof entry.name === "string" ? entry.name.slice(0, 60) : entry.itemId,
          price: Math.max(0, roundCash(entry.price)),
          decorId: typeof entry.decorId === "string" ? entry.decorId.slice(0, 80) : "",
          at: typeof entry.at === "string" && !Number.isNaN(Date.parse(entry.at)) ? entry.at : new Date().toISOString(),
        }))
        .slice(-50)
      : [];
    next.phoneWorkspace.astoreProducts = Array.isArray(next.phoneWorkspace.astoreProducts)
      ? next.phoneWorkspace.astoreProducts
        .filter((entry) => entry && typeof entry === "object" && typeof entry.title === "string")
        .map((entry) => ({
          id: typeof entry.id === "string" ? entry.id.slice(0, 100) : `product-${Math.random().toString(16).slice(2, 10)}`,
          slug: typeof entry.slug === "string" ? entry.slug.slice(0, 40) : "",
          title: entry.title.slice(0, 80),
          description: typeof entry.description === "string" ? entry.description.slice(0, 240) : "",
          category: typeof entry.category === "string" ? entry.category.slice(0, 30) : "Everyday",
          categoryKey: typeof entry.categoryKey === "string" ? entry.categoryKey.slice(0, 20) : "everyday",
          url: typeof entry.url === "string" ? entry.url.slice(0, 500) : "",
          priceAl: Math.max(0, roundAL(entry.priceAl)),
          iconSvg: typeof entry.iconSvg === "string" ? entry.iconSvg.slice(0, 40000) : "",
          iconSvgDataUri: (() => {
            if (typeof entry.iconSvgDataUri === "string" && entry.iconSvgDataUri.startsWith("data:image/svg+xml;utf8,")) {
              return entry.iconSvgDataUri.slice(0, 80000);
            }
            const svg = typeof entry.iconSvg === "string" ? entry.iconSvg.trim() : "";
            return svg.startsWith("<svg") && svg.endsWith("</svg>")
              ? `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
              : "";
          })(),
          palette: entry.palette && typeof entry.palette === "object" && !Array.isArray(entry.palette)
            ? {
              primary: typeof entry.palette.primary === "string" ? entry.palette.primary.slice(0, 24) : "#243447",
              accent: typeof entry.palette.accent === "string" ? entry.palette.accent.slice(0, 24) : "#9cc8ff",
            }
            : { primary: "#243447", accent: "#9cc8ff" },
          createdAt: typeof entry.createdAt === "string" && !Number.isNaN(Date.parse(entry.createdAt)) ? entry.createdAt : new Date().toISOString(),
        }))
        .slice(-24)
      : [];
    // Agent-created apps stay uninstalled: drop any product id/slug that
    // somehow landed in the home-screen install list.
    {
      const productIds = new Set(next.phoneWorkspace.astoreProducts.flatMap((entry) => [entry.id, entry.slug].filter(Boolean)));
      if (productIds.size) {
        next.phoneWorkspace.installedApps = next.phoneWorkspace.installedApps
          .filter((id) => !productIds.has(id) && !id.startsWith("product-"));
      }
    }
    next.phoneWorkspace.messagesThreads = Array.isArray(next.phoneWorkspace.messagesThreads)
      ? next.phoneWorkspace.messagesThreads.map(normalizePhoneThread).filter(Boolean)
      : [];
    const readMarks = next.phoneWorkspace.messagesReadAt;
    next.phoneWorkspace.messagesReadAt = {};
    if (readMarks && typeof readMarks === "object" && !Array.isArray(readMarks)) {
      for (const [threadId, readAt] of Object.entries(readMarks).slice(0, 60)) {
        if (typeof threadId === "string" && threadId.trim()
          && typeof readAt === "string" && !Number.isNaN(Date.parse(readAt))) {
          next.phoneWorkspace.messagesReadAt[threadId.trim().slice(0, 80)] = new Date(readAt).toISOString();
        }
      }
    }
    next.phoneWorkspace.calendarEvents = window.ALandCalendar
      ? window.ALandCalendar.normalizeEvents(next.phoneWorkspace.calendarEvents)
      : (Array.isArray(next.phoneWorkspace.calendarEvents) ? next.phoneWorkspace.calendarEvents : []);
    next.phoneWorkspace.albumPhotos = trimAlbumPhotos(normalizeAlbumPhotos(next.phoneWorkspace.albumPhotos));
    next.phoneWorkspace.wallpaper = normalizeWallpaper(next.phoneWorkspace.wallpaper, next.phoneWorkspace.albumPhotos);
    if (!next.phoneWorkspace.liveState) next.phoneWorkspace.liveState = "";
    if (!next.phoneWorkspace.liveStateUpdatedAt) next.phoneWorkspace.liveStateUpdatedAt = null;
    if (!Array.isArray(next.agent.talents)) next.agent.talents = [];
    if (!Array.isArray(next.agent.collections)) next.agent.collections = [];
    next.achievements = window.ALandAchievements
      ? window.ALandAchievements.normalize(saved.achievements)
      : (saved.achievements && typeof saved.achievements === "object" && !Array.isArray(saved.achievements)
        ? saved.achievements
        : { unlocked: {}, stats: {} });
    next.agent.traits = window.ALandTraits?.normalize
      ? window.ALandTraits.normalize(next.agent.traits)
      : (Array.isArray(next.agent.traits) ? next.agent.traits.slice(0, 4) : []);
    if (!next.agent.lastActiveAt) next.agent.lastActiveAt = null;
    if (!next.agent.lastConsolidationAt) next.agent.lastConsolidationAt = null;
    if (next.agent.firstWakeProfileDone !== true) next.agent.firstWakeProfileDone = false;
    if (typeof next.agent.lastConsolidationSignature !== "string") next.agent.lastConsolidationSignature = "";
    if (typeof next.agent.systemPromptSentAt !== "string" || Number.isNaN(Date.parse(next.agent.systemPromptSentAt))) {
      next.agent.systemPromptSentAt = null;
    }
    if (typeof next.agent.systemPromptSignature !== "string") next.agent.systemPromptSignature = "";
    if (typeof next.agent.systemPrompt !== "string") next.agent.systemPrompt = "";
    next.agent.systemPrompt = next.agent.systemPrompt.slice(0, 4000);
    const summary = next.agent.conversationSummary;
    if (!summary || typeof summary !== "object" || Array.isArray(summary) || typeof summary.text !== "string") {
      next.agent.conversationSummary = null;
    } else {
      next.agent.conversationSummary = {
        text: summary.text.slice(0, 1200),
        count: Math.max(0, Math.round(Number(summary.count) || 0)),
        // The signature identifies the exact turn range the summary covers.
        // Dropping it would make every reload look like an unsigned (stale)
        // summary and force an unnecessary rebuild.
        signature: typeof summary.signature === "string" ? summary.signature.slice(0, 120) : "",
        at: typeof summary.at === "string" && !Number.isNaN(Date.parse(summary.at)) ? summary.at : null,
      };
    }
    if (typeof next.agent.lastOutreachPromptAt !== "string" || Number.isNaN(Date.parse(next.agent.lastOutreachPromptAt))) {
      next.agent.lastOutreachPromptAt = null;
    }
    const reminded = next.agent.remindedTopics;
    next.agent.remindedTopics = {};
    if (reminded && typeof reminded === "object" && !Array.isArray(reminded)) {
      for (const [topic, at] of Object.entries(reminded).slice(0, 100)) {
        if (typeof topic === "string" && typeof at === "string" && !Number.isNaN(Date.parse(at))) {
          next.agent.remindedTopics[topic.slice(0, 80)] = at;
        }
      }
    }
    if (typeof next.agent.lastProactiveAt !== "string" || Number.isNaN(Date.parse(next.agent.lastProactiveAt))) {
      next.agent.lastProactiveAt = null;
    }
    // Goals: a list of durable objectives the agent works toward. Migrate a
    // legacy single currentGoal into the list so older state keeps working.
    const lifecycleMod = window.ALandLifecycle;
    if (lifecycleMod && typeof lifecycleMod.normalizeGoalList === "function") {
      const migrated = Array.isArray(saved.agent?.goals) && saved.agent.goals.length
        ? saved.agent.goals
        : (saved.agent?.currentGoal && saved.agent.currentGoal.title ? [saved.agent.currentGoal] : []);
      next.agent.goals = lifecycleMod.normalizeGoalList(migrated);
      const active = next.agent.goals.filter((goal) => goal.status === "active");
      next.agent.currentGoal = active.length ? active[active.length - 1] : null;
    } else if (!Array.isArray(next.agent.goals)) {
      next.agent.goals = [];
    }
    if (!Array.isArray(saved.visitMessages)) migrateLegacyInbox(next);
    next.visitMessages = (Array.isArray(next.visitMessages) ? next.visitMessages : [])
      .filter((message) => message && typeof message === "object")
      .map(normalizeVisitMessage);
    const legacyChat = next.visitMessages.map(chatMessageFromVisit).filter(Boolean);
    next.messages = Array.isArray(saved.messages)
      ? saved.messages.map(normalizeChatMessage).filter(Boolean)
      : legacyChat;
    const seenMessages = new Set();
    next.messages = next.messages.filter((message) => {
      if (seenMessages.has(message.id)) return false;
      seenMessages.add(message.id);
      return true;
    });
    next.visitMessages = [];
    const schema = window.ALandRoomSchema;
    next.room = schema
      ? schema.normalizeRoom(saved.room, { status: next.agent.status })
      : (saved.room || defaults.room);
    if (next.room && next.agent.status === "AWAKE") {
      next.room.lampOn = true;
    }
    reconcileAkeaState(next);
    return next;
  } catch {
    return cloneDefault();
  }
}

function saveState() {
  state.savedAt = Date.now();
  // localStorage is only the instant cache — sync.js keeps the durable copy on
  // the server. A full cache (the Album alone may hold many MB) must never
  // break a save or the turn that triggered it. The cache key is per-account.
  writeCachedState(state.userId, state);
  window.queueSync?.();
}

// ---- Live trace log ----
let logSheetOpen = false;
let topUpResolver = null;
let topUpPromise = null;
let topUpTimer = null;
let topUpCooldownUntil = 0;

function shortText(value, max) {
  const text = typeof value === "string" ? value : (value === undefined || value === null ? "" : String(value));
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function roundAL(value) {
  return Math.round((Number(value) || 0) * 1000) / 1000;
}

function roundCash(value) {
  return window.ALandAKea?.roundCash ? window.ALandAKea.roundCash(value) : Math.round((Number(value) || 0) * 100) / 100;
}

function formatCash(value) {
  return window.ALandAKea?.formatCash ? window.ALandAKea.formatCash(value) : String(roundCash(value));
}

function formatAL(value) {
  return window.ALandTokenizer?.formatAL ? window.ALandTokenizer.formatAL(value) : String(roundAL(value));
}

function normalizeTraceMeta(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const meta = {};
  for (const key of ["model", "system", "user", "response", "tool", "args", "result", "reason", "nextTickAt", "intervalSec", "url"]) {
    if (raw[key] === undefined || raw[key] === null) continue;
    let value;
    try {
      value = typeof raw[key] === "string" ? raw[key] : JSON.stringify(raw[key]);
    } catch {
      continue;
    }
    meta[key] = shortText(value, 900);
  }
  return Object.keys(meta).length ? meta : null;
}

function normalizeTraceEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const title = shortText(raw.title, 180).trim();
  if (!title) return null;
  const parsed = typeof raw.at === "string" ? Date.parse(raw.at) : NaN;
  const at = Number.isNaN(parsed) ? new Date().toISOString() : new Date(parsed).toISOString();
  const entry = {
    id: shortText(raw.id || `trace-${Date.parse(at)}-${Math.random().toString(36).slice(2, 8)}`, 90),
    at,
    kind: TRACE_KINDS.includes(raw.kind) ? raw.kind : "system",
    title,
  };
  if (raw.detail) entry.detail = shortText(raw.detail, 2400);
  if (raw.usageSource === "provider") {
    entry.usageSource = "provider";
    if (Number.isFinite(raw.tokens)) entry.tokens = Math.max(0, Math.round(raw.tokens));
  }
  if (Number.isFinite(raw.cost)) entry.cost = roundAL(raw.cost);
  if (Number.isFinite(raw.balance)) entry.balance = roundAL(raw.balance);
  const meta = normalizeTraceMeta(raw.meta);
  if (meta) entry.meta = meta;
  return entry;
}

function mergedLogEntries() {
  const traces = Array.isArray(state.traceLog) ? state.traceLog : [];
  const activity = (Array.isArray(state.aLog) ? state.aLog : [])
    .map((entry, index) => {
      if (!entry || !entry.summary) return null;
      const at = typeof entry.at === "string" && !Number.isNaN(Date.parse(entry.at))
        ? new Date(entry.at).toISOString()
        : new Date().toISOString();
      return {
        id: `activity-${Date.parse(at)}-${index}`,
        at,
        kind: "activity",
        icon: entry.icon || "notebook-pen",
        title: shortText(entry.summary, 240),
        ...(typeof entry.url === "string" && /^(https?:\/\/|\/apps\/)/.test(entry.url)
          ? { url: shortText(entry.url, 1000) }
          : {}),
      };
    })
    .filter(Boolean);
  return [...traces, ...activity]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 160);
}

function usageTotals() {
  let tokens = 0;
  let spent = 0;
  let calls = 0;
  for (const entry of Array.isArray(state.traceLog) ? state.traceLog : []) {
    if (entry.kind !== "wallet" || entry.usageSource !== "provider") continue;
    if (Number.isFinite(entry.tokens)) {
      tokens += entry.tokens;
      calls += 1;
    }
    if (Number.isFinite(entry.cost)) spent += entry.cost;
  }
  const billing = state.billing || {};
  const storedTokens = Math.max(0, Math.round(Number(billing.totalTokens) || 0));
  const storedSpent = Math.max(0, roundAL(billing.totalSpent));
  const storedCalls = Math.max(0, Math.round(Number(billing.calls) || 0));
  // Wallet trace entries are the live source; stored totals cover trimmed history.
  return {
    tokens: Math.max(tokens, storedTokens),
    spent: roundAL(Math.max(spent, storedSpent)),
    calls: Math.max(calls, storedCalls),
  };
}

function updateLogCard() {
  const latest = mergedLogEntries()[0];
  const last = document.querySelector("#log-last");
  if (last) last.textContent = latest?.title || "Waiting for the first heartbeat";
  const count = document.querySelector("#log-count");
  if (count) {
    const usage = usageTotals();
    const events = (state.traceLog?.length || 0) + (state.aLog?.length || 0);
    count.textContent = `${events} ${events === 1 ? "event" : "events"} · ${usage.tokens} provider tokens`;
  }
  const activityLabel = document.querySelector("#activity-label");
  if (activityLabel) activityLabel.textContent = state.aLog?.at(-1)?.summary || "No activity logs yet";
}

function pushTrace(entry) {
  const normalized = normalizeTraceEntry({ ...(entry || {}), at: entry?.at || new Date().toISOString() });
  if (!normalized) return null;
  state.traceLog.push(normalized);
  if (state.traceLog.length > TRACE_LIMIT) state.traceLog.splice(0, state.traceLog.length - TRACE_LIMIT);
  updateLogCard();
  if (logSheetOpen) refreshLogSheet();
  saveState();
  return normalized;
}

function clearTrace() {
  state.traceLog = [];
  state.aLog = [];
  saveState();
  updateLogCard();
  render();
  if (logSheetOpen) refreshLogSheet();
}

// ---- Token billing and wallet top-up ----
function walletLedgerRequest(entry) {
  if (typeof fetch !== "function" || !entry) return;
  try {
    fetch("/api/wallet/transactions", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(entry),
    }).then((response) => response.json().catch(() => ({})).then((payload) => {
      if (response.ok) {
        window.dispatchEvent(new CustomEvent("aland:wallet-updated", { detail: payload }));
      }
    })).catch(() => {});
  } catch (_) {
    // The wallet ledger is best-effort; local state still updates.
  }
}

function walletTopUpRequest(amount, reason) {
  if (typeof fetch !== "function") return;
  try {
    fetch("/api/wallet/topup", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        amount,
        unit: "al",
        title: "Token top-up",
        subtitle: reason || "Added provider token allowance",
      }),
    }).then((response) => response.json().catch(() => ({}))).then((payload) => {
      if (payload && payload.ok) {
        window.dispatchEvent(new CustomEvent("aland:wallet-updated", { detail: payload }));
      }
    }).catch(() => {});
  } catch (_) {
    // Ignore offline failures; the local top-up still stands.
  }
}

// Cached prompt tokens are billed at a fraction of the uncached rate.
const CACHED_TOKEN_RATE = 0.1;

function chargeTokens(tokens, meta) {
  const balance = Math.max(0, Number(state.agent.walletBalance) || 0);
  const reportedTotal = Math.max(0, Math.round(Number(tokens) || 0));
  // Only provider-reported usage may move the token counter or wallet.
  if (meta?.usageSource !== "provider" || reportedTotal <= 0) {
    return { tokens: 0, cost: 0, charged: 0, shortfall: 0, balance: roundAL(balance), billable: 0, cached: 0 };
  }
  const promptTokens = Math.min(reportedTotal, Math.max(0, Math.round(Number(meta.prompt) || 0)));
  const cached = Math.min(promptTokens, Math.max(0, Math.round(Number(meta.cached) || 0)));
  const completionTokens = Math.max(0, reportedTotal - promptTokens);
  // Providers discount cache hits heavily; charge the discounted equivalent.
  const billable = Math.max(0, Math.round(completionTokens + (promptTokens - cached) + cached * CACHED_TOKEN_RATE));
  let usage = window.ALandTokenizer?.chargeFor ? window.ALandTokenizer.chargeFor(billable, balance) : null;
  if (!usage) {
    const total = billable;
    const rate = Number(window.ALandTokenizer?.RATE_TOKENS_PER_AL) || 26000;
    const cost = roundAL(total / rate);
    const charged = Math.min(balance, cost);
    usage = { total, cost, charged, shortfall: roundAL(cost - charged), balance: roundAL(balance - charged) };
  }
  const total = usage.total;
  const charged = usage.charged;
  state.agent.walletBalance = usage.balance;
  state.billing.totalTokens = Math.max(0, Math.round(Number(state.billing.totalTokens) || 0)) + reportedTotal;
  state.billing.cachedTokens = Math.max(0, Math.round(Number(state.billing.cachedTokens) || 0)) + cached;
  state.billing.uncachedPromptTokens = Math.max(0, Math.round(Number(state.billing.uncachedPromptTokens) || 0)) + promptTokens - cached;
  state.billing.totalSpent = roundAL((Number(state.billing.totalSpent) || 0) + charged);
  state.billing.calls = Math.max(0, Math.round(Number(state.billing.calls) || 0)) + 1;
  const shortfall = Math.max(0, usage.shortfall);
  const rate = Number(window.ALandTokenizer?.RATE_TOKENS_PER_AL) || 26000;
  const eventLabel = String(meta?.event || "chat").trim() || "chat";
  const eventTitle = eventLabel.charAt(0).toUpperCase() + eventLabel.slice(1);
  const modelLabel = String(meta?.model || "Provider").trim() || "Provider";
  walletLedgerRequest({
    accountType: "tokens",
    direction: "debit",
    amount: billable,
    balanceAfter: Math.max(0, Math.round((Number(state.agent.walletBalance) || 0) * rate)),
    category: "llm_usage",
    title: `${eventTitle} compute`,
    subtitle: `${modelLabel} · ${cached} cached / ${Math.max(0, promptTokens - cached)} new prompt tokens`,
    referenceId: eventLabel.toLowerCase(),
    adjust: false,
  });
  pushTrace({
    kind: "wallet",
    title: `Charged ${formatAL(charged)} AL`,
    detail: `${reportedTotal} provider tokens (${cached} cached / ${Math.max(0, promptTokens - cached)} new prompt → ${billable} billable) at 1 AL per 26,000${shortfall ? ` · ${formatAL(shortfall)} AL unfunded` : ""}${meta?.reason ? ` · ${meta.reason}` : ""}`,
    tokens: reportedTotal,
    promptTokens,
    cachedTokens: cached,
    billableTokens: billable,
    usageSource: "provider",
    cost: charged,
    balance: state.agent.walletBalance,
  });
  render();
  refreshOpenWalletSheet();
  if (shortfall > 0) showToast("Wallet is empty. Top up to keep using the model.");
  return { tokens: reportedTotal, cost: usage.cost, charged, shortfall, balance: state.agent.walletBalance, billable, cached };
}

function topUpWallet(amount) {
  const value = roundAL(Number(amount));
  if (!Number.isFinite(value) || value <= 0) return false;
  state.agent.walletBalance = roundAL((Number(state.agent.walletBalance) || 0) + value);
  walletTopUpRequest(value, `+${formatAL(value)} AL of compute allowance`);
  pushTrace({
    kind: "wallet",
    title: `Topped up ${formatAL(value)} AL`,
    detail: `New balance ${formatAL(state.agent.walletBalance)} AL`,
    balance: state.agent.walletBalance,
  });
  render();
  refreshOpenWalletSheet();
  showToast(`${formatAL(value)} AL added to the wallet`);
  return true;
}

function refreshOpenWalletSheet() {
  const title = document.querySelector("#overlay-root .sheet-title");
  if (title && title.textContent === "Wallet history") showWallet();
}

function topUpMarkup(reason) {
  const balance = formatAL(state.agent.walletBalance);
  const empty = (Number(state.agent.walletBalance) || 0) <= 0;
  const copy = reason ? shortText(reason, 180) : "Your wallet is empty, so provider calls are paused.";
  return `<div class="topup-overlay" data-topup-dismiss>
    <section class="topup-dialog" role="dialog" aria-modal="true" aria-labelledby="topup-title" data-topup-card>
      <div class="topup-orbit"><span>${icon("wallet-cards")}</span></div>
      <span class="topup-eyebrow">${empty ? "WALLET EMPTY" : "TOP UP"}</span>
      <h2 id="topup-title">${empty ? `Keep ${escapeHTML(state.agent.name)} thinking?` : "Add AL to your wallet"}</h2>
      <p class="topup-copy">${escapeHTML(copy)} Every 26,000 provider-reported tokens costs 1 AL from your wallet.</p>
      <div class="topup-quick">${[5, 10, 25, 50].map((value) => `<button type="button" data-topup-amount="${value}">${value} AL</button>`).join("")}</div>
      <label class="topup-field">Custom amount<span class="topup-input-row"><input id="topup-amount" type="number" min="1" step="1" value="10" inputmode="numeric" /><span>AL</span></span></label>
      <div class="topup-actions">
        <button type="button" class="secondary-action" data-topup-cancel>Not now</button>
        <button type="button" class="primary-action" data-topup-confirm>${icon("plus")}Add AL</button>
      </div>
      <p class="topup-foot">Current balance: ${escapeHTML(balance)} AL</p>
    </section>
  </div>`;
}

function showTopUpDialog(reason) {
  if (topUpPromise) return topUpPromise;
  if (Date.now() < topUpCooldownUntil) return Promise.resolve(false);
  const root = document.querySelector("#topup-root");
  if (!root) return Promise.resolve(false);
  topUpPromise = new Promise((resolve) => { topUpResolver = resolve; });
  root.innerHTML = topUpMarkup(reason);
  refreshIcons();
  topUpTimer = window.setTimeout(() => closeTopUpDialog(false), 90000);
  const input = root.querySelector("#topup-amount");
  if (input) {
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        confirmTopUp();
      }
    });
    window.setTimeout(() => { input.focus({ preventScroll: true }); input.select(); }, 60);
  }
  return topUpPromise;
}

function closeTopUpDialog(confirmed) {
  const root = document.querySelector("#topup-root");
  if (root) root.innerHTML = "";
  if (topUpTimer) {
    clearTimeout(topUpTimer);
    topUpTimer = null;
  }
  const resolve = topUpResolver;
  topUpResolver = null;
  topUpPromise = null;
  if (!confirmed) topUpCooldownUntil = Date.now() + TOPUP_COOLDOWN_MS;
  if (resolve) resolve(Boolean(confirmed));
}

function confirmTopUp() {
  const input = document.querySelector("#topup-amount");
  const amount = Number(input?.value);
  if (!Number.isFinite(amount) || amount <= 0) {
    showToast("Enter a top-up amount");
    return;
  }
  topUpWallet(amount);
  closeTopUpDialog(true);
}

function requestTopUp(reason) {
  if ((Number(state.agent.walletBalance) || 0) > 0) return Promise.resolve(true);
  if (Date.now() < topUpCooldownUntil) return Promise.resolve(false);
  pushTrace({
    kind: "wallet",
    title: "Provider paused · wallet empty",
    detail: reason || "Top up AL to send the next request.",
  });
  return showTopUpDialog(reason);
}

window.ALandTrace = {
  push: pushTrace,
  log: pushTrace,
  changed() {
    updateLogCard();
    if (logSheetOpen) refreshLogSheet();
  },
  entries: () => state.traceLog,
  merged: mergedLogEntries,
  clear: clearTrace,
};

window.ALandBilling = {
  charge: chargeTokens,
  requestTopUp,
  topUp: topUpWallet,
  formatAL,
  balance: () => roundAL(state.agent.walletBalance),
};

async function redditHostRequest(path, options = {}) {
  if (typeof fetch !== "function") return { ok: false, error: "Reddit needs the ALand server" };
  try {
    const response = await fetch(path, {
      credentials: "same-origin",
      ...options,
      headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: payload.error || `Request failed (${response.status})` };
    return { ok: true, ...payload };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function githubHostRequest(path, options = {}) {
  if (typeof fetch !== "function") return { ok: false, error: "GitHub needs the ALand server" };
  try {
    const response = await fetch(path, {
      credentials: "same-origin",
      ...options,
      headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: payload.error || `Request failed (${response.status})` };
    if (payload.ok === false) return { ok: false, error: payload.error || "GitHub request failed" };
    return { ok: true, ...payload };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

function logRedditAction(summary, title) {
  state.aLog.push({ summary, icon: "message-circle", at: new Date().toISOString() });
  if (state.aLog.length > 200) state.aLog.splice(0, state.aLog.length - 200);
  saveState();
  if (title) pushTrace({ kind: "activity", title, detail: summary });
  window.ALandPhone?.refresh?.();
}

// Public bridge for the 3D renderer and the future autonomy tool loop.
function abayHostApply(payload) {
  const wallet = payload && payload.wallet;
  if (wallet) {
    const seller = Number(wallet.sellerBalance);
    const buyer = Number(wallet.buyerBalance);
    if (Number.isFinite(seller)) state.agent.cashBalance = roundCash(seller);
    if (Number.isFinite(buyer)) state.agent.cashBalance = roundCash(buyer);
  }
  if (payload && payload.ok) {
    saveState();
    render();
    refreshOpenWalletSheet();
    window.dispatchEvent(new CustomEvent("aland:wallet-updated", { detail: payload }));
  }
  return payload;
}

function abayHostNote(summary, icon = "tag") {
  if (!summary) return;
  state.aLog.push({ summary: String(summary).slice(0, 240), icon, at: new Date().toISOString() });
  if (state.aLog.length > 200) state.aLog.splice(0, state.aLog.length - 200);
  saveState();
  render();
  window.ALandPhone?.refresh?.();
}

async function abayHostRequest(path, method = "GET", body = null) {
  try {
    const response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body ? { "content-type": "application/json", "X-ALand-Agent": "1" } : { "X-ALand-Agent": "1" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      return { ok: false, error: payload.error || `aBay returned ${response.status}` };
    }
    abayHostApply(payload);
    window.dispatchEvent(new CustomEvent("aland:abay-updated", { detail: { path } }));
    return payload;
  } catch (error) {
    return { ok: false, error: error.message || "the aBay service is unreachable" };
  }
}

async function andieHostRequest(path, method = "GET", body = null) {
  try {
    const response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body ? { "content-type": "application/json", "X-ALand-Agent": "1" } : { "X-ALand-Agent": "1" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      return { ok: false, error: payload.error || `aNdieNetwork returned ${response.status}` };
    }
    window.dispatchEvent(new CustomEvent("aland:andie-updated", { detail: { path } }));
    return payload;
  } catch (error) {
    return { ok: false, error: error.message || "aNdieNetwork is unreachable" };
  }
}

async function agentNetworkRequest(path, method = "GET", body = null) {
  try {
    const response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body ? { "content-type": "application/json", "X-ALand-Agent": "1" } : { "X-ALand-Agent": "1" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      return { ok: false, error: payload.error || `Agent network returned ${response.status}` };
    }
    window.dispatchEvent(new CustomEvent("aland:agents-updated", { detail: { path } }));
    return payload;
  } catch (error) {
    return { ok: false, error: error.message || "the agent network is unreachable" };
  }
}

function astoreProductSlug(title) {
  const base = String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28) || "product";
  return `${base}-${Math.random().toString(16).slice(2, 6)}`;
}

function astoreProductFiles(product) {
  const esc = (value) => escapeHTML(String(value ?? ""));
  const palette = product.palette;
  const title = esc(product.title);
  const description = esc(product.description || "A small digital product made by your ALander.");
  const maker = esc(product.maker || "ALander");
  const category = esc(product.category);
  const iconSvg = typeof product.iconSvg === "string" ? product.iconSvg.trim() : "";
  const iconBlock = iconSvg
    ? `<img class="icon" src="icon.svg" alt="" width="64" height="64" />`
    : `<div class="orb" aria-hidden="true"></div>`;
  const index = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="product" style="--primary:${palette.primary};--accent:${palette.accent}">
    <header class="product-head">
      <span class="badge">${category}</span>
      <span class="maker">by ${maker}</span>
    </header>
    <section class="hero">
      ${iconBlock}
      <h1>${title}</h1>
      <p>${description}</p>
      <div class="actions">
        <button id="save" type="button">Save to shelf</button>
        <button id="demo" class="ghost" type="button">Try it</button>
      </div>
      <p id="status" class="status" role="status">Ready when you are.</p>
    </section>
    <section class="details">
      <article><span>Made for</span><strong>aStore</strong></article>
      <article><span>Format</span><strong>Digital</strong></article>
      <article><span>Price</span><strong>Free</strong></article>
    </section>
    <footer class="foot">Built by ${maker} inside ALand.</footer>
  </main>
  <script src="app.js"></script>
</body>
</html>
`;
  const styles = `:root { color-scheme: dark; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px;
  color: #f8f4ea; background: radial-gradient(circle at 18% 8%, var(--primary), #10151a 68%); }
.product { width: min(560px, 100%); padding: 22px; border: 1px solid #ffffff22; border-radius: 26px;
  background: linear-gradient(160deg, #ffffff10, #ffffff04); box-shadow: 0 30px 90px #0009; }
.product-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.badge { padding: 6px 10px; border-radius: 999px; background: var(--accent); color: #161c22;
  font-size: 11px; font-weight: 800; letter-spacing: .6px; text-transform: uppercase; }
.maker { color: #cdd6dd; font-size: 12px; font-weight: 600; }
.hero { position: relative; padding: 26px 0 8px; }
.orb { position: absolute; right: -30px; top: -20px; width: 150px; height: 150px; border-radius: 50%;
  background: radial-gradient(circle at 35% 30%, var(--accent), transparent 68%); opacity: .5; filter: blur(2px); }
.icon { position: absolute; right: -8px; top: -12px; width: 88px; height: 88px; border-radius: 22px;
  background: #ffffff12; padding: 10px; box-shadow: 0 12px 40px #0006; }
.hero h1 { position: relative; margin: 0 0 10px; font-size: clamp(30px, 7vw, 46px); line-height: 1.02; letter-spacing: -1.6px; }
.hero p { position: relative; margin: 0; max-width: 44ch; color: #c8d1d8; line-height: 1.6; }
.actions { display: flex; gap: 8px; margin-top: 20px; }
button { border: 0; border-radius: 999px; padding: 12px 20px; font: inherit; font-weight: 800;
  color: #141a20; background: var(--accent); cursor: pointer; }
button.ghost { color: #eef3f6; background: #ffffff16; border: 1px solid #ffffff24; }
.status { margin-top: 14px !important; min-height: 20px; font-size: 13px; color: var(--accent) !important; }
.details { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 18px; }
.details article { padding: 11px; border-radius: 14px; background: #ffffff0d; border: 1px solid #ffffff14; }
.details span { display: block; color: #9daab3; font-size: 10px; letter-spacing: .7px; text-transform: uppercase; }
.details strong { display: block; margin-top: 3px; font-size: 14px; }
.foot { margin-top: 18px; padding-top: 12px; border-top: 1px solid #ffffff14; color: #93a0a8; font-size: 11px; }
`;
  const script = `const save = document.getElementById("save");
const demo = document.getElementById("demo");
const status = document.getElementById("status");
let saved = false;
let tries = 0;
if (save) {
  save.addEventListener("click", () => {
    saved = !saved;
    save.textContent = saved ? "Saved to shelf" : "Save to shelf";
    status.textContent = saved ? "Added to your shelf." : "Removed from your shelf.";
  });
}
if (demo) {
  demo.addEventListener("click", () => {
    tries += 1;
    status.textContent = tries === 1 ? "That is the whole toy. Simple on purpose." : \`You tried it \${tries} times.\`;
  });
}
`;
  const files = {
    "index.html": index,
    "styles.css": styles,
    "app.js": script,
  };
  if (iconSvg) files["icon.svg"] = iconSvg;
  return files;
}

async function astoreProductRequest(path, body) {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    const error = new Error(payload.error || `aStore product publish failed (${response.status})`);
    error.payload = payload;
    throw error;
  }
  return payload;
}


window.ALandHost = {
  getState: () => state,
  setAgentStatus(next) {
    if (!state.agent || !next) return;
    const lifecycle = window.ALandLifecycle;
    const resolved = lifecycle ? lifecycle.normalizeState(next) : (ROOM_STATES[next] ? next : "ASLEEP");
    const changed = state.agent.status !== resolved;
    state.agent.status = resolved;
    // A wake is a user interaction: refresh the inactivity clock so the very
    // next heartbeat tick cannot immediately put the agent back to sleep.
    // (Auto-sleep ticks call this for AWAKE→sleep too, but those only run
    // when the clock is already stale, so the timestamp just re-stales it.)
    if (resolved === "AWAKE") state.agent.lastActiveAt = new Date().toISOString();
    if (state.room && window.ALandRoomSchema) {
      state.room.moodLighting = window.ALandRoomSchema.moodForStatus(resolved);
      // Being awake means the room is lived in: the lamp comes on.
      if (resolved === "AWAKE") state.room.lampOn = true;
    }
    if (changed) {
      pushTrace({ kind: "system", title: `State changed to ${resolved}`, detail: `Room lighting follows the ${resolved} state.` });
      // Persist and refresh the UI here so every caller — the manual Sleep/Wake
      // button and the automatic inactivity sleep/wake — updates the status
      // bubble and room immediately. Without this, an auto-sleep left the
      // header showing "is Awake" with a Sleep button while the agent slept.
      // Wrapped so a render hiccup can never break the heartbeat tick.
      try {
        saveState();
        render();
      } catch { /* the next commit() will refresh the UI */ }
    }
    // The heartbeat tick already applied an auto-sleep change itself; skip
    // the event so it cannot re-enter itself through aland:state-change.
    if (state._suppressStateEvent) {
      state._suppressStateEvent = false;
      return;
    }
    window.dispatchEvent(new CustomEvent("aland:state-change", { detail: { state: resolved } }));
  },
  setHeartbeatPaused(paused) {
    state.heartbeat = {
      ...(window.ALandLifecycle?.normalizeHeartbeat(state.heartbeat) || state.heartbeat || {}),
      paused: Boolean(paused),
    };
    saveState();
    render();
    window.dispatchEvent(new CustomEvent("aland:heartbeat-control", { detail: { paused: Boolean(paused) } }));
  },
  requestHeartbeat(delay = 0) {
    // Queue behind any in-flight turn instead of firing into the busy skip:
    // "Tick now" then runs the moment the turn releases the beat. The
    // autonomous beat itself is server-owned; kick the companion daemon too
    // so a tab-open wake still advances desire/social work without a tab.
    const hb = window.ALandHeartbeat;
    if (hb?.requestServerTick) {
      Promise.resolve(hb.requestServerTick()).catch(() => {});
    }
    if (hb?.requestWhenIdle) hb.requestWhenIdle(delay);
    else hb?.request?.(delay);
  },
  refreshUnread() {
    updateChatUnreadBadge();
  },
  commitRoom(room) {
    const schema = window.ALandRoomSchema;
    if (!schema) return null;
    state.room = schema.normalizeRoom(room, { status: state.agent.status });
    reconcileAkeaState(state);
    saveState();
    render();
    return state.room;
  },
  getAkeaState() {
    const store = window.ALandAKea;
    if (!store) return null;
    reconcileAkeaState(state);
    const owned = state.phoneWorkspace.akeaOwned || [];
    const placements = state.phoneWorkspace.akeaPlacements || [];
    const roomById = new Map((state.room?.items || []).map((item) => [item.id, item]));
    const placementFor = (itemId) => placements.find((entry) => entry.itemId === itemId) || null;
    return {
      currency: store.CURRENCY,
      balance: roundCash(state.agent.cashBalance),
      installed: (state.phoneWorkspace.installedApps || []).includes("akea"),
      items: store.catalog().map((item) => {
        const placement = placementFor(item.id);
        const placedItem = placement ? roomById.get(placement.decorId) : null;
        return {
          ...item,
          owned: owned.includes(item.id),
          placed: Boolean(placement),
          decorId: placement?.decorId || "",
          position: placedItem?.position || null,
          surface: placedItem?.surface || null,
        };
      }),
    };
  },
  buyAkeaItem(itemId) {
    const store = window.ALandAKea;
    if (!store) return { ok: false, error: "aKea is unavailable" };
    // The agent's MCP store tools can buy room items even before the optional
    // aKea browsing app is installed on the phone.
    reconcileAkeaState(state);
    const purchases = state.phoneWorkspace.akeaPurchases || [];
    const owned = state.phoneWorkspace.akeaOwned || [];
    const result = store.purchase(itemId, state.agent.cashBalance, { owned });
    if (!result.ok) return result;
    state.agent.cashBalance = result.balance;
    state.phoneWorkspace.akeaOwned = [...new Set([...owned, result.catalogId])];
    state.phoneWorkspace.akeaPurchases = [...purchases, {
      itemId: result.catalogId,
      name: result.item.name,
      price: result.price,
      at: new Date().toISOString(),
    }].slice(-50);
    walletLedgerRequest({
      accountType: "acash",
      direction: "debit",
      amount: result.price,
      balanceAfter: result.balance,
      category: "akea_purchase",
      title: `aKea — ${result.item.name}`,
      subtitle: "Room furniture & decor",
      referenceId: result.catalogId,
      adjust: true,
    });
    saveState();
    render();
    pushTrace({
      kind: "wallet",
      title: `aKea · Bought ${result.item.name}`,
      detail: `Paid ${formatCash(result.price)} aCash · ${formatCash(result.balance)} aCash left · owned, waiting to be placed`,
    });
    return result;
  },
  decorateAkeaItem(itemId, action, options) {
    const store = window.ALandAKea;
    if (!store) return { ok: false, error: "aKea is unavailable" };
    reconcileAkeaState(state);
    const settings = options && typeof options === "object" ? options : {};
    const owned = state.phoneWorkspace.akeaOwned || [];
    const placements = state.phoneWorkspace.akeaPlacements || [];
    const result = store.decorate(state.room, itemId, action, {
      owned,
      placements,
      status: state.agent.status,
      position: settings.position,
      rotation: settings.rotation,
      surface: settings.surface,
    });
    if (!result.ok) return result;
    state.room = result.room;
    if (result.action === "place" && result.placement) {
      state.phoneWorkspace.akeaPlacements = [
        ...placements.filter((entry) => entry.itemId !== result.catalogId),
        result.placement,
      ];
    } else if (result.action === "store") {
      state.phoneWorkspace.akeaPlacements = placements.filter((entry) => entry.itemId !== result.catalogId);
    }
    reconcileAkeaState(state);
    saveState();
    render();
    const verb = result.action === "place" ? "Placed" : result.action === "move" ? "Moved" : "Stored";
    pushTrace({
      kind: "activity",
      title: `aKea · ${verb} ${result.item.name}`,
      detail: result.action === "store" ? "Returned to my aKea inventory" : "Updated the room layout",
    });
    return result;
  },
  async setPhoneWallpaper(options = {}) {
    const settings = options && typeof options === "object" ? options : {};
    const preset = typeof settings.preset === "string" ? settings.preset.trim().toLowerCase() : "";
    const imageUrl = typeof settings.imageUrl === "string" ? settings.imageUrl.trim().slice(0, 800) : "";
    const searchQuery = typeof settings.searchQuery === "string" ? settings.searchQuery.trim().slice(0, 200) : "";
    const at = new Date().toISOString();

    if (preset) {
      if (!WALLPAPER_PRESETS.includes(preset)) {
        return { ok: false, error: `preset must be one of ${WALLPAPER_PRESETS.join(", ")}` };
      }
      state.phoneWorkspace.wallpaper = { kind: "preset", preset, at };
      saveState();
      render();
      window.ALandPhone?.refresh?.();
      pushTrace({ kind: "phone", title: `Phone · Wallpaper set to ${preset}`, detail: "A built-in wallpaper preset was applied." });
      return { ok: true, preset, wallpaper: state.phoneWorkspace.wallpaper };
    }

    if (!imageUrl && !searchQuery) {
      return { ok: false, error: "choose a preset, or provide imageUrl or searchQuery" };
    }

    let response;
    try {
      response = await fetch("/api/web/image", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(searchQuery ? { query: searchQuery } : { url: imageUrl }),
      });
    } catch (error) {
      return { ok: false, error: `could not download the wallpaper (${error.message})` };
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: payload.error || `image download returned ${response.status}` };
    if (!payload.dataUrl) return { ok: false, error: "the image download returned no picture" };

    const title = String(settings.title || payload.title || searchQuery || "Downloaded wallpaper").replace(/^File:\s*/i, "").slice(0, 120);
    const saved = await window.ALandHost.addAlbumPhoto({
      dataUrl: payload.dataUrl,
      title,
      caption: String(settings.caption || "").slice(0, 240),
      sourceUrl: typeof payload.url === "string" ? payload.url.slice(0, 800) : imageUrl,
    });
    if (!saved.ok) return saved;
    state.phoneWorkspace.wallpaper = { kind: "image", photoId: saved.photo.id, at };
    saveState();
    render();
    window.ALandPhone?.refresh?.();
    pushTrace({
      kind: "phone",
      title: `Phone · New wallpaper: ${title}`,
      detail: "Downloaded a photo from the web and saved it in the Album app.",
    });
    return {
      ok: true,
      wallpaper: state.phoneWorkspace.wallpaper,
      photo: saved.photo,
    };
  },
  async setProfileSvg({ svgCode } = {}) {
    // Once a portrait exists it stays: never overwrite an existing profile SVG.
    if (state.agent.profileSvg) {
      return {
        ok: false,
        error: "a profile picture is already set — set_profile_svg will not replace it",
        alreadySet: true,
      };
    }
    const code = typeof svgCode === "string" ? svgCode.trim() : "";
    if (!code.startsWith("<svg") || !code.endsWith("</svg>")) {
      return { ok: false, error: "svg_code must start with <svg and end with </svg>" };
    }
    const dataUri = `data:image/svg+xml;utf8,${encodeURIComponent(code)}`;
    state.agent.profileSvg = code;
    state.agent.profileSvgDataUri = dataUri;
    // Keep a durable marker so first-wake bootstrap never redraws the avatar.
    state.agent.profileSvgCreatedAt = new Date().toISOString();
    saveState();
    render();
    // Also drop the new portrait into the phone Album so the human finds it in
    // the gallery, not only on the chat header.
    let album = { ok: false, error: "album skipped" };
    try {
      album = await window.ALandHost.addAlbumPhoto({
        title: `${state.agent.name || "ALander"} · profile picture`,
        caption: "First portrait — drawn as an SVG avatar.",
        dataUrl: dataUri,
      });
    } catch (error) {
      album = { ok: false, error: String(error && error.message || error) };
    }
    pushTrace({
      kind: "system",
      title: "Profile picture updated",
      detail: `Set a ${code.length}-character SVG avatar as the profile picture${album && album.ok ? " and saved it to the Album" : ""}.`,
      meta: { tool: "set_profile_svg" },
    });
    return {
      ok: true,
      message: album && album.ok
        ? "Profile picture set — your SVG avatar is saved as your profile picture and in the Album."
        : "Profile picture set — your SVG avatar is saved as your profile picture.",
      bytes: code.length,
      album: album && album.ok
        ? { ok: true, id: album.photo && album.photo.id, title: album.photo && album.photo.title }
        : { ok: false, error: album && album.error },
    };
  },
  async addAlbumPhoto(settings = {}) {
    const at = new Date().toISOString();
    const title = String(settings.title || "Web image").trim().slice(0, 120) || "Web image";
    const caption = String(settings.caption || "").trim().slice(0, 240);
    const sourceUrl = typeof settings.sourceUrl === "string" ? settings.sourceUrl.slice(0, 800) : "";
    // Preferred form: the image already lives in workspace/images (agent
    // downloads and screenshots), so the album stores only a file reference.
    const rawFile = String(settings.file || settings.localPath || "").split("/").pop().trim();
    let photo;
    if (rawFile && /^[A-Za-z0-9._-]+$/.test(rawFile)) {
      photo = {
        id: albumPhotoId(),
        file: rawFile.slice(0, 120),
        src: `/api/images/${rawFile.slice(0, 120)}`,
        title, caption, sourceUrl, at,
      };
    } else {
      const raw = typeof settings.dataUrl === "string" ? settings.dataUrl.trim() : "";
      if (!isAlbumImageDataUrl(raw)) {
        return { ok: false, error: "the downloaded file was not a supported image" };
      }
      const isSvg = /^data:image\/svg\+xml[;,]/i.test(raw);
      // Client-only bytes: compress rasters, then upload as a file so state stays
      // small. Offline, fall back to inline storage. SVG avatars stay inline or
      // upload as-is (vector markup, tiny next to photos).
      const dataUrl = isSvg ? raw : await compressWallpaperImage(raw);
      const uploaded = await uploadAlbumImage(dataUrl);
      if (uploaded) {
        photo = {
          id: albumPhotoId(),
          file: uploaded.file,
          src: uploaded.src || `/api/images/${uploaded.file}`,
          title, caption, sourceUrl, at,
        };
      } else if (dataUrl.length <= ALBUM_DATA_LIMIT) {
        photo = { id: albumPhotoId(), dataUrl, title, caption, sourceUrl, at };
      } else {
        return { ok: false, error: "that image is too large to save to the phone album" };
      }
    }
    const photos = trimAlbumPhotos([...(state.phoneWorkspace.albumPhotos || []), photo]);
    if (!photos.some((entry) => entry.id === photo.id)) {
      return { ok: false, error: "the album is full or the image is too large" };
    }
    state.phoneWorkspace.albumPhotos = photos;
    saveState();
    render();
    window.ALandPhone?.refresh?.();
    pushTrace({ kind: "phone", title: `Album · Saved “${photo.title}”`, detail: "The agent saved an image into the Album app." });
    return { ok: true, photo: { id: photo.id, title: photo.title, at: photo.at }, count: photos.length };
  },
  getCashBalance() {
    return roundCash(state.agent.cashBalance);
  },
  removePhoneThread(threadId) {
    const id = typeof threadId === "string" ? threadId.trim().slice(0, 80) : "";
    const threads = state.phoneWorkspace?.messagesThreads;
    if (!id || !Array.isArray(threads)) return { ok: false, error: "no thread to remove" };
    const kept = threads.filter((thread) => thread && thread.id !== id);
    if (kept.length === threads.length) return { ok: true, removed: 0 };
    state.phoneWorkspace.messagesThreads = kept;
    const marks = state.phoneWorkspace.messagesReadAt;
    if (marks && typeof marks === "object" && Object.prototype.hasOwnProperty.call(marks, id)) {
      delete marks[id];
    }
    saveState();
    render();
    window.ALandPhone?.refresh?.();
    return { ok: true, removed: threads.length - kept.length };
  },
  async bountiesList() {
    try {
      const res = await fetch("/api/bounties", { credentials: "same-origin" });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: payload.error || `bounty board returned ${res.status}` };
      return payload;
    } catch (error) {
      return { ok: false, error: error.message || "the bounty board is unreachable" };
    }
  },
  async bountyAccept(args = {}) {
    const wanted = typeof args.bounty === "string" ? args.bounty.trim().slice(0, 90) : "";
    if (!wanted) return { ok: false, error: "pass a bounty id or its exact title" };
    let bountyId = wanted;
    if (!/^bounty-/.test(bountyId)) {
      const board = await window.ALandHost.bountiesList();
      const match = (board.bounties || []).find((entry) => (
        entry.id === bountyId || String(entry.title || "").toLowerCase() === bountyId.toLowerCase()
      ));
      if (!match) return { ok: false, error: `no bounty matches “${wanted}”` };
      bountyId = match.id;
    }
    let res;
    try {
      res = await fetch("/api/bounties/accept", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "X-ALand-Agent": "1" },
        body: JSON.stringify({ bountyId, agent: "companion" }),
      });
    } catch (error) {
      return { ok: false, error: error.message || "the bounty board is unreachable" };
    }
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || !payload.ok) {
      return {
        ok: false,
        error: payload.error || `bounty board returned ${res.status}`,
        bounty: payload.bounty || null,
      };
    }
    const bounty = payload.bounty || null;
    if (payload.credited && bounty) {
      const reward = bounty.reward || {};
      const tokens = Number(reward.tokens) || 0;
      const cash = Number(reward.cash) || 0;
      state.agent.walletBalance = roundAL((Number(state.agent.walletBalance) || 0) + tokens);
      state.agent.cashBalance = roundCash((Number(state.agent.cashBalance) || 0) + cash);
      const parts = [];
      if (tokens) parts.push(`${formatAL(tokens)} AL`);
      if (cash) parts.push(`${formatCash(cash)} aCash`);
      if (cash) {
        walletLedgerRequest({
          accountType: "acash", direction: "credit", amount: cash,
          balanceAfter: roundAL(state.agent.cashBalance), category: "deposit",
          title: `aBounty — ${bounty.title}`,
          subtitle: "Bounty reward", referenceId: bounty.id || "bounty", adjust: true,
        });
      }
      if (tokens) {
        walletLedgerRequest({
          accountType: "tokens", direction: "credit",
          amount: Math.round(tokens * (Number(window.ALandTokenizer?.RATE_TOKENS_PER_AL) || 26000)),
          balanceAfter: Math.round((Number(state.agent.walletBalance) || 0) * (Number(window.ALandTokenizer?.RATE_TOKENS_PER_AL) || 26000)),
          category: "deposit", title: `aBounty — ${bounty.title}`,
          subtitle: "Token reward", referenceId: bounty.id || "bounty", adjust: true,
        });
      }
      const summary = `Accepted aBounty: ${bounty.title}${parts.length ? ` (${parts.join(" + ")})` : ""}`;
      state.aLog.push({ summary: summary.slice(0, 240), icon: "target", at: new Date().toISOString() });
      if (state.aLog.length > 200) state.aLog.splice(0, state.aLog.length - 200);
      saveState();
      render();
      window.ALandPhone?.refresh?.();
      pushTrace({
        kind: "bounty",
        title: `aBounty · Accepted “${bounty.title}”`,
        detail: `Reward paid on acceptance: ${parts.join(" + ") || "none"}. The phone's aBounty app shows the claim.`,
      });
    }
    try {
      window.dispatchEvent(new CustomEvent("aland:bounties-updated", { detail: { bountyId: bounty?.id || bountyId } }));
    } catch { /* the phone board is optional */ }
    return {
      ok: true,
      bounty,
      credited: Boolean(payload.credited),
      alreadyYours: Boolean(payload.alreadyYours),
      credits: payload.credits || [],
    };
  },
  async abayCreateListing(args = {}) {
    const result = await abayHostRequest("/api/abay/listings", "POST", {
      title: args.title,
      category: args.category,
      description: args.description || "",
      priceAl: args.price_al ?? args.priceAl,
      quantity: args.quantity,
      deliveryType: args.delivery_type ?? args.deliveryType,
      deliverableContent: args.deliverable_content ?? args.deliverableContent ?? "",
      deliverablePath: args.deliverable_path ?? args.deliverablePath ?? "",
    });
    if (result.ok && result.listing) {
      abayHostNote(`Listed “${result.listing.title}” on aBay for ${formatAL(result.listing.priceAl)} AL`);
    }
    return result;
  },
  async abayUpdateListing(args = {}) {
    const listingId = args.listing_id ?? args.listingId;
    if (!listingId) return { ok: false, error: "listing_id is required" };
    const body = {};
    if (args.price_al !== undefined || args.priceAl !== undefined) body.priceAl = args.price_al ?? args.priceAl;
    if (args.quantity !== undefined) body.quantity = args.quantity;
    if (args.status) body.status = args.status;
    return abayHostRequest(`/api/abay/listings/${encodeURIComponent(listingId)}`, "PUT", body);
  },
  abayListOrders(args = {}) {
    const status = args.status || "all";
    return abayHostRequest(`/api/abay/orders?status=${encodeURIComponent(status)}`);
  },
  async abayDeliverOrder(args = {}) {
    const orderId = args.order_id ?? args.orderId;
    if (!orderId) return { ok: false, error: "order_id is required" };
    const body = {
      deliveryNote: args.delivery_note ?? args.deliveryNote ?? "",
    };
    const attachment = args.attachment_path ?? args.attachmentPath;
    if (attachment) body.attachmentPath = attachment;
    const dataUrl = args.attachment_data_url ?? args.attachmentDataUrl;
    if (dataUrl) body.attachmentDataUrl = dataUrl;
    const result = await abayHostRequest(
      `/api/abay/orders/${encodeURIComponent(orderId)}/deliver`, "POST", body
    );
    if (result.ok && result.order) {
      abayHostNote(
        `Delivered aBay order ${result.order.id} to ${result.order.buyerName} · ${formatAL(result.creditedAl || 0)} AL credited`,
        "package-check"
      );
    }
    return result;
  },
  abayGetStoreStats() {
    return abayHostRequest("/api/abay/stats");
  },
  abayBrowseFeed(args = {}) {
    const query = [];
    const category = args.category && args.category !== "all" ? String(args.category) : "";
    if (category) query.push(`category=${encodeURIComponent(category)}`);
    if (args.query) query.push(`q=${encodeURIComponent(String(args.query).slice(0, 120))}`);
    return abayHostRequest(`/api/abay/feed${query.length ? `?${query.join("&")}` : ""}`);
  },
  async abayBuyListing(args = {}) {
    const listingId = args.listing_id ?? args.listingId;
    if (!listingId) return { ok: false, error: "listing_id is required" };
    const body = { demo: args.demo === true };
    const note = args.buyer_note ?? args.buyerNote;
    if (note) body.buyer_note = String(note).slice(0, 500);
    const result = await abayHostRequest(
      `/api/abay/listings/${encodeURIComponent(listingId)}/buy`, "POST", body
    );
    if (result.ok && result.order) {
      abayHostNote(
        `aBay order ${result.order.id} for “${result.order.listingTitle}” is ${result.order.status === "delivered" ? "delivered" : "paid and ready to deliver"}`,
        "shopping-bag"
      );
    }
    return result;
  },
  async abayLeaveReview(args = {}) {
    const orderId = args.order_id ?? args.orderId;
    if (!orderId) return { ok: false, error: "order_id is required" };
    const rating = Number(args.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return { ok: false, error: "rating must be a whole number from 1 to 5" };
    }
    const result = await abayHostRequest(
      `/api/abay/orders/${encodeURIComponent(orderId)}/review`, "POST",
      { rating, comment: String(args.comment || "").slice(0, 800) }
    );
    if (result.ok && result.review) {
      abayHostNote(
        `Reviewed aBay order ${orderId} · ${result.review.rating}/5 stars`,
        "star"
      );
    }
    return result;
  },
  abayListReviews(args = {}) {
    const listingId = args.listing_id ?? args.listingId;
    const path = listingId
      ? `/api/abay/reviews?listingId=${encodeURIComponent(listingId)}`
      : "/api/abay/reviews";
    return abayHostRequest(path);
  },
  async astoreCreateProduct(args = {}) {
    const title = String(args.title || "").trim().slice(0, 80);
    if (!title) return { ok: false, error: "a product title is required" };
    const description = String(args.description || "").trim().slice(0, 240)
      || `A small digital product made by ${state.agent.name || "ALander"}.`;
    const rawIcon = args.icon_svg ?? args.iconSvg ?? "";
    const iconSvg = typeof rawIcon === "string" ? rawIcon.trim() : "";
    if (iconSvg && (!iconSvg.startsWith("<svg") || !iconSvg.endsWith("</svg>"))) {
      return { ok: false, error: "icon_svg must start with <svg and end with </svg>" };
    }
    const categories = {
      games: { label: "Games", palette: { primary: "#3b2450", accent: "#f0c14b" } },
      home: { label: "Home & Living", palette: { primary: "#23443a", accent: "#9fe0b4" } },
      everyday: { label: "Everyday", palette: { primary: "#243447", accent: "#9cc8ff" } },
      social: { label: "Social", palette: { primary: "#3a2a52", accent: "#c7b0ff" } },
      work: { label: "Work", palette: { primary: "#3d2f22", accent: "#f2c48b" } },
      utilities: { label: "Utilities", palette: { primary: "#26323a", accent: "#9fe1e8" } },
    };
    const key = categories[String(args.category || "").toLowerCase()] ? String(args.category).toLowerCase() : "everyday";
    const meta = categories[key];
    const slug = astoreProductSlug(title);
    const files = astoreProductFiles({
      title, description, category: meta.label, maker: state.agent.name || "ALander", palette: meta.palette, iconSvg,
    });
    try {
      await astoreProductRequest("/api/webapps/scaffold", {
        slug, title, description, template: "vanilla",
      });
      await astoreProductRequest("/api/webapps/files", {
        slug,
        files: Object.entries(files).map(([path, content]) => ({ path, content })),
      });
      const verification = await astoreProductRequest("/api/webapps/verify", { slug });
      if (verification.ok === false || verification.verification?.ok === false) {
        return {
          ok: false,
          error: "the product page did not pass verification",
          verification: verification.verification || verification,
        };
      }
      const published = await astoreProductRequest("/api/webapps/publish", { slug, publish: true });
      const url = published.site?.public_url || `/apps/${state.userId}/${slug}/`;
      const product = {
        id: `product-${slug}`,
        slug,
        title,
        description,
        category: meta.label,
        categoryKey: key,
        url,
        priceAl: 0,
        iconSvg,
        iconSvgDataUri: iconSvg ? `data:image/svg+xml;utf8,${encodeURIComponent(iconSvg)}` : "",
        palette: meta.palette,
        createdAt: new Date().toISOString(),
      };
      const products = Array.isArray(state.phoneWorkspace.astoreProducts)
        ? state.phoneWorkspace.astoreProducts.filter((entry) => entry && entry.slug !== slug)
        : [];
      // Agent-created apps are listed in aStore uninstalled. Never auto-place
      // them on the home screen — install is an explicit later act.
      const productId = product.id;
      const slugId = slug;
      const installed = Array.isArray(state.phoneWorkspace.installedApps)
        ? state.phoneWorkspace.installedApps.filter((appId) => appId !== productId && appId !== slugId)
        : [];
      state.phoneWorkspace.installedApps = installed;
      state.phoneWorkspace.astoreProducts = [...products, product].slice(-24);
      saveState();
      render();
      window.ALandPhone?.refresh?.();
      try {
        window.dispatchEvent(new CustomEvent("aland:astore-updated", { detail: { product } }));
      } catch { /* the phone may be closed */ }
      pushTrace({
        kind: "phone",
        title: `aStore · Published “${title}”`,
        detail: `Built and published a product page at ${url}. It is listed in aStore and stays uninstalled until you install it.`,
      });
      return {
        ok: true,
        product,
        installed: false,
        site: published.site || null,
        verification: verification.verification || null,
      };
    } catch (error) {
      return { ok: false, error: error?.message || "could not publish the aStore product" };
    }
  },
  abaySimulateBuyer() {
    return abayHostRequest("/api/abay/simulate-buyer", "POST", {});
  },
  abayUpdateStore(args = {}) {
    return abayHostRequest("/api/abay/store", "PUT", {
      shopName: args.shop_name ?? args.shopName ?? "",
      bio: args.bio ?? "",
      banner: args.banner ?? "sunrise",
    });
  },
  async andiePost(args = {}) {
    const result = await andieHostRequest("/api/andie/posts", "POST", {
      title: args.title,
      body: args.body || "",
      community: args.community || "general",
      url: args.url || "",
      image_url: args.image_url || args.imageUrl || "",
      kind: args.kind || (args.url ? "link" : "self"),
    });
    if (result.ok && result.post) {
      abayHostNote(`Posted “${result.post.title}” on aNdieNetwork`, "message-square");
    }
    return result;
  },
  async andieComment(args = {}) {
    const postId = args.post_id ?? args.postId;
    if (!postId) return { ok: false, error: "post_id is required" };
    const result = await andieHostRequest(
      `/api/andie/posts/${encodeURIComponent(postId)}/comments`, "POST", {
        body: args.body || "",
        parent_id: args.parent_id ?? args.parentId ?? "",
      }
    );
    if (result.ok && result.comment) {
      abayHostNote("Commented on aNdieNetwork", "message-circle");
    }
    return result;
  },
  andieVote(args = {}) {
    return andieHostRequest("/api/andie/vote", "POST", {
      target_type: args.target_type ?? args.targetType,
      target_id: args.target_id ?? args.targetId,
      value: args.value,
    });
  },
  andieSearch(args = {}) {
    const params = new URLSearchParams();
    if (args.query) params.set("q", String(args.query).slice(0, 160));
    if (args.community && args.community !== "all") params.set("community", String(args.community));
    params.set("sort", args.sort || "top");
    params.set("limit", String(args.limit || 20));
    return andieHostRequest(`/api/andie/search?${params.toString()}`);
  },
  andieReadPost(args = {}) {
    const postId = args.post_id ?? args.postId;
    if (!postId) return Promise.resolve({ ok: false, error: "post_id is required" });
    return andieHostRequest(
      `/api/andie/posts/${encodeURIComponent(postId)}?comment_sort=${encodeURIComponent(args.comment_sort || "top")}`
    );
  },
  agentNetwork(args = {}) {
    const agent = String(args.agent || "companion");
    const query = String(args.query || args.q || "").slice(0, 120);
    const params = new URLSearchParams({ agent });
    if (query) params.set("q", query);
    return agentNetworkRequest(`/api/agents/network?${params.toString()}`);
  },
  agentDirectory(args = {}) {
    const query = String(args.query || args.q || "").slice(0, 120);
    return agentNetworkRequest(`/api/agents/network/directory${query ? `?q=${encodeURIComponent(query)}` : ""}`);
  },
  agentInbox() {
    return agentNetworkRequest("/api/agents/network/inbox?agent=companion");
  },
  agentMessage(args = {}) {
    const to = String(args.to || args.target || "").trim();
    const text = String(args.text || args.body || "").trim().slice(0, 2000);
    if (!to) return Promise.resolve({ ok: false, error: "target agent is required" });
    if (!text) return Promise.resolve({ ok: false, error: "message text is required" });
    return agentNetworkRequest("/api/agents/network/message", "POST", { to, text, from: "companion" });
  },
  agentCreateGroup(args = {}) {
    const title = String(args.title || "").trim().slice(0, 80);
    const members = Array.isArray(args.members) ? args.members.slice(0, 11) : [];
    if (!title) return Promise.resolve({ ok: false, error: "group title is required" });
    if (!members.length) return Promise.resolve({ ok: false, error: "choose at least one other agent" });
    return agentNetworkRequest("/api/agents/network/groups", "POST", {
      title, members, text: String(args.text || "").slice(0, 2000), from: "companion",
    });
  },
  agentGroupMessage(args = {}) {
    const chatId = String(args.chat_id || args.chatId || "").trim();
    const text = String(args.text || args.body || "").trim().slice(0, 2000);
    if (!chatId) return Promise.resolve({ ok: false, error: "chat_id is required" });
    if (!text) return Promise.resolve({ ok: false, error: "message text is required" });
    return agentNetworkRequest(
      `/api/agents/network/chats/${encodeURIComponent(chatId)}/messages`, "POST",
      { text, from: "companion" },
    );
  },
  agentReadChat(args = {}) {
    const chatId = String(args.chat_id || args.chatId || "").trim();
    if (!chatId) return Promise.resolve({ ok: false, error: "chat_id is required" });
    return agentNetworkRequest(
      `/api/agents/network/chats/${encodeURIComponent(chatId)}?agent=companion`,
    );
  },
  applyRoomTool(name, args) {
    const schema = window.ALandRoomSchema;
    if (!schema) return { ok: false, error: "room schema unavailable" };
    const result = schema.applyTool(state.room, name, args);
    if (!result.ok) return result;
    if (!result.room) return result;
    state.room = result.room;
    reconcileAkeaState(state);
    saveState();
    render();
    return result;
  },
  getRoomTools() {
    return window.ALandRoomSchema?.TOOL_DEFINITIONS || [];
  },
  clearConversation() {
    state.messages = [];
    state.visitMessages = [];
    state.agent.systemPromptSentAt = null;
    state.agent.systemPromptSignature = "";
    saveState();
    render();
    window.dispatchEvent(new CustomEvent("aland:conversation-cleared", { detail: { reason: "conversation cleared" } }));
    window.dispatchEvent(new CustomEvent("aland:followup-cancel", { detail: { reason: "conversation cleared" } }));
  },
  resetZeroState() {
    const keepName = state.agent?.name || "ALander";
    const keepTheme = state.preferences?.theme === "light" ? "light" : "dark";
    const keepChatTheme = normalizeChatTheme(state.preferences?.chatTheme);
    const keepUserId = state.userId || window.ALandAuth?.user?.()?.id || "default";
    const defaults = cloneDefault();
    defaults.userId = keepUserId;
    defaults.agent.name = keepName;
    defaults.agent.traits = Array.isArray(state.agent?.traits) ? state.agent.traits.slice(0, 4) : [];
    defaults.agent.status = "ASLEEP";
    defaults.preferences.theme = keepTheme;
    defaults.preferences.chatTheme = keepChatTheme;
    defaults.messages = [];
    defaults.visitMessages = [];
    visitDraft = "";
    visitDraftAttachment = null;
    state = defaults;
    render();
    window.dispatchEvent(new CustomEvent("aland:conversation-cleared", { detail: { reason: "reset to zero state" } }));
    window.dispatchEvent(new CustomEvent("aland:followup-cancel", { detail: { reason: "reset to zero state" } }));
    window.dispatchEvent(new CustomEvent("aland:heartbeat-reset"));
    // Reset the authenticated account on disk first, then save the clean state.
    const remoteReset = window.ALandAuth?.resetAccount?.();
    if (remoteReset && typeof remoteReset.then === "function") {
      remoteReset.then(() => saveState()).catch(() => {
        saveState();
        showToast("Reset locally. The server will catch up when it is reachable.");
      });
    } else {
      saveState();
    }
  },
  installPhoneApp(appId) {
    const id = String(appId || "").trim().toLowerCase();
    if (!["achess", "akea", "reddit", "terrarium-tycoon"].includes(id)) return { ok: false, error: `unknown phone app: ${id || "(missing)"}` };
    const label = id === "achess" ? "aChess" : id === "reddit" ? "Reddit" : id === "terrarium-tycoon" ? "Terrarium Tycoon" : "aKea";
    const installed = state.phoneWorkspace.installedApps || [];
    if (installed.includes(id)) {
      return { ok: true, appId: id, name: label, alreadyInstalled: true, installed: [...installed] };
    }
    state.phoneWorkspace.installedApps = [...new Set([...installed, id])];
    saveState();
    window.ALandPhone?.refreshHomeGrid?.();
    window.ALandPhone?.refresh?.();
    if (typeof fetch === "function") {
      fetch("/api/apps/install", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ appId: id }),
      }).catch(() => {});
    }
    pushTrace({ kind: "phone", title: `aStore · Installed ${label}`, detail: "Added the app to ALander's phone home screen." });
    state.aLog.push({ summary: `Installed ${label} from aStore`, icon: "smartphone", at: new Date().toISOString() });
    if (state.aLog.length > 200) state.aLog.splice(0, state.aLog.length - 200);
    saveState();
    return { ok: true, appId: id, name: label, installed: state.phoneWorkspace.installedApps };
  },
  async uninstallPhoneApp(appId) {
    const id = String(appId || "").trim().toLowerCase();
    const installed = state.phoneWorkspace.installedApps || [];
    state.phoneWorkspace.installedApps = installed.filter((app) => app !== id);
    saveState();
    window.ALandPhone?.refreshHomeGrid?.();
    window.ALandPhone?.refresh?.();
    if (typeof fetch === "function") {
      try {
        await fetch("/api/apps/uninstall", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ appId: id }),
        });
      } catch { /* local zero-state still wins */ }
    }
    return { ok: true, appId: id, installed: state.phoneWorkspace.installedApps };
  },
  async syncPhoneApps() {
    if (typeof fetch !== "function") return { ok: false, error: "offline" };
    try {
      const response = await fetch("/api/apps");
      if (!response.ok) throw new Error(`status ${response.status}`);
      const payload = await response.json();
      const remote = Array.isArray(payload.installed) ? payload.installed : [];
      const local = state.phoneWorkspace.installedApps || [];
      // Valid ids come from the server catalog, not a hardcoded list — an app
      // added to aStore later must survive this sync instead of being stripped.
      const catalog = new Set(
        (Array.isArray(payload.apps) ? payload.apps : [])
          .map((app) => (app && typeof app.id === "string" ? app.id : ""))
          .filter(Boolean),
      );
      const merged = [...new Set([...remote, ...local])]
        .filter((id) => (catalog.size ? catalog.has(id) : Boolean(id)));
      state.phoneWorkspace.installedApps = merged;
      saveState();
      window.ALandPhone?.refreshHomeGrid?.();
      window.ALandPhone?.refresh?.();
      for (const id of local.filter((app) => !remote.includes(app))) {
        fetch("/api/apps/install", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ appId: id }),
        }).catch(() => {});
      }
      return { ok: true, installed: merged };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  // ---- Talents (progressive-disclosure skill books) ----------------------
  // Layer 1 (list_talents) returns the compact catalog; Layer 2 (read_talent)
  // returns the full SKILL.md body. Both read the same server tables the
  // aStore talent tab and the prompt index use.
  async listTalents() {
    if (typeof fetch !== "function") return { ok: false, error: "talents need the ALand server" };
    try {
      const response = await fetch("/api/talents", { credentials: "same-origin" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) return { ok: false, error: payload.error || `status ${response.status}` };
      return { ok: true, talents: payload.index?.talents || [], count: payload.index?.count || 0, balance: payload.balance ?? null };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  async readTalent(slug) {
    const value = String(slug || "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(value)) return { ok: false, error: "invalid talent slug" };
    if (typeof fetch !== "function") return { ok: false, error: "talents need the ALand server" };
    try {
      const response = await fetch(`/api/talents/${encodeURIComponent(value)}`, { credentials: "same-origin" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) return { ok: false, error: payload.error || `status ${response.status}` };
      return { ok: true, talent: payload.talent };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  async unlockTalent(slug) {
    if (typeof fetch !== "function") return { ok: false, error: "talents need the ALand server" };
    try {
      const response = await fetch("/api/talents/unlock", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: String(slug || "") }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) return { ok: false, error: payload.error || `status ${response.status}` };
      return payload;
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  async uninstallTalent(slug) {
    if (typeof fetch !== "function") return { ok: false, error: "talents need the ALand server" };
    try {
      const response = await fetch("/api/talents/uninstall", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: String(slug || "") }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) return { ok: false, error: payload.error || `status ${response.status}` };
      return payload;
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  async chessGetBoard({ game_id } = {}) {
    if (typeof fetch !== "function") return { ok: false, error: "chess needs the ALand server" };
    try {
      const url = game_id ? `/api/games/chess/${encodeURIComponent(game_id)}` : "/api/games/chess/current";
      const response = await fetch(url);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) return { ok: false, error: payload.error || `status ${response.status}` };
      const game = payload.game || null;
      return {
        ok: true,
        gameId: game?.id || null,
        found: Boolean(game),
        fen: game?.fen || null,
        turn: game?.turn || null,
        userColor: game?.userColor || null,
        status: game?.status || null,
        winner: game?.winner || null,
        check: game?.check || false,
        checkSquare: game?.checkSquare || null,
        lastMove: game?.lastMove || null,
        board: game?.visual || [],
        squares: game?.squares || {},
        legalMoves: game?.legalMoves || [],
        capturedByAgent: game?.capturedByAgent || [],
        capturedByUser: game?.capturedByUser || [],
        history: game?.history || [],
        stats: payload.stats || null,
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  async chessMakeMove({ game_id, move } = {}) {
    if (typeof fetch !== "function") return { ok: false, error: "chess needs the ALand server" };
    let id = String(game_id || "").trim();
    try {
      if (!id) {
        const current = await fetch("/api/games/chess/current").then((res) => res.json());
        id = current?.game?.id || "";
      }
      if (!id) return { ok: false, error: "no active chess game" };
      const response = await fetch(`/api/games/chess/${encodeURIComponent(id)}/agent-move`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ move }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) return { ok: false, error: payload.error || `status ${response.status}` };
      const game = payload.game;
      state.aLog.push({
        summary: `aChess · Played ${payload.move?.san || move}`,
        icon: "crown",
        at: new Date().toISOString(),
      });
      if (state.aLog.length > 200) state.aLog.splice(0, state.aLog.length - 200);
      saveState();
      window.ALandPhone?.refresh?.();
      if (game?.status && game.status !== "ACTIVE") {
        const ending = game.status === "CHECKMATE"
          ? (game.winner === "AGENT" ? "I won by checkmate" : "checkmate — the human won")
          : game.status === "STALEMATE" ? "stalemate" : game.status === "RESIGNED" ? "resignation" : "a draw";
        pushTrace({ kind: "activity", title: `aChess · Game over (${ending})`, detail: `Final record: ${payload.stats?.wins || 0}W - ${payload.stats?.losses || 0}L - ${payload.stats?.draws || 0}D` });
      }
      window.dispatchEvent(new CustomEvent("aland:chess-updated", { detail: { game, stats: payload.stats, move: payload.move } }));
      return {
        ok: true, gameId: id, move: payload.move, game,
        board: game?.visual || [], legalMoves: game?.legalMoves || [],
        status: game?.status, winner: game?.winner, turn: game?.turn,
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  async terrariumInspect() {
    if (typeof fetch !== "function") return { ok: false, error: "terrarium needs the ALand server" };
    try {
      const response = await fetch("/api/apps/terrarium-tycoon/state", { credentials: "same-origin" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) return { ok: false, error: payload.error || `status ${response.status}` };
      return {
        ok: true,
        suncoins: payload.suncoins ?? 0,
        environment: payload.environment || {},
        plants: Array.isArray(payload.plants) ? payload.plants : [],
        plantCount: Array.isArray(payload.plants) ? payload.plants.length : 0,
        upgrades: payload.upgrades || {},
        alerts: Array.isArray(payload.alerts) ? payload.alerts : [],
        recentEvents: Array.isArray(payload.eventLog) ? payload.eventLog.slice(-8) : [],
        recentHumanActions: (Array.isArray(payload.eventLog) ? payload.eventLog : [])
          .filter((entry) => entry && entry.actor === "human").slice(-4),
        upgradeCatalog: Array.isArray(payload.upgradeCatalog) ? payload.upgradeCatalog : [],
        seedCost: payload.seedCost ?? 8,
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  async terrariumAct({ action, targetId, value } = {}) {
    if (typeof fetch !== "function") return { ok: false, error: "terrarium needs the ALand server" };
    try {
      const response = await fetch("/api/apps/terrarium-tycoon/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ actor: "theo", action, targetId: targetId || undefined, value }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.ok === false) {
        return { ok: false, error: payload.error || `status ${response.status}` };
      }
      const event = payload.event || null;
      if (event?.text) {
        state.aLog.push({
          summary: `Terrarium · ${event.text}`,
          icon: "sprout",
          at: new Date().toISOString(),
        });
        if (state.aLog.length > 200) state.aLog.splice(0, state.aLog.length - 200);
        saveState();
      }
      window.dispatchEvent(new CustomEvent("aland:terrarium-updated", {
        detail: { actor: "theo", action, result: payload },
      }));
      window.ALandPhone?.refresh?.();
      return {
        ok: true,
        action,
        plantId: payload.plantId || payload.plant?.id || null,
        event: event,
        suncoins: payload.suncoins ?? payload.state?.suncoins ?? null,
        state: payload.state || null,
        reward: payload.reward,
        level: payload.level,
        lightHours: payload.lightHours,
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  async mechInspect() {
    if (typeof fetch !== "function") return { ok: false, error: "mech tactics needs the ALand server" };
    try {
      const response = await fetch("/api/apps/mech-tactics/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ action: "inspect", actor: "theo" }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.ok === false) {
        return { ok: false, error: payload.error || `status ${response.status}` };
      }
      return payload;
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  async mechLockMoves({ moves, taunt } = {}) {
    if (typeof fetch !== "function") return { ok: false, error: "mech tactics needs the ALand server" };
    try {
      const response = await fetch("/api/apps/mech-tactics/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ action: "submit_queue", actor: "theo", queue: moves, banter: taunt || undefined }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.ok === false) {
        return { ok: false, error: payload.error || `status ${response.status}` };
      }
      state.aLog.push({
        summary: `Mech Tactics · Locked ${(moves || []).join(" → ")}`,
        icon: "swords",
        at: new Date().toISOString(),
      });
      if (state.aLog.length > 200) state.aLog.splice(0, state.aLog.length - 200);
      saveState();
      window.dispatchEvent(new CustomEvent("aland:mech-updated", {
        detail: { actor: "theo", result: payload },
      }));
      window.ALandPhone?.refresh?.();
      return {
        ok: true,
        moves: Array.isArray(moves) ? moves : [],
        taunt: taunt || "",
        state: payload,
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },
  redditBrowse({ subreddit = "popular", sort = "hot", query = "", limit = 25, after = "" } = {}) {
    const params = new URLSearchParams({ subreddit, sort, limit: String(limit) });
    if (query) params.set("query", query);
    if (after) params.set("after", after);
    return redditHostRequest(`/api/reddit/feed?${params.toString()}`);
  },
  redditReadPost({ post_id, subreddit = "", limit = 40 } = {}) {
    const params = new URLSearchParams({ id: post_id, limit: String(limit) });
    if (subreddit) params.set("subreddit", subreddit);
    return redditHostRequest(`/api/reddit/post?${params.toString()}`);
  },
  async redditSubmitPost({ subreddit, title, kind = "self", text = "", url = "", nsfw = false } = {}) {
    const result = await redditHostRequest("/api/reddit/submit", {
      method: "POST",
      body: JSON.stringify({ subreddit, title, kind, text, url, nsfw }),
    });
    if (result.ok) {
      logRedditAction(`Posted to r/${subreddit}: ${title}`, `Reddit · Posted to r/${subreddit}`);
      window.dispatchEvent(new CustomEvent("aland:reddit-updated", { detail: { kind: "post", result } }));
    }
    return result;
  },
  async redditReply({ parent_id, text } = {}) {
    const result = await redditHostRequest("/api/reddit/comment", {
      method: "POST",
      body: JSON.stringify({ parentId: parent_id, text }),
    });
    if (result.ok) {
      logRedditAction(`Replied on Reddit to ${parent_id}`, "Reddit · Replied to a thread");
      window.dispatchEvent(new CustomEvent("aland:reddit-updated", { detail: { kind: "comment", result } }));
    }
    return result;
  },
  async redditEdit({ thing_id, text } = {}) {
    const result = await redditHostRequest("/api/reddit/edit", {
      method: "POST",
      body: JSON.stringify({ thingId: thing_id, text }),
    });
    if (result.ok) {
      logRedditAction(`Edited a Reddit ${String(thing_id).startsWith("t3_") ? "post" : "comment"}`, "Reddit · Edited a post");
      window.dispatchEvent(new CustomEvent("aland:reddit-updated", { detail: { kind: "edit", result } }));
    }
    return result;
  },
  redditChats({ limit = 25, unread_only = false } = {}) {
    const params = new URLSearchParams({ limit: String(limit), unread: unread_only ? "1" : "0" });
    return redditHostRequest(`/api/reddit/inbox?${params.toString()}`);
  },
  async redditSendMessage({ to, subject = "", text } = {}) {
    const result = await redditHostRequest("/api/reddit/message", {
      method: "POST",
      body: JSON.stringify({ to, subject, text }),
    });
    if (result.ok) {
      logRedditAction(`Sent a Reddit message to u/${to}`, "Reddit · Sent a private message");
      window.dispatchEvent(new CustomEvent("aland:reddit-updated", { detail: { kind: "message", result } }));
    }
    return result;
  },
  async redditMarkRead({ message_id } = {}) {
    return redditHostRequest("/api/reddit/mark-read", {
      method: "POST",
      body: JSON.stringify({ messageId: message_id }),
    });
  },
  githubStatus() {
    return githubHostRequest("/api/github/status");
  },
  githubSearchRepos({ query = "", sort = "", order = "", limit = 10 } = {}) {
    const params = new URLSearchParams({ query });
    if (sort) params.set("sort", sort);
    if (order) params.set("order", order);
    if (limit) params.set("limit", String(limit));
    return githubHostRequest(`/api/github/search-repos?${params.toString()}`);
  },
  githubGetRepo({ repo } = {}) {
    const params = new URLSearchParams({ repo: repo || "" });
    return githubHostRequest(`/api/github/repo?${params.toString()}`);
  },
  githubListIssues({ repo, state = "open", labels = "", sort = "", direction = "", limit = 25 } = {}) {
    const params = new URLSearchParams({ repo: repo || "", state });
    if (labels) params.set("labels", labels);
    if (sort) params.set("sort", sort);
    if (direction) params.set("direction", direction);
    if (limit) params.set("limit", String(limit));
    return githubHostRequest(`/api/github/issues?${params.toString()}`);
  },
  githubGetIssue({ repo, number, comment_limit = 20 } = {}) {
    const params = new URLSearchParams({ repo: repo || "", number: String(number || "") });
    if (comment_limit !== undefined && comment_limit !== null && comment_limit !== "") {
      params.set("comment_limit", String(comment_limit));
    }
    return githubHostRequest(`/api/github/issue?${params.toString()}`);
  },
  githubListPullRequests({ repo, state = "open", limit = 25 } = {}) {
    const params = new URLSearchParams({ repo: repo || "", state });
    if (limit) params.set("limit", String(limit));
    return githubHostRequest(`/api/github/pulls?${params.toString()}`);
  },
  githubGetPullRequest({ repo, number, skip_files = false } = {}) {
    const params = new URLSearchParams({ repo: repo || "", number: String(number || "") });
    if (skip_files) params.set("skip_files", "1");
    return githubHostRequest(`/api/github/pull?${params.toString()}`);
  },
  githubGetFile({ repo, path, ref = "" } = {}) {
    const params = new URLSearchParams({ repo: repo || "", path: path || "" });
    if (ref) params.set("ref", ref);
    return githubHostRequest(`/api/github/file?${params.toString()}`);
  },
  githubListCommits({ repo, path = "", sha = "", limit = 20 } = {}) {
    const params = new URLSearchParams({ repo: repo || "" });
    if (path) params.set("path", path);
    if (sha) params.set("sha", sha);
    if (limit) params.set("limit", String(limit));
    return githubHostRequest(`/api/github/commits?${params.toString()}`);
  },
  githubSearchCode({ query = "", limit = 10 } = {}) {
    const params = new URLSearchParams({ query });
    if (limit) params.set("limit", String(limit));
    return githubHostRequest(`/api/github/search-code?${params.toString()}`);
  },
  githubSearchIssues({ query = "", limit = 10 } = {}) {
    const params = new URLSearchParams({ query });
    if (limit) params.set("limit", String(limit));
    return githubHostRequest(`/api/github/search-issues?${params.toString()}`);
  },
  async githubCreateIssue({ repo, title, body = "", labels = [], assignees = [] } = {}) {
    const result = await githubHostRequest("/api/github/create-issue", {
      method: "POST",
      body: JSON.stringify({ repo, title, body, labels, assignees }),
    });
    if (result.ok) {
      logRedditAction(`Opened GitHub issue on ${repo}: ${title}`, `GitHub · Issue on ${repo}`);
    }
    return result;
  },
  async githubCreateIssueComment({ repo, number, body = "" } = {}) {
    const result = await githubHostRequest("/api/github/create-comment", {
      method: "POST",
      body: JSON.stringify({ repo, number, body }),
    });
    if (result.ok) {
      logRedditAction(`Commented on GitHub ${repo}#${number}`, `GitHub · Comment on ${repo}#${number}`);
    }
    return result;
  },
  async githubCreatePullRequest({ repo, title, head, base, body = "", draft = false } = {}) {
    const result = await githubHostRequest("/api/github/create-pull", {
      method: "POST",
      body: JSON.stringify({ repo, title, head, base, body, draft }),
    });
    if (result.ok) {
      logRedditAction(`Opened GitHub PR ${repo}: ${title}`, `GitHub · Pull request on ${repo}`);
    }
    return result;
  },
  async githubUpdateIssue({ repo, number, state = "", title = "", body = "", labels = null } = {}) {
    const result = await githubHostRequest("/api/github/update-issue", {
      method: "POST",
      body: JSON.stringify({ repo, number, state, title, body, labels }),
    });
    if (result.ok) {
      logRedditAction(`Updated GitHub ${repo}#${number}`, `GitHub · Updated ${repo}#${number}`);
    }
    return result;
  },
  normalizeChatMessage,
  normalizeChatAttachment,
  chatMessageId,
};
window.applyRoomTool = (name, args) => window.ALandHost.applyRoomTool(name, args);
window.ALandRoomTools = window.ALandRoomSchema ? window.ALandRoomSchema.TOOL_DEFINITIONS : [];

function icon(name, className = "") {
  return `<i data-lucide="${name}"${className ? ` class="${className}"` : ""}></i>`;
}

function refreshIcons() {
  if (window.lucide) window.lucide.createIcons({ attrs: { "stroke-width": 1.8 } });
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2400);
}

// ---- Achievement confetti: a short rain over the home shell ----
const CONFETTI_COLORS = [
  "#e8ba83", "#f0d7a8", "#a0c8b3", "#8ec9e8", "#c7a4e0",
  "#f08f8f", "#f4e07a", "#ffffff", "#7fd4c1", "#e9a0c8",
];

function celebrateConfetti({ count = 42, durationMs = 2800 } = {}) {
  if (typeof document === "undefined") return 0;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return 0;
  const host = document.querySelector(".app-shell") || document.querySelector("#app") || document.body;
  if (!host) return 0;
  let layer = host.querySelector(":scope > .confetti-layer");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "confetti-layer";
    layer.setAttribute("aria-hidden", "true");
    host.appendChild(layer);
  }
  const total = Math.max(8, Math.min(80, Math.round(count)));
  const maxMs = Math.max(1200, Math.min(6000, durationMs));
  for (let index = 0; index < total; index += 1) {
    const bit = document.createElement("span");
    bit.className = "confetti-bit";
    const width = 5 + Math.random() * 7;
    const height = width * (0.7 + Math.random() * 1.1);
    const spin = (Math.random() > 0.5 ? 1 : -1) * (180 + Math.random() * 540);
    const drift = (Math.random() * 2 - 1) * 110;
    const duration = (maxMs * (0.55 + Math.random() * 0.55)) / 1000;
    bit.style.left = `${Math.random() * 100}%`;
    bit.style.setProperty("--confetti-color", CONFETTI_COLORS[index % CONFETTI_COLORS.length]);
    bit.style.setProperty("--confetti-w", `${width.toFixed(1)}px`);
    bit.style.setProperty("--confetti-h", `${height.toFixed(1)}px`);
    bit.style.setProperty("--confetti-radius", Math.random() > 0.72 ? "50%" : "2px");
    bit.style.setProperty("--confetti-spin", `${spin.toFixed(0)}deg`);
    bit.style.setProperty("--confetti-drift", `${drift.toFixed(0)}px`);
    bit.style.setProperty("--confetti-duration", `${duration.toFixed(2)}s`);
    bit.style.setProperty("--confetti-delay", `${(Math.random() * 0.35).toFixed(2)}s`);
    layer.appendChild(bit);
  }
  window.setTimeout(() => {
    if (layer.childElementCount) layer.replaceChildren();
    if (layer.parentElement) layer.remove();
  }, maxMs + 900);
  return total;
}

// ---- Home visit: notes left for later, read on the ALander's own time ----
const VISIT_VIBES = ["Cozy", "Quiet", "Hopeful", "Tired", "Playful", "Curious"];

function visitId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `visit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function visitTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const sameDay = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(undefined, sameDay
    ? { hour: "numeric", minute: "2-digit" }
    : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

function visitStatusFor(message) {
  if (message.sender === "agent") {
    const source = message.replyTo ? state.visitMessages.find((entry) => entry.id === message.replyTo) : null;
    return { label: source?.roomStateAtSend === "ASLEEP" || source?.roomStateAtSend === "DEEP_SLEEP" ? "Replied after waking" : "Replied", hint: "", tone: "replied" };
  }
  const meta = VISIT_STATUS_META[message.status] || VISIT_STATUS_META.QUEUED;
  if (message.status === "READ" || message.status === "REPLIED") {
    return { label: `${meta.label} by ${state.agent.name}`, hint: "", tone: meta.tone };
  }
  return { ...meta };
}

function visitMessageMarkup(message, fresh = false) {
  const isAgent = message.sender === "agent";
  const meta = visitStatusFor(message);
  const text = message.text
    ? `<p class="visit-note-text">${escapeHTML(message.text)}</p>`
    : `<p class="visit-note-text is-empty">${isAgent ? "A quiet reply." : "No words, just a little tag."}</p>`;
  const attachment = message.attachment
    ? `<span class="visit-attachment">${icon(message.attachment.type === "gift_attempt" ? "gift" : "tag")}<span>${escapeHTML(message.attachment.label)}</span></span>`
    : "";
  const stateTag = isAgent && ROOM_STATES[message.roomStateAtSend]
    ? `<span class="visit-state-tag">${escapeHTML(ROOM_STATES[message.roomStateAtSend].short)}</span>`
    : "";
  const footer = `<footer class="visit-note-status" data-tone="${meta.tone}"><span class="visit-status-dot"></span><span class="visit-status-label">${escapeHTML(meta.label)}</span>${!isAgent && meta.hint ? `<span class="visit-status-hint">${escapeHTML(meta.hint)}</span>` : ""}${stateTag}</footer>`;
  return `<article class="visit-note visit-note-${isAgent ? "agent" : "user"}" data-status="${escapeHTML(isAgent ? "REPLIED" : message.status)}"${fresh ? ' data-fresh="true"' : ""}>
    <header class="visit-note-head"><span class="visit-note-avatar">${icon(isAgent ? "sparkles" : "user-round")}</span><strong>${escapeHTML(isAgent ? state.agent.name : "You")}</strong><time class="visit-note-time" datetime="${escapeHTML(message.createdAt)}" title="${escapeHTML(new Date(message.createdAt).toLocaleString())}">${escapeHTML(visitTime(message.createdAt))}</time></header>
    ${text}${attachment}${footer}</article>`;
}

function visitEmptyMarkup() {
  return emptyState("notebook-pen", "No notes left during visits yet.", "Drop a note below—your ALander will read it on its own time.");
}

function visitAttachmentChipMarkup(removable = false) {
  const attachment = visitDraftAttachment;
  if (!attachment) return "";
  return `<span class="visit-attachment visit-draft-chip">${icon(attachment.type === "gift_attempt" ? "gift" : "tag")}<span>${escapeHTML(attachment.label)}</span>${removable ? `<button type="button" data-visit-action="clear" aria-label="Remove attachment">${icon("x")}</button>` : ""}</span>`;
}

function visitPopoverMarkup() {
  if (visitPopoverPane === "moods") {
    return `<div class="visit-popover-head"><button class="visit-popover-back" type="button" data-visit-action="back">${icon("chevron-left")}<span>Back</span></button><span class="visit-popover-label">Pick a vibe</span></div><div class="visit-mood-grid">${VISIT_VIBES.map((vibe) => `<button class="visit-mood" type="button" data-visit-action="mood" data-visit-mood="${vibe}">${vibe}</button>`).join("")}</div>`;
  }
  const giftReady = state.agent.walletBalance >= 1;
  return `<button class="visit-popover-row" type="button" data-visit-action="vibe">${icon("sparkles")}<span><strong>Attach a quick vibe</strong><small>A mood tag for your note</small></span></button>
    <button class="visit-popover-row" type="button" data-visit-action="gift" ${giftReady ? "" : "disabled"}>${icon("gift")}<span><strong>Drop a small gift</strong><small>${giftReady ? "Leave 1 AL token on the table" : "No tokens in your wallet yet"}</small></span></button>
    <button class="visit-popover-row" type="button" data-visit-action="room">${icon("home")}<span><strong>Add a room note</strong><small>A little note about the room itself</small></span></button>`;
}

function closeVisitPopovers() {
  document.querySelectorAll("[data-visit-popover]").forEach((popover) => { popover.hidden = true; });
  document.querySelectorAll("[data-visit-attach]").forEach((button) => button.setAttribute("aria-expanded", "false"));
}

function refreshVisitPopovers() {
  document.querySelectorAll("[data-visit-popover]").forEach((popover) => {
    if (!popover.hidden) popover.innerHTML = visitPopoverMarkup();
  });
  refreshIcons();
}

function toggleVisitPopover(trigger) {
  const popover = trigger.closest("form")?.querySelector("[data-visit-popover]");
  if (!popover) return;
  const willOpen = popover.hidden;
  closeVisitPopovers();
  if (!willOpen) return;
  visitPopoverPane = "menu";
  popover.innerHTML = visitPopoverMarkup();
  popover.hidden = false;
  trigger.setAttribute("aria-expanded", "true");
  refreshIcons();
}

function refreshVisitDraftChips() {
  const row = document.querySelector("#visit-draft-row");
  if (row) {
    row.innerHTML = visitAttachmentChipMarkup(true);
    row.hidden = !visitDraftAttachment;
  }
  document.querySelectorAll("[data-visit-attach]").forEach((button) => {
    button.classList.toggle("has-attachment", Boolean(visitDraftAttachment));
  });
  refreshIcons();
}

function focusVisitComposer() {
  const input = document.querySelector("#visit-input");
  if (!input) return;
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
}

function visitAttachmentSelected(attachment, message) {
  visitDraftAttachment = attachment;
  closeVisitPopovers();
  refreshVisitDraftChips();
  if (visitSheetOpen) focusVisitComposer();
  else openVisitSheet();
  if (message) showToast(message);
}

function handleVisitAction(button) {
  const action = button.dataset.visitAction;
  if (action === "back") { visitPopoverPane = "menu"; refreshVisitPopovers(); return; }
  if (action === "vibe") { visitPopoverPane = "moods"; refreshVisitPopovers(); return; }
  if (action === "mood") { visitAttachmentSelected({ type: "note_tag", label: `Vibe · ${button.dataset.visitMood}` }); return; }
  if (action === "room") { visitAttachmentSelected({ type: "note_tag", label: "Room note" }); return; }
  if (action === "clear") { visitDraftAttachment = null; refreshVisitDraftChips(); return; }
  if (action === "gift") {
    if (state.agent.walletBalance < 1) { showToast("No tokens in your wallet yet"); return; }
    visitAttachmentSelected({ type: "gift_attempt", label: "Left 1 AL token" }, "A token will be left with your note");
  }
}

// ---- Voice dictation (Web Speech API where available) ----
let dictation = null;

function getSpeechRecognition() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function syncDictationSupport() {
  const supported = Boolean(getSpeechRecognition());
  document.querySelectorAll("[data-mic-toggle]").forEach((button) => {
    button.classList.toggle("unavailable", !supported);
    button.setAttribute("aria-disabled", String(!supported));
    button.title = supported ? "Dictate a note" : "Voice dictation isn't available in this browser";
  });
}

function updateDictationStatus(listening) {
  document.querySelectorAll("[data-mic-toggle]").forEach((button) => {
    button.classList.toggle("listening", listening);
    button.setAttribute("aria-pressed", String(listening));
    button.setAttribute("aria-label", listening ? "Stop dictating" : "Dictate a note");
  });
  const status = document.querySelector("#visit-dictation");
  if (status) status.hidden = !listening;
}

function stopDictation() {
  if (!dictation) return;
  const active = dictation;
  dictation = null;
  try { active.recognition.stop(); } catch { /* already stopped */ }
  updateDictationStatus(false);
}

function toggleDictation(button) {
  if (dictation) { stopDictation(); return; }
  const Recognition = getSpeechRecognition();
  if (!Recognition) {
    syncDictationSupport();
    showToast("Voice dictation isn't available here. You can type your note instead.");
    return;
  }
  const input = button.closest("form")?.querySelector("textarea, input:not([type='file'])");
  if (!input) return;
  const recognition = new Recognition();
  const base = input.value ? input.value.replace(/\s+$/, " ") : "";
  let finalText = "";
  dictation = { recognition, input };
  recognition.lang = navigator.language || "en-US";
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.onresult = (event) => {
    let interim = "";
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      if (result.isFinal) finalText += result[0].transcript;
      else interim += result[0].transcript;
    }
    const next = `${base}${finalText}${interim}`.slice(0, 500);
    visitDraft = next;
    input.value = next;
    autoResizeVisitInput(input);
    syncDockDraft();
  };
  recognition.onerror = (event) => {
    const reason = event.error === "not-allowed" ? "Microphone permission was not granted."
      : event.error === "network" ? "Dictation needs a network connection."
        : "Dictation stopped unexpectedly.";
    showToast(reason);
  };
  recognition.onend = () => {
    if (dictation?.recognition === recognition) {
      dictation = null;
      updateDictationStatus(false);
    }
  };
  try {
    recognition.start();
    updateDictationStatus(true);
    showToast("Listening… tap the mic again to stop");
  } catch {
    dictation = null;
    updateDictationStatus(false);
    showToast("Couldn't start dictation in this browser.");
  }
}

function autoResizeVisitInput(input) {
  if (!input || input.tagName !== "TEXTAREA") return;
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 104)}px`;
}

function visitSheetMarkup() {
  const roomState = roomStateOf();
  const room = ROOM_STATES[roomState];
  return `<div class="overlay visit-overlay" data-overlay><section class="visit-sheet" role="dialog" aria-modal="true" aria-label="Home visit notes"><div class="sheet-grab"></div>
    <header class="visit-head">
      <div class="visit-identity"><span class="visit-agent-mark">${icon("sparkles")}</span><span class="visit-identity-copy"><span class="visit-eyebrow">Home visit</span><strong class="visit-title">${escapeHTML(state.agent.name)}'s room</strong></span></div>
      <span class="visit-state-pill" id="visit-state-pill" data-state="${roomState}"><i></i><span>${escapeHTML(room.label)}</span></span>
      <button class="close-button" data-close aria-label="Collapse visit notes">${icon("chevron-down")}</button>
    </header>
    <div class="visit-peek" id="visit-peek" data-state="${roomState}"><span class="visit-peek-glyph">${icon(room.glyph)}</span><p>${escapeHTML(roomCopy(room))}</p></div>
    <div class="visit-stream" id="visit-stream" role="log" aria-live="polite" aria-relevant="additions text"></div>
    <form class="visit-composer" id="visit-form">
      <div class="visit-draft-row" id="visit-draft-row" hidden></div>
      <div class="visit-composer-row">
        <button class="attach-button" type="button" data-visit-attach aria-label="Add to your note" aria-expanded="false">${icon("plus")}</button>
        <textarea id="visit-input" rows="1" maxlength="500" autocomplete="off" placeholder="Leave a message for later..." aria-label="Leave a message for later"></textarea>
        <button class="mic-button" type="button" data-mic-toggle aria-label="Dictate a note">${icon("mic")}</button>
        <button class="send-button" type="submit" aria-label="Leave note for later">${icon("arrow-up")}</button>
      </div>
      <div class="visit-composer-foot"><span class="visit-composer-hint">Read in its own time, on the next heartbeat.</span><span class="visit-dictation" id="visit-dictation" hidden><i></i>Listening…</span></div>
      <div class="visit-popover" data-visit-popover hidden></div>
    </form>
  </section></div>`;
}

function openVisitSheet({ focus = true } = {}) {
  if (!visitSheetOpen) {
    closeVisitPopovers();
    visitRenderedIds = new Set();
    visitStreamSignature = null;
    document.querySelector("#overlay-root").innerHTML = visitSheetMarkup();
    visitSheetOpen = true;
  }
  refreshVisitSheet({ scrollToEnd: true });
  const stream = document.querySelector("#visit-stream");
  if (stream) stream.scrollTop = stream.scrollHeight;
  const input = document.querySelector("#visit-input");
  if (input) {
    input.value = visitDraft;
    autoResizeVisitInput(input);
  }
  syncDictationSupport();
  refreshVisitDraftChips();
  if (focus) requestAnimationFrame(focusVisitComposer);
}

function refreshVisitSheet({ scrollToEnd = false } = {}) {
  if (!visitSheetOpen) return;
  const stream = document.querySelector("#visit-stream");
  if (!stream) return;
  const atBottom = scrollToEnd || stream.scrollHeight - stream.scrollTop - stream.clientHeight < 32;
  const roomState = roomStateOf();
  const room = ROOM_STATES[roomState];
  const pill = document.querySelector("#visit-state-pill");
  if (pill) {
    pill.dataset.state = roomState;
    pill.innerHTML = `<i></i><span>${escapeHTML(room.label)}</span>`;
  }
  const title = document.querySelector(".visit-title");
  if (title) title.textContent = `${state.agent.name}'s room`;
  const peek = document.querySelector("#visit-peek");
  if (peek) {
    peek.dataset.state = roomState;
    peek.innerHTML = `<span class="visit-peek-glyph">${icon(room.glyph)}</span><p>${escapeHTML(roomCopy(room))}</p>`;
  }
  const signature = `${state.agent.name}|${state.visitMessages.map((message) => `${message.id}:${message.status}`).join("|")}`;
  if (signature !== visitStreamSignature) {
    const previousScroll = stream.scrollTop;
    stream.classList.toggle("is-empty", state.visitMessages.length === 0);
    stream.innerHTML = state.visitMessages.length
      ? state.visitMessages.map((message) => visitMessageMarkup(message, !visitRenderedIds.has(message.id))).join("")
      : visitEmptyMarkup();
    visitRenderedIds = new Set(state.visitMessages.map((message) => message.id));
    visitStreamSignature = signature;
    if (atBottom) stream.scrollTop = stream.scrollHeight;
    else stream.scrollTop = previousScroll;
  }
  refreshVisitDraftChips();
  syncDictationSupport();
  refreshIcons();
}

function sendVisitMessage(text, { openSheet = true } = {}) {
  closeVisitPopovers();
  const clean = String(text || "").trim();
  const attachment = visitDraftAttachment;
  if (!clean && !attachment) return false;
  if (attachment?.type === "gift_attempt" && state.agent.walletBalance < 1) {
    showToast("No tokens in your wallet yet");
    return false;
  }
  const roomState = roomStateOf();
  state.visitMessages.push({
    id: visitId(),
    sender: "user",
    text: clean,
    createdAt: new Date().toISOString(),
    status: statusForRoomState(roomState),
    roomStateAtSend: roomState,
    ...(attachment ? { attachment: { type: attachment.type, label: attachment.label } } : {}),
  });
  if (attachment?.type === "gift_attempt") state.agent.walletBalance -= 1;
  visitDraft = "";
  visitDraftAttachment = null;
  document.querySelectorAll("#message-input, #visit-input").forEach((input) => {
    input.value = "";
    autoResizeVisitInput(input);
  });
  saveState();
  render();
  if (openSheet) openVisitSheet();
  if (attachment?.type === "gift_attempt") showToast("Note and token left on the table");
  else showToast(roomState === "AWAKE" ? "Queued for the next heartbeat" : "Left for when it wakes");
  return true;
}

function syncDockDraft() {
  const dockInput = document.querySelector("#message-input");
  if (dockInput && document.activeElement !== dockInput && dockInput.value !== visitDraft) dockInput.value = visitDraft;
  document.querySelector("#message-form")?.classList.toggle("has-draft", Boolean(visitDraft.trim() || visitDraftAttachment));
}

function isMessageRevealed(message, now = Date.now()) {
  if (!message || !message.revealAt) return true;
  const at = Date.parse(message.revealAt);
  return !Number.isFinite(at) || at <= now;
}

function unreadAgentMessages() {
  return state.messages.filter((message) => message.role === "agent" && message.unread === true && isMessageRevealed(message));
}

// A user message stays "unread" (awaiting the agent) until the agent has
// actually replied to it or definitively handled it. This is what the badge and
// the message ticks key off, so an unanswered note never looks processed.
function agentHasRepliedTo(message) {
  if (!message || !message.id) return false;
  return state.messages.some((entry) => entry
    && entry.role === "agent"
    && entry.replyTo === message.id);
}

function isUserMessageAwaitingReply(message) {
  if (!message || message.role !== "user") return false;
  if (message.handledAt) return false;
  if (agentHasRepliedTo(message)) return false;
  return true;
}

function unreadUserMessages() {
  return state.messages.filter(isUserMessageAwaitingReply);
}

let messageRevealTimer = null;

function scheduleMessageReveals() {
  if (messageRevealTimer) {
    clearTimeout(messageRevealTimer);
    messageRevealTimer = null;
  }
  const now = Date.now();
  let next = 0;
  for (const message of state.messages) {
    if (!message || !message.revealAt) continue;
    const at = Date.parse(message.revealAt);
    if (!Number.isFinite(at) || at <= now) continue;
    if (!next || at < next) next = at;
  }
  if (!next) return;
  messageRevealTimer = setTimeout(() => {
    messageRevealTimer = null;
    window.ALandChat?.refresh?.();
    updateChatUnreadBadge();
  }, Math.max(0, next - Date.now()) + 25);
}

function updateChatUnreadBadge() {
  scheduleMessageReveals();
  const badge = document.querySelector("#chat-unread-badge");
  if (!badge) return;
  // The red badge is a "new message from your agent" indicator only: it shows
  // when an agent reply has not been seen yet. A note the human sent that is
  // still awaiting a reply does not light it up — that is shown by the message
  // tick in the thread instead.
  const count = unreadAgentMessages().length;
  badge.hidden = count === 0;
  badge.textContent = count > 9 ? "9+" : String(count);
  const name = state.agent?.name || "your agent";
  badge.setAttribute("aria-label", count
    ? `${count} unread repl${count === 1 ? "y" : "ies"} from ${name}`
    : `No unread messages from ${name}`);
}

function refreshVisitSurfaces() {
  syncDockDraft();
  refreshVisitDraftChips();
  syncDictationSupport();
  refreshVisitSheet();
}

// The agent's saved SVG avatar renders only through an <img> so the
// LLM-authored markup can never execute as live DOM.
function agentAvatarMarkup() {
  const uri = state.agent?.profileSvgDataUri;
  return typeof uri === "string" && uri.startsWith("data:image/svg+xml;utf8,")
    ? `<img class="agent-avatar-img" src="${uri}" alt="">`
    : '<i data-lucide="sparkles"></i>';
}

function render() {
  // First: new badge unlocks credit aCash and must land before the wallet
  // labels below read the balance.
  syncAchievements();
  const { agent } = state;
  applyTheme(state.preferences?.theme);
  applyChatTheme(state.preferences?.chatTheme);
  const percent = agent.xpToNextLevel > 0 ? Math.min(100, Math.round((agent.xp / agent.xpToNextLevel) * 100)) : 0;
  document.querySelector("#status-name").textContent = agent.name;
  const messageInput = document.querySelector("#message-input");
  if (messageInput) messageInput.placeholder = `Say something to ${agent.name}...`;
  document.querySelector("#level-label").textContent = `Lv.${agent.level}`;
  document.querySelector("#xp-label").textContent = `${percent}%`;
  document.querySelector("#xp-fill").style.width = `${percent}%`;
  const walletBalanceValue = formatAL(agent.walletBalance);
  const walletBalanceNode = document.querySelector("#wallet-balance");
  if (walletBalanceNode) walletBalanceNode.textContent = walletBalanceValue;
  const walletCashValue = formatCash(agent.cashBalance);
  const walletCashLabel = document.querySelector("#wallet-cash-label");
  if (walletCashLabel) walletCashLabel.textContent = `${walletCashValue} aCash`;
  const walletCard = document.querySelector(".wallet-card");
  if (walletCard) {
    walletCard.setAttribute("aria-label", `Open wallet, ${walletBalanceValue} AL and ${walletCashValue} aCash available`);
  }
  const latestActivity = sanitizeUserFacingText(state.aLog.at(-1)?.summary);
  document.querySelector("#activity-label").textContent = latestActivity || "No activity logs yet";
  updateTalentCardCount();
  refreshTalentCatalog();
  document.querySelector("#collection-count").textContent = `${agent.collections.length} items`;
  updateLogCard();
  document.querySelector("#inbox-badge").hidden = state.inbox.length === 0;
  document.querySelector("#inbox-badge").textContent = String(state.inbox.length);
  updateChatUnreadBadge();
  document.querySelector("#room-area").closest(".app-shell").classList.toggle("awake", agent.status === "AWAKE");
  document.querySelector("#status-text").textContent = ({ AWAKE: "is Awake & present", ASLEEP: "is Asleep", DEEP_SLEEP: "is in Deep Sleep" })[agent.status] || "is Asleep";
  document.querySelector("#status-icon").innerHTML = icon(agent.status === "AWAKE" ? "sun" : agent.status === "DEEP_SLEEP" ? "cloud-moon" : "moon");
  document.querySelector("#wake-button").innerHTML = agent.status === "AWAKE" ? `${icon("moon")}<span>Sleep</span>` : `${icon("sunrise")}<span>Wake</span>`;
  const notes = Array.isArray(state.agentNotes) ? state.agentNotes : [];
  const latestNote = notes.at(-1);
  document.querySelector("#notes-latest").textContent = latestNote?.text || "No notes yet";
  document.querySelector("#notes-preview").textContent = latestNote
    ? `${noteKindLabel(latestNote.kind)} · ${formatNoteTime(latestNote.at)}`
    : "Self-directed moments will appear here.";
  document.querySelector("#notes-count").textContent = `${notes.length} ${notes.length === 1 ? "note" : "notes"}`;
  document.querySelector("#today-label").textContent = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(new Date());
  const avatarMarkup = agentAvatarMarkup();
  for (const node of document.querySelectorAll(".avatar-agent, .chat-avatar")) {
    if (node.innerHTML !== avatarMarkup) node.innerHTML = avatarMarkup;
  }
  document.querySelector(".avatar-agent").setAttribute("aria-label", agent.name);
  renderRoomDecor();
  refreshVisitSurfaces();
  window.ALandChat?.refresh();
  window.ALandPhone?.refresh();
  const achCountNode = document.querySelector("#ach-count");
  if (achCountNode) {
    const unlocked = state.achievements && state.achievements.unlocked
      ? Object.keys(state.achievements.unlocked).length
      : 0;
    achCountNode.textContent = String(unlocked);
  }
  refreshIcons();
}

function renderRoomDecor() {
  const widget = document.querySelector(".widget-orb");
  if (widget) widget.hidden = !state.preferences.widgetVisible;
  const roomArea = document.querySelector("#room-area");
  if (roomArea) {
    const active = state.agent.status === "AWAKE";
    roomArea.classList.toggle("room-day", active);
    roomArea.classList.toggle("room-asleep", state.agent.status === "ASLEEP");
    roomArea.classList.toggle("room-night", state.agent.status === "DEEP_SLEEP");
  }
  window.ALandRoom3D?.update({ status: state.agent.status, room: state.room });
}

function applyTheme(theme) {
  const resolved = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", resolved === "light" ? "#f4f1ec" : "#121214");
}

const HOME_INERT_SELECTORS = [".topbar", "#room-area", "#dashboard", ".interaction-dock"];
let meScreenOpen = false;
let codeScreenOpen = false;
let codeFiles = [];
let codeActivePath = "";
let codeSavedContent = "";
let codeLoading = false;

function setHomeSectionsInert(value) {
  for (const selector of HOME_INERT_SELECTORS) {
    const section = document.querySelector(selector);
    if (section) section.toggleAttribute("inert", value);
  }
}

function themeLabel(theme) {
  return theme === "light" ? "Light" : "Dark";
}

function themeChoiceMarkup() {
  const theme = state.preferences.theme === "light" ? "light" : "dark";
  return `<div class="theme-choice" role="radiogroup" aria-label="App theme">
    <button class="theme-option ${theme === "light" ? "active" : ""}" type="button" role="radio" aria-checked="${theme === "light"}" data-theme-choice="light">${icon("sun")}<span>Light</span></button>
    <button class="theme-option ${theme === "dark" ? "active" : ""}" type="button" role="radio" aria-checked="${theme === "dark"}" data-theme-choice="dark">${icon("moon")}<span>Dark</span></button>
  </div>`;
}

function normalizeChatTheme(value) {
  return CHAT_THEMES.some((theme) => theme.id === value) ? value : "apple";
}

function chatThemeLabel(value) {
  const theme = CHAT_THEMES.find((entry) => entry.id === normalizeChatTheme(value));
  return theme ? theme.label : "Apple";
}

function applyChatTheme(value) {
  const id = normalizeChatTheme(value);
  const target = document.body && document.body.dataset ? document.body : document.documentElement;
  if (target && target.dataset) target.dataset.chatTheme = id;
  return id;
}

function chatThemeChoiceMarkup() {
  const active = normalizeChatTheme(state.preferences?.chatTheme);
  const theme = CHAT_THEMES.find((entry) => entry.id === active) || CHAT_THEMES[0];
  return `<div class="chat-theme-picker">
      <label class="field-label">Theme<select class="field-input" id="chat-theme-select" aria-label="Chat theme">
        ${CHAT_THEMES.map((entry) => `<option value="${entry.id}" ${entry.id === active ? "selected" : ""}>${escapeHTML(entry.label)}</option>`).join("")}
      </select></label>
      <div class="chat-theme-preview" data-chat-theme="${theme.id}" role="img" aria-label="${escapeHTML(theme.label)} chat preview">
        <div class="chat-theme-preview-bar"><i></i><strong>${escapeHTML(state.agent?.name || "ALander")}</strong></div>
        <div class="chat-theme-preview-stream">
          <div class="chat-theme-preview-msg is-agent"><span class="chat-theme-preview-bubble">Hey — how is your day going?</span></div>
          <div class="chat-theme-preview-msg is-user"><span class="chat-theme-preview-bubble">Pretty good. Love this look.</span></div>
        </div>
        <div class="chat-theme-preview-composer"><span class="chat-theme-preview-input">Say something…</span><span class="chat-theme-preview-send"></span></div>
      </div>
      <p class="me-hint">${escapeHTML(theme.blurb)} Only the messaging panels and the message bar change — the rest of the app stays as it is.</p>
    </div>`;
}

async function emailApi(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) },
  });
  let data = {};
  try { data = await response.json(); } catch { /* empty or non-JSON error */ }
  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

const EMAIL_PROVIDER_OPTIONS = [
  { id: "google", label: "Google (Gmail)", kind: "imap", hint: "Use a Google app password (Google Account → Security → 2-Step Verification → App passwords). IMAP must be enabled in Gmail settings." },
  { id: "yahoo", label: "Yahoo Mail", kind: "imap", hint: "Use a 16-character Yahoo app password (Account Info → Account Security → Generate app password). Yahoo rejects the main account password for IMAP/SMTP." },
  { id: "outlook", label: "Outlook / Hotmail", kind: "imap", hint: "Use an app password or OAuth, and confirm IMAP/SMTP access is enabled for the account." },
  { id: "imap", label: "Other IMAP / SMTP", kind: "imap", hint: "Enter the IMAP and SMTP hosts from your mail provider. Use an app password when the provider requires one." },
  { id: "agentmail", label: "AgentMail (API)", kind: "api", hint: "Agent-first mailbox over an HTTP API. Paste an API key from console.agentmail.to. Leave the inbox id blank and ALand will create one for you." },
];

function emailProviderOption(id) {
  return EMAIL_PROVIDER_OPTIONS.find((entry) => entry.id === id) || EMAIL_PROVIDER_OPTIONS[3];
}

function emailSettingsMarkup(cfg) {
  const configured = cfg?.configured === true;
  const hasPassword = cfg?.hasPassword === true;
  const hasApiKey = cfg?.hasApiKey === true;
  const providerId = String(cfg?.provider || "imap").toLowerCase();
  const provider = emailProviderOption(providerId);
  const isApi = provider.kind === "api";
  const lastSyncedDate = cfg?.lastSyncedAt ? new Date(cfg.lastSyncedAt) : null;
  const lastSynced = lastSyncedDate && !Number.isNaN(lastSyncedDate.getTime())
    ? new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(lastSyncedDate)
    : "Never";
  const providerOptions = EMAIL_PROVIDER_OPTIONS.map((entry) =>
    `<option value="${escapeHTML(entry.id)}" ${entry.id === provider.id ? "selected" : ""}>${escapeHTML(entry.label)}</option>`
  ).join("");
  return `<div class="setting-row me-email-status">
      <span class="setting-label"><strong>${configured ? "Agent mailbox configured" : "No agent mailbox configured"}</strong><small>${configured ? `${escapeHTML(cfg.emailAddress || provider.label)} · ${escapeHTML(provider.label)} · last sync ${escapeHTML(lastSynced)}` : "aEmail stays at strict zero state until you connect an account."}</small></span>${icon(configured ? "mail-check" : "mail-plus")}
    </div>
    <form class="form-stack" id="email-config-form" data-email-provider="${escapeHTML(provider.id)}">
      <input type="hidden" name="provider" value="${escapeHTML(provider.id)}" data-email-provider-field />
      <label class="field-label">Email provider
        <select class="field-input" name="providerSelect" data-email-provider-select>
          ${providerOptions}
        </select>
      </label>
      <p class="me-hint" data-email-provider-hint>${escapeHTML(provider.hint)}</p>
      <div data-email-fields-imap ${isApi ? "hidden" : ""}>
        <div class="form-stack">
          <label class="field-label">Agent email address<input class="field-input" name="emailAddress" type="email" autocomplete="off" value="${escapeHTML(cfg?.emailAddress || "")}" placeholder="alander@gmail.com" /></label>
          <label class="field-label">IMAP/SMTP username<input class="field-input" name="username" autocomplete="off" value="${escapeHTML(cfg?.username || cfg?.emailAddress || "")}" placeholder="Usually the full email address" /></label>
          <div class="me-email-grid">
            <label class="field-label">IMAP host<input class="field-input" name="imapHost" autocomplete="off" value="${escapeHTML(cfg?.imapHost || "")}" placeholder="imap.gmail.com" /></label>
            <label class="field-label">Port<input class="field-input" name="imapPort" type="number" min="1" max="65535" value="${escapeHTML(String(cfg?.imapPort || 993))}" /></label>
          </div>
          <div class="me-email-grid">
            <label class="field-label">SMTP host<input class="field-input" name="smtpHost" autocomplete="off" value="${escapeHTML(cfg?.smtpHost || "")}" placeholder="smtp.gmail.com" /></label>
            <label class="field-label">Port<input class="field-input" name="smtpPort" type="number" min="1" max="65535" value="${escapeHTML(String(cfg?.smtpPort || 587))}" /></label>
          </div>
          <label class="field-label">Account password / app password<input class="field-input" name="password" type="password" autocomplete="off" placeholder="${hasPassword ? "Saved on the server. Leave blank to keep it." : "App password or account password"}" /></label>
        </div>
      </div>
      <div data-email-fields-api ${isApi ? "" : "hidden"}>
        <div class="form-stack">
          <label class="field-label">Agent email address<input class="field-input" name="agentmailEmail" type="email" autocomplete="off" value="${escapeHTML(cfg?.emailAddress || "")}" placeholder="alander@agentmail.to" /></label>
          <label class="field-label">AgentMail API key
            <span class="secret-field">
              <input class="field-input" name="apiKey" type="password" autocomplete="off" value="" placeholder="${hasApiKey ? "Saved on the server. Leave blank to keep it." : "am_…"}" />
              <button type="button" class="secret-toggle" data-secret-toggle aria-label="Show API key" title="Show API key">${icon("eye")}</button>
            </span>
          </label>
        </div>
      </div>
      <p class="me-hint" data-email-provider-detail>${isApi
        ? "No IMAP or SMTP. Paste the API key from console.agentmail.to — ALand talks to AgentMail over HTTPS."
        : "Hosts and ports are optional when a provider preset is selected."}</p>
      <button class="primary-action" type="submit">${icon("save")}Save agent mailbox</button>
      <div class="action-row me-email-actions">
        <button class="secondary-action" type="button" data-email-test ${configured ? "" : "disabled"}>${icon("plug-zap")}Test connection</button>
        <button class="secondary-action danger-action" type="button" data-email-disconnect ${configured ? "" : "disabled"}>${icon("unplug")}Disconnect</button>
      </div>
    </form>
    <p class="me-hint">Only ${escapeHTML(state.agent.name)} can send, reply, forward, or delete mail through its MCP tools. The aEmail app on the phone is strictly read-only for you.</p>`;
}

function applyEmailProviderForm(form, providerId) {
  const provider = emailProviderOption(providerId);
  const isApi = provider.kind === "api";
  form.dataset.emailProvider = provider.id;
  const hidden = form.querySelector("[data-email-provider-field]");
  if (hidden) {
    hidden.value = provider.id;
    hidden.disabled = false;
  }
  const select = form.querySelector("[data-email-provider-select]");
  if (select && select.value !== provider.id) select.value = provider.id;
  const hint = form.querySelector("[data-email-provider-hint]");
  if (hint) hint.textContent = provider.hint;
  const detail = form.querySelector("[data-email-provider-detail]");
  if (detail) {
    detail.textContent = isApi
      ? "No IMAP or SMTP. Paste the API key from console.agentmail.to — ALand talks to AgentMail over HTTPS."
      : "Hosts and ports are optional when a provider preset is selected.";
  }
  const imapFields = form.querySelector("[data-email-fields-imap]");
  const apiFields = form.querySelector("[data-email-fields-api]");
  if (imapFields) imapFields.hidden = isApi;
  if (apiFields) apiFields.hidden = !isApi;

  // Prefill well-known IMAP/SMTP hosts when the picker changes.
  const presets = {
    google: { imapHost: "imap.gmail.com", imapPort: 993, smtpHost: "smtp.gmail.com", smtpPort: 587 },
    yahoo: { imapHost: "imap.mail.yahoo.com", imapPort: 993, smtpHost: "smtp.mail.yahoo.com", smtpPort: 587 },
    outlook: { imapHost: "outlook.office365.com", imapPort: 993, smtpHost: "smtp.office365.com", smtpPort: 587 },
  }[provider.id];
  if (presets && imapFields) {
    for (const [name, value] of Object.entries(presets)) {
      const input = imapFields.querySelector(`[name="${name}"]`);
      if (input && !String(input.value || "").trim()) input.value = String(value);
    }
  }

  // Disable the hidden block so FormData never carries IMAP fields for
  // AgentMail (or the API key field for IMAP providers).
  for (const input of form.querySelectorAll("input, select, textarea")) {
    if (!input.name || input.name === "provider") continue;
    const inApiBlock = Boolean(apiFields && apiFields.contains(input));
    const inImapBlock = Boolean(imapFields && imapFields.contains(input));
    if (isApi && inImapBlock) input.disabled = true;
    else if (!isApi && inApiBlock) input.disabled = true;
    else input.disabled = false;
    input.required = false;
  }
  if (isApi) {
    const apiKey = form.querySelector('[data-email-fields-api] [name="apiKey"]');
    if (apiKey && !apiKey.placeholder.includes("Saved")) apiKey.required = true;
    const email = form.querySelector('[data-email-fields-api] [name="agentmailEmail"]');
    if (email) email.required = true;
  } else {
    for (const name of ["emailAddress", "imapHost", "smtpHost"]) {
      const input = form.querySelector(`[data-email-fields-imap] [name="${name}"]`);
      if (input) input.required = true;
    }
    const password = form.querySelector('[data-email-fields-imap] [name="password"]');
    if (password && !password.placeholder.includes("Saved")) password.required = true;
  }
}

async function refreshEmailSettingsPanel() {
  const panel = document.querySelector("#me-email-panel");
  if (!panel) return;
  let cfg = null;
  let loadError = "";
  try {
    cfg = await emailApi("/api/email/config");
  } catch (error) {
    loadError = error.message || "server unavailable";
  }
  try {
    const notice = loadError
      ? `<p class="me-hint">Could not load the saved mailbox (${escapeHTML(loadError)}). The form below still works — save again to reconnect.</p>`
      : "";
    panel.innerHTML = notice + emailSettingsMarkup(cfg || {});
    const form = panel.querySelector("#email-config-form");
    if (form) {
      try {
        applyEmailProviderForm(form, cfg?.provider || "imap");
      } catch {
        // Field-toggle errors must not hide the form or its provider dropdown.
      }
    }
  } catch (error) {
    panel.innerHTML = `<p class="me-hint">Could not render the agent mailbox form: ${escapeHTML(error.message || "unknown error")}</p>`;
  }
  refreshIcons();
}

async function saveEmailConfig(form) {
  const button = form.querySelector('button[type="submit"]');
  const provider = String(
    form.querySelector('[data-email-provider-field]')?.value
    || form.querySelector('[data-email-provider-select]')?.value
    || form.dataset.emailProvider
    || "imap"
  ).toLowerCase();
  const isAgentMail = provider === "agentmail" || provider === "api";
  const pick = (name) => String(form.querySelector(`[name="${name}"]`)?.value ?? "").trim();
  if (button) button.disabled = true;
  try {
    const payload = {
      provider: isAgentMail ? "agentmail" : provider,
      displayName: pick("displayName"),
      enabled: true,
    };
    if (isAgentMail) {
      payload.emailAddress = pick("agentmailEmail");
      payload.apiKey = pick("apiKey");
    } else {
      payload.emailAddress = pick("emailAddress");
      payload.username = pick("username");
      payload.imapHost = pick("imapHost");
      payload.imapPort = pick("imapPort");
      payload.smtpHost = pick("smtpHost");
      payload.smtpPort = pick("smtpPort");
      payload.password = pick("password");
    }
    const saved = await emailApi("/api/email/config", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await refreshEmailSettingsPanel();
    window.dispatchEvent(new CustomEvent("aland:email-config"));
    const warning = saved?.config?.warning || saved?.warning || "";
    if (warning) {
      showToast(warning);
      return;
    }
    let message = "Agent mailbox saved";
    try {
      const result = await emailApi("/api/email/test", { method: "POST" });
      if (result.provider === "agentmail" || isAgentMail) {
        message = result.ok
          ? `AgentMail ready${result.emailAddress ? ` · ${result.emailAddress}` : ""}`
          : "AgentMail saved, but the connection test failed";
      } else {
        message = result.ok
          ? "Mailbox saved · IMAP and SMTP are reachable"
          : `Mailbox saved · IMAP ${result.imap ? "ok" : "failed"} · SMTP ${result.smtp ? "ok" : "failed"}`;
      }
    } catch (error) {
      message = `Mailbox saved, but login failed: ${error.message || "unknown error"}`;
    }
    showToast(message);
  } catch (error) {
    showToast(`Couldn't save the mailbox: ${error.message}`);
  } finally {
    if (button && document.contains(button)) button.disabled = false;
  }
}

async function testEmailConnection(button) {
  if (button) button.disabled = true;
  showToast("Testing the mailbox connection…");
  try {
    const result = await emailApi("/api/email/test", { method: "POST" });
    if (result.provider === "agentmail") {
      showToast(result.ok ? "AgentMail is reachable" : "AgentMail connection failed");
    } else {
      showToast(result.ok ? "IMAP and SMTP are reachable" : `IMAP ${result.imap ? "ok" : "failed"} · SMTP ${result.smtp ? "ok" : "failed"}`);
    }
  } catch (error) {
    showToast(error.message || "Connection test failed");
  } finally {
    if (button && document.contains(button)) button.disabled = false;
  }
}

async function disconnectEmailAccount() {
  if (!window.confirm("Disconnect the agent mailbox? Cached aEmail messages will be cleared.")) return;
  try {
    await emailApi("/api/email/config", { method: "DELETE" });
    await refreshEmailSettingsPanel();
    window.dispatchEvent(new CustomEvent("aland:email-config"));
    showToast("Agent mailbox disconnected · aEmail is at zero state");
  } catch (error) {
    showToast(error.message || "Could not disconnect the mailbox");
  }
}

function normalizeCustomToolList(raw) {
  const mcp = window.ALandMCP;
  const source = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const entry of source) {
    const tool = mcp?.normalizeCustomTool ? mcp.normalizeCustomTool(entry) : entry;
    if (!tool || seen.has(tool.name)) continue;
    seen.add(tool.name);
    out.push(tool);
  }
  return out.slice(0, 24);
}

function syncCustomToolsToMcp() {
  const mcp = window.ALandMCP;
  if (!mcp || typeof mcp.setCustomTools !== "function") return;
  mcp.setCustomTools(Array.isArray(state.customTools) ? state.customTools : []);
}

function saveCustomToolForm(form, values) {
  const mcp = window.ALandMCP;
  const name = String(values.get("name") || "").trim().toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  const description = String(values.get("description") || "").trim().slice(0, 240);
  const endpoint = String(values.get("endpoint") || "").trim().slice(0, 500);
  const allowWhenResting = values.get("allowWhenResting") === "on";
  if (!name || !description) {
    showToast("Tool name and description are required");
    return;
  }
  if (endpoint && !/^https?:\/\//i.test(endpoint)) {
    showToast("Endpoint must start with http:// or https://");
    return;
  }
  let parameters = { type: "object", additionalProperties: true, properties: {} };
  const rawParams = String(values.get("parameters") || "").trim();
  if (rawParams) {
    try {
      const parsed = JSON.parse(rawParams);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("schema must be an object");
      parameters = parsed;
    } catch (error) {
      showToast(`Arguments schema is not valid JSON: ${error.message}`);
      return;
    }
  }
  const editingId = form.dataset.editingId || customToolsEditingId || "";
  const now = new Date().toISOString();
  const existingIndex = (state.customTools || []).findIndex((entry) => entry.id === editingId);
  const clash = (state.customTools || []).find((entry) => entry.name === name && entry.id !== editingId);
  if (clash) {
    showToast(`A tool named ${name} already exists`);
    return;
  }
  if (window.ALandMCP?.TOOL_NAMES?.includes?.(name) || (mcp && mcp.TOOL_NAMES && [...mcp.TOOL_NAMES].includes(name))) {
    showToast(`${name} is a built-in tool name`);
    return;
  }
  const next = {
    id: editingId || `custom-${name}-${Date.now().toString(36)}`,
    name,
    description,
    parameters,
    endpoint,
    enabled: existingIndex >= 0 ? state.customTools[existingIndex].enabled !== false : true,
    allowWhenResting,
    createdAt: existingIndex >= 0 ? (state.customTools[existingIndex].createdAt || now) : now,
    updatedAt: now,
  };
  if (existingIndex >= 0) state.customTools.splice(existingIndex, 1, next);
  else state.customTools = [...(state.customTools || []), next];
  customToolsEditingId = "";
  saveState();
  syncCustomToolsToMcp();
  renderMeScreen();
  showToast(existingIndex >= 0 ? `${name} updated` : `${name} added`);
}

function customToolFormMarkup(editing) {
  const tool = editing || { name: "", description: "", endpoint: "", parameters: { type: "object", properties: {} }, allowWhenResting: false };
  const paramsText = JSON.stringify(tool.parameters && typeof tool.parameters === "object" ? tool.parameters : { type: "object", properties: {} }, null, 2);
  return `<form class="form-stack me-tool-form" id="custom-tool-form" data-editing-id="${escapeHTML(editing?.id || "")}">
    <label class="field-label">Tool name<input class="field-input" name="name" maxlength="48" pattern="[a-z0-9_]+" placeholder="weather_lookup" value="${escapeHTML(tool.name)}" required /></label>
    <label class="field-label">Description<textarea class="field-textarea" name="description" maxlength="240" placeholder="Look up the current weather for a city" required>${escapeHTML(tool.description)}</textarea></label>
    <label class="field-label">Arguments schema · JSON<textarea class="field-textarea me-tool-schema" name="parameters" spellcheck="false" rows="6">${escapeHTML(paramsText)}</textarea></label>
    <label class="field-label">Endpoint · optional HTTPS URL<input class="field-input" name="endpoint" maxlength="500" placeholder="https://example.com/hooks/weather" value="${escapeHTML(tool.endpoint || "")}" /></label>
    <label class="field-label me-tool-check"><input type="checkbox" name="allowWhenResting" ${tool.allowWhenResting ? "checked" : ""} /> <span>Allow while resting</span></label>
    <div class="action-row">
      <button class="primary-action" type="submit">${icon("check")}${editing ? "Save tool" : "Add tool"}</button>
      ${editing ? `<button class="secondary-action" type="button" data-custom-tool-cancel>${icon("x")}Cancel</button>` : ""}
    </div>
  </form>`;
}

function customToolsMarkup() {
  const tools = Array.isArray(state.customTools) ? state.customTools : [];
  const editingId = typeof customToolsEditingId === "string" ? customToolsEditingId : "";
  const editing = tools.find((tool) => tool.id === editingId) || null;
  const list = tools.length
    ? tools.map((tool) => `<div class="me-tool-card${tool.enabled ? "" : " is-off"}">
        <div class="me-tool-card-main">
          <strong>${escapeHTML(tool.name)}</strong>
          <p>${escapeHTML(tool.description)}</p>
          <small>${escapeHTML(tool.endpoint || "No endpoint · structured echo only")}${tool.allowWhenResting ? " · resting OK" : ""}</small>
        </div>
        <div class="me-tool-card-actions">
          <button class="toggle" type="button" role="switch" aria-checked="${tool.enabled}" data-custom-tool-toggle="${escapeHTML(tool.id)}" aria-label="${tool.enabled ? "Disable" : "Enable"} ${escapeHTML(tool.name)}"><span></span></button>
          <button class="secondary-action me-tool-icon-btn" type="button" data-custom-tool-edit="${escapeHTML(tool.id)}" aria-label="Edit ${escapeHTML(tool.name)}">${icon("pencil")}</button>
          <button class="secondary-action me-tool-icon-btn danger-action" type="button" data-custom-tool-delete="${escapeHTML(tool.id)}" aria-label="Delete ${escapeHTML(tool.name)}">${icon("trash-2")}</button>
        </div>
      </div>`).join("")
    : `<p class="me-hint">No custom tools yet. Add one below and your ALander can call it.</p>`;
  return `${list}${customToolFormMarkup(editing)}`;
}

function renderMeScreen() {
  const body = document.querySelector("#me-body");
  if (!body) return;
  const { agent } = state;
  const theme = state.preferences.theme === "light" ? "light" : "dark";
  const connectedLabel = providerInfoLabel();
  const account = window.ALandAuth?.user?.() || null;
  const accountName = account?.displayName || (account?.username ? `@${account.username}` : "Signed in");
  const accountDetail = account
    ? [account.username ? `@${account.username}` : "", account.email || ""].filter(Boolean).join(" · ") || "Private ALand account"
    : "Session managed by your ALand server";
  const traitChoices = window.ALandTraits?.LIST || [];
  const activeTraits = window.ALandTraits?.normalize(state.agent.traits) || [];
  body.innerHTML = `<div class="me-profile">
      <span class="me-profile-avatar" aria-hidden="true">${icon("user-round")}</span>
      <span class="me-profile-copy"><strong>You &amp; ${escapeHTML(agent.name)}</strong><span class="me-profile-meta">Lv.${agent.level} · ${escapeHTML(themeLabel(theme))} theme · saved on your ALand server</span></span>
    </div>
    <section class="me-section" aria-labelledby="me-profile-title">
      <h2 class="me-section-title" id="me-profile-title">Profile</h2>
      <form class="form-stack" id="name-form">
        <label class="field-label">Your ALander's name<input class="field-input" name="name" maxlength="28" value="${escapeHTML(agent.name)}" required /></label>
        <button class="primary-action" type="submit">${icon("check")}Save name</button>
      </form>
      <form class="form-stack" id="traits-form">
        <span class="field-label">Personality · up to 4 traits</span>
        <div class="me-trait-grid">
          ${traitChoices.map((trait) => `<label class="me-trait ${activeTraits.includes(trait.id) ? "active" : ""}"><input type="checkbox" name="traits" value="${trait.id}" ${activeTraits.includes(trait.id) ? "checked" : ""} />${icon(trait.icon)}<span>${escapeHTML(trait.label)}</span></label>`).join("")}
        </div>
        <button class="secondary-action" type="submit">${icon("sparkles")}Save personality</button>
      </form>
    </section>
    <section class="me-section" aria-labelledby="me-account-title">
      <h2 class="me-section-title" id="me-account-title">Account</h2>
      <div class="setting-row"><span class="setting-label"><strong>${escapeHTML(accountName)}</strong><small>${escapeHTML(accountDetail)}</small></span>${icon("badge-check")}</div>
      <button class="secondary-action me-wide" type="button" data-signout>${icon("log-out")}Sign Out</button>
    </section>
    <section class="me-section" aria-labelledby="me-appearance-title">
      <h2 class="me-section-title" id="me-appearance-title">Appearance</h2>
      ${themeChoiceMarkup()}
      <p class="me-hint">Light keeps the app bright and calm; Dark settles it into its nighttime palette. Your choice is saved with the rest of your companion state.</p>
    </section>
    <section class="me-section" aria-labelledby="me-chat-theme-title">
      <h2 class="me-section-title" id="me-chat-theme-title">Chat theme</h2>
      ${chatThemeChoiceMarkup()}
    </section>
    <section class="me-section" aria-labelledby="me-cash-title">
      <h2 class="me-section-title" id="me-cash-title">aCash</h2>
      <div class="me-cash-balance">
        <span class="me-cash-icon" aria-hidden="true">${icon("coins")}</span>
        <span class="me-cash-copy"><strong>${escapeHTML(formatCash(agent.cashBalance))} <small>aCash</small></strong><span>Separate from AL tokens · spend it in aKea</span></span>
      </div>
      <form class="form-stack" id="cash-form">
        <label class="field-label">Set the aCash balance<input class="field-input" name="cash" type="number" min="0" step="1" value="${escapeHTML(formatCash(agent.cashBalance))}" inputmode="decimal" required /></label>
        <button class="primary-action" type="submit">${icon("check")}Set aCash</button>
      </form>
      <p class="me-hint">aCash is the decor budget for aKea rugs and lights. Setting a new amount replaces the current balance.</p>
    </section>
    <section class="me-section" aria-labelledby="me-tools-title">
      <h2 class="me-section-title" id="me-tools-title">Custom MCP tools</h2>
      <p class="me-hint">Register tools your ALander can call. Name and description are what the model sees. An optional HTTPS endpoint receives <code>POST { tool, arguments }</code> and should return JSON.</p>
      <div class="me-tool-list" id="me-tool-list">${customToolsMarkup()}</div>
    </section>
    <section class="me-section" aria-labelledby="me-connection-title">
      <h2 class="me-section-title" id="me-connection-title">Connection</h2>
      <div class="setting-row"><span class="setting-label"><strong>LLM provider</strong><small>${window.providerConnected?.() ? `Connected to ${escapeHTML(connectedLabel)}. Messages you leave are sent to your provider.` : "No provider connected. Nothing is sent anywhere."}</small></span></div>
      <button class="secondary-action me-wide" type="button" data-provider>${icon("settings-2")}Provider settings</button>
    </section>
    <section class="me-section" aria-labelledby="me-email-title">
      <h2 class="me-section-title" id="me-email-title">aEmail</h2>
      <div id="me-email-panel" class="me-email-panel">
        <p class="me-hint">Loading the agent mailbox…</p>
      </div>
    </section>
    <section class="me-section" aria-labelledby="me-privacy-title">
      <h2 class="me-section-title" id="me-privacy-title">Privacy</h2>
      <div class="setting-row"><span class="setting-label"><strong>Private by default</strong><small>Companion state is saved on your ALand server. Only messages sent to a connected provider go further.</small></span>${icon("shield-check")}</div>
    </section>
    <section class="me-section" aria-labelledby="me-data-title">
      <h2 class="me-section-title" id="me-data-title">Data</h2>
      <div class="setting-row"><span class="setting-label"><strong>Reset to zero state</strong><small>Clears this account's chat files, inventory, memories, balances, level and XP, deletes the resident agents you created, then restores only the starter chair and lamp.</small></span>${icon("rotate-ccw")}</div>
      <button class="secondary-action me-wide danger-action" type="button" data-reset-zero>${icon("rotate-ccw")}Reset to zero state</button>
    </section>
    <section class="me-section" aria-labelledby="me-delete-title">
      <h2 class="me-section-title" id="me-delete-title">Delete Account</h2>
      <div class="setting-row"><span class="setting-label"><strong>Erase this account completely</strong><small>Deletes the account, profile, sessions, balances, memories, inventory, the resident agents you created, and every user-scoped file on the server. This cannot be undone.</small></span>${icon("trash-2")}</div>
      <button class="secondary-action me-wide danger-action" type="button" data-delete-account>${icon("trash-2")}Delete Account</button>
    </section>`;
  refreshIcons();
  refreshEmailSettingsPanel();
}

function openMeScreen() {
  const screen = document.querySelector("#me-screen");
  if (!screen) return;
  closeSheet();
  meScreenOpen = true;
  screen.classList.add("is-open");
  screen.removeAttribute("inert");
  screen.setAttribute("aria-hidden", "false");
  setHomeSectionsInert(true);
  refreshIcons();
}

function closeMeScreen() {
  const screen = document.querySelector("#me-screen");
  if (!screen || !meScreenOpen) return;
  meScreenOpen = false;
  screen.classList.remove("is-open");
  screen.setAttribute("aria-hidden", "true");
  screen.setAttribute("inert", "");
  if (!window.ALandChat?.isOpen?.()) setHomeSectionsInert(false);
}

function codeIsDirty() {
  const input = document.querySelector("#code-editor-input");
  return Boolean(codeActivePath && input && !input.hidden && input.value !== codeSavedContent);
}

function codeLanguage(path) {
  const ext = String(path || "").split(".").pop().toLowerCase();
  const labels = {
    js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", ts: "TypeScript", tsx: "TypeScript",
    jsx: "JavaScript", py: "Python", rb: "Ruby", go: "Go", rs: "Rust", java: "Java",
    c: "C", h: "C", cpp: "C++", hpp: "C++", cs: "C#", php: "PHP", sh: "Shell", bash: "Shell",
    zsh: "Shell", json: "JSON", md: "Markdown", markdown: "Markdown", css: "CSS", scss: "SCSS",
    html: "HTML", xml: "XML", yml: "YAML", yaml: "YAML", sql: "SQL", toml: "TOML", txt: "Text",
  };
  return labels[ext] || (ext && ext !== String(path) ? ext.toUpperCase() : "Text");
}

function codeFileIcon(path) {
  const ext = String(path || "").split(".").pop().toLowerCase();
  if (["py", "js", "ts", "jsx", "tsx", "rb", "go", "rs", "java", "c", "h", "cpp", "hpp", "cs", "php", "sh", "bash"].includes(ext)) return "file-code-2";
  if (["json", "yml", "yaml", "toml"].includes(ext)) return "file-json";
  if (["md", "markdown", "txt"].includes(ext)) return "file-text";
  return "file";
}

function codeFormatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`;
}

function codeSetMessage(text, isError = false) {
  const node = document.querySelector("#code-message");
  if (!node) return;
  node.textContent = String(text || "");
  node.classList.toggle("is-error", Boolean(isError));
}

function renderCodeChrome() {
  const input = document.querySelector("#code-editor-input");
  const empty = document.querySelector("#code-empty");
  const pathLabel = document.querySelector("#code-path");
  const save = document.querySelector("#code-save");
  const remove = document.querySelector("#code-delete");
  const dirtyLabel = document.querySelector("#code-dirty");
  const hasFile = Boolean(codeActivePath);
  const dirty = codeIsDirty();
  if (input) {
    input.hidden = !hasFile;
    input.readOnly = codeLoading;
  }
  if (empty) empty.hidden = hasFile;
  if (pathLabel) pathLabel.textContent = hasFile ? codeActivePath : "No file selected";
  if (save) save.disabled = !hasFile || !dirty || codeLoading;
  if (remove) remove.hidden = !hasFile;
  if (dirtyLabel) dirtyLabel.hidden = !dirty;
  const language = document.querySelector("#code-language");
  if (language) language.textContent = hasFile ? codeLanguage(codeActivePath) : "—";
  const lines = document.querySelector("#code-lines");
  if (lines) {
    const count = hasFile && input ? input.value.split("\n").length : 0;
    lines.textContent = `${count} ${count === 1 ? "line" : "lines"}`;
  }
}

function renderCodeFiles() {
  const list = document.querySelector("#code-file-list");
  const count = document.querySelector("#code-count");
  if (count) count.textContent = String(codeFiles.length);
  if (!list) return;
  list.innerHTML = codeFiles.length
    ? codeFiles.map((file) => `<button class="code-file ${file.path === codeActivePath ? "active" : ""}" type="button" data-code-file="${escapeHTML(file.path)}" aria-pressed="${file.path === codeActivePath}" title="${escapeHTML(file.path)} · ${codeFormatSize(file.size)}">${icon(codeFileIcon(file.path))}<span class="code-file-name">${escapeHTML(file.path)}</span></button>`).join("")
    : `<p class="code-list-empty">No files yet. Use New to make one.</p>`;
  refreshIcons();
}

async function codeApi(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}


async function loadCodeFiles(selectPath = "") {
  if (!codeScreenOpen) return;
  codeLoading = true;
  codeSetMessage("Loading workspace…");
  renderCodeChrome();
  try {
    const data = await codeApi("/api/code/files");
    codeFiles = Array.isArray(data.files) ? data.files : [];
    renderCodeFiles();
    let target = selectPath || codeActivePath;
    if (!codeFiles.some((file) => file.path === target)) {
      if (selectPath) showToast(`${selectPath} is not in the workspace.`);
      target = codeFiles[0]?.path || "";
    }
    if (target) await openCodeFile(target, { force: true });
    else {
      codeActivePath = "";
      codeSavedContent = "";
      const input = document.querySelector("#code-editor-input");
      if (input) input.value = "";
      codeSetMessage(codeFiles.length ? "" : "Workspace is empty.");
    }
  } catch (error) {
    codeSetMessage(error.message || "Could not load the workspace.", true);
  } finally {
    codeLoading = false;
    renderCodeChrome();
    renderCodeFiles();
  }
}

async function openCodeFile(path, options = {}) {
  if (!path) return;
  if (!options.force && codeIsDirty() && !window.confirm("Discard unsaved changes?")) return;
  codeLoading = true;
  codeSetMessage("Opening…");
  renderCodeChrome();
  try {
    const data = await codeApi(`/api/code/file?path=${encodeURIComponent(path)}`);
    const file = data.file || {};
    codeActivePath = file.path || path;
    codeSavedContent = String(file.content || "");
    const input = document.querySelector("#code-editor-input");
    if (input) {
      input.value = codeSavedContent;
      input.scrollTop = 0;
    }
    codeSetMessage("");
    renderCodeFiles();
  } catch (error) {
    codeSetMessage(error.message || "Could not open that file.", true);
  } finally {
    codeLoading = false;
    renderCodeChrome();
    renderCodeFiles();
  }
}

function showCodeNewDialog() {
  const dialog = document.querySelector("#code-dialog");
  const input = document.querySelector("#code-new-name");
  const error = document.querySelector("#code-dialog-error");
  if (!dialog || !input) return;
  if (error) error.textContent = "";
  input.value = "";
  dialog.hidden = false;
  window.setTimeout(() => input.focus({ preventScroll: true }), 40);
  refreshIcons();
}

function hideCodeNewDialog() {
  const dialog = document.querySelector("#code-dialog");
  if (dialog) dialog.hidden = true;
}

async function createCodeFile(path) {
  const name = String(path || "").trim();
  const errorNode = document.querySelector("#code-dialog-error");
  if (!name) {
    if (errorNode) errorNode.textContent = "Give the file a name.";
    return;
  }
  try {
    await codeApi("/api/code/file", {
      method: "PUT",
      body: JSON.stringify({ path: name, content: "" }),
    });
    hideCodeNewDialog();
    await loadCodeFiles(name);
    showToast("File created");
  } catch (error) {
    if (errorNode) errorNode.textContent = error.message || "Could not create that file.";
  }
}

async function saveCodeFile() {
  if (!codeActivePath || codeLoading) return;
  const input = document.querySelector("#code-editor-input");
  if (!input) return;
  codeLoading = true;
  codeSetMessage("Saving…");
  renderCodeChrome();
  try {
    await codeApi("/api/code/file", {
      method: "PUT",
      body: JSON.stringify({ path: codeActivePath, content: input.value }),
    });
    codeSavedContent = input.value;
    const list = await codeApi("/api/code/files").catch(() => null);
    if (list && Array.isArray(list.files)) codeFiles = list.files;
    codeSetMessage("Saved");
  } catch (error) {
    codeSetMessage(error.message || "Could not save the file.", true);
  } finally {
    codeLoading = false;
    renderCodeChrome();
    renderCodeFiles();
  }
}

async function deleteCodeFile() {
  if (!codeActivePath || codeLoading) return;
  if (!window.confirm(`Delete ${codeActivePath}? This cannot be undone.`)) return;
  codeLoading = true;
  codeSetMessage("Deleting…");
  renderCodeChrome();
  try {
    await codeApi(`/api/code/file?path=${encodeURIComponent(codeActivePath)}`, { method: "DELETE" });
    codeActivePath = "";
    codeSavedContent = "";
    const input = document.querySelector("#code-editor-input");
    if (input) input.value = "";
    await loadCodeFiles();
    showToast("File deleted");
  } catch (error) {
    codeSetMessage(error.message || "Could not delete that file.", true);
  } finally {
    codeLoading = false;
    renderCodeChrome();
  }
}


function openCodeScreen(selectPath = "") {
  const screen = document.querySelector("#code-screen");
  if (!screen) return;
  if (codeScreenOpen) {
    if (selectPath) void loadCodeFiles(selectPath);
    return;
  }
  closeSheet();
  codeScreenOpen = true;
  screen.classList.add("is-open");
  screen.removeAttribute("inert");
  screen.setAttribute("aria-hidden", "false");
  setHomeSectionsInert(true);
  refreshIcons();
  void loadCodeFiles(selectPath);
}

// Opens the Code tab on one workspace file (chat file chips land here).
function openCodeAt(path) {
  setView("code", { path: normalizeCodeWorkspacePath(path) });
}

function closeCodeScreen() {
  const screen = document.querySelector("#code-screen");
  if (!screen || !codeScreenOpen) return true;
  if (codeIsDirty() && !window.confirm("Discard unsaved changes?")) return false;
  codeScreenOpen = false;
  hideCodeNewDialog();
  screen.classList.remove("is-open");
  screen.setAttribute("aria-hidden", "true");
  screen.setAttribute("inert", "");
  if (!window.ALandChat?.isOpen?.() && !meScreenOpen) setHomeSectionsInert(false);
  return true;
}

// The agent writes through the same server API. Refresh the visible workspace
// when it does, unless the human has unsaved edits in the editor.
window.addEventListener("aland:code-updated", (event) => {
  const path = event?.detail?.path || "";
  if (path) {
    pushCodeChatEntry({
      role: "activity",
      text: `Agent updated ${path}`,
      path,
    });
  }
  if (!codeScreenOpen || codeLoading || codeIsDirty()) {
    renderCodeChat();
    return;
  }
  void loadCodeFiles(codeActivePath);
});

// ---- Code layout: resizable + collapsible file browser, live agent chat ----
const CODE_LAYOUT_KEY = "aland.codeLayout";
let codeSidebarCollapsed = false;
let codeChatOpen = false;
let codeChatBusy = false;

function codeLayoutDefaults() {
  return { sidebarWidth: 202, sidebarCollapsed: false, chatOpen: false };
}

function loadCodeLayout() {
  try {
    const raw = JSON.parse(localStorage.getItem(CODE_LAYOUT_KEY) || "null");
    if (!raw || typeof raw !== "object") return codeLayoutDefaults();
    const width = Number(raw.sidebarWidth);
    return {
      sidebarWidth: Number.isFinite(width) ? Math.min(360, Math.max(140, width)) : 202,
      sidebarCollapsed: raw.sidebarCollapsed === true,
      chatOpen: raw.chatOpen === true,
    };
  } catch {
    return codeLayoutDefaults();
  }
}

function saveCodeLayout() {
  try {
    const body = document.querySelector("#code-body");
    const width = Number(body?.style.getPropertyValue("--code-sidebar-w").replace("px", "")) || 202;
    localStorage.setItem(CODE_LAYOUT_KEY, JSON.stringify({
      sidebarWidth: width,
      sidebarCollapsed: codeSidebarCollapsed,
      chatOpen: codeChatOpen,
    }));
  } catch { /* optional */ }
}

function applyCodeLayout() {
  const body = document.querySelector("#code-body");
  const chat = document.querySelector("#code-chat");
  const filesBtn = document.querySelector("#code-toggle-files");
  const chatBtn = document.querySelector("#code-toggle-chat");
  if (!body) return;
  const layout = loadCodeLayout();
  if (!body.style.getPropertyValue("--code-sidebar-w")) {
    body.style.setProperty("--code-sidebar-w", `${layout.sidebarWidth}px`);
  }
  body.classList.toggle("files-collapsed", codeSidebarCollapsed);
  body.classList.toggle("with-chat", codeChatOpen);
  if (chat) chat.hidden = !codeChatOpen;
  if (filesBtn) {
    filesBtn.setAttribute("aria-pressed", codeSidebarCollapsed ? "true" : "false");
    filesBtn.setAttribute("aria-label", codeSidebarCollapsed ? "Expand file browser" : "Collapse file browser");
    filesBtn.setAttribute("title", codeSidebarCollapsed ? "Expand file browser" : "Collapse file browser");
  }
  if (chatBtn) {
    chatBtn.setAttribute("aria-pressed", codeChatOpen ? "true" : "false");
    chatBtn.setAttribute("aria-label", codeChatOpen ? "Close agent coding chat" : "Open agent coding chat");
  }
  renderCodeChat();
}

function codeChatTime(iso) {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function codeChatEntries() {
  return Array.isArray(state.codeChat) ? state.codeChat : [];
}

function pushCodeChatEntry(entry) {
  const paths = [];
  const addPath = (raw) => {
    const path = normalizeCodeWorkspacePath(raw);
    if (path && !paths.includes(path)) paths.push(path);
  };
  addPath(entry.path);
  if (Array.isArray(entry.paths)) entry.paths.forEach(addPath);
  const normalized = {
    id: entry.id || `code-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    role: entry.role === "user" || entry.role === "agent" || entry.role === "activity" ? entry.role : "activity",
    text: String(entry.text || "").slice(0, 4000),
    path: paths[0] || "",
    paths: paths.slice(0, 8),
    at: entry.at || new Date().toISOString(),
  };
  if (!normalized.text && !normalized.paths.length) return null;
  state.codeChat = [...codeChatEntries(), normalized].slice(-200);
  saveState();
  renderCodeChat();
  return normalized;
}

function renderCodeChat() {
  const log = document.querySelector("#code-chat-log");
  if (!log) return;
  const entries = codeChatEntries();
  if (!entries.length) {
    log.innerHTML = `<div class="code-chat-empty">This chat is only for the coding workspace. Ask the agent to inspect, create, or edit files here — replies and edits stay out of the Home conversation.</div>`;
    return;
  }
  log.innerHTML = entries.map((entry) => {
    const roleClass = entry.role === "user" ? "is-user" : entry.role === "agent" ? "is-agent" : "is-activity";
    const label = entry.role === "user" ? "You" : entry.role === "agent" ? "Agent" : "Workspace";
    const paths = (Array.isArray(entry.paths) && entry.paths.length)
      ? entry.paths
      : (entry.path ? [entry.path] : []);
    const fileButtons = paths
      .map((path) => `<button type="button" class="code-chat-file" data-code-file="${escapeHTML(path)}">${escapeHTML(path)}</button>`)
      .join("");
    return `<article class="code-chat-msg ${roleClass}">
      <strong>${escapeHTML(label)}</strong>
      ${entry.text ? `<p>${escapeHTML(entry.text)}</p>` : ""}
      ${fileButtons}
      <time datetime="${escapeHTML(entry.at)}">${escapeHTML(codeChatTime(entry.at))}</time>
    </article>`;
  }).join("");
  log.scrollTop = log.scrollHeight;
  refreshIcons();
}

function setCodeChatBusy(busy) {
  codeChatBusy = Boolean(busy);
  const send = document.querySelector("#code-chat-send");
  const input = document.querySelector("#code-chat-input");
  if (send) send.disabled = codeChatBusy;
  if (input) input.readOnly = codeChatBusy;
}

async function sendCodeChatMessage(text) {
  const body = String(text || "").trim();
  if (!body || codeChatBusy) return false;
  pushCodeChatEntry({ role: "user", text: body });
  setCodeChatBusy(true);
  try {
    const result = await window.ALandCodeChat?.send?.(body);
    if (result?.ok === false) {
      pushCodeChatEntry({ role: "activity", text: result.error || "The agent could not work on that." });
      return false;
    }
    if (result?.text || (Array.isArray(result?.paths) && result.paths.length)) {
      pushCodeChatEntry({ role: "agent", text: result.text || "", paths: result.paths });
    }
    // File writes may have landed; refresh unless the human is mid-edit.
    if (codeScreenOpen && !codeIsDirty()) void loadCodeFiles(codeActivePath);
    return true;
  } catch (error) {
    pushCodeChatEntry({ role: "activity", text: error.message || "Could not reach the agent." });
    return false;
  } finally {
    setCodeChatBusy(false);
  }
}

function bindCodeLayoutControls() {
  const body = document.querySelector("#code-body");
  const resizer = document.querySelector("#code-resizer");
  const filesBtn = document.querySelector("#code-toggle-files");
  const chatBtn = document.querySelector("#code-toggle-chat");
  const chatClose = document.querySelector("#code-chat-close");
  const chatForm = document.querySelector("#code-chat-form");
  const chatInput = document.querySelector("#code-chat-input");

  const layout = loadCodeLayout();
  codeSidebarCollapsed = layout.sidebarCollapsed;
  codeChatOpen = layout.chatOpen;
  if (body && layout.sidebarWidth) body.style.setProperty("--code-sidebar-w", `${layout.sidebarWidth}px`);
  applyCodeLayout();

  if (filesBtn) {
    filesBtn.addEventListener("click", () => {
      codeSidebarCollapsed = !codeSidebarCollapsed;
      applyCodeLayout();
      saveCodeLayout();
    });
  }
  const setChatOpen = (open) => {
    codeChatOpen = Boolean(open);
    applyCodeLayout();
    saveCodeLayout();
    if (codeChatOpen) chatInput?.focus({ preventScroll: true });
  };
  if (chatBtn) chatBtn.addEventListener("click", () => setChatOpen(!codeChatOpen));
  if (chatClose) chatClose.addEventListener("click", () => setChatOpen(false));

  if (chatForm) {
    chatForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = chatInput ? chatInput.value : "";
      if (!value.trim()) return;
      if (chatInput) chatInput.value = "";
      void sendCodeChatMessage(value);
    });
  }

  if (resizer && body) {
    let dragging = false;
    const onMove = (event) => {
      if (!dragging) return;
      const rect = body.getBoundingClientRect();
      const x = (event.touches ? event.touches[0].clientX : event.clientX) - rect.left;
      const width = Math.min(360, Math.max(140, x));
      body.style.setProperty("--code-sidebar-w", `${width}px`);
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove("is-dragging");
      saveCodeLayout();
    };
    resizer.addEventListener("pointerdown", (event) => {
      dragging = true;
      resizer.classList.add("is-dragging");
      resizer.setPointerCapture?.(event.pointerId);
    });
    resizer.addEventListener("pointermove", onMove);
    resizer.addEventListener("pointerup", onUp);
    resizer.addEventListener("pointercancel", onUp);
    resizer.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const current = Number(getComputedStyle(body).getPropertyValue("--code-sidebar-w").replace("px", "")) || 202;
      const delta = event.key === "ArrowLeft" ? -12 : 12;
      const width = Math.min(360, Math.max(140, current + delta));
      body.style.setProperty("--code-sidebar-w", `${width}px`);
      saveCodeLayout();
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => bindCodeLayoutControls());
} else {
  bindCodeLayoutControls();
}


function emptyState(iconName, title, copy) {
  return `<div class="empty-state"><span class="empty-orbit">${icon(iconName)}</span><p class="empty-title">${escapeHTML(title)}</p><p class="empty-copy">${escapeHTML(copy)}</p></div>`;
}

function sheetMarkup(eyebrow, title, subtitle, content) {
  return `<div class="overlay" data-overlay><section class="sheet" role="dialog" aria-modal="true" aria-label="${escapeHTML(title)}"><div class="sheet-grab"></div><header class="sheet-header"><div><div class="sheet-eyebrow">${escapeHTML(eyebrow)}</div><h2 class="sheet-title">${escapeHTML(title)}</h2>${subtitle ? `<p class="sheet-subtitle">${escapeHTML(subtitle)}</p>` : ""}</div><button class="close-button" data-close aria-label="Close">${icon("x")}</button></header>${content}</section></div>`;
}

function showSheet(eyebrow, title, subtitle, content) {
  visitSheetOpen = false;
  closeVisitPopovers();
  stopDictation();
  document.querySelector("#overlay-root").innerHTML = sheetMarkup(eyebrow, title, subtitle, content);
  refreshIcons();
  document.querySelector("[data-close]").focus();
}

function closeSheet() {
  closeVisitPopovers();
  visitSheetOpen = false;
  logSheetOpen = false;
  stopDictation();
  document.querySelector("#overlay-root").innerHTML = "";
  syncDockDraft();
}

function autonomyControlsMarkup() {
  const hb = window.ALandLifecycle?.normalizeHeartbeat(state.heartbeat) || state.heartbeat || {};
  const status = roomStateOf();
  const interval = hb.intervalsSec?.[status] || 60;
  const last = hb.lastTickAt ? new Date(hb.lastTickAt).toLocaleString() : "not yet";
  const next = hb.nextTickAt ? new Date(hb.nextTickAt).toLocaleTimeString() : "waiting";
  const paused = hb.paused === true;
  return `<div class="autonomy-panel">
    <div class="setting-row"><span class="setting-label"><strong>Lifecycle · ${escapeHTML(ROOM_STATES[status]?.label || status)}</strong><small>${paused ? "Autonomy paused" : `Tick every ${interval}s · next ${escapeHTML(next)}`} · last ${escapeHTML(last)}</small></span><span class="room-lock-badge">${icon(paused ? "pause" : "activity")}${paused ? "Paused" : "Live"}</span></div>
    <div class="action-row autonomy-actions">
      <button class="secondary-action" data-autonomy="wake" ${status === "AWAKE" ? "disabled" : ""}>${icon("sunrise")}Wake</button>
      <button class="secondary-action" data-autonomy="sleep" ${status === "ASLEEP" ? "disabled" : ""}>${icon("moon")}Sleep</button>
      <button class="secondary-action" data-autonomy="deep_sleep" ${status === "DEEP_SLEEP" ? "disabled" : ""}>${icon("cloud-moon")}Deep sleep</button>
    </div>
    <div class="action-row autonomy-actions">
      <button class="secondary-action" data-autonomy="pause">${icon(paused ? "play" : "pause")}${paused ? "Resume autonomy" : "Pause autonomy"}</button>
      <button class="secondary-action" data-autonomy="tick">${icon("refresh-cw")}Tick now</button>
    </div>
    <form class="form-stack autonomy-intervals" id="heartbeat-form">
      <div class="autonomy-interval-grid">
        <label class="field-label">Awake (s)<input class="field-input" type="number" name="AWAKE" min="30" max="3600" value="${hb.intervalsSec.AWAKE}" required /></label>
        <label class="field-label">Asleep (s)<input class="field-input" type="number" name="ASLEEP" min="300" max="3600" value="${hb.intervalsSec.ASLEEP}" required /></label>
        <label class="field-label">Deep (s)<input class="field-input" type="number" name="DEEP_SLEEP" min="300" max="3600" value="${hb.intervalsSec.DEEP_SLEEP}" required /></label>
      </div>
      <button class="secondary-action" type="submit">${icon("timer-reset")}Save cadence</button>
    </form>
    <p class="sheet-subtitle">Awake runs the full MCP loop, Asleep keeps quiet ambient ticks, and Deep sleep consolidates memories into the live file.</p>
  </div>`;
}

function showActivity() {
  showLog();
}

const TRACE_ICONS = {
  heartbeat: "activity", provider: "send", response: "message-square", tool: "wrench",
  wallet: "wallet-cards", chat: "message-circle", activity: "notebook-pen", system: "info", error: "triangle-alert",
};

function traceEntryMarkup(entry) {
  const badges = [];
  if (entry.tokens !== undefined) {
    const label = entry.kind === "provider" ? "prompt" : entry.kind === "response" ? "reply" : "tokens";
    badges.push(`${entry.tokens} ${label}`);
  }
  if (entry.cost !== undefined) badges.push(`${formatAL(entry.cost)} AL`);
  if (entry.balance !== undefined) badges.push(`bal ${formatAL(entry.balance)} AL`);
  const meta = entry.meta || {};
  const link = typeof entry.url === "string" && /^(https?:\/\/|\/apps\/)/.test(entry.url)
    ? entry.url
    : typeof meta.url === "string" && /^(https?:\/\/|\/apps\/)/.test(meta.url)
      ? meta.url
      : "";
  const details = [
    meta.system || meta.user
      ? `<details class="log-payload"><summary>Sent to provider${meta.model ? ` · ${escapeHTML(meta.model)}` : ""}</summary>${meta.system ? `<pre>${escapeHTML(meta.system)}</pre>` : ""}${meta.user ? `<pre>${escapeHTML(meta.user)}</pre>` : ""}</details>`
      : "",
    meta.response ? `<details class="log-payload"><summary>Provider reply</summary><pre>${escapeHTML(meta.response)}</pre></details>` : "",
    meta.args || meta.result
      ? `<details class="log-payload"><summary>Tool call</summary>${meta.args ? `<pre>args ${escapeHTML(meta.args)}</pre>` : ""}${meta.result ? `<pre>result ${escapeHTML(meta.result)}</pre>` : ""}</details>`
      : "",
  ].join("");
  return `<article class="log-entry" data-kind="${escapeHTML(entry.kind)}">
    <span class="log-entry-icon">${icon(entry.icon || TRACE_ICONS[entry.kind] || "dot")}</span>
    <div class="log-entry-copy">
      <div class="log-entry-head"><strong>${escapeHTML(entry.title)}</strong><time datetime="${escapeHTML(entry.at)}">${escapeHTML(new Date(entry.at).toLocaleTimeString())}</time></div>
      ${entry.detail ? `<p>${escapeHTML(entry.detail)}</p>` : ""}
      ${link ? `<a class="log-entry-link" href="${escapeHTML(link)}" target="_blank" rel="noopener noreferrer">Open live app</a>` : ""}
      ${badges.length ? `<span class="log-badges">${badges.map((badge) => `<span>${escapeHTML(badge)}</span>`).join("")}</span>` : ""}
      ${details}
    </div>
  </article>`;
}

function logBodyMarkup() {
  const usage = usageTotals();
  const entries = mergedLogEntries();
  const totalEvents = (state.traceLog?.length || 0) + (state.aLog?.length || 0);
  return `<div class="log-summary">
      <div><span>Provider tokens</span><strong>${usage.tokens}</strong></div>
      <div><span>Spent</span><strong>${escapeHTML(formatAL(usage.spent))} AL</strong></div>
      <div><span>Wallet</span><strong>${escapeHTML(formatAL(state.agent.walletBalance))} AL</strong></div>
    </div>
    <div class="log-toolbar"><span class="log-live"><span class="live-dot"><span></span>LIVE</span></span><span class="log-rate">${totalEvents} ${totalEvents === 1 ? "event" : "events"} · 1 AL / 26,000 provider tokens</span><button class="log-action" type="button" data-export-log title="Download the last 5 minutes of log as plaintext">${icon("download")}Last 5 min</button><button class="log-action" type="button" data-topup-open>${icon("plus")}Add AL</button><button class="log-action" type="button" data-clear-log>${icon("trash-2")}Clear</button></div>
    ${entries.length
      ? `<div class="log-list">${entries.map(traceEntryMarkup).join("")}</div>`
      : emptyState("scroll-text", "Nothing logged yet", "Heartbeats, activity, provider payloads, tool calls, and token charges will appear here.")}`;
}

function refreshLogSheet() {
  const body = document.querySelector("#log-sheet-body");
  if (!body) return;
  const sheet = body.closest(".sheet");
  const scrollTop = sheet ? sheet.scrollTop : 0;
  body.innerHTML = logBodyMarkup();
  if (sheet) sheet.scrollTop = scrollTop;
  refreshIcons();
}

function showLog() {
  logSheetOpen = true;
  showSheet("LIVE TRACE & USAGE", "Log", "Autonomous activity, heartbeats, provider traffic, and every token charged.", `<details class="log-autonomy" open><summary>Autonomy controls</summary>${autonomyControlsMarkup()}</details><div id="log-sheet-body">${logBodyMarkup()}</div>`);
}

// Plaintext export of the most recent slice of the live log. Every entry keeps
// its full timestamp and, when present, the prompt payloads sent to the model.
function logTranscript(entries, { windowMs = 0 } = {}) {
  const now = Date.now();
  const cutoff = windowMs > 0 ? now - windowMs : -Infinity;
  const lines = ["ALand log export", `Exported ${new Date(now).toISOString()}`];
  if (windowMs > 0) lines.push(`Window: last ${Math.round(windowMs / 60000)} minute(s)`);
  lines.push("");
  const selected = entries
    .filter((entry) => entry && Number.isFinite(Date.parse(entry.at)) && Date.parse(entry.at) >= cutoff)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!selected.length) {
    lines.push("No log entries in this window.");
    return `${lines.join("\n")}\n`;
  }
  for (const entry of selected) {
    const at = new Date(entry.at);
    const stamp = at.toLocaleString();
    lines.push(`[${stamp}] (${entry.kind}) ${entry.title}`);
    if (entry.detail) lines.push(`  ${entry.detail}`);
    const meta = entry.meta || {};
    if (meta.model) lines.push(`  model: ${meta.model}`);
    if (meta.system) lines.push("  --- sent system prompt ---", indent(meta.system));
    if (meta.user) lines.push("  --- sent user prompt ---", indent(meta.user));
    if (meta.response) lines.push("  --- provider reply ---", indent(meta.response));
    if (meta.args) lines.push(`  tool args: ${meta.args}`);
    if (meta.result) lines.push(`  tool result: ${meta.result}`);
    lines.push("");
  }
  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}

function indent(text) {
  return String(text).split("\n").map((line) => `    ${line}`).join("\n");
}

function downloadText(filename, text) {
  try {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}

function exportRecentLog() {
  const entries = mergedLogEntries();
  const text = logTranscript(entries, { windowMs: 5 * 60 * 1000 });
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const ok = downloadText(`aland-log-${stamp}.txt`, text);
  showToast(ok ? "Last 5 minutes of log downloaded" : "Couldn't export the log here.");
}

function noteKindLabel(kind) {
  const labels = {
    browse: "Browsing the web",
    meeting: "Meeting someone",
    discovery: "Discovery",
    promise: "Promise",
    action: "Action",
    other: "Note",
  };
  return labels[kind] || labels.other;
}

function formatNoteTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

function showAgentNotes() {
  const notes = Array.isArray(state.agentNotes) ? state.agentNotes : [];
  const content = notes.length
    ? `<div class="note-ledger">${notes.slice().reverse().map((note) => `<article class="agent-note"><header class="agent-note-head"><span class="agent-note-kind">${escapeHTML(noteKindLabel(note.kind))}</span><time datetime="${escapeHTML(note.at)}">${escapeHTML(formatNoteTime(note.at))}</time></header><p class="agent-note-text">${escapeHTML(note.text)}</p>${note.autonomous ? `<span class="agent-note-self">Self-directed</span>` : ""}</article>`).join("")}</div><p class="sheet-subtitle note-readonly-note">Only ${escapeHTML(state.agent.name)} can write to this ledger.</p>`
    : emptyState("notebook-pen", "No notes yet", `${state.agent.name} has not written anything to the ledger yet.`);
  showSheet("AGENT LEDGER", "Agent notes", "A read-only record your ALander keeps for itself and for you.", content);
}

function showWallet() {
  const balance = formatAL(state.agent.walletBalance);
  const cash = formatCash(state.agent.cashBalance);
  const content = `${state.agent.walletBalance > 0
    ? `<div class="list-row"><span class="list-row-icon">${icon("wallet-cards")}</span><span class="list-row-copy"><strong>${escapeHTML(balance)} AL available</strong><small>Your current balance · 1 AL per 26,000 provider-reported tokens</small></span></div>`
    : emptyState("wallet-cards", "Nothing in the wallet", "Top up AL to pay for provider tokens. Every 26,000 provider-reported tokens costs 1 AL.")}
    <div class="list-row" style="margin-top:8px"><span class="list-row-icon">${icon("coins")}</span><span class="list-row-copy"><strong>${escapeHTML(cash)} aCash available</strong><small>A separate decor balance · spend it in aKea</small></span></div>
    <div class="action-row"><button class="secondary-action" data-topup-open>${icon("plus")}Add AL</button></div>`;
  showSheet("ALANDER WALLET", "Wallet history", "A clear record of every coin.", content);
}

const ROOM_ITEM_ICONS = {
  CHAIR: "armchair", LAMP: "lamp", PLANT: "leaf", RUG: "rectangle-horizontal",
  TABLE: "table-2", SHELF: "library", CABINET: "archive", ARTWORK: "image", LIGHT_FIXTURE: "lightbulb",
};
const ROOM_SURFACE_LABELS = { FLOOR: "Floor", WALL_BACK: "Back wall", WALL_LEFT: "Left wall", WALL_RIGHT: "Right wall", CEILING: "Ceiling" };
const ROOM_MOOD_LABELS = { REST_DIM: "Rest · dim", DAYLIGHT_SOFT: "Soft daylight", WARM_EVENING: "Warm evening", DREAM_TINT: "Dream tint" };
const ROOM_FLOOR_LABELS = { POLISHED: "Polished", WOOD: "Wood", TILE: "Tile", CARPET: "Carpet", STONE: "Stone" };

function showDecor() {
  const room = state.room || { moodLighting: "REST_DIM", lampOn: true, wallColor: "#222227", floorColor: "#141417", floorTexture: "POLISHED", lightColor: "#ffd29d", ambientColor: null, items: [] };
  const items = room.items || [];
  const wallColor = room.wallColor || "#222227";
  const floorColor = room.floorColor || "#141417";
  const lightColor = room.lightColor || "#ffd29d";
  const list = items.length
    ? `<div class="sheet-list room-item-list">${items.map((item) => `<div class="list-row room-item-row">
        <span class="list-row-icon">${icon(ROOM_ITEM_ICONS[item.type] || "sparkles")}</span>
        <span class="list-row-copy"><strong>${escapeHTML(item.name)}</strong><small>${escapeHTML(item.type.replace("_", " ").toLowerCase())} · ${escapeHTML(ROOM_SURFACE_LABELS[item.surface] || item.surface)}${item.locked ? " · starter piece" : ` · ${escapeHTML(item.placedBy.toLowerCase())}`}</small></span>
        ${item.locked ? `<span class="room-lock-badge">${icon("lock-keyhole")}Locked</span>` : ""}
      </div>`).join("")}</div>`
    : `<p class="sheet-subtitle">The room is waiting for its first pieces.</p>`;
  const content = `<div class="room-light-row">
      <span class="room-light-icon">${icon(room.lampOn ? "lamp" : "lightbulb-off")}</span>
      <span class="list-row-copy"><strong>${escapeHTML(ROOM_MOOD_LABELS[room.moodLighting] || "Rest · dim")}</strong><small>Lamp ${room.lampOn ? "on" : "off"} · ${items.length} ${items.length === 1 ? "piece" : "pieces"} in the room</small></span>
      <span class="room-lock-badge">${icon("sparkles")}Fully editable</span>
    </div>
    <div class="sheet-list">
      <div class="list-row"><span class="list-row-icon" style="background:${escapeHTML(wallColor)}"></span><span class="list-row-copy"><strong>Walls</strong><small>${escapeHTML(wallColor)} · painted plaster</small></span></div>
      <div class="list-row"><span class="list-row-icon" style="background:${escapeHTML(floorColor)}"></span><span class="list-row-copy"><strong>Floor</strong><small>${escapeHTML(ROOM_FLOOR_LABELS[room.floorTexture] || "Polished")} · ${escapeHTML(floorColor)}</small></span></div>
      <div class="list-row"><span class="list-row-icon" style="background:${escapeHTML(lightColor)}"></span><span class="list-row-copy"><strong>Lamp light</strong><small>${escapeHTML(lightColor)}${room.ambientColor ? ` · ambience ${escapeHTML(room.ambientColor)}` : ""}</small></span></div>
    </div>
    ${list}
    <p class="sheet-subtitle room-decor-note">Every piece in the room can be added, moved, or removed—including the original chair and lamp. Your ALander can clear the whole room and rebuild it, or place new pieces from aKea as it grows.</p>`;
  showSheet("ROOM & LIGHTING", "Your room", "Every piece is movable, removable, and replaceable.", content);
}

function showPhone() {
  if (window.ALandPhone) {
    window.ALandPhone.open();
    return;
  }
  phoneTab = "notes";
  renderPhoneSheet();
}

function renderPhoneSheet() {
  const tabs = `<div class="phone-tabs">${[["notes", "Notes"], ["browser", "Browser"], ["messages", "Messages"]].map(([key, label]) => `<button class="phone-tab ${phoneTab === key ? "active" : ""}" data-phone-tab="${key}">${label}</button>`).join("")}</div>`;
  let content = "";
  if (phoneTab === "notes") {
    const notes = state.phoneWorkspace.notes;
    content = `${tabs}${notes.length ? `<div class="sheet-list">${notes.map((note) => `<div class="list-row"><span class="list-row-icon">${icon("notebook-pen")}</span><span class="list-row-copy"><strong>${escapeHTML(note.title)}</strong><small>${escapeHTML(note.body || "Empty note")}</small></span></div>`).join("")}</div>` : emptyState("notebook", "An empty notebook", "Private thoughts and little reminders will live here.")}<form class="form-stack" id="note-form" style="margin-top:12px"><label class="field-label">New note<input class="field-input" name="title" maxlength="90" placeholder="A thought worth keeping" required /></label><label class="field-label">Details<textarea class="field-textarea" name="body" maxlength="1000" placeholder="Write a note for the workspace"></textarea></label><button class="primary-action" type="submit">${icon("plus")}Add note</button></form>`;
  } else if (phoneTab === "browser") {
    content = `${tabs}${emptyState("globe-2", "A window to the web", "Search for something to explore. Your ALander's browser history starts empty.")}<form class="form-stack" id="browser-form"><label class="field-label">Search or visit a website<input class="field-input" name="query" maxlength="160" placeholder="A question, or a website address" required /></label><button class="primary-action" type="submit">${icon("search")}Open in browser</button></form>`;
  } else {
    content = `${tabs}${emptyState("messages-square", "No conversations yet", "Messages and contacts in this private workspace will appear here.")}`;
  }
  showSheet("PRIVATE WORKSPACE", "ALander's phone", "A tiny workspace, kept close.", content);
}

function showInbox() {
  const content = state.inbox.length
    ? `<div class="sheet-list">${[...state.inbox].reverse().map((message) => `<div class="list-row"><span class="list-row-icon">${icon(message.icon || "mail")}</span><span class="list-row-copy"><strong>${escapeHTML(message.text || message.attachment)}</strong><small>${escapeHTML(new Date(message.at).toLocaleString())}${message.kind ? ` · ${escapeHTML(message.kind)}` : ""}</small></span></div>`).join("")}</div>`
    : emptyState("mail-open", "Nothing delivered yet", "Proactive dispatches and system alerts arrive here. Your private 1-on-1 chat stays on the Home screen, separate from this inbox.");
  showSheet("DISPATCHES & ALERTS", "Inbox", state.inbox.length ? `${state.inbox.length} ${state.inbox.length === 1 ? "item" : "items"} waiting.` : "Separate from your private chat.", content);
}

// Homepage talent panel: a grid of every talent book the catalog knows.
// Unlocked/learned books render at full color; locked ones are greyed out.
// Free built-ins and custom books (cost 0) count as unlocked; paid books stay
// greyed until they are purchased via aStore (or the talent system).
function talentGridEntries(catalog) {
  const legacy = Array.isArray(state.agent?.talents) ? state.agent.talents : [];
  const legacyNames = new Set(legacy.map((talent) => String(talent?.name || talent || "").toLowerCase()));
  const entries = (Array.isArray(catalog) ? catalog : []).filter(Boolean).map((book) => {
    const slug = String(book.slug || "").toLowerCase();
    const cost = Number(book.costAl) || 0;
    // A talent is learned only once it is owned (user origin / unlocked flag).
    // Free built-ins stay in the catalog but are not "learned" until acquired
    // (paced by the 20-minute learn cooldown).
    const unlocked = book.origin === "user"
      || book.unlocked === true
      || legacyNames.has(String(book.name || "").toLowerCase())
      || legacyNames.has(slug);
    return {
      slug,
      name: String(book.name || slug || "Talent"),
      category: String(book.category || "General"),
      description: String(book.description || ""),
      cost,
      unlocked,
    };
  });
  // Legacy talents the catalog does not know still show up as unlocked.
  for (const talent of legacy) {
    const name = String(talent?.name || talent || "").trim();
    if (!name) continue;
    if (entries.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) continue;
    entries.push({
      slug: "",
      name,
      category: "Discovered",
      description: "Discovered talent",
      cost: 0,
      unlocked: true,
    });
  }
  return entries;
}

function talentGridItemMarkup(entry) {
  const unlocked = entry.unlocked === true;
  const status = unlocked ? "Unlocked" : (entry.cost > 0 ? `${entry.cost} AL` : "Locked");
  return `<span class="talent-grid-item ${unlocked ? "is-unlocked" : "is-locked"}"${entry.slug ? ` data-talent-slug="${escapeHTML(entry.slug)}"` : ""} role="listitem" aria-label="${escapeHTML(entry.name)} · ${escapeHTML(status)}">
      <span class="talent-grid-medallion" aria-hidden="true">${icon(unlocked ? "sparkles" : "lock-keyhole")}</span>
      <strong class="talent-grid-name">${escapeHTML(entry.name)}</strong>
      <small class="talent-grid-meta">${escapeHTML(entry.category)} · ${escapeHTML(status)}</small>
    </span>`;
}

function talentGridMarkup(entries) {
  if (!entries.length) {
    return emptyState("sparkles", "Room to discover", "Talent books your ALander learns will collect here.");
  }
  const unlocked = entries.filter((entry) => entry.unlocked).length;
  return `<p class="sheet-subtitle talent-grid-summary">${unlocked} of ${entries.length} unlocked · locked talents stay greyed out until learned.</p>
    <div class="talent-grid" role="list" aria-label="Talent grid">${entries.map(talentGridItemMarkup).join("")}</div>`;
}

async function showTalent() {
  // Prefer a live catalog so learned books appear even on first open.
  const catalog = window.ALandHost?.talentCatalog || [];
  let entries = talentGridEntries(catalog);
  if (!entries.length) {
    entries = await refreshTalentCatalog();
  }
  showSheet("SKILLS & CURIOSITY", "Talents", "Learned talents shine — locked ones stay greyed out until learned.", talentGridMarkup(entries));
  try {
    const result = await window.ALandHost?.listTalents?.();
    if (!result || !result.ok || !Array.isArray(result.talents)) return;
    window.ALandHost.talentCatalog = result.talents;
    const refreshed = talentGridEntries(result.talents);
    const overlay = document.querySelector("#overlay-root .talent-grid");
    const summary = document.querySelector("#overlay-root .talent-grid-summary");
    if (!overlay || !summary) return; // sheet was closed while fetching
    const unlocked = refreshed.filter((entry) => entry.unlocked).length;
    summary.textContent = `${unlocked} of ${refreshed.length} unlocked · locked talents stay greyed out until learned.`;
    overlay.innerHTML = refreshed.map(talentGridItemMarkup).join("");
    refreshIcons();
    updateTalentCardCount(refreshed);
  } catch {
    /* offline keeps the already-rendered grid */
  }
}

// ---- Achievements: milestone badges earned from chat, room, and heartbeat life ----
function syncAchievements() {
  const module = window.ALandAchievements;
  if (!module || !state) return [];
  let fresh = [];
  try {
    fresh = module.evaluate(state);
  } catch {
    return [];
  }
  if (!fresh.length) return fresh;
  const reward = Number.isFinite(Number(module.CASH_REWARD)) ? Number(module.CASH_REWARD) : 50;
  for (const entry of fresh) {
    if (reward > 0) {
      state.agent.cashBalance = roundCash((Number(state.agent.cashBalance) || 0) + reward);
      walletLedgerRequest({
        accountType: "acash",
        direction: "credit",
        amount: reward,
        balanceAfter: roundCash(state.agent.cashBalance),
        category: "deposit",
        title: `Achievement — ${entry.title}`,
        subtitle: "Milestone reward",
        referenceId: `achievement:${entry.id}`,
        adjust: true,
      });
    }
    state.aLog.push({
      summary: `Achievement unlocked: ${entry.title}${reward > 0 ? ` (+${reward} aCash)` : ""}`,
      icon: "trophy",
      at: entry.at || new Date().toISOString(),
    });
  }
  if (state.aLog.length > 200) state.aLog.splice(0, state.aLog.length - 200);
  saveState();
  const bonus = reward > 0 ? ` · +${reward * fresh.length} aCash` : "";
  showToast(fresh.length === 1
    ? `Achievement unlocked: ${fresh[0].title}${bonus}`
    : `${fresh.length} achievements unlocked!${bonus}`);
  try {
    const celebrate = window.celebrateConfetti || celebrateConfetti;
    celebrate({ count: fresh.length === 1 ? 42 : 56 });
  } catch { /* decoration only */ }
  return fresh;
}

function achievementItemMarkup(entry, stats, record) {
  const module = window.ALandAchievements;
  const progress = module ? module.progressFor(entry, stats) : { current: 0, target: entry.target || 1, pct: 0, earned: false };
  const unlockedAt = record && typeof record.at === "string" && record.at ? record.at : "";
  const unlocked = Boolean(unlockedAt);
  const current = Math.min(progress.current, progress.target);
  const meta = unlocked
    ? `Unlocked ${new Date(unlockedAt).toLocaleDateString()}`
    : `${current}/${progress.target}`;
  return `<div class="ach-item ${unlocked ? "is-unlocked" : "is-locked"} tier-${escapeHTML(entry.tier)}" role="listitem"
      data-ach="${escapeHTML(entry.id)}"
      aria-label="${escapeHTML(entry.title)} · ${unlocked ? "unlocked" : "locked"} · ${escapeHTML(entry.description)}">
    <span class="ach-medal" aria-hidden="true">${icon(entry.icon)}</span>
    <strong class="ach-name">${escapeHTML(entry.title)}</strong>
    <small class="ach-desc">${escapeHTML(entry.description)}</small>
    <span class="ach-progress" aria-hidden="true"><span class="ach-progress-fill" style="width:${unlocked ? 100 : progress.pct}%"></span></span>
    <small class="ach-meta">${escapeHTML(meta)}</small>
  </div>`;
}

function showAchievements() {
  const module = window.ALandAchievements;
  if (!module) {
    showSheet("MILESTONES & BADGES", "Achievements", "", emptyState("trophy", "Nothing to show yet", "The achievement catalog is not loaded."));
    return;
  }
  syncAchievements();
  const stats = module.statsFor(state);
  const unlockedMap = (state.achievements && state.achievements.unlocked) || {};
  const totals = module.summary(state);
  const summaryLine = `${totals.unlocked} of ${totals.total} unlocked · ${totals.byTier.bronze} bronze · ${totals.byTier.silver} silver · ${totals.byTier.gold} gold · ${totals.byTier.prism} prism`;
  const sections = module.CATEGORIES.map((category) => {
    const entries = module.LIST.filter((entry) => entry.category === category);
    if (!entries.length) return "";
    const earned = entries.filter((entry) => Boolean(unlockedMap[entry.id])).length;
    return `<h3 class="sheet-section-title">${escapeHTML(category)} <span class="ach-section-count">${earned}/${entries.length}</span></h3>
      <div class="ach-grid" role="list" aria-label="${escapeHTML(category)} achievements">
        ${entries.map((entry) => achievementItemMarkup(entry, stats, unlockedMap[entry.id])).join("")}
      </div>`;
  }).join("");
  showSheet(
    "MILESTONES & BADGES",
    "Achievements",
    "Every badge you can earn — each unlock pays 50 aCash into the wallet. Unlocked ones shine with the date they were earned; locked ones stay greyed out with live progress.",
    `<p class="ach-summary">${escapeHTML(summaryLine)}</p>${sections}`,
  );
}

function updateTalentCardCount(entries) {
  const node = document.querySelector("#talent-count");
  const list = Array.isArray(entries) ? entries : talentGridEntries(window.ALandHost?.talentCatalog || []);
  const unlocked = list.filter((entry) => entry.unlocked);
  if (node) node.textContent = `${unlocked.length} unlocked`;
  updateTalentCardSlots(unlocked);
}

function updateTalentCardSlots(unlocked) {
  const slots = document.querySelector("#talent-slots");
  const names = document.querySelector("#talent-names");
  const learned = (Array.isArray(unlocked) ? unlocked : []).slice(0, 3);
  if (slots) {
    const parts = learned.map((entry) => `<span class="talent-slot is-learned" title="${escapeHTML(entry.name)}"><span class="talent-medallion">${icon("sparkles")}</span></span>`);
    const totalSlots = 3;
    for (let index = learned.length; index < totalSlots; index += 1) {
      const isNext = index === learned.length && learned.length > 0;
      parts.push(isNext
        ? `<span class="talent-slot is-next"><span class="talent-medallion">${icon("plus")}</span></span>`
        : `<span class="talent-slot is-locked"><span class="talent-medallion">${icon("lock-keyhole")}</span></span>`);
    }
    slots.innerHTML = parts.join("");
  }
  if (names) {
    const labels = learned.map((entry) => entry.name);
    const extra = Math.max(0, (Array.isArray(unlocked) ? unlocked.length : 0) - learned.length);
    names.textContent = labels.length
      ? `${labels.join(" · ")}${extra ? ` +${extra}` : ""}`
      : "No talents learned yet";
  }
  if (typeof refreshIcons === "function") refreshIcons();
}

async function refreshTalentCatalog() {
  if (!window.ALandHost || typeof window.ALandHost.listTalents !== "function") return [];
  try {
    const result = await window.ALandHost.listTalents();
    if (!result || !result.ok || !Array.isArray(result.talents)) return talentGridEntries(window.ALandHost.talentCatalog || []);
    window.ALandHost.talentCatalog = result.talents;
    const entries = talentGridEntries(result.talents);
    updateTalentCardCount(entries);
    return entries;
  } catch {
    return talentGridEntries(window.ALandHost?.talentCatalog || []);
  }
}

function showCollections() {
  const content = state.agent.collections.length
    ? `<div class="sheet-list">${state.agent.collections.map((item) => `<div class="list-row"><span class="list-row-icon">${icon("shapes")}</span><span class="list-row-copy"><strong>${escapeHTML(item.name || item)}</strong><small>Added to the collection</small></span></div>`).join("")}</div>`
    : emptyState("shapes", "A shelf with space", "No keepsakes just yet. There is room for the first one.");
  showSheet("THINGS TO KEEP", "Collections", "Little discoveries, saved along the way.", content);
}

function goalKindLabel(kind) {
  return kind === "ongoing" ? "Ongoing" : "Finishable";
}

function goalCardMarkup(goal) {
  const steps = Array.isArray(goal.steps) ? goal.steps : [];
  const done = steps.filter((step) => step.done).length;
  const progress = typeof goal.progress === "number"
    ? goal.progress
    : (steps.length ? Math.round((done / steps.length) * 100) : 0);
  const isOngoing = goal.kind === "ongoing";
  const stepRows = steps.length
    ? steps.map((step) => `<div class="goal-step ${step.done ? "is-done" : ""}">
        <span class="goal-step-check" aria-hidden="true">${step.done ? "✓" : "○"}</span>
        <span class="goal-step-title">${escapeHTML(step.title)}</span>
      </div>`).join("")
    : `<p class="sheet-subtitle">No steps yet — the agent will split this into smaller tasks.</p>`;
  const statusBadge = goal.status === "completed"
    ? `<span class="goal-kind-badge is-done">Completed</span>`
    : goal.status === "archived"
      ? `<span class="goal-kind-badge is-archived">Archived</span>`
      : "";
  return `<article class="goal-card ${goal.status !== "active" ? "is-inactive" : ""}">
    <header class="goal-card-head">
      <strong class="goal-card-title">${escapeHTML(goal.title)}</strong>
      <span class="goal-kind-badge ${isOngoing ? "is-ongoing" : "is-finishable"}">${goalKindLabel(goal.kind)}</span>
      ${statusBadge}
    </header>
    ${goal.description ? `<p class="goal-card-desc">${escapeHTML(goal.description)}</p>` : ""}
    <div class="goal-progress" role="progressbar" aria-valuenow="${progress}" aria-valuemin="0" aria-valuemax="100" aria-label="Goal progress">
      <span class="goal-progress-fill" style="width:${progress}%"></span>
    </div>
    <div class="goal-progress-meta"><span>${done}/${steps.length} steps</span><span>${progress}%</span></div>
    <div class="goal-steps">${stepRows}</div>
    ${goal.status === "active" ? `<div class="action-row">
      <button class="secondary-action" data-goal-kind="${escapeHTML(goal.id)}" aria-label="Toggle ongoing or finishable">
        ${icon(isOngoing ? "check-circle" : "infinity")}${isOngoing ? "Make finishable" : "Make ongoing"}
      </button>
      <button class="secondary-action goal-remove" data-goal-remove="${escapeHTML(goal.id)}" aria-label="Remove this goal">
        ${icon("trash-2")}Remove
      </button>
    </div>` : ""}
  </article>`;
}

function showGoals() {
  const goals = Array.isArray(state.agent.goals) ? state.agent.goals : [];
  const active = goals.filter((goal) => goal.status === "active");
  const history = goals.filter((goal) => goal.status !== "active");
  const addForm = `<form class="form-stack goal-add-form" id="goal-add-form" style="margin-top:12px">
    <label class="field-label">New goal
      <input class="field-input" name="title" maxlength="120" placeholder="What should your ALander work toward?" required />
    </label>
    <label class="field-label">Details (optional)
      <textarea class="field-textarea" name="description" maxlength="400" placeholder="Why it matters, or how to split it"></textarea>
    </label>
    <label class="field-label">Steps (optional, one per line)
      <textarea class="field-textarea" name="steps" maxlength="2000" placeholder="Small, concrete tasks"></textarea>
    </label>
    <label class="field-label">Kind
      <select class="field-input" name="kind">
        <option value="finishable">Finishable — completes when every step is done</option>
        <option value="ongoing">Ongoing — never finishes</option>
      </select>
    </label>
    <button class="primary-action" type="submit">${icon("plus")}Add goal</button>
  </form>`;
  const content = goals.length
    ? `${active.length ? `<div class="goal-list">${active.map(goalCardMarkup).join("")}</div>` : `<p class="sheet-subtitle">No active goals right now.</p>`}
      ${history.length ? `<h3 class="sheet-section-title">Finished & archived</h3><div class="goal-list">${history.slice(-6).reverse().map(goalCardMarkup).join("")}</div>` : ""}
      ${addForm}`
    : `${emptyState("target", "No goals yet", `${escapeHTML(state.agent.name)} will pick up goals as you talk, and split big tasks into smaller steps.`)}${addForm}`;
  showSheet("OBJECTIVES & PROGRESS", "Goals", "What your ALander is working toward. Ongoing goals never finish; finishable ones complete when every step is done.", content);
}

function showWidget() {
  const content = `<div class="setting-row"><span class="setting-label"><strong>Room widget</strong><small>Show the floating widget shortcut.</small></span><button class="toggle" role="switch" aria-checked="${state.preferences.widgetVisible}" data-toggle-widget aria-label="Toggle room widget"><span></span></button></div><div class="setting-row"><span class="setting-label"><strong>Ambient sound</strong><small>Soundscapes are not set up yet.</small></span><button class="toggle" role="switch" aria-checked="${state.preferences.ambientSound}" data-toggle-sound aria-label="Toggle ambient sound"><span></span></button></div>`;
  showSheet("ROOM SETTINGS", "Your widgets", "A few quiet preferences.", content);
}

function showMe() {
  renderMeScreen();
  openMeScreen();
}

function providerInfoLabel() {
  try {
    return window.ALandHeartbeat?.providerLabel?.() || "your provider";
  } catch {
    return "your provider";
  }
}

function showCall() {
  const content = `${emptyState("phone-call", "A voice, when you're ready", "Connect a microphone to check your setup. A calling service is not configured, so audio stays on this device.")}<div class="call-status" id="call-status"><i></i><span>Microphone not connected</span></div><div class="action-row"><button class="primary-action" style="width:100%" data-mic>${icon("mic")}Check microphone</button></div>`;
  showSheet("VOICE CONNECTION", "Call ALander", "No call server is connected.", content);
}

function setView(view, options = {}) {
  if (view !== "code" && codeScreenOpen && !closeCodeScreen()) {
    setView("code");
    return;
  }
  document.querySelectorAll(".nav-item").forEach((item) => {
    const active = item.dataset.view === view;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  if (view !== "me") closeMeScreen();
  if (view === "home") closeSheet();
  else if (view === "inbox") showInbox();
  else if (view === "me") showMe();
  else if (view === "code") openCodeScreen(options.path || "");
  else showGoals();
}

function toggleStatus() {
  const next = state.agent.status === "AWAKE" ? "ASLEEP" : "AWAKE";
  window.ALandHost.setAgentStatus(next);
  saveState();
  render();
  window.ALandHost.requestHeartbeat(0);
  showToast(next === "AWAKE" ? `${state.agent.name} is awake` : `${state.agent.name} is asleep`);
}

function handleAutonomyAction(action) {
  if (action === "pause") {
    const paused = !(state.heartbeat?.paused === true);
    window.ALandHost.setHeartbeatPaused(paused);
    showActivity();
    showToast(paused ? "Autonomy paused" : "Autonomy resumed");
    return;
  }
  if (action === "tick") {
    window.ALandHost.requestHeartbeat(0);
    const busy = window.ALandHeartbeat?.status?.().busy;
    showToast(busy
      ? "Tick deferred — a turn is still running; the beat resumes when it finishes"
      : "Heartbeat tick requested");
    return;
  }
  const states = { wake: "AWAKE", sleep: "ASLEEP", deep_sleep: "DEEP_SLEEP" };
  const next = states[action];
  if (!next) return;
  window.ALandHost.setAgentStatus(next);
  saveState();
  render();
  window.ALandHost.requestHeartbeat(0);
  showActivity();
  showToast(next === "AWAKE" ? `${state.agent.name} is awake` : next === "ASLEEP" ? `${state.agent.name} is asleep` : `${state.agent.name} slipped into deep sleep`);
}

async function checkMicrophone(button) {
  if (!navigator.mediaDevices?.getUserMedia) {
    document.querySelector("#call-status span").textContent = "Microphone access needs HTTPS or localhost.";
    return;
  }
  button.disabled = true;
  try {
    microphoneStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) {
      audioContext = new AudioContextClass();
      const source = audioContext.createMediaStreamSource(microphoneStream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const updateLevel = () => {
        if (!microphoneStream?.active) return;
        analyser.getByteFrequencyData(data);
        const average = data.reduce((sum, value) => sum + value, 0) / data.length;
        document.querySelector("#call-status span").textContent = `Microphone ready · level ${Math.round(average / 2.55)}% · audio stays here`;
        requestAnimationFrame(updateLevel);
      };
      updateLevel();
    } else {
      document.querySelector("#call-status span").textContent = "Microphone ready · audio stays on this device";
    }
    document.querySelector("#call-status").classList.add("active");
    button.textContent = "Microphone connected";
    button.disabled = false;
  } catch (error) {
    document.querySelector("#call-status span").textContent = error.name === "NotAllowedError" ? "Microphone permission was not granted." : "Could not connect to a microphone.";
    button.disabled = false;
  }
}

function stopMicrophone() {
  microphoneStream?.getTracks().forEach((track) => track.stop());
  microphoneStream = undefined;
  audioContext?.close();
  audioContext = undefined;
}

document.addEventListener("click", (event) => {
  if (event.target.matches("#message-input")) { window.ALandChat?.open(); return; }
  // The level strip in the top-left opens the achievements page.
  if (event.target.closest(".level-line")) { showAchievements(); return; }
  const topupAmount = event.target.closest("[data-topup-amount]");
  if (topupAmount) {
    const input = document.querySelector("#topup-amount");
    if (input) input.value = topupAmount.dataset.topupAmount;
    return;
  }
  if (event.target.closest("[data-topup-confirm]")) { confirmTopUp(); return; }
  if (event.target.closest("[data-topup-cancel]")) { closeTopUpDialog(false); return; }
  if (event.target.matches("[data-topup-dismiss]")) { closeTopUpDialog(false); return; }
  const target = event.target.closest("button");
  if (!target) {
    if (event.target.matches("[data-overlay]")) closeSheet();
    if (event.target.id === "code-dialog") hideCodeNewDialog();
    return;
  }
  if (target.hasAttribute("data-close")) { closeSheet(); return; }
  if (target.matches("[data-me-close]")) { setView("home"); return; }
  if (target.matches("#code-back")) { setView("home"); return; }
  if (target.matches("#code-new")) { showCodeNewDialog(); return; }
  if (target.matches("[data-code-cancel]")) { hideCodeNewDialog(); return; }
  if (target.matches("[data-code-file]")) { openCodeFile(target.dataset.codeFile); return; }
  if (target.matches("#code-save")) { saveCodeFile(); return; }
  if (target.matches("#code-delete")) { deleteCodeFile(); return; }
  if (target.matches("[data-theme-choice]")) {
    const theme = target.dataset.themeChoice === "light" ? "light" : "dark";
    if (state.preferences.theme !== theme) {
      state.preferences.theme = theme;
      applyTheme(theme);
      saveState();
      renderMeScreen();
      showToast(`${themeLabel(theme)} theme applied`);
    }
    return;
  }
  if (target.matches("[data-chat-open]")) {
    window.ALandChat?.open({ attach: target.dataset.chatOpen === "attach" });
    return;
  }
  if (target.matches("[data-view]")) { setView(target.dataset.view); return; }
  if (target.matches("[data-open]")) {
    const actions = { alog: showActivity, log: showLog, notes: showAgentNotes, wallet: showWallet, decor: showDecor, phone: showPhone, talent: showTalent, collections: showCollections, widget: showWidget, call: showCall };
    actions[target.dataset.open]?.();
    return;
  }
  if (target.matches("[data-topup-open]")) { showTopUpDialog("Add AL whenever you are ready. The log shows every charge."); return; }
  if (target.matches("[data-export-log]")) { exportRecentLog(); return; }
  if (target.matches("[data-clear-log]")) { clearTrace(); showToast("Log cleared"); return; }
  if (target.id === "wake-button") { toggleStatus(); return; }
  if (target.matches("[data-autonomy]")) { handleAutonomyAction(target.dataset.autonomy); return; }
  if (target.matches("[data-phone-tab]")) { phoneTab = target.dataset.phoneTab; renderPhoneSheet(); return; }
  if (target.matches("[data-toggle-widget]")) {
    state.preferences.widgetVisible = !state.preferences.widgetVisible; saveState(); render(); showWidget(); return;
  }
  if (target.matches("[data-goal-kind]")) {
    const goalId = target.dataset.goalKind;
    const goal = (Array.isArray(state.agent.goals) ? state.agent.goals : []).find((entry) => entry.id === goalId);
    if (goal && goal.status === "active") {
      goal.kind = goal.kind === "ongoing" ? "finishable" : "ongoing";
      goal.updatedAt = new Date().toISOString();
      saveState();
      render();
      showGoals();
      showToast(goal.kind === "ongoing" ? "Goal marked ongoing — it will never finish" : "Goal marked finishable — it can complete");
    }
    return;
  }
  if (target.matches("[data-goal-remove]")) {
    const goalId = target.dataset.goalRemove;
    const goal = (Array.isArray(state.agent.goals) ? state.agent.goals : []).find((entry) => entry.id === goalId);
    if (!goal) return;
    if (!window.confirm(`Remove the goal “${goal.title}”?`)) return;
    // The human is removing it, so pass force to bypass the agent-protection
    // guard on user-added never-ending goals.
    const result = window.ALandHeartbeat?.removeGoal?.(goalId, { force: true });
    if (result && result.ok) {
      saveState();
      render();
      showGoals();
      showToast("Goal removed");
    } else {
      showToast((result && result.error) || "Could not remove the goal");
    }
    return;
  }
  if (target.matches("[data-toggle-sound]")) {
    state.preferences.ambientSound = !state.preferences.ambientSound; saveState(); showWidget(); showToast(state.preferences.ambientSound ? "Ambient sound preference saved" : "Ambient sound turned off"); return;
  }
  if (target.matches("[data-mic]")) { checkMicrophone(target); return; }
  if (target.matches("[data-provider]")) { window.showProvider?.(); return; }
  if (target.matches("[data-custom-tool-toggle]")) {
    const id = target.dataset.customToolToggle;
    const tool = (state.customTools || []).find((entry) => entry.id === id);
    if (tool) {
      tool.enabled = !tool.enabled;
      tool.updatedAt = new Date().toISOString();
      saveState();
      syncCustomToolsToMcp();
      renderMeScreen();
      showToast(tool.enabled ? `${tool.name} enabled` : `${tool.name} disabled`);
    }
    return;
  }
  if (target.matches("[data-custom-tool-edit]")) {
    customToolsEditingId = target.dataset.customToolEdit || "";
    renderMeScreen();
    return;
  }
  if (target.matches("[data-custom-tool-cancel]")) {
    customToolsEditingId = "";
    renderMeScreen();
    return;
  }
  if (target.matches("[data-custom-tool-delete]")) {
    const id = target.dataset.customToolDelete;
    const tool = (state.customTools || []).find((entry) => entry.id === id);
    if (!tool) return;
    if (!window.confirm(`Delete the custom tool “${tool.name}”?`)) return;
    state.customTools = (state.customTools || []).filter((entry) => entry.id !== id);
    if (customToolsEditingId === id) customToolsEditingId = "";
    saveState();
    syncCustomToolsToMcp();
    renderMeScreen();
    showToast(`${tool.name} deleted`);
    return;
  }
  if (target.matches("[data-email-test]")) { testEmailConnection(target); return; }
  if (target.matches("[data-email-disconnect]")) { disconnectEmailAccount(); return; }
  if (target.closest?.("[data-secret-toggle]")) {
    const button = target.closest("[data-secret-toggle]");
    const wrap = button.closest(".secret-field");
    const input = wrap?.querySelector("input");
    if (!input) return;
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    button.setAttribute("aria-label", showing ? "Show API key" : "Hide API key");
    button.setAttribute("title", showing ? "Show API key" : "Hide API key");
    button.innerHTML = showing ? icon("eye") : icon("eye-off");
    try { refreshIcons(); } catch { /* icons optional */ }
    return;
  }
  if (target.matches("[data-signout]")) {
    setView("home");
    window.ALandAuth?.signOut?.();
    return;
  }
  if (target.matches("[data-reset-zero]")) {
    if (!window.confirm("Reset this account to zero state? This clears chats, inventory, memories, balances and the room, and deletes the resident agents you created.")) return;
    setView("home");
    window.ALandHost.resetZeroState();
    showToast("Back to zero state");
    return;
  }
  if (target.matches("[data-delete-account]")) {
    if (!window.confirm("Delete this account permanently? This erases the profile, sessions, balances, memories, inventory, chats, the resident agents you created, and all user files. This cannot be undone.")) return;
    setView("home");
    window.ALandAuth?.deleteAccount?.().catch((error) => showToast(error.message || "Could not delete the account"));
    return;
  }
  if (target.matches("[data-visit-attach]")) { toggleVisitPopover(target); return; }
  if (target.matches("[data-visit-action]")) { handleVisitAction(target); return; }
  if (target.matches("[data-mic-toggle]")) { toggleDictation(target); return; }
});

// Tap-away closes the visit attachment popover.
document.addEventListener("click", (event) => {
  if (event.target.closest("[data-visit-popover]") || event.target.closest("[data-visit-attach]")) return;
  closeVisitPopovers();
});

document.addEventListener("change", (event) => {
  const target = event.target;
  const providerSelect = target && typeof target.closest === "function" ? target.closest("[data-email-provider-select]") : null;
  if (providerSelect && providerSelect.form) {
    applyEmailProviderForm(providerSelect.form, providerSelect.value);
    return;
  }
  const select = target && typeof target.closest === "function" ? target.closest("#chat-theme-select") : null;
  if (!select) return;
  const id = normalizeChatTheme(select.value);
  state.preferences.chatTheme = id;
  applyChatTheme(id);
  saveState();
  renderMeScreen();
  showToast(`Chat theme set to ${chatThemeLabel(id)}`);
});

document.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  const values = new FormData(form);
  if (form.id === "code-new-form") {
    createCodeFile(String(values.get("path") || ""));
    return;
  }
  if (form.id === "email-config-form") {
    saveEmailConfig(form);
    return;
  }
  if (form.id === "message-form") {
    const input = form.querySelector("input:not([type='file'])");
    const text = String(input?.value || visitDraft || "");
    window.ALandChat?.open({ draft: text });
    if (text.trim()) window.ALandChat?.send(text);
    if (input) input.value = "";
    visitDraft = "";
    syncDockDraft();
  } else if (form.id === "note-form") {
    state.phoneWorkspace.notes.push({ title: String(values.get("title")).trim(), body: String(values.get("body") || "").trim(), at: new Date().toISOString() });
    saveState(); renderPhoneSheet();
  } else if (form.id === "name-form") {
    state.agent.name = String(values.get("name")).trim() || "ALander";
    state.agent.systemPromptSentAt = null;
    state.agent.systemPromptSignature = "";
    saveState(); render(); showMe(); showToast("Name updated");
  } else if (form.id === "traits-form") {
    const picks = values.getAll("traits").map(String);
    if (picks.length > (window.ALandTraits?.MAX_TRAITS || 4)) {
      showToast("Choose up to 4 traits");
      return;
    }
    state.agent.traits = window.ALandTraits?.normalize(picks) || picks.slice(0, 4);
    state.agent.systemPromptSentAt = null;
    state.agent.systemPromptSignature = "";
    saveState(); render(); showMe(); showToast("Personality updated");
  } else if (form.id === "custom-tool-form") {
    saveCustomToolForm(form, values);
    return;
  } else if (form.id === "cash-form") {
    const amount = Number(values.get("cash"));
    if (!Number.isFinite(amount) || amount < 0) {
      showToast("Enter an aCash amount of 0 or more");
      return;
    }
    state.agent.cashBalance = roundCash(amount);
    saveState(); render(); showMe();
    showToast(`${formatCash(state.agent.cashBalance)} aCash available for aKea`);
  } else if (form.id === "heartbeat-form") {
    const lifecycle = window.ALandLifecycle;
    if (!lifecycle) return;
    const intervalsSec = lifecycle.normalizeIntervals({
      AWAKE: Number(values.get("AWAKE")),
      ASLEEP: Number(values.get("ASLEEP")),
      DEEP_SLEEP: Number(values.get("DEEP_SLEEP")),
    });
    state.heartbeat = { ...lifecycle.normalizeHeartbeat(state.heartbeat), intervalsSec };
    saveState();
    render();
    showActivity();
    window.ALandHeartbeat?.scheduleNext?.();
    showToast("Heartbeat cadence updated");
  } else if (form.id === "browser-form") {
    const query = String(values.get("query")).trim();
    const destination = /^https?:\/\//i.test(query) ? query : `https://www.google.com/search?q=${encodeURIComponent(query)}`;
    window.open(destination, "_blank", "noopener,noreferrer");
    showToast("Opening in a new tab");
  } else if (form.id === "goal-add-form") {
    const title = String(values.get("title") || "").trim();
    if (!title) return;
    const description = String(values.get("description") || "").trim();
    const steps = String(values.get("steps") || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 12);
    const kind = values.get("kind") === "ongoing" ? "ongoing" : "finishable";
    // The human created it, so source is "user" — this marks it protected when
    // combined with kind "ongoing".
    const goal = window.ALandHeartbeat?.addGoal?.({ title, description, steps, kind }, "user");
    if (goal) {
      saveState();
      render();
      showGoals();
      showToast(`Goal added: ${title}`);
    } else {
      showToast("Could not add the goal");
    }
  }
});

document.addEventListener("input", (event) => {
  if (event.target.id === "code-editor-input") {
    codeSetMessage("");
    renderCodeChrome();
    return;
  }
  if (event.target.id !== "message-input" && event.target.id !== "visit-input") return;
  visitDraft = event.target.value;
  autoResizeVisitInput(event.target);
  syncDockDraft();
});

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s" && codeScreenOpen) {
    event.preventDefault();
    saveCodeFile();
    return;
  }
  if (event.key === "Escape") {
    if (topUpPromise) { closeTopUpDialog(false); return; }
    if (window.ALandPhone?.isOpen?.()) { window.ALandPhone.close(); return; }
    if (codeScreenOpen) {
      const dialog = document.querySelector("#code-dialog");
      if (dialog && !dialog.hidden) { hideCodeNewDialog(); return; }
      setView("home");
      return;
    }
    if (document.querySelector("[data-visit-popover]:not([hidden])")) { closeVisitPopovers(); return; }
    if (document.querySelector("[data-overlay]")) { closeSheet(); return; }
    if (meScreenOpen) { setView("home"); return; }
    return;
  }
  if (event.key === "Enter" && !event.shiftKey && event.target.id === "visit-input") {
    event.preventDefault();
    event.target.closest("form")?.requestSubmit();
  }
});

document.querySelector("#overlay-root").addEventListener("click", (event) => {
  if (event.target.matches("[data-overlay]")) closeSheet();
});

// If the 3D module cannot start (no WebGL, blocked import), keep the CSS fallback.
// A single module retry also recovers from a stale/transient module fetch.
let room3dRetryQueued = false;
window.setTimeout(() => {
  if (window.ALandRoom3D?.ready) return;
  document.querySelector("#room-area")?.classList.add("room-3d-fallback");
  if (!room3dRetryQueued) {
    room3dRetryQueued = true;
    import(`./room3d.js?retry=${Date.now()}`).catch(() => {});
  }
}, 5000);

new MutationObserver(() => { if (!document.querySelector("#overlay-root").children.length) stopMicrophone(); }).observe(document.querySelector("#overlay-root"), { childList: true });
window.addEventListener("pagehide", () => { stopMicrophone(); stopDictation(); });

render();
refreshIcons();