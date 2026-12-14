//Brandon Jaramillo 10/21/26
//Supabase Edge Function: reads the logged-in user's data, asks an LLM (through OpenRouter)
// for an optimized weekly schedule, and returns it to the Schedule page.

import { createClient } from "jsr:@supabase/supabase-js@2";

const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const categories = ["class", "work", "workout", "personal", "study", "goal"];
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

// Assignments / work tasks due within this many days get one-time prep blocks,
// and those blocks must fall inside this window.
const planDays = 14;
// Overdue items older than this are probably abandoned, so leave them out.
const overdueDays = 7;
// Ask the AI a second time if more than this share of its blocks had to be dropped...
const maxDropShare = 0.25;
// ...but only if the first answer came back quickly enough that two calls fit in the
// Edge Function's time limit.
const retryCutoffMs = 60_000;
// Each user can optimize this many times in any 24 hours (see migrations/2026-12-14_optimize_daily_limit.sql).
const dailyLimit = 3;

// The page calls this straight from the browser, so CORS headers are needed.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// A block with `date` happens once: prep for the assignment or work task named by
// `assignment_id` / `work_task_id`, so the page can hide it once that item is done.
// Without `date`, the block repeats every week.
type Block = {
  day: string;
  start: string;
  end: string;
  title: string;
  category: string;
  date?: string;
  assignment_id?: string;
  work_task_id?: string;
};
type BlockedRange = { day: string; start: number; end: number };

// The AI refers to assignments / work tasks by short refs ("A1", "T2") instead of copying
// UUIDs, which models sometimes get wrong. This is what each ref points to.
type PrepTarget = { field: "assignment_id" | "work_task_id"; id: string; due: string };

// Why blocks were dropped, counted per reason and shown to the user as a warning.
type Dropped = { unreadable: number; bad_date: number; unlinked: number; blocked: number };
type Attempt = { summary: string; blocks: Block[]; dropped: Dropped; droppedTotal: number };

type PlanContext = {
  today: string;
  lastDay: string;
  targets: Map<string, PrepTarget>;
  blocked: BlockedRange[];
  // Lowercased names of weekly personal activities with a set time: fixed like classes.
  fixedPersonal: Set<string>;
};

