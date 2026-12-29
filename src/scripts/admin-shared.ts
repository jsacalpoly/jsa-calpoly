import type { SupabaseClient } from "@supabase/supabase-js";
import { GOOGLE_CALENDAR_ID } from "../data/googleCalendar.ts";

// Small helpers shared by the editors on the admin page.

// The address of the Supabase function that rebuilds the site (supabase/functions/publish-site). Supabase's editor
// gives a function a random address, shown at the end of its URL in Edge Functions.
const PUBLISH_FUNCTION = "smart-endpoint";

// The same for the function that copies the calendar into Google (supabase/functions/sync-calendar).
const SYNC_FUNCTION = "sync-calendar";

/** "Kazuma Daiko!" -> "kazuma-daiko", for the name a new album or project is stored under. */
export const slugify = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** Shrinks a photo before it is uploaded, so a phone photo of several MB does not slow the site down. */
export const shrink = async (file: File): Promise<Blob> => {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / bitmap.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no image"))), "image/jpeg", 0.85),
  );
};

/** A popup at the bottom of the page. "Working" stays until the next message; the others go away by themselves. */
function createToast(toast: HTMLElement) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (message: string, state: "working" | "ok" | "failed" = "ok") => {
    clearTimeout(timer);
    toast.textContent = message;
    toast.dataset.state = state;
    toast.hidden = false;
    if (state !== "working") timer = setTimeout(() => (toast.hidden = true), state === "ok" ? 5000 : 9000);
  };
}

/** Copies the calendar into Google. Call the returned function after a save. One copy runs at a time, and a save made
 *  while it runs is followed by one more, so the last change always reaches Google. Until a calendar is connected
 *  (no ID yet) it does nothing, so saving does not report a failure. */
export function createCalendarSync(
  client: SupabaseClient,
  toast: HTMLElement,
  connected = Boolean(GOOGLE_CALENDAR_ID),
) {
  const show = createToast(toast);
  let running = false;
  let again = false;
  const run = async () => {
    running = true;
    show("Saved. Updating Google Calendar…", "working");
    const { data, error } = await client.functions.invoke(SYNC_FUNCTION);
    const changed = (data?.added ?? 0) + (data?.updated ?? 0) + (data?.removed ?? 0);
    // Run again for a save made meanwhile, or to finish a long first copy (as long as each run gets somewhere).
    if (again || (data?.remaining && changed)) {
      again = false;
      return run();
    }
    running = false;
    const retry = "It will catch up after the next save.";
    if (error) {
      // The function says what is wrong in its answer; the error itself only gives the status.
      const body = error.context instanceof Response ? await error.context.json().catch(() => null) : null;
      const reason = body?.error ?? error.message;
      console.error("Updating Google Calendar failed:", reason);
      show(`Saved, but Google Calendar couldn’t be updated (${reason}). ${retry}`, "failed");
    } else if (data?.failed?.length) {
      console.error("Google Calendar would not take:", data.failed);
      show(`Saved, but Google Calendar wouldn’t take: ${data.failed.join(", ")}. Check those events.`, "failed");
    } else if (data?.remaining) {
      show(`Saved, but Google Calendar is still behind. ${retry}`, "failed");
    } else show("Google Calendar updated.");
  };
  return () => {
    if (!connected) return;
    if (running) again = true;
    else void run();
  };
}

/** The popup that says the site is being rebuilt. Call the returned function after a save: several quick edits share
 *  one rebuild (the Supabase function publish-site asks Cloudflare to do it). */
export function createPublisher(client: SupabaseClient, toast: HTMLElement) {
  let publishTimer: ReturnType<typeof setTimeout> | undefined;
  const show = createToast(toast);
  return () => {
    show("Saved. Publishing the site…", "working");
    clearTimeout(publishTimer);
    publishTimer = setTimeout(async () => {
      const { error } = await client.functions.invoke(PUBLISH_FUNCTION);
      if (error) {
        const body = error.context instanceof Response ? await error.context.text().catch(() => "") : "";
        console.error("Publishing the site failed:", error.message, body);
        show(
          "Saved, but the site couldn’t be republished. It will update the next time the site is published.",
          "failed",
        );
      } else show("Published. Live in about a minute.");
    }, 4000);
  };
}

/** Focuses the first box of an edit panel. On touch screens the close button gets the focus instead, so opening a
 *  panel does not throw the keyboard up over it. */
export const focusPanel = (drawer: HTMLElement, field: HTMLElement) => {
  const touch = window.matchMedia("(pointer: coarse)").matches;
  (touch ? drawer.querySelector<HTMLElement>(".drawer__close")! : field).focus();
};
