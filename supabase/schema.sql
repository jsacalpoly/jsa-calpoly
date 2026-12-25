-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again; every statement checks whether it already exists.

-- 1. One profile per person who signs in with Google ------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text,
  -- pending: signed in, waiting for a board member to approve
  -- approved: can open every album
  -- admin: approved, and can approve other people
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'admin')),
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- 2. Create the profile automatically the first time someone signs in --------

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 3. Helper checks used by the access rules ----------------------------------
-- security definer lets the rules look at profiles without recursing into themselves.

create or replace function public.is_approved()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and status in ('approved', 'admin')
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and status = 'admin'
  );
$$;

-- 4. Who can see and change profiles -----------------------------------------

drop policy if exists "Read your own profile" on public.profiles;
create policy "Read your own profile"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()));

drop policy if exists "Admins read every profile" on public.profiles;
create policy "Admins read every profile"
  on public.profiles for select
  to authenticated
  using (public.is_admin());

drop policy if exists "Admins update profiles" on public.profiles;
create policy "Admins update profiles"
  on public.profiles for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- 5. Album links, only readable by approved people --------------------------
-- slug matches the file name of the event in src/content/events (no .md).

create table if not exists public.albums (
  slug text primary key,
  url text not null
);

alter table public.albums enable row level security;

drop policy if exists "Approved members read album links" on public.albums;
create policy "Approved members read album links"
  on public.albums for select
  to authenticated
  using (public.is_approved());

-- 6. Let signed-in people reach the tables -----------------------------------
-- Newer Supabase projects do not open new tables to the API by default. The access rules above still decide
-- which rows each person can see; visitors who are not signed in get no access at all.

grant select on public.albums to authenticated;
grant select on public.profiles to authenticated;
grant update (status) on public.profiles to authenticated;

-- 7. Asking for access again -------------------------------------------------
-- Creates your own profile (as pending) if it is missing. This covers people who signed in before these tables
-- existed, and people whose request an admin removed with "Deny".

create or replace function public.ensure_profile()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  select u.id, u.email, coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name')
  from auth.users u
  where u.id = (select auth.uid())
  on conflict (id) do nothing;
end;
$$;

revoke execute on function public.ensure_profile() from public, anon;
grant execute on function public.ensure_profile() to authenticated;

-- 8. Admins can remove a request ---------------------------------------------

drop policy if exists "Admins delete profiles" on public.profiles;
create policy "Admins delete profiles"
  on public.profiles for delete
  to authenticated
  using (public.is_admin());

grant delete on public.profiles to authenticated;

-- 9. There must always be at least one admin ---------------------------------

create or replace function public.keep_one_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'admin' and (tg_op = 'DELETE' or new.status <> 'admin') then
    if not exists (select 1 from public.profiles where status = 'admin' and id <> old.id) then
      raise exception 'There must always be at least one admin.';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists keep_one_admin on public.profiles;
create trigger keep_one_admin
  before update or delete on public.profiles
  for each row execute function public.keep_one_admin();

-- 10. First and last name, entered by the person after their first Google sign-in --------------------------------
-- Done through a function (not a direct update) so nobody can use it to touch their own status.

alter table public.profiles add column if not exists first_name text;
alter table public.profiles add column if not exists last_name text;

