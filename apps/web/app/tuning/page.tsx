import { applyUserPrefs, triageGroomEnabled, type UserPrefs } from "@mission-control/core";
import { getDb, getUserProfile } from "@mission-control/db";
import { redirect } from "next/navigation";
import BackToFeed from "@/components/BackToFeed";
import { auth } from "@/auth";
import TuningFlow from "@/components/TuningFlow";
import AutoClearSettings from "@/components/AutoClearSettings";
import { loadCredentials, loadRules, sourceStatus, userAutoClear } from "@/lib/services";

export const dynamic = "force-dynamic";

/* Every teammate's own page: who they can't keep waiting, what they are
 * driving, which channels are their work, what can wait. How the org filters
 * mail comes from the instance config; this decides nothing for anybody else,
 * which is why it is open to everyone who can sign in. */
export default async function TuningPage() {
  const session = await auth();
  const email = (session?.user?.email ?? "").toLowerCase();
  if (!email) redirect("/login");

  const db = getDb();
  const [profile, rules, creds] = await Promise.all([
    getUserProfile(db, email),
    loadRules(email),
    loadCredentials(db, email),
  ]);
  const connected = sourceStatus(creds);
  const autoClear = userAutoClear(profile);
  const prefs = (profile?.prefs ?? {}) as UserPrefs;
  // show what is actually in force, not the raw jsonb: applyUserPrefs is the
  // thing that cleans, caps and dedupes, so a person sees their real settings
  const effective = applyUserPrefs(rules, prefs);

  return (
    <>
      <header>
        <div className="hrow">
          <h1>What matters to me</h1>
          <div className="spacer"></div>
          <BackToFeed />
        </div>
      </header>
      <div className="pagewrap">
        <TuningFlow
          mode="page"
          initial={{
            // only this person's OWN additions are editable here (the org list is
            // merged into `effective`), and they go through the same cleaner as
            // every other list — otherwise a chip that the policy silently drops
            // (two characters, a duplicate) sits here looking like it works
            people: applyUserPrefs({ ...rules, vips: [] }, prefs).vips,
            focus: effective.focusKeywords,
            channels: effective.focusChannels,
            defer: effective.deferKeywords,
            startHour: typeof prefs.snoozeHour === "number" ? prefs.snoozeHour : null,
          }}
        />
        <AutoClearSettings
          initial={autoClear}
          connected={{ linear: !!connected.linear, gmail: !!connected.gmail }}
          triageGroom={triageGroomEnabled(prefs)}
        />
        <div className="pagecard">
          <h2>What the app already knows</h2>
          <div className="hint">
            Your workspace ships with a shared list of teammates and noise filters, kept by the
            workspace owner. Everything above is added on top of it, for you only.
          </div>
          <table>
            <tbody>
              <tr>
                <td>Always-show people (yours + the shared list)</td>
                <td>{effective.vips.length}</td>
              </tr>
              <tr>
                <td>Teammates the app recognises</td>
                <td>{effective.team.length}</td>
              </tr>
              <tr>
                <td>Cards count as fresh for</td>
                <td>{effective.freshHours}h</td>
              </tr>
              <tr>
                <td>A parked card comes back at</td>
                <td>{effective.snoozeHour}:00</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
