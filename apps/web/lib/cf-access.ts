// the two parts this needs: the whole package pulls in code the edge lacks
import { createRemoteJWKSet } from "jose/jwks/remote";
import { jwtVerify } from "jose/jwt/verify";
import type { JWTVerifyGetKey } from "jose";

/* ============================================================
 * Cloudflare Access (Zero Trust) in front of the app.
 *
 * When the app is reached through its Cloudflare-proxied hostname
 * (mission.acme.example), Access has ALREADY authenticated the visitor
 * against the "@acme.example email" policy and stamps every request with a
 * signed JWT in the Cf-Access-Jwt-Assertion header. A request carrying
 * a JWT that verifies against the team's public keys and this app's
 * audience tag has passed a stronger wall than the shared password —
 * so the middleware waves it past the SITE_PASSWORD gate.
 *
 * Everything here is inert until BOTH env vars are set:
 *   CF_ACCESS_TEAM_DOMAIN — e.g. "acme.cloudflareaccess.com"
 *   CF_ACCESS_AUD         — the Access application's Audience (AUD) tag
 *
 * The direct *.vercel.app hostname never carries this header (Cloudflare
 * is not in that path), so it keeps falling through to the password
 * gate — Access cannot be bypassed by just knowing the Vercel URL.
 * A forged header fails signature verification and is ignored.
 * ============================================================ */

const HEADER = "cf-access-jwt-assertion";

/** JWKS is fetched once per runtime and cached by jose (with its own
 * cooldown/refresh on unknown-kid), so per-request cost is a signature
 * check, not a network call. */
let jwks: JWTVerifyGetKey | null = null;
let jwksTeam = "";

function keysFor(teamDomain: string): JWTVerifyGetKey {
  if (!jwks || jwksTeam !== teamDomain) {
    jwks = createRemoteJWKSet(
      new URL(`https://${teamDomain}/cdn-cgi/access/certs`),
    );
    jwksTeam = teamDomain;
  }
  return jwks;
}

/**
 * Does this request carry a VALID Cloudflare Access assertion for this
 * app? False on any problem — no header, no config, bad signature, wrong
 * audience, expired — so the caller simply falls back to the password
 * gate; this can loosen nothing, only replace one wall with a stronger one.
 */
export async function hasValidAccessJwt(req: Request): Promise<boolean> {
  const teamDomain = process.env.CF_ACCESS_TEAM_DOMAIN;
  const aud = process.env.CF_ACCESS_AUD;
  if (!teamDomain || !aud) return false;
  const token = req.headers.get(HEADER);
  if (!token) return false;
  try {
    await jwtVerify(token, keysFor(teamDomain), {
      issuer: `https://${teamDomain}`,
      audience: aud,
    });
    return true;
  } catch {
    return false;
  }
}
