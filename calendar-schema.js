/* ALand calendar schema.
 *
 * Pure, dependency-free event storage/validation for the agent's aDate app.
 * Only the agent's MCP tools write events; the phone UI is read-only.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ALandCalendar = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const MAX_EVENTS = 500;

  function cleanText(value, max) {
    const text = String(value === undefined || value === null ? "" : value).replace(/\s+/g, " ").trim();
    return max ? text.slice(0, max) : text;
  }

  function iso(value) {
    const date = value instanceof Date ? value : new Date(value === undefined ? Date.now() : value);
    return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  }

  function normalizeDate(value) {
    const text = String(value || "").trim();
    if (!DATE_RE.test(text)) return "";
    const date = new Date(`${text}T00:00:00`);
    if (Number.isNaN(date.getTime())) return "";
    const [year, month, day] = text.split("-").map(Number);
    if (date.getFullYear() !== year || date.getMonth() + 1 !== month || date.getDate() !== day) return "";
    return text;
  }

  function normalizeTime(value) {
    const text = String(value || "").trim();
    return TIME_RE.test(text) ? text : "";
  }

  function eventId(at, index) {
    return `calendar-${at}-${index || 0}`;
  }

  function normalizeEvent(raw, index) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const title = cleanText(raw.title, 120);
    const date = normalizeDate(raw.date);
    if (!title || !date) return null;
    const startTime = normalizeTime(raw.startTime);
    let endTime = normalizeTime(raw.endTime);
    if (!startTime) endTime = "";
    if (startTime && endTime && endTime <= startTime) endTime = "";
    const createdAt = iso(raw.createdAt || raw.updatedAt || Date.now());
    const updatedAt = iso(raw.updatedAt || createdAt);
    const normalized = {
      id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 90) : eventId(createdAt, index),
      title,
      date,
      allDay: !startTime,
      createdAt,
      updatedAt,
      createdBy: "AGENT",
    };
    if (startTime) normalized.startTime = startTime;
    if (endTime) normalized.endTime = endTime;
    const notes = cleanText(raw.notes, 500);
    if (notes) normalized.notes = notes;
    return normalized;
  }

  function compare(a, b) {
    return String(a.date).localeCompare(String(b.date))
      || String(a.startTime || "").localeCompare(String(b.startTime || ""))
      || String(a.title).localeCompare(String(b.title));
  }

  function normalizeEvents(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    return raw
      .map(normalizeEvent)
      .filter((event) => {
        if (!event) return false;
        if (seen.has(event.id)) return false;
        seen.add(event.id);
        return true;
      })
      .sort(compare)
      .slice(0, MAX_EVENTS);
  }

  function addEvent(events, input, options) {
    const settings = options || {};
    const list = Array.isArray(events) ? events.slice() : [];
    if (list.length >= MAX_EVENTS) return { ok: false, error: "calendar is full" };
    if (input?.startTime && !normalizeTime(input.startTime)) return { ok: false, error: "startTime must be HH:MM" };
    if (input?.endTime && !normalizeTime(input.endTime)) return { ok: false, error: "endTime must be HH:MM" };
    const normalized = normalizeEvent({
      ...input,
      id: settings.id || eventId(settings.now || Date.now(), list.length),
      createdAt: settings.now || Date.now(),
      updatedAt: settings.now || Date.now(),
      createdBy: "AGENT",
    }, list.length);
    if (!normalized) return { ok: false, error: "title and a valid date (YYYY-MM-DD) are required" };
    list.push(normalized);
    return { ok: true, event: normalized, events: normalizeEvents(list) };
  }

  function removeEvent(events, id) {
    const list = Array.isArray(events) ? events.slice() : [];
    const target = String(id || "");
    const index = list.findIndex((event) => event && event.id === target);
    if (index < 0) return { ok: false, error: `no event with id ${target}` };
    const [removed] = list.splice(index, 1);
    return { ok: true, removed, events: normalizeEvents(list) };
  }

  function listEvents(events, filters) {
    const options = filters || {};
    const from = normalizeDate(options.from);
    const to = normalizeDate(options.to);
    const query = cleanText(options.query, 80).toLowerCase();
    const limit = Math.min(200, Math.max(1, Math.round(Number(options.limit) || 50)));
    return normalizeEvents(events)
      .filter((event) => {
        if (from && event.date < from) return false;
        if (to && event.date > to) return false;
        if (!query) return true;
        return `${event.title} ${event.notes || ""}`.toLowerCase().includes(query);
      })
      .slice(0, limit);
  }

  function eventsForDate(events, date) {
    const key = normalizeDate(date);
    if (!key) return [];
    return normalizeEvents(events).filter((event) => event.date === key);
  }

  function eventsForMonth(events, year, monthIndex) {
    const prefix = `${year}-${String(monthIndex + 1).padStart(2, "0")}-`;
    return normalizeEvents(events).filter((event) => event.date.startsWith(prefix));
  }

  function dateKey(date) {
    const value = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(value.getTime())) return "";
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  }

  function monthGrid(year, monthIndex) {
    const first = new Date(year, monthIndex, 1);
    const start = new Date(year, monthIndex, 1 - first.getDay());
    const cells = [];
    for (let index = 0; index < 42; index += 1) {
      const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
      cells.push({
        date: dateKey(day),
        day: day.getDate(),
        inMonth: day.getMonth() === monthIndex,
      });
    }
    return cells;
  }

  return {
    DATE_RE,
    TIME_RE,
    MAX_EVENTS,
    normalizeEvent,
    normalizeEvents,
    addEvent,
    removeEvent,
    listEvents,
    eventsForDate,
    eventsForMonth,
    dateKey,
    monthGrid,
  };
});

