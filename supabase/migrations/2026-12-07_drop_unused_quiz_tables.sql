-- topics, questions, quiz_attempts and review_schedule were made in the dashboard for a quiz /
-- spaced-repetition feature that was never built (the app uses flashcards instead). No code uses
-- them and they were never in schema.sql.
-- Run once in the Supabase SQL Editor. This permanently deletes the tables and any rows in them.
--
-- Optional: see how many rows each one holds before deleting (run this part on its own first):
--   select 'topics' as t, count(*) from public.topics
--   union all select 'questions', count(*) from public.questions
--   union all select 'quiz_attempts', count(*) from public.quiz_attempts
--   union all select 'review_schedule', count(*) from public.review_schedule;

-- Children first, so nothing else gets dropped along with them (no cascade).
begin;
drop table if exists public.review_schedule;
drop table if exists public.quiz_attempts;
drop table if exists public.questions;
drop table if exists public.topics;
commit;
