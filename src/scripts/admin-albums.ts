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
    const edit = row.querySelector<HTMLButtonElement>("[data-edit]")!;
    const inFile = fileLink(row) !== "";
    const linked = links.has(row.dataset.slug!);
    status.dataset.state = inFile ? "file" : linked ? "linked" : "missing";
    status.textContent = inFile ? "Linked in the site file" : linked ? "Linked" : "No link yet";
    // Featured albums get their link from the site file for now, so there is nothing to edit here.
    edit.hidden = inFile;
    edit.textContent = linked ? "Edit" : "Add link";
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

  // ---------- Editing one row ----------

  const closeForms = () =>
    rows.forEach((row) => {
      row.querySelector<HTMLElement>("[data-form]")!.hidden = true;
    });

  const showFormError = (row: HTMLElement, message: string) => {
    const el = row.querySelector<HTMLElement>("[data-form-error]")!;
    el.textContent = message;
    el.hidden = message === "";
  };

  const openForm = (row: HTMLElement) => {
    closeForms();
    rows.forEach((other) => showFormError(other, ""));
    const form = row.querySelector<HTMLFormElement>("[data-form]")!;
    const input = form.querySelector<HTMLInputElement>("[data-input]")!;
    input.value = links.get(row.dataset.slug!) ?? "";
    form.querySelector<HTMLElement>("[data-remove]")!.hidden = !links.has(row.dataset.slug!);
    form.hidden = false;
    input.focus();
  };

  // Runs one change at a time. The database has the last word; a refused change shows its message in the row.
  const save = async (
    row: HTMLElement,
    work: () => PromiseLike<{ error: { message: string } | null }>,
    after: () => void,
  ) => {
    if (busy) return;
    busy = true;
    row.querySelectorAll("button").forEach((button) => (button.disabled = true));
    showFormError(row, "");
    const { error } = await work();
    row.querySelectorAll("button").forEach((button) => (button.disabled = false));
    busy = false;
    if (error) {
      showFormError(row, "Couldn’t save that. Please try again.");
      return;
    }
    after();
    closeForms();
    drawRow(row);
    render();
  };

  rows.forEach((row) => {
    const slug = row.dataset.slug!;
    const form = row.querySelector<HTMLFormElement>("[data-form]")!;
    const input = form.querySelector<HTMLInputElement>("[data-input]")!;

    row.querySelector("[data-edit]")!.addEventListener("click", () => openForm(row));
    form.querySelector("[data-cancel]")!.addEventListener("click", closeForms);

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      let url: URL;
      try {
        url = new URL(input.value.trim());
      } catch {
        return showFormError(row, "That doesn’t look like a link.");
      }
      if (url.protocol !== "https:") return showFormError(row, "The link has to start with https://");
      void save(
        row,
        () => client.from("albums").upsert({ slug, url: url.href }),
        () => links.set(slug, url.href),
      );
    });

    form.querySelector("[data-remove]")!.addEventListener("click", () => {
      void save(
        row,
        () => client.from("albums").delete().eq("slug", slug),
        () => links.delete(slug),
      );
    });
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
