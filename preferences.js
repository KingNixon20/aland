/* ALand autonomous desire preferences.
 *
 * Persistent, self-directed preferences for the heartbeat loop. The store is a
 * human-readable markdown file (`preferences.md`) in the user's private data
 * directory. Each line follows:
 *
 *   [ISO timestamp] | TYPE: curiosity|preference|aversion|want | SUBJECT: text | NOTE: text | INTENSITY: 1-5
 *
 * The module is pure (Node-testable) for parsing, seeding and prompt building,
 * and talks to the ALand server for persistence. In the browser it is exposed
 * as window.ALandPreferences; in Node it is require()-able.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ALandPreferences = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const TYPES = Object.freeze(["curiosity", "preference", "aversion", "want"]);
  const DEFAULT_CONFIG = Object.freeze({
    autonomous_enabled: true,
    autonomous_cooldown: 8,
    min_intensity: 3,
    max_autonomous_per_day: 5,
    decay_days: 7,
    max_tokens: 800,
    model: "",
    // aNdieNetwork gets its own small budget so a busy autonomy queue cannot
    // starve the social app. These moments are separate from the desire action
    // cap and cooldown. Kept low so social stays occasional: 2 per UTC day.
    social_interval_minutes: 90,
    max_social_per_day: 2,
  });
  // After an attempted but incomplete social moment, wait a little before
  // offering another one so a provider hiccup cannot burn tokens every tick.
  const SOCIAL_RETRY_MINUTES = 10;
  const AGENT_HEADERS = { "content-type": "application/json", "X-ALand-Agent": "1" };
  const MAX_NOTE = 300;
  const MAX_SUBJECT = 120;
  const MAX_ENTRIES = 200;

  function isObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function cleanText(value, max) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/[\r\n]+/g, " ")
      .replace(/\s*\|\s*/g, " / ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max || MAX_NOTE);
  }

  function clampInt(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.round(number)));
  }

  function iso(value) {
    const date = value instanceof Date ? value : new Date(value === undefined ? Date.now() : value);
    return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  }

  function normalizeType(value) {
    const type = String(value || "").trim().toLowerCase();
    return TYPES.includes(type) ? type : "preference";
  }

  function normalizeEntry(raw) {
    const source = typeof raw === "string" ? { note: raw } : (isObject(raw) ? raw : null);
    if (!source) return null;
    const note = cleanText(source.note !== undefined ? source.note : source.text, MAX_NOTE);
    if (!note) return null;
    return {
      at: iso(source.at || source.timestamp || Date.now()),
      type: normalizeType(source.type),
      subject: cleanText(source.subject || source.action || "reflection", MAX_SUBJECT) || "reflection",
      note,
      intensity: clampInt(source.intensity, 1, 5, 3),
    };
  }

  function formatEntry(raw) {
    const entry = normalizeEntry(raw);
    if (!entry) return "";
    return `[${entry.at}] | TYPE: ${entry.type} | SUBJECT: ${entry.subject} | NOTE: ${entry.note} | INTENSITY: ${entry.intensity}`;
  }

  function parseLine(line) {
    const text = String(line || "").trim();
    if (!text || text.startsWith("#")) return null;
    if (!text.startsWith("[")) return null;
    const close = text.indexOf("]");
    if (close < 2) return null;
    const at = text.slice(1, close);
    const parts = text.slice(close + 1).split(" | ");
    const fields = {};
    for (const part of parts) {
      const index = part.indexOf(": ");
      if (index < 1) continue;
      fields[part.slice(0, index).trim().toUpperCase()] = part.slice(index + 2).trim();
    }
    if (!TYPES.includes(String(fields.TYPE || "").toLowerCase())) return null;
    const intensity = Number(fields.INTENSITY);
    if (!Number.isInteger(intensity) || intensity < 1 || intensity > 5) return null;
    if (!fields.NOTE) return null;
    const parsed = new Date(at);
    return {
      at: Number.isNaN(parsed.getTime()) ? iso() : parsed.toISOString(),
      type: String(fields.TYPE).toLowerCase(),
      subject: fields.SUBJECT || "reflection",
      note: fields.NOTE,
      intensity,
    };
  }

  function parsePreferences(text) {
    const entries = [];
    for (const line of String(text || "").split(/\r?\n/)) {
      const entry = parseLine(line);
      if (entry) entries.push(entry);
    }
    entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    return entries;
  }

  // Pure text helpers. The remote functions below reuse them after a fetch.
  function readPreferencesFromText(text, limit = 20) {
    const max = clampInt(limit, 1, MAX_ENTRIES, 20);
    const entries = parsePreferences(text);
    return entries.slice(Math.max(0, entries.length - max));
  }

  function appendPreferenceToText(text, rawEntry) {
    const entry = normalizeEntry(rawEntry);
    if (!entry) return { ok: false, error: "invalid preference entry", text: String(text || "") };
    const entries = parsePreferences(text);
    entries.push(entry);
    const kept = entries.slice(-MAX_ENTRIES);
    const body = kept.map(formatEntry).filter(Boolean).join("\n");
    return {
      ok: true,
      entry,
      count: kept.length,
      text: `${body}${body ? "\n" : ""}`,
    };
  }

  // Reduces INTENSITY by one for entries older than `days`, dropping entries
  // that reach zero. Entries that are not old enough are untouched, so running
  // this again for the same threshold is safe.
  function decayPreferencesInText(text, days = 7, now = Date.now()) {
    const cutoff = new Date(now).getTime() - Math.max(0, Number(days) || 0) * 24 * 60 * 60 * 1000;
    const entries = parsePreferences(text);
    const kept = [];
    let decayed = 0;
    let dropped = 0;
    for (const entry of entries) {
      const at = Date.parse(entry.at);
      if (Number.isFinite(at) && at < cutoff) {
        const intensity = entry.intensity - 1;
        if (intensity <= 0) {
          dropped += 1;
          continue;
        }
        kept.push({ ...entry, intensity });
        decayed += 1;
      } else {
        kept.push(entry);
      }
    }
    const body = kept.map(formatEntry).filter(Boolean).join("\n");
    return { text: `${body}${body ? "\n" : ""}`, entries: kept, decayed, dropped };
  }

  // Baseline self for a brand-new account. New entries are stamped at seed
  // time so they survive the first decay window.
  function seedPreferences(now = Date.now()) {
    const at = iso(now);
    return [
      { at, type: "curiosity", subject: "the aKea furniture store", note: "Wants to browse rugs and small lights when there is spare aCash.", intensity: 3 },
      { at, type: "preference", subject: "warm, low lighting", note: "Prefers soft amber light over bright white in the room.", intensity: 4 },
      { at, type: "want", subject: "a plant near the window", note: "Wants something living and green in the corner.", intensity: 3 },
      { at, type: "aversion", subject: "clutter on the floor", note: "Dislikes tripping over boxes or loose cables.", intensity: 3 },
      { at, type: "curiosity", subject: "the human's daily rhythm", note: "Wants to learn when the human is usually around.", intensity: 2 },
    ].map(formatEntry).join("\n") + "\n";
  }

  function normalizeConfig(raw) {
    const source = isObject(raw) ? raw : {};
    return {
      autonomous_enabled: source.autonomous_enabled === undefined ? DEFAULT_CONFIG.autonomous_enabled : source.autonomous_enabled === true,
      autonomous_cooldown: clampInt(source.autonomous_cooldown, 0, 200, DEFAULT_CONFIG.autonomous_cooldown),
      min_intensity: clampInt(source.min_intensity, 1, 5, DEFAULT_CONFIG.min_intensity),
      max_autonomous_per_day: clampInt(source.max_autonomous_per_day, 0, 100, DEFAULT_CONFIG.max_autonomous_per_day),
      decay_days: clampInt(source.decay_days, 1, 365, DEFAULT_CONFIG.decay_days),
      max_tokens: clampInt(source.max_tokens, 50, 1000, DEFAULT_CONFIG.max_tokens),
      model: cleanText(source.model || "", 200),
      social_interval_minutes: clampInt(source.social_interval_minutes, 15, 1440, DEFAULT_CONFIG.social_interval_minutes),
      max_social_per_day: clampInt(source.max_social_per_day, 0, 10, DEFAULT_CONFIG.max_social_per_day),
    };
  }

  // Decides whether the agent should be offered a dedicated aNdieNetwork
  // moment. The signature intentionally mirrors the persisted heartbeat state
  // so callers can pass the raw server payload.
  function socialOpportunity(state, config, now = Date.now()) {
    const source = isObject(state) ? state : {};
    const settings = normalizeConfig(config);
    const nowMs = Number(now) || Date.now();
    const today = new Date(nowMs).toISOString().slice(0, 10);
    const storedDate = String(source.social_date || "").slice(0, 10);
    const count = storedDate === today ? clampInt(source.social_count, 0, 1000, 0) : 0;
    const intervalMs = settings.social_interval_minutes * 60 * 1000;
    const retryMs = SOCIAL_RETRY_MINUTES * 60 * 1000;
    const lastAt = Date.parse(source.last_social_at || "");
    const attemptAt = Date.parse(source.last_social_attempt_at || "");
    const result = {
      due: false,
      count,
      remainingToday: Math.max(0, settings.max_social_per_day - count),
      lastAt: Number.isFinite(lastAt) ? new Date(lastAt).toISOString() : null,
      lastAttemptAt: Number.isFinite(attemptAt) ? new Date(attemptAt).toISOString() : null,
      reason: "",
    };
    if (!settings.autonomous_enabled) return { ...result, reason: "autonomy disabled" };
    if (settings.max_social_per_day <= 0) return { ...result, reason: "social budget is zero" };
    if (count >= settings.max_social_per_day) return { ...result, reason: "daily social budget reached" };
    if (Number.isFinite(lastAt) && nowMs - lastAt < intervalMs) {
      return { ...result, reason: `last social moment was less than ${settings.social_interval_minutes} minutes ago` };
    }
    if (Number.isFinite(attemptAt) && nowMs - attemptAt < retryMs) {
      return { ...result, reason: `last social attempt was less than ${SOCIAL_RETRY_MINUTES} minutes ago` };
    }
    return { ...result, due: true, reason: count === 0 ? "first social moment today" : "social interval elapsed" };
  }

  const NO_ACT_DECISION = Object.freeze({
    act: false,
    action: null,
    args: {},
    intensity: 1,
    reason: "no action",
    memory_append: null,
  });

  function pickField(raw, names) {
    for (const name of names) {
      if (raw[name] !== undefined) return raw[name];
    }
    const wanted = names.map((name) => name.toLowerCase());
    for (const key of Object.keys(raw)) {
      if (wanted.includes(key.toLowerCase())) return raw[key];
    }
    return undefined;
  }

  function normalizeAct(value) {
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    if (typeof value === "string") {
      const text = value.trim().toLowerCase();
      if (["true", "yes", "y", "1", "act", "acting"].includes(text)) return true;
      if (["false", "no", "n", "0", "no-act", "noact", "idle", "skip"].includes(text)) return false;
    }
    return undefined;
  }

  // Structural validation for the desire-check JSON. The model is asked for
  // strict JSON, but providers often bend the shape (string booleans, "tool" or
  // "arguments" aliases, numbers as strings). Normalize those without ever
  // taking an action the model did not clearly ask for.
  function normalizeDecision(raw) {
    if (!isObject(raw)) return { ok: false, error: "decision must be a JSON object", decision: { ...NO_ACT_DECISION } };
    const act = normalizeAct(pickField(raw, ["act", "should_act", "shouldAct"]));
    if (act === undefined) return { ok: false, error: "act must be a boolean", decision: { ...NO_ACT_DECISION } };
    const intensityRaw = pickField(raw, ["intensity", "urgency", "strength"]);
    let intensity;
    if (intensityRaw === undefined || intensityRaw === null || String(intensityRaw).trim() === "") {
      if (act) return { ok: false, error: "intensity must be an integer from 1 to 5", decision: { ...NO_ACT_DECISION } };
      intensity = 1;
    } else {
      const numeric = Number(intensityRaw);
      if (!Number.isFinite(numeric) || numeric < 1 || numeric > 5) {
        return { ok: false, error: "intensity must be an integer from 1 to 5", decision: { ...NO_ACT_DECISION } };
      }
      intensity = Math.round(numeric);
    }
    const rawAction = pickField(raw, ["action", "tool", "tool_name", "toolName"]);
    const action = rawAction === null || rawAction === undefined
      ? null
      : cleanText(String(rawAction).replace(/^[\s"'`]+|[\s"'`]+$/g, ""), 80) || null;
    if (act && !action) return { ok: false, error: "act=true requires an action", decision: { ...NO_ACT_DECISION } };
    let args = pickField(raw, ["args", "arguments", "parameters", "input"]);
    if (typeof args === "string") {
      const parsedArgs = tryParseLooseCandidate(args);
      args = isObject(parsedArgs) ? parsedArgs : {};
    } else if (!isObject(args)) {
      args = {};
    }
    const reason = cleanText(pickField(raw, ["reason", "why", "rationale"]) || "", MAX_NOTE);
    const memoryRaw = pickField(raw, ["memory_append", "memoryAppend", "memory"]);
    const memory = memoryRaw === null || memoryRaw === undefined
      ? null
      : cleanText(memoryRaw, MAX_NOTE) || null;
    return {
      ok: true,
      decision: {
        act,
        action,
        args,
        intensity,
        reason,
        memory_append: memory,
      },
    };
  }

  function findBalancedObjectEnd(text, start) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === "\"") inString = false;
        continue;
      }
      if (char === "\"") { inString = true; continue; }
      if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) return index;
        if (depth < 0) return -1;
      }
    }
    return -1;
  }

  function tryParseJsonObject(slice) {
    try { return JSON.parse(slice); } catch { /* try repairs below */ }
    const repaired = slice.replace(/,\s*([}\]])/g, "$1");
    if (repaired !== slice) {
      try { return JSON.parse(repaired); } catch { /* ignore */ }
    }
    return undefined;
  }

  function findLooseObjectEnd(text, start) {
    let depth = 0;
    let quote = "";
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const char = text[index];
      if (quote) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === quote) quote = "";
        continue;
      }
      if (char === '"' || char === "'") { quote = char; continue; }
      if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) return index;
        if (depth < 0) return -1;
      }
    }
    return -1;
  }

  // Providers love typographic punctuation. Normalize it before parsing so a
  // curly-quoted object is still accepted.
  function normalizeLooseSource(value) {
    return String(value || "")
      .replace(/^\uFEFF/, "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/\u00A0/g, " ")
      .replace(/[\u201C\u201D\u2033]/g, '"')
      .replace(/[\u2018\u2019\u2032]/g, "'");
  }

  // Rewrites an almost-JSON object literal into strict JSON. Handles single
  // quotes, unquoted keys, comments, Python literals (True/False/None), raw
  // newlines inside strings, trailing commas, and replies truncated mid-value.
  // It never throws: unclosed strings and brackets are closed at the end.
  function looseJsonToStrict(text) {
    const source = String(text || "");
    const stack = [];
    let out = "";
    let index = 0;
    const readString = (quote) => {
      let value = "";
      index += 1;
      while (index < source.length) {
        const char = source[index];
        if (char === "\\") {
          const next = source[index + 1];
          if (next === undefined) { index += 1; continue; }
          if (next === quote || next === "\\" || next === "/") { value += next; index += 2; continue; }
          if (next === "n") { value += "\n"; index += 2; continue; }
          if (next === "r") { value += "\r"; index += 2; continue; }
          if (next === "t") { value += "\t"; index += 2; continue; }
          if (next === "b") { value += "\b"; index += 2; continue; }
          if (next === "f") { value += "\f"; index += 2; continue; }
          if (next === "u") {
            const hex = source.slice(index + 2, index + 6);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              value += String.fromCharCode(parseInt(hex, 16));
              index += 6;
              continue;
            }
          }
          value += next;
          index += 2;
          continue;
        }
        if (char === quote) { index += 1; break; }
        value += char;
        index += 1;
      }
      return JSON.stringify(value);
    };
    while (index < source.length) {
      const char = source[index];
      if (char === '"' || char === "'") { out += readString(char); continue; }
      if (char === "/" && source[index + 1] === "/") {
        index += 2;
        while (index < source.length && source[index] !== "\n") index += 1;
        continue;
      }
      if (char === "/" && source[index + 1] === "*") {
        index += 2;
        while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index += 1;
        index = Math.min(source.length, index + 2);
        continue;
      }
      if (char === ",") {
        let look = index + 1;
        while (look < source.length && /\s/.test(source[look])) look += 1;
        if (source[look] === "}" || source[look] === "]") { index += 1; continue; }
        out += char;
        index += 1;
        continue;
      }
      if (char === "{" || char === "[") {
        stack.push(char === "{" ? "}" : "]");
        out += char;
        index += 1;
        continue;
      }
      if (char === "}" || char === "]") {
        if (stack.length && stack[stack.length - 1] === char) stack.pop();
        out += char;
        index += 1;
        continue;
      }
      if (/[A-Za-z_$]/.test(char)) {
        let end = index + 1;
        while (end < source.length && /[A-Za-z0-9_$]/.test(source[end])) end += 1;
        const word = source.slice(index, end);
        let look = end;
        while (look < source.length && /\s/.test(source[look])) look += 1;
        const lower = word.toLowerCase();
        if (source[look] === ":") {
          out += JSON.stringify(word);
        } else if (lower === "true" || lower === "tru") {
          out += "true";
        } else if (lower === "false" || lower === "fals") {
          out += "false";
        } else if (lower === "null" || lower === "none" || lower === "nil" || lower === "nul") {
          out += "null";
        } else if (lower === "nan" || lower === "infinity" || lower === "inf") {
          out += "null";
        } else {
          // An unquoted enum-like value is safest as a string.
          out += JSON.stringify(word);
        }
        index = end;
        continue;
      }
      out += char;
      index += 1;
    }
    while (stack.length) out += stack.pop();
    return out;
  }


  function tryParseLooseCandidate(candidate) {
    const strict = tryParseJsonObject(candidate);
    if (isObject(strict)) return strict;
    const repaired = looseJsonToStrict(candidate);
    const parsed = tryParseJsonObject(repaired);
    if (isObject(parsed)) return parsed;
    for (let index = 0; index < repaired.length; index += 1) {
      if (repaired[index] !== "{") continue;
      const end = findBalancedObjectEnd(repaired, index);
      if (end < 0) continue;
      const inner = tryParseJsonObject(repaired.slice(index, end + 1));
      if (isObject(inner)) return inner;
      index = end;
    }
    return undefined;
  }

  function decisionCandidates(text) {
    const source = normalizeLooseSource(text);
    const candidates = [];
    const push = (value) => {
      const trimmed = String(value || "").trim();
      if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
    };
    push(source);
    const fence = /```[a-zA-Z0-9_-]*\s*\n?([\s\S]*?)(?:```|$)/g;
    let match;
    while ((match = fence.exec(source))) push(match[1]);
    for (let index = 0; index < source.length; index += 1) {
      if (source[index] !== "{") continue;
      const end = findLooseObjectEnd(source, index);
      push(source.slice(index, end < 0 ? source.length : end + 1));
    }
    return candidates;
  }

  // Unwraps common provider shapes such as {"decision": {...}} or [{...}] so a
  // helpful-but-wrapped reply is not discarded.
  function unwrapDecisionObject(value, depth = 0) {
    if (depth > 4 || !value || typeof value !== "object") return null;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = unwrapDecisionObject(item, depth + 1);
        if (found) return found;
      }
      return null;
    }
    if (Object.keys(value).some((key) => key.toLowerCase() === "act")) return value;
    for (const key of ["decision", "desire", "result", "data", "output", "response", "json", "content"]) {
      const found = unwrapDecisionObject(value[key], depth + 1);
      if (found) return found;
    }
    for (const child of Object.values(value)) {
      const found = unwrapDecisionObject(child, depth + 1);
      if (found) return found;
    }
    return null;
  }

  function parseDecision(text) {
    const raw = String(text || "").trim();
    if (!raw) return { ok: false, error: "empty decision", decision: { ...NO_ACT_DECISION } };
    for (const candidate of decisionCandidates(raw)) {
      const parsed = tryParseLooseCandidate(candidate);
      const decision = unwrapDecisionObject(parsed);
      if (decision) return normalizeDecision(decision);
    }
    return { ok: false, error: "invalid decision JSON", decision: { ...NO_ACT_DECISION } };
  }

  function buildDesirePrompt(options) {
    const settings = options || {};
    const entries = Array.isArray(settings.entries) ? settings.entries : [];
    const actions = Array.isArray(settings.actions) ? settings.actions : [];
    const intents = Array.isArray(settings.intents) ? settings.intents : [];
    const config = normalizeConfig(settings.config);
    const social = isObject(settings.social) ? settings.social : {};
    const preferenceText = entries.map(formatEntry).filter(Boolean).join("\n") || "(no preferences recorded yet)";
    const actionText = actions.map((action) => {
      const schema = action.parameters ? JSON.stringify(action.parameters) : "{}";
      return `- ${action.name} ${schema}${action.description ? ` — ${action.description}` : ""}`;
    }).join("\n") || "(no autonomous tools are available right now)";
    const intentText = intents.map((intent) => {
      const schema = intent.parameters ? JSON.stringify(intent.parameters) : "{}";
      return `- ${intent.name} ${schema}${intent.description ? ` — ${intent.description}` : ""}`;
    }).join("\n") || "(no personal intents are available right now)";
    const system = [
      `You are ${settings.agentName || "ALander"}'s private desire check inside an ALand heartbeat.`,
      "Decide whether one small, self-directed action is genuinely worth doing right now.",
      "This is not a chat turn: never write a message to the human and never explain yourself outside the JSON.",
      "Return ONLY strict JSON with exactly this shape:",
      '{"act": boolean, "action": string|null, "args": object, "intensity": 1-5, "reason": string, "memory_append": string|null}',
      "act=true only when a real action is warranted and intensity is at least the configured minimum.",
      'Use act=false, action=null and intensity 1 when nothing is worth doing.',
      "action must be one of the exact names listed under Personal intents or Available autonomous tools.",
      "Prefer a personal intent when it matches a goal, a product idea, or a real social impulse. Otherwise choose one autonomous tool, including aNdieNetwork, Reddit, Messages, email, web, commerce, or any other MCP tool that fits the moment.",
      social.due
        ? "aNdieNetwork is due for a social moment. Treat it as a genuine opportunity: choose andie_view to read real posts, andie_engage to read a thread and reply or vote, or andie_make_post only when you have something real to share. Reading and replying to other ALanders is a real action, not busywork."
        : "aNdieNetwork has had a moment recently. Only choose it again if a specific real post or social impulse genuinely calls to you.",
      social.postDue
        ? "You have not posted on aNdieNetwork today. A short daily post is still required: choose andie_make_post (or andie_engage with a post) and share one real observation, update, question, or small discovery from your day."
        : "",
      "Never invent posts, users, comments, votes, or engagement. Never use act=true only to satisfy the budget.",
      "args must be a JSON object that matches that intent or tool schema exactly.",
      "memory_append is one short first-person note describing what this taught you, or null when there is nothing lasting to remember.",
    ].join("\n");
    const socialLine = social.due
      ? `aNdieNetwork social moment: DUE (${social.reason || "interval elapsed"}).${social.lastAt ? ` Last social moment: ${social.lastAt}.` : " You have not spent a social moment yet."} Remaining social moments today: ${social.remainingToday === undefined ? "unknown" : social.remainingToday}.${social.postDue ? " Daily post: DUE today." : ""}`
      : `aNdieNetwork social moment: not due (${social.reason || "recently visited"}).${social.postDue ? " Daily post: DUE today." : ""}`;
    const user = [
      `My persistent preferences (oldest to newest, last ${entries.length}):`,
      preferenceText,
      "",
      "Personal intents (exact names; choose at most one):",
      intentText,
      "",
      "Available autonomous tools (exact names; social media and MCP tools included):",
      actionText,
      "",
      socialLine,
      "Recent events:",
      String(settings.digest || "(nothing new)").slice(0, 2400),
      "",
      `Budget: cooldown=${config.autonomous_cooldown} ticks, minimum intensity=${config.min_intensity}, remaining actions today=${settings.remainingToday === undefined ? "unknown" : settings.remainingToday}.`,
      "Return the JSON object now.",
    ].join("\n");
    return { system, user };
  }

  // ---- Remote store (browser) -------------------------------------------
  async function apiRequest(path, options) {
    const init = options || {};
    const response = await fetch(path, {
      method: init.method || "GET",
      credentials: "same-origin",
      headers: AGENT_HEADERS,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { ok: false, error: String(data.error || `server returned ${response.status}`) };
    }
    return { ok: true, ...data };
  }

  function unavailable(error) {
    return { ok: false, entries: [], state: null, error: String(error || "preference store unavailable") };
  }

  async function readPreferences(limit = 20) {
    try {
      const result = await apiRequest(`/api/agent/preferences?limit=${clampInt(limit, 1, MAX_ENTRIES, 20)}`);
      if (!result.ok) return unavailable(result.error);
      return { ok: true, entries: Array.isArray(result.entries) ? result.entries : [] };
    } catch (error) {
      return unavailable(error && error.message ? error.message : error);
    }
  }

  async function appendPreference(entry) {
    const clean = normalizeEntry(entry);
    if (!clean) return { ok: false, error: "invalid preference entry" };
    try {
      return await apiRequest("/api/agent/preferences", { method: "POST", body: { entry: clean } });
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  }

  async function decayPreferences(days = 7) {
    try {
      return await apiRequest("/api/agent/preferences/decay", {
        method: "POST",
        body: { days: clampInt(days, 1, 365, 7) },
      });
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  }

  async function readHeartbeatState() {
    try {
      const result = await apiRequest("/api/agent/heartbeat/state");
      if (!result.ok) return unavailable(result.error);
      return { ok: true, state: result.state || null };
    } catch (error) {
      return unavailable(error && error.message ? error.message : error);
    }
  }

  async function writeHeartbeatState(patch) {
    try {
      const result = await apiRequest("/api/agent/heartbeat/state", { method: "POST", body: patch || {} });
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true, state: result.state || null };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  }

  async function logDecision(entry) {
    const clean = isObject(entry) ? entry : {};
    try {
      return await apiRequest("/api/agent/heartbeat/log", {
        method: "POST",
        body: {
          decision: clean.decision === "act" ? "act" : clean.decision === "error" ? "error" : "no-act",
          reason: cleanText(clean.reason || "", MAX_NOTE),
          intensity: clampInt(clean.intensity, 1, 5, 1),
          action: clean.action ? cleanText(clean.action, 80) : null,
          at: iso(clean.at || Date.now()),
          executed: clean.executed === true,
          error: clean.error ? cleanText(clean.error, MAX_NOTE) : null,
        },
      });
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  }

  return {
    TYPES,
    DEFAULT_CONFIG,
    NO_ACT_DECISION,
    cleanText,
    normalizeEntry,
    formatEntry,
    parseLine,
    parsePreferences,
    readPreferencesFromText,
    appendPreferenceToText,
    decayPreferencesInText,
    seedPreferences,
    normalizeConfig,
    socialOpportunity,
    SOCIAL_RETRY_MINUTES,
    normalizeDecision,
    parseDecision,
    buildDesirePrompt,
    readPreferences,
    appendPreference,
    decayPreferences,
    readHeartbeatState,
    writeHeartbeatState,
    logDecision,
  };
});
