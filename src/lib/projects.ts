import { getCollection, render, type CollectionEntry } from "astro:content";
import type { ImageMetadata } from "astro";
import type { Accent } from "../utils/projects";

// The projects for the Projects page and the home page. They are written as files in src/content/projects, and an admin
// can change them from /admin: the rows in the Supabase `project_details` table sit on top of the files (changed text,
// a new photo, a new order, a paused or removed project, or a whole new project). The table is public to read, so the
// site gets it while it is built. If Supabase can't be reached, the site is simply built from the files.

export type ProjectType = "program" | "major" | "regular";

export type Project = {
  id: string;
  type: ProjectType;
  /** Sort order within its type, lowest first. */
  order: number;
  /** Paused projects are left off the pages. */
  status: "active" | "paused";
  accent: Accent;
  title: string;
  summary: string;
  /** The longer card text on the Projects page. */
  blurb?: string;
  tag?: string;
  schedule?: string;
  detail?: string;
  leads: string[];
  facts: { label: string; value: string }[];
  cta?: { label: string; href?: string };
  homeOrder?: number;
  jpTitle: boolean;
  subtitleJp?: string;
  eyebrow?: string;
  note?: string;
  /** From the site files, or the address of a photo uploaded from the admin page. */
  image: ImageMetadata | string;
  imageFocus?: string;
  photoTilt: number;
  paperTilt: number;
  offset: number;
  entry?: CollectionEntry<"projects">;
  /** Popup text edited on the admin page. Without it the file's own Markdown is used. */
  text?: string;
};

type Row = {
  slug: string;
  title: string;
  type: ProjectType;
  sort_order: number;
  status: "active" | "paused" | "removed";
  accent: Accent;
  subtitle_jp: string | null;
  eyebrow: string | null;
  note: string | null;
  tag: string | null;
  facts: { label: string; value: string }[] | null;
  description: string;
  schedule: string | null;
  detail: string | null;
  leads: string[];
  cta_label: string | null;
  cta_href: string | null;
  photo_path: string | null;
};

const loadRows = async (): Promise<Row[]> => {
  const base = import.meta.env.PUBLIC_SUPABASE_URL;
  const key = import.meta.env.PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!base || !key) return [];
  try {
    const response = await fetch(`${base}/rest/v1/project_details?select=*`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (!response.ok) throw new Error(String(response.status));
    return (await response.json()) as Row[];
  } catch (error) {
    console.warn("Project edits could not be loaded, building the Projects page from the site files.", error);
    return [];
  }
};

/** Every project that has not been removed, paused ones included (the pages leave those out). `edits: false` is for the
 *  home page, which stays as the site files have it and ignores what is edited on the admin page. */
export async function getProjects({ edits = true } = {}): Promise<Project[]> {
  const files = await getCollection("projects");
  const rows = new Map((edits ? await loadRows() : []).map((row) => [row.slug, row]));
  const photoUrl = (path: string) =>
    `${import.meta.env.PUBLIC_SUPABASE_URL}/storage/v1/object/public/project-photos/${path}`;

  const fromRow = (row: Row, entry?: CollectionEntry<"projects">): Project | null => {
    const image = row.photo_path ? photoUrl(row.photo_path) : entry?.data.image;
    if (row.status === "removed" || !image) return null;
    return {
      id: row.slug,
      type: row.type,
      order: row.sort_order,
      status: row.status,
      accent: row.accent,
      title: row.title,
      summary: row.description,
      blurb: row.description || undefined,
      tag: row.tag ?? undefined,
      schedule: row.schedule ?? undefined,
      detail: row.detail ?? undefined,
      leads: row.leads,
      facts: row.facts ?? [],
      cta: row.cta_label ? { label: row.cta_label, href: row.cta_href ?? undefined } : undefined,
      homeOrder: entry?.data.homeOrder,
      jpTitle: entry?.data.jpTitle ?? false,
      subtitleJp: row.subtitle_jp ?? undefined,
      eyebrow: row.eyebrow ?? undefined,
      note: row.note ?? undefined,
      image,
      imageFocus: entry?.data.imageFocus,
      photoTilt: entry?.data.photoTilt ?? 0,
      paperTilt: entry?.data.paperTilt ?? 0,
      offset: entry?.data.offset ?? 0,
      entry,
      text: row.description || undefined,
    };
  };

  const projects: Project[] = [];
  for (const entry of files) {
    const row = rows.get(entry.id);
    rows.delete(entry.id);
    if (row) {
      const project = fromRow(row, entry);
      if (project) projects.push(project);
      continue;
    }
    const d = entry.data;
    projects.push({
      id: entry.id,
      type: d.type,
      order: d.order,
      status: d.status,
      accent: d.accent,
      title: d.title,
      summary: d.summary,
      blurb: d.blurb,
      tag: d.tag,
      schedule: d.schedule,
      detail: d.detail,
      leads: d.leads,
      facts: d.facts,
      cta: d.cta,
      homeOrder: d.homeOrder,
      jpTitle: d.jpTitle,
      subtitleJp: d.subtitleJp,
      eyebrow: d.eyebrow,
      note: d.note,
      image: d.image,
      imageFocus: d.imageFocus,
      photoTilt: d.photoTilt,
      paperTilt: d.paperTilt,
      offset: d.offset,
      entry,
    });
  }
  // What is left in the table are projects added from the admin page.
  for (const row of rows.values()) {
    const project = fromRow(row);
    if (project) projects.push(project);
  }
  return projects;
}

/** The active projects of one kind, in their order. */
export const activeOf = (projects: Project[], type: ProjectType) =>
  projects.filter((project) => project.status === "active" && project.type === type).sort((a, b) => a.order - b.order);

/** The popup text: the edited description, or the file's own Markdown. */
export async function projectBody(project: Project) {
  if (project.text !== undefined || !project.entry) return { Content: undefined, text: project.text ?? "" };
  const { Content } = await render(project.entry);
  return { Content, text: undefined };
}
