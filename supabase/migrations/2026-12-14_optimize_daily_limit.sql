-- Limit "Optimize with AI" to 3 runs per user in any 24 hours (each run is a paid AI call).
-- optimize_runs logs one row per run. Users can read their own rows (so the Schedule page can
-- show how many are left) but can't add, change or delete them: only the optimize-schedule
-- Edge Function writes here, with the service role key, through claim_optimize_run.
-- Run once in the Supabase SQL Editor, then redeploy optimize-schedule.
create table if not exists public.optimize_runs (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists optimize_runs_user_created on public.optimize_runs (user_id, created_at);

alter table public.optimize_runs enable row level security;
create policy "read own optimize runs" on public.optimize_runs
  for select using (auth.uid() = user_id);

-- Logs a run if the user has fewer than p_limit in the last 24 hours. The lock makes two
-- clicks at the same moment wait for each other, so they can't both slip under the limit.
-- Allowed: run_id is the new row (the function deletes it again if the AI call fails).
-- Not allowed: run_id is null and retry_at is when the next run frees up.
create or replace function public.claim_optimize_run(p_user uuid, p_limit int)
returns table (run_id bigint, used int, retry_at timestamptz)
language plpgsql
set search_path = public
as $$
declare
  recent int;
begin
  perform pg_advisory_xact_lock(hashtext('optimize_runs:' || p_user::text));

  select count(*) into recent
  from optimize_runs r
  where r.user_id = p_user and r.created_at > now() - interval '24 hours';

  if recent >= p_limit then
    return query
      select null::bigint, recent, r.created_at + interval '24 hours'
      from optimize_runs r
      where r.user_id = p_user and r.created_at > now() - interval '24 hours'
      order by r.created_at
      offset recent - p_limit
      limit 1;
    return;
  end if;

  insert into optimize_runs (user_id) values (p_user) returning id into run_id;
  used := recent + 1;
  retry_at := null;
  return next;
end;
$$;

-- Only the Edge Function (service role) may call it; Supabase grants functions to anon and
-- authenticated by default, so take that away explicitly.
revoke execute on function public.claim_optimize_run(uuid, int) from public, anon, authenticated;
grant execute on function public.claim_optimize_run(uuid, int) to service_role;
