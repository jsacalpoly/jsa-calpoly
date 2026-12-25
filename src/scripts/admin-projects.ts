import type { SupabaseClient } from "@supabase/supabase-js";
import { createPublisher, shrink, slugify } from "./admin-shared";

// The Projects editor on the admin page. The projects themselves are written as files in the site; the rows in the
// `project_details` table sit on top of them (changed text, a new photo or order, a paused or removed project, a new
// project). Only admins can change any of it (see supabase/schema.sql). src/pages/admin.astro passes in the projects
// from the site files and holds the markup this fills in. The Projects and home pages are built from these edits, so
// every save asks for the site to be rebuilt.

type Type = "program" | "major" | "regular";
type Accent = "coral" | "orange" | "pink" | "green";
type Fact = { label: string; value: string };

type Project = {
  slug: string;
  title: string;
  type: Type;
  order: number;
  status: "active" | "paused";
  accent: Accent;
  summary: string;
  blurb: string;
  description: string;
  tag: string;
  schedule: string;
  detail: string;
  leads: string[];
  facts: Fact[];
  ctaLabel: string;
  ctaHref: string;
  homeOrder: number | null;
  photo: string; // small picture for the list
  photoLarge: string; // bigger picture for the side panel
  photoPath: string | null; // file in the project-photos bucket, when the photo was uploaded here
  fromFile: boolean; // written in a site file, so it can be removed from the site but not deleted
};

type Row = {
  slug: string;
  title: string;
  type: Type;
  sort_order: number;
  status: "active" | "paused" | "removed";
  accent: Accent;
  summary: string;
  description: string;
  blurb: string;
  tag: string | null;
  schedule: string | null;
  detail: string | null;
  leads: string[];
  facts: Fact[];
  cta_label: string | null;
  cta_href: string | null;
  home_order: number | null;
  photo_path: string | null;
};

type Outcome = PromiseLike<{ error: { message: string } | null }>;

const BUCKET = "project-photos";
const TYPES: { type: Type; heading: string }[] = [
  { type: "program", heading: "Program" },
  { type: "major", heading: "Major projects" },
  { type: "regular", heading: "Regular projects" },
];

