import NextAuth from "next-auth";
import { authConfig, isInstanceEmail } from "@/auth.config";

export { isDevLoginEnabled, isInstanceEmail } from "@/auth.config";

/**
 * The full sign-in gate, for Node routes and pages.
 *
 * Who may sign in: the instance's own people (owner + allowed domain), then
 * anyone holding a live invitation to a workspace, then anyone whose email
 * domain a workspace has claimed. The invitation is accepted, and the
 * membership created, on the first request after sign-in (ensureMembership);
 * this callback only answers "may this person have a session at all".
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  callbacks: {
    ...authConfig.callbacks,
    async signIn({ user }) {
      const email = (user.email ?? "").toLowerCase();
      if (!email) return false;
      if (isInstanceEmail(email)) return true;
      const { getDb, getWorkspaceByDomain, pendingInvitationFor } = await import(
        "@mission-control/db"
      );
      const db = getDb();
      if (await pendingInvitationFor(db, email)) return true;
      const domain = email.split("@")[1] ?? "";
      return !!(domain && (await getWorkspaceByDomain(db, domain)));
    },
  },
});
