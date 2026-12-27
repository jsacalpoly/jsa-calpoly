import type { SupabaseClient } from "@supabase/supabase-js";
import {
  formatTimeRange,
  parseTimeText,
  presetIds,
  todayInSlo,
  usesEndDate,
  type CalendarRow,
  type PresetId,
} from "../utils/calendar";
import { createCalendarSync, focusPanel } from "./admin-shared";

// The Calendar editor on the admin page. The events are rows in the `calendar_events` table: everyone can read them,
// only admins can change them (see supabase/schema.sql). The Calendar page asks for the rows every time it opens, so an
// edit shows up there right away. Each change is also copied into the JSA Google Calendar. src/pages/admin.astro holds the markup this fills in.

type Filter = "upcoming" | "past";

const looks: Record<PresetId, string> = {
  "gen-meeting": "Gen meeting",
  fishbowl: "Fishbowl",
  sports: "Sports",
  "weekend-event": "Weekend event",
  "special-event": "Special event",
  "matcha-run": "Matcha run",
  cookbook: "Cookbook",
  jseigakan: "JSEigakan",
  break: "Break",
  other: "Other event",
};

const DAY_MS = 86_400_000;
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const format = (day: string, options: Intl.DateTimeFormatOptions) =>
  utc(day).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
const short = (day: string) => format(day, { weekday: "short", month: "short", day: "numeric" });
const weekday = (day: string) => format(day, { weekday: "short" });

/** The next day this event happens on or after `today`, or null when it is over. Undated events have none. */
function nextDay(event: CalendarRow, today: string): string | null {
  if (!event.date) return null;
  if (event.repeat_weekly) {
    if (event.end_date && event.end_date < today) return null;
    const start = event.date > today ? event.date : today;
    const wanted = utc(event.date).getUTCDay();
    const ahead = (wanted - utc(start).getUTCDay() + 7) % 7;
    const day = new Date(utc(start).getTime() + ahead * DAY_MS).toISOString().slice(0, 10);
    return event.end_date && day > event.end_date ? null : day;
  }
  const last = usesEndDate(event.preset, false) ? (event.end_date ?? event.date) : event.date;
  return last >= today ? (event.date > today ? event.date : today) : null;
}

const isUpcoming = (event: CalendarRow, today: string) => (event.date ? nextDay(event, today) !== null : true); // an undated, featured event is still to come

/** How the time reads in the list: from the start and end, or the older typed text. */
const timeText = (event: CalendarRow) =>
  event.start_time ? formatTimeRange(event.start_time.slice(0, 5), event.end_time?.slice(0, 5)) : (event.time ?? "");

