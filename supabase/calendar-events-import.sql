-- One-time import of the calendar events that used to be files in src/content/calendar.
-- Run it in the Supabase SQL Editor after section 14 of schema.sql. Running it twice adds the events twice,
-- so it only inserts when the table is empty.

insert into public.calendar_events (title, preset, date, end_date, time, place, repeat_weekly, featured)
select * from (values
  ('Gen Meeting!',      'gen-meeting',   date '2026-09-23', date '2026-11-18', '7:00 PM',        'Baker 107',     true,  false),
  ('Gen Meeting!',      'gen-meeting',   date '2026-12-02', null::date,        '7:00 PM',        'Baker 107',     true,  false),
  ('JSEigakan',         'jseigakan',     date '2026-11-12', null::date,        '6:30 – 8 PM',    null,            false, false),
  ('Beach Day',         'weekend-event', date '2026-11-14', null::date,        '12 – 3 PM',      'Pismo',         false, false),
  ('Volleyball',        'sports',        date '2026-11-15', null::date,        '5:30 & 6:30 PM', null,            false, false),
  ('Fishbowl',          'fishbowl',      date '2026-11-16', null::date,        '3 – 6 PM',       null,            false, false),
  ('Thanksgiving Break','break',         date '2026-11-21', date '2026-11-29', 'NO EVENTS',      'Sat 21 – Sun 29', false, false),
  ('Winter Formal',     'special-event', null::date,        null::date,        null,             null,            false, true)
) as v(title, preset, date, end_date, time, place, repeat_weekly, featured)
where not exists (select 1 from public.calendar_events);
