// ALand full-screen agent chat.
// Loaded after app.js; uses its globals (state, saveState, render, icon, ...).
(() => {
  const screen = document.querySelector("#chat-screen");
  if (!screen) return;
  const el = {
    screen,
    back: document.querySelector("#chat-back"),
    name: document.querySelector("#chat-name"),
    subtitle: document.querySelector("#chat-subtitle"),
    banner: document.querySelector("#chat-banner"),
    bannerTitle: document.querySelector("#chat-banner-title"),
    bannerText: document.querySelector("#chat-banner-text"),
    wake: document.querySelector("#chat-wake"),
    stream: document.querySelector("#chat-stream"),
    latest: document.querySelector("#chat-latest"),
    form: document.querySelector("#chat-form"),
    input: document.querySelector("#chat-input"),
    attach: document.querySelector("#chat-attach"),
    mic: document.querySelector("#chat-mic"),
    send: document.querySelector("#chat-send"),
    draftRow: document.querySelector("#chat-draft-row"),
    popover: document.querySelector("#chat-popover"),
    file: document.querySelector("#chat-file"),
    listening: document.querySelector("#chat-listening"),
    hint: document.querySelector("#chat-hint"),
    tokenCount: document.querySelector("#chat-token-count"),
    call: document.querySelector("#chat-call"),
    menu: document.querySelector("#chat-menu"),
    export: document.querySelector("#chat-export"),
  };
  const VIBES = ["Cozy", "Quiet", "Hopeful", "Tired", "Playful", "Curious"];
  const reduceMotion = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const homeSections = [".topbar", "#room-area", "#dashboard", ".interaction-dock"];

  let chatOpen = false;
  let chatDraft = "";
  let chatAttachment = null;
  let chatPopoverPane = "menu";
  let chatSignature = "";
  let chatRenderedIds = new Set();
  let recognition = null;

  // Last line of defense: no raw JSON reply wrappers or action payloads may
  // ever be rendered as chat text or as the header subtitle.
  function safeText(text) {
    if (typeof text !== "string" || !text.trim()) return "";
    const guard = window.ALandTextGuard;
    return guard?.sanitizeUserFacingText ? guard.sanitizeUserFacingText(text) : text.trim();
  }

  // Workspace file paths that should become clickable chips inside message
  // text: backticked paths always qualify, bare paths need a code-ish
  // extension or a folder segment. URLs are linkified first and never reach
  // this pattern.
  const FILE_PATH_EXT_WHITELIST = new Set((
    "md markdown txt py js mjs cjs ts tsx jsx html htm css scss json svg png jpg jpeg webp gif "
    + "yml yaml toml sh bash env sql csv xml rb go rs java c h cpp hpp cs php log cfg ini lock webmanifest"
  ).split(" "));

  function safeWorkspacePath(value) {
    let text = String(value == null ? "" : value).trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!text || text.length > 200) return "";
    if (text.startsWith("/") || text.includes("..") || /[\u0000-\u001f]/.test(text)) return "";
    return text;
  }

  function workspacePathFromMatch(full, backticked) {
    if (backticked !== undefined && backticked !== null) {
      const inner = String(backticked).trim();
      if (!/^[\w][\w./-]*$/.test(inner) || (!inner.includes("/") && !/\.[A-Za-z0-9]{1,7}$/.test(inner))) return "";
      return safeWorkspacePath(inner);
    }
    const path = safeWorkspacePath(full);
    if (!path) return "";
    const ext = path.split(".").pop().toLowerCase();
    if (!path.includes("/") && !FILE_PATH_EXT_WHITELIST.has(ext)) return "";
    return path;
  }

  function fileLinkMarkup(display, path) {
    return `<button type="button" class="chat-file-link" data-chat-file-path="${escapeHTML(path)}" title="Open ${escapeHTML(path)} in the Code tab">${escapeHTML(display)}</button>`;
  }

  // Escapes a non-URL chunk of message text, turning workspace file paths
  // (bare or `backticked`) into clickable links that open the Code tab.
  function escapeWithFileLinks(chunk) {
    const source = typeof chunk === "string" ? chunk : "";
    if (!source) return "";
    const pattern = /`([^`\n]{1,200})`|(?<![\w@/.])(?:[\w-]+\/)*[\w-]+\.[A-Za-z][A-Za-z0-9]{0,7}(?![\w@/])/g;
    let html = "";
    let cursor = 0;
    for (const match of source.matchAll(pattern)) {
      const backticked = match[1];
      const raw = backticked !== undefined ? backticked : match[0];
      const path = workspacePathFromMatch(raw, backticked);
      const start = match.index;
      const end = start + match[0].length;
      html += escapeHTML(source.slice(cursor, start));
      html += path ? fileLinkMarkup(backticked !== undefined ? path : match[0], path) : escapeHTML(match[0]);
      cursor = end;
    }
    return html + escapeHTML(source.slice(cursor));
  }

  // Message bodies are plain text: escape everything, then wrap bare
  // http/https/www URLs in anchors so they open in a new tab, and workspace
  // file paths in buttons so they open in the Code tab. Trailing sentence
  // punctuation stays outside the link; a closing paren is kept only when the
  // URL itself opened one (e.g. wiki article links).
  function linkifyText(text) {
    const source = typeof text === "string" ? text : "";
    if (!source) return "";
    const pattern = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
    let html = "";
    let cursor = 0;
    for (const match of source.matchAll(pattern)) {
      let url = match[0];
      let tail = "";
      while (/[.,;:!?)\]}]$/.test(url)) {
        const char = url.slice(-1);
        if (char === ")" && url.split("(").length >= url.split(")").length) break;
        tail = char + tail;
        url = url.slice(0, -1);
      }
      const rest = url.replace(/^(?:https?:\/\/|www\.)/i, "");
      const end = match.index + match[0].length;
      if (!rest) {
        html += escapeWithFileLinks(source.slice(cursor, end));
        cursor = end;
        continue;
      }
      const href = /^www\./i.test(url) ? `https://${url}` : url;
      html += escapeWithFileLinks(source.slice(cursor, match.index));
      html += `<a href="${escapeHTML(href)}" target="_blank" rel="noopener noreferrer">${escapeHTML(url)}</a>${escapeHTML(tail)}`;
      cursor = end;
    }
    return html + escapeWithFileLinks(source.slice(cursor));
  }

  // A chat file link leaves the conversation and opens the Code tab on that
  // workspace file.
  function openChatFile(path) {
    const target = safeWorkspacePath(path);
    if (!target) {
      showToast("That file path is not in the workspace.");
      return;
    }
    close();
    if (typeof openCodeAt === "function") openCodeAt(target);
    else if (typeof setView === "function") setView("code");
  }

  function isRevealed(message, now = Date.now()) {
    if (!message || !message.revealAt) return true;
    const at = Date.parse(message.revealAt);
    return !Number.isFinite(at) || at <= now;
  }

  function visibleMessages(now = Date.now()) {
    return state.messages.filter((message) => isRevealed(message, now));
  }

  function pendingTyping(now = Date.now()) {
    return state.messages.some((message) => message.role === "agent" && !isRevealed(message, now));
  }

  function statusMeta() {
    const agentName = state.agent.name;
    const status = state.agent.status;
    const thought = safeText(state.aLog.at(-1)?.summary);
    const map = {
      ASLEEP: { subtitle: "Resting quietly…", title: `${agentName} is asleep.`, text: "Wake them to chat.", resting: true, wake: true },
      DEEP_SLEEP: { subtitle: "Deep in sleep, sorting memories…", title: `${agentName} is in deep sleep.`, text: "Wake them to chat.", resting: true, wake: true },
      AWAKE: { subtitle: thought || "Awake and listening…", title: `${agentName} is awake.`, text: "Say hello — replies land here.", resting: false, wake: false },
    };
    return map[status] || map.ASLEEP;
  }

  function setHomeInert(value) {
    for (const selector of homeSections) {
      const section = document.querySelector(selector);
      if (section) section.toggleAttribute("inert", value);
    }
  }

  function formatTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const sameDay = date.toDateString() === new Date().toDateString();
    return new Intl.DateTimeFormat(undefined, sameDay
      ? { hour: "numeric", minute: "2-digit" }
      : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
  }

  function safeImageUrl(url) {
    return typeof url === "string" && /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(url) ? url : "";
  }

  // Video links in chat become real players. Direct files use <video>; known
  // hosts (YouTube, Vimeo) use locked-down embed URLs built from the id only,
  // never a free-form iframe src. Parsing avoids `new URL` so it still works in
  // constrained test/browser contexts.
  const VIDEO_FILE_RE = /\.(mp4|webm|ogg|ogv|mov|m4v)(?:$|[?#])/i;

  function parseHttpsUrl(href) {
    const match = String(href || "").trim().match(/^https:\/\/([^/?#]+)([^?#]*)(?:\?([^#]*))?(?:#.*)?$/i);
    if (!match) return null;
    const host = match[1].toLowerCase().split(":")[0].replace(/^www\./, "");
    return {
      host,
      path: match[2] || "/",
      search: match[3] || "",
    };
  }

  function queryParam(search, key) {
    const clean = String(search || "").replace(/^\?/, "");
    for (const pair of clean.split("&")) {
      const [name, value] = pair.split("=");
      if (decodeURIComponent(name || "") === key) {
        try { return decodeURIComponent((value || "").replace(/\+/g, " ")); }
        catch { return value || ""; }
      }
    }
    return "";
  }

  function safeVideoSrc(url) {
    const raw = String(url || "").trim();
    if (!raw) return "";
    if (/^\/api\/media\/videos\/[A-Za-z0-9._-]+$/.test(raw)) return raw;
    const href = safeHttpUrl(raw);
    if (!href || !/^https:/i.test(href)) return "";
    const parsed = parseHttpsUrl(href);
    if (parsed && VIDEO_FILE_RE.test(parsed.path)) return href;
    return "";
  }

  function videoEmbedFromUrl(rawUrl) {
    const href = safeHttpUrl(rawUrl);
    if (!href || !/^https:/i.test(href)) return null;
    const parsed = parseHttpsUrl(href);
    if (!parsed) return null;
    const host = parsed.host;
    const pathParts = parsed.path.split("/").filter(Boolean);
    if (host === "youtu.be") {
      const id = (pathParts[0] || "").trim();
      if (/^[\w-]{6,20}$/.test(id)) {
        return { kind: "youtube", label: "YouTube video", embedUrl: `https://www.youtube-nocookie.com/embed/${id}` };
      }
      return null;
    }
    if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com" || host === "music.youtube.com") {
      let id = queryParam(parsed.search, "v");
      if (!id && (pathParts[0] === "embed" || pathParts[0] === "shorts" || pathParts[0] === "live" || pathParts[0] === "v")) {
        id = pathParts[1] || "";
      }
      id = String(id).trim();
      if (/^[\w-]{6,20}$/.test(id)) {
        return { kind: "youtube", label: "YouTube video", embedUrl: `https://www.youtube-nocookie.com/embed/${id}` };
      }
      return null;
    }
    if (host === "vimeo.com" || host === "player.vimeo.com" || host.endsWith(".vimeo.com")) {
      let id = "";
      if (pathParts[0] === "video" && pathParts[1]) id = pathParts[1];
      else if (/^\d+$/.test(pathParts[0] || "")) id = pathParts[0];
      else if (pathParts[0] === "channels" && /^\d+$/.test(pathParts[1] || "") && /^\d+$/.test(pathParts[2] || "")) id = pathParts[2];
      if (/^\d{6,12}$/.test(id)) {
        return { kind: "vimeo", label: "Vimeo video", embedUrl: `https://player.vimeo.com/video/${id}` };
      }
      return null;
    }
    const src = safeVideoSrc(href);
    if (src) return { kind: "direct", label: "Video", src };
    return null;
  }

  function videoPlayerMarkup(embed, caption) {
    if (!embed) return "";
    const title = String(caption || embed.label || "Video").slice(0, 120);
    if (embed.kind === "direct") {
      return `<div class="chat-video">
        <video controls playsinline preload="metadata" src="${escapeHTML(embed.src)}"${title ? ` aria-label="${escapeHTML(title)}"` : ""}></video>
        <span class="chat-video-caption">${escapeHTML(title)}</span>
      </div>`;
    }
    return `<div class="chat-video chat-video-embed">
      <iframe
        src="${escapeHTML(embed.embedUrl)}"
        title="${escapeHTML(title)}"
        loading="lazy"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowfullscreen
        referrerpolicy="strict-origin-when-cross-origin"></iframe>
      <span class="chat-video-caption">${escapeHTML(title)}</span>
    </div>`;
  }

  // Pull playable video links out of plain message text (same URL shape as
  // linkifyText so a shared YouTube/Vimeo/mp4 link becomes a player).
  function videoEmbedsFromText(text) {
    const source = typeof text === "string" ? text : "";
    if (!source) return [];
    const pattern = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
    const seen = new Set();
    const embeds = [];
    for (const match of source.matchAll(pattern)) {
      let url = match[0];
      while (/[.,;:!?)\]}]$/.test(url)) {
        const char = url.slice(-1);
        if (char === ")" && url.split("(").length >= url.split(")").length) break;
        url = url.slice(0, -1);
      }
      const href = /^www\./i.test(url) ? `https://${url}` : url;
      const embed = videoEmbedFromUrl(href);
      if (!embed) continue;
      const key = embed.embedUrl || embed.src || href;
      if (seen.has(key)) continue;
      seen.add(key);
      embeds.push(embed);
      if (embeds.length >= 3) break;
    }
    return embeds;
  }

  function fileChipMarkup(attachment) {
    const paths = (Array.isArray(attachment.paths) ? attachment.paths : [])
      .map((path) => safeWorkspacePath(path))
      .filter(Boolean);
    if (!paths.length) return "";
    return `<div class="chat-file-chips">${paths.map((path) => `
      <button type="button" class="chat-chip chat-chip-file" data-chat-file-path="${escapeHTML(path)}" title="Open ${escapeHTML(path)} in the Code tab">
        ${icon("file-code-2")}
        <span>${escapeHTML(path)}</span>
      </button>`).join("")}</div>`;
  }

  function downloadChipMarkup(attachment) {
    const url = String(attachment.url || "").trim();
    const name = String(attachment.name || attachment.label || "download.zip").slice(0, 120);
    const isLocalZip = /^\/api\/media\/zips\/[A-Za-z0-9._-]+$/.test(url);
    const isHttps = /^https:\/\//i.test(url);
    if (!isLocalZip && !isHttps) return "";
    const size = Number(attachment.size);
    const sizeLabel = Number.isFinite(size) && size > 0
      ? (size >= 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`)
      : "";
    const href = isLocalZip ? url : escapeHTML(url);
    return `<a class="chat-chip chat-chip-download" href="${href}" download="${escapeHTML(name)}" title="Download ${escapeHTML(name)}">
      ${icon("download")}
      <span>${escapeHTML(name)}${sizeLabel ? `<small>${escapeHTML(sizeLabel)}</small>` : ""}</span>
    </a>`;
  }

  function attachmentMarkup(attachment) {
    if (!attachment) return "";
    if (attachment.type === "image") {
      const url = safeImageUrl(attachment.url);
      if (!url) return "";
      const caption = attachment.caption || "Image";
      return `<span class="chat-attachment"><img src="${escapeHTML(url)}" alt="${escapeHTML(caption)}" loading="lazy" /><span><strong>${escapeHTML(caption)}</strong><small>Photo</small></span></span>`;
    }
    if (attachment.type === "video") {
      const embed = videoEmbedFromUrl(attachment.url) || (safeVideoSrc(attachment.url)
        ? { kind: "direct", label: "Video", src: safeVideoSrc(attachment.url) }
        : null);
      if (!embed) return "";
      return videoPlayerMarkup(embed, attachment.caption || attachment.label);
    }
    if (attachment.type === "file") {
      return fileChipMarkup(attachment);
    }
    if (attachment.type === "download") {
      return downloadChipMarkup(attachment);
    }
    if (attachment.type === "card" && attachment.label) {
      return `<span class="chat-chip">${icon("tag")}<span>${escapeHTML(attachment.label)}</span></span>`;
    }
    if (attachment.type === "tool" && attachment.label) {
      return toolChipMarkup(attachment);
    }
    return "";
  }

  function formatToolArgs(args) {
    if (!args || typeof args !== "object" || Array.isArray(args)) return "{}";
    try {
      return JSON.stringify(args, null, 2);
    } catch {
      return "{}";
    }
  }

  function toolDetailsMarkup(attachment) {
    const tools = Array.isArray(attachment.tools) ? attachment.tools : [];
    if (!tools.length) {
      return `<p class="chat-tool-detail-empty">No argument details saved for this chip.</p>`;
    }
    return `<ul class="chat-tool-detail-list">${tools.map((tool) => {
      const name = String(tool && tool.name || "tool");
      const argsText = formatToolArgs(tool && tool.args);
      return `<li class="chat-tool-detail-item">
        <strong class="chat-tool-detail-name">${escapeHTML(name)}</strong>
        <pre class="chat-tool-detail-args">${escapeHTML(argsText)}</pre>
      </li>`;
    }).join("")}</ul>`;
  }

  function toolChipMarkup(attachment) {
    const label = String(attachment.label || "tool");
    return `<div class="chat-tool-chip" data-chat-tool-chip>
      <button type="button" class="chat-chip chat-chip-tool" data-chat-tool-toggle aria-expanded="false">
        ${icon("wrench")}
        <span>${escapeHTML(label)}</span>
        <span class="chat-chip-tool-caret" aria-hidden="true">${icon("chevron-down")}</span>
      </button>
      <div class="chat-tool-details" hidden>
        <div class="chat-tool-detail-head">
          <span>Tool call</span>
          <strong>${escapeHTML(label)}</strong>
        </div>
        ${toolDetailsMarkup(attachment)}
      </div>
    </div>`;
  }

  // A CAPTCHA / robot-check intervention is a first-class, visually distinct
  // card: the agent cannot clear it, so it asks the human with a prominent
  // "human check" panel instead of an ordinary chat bubble.
  function safeHttpUrl(value) {
    const raw = String(value || "").trim();
    // Prefer the platform URL parser; fall back to a strict regex so the link
    // still renders in constrained contexts without a global URL.
    try {
      const parsed = new URL(raw);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
    } catch {
      return /^https?:\/\/[^\s<>"']+$/i.test(raw) ? raw : "";
    }
  }

  function interventionMarkup(attachment, message) {
    const label = attachment.label || "Human check needed";
    const kind = attachment.kind || "";
    const url = safeHttpUrl(attachment.url);
    const instructions = attachment.instructions || "";
    const cleared = message && message.captchaCleared === true;
    let host = "";
    if (url) {
      try {
        host = new URL(url).host;
      } catch {
        host = url.replace(/^https?:\/\//, "").split("/")[0];
      }
    }
    const steps = instructions
      ? instructions.split(/(?<=[.!?])\s+/).map((line) => line.trim()).filter(Boolean).slice(0, 3)
      : [];
    const stepList = cleared ? "" : (steps.length
      ? `<ol class="chat-captcha-steps">${steps.map((step) => `<li>${escapeHTML(step)}</li>`).join("")}</ol>`
      : "");
    return `<div class="chat-captcha" data-state="${cleared ? "cleared" : "waiting"}">
      <div class="chat-captcha-head">
        <span class="chat-captcha-icon" aria-hidden="true">${icon(cleared ? "shield-check" : "shield-alert")}</span>
        <span class="chat-captcha-eyebrow">${cleared ? "Check cleared" : "Human check needed"}</span>
        <span class="chat-captcha-status" data-state="${cleared ? "cleared" : "waiting"}">${cleared ? "Cleared" : "Waiting for you"}</span>
      </div>
      <strong class="chat-captcha-title">${escapeHTML(label)}</strong>
      ${kind ? `<span class="chat-captcha-kind">${escapeHTML(kind)}</span>` : ""}
      ${url ? `<a class="chat-captcha-url" href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(host || url)}<span>${escapeHTML(url)}</span></a>` : ""}
      ${stepList}
      <div class="chat-captcha-foot">${icon(cleared ? "check-circle-2" : "mouse-pointer-click")}<span>${cleared ? "Thanks — I can carry on from here." : "Complete the check in your browser, then tell me to continue."}</span></div>
    </div>`;
  }

  function quoteMarkup(quote) {
    if (!quote || !quote.text) return "";
    return `<blockquote class="chat-quote">${escapeHTML(quote.text)}</blockquote>`;
  }

  function tickMarkup(message) {
    if (message.role !== "user") return "";
    const name = state.agent.name;
    // A note with no reply yet is "awaiting", never shown as read.
    const awaiting = !message.handledAt && !state.messages.some(
      (entry) => entry && entry.role === "agent" && entry.replyTo === message.id,
    );
    const states = {
      QUEUED: ["○", "Queued for the next heartbeat"],
      SENT: ["✓", "Sent"],
      READ: ["✓✓", `Read by ${name}`],
      REPLIED: ["✓✓", "Replied"],
    };
    const [glyph, label] = awaiting
      ? ["◔", `Waiting for ${name} to reply`]
      : (states[message.status] || states.SENT);
    const stateName = awaiting ? "PENDING" : message.status;
    return `<span class="chat-tick" data-state="${escapeHTML(stateName)}" title="${escapeHTML(label)}" aria-label="${escapeHTML(label)}">${glyph}</span>`;
  }

  function messageMarkup(message, fresh) {
    const safeFresh = fresh ? ' data-fresh="true"' : "";
    // User/agent bubbles carry their id so the long-press menu can act on them.
    const idAttr = ` data-message-id="${escapeHTML(message.id)}"`;
    const agentText = message.role === "agent" || message.role === "system" ? safeText(message.text) : "";
    if (message.role === "system") {
      return `<div class="chat-msg system"${safeFresh}><div class="chat-bubble">${escapeHTML(agentText)}</div></div>`;
    }
    const isAgent = message.role === "agent";
    const isIntervention = isAgent && message.attachment?.type === "captcha";
    const isChipOnly = isAgent && !agentText
      && (message.attachment?.type === "tool" || message.attachment?.type === "file");
    const time = formatTime(message.createdAt);
    const meta = isAgent
      ? `<div class="chat-meta"><span>${escapeHTML(state.agent.name)}</span><span>·</span><time datetime="${escapeHTML(message.createdAt)}">${escapeHTML(time)}</time>${message.tokens ? `<span>·</span><span>${message.tokens} tok</span>` : ""}</div>`
      : `<div class="chat-meta"><time datetime="${escapeHTML(message.createdAt)}">${escapeHTML(time)}</time>${tickMarkup(message)}</div>`;
    if (isIntervention) {
      return `<article class="chat-msg intervention"${safeFresh}${idAttr}>
        <div class="chat-bubble chat-bubble-intervention">${interventionMarkup(message.attachment, message)}</div>
        ${meta}
      </article>`;
    }
    if (isChipOnly) {
      // Small, quiet indicator: a subtle chip with no full bubble, no meta
      // line — just enough to tell the human the agent used tools or wrote
      // workspace files.
      return `<article class="chat-msg agent chat-tool-chip-msg"${safeFresh}>${attachmentMarkup(message.attachment)}</article>`;
    }
    const body = isAgent ? agentText : (typeof message.text === "string" ? message.text : "");
    const text = body ? `<span class="chat-text">${linkifyText(body)}</span>` : "";
    // Shared video links play inline; keep at most a couple so a wall of URLs
    // does not turn the thread into a media grid.
    const attachment = message.attachment;
    const attachmentIsVideo = attachment?.type === "video";
    const embeds = attachmentIsVideo ? [] : videoEmbedsFromText(body);
    const videoPlayers = embeds.map((embed) => videoPlayerMarkup(embed)).join("");
    return `<article class="chat-msg ${isAgent ? "agent" : "user"}"${safeFresh}${idAttr}>
      <div class="chat-bubble">${quoteMarkup(message.quote)}${text}${attachmentMarkup(attachment)}${videoPlayers}</div>
      ${meta}
    </article>`;
  }

  function emptyMarkup() {
    return `<div class="chat-empty"><span class="chat-empty-orbit">${icon("message-circle")}</span><strong>No messages yet.</strong><p>Wake your agent or type below to start.</p></div>`;
  }

  function typingMarkup() {
    return `<div class="chat-msg agent chat-typing" data-fresh="true"><div class="chat-bubble chat-typing-bubble" role="status" aria-label="${escapeHTML(state.agent.name)} is typing"><span></span><span></span><span></span></div></div>`;
  }

  function renderHeader() {
    const meta = statusMeta();
    const agentName = state.agent.name;
    el.name.textContent = agentName;
    el.subtitle.textContent = meta.subtitle;
    el.banner.dataset.state = state.agent.status;
    el.bannerTitle.textContent = meta.title;
    el.bannerText.textContent = meta.text;
    el.wake.hidden = !meta.wake;
    el.input.placeholder = `Say something to ${agentName}...`;
    el.hint.textContent = meta.resting ? "Messages wait for a heartbeat while they rest." : meta.wake ? "Wake them to start a conversation." : "Enter to send. Shift+Enter for a new line.";
    el.call.setAttribute("aria-label", `Call ${agentName}`);
    el.menu.setAttribute("aria-label", `Chat options for ${agentName}`);
  }


  function updateLatest() {
    const distance = el.stream.scrollHeight - el.stream.scrollTop - el.stream.clientHeight;
    el.latest.hidden = !(visibleMessages().length > 0 && distance > 90);
  }

  function scrollToBottom(smooth = false) {
    if (smooth && typeof el.stream.scrollTo === "function") {
      el.stream.scrollTo({ top: el.stream.scrollHeight, behavior: "smooth" });
    } else {
      el.stream.scrollTop = el.stream.scrollHeight;
    }
    updateLatest();
  }

  function scrollToBottomSoon(smooth = false) {
    if (!chatOpen) return;
    window.requestAnimationFrame(() => scrollToBottom(smooth));
    window.setTimeout(() => scrollToBottom(smooth), 140);
    window.setTimeout(() => scrollToBottom(smooth), 320);
  }

  function syncChatKeyboard() {
    if (!chatOpen) return 0;
    const viewport = window.visualViewport;
    if (!viewport) {
      screen.style.setProperty("--chat-keyboard", "0px");
      return 0;
    }
    const layoutHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    const visibleBottom = viewport.offsetTop + viewport.height;
    const rawOverlap = Math.max(0, Math.round(layoutHeight - visibleBottom));
    // Ignore small browser-chrome differences; only lift the composer for a real keyboard.
    const overlap = rawOverlap > 120 ? rawOverlap : 0;
    screen.style.setProperty("--chat-keyboard", `${overlap}px`);
    return overlap;
  }

  function renderStream({ force = false, scrollToEnd = false } = {}) {
    const visible = visibleMessages();
    const typing = pendingTyping();
    const signature = `${visible.map((message) => `${message.id}:${message.status}`).join("|")}${typing ? "|typing" : ""}`;
    if (signature === chatSignature && !force) {
      updateLatest();
      return;
    }
    const atBottom = el.stream.scrollHeight - el.stream.scrollTop - el.stream.clientHeight < 80;
    const previousScroll = el.stream.scrollTop;
    closeMessageMenu();
    el.stream.innerHTML = visible.length || typing
      ? `${visible.map((message) => messageMarkup(message, !chatRenderedIds.has(message.id))).join("")}${typing ? typingMarkup() : ""}`
      : emptyMarkup();
    chatRenderedIds = new Set(visible.map((message) => message.id));
    chatSignature = signature;
    refreshIcons();
    if (scrollToEnd || atBottom) scrollToBottom();
    else el.stream.scrollTop = previousScroll;
    updateLatest();
  }

  function autoResize() {
    el.input.style.height = "auto";
    el.input.style.height = `${Math.max(36, Math.min(el.input.scrollHeight || 36, 108))}px`;
  }

  function syncComposer() {
    if (el.input.value !== chatDraft) el.input.value = chatDraft;
    el.form.classList.toggle("has-text", Boolean(chatDraft.trim() || chatAttachment));
    autoResize();
    if (el.tokenCount) {
      const billing = state.billing || {};
      const tokens = Math.max(0, Math.round(Number(billing.totalTokens) || 0));
      const format = window.ALandBilling?.formatAL || ((value) => String(value));
      el.tokenCount.textContent = tokens
        ? `${tokens} provider tokens · ${format(billing.totalSpent || 0)} AL`
        : "";
    }
  }

  function renderDraft() {
    if (!chatAttachment) {
      el.draftRow.innerHTML = "";
      el.draftRow.hidden = true;
      syncComposer();
      return;
    }
    const preview = chatAttachment.type === "image" && safeImageUrl(chatAttachment.url)
      ? `<img src="${escapeHTML(chatAttachment.url)}" alt="" />`
      : icon("tag");
    const label = chatAttachment.type === "image" ? (chatAttachment.caption || "Photo attached") : chatAttachment.label;
    el.draftRow.innerHTML = `<span class="chat-draft">${preview}<span>${escapeHTML(label)}</span><button type="button" data-chat-draft-clear aria-label="Remove attachment">${icon("x")}</button></span>`;
    el.draftRow.hidden = false;
    refreshIcons();
    syncComposer();
  }

  function renderChat({ scrollToEnd = false, force = false } = {}) {
    renderHeader();
    renderStream({ force, scrollToEnd });
    renderDraft();
    syncComposer();
  }

  function open(options = {}) {
    const { attach = false, draft = "" } = options;
    if (chatOpen) {
      if (draft) {
        chatDraft = draft;
        syncComposer();
      }
      if (attach) openPopover("menu");
      el.input.focus({ preventScroll: true });
      return;
    }
    const homeInput = document.querySelector("#message-input");
    const carry = String(draft || (homeInput && homeInput.value) || (typeof visitDraft !== "undefined" ? visitDraft : "") || "");
    if (carry.trim()) chatDraft = carry;
    if (homeInput) homeInput.value = "";
    if (typeof visitDraft !== "undefined") visitDraft = "";
    if (typeof syncDockDraft === "function") syncDockDraft();
    chatOpen = true;
    chatSignature = "";
    chatRenderedIds = new Set();
    markAgentMessagesRead();
    screen.classList.add("is-open");
    screen.removeAttribute("inert");
    screen.setAttribute("aria-hidden", "false");
    setHomeInert(true);
    window.dispatchEvent(new CustomEvent("aland:chat-visibility", { detail: { open: true } }));
    renderChat({ scrollToEnd: true, force: true });
    el.latest.hidden = true;
    refreshIcons();
    syncChatKeyboard();
    scrollToBottomSoon();
    const delay = reduceMotion ? 0 : 260;
    window.setTimeout(() => {
      if (!chatOpen) return;
      el.input.focus({ preventScroll: true });
      el.input.setSelectionRange(el.input.value.length, el.input.value.length);
      syncChatKeyboard();
      scrollToBottomSoon();
    }, delay);
    if (attach) window.setTimeout(() => { if (chatOpen) openPopover("menu"); }, reduceMotion ? 0 : 320);
  }

  function close() {
    if (!chatOpen) return;
    chatOpen = false;
    stopDictation();
    closePopover();
    closeMessageMenu();
    screen.classList.remove("is-open");
    screen.setAttribute("aria-hidden", "true");
    screen.setAttribute("inert", "");
    setHomeInert(false);
    window.dispatchEvent(new CustomEvent("aland:chat-visibility", { detail: { open: false } }));
    el.input.blur();
    el.latest.hidden = true;
    screen.style.setProperty("--chat-keyboard", "0px");
    if (document.activeElement && typeof document.activeElement.blur === "function") document.activeElement.blur();
  }

  function send(text, attachment = chatAttachment) {
    const clean = String(text !== undefined ? text : el.input.value || "").trim();
    const att = attachment || null;
    if (!clean && !att) {
      el.input.focus({ preventScroll: true });
      return false;
    }
    if (!chatOpen) open();
    const roomState = state.agent.status;
    const queued = roomState !== "AWAKE";
    const message = normalizeChatMessage({
      id: chatMessageId(),
      role: "user",
      text: clean,
      createdAt: new Date().toISOString(),
      status: queued ? "QUEUED" : "SENT",
      // A note stays unread until the agent actually replies to it.
      unread: true,
      roomStateAtSend: roomState,
      ...(att ? { attachment: att } : {}),
    }, state.messages.length);
    if (!message) return false;
    state.messages.push(message);
    // Sending counts as user interaction right away: the inactivity ladder
    // must not deepen (ASLEEP → DEEP_SLEEP) under a freshly queued note while
    // waiting for the next heartbeat to pick it up.
    state.agent.lastActiveAt = new Date().toISOString();
    chatDraft = "";
    chatAttachment = null;
    el.input.value = "";
    closePopover();
    saveState();
    render();
    scrollToBottomSoon();
    if (!window.providerConnected?.()) showToast("Saved. Connect a model in Me for replies.");
    window.dispatchEvent(new CustomEvent("aland:chat", { detail: { message } }));
    window.ALandHost?.refreshUnread?.();
    el.input.focus({ preventScroll: true });
    return true;
  }

  function wake() {
    if (state.agent.status === "AWAKE") return;
    window.ALandHost.setAgentStatus("AWAKE");
    // Replying is the strongest form of interaction: the inactivity timer
    // must not race the reply and put the agent straight back to sleep.
    state.agent.lastActiveAt = new Date().toISOString();
    saveState();
    render();
    window.ALandHost.requestHeartbeat(0);
    window.dispatchEvent(new CustomEvent("aland:chat"));
    showToast(`${state.agent.name} is awake`);
  }


  function popoverMarkup() {
    if (chatPopoverPane === "vibes") {
      return `<div class="chat-popover-label">Pick a vibe</div><div class="chat-mood-grid">${VIBES.map((vibe) => `<button class="chat-mood" type="button" data-chat-mood="${vibe}">${vibe}</button>`).join("")}</div>`;
    }
    return `<button class="chat-popover-row" type="button" data-chat-action="photo">${icon("image")}<span><strong>Attach a photo</strong><small>A small image for your ALander</small></span></button>
      <button class="chat-popover-row" type="button" data-chat-action="vibe">${icon("sparkles")}<span><strong>Send a quick vibe</strong><small>A mood tag with your message</small></span></button>
      <button class="chat-popover-row" type="button" data-chat-action="room">${icon("home")}<span><strong>Ask about the room</strong><small>Start a note about their space</small></span></button>`;
  }

  function openPopover(pane = "menu") {
    chatPopoverPane = pane;
    el.popover.innerHTML = popoverMarkup();
    el.popover.hidden = false;
    el.attach.setAttribute("aria-expanded", "true");
    refreshIcons();
  }

  function closePopover() {
    el.popover.hidden = true;
    el.attach.setAttribute("aria-expanded", "false");
  }

  function handleAction(action) {
    if (action === "photo") {
      closePopover();
      el.file.click();
      return;
    }
    if (action === "vibe") {
      openPopover("vibes");
      return;
    }
    if (action === "room") {
      closePopover();
      chatDraft = "How is your room feeling right now?";
      syncComposer();
      el.input.focus({ preventScroll: true });
    }
  }

  // --- Long-press message menu (iOS-style Copy / Edit / Delete) ---
  const HOLD_MS = 450;
  const HOLD_SLOP = 10;
  let menuMessageId = null;
  let menuAnchorNode = null;
  let menuNodes = [];
  let holdTimer = 0;
  let holdPoint = null;
  let holdNode = null;
  let menuSwallowClickUntil = 0;

  function menuOpen() {
    return menuNodes.length > 0;
  }

  function messageById(id) {
    return state.messages.find((entry) => entry && entry.id === id) || null;
  }

  function messageAnchorNode(target) {
    return (target && typeof target.closest === "function" && target.closest(".chat-msg[data-message-id]")) || null;
  }

  function messageDisplayText(message) {
    if (!message) return "";
    if (typeof message.text === "string" && message.text) return message.text;
    const attachment = message.attachment;
    if (!attachment) return "";
    return attachment.caption || attachment.label || "";
  }

  function copyMessageText(text) {
    const value = String(text || "");
    const done = () => showToast("Copied");
    const fallback = () => {
      try {
        const area = document.createElement("textarea");
        area.value = value;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const ok = typeof document.execCommand === "function" && document.execCommand("copy");
        if (area.parentNode) area.parentNode.removeChild(area);
        if (ok) {
          done();
          return;
        }
      } catch {
        // fall through to the toast below
      }
      showToast("Couldn't copy that message.");
    };
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        navigator.clipboard.writeText(value).then(done, fallback);
        return;
      }
    } catch {
      // fall through to the toast below
    }
    fallback();
  }

  function clearHold() {
    if (holdTimer) {
      window.clearTimeout(holdTimer);
      holdTimer = 0;
    }
    holdPoint = null;
    holdNode = null;
  }

  function endHoldListeners() {
    window.removeEventListener("pointerup", onHoldEnd);
    window.removeEventListener("pointercancel", onHoldEnd);
    window.removeEventListener("pointermove", onHoldMove);
  }

  function onHoldEnd() {
    clearHold();
    endHoldListeners();
  }

  function onHoldMove(event) {
    if (!holdPoint) return;
    const dx = (event.clientX || 0) - holdPoint.x;
    const dy = (event.clientY || 0) - holdPoint.y;
    if (Math.hypot(dx, dy) > HOLD_SLOP) onHoldEnd();
  }

  function closeMessageMenu() {
    if (menuAnchorNode) {
      menuAnchorNode.classList.remove("is-menu-target");
      menuAnchorNode = null;
    }
    for (const node of menuNodes) {
      if (typeof node.remove === "function") node.remove();
    }
    menuNodes = [];
    menuMessageId = null;
    clearHold();
    endHoldListeners();
  }

  function openMessageMenu(bubble) {
    const messageId = bubble && bubble.dataset ? bubble.dataset.messageId : "";
    const message = messageId ? messageById(messageId) : null;
    if (!message) return;
    closeMessageMenu();
    menuMessageId = message.id;
    menuAnchorNode = bubble;
    bubble.classList.add("is-menu-target");

    const backdrop = document.createElement("div");
    backdrop.className = "chat-msg-menu-backdrop";
    const menu = document.createElement("div");
    menu.className = "chat-msg-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML =
      '<button type="button" class="chat-msg-menu-item" role="menuitem" data-msg-menu="copy">Copy</button>' +
      '<span class="chat-msg-menu-sep" aria-hidden="true"></span>' +
      '<button type="button" class="chat-msg-menu-item" role="menuitem" data-msg-menu="edit">Edit</button>' +
      '<span class="chat-msg-menu-sep" aria-hidden="true"></span>' +
      '<button type="button" class="chat-msg-menu-item chat-msg-menu-item-danger" role="menuitem" data-msg-menu="delete">Delete</button>' +
      '<span class="chat-msg-menu-caret" aria-hidden="true"></span>';
    document.body.appendChild(backdrop);
    document.body.appendChild(menu);
    menuNodes = [backdrop, menu];

    // Sit above the bubble with the caret pointing at it; flip below when tight.
    const rect = bubble.getBoundingClientRect();
    const margin = 8;
    const width = menu.offsetWidth || 216;
    const height = menu.offsetHeight || 38;
    const viewportW = window.innerWidth || document.documentElement.clientWidth || 320;
    const viewportH = window.innerHeight || document.documentElement.clientHeight || 640;
    const center = rect.left + rect.width / 2;
    const left = Math.max(margin, Math.min(center - width / 2, viewportW - width - margin));
    let top = rect.top - height - 12;
    let caretUp = false;
    if (top < margin) {
      top = rect.bottom + 12;
      caretUp = true;
    }
    top = Math.max(margin, Math.min(top, viewportH - height - margin));
    const caretX = Math.max(12, Math.min(center - left - 6, width - 24));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.style.setProperty("--msg-caret-x", `${Math.round(caretX)}px`);
    menu.classList.toggle("caret-up", caretUp);
    try {
      if (typeof navigator.vibrate === "function") navigator.vibrate(8);
    } catch {
      // haptics are optional
    }
  }

  function showMessageEditSheet(message) {
    const text = typeof message.text === "string" ? message.text : "";
    showSheet(
      "EDIT MESSAGE",
      "Edit message",
      "Fix the wording and save — the bubble updates right away.",
      `<div class="form-stack">
        <label class="field-label">Message<textarea class="field-textarea" id="msg-edit-input" name="text" maxlength="2000" rows="4">${escapeHTML(text)}</textarea></label>
        <div class="action-row">
          <button class="secondary-action" type="button" data-close>Cancel</button>
          <button class="primary-action" type="button" data-msg-edit-save="${escapeHTML(message.id)}">${icon("check")}Save changes</button>
        </div>
      </div>`,
    );
    const input = document.querySelector("#msg-edit-input");
    if (input && typeof input.focus === "function") input.focus();
  }

  function showMessageDeleteSheet(message) {
    showSheet(
      "DELETE MESSAGE",
      "Delete this message?",
      "It disappears from the conversation. This cannot be undone.",
      `<div class="action-row">
        <button class="secondary-action" type="button" data-close>Keep it</button>
        <button class="primary-action danger-action-solid" type="button" data-msg-delete="${escapeHTML(message.id)}">Delete message</button>
      </div>`,
    );
  }

  function handleMessageMenuAction(action) {
    const message = messageById(menuMessageId);
    closeMessageMenu();
    if (!message) return;
    if (action === "copy") {
      const text = messageDisplayText(message);
      if (!text) {
        showToast("Nothing to copy there.");
        return;
      }
      copyMessageText(text);
      return;
    }
    if (action === "edit") {
      showMessageEditSheet(message);
      return;
    }
    if (action === "delete") showMessageDeleteSheet(message);
  }

  function readPhoto(file) {
    if (!file || !String(file.type).startsWith("image/")) {
      showToast("That file isn't an image.");
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => showToast("Couldn't read that image.");
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => showToast("Couldn't read that image.");
      image.onload = () => {
        const max = 640;
        const scale = Math.min(1, max / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext("2d");
        if (!context) {
          showToast("Couldn't read that image.");
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const attachment = normalizeChatAttachment({ type: "image", url: canvas.toDataURL("image/jpeg", 0.82), caption: file.name });
        if (!attachment) {
          showToast("That image is too large to keep.");
          return;
        }
        chatAttachment = attachment;
        renderDraft();
        el.input.focus({ preventScroll: true });
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  }


  function setListening(value) {
    el.mic.classList.toggle("listening", value);
    el.mic.setAttribute("aria-pressed", String(value));
    el.mic.setAttribute("aria-label", value ? "Stop dictating" : "Dictate a message");
    el.listening.hidden = !value;
  }

  function stopDictation() {
    if (!recognition) return;
    const active = recognition;
    recognition = null;
    try { active.stop(); } catch { /* already stopped */ }
    setListening(false);
  }

  function toggleDictation() {
    if (recognition) {
      stopDictation();
      return;
    }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      showToast("Voice dictation isn't available here. Type instead.");
      return;
    }
    const base = chatDraft ? chatDraft.replace(/\s+$/, " ") : "";
    let finalText = "";
    const instance = new Recognition();
    recognition = instance;
    instance.lang = navigator.language || "en-US";
    instance.interimResults = true;
    instance.continuous = false;
    instance.onresult = (event) => {
      let interim = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result.isFinal) finalText += result[0].transcript;
        else interim += result[0].transcript;
      }
      chatDraft = `${base}${finalText}${interim}`.slice(0, 2000);
      syncComposer();
    };
    instance.onerror = (event) => {
      showToast(event.error === "not-allowed" ? "Microphone permission was not granted." : "Dictation stopped unexpectedly.");
    };
    instance.onend = () => {
      if (recognition === instance) {
        recognition = null;
        setListening(false);
      }
    };
    try {
      instance.start();
      setListening(true);
    } catch {
      recognition = null;
      setListening(false);
      showToast("Couldn't start dictation in this browser.");
    }
  }

  function syncMicSupport() {
    const supported = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
    el.mic.classList.toggle("unavailable", !supported);
    el.mic.setAttribute("aria-disabled", String(!supported));
    el.mic.title = supported ? "Dictate a message" : "Voice dictation isn't available in this browser";
  }


  function showChatMenu() {
    stopDictation();
    closePopover();
    const provider = window.providerConnected?.() ? "Connected" : "Not connected";
    const visibleCount = visibleMessages().length;
    const content = `<div class="setting-row" style="border-top:0"><span class="setting-label"><strong>${visibleCount} ${visibleCount === 1 ? "message" : "messages"}</strong><small>Model provider: ${escapeHTML(provider)}</small></span>${icon("messages-square")}</div>
      <div class="action-row"><button class="secondary-action" data-chat-menu-action="provider">${icon("settings-2")}Provider settings</button></div>
      <div class="action-row"><button class="secondary-action" data-chat-menu-action="export">${icon("download")}Download transcript</button></div>
      <div class="action-row"><button class="secondary-action" data-chat-menu-action="clear">${icon("eraser")}Clear conversation</button></div>
      <div class="action-row"><button class="secondary-action danger-action" data-chat-menu-action="reset">${icon("rotate-ccw")}Reset to zero state</button></div>
      <p class="sheet-subtitle">Clearing removes the conversation. Reset returns messages, stats, logs, memories, the wallet, and the room to their first-launch state.</p>`;
    showSheet("CHAT & DATA", "Conversation options", "Only the two of you here.", content);
  }

  function showChatConfirm(kind) {
    const reset = kind === "reset";
    showSheet(
      reset ? "RESET ALAND" : "CLEAR CHAT",
      reset ? "Reset to zero state?" : "Clear every message?",
      reset ? "This removes messages, stats, logs, memories, the wallet balance, and returns the room to its starter chair and lamp. This cannot be undone." : "This removes the conversation only. Stats and room decor stay.",
      `<div class="action-row"><button class="secondary-action" data-close>${reset ? "Keep everything" : "Keep messages"}</button><button class="primary-action ${reset ? "danger-action-solid" : ""}" data-chat-confirm="${reset ? "reset" : "clear"}">${reset ? "Reset everything" : "Clear conversation"}</button></div>`,
    );
  }

  // Export a plaintext transcript of the conversation. Only messages that are
  // actually revealed on screen are included, so a held-back reply never leaks
  // into the saved copy.
  function chatExportTranscript() {
    const agentName = state.agent.name || "ALander";
    const now = new Date();
    const stamp = new Intl.DateTimeFormat(undefined, {
      year: "numeric", month: "short", day: "numeric",
      hour: "numeric", minute: "2-digit",
    }).format(now);
    const lines = [
      `Chat with ${agentName}`,
      `Exported ${stamp}`,
      "",
    ];
    const messages = visibleMessages();
    if (!messages.length) {
      lines.push("No messages yet.");
    }
    for (const message of messages) {
      const time = formatTime(message.createdAt);
      const role = message.role === "agent" ? agentName
        : message.role === "system" ? "System"
        : "You";
      const body = message.role === "agent" || message.role === "system"
        ? safeText(message.text)
        : (typeof message.text === "string" ? message.text : "");
      lines.push(`[${time}] ${role}:`);
      lines.push(body || "(no text)");
      const attachment = message.attachment;
      if (attachment?.type === "image") lines.push("[Photo attached]");
      else if (attachment?.type === "video") lines.push(`[Video: ${attachment.url || "attached"}]`);
      else if (attachment?.type === "file") {
        for (const path of (Array.isArray(attachment.paths) ? attachment.paths : [])) {
          lines.push(`[File: ${path}]`);
        }
      }
      else if (attachment?.type === "download") {
        lines.push(`[Download: ${attachment.name || attachment.url || "file"}]`);
        if (attachment.url) lines.push(attachment.url);
      }
      else if (attachment?.type === "card" && attachment.label) lines.push(`[Tag: ${attachment.label}]`);
      else if (attachment?.type === "tool" && attachment.label) lines.push(`[Tool: ${attachment.label}]`);
      else if (attachment?.type === "captcha") lines.push("[Human check requested]");
      lines.push("");
    }
    return `${lines.join("\n").replace(/\n+$/, "")}\n`;
  }

  function chatExportFilename() {
    const agentName = (state.agent.name || "alander").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "alander";
    const stamp = new Date().toISOString().slice(0, 10);
    return `chat-${agentName}-${stamp}.txt`;
  }

  function downloadTranscript() {
    const transcript = chatExportTranscript();
    const filename = chatExportFilename();
    try {
      const blob = new Blob([transcript], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      showToast("Transcript downloaded");
    } catch {
      showToast("Couldn't export the transcript here.");
    }
  }

  function showProviderSafe() {
    if (typeof window.showProvider === "function") window.showProvider();
    else showToast("Provider settings are unavailable.");
  }

  function markAgentMessagesRead() {
    if (!chatOpen) return false;
    let changed = false;
    for (const message of state.messages) {
      if (message.role === "agent" && message.unread && isRevealed(message)) {
        delete message.unread;
        changed = true;
      }
    }
    if (changed) {
      saveState();
      window.ALandHost?.refreshUnread?.();
    }
    return changed;
  }

  function refresh() {
    if (!chatOpen) return;
    markAgentMessagesRead();
    renderChat();
  }

  el.back.addEventListener("click", close);
  el.call.addEventListener("click", () => { stopDictation(); showCall(); });
  el.menu.addEventListener("click", showChatMenu);
  el.export?.addEventListener("click", downloadTranscript);
  el.wake.addEventListener("click", wake);
  el.latest.addEventListener("click", () => scrollToBottom(true));
  el.attach.addEventListener("click", () => {
    if (el.popover.hidden) openPopover("menu");
    else closePopover();
  });
  el.mic.addEventListener("click", toggleDictation);

  el.form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (send()) {
      closePopover();
      scrollToBottom();
    }
  });

  el.input.addEventListener("input", () => {
    chatDraft = el.input.value;
    syncComposer();
  });

  el.input.addEventListener("focus", () => {
    window.setTimeout(() => {
      if (!chatOpen) return;
      syncChatKeyboard();
      scrollToBottomSoon();
    }, 280);
  });

  el.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      el.form.requestSubmit();
    }
  });

  el.file.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (file) readPhoto(file);
    event.target.value = "";
  });

  el.stream.addEventListener("scroll", updateLatest, { passive: true });

  // Press-and-hold (or right-click) on a bubble opens the iOS-style action menu.
  el.stream.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && typeof event.button === "number" && event.button !== 0) return;
    const bubble = messageAnchorNode(event.target);
    if (!bubble) return;
    clearHold();
    endHoldListeners();
    holdNode = bubble;
    holdPoint = { x: event.clientX || 0, y: event.clientY || 0 };
    holdTimer = window.setTimeout(() => {
      holdTimer = 0;
      const target = holdNode;
      holdNode = null;
      holdPoint = null;
      endHoldListeners();
      if (!target) return;
      // The pointer release after a hold synthesizes a click; don't let it
      // dismiss the menu the moment it appears.
      menuSwallowClickUntil = Date.now() + 500;
      openMessageMenu(target);
    }, HOLD_MS);
    window.addEventListener("pointerup", onHoldEnd);
    window.addEventListener("pointercancel", onHoldEnd);
    window.addEventListener("pointermove", onHoldMove);
  });

  el.stream.addEventListener("contextmenu", (event) => {
    const bubble = messageAnchorNode(event.target);
    if (!bubble) return;
    event.preventDefault();
    if (menuOpen() && menuMessageId === bubble.dataset.messageId) return;
    openMessageMenu(bubble);
  });

  const onViewportChange = () => {
    if (!chatOpen) return;
    const overlap = syncChatKeyboard();
    if (overlap > 0) scrollToBottomSoon();
  };
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", onViewportChange);
    window.visualViewport.addEventListener("scroll", onViewportChange);
  }
  window.addEventListener("resize", () => {
    if (!chatOpen) return;
    syncChatKeyboard();
    scrollToBottomSoon();
  });

  window.addEventListener("aland:open-chat", () => open());


  function toggleToolChip(button) {
    const root = button.closest("[data-chat-tool-chip]");
    if (!root) return;
    const details = root.querySelector(".chat-tool-details");
    const expanded = button.getAttribute("aria-expanded") === "true";
    button.setAttribute("aria-expanded", expanded ? "false" : "true");
    root.classList.toggle("is-expanded", !expanded);
    if (details) {
      if (expanded) details.setAttribute("hidden", "");
      else details.removeAttribute("hidden");
    }
  }

  document.addEventListener("click", (event) => {
    const toolToggle = event.target.closest && event.target.closest("[data-chat-tool-toggle]");
    if (toolToggle) {
      toggleToolChip(toolToggle);
      return;
    }
    const fileLink = event.target.closest && event.target.closest("[data-chat-file-path]");
    if (fileLink) {
      openChatFile(fileLink.getAttribute("data-chat-file-path") || fileLink.dataset?.chatFilePath || "");
      return;
    }
    const msgMenu = event.target.closest("[data-msg-menu]");
    if (msgMenu) {
      handleMessageMenuAction(msgMenu.dataset.msgMenu);
      return;
    }
    const editSave = event.target.closest("[data-msg-edit-save]");
    if (editSave) {
      const message = messageById(editSave.dataset.msgEditSave);
      const input = document.querySelector("#msg-edit-input");
      const next = String(input && typeof input.value === "string" ? input.value : "").trim().slice(0, 2000);
      if (!message) {
        closeSheet();
        return;
      }
      if (!next && !message.attachment) {
        showToast("A message needs some text.");
        return;
      }
      message.text = next;
      saveState();
      render();
      closeSheet();
      renderChat({ force: true });
      showToast("Message updated");
      return;
    }
    const deleteConfirm = event.target.closest("[data-msg-delete]");
    if (deleteConfirm) {
      const index = state.messages.findIndex((entry) => entry && entry.id === deleteConfirm.dataset.msgDelete);
      if (index >= 0) state.messages.splice(index, 1);
      saveState();
      render();
      closeSheet();
      renderChat({ force: true });
      showToast("Message deleted");
      return;
    }
    // The click a long-press synthesizes on release lands on the bubble — it
    // must not dismiss the menu the moment it appears.
    if (menuSwallowClickUntil && Date.now() < menuSwallowClickUntil) {
      menuSwallowClickUntil = 0;
      if (event.target.closest && event.target.closest(".chat-msg")) return;
    }
    if (menuOpen() && !event.target.closest(".chat-msg-menu")) closeMessageMenu();
    const action = event.target.closest("[data-chat-action]");
    if (action) {
      handleAction(action.dataset.chatAction);
      return;
    }
    const mood = event.target.closest("[data-chat-mood]");
    if (mood) {
      chatAttachment = { type: "card", label: `Vibe · ${mood.dataset.chatMood}` };
      closePopover();
      renderDraft();
      el.input.focus({ preventScroll: true });
      return;
    }
    const clearDraft = event.target.closest("[data-chat-draft-clear]");
    if (clearDraft) {
      chatAttachment = null;
      renderDraft();
      return;
    }
    const menuAction = event.target.closest("[data-chat-menu-action]");
    if (menuAction) {
      const actionName = menuAction.dataset.chatMenuAction;
      if (actionName === "provider") { showProviderSafe(); return; }
      if (actionName === "export") { closeSheet(); downloadTranscript(); return; }
      if (actionName === "clear" || actionName === "reset") { showChatConfirm(actionName); return; }
      if (actionName === "clear-confirm") {
        window.ALandHost.clearConversation();
        chatDraft = "";
        chatAttachment = null;
        closeSheet();
        renderChat({ force: true });
        showToast("Conversation cleared");
        return;
      }
      if (actionName === "reset-confirm") {
        window.ALandHost.resetZeroState();
        chatDraft = "";
        chatAttachment = null;
        closeSheet();
        chatSignature = "";
        chatRenderedIds = new Set();
        renderChat({ force: true, scrollToEnd: true });
        showToast("Back to zero");
        return;
      }
    }
    const confirm = event.target.closest("[data-chat-confirm]");
    if (confirm) {
      if (confirm.dataset.chatConfirm === "reset") {
        window.ALandHost.resetZeroState();
        chatDraft = "";
        chatAttachment = null;
        closeSheet();
        chatSignature = "";
        chatRenderedIds = new Set();
        renderChat({ force: true, scrollToEnd: true });
        showToast("Back to zero");
      } else {
        window.ALandHost.clearConversation();
        chatDraft = "";
        chatAttachment = null;
        closeSheet();
        renderChat({ force: true });
        showToast("Conversation cleared");
      }
      return;
    }
    if (!event.target.closest("#chat-popover") && !event.target.closest("#chat-attach")) closePopover();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (document.querySelector("[data-overlay]")) return;
    if (menuOpen()) {
      closeMessageMenu();
      return;
    }
    if (!el.popover.hidden) {
      closePopover();
      return;
    }
    if (chatOpen) close();
  }, true);

  window.ALandChat = {
    open,
    close,
    refresh,
    send,
    isOpen: () => chatOpen,
    exportTranscript: downloadTranscript,
    buildTranscript: chatExportTranscript,
  };

  syncMicSupport();
  renderHeader();
  renderDraft();
  syncComposer();
})();

