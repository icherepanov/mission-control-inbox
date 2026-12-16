import { ruleLabel } from "@mission-control/core";
import { assistantActions, getDb, reviewStats, weekSummary } from "@mission-control/db";
import { redirect } from "next/navigation";
import BackToFeed from "@/components/BackToFeed";
import { auth } from "@/auth";
import AssistantClient from "./assistant-client";
import DidForYou from "./did-for-you";

export const dynamic = "force-dynamic";

/* The assistant, in one place: what it did for you today and yesterday (with
 * a way to say it was wrong), how often you agree with each of its rules,
 * and the week in numbers. */
export default async function AssistantPage() {
  const session = await auth();
  const email = (session?.user?.email ?? "").toLowerCase();
  if (!email) redirect("/login");
  const db = getDb();
  const [stats, week, actions] = await Promise.all([
    reviewStats(db, email),
    weekSummary(db, email),
    // two days: today and yesterday in the viewer's own time, grouped there
    assistantActions(db, email, new Date(Date.now() - 2 * 86_400_000)).catch(() => []),
  ]);
  const rules = stats.map((r) => ({ ...r, label: ruleLabel(r.rule) })).sort((a, b) => b.n - a.n);
  return (
    <>
      <header>
        <div className="hrow">
          <h1>Assistant</h1>
          <div className="spacer"></div>
          <BackToFeed />
        </div>
      </header>
      <div className="pagewrap">
        <DidForYou actions={actions} />
        <AssistantClient rules={rules} week={week} />
      </div>
    </>
  );
}