create or replace function public.set_my_name(first text, last text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  f text := btrim(coalesce(first, ''));
  l text := btrim(coalesce(last, ''));
begin
  if f = '' or l = '' or length(f) > 60 or length(l) > 60 then
    raise exception 'Enter a first and last name.';
  end if;
  update public.profiles
  set first_name = f, last_name = l, full_name = f || ' ' || l
  where id = (select auth.uid());
end;
$$;

revoke execute on function public.set_my_name(text, text) from public, anon;
grant execute on function public.set_my_name(text, text) to authenticated;

-- 11. Admins who can never be demoted or removed -----------------------------
-- Set by hand in the SQL Editor (the site cannot change it), e.g.:
--   update public.profiles set locked_admin = true where email = 'you@gmail.com';
-- To unlock someone, set it back to false in the SQL Editor, then demote them.

alter table public.profiles add column if not exists locked_admin boolean not null default false;

create or replace function public.keep_one_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.locked_admin then
    -- The lock itself can only be changed from the SQL Editor (not from the API), never through the site.
    if tg_op = 'UPDATE' and new.locked_admin is distinct from old.locked_admin and session_user in ('postgres', 'supabase_admin') then
      return new;
    end if;
    if tg_op = 'DELETE' or new.status <> 'admin' or new.locked_admin is distinct from old.locked_admin then
      raise exception 'This admin is locked and cannot be demoted or removed.';
    end if;
  end if;
  if old.status = 'admin' and (tg_op = 'DELETE' or new.status <> 'admin') then
    if not exists (select 1 from public.profiles where status = 'admin' and id <> old.id) then
      raise exception 'There must always be at least one admin.';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- 12. Admins manage the album links ------------------------------------------
-- Admins add, change and remove the Google Photos links from the admin page. Links must be https.

alter table public.albums drop constraint if exists albums_url_https;
alter table public.albums add constraint albums_url_https check (url ~* '^https://');

drop policy if exists "Admins add album links" on public.albums;
create policy "Admins add album links"
  on public.albums for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "Admins change album links" on public.albums;
create policy "Admins change album links"
  on public.albums for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Admins remove album links" on public.albums;
create policy "Admins remove album links"
  on public.albums for delete
  to authenticated
  using (public.is_admin());

grant insert, update, delete on public.albums to authenticated;


-- 13. Album details, edited from the admin page ------------------------------
-- The photo albums are written as files in the site, and these rows sit on top of them: an admin can change an album's
-- title, date, description, cover or featured spot, add a new album, or hide one. Anything not in this table stays
-- as the site file has it. Details are public (the Photos page shows them to everyone); only the Google Photos link
-- (section 5) is private. The Photos page reads this table when the site is built.

create table if not exists public.album_details (
  slug        text primary key check (slug ~ '^[a-z0-9-]{1,80}$'),
  title       text not null check (char_length(title) between 1 and 120),
  date        date not null,
  show_date   boolean not null default true,
  description text not null default '' check (char_length(description) <= 1000),
  featured    boolean not null default false,
  hidden      boolean not null default false,  -- an album that comes from a site file is hidden instead of deleted
  cover_path  text check (cover_path is null or char_length(cover_path) <= 200),  -- file in the album-covers bucket
  updated_at  timestamptz not null default now()
);

alter table public.album_details enable row level security;

drop policy if exists "Anyone can read album details" on public.album_details;
create policy "Anyone can read album details"
  on public.album_details for select
  to anon, authenticated
  using (true);

drop policy if exists "Admins add album details" on public.album_details;
create policy "Admins add album details"
  on public.album_details for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "Admins change album details" on public.album_details;
create policy "Admins change album details"
  on public.album_details for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Admins remove album details" on public.album_details;
create policy "Admins remove album details"
  on public.album_details for delete
  to authenticated
  using (public.is_admin());

grant select on public.album_details to anon, authenticated;
grant insert, update, delete on public.album_details to authenticated;

-- Cover photos live in a public bucket (anyone can see a cover, only admins can upload or remove one).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('album-covers', 'album-covers', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "Admins upload album covers" on storage.objects;
create policy "Admins upload album covers"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'album-covers' and public.is_admin());

drop policy if exists "Admins replace album covers" on storage.objects;
create policy "Admins replace album covers"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'album-covers' and public.is_admin())
  with check (bucket_id = 'album-covers' and public.is_admin());

drop policy if exists "Admins remove album covers" on storage.objects;
create policy "Admins remove album covers"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'album-covers' and public.is_admin());

