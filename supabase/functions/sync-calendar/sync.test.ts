import assert from "node:assert/strict";
import { test } from "node:test";
import type { GoogleEvent, Row } from "./events.ts";
import { syncCalendar, type Google } from "./sync.ts";

const row: Row = {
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
const second: Row = { ...row, id: "1a1a1a1a-1111-4222-8333-944455556666", title: "Bad" };

type Stored = Partial<GoogleEvent> & { id: string };

/** A stand-in for Google's calendar: it holds events, remembers removed IDs, and records every request. */
function fakeGoogle(seed: Stored[] = []) {
  const events = new Map(seed.map((event) => [event.id, event]));
  const removed = new Set<string>();
  const calls: { method: string; path: string }[] = [];
  const fail: { list?: number; title?: string } = {};
  const google: Google = async (method, path, body) => {
    calls.push({ method, path });
    const id = path.split("?")[0].split("/")[4];
    const event = body as GoogleEvent | undefined;
    if (method === "GET") {
      if (fail.list) return { status: fail.list, data: {} };
      const items = [...events.values()]
        .filter((item) => item.extendedProperties?.private.jsaSync === "1")
        // Google answers with the offset on the end of each time.
        .map((item) => ({
          ...item,
          start: item.start?.dateTime ? { dateTime: `${item.start.dateTime}-08:00` } : item.start,
          end: item.end?.dateTime ? { dateTime: `${item.end.dateTime}-08:00` } : item.end,
        }));
      return { status: 200, data: { items } };
    }
    if (event && event.summary === fail.title) return { status: 400, data: {} };
    if (method === "POST") {
      if (removed.has(event!.id) || events.has(event!.id)) return { status: 409, data: {} };
      events.set(event!.id, event!);
    }
    if (method === "PUT") {
      removed.delete(id);
      events.set(id, event!);
    }
    if (method === "DELETE") {
      events.delete(id);
      removed.add(id);
      return { status: 204, data: {} };
    }
    return { status: 200, data: {} };
  };
  return { google, events, calls, fail };
}

const nothing = { added: 0, updated: 0, removed: 0, failed: [] };
const methods = (fake: ReturnType<typeof fakeGoogle>) => fake.calls.map((call) => call.method);

test("adds new events, then does nothing the second time", async () => {
  const fake = fakeGoogle();
  assert.equal((await syncCalendar([row], "cal", fake.google)).added, 1);
  fake.calls.length = 0;
  assert.deepEqual(await syncCalendar([row], "cal", fake.google), nothing);
  assert.deepEqual(methods(fake), ["GET"]);
});

test("updates a changed event", async () => {
  const fake = fakeGoogle();
  await syncCalendar([row], "cal", fake.google);
  fake.calls.length = 0;
  const result = await syncCalendar([{ ...row, place: "Library" }], "cal", fake.google);
  assert.equal(result.updated, 1);
  assert.deepEqual(methods(fake), ["GET", "PUT"]);
  assert.equal([...fake.events.values()][0].location, "Library");
});

test("removes hidden and deleted events", async () => {
  const fake = fakeGoogle();
  await syncCalendar([row, second], "cal", fake.google);
  const result = await syncCalendar([{ ...row, hidden: true }], "cal", fake.google);
  assert.equal(result.removed, 2);
  assert.equal(fake.events.size, 0);
});

test("restores an event that was removed before", async () => {
  const fake = fakeGoogle();
  await syncCalendar([row], "cal", fake.google);
  await syncCalendar([{ ...row, hidden: true }], "cal", fake.google);
  fake.calls.length = 0;
  assert.equal((await syncCalendar([row], "cal", fake.google)).added, 1);
  assert.deepEqual(methods(fake), ["GET", "POST", "PUT"]);
  assert.equal(fake.events.size, 1);
});

test("leaves hand-made events alone", async () => {
  const fake = fakeGoogle([{ id: "handmade", summary: "Officer lunch" }]);
  assert.deepEqual(await syncCalendar([], "cal", fake.google), nothing);
  assert.ok(fake.events.has("handmade"));
});

test("a failed list writes nothing", async () => {
  const fake = fakeGoogle();
  fake.fail.list = 500;
  await assert.rejects(syncCalendar([row], "cal", fake.google), /500/);
  assert.deepEqual(methods(fake), ["GET"]);
});

test("one rejected event does not stop the rest", async () => {
  const fake = fakeGoogle();
  fake.fail.title = "Bad";
  const result = await syncCalendar([second, row], "cal", fake.google);
  assert.equal(result.added, 1);
  assert.deepEqual(result.failed, ["Bad"]);
});
