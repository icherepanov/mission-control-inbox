import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { hasValidAccessJwt } from "../lib/cf-access";

/* The Cloudflare Access assertion check that lets the middleware wave a
 * Zero-Trust-authenticated request past the password wall. The property
 * that matters: it can only ever REPLACE the wall with a stronger one —
 * every failure mode (no config, no header, forged token, wrong audience,
 * wrong issuer, expiry) must come back false, never throw. */

const TEAM = "acme.cloudflareaccess.com";
const AUD = "a".repeat(64);

async function makeTeam() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256", use: "sig" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(JSON.stringify({ keys: [jwk] }), {
        headers: { "content-type": "application/json" },
      }),
    ),
  );
  const sign = (opts: { aud?: string; iss?: string; expired?: boolean } = {}) =>
    new SignJWT({ email: "alex@acme.example" })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer(opts.iss ?? `https://${TEAM}`)
      .setAudience(opts.aud ?? AUD)
      .setIssuedAt(opts.expired ? Math.floor(Date.now() / 1000) - 7200 : undefined)
      .setExpirationTime(opts.expired ? Math.floor(Date.now() / 1000) - 3600 : "5m")
      .sign(privateKey);
  return { sign };
}

function reqWith(token?: string): Request {
  return new Request("https://mission.acme.example/", {
    headers: token ? { "cf-access-jwt-assertion": token } : {},
  });
}

describe("hasValidAccessJwt", () => {
  beforeEach(() => {
    vi.stubEnv("CF_ACCESS_TEAM_DOMAIN", TEAM);
    vi.stubEnv("CF_ACCESS_AUD", AUD);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("accepts a token signed by the team for this app's audience", async () => {
    const { sign } = await makeTeam();
    expect(await hasValidAccessJwt(reqWith(await sign()))).toBe(true);
  });

  it("is inert without configuration — even a valid-looking token", async () => {
    const { sign } = await makeTeam();
    const token = await sign();
    vi.stubEnv("CF_ACCESS_TEAM_DOMAIN", "");
    expect(await hasValidAccessJwt(reqWith(token))).toBe(false);
  });

  it("rejects a missing header", async () => {
    await makeTeam();
    expect(await hasValidAccessJwt(reqWith())).toBe(false);
  });

  it("rejects the wrong audience (another Access app's token)", async () => {
    const { sign } = await makeTeam();
    expect(await hasValidAccessJwt(reqWith(await sign({ aud: "b".repeat(64) })))).toBe(false);
  });

  it("rejects the wrong issuer", async () => {
    const { sign } = await makeTeam();
    expect(
      await hasValidAccessJwt(reqWith(await sign({ iss: "https://evil.cloudflareaccess.com" }))),
    ).toBe(false);
  });

  it("rejects an expired token", async () => {
    const { sign } = await makeTeam();
    expect(await hasValidAccessJwt(reqWith(await sign({ expired: true })))).toBe(false);
  });

  it("rejects garbage without throwing", async () => {
    await makeTeam();
    expect(await hasValidAccessJwt(reqWith("not-a-jwt"))).toBe(false);
  });
});
