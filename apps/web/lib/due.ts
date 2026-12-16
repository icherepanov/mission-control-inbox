/* The deadline of a Linear task, for the strip at the top of its card, where
 * it cannot be missed. Linear stores dueDate as a timeless "YYYY-MM-DD", so the
 * count is in calendar days in the viewer's own zone. Dividing the time left by
 * 24h would be a day off: a task due today would read "due tomorrow". */

export type DueBadge = {
  /** "crit": overdue or today; "warn": the next three days; "": later */
  tone: "crit" | "warn" | "";
  /** "Overdue by 2 days", "Due today", "Due tomorrow", "Due in 5 days" */
  when: string;
  /** "Fri, Oct 30" */
  date: string;
};

const DAY = 864e5;

/** null when there is no date, or the task is already closed: a done task's
 * past deadline is history, and a red "overdue" on it would read as a fire. */
export function dueBadge(dueDate: unknown, statusType: unknown, now = Date.now()): DueBadge | null {
  // sourceMeta is jsonb: anything but a date string is ignored, never printed
  const iso = typeof dueDate === "string" ? dueDate.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  if (statusType === "completed" || statusType === "canceled") return null;
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const due = new Date(y, m - 1, d);
  if (Number.isNaN(due.getTime())) return null;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  // round, not floor: a day around a clock change is 23 or 25 hours long
  const days = Math.round((due.getTime() - today.getTime()) / DAY);
  const plural = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
  const when =
    days < 0
      ? `Overdue by ${plural(-days)}`
      : days === 0
        ? "Due today"
        : days === 1
          ? "Due tomorrow"
          : `Due in ${plural(days)}`;
  const tone = days <= 0 ? "crit" : days <= 3 ? "warn" : "";
  const sameYear = due.getFullYear() === today.getFullYear();
  const date = due.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return { tone, when, date };
}
