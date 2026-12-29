# JSA Google Calendar Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Members add a JSA Google Calendar from the Calendar page, and `/admin` edits appear in it automatically.

**Architecture:** A Supabase Edge Function, `sync-calendar`, makes a public Google calendar match the `calendar_events` table, using a Google service account. `/admin` calls it after every calendar change. The Calendar page only links to the calendar.

**Tech Stack:** Astro, Supabase Edge Functions (Deno), Google Calendar API v3 over `fetch`, `node --test` (Node 24). No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-27-google-calendar-sync-design.md`

## Global Constraints

- One way only: website to Google. `/admin` is the only place to edit events.
- The site never asks members for access to their calendar.
- Only events the sync created are changed or removed (private extended property `jsaSync=1`).
- Time zone: `America/Los_Angeles`.
- The service account key lives only in Supabase secrets, never in the repo.
- The files in `supabase/functions/sync-calendar/` are pasted into Supabase's editor, so they import nothing from `src/` (tests may).
- Button label: `+  Add the JSA calendar`. Link label: `Apple or other calendar`.
- Commits are small and have no co-author trailer.

## Review Focus

- The events can't be read from Supabase: the sync writes nothing (an empty result must not be confused with a failed one).
- An officer's hand-made Google event: left untouched.
- One event Google rejects: the others still sync, and `/admin` reports the failure.
- Missing or malformed secrets: a clear error, not a silent success.
- The add link on iPhone and Android: may not open the add screen; checked by hand in Task 6.

---

### Task 1: Turn website rows into Google events

**Files:**

- Create: `supabase/functions/sync-calendar/events.ts`
- Test: `supabase/functions/sync-calendar/events.test.ts`
- Modify: `package.json` (add `"test": "node --test \"supabase/**/*.test.ts\""`), `.github/workflows/ci.yml` (run `npm test` after lint)

**Interfaces:**

- Produces: `type Row` (the `calendar_events` columns, as `CalendarRow` in `src/utils/calendar.ts`); `type GoogleEvent = { id: string; summary: string; location?: string; start: When; end: When; recurrence?: string[]; status: "confirmed"; extendedProperties: { private: { jsaSync: "1" } } }` with `type When = { date?: string; dateTime?: string; timeZone?: string }`; `toGoogleEvent(row: Row): GoogleEvent | null`.

- [ ] **Step 1: Write the failing tests**

```ts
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
  assert.equal(at({ start_time: null, end_time: null, time: "6:30 – 8 PM" })!.start.dateTime, "2026-11-11T18:30:00");
  const all = at({ start_time: null, end_time: null, time: "5:30 & 6:30 PM" })!;
  assert.deepEqual([all.start, all.end], [{ date: "2026-11-11" }, { date: "2026-11-12" }]);
});
test("weekly repeat", () => {
  assert.deepEqual(at({ repeat_weekly: true })!.recurrence, ["RRULE:FREQ=WEEKLY"]);
  assert.deepEqual(at({ repeat_weekly: true, end_date: "2026-12-02" })!.recurrence, [
    "RRULE:FREQ=WEEKLY;UNTIL=20261203T075959Z",
  ]);
  assert.deepEqual(at({ repeat_weekly: true, end_date: "2026-12-02", start_time: null, end_time: null })!.recurrence, [
    "RRULE:FREQ=WEEKLY;UNTIL=20261202",
  ]);
});
test("break is all day across its dates", () => {
  const e = at({
    preset: "break",
    date: "2026-11-25",
    end_date: "2026-11-29",
    start_time: null,
    end_time: null,
    time: "NO EVENTS",
  })!;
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
    const site = parseTimeText(time)!; // from ../../../src/utils/calendar.ts
    assert.equal(at({ start_time: null, end_time: null, time })!.start.dateTime, `2026-11-11T${site.start}:00`);
  }
});
```

- [ ] **Step 2:** Run `npm test`. Expected: FAIL, `events.ts` not found.
- [ ] **Step 3:** Implement `events.ts`. Copy `parseTimeText` from `src/utils/calendar.ts` (with a comment saying the two must match). Do date arithmetic in UTC so the machine's time zone never matters. `dateTime` has no offset; `timeZone` supplies it.
- [ ] **Step 4:** Run `npm test && npm run lint && npm run format:check`. Expected: all pass.
- [ ] **Step 5:** Commit `feat: map calendar rows to Google events`.

### Task 2: Make the Google calendar match

**Files:**

- Create: `supabase/functions/sync-calendar/sync.ts`
- Test: `supabase/functions/sync-calendar/sync.test.ts`

**Interfaces:**

- Consumes: `Row`, `GoogleEvent`, `toGoogleEvent` from `./events.ts`.
- Produces: `syncCalendar(rows: Row[], calendarId: string, google: Google): Promise<Result>` where `type Google = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) => Promise<{ status: number; data: any }>` (`path` starts at `/calendars/…`) and `type Result = { added: number; updated: number; removed: number; failed: string[] }` (`failed` holds event titles).

Rules:

- List with `GET /calendars/{id}/events?privateExtendedProperty=jsaSync%3D1&maxResults=2500&timeZone=America/Los_Angeles`, following `nextPageToken`. Ignore items with a `recurringEventId`. A non-200 list throws before any write.
- Missing: `POST`. A `409` means the ID was used and removed before, so `PUT` to the same ID (counts as added).
- Present and different in `summary`, `location`, start, end (compare `date`, or the first 19 characters of `dateTime`) or `recurrence`: `PUT`. Same: nothing.
- Listed but not wanted: `DELETE`; `404` and `410` count as done.
- Any other error status records the title in `failed` and carries on. Requests run one at a time.

- [ ] **Step 1: Write the failing tests** with a fake `google` that records calls and holds a map of events, filtering the list by the `jsaSync` property.

```ts
test("adds new events, then does nothing the second time", async () => {
  assert.equal((await syncCalendar([row], "cal", fake.google)).added, 1);
  fake.calls.length = 0;
  assert.deepEqual(await syncCalendar([row], "cal", fake.google), { added: 0, updated: 0, removed: 0, failed: [] });
  assert.deepEqual(fake.calls.map((c) => c.method), ["GET"]);
});
test("updates a changed event", ...);            // change place; updated === 1, method PUT
test("removes hidden and deleted events", ...);  // one hidden row, one row gone; removed === 2
test("restores an event that was removed before", ...); // POST answers 409, then PUT; added === 1
test("leaves hand-made events alone", ...);      // event without jsaSync survives syncCalendar([], ...)
test("a failed list writes nothing", ...);       // GET answers 500; rejects; only the GET recorded
test("one rejected event does not stop the rest", ...); // POST answers 400 for one title; added === 1, failed === ["Bad"]
```

Write each `...` out in full with the assertions in its comment.

- [ ] **Step 2:** Run `npm test`. Expected: the new tests FAIL, `sync.ts` not found.
- [ ] **Step 3:** Implement `syncCalendar` by the rules above. Offsets in listed times are ignored by the 19-character compare.
- [ ] **Step 4:** Run `npm test && npm run lint`. Expected: pass.
- [ ] **Step 5:** Commit `feat: sync events into a Google calendar`.

### Task 3: The Edge Function and its setup steps

**Files:**

- Create: `supabase/functions/sync-calendar/index.ts`
- Modify: `docs/updating-content.md` (new section after "Publishing album edits")

**Interfaces:**

- Consumes: `syncCalendar`, `Google`.
- Produces: `POST` returns `200 Result`; `403` for non-admins; `500 {error}` for missing or bad settings; `502 {error}` when Supabase or Google can't be reached. Secrets: `GOOGLE_SERVICE_ACCOUNT` (the whole key file as JSON), `GOOGLE_CALENDAR_ID`.

- [ ] **Step 1:** Write `index.ts`, copying the CORS, `reply` and `is_admin` check from `publish-site/index.ts`. Read rows with `client.from("calendar_events").select("*")`; return `502` on a query error, before touching Google. Get a token with an RS256 JWT signed by WebCrypto (`iss` = `client_email`, `scope` = `https://www.googleapis.com/auth/calendar.events`, `aud` = `https://oauth2.googleapis.com/token`, one hour), exchanged with grant type `urn:ietf:params:oauth:grant-type:jwt-bearer`. The `Google` adapter prefixes `https://www.googleapis.com/calendar/v3`.
- [ ] **Step 2:** Add the doc section "Google Calendar sync (one-time setup)": create the calendar under the club account and make it public (see all event details); create a Google Cloud project, enable the Calendar API, create a service account and a JSON key; share the calendar with its email, "Make changes to events"; in Supabase deploy the function from the editor with all three files (`index.ts`, `sync.ts`, `events.ts`) and add the two secrets; put the function's URL ending in `src/scripts/admin-calendar.ts` and the calendar ID in `src/data/googleCalendar.ts`; delete the downloaded key file.
- [ ] **Step 3:** Run `npm run lint && npm run format:check`. Expected: pass. (The function is exercised live in Task 6.)
- [ ] **Step 4:** Commit `feat: add the sync-calendar function and its setup steps`.

