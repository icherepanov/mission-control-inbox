import {
  deleteConnection,
  getDb,
  saveConnection,
  setSetting,
  type ConnectionSource,
} from "@mission-control/db";
import { z } from "zod";
import { aiRoutingKeyFor } from "@/lib/ai";
import { SOURCE_FIELDS } from "@/lib/connection-fields";
import { withSession } from "@/lib/session";
import { syncHealthKey } from "@/lib/settings-keys";
import { invalidBody, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const SOURCES = ["gmail", "slack", "linear", "ai"] as const;

const BodySchema = z.object({
  tokens: z.record(z.string(), z.string()).optional(),
  routing: z
    .object({
      provider: z.enum(["anthropic", "openai"]),
      models: z.record(z.string(), z.string()).optional(),
      /** the decision model: how far it may act, and where it is called */
      judge: z
        .object({
          mode: z.enum(["off", "shadow", "on"]),
          provider: z.enum(["openrouter", "typesafe"]),
          model: z.string().max(120).optional(),
        })
        .optional(),
    })
    .optional(),
});

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ source: string }> },
) {
  return withSession(async (userId) => {
    const { source } = await params;
    if (!(SOURCES as readonly string[]).includes(source)) {
      return Response.json({ error: "unknown source" }, { status: 404 });
    }
    const body = BodySchema.safeParse(await readJson(req));
    if (!body.success) {
      return invalidBody(body.error, "connections");
    }
    const db = getDb();

    if (body.data.tokens) {
      const allowed = new Set(SOURCE_FIELDS[source]);
      // keep only known fields with a NON-EMPTY value. Blank inputs
      // (`{apiKey: ""}`) would otherwise wipe the stored token to `{}`,
      // shadow the env fallback and stop the sync. A save with nothing real
      // to store is a no-op; the explicit Disconnect (DELETE) clears a
      // credential.
      const tokens = Object.fromEntries(
        Object.entries(body.data.tokens).filter(
          ([k, v]) => allowed.has(k) && typeof v === "string" && v.trim() !== "",
        ),
      );
      /* A Linear credential has a known shape: personal keys are lin_api_…,
       * OAuth tokens lin_oauth_…. A paste that matches neither is almost
       * certainly the wrong clipboard entry. Reject it with a message instead
       * of storing a credential that can only fail. */
      if (
        source === "linear" &&
        typeof tokens.apiKey === "string" &&
        !/^lin_(api|oauth)_/.test(tokens.apiKey)
      ) {
        return Response.json(
          {
            error:
              "That doesn't look like a Linear API key — they start with lin_api_. Copy it from Linear → Settings → API.",
          },
          { status: 400 },
        );
      }
      if (Object.keys(tokens).length) {
        await saveConnection(db, userId, source as ConnectionSource, tokens);
        /* The header's "needs attention" chip records the LAST sweep's failure
         * and normally clears on the next successful sweep, which for a lane
         * like Linear is the next 5-minute cron, not the browser's Slack-only
         * tick. Without this, a working key would look broken for minutes. A
         * fresh credential clears the entry now; if the new key is also bad,
         * the very next sweep puts the warning straight back. */
        try {
          const { getSetting } = await import("@mission-control/db");
          const healthKey = syncHealthKey(userId);
          const health = await getSetting<Record<string, unknown>>(db, healthKey, {});
          if (source in health) {
            delete health[source];
            await setSetting(db, healthKey, health);
          }
        } catch {
          /* the chip self-heals on the next sweep either way */
        }
      }
    }
    if (source === "ai" && body.data.routing) {
      // per-user key: the API keys behind this are already per-user, so one
      // teammate saving their provider must not re-route everyone else
      await setSetting(db, aiRoutingKeyFor(userId), {
        provider: body.data.routing.provider,
        models: body.data.routing.models ?? {},
        ...(body.data.routing.judge ? { judge: body.data.routing.judge } : {}),
      });
    }
    return Response.json({ ok: true });
  });
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ source: string }> },
) {
  return withSession(async (userId) => {
    const { source } = await params;
    if (!(SOURCES as readonly string[]).includes(source)) {
      return Response.json({ error: "unknown source" }, { status: 404 });
    }
    await deleteConnection(getDb(), userId, source as ConnectionSource);
    return Response.json({ ok: true });
  });
}
