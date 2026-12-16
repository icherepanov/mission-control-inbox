import { getDb, removeMember, setMemberRole } from "@mission-control/db";
import { z } from "zod";
import { invalidBody, readJson } from "@/lib/http";
import { withWorkspaceAdmin } from "@/lib/session";

export const dynamic = "force-dynamic";

const RoleBody = z.object({
  userId: z.string().email(),
  role: z.enum(["admin", "member"]),
});

/** Change a member's role. The last admin cannot be demoted. */
export async function PUT(req: Request) {
  return withWorkspaceAdmin(async (ws) => {
    const body = RoleBody.safeParse(await readJson(req));
    if (!body.success) return invalidBody(body.error, "members");
    const res = await setMemberRole(getDb(), ws.workspaceId, body.data.userId, body.data.role);
    return res.ok ? Response.json({ ok: true }) : Response.json({ error: res.error }, { status: 400 });
  });
}

const RemoveBody = z.object({ userId: z.string().email() });

/** Remove a member. Their data rows stay (keyed by user_id) until the
 * retention pass; what ends now is their access. */
export async function DELETE(req: Request) {
  return withWorkspaceAdmin(async (ws) => {
    const body = RemoveBody.safeParse(await readJson(req));
    if (!body.success) return invalidBody(body.error, "members");
    if (body.data.userId.toLowerCase() === ws.userId) {
      return Response.json({ error: "You cannot remove yourself." }, { status: 400 });
    }
    const res = await removeMember(getDb(), ws.workspaceId, body.data.userId);
    return res.ok ? Response.json({ ok: true }) : Response.json({ error: res.error }, { status: 400 });
  });
}