-- 14. Calendar events, edited from the admin page -----------------------------
-- The events on the Calendar page (and the "next up" ticket on /links). Everyone can read them, only admins can change
-- them. The pages are built with a copy of these rows and then refresh from this table in the browser, so an edit
-- shows up right away.
--   repeat_weekly  shows on date's weekday every week; end_date is then the last day it happens (empty = forever)
--   end_date       otherwise, the last day of an event that runs over several days
--   featured       adds a ticket to "Coming up"; a featured event may leave the date empty until it is decided

create table if not exists public.calendar_events (
  id            uuid primary key default gen_random_uuid(),
  title         text not null check (char_length(title) between 1 and 120),
  preset        text not null check (preset in (
                  'gen-meeting', 'fishbowl', 'sports', 'weekend-event', 'special-event',
                  'matcha-run', 'cookbook', 'jseigakan', 'break', 'other')),
  date          date,
  end_date      date,
  time          text check (time is null or char_length(time) <= 40),
  place         text check (place is null or char_length(place) <= 80),
  repeat_weekly boolean not null default false,
  featured      boolean not null default false,
  updated_at    timestamptz not null default now(),
  check (date is not null or featured),
  check (end_date is null or date is null or end_date >= date)
);

alter table public.calendar_events enable row level security;

drop policy if exists "Anyone can read calendar events" on public.calendar_events;
create policy "Anyone can read calendar events"
  on public.calendar_events for select
  to anon, authenticated
  using (true);

drop policy if exists "Admins add calendar events" on public.calendar_events;
create policy "Admins add calendar events"
  on public.calendar_events for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "Admins change calendar events" on public.calendar_events;
create policy "Admins change calendar events"
  on public.calendar_events for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Admins remove calendar events" on public.calendar_events;
create policy "Admins remove calendar events"
  on public.calendar_events for delete
  to authenticated
  using (public.is_admin());

grant select on public.calendar_events to anon, authenticated;
grant insert, update, delete on public.calendar_events to authenticated;

-- 15. Start and end times for calendar events ----------------------------------
-- A time is now a start (and an optional end), so a card can sit in its column by the time of day. The old free text
-- `time` stays for a break's "NO EVENTS" and for anything not converted below. Run this once after section 14.

alter table public.calendar_events add column if not exists start_time time;
alter table public.calendar_events add column if not exists end_time time;

alter table public.calendar_events drop constraint if exists calendar_events_times_check;
alter table public.calendar_events add constraint calendar_events_times_check
  check (end_time is null or (start_time is not null and end_time > start_time));

-- Turn the times that were typed as text into start and end times.
update public.calendar_events set start_time = '19:00', time = null where start_time is null and time = '7:00 PM';
update public.calendar_events set start_time = '18:30', end_time = '20:00', time = null where start_time is null and time = '6:30 – 8 PM';
update public.calendar_events set start_time = '12:00', end_time = '15:00', time = null where start_time is null and time = '12 – 3 PM';
update public.calendar_events set start_time = '15:00', end_time = '18:00', time = null where start_time is null and time = '3 – 6 PM';
update public.calendar_events set start_time = '17:30', end_time = '19:30', time = null where start_time is null and time = '5:30 & 6:30 PM';

-- 16. Hiding an event ------------------------------------------------------------
-- A hidden event stays in the admin list but is left off the Calendar page and the /links ticket, so it can be brought
-- back later without typing it in again. Run this once after section 15.

alter table public.calendar_events add column if not exists hidden boolean not null default false;

-- 17. Projects, edited from the admin page -------------------------------------
-- The projects are written as files in src/content/projects, and these rows sit on top of them, like the album
-- details in section 13: an admin can change a project's text, color, photo and order, add a new one,
-- pause one, or remove one. Anything not in this table stays as the site file has it (the popup's detail rows, for
-- one). Details are public (the Projects page shows them); the page reads this table when the site is built, and the
-- admin page asks for a rebuild after every save. The home page is not edited here: it stays as the files have it.
--   status  paused = kept here but left off the site; removed = a project from a site file that was deleted

