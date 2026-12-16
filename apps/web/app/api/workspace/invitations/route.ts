import { createInvitation, getDb, revokeInvitation } from "@mission-control/db";
import { z } from "zod";
import { invalidBody, readJson } from "@/lib/http";
import { withWorkspaceAdmin } from "@/lib/session";

export const dynamic = "force-dynamic";

const CreateBody = z.object({
  email: z.string().email(),
  role: z.enum(["admin", "member"]).default("member"),
});

/** Invite an address. The reply carries the link; sending it is the admin's
 * own act (email, Slack, whatever they use), so no mail goes out from here. */
export async function POST(req: Request) {
  return withWorkspaceAdmin(async (ws) => {
    const body = CreateBody.safeParse(await readJson(req));
    if (!body.success) return invalidBody(body.error, "invitations");
    const inv = await createInvitation(getDb(), {
      workspaceId: ws.workspaceId,
      email: body.data.email,
      role: body.data.role,
      invitedBy: ws.userId,
    });
    return Response.json({
      ...inv,
      link: `${process.env.APP_URL ?? ""}/login?invite=${inv.token}`,
    });
  });
}

const RevokeBody = z.object({ id: z.number().int() });

export async function DELETE(req: Request) {
  return withWorkspaceAdmin(async (ws) => {
    const body = RevokeBody.safeParse(await readJson(req));
    if (!body.success) return invalidBody(body.error, "invitations");
    await revokeInvitation(getDb(), ws.workspaceId, body.data.id);
    return Response.json({ ok: true });
  });
}
