import type { SupabaseClient } from "@supabase/supabase-js";

// Small helpers shared by the Albums and Projects editors on the admin page.

// The address of the Supabase function that rebuilds the site (supabase/functions/publish-site). Supabase's editor
// gives a function a random address, shown at the end of its URL in Edge Functions.
const PUBLISH_FUNCTION = "smart-endpoint";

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

/** The popup that says the site is being rebuilt. Call the returned function after a save: several quick edits share
 *  one rebuild (the Supabase function publish-site asks Cloudflare to do it). */
export function createPublisher(client: SupabaseClient, toast: HTMLElement) {
  let publishTimer: ReturnType<typeof setTimeout> | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  // "Publishing…" stays until the answer comes, then the popup goes away by itself.
  const show = (message: string, state: "working" | "ok" | "failed" = "ok") => {
    clearTimeout(toastTimer);
    toast.textContent = message;
    toast.dataset.state = state;
    toast.hidden = false;
    if (state !== "working") toastTimer = setTimeout(() => (toast.hidden = true), state === "ok" ? 5000 : 9000);
  };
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