// Date math on "YYYY-MM-DD" keys in UTC, so the server's own time zone never matters.
function parseDateKey(key: unknown): Date | null {
  if (typeof key !== "string" || !datePattern.test(key)) return null;
  const date = new Date(`${key}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === key ? date : null;
}
function addDaysKey(key: string, count: number) {
  const date = parseDateKey(key)!;
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
const weekdayOf = (key: string) => days[(parseDateKey(key)!.getUTCDay() + 6) % 7];
const daysBetween = (from: string, to: string) =>
  Math.round((parseDateKey(to)!.getTime() - parseDateKey(from)!.getTime()) / 86_400_000);

// e.g. "Friday 2026-11-20 (in 2 days)" so the AI doesn't have to do date math.
function describeDue(today: string, due: string) {
  const left = daysBetween(today, due);
  const when =
    left < 0 ? `${-left} day${left === -1 ? "" : "s"} overdue` : left === 0 ? "today" : left === 1 ? "tomorrow" : `in ${left} days`;
  return `${weekdayOf(due)} ${due} (${when})`;
}

const toHours = (time: string) => Number(time.slice(0, 2)) + Number(time.slice(3, 5)) / 60;
const toTime = (hour: number) => (hour >= 24 ? "23:59" : `${String(hour).padStart(2, "0")}:00`);

// Blocked hours are stored one row per hour; merge neighbors so the AI sees "Monday 22:00-23:59".
function mergeBlocked(rows: { day: string; hour: number }[]): BlockedRange[] {
  const ranges: BlockedRange[] = [];
  for (const day of days) {
    const hours = rows.filter((r) => r.day === day).map((r) => r.hour).sort((a, b) => a - b);
    for (const hour of hours) {
      const last = ranges.at(-1);
      if (last && last.day === day && last.end === hour) last.end = hour + 1;
      else ranges.push({ day, start: hour, end: hour + 1 });
    }
  }
  return ranges;
}

// Keep only blocks the Schedule page can draw and that follow the user's rules, so a sloppy
// AI answer can't break the grid. Counts why each other block was dropped.
// - A dated block must name a known assignment / work task ("for"), fall between today and
//   the end of the plan window on its own weekday, and not come after the item is due
//   (overdue items can be prepped any day in the window).
// - Weekly classes and work shifts are fixed by the user; anything else in a blocked hour
//   (including one-time work-task prep) is dropped.
function checkBlocks(raw: unknown, ctx: PlanContext): { blocks: Block[]; dropped: Dropped } {
  const blocks: Block[] = [];
  const dropped: Dropped = { unreadable: 0, bad_date: 0, unlinked: 0, blocked: 0 };
  if (!Array.isArray(raw)) return { blocks, dropped };

  for (const b of raw) {
    if (
      !b ||
      !days.includes(b.day) ||
      !timePattern.test(b.start) ||
      !timePattern.test(b.end) ||
      b.start >= b.end ||
      typeof b.title !== "string" ||
      !categories.includes(b.category)
    ) {
      dropped.unreadable++;
      continue;
    }
    const block: Block = { day: b.day, start: b.start, end: b.end, title: b.title, category: b.category };

    if (b.date != null) {
      const target = typeof b.for === "string" ? ctx.targets.get(b.for) : undefined;
      if (!target) {
        dropped.unlinked++;
        continue;
      }
      const overdue = target.due < ctx.today;
      if (
        parseDateKey(b.date) === null ||
        b.date < ctx.today ||
        b.date > ctx.lastDay ||
        weekdayOf(b.date) !== b.day ||
        (!overdue && b.date > target.due)
      ) {
        dropped.bad_date++;
        continue;
      }
      block.date = b.date;
      block[target.field] = target.id;
    }

    const fixed =
      !block.date &&
      (block.category === "class" ||
        block.category === "work" ||
        (block.category === "personal" && ctx.fixedPersonal.has(block.title.trim().toLowerCase())));
    const inBlockedTime = ctx.blocked.some(
      (r) => r.day === block.day && toHours(block.start) < r.end && toHours(block.end) > r.start,
    );
    if (!fixed && inBlockedTime) {
      dropped.blocked++;
      continue;
    }
    blocks.push(block);
  }
  return { blocks, dropped };
}

// One call to the LLM. `failed` means the request itself failed (no point retrying);
// `plan` is undefined when the reply wasn't readable JSON.
async function askAi(apiKey: string, prompt: string): Promise<{ failed?: string; plan?: Record<string, unknown> }> {
  const aiResponse = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: Deno.env.get("OPENROUTER_MODEL") ?? "anthropic/claude-sonnet-5.5",
      messages: [{ role: "user", content: prompt }],
      response_format: { type: "json_object" },
    }),
  });
  if (!aiResponse.ok) return { failed: `AI request failed: ${await aiResponse.text()}` };

  const completion = await aiResponse.json();
  const content: string = completion.choices?.[0]?.message?.content ?? "";

  // Some models wrap JSON in ```json fences, so grab the outermost object.
  try {
    return { plan: JSON.parse(content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1)) };
  } catch {
    return {};
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const apiKey = Deno.env.get("OPENROUTER_API_KEY");
  if (!apiKey) return json({ error: "OPENROUTER_API_KEY is not set on the server." }, 500);

  // Use the caller's token so RLS only returns their rows.
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } },
  );

  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return json({ error: "You need to be logged in." }, 401);

  // The page sends its own local date; the server runs on UTC, which can be a day off.
  const body = await req.json().catch(() => null);
  const today = parseDateKey(body?.today) ? (body.today as string) : new Date().toISOString().slice(0, 10);
  const lastDay = addDaysKey(today, planDays - 1);
  const oldestDue = addDaysKey(today, -overdueDays);

  const started = Date.now();

  const [classes, work, workouts, personal, goals, blockedRows, assignments, workTasks] = await Promise.all([
    supabase.from("subjects").select("name, difficulty, study_hours, class_days, start_time, end_time"),
    supabase.from("work_info").select("job, work_days, start_time, end_time, priority"),
    supabase.from("workouts").select("workout_type, preferred_day, preferred_time, end_time"),
    supabase.from("personal_activities").select("activity, day, time, end_time, date, recurring"),
    supabase.from("goals").select("goal, priority, deadline, progress").lt("progress", 100), // skip completed goals
    supabase.from("blocked_times").select("day, hour"),
    // Unfinished assignments / work tasks due soon (or recently overdue), with their class / job name.
    supabase
      .from("assignments")
      .select("id, title, due_date, priority, subjects(name)")
      .eq("completed", false)
      .gte("due_date", oldestDue)
      .lte("due_date", lastDay)
      .order("due_date"),
    supabase
      .from("work_tasks")
      .select("id, title, due, priority, work_info(job)")
      .eq("done", false)
      .gte("due", oldestDue)
      .lte("due", lastDay)
      .order("due"),
  ]);

  const error =
    classes.error ??
    work.error ??
    workouts.error ??
    personal.error ??
    goals.error ??
    blockedRows.error ??
    assignments.error ??
    workTasks.error;
  if (error) return json({ error: error.message }, 500);

  // Embedded rows come back as an object (or, depending on the client's typing, a one-item array).
  const embedded = (value: unknown, field: string) => {
    const row = (Array.isArray(value) ? value[0] : value) as Record<string, unknown> | null;
    return typeof row?.[field] === "string" ? (row[field] as string) : null;
  };

  const blocked = mergeBlocked(blockedRows.data ?? []);
  const blockedText = blocked.length
    ? blocked.map((r) => `${r.day} ${toTime(r.start)}-${toTime(r.end)}`).join("\n")
    : "None";

  // Short refs the AI uses to say which item a prep block is for.
  const targets = new Map<string, PrepTarget>();
  const userInfo = {
    classes: classes.data,
    work: work.data,
    workouts: workouts.data,
    // Weekly activities repeat; one-time ones in the plan window are fixed dates to plan around.
    personal_activities: (personal.data ?? [])
      .filter((p) => p.recurring !== false)
      .map(({ activity, day, time, end_time }) => ({ activity, day, time, end_time })),
    one_time_activities: (personal.data ?? [])
      .filter((p) => p.recurring === false && p.date && p.date >= today && p.date <= lastDay)
      .map((p) => ({ activity: p.activity, date: `${weekdayOf(p.date)} ${p.date}`, time: p.time, end_time: p.end_time })),
    goals: goals.data,
    assignments: (assignments.data ?? []).map((a, i) => {
      const ref = `A${i + 1}`;
      targets.set(ref, { field: "assignment_id", id: a.id, due: a.due_date });
      return {
        ref,
        class: embedded(a.subjects, "name"),
        title: a.title,
        priority: a.priority,
        due: describeDue(today, a.due_date),
      };
    }),
    work_tasks: (workTasks.data ?? []).map((t, i) => {
      const ref = `T${i + 1}`;
      targets.set(ref, { field: "work_task_id", id: t.id, due: t.due });
      return {
        ref,
        job: embedded(t.work_info, "job"),
        title: t.title,
        priority: t.priority,
        due: describeDue(today, t.due),
      };
    }),
  };

  const prompt = `You are a scheduling assistant. Build an optimized weekly schedule from this user's data:

${JSON.stringify(userInfo, null, 2)}

Today is ${weekdayOf(today)} ${today}. The schedule repeats every week, except one-time blocks that have a "date".

Blocked times (the user does NOT want anything scheduled here):
${blockedText}

Rules:
- Never put study, goal, workout or personal blocks inside a blocked time. Move them to free time instead.
- Classes and work shifts are fixed: keep their days and times exactly.
- Add study blocks for each class so the weekly total matches its study_hours. Give harder classes more spread-out sessions.
- Personal activities with a day and time are fixed too: keep their days and times exactly, and use the activity name as the block title. Ones without a time can go at a sensible time on their day.
- Place workouts near their preferred day/time, moving them only to avoid overlaps. When one has an end_time, keep that length (end_time minus its start time); otherwise pick a sensible length.
- Blocks can't cross midnight. If an activity's end_time is earlier than its start time, it runs past midnight: end its block at 23:59 (that's expected, not a conflict).
- one_time_activities happen once, on their date; the app shows them itself, so don't add blocks for them. Don't put one-time prep blocks at those times on those dates.
- Add a few goal blocks for high-priority goals, especially ones with close deadlines.
- For each assignment and work task, add 1-3 one-time prep blocks before it's due: more time for high priority and closer due dates, overdue ones as soon as possible. Each must have "date" (YYYY-MM-DD, from ${today} to its due date, never after ${lastDay}), "day" must be that date's weekday, and "for" must be the item's ref (like "A1" or "T1"). Use category "study" for assignments (title like "Biology: Lab report") and "work" for work tasks.
- Every other block repeats weekly and has no "date".
- One-time blocks must not overlap the recurring blocks on their day.
- No overlapping blocks. Keep everything between 07:00 and 23:59 (fixed blocks keep their own times). Leave breaks for meals and rest.

Reply with ONLY a JSON object, no other text, in this exact shape:
{"summary": "2-3 sentences explaining the main changes",
 "blocks": [{"day": "Monday", "start": "09:00", "end": "10:30", "title": "...", "category": "class"},
            {"day": "Thursday", "start": "16:00", "end": "17:00", "title": "...", "category": "study", "date": "YYYY-MM-DD", "for": "A1"}]}
day must be one of ${days.join(", ")}. start/end are 24-hour HH:MM. category must be one of ${categories.join(", ")}.`;

  const fixedPersonal = new Set(
    (personal.data ?? [])
      .filter((p) => p.recurring !== false && p.day && p.time)
      .map((p) => String(p.activity).trim().toLowerCase()),
  );
  const ctx: PlanContext = { today, lastDay, targets, blocked, fixedPersonal };

  // Count this run against the daily limit right before the paid AI call. The log table is
  // read-only to users, so this uses the service role key.
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: claimRows, error: claimError } = await admin.rpc("claim_optimize_run", {
    p_user: userData.user.id,
    p_limit: dailyLimit,
  });
  if (claimError) return json({ error: claimError.message }, 500);
  const claim = claimRows?.[0] as { run_id: number | null; used: number; retry_at: string | null } | undefined;
  if (!claim?.run_id) {
    return json(
      {
        error: `You've used all ${dailyLimit} AI optimizations for the last 24 hours.`,
        limit: dailyLimit,
        remaining: 0,
        retryAt: claim?.retry_at ?? null,
      },
      429,
    );
  }
  const remaining = Math.max(0, dailyLimit - claim.used);
  // A run that didn't produce a schedule shouldn't use up one of the user's tries.
  const refund = (body: unknown, status: number) =>
    admin.from("optimize_runs").delete().eq("id", claim.run_id).then(() => json(body, status));

  // Ask once; if the answer is unreadable, empty, or breaks too many rules, ask once more
  // (time permitting) and keep whichever answer lost fewer blocks.
  let best: Attempt | null = null;
  let unreadable = false;
  for (let tries = 0; tries < 2; tries++) {
    if (tries > 0 && Date.now() - started > retryCutoffMs) break;

    const reply = await askAi(apiKey, prompt);
    if (reply.failed) return refund({ error: reply.failed }, 502);
    if (!reply.plan) {
      unreadable = true;
      continue;
    }

    const { blocks, dropped } = checkBlocks(reply.plan.blocks, ctx);
    const droppedTotal = Object.values(dropped).reduce((sum, n) => sum + n, 0);
    const attempt = { summary: String(reply.plan.summary ?? ""), blocks, dropped, droppedTotal };
    if (blocks.length && (!best || droppedTotal < best.droppedTotal)) best = attempt;

    if (best && best.droppedTotal <= (best.blocks.length + best.droppedTotal) * maxDropShare) break;
  }

  if (!best) {
    const error = unreadable
      ? "The AI didn't return a readable schedule. Try again."
      : "The AI returned an empty schedule. Try again.";
    return refund({ error }, 502);
  }

  return json({ summary: best.summary, blocks: best.blocks, dropped: best.dropped, remaining, limit: dailyLimit });
});
