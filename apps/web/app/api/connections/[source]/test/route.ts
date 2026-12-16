import { missingSlackScopes, REQUIRED_USER_SCOPES } from "@mission-control/adapter-slack";
import { decisionRoute } from "@mission-control/config";
import { getDb } from "@mission-control/db";
import { getAiSetup } from "@/lib/ai";
import { loadCredentials } from "@/lib/services";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const TIMEOUT = 10_000;

interface TestResult {
  ok: boolean;
  detail: string;
}

async function testLinear(apiKey: string): Promise<TestResult> {
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: apiKey.startsWith("lin_oauth") ? `Bearer ${apiKey}` : apiKey,
    },
    body: JSON.stringify({ query: "{ viewer { name email } }" }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const json = (await res.json()) as {
    data?: { viewer?: { name?: string; email?: string } };
    errors?: { message: string }[];
  };
  if (!res.ok || json.errors?.length || !json.data?.viewer) {
    return { ok: false, detail: json.errors?.[0]?.message ?? `HTTP ${res.status}` };
  }
  return { ok: true, detail: `Connected as ${json.data.viewer.name} (${json.data.viewer.email})` };
}

async function testSlack(userToken: string, sendSelf: boolean): Promise<TestResult> {
  const res = await fetch("https://slack.com/api/auth.test", {
    method: "POST",
    headers: { authorization: `Bearer ${userToken}` },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const json = (await res.json()) as {
    ok: boolean;
    user?: string;
    user_id?: string;
    team?: string;
    error?: string;
  };
  if (!json.ok) return { ok: false, detail: json.error ?? "auth.test failed" };
  if (!sendSelf) {
    // Slack names the granted scopes in a response header — the only way to
    // tell "connected" from "connected but can't fetch a shared file", which
    // is what an empty image box on a card actually means.
    const missing = missingSlackScopes(res.headers.get("x-oauth-scopes"));
    // say what each gap actually breaks, scope by scope
    const why = missing
      .map((s) => `${s} (${REQUIRED_USER_SCOPES[s] ?? "needed"})`)
      .join(", ");
    return {
      ok: true,
      detail:
        `Connected as @${json.user} in ${json.team}` +
        (missing.length ? ` — reconnect Slack to add ${why}` : ""),
    };
  }

  // deeper check: exercise the real send path (chat:write) against the
  // owner's OWN self-DM — visible to nobody else. Located via
  // conversations.list (im:read) — conversations.open would need im:write.
  if (!json.user_id) return { ok: false, detail: "auth.test returned no user_id" };
  const list = await fetch("https://slack.com/api/conversations.list?types=im&limit=200", {
    headers: { authorization: `Bearer ${userToken}` },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const ims = (await list.json()) as {
    ok: boolean;
    channels?: { id: string; user?: string }[];
    error?: string;
  };
  if (!ims.ok) return { ok: false, detail: ims.error ?? "conversations.list failed" };
  const self = ims.channels?.find((c) => c.user === json.user_id);
  if (!self) {
    return { ok: false, detail: "No self-DM found — open your own DM in Slack once, then retry" };
  }
  const { sendSlackMessage } = await import("@mission-control/adapter-slack");
  const sent = await sendSlackMessage(
    {
      chat: {
        postMessage: async (args) => {
          const r = await fetch("https://slack.com/api/chat.postMessage", {
            method: "POST",
            headers: { authorization: `Bearer ${userToken}`, "content-type": "application/json" },
            body: JSON.stringify(args),
            signal: AbortSignal.timeout(TIMEOUT),
          });
          return (await r.json()) as { ok?: boolean; ts?: string; channel?: string; error?: string };
        },
      },
    },
    {
      channel: self.id,
      text: "✅ Mission Control: send test. Replies you approve can post to Slack. (Only you can see this.)",
    },
  );
  if (!sent.ok) return { ok: false, detail: sent.error ?? "send failed" };
  return { ok: true, detail: `Sent a test message to your self-DM (ts ${sent.ts})` };
}

async function testGmail(
  creds: Record<string, string | undefined>,
  sendSelf: boolean,
): Promise<TestResult> {
  const { clientId, clientSecret, refreshToken } = creds;
  if (!clientId || !clientSecret || !refreshToken) {
    return { ok: false, detail: "Missing clientId / clientSecret / refreshToken" };
  }
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const token = (await tokenRes.json()) as {
    access_token?: string;
    error_description?: string;
    error?: string;
  };
  if (!token.access_token) {
    return { ok: false, detail: token.error_description ?? token.error ?? "token exchange failed" };
  }
  const prof = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
    headers: { authorization: `Bearer ${token.access_token}` },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const profile = (await prof.json()) as { emailAddress?: string; threadsTotal?: number };
  if (!prof.ok || !profile.emailAddress) {
    return { ok: false, detail: `Gmail profile failed (HTTP ${prof.status})` };
  }
  if (!sendSelf) {
    return {
      ok: true,
      detail: `Connected as ${profile.emailAddress} (${profile.threadsTotal ?? "?"} threads)`,
    };
  }

  // deeper check: exercise the real send scope with an email to YOURSELF
  const me = profile.emailAddress;
  const mime = [
    `From: ${me}`,
    `To: ${me}`,
    "Subject: Mission Control: send test",
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "",
    "Replies you approve can send email now. (Automated self-test: only you received this.)",
  ].join("\r\n");
  const sent = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw: Buffer.from(mime, "utf8").toString("base64url") }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const sj = (await sent.json()) as { id?: string; error?: { message?: string } };
  if (!sent.ok || !sj.id) {
    return { ok: false, detail: sj.error?.message ?? `send failed (HTTP ${sent.status})` };
  }
  return { ok: true, detail: `Sent a test email to ${me} (id ${sj.id})` };
}

async function testOpenAI(key: string): Promise<TestResult> {
  const res = await fetch("https://api.openai.com/v1/models", {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    return { ok: false, detail: j.error?.message ?? `HTTP ${res.status}` };
  }
  const j = (await res.json()) as { data?: { id: string }[] };
  return { ok: true, detail: `Key valid — ${j.data?.length ?? 0} models visible` };
}

async function testAnthropic(key: string): Promise<TestResult> {
  const res = await fetch("https://api.anthropic.com/v1/models", {
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    return { ok: false, detail: j.error?.message ?? `HTTP ${res.status}` };
  }
  const j = (await res.json()) as { data?: { id: string }[] };
  return { ok: true, detail: `Key valid — ${j.data?.length ?? 0} models visible` };
}

/**
 * The judge, end to end. Not a "is this key syntactically valid" ping: it
 * sends a real state and a real question to the decisions endpoint and shows
 * the answer, the latency and the cost — which is the only way to find out
 * whether an alpha endpoint at this URL still answers this body.
 */
async function testJudge(
  key: string,
  provider: "openrouter" | "typesafe",
  model: string,
): Promise<TestResult> {
  const { createDecisionClient } = await import("@mission-control/enrichment");
  const client = createDecisionClient({ apiKey: key, provider, model, timeoutMs: TIMEOUT });
  try {
    const res = await client.decide({
      state: {
        ref: "i0",
        from: "billing@example.com",
        title: "Your invoice INV-4021 is overdue",
        text: "The payment for invoice INV-4021 failed. Please update your card to avoid interruption.",
      },
      questions: {
        pending: {
          type: "noul",
          instructions:
            "Consider the entry in the state. Is somebody waiting on a payment, an answer or an action? " +
            "Answer yes when a bill is unpaid, a reply is expected, or something must be updated. " +
            "Answer no when it is purely a confirmation or a newsletter.",
        },
      },
    });
    const p = res.answers.pending;
    if (typeof p !== "number") {
      return { ok: false, detail: `${res.model} answered, but not with a probability` };
    }
    const cost = res.cost !== undefined ? `, $${res.cost.toFixed(6)}` : "";
    return {
      ok: true,
      detail: `${res.model} answered p=${p.toFixed(2)} on a test question in ${res.ms}ms${cost}`,
    };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : "decisions call failed" };
  }
}

/** Live "does this credential actually work" check per source. */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ source: string }> },
) {
  return withSession(async (userId) => {
    const { source } = await params;
    // same resolver as the sweep and the Connections screen, so a Test result
    // can never disagree with what sync actually uses
    const creds = await loadCredentials(getDb(), userId);
    try {
      let result: TestResult;
      if (source === "linear") {
        // either credential the SWEEP accepts (credentialsPresent counts both),
        // so a connection running on LINEAR_ACCESS_TOKEN can be tested too
        const linearKey = creds.linear.apiKey ?? creds.linear.accessToken;
        result = linearKey
          ? await testLinear(linearKey)
          : { ok: false, detail: "No API key saved" };
      } else if (source === "slack") {
        const sendSelf = new URL(req.url).searchParams.get("send") === "self";
        result = creds.slack.userToken
          ? await testSlack(creds.slack.userToken, sendSelf)
          : { ok: false, detail: "No user token saved" };
      } else if (source === "gmail") {
        const sendSelf = new URL(req.url).searchParams.get("send") === "self";
        result = await testGmail(creds.gmail, sendSelf);
      } else if (source === "ai") {
        const provider = new URL(req.url).searchParams.get("provider") ?? "openai";
        if (provider === "openai") {
          result = creds.ai.openaiKey
            ? await testOpenAI(creds.ai.openaiKey)
            : { ok: false, detail: "No OpenAI key saved" };
        } else if (provider === "openrouter" || provider === "typesafe") {
          // the model comes from the SAME setup the sweep uses, so a passing
          // test cannot be a test of a different model than the one that runs
          const { judge } = await getAiSetup(getDb(), userId);
          const key = provider === "openrouter" ? creds.ai.openrouterKey : creds.ai.typesafeKey;
          const model =
            judge.route.provider === provider
              ? judge.route.model
              : decisionRoute(provider).model;
          result = key
            ? await testJudge(key, provider, model)
            : {
                ok: false,
                // Test reads the SAVED key, not the field: pressing it right after
                // pasting says this, and the fix is one button away
                detail:
                  provider === "openrouter"
                    ? "No OpenRouter key saved — paste it and press Save AI settings first"
                    : "No TypeSafe key saved — paste it and press Save AI settings first",
              };
        } else {
          result = creds.ai.anthropicKey
            ? await testAnthropic(creds.ai.anthropicKey)
            : { ok: false, detail: "No Anthropic key saved" };
        }
      } else {
        return Response.json({ error: "unknown source" }, { status: 404 });
      }
      return Response.json(result);
    } catch (e) {
      return Response.json({
        ok: false,
        detail: e instanceof Error ? e.message : "test failed",
      });
    }
  });
}
