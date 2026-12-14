import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { Link, navigate } from "@/lib/router";
import { Button } from "@/components/ui/button";
import {
  addDays,
  days,
  formatTime,
  layoutDay,
  parseDays,
  startOfWeek,
  toDateKey,
  toHours,
  type ScheduleItem,
  type Source,
} from "@/lib/schedule";

const startHour = 7;
const endHour = 24;
// The grid always shows at least from here, even when nothing is scheduled this early.
const dayViewStart = 8;
const slotHeight = 60;
// Items saved without an end time (end times are optional) get this length.
const defaultLengthHours = 1;
// "Optimize with AI" runs allowed in any 24 hours. The optimize-schedule function enforces
// it; this copy is only for showing how many are left.
const optimizeLimit = 3;
const dayMs = 24 * 60 * 60 * 1000;

const sourceStyles: Record<Source, { label: string; className: string; href: string }> = {
  class: { label: "Class", className: "border-indigo-300 bg-indigo-50 text-indigo-900", href: "/school" },
  work: { label: "Work", className: "border-amber-300 bg-amber-50 text-amber-900", href: "/work" },
  workout: { label: "Workout", className: "border-emerald-300 bg-emerald-50 text-emerald-900", href: "/workout" },
  personal: { label: "Personal", className: "border-pink-300 bg-pink-50 text-pink-900", href: "/personal" },
  study: { label: "Study", className: "border-sky-300 bg-sky-50 text-sky-900", href: "/school" },
  goal: { label: "Goal", className: "border-violet-300 bg-violet-50 text-violet-900", href: "/goals" },
};

// Colors a personal activity can have. Each activity starts on its own color (in order) and
// the user can pick another. Kept apart from the other categories' colors.
const personalPalette = [
  { name: "Pink", block: "border-pink-300 bg-pink-50 text-pink-900", swatch: "bg-pink-400" },
  { name: "Orange", block: "border-orange-300 bg-orange-50 text-orange-900", swatch: "bg-orange-400" },
  { name: "Teal", block: "border-teal-300 bg-teal-50 text-teal-900", swatch: "bg-teal-400" },
  { name: "Lime", block: "border-lime-400 bg-lime-50 text-lime-900", swatch: "bg-lime-400" },
  { name: "Rose", block: "border-rose-300 bg-rose-100 text-rose-900", swatch: "bg-rose-500" },
  { name: "Slate", block: "border-slate-300 bg-slate-100 text-slate-900", swatch: "bg-slate-500" },
];

const gridColumns ={ gridTemplateColumns: "72px repeat(7, minmax(0, 1fr))" };

// What the optimize-schedule Edge Function returns. A block with `date` (YYYY-MM-DD) is
// one-time prep for the assignment or work task in `assignment_id` / `work_task_id`;
// without it, the block repeats every week. Plans saved before the ids were added have
// dated blocks with no id.
type AiPlan = {
  summary: string;
  blocks: {
    day: string;
    start: string;
    end: string;
    title: string;
    category: Source;
    date?: string;
    assignment_id?: string;
    work_task_id?: string;
  }[];
  // How many suggested blocks the function left out, per reason. Only on a fresh plan.
  dropped?: Partial<Record<DropReason, number>>;
};

type DropReason = "blocked" | "bad_date" | "unlinked" | "unreadable";

const dropLabels: Record<DropReason, string> = {
  blocked: "in blocked time",
  bad_date: "with a bad date",
  unlinked: "not tied to an assignment or task",
  unreadable: "unreadable",
};

// e.g. "3 suggested blocks broke your rules and were left out (2 in blocked time, 1 with a bad date)."
function describeDropped(dropped: AiPlan["dropped"]) {
  const parts = (Object.keys(dropLabels) as DropReason[])
    .filter((reason) => dropped?.[reason])
    .map((reason) => `${dropped![reason]} ${dropLabels[reason]}`);
  const total = (Object.values(dropped ?? {}) as number[]).reduce((sum, n) => sum + n, 0);
  if (!total) return null;
  return `${total} suggested block${total === 1 ? "" : "s"} broke your rules and ${total === 1 ? "was" : "were"} left out (${parts.join(", ")}).`;
}

type Deadline = { id: number; goal: string; priority: string | null; deadline: string };

