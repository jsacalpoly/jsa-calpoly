// Turns rows of the `calendar_events` table into Google Calendar events. This folder is pasted into Supabase's editor,
// so it imports nothing from the website's src/.

/** The `calendar_events` columns (CalendarRow in src/utils/calendar.ts). */
export interface Row {
  id: string;
  title: string;
  preset: string;
  date: string | null;
  end_date: string | null;
  time: string | null;
  start_time: string | null;
  end_time: string | null;
  place: string | null;
  repeat_weekly: boolean;
  featured: boolean;
  hidden: boolean;
}

export interface When {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

export interface GoogleEvent {
  id: string;
  summary: string;
  location?: string;
  start: When;
  end: When;
  recurrence?: string[];
  status: "confirmed";
  /** Marks the events the sync made, so it never touches one added by hand. */
  extendedProperties: { private: { jsaSync: "1" } };
}

export const TIME_ZONE = "America/Los_Angeles";

/** The same reading of an older typed time as parseTimeText in src/utils/calendar.ts. Keep the two matching. */
function parseTimeText(text: string): { start: string; end?: string } | null {
  const match = text
    .trim()
    .match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?\s*(?:[–-]\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM))?$/i);
  if (!match) return null;
  const [, h1, m1 = "0", mer1, h2, m2 = "0", mer2] = match;
  const to24 = (h: string, m: string, mer?: string) => {
    let hour = Number(h) % 12;
    if (mer?.toUpperCase() === "PM") hour += 12;
    return `${String(hour).padStart(2, "0")}:${m.padStart(2, "0")}`;
  };
  if (!h2) return mer1 ? { start: to24(h1, m1, mer1) } : null;
  const end = to24(h2, m2, mer2);
  let start = to24(h1, m1, mer1 ?? mer2);
  if (!mer1 && start >= end) start = to24(h1, m1, mer2.toUpperCase() === "PM" ? "AM" : "PM");
  return { start, end };
}

// The dates are worked out in UTC, so the machine's own time zone never moves them.
const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const addHour = (day: string, time: string) =>
  new Date(Date.parse(`${day}T${time}:00Z`) + 3_600_000).toISOString().slice(0, 19);
const compact = (day: string) => day.replaceAll("-", "");

/** Null for an event that does not belong on the calendar: a hidden one, or one with no date yet. */
export function toGoogleEvent(row: Row): GoogleEvent | null {
  if (row.hidden || !row.date) return null;
  const date = row.date;
  const isBreak = row.preset === "break";
  const times = isBreak
    ? null
    : row.start_time
      ? { start: row.start_time.slice(0, 5), end: row.end_time?.slice(0, 5) }
      : parseTimeText(row.time ?? "");

  let start: When;
  let end: When;
  if (times) {
    const at = (dateTime: string) => ({ dateTime, timeZone: TIME_ZONE });
    start = at(`${date}T${times.start}:00`);
    // An older typed time can run to midnight or past it, so its end is on the next day.
    const endDay = times.end && times.end <= times.start ? addDays(date, 1) : date;
    end = at(times.end ? `${endDay}T${times.end}:00` : addHour(date, times.start));
  } else {
    // Google's all-day end is the day after the last one.
    const last = isBreak && !row.repeat_weekly ? (row.end_date ?? date) : date;
    start = { date };
    end = { date: addDays(last, 1) };
  }

  let recurrence: string[] | undefined;
  if (row.repeat_weekly) {
    // A timed UNTIL is written in UTC: 07:59:59 the next day is the end of the last day in California.
    const until = row.end_date
      ? `;UNTIL=${times ? `${compact(addDays(row.end_date, 1))}T075959Z` : compact(row.end_date)}`
      : "";
    recurrence = [`RRULE:FREQ=WEEKLY${until}`];
  }

  return {
    id: row.id.replaceAll("-", ""),
    summary: row.title,
    ...(row.place ? { location: row.place } : {}),
    start,
    end,
    ...(recurrence ? { recurrence } : {}),
    status: "confirmed",
    extendedProperties: { private: { jsaSync: "1" } },
  };
}
