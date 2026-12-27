# Updating the content

Most yearly updates are edits to files in `src/content/`, not page code.

**Example: adding a board member** (`src/content/boards/2026-2027.json`)

```json
{
  "year": "2026-2027",
  "members": [
    {
      "name": "Lorraina Uyeno",
      "role": "President",
      "tier": "executive",
      "photo": "../../assets/board/lorraina-uyeno.png"
    }
  ]
}
```

**Example: adding a photo event** (`src/content/events/pismo-2026.md`)

```markdown
---
title: "Pismo!"
date: 2026-11-07
cover: ../../assets/events/pismo-2026.jpg
---

this weekend jsa took a trip down to pismo beach!!
```

**Editing the calendar without code.** Sign in as an admin and open **Admin → Editing → Calendar**. **Add event** opens a side panel. **When** holds the date and a "Repeats every week" checkbox (tick it to also pick the last week it happens, or leave it open-ended). **Details** holds the start time, an optional end time, and the place. Cards on the Calendar page sit higher or lower in their day column by start time (9 AM at the top, 9 PM at the bottom). Then pick a look, and optionally "Feature in Coming up" (a ticket at the top of the Calendar page, which can stay without a date until it is decided). **Edit**, **Hide** and **Delete** are on each row (**Hide** keeps an upcoming event in the admin list but takes it off the Calendar page and the `/links` ticket until you press **Show**), and **Past** shows events that are over; tick several there (or the top box for all) and use **Delete selected** to clear them together. The events are rows in the Supabase `calendar_events` table, not files. The Calendar page and the `/links` ticket are built with a copy of the table and ask Supabase again when they open, so an edit shows up right away, with no rebuild.

**Setting up the calendar table (one time).** In the Supabase **SQL Editor**, run sections 14, 15 and 16 of `supabase/schema.sql` (15 adds the start and end time columns, 16 the hide switch; saving from the admin fails until it is run), then `supabase/calendar-events-import.sql` to add the events that used to be files. Do this before the site is built with this change: a build that can't read the table stops on purpose, so the live site keeps its old calendar.

**Editing albums without code.** Sign in as an admin and open **Admin → Editing → Albums**. There you can add an album (with a cover photo), change its title, date, description, cover, Google Photos link or featured spot, or remove it. Links are private and save right away. The rest is stored in Supabase and shows on the Photos page about a minute after you save, because the admin page rebuilds the site for you (one-time setup below). Albums written as files in `src/content/events` still work; an edit made on the admin page sits on top of the file, and removing one only hides it.

**Publishing album edits (one-time setup).** The Photos page is built from the album edits, so saving one has to rebuild the site. The admin page does that through a small Supabase function, `supabase/functions/publish-site`, which asks Cloudflare to build. It only works for signed-in admins.

1. Cloudflare: Workers & Pages → the site → **Settings → Builds → Deploy hooks** → create a hook for the `main` branch and copy its URL. Treat it like a password.
2. Supabase: **Edge Functions → Deploy a new function** (via the editor), name it `publish-site`, paste in `supabase/functions/publish-site/index.ts`, deploy.
3. Supabase: **Edge Functions → Secrets**, add `DEPLOY_HOOK_URL` with the URL from step 1.

Until this is set up, album edits still save, and show on the Photos page after the next normal publish.

**Google Calendar sync (one-time setup).** Members can add a JSA Google Calendar from the Calendar page, and it follows the admin page: saving, hiding or deleting an event updates it. It only goes one way, so add and edit events on the admin page, never in Google Calendar. The Supabase function `supabase/functions/sync-calendar` does the copying.