export function initProjects(client: SupabaseClient) {
  const $ = <T extends HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T>(selector)!;

  const list = $("[data-proj-rows]");
  const template = $<HTMLTemplateElement>("[data-proj-template]");
  const groupTemplate = $<HTMLTemplateElement>("[data-proj-group-template]");
  const leadTemplate = $<HTMLTemplateElement>("[data-lead-template]");
  const factTemplate = $<HTMLTemplateElement>("[data-fact-template]");
  const emptyEl = $("[data-proj-empty]");
  const countEl = $("[data-proj-count]");
  const pageError = $("[data-error]");

  const projects = new Map<string, Project>();
  let busy = false;

  const publishSoon = createPublisher(client, $("[data-proj-publish]"));
  const photoUrl = (path: string) => client.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;

  for (const item of JSON.parse($("#project-data").textContent ?? "[]") as Omit<Project, "photoPath" | "fromFile">[]) {
    projects.set(item.slug, { ...item, photoPath: null, fromFile: true });
  }

  const inGroup = (type: Type) =>
    [...projects.values()]
      .filter((project) => project.type === type)
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  const nextHomeOrder = () => Math.max(0, ...[...projects.values()].map((project) => project.homeOrder ?? 0)) + 1;

  // ---------- Saving ----------

  const rowOf = (project: Project, status: Row["status"] = project.status): Row & { updated_at: string } => ({
    slug: project.slug,
    title: project.title,
    type: project.type,
    sort_order: project.order,
    status,
    accent: project.accent,
    summary: project.summary,
    description: project.description,
    blurb: project.blurb,
    tag: project.tag || null,
    schedule: project.schedule || null,
    detail: project.detail || null,
    leads: project.leads,
    facts: project.facts,
    cta_label: project.ctaLabel || null,
    cta_href: project.ctaHref || null,
    home_order: project.homeOrder,
    photo_path: project.photoPath,
    updated_at: new Date().toISOString(),
  });

  const save = (items: Project[]): Outcome => client.from("project_details").upsert(items.map((item) => rowOf(item)));

  const showPageError = (message: string) => {
    pageError.textContent = message;
    pageError.hidden = false;
  };

  // ---------- The list ----------

  let dragging: Project | null = null;
  let focusHandle = "";

  const render = () => {
    list.replaceChildren();
    let paused = 0;
    for (const { type, heading } of TYPES) {
      const group = inGroup(type);
      if (group.length === 0) continue;
      const head = (groupTemplate.content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
      head.textContent = heading;
      list.append(head);

      group.forEach((project, index) => {
        if (project.status === "paused") paused += 1;
        const row = (template.content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
        row.dataset.slug = project.slug;
        row.classList.toggle("proj--paused", project.status === "paused");
        $("[data-order]", row).textContent = String(index + 1);
        $<HTMLImageElement>("[data-thumb]", row).src = project.photo;
        $("[data-title]", row).textContent = project.title;
        $("[data-when]", row).textContent = project.schedule || "—";
        const home = $("[data-home]", row);
        home.textContent = project.homeOrder ? `Shown #${project.homeOrder}` : "Not shown";
        home.dataset.shown = String(Boolean(project.homeOrder));
        const status = $("[data-status]", row);
        status.textContent = project.status === "paused" ? "Paused" : "Active";
        status.dataset.state = project.status;

        $("[data-open]", row).addEventListener("click", () => openDrawer(project));
        $("[data-edit]", row).addEventListener("click", () => openDrawer(project));
        $("[data-delete]", row).addEventListener("click", () => void removeProject(project));

        // Reordering: drag the handle, or focus it and press the up and down arrow keys.
        const handle = $<HTMLButtonElement>("[data-handle]", row);
        handle.addEventListener("mousedown", () => (row.draggable = true));
        handle.addEventListener("keydown", (event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          const slugs = group.map((item) => item.slug);
          const to = index + (event.key === "ArrowUp" ? -1 : 1);
          if (to < 0 || to >= slugs.length) return;
          slugs.splice(to, 0, ...slugs.splice(index, 1));
          focusHandle = project.slug;
          void reorder(type, slugs);
        });
        row.addEventListener("dragstart", (event) => {
          dragging = project;
          row.classList.add("proj--dragging");
          event.dataTransfer?.setData("text/plain", project.slug);
        });
        row.addEventListener("dragend", () => {
          dragging = null;
          row.draggable = false;
          list
            .querySelectorAll(".proj--dragging, .proj--over")
            .forEach((el) => el.classList.remove("proj--dragging", "proj--over"));
        });
        row.addEventListener("dragover", (event) => {
          if (!dragging || dragging.type !== type || dragging.slug === project.slug) return;
          event.preventDefault();
          row.classList.add("proj--over");
        });
        row.addEventListener("dragleave", () => row.classList.remove("proj--over"));
        row.addEventListener("drop", (event) => {
          event.preventDefault();
          row.classList.remove("proj--over");
          if (!dragging || dragging.type !== type || dragging.slug === project.slug) return;
          const slugs = group.map((item) => item.slug).filter((slug) => slug !== dragging!.slug);
          slugs.splice(slugs.indexOf(project.slug), 0, dragging.slug);
          void reorder(type, slugs);
        });
        list.append(row);
      });
    }
    emptyEl.hidden = projects.size > 0;
    countEl.textContent = `${projects.size} projects${paused ? ` · ${paused} paused` : ""}`;
    if (focusHandle) {
      list.querySelector<HTMLElement>(`[data-slug="${focusHandle}"] [data-handle]`)?.focus();
      focusHandle = "";
    }
  };

  const reorder = async (type: Type, slugs: string[]) => {
    if (busy) return;
    const before = new Map([...projects].map(([slug, project]) => [slug, { ...project }]));
    const changed: Project[] = [];
    slugs.forEach((slug, index) => {
      const project = projects.get(slug)!;
      if (project.order !== index + 1) {
        project.order = index + 1;
        changed.push(project);
      }
    });
    if (changed.length === 0) return;
    render();
    busy = true;
    pageError.hidden = true;
    const { error } = await save(changed);
    busy = false;
    if (error) {
      console.error("Saving the project order failed:", error);
      projects.clear();
      before.forEach((project, slug) => projects.set(slug, project));
      render();
      showPageError("Couldn’t save the new order. Please try again.");
      return;
    }
    publishSoon();
  };

  const removeProject = async (project: Project) => {
    if (busy || !confirm(`Delete “${project.title}”? It will disappear from the site.`)) return;
    busy = true;
    pageError.hidden = true;
    // A project from a site file can only be marked removed; one added here is deleted.
    const { error } = project.fromFile
      ? await client.from("project_details").upsert(rowOf(project, "removed"))
      : await client.from("project_details").delete().eq("slug", project.slug);
    busy = false;
    if (error) {
      console.error("Deleting the project failed:", error);
      showPageError("Couldn’t delete that. Please try again.");
      return;
    }
    projects.delete(project.slug);
    closeDrawer();
    render();
    publishSoon();
  };

  // ---------- The side panel ----------

  const drawer = $("[data-proj-drawer]");
  const backdrop = $("[data-proj-backdrop]");
  const form = $<HTMLFormElement>("[data-proj-form]");
  const titleEl = $<HTMLInputElement>("[data-p-title]", form);
  const summaryEl = $<HTMLInputElement>("[data-p-summary]", form);
  const blurbEl = $<HTMLTextAreaElement>("[data-p-blurb]", form);
  const descriptionEl = $<HTMLTextAreaElement>("[data-p-description]", form);
  const tagEl = $<HTMLInputElement>("[data-p-tag]", form);
  const scheduleEl = $<HTMLInputElement>("[data-p-schedule]", form);
  const detailEl = $<HTMLInputElement>("[data-p-detail]", form);
  const leadsEl = $("[data-p-leads]", form);
  const leadInput = $<HTMLInputElement>("[data-p-lead-input]", form);
  const factsEl = $("[data-p-facts]", form);
  const photoImg = $<HTMLImageElement>("[data-p-photo-preview]", form);
  const photoFile = $<HTMLInputElement>("[data-p-photo-file]", form);
  const photoLabel = $("[data-p-photo-label]", form);
  const ctaLabelEl = $<HTMLInputElement>("[data-p-cta-label]", form);
  const ctaHrefEl = $<HTMLInputElement>("[data-p-cta-href]", form);
  const homeEl = $<HTMLButtonElement>("[data-p-home]", form);
  const homeHint = $("[data-p-home-hint]", form);
  const removeButton = $<HTMLButtonElement>("[data-p-remove]", form);
  const formError = $("[data-p-error]", form);
  const typeButtons = form.querySelectorAll<HTMLButtonElement>("[data-p-type]");
  const statusButtons = form.querySelectorAll<HTMLButtonElement>("[data-p-status]");
  const accentButtons = form.querySelectorAll<HTMLButtonElement>("[data-p-accent]");

  let current: Project | null = null; // null while adding a new project
  let type: Type = "regular";
  let status: Project["status"] = "active";
  let accent: Accent = "coral";
  let leads: string[] = [];
  let pendingPhoto: File | null = null;
  let previewUrl = "";
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const showFormError = (message: string) => {
    formError.textContent = message;
    formError.hidden = message === "";
  };

  const setSwitch = (on: boolean) => homeEl.setAttribute("aria-checked", String(on));
  const isOn = () => homeEl.getAttribute("aria-checked") === "true";
  const showHomeHint = () => {
    const order = isOn() ? (current?.homeOrder ?? nextHomeOrder()) : null;
    homeHint.textContent = order ? `Home page order: #${order}` : "Not on the home page.";
  };
  homeEl.addEventListener("click", () => {
    setSwitch(!isOn());
    showHomeHint();
  });

  const pick = (buttons: NodeListOf<HTMLButtonElement>, attr: string, value: string, pressed = "aria-current") =>
    buttons.forEach((button) => button.setAttribute(pressed, String(button.getAttribute(attr) === value)));
  typeButtons.forEach((button) =>
    button.addEventListener("click", () => {
      type = button.dataset.pType as Type;
      pick(typeButtons, "data-p-type", type);
    }),
  );
  statusButtons.forEach((button) =>
    button.addEventListener("click", () => {
      status = button.dataset.pStatus as Project["status"];
      pick(statusButtons, "data-p-status", status);
    }),
  );
  accentButtons.forEach((button) =>
    button.addEventListener("click", () => {
      accent = button.dataset.pAccent as Accent;
      pick(accentButtons, "data-p-accent", accent, "aria-pressed");
    }),
  );

  const drawLeads = () => {
    leadsEl.querySelectorAll(".leads__chip").forEach((chip) => chip.remove());
    leads.forEach((name, index) => {
      const chip = (leadTemplate.content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
      $("[data-name]", chip).textContent = name;
      $("[data-remove]", chip).addEventListener("click", () => {
        leads.splice(index, 1);
        drawLeads();
      });
      leadsEl.insertBefore(chip, leadInput);
    });
  };
  const addLead = () => {
    const name = leadInput.value.trim();
    if (name && !leads.includes(name) && leads.length < 10) leads.push(name);
    leadInput.value = "";
    drawLeads();
  };
  leadInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      addLead();
    }
  });
  leadInput.addEventListener("blur", addLead);

  const addFactRow = (fact: Fact = { label: "", value: "" }) => {
    const row = (factTemplate.content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
    $<HTMLInputElement>("[data-label]", row).value = fact.label;
    $<HTMLInputElement>("[data-value]", row).value = fact.value;
    $("[data-remove]", row).addEventListener("click", () => row.remove());
    factsEl.append(row);
  };
  $("[data-p-fact-add]", form).addEventListener("click", () => {
    if (factsEl.children.length < 10) addFactRow();
  });
  const readFacts = (): Fact[] =>
    [...factsEl.children]
      .map((row) => ({
        label: $<HTMLInputElement>("[data-label]", row as HTMLElement).value.trim(),
        value: $<HTMLInputElement>("[data-value]", row as HTMLElement).value.trim(),
      }))
      .filter((fact) => fact.label && fact.value);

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

  const openDrawer = (project: Project | null) => {
    clearTimeout(closeTimer);
    delete drawer.dataset.closing;
    delete backdrop.dataset.closing;
    current = project;
    pendingPhoto = null;
    photoFile.value = "";
    $("[data-proj-heading]").textContent = project ? "Edit project" : "Add a project";
    titleEl.value = project?.title ?? "";
    type = project?.type ?? "regular";
    status = project?.status ?? "active";
    accent = project?.accent ?? "coral";
    pick(typeButtons, "data-p-type", type);
    pick(statusButtons, "data-p-status", status);
    pick(accentButtons, "data-p-accent", accent, "aria-pressed");
    summaryEl.value = project?.summary ?? "";
    blurbEl.value = project?.blurb ?? "";
    descriptionEl.value = project?.description ?? "";
    tagEl.value = project?.tag ?? "";
    scheduleEl.value = project?.schedule ?? "";
    detailEl.value = project?.detail ?? "";
    leads = [...(project?.leads ?? [])];
    leadInput.value = "";
    drawLeads();
    factsEl.replaceChildren();
    (project?.facts ?? []).forEach((fact) => addFactRow(fact));
    // With no photo yet the box stays a plain gray block (an empty src would show a broken-image icon).
    if (project?.photoLarge) photoImg.src = project.photoLarge;
    else photoImg.removeAttribute("src");
    photoLabel.textContent = project ? "Replace photo" : "Choose photo";
    ctaLabelEl.value = project?.ctaLabel ?? "";
    ctaHrefEl.value = project?.ctaHref ?? "";
    setSwitch(Boolean(project?.homeOrder));
    showHomeHint();
    removeButton.hidden = !project;
    showFormError("");
    drawer.hidden = false;
    backdrop.hidden = false;
    titleEl.focus();
  };

  photoFile.addEventListener("change", () => {
    pendingPhoto = photoFile.files?.[0] ?? null;
    if (!pendingPhoto) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(pendingPhoto);
    photoImg.src = previewUrl;
  });

  $<HTMLButtonElement>("[data-proj-add]").addEventListener("click", () => openDrawer(null));
  drawer.querySelectorAll("[data-proj-close]").forEach((button) => button.addEventListener("click", closeDrawer));
  backdrop.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !drawer.hidden) closeDrawer();
  });
  removeButton.addEventListener("click", () => current && void removeProject(current));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    addLead(); // a name typed but not yet confirmed with Enter

    const title = titleEl.value.trim();
    if (!title) return showFormError("Give the project a title.");
    if (!summaryEl.value.trim()) return showFormError("Add a one-line summary.");
    const ctaLabel = ctaLabelEl.value.trim();
    const ctaHref = ctaHrefEl.value.trim();
    if (ctaHref) {
      try {
        if (new URL(ctaHref).protocol !== "https:") throw new Error();
      } catch {
        return showFormError("The button link has to start with https://");
      }
      if (!ctaLabel) return showFormError("Add the button text, or clear the link.");
    }
    if (type === "program") {
      const other = [...projects.values()].find((item) => item.type === "program" && item.slug !== current?.slug);
      if (other) return showFormError(`“${other.title}” is already the program. There can only be one.`);
    }
    if (!current && !pendingPhoto) return showFormError("Choose a photo.");

    let slug = current?.slug ?? "";
    if (!current) {
      const base = slugify(title) || "project";
      slug = base;
      for (let n = 2; projects.has(slug); n += 1) slug = `${base}-${n}`;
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

    let photoPath = current?.photoPath ?? null;
    if (pendingPhoto) {
      try {
        const path = `${slug}-${Date.now()}.jpg`;
        const { error } = await client.storage
          .from(BUCKET)
          .upload(path, await shrink(pendingPhoto), { contentType: "image/jpeg" });
        if (error) throw error;
        photoPath = path;
      } catch {
        return fail("Couldn’t upload that photo. Try a smaller JPG or PNG.");
      }
    }

    // A project that changes group goes to the end of the new one.
    const moved = !current || current.type !== type;
    const next: Project = {
      slug,
      title,
      type,
      order: moved ? Math.max(0, ...inGroup(type).map((item) => item.order)) + 1 : current!.order,
      status,
      accent,
      summary: summaryEl.value.trim(),
      blurb: blurbEl.value.trim(),
      description: descriptionEl.value.trim(),
      tag: tagEl.value.trim(),
      schedule: scheduleEl.value.trim(),
      detail: detailEl.value.trim(),
      leads: [...leads],
      facts: readFacts(),
      ctaLabel,
      ctaHref,
      homeOrder: isOn() ? (current?.homeOrder ?? nextHomeOrder()) : null,
      photo: photoPath ? photoUrl(photoPath) : (current?.photo ?? ""),
      photoLarge: photoPath ? photoUrl(photoPath) : (current?.photoLarge ?? ""),
      photoPath,
      fromFile: current?.fromFile ?? false,
    };

    const saved = await save([next]);
    if (saved.error) {
      console.error("Saving the project failed:", saved.error);
      return fail("Couldn’t save that. Please try again.");
    }
    busy = false;
    buttons.forEach((button) => (button.disabled = false));

    projects.set(slug, next);
    closeDrawer();
    render();
    publishSoon();
  });

  // ---------- Start ----------

  render();
  void client
    .from("project_details")
    .select("*")
    .then(({ data, error }) => {
      if (error) {
        console.error("Loading the project edits failed:", error);
        showPageError("Couldn’t load the project edits. Please refresh.");
        return;
      }
      for (const row of (data ?? []) as Row[]) {
        const base = projects.get(row.slug);
        if (row.status === "removed") {
          projects.delete(row.slug);
          continue;
        }
        const photo = row.photo_path ? photoUrl(row.photo_path) : null;
        projects.set(row.slug, {
          slug: row.slug,
          title: row.title,
          type: row.type,
          order: row.sort_order,
          status: row.status,
          accent: row.accent,
          summary: row.summary,
          blurb: row.blurb,
          description: row.description,
          tag: row.tag ?? "",
          schedule: row.schedule ?? "",
          detail: row.detail ?? "",
          leads: row.leads,
          facts: row.facts,
          ctaLabel: row.cta_label ?? "",
          ctaHref: row.cta_href ?? "",
          homeOrder: row.home_order,
          photo: photo ?? base?.photo ?? "",
          photoLarge: photo ?? base?.photoLarge ?? "",
          photoPath: row.photo_path,
          fromFile: base?.fromFile ?? false,
        });
      }
      render();
    });
}