### Task 4: Sync after every admin change

**Files:**

- Modify: `src/scripts/admin-calendar.ts`, `src/scripts/admin-shared.ts`, `src/pages/admin.astro`

**Interfaces:**

- Consumes: the function's responses from Task 3.
- Produces: `createCalendarSync(client: SupabaseClient, toast: HTMLElement): () => void` in `admin-shared.ts`.

- [ ] **Step 1:** Implement `createCalendarSync`. It invokes `SYNC_FUNCTION` (`"sync-calendar"` until Task 6 gives the real address) at once; a call made while one is running queues exactly one more run, so the last change always wins. Toast copy: `Saved. Updating Google Calendar…`, `Google Calendar updated.`, and on an error or a non-empty `failed`: `Saved, but Google Calendar couldn’t be updated. It will catch up after the next save.`
- [ ] **Step 2:** Add a `data-cal-sync` toast to the calendar panel in `admin.astro`, with the same markup and classes as the `data-publish-status` one.
- [ ] **Step 3:** Call it after each successful write in `admin-calendar.ts`: save, hide or show, delete one, delete selected.
- [ ] **Step 4:** Run `npm run lint && npm run build`. Expected: pass. With `npm run dev`, save an event on `/admin`: it saves and the failure message shows (the function isn't deployed yet).
- [ ] **Step 5:** Commit `feat: update Google Calendar after admin changes`.

### Task 5: The button on the Calendar page

**Files:**

- Create: `src/data/googleCalendar.ts`, `src/components/SubscribeCalendar.astro`
- Modify: `src/pages/calendar.astro`

**Interfaces:**

- Produces: `export const GOOGLE_CALENDAR_ID = "";` and `<SubscribeCalendar class="…" />`, which renders nothing while the ID is empty.

Links: button `https://calendar.google.com/calendar/r?cid=<encoded id>`; second link `webcal://calendar.google.com/calendar/ical/<encoded id>/public/basic.ics`. The button opens in a new tab.

- [ ] **Step 1:** Build the component: a coral pill (`--color-coral`, white, 13px medium) and an underlined maroon 12px link, with visible focus styles matching `.board__toggle button`.
- [ ] **Step 2:** Place it as in the Figma frame (node `523:1504`). Desktop: level with the week switch at the bottom of `.board__title`, link at the left edge and button at the right, without making the board taller. Phone (`max-width: 768px`): full width under the board, link centred below. Where the two would collide with the switch at in-between widths, stack them under it.
- [ ] **Step 3:** With a temporary test ID, check `npm run dev` at 1440, 900 and 390 wide: no overlap, both week views unchanged. Then set the ID back to `""` and confirm nothing renders.
- [ ] **Step 4:** Run `npm run lint && npm run format:check && npm run build`. Expected: pass.
- [ ] **Step 5:** Commit `feat: add the JSA calendar button (#19)`.

### Task 6: Connect the real calendar and check it

Needs the club's Google account and Supabase access, so the steps in the new doc section are done by a person.

- [ ] **Step 1:** Do the setup from `docs/updating-content.md`. Put the real function name in `SYNC_FUNCTION` and the calendar ID in `GOOGLE_CALENDAR_ID`.
- [ ] **Step 2:** Save any event on `/admin`. Expected: `Google Calendar updated.` and every dated, visible event in the calendar.
- [ ] **Step 3:** Add, edit, hide, show and delete a test event, checking Google after each. Add one event by hand in Google and confirm a sync leaves it.
- [ ] **Step 4:** Tap both links on an iPhone, an Android phone and a desktop, with an account that doesn't own the calendar. Note any that fail.
- [ ] **Step 5:** Commit the two real values: `feat: connect the JSA Google Calendar`.
