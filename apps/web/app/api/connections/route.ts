import { DECISION_MODELS, MODEL_PROFILES } from "@mission-control/config";
import {
  credentialsPresent,
  getConnectionTokens,
  getDb,
  getSetting,
  maskToken,
} from "@mission-control/db";
import { getAiSetup } from "@/lib/ai";
import { SOURCE_FIELDS } from "@/lib/connection-fields";
import { loadCredentials, type SourceHealthEntry } from "@/lib/services";
import { withSession } from "@/lib/session";
import { syncHealthKey } from "@/lib/settings-keys";

export const dynamic = "force-dynamic";

export async function GET() {
  return withSession(async (userId) => {
    const db = getDb();
    // loadCredentials, not resolveCredentials: it is the same resolver the
    // sweep uses (the owner-env fallback included), so this screen reports
    // exactly what sync sees.
    // What the sweeps say, not just what's stored: "credentials exist" and
    // "the last sweep succeeded" are different truths, and a wrong key must
    // not wear a green dot.
    const [creds, ai, health] = await Promise.all([
      loadCredentials(db, userId),
      getAiSetup(db, userId),
      getSetting<Record<string, SourceHealthEntry>>(db, syncHealthKey(userId), {}).catch(
        () => ({}) as Record<string, SourceHealthEntry>,
      ),
    ]);
    const present = credentialsPresent(creds);
    const healthOf = (source: string) => {
      const h = health[source];
      if (!h) return {};
      return {
        ...(h.error
          ? { syncError: h.error, syncErrorTs: h.ts, syncErrorKind: h.kind ?? "unknown", syncFailures: h.failures ?? 1 }
          : {}),
        ...(h.warning ? { syncWarning: h.warning, syncWarningTs: h.ts } : {}),
      };
    };
    /* Slack's granted scopes, read live. A token granted before a scope was
     * added to the authorize URL keeps working for everything else, so the
     * gap is invisible until the feature it gates fails. Best-effort: a slow
     * or failed auth.test leaves the field out, never blocks the page. */
    const slackScopes = async (): Promise<{ missingScopes?: { scope: string; breaks: string }[] }> => {
      const token = creds.slack.userToken;
      if (!token) return {};
      try {
        const { missingSlackScopes, REQUIRED_USER_SCOPES } = await import(
          "@mission-control/adapter-slack"
        );
        const res = await fetch("https://slack.com/api/auth.test", {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(4000),
        });
        const missing = missingSlackScopes(res.headers.get("x-oauth-scopes"));
        return missing.length
          ? { missingScopes: missing.map((scope) => ({ scope, breaks: REQUIRED_USER_SCOPES[scope] ?? "" })) }
          : {};
      } catch {
        return {};
      }
    };

    const fieldInfo = async (
      source: "gmail" | "slack" | "linear" | "ai",
    ) => {
      const stored = (await getConnectionTokens(db, userId, source)) ?? {};
      const resolved = creds[source];
      return Object.fromEntries(
        SOURCE_FIELDS[source].map((f) => [
          f,
          {
            preview: maskToken(resolved[f]),
            origin: stored[f] ? "saved" : resolved[f] ? "env" : null,
          },
        ]),
      );
    };

    return Response.json({
      sources: {
        gmail: { connected: present.gmail, fields: await fieldInfo("gmail"), ...healthOf("gmail") },
        slack: {
          connected: present.slack,
          fields: await fieldInfo("slack"),
          ...healthOf("slack"),
          ...(await slackScopes()),
        },
        linear: { connected: present.linear, fields: await fieldInfo("linear"), ...healthOf("linear") },
      },
      ai: {
        provider: ai.provider,
        available: ai.available,
        overrides: ai.overrides,
        routes: ai.routes,
        defaults: MODEL_PROFILES,
        fields: await fieldInfo("ai"),
        judge: {
          mode: ai.judge.mode,
          provider: ai.judge.route.provider,
          model: ai.judge.route.model,
          available: ai.judge.available,
          models: DECISION_MODELS,
        },
      },
    });
  });
}
