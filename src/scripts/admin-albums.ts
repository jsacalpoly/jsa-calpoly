import type { SupabaseClient } from "@supabase/supabase-js";

// The Albums list on the admin page: shows which albums have a Google Photos link and lets an admin add, change or
// remove it. The links live in the Supabase `albums` table, and only admins can change them (see supabase/schema.sql).
// The list of albums itself (titles, dates, covers) is drawn by src/pages/admin.astro.

type Filter = "all" | "missing";

export function initAlbums(client: SupabaseClient) {
  const rows = [...document.querySelectorAll<HTMLElement>("[data-album]")];
  const emptyEl = document.querySelector<HTMLElement>("[data-album-empty]")!;
  const countEl = document.querySelector<HTMLElement>("[data-album-count]")!;
  const searchEl = document.querySelector<HTMLInputElement>("[data-album-search]")!;
  const filterButtons = document.querySelectorAll<HTMLButtonElement>("[data-album-filter]");
  const pageError = document.querySelector<HTMLElement>("[data-error]")!;

  const links = new Map<string, string>(); // slug -> url, from the database
  let filter: Filter = "all";
  let busy = false;

  const fileLink = (row: HTMLElement) => row.dataset.fileLink ?? "";
  const hasLink = (row: HTMLElement) => links.has(row.dataset.slug!) || fileLink(row) !== "";

  // ---------- Drawing ----------

  const drawRow = (row: HTMLElement) => {
    const status = row.querySelector<HTMLElement>("[data-status]")!;
    const inFile = fileLink(row) !== "";
    const linked = links.has(row.dataset.slug!);
    status.dataset.state = inFile ? "file" : linked ? "linked" : "missing";
    status.textContent = inFile ? "Linked in the site file" : linked ? "Linked" : "No link yet";
  };

  const render = () => {
    const query = searchEl.value.trim().toLowerCase();
    let shown = 0;
    for (const row of rows) {
      const matches = !query || (row.dataset.title ?? "").includes(query);
      const visible = matches && (filter === "all" || !hasLink(row));
      row.hidden = !visible;
      if (visible) shown += 1;
    }
    emptyEl.hidden = shown > 0;
    const linked = rows.filter(hasLink).length;
    countEl.textContent = `${rows.length} albums · ${linked} linked`;
    filterButtons.forEach((button) =>
      button.setAttribute("aria-current", String(button.dataset.albumFilter === filter)),
    );
  };

  // ---------- The side panel ----------

  const drawer = document.querySelector<HTMLElement>("[data-drawer]")!;
  const backdrop = document.querySelector<HTMLElement>("[data-drawer-backdrop]")!;
  const form = drawer.querySelector<HTMLFormElement>("[data-form]")!;
  const input = form.querySelector<HTMLInputElement>("[data-input]")!;
  const removeButton = form.querySelector<HTMLButtonElement>("[data-remove]")!;
  const formError = form.querySelector<HTMLElement>("[data-form-error]")!;
  const fileNote = drawer.querySelector<HTMLElement>("[data-drawer-file]")!;
  let current: HTMLElement | null = null; // the album being edited

  const showFormError = (message: string) => {
    formError.textContent = message;
    formError.hidden = message === "";
  };

  const closeDrawer = () => {
    drawer.hidden = true;
    backdrop.hidden = true;
    current = null;
  };

  const openDrawer = (row: HTMLElement) => {
    current = row;
    const slug = row.dataset.slug!;
    const inFile = fileLink(row) !== "";
    drawer.querySelector<HTMLImageElement>("[data-drawer-photo]")!.src = row.dataset.cover ?? "";
    drawer.querySelector<HTMLElement>("[data-drawer-title]")!.textContent = row.dataset.name ?? "";
    drawer.querySelector<HTMLElement>("[data-drawer-meta]")!.textContent = row.dataset.date ?? "";
    input.value = links.get(slug) ?? "";
    removeButton.hidden = !links.has(slug);
    form.hidden = inFile;
    fileNote.hidden = !inFile;
    showFormError("");
    drawer.hidden = false;
    backdrop.hidden = false;
    if (!inFile) input.focus();
  };

  // Runs one change at a time. The database has the last word; a refused change shows its message in the panel.
  const save = async (work: () => PromiseLike<{ error: { message: string } | null }>, after: () => void) => {
    if (busy || !current) return;
    busy = true;
    const buttons = drawer.querySelectorAll("button");
    buttons.forEach((button) => (button.disabled = true));
    showFormError("");
    const { error } = await work();
    buttons.forEach((button) => (button.disabled = false));
    busy = false;
    if (error) {
      showFormError("Couldn’t save that. Please try again.");
      return;
    }
    const row = current;
    after();
    closeDrawer();
    drawRow(row);
    render();
  };

  rows.forEach((row) => row.querySelector("[data-open]")!.addEventListener("click", () => openDrawer(row)));
  drawer.querySelectorAll("[data-drawer-close]").forEach((button) => button.addEventListener("click", closeDrawer));
  backdrop.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !drawer.hidden) closeDrawer();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!current) return;
    const slug = current.dataset.slug!;
    let url: URL;
    try {
      url = new URL(input.value.trim());
    } catch {
      return showFormError("That doesn’t look like a link.");
    }
    if (url.protocol !== "https:") return showFormError("The link has to start with https://");
    void save(
      () => client.from("albums").upsert({ slug, url: url.href }),
      () => links.set(slug, url.href),
    );
  });

  removeButton.addEventListener("click", () => {
    if (!current) return;
    const slug = current.dataset.slug!;
    void save(
      () => client.from("albums").delete().eq("slug", slug),
      () => links.delete(slug),
    );
  });

  searchEl.addEventListener("input", render);
  filterButtons.forEach((button) =>
    button.addEventListener("click", () => {
      filter = button.dataset.albumFilter as Filter;
      render();
    }),
  );

  // ---------- Start ----------

  rows.forEach(drawRow);
  render();
  void client
    .from("albums")
    .select("slug, url")
    .then(({ data, error }) => {
      if (error) {
        pageError.textContent = "Couldn’t load the album links. Please refresh.";
        pageError.hidden = false;
        return;
      }
      for (const row of data ?? []) links.set(row.slug as string, row.url as string);
      rows.forEach(drawRow);
      render();
    });
}
