import NextAuth from "next-auth";
import { authConfig } from "@/auth.config";

/** The middleware's auth: JWT decoding and the static allowlist only. It
 * never runs the sign-in callback, so it needs none of the database. */
export const { auth } = NextAuth(authConfig);
