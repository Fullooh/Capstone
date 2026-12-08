-- End times for personal activities and workouts, so the Schedule page and the AI optimizer
-- know how long they last (they used to have only a start time and showed as 1 hour).
-- Optional: when it's empty the Schedule page still shows a 1-hour block.
-- Run once in the Supabase SQL Editor, before using the new End Time fields.
alter table public.personal_activities add column if not exists end_time time;
alter table public.workouts add column if not exists end_time time;