function formatHours(hours: number) {
  return `${Math.round(hours * 10) / 10}h`;
}

export function SchedulePage() {
  const [items, setItems] = useState<ScheduleItem[]>([]);
  const [deadlines, setDeadlines] = useState<Deadline[]>([]);
  // Ids of assignments and work tasks that aren't done yet. Prep blocks for anything else
  // (finished or deleted) are hidden.
  const [openWork, setOpenWork] = useState<Set<string>>(new Set());
  const [studyTarget, setStudyTarget] = useState(0);
  const [loading, setLoading] = useState(true);
  const [aiPlan, setAiPlan] = useState<AiPlan | null>(null);
  const [showAi, setShowAi] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  // When the user's recent AI optimizations ran (ms timestamps, oldest first). null = unknown.
  const [optimizeRuns, setOptimizeRuns] = useState<number[] | null>(null);
  // True when aiPlan is the one stored in saved_schedules.
  const [planSaved, setPlanSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [weekOffset, setWeekOffset] = useState(0);
  const [now, setNow] = useState(() => new Date());
  // Greyed-out hours as "dayIndex-hour" keys, e.g. "0-22" = Monday 10 PM.
  const [blocked, setBlocked] = useState<Set<string>>(new Set());
  const [blocking, setBlocking] = useState(false);
  // Colors the user picked for personal activities: item key ("personal-12") -> index into
  // personalPalette. Only kept while the page is open.
  const [personalPicks, setPersonalPicks] = useState<Record<string, number>>({});
  // While dragging in block mode: true = greying out, false = clearing, null = not dragging.
  const paint = useRef<boolean | null>(null);

  // RLS only returns the logged-in user's rows, so no user filter is needed here.
  async function loadSchedule() {
    const [classes, work, workouts, personal, goals, blockedRows, saved, openAssignments, openTasks] = await Promise.all([
      supabase.from("subjects").select("id, name, class_days, start_time, end_time, study_hours"),
      supabase.from("work_info").select("id, job, work_days, start_time, end_time"),
      supabase.from("workouts").select("id, workout_type, preferred_day, preferred_time, end_time"),
      // Ordered so each activity keeps the same default color.
      supabase
        .from("personal_activities")
        .select("id, activity, day, time, end_time, date, recurring")
        .order("id"),
      supabase.from("goals").select("id, goal, priority, deadline").not("deadline", "is", null),
      supabase.from("blocked_times").select("day, hour"),
      supabase.from("saved_schedules").select("summary, blocks").maybeSingle(),
      supabase.from("assignments").select("id").eq("completed", false),
      supabase.from("work_tasks").select("id").eq("done", false),
    ]);

    const error =
      classes.error ??
      work.error ??
      workouts.error ??
      personal.error ??
      goals.error ??
      blockedRows.error ??
      saved.error ??
      openAssignments.error ??
      openTasks.error;
    if (error) {
      toast.error("Couldn't load schedule", { description: error.message });
      setLoading(false);
      return;
    }

    setBlocked(new Set((blockedRows.data ?? []).map((row) => `${days.indexOf(row.day)}-${row.hour}`)));
    setOpenWork(new Set([...(openAssignments.data ?? []), ...(openTasks.data ?? [])].map((row) => row.id)));

    // A saved AI schedule is what the user picked, so open on it.
    if (saved.data) {
      setAiPlan({ summary: saved.data.summary ?? "", blocks: saved.data.blocks });
      setShowAi(true);
      setPlanSaved(true);
    }

    setStudyTarget(
      (classes.data ?? []).reduce((sum, row) => sum + (Number(row.study_hours) || 0), 0),
    );
    setDeadlines((goals.data ?? []) as Deadline[]);
    setItems([
      // Subjects with no class days are study-only, so leave them off the grid.
      ...(classes.data ?? [])
        .filter((row) => row.class_days || row.start_time)
        .map((row) => ({
          key: `class-${row.id}`,
          title: row.name,
          source: "class" as const,
          dayText: row.class_days,
          start: toHours(row.start_time),
          end: toHours(row.end_time),
        })),
      ...(work.data ?? []).map((row) => ({
        key: `work-${row.id}`,
        title: row.job,
        source: "work" as const,
        dayText: row.work_days,
        start: toHours(row.start_time),
        end: toHours(row.end_time),
      })),
      ...(workouts.data ?? []).map((row) => ({
        key: `workout-${row.id}`,
        title: row.workout_type,
        source: "workout" as const,
        dayText: row.preferred_day,
        start: toHours(row.preferred_time),
        end: toHours(row.end_time),
      })),
      ...(personal.data ?? []).map((row) => ({
        key: `personal-${row.id}`,
        title: row.activity,
        source: "personal" as const,
        dayText: row.day,
        date: row.recurring ? null : row.date,
        start: toHours(row.time),
        end: toHours(row.end_time),
      })),
    ]);
    setLoading(false);
  }

  // Grey out (or clear) one hour. Updates the grid right away, then saves; undoes it if the save fails.
  async function setBlockedHour(d: number, hour: number, value: boolean) {
    const key = `${d}-${hour}`;
    if (blocked.has(key) === value) return;

    const update = (add: boolean) =>
      setBlocked((prev) => {
        const next = new Set(prev);
        if (add) next.add(key);
        else next.delete(key);
        return next;
      });
    update(value);

    const { error } = value
      ? await supabase
          .from("blocked_times")
          .upsert({ day: days[d], hour }, { onConflict: "user_id,day,hour", ignoreDuplicates: true })
      : await supabase.from("blocked_times").delete().match({ day: days[d], hour });
    if (error) {
      update(!value);
      toast.error("Couldn't save blocked time", { description: error.message });
    }
  }

  // Loaded on its own so the page still works if the optimize_runs table isn't set up yet.
  async function loadOptimizeRuns() {
    const { data, error } = await supabase
      .from("optimize_runs")
      .select("created_at")
      .gt("created_at", new Date(Date.now() - dayMs).toISOString())
      .order("created_at");
    setOptimizeRuns(error ? null : (data ?? []).map((row) => new Date(row.created_at).getTime()));
  }

  // The Edge Function reads the user's data itself; it only needs today's local date
  // to plan one-time prep blocks before assignment / work task due dates.
  async function optimizeSchedule() {
    setOptimizing(true);
    const { data, error } = await supabase.functions.invoke<AiPlan>("optimize-schedule", {
      body: { today: toDateKey(new Date()) },
    });
    setOptimizing(false);
    loadOptimizeRuns();

    if (error || !data) {
      // The function's own error message is in the response body.
      const body = await error?.context?.json?.().catch(() => null);
      toast.error("Couldn't optimize schedule", {
        description: body?.error ?? error?.message,
      });
      return;
    }

    setAiPlan(data);
    setShowAi(true);
    setPlanSaved(false);
  }

  // Keep the current AI plan. There's one saved schedule per user, so this replaces the old one.
  async function saveSchedule() {
    if (!aiPlan) return;
    setSaving(true);
    const { error } = await supabase.from("saved_schedules").upsert({
      summary: aiPlan.summary,
      blocks: aiPlan.blocks,
      saved_at: new Date().toISOString(),
    });
    setSaving(false);

    if (error) {
      toast.error("Couldn't save schedule", { description: error.message });
      return;
    }
    setPlanSaved(true);
    toast.success("Schedule saved");
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (!data.session) {
        navigate("/login");
        return;
      }
      loadSchedule();
      loadOptimizeRuns();
    });
  }, []);

  // Keep the "now" line and today's highlight current.
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // A drag can end outside the grid, so listen on the whole window.
  useEffect(() => {
    const stopPainting = () => (paint.current = null);
    window.addEventListener("pointerup", stopPainting);
    return () => window.removeEventListener("pointerup", stopPainting);
  }, []);

  // The recurring schedule is the same every week; the dates matter for goal deadlines and
  // one-time AI blocks.
  const weekStart = addDays(startOfWeek(now), weekOffset * 7);
  const weekDates = days.map((_, d) => addDays(weekStart, d));
  const weekKeys = weekDates.map(toDateKey);
  const todayKey = toDateKey(now);
  const todayIndex = weekKeys.indexOf(todayKey);
  const nowHour = now.getHours() + now.getMinutes() / 60;
  const weekLabel = `${weekDates[0].toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${weekDates[6].toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;

  const deadlinesByDay = weekKeys.map((key) =>
    deadlines.filter((goal) => goal.deadline === key),
  );
  const hasDeadlinesThisWeek = deadlinesByDay.some((list) => list.length > 0);

  // Split items into ones that fit on the grid (per day) and ones that don't, with a reason.
  const byDay: (ScheduleItem & { start: number; end: number })[][] = days.map(() => []);
  const unplaced: { item: ScheduleItem; reason: string }[] = [];

  if (showAi && aiPlan) {
    // Weekly personal activities with a set time, by name. AI blocks can't cross midnight,
    // so an activity that runs later comes back ending at 11:59 PM; its label shows the real end.
    const timedPersonal = new Map(
      items
        .filter((item) => item.source === "personal" && !item.date && item.start !== null)
        .map((item) => [item.title.trim().toLowerCase(), item]),
    );

    aiPlan.blocks.forEach((block, i) => {
      // Prep for a day that's already gone, or for work that's done (or deleted), is no longer useful.
      if (block.date && block.date < todayKey) return;
      const prepFor = block.assignment_id ?? block.work_task_id;
      if (prepFor && !openWork.has(prepFor)) return;

      // One-time blocks only show in the week that contains their date.
      const d = block.date ? weekKeys.indexOf(block.date) : days.indexOf(block.day);
      const start = toHours(block.start)!;
      const end = toHours(block.end)!;
      if (d === -1) return;

      // The AI kept this personal activity at its own start time: show its real times.
      const activity =
        block.category === "personal" ? timedPersonal.get(block.title.trim().toLowerCase()) : undefined;
      const timeLabel =
        activity && activity.start === start
          ? `${formatTime(start)} – ${formatTime(activity.end ?? start + defaultLengthHours)}`
          : `${formatTime(start)} – ${formatTime(end)}`;

      byDay[d].push({
        key: `ai-${i}`,
        title: block.title,
        source: block.category,
        dayText: block.day,
        start: Math.max(start, startHour),
        end: Math.min(end, endHour),
        timeLabel,
      });
    });
  }

  // The AI plan is weekly, so one-time activities (with a date) are drawn on top of it.
  for (const item of showAi ? items.filter((item) => item.date) : items) {
    // A one-time activity only shows in the week that contains its date.
    if (item.date && !weekKeys.includes(item.date)) continue;
    const dayIndexes = item.date ? [weekKeys.indexOf(item.date)] : parseDays(item.dayText);
    if (!item.dayText) unplaced.push({ item, reason: "No day set" });
    else if (dayIndexes.length === 0)
      unplaced.push({ item, reason: `Couldn't read the day "${item.dayText}"` });
    else if (item.start === null) unplaced.push({ item, reason: "No time set" });
    else {
      // An end at or before the start (e.g. a night shift) runs to the end of the grid.
      const realEnd = item.end ?? item.start + defaultLengthHours;
      // The label keeps the real times even when the block is cut off at the end of the grid.
      const timeLabel = `${formatTime(item.start)} – ${formatTime(realEnd)}`;
      let end = realEnd;
      if (end <= item.start) end = endHour;
      const start = Math.max(item.start, startHour);
      end = Math.min(end, endHour);

      if (end <= startHour) {
        unplaced.push({ item, reason: `Before ${formatTime(startHour)}` });
        continue;
      }
      dayIndexes.forEach((d) => byDay[d].push({ ...item, start, end, timeLabel }));
    }
  }

  const placedByDay = byDay.map(layoutDay);

  // Each personal activity's color: the one the user picked, or its own default in order.
  const personalActivities = items
    .filter((item) => item.source === "personal")
    .map((item, i) => ({ item, color: personalPicks[item.key] ?? i % personalPalette.length }));
  const personalColorByKey = new Map(personalActivities.map(({ item, color }) => [item.key, color]));
  const personalColorByTitle = new Map(
    personalActivities.map(({ item, color }) => [item.title.trim().toLowerCase(), color]),
  );

  // Personal blocks use their activity's color. AI plan blocks aren't tied to a row, so
  // they're matched by title; anything unmatched keeps the default Personal pink.
  function blockClass(item: ScheduleItem) {
    if (item.source !== "personal") return sourceStyles[item.source].className;
    const color =
      personalColorByKey.get(item.key) ?? personalColorByTitle.get(item.title.trim().toLowerCase());
    return color === undefined ? sourceStyles.personal.className : personalPalette[color].block;
  }

  // Show from 8 AM (or the earliest item, if sooner) to the latest item, so free morning
  // time is visible. In block mode (or with nothing scheduled) show the full day so any
  // hour can be greyed out.
  const placed = byDay.flat();
  const viewStart =
    blocking || placed.length === 0
      ? startHour
      : Math.min(dayViewStart, Math.floor(Math.min(...placed.map((item) => item.start))));
  const viewEnd =
    blocking || placed.length === 0 ? endHour : Math.ceil(Math.max(...placed.map((item) => item.end)));
  const hours = Array.from({ length: viewEnd - viewStart }, (_, index) => viewStart + index);

  // Hours per category for the week, shown next to each legend chip.
  const totals = {} as Record<Source, number>;
  for (const item of byDay.flat()) {
    totals[item.source] = (totals[item.source] ?? 0) + (item.end - item.start);
  }

  // Runs still inside the 24-hour window, and when the next one frees up once none are left.
  const recentRuns = optimizeRuns?.filter((t) => t > now.getTime() - dayMs) ?? null;
  const optimizesLeft = recentRuns ? Math.max(0, optimizeLimit - recentRuns.length) : null;
  const nextOptimizeAt =
    recentRuns && optimizesLeft === 0 ? new Date(recentRuns[recentRuns.length - optimizeLimit] + dayMs) : null;

  return (
    <main className="mx-auto max-w-[1600px] px-4 py-10 sm:px-6">
      <Link
        href="/dashboard"
        className="text-sm text-muted-foreground hover:text-foreground"
      >
        ← Back to Dashboard
      </Link>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">
            My Schedule
          </h1>
          <p className="mt-2 text-muted-foreground">
            Your week, organized hour by hour.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {aiPlan && (
            <Button onClick={() => setShowAi(!showAi)} variant="outline">
              {showAi ? "Show My Schedule" : "Show AI Schedule"}
            </Button>
          )}
          <Button
            onClick={() => setBlocking(!blocking)}
            variant={blocking ? "default" : "outline"}
            disabled={loading}
          >
            {blocking ? "Done Blocking" : "Block Times"}
          </Button>
          {aiPlan && showAi && (
            <Button onClick={saveSchedule} disabled={saving || planSaved}>
              {saving ? "Saving..." : planSaved ? "Saved" : "Save Schedule"}
            </Button>
          )}
          <div className="flex flex-col items-center">
            <Button onClick={optimizeSchedule} disabled={optimizing || loading || optimizesLeft === 0}>
              {optimizing ? "Optimizing..." : aiPlan ? "Re-optimize" : "Optimize with AI"}
            </Button>
            {optimizesLeft !== null && (
              <span
                className={`mt-1 rounded-full border px-2 py-0.5 text-xs font-medium ${
                  optimizesLeft === 0
                    ? "border-red-200 bg-red-50 text-red-700"
                    : optimizesLeft === 1
                      ? "border-amber-200 bg-amber-50 text-amber-800"
                      : "border-sky-200 bg-sky-50 text-sky-800"
                }`}
                title={`You can optimize with AI ${optimizeLimit} times in any 24 hours.`}
              >
                {optimizesLeft}/{optimizeLimit} tries left today
                {nextOptimizeAt &&
                  ` · next at ${nextOptimizeAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`}
              </span>
            )}
          </div>
          <Button onClick={() => window.print()} variant="outline">
            Print Schedule
          </Button>
        </div>
      </div>

      {showAi && aiPlan && (
        <section className="mt-6 rounded-xl border border-sky-200 bg-sky-50/50 p-4 text-sm">
          <p className="font-semibold">
            {planSaved ? "Your saved schedule" : "AI-optimized schedule"}
          </p>
          <p className="mt-1 text-muted-foreground">{aiPlan.summary}</p>
          {!planSaved && describeDropped(aiPlan.dropped) && (
            <p className="mt-2 text-amber-800">
              {describeDropped(aiPlan.dropped)} Re-optimize to try again.
            </p>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            {planSaved
              ? "Saved. It won't update on its own if you change your classes or work, so re-optimize and save again after big changes."
              : "This is a suggestion. Click Save Schedule to keep it."}
          </p>
        </section>
      )}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap gap-3 text-xs">
          {(Object.keys(sourceStyles) as Source[]).map((source) => (
            <span
              key={source}
              className={`rounded-md border px-2 py-1 font-medium ${sourceStyles[source].className}`}
            >
              {sourceStyles[source].label}
              {totals[source] ? ` · ${formatHours(totals[source])}` : ""}
            </span>
          ))}
          <span className="rounded-md border border-gray-300 bg-gray-200 px-2 py-1 font-medium text-gray-700">
            Blocked{blocked.size ? ` · ${blocked.size}h` : ""}
          </span>
        </div>

        <div className="flex items-center gap-2 print:hidden">
          <Button variant="outline" size="sm" onClick={() => setWeekOffset(weekOffset - 1)}>
            ←
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setWeekOffset(0)}
            disabled={weekOffset === 0}
          >
            This week
          </Button>
          <Button variant="outline" size="sm" onClick={() => setWeekOffset(weekOffset + 1)}>
            →
          </Button>
          <span className="ml-1 text-sm font-medium">{weekLabel}</span>
        </div>
      </div>

      {personalActivities.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs print:hidden">
          <span className="font-medium text-muted-foreground">Personal colors:</span>
          {personalActivities.map(({ item, color }) => (
            <span key={item.key} className="inline-flex items-center gap-1.5">
              <span className={`rounded-md border px-2 py-0.5 font-medium ${personalPalette[color].block}`}>
                {item.title}
              </span>
              {personalPalette.map((option, i) => (
                <button
                  key={option.name}
                  type="button"
                  onClick={() => setPersonalPicks((prev) => ({ ...prev, [item.key]: i }))}
                  title={option.name}
                  aria-label={`${option.name} for ${item.title}`}
                  aria-pressed={i === color}
                  className={`h-4 w-4 rounded-full ${option.swatch} ${i === color ? "ring-2 ring-gray-500 ring-offset-1" : "opacity-70 hover:opacity-100"}`}
                />
              ))}
            </span>
          ))}
        </div>
      )}

      {blocking && (
        <p className="mt-3 text-sm text-muted-foreground">
          Click or drag across hours to grey them out. The AI won't add anything there.
          Click a grey hour to clear it.
        </p>
      )}

      {!showAi && studyTarget > 0 && !totals.study && (
        <p className="mt-3 text-sm text-muted-foreground">
          Your classes call for {formatHours(studyTarget)} of study time a week,
          but none is scheduled yet. Try <span className="font-medium">Optimize with AI</span> to
          fit it in.
        </p>
      )}

      <section className="mt-4 overflow-hidden rounded-xl border bg-card">
        <div className="overflow-x-auto">
          <div className="min-w-[1050px]">
            {/* Day headers */}
            <div className="grid border-b bg-muted/40" style={gridColumns}>
              <div className="border-r p-3 text-xs text-muted-foreground">
                Time
              </div>

              {days.map((day, d) => (
                <div
                  key={day}
                  className={`border-r p-3 text-center last:border-r-0 ${d === todayIndex ? "bg-primary/10" : ""}`}
                >
                  <p className="text-sm font-semibold">{day}</p>
                  <p
                    className={`text-xs ${d === todayIndex ? "font-semibold text-primary" : "text-muted-foreground"}`}
                  >
                    {weekDates[d].toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                    {d === todayIndex && " · Today"}
                  </p>
                </div>
              ))}
            </div>

            {/* Goal deadlines for this week */}
            {hasDeadlinesThisWeek && (
              <div className="grid border-b" style={gridColumns}>
                <div className="border-r px-2 py-2 text-right text-xs text-muted-foreground">
                  Due
                </div>

                {deadlinesByDay.map((list, d) => (
                  <div key={d} className="grid gap-1 border-r p-1 last:border-r-0">
                    {list.map((goal) => (
                      <Link
                        key={goal.id}
                        href="/goals"
                        title={`Goal deadline: ${goal.goal}`}
                        className={`truncate rounded-md border px-2 py-1 text-xs font-medium ${sourceStyles.goal.className}`}
                      >
                        🎯 {goal.goal}
                        {goal.priority === "high" && " (!)"}
                      </Link>
                    ))}
                  </div>
                ))}
              </div>
            )}

            <div className="grid" style={gridColumns}>
              {/* Time labels */}
              <div className="border-r">
                {hours.map((hour) => (
                  <div
                    key={hour}
                    className="box-border border-b px-2 pt-1 text-right text-xs text-muted-foreground"
                    style={{ height: slotHeight }}
                  >
                    {formatTime(hour)}
                  </div>
                ))}

                {/* End boundary */}
                <div className="px-2 pt-1 text-right text-xs text-muted-foreground">
                  {formatTime(viewEnd)}
                </div>
              </div>

              {/* Seven day columns */}
              {days.map((day, d) => (
                <div
                  key={day}
                  className={`relative border-r last:border-r-0 ${d === todayIndex ? "bg-primary/[0.03]" : ""} ${blocking ? "select-none" : ""}`}
                >
                  {hours.map((hour) => {
                    const isBlocked = blocked.has(`${d}-${hour}`);
                    return (
                      <div
                        key={hour}
                        title={isBlocked ? "Blocked: the AI won't schedule anything here" : undefined}
                        className={`border-b ${isBlocked ? "bg-gray-200" : ""} ${blocking ? (isBlocked ? "cursor-pointer hover:bg-gray-300" : "cursor-pointer hover:bg-muted") : ""}`}
                        style={{ height: slotHeight }}
                        onPointerDown={
                          blocking
                            ? () => {
                                paint.current = !isBlocked;
                                setBlockedHour(d, hour, !isBlocked);
                              }
                            : undefined
                        }
                        onPointerEnter={
                          blocking
                            ? () => {
                                if (paint.current !== null) setBlockedHour(d, hour, paint.current);
                              }
                            : undefined
                        }
                      />
                    );
                  })}

                  {placedByDay[d].map((item) => (
                    <Link
                      key={item.key}
                      href={sourceStyles[item.source].href}
                      title={`${item.title} · ${item.timeLabel ?? `${formatTime(item.start)} – ${formatTime(item.end)}`}`}
                      className={`absolute overflow-hidden rounded-md border px-2 py-1 text-xs shadow-sm transition-shadow hover:shadow-md ${blockClass(item)} ${blocking ? "pointer-events-none opacity-50" : ""}`}
                      style={{
                        top: (item.start - viewStart) * slotHeight + 1,
                        height: (item.end - item.start) * slotHeight - 2,
                        left: `calc(${(item.lane / item.lanes) * 100}% + 2px)`,
                        width: `calc(${100 / item.lanes}% - 4px)`,
                      }}
                    >
                      <p className="font-semibold break-words">{item.title}</p>
                      <p className="opacity-80">
                        {item.timeLabel ?? `${formatTime(item.start)} – ${formatTime(item.end)}`}
                      </p>
                    </Link>
                  ))}

                  {/* Current time */}
                  {d === todayIndex && nowHour >= viewStart && nowHour < viewEnd && (
                    <div
                      className="pointer-events-none absolute inset-x-0 z-10 flex items-center print:hidden"
                      style={{ top: (nowHour - viewStart) * slotHeight }}
                    >
                      <span className="-ml-1 h-2 w-2 rounded-full bg-red-500" />
                      <span className="h-0.5 flex-1 bg-red-500" />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {showAi ? null : loading ? (
        <p className="mt-4 text-sm text-muted-foreground">Loading...</p>
      ) : items.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">
          Your schedule will appear here once activities are added from your
          other sections.
        </p>
      ) : (
        unplaced.length > 0 && (
          <section className="mt-6 rounded-xl border bg-card p-6">
            <h2 className="font-semibold">Not on the schedule</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              These need a day (like "Monday" or "Mon-Fri") and a time to show
              up on the grid.
            </p>
            <ul className="mt-4 grid gap-2 text-sm">
              {unplaced.map(({ item, reason }) => (
                <li key={item.key} className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-md border px-2 py-0.5 text-xs font-medium ${blockClass(item)}`}
                  >
                    {sourceStyles[item.source].label}
                  </span>
                  <Link href={sourceStyles[item.source].href} className="font-medium hover:underline">
                    {item.title}
                  </Link>
                  <span className="text-muted-foreground">· {reason}</span>
                </li>
              ))}
            </ul>
          </section>
        )
      )}
    </main>
  );
}
