import { getCollection, render, type CollectionEntry } from "astro:content";
import type { ImageMetadata } from "astro";

// The photo albums for the Photos page. They are written as files in src/content/events, and an admin can change them
// from /admin: the rows in the Supabase `album_details` table sit on top of the files (a changed title or description,
// a hidden album, a new album with an uploaded cover). The table is public to read, so the site gets it while it is
// built. If Supabase can't be reached, the site is simply built from the files.

export type Album = {
  id: string;
  data: {
    title: string;
    date: Date;
    showDate: boolean;
    featured: boolean;
    /** A link written in the site file. Private albums leave this out; their link is fetched after sign-in. */
    album?: string;
    /** Cover from the site files. */
    cover?: ImageMetadata;
    /** Cover uploaded from the admin page. */
    coverUrl?: string;
  };
  entry?: CollectionEntry<"events">;
  /** Description edited on the admin page. Without it the file's own text is used. */
  text?: string;
};

type Row = {
  slug: string;
  title: string;
  date: string;
  show_date: boolean;
  description: string;
  featured: boolean;
  hidden: boolean;
  cover_path: string | null;
};

const loadRows = async (): Promise<Row[]> => {
  const base = import.meta.env.PUBLIC_SUPABASE_URL;
  const key = import.meta.env.PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!base || !key) return [];
  try {
    const response = await fetch(`${base}/rest/v1/album_details?select=*`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (!response.ok) throw new Error(String(response.status));
    return (await response.json()) as Row[];
  } catch (error) {
    console.warn("Album edits could not be loaded, building the Photos page from the site files.", error);
    return [];
  }
};

export async function getAlbums(): Promise<Album[]> {
  const files = await getCollection("events");
  const rows = new Map((await loadRows()).map((row) => [row.slug, row]));
  const coverUrl = (path: string) =>
    `${import.meta.env.PUBLIC_SUPABASE_URL}/storage/v1/object/public/album-covers/${path}`;

  const albums: Album[] = [];
  for (const entry of files) {
    const row = rows.get(entry.id);
    rows.delete(entry.id);
    if (row?.hidden) continue;
    albums.push({
      id: entry.id,
      entry,
      data: {
        title: row?.title ?? entry.data.title,
        date: row ? new Date(`${row.date}T00:00:00Z`) : entry.data.date,
        showDate: row?.show_date ?? entry.data.showDate,
        featured: row?.featured ?? entry.data.featured,
        album: entry.data.album,
        cover: entry.data.cover,
        coverUrl: row?.cover_path ? coverUrl(row.cover_path) : undefined,
      },
      text: row?.description,
    });
  }
  // What is left in the table are albums added from the admin page.
  for (const row of rows.values()) {
    if (row.hidden || !row.cover_path) continue;
    albums.push({
      id: row.slug,
      data: {
        title: row.title,
        date: new Date(`${row.date}T00:00:00Z`),
        showDate: row.show_date,
        featured: row.featured,
        coverUrl: coverUrl(row.cover_path),
      },
      text: row.description,
    });
  }
  return albums;
}

/** The text on the back of a polaroid: either the edited description or the file's own Markdown. */
export async function albumBody(album: Album) {
  if (album.text !== undefined || !album.entry) return { Content: undefined, text: album.text ?? "" };
  const { Content } = await render(album.entry);
  return { Content, text: undefined };
}
