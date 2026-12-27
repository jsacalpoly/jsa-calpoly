// Makes the Google calendar match the website's events. Every run compares the whole list, so a later save repairs
// anything an earlier one missed.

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

export async function syncCalendar(rows: Row[], calendarId: string, google: Google): Promise<Result> {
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

  const result: Result = { added: 0, updated: 0, removed: 0, failed: [] };
  const wanted = rows.map(toGoogleEvent).filter((event) => event !== null);

  for (const event of wanted) {
    const existing = listed.get(event.id);
    listed.delete(event.id);
    if (existing && sameEvent(existing, event)) continue;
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
    const { status } = await google("DELETE", `${events}/${id}`);
    if (ok(status) || status === 404 || status === 410) result.removed++;
    else result.failed.push(item.summary ?? id);
  }
  return result;
}
