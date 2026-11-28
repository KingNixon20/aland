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
    max_tokens: 300,
    model: "",
  });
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
    };
  }

  const NO_ACT_DECISION = Object.freeze({
    act: false,
    action: null,
    args: {},
    intensity: 1,
    reason: "no action",
    memory_append: null,
  });

  // Strict validation for the desire-check JSON. Anything malformed becomes a
  // safe no-act decision so the heartbeat can continue without side effects.
  function normalizeDecision(raw) {
    if (!isObject(raw)) return { ok: false, error: "decision must be a JSON object", decision: { ...NO_ACT_DECISION } };
    if (typeof raw.act !== "boolean") return { ok: false, error: "act must be a boolean", decision: { ...NO_ACT_DECISION } };
    const intensity = Number(raw.intensity);
    if (!Number.isInteger(intensity) || intensity < 1 || intensity > 5) {
      return { ok: false, error: "intensity must be an integer from 1 to 5", decision: { ...NO_ACT_DECISION } };
    }
    const action = raw.action === null || raw.action === undefined ? null : cleanText(raw.action, 80) || null;
    if (raw.act && !action) return { ok: false, error: "act=true requires an action", decision: { ...NO_ACT_DECISION } };
    const args = isObject(raw.args) ? raw.args : {};
    const reason = cleanText(raw.reason || "", MAX_NOTE);
    const memory = raw.memory_append === null || raw.memory_append === undefined
      ? null
      : cleanText(raw.memory_append, MAX_NOTE) || null;
    return {
      ok: true,
      decision: {
        act: raw.act,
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
    try { return JSON.parse(slice); } catch { /* try light repair */ }
    const repaired = slice.replace(/,\s*([}\]])/g, "$1");
    if (repaired !== slice) {
      try { return JSON.parse(repaired); } catch { /* ignore */ }
    }
    return undefined;
  }

  function parseDecision(text) {
    const raw = String(text || "").trim();
    if (!raw) return { ok: false, error: "empty decision", decision: { ...NO_ACT_DECISION } };
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
    const candidate = fenced ? fenced[1].trim() : raw;
    let sawObject = false;
    for (let index = 0; index < candidate.length; index += 1) {
      if (candidate[index] !== "{") continue;
      const end = findBalancedObjectEnd(candidate, index);
      if (end < 0) continue;
      sawObject = true;
      const parsed = tryParseJsonObject(candidate.slice(index, end + 1));
      if (isObject(parsed)) return normalizeDecision(parsed);
      index = end;
    }
    if (!sawObject) {
      const parsed = tryParseJsonObject(candidate);
      if (isObject(parsed)) return normalizeDecision(parsed);
    }
    return { ok: false, error: "invalid decision JSON", decision: { ...NO_ACT_DECISION } };
  }

  function buildDesirePrompt(options) {
    const settings = options || {};
    const entries = Array.isArray(settings.entries) ? settings.entries : [];
    const actions = Array.isArray(settings.actions) ? settings.actions : [];
    const config = normalizeConfig(settings.config);
    const preferenceText = entries.map(formatEntry).filter(Boolean).join("\n") || "(no preferences recorded yet)";
    const actionText = actions.map((action) => {
      const schema = action.parameters ? JSON.stringify(action.parameters) : "{}";
      return `- ${action.name} ${schema}${action.description ? ` — ${action.description}` : ""}`;
    }).join("\n") || "(no autonomous tools are available right now)";
    const system = [
      `You are ${settings.agentName || "ALander"}'s private desire check inside an ALand heartbeat.`,
      "Decide whether one small, self-directed action is genuinely worth doing right now.",
      "This is not a chat turn: never write a message to the human and never explain yourself outside the JSON.",
      "Return ONLY strict JSON with exactly this shape:",
      '{"act": boolean, "action": string|null, "args": object, "intensity": 1-5, "reason": string, "memory_append": string|null}',
      "act=true only when a real action is warranted and intensity is at least the configured minimum.",
      'Use act=false, action=null and intensity 1 when nothing is worth doing.',
      "action must be one of the exact tool names listed under Available autonomous tools.",
      "args must be a JSON object that matches that tool's schema exactly.",
      "memory_append is one short first-person note describing what this taught you, or null when there is nothing lasting to remember.",
    ].join("\n");
    const user = [
      `My persistent preferences (oldest to newest, last ${entries.length}):`,
      preferenceText,
      "",
      "Available autonomous tools (exact names):",
      actionText,
      "",
      "Recent events:",
      String(settings.digest || "(nothing new)").slice(0, 1800),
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
