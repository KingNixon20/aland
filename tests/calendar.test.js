const test = require("node:test");
const assert = require("node:assert/strict");
const calendar = require("../calendar-schema.js");

test("calendar events normalize, validate dates, and sort", () => {
  const events = calendar.normalizeEvents([
    { id: "b", title: "Dinner", date: "2026-11-27", startTime: "19:00", endTime: "18:00", notes: "Bring tea" },
    { id: "a", title: "Morning walk", date: "2026-11-27", startTime: "08:00" },
    { id: "c", title: "All day", date: "2026-11-26" },
    { id: "bad", title: "Bad date", date: "2026-02-31" },
    { id: "bad2", title: "", date: "2026-11-27" },
  ]);
  assert.deepEqual(events.map((event) => event.id), ["c", "a", "b"]);
  assert.equal(events[0].allDay, true);
  assert.equal(events[2].endTime, undefined);
  assert.equal(events[2].notes, "Bring tea");
  assert.equal(events[1].createdBy, "AGENT");
});

test("calendar add and remove keep the event list valid", () => {
  const added = calendar.addEvent([], {
    title: "Design review",
    date: "2026-11-27",
    startTime: "10:00",
    endTime: "11:00",
    notes: "Bring the mock-up",
  }, { id: "cal-1", now: "2026-11-26T12:00:00Z" });
  assert.equal(added.ok, true);
  assert.equal(added.event.id, "cal-1");
  assert.equal(added.events.length, 1);
  assert.equal(added.event.title, "Design review");

  const invalid = calendar.addEvent([], { title: "No date" }, { id: "cal-2" });
  assert.equal(invalid.ok, false);
  const invalidTime = calendar.addEvent([], { title: "Bad time", date: "2026-11-27", startTime: "25:90" }, { id: "cal-3" });
  assert.equal(invalidTime.ok, false);
  assert.match(invalidTime.error, /startTime/);

  const removed = calendar.removeEvent(added.events, "cal-1");
  assert.equal(removed.ok, true);
  assert.equal(removed.events.length, 0);
  assert.equal(calendar.removeEvent([], "missing").ok, false);
});

test("calendar listing filters by range and query", () => {
  const events = calendar.normalizeEvents([
    { id: "1", title: "Tea with Maya", date: "2026-11-27", notes: "Afternoon" },
    { id: "2", title: "Client review", date: "2026-11-28" },
    { id: "3", title: "Quiet day", date: "2026-12-01" },
  ]);
  assert.deepEqual(calendar.listEvents(events, { from: "2026-11-27", to: "2026-11-30" }).map((event) => event.id), ["1", "2"]);
  assert.deepEqual(calendar.listEvents(events, { query: "maya" }).map((event) => event.id), ["1"]);
  assert.deepEqual(calendar.listEvents(events, { limit: 1 }).map((event) => event.id), ["1"]);
  assert.deepEqual(calendar.eventsForDate(events, "2026-11-28").map((event) => event.id), ["2"]);
  assert.deepEqual(calendar.eventsForMonth(events, 2026, 10).map((event) => event.id), ["1", "2"]);
});

test("calendar month grid is six Sunday-first weeks", () => {
  const cells = calendar.monthGrid(2026, 10);
  assert.equal(cells.length, 42);
  assert.equal(cells[0].date, "2026-11-01");
  assert.equal(cells.filter((cell) => cell.inMonth).length, 30);
  assert.equal(calendar.dateKey(new Date(2026, 10, 27)), "2026-11-27");
});
