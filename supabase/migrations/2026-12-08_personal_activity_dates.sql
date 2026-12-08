-- Personal activities are now picked on a day of the coming week and can be one-time.
-- recurring = true: repeats every week on `day` (the weekday of `date`), like before.
-- recurring = false: happens once, on `date`.
-- Existing activities keep their `day` text and stay recurring.
-- Run once in the Supabase SQL Editor, before using the new Day / Repeats fields.
alter table public.personal_activities add column if not exists date date;
alter table public.personal_activities add column if not exists recurring boolean not null default true;
