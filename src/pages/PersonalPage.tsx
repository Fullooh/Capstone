
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { Link, navigate } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { oldText, useSyncedList, type SyncedListOptions } from "@/lib/synced-list";
import { addDays, days, toDateKey } from "@/lib/schedule";

type Section = "activities" | "diary";

type PersonalActivity = {
  id: number;
  activity: string;
  day: string | null;
  time: string | null;
  end_time: string | null;
  date: string | null; // day picked in the form (YYYY-MM-DD); null on activities made before it existed
  recurring: boolean; // true = every week on `day`, false = only on `date`
  notes: string | null;
};

// Select value meaning "keep this older activity's typed-in days" (e.g. "Mon-Fri").
const KEEP_DAY = "keep";
// Select value for activities that happen every day. Saved as this `day` text, which the
// Schedule page reads as all 7 days.
const DAILY = "daily";
const DAILY_TEXT = "Every day";

// "Saturday" -> "Every Saturday"; "Every day" stays as it is.
function everyLabel(day: string) {
  return /^every\b/i.test(day) ? day : `Every ${day}`;
}

// "YYYY-MM-DD" -> "Monday"
function weekdayOf(key: string) {
  return days[(new Date(`${key}T00:00:00`).getDay() + 6) % 7];
}

// "YYYY-MM-DD" -> "Sat, Dec 13"
function shortDate(key: string) {
  return new Date(`${key}T00:00:00`).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

// Today and the 6 days after it, for the Day picker.
function upcomingDays() {
  const today = new Date();
  return Array.from({ length: 7 }, (_, i) => {
    const key = toDateKey(addDays(today, i));
    const suffix = i === 0 ? " (today)" : i === 1 ? " (tomorrow)" : "";
    return { key, label: `${shortDate(key)}${suffix}` };
  });
}

type DiaryEntry = {
  id: string;
  title: string;
  content: string;
  date: string;
};

// Supabase table diary_entries (migrations/2026-11-11_browser_data_tables.sql).
type DiaryRow = { date: string; title: string; content: string };

function diaryTable(userId: string | null): SyncedListOptions<DiaryEntry, DiaryRow> {
  return {
    table: "diary_entries",
    userId,
    label: "diary",
    fromRow: (row) => ({ id: row.id, date: row.date, title: row.title, content: row.content }),
    toRow: (entry) => ({ date: entry.date, title: entry.title, content: entry.content }),
    legacy: userId
      ? {
          key: `my-schedule-360-personal-${userId}`,
          field: "diary",
          toItem: (old) => {
            const title = oldText(old.title);
            const content = oldText(old.content);
            const date = oldText(old.date);
            if (!title || !content || !date) return null;
            return { id: oldText(old.id) ?? "", title, content, date };
          },
        }
      : undefined,
  };
}

function formatDate(date: string) {
  if (!date) return "";

  return new Date(`${date}T00:00:00`).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function formatTime(time: string | null) {
  if (!time) return null;

  const [hour, minute] = time.split(":").map(Number);
  const suffix = hour >= 12 ? "PM" : "AM";

  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${suffix}`;
}

function textOrNull(value: FormDataEntryValue | null) {
  const text = (value as string | null)?.trim();
  return text || null;
}

export function PersonalPage() {
  const [activeSection, setActiveSection] = useState<Section>("activities");
  const [userId, setUserId] = useState<string | null>(null);
  const [activities, setActivities] = useState<PersonalActivity[]>([]);
  const diaryList = useSyncedList(diaryTable(userId));
  const diary = diaryList.items;
  const [savingDiary, setSavingDiary] = useState(false);
  const [loading, setLoading] = useState(true);
  const [savingActivity, setSavingActivity] = useState(false);
  const [deletingActivityId, setDeletingActivityId] = useState<number | null>(null);
  const [editingActivityId, setEditingActivityId] = useState<number | null>(null);
  // Day picker ("" = no day, a date key, or KEEP_DAY) and the Repeats checkbox.
  const [activityDate, setActivityDate] = useState("");
  const [activityRecurring, setActivityRecurring] = useState(true);
  // Typed-in days of the older activity being edited, offered as the KEEP_DAY option.
  const [keepDay, setKeepDay] = useState<string | null>(null);
  const [editingDiaryId, setEditingDiaryId] = useState<string | null>(null);

  const [diaryForm, setDiaryForm] = useState({
    title: "",
    content: "",
    date: new Date().toISOString().slice(0, 10),
  });

  // Load personal activities from Supabase.
  async function loadActivities() {
    const { data, error } = await supabase
      .from("personal_activities")
      .select("id, activity, day, time, end_time, date, recurring, notes")
      .order("created_at", { ascending: true });

    if (error) {
      toast.error("Couldn't load personal activities", {
        description: error.message,
      });
      return;
    }

    setActivities(data ?? []);
  }

  // Check authentication and load the user's information.
  useEffect(() => {
    let mounted = true;

    async function initialize() {
      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData.session?.user;

      if (!user) {
        navigate("/login");
        return;
      }

      if (!mounted) return;

      setUserId(user.id);

      await loadActivities();

      if (mounted) {
        setLoading(false);
      }
    }

    initialize();

    return () => {
      mounted = false;
    };
  }, []);

  // Personal Overview calculations.
  const totalActivities = activities.length;

  const scheduledActivities = activities.filter(
    (item) => item.day || item.time,
  ).length;

  const totalDiaryEntries = diary.length;

  // Reset the activity form.
  function resetActivityForm(form: HTMLFormElement) {
    form.reset();
    setEditingActivityId(null);
    setActivityDate("");
    setActivityRecurring(true);
    setKeepDay(null);
  }

  // Add or update a personal activity.
  async function handleActivitySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const form = event.currentTarget;
    const formData = new FormData(form);
    const activity = textOrNull(formData.get("activity"));

    if (!activity) {
      toast.error("Please enter an activity name");
      return;
    }

    // A picked date also sets `day` (its weekday), which weekly repeats use. KEEP_DAY leaves an
    // older activity's typed-in days (like "Mon-Fri") as they were.
    const keeping = activityDate === KEEP_DAY;
    const daily = activityDate === DAILY;
    const date = keeping || daily ? null : activityDate || null;

    if (!activityRecurring && !date) {
      toast.error("Pick a day for a one-time activity");
      return;
    }

    const activityData = {
      activity,
      day: daily ? DAILY_TEXT : keeping ? keepDay : date ? weekdayOf(date) : null,
      date,
      recurring: daily || activityRecurring,
      time: textOrNull(formData.get("time")),
      end_time: textOrNull(formData.get("end_time")),
      notes: textOrNull(formData.get("notes")),
    };

    setSavingActivity(true);

    const result = editingActivityId
      ? await supabase
          .from("personal_activities")
          .update(activityData)
          .eq("id", editingActivityId)
      : await supabase
          .from("personal_activities")
          .insert(activityData);

    setSavingActivity(false);

    if (result.error) {
      toast.error(
        editingActivityId
          ? "Couldn't update activity"
          : "Couldn't save activity",
        { description: result.error.message },
      );
      return;
    }

    resetActivityForm(form);

    toast.success(
      editingActivityId
        ? "Activity updated successfully"
        : "Activity added successfully",
    );

    await loadActivities();
  }

  // Load an activity into the form for editing.
  function editActivity(activity: PersonalActivity) {
    const form = document.getElementById(
      "activity-form",
    ) as HTMLFormElement | null;

    if (!form) return;

    (form.elements.namedItem("activity") as HTMLInputElement).value =
      activity.activity;

    setActivityRecurring(activity.recurring);
    if (activity.date) {
      setKeepDay(null);
      setActivityDate(
        activity.recurring
          ? // A weekly activity can move to this week's date for the same weekday.
            (upcomingDays().find((d) => weekdayOf(d.key) === weekdayOf(activity.date!))?.key ??
              activity.date)
          : activity.date,
      );
    } else if (activity.day === DAILY_TEXT) {
      setKeepDay(null);
      setActivityDate(DAILY);
    } else {
      // Older activity with typed-in days: keep them unless a new day is picked.
      setKeepDay(activity.day);
      setActivityDate(activity.day ? KEEP_DAY : "");
    }

    (form.elements.namedItem("time") as HTMLInputElement).value =
      activity.time ?? "";

    (form.elements.namedItem("end_time") as HTMLInputElement).value =
      activity.end_time ?? "";

    (form.elements.namedItem("notes") as HTMLTextAreaElement).value =
      activity.notes ?? "";

    setEditingActivityId(activity.id);

    form.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }

  // Delete an activity.
  async function deleteActivity(id: number) {
    if (!window.confirm("Are you sure you want to delete this activity?")) {
      return;
    }

    setDeletingActivityId(id);

    const { error } = await supabase
      .from("personal_activities")
      .delete()
      .eq("id", id);

    setDeletingActivityId(null);

    if (error) {
      toast.error("Couldn't delete activity", {
        description: error.message,
      });
      return;
    }

    setActivities((current) =>
      current.filter((item) => item.id !== id),
    );

    if (editingActivityId === id) {
      const form = document.getElementById(
        "activity-form",
      ) as HTMLFormElement | null;

      form?.reset();
      setEditingActivityId(null);
    }

    toast.success("Activity deleted");
  }

  // Reset the diary form.
  function resetDiaryForm() {
    setDiaryForm({
      title: "",
      content: "",
      date: new Date().toISOString().slice(0, 10),
    });

    setEditingDiaryId(null);
  }

  // Add or update a diary entry.
  async function handleDiarySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!diaryForm.title.trim() || !diaryForm.content.trim()) {
      toast.error("Please add a title and diary entry");
      return;
    }

    setSavingDiary(true);
    const ok = editingDiaryId
      ? await diaryList.update(editingDiaryId, diaryForm)
      : (await diaryList.add(diaryForm)) !== null;
    setSavingDiary(false);
    if (!ok) return;

    toast.success(editingDiaryId ? "Diary entry updated" : "Diary entry saved");
    resetDiaryForm();
  }

  // Load an existing diary entry into the form.
  function editDiaryEntry(entry: DiaryEntry) {
    setDiaryForm({
      title: entry.title,
      content: entry.content,
      date: entry.date,
    });

    setEditingDiaryId(entry.id);

    document.getElementById("diary-form")?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }

  // Delete a diary entry.
  async function deleteDiaryEntry(id: string) {
    if (!window.confirm("Are you sure you want to delete this diary entry?")) {
      return;
    }

    if (!(await diaryList.remove(id))) return;

    if (editingDiaryId === id) {
      resetDiaryForm();
    }

    toast.success("Diary entry deleted");
  }

  const navigation = [
    {
      id: "activities" as Section,
      label: "Personal Activities",
      icon: "✓",
      description: "Manage your personal activities",
    },
    {
      id: "diary" as Section,
      label: "Diary",
      icon: "📔",
      description: "Your thoughts and memories",
    },
  ];

  if (loading || diaryList.loading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-muted/30">
        <p className="text-sm text-muted-foreground">
          Loading your personal space...
        </p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-muted/30">
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">

        {/* Back to Dashboard */}
        <Link
          href="/dashboard"
          className="inline-flex items-center gap-2 text-sm font-medium text-muted-foreground transition hover:text-foreground"
        >
          ← Back to Dashboard
        </Link>

        {/* Page Header */}
        <header className="mt-6 rounded-2xl border bg-card p-6 shadow-sm sm:p-8">
          <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
            <div className="flex items-center gap-4">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-pink-100 text-3xl">
                🌿
              </div>

              <div>
                <p className="text-sm font-medium text-primary">
                  Your Personal Time
                </p>

                <h1 className="mt-1 text-3xl font-bold tracking-tight">
                  Personal Space
                </h1>

                <p className="mt-2 text-sm text-muted-foreground sm:text-base">
                  Organize your personal responsibilities and keep a record of
                  your experiences.
                </p>
              </div>
            </div>

            <Link
              href="/schedule"
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border bg-background px-5 py-3 text-sm font-semibold text-foreground transition hover:bg-muted"
            >
              📅 Schedule
            </Link>
          </div>
        </header>

        {/* Personal Overview */}
        <section className="mt-8">
          <div className="mb-4">
            <h2 className="text-xl font-bold">
              Personal Overview
            </h2>

            <p className="mt-1 text-sm text-muted-foreground">
              Get a quick look at your personal activities and memories.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">

            {/* Total Activities */}
            <div className="rounded-2xl border bg-card p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  Total Activities
                </p>

                <span className="text-xl">✓</span>
              </div>

              <p className="mt-3 text-3xl font-bold">
                {totalActivities}
              </p>

              <p className="mt-1 text-xs text-muted-foreground">
                Activities in your personal folder
              </p>
            </div>

            {/* Scheduled Activities */}
            <div className="rounded-2xl border bg-card p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  Scheduled Activities
                </p>

                <span className="text-xl">📅</span>
              </div>

              <p className="mt-3 text-3xl font-bold">
                {scheduledActivities}
              </p>

              <p className="mt-1 text-xs text-muted-foreground">
                Activities with a day or time assigned
              </p>
            </div>

            {/* Diary Entries */}
            <div className="rounded-2xl border bg-card p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  Diary Entries
                </p>

                <span className="text-xl">📔</span>
              </div>

              <p className="mt-3 text-3xl font-bold">
                {totalDiaryEntries}
              </p>

              <p className="mt-1 text-xs text-muted-foreground">
                Memories and thoughts recorded
              </p>
            </div>
          </div>
        </section>

        {/* Main Content */}
        <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-[240px_1fr]">

          {/* Sidebar */}
          <aside className="h-fit rounded-2xl border bg-card p-4 shadow-sm">
            <h2 className="px-3 pb-3 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Personal Folders
            </h2>

            <nav className="space-y-2">
              {navigation.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSection(item.id)}
                  className={`flex w-full items-start gap-3 rounded-xl p-3 text-left transition ${
                    activeSection === item.id
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-foreground hover:bg-muted"
                  }`}
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-background/70 text-lg">
                    {item.icon}
                  </span>

                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">
                      {item.label}
                    </span>

                    <span
                      className={`mt-1 block text-xs ${
                        activeSection === item.id
                          ? "text-primary-foreground/80"
                          : "text-muted-foreground"
                      }`}
                    >
                      {item.description}
                    </span>
                  </span>
                </button>
              ))}
            </nav>
          </aside>

          {/* Content Area */}
          <section className="min-w-0 rounded-2xl border bg-card p-5 shadow-sm sm:p-7">

            {/* Personal Activities */}
            {activeSection === "activities" && (
              <div>
                <div className="mb-6">
                  <p className="text-sm font-medium text-primary">
                    Stay organized
                  </p>

                  <h2 className="mt-1 text-2xl font-bold">
                    Personal Activities
                  </h2>

                  <p className="mt-2 text-sm text-muted-foreground">
                    Keep track of appointments, family time, errands, and
                    other personal commitments. Activities with a day and
                    time will also appear on your weekly Schedule.
                  </p>
                </div>

                {/* Activity Form */}
                <form
                  id="activity-form"
                  onSubmit={handleActivitySubmit}
                  className="space-y-5 rounded-xl border bg-muted/20 p-5"
                >
                  <h3 className="font-semibold">
                    {editingActivityId
                      ? "Edit Activity"
                      : "Add a Personal Activity"}
                  </h3>

                  <label className="block text-sm font-medium">
                    Activity Name <span className="text-destructive">*</span>

                    <input
                      name="activity"
                      type="text"
                      required
                      maxLength={100}
                      placeholder="e.g. Family time, grocery shopping, appointment"
                      className="mt-2 w-full rounded-lg border bg-background px-3 py-2.5 font-normal outline-none focus:ring-2 focus:ring-primary"
                    />
                  </label>

                  <div className="grid gap-4 sm:grid-cols-3">
                    <label className="block text-sm font-medium">
                      Day

                      <select
                        value={activityDate}
                        onChange={(event) => {
                          setActivityDate(event.target.value);
                          // Every day always repeats.
                          if (event.target.value === DAILY) setActivityRecurring(true);
                        }}
                        className="mt-2 w-full rounded-lg border bg-background px-3 py-2.5 font-normal outline-none focus:ring-2 focus:ring-primary"
                      >
                        <option value="">No day</option>
                        <option value={DAILY}>Every day</option>
                        {keepDay && (
                          <option value={KEEP_DAY}>{everyLabel(keepDay)} (current)</option>
                        )}
                        {/* A one-time date outside the coming week (when editing) stays selectable. */}
                        {activityDate &&
                          activityDate !== KEEP_DAY &&
                          activityDate !== DAILY &&
                          !upcomingDays().some((d) => d.key === activityDate) && (
                            <option value={activityDate}>{shortDate(activityDate)}</option>
                          )}
                        {upcomingDays().map((d) => (
                          <option key={d.key} value={d.key}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block text-sm font-medium">
                      Start Time

                      <input
                        name="time"
                        type="time"
                        className="mt-2 w-full rounded-lg border bg-background px-3 py-2.5 font-normal outline-none focus:ring-2 focus:ring-primary"
                      />
                    </label>

                    <label className="block text-sm font-medium">
                      End Time

                      <input
                        name="end_time"
                        type="time"
                        className="mt-2 w-full rounded-lg border bg-background px-3 py-2.5 font-normal outline-none focus:ring-2 focus:ring-primary"
                      />
                    </label>
                  </div>

                  <label className="flex items-start gap-3 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={activityRecurring}
                      onChange={(event) => setActivityRecurring(event.target.checked)}
                      disabled={activityDate === DAILY}
                      className="mt-0.5 h-4 w-4 accent-primary disabled:opacity-60"
                    />
                    <span>
                      Repeats every week
                      <span className="block font-normal text-muted-foreground">
                        {activityDate === DAILY
                          ? "Shows every day on your Schedule."
                          : activityRecurring
                          ? activityDate && activityDate !== KEEP_DAY
                            ? `Shows every ${weekdayOf(activityDate)} on your Schedule.`
                            : "Shows every week on your Schedule."
                          : "One-time: shows only on the day you picked."}
                      </span>
                    </span>
                  </label>

                  <label className="block text-sm font-medium">
                    Notes

                    <textarea
                      name="notes"
                      rows={3}
                      maxLength={2000}
                      placeholder="Add any details or reminders..."
                      className="mt-2 w-full resize-y rounded-lg border bg-background px-3 py-2.5 font-normal outline-none focus:ring-2 focus:ring-primary"
                    />
                  </label>

                  <div className="flex flex-wrap justify-end gap-3 border-t pt-4">
                    {editingActivityId && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={savingActivity}
                        onClick={() => {
                          const form = document.getElementById(
                            "activity-form",
                          ) as HTMLFormElement | null;

                          if (form) resetActivityForm(form);
                        }}
                      >
                        Cancel
                      </Button>
                    )}

                    <Button
                      type="reset"
                      variant="outline"
                      disabled={savingActivity}
                      onClick={() => setEditingActivityId(null)}
                    >
                      Clear Form
                    </Button>

                    <Button type="submit" disabled={savingActivity}>
                      {savingActivity
                        ? "Saving..."
                        : editingActivityId
                          ? "Update Activity"
                          : "Save Activity"}
                    </Button>
                  </div>
                </form>

                {/* Activity List */}
                <div className="mt-8">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-lg font-semibold">
                        Your Activities
                      </h3>

                      <p className="mt-1 text-sm text-muted-foreground">
                        {activities.length}{" "}
                        {activities.length === 1 ? "activity" : "activities"}{" "}
                        in your personal folder
                      </p>
                    </div>
                  </div>

                  {activities.length === 0 ? (
                    <div className="rounded-xl border border-dashed px-5 py-12 text-center">
                      <div className="text-4xl">✓</div>

                      <h3 className="mt-4 font-semibold">
                        Your activity folder is empty
                      </h3>

                      <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">
                        Add your first personal activity to start organizing
                        your time.
                      </p>
                    </div>
                  ) : (
                    <ul className="grid gap-4 sm:grid-cols-2">
                      {activities.map((item) => (
                        <li
                          key={item.id}
                          className="flex min-w-0 flex-col rounded-xl border p-5 transition hover:shadow-sm"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <h4 className="break-words font-semibold">
                                {item.activity}
                              </h4>

                              <div className="mt-2 flex flex-wrap gap-2">
                                {!item.recurring && item.date ? (
                                  <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700">
                                    📅 {shortDate(item.date)} · One-time
                                    {item.date < toDateKey(new Date()) && " (past)"}
                                  </span>
                                ) : (
                                  item.day && (
                                    <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700">
                                      📅 {everyLabel(item.day)}
                                    </span>
                                  )
                                )}

                                {item.time && (
                                  <span className="rounded-full bg-pink-50 px-2.5 py-1 text-xs font-medium text-pink-700">
                                    🕒 {formatTime(item.time)}
                                    {item.end_time && ` – ${formatTime(item.end_time)}`}
                                  </span>
                                )}

                                {!item.day && !item.time && (
                                  <span className="text-xs text-muted-foreground">
                                    No day or time set
                                  </span>
                                )}
                              </div>
                            </div>

                            <span className="rounded-lg bg-pink-50 px-2 py-1 text-sm">
                              ✓
                            </span>
                          </div>

                          {item.notes && (
                            <p className="mt-4 flex-1 whitespace-pre-wrap break-words border-t pt-4 text-sm leading-6 text-muted-foreground">
                              {item.notes}
                            </p>
                          )}

                          <div className="mt-4 flex justify-end gap-2 border-t pt-3">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => editActivity(item)}
                            >
                              Edit
                            </Button>

                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={deletingActivityId === item.id}
                              onClick={() => deleteActivity(item.id)}
                            >
                              {deletingActivityId === item.id
                                ? "Deleting..."
                                : "Delete"}
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {/* Diary */}
            {activeSection === "diary" && (
              <div>
                <div className="mb-6">
                  <p className="text-sm font-medium text-primary">
                    Your Personal Journal
                  </p>

                  <h2 className="mt-1 text-2xl font-bold">
                    Diary
                  </h2>

                  <p className="mt-2 text-sm text-muted-foreground">
                    Write down your thoughts, experiences, ideas, and memories.
                  </p>
                </div>

                {/* Diary Form */}
                <form
                  id="diary-form"
                  onSubmit={handleDiarySubmit}
                  className="space-y-4 rounded-xl border bg-muted/20 p-5"
                >
                  <h3 className="font-semibold">
                    {editingDiaryId ? "Edit Entry" : "Write a New Entry"}
                  </h3>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="block text-sm font-medium">
                      Entry Title

                      <input
                        value={diaryForm.title}
                        onChange={(event) =>
                          setDiaryForm({
                            ...diaryForm,
                            title: event.target.value,
                          })
                        }
                        placeholder="Give your entry a title"
                        className="mt-2 w-full rounded-lg border bg-background px-3 py-2.5 font-normal outline-none focus:ring-2 focus:ring-primary"
                        required
                      />
                    </label>

                    <label className="block text-sm font-medium">
                      Date

                      <input
                        type="date"
                        value={diaryForm.date}
                        onChange={(event) =>
                          setDiaryForm({
                            ...diaryForm,
                            date: event.target.value,
                          })
                        }
                        className="mt-2 w-full rounded-lg border bg-background px-3 py-2.5 font-normal outline-none focus:ring-2 focus:ring-primary"
                        required
                      />
                    </label>
                  </div>

                  <label className="block text-sm font-medium">
                    Your Thoughts

                    <textarea
                      value={diaryForm.content}
                      onChange={(event) =>
                        setDiaryForm({
                          ...diaryForm,
                          content: event.target.value,
                        })
                      }
                      placeholder="How was your day? What is on your mind?"
                      rows={6}
                      className="mt-2 w-full resize-y rounded-lg border bg-background px-3 py-2.5 font-normal outline-none focus:ring-2 focus:ring-primary"
                      required
                    />
                  </label>

                  <div className="flex flex-wrap gap-3">
                    <Button type="submit" disabled={savingDiary}>
                      {savingDiary ? "Saving..." : editingDiaryId ? "Update Entry" : "Save Entry"}
                    </Button>

                    {editingDiaryId && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={resetDiaryForm}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                </form>

                {/* Previous Diary Entries */}
                <div className="mt-8">
                  <div className="mb-4 flex items-center justify-between">
                    <h3 className="text-lg font-semibold">
                      Previous Entries
                    </h3>

                    <span className="text-sm text-muted-foreground">
                      {diary.length}{" "}
                      {diary.length === 1 ? "entry" : "entries"}
                    </span>
                  </div>

                  {diary.length === 0 ? (
                    <div className="rounded-xl border border-dashed px-5 py-12 text-center">
                      <div className="text-4xl">📔</div>

                      <h3 className="mt-4 font-semibold">
                        Your journal starts here
                      </h3>

                      <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">
                        Write your first entry to capture a thought,
                        experience, or memory.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {[...diary]
                        .sort((a, b) => b.date.localeCompare(a.date))
                        .map((entry) => (
                          <article
                            key={entry.id}
                            className="rounded-xl border p-5"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div>
                                <h4 className="font-semibold">
                                  {entry.title}
                                </h4>

                                <p className="mt-1 text-xs text-muted-foreground">
                                  {formatDate(entry.date)}
                                </p>
                              </div>

                              <div className="flex gap-2">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => editDiaryEntry(entry)}
                                >
                                  Edit
                                </Button>

                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => deleteDiaryEntry(entry.id)}
                                >
                                  Delete
                                </Button>
                              </div>
                            </div>

                            <p className="mt-4 whitespace-pre-wrap text-sm leading-7 text-muted-foreground">
                              {entry.content}
                            </p>
                          </article>
                        ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <footer className="mt-12 border-t py-6 text-center text-xs text-muted-foreground">
          My Schedule 360 · Balance your life. Manage your time.
        </footer>
      </div>
    </main>
  );
}
