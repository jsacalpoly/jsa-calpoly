import { entryFromRow, type CalendarEntry, type CalendarRow } from "../utils/calendar";

// The events for the Calendar page and the /links ticket live in the Supabase `calendar_events` table and are edited
// from /admin. The table is public to read, so this works while the site is built and in the browser, which is how the
// page stays right between builds: it ships with the events as they were at build time, then asks again when it opens.

const base = import.meta.env.PUBLIC_SUPABASE_URL;
const key = import.meta.env.PUBLIC_SUPABASE_PUBLISHABLE_KEY;

/** The rows, or null when they could not be loaded. */
export async function loadCalendarRows(): Promise<CalendarRow[] | null> {
  if (!base || !key) return null;
  try {
    const response = await fetch(`${base}/rest/v1/calendar_events?select=*`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (!response.ok) throw new Error(String(response.status));
    // Hidden events are for the admin list only; the public pages never show them.
    return ((await response.json()) as CalendarRow[]).filter((row) => !row.hidden);
  } catch (error) {
    console.warn("The calendar events could not be loaded.", error);
    return null;
  }
}

/** For the build. Stops the build when Supabase is set up but can't be reached, so a failed build keeps the old
 *  calendar online instead of publishing an empty one. Without Supabase settings (a local checkout) it is empty. */
export async function getCalendarEntries(): Promise<CalendarEntry[]> {
  const rows = await loadCalendarRows();
  if (rows) return rows.map(entryFromRow);
  if (base && key) throw new Error("Could not load the calendar events from Supabase, so the site was not built.");
  console.warn("No Supabase settings (see .env.example): building the Calendar page with no events.");
  return [];
}
