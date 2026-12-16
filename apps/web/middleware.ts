import { NextResponse } from "next/server";
import { auth } from "@/auth.edge";
import { hasValidAccessJwt } from "@/lib/cf-access";

/** Edge access gate. Two layers:
 *   1. Perimeter wall (optional): EITHER a valid Cloudflare Access assertion
 *      (the request came through the Zero-Trust-protected hostname, where the
 *      visitor already proved a company identity; see lib/cf-access.ts) OR a
 *      shared password (SITE_PASSWORD → httpOnly cookie SITE_GATE_TOKEN). The
 *      password covers a direct *.vercel.app hostname, which bypasses
 *      Cloudflare entirely.
 *   2. Google sign-in allowlist: only allowed emails (checked in
 *      auth.ts) can actually authenticate and see their feed.
 * API routes are excluded here (matcher) and enforce the session per-route;
 * the Vercel cron endpoint authenticates with CRON_SECRET. */

const GATE_COOKIE = "mc_gate";

export default auth(async (req) => {
  const { pathname } = req.nextUrl;
  const gateToken = process.env.SITE_GATE_TOKEN;

  // Layer 1: perimeter wall (skipped only if no password is configured)
  if (gateToken) {
    const passed =
      req.cookies.get(GATE_COOKIE)?.value === gateToken ||
      (await hasValidAccessJwt(req));
    if (!passed && pathname !== "/gate") {
      return NextResponse.rewrite(new URL("/gate", req.nextUrl));
    }
    if (passed && pathname === "/gate") {
      return NextResponse.redirect(new URL("/", req.nextUrl));
    }
  }

  // Layer 2: require a signed-in owner session for app pages
  if (!req.auth && pathname !== "/login" && pathname !== "/gate") {
    return NextResponse.redirect(new URL("/login", req.nextUrl));
  }
});

export const config = {
  // apple-icon: the home-screen installer fetches it outside the page's
  // session — gated, iOS installs a screenshot of the password wall as the icon
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|manifest.webmanifest|icon.svg|apple-icon).*)"],
};
