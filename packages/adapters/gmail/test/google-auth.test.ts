import { describe, expect, it } from "vitest";
import { googleAuth } from "../src/google-auth";

describe("googleAuth", () => {
  const base = { clientId: "cid", clientSecret: "secret" };
  it("reuses one client per connection, so its access token is reused too", () => {
    const a = googleAuth({ ...base, refreshToken: "r1" });
    expect(googleAuth({ ...base, refreshToken: "r1" })).toBe(a);
    expect(googleAuth({ ...base, refreshToken: "r2" })).not.toBe(a);
  });
  it("never shares a client built from a bare access token", () => {
    expect(googleAuth({ ...base, accessToken: "a" })).not.toBe(googleAuth({ ...base, accessToken: "a" }));
  });
});