create table if not exists public.project_details (
  slug        text primary key check (slug ~ '^[a-z0-9-]{1,80}$'),
  title       text not null check (char_length(title) between 1 and 120),
  type        text not null check (type in ('program', 'major', 'regular')),
  sort_order  integer not null default 0,
  status      text not null default 'active' check (status in ('active', 'paused', 'removed')),
  accent      text not null check (accent in ('coral', 'orange', 'pink', 'green')),
  subtitle_jp text check (subtitle_jp is null or char_length(subtitle_jp) <= 40),  -- program: the Japanese title
  eyebrow     text check (eyebrow is null or char_length(eyebrow) <= 60),  -- program: the small label above the title
  note        text check (note is null or char_length(note) <= 80),  -- program: the handwritten line
  facts       jsonb not null default '[]' check (jsonb_typeof(facts) = 'array' and jsonb_array_length(facts) <= 8),  -- the label and value rows in the popup, like CONTACT / Kai
  tag         text check (tag is null or char_length(tag) <= 120),  -- major project: the headline in the popup
  description text not null default '' check (char_length(description) <= 1000),  -- on the card and in the popup
  schedule    text check (schedule is null or char_length(schedule) <= 120),
  detail      text check (detail is null or char_length(detail) <= 120),
  leads       text[] not null default '{}' check (cardinality(leads) <= 10),
  cta_label   text check (cta_label is null or char_length(cta_label) <= 60),
  cta_href    text check (cta_href is null or cta_href ~* '^https://'),
  photo_path  text check (photo_path is null or char_length(photo_path) <= 200),  -- file in the project-photos bucket
  updated_at  timestamptz not null default now()
);

-- If an earlier version of this section was run, bring the table up to date (these do nothing on a fresh table).
alter table public.project_details add column if not exists subtitle_jp text check (subtitle_jp is null or char_length(subtitle_jp) <= 40);
alter table public.project_details add column if not exists eyebrow text check (eyebrow is null or char_length(eyebrow) <= 60);
alter table public.project_details add column if not exists note text check (note is null or char_length(note) <= 80);
alter table public.project_details add column if not exists tag text check (tag is null or char_length(tag) <= 120);
alter table public.project_details add column if not exists facts jsonb not null default '[]'
  check (jsonb_typeof(facts) = 'array' and jsonb_array_length(facts) <= 8);
alter table public.project_details drop column if exists summary;
alter table public.project_details drop column if exists blurb;
alter table public.project_details drop column if exists home_order;

alter table public.project_details enable row level security;

drop policy if exists "Anyone can read project details" on public.project_details;
create policy "Anyone can read project details"
  on public.project_details for select
  to anon, authenticated
  using (true);

drop policy if exists "Admins add project details" on public.project_details;
create policy "Admins add project details"
  on public.project_details for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "Admins change project details" on public.project_details;
create policy "Admins change project details"
  on public.project_details for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Admins remove project details" on public.project_details;
create policy "Admins remove project details"
  on public.project_details for delete
  to authenticated
  using (public.is_admin());

grant select on public.project_details to anon, authenticated;
grant insert, update, delete on public.project_details to authenticated;

-- Project photos live in a public bucket (anyone can see one, only admins can upload or remove one).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('project-photos', 'project-photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "Admins upload project photos" on storage.objects;
create policy "Admins upload project photos"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'project-photos' and public.is_admin());

drop policy if exists "Admins replace project photos" on storage.objects;
create policy "Admins replace project photos"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'project-photos' and public.is_admin())
  with check (bucket_id = 'project-photos' and public.is_admin());

drop policy if exists "Admins remove project photos" on storage.objects;
create policy "Admins remove project photos"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'project-photos' and public.is_admin());
