import type { SupabaseClient } from "@supabase/supabase-js";

// The Albums editor on the admin page. The albums themselves are written as files in the site; the rows in the
// `album_details` table sit on top of them (a changed title, a new album, a hidden one), and the Google Photos
// links live in the private `albums` table. Only admins can change any of it (see supabase/schema.sql).
// src/pages/admin.astro passes in the albums from the site files and holds the markup this fills in.

const MAX_FEATURED = 5;

// The address of the Supabase function that rebuilds the site (supabase/functions/publish-site). Supabase's editor
// gives a function a random address, shown at the end of its URL in Edge Functions.
const PUBLISH_FUNCTION = "smart-endpoint";

type Album = {
  slug: string;
  title: string;
  date: string; // YYYY-MM-DD
  showDate: boolean;
  description: string;
  featured: boolean;
  cover: string; // small picture for the list
  coverLarge: string; // bigger picture for the side panel
  coverPath: string | null; // file in the album-covers bucket, when the cover was uploaded here
  fromFile: boolean; // written in a site file, so it can be hidden but not deleted
  fileLink: string; // a link written in the site file (featured albums)
};

type Details = {
  slug: string;
  title: string;
  date: string;
  show_date: boolean;
  description: string;
  featured: boolean;
  hidden: boolean;
  cover_path: string | null;
};

type Filter = "all" | "missing";
type Outcome = PromiseLike<{ error: { message: string } | null }>;

const BUCKET = "album-covers";

const slugify = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

const formatDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

