import { describe, expect, it } from "vitest";
import { classifySyncError, TRANSIENT_FAILURES_BEFORE_ERROR } from "../src";

/* A 503 from the source's edge must not show "the stored credential may be
 * wrong or revoked" on a key that is fine. The classifier is what stops that. */
describe("classifySyncError", () => {
  it("names a service or network failure transient", () => {
    expect(
      classifySyncError(
        "GraphQL Error (Code: 503) - upstream connect error or disconnect/reset before headers. reset reason: connection timeout",
      ),
    ).toBe("transient");
    expect(classifySyncError("fetch failed")).toBe("transient");
    expect(classifySyncError("The operation was aborted due to timeout")).toBe("transient");
    expect(classifySyncError("read ECONNRESET")).toBe("transient");
    expect(classifySyncError("GraphQL Error (Code: 502) - Bad Gateway")).toBe("transient");
    expect(classifySyncError("ratelimited")).toBe("transient");
  });

  it("a rate limit is transient even when it arrives as a 403 (Google quota errors)", () => {
    expect(classifySyncError("Request failed with status 403: rateLimitExceeded")).toBe("transient");
    expect(classifySyncError("HTTP 403 userRateLimitExceeded")).toBe("transient");
    expect(classifySyncError("Quota exceeded for quota metric 'Queries'")).toBe("transient");
    expect(classifySyncError("HTTP 403 Forbidden")).toBe("credential");
  });

  it("names a rejected credential credential — and credential wins over transient", () => {
    expect(classifySyncError("Authentication required, not authenticated")).toBe("credential");
    expect(classifySyncError("GraphQL Error (Code: 401) - Unauthorized")).toBe("credential");
    expect(classifySyncError("invalid_auth")).toBe("credential");
    expect(classifySyncError("missing_scope")).toBe("credential");
    // a 401 wrapped in a network-ish message is still a dead key
    expect(classifySyncError("fetch failed: 401 Unauthorized")).toBe("credential");
  });

  it("leaves what it cannot read as unknown, never guessing a key problem", () => {
    expect(classifySyncError("Cannot read properties of undefined (reading 'nodes')")).toBe("unknown");
    expect(classifySyncError("")).toBe("unknown");
  });

  it("escalates only after a run of transient failures", () => {
    expect(TRANSIENT_FAILURES_BEFORE_ERROR).toBe(3);
  });
});