1. Google Calendar, signed in as the club: create a calendar. In its **Settings and sharing**, tick **Make available to public** with **See all event details**, and copy the **Calendar ID** (under **Integrate calendar**).
2. [Google Cloud console](https://console.cloud.google.com/): create a project, enable the **Google Calendar API**, then under **IAM & Admin → Service Accounts** create a service account (it needs no roles) and add a **JSON key**. The key file works like a password.
3. Google Calendar: in the new calendar's sharing, add the service account's email address with **Make changes to events**.
4. Supabase: **Edge Functions → Deploy a new function** (via the editor), name it `sync-calendar`, add the files `index.ts`, `sync.ts` and `events.ts` from `supabase/functions/sync-calendar`, and deploy.
5. Supabase: **Edge Functions → Secrets**, add `GOOGLE_CALENDAR_ID` and `GOOGLE_SERVICE_ACCOUNT` (the whole contents of the key file). Then delete the downloaded file.
6. In the site's code, set `SYNC_FUNCTION` in `src/scripts/admin-shared.ts` to the name at the end of the function's URL, and `GOOGLE_CALENDAR_ID` in `src/data/googleCalendar.ts` to the Calendar ID. The button and the syncing both turn on once the ID is set.
7. Save any event on the admin page. That first save fills the calendar.

**Featured albums.** An album marked `featured: true` is shown in the open "Featured albums" row, so anyone can open it. Keep its public link in the file, and keep the row to 3-5 albums:

```markdown
album: https://photos.app.goo.gl/JeKWkxqGPSBRFiBp6 # only for featured albums
featured: true
```

**Approving a member.** When someone signs in for the first time they are _pending_ and cannot open the albums yet. Admins approve them on the admin page: sign in with the footer **Sign in** link, then open **Admin** in the footer (it only shows for admins). Under **Pending requests**, **Approve** lets them in and **Deny** removes the request. **Members** lists everyone who can open the albums, and **Admins** lists the people who can manage access. **Remove** takes a member's access away, and an admin can never demote the last admin.

**Making the first admin.** The first admin is set once by hand, because only an admin can make another admin. Sign in on the Photos page once, then run this in the Supabase **SQL Editor** with your own email:

```sql
update public.profiles set status = 'admin' where email = 'you@gmail.com';
```

**Example: adding a project** (`src/content/projects/jseigakan.md`)

A project is a card on the Projects page, and its popup. The front matter is the card; the text underneath is the longer description in the popup. `type` is `major` (a big paper card), `regular` (a small recurring meetup), or `program` (the featured Big-Little block). Set `status: paused` to keep a project in the files but off the page.

```markdown
---
title: Jseigakan
type: regular
order: 1
image: ../../assets/events/first-gen-meeting-2026.jpg
accent: orange # coral, orange, pink, or green
summary: JSA’s movie night. # one short sentence, used on the home page
schedule: Some Thursdays · 6:30–8 PM
detail: Bldg 52, Room 22
leads: [Noah]
facts: # the label and value rows in the popup
  - label: WHERE
    value: Building 52, Room 22
cta: # the popup button; leave out `href` to link the GroupMe
  label: Join the GroupMe for dates
---

Jseigakan is JSA’s movie night. It runs on some Thursdays, and the dates are posted on the GroupMe.
```

**Editing projects without code.** Sign in as an admin and open **Admin → Editing → Projects**. Projects are grouped as Program, Major and Regular. Drag the handle to reorder inside a group (or focus it and press the up and down arrow keys). **Add project** (pick Major or Regular first) and **Edit** open a side panel that fits the kind of project, split into **On the card** and **In the popup**. A regular project has color, when, where, leads and photo, then a description and optional button. A major project has color, description and photo, then an optional headline, leads and button. The program has its Japanese title, a small label, description, a handwritten line and photo, then an optional button. Each also has a "Show on the Projects page" switch (off pauses it: it stays in the list but is hidden from the site). **Delete** takes a project off the site for good. The files in `src/content/projects` stay as the starting point: an edit is saved as a row in the `project_details` table that sits on top of the file, and anything the panel does not show (such as the popup detail rows) stays as the file has it. The **home page is not changed** from the admin page: it keeps using the files. The Projects page is built with these edits, so a save asks Cloudflare to rebuild and goes live in about a minute.

**Setting up the projects table (one time).** In the Supabase **SQL Editor**, run section 17 of `supabase/schema.sql`. Until it is run, saving from the Projects tab fails, and the site is built from the files alone.

To show a project on the home page, give it a `homeOrder`. A popup opens from the card and has its own link, like `/projects#jseigakan`.

The weekend events and sports section is not a collection: it is written directly in `src/pages/projects.astro`, because it is about the whole club and nothing in it is clickable.

Put images in the matching folder under `src/assets/`. Astro resizes them automatically during the build.
