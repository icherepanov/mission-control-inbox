import { getInstanceConfig, onAllowedDomain } from "@mission-control/config";
import type { NextAuthConfig } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";

const cfg = getInstanceConfig();

/** Dev-only passwordless login as the instance owner. Never active in
 * production; gated on both NODE_ENV and an explicit env flag. */
const devLoginEnabled =
  process.env.ALLOW_DEV_LOGIN === "true" && process.env.NODE_ENV !== "production";

/** Everything about sign-in that is safe to bundle for the edge: providers,
 * the JWT shape, the pages. Middleware runs on this. The database-aware part
 * of the sign-in gate (invitations, claimed domains) lives in auth.ts, which
 * only Node routes import — the postgres driver cannot ride into middleware. */
export const authConfig = {
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  trustHost: true,
  providers: [
    Google({
      clientId: process.env.AUTH_GOOGLE_ID ?? "",
      clientSecret: process.env.AUTH_GOOGLE_SECRET ?? "",
    }),
    ...(devLoginEnabled
      ? [
          Credentials({
            id: "devlogin",
            name: "Dev login (instance owner)",
            // `as` lets a dev session act as a teammate on the allowed domain,
            // which is the only way to exercise the owner gate and the
            // multi-user paths locally. Gated by ALLOW_DEV_LOGIN, so it does
            // not exist in production at all.
            credentials: { as: { label: "Sign in as", type: "text" } },
            authorize: async (creds) => {
              const asEmail = String((creds as { as?: unknown } | undefined)?.as ?? "")
                .trim()
                .toLowerCase();
              if (asEmail && onAllowedDomain(asEmail)) {
                return { id: asEmail, email: asEmail, name: asEmail.split("@")[0] };
              }
              return { id: cfg.owner.email, email: cfg.owner.email, name: cfg.owner.name };
            },
          }),
        ]
      : []),
  ],
  callbacks: {
    /** The instance's own allowlist: the owner + anyone on the allowed email
     * domain (see allowedEmailDomain). auth.ts widens this with invitations and
     * claimed domains; this is the part that needs no database. */
    signIn({ user }) {
      return isInstanceEmail(user.email);
    },
    jwt({ token, user }) {
      // persist the Google avatar on first sign-in so the header can show it
      if (user?.image) token.picture = user.image;
      if (user?.name) token.name = user.name;
      return token;
    },
    session({ session, token }) {
      if (session.user && typeof token.email === "string") {
        session.user.email = token.email;
      }
      if (session.user && typeof token.picture === "string") {
        session.user.image = token.picture;
      }
      if (session.user && typeof token.name === "string") {
        session.user.name = token.name;
      }
      return session;
    },
  },
} satisfies NextAuthConfig;

export function isInstanceEmail(raw: string | null | undefined): boolean {
  const email = (raw ?? "").toLowerCase();
  if (!email) return false;
  return email === cfg.owner.email.toLowerCase() || onAllowedDomain(email);
}

export function isDevLoginEnabled(): boolean {
  return devLoginEnabled;
}
