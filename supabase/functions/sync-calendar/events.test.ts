import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTimeText } from "../../../src/utils/calendar.ts";
import { toGoogleEvent, type Row } from "./events.ts";

const base: Row = {
  id: "0f8b2c1e-1111-4222-8333-944455556666",
  title: "Gen Meeting",
  preset: "gen-meeting",
  date: "2026-11-11",
  end_date: null,
  time: null,
  start_time: "19:00:00",
  end_time: "20:00:00",
  place: "Baker 107",
  repeat_weekly: false,
  featured: false,
  hidden: false,
};
const at = (over: Partial<Row>) => toGoogleEvent({ ...base, ...over });
const untimed = { start_time: null, end_time: null };

test("timed event", () => {
  const e = at({})!;
  assert.equal(e.id, "0f8b2c1e111142228333944455556666");
  assert.equal(e.summary, "Gen Meeting");
  assert.equal(e.location, "Baker 107");
  assert.deepEqual(e.start, { dateTime: "2026-11-11T19:00:00", timeZone: "America/Los_Angeles" });
  assert.equal(e.end.dateTime, "2026-11-11T20:00:00");
});

test("start only lasts one hour, across midnight too", () => {
  assert.equal(at({ end_time: null })!.end.dateTime, "2026-11-11T20:00:00");
  assert.equal(at({ start_time: "23:30", end_time: null })!.end.dateTime, "2026-11-12T00:30:00");
});

test("old text time is read, otherwise all day", () => {
  assert.equal(at({ ...untimed, time: "6:30 – 8 PM" })!.start.dateTime, "2026-11-11T18:30:00");
  const all = at({ ...untimed, time: "5:30 & 6:30 PM" })!;
  assert.deepEqual([all.start, all.end], [{ date: "2026-11-11" }, { date: "2026-11-12" }]);
});

test("weekly repeat", () => {
  assert.deepEqual(at({ repeat_weekly: true })!.recurrence, ["RRULE:FREQ=WEEKLY"]);
  assert.deepEqual(at({ repeat_weekly: true, end_date: "2026-12-02" })!.recurrence, [
    "RRULE:FREQ=WEEKLY;UNTIL=20261203T075959Z",
  ]);
  assert.deepEqual(at({ ...untimed, repeat_weekly: true, end_date: "2026-12-02" })!.recurrence, [
    "RRULE:FREQ=WEEKLY;UNTIL=20261202",
  ]);
});

test("break is all day across its dates", () => {
  const e = at({ ...untimed, preset: "break", date: "2026-11-25", end_date: "2026-11-29", time: "NO EVENTS" })!;
  assert.deepEqual([e.start, e.end], [{ date: "2026-11-25" }, { date: "2026-11-30" }]);
});

test("a stray end date does not spread an event", () => {
  assert.equal(at({ end_date: "2026-11-20" })!.end.dateTime, "2026-11-11T20:00:00");
});

test("hidden and undated events are left out", () => {
  assert.equal(at({ hidden: true }), null);
  assert.equal(at({ date: null, featured: true }), null);
});

test("old text times match the website's reading", () => {
  for (const time of ["7:00 PM", "12 – 3 PM", "11 AM – 1 PM"]) {
    const site = parseTimeText(time)!;
    assert.equal(at({ ...untimed, time })!.start.dateTime, `2026-11-11T${site.start}:00`);
  }
});

test("an old text time ending at or after midnight ends the next day", () => {
  assert.equal(at({ ...untimed, time: "9 PM – 12 AM" })!.end.dateTime, "2026-11-12T00:00:00");
});