// Shrinks a photo before it is uploaded, so a phone photo of several MB does not slow the Photos page down.
const shrink = async (file: File): Promise<Blob> => {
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

export function initAlbums(client: SupabaseClient) {
  const $ = <T extends HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T>(selector)!;

  const list = $("[data-album-rows]");
  const featuredList = $("[data-featured-rows]");
  const featuredGroup = $("[data-featured-group]");
  const allHead = $("[data-all-head]");
  const featuredCountEl = $("[data-featured-count]");
  const allCountEl = $("[data-all-count]");
  const template = $<HTMLTemplateElement>("[data-album-template]");
  const emptyEl = $("[data-album-empty]");
  const countEl = $("[data-album-count]");
  const searchEl = $<HTMLInputElement>("[data-album-search]");
  const filterButtons = document.querySelectorAll<HTMLButtonElement>("[data-album-filter]");
  const pageError = $("[data-error]");

  const albums = new Map<string, Album>();
  const links = new Map<string, string>(); // slug -> private Google Photos link
  let filter: Filter = "all";
  let busy = false;

  // ---------- Publishing ----------
  // The Photos page is built from these edits, so after a change the site is rebuilt (the Supabase function
  // publish-site asks Cloudflare to do it). Several quick edits share one rebuild.
  const publishEl = $("[data-publish-status]");
  let publishTimer: ReturnType<typeof setTimeout> | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  // A small popup. "Publishing…" stays until the answer comes, then the popup goes away by itself.
  const showPublish = (message: string, state: "working" | "ok" | "failed" = "ok") => {
    clearTimeout(toastTimer);
    publishEl.textContent = message;
    publishEl.dataset.state = state;
    publishEl.hidden = false;
    if (state !== "working") toastTimer = setTimeout(() => (publishEl.hidden = true), state === "ok" ? 5000 : 9000);
  };
  const publishSoon = () => {
    showPublish("Saved. Publishing the site…", "working");
    clearTimeout(publishTimer);
    publishTimer = setTimeout(async () => {
      const { error } = await client.functions.invoke(PUBLISH_FUNCTION);
      if (error) {
        const body = error.context instanceof Response ? await error.context.text().catch(() => "") : "";
        console.error("Publishing the site failed:", error.message, body);
      }
      if (error)
        showPublish(
          "Saved, but the site couldn’t be republished. It will update the next time the site is published.",
          "failed",
        );
      else showPublish("Published. Live in about a minute.");
    }, 4000);
  };

  const coverUrl = (path: string) => client.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;

  for (const item of JSON.parse($("#album-data").textContent ?? "[]") as Omit<Album, "coverPath" | "fromFile">[]) {
    albums.set(item.slug, { ...item, coverPath: null, fromFile: true });
  }

  // A link written in a site file is what visitors get, so it wins over a row in the table.
  const linkOf = (album: Album) => album.fileLink || links.get(album.slug) || "";
  const sorted = () =>
    [...albums.values()].sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  const featuredCount = () => [...albums.values()].filter((album) => album.featured).length;

  // ---------- The list ----------

  const render = () => {
    const query = searchEl.value.trim().toLowerCase();
    list.replaceChildren();
    featuredList.replaceChildren();
    let shown = 0;
    let featuredShown = 0;
    for (const album of sorted()) {
      const link = linkOf(album);
      if (query && !album.title.toLowerCase().includes(query)) continue;
      if (filter === "missing" && link) continue;
      shown += 1;

      const row = (template.content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
      $<HTMLImageElement>("[data-thumb]", row).src = album.cover;
      $("[data-title]", row).textContent = album.title;
      $("[data-date]", row).textContent = album.showDate ? formatDate(album.date) : "Date not shown";
      const linkEl = $("[data-link]", row);
      linkEl.textContent = link ? link.replace(/^https:\/\//, "") : "No link yet";
      linkEl.dataset.state = link ? "linked" : "missing";

      $("[data-open]", row).addEventListener("click", () => openDrawer(album));
      $("[data-edit]", row).addEventListener("click", () => openDrawer(album));
      $("[data-delete]", row).addEventListener("click", () => void removeAlbum(album));
      if (album.featured) {
        featuredShown += 1;
        featuredList.append(row);
      } else {
        list.append(row);
      }
    }
    featuredCountEl.textContent = String(featuredShown);
    allCountEl.textContent = String(shown - featuredShown);
    featuredGroup.hidden = featuredShown === 0;
    allHead.hidden = featuredShown === 0 || shown === featuredShown;
    emptyEl.hidden = shown > 0;
    const all = [...albums.values()];
    countEl.textContent = `${all.length} albums · ${all.filter((a) => linkOf(a)).length} linked · ${featuredCount()} featured`;
    filterButtons.forEach((button) =>
      button.setAttribute("aria-current", String(button.dataset.albumFilter === filter)),
    );
  };

  searchEl.addEventListener("input", render);
  filterButtons.forEach((button) =>
    button.addEventListener("click", () => {
      filter = button.dataset.albumFilter as Filter;
      render();
    }),
  );

  // ---------- Saving ----------

  const detailsOf = (album: Album): Details => ({
    slug: album.slug,
    title: album.title,
    date: album.date,
    show_date: album.showDate,
    description: album.description,
    featured: album.featured,
    hidden: false,
    cover_path: album.coverPath,
  });

  const saveDetails = (album: Album, hidden = false): Outcome =>
    client.from("album_details").upsert({ ...detailsOf(album), hidden, updated_at: new Date().toISOString() });

  const saveLink = (slug: string, url: string): Outcome =>
    url ? client.from("albums").upsert({ slug, url }) : client.from("albums").delete().eq("slug", slug);

  const removeAlbum = async (album: Album) => {
    if (busy || !confirm(`Remove “${album.title}” from the site?`)) return;
    busy = true;
    // An album from a site file can only be hidden; one added here is deleted.
    const { error } = album.fromFile
      ? await saveDetails(album, true)
      : await client.from("album_details").delete().eq("slug", album.slug);
    if (!error) await client.from("albums").delete().eq("slug", album.slug);
    busy = false;
    if (error) {
      pageError.textContent = "Couldn’t remove that. Please try again.";
      pageError.hidden = false;
      return;
    }
    albums.delete(album.slug);
    links.delete(album.slug);
    closeDrawer();
    render();
    publishSoon();
  };

  // ---------- The side panel ----------

  const drawer = $("[data-drawer]");
  const backdrop = $("[data-drawer-backdrop]");
  const form = $<HTMLFormElement>("[data-form]");
  const titleEl = $<HTMLInputElement>("[data-title]", form);
  const dateEl = $<HTMLInputElement>("[data-date]", form);
  const showDateEl = $<HTMLButtonElement>("[data-show-date]", form);
  const coverImg = $<HTMLImageElement>("[data-cover-preview]", form);
  const coverFile = $<HTMLInputElement>("[data-cover-file]", form);
  const coverLabel = $("[data-cover-label]", form);
  const descriptionEl = $<HTMLTextAreaElement>("[data-description]", form);
  const linkEl = $<HTMLInputElement>("[data-link]", form);
  const linkHint = $("[data-link-hint]", form);
  const featuredEl = $<HTMLButtonElement>("[data-featured]", form);
  const featuredHint = $("[data-featured-hint]", form);
  const removeButton = $<HTMLButtonElement>("[data-remove]", form);
  const formError = $("[data-form-error]", form);
  let current: Album | null = null; // null while adding a new album
  let pendingCover: File | null = null;
  let previewUrl = "";

  const showFormError = (message: string) => {
    formError.textContent = message;
    formError.hidden = message === "";
  };

  const setSwitch = (button: HTMLButtonElement, on: boolean) => button.setAttribute("aria-checked", String(on));
  const isOn = (button: HTMLButtonElement) => button.getAttribute("aria-checked") === "true";
  [showDateEl, featuredEl].forEach((button) =>
    button.addEventListener("click", () => setSwitch(button, !isOn(button))),
  );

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
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = "";
  };

  const openDrawer = (album: Album | null) => {
    clearTimeout(closeTimer);
    delete drawer.dataset.closing;
    delete backdrop.dataset.closing;
    current = album;
    pendingCover = null;
    coverFile.value = "";
    $("[data-drawer-heading]").textContent = album ? "Edit album" : "Add album";
    titleEl.value = album?.title ?? "";
    dateEl.value = album?.date ?? new Date().toISOString().slice(0, 10);
    setSwitch(showDateEl, album?.showDate ?? true);
    // With no photo yet the box stays a plain gray block (an empty src would show a broken-image icon).
    if (album?.coverLarge) coverImg.src = album.coverLarge;
    else coverImg.removeAttribute("src");
    coverLabel.textContent = album ? "Replace photo" : "Choose photo";
    descriptionEl.value = album?.description ?? "";
    linkEl.value = album ? linkOf(album) : "";
    // Featured albums keep their public link in the site file, so it can't be changed from here.
    linkEl.readOnly = Boolean(album?.fileLink);
    linkHint.textContent = album?.fileLink
      ? "This link is public and set in the site file, so it can't be edited here."
      : "Only approved members see this.";
    setSwitch(featuredEl, album?.featured ?? false);
    featuredHint.textContent = `Shows in the Featured albums row. ${featuredCount()} of ${MAX_FEATURED} used.`;
    removeButton.hidden = !album;
    showFormError("");
    drawer.hidden = false;
    backdrop.hidden = false;
    titleEl.focus();
  };

  coverFile.addEventListener("change", () => {
    pendingCover = coverFile.files?.[0] ?? null;
    if (!pendingCover) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(pendingCover);
    coverImg.src = previewUrl;
  });

  $<HTMLButtonElement>("[data-add]").addEventListener("click", () => openDrawer(null));
  drawer.querySelectorAll("[data-drawer-close]").forEach((button) => button.addEventListener("click", closeDrawer));
  backdrop.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !drawer.hidden) closeDrawer();
  });
  removeButton.addEventListener("click", () => current && void removeAlbum(current));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;

    const title = titleEl.value.trim();
    if (!title) return showFormError("Give the album a title.");
    if (!dateEl.value) return showFormError("Pick the date of the event.");
    const link = linkEl.value.trim();
    if (link) {
      try {
        if (new URL(link).protocol !== "https:") throw new Error();
      } catch {
        return showFormError("The Google Photos link has to start with https://");
      }
    }
    const featured = isOn(featuredEl);
    if (featured && !current?.featured && featuredCount() >= MAX_FEATURED) {
      return showFormError(`Only ${MAX_FEATURED} albums can be featured. Turn one off first.`);
    }
    if (!current && !pendingCover) return showFormError("Choose a cover photo.");

    let slug = current?.slug ?? "";
    if (!current) {
      const base = `${slugify(title) || "album"}-${dateEl.value.slice(0, 4)}`;
      slug = base;
      for (let n = 2; albums.has(slug); n += 1) slug = `${base}-${n}`;
    }

    busy = true;
    const buttons = form.querySelectorAll("button");
    buttons.forEach((button) => (button.disabled = true));
    const fail = (message: string) => {
      busy = false;
      buttons.forEach((button) => (button.disabled = false));
      showFormError(message);
    };
    showFormError("");

    let coverPath = current?.coverPath ?? null;
    if (pendingCover) {
      try {
        const path = `${slug}-${Date.now()}.jpg`;
        const { error } = await client.storage
          .from(BUCKET)
          .upload(path, await shrink(pendingCover), { contentType: "image/jpeg" });
        if (error) throw error;
        coverPath = path;
      } catch {
        return fail("Couldn’t upload that photo. Try a smaller JPG or PNG.");
      }
    }

    const next: Album = {
      slug,
      title,
      date: dateEl.value,
      showDate: isOn(showDateEl),
      description: descriptionEl.value.trim(),
      featured,
      cover: coverPath ? coverUrl(coverPath) : (current?.cover ?? ""),
      coverLarge: coverPath ? coverUrl(coverPath) : (current?.coverLarge ?? ""),
      coverPath,
      fromFile: current?.fromFile ?? false,
      fileLink: current?.fileLink ?? "",
    };

    const before = current ? JSON.stringify({ ...current, fileLink: "" }) : "";
    const changed = before !== JSON.stringify({ ...next, fileLink: "" });
    const saved = await saveDetails(next);
    if (saved.error) {
      console.error("Saving the album failed:", saved.error);
      return fail("Couldn’t save that. Please try again.");
    }
    if (link !== linkOf(next)) {
      const linkSaved = await saveLink(slug, link);
      if (linkSaved.error) return fail("Saved the details, but the link didn’t save. Please try again.");
    }
    busy = false;
    buttons.forEach((button) => (button.disabled = false));

    albums.set(slug, next);
    if (link) links.set(slug, link);
    else links.delete(slug);
    closeDrawer();
    render();
    if (changed) publishSoon();
  });

  // ---------- Start ----------

  render();
  void Promise.all([
    client.from("albums").select("slug, url"),
    client.from("album_details").select("slug, title, date, show_date, description, featured, hidden, cover_path"),
  ]).then(([linkRows, detailRows]) => {
    if (linkRows.error || detailRows.error) {
      pageError.textContent = "Couldn’t load the albums. Please refresh.";
      pageError.hidden = false;
      return;
    }
    for (const row of linkRows.data ?? []) links.set(row.slug as string, row.url as string);
    for (const row of (detailRows.data ?? []) as Details[]) {
      if (row.hidden) {
        albums.delete(row.slug);
        continue;
      }
      const base = albums.get(row.slug);
      const cover = row.cover_path ? coverUrl(row.cover_path) : null;
      albums.set(row.slug, {
        slug: row.slug,
        title: row.title,
        date: row.date,
        showDate: row.show_date,
        description: row.description,
        featured: row.featured,
        cover: cover ?? base?.cover ?? "",
        coverLarge: cover ?? base?.coverLarge ?? "",
        coverPath: row.cover_path,
        fromFile: base?.fromFile ?? false,
        fileLink: base?.fileLink ?? "",
      });
    }
    render();
  });
}