export function initCalendar(client: SupabaseClient) {
  const $ = <T extends HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T>(selector)!;

  const list = $("[data-cal-rows]");
  const emptyEl = $("[data-cal-empty]");
  const countEl = $("[data-cal-count]");
  const pageError = $("[data-cal-error]");
  const template = $<HTMLTemplateElement>("[data-cal-template]");
  const filterButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-cal-filter]")];

  const panel = $("[data-cal-panel]");
  const selectBar = $("[data-cal-selectbar]");
  const selectedEl = $("[data-cal-selected]");
  const selectAll = $<HTMLInputElement>("[data-select-all]");
  const selected = new Set<string>(); // past events ticked for deleting together
  let shownIds: string[] = [];

  const syncGoogle = createCalendarSync(client, $("[data-cal-sync]"));
  const events = new Map<string, CalendarRow>();
  let filter: Filter = "upcoming";
  let busy = false;

  // ---------- The list ----------

  const whenOf = (event: CalendarRow): [string, string] => {
    if (!event.date) return ["Date to be decided", event.hidden ? "Hidden from the site" : "Featured"];
    const note = event.hidden ? "Hidden from the site" : event.featured ? "Featured" : "";
    if (event.repeat_weekly) {
      const until = event.end_date
        ? `Repeats weekly until ${format(event.end_date, { month: "short", day: "numeric" })}`
        : "Repeats weekly";
      return [`Every ${weekday(event.date)}`, until];
    }
    if (usesEndDate(event.preset, false) && event.end_date && event.end_date !== event.date) {
      return [`${short(event.date)} – ${short(event.end_date)}`, note];
    }
    return [short(event.date), note];
  };

  const render = () => {
    const today = todayInSlo();
    const shown = [...events.values()].filter((event) => isUpcoming(event, today) === (filter === "upcoming"));
    shown.sort((a, b) => {
      if (filter === "past") return (b.date ?? "").localeCompare(a.date ?? "");
      // Upcoming: soonest first, events with no date yet at the end.
      const [x, y] = [nextDay(a, today) ?? "9999", nextDay(b, today) ?? "9999"];
      return x.localeCompare(y) || a.title.localeCompare(b.title);
    });

    // Ticks only exist on the Past list; drop any that no longer apply.
    panel.dataset.calMode = filter;
    shownIds = filter === "past" ? shown.map((event) => event.id) : [];
    for (const id of [...selected]) if (!shownIds.includes(id)) selected.delete(id);

    list.replaceChildren();
    for (const event of shown) {
      const row = (template.content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
      const [when, note] = whenOf(event);
      $("[data-date]", row).textContent = when;
      $("[data-date-note]", row).textContent = note;
      $("[data-open]", row).textContent = event.title;
      const look = $("[data-look]", row);
      look.dataset.preset = event.preset;
      look.textContent = looks[event.preset];
      $("[data-time]", row).textContent = timeText(event) || "No time set";
      $("[data-place]", row).textContent = event.place ?? "";

      const tick = $<HTMLInputElement>("[data-select]", row);
      tick.checked = selected.has(event.id);
      tick.addEventListener("change", () => {
        if (tick.checked) selected.add(event.id);
        else selected.delete(event.id);
        updateSelection();
      });

      $("[data-open]", row).addEventListener("click", () => openDrawer(event));
      $("[data-edit]", row).addEventListener("click", () => openDrawer(event));
      $("[data-delete]", row).addEventListener("click", () => void remove(event));

      // Hide keeps an upcoming event in this list but off the public pages. Past events are over, so no button there.
      const hideButton = $<HTMLButtonElement>("[data-hide]", row);
      hideButton.textContent = event.hidden ? "Show" : "Hide"; // (a row from before section 16 has no hidden value)
      hideButton.hidden = filter === "past";
      row.classList.toggle("cal--hidden", Boolean(event.hidden));
      hideButton.addEventListener("click", () => void setHidden(event, !event.hidden));
      list.append(row);
    }

    emptyEl.hidden = shown.length > 0;
    emptyEl.textContent = filter === "upcoming" ? "Nothing coming up. Add an event to get started." : "No past events.";
    countEl.textContent = `${shown.length} ${filter} ${shown.length === 1 ? "event" : "events"}`;
    filterButtons.forEach((button) => button.setAttribute("aria-current", String(button.dataset.calFilter === filter)));
    updateSelection();
  };

  // The bar above the list: how many are ticked, and the buttons that act on them.
  const updateSelection = () => {
    selectBar.hidden = selected.size === 0;
    selectedEl.textContent = `${selected.size} selected`;
    selectAll.checked = shownIds.length > 0 && selected.size === shownIds.length;
    selectAll.indeterminate = selected.size > 0 && selected.size < shownIds.length;
  };
  selectAll.addEventListener("change", () => {
    selected.clear();
    if (selectAll.checked) shownIds.forEach((id) => selected.add(id));
    list.querySelectorAll<HTMLInputElement>("[data-select]").forEach((tick) => (tick.checked = selectAll.checked));
    updateSelection();
  });
  $("[data-cal-clear]").addEventListener("click", () => {
    selected.clear();
    render();
  });
  $("[data-cal-delete-selected]").addEventListener("click", async () => {
    const ids = [...selected];
    if (busy || ids.length === 0) return;
    if (!confirm(`Delete ${ids.length} past ${ids.length === 1 ? "event" : "events"}? This can’t be undone.`)) return;
    busy = true;
    pageError.hidden = true;
    const { error } = await client.from("calendar_events").delete().in("id", ids);
    busy = false;
    if (error) {
      console.error("Deleting the calendar events failed:", error);
      pageError.textContent = "Couldn’t delete those. Please try again.";
      pageError.hidden = false;
      return;
    }
    ids.forEach((id) => events.delete(id));
    selected.clear();
    render();
    syncGoogle();
  });

  filterButtons.forEach((button) =>
    button.addEventListener("click", () => {
      filter = button.dataset.calFilter as Filter;
      render();
    }),
  );

  // ---------- The side panel ----------

  const drawer = $("[data-cal-drawer]");
  const backdrop = $("[data-cal-backdrop]");
  const form = $<HTMLFormElement>("[data-cal-form]");
  const titleEl = $<HTMLInputElement>("[data-title]", form);
  const dateEl = $<HTMLInputElement>("[data-date]", form);
  const startTimeEl = $<HTMLInputElement>("[data-start-time]", form);
  const endTimeEl = $<HTMLInputElement>("[data-end-time]", form);
  const timesEl = $("[data-times]", form);
  const endEl = $<HTMLInputElement>("[data-end]", form);
  const placeEl = $<HTMLInputElement>("[data-place]", form);
  const repeatEl = $<HTMLInputElement>("[data-repeat]", form);
  const repeatMore = $("[data-repeat-more]", form);
  const repeatHint = $("[data-repeat-hint]", form);
  const repeatSummary = $("[data-repeat-summary]", form);
  const breakEndEl = $<HTMLInputElement>("[data-break-end]", form);
  const breakEndField = $("[data-break-end-field]", form);
  const featuredEl = $<HTMLButtonElement>("[data-featured]", form);
  const lookButtons = [...form.querySelectorAll<HTMLButtonElement>("[data-looks] [data-preset]")];
  const deleteButton = $<HTMLButtonElement>("[data-cal-delete]", form);
  const formError = $("[data-cal-form-error]", form);
  let current: CalendarRow | null = null; // null while adding a new event
  let preset: PresetId = "other";

  const showFormError = (message: string) => {
    formError.textContent = message;
    formError.hidden = message === "";
  };

  const setSwitch = (button: HTMLButtonElement, on: boolean) => button.setAttribute("aria-checked", String(on));
  const isOn = (button: HTMLButtonElement) => button.getAttribute("aria-checked") === "true";
  featuredEl.addEventListener("click", () => setSwitch(featuredEl, !isOn(featuredEl)));

  // "Every Friday, Nov 13 to Dec 18": says back what the repeat will do.
  const syncRepeat = () => {
    const on = repeatEl.checked;
    repeatMore.hidden = !on;
    repeatHint.textContent = on
      ? "Pick the first week and, if it stops, the last."
      : "Turn on for meetings and other weekly events.";
    if (!on) return;
    if (!dateEl.value) {
      repeatSummary.textContent = "Pick a date above to start from.";
      return;
    }
    const day = (value: string) => format(value, { month: "short", day: "numeric" });
    const name = format(dateEl.value, { weekday: "long" });
    repeatSummary.textContent = endEl.value
      ? `Every ${name}, ${day(dateEl.value)} to ${day(endEl.value)}`
      : `Every ${name}, starting ${day(dateEl.value)}`;
  };
  // Only a repeating event (its last week) or a break (its last day) has an end date.
  const syncEnd = () => {
    breakEndField.hidden = !(preset === "break" && !repeatEl.checked);
    timesEl.hidden = preset === "break"; // a break says "NO EVENTS" instead of a time
    syncRepeat();
  };
  repeatEl.addEventListener("change", syncEnd);
  [dateEl, endEl].forEach((input) => input.addEventListener("input", syncRepeat));

  const setLook = (id: PresetId) => {
    preset = id;
    lookButtons.forEach((button) => button.setAttribute("aria-checked", String(button.dataset.preset === id)));
    syncEnd();
  };
  lookButtons.forEach((button) => button.addEventListener("click", () => setLook(button.dataset.preset as PresetId)));

  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const closeDrawer = () => {
    if (drawer.hidden || drawer.dataset.closing !== undefined) return;
    drawer.dataset.closing = "";
    backdrop.dataset.closing = "";
    closeTimer = setTimeout(
      () => {
        drawer.hidden = true;
        backdrop.hidden = true;
        delete drawer.dataset.closing;
        delete backdrop.dataset.closing;
      },
      matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 150,
    );
  };

  const openDrawer = (event: CalendarRow | null) => {
    clearTimeout(closeTimer);
    delete drawer.dataset.closing;
    delete backdrop.dataset.closing;
    current = event;
    $("[data-cal-heading]").textContent = event ? "Edit event" : "Add an event";
    titleEl.value = event?.title ?? "";
    dateEl.value = event?.date ?? todayInSlo();
    // An event from before start and end times has its time typed as text; read it into the two fields if we can.
    const typed = event && !event.start_time && event.time ? parseTimeText(event.time) : null;
    startTimeEl.value = event?.start_time?.slice(0, 5) ?? typed?.start ?? "";
    endTimeEl.value = event?.end_time?.slice(0, 5) ?? typed?.end ?? "";
    endEl.value = event?.repeat_weekly ? (event.end_date ?? "") : "";
    breakEndEl.value = !event?.repeat_weekly && event?.preset === "break" ? (event.end_date ?? "") : "";
    placeEl.value = event?.place ?? "";
    repeatEl.checked = event?.repeat_weekly ?? false;
    setSwitch(featuredEl, event?.featured ?? false);
    setLook(event?.preset ?? "other");
    syncEnd();
    deleteButton.hidden = !event;
    showFormError("");
    backdrop.hidden = false;
    drawer.hidden = false;
    focusPanel(drawer, titleEl);
  };

  $("[data-cal-add]").addEventListener("click", () => openDrawer(null));
  backdrop.addEventListener("click", closeDrawer);
  document.querySelectorAll("[data-cal-close]").forEach((button) => button.addEventListener("click", closeDrawer));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !drawer.hidden) closeDrawer();
  });

  // ---------- Saving ----------

  const fail = (message: string) => {
    busy = false;
    showFormError(message);
    form.querySelector<HTMLButtonElement>("[type=submit]")!.disabled = false;
  };

  form.addEventListener("submit", async (submitEvent) => {
    submitEvent.preventDefault();
    if (busy) return;
    const title = titleEl.value.trim();
    const featured = isOn(featuredEl);
    const repeat = repeatEl.checked;
    const end = !usesEndDate(preset, repeat) ? "" : repeat ? endEl.value : breakEndEl.value;
    const start = preset === "break" ? "" : startTimeEl.value;
    const endTime = start ? endTimeEl.value : "";
    if (!title) return showFormError("Give the event a title.");
    if (!dateEl.value && (!featured || repeat)) {
      return showFormError(
        featured
          ? "A repeating event needs a date to start from."
          : "Pick a date, or feature it while the date is still to be decided.",
      );
    }
    if (end && dateEl.value && end < dateEl.value) {
      return showFormError("The end can’t be before the start.");
    }
    if (end && !dateEl.value) return showFormError("Add a start date, or clear the end date.");
    if (endTimeEl.value && !start && preset !== "break")
      return showFormError("Add a start time, or clear the end time.");
    if (endTime && endTime <= start) return showFormError("The end time has to be after the start time.");

    const row = {
      title,
      preset,
      date: dateEl.value || null,
      end_date: end || null,
      // A break keeps its "NO EVENTS" text; every other event has a start and end instead.
      time: preset === "break" ? (current?.time ?? null) : null,
      start_time: start || null,
      end_time: endTime || null,
      place: placeEl.value.trim() || null,
      repeat_weekly: repeat,
      featured,
      updated_at: new Date().toISOString(),
    };

    busy = true;
    showFormError("");
    form.querySelector<HTMLButtonElement>("[type=submit]")!.disabled = true;
    const query = current
      ? client.from("calendar_events").update(row).eq("id", current.id)
      : client.from("calendar_events").insert(row);
    const { data, error } = await query.select().single();
    if (error || !data) {
      console.error("Saving the calendar event failed:", error);
      return fail("Couldn’t save that. Please try again.");
    }
    busy = false;
    form.querySelector<HTMLButtonElement>("[type=submit]")!.disabled = false;
    const saved = data as CalendarRow;
    events.set(saved.id, saved);
    closeDrawer();
    render();
    syncGoogle();
  });

  const setHidden = async (event: CalendarRow, hidden: boolean) => {
    if (busy) return;
    busy = true;
    pageError.hidden = true;
    const { error } = await client.from("calendar_events").update({ hidden }).eq("id", event.id);
    busy = false;
    if (error) {
      console.error("Hiding the calendar event failed:", error);
      pageError.textContent = hidden
        ? "Couldn’t hide that. Please try again."
        : "Couldn’t show that. Please try again.";
      pageError.hidden = false;
      return;
    }
    events.set(event.id, { ...event, hidden });
    render();
    syncGoogle();
  };

  const remove = async (event: CalendarRow) => {
    if (busy || !confirm(`Delete “${event.title}”? It will disappear from the Calendar page.`)) return;
    busy = true;
    pageError.hidden = true;
    const { error } = await client.from("calendar_events").delete().eq("id", event.id);
    busy = false;
    if (error) {
      console.error("Deleting the calendar event failed:", error);
      pageError.textContent = "Couldn’t delete that. Please try again.";
      pageError.hidden = false;
      return;
    }
    events.delete(event.id);
    closeDrawer();
    render();
    syncGoogle();
  };
  deleteButton.addEventListener("click", () => current && void remove(current));

  // ---------- Start ----------

  void client
    .from("calendar_events")
    .select("*")
    .then(({ data, error }) => {
      if (error) {
        console.error("Loading the calendar events failed:", error);
        pageError.textContent = "Couldn’t load the calendar events. Please refresh.";
        pageError.hidden = false;
        return;
      }
      for (const row of (data ?? []) as CalendarRow[]) {
        if (presetIds.includes(row.preset)) events.set(row.id, row);
      }
      render();
    });
}
