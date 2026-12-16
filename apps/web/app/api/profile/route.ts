import { getInstanceConfig } from "@mission-control/config";
import { UserPrefsPatchSchema, orgKeysIn } from "@mission-control/core";
import { getDb, getUserProfile, saveUserProfile } from "@mission-control/db";
import { z } from "zod";
import { loadCredentials, resolveUserConfig, sourceStatus } from "@/lib/services";
import { withSession } from "@/lib/session";
import { invalidBody, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  return withSession(async (userId) => {
    const db = getDb();
    const cfg = getInstanceConfig();
    const [profile, creds] = await Promise.all([
      getUserProfile(db, userId),
      loadCredentials(db, userId),
    ]);
    return Response.json({
      userId,
      isOwner: userId === cfg.owner.email.toLowerCase(),
      profile,
      sources: sourceStatus(creds),
      org: { company: cfg.owner.company, triageTeam: cfg.linear.triageTeam },
    });
  });
}

const BodySchema = z.object({
  name: z.string().min(1).max(80).optional(),
  firstName: z.string().min(1).max(40).optional(),
  role: z.string().max(120).optional(),
  slackUserId: z.string().max(40).optional(),
  linearUserEmail: z.string().email().optional(),
  // a personal patch, not free jsonb: the shape is checked here and the org
  // lists are refused outright (orgKeysIn below), so a client that sends one
  // hears about it instead of watching it vanish
  prefs: UserPrefsPatchSchema.optional(),
  onboarded: z.boolean().optional(),
});

export async function PUT(req: Request) {
  return withSession(async (userId) => {
    const raw = await readJson(req);
    // The org lists come from the instance config and the active ruleset, never
    // from a personal profile. Refusing them here, by name, is the difference
    // between "your setting did nothing" and a client that can be fixed.
    const org = orgKeysIn((raw as { prefs?: unknown } | undefined)?.prefs);
    if (org.length) {
      return Response.json(
        { error: `Only the workspace owner can set ${org.join(", ")}.` },
        { status: 400 },
      );
    }
    const parsed = BodySchema.safeParse(raw);
    if (!parsed.success) {
      return invalidBody(parsed.error, "profile");
    }
    const db = getDb();
    // saveUserProfile defaults a missing name to the local part of the address,
    // so the FIRST prefs-only write for someone with no profile row would
    // replace their full name with it, and that name reaches every AI prompt
    // through resolveUserConfig. Carry the resolved identity along.
    const patch = { ...parsed.data };
    if (!patch.name) {
      const existing = await getUserProfile(db, userId);
      if (!existing) {
        const cfg = await resolveUserConfig(db, userId);
        patch.name = cfg.owner.name;
        patch.firstName ??= cfg.owner.firstName;
        // ROLE is not carried for a teammate: resolveUserConfig falls back to
        // the instance owner's role for anyone with no profile row, and that
        // role must not be stored as the teammate's own.
        if (userId === getInstanceConfig().owner.email.toLowerCase()) {
          patch.role ??= cfg.owner.role;
        }
      }
    }
    await saveUserProfile(db, userId, patch);
    const profile = await getUserProfile(db, userId);
    return Response.json({ ok: true, profile });
  });
}
