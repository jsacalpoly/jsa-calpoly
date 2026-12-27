import type { SupabaseClient } from "@supabase/supabase-js";
import { createPublisher, focusPanel, shrink, slugify } from "./admin-shared";

// The Projects editor on the admin page. The projects themselves are written as files in the site; the rows in the
// `project_details` table sit on top of them (changed text, a new photo or order, a paused or removed project, a new
// project). Only admins can change any of it (see supabase/schema.sql). src/pages/admin.astro passes in the projects
// from the site files and holds the markup this fills in. The Projects and home pages are built from these edits, so
// every save asks for the site to be rebuilt.

type Type = "program" | "major" | "regular";
type Accent = "coral" | "orange" | "pink" | "green";
type Project = {
  slug: string;
  title: string;
  type: Type;
  order: number;
  status: "active" | "paused";
  accent: Accent;
  subtitleJp: string; // program: the Japanese title
  eyebrow: string; // program: the small label above the title
  note: string; // program: the handwritten line
  tag: string; // major project: the headline in the popup
  description: string;
  schedule: string;
  detail: string;
  leads: string[];
  facts: { label: string; value: string }[]; // the label and value rows in the popup
  ctaLabel: string;
  ctaHref: string;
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
  subtitle_jp: string | null;
  eyebrow: string | null;
  note: string | null;
  tag: string | null;
  description: string;
  schedule: string | null;
  detail: string | null;
  leads: string[];
  facts: { label: string; value: string }[];
  cta_label: string | null;
  cta_href: string | null;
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

  // ---------- Saving ----------

  const rowOf = (project: Project, status: Row["status"] = project.status): Row & { updated_at: string } => ({
    slug: project.slug,
    title: project.title,
    type: project.type,
    sort_order: project.order,
    status,
    accent: project.accent,
    subtitle_jp: project.subtitleJp || null,
    eyebrow: project.eyebrow || null,
    note: project.note || null,
    tag: project.tag || null,
    description: project.description,
    schedule: project.schedule || null,
    detail: project.detail || null,
    leads: project.leads,
    facts: project.facts,
    cta_label: project.ctaLabel || null,
    cta_href: project.ctaHref || null,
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
        const when = $("[data-when]", row);
        when.textContent = project.schedule || "—";
        when.classList.toggle("proj__when--none", !project.schedule);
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
  const titleJpEl = $<HTMLInputElement>("[data-p-title-jp]", form);
  const eyebrowEl = $<HTMLInputElement>("[data-p-eyebrow]", form);
  const noteEl = $<HTMLInputElement>("[data-p-note]", form);
  const tagEl = $<HTMLInputElement>("[data-p-tag]", form);
  const descriptionEl = $<HTMLTextAreaElement>("[data-p-description]", form);
  const descriptionField = $("[data-p-description-field]", form);
  const leadsField = $("[data-p-leads-field]", form);
  const ctaOn = $<HTMLButtonElement>("[data-p-cta-on]", form);
  const ctaFields = $("[data-p-cta-fields]", form);
  const ctaUrl = $("[data-p-cta-url]", form);
  const ctaButtons = form.querySelectorAll<HTMLButtonElement>("[data-p-cta-to]");
  const factsEl = $("[data-p-facts]", form);
  const factTemplate = $<HTMLTemplateElement>("[data-fact-template]");
  const typePick = $("[data-p-typepick]", form);
  const scheduleEl = $<HTMLInputElement>("[data-p-schedule]", form);
  const detailEl = $<HTMLInputElement>("[data-p-detail]", form);
  const leadsEl = $("[data-p-leads]", form);
  const leadInput = $<HTMLInputElement>("[data-p-lead-input]", form);
  const photoImg = $<HTMLImageElement>("[data-p-photo-preview]", form);
  const photoFile = $<HTMLInputElement>("[data-p-photo-file]", form);
  const photoLabel = $("[data-p-photo-label]", form);
  const ctaLabelEl = $<HTMLInputElement>("[data-p-cta-label]", form);
  const ctaHrefEl = $<HTMLInputElement>("[data-p-cta-href]", form);

  // The popup button: off means no button; "the GroupMe" means no link is stored (the site uses the GroupMe link).
  let ctaTo: "groupme" | "link" = "groupme";
  const showCta = () => {
    ctaFields.hidden = ctaOn.getAttribute("aria-checked") !== "true";
    ctaUrl.hidden = ctaTo !== "link";
    ctaButtons.forEach((button) => button.setAttribute("aria-current", String(button.dataset.pCtaTo === ctaTo)));
  };
  ctaOn.addEventListener("click", () => {
    ctaOn.setAttribute("aria-checked", String(ctaOn.getAttribute("aria-checked") !== "true"));
    showCta();
  });
  ctaButtons.forEach((button) =>
    button.addEventListener("click", () => {
      ctaTo = button.dataset.pCtaTo as "groupme" | "link";
      showCta();
    }),
  );
  // What the button is, as the site will have it.
  const readCta = () => {
    const on = ctaOn.getAttribute("aria-checked") === "true";
    return { label: on ? ctaLabelEl.value.trim() : "", href: on && ctaTo === "link" ? ctaHrefEl.value.trim() : "" };
  };
  const activeEl = $<HTMLButtonElement>("[data-p-active]", form);
  const removeButton = $<HTMLButtonElement>("[data-p-remove]", form);
  const formError = $("[data-p-error]", form);
  const typeButtons = form.querySelectorAll<HTMLButtonElement>("[data-p-type]");
  const accentButtons = form.querySelectorAll<HTMLButtonElement>("[data-p-accent]");

  let current: Project | null = null; // null while adding a new project
  let type: Type = "regular";
  let accent: Accent = "coral";
  let leads: string[] = [];
  let pendingPhoto: File | null = null;
  let previewUrl = "";
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const showFormError = (message: string) => {
    formError.textContent = message;
    formError.hidden = message === "";
  };

  activeEl.addEventListener("click", () =>
    activeEl.setAttribute("aria-checked", String(activeEl.getAttribute("aria-checked") !== "true")),
  );

  // Each kind of project shows different things on the Projects page, so the panel shows only what that kind uses and
  // groups it by where it appears. The description and the leads sit in different groups depending on the kind.
  const slot = (name: string) => $(`[data-slot="${name}"]`, form);
  const layout = (kind: Type) => {
    form.querySelectorAll<HTMLElement>("[data-for]").forEach((el) => {
      el.hidden = !el.dataset.for!.split(" ").includes(kind);
    });
    slot("card-description").append(descriptionField);
    slot(kind === "major" ? "popup-leads" : "card-leads").append(leadsField);
  };

  const pick = (buttons: NodeListOf<HTMLButtonElement>, attr: string, value: string, pressed = "aria-current") =>
    buttons.forEach((button) => button.setAttribute(pressed, String(button.getAttribute(attr) === value)));
  typeButtons.forEach((button) =>
    button.addEventListener("click", () => {
      type = button.dataset.pType as Type;
      pick(typeButtons, "data-p-type", type);
      layout(type);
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

  // Text boxes grow to fit what is typed, so nothing is cut off. Enter does not add a line (except in the description).
  const grow = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  };
  const growAll = () => form.querySelectorAll<HTMLTextAreaElement>("[data-grow]").forEach(grow);
  form.addEventListener("input", (event) => {
    if ((event.target as HTMLElement).matches("[data-grow]")) grow(event.target as HTMLTextAreaElement);
  });
  form.addEventListener("keydown", (event) => {
    const target = event.target as HTMLElement;
    if (event.key === "Enter" && target.matches("[data-grow]:not([data-p-description])")) event.preventDefault();
  });

  const addFact = (label = "", value = "") => {
    if (factsEl.children.length >= 8) return;
    const row = (factTemplate.content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
    $<HTMLTextAreaElement>("[data-fact-label]", row).value = label;
    $<HTMLTextAreaElement>("[data-fact-value]", row).value = value;
    $("[data-fact-remove]", row).addEventListener("click", () => row.remove());
    factsEl.append(row);
    growAll();
  };
  $("[data-p-fact-add]", form).addEventListener("click", () => addFact());

  // ---------- The preview ----------

  const pv = $("[data-pv]");
  const pvBody = $("[data-pv-body]");
  const make = (tag: string, className: string, text = "") => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };

  const openPreview = () => {
    const title = titleEl.value.trim() || "Untitled";
    const description = descriptionEl.value.trim();
    const lead = leads.length > 0 ? leads.join(" & ") : "";
    const photo = pendingPhoto ? previewUrl : (current?.photoLarge ?? "");
    const schedule = scheduleEl.value.trim();
    const headline =
      type === "regular"
        ? schedule
        : tagEl.value.trim() || (type === "major" ? "Major project · open to everyone" : "");
    const scope = make("div", "pv__scope");
    scope.dataset.accent = type === "program" ? "coral" : accent;

    const image = (src: string) => {
      const img = document.createElement("img");
      img.alt = "";
      if (src) img.src = src;
      return img;
    };
    const named = (cls: string, withLead: boolean) => {
      const name = make("h3", cls, title);
      if (type === "program" && titleJpEl.value.trim()) name.append(make("span", "pv__jp", titleJpEl.value.trim()));
      if (withLead && lead) name.append(make("span", "pv__lead", `led by ${lead}`));
      return name;
    };

    // The card, or the banner for the program
    scope.append(
      make("p", "pv__label", type === "program" ? "The banner on the Projects page" : "The card on the Projects page"),
    );
    const card = make("div", "pv__card");
    const cardBody = make("div", "pv__body");
    if (type === "program" && eyebrowEl.value.trim()) cardBody.append(make("p", "pv__tag", eyebrowEl.value.trim()));
    if (type === "regular" && schedule) cardBody.append(make("p", "pv__tag", schedule));
    cardBody.append(named("pv__name", false));
    if (type === "regular") {
      const line = [detailEl.value.trim(), lead ? `Led by ${lead}` : ""].filter(Boolean).join(" · ");
      if (line) cardBody.append(make("p", "pv__text", line));
    } else {
      cardBody.append(make("p", "pv__text", description));
    }
    if (type === "program" && noteEl.value.trim()) cardBody.append(make("p", "pv__note-hand", noteEl.value.trim()));
    card.append(image(photo), cardBody);
    scope.append(card);

    // The popup
    scope.append(make("p", "pv__label", "When someone opens it"));
    const paper = make("div", "pv__paper");
    const body = make("div", "pv__body");
    body.append(named("pv__name", true));
    if (headline) body.append(make("p", "pv__tag", headline));
    const text = make("div", "pv__text");
    (description || "")
      .split(/\n\s*\n/)
      .filter(Boolean)
      .forEach((part) => text.append(make("p", "", part)));
    body.append(text);
    const facts = [...factsEl.children]
      .map((row) => ({
        label: $<HTMLTextAreaElement>("[data-fact-label]", row as HTMLElement).value.trim(),
        value: $<HTMLTextAreaElement>("[data-fact-value]", row as HTMLElement).value.trim(),
      }))
      .filter((fact) => fact.label && fact.value);
    if (facts.length > 0) {
      const list = make("dl", "pv__facts");
      facts.forEach((fact) => list.append(make("dt", "", fact.label), make("dd", "", fact.value)));
      body.append(list);
    }
    if (readCta().label) body.append(make("span", "pv__cta", `${readCta().label} →`));
    paper.append(image(photo), body);
    scope.append(paper);

    pvBody.replaceChildren(scope);
    pv.hidden = false;
  };
  $("[data-p-preview-open]", form).addEventListener("click", openPreview);
  const closePreview = () => (pv.hidden = true);
  $("[data-pv-close]", pv).addEventListener("click", closePreview);
  pv.addEventListener("click", (event) => {
    if (event.target === pv) closePreview();
  });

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
    const kinds = { program: "program", major: "major project", regular: "regular project" };
    type = project?.type ?? "regular";
    $("[data-proj-heading]").textContent = project ? `Edit ${kinds[type]}` : "Add a project";
    titleEl.value = project?.title ?? "";
    accent = project?.accent ?? "coral";
    pick(typeButtons, "data-p-type", type);
    // A new project picks its kind first; an existing one keeps its kind. There is only one program.
    typePick.hidden = Boolean(project);
    const hasProgram = [...projects.values()].some((item) => item.type === "program");
    form.querySelector<HTMLElement>('[data-p-type="program"]')!.hidden = hasProgram;
    layout(type);
    titleJpEl.value = project?.subtitleJp ?? "";
    eyebrowEl.value = project?.eyebrow ?? "";
    noteEl.value = project?.note ?? "";
    tagEl.value = project?.tag ?? "";
    pick(accentButtons, "data-p-accent", accent, "aria-pressed");
    descriptionEl.value = project?.description ?? "";
    scheduleEl.value = project?.schedule ?? "";
    detailEl.value = project?.detail ?? "";
    leads = [...(project?.leads ?? [])];
    factsEl.replaceChildren();
    (project?.facts ?? []).forEach((fact) => addFact(fact.label, fact.value));
    leadInput.value = "";
    drawLeads();
    // With no photo yet the box stays a plain gray block (an empty src would show a broken-image icon).
    if (project?.photoLarge) photoImg.src = project.photoLarge;
    else photoImg.removeAttribute("src");
    photoLabel.textContent = project ? "Replace photo" : "Choose photo";
    ctaLabelEl.value = project?.ctaLabel ?? "";
    ctaHrefEl.value = project?.ctaHref ?? "";
    ctaOn.setAttribute("aria-checked", String(Boolean(project?.ctaLabel)));
    ctaTo = project?.ctaHref ? "link" : "groupme";
    showCta();
    activeEl.setAttribute("aria-checked", String((project?.status ?? "active") === "active"));
    removeButton.hidden = !project;
    showFormError("");
    drawer.hidden = false;
    backdrop.hidden = false;
    growAll();
    focusPanel(drawer, titleEl);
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
    if (event.key !== "Escape") return;
    if (!pv.hidden) closePreview();
    else if (!drawer.hidden) closeDrawer();
  });
  removeButton.addEventListener("click", () => current && void removeProject(current));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    addLead(); // a name typed but not yet confirmed with Enter

    const title = titleEl.value.trim();
    if (!title) return showFormError("Give the project a title.");
    if (!descriptionEl.value.trim()) return showFormError("Add a short description.");
    const { label: ctaLabel, href: ctaHref } = readCta();
    if (ctaOn.getAttribute("aria-checked") === "true" && !ctaLabel)
      return showFormError("Add the button text, or turn the button off.");
    if (ctaOn.getAttribute("aria-checked") === "true" && ctaTo === "link" && !ctaHref)
      return showFormError("Paste the link the button opens, or choose the GroupMe.");
    if (ctaHref) {
      try {
        if (new URL(ctaHref).protocol !== "https:") throw new Error();
      } catch {
        return showFormError("The button link has to start with https://");
      }
      if (!ctaLabel) return showFormError("Add the button text, or clear the link.");
    }
    const facts = [...factsEl.children].map((row) => ({
      label: $<HTMLTextAreaElement>("[data-fact-label]", row as HTMLElement).value.trim(),
      value: $<HTMLTextAreaElement>("[data-fact-value]", row as HTMLElement).value.trim(),
    }));
    if (facts.some((fact) => Boolean(fact.label) !== Boolean(fact.value))) {
      return showFormError("Each detail row needs both a label and a value. Fill it in or remove it.");
    }
    const keptFacts = facts.filter((fact) => fact.label);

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
      status: activeEl.getAttribute("aria-checked") === "true" ? "active" : "paused",
      accent: type === "program" ? (current?.accent ?? "coral") : accent,
      // Only what this kind of project shows is edited; the rest stays as it was.
      subtitleJp: type === "program" ? titleJpEl.value.trim() : (current?.subtitleJp ?? ""),
      eyebrow: type === "program" ? eyebrowEl.value.trim() : (current?.eyebrow ?? ""),
      note: type === "program" ? noteEl.value.trim() : (current?.note ?? ""),
      tag: type !== "regular" ? tagEl.value.trim() : (current?.tag ?? ""),
      description: descriptionEl.value.trim(),
      schedule: type === "regular" ? scheduleEl.value.trim() : (current?.schedule ?? ""),
      detail: type === "regular" ? detailEl.value.trim() : (current?.detail ?? ""),
      leads: type === "program" ? (current?.leads ?? []) : [...leads],
      facts: keptFacts,
      ctaLabel,
      ctaHref,
      photo: photoPath ? photoUrl(photoPath) : (current?.photo ?? ""),
      photoLarge: photoPath ? photoUrl(photoPath) : (current?.photoLarge ?? ""),
      photoPath,
      fromFile: current?.fromFile ?? false,
    };

    const saved = await save([next]);
    if (saved.error) {
      console.error("Saving the project failed:", saved.error);
      const { code = "", message = "" } = saved.error as { code?: string; message?: string };
      // The usual causes, in plain words (the full error is in the browser console).
      if (code === "PGRST205" || code === "42P01") {
        return fail("The projects table isn’t set up yet. Run section 17 of supabase/schema.sql in Supabase.");
      }
      if (code === "PGRST204" || code === "42703") {
        return fail("The projects table is out of date. Run the latest section 17 of supabase/schema.sql in Supabase.");
      }
      if (code === "42501") return fail("Your account isn’t allowed to edit projects. Sign in as an admin.");
      return fail(`Couldn’t save that (${message || "unknown error"}). Please try again.`);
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
          subtitleJp: row.subtitle_jp ?? "",
          eyebrow: row.eyebrow ?? "",
          note: row.note ?? "",
          tag: row.tag ?? "",
          facts: row.facts ?? [],
          description: row.description,
          schedule: row.schedule ?? "",
          detail: row.detail ?? "",
          leads: row.leads,
          ctaLabel: row.cta_label ?? "",
          ctaHref: row.cta_href ?? "",
          photo: photo ?? base?.photo ?? "",
          photoLarge: photo ?? base?.photoLarge ?? "",
          photoPath: row.photo_path,
          fromFile: base?.fromFile ?? false,
        });
      }
      render();
    });
}
