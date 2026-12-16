import { getDb, listInvitations, listMembers } from "@mission-control/db";
import { isWorkspaceAdmin, withWorkspace } from "@/lib/session";

export const dynamic = "force-dynamic";

/** The signed-in person's workspace. Members see the workspace and their own
 * role; admins also get the member list and the open invitations. */
export async function GET() {
  return withWorkspace(async (ws) => {
    const db = getDb();
    const admin = isWorkspaceAdmin(ws);
    const [members, invitations] = admin
      ? await Promise.all([listMembers(db, ws.workspaceId), listInvitations(db, ws.workspaceId)])
      : [[], []];
    return Response.json({
      workspace: {
        id: ws.membership.workspace.id,
        name: ws.membership.workspace.name,
        domain: ws.membership.workspace.domain,
        plan: ws.membership.workspace.plan,
      },
      me: { userId: ws.userId, role: ws.role, admin },
      ...(admin
        ? {
            members,
            // the token is what the admin hands over; the link is built here so
            // the client never assembles a URL by hand
            invitations: invitations.map((i) => ({
              ...i,
              link: `${process.env.APP_URL ?? ""}/login?invite=${i.token}`,
            })),
          }
        : {}),
    });
  });
}
