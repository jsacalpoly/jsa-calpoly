-- One-time import of the calendar events that used to be files in src/content/calendar.
-- Run it in the Supabase SQL Editor after sections 14 and 15 of schema.sql. Running it twice adds the events twice,
-- so it only inserts when the table is empty.

insert into public.calendar_events (title, preset, date, end_date, start_time, end_time, time, place, repeat_weekly, featured)
select * from (values
  ('Gen Meeting!',      'gen-meeting',   date '2026-09-23', date '2026-11-18', time '19:00', null::time,   null,        'Baker 107',       true,  false),
  ('Gen Meeting!',      'gen-meeting',   date '2026-12-02', null::date,        time '19:00', null::time,   null,        'Baker 107',       true,  false),
  ('JSEigakan',         'jseigakan',     date '2026-11-12', null::date,        time '18:30', time '20:00', null,        null,              false, false),
  ('Beach Day',         'weekend-event', date '2026-11-14', null::date,        time '12:00', time '15:00', null,        'Pismo',           false, false),
  ('Volleyball',        'sports',        date '2026-11-15', null::date,        time '17:30', time '19:30', null,        null,              false, false),
  ('Fishbowl',          'fishbowl',      date '2026-11-16', null::date,        time '15:00', time '18:00', null,        null,              false, false),
  ('Thanksgiving Break','break',         date '2026-11-21', date '2026-11-29', null::time,   null::time,   'NO EVENTS', 'Sat 21 – Sun 29', false, false),
  ('Winter Formal',     'special-event', null::date,        null::date,        null::time,   null::time,   null,        null,              false, true)
) as v(title, preset, date, end_date, start_time, end_time, time, place, repeat_weekly, featured)
where not exists (select 1 from public.calendar_events);
