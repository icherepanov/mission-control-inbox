import type { FeedMeta } from "@/lib/types";

type Activity = NonNullable<FeedMeta["activity"]>;
type Counts = Activity["today"];

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the assistant did by itself, as a person would say it:
 * "cleared 12 emails and 9 Linear notifications, moved 2 tickets to Backlog".
 * Empty when it did nothing. */
export function didWhat(c: Counts): string {
  const cleared = [
    c.email ? plural(c.email, "email", "emails") : "",
    c.linear ? plural(c.linear, "Linear notification", "Linear notifications") : "",
  ].filter(Boolean);
  const parts = [
    cleared.length ? `cleared ${cleared.join(" and ")}` : "",
    c.backlog ? `moved ${plural(c.backlog, "ticket", "tickets")} to Backlog` : "",
    c.rule ? `ran ${plural(c.rule, "plan", "plans")} by itself` : "",
  ].filter(Boolean);
  return parts.join(", ");
}

/** The one line over the list: "Today I handled 21 for you · yesterday 41". */
export function activityLine(a: Activity | undefined): string {
  if (!a) return "";
  const today = a.today.total ? `Today I handled ${a.today.total} for you` : "Nothing handled for you yet today";
  return a.yesterday ? `${today} · yesterday ${a.yesterday}` : today;
}

/** The fuller sentence for the empty screen. */
export function activitySentence(a: Activity | undefined): string {
  if (!a || !a.today.total) return "";
  return `Today I ${didWhat(a.today)}.`;
}
