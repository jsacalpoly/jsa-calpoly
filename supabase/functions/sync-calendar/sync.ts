// Makes the Google calendar match the website's events. Every run compares the whole list, so a later save repairs
// anything an earlier one missed. Also here: retrying when Google limits requests, and reading a long table.

import { TIME_ZONE, toGoogleEvent, type GoogleEvent, type Row, type When } from "./events.ts";

/** One request to the Calendar API. `path` starts at /calendars/. */
export type Google = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
) => Promise<{ status: number; data: unknown }>;

export interface Result {
  added: number;
  updated: number;
  removed: number;
  /** Titles of the events Google would not take. */
  failed: string[];
  /** Changes not made yet because time ran out. Another run carries on from there. */
  remaining: number;
}

/** Waits 1, 2 and then 4 seconds when Google says there have been too many requests. */
export const withRetry =
  (google: Google, sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))): Google =>
  async (method, path, body) => {
    for (let wait = 1000; ; wait *= 2) {
      const answer = await google(method, path, body);
      const reasons = (answer.data as { error?: { errors?: { reason?: string }[] } })?.error?.errors ?? [];
      const limited =
        answer.status === 429 ||
        (answer.status === 403 && reasons.some(({ reason }) => /ratelimitexceeded/i.test(reason ?? "")));
      if (!limited || wait > 4000) return answer;
      await sleep(wait);
    }
  };

/** Reads every row. The database returns only so many at once (1000 by default), so ask until a page comes back empty. */
export async function readAll<T>(
  page: (from: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const all: T[] = [];
  for (;;) {
    const { data, error } = await page(all.length);
    if (error) throw new Error(`Could not read the calendar events: ${error.message}`);
    if (!data?.length) return all;
    all.push(...data);
  }
}

interface Listed {
  id: string;
  summary?: string;
  location?: string;
  start?: When;
  end?: When;
  recurrence?: string[];
  /** Set on a single changed week of a repeating event, which goes with its series. */
  recurringEventId?: string;
}

const ok = (status: number) => status >= 200 && status < 300;

// Google adds the UTC offset to a time, so only the date and clock part (19 characters) is compared.
const when = (value?: When) => value?.date ?? value?.dateTime?.slice(0, 19);
const sameEvent = (a: Listed, b: GoogleEvent) =>
  a.summary === b.summary &&
  (a.location ?? "") === (b.location ?? "") &&
  when(a.start) === when(b.start) &&
  when(a.end) === when(b.end) &&
  (a.recurrence ?? []).join() === (b.recurrence ?? []).join();

/** One comparison of the two calendars. Returns the rows it worked from. */
async function syncOnce(
  loadRows: () => Promise<Row[]>,
  calendarId: string,
  google: Google,
  timeUp: () => boolean,
  result: Result,
): Promise<Row[]> {
  const events = `/calendars/${encodeURIComponent(calendarId)}/events`;

  // Read the whole list before writing anything.
  const listed = new Map<string, Listed>();
  let page: string | undefined;
  do {
    const query = new URLSearchParams({
      privateExtendedProperty: "jsaSync=1",
      maxResults: "2500",
      timeZone: TIME_ZONE,
      ...(page ? { pageToken: page } : {}),
    });
    const { status, data } = await google("GET", `${events}?${query}`);
    if (!ok(status)) throw new Error(`Google answered ${status} when listing the calendar`);
    const body = data as { items?: Listed[]; nextPageToken?: string };
    for (const item of body.items ?? []) if (!item.recurringEventId) listed.set(item.id, item);
    page = body.nextPageToken;
  } while (page);

  // Read the rows after the list, so an event another save has just added is never taken for a removed one.
  const rows = await loadRows();
  result.failed = [];
  result.remaining = 0;
  const wanted = rows.map(toGoogleEvent).filter((event) => event !== null);

  for (const event of wanted) {
    const existing = listed.get(event.id);
    listed.delete(event.id);
    if (existing && sameEvent(existing, event)) continue;
    if (timeUp()) {
      result.remaining++;
      continue;
    }
    const adding = !existing;
    let { status } = adding ? await google("POST", events, event) : await google("PUT", `${events}/${event.id}`, event);
    // The ID was used by an event removed earlier. Google keeps it, so bring that one back.
    if (adding && status === 409) ({ status } = await google("PUT", `${events}/${event.id}`, event));
    if (!ok(status)) result.failed.push(event.summary);
    else if (adding) result.added++;
    else result.updated++;
  }

  // What is left was made by an earlier sync and is no longer on the website.
  for (const [id, item] of listed) {
    if (timeUp()) {
      result.remaining++;
      continue;
    }
    const { status } = await google("DELETE", `${events}/${id}`);
    if (ok(status) || status === 404 || status === 410) result.removed++;
    else result.failed.push(item.summary ?? id);
  }
  return rows;
}

export async function syncCalendar(
  loadRows: () => Promise<Row[]>,
  calendarId: string,
  google: Google,
  timeUp: () => boolean = () => false,
): Promise<Result> {
  const result: Result = { added: 0, updated: 0, removed: 0, failed: [], remaining: 0 };
  const snapshot = (rows: Row[]) => JSON.stringify([...rows].sort((a, b) => a.id.localeCompare(b.id)));
  // A save made while this runs could be overwritten with older details, so compare again if the table changed.
  for (let pass = 0; pass < 3; pass++) {
    const used = await syncOnce(loadRows, calendarId, google, timeUp, result);
    if (result.remaining || snapshot(used) === snapshot(await loadRows())) break;
  }
  return result;
}
